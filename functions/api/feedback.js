const categories = new Set(["story", "entry"]);
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-store" },
});

export async function onRequest({ request, env }) {
  let store;
  try { store = NOOSPHERE_FEEDBACK; } catch { store = null; }
  const token = env && env.NOOSPHERE_REVIEW_TOKEN;
  const available = Boolean(store && typeof token === "string" && token.length >= 24);
  if (request.method === "GET") return json({ available });
  if (!available) {
    return json({ error: "反馈服务尚未开通。" }, 503);
  }

  if (request.method === "PATCH") {
    if (!authorized(request.headers.get("Authorization"), token)) {
      return json({ error: "请输入正确的管理口令。" }, 401);
    }
    const cursor = new URL(request.url).searchParams.get("cursor") || undefined;
    const result = await store.list({ prefix: "pending_", limit: 30, cursor });
    const entries = await Promise.all(result.keys.map(({ key }) => store.get(key, { type: "json" })));
    return json({ entries: entries.filter(Boolean), cursor: result.complete ? null : result.cursor });
  }

  if (request.method !== "POST") return json({ error: "不支持此请求。" }, 405);
  if (request.headers.get("Origin") !== new URL(request.url).origin ||
      !/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") || "")) {
    return json({ error: "请从词条页提交反馈。" }, 403);
  }

  const input = await readFeedback(request);
  if (!input) return json({ error: "请填写反馈，最多 1000 字。" }, 400);
  const entry = {
    id: input.id,
    conceptId: input.conceptId,
    conceptName: input.conceptName.trim(),
    category: input.category,
    note: input.note.trim(),
    excerpt: input.excerpt.trim(),
    revision: input.revision,
    createdAt: new Date().toISOString(),
  };
  await store.put(`pending_${entry.id.replaceAll("-", "")}`, JSON.stringify(entry));
  return json({ id: entry.id }, 201);
}

function authorized(header, token) {
  const expected = `Bearer ${token}`;
  if (typeof token !== "string" || token.length < 24 || header?.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

async function readFeedback(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    const input = JSON.parse(body + decoder.decode());
    return input &&
      typeof input.id === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(input.id) &&
      Number.isSafeInteger(input.conceptId) && input.conceptId > 0 &&
      typeof input.conceptName === "string" && input.conceptName.trim() && input.conceptName.length <= 160 &&
      categories.has(input.category) &&
      typeof input.note === "string" && input.note.trim() && input.note.length <= 1000 &&
      typeof input.excerpt === "string" && input.excerpt.length <= 3000 &&
      typeof input.revision === "string" && /^(?:[\da-f]{64})?$/.test(input.revision)
      ? input : null;
  } catch {
    return null;
  }
}
