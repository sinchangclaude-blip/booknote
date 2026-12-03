/* 신창독서노트 서비스 워커
 * - 앱 셸·recommend.json: 설치 시 캐시, 같은 출처 요청은 network-first → 실패 시 캐시(오프라인 폴백)
 * - 글꼴·CDN 라이브러리: cache-first(오프라인에서도 글꼴 유지)
 * - Google Books·Apps Script 등 API 응답: 가로채지 않음(캐시 안 함)
 */
const VERSION = 'sr-v1.3.1'; // index.html CONFIG.VERSION 과 같이 올리기
const NET_TIMEOUT_MS = 3500; // 학교 와이파이가 느릴 때 이 시간이 지나면 캐시로
const SHELL = VERSION + '-shell';
const RUNTIME = VERSION + '-cdn';
const SHELL_FILES = [
  './', './index.html', './label.js', './manifest.json', './recommend.json',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon.svg'
];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com', 'unpkg.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    const net = fetch(req).then((res) => {
      if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
      return res;
    });
    const fallback = () => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : null));
    // network-first, 단 NET_TIMEOUT_MS 안에 응답이 없고 캐시가 있으면 캐시로(네트워크 응답은 계속 받아 캐시 갱신)
    const timed = new Promise((resolve) => setTimeout(() => fallback().then((hit) => hit && resolve(hit)), NET_TIMEOUT_MS));
    e.respondWith(
      Promise.race([net.catch(() => fallback().then((hit) => hit || new Response('', { status: 504, statusText: 'offline' }))), timed])
    );
    return;
  }

  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(
      caches.match(req).then((hit) =>
        hit || fetch(req).then((res) => {
          if (res && (res.ok || res.type === 'opaque')) {
            const copy = res.clone();
            caches.open(RUNTIME).then((c) => c.put(req, copy));
          }
          return res;
        })
      )
    );
  }
  // 그 밖의 외부 요청(googleapis.com/books, script.google.com 등)은 브라우저 기본 처리 — 캐시하지 않음
});
