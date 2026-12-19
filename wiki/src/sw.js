const scope = self.registration.scope;
const CACHE_NAME = `merjic-noosphere-static:${scope}`;
const INDEX_URL = new URL("concept-index.json", scope).href;
const OFFLINE_INDEX = new URL("__downloaded-index", scope).href;
const APP_SHELL = ["", "app.js", "styles.css", "favicon.svg", "manifest.webmanifest"]
  .map((path) => new URL(path, scope).href);

async function cachePut(cache, request, response) {
  if (response.ok) {
    try { await cache.put(request, response.clone()); } catch { /* Ignore storage failures during online reads. */ }
  }
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    return await cachePut(cache, request, await fetch(request));
  } catch {
    const cached = (request.url === INDEX_URL && await cache.match(OFFLINE_INDEX))
      || await cache.match(request)
      || (request.mode === "navigate" && await cache.match(scope));
    if (cached) return cached;
    throw new Error("网络与离线缓存均不可用");
  }
}

async function tellClients(message) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  clients.forEach((client) => client.postMessage(message));
}

async function cacheLibrary() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: "reload" })));
  const indexResponse = await fetch(INDEX_URL, { cache: "no-store" });
  if (!indexResponse.ok) throw new Error("概念目录下载失败");
  const index = await indexResponse.clone().json();

  const entries = index.concepts || [];
  const total = entries.length;
  let completed = 0;
  let failed = 0;
  await tellClients({ type: "LIBRARY_PROGRESS", completed, total });

  const worker = async () => {
    while (entries.length) {
      const concept = entries.shift();
      const url = new URL(`concepts/${concept.id}.json`, scope);
      if (concept.revision) url.searchParams.set("revision", concept.revision);
      try {
        if (!await cache.match(url.href)) {
          const response = await fetch(url, { cache: "no-store" });
          if (!response.ok) throw new Error("正文下载失败");
          await cache.put(url.href, response);
        }
      } catch {
        // Keep going: a temporary GitHub request failure should not discard completed pages.
        failed += 1;
      }
      completed += 1;
      if (completed % 12 === 0 || completed === total) {
        await tellClients({ type: "LIBRARY_PROGRESS", completed, total });
      }
    }
  };

  await Promise.all(Array.from({ length: 6 }, worker));
  if (!failed) await cache.put(OFFLINE_INDEX, indexResponse);
  await tellClients({ type: "LIBRARY_DONE", completed, total, failed });
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(APP_SHELL.map(async (url) => {
      try { await cachePut(cache, url, await fetch(url, { cache: "no-store" })); } catch { /* retry at normal navigation */ }
    }));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const shouldCache = event.request.url.startsWith(scope)
    && new URL(event.request.url).pathname !== new URL("api/feedback", scope).pathname;
  if (!shouldCache) return;
  event.respondWith(networkFirst(event.request));
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CACHE_LIBRARY") return;
  event.waitUntil(cacheLibrary().catch(async () => {
    await tellClients({ type: "LIBRARY_FAILED" });
  }));
});
