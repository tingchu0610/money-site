// Maneki Neko service worker：讓 App 離線或訊號不好時也能馬上打開
const VERSION = 'ledger-v127';
const FONTS = 'ledger-fonts';   // 字型不跟著版本清掉，App 更新後不必重新下載
const SLOW = 1000;              // 手機裡已經有存好的內容時，最多等網路這麼久（毫秒）
const SHELL = ['./index.html', './config.js', './manifest.webmanifest', './icons/favicon-64.png', './icons/icon-192.png', './icons/icon-dark-192.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  // 不拿瀏覽器暫存的舊檔，存進來的一定是這一版
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== FONTS) await caches.delete(k);
    if ((await (await caches.open(FONTS)).keys()).length > 800) await caches.delete(FONTS);   // 換過很多次字型版本才會這麼多
    await self.clients.claim();
  })());
});

const later = ms => new Promise(done => setTimeout(done, Math.max(0, ms), null));

// 先拿網路上的新版，收完整份才算數，並存起來。手機裡已有存好的內容時，網路太慢、連不上或伺服器出錯就用存好的；
// 晚到的新版仍會存起來，下一次打開就是新的。只有第一次打開才需要一直等網路。
async function newest(net, key, good, until) {
  const hit = await stored(VERSION, key);
  if (!hit) return net;
  const res = await Promise.race([net.catch(() => null), later(until - Date.now())]);
  return res && good(res) ? res : hit;
}
function download(e, url, key, good, opt) {
  const net = fetch(url, { cache: 'no-cache', ...opt }).then(async res => {
    if (!good(res)) return res;
    const copy = res.clone();
    await res.clone().arrayBuffer();
    await keep(VERSION, key, copy);
    return res;
  });
  e.waitUntil(net.catch(() => {}));
  return net;
}
// 手機空間不足、存不進去或讀不出來時，照樣用網路上的
const stored = (name, key) => caches.open(name).then(c => c.match(key)).catch(() => null);
const keep = (name, key, res) => caches.open(name).then(c => c.put(key, res)).catch(() => {});

// 設定檔只存成功、沒被轉址、內容是 JavaScript 的
const goodScript = res => res.ok && !res.redirected && /javascript/.test(res.headers.get('Content-Type') || '');
const goodPage = res => res.ok && !res.redirected;
let opened = { at: 0 };   // 打開 App 時，頁面和設定檔一起下載，也共用同一個等待時限

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return; // 資料 API 一律走網路
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const fonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!sameOrigin && !fonts) return;
  if (url.searchParams.has('b')) return; // 版本檢查：直接走網路，不放快取

  if (fonts) { e.respondWith(font(e, req, url)); return; }

  if (url.pathname.endsWith('/config.js')) {
    const now = Date.now(), soon = now - opened.at < 5000 && opened.config, until = soon ? opened.at + SLOW : now + SLOW;
    opened.config = null;
    e.respondWith(newest(soon || download(e, req.url, './config.js', goodScript), './config.js', goodScript, until));
    return;
  }
  // 頁面：只有首頁存成 index.html；說明頁各自存；登入回呼頁不存
  if (req.mode === 'navigate') {
    const p = url.pathname, home = p.endsWith('/') || p.endsWith('/index.html'), noCache = p.endsWith('/auth.html');
    const key = home ? './index.html' : url.origin + p, opt = { credentials: 'same-origin' };
    const offline = () => new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><p style="font:16px system-ui;padding:24px">目前沒有網路，連上後再打開這一頁。<br><a href="./">回到 Maneki Neko</a></p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    if (noCache) { e.respondWith(fetch(req.url, { cache: 'no-cache', ...opt }).catch(offline)); return; }
    const now = Date.now();
    if (home) opened = { at: now, config: download(e, new URL('./config.js', self.registration.scope).href, './config.js', goodScript) };
    e.respondWith(newest(download(e, req.url, key, goodPage, opt), key, goodPage, now + SLOW).catch(offline));
    return;
  }

  // 其他檔案：先用快取，背景更新
  e.respondWith(stored(VERSION, req).then(hit => {
    const net = fetch(req).then(res => { if (res.ok) e.waitUntil(keep(VERSION, req, res.clone())); return res; });
    if (!hit) return net;
    e.waitUntil(net.catch(() => {}));
    return hit;
  }));
});

// 字型檔的網址就帶版本，存好就不再下載。字型的樣式表會擋住畫面，還沒存好時最多等一下，先用手機內建的字型
async function font(e, req, url) {
  const hit = await stored(FONTS, req), sheet = url.hostname === 'fonts.googleapis.com';
  if (hit && !sheet) return hit;
  const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') e.waitUntil(keep(FONTS, req, res.clone())); return res; });
  e.waitUntil(net.catch(() => {}));
  if (hit) return hit;
  if (!sheet) return net;
  const res = await Promise.race([net.catch(() => null), later(SLOW * 1.5)]);
  return res || new Response('', { headers: { 'Content-Type': 'text/css' } });
}
