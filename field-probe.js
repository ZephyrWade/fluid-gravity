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

    var last = '';
    function draw() {
      var r = cv.getBoundingClientRect();
      box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
      box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
      var vv = window.visualViewport;
      var S = window.FLUID_STATE;
      var t = '屏幕 ' + screen.width + 'x' + screen.height + ' dpr ' + px(window.devicePixelRatio) + '\n' +
        '布局视口 ' + window.innerWidth + 'x' + window.innerHeight +
        '  视觉视口 ' + (vv ? px(vv.width) + 'x' + px(vv.height) + ' scale ' + px(vv.scale) : '无') + '\n' +
        '画布 rect ' + [px(r.left), px(r.top), px(r.width), px(r.height)].join(',') +
        '  CSS ' + cv.style.width + 'x' + cv.style.height + '\n' +
        '水盆 ' + (S && S.sim ? S.sim.W + 'x' + S.sim.Hh : '?') +
        '  绿框=画布实际位置  黄角=屏幕四角\n' +
        '重力 ' + (S && S.g ? (S.g.x / 9.81).toFixed(2) + ' , ' + (S.g.y / 9.81).toFixed(2) +
          '（真实 g/9.8，竖拿时第二项约 0.34）' : '?');
      if (t !== last) { bar.textContent = t; last = t; }
    }
    window.__FIELD_DRAW = draw;
    setInterval(draw, 300);
    window.addEventListener('resize', draw);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', draw);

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
        if (best < 0) { bar.textContent += '\n' + head + ' → 附近没找到水包（画面可能对不上）'; return; }
        var cx = ((best % nx) + 0.5) / nx, cy = (((best / nx) | 0) + 0.5) / ny;
        var off = Math.sqrt(bestD) * (sim.hx || 9);
        bar.textContent += '\n' + head + ' → 水包出现在 ' + (cx * 100).toFixed(1) + '% , ' +
          (cy * 100).toFixed(1) + '%（差 ' + off.toFixed(0) + 'px）';
      }, 400);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 400); });
  else setTimeout(boot, 400);
})();
