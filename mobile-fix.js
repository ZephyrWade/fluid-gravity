// ==MobileViewportFix==
/* =============================================================
 *  手机视口修正（治"手机上画布放大一点、往左下偏；电脑上没事"）
 *
 *  【为什么会这样】画布是 position:fixed + left/top:0 铺满**布局视口**
 *  （innerWidth/innerHeight）。电脑没有动态工具栏、不会 pinch 缩放，
 *  所以正好铺满。手机不一样：
 *    · 地址栏/工具栏收起、展开时，布局视口本身会跳，固定元素在动画期间
 *      的位置和最终位置对不上（看起来就是"先居中、后来放大偏左下"）；
 *    · 有的内核（WebView、部分 Android 浏览器工具栏）会给固定元素
 *      加一点内边距或偏移，fixed 元素就不再贴着屏幕边；
 *    · visualViewport.scale ≠ 1 时（pinch、字号自动放大），fixed 元素
 *      按布局视口铺开，视觉上就被放大、并偏向一边。
 *
 *  【做法】不猜浏览器怎么算，直接**量**：
 *    每 0.5 秒（外加所有 resize / 视觉视口事件）读一次画布实际的
 *    rect，和 visualViewport（真正看得见的那块屏幕）比。对不上就按
 *    "差多少补多少"反设宽高和 left/top，两轮就收敛，而且和浏览器
 *    到底加了哪种偏移无关。工具栏一收一放，画面立刻跟回屏幕。
 * ============================================================= */
(function () {
  if (window.__MVF_ON__) return;
  window.__MVF_ON__ = true;
  document.documentElement.setAttribute('data-mvf', '1');

  var vvBoxCache = null;
  function vvBox() {
    var vv = window.visualViewport;
    if (!vv) return { l: 0, t: 0, w: window.innerWidth, h: window.innerHeight };
    var box = { l: vv.offsetLeft || 0, t: vv.offsetTop || 0, w: vv.width, h: vv.height };
    /* 这块"看得见的屏幕"必须落在布局视口里。上有站内标签栏、地址栏等"浏览器
     * 自己画的条"时，布局视口会把它们的高度也算了进去 —— 安卓浏览器很常见：
     * 布局视口 393x871，真正露出来的只有下面 684。这时候：
     *   · 高度按布局视口建的 → 水盆比露出来的屏幕高，底部会被浏览器栏挡住；
     *   · 余下的那一块又在顶上，画面整体就被顶成"偏到右上、下半截看不见"。
     * 所以这里只认落在布局视口内的那块，并把画布精确摆到它的位置上。 */
    var iw = window.innerWidth, ih = window.innerHeight;
    if (box.t + box.h > ih + 1) box.h = Math.max(50, ih - box.t);
    if (box.t < 0) box.t = 0;
    if (box.l + box.w > iw + 1) box.w = Math.max(50, iw - box.l);
    return box;
  }

  var lastFix = { w: 1, h: 1 };
  var lastCW = 0, lastCH = 0;
  /* 浏览器给固定元素加的那点偏移（有的内核会有）：量一次，之后一直抵消它 */
  var offX = 0, offY = 0;
  window.__MVF_RESET = function () { lastFix = { w: 1, h: 1 }; lastCW = 0; lastCH = 0; offX = 0; offY = 0; };
  function apply(n) {
    n = n || 0;
    var cv = document.getElementById('c');
    if (!cv) return;
    var want = vvBox();
    /* 键盘弹出时视觉视口会缩成一小条：这时候别跟着缩，否则画面会突变 */
    if (want.h < window.innerHeight * 0.55) return;
    var r = cv.getBoundingClientRect();
    if (Math.abs(r.width - want.w) < 1.5 && Math.abs(r.height - want.h) < 1.5 &&
        Math.abs(r.left - want.l) < 1.5 && Math.abs(r.top - want.t) < 1.5) return;
    /* 浏览器实际把"设进去的尺寸"渲染成了多少。差 0.4% 以内就是取整/
     * 亚像素，不动它 —— 否则校正会自己滚过头，画面越修越小。 */
    var tw = lastCW > 0 ? want.w / lastCW : 1;
    var th = lastCH > 0 ? want.h / lastCH : 1;
    lastFix.w = Math.abs(tw - 1) > 0.004 ? lastFix.w * tw : 1;
    lastFix.h = Math.abs(th - 1) > 0.004 ? lastFix.h * th : 1;
    lastFix.w = Math.max(0.5, Math.min(3, lastFix.w));
    lastFix.h = Math.max(0.5, Math.min(3, lastFix.h));
    var cw = want.w * lastFix.w;
    var ch = want.h * lastFix.h;
    lastCW = cw; lastCH = ch;
    /* 位置：保持"当前渲染位置 - 期望位置"这个**固定量**去抵消。
     * 直接每帧都往反方向挪，浏览器再把它挪回去，就会来回抖。 */
    var dr = r.left - want.l, dt = r.top - want.t;
    if (Math.abs(dr - offX) > 1) offX = dr;
    if (Math.abs(dt - offY) > 1) offY = dt;
    var left = want.l - offX;
    var top = want.t - offY;
    cv.style.width = cw.toFixed(2) + 'px';
    cv.style.height = ch.toFixed(2) + 'px';
    cv.style.left = left.toFixed(2) + 'px';
    cv.style.top = top.toFixed(2) + 'px';
    /* 挂出来给 app.js：它按这个把水和相机一起"缩小 + 平移"到那块视野里。
     * 水盆坐标仍是 innerWidth × innerHeight（物理网格不重建），
     * 只是屏幕上用的是一块更大的画布。 */
    /* 这里传的是**屏幕在画布坐标里**的位置和尺寸：
     * 画布宽 cw 对应屏幕宽 want.w，左上角 (left, top) 是屏幕在画布中的位置。 */
    window.__MVF_STATE = { w: want.w, h: want.h, left: left, top: top, cvw: cw, cvh: ch };
    if (window.FLUID_VIEWPORT_SYNC) window.FLUID_VIEWPORT_SYNC(want.w, want.h, left, top, want);
    if (n < 4) setTimeout(function () { apply(n + 1); }, 30);
  }

  window.__MVF_APPLY = apply;
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', function () { setTimeout(apply, 60); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', apply);
    window.visualViewport.addEventListener('scroll', apply);
  }
  function poll() { apply(); setTimeout(poll, 500); }
  setTimeout(poll, 300);
})();
