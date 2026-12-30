// 앱 화면 파일을 기기에 보관해 인터넷 없이 열리게 한다. 문제 이미지와 기록은 여기가 아니라 기기 저장소(IndexedDB)에 있다.
const VERSION = 'cq-0.2.4';
const FILES = ['./', './index.html', './style.css', './app.js', './store.js', './sync.js', './drive.js', './pack.js', './ui.js', './ink.js', './editor.js', './config.js', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== location.origin) return;
  ev.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(ev.request, { ignoreSearch: true }) || (ev.request.mode === 'navigate' ? await cache.match('./index.html') : null);
    if (hit) return hit;
    return fetch(ev.request);
  })());
});
