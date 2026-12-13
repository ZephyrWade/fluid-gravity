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
  /* 一帧内可能连来好几个 apply（resize + 视觉视口 + 轮询），合并成一次，
   * 否则每一轮都往上叠 clearance，画布会越压越扁。 */
  var pending = 0, queued = false;
  window.__MVF_BOX = vvBox;   // 调试：直接看它给屏幕框算成了多大
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; apply(0); });
  }
  /* resize()（app.js）恢复画布尺寸之后必须重新算一次 —— 否则画布永远是满屏、
   * 视野永远是"未校正"，水就照着满屏那套画。单独留一个不走合并的入口，
   * 因为 resize 之后同一帧里可能还有别的 apply 在排队，合并会把这一次吞掉。 */
  window.__MVF_FORCE = function () {
    queued = false;
    if (pending) { clearTimeout(pending); pending = 0; }
    try { apply(0); } catch (e) { }
  };
  function apply(n) {
    n = n || 0;
    var cv = document.getElementById('c');
    if (!cv) return;
    var want = vvBox();
    /* 键盘弹出时视觉视口会缩成一小条：这时候别跟着缩，否则画面会突变 */
    if (want.h < window.innerHeight * 0.55) return;
    var r = cv.getBoundingClientRect();
    /* —— 浏览器栏压住的那一截 ——
     * 安卓浏览器/App 内置内核常有"工具栏算进了布局视口"的情况：
     * visualViewport 读到的高度是 734，可真正露出来的屏幕只有不到 684，
     * 画布（fixed，top:0）就从屏幕顶上开始铺 —— 下半截被工具栏盖住，
     * 看上去就是"整个画面往下坠、上面一截是空的"。
     * 这里量出"浏览器栏真正占多高"：屏幕高度 − 露出来的底边。
     * 屏幕高度用"最大 innerHeight"兜底（安卓上它不含工具栏）。
     * 连屏幕高度都不降的浏览器（Chrome 的 toolbar 模式）里，
     * 视觉视口 / 布局视口就是它露出来的全部高度，clearance = 0，不会误伤。 */
    var maxIH = 0;
    try {
      /* 屏幕高度 = 不可伸缩的视口单位（安卓里 dvh/svh/lvh = 可视区**不含**动态工具栏，
       * 也就是物理屏幕高度）。取不到就退回"见过的最大的 innerHeight"。 */
      var m = window.matchMedia ? window.matchMedia('(height: 100lvh)') : null;
      if (m && m.matches && window.innerHeight > 0) { maxIH = window.innerHeight; }
      if (!(maxIH > window.innerHeight)) maxIH = parseInt(sessionStorage.getItem('mvfMaxIH') || '0', 10) || 0;
      if (window.innerHeight > maxIH) { maxIH = window.innerHeight; sessionStorage.setItem('mvfMaxIH', String(maxIH)); }
    } catch (e) { maxIH = window.innerHeight; }
    var vvTop = (window.visualViewport && window.visualViewport.offsetTop) || 0;
    var vvH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    var clear = 0;
    if (maxIH > vvH + 1) clear = maxIH - (vvTop + vvH);
    if (clear > maxIH * 0.35) clear = 0;
    var wantTop = (want.t || 0) + clear;
    /* 用裁切而不是缩放：画布真实尺寸保持屏幕比例 1:1，只把底边多出来的
     * 那一截藏到浏览器栏后面（现在被看见的那块就是完整的屏幕）。 */
    var wantW = want.w, wantH = Math.max(120, window.innerHeight - wantTop);
    window.__MVF_LAST = [window.innerWidth, window.innerHeight, vvH, maxIH, clear, wantTop, wantW, wantH, r.top];
    /* —— 不能叠着修 ——
     * 画布是 position:fixed：left/top 直接就是屏幕位置，直接设成期望值。
     * 以前是"拿当前渲染位置反推 + 每轮抵消"，可同时 resize() 每 250ms 把
     * 样式写回满屏，两边打架，顶边就被一段段往下推（0 → 272 → 544…），
     * 探针截图里"忽而贴顶、忽而掉下去"就是这个。 */
    var left = want.l, top = wantTop;
    offX = 0; offY = 0;
    if (Math.abs(r.width - wantW) < 1.5 && Math.abs(r.height - wantH) < 1.5 &&
        Math.abs(r.left - left) < 1.5 && Math.abs(r.top - top) < 1.5) {
      publish(wantW, wantH, left, top);
      return;
    }
    /* 浏览器实际把"设进去的尺寸"渲染成了多少。差 0.4% 以内就是取整/
     * 亚像素，不动它 —— 否则校正会自己滚过头，画面越修越小。 */
    var tw = lastCW > 0 ? wantW / lastCW : 1;
    var th = lastCH > 0 ? wantH / lastCH : 1;
    lastFix.w = Math.abs(tw - 1) > 0.004 ? lastFix.w * tw : 1;
    lastFix.h = Math.abs(th - 1) > 0.004 ? lastFix.h * th : 1;
    lastFix.w = Math.max(0.5, Math.min(3, lastFix.w));
    lastFix.h = Math.max(0.5, Math.min(3, lastFix.h));
    var cw = wantW * lastFix.w;
    var ch = wantH * lastFix.h;
    lastCW = cw; lastCH = ch;
    cv.style.width = cw.toFixed(2) + 'px';
    cv.style.height = ch.toFixed(2) + 'px';
    cv.style.left = left.toFixed(2) + 'px';
    cv.style.top = top.toFixed(2) + 'px';
    /* 挂出来给 app.js：它按这个把水和相机一起"缩小 + 平移"到那块视野里。
     * 水盆坐标仍是 innerWidth × innerHeight（物理网格不重建），
     * 只是屏幕上用的是一块更大的画布。
     * 这里传的是**屏幕在画布坐标里**的位置和尺寸：
     * 画布宽 cw 对应屏幕宽 want.w，左上角 (left, top) 是屏幕在画布中的位置。 */
    publish(wantW, wantH, left, top);
    if (n < 4) setTimeout(function () { apply(n + 1); }, 30);
  }
  function publish(w, h, left, top) {
    window.__MVF_STATE = { w: w, h: h, left: left, top: top };
    if (window.FLUID_VIEWPORT_SYNC) window.FLUID_VIEWPORT_SYNC(w, h, left, top, window.__MVF_STATE);
  }

  window.__MVF_APPLY = schedule;
  window.__MVF_RESTORE = function(){ try { sessionStorage.removeItem('mvfMaxIH'); } catch(e){} };
  /* 最近一次判定的全部输入，给探针 HUD 直接显示（不再靠我猜） */
  window.__MVF_LAST = null;
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', function () { setTimeout(schedule, 60); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', schedule);
    window.visualViewport.addEventListener('scroll', schedule);
  }
  function poll() { schedule(); setTimeout(poll, 500); }
  setTimeout(poll, 300);
})();
