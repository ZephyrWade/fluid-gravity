/* 倾斜流体 —— 离线缓存 */
var CACHE = 'fluid-gravity-v24';
var ASSETS = [
  './',
  './index.html',
  './mobile-fix.js',
  './field-probe.js',
  './diag.html',
  './diag.js',
  './snap.html',
  './snap.js',
  './probe.html',
  './probe.js',
  './fluid-core.js',
  './longtest.js',
  './collapse.js',
  './app.js',
  './render3d.js',
  './r_frag.js',
  './r_frag_glsl.js',
  './vendor/three.module.js',
  './manifest.webmanifest',
  './icon.svg'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) { return k === CACHE ? null : caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

/* 网络优先、缓存兜底。
 * 原来是缓存优先：更新部署上去以后，老用户会一直看到旧版本，
 * 必须自己清缓存才能拿到新版（这一轮改版就踩到了）。
 * 现在每次先要网络，拿到就顺手更新缓存；离线时才用缓存。 */
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  if (e.request.url.indexOf(self.location.origin) !== 0) return;
  e.respondWith(
    fetch(e.request).then(function (res) {
      if (res && res.status === 200 && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copy); }).catch(function () { });
      }
      return res;
    }).catch(function () {
      return caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
        return hit || caches.match('./index.html');
      });
    })
  );
});
