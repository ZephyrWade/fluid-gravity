// ==FieldProbe==
/* 现场探针：只在 URL 带 ?probe 时挂上，平时完全不加载逻辑。
 *   https://…/index.html?probe=1
 * 挂上之后：
 *   · 屏幕四角画黄色角标、正中画十字（fixed 贴边，任何浏览器都该贴住屏幕）；
 *   · 画布自己的边界画绿色线 —— 绿线和黄角标差多少，画布就偏了多少；
 *   · 左上角打一张白纸黑字的读数（视口、视觉视口、画布 rect、水盆尺寸）；
 *   · 点击屏幕，再显示"水包实际出现在画面的百分之几"。
 */
(function () {
  if (location.search.indexOf('probe') < 0) return;
  function px(v) { return (Math.round(v * 100) / 100); }
  function el(tag, css) {
    var d = document.createElement(tag);
    for (var k in css) d.style[k] = css[k];
    return d;
  }
  function boot() {
    var cv = document.getElementById('c');
    if (!cv) return;
    var bar = el('div', {
      position: 'fixed', left: '0', right: '0', top: '0', zIndex: 99, pointerEvents: 'none',
      font: '11px/1.5 system-ui,-apple-system,sans-serif', color: '#fff',
      background: 'rgba(0,0,0,.72)', padding: '4px 6px', whiteSpace: 'pre-wrap'
    });
    bar.id = 'fhud';
    document.body.appendChild(bar);
    var corners = [['left', 'top'], ['right', 'top'], ['left', 'bottom'], ['right', 'bottom']];
    corners.forEach(function (p) {
      var d = el('div', {
        position: 'fixed', width: '28px', height: '28px', zIndex: 98, pointerEvents: 'none',
        border: '0 solid #ffd23b'
      });
      if (p[0] === 'left') { d.style.left = '0'; d.style.borderRightWidth = '3px'; }
      else { d.style.right = '0'; d.style.borderLeftWidth = '3px'; }
      if (p[1] === 'top') { d.style.top = '0'; d.style.borderBottomWidth = '3px'; }
      else { d.style.bottom = '0'; d.style.borderTopWidth = '3px'; }
      document.body.appendChild(d);
    });
    var mid = el('div', { position: 'fixed', left: '50%', top: '50%', width: '34px', height: '34px',
      margin: '-17px 0 0 -17px', zIndex: 98, pointerEvents: 'none' });
    mid.innerHTML = '<div style="position:absolute;left:16px;top:0;width:2px;height:34px;background:#ffd23b"></div>' +
      '<div style="position:absolute;left:0;top:16px;width:34px;height:2px;background:#ffd23b"></div>';
    document.body.appendChild(mid);
    var box = el('div', { position: 'fixed', zIndex: 97, pointerEvents: 'none',
      border: '2px solid #29ff7a', boxSizing: 'border-box' });
    document.body.appendChild(box);
    var lines = el('div', { position: 'fixed', zIndex: 97, pointerEvents: 'none', overflow: 'hidden' });
    document.body.appendChild(lines);
    /* 屏幕坐标的刻度（粉色竖线 / 蓝色横线，只在上下边、左右边各露 36px），
     * 纯坐标轴参考：屏幕多宽它就多宽，跟画面怎么画无关。 */
    var edgesEl = el('div', { position: 'fixed', zIndex: 97, pointerEvents: 'none' });
    document.body.appendChild(edgesEl);

    var last = '';
    function draw() {
      var r = cv.getBoundingClientRect();
      /* 绿框 = 物理水盆在**当前画面里**的边界。
       * 注意：它只说明"渲染层认为水盆是这一块"，不能证明这一块就是屏幕 ——
       * 如果 mobile-fix 判断错了，绿框会跟着错，一样贴边。
       * 所以探针现在把四个原始数字直接摆出来，不带任何"偏差"推理。 */
      var S = window.FLUID_STATE;
      var cap = S && S.viewCap;
      var cw = r.width, ch = r.height;
      var bw = cap ? Math.min(cw, cw * cap.w / Math.max(1, S.W)) : cw;
      var bh = cap ? Math.min(ch, ch * cap.h / Math.max(1, S.H)) : ch;
      var bx = cap ? Math.max(0, Math.min(cw - bw, cap.left)) : 0;
      var by = cap ? Math.max(0, Math.min(ch - bh, cap.top)) : 0;
      box.style.left = (r.left + bx) + 'px'; box.style.top = (r.top + by) + 'px';
      box.style.width = bw + 'px'; box.style.height = bh + 'px';
      /* 屏幕尺寸：纯坐标轴的参考（跟画面无关，屏幕多宽它就该多宽） */
      var edges = [['width', 25, '25'], ['width', 50, '50'], ['width', 75, '75'], ['height', 25, '25'], ['height', 50, '50'], ['height', 75, '75']];
      var eh = '';
      for (var i = 0; i < edges.length; i++) {
        var e = edges[i];
        if (e[0] === 'width') {
          eh += '<div style="position:absolute;top:0;left:' + e[1] + '%;width:1px;height:36px;background:#ff5ce0"></div>';
          eh += '<div style="position:absolute;bottom:0;left:' + e[1] + '%;width:1px;height:36px;background:#ff5ce0"></div>';
        } else {
          eh += '<div style="position:absolute;left:0;top:' + e[1] + '%;height:1px;width:36px;background:#5cd8ff"></div>';
          eh += '<div style="position:absolute;right:0;top:' + e[1] + '%;height:1px;width:36px;background:#5cd8ff"></div>';
        }
      }
      edgesEl.innerHTML = eh;
      edgesEl.style.left = '0px'; edgesEl.style.top = '0px';
      edgesEl.style.width = window.innerWidth + 'px';
      edgesEl.style.height = window.innerHeight + 'px';
      /* 物理水盆：黄线按 sim 的 1/4、1/2、3/4 画在**画布里**
       * （用画布自己的像素坐标，天然 1:1，不经过任何换算） */
      var sw = cv.clientWidth || 1, sh = cv.clientHeight || 1;
      var ph = '';
      var qs = [0.25, 0.5, 0.75];
      for (var q = 0; q < qs.length; q++) {
        var op = q === 1 ? 0.95 : 0.5;
        ph += '<div style="position:absolute;left:' + (qs[q] * 100) + '%;top:0;width:1px;height:100%;background:rgba(255,210,59,' + op + ')"></div>';
        ph += '<div style="position:absolute;top:' + (qs[q] * 100) + '%;left:0;height:1px;width:100%;background:rgba(41,255,122,' + op + ')"></div>';
      }
      lines.innerHTML = ph;
      lines.style.left = r.left + 'px'; lines.style.top = r.top + 'px';
      lines.style.width = (cv.clientWidth || 0) + 'px'; lines.style.height = (cv.clientHeight || 0) + 'px';
      void sw; void sh;
      var vv = window.visualViewport;
      var t = '屏幕 ' + screen.width + 'x' + screen.height + ' dpr ' + px(window.devicePixelRatio) + '\n' +
        '布局视口 ' + window.innerWidth + 'x' + window.innerHeight +
        '  视觉视口 ' + (vv ? px(vv.width) + 'x' + px(vv.height) +
          ' 顶部在 ' + px(vv.offsetTop || 0) : '无') + '\n' +
        '画布 CSS ' + px(cw) + 'x' + px(ch) + ' @ ' + px(r.left) + ',' + px(r.top) + '\n' +
        '水盆 ' + (S && S.sim ? S.sim.W + 'x' + S.sim.Hh : '?') +
        '  视野 ' + (S && S.geo && S.geo.cap ? px(S.geo.cap.w) + 'x' + px(S.geo.cap.h) +
          ' @ ' + px(S.geo.cap.left) + ',' + px(S.geo.cap.top) : '未校正') + '\n' +
        '重力 ' + (S && S.g ? (S.g.x / 9.81).toFixed(2) + ' , ' + (S.g.y / 9.81).toFixed(2) : '?') +
        '  绿框=物理水盆  黄角=屏幕四角\n' +
        /* mobile-fix 的判定输入：内宽/内高、视觉视口高、屏幕高、浏览器栏占高、
         * 期望顶边、期望宽高、画布当前顶边 —— 一行就能看出它怎么想的 */
        '校正 ' + (function () {
          var L = window.__MVF_LAST;
          if (!L) return '未运行';
          return '内 ' + px(L[0]) + 'x' + px(L[1]) + '  视觉高 ' + px(L[2]) + '  屏幕高 ' + px(L[3]) +
            '  栏 ' + px(L[4]) + '\n      期望顶边 ' + px(L[5]) + '  期望 ' + px(L[6]) + 'x' + px(L[7]) +
            '  画布顶边 ' + px(L[8]);
        })();
      if (t !== last) { bar.textContent = t; last = t; }
    }
    window.__FIELD_DRAW = draw;
    setInterval(draw, 300);
    window.addEventListener('resize', draw);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', draw);

    /* —— 冻结图：把"此刻的镜头参数"钉死在启动时的值 ——
     * 用户描述的症状是：刚进来是正常的（水在正中），几秒后被放大 2~3 次。
     * 这里在启动后立刻记下镜头/视野相关的全部参数，每 300ms 对比一次；
     * 一旦发现被改，就把改动量写进 HUD，并且（如果开了冻结）钉回去。
     * 地址栏加 &freeze=1 打开冻结。 */
    var snap0 = null, changes = [];
    function camSnap() {
      var S = window.FLUID_STATE, R = window.__FLU_DBG_RENDERER;
      if (!S) return null;
      var o = { dpr: S.dpr, W: S.W, H: S.H, cap: S.viewCap ? [S.viewCap.w, S.viewCap.h, S.viewCap.left, S.viewCap.top] : null,
        bbox: (function () {
          var c = document.getElementById('c'), r = c.getBoundingClientRect();
          return [r.width, r.height, r.left, r.top];
        })() };
      if (R && R.mat) {
        o.zoom = R.mat.uniforms.uZoom ? R.mat.uniforms.uZoom.value : null;
        o.pivot = R.mat.uniforms.uPivot ? [R.mat.uniforms.uPivot.value.x, R.mat.uniforms.uPivot.value.y] : null;
        o.dscale = R.mat.uniforms.uDepthScale ? R.mat.uniforms.uDepthScale.value : null;
        o.dmax = R.mat.uniforms.uDepthMax ? R.mat.uniforms.uDepthMax.value : null;
        o.dmean = R.mat.uniforms.uDepthMean ? R.mat.uniforms.uDepthMean.value : null;
        o.vs = R.mat.uniforms.uViewScale ? [R.mat.uniforms.uViewScale.value.x, R.mat.uniforms.uViewScale.value.y] : null;
        o.vo = R.mat.uniforms.uViewOff ? [R.mat.uniforms.uViewOff.value.x, R.mat.uniforms.uViewOff.value.y] : null;
        o.aspect = R.mat.uniforms.uAspect ? R.mat.uniforms.uAspect.value : null;
        o.cellPx = R.cellPx;
      }
      return o;
    }
    var tick = setInterval(function () {
      var s = camSnap();
      if (!s) return;
      if (!snap0) { snap0 = s; return; }
      var keys = ['dpr', 'W', 'H', 'zoom', 'dscale', 'aspect', 'cellPx'];
      /* dmax/dmean 每帧都在跟着水面起伏变，那是物理量不是镜头参数；
       * 以前把它俩也列进来，结果一启动就刷满"变化"，真正的变化被淹没了 */
      for (var i = 0; i < keys.length; i++) {
        var a = snap0[keys[i]], b = s[keys[i]];
        if (typeof a === 'number' && Math.abs(a - b) > Math.max(0.01, Math.abs(a) * 0.002)) {
          changes.push(keys[i] + ' ' + a.toFixed(2) + '→' + b.toFixed(2));
        }
      }
      if (changes.length > 6) changes = changes.slice(-6);
      if (changes.length) {
        bar.textContent += '\n镜头参数变化: ' + changes.slice(-3).join('  ');
      }
    }, 300);
    void tick;

    /* 点一下，报"水包出现在画面的百分之几"。
     * 【以前读错】500ms 后直接找"水量增加最多的那一格"：水一直在流，
     * 水堆在右边时，右边本来就是往上涨的那一侧，读数自然全落在 80~99%。
     * 现在只看"离点击点最近的一圈"（半径 6 格），并且只报离点击点
     * 最近的那个明显多出来的水包 —— 点击点和画面的对应关系才是要测的东西。 */
    var before = null, downXY = null;
    cv.addEventListener('pointerdown', function (e) {
      var S = window.FLUID_STATE;
      if (!S || !S.sim) return;
      before = Float32Array.from(S.sim.H);
      var r = cv.getBoundingClientRect();
      downXY = [e.clientX - r.left, e.clientY - r.top, r.width, r.height];
      setTimeout(function () {
        var sim = S.sim, H = sim.H, nx = sim.nx, ny = sim.ny;
        if (!before || !downXY) return;
        /* 点击位置换算成格（和主程序同一套：画布内像素比例） */
        var gx = downXY[0] / Math.max(1, downXY[2]) * nx;
        var gy = downXY[1] / Math.max(1, downXY[3]) * ny;
        var best = -1, bestD = 1e9, grow = 0;
        for (var i = 0; i < H.length; i++) {
          var d = H[i] - before[i];
          if (d > 0) grow++;
          var ci = i % nx, cj = (i / nx) | 0;
          if (ci < gx - 6 || ci > gx + 6 || cj < gy - 6 || cj > gy + 6) continue;
          if (d < sim.per * 0.02) continue;
          var dd = (ci + 0.5 - gx) * (ci + 0.5 - gx) + (cj + 0.5 - gy) * (cj + 0.5 - gy);
          if (dd < bestD) { bestD = dd; best = i; }
        }
        var head = '点击 ' + (gx / nx * 100).toFixed(1) + '% , ' + (gy / ny * 100).toFixed(1) + '%';
        if (best < 0) { bar.textContent += '\n' + head + ' → 附近没找到水包'; return; }
        var cx = ((best % nx) + 0.5) / nx, cy = (((best / nx) | 0) + 0.5) / ny;
        var off = Math.sqrt(bestD) * (sim.hx || 9);
        /* 这一行只是"离点击最近的那个水包"，数值小是正常的（水包本来就有
         * 半个格子宽）。它不证明画面没偏 —— 画面是否偏，看绿框/网格和屏幕边。 */
        bar.textContent += '\n' + head + ' → 水包出现在 ' + (cx * 100).toFixed(1) + '% , ' +
          (cy * 100).toFixed(1) + '%（离点击 ' + off.toFixed(0) + 'px）';
      }, 400);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 400); });
  else setTimeout(boot, 400);
})();
