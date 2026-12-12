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
        '  绿框=画布实际位置  黄角=屏幕四角';
      if (t !== last) { bar.textContent = t; last = t; }
    }
    window.__FIELD_DRAW = draw;
    setInterval(draw, 300);
    window.addEventListener('resize', draw);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', draw);

    /* 点一下，报"水包出现在画面的百分之几" */
    var before = null;
    cv.addEventListener('pointerdown', function () {
      var S = window.FLUID_STATE;
      if (!S || !S.sim) return;
      before = Float32Array.from(S.sim.H);
      setTimeout(function () {
        var sim = S.sim, H = sim.H, nx = sim.nx, ny = sim.ny;
        var bk = -1, bd = 0;
        for (var i = 0; i < H.length; i++) {
          var d = H[i] - before[i];
          if (d > bd) { bd = d; bk = i; }
        }
        if (bk < 0) return;
        var cx = ((bk % nx) + 0.5) / nx, cy = (((bk / nx) | 0) + 0.5) / ny;
        bar.textContent += '\n水包出现在 ' + (cx * 100).toFixed(1) + '% , ' + (cy * 100).toFixed(1) + '%';
      }, 500);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 400); });
  else setTimeout(boot, 400);
})();
