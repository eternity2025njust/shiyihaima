const cacheName = "pickmem-2ca05a403f232b06";
const root = new URL(self.registration.scope);
const offlineReady = new URL(".offline-ready", root).href;
const shell = ["./", "index.html", "app.css", "app.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "cover.jpg", "title.png", "runtime-assets.json"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("pickmem-") && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (request.mode === "navigate") {
      const index = new URL("index.html", root);
      if (url.pathname !== root.pathname && url.pathname !== index.pathname) return fetch(request);
      return (await cache.match(index)) || fetch(request);
    }

    const cached = await cache.match(request);
    const range = request.headers.get("range");
    if (range) {
      if (cached) return partialResponse(cached, range, request);
      const response = await fetch(request);
      if (response.status === 200 && response.headers.get("Content-Type")?.startsWith("video/")) {
        await cache.put(new Request(url), response.clone()).catch(() => undefined);
        return partialResponse(response, range, request);
      }
      return response;
    }
    return cached || fetch(request);
  })());
});

async function partialResponse(response, range, request) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return fetch(request);
  const file = await response.blob();
  const start = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), file.size - 1) : file.size - 1;
  if (!Number.isSafeInteger(start) || start > end || start >= file.size) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
  }
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${file.size}`,
      "Content-Length": String(end - start + 1),
      "Content-Type": response.headers.get("Content-Type") || file.type || "video/mp4",
    },
  });
}

self.addEventListener("message", event => {
  const type = event.data?.type;
  if (type !== "offline-status" && type !== "offline-download") return;
  const port = event.ports[0];
  if (!port) return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName);
      const ready = Boolean(await cache.match(offlineReady));
      if (type === "offline-status" || ready) {
        port.postMessage({ complete: ready });
        return;
      }

      const index = new URL("runtime-assets.json", root);
      const assets = await (await cache.match(index) || await fetch(index)).json();
      const total = assets.files.reduce((sum, file) => sum + file.bytes, 0);
      let done = 0;
      for (const file of assets.files) {
        const url = new URL(file.path, root);
        if (!(await cache.match(url))) {
          const response = await fetch(url);
          if (!response.ok || response.headers.get("Content-Type")?.includes("text/html")) {
            throw new Error(`Offline asset request failed (${response.status})`);
          }
          await cache.put(url, response);
        }
        done += file.bytes;
        port.postMessage({ progress: done / total });
      }
      await cache.put(offlineReady, new Response("1"));
      port.postMessage({ complete: true });
    } catch (error) {
      port.postMessage({ error: error.message });
    }
  })());
});
