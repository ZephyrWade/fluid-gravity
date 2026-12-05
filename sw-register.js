/* 离线缓存（仅 https / localhost 下生效；file:// 打开时自动跳过） */
(function () {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js').catch(function () { });
  });
})();
