/* =============================================================
 *  longtest.html 专用：满档长按倾斜的回归数据
 *
 *  载入顺序（在 index.html 里排在 app.js **之前**）：
 *    window.__LONGTEST = { steps: [...], fill: 3 } 先设好，
 *    每步 { s: 秒, ax, ay } 表示"把传感器原始值设成 (ax, ay) 保持 s 秒"。
 *    记一次遥测：__LTLOG.push({...})，结束时把 JSON 塞进 #lt-out，
 *    在真实浏览器里粘到 _lt_analyze.py 分析用。
 * ============================================================= */
(function () {
  var CFG = window.__LONGTEST || null;
  if (!CFG) return;
  var log = window.__LTLOG = [];
  var t0 = 0, si = 0, stepEnd = 0;

  function sample(tag) {
    var S = window.FLUID_STATE;
    if (!S || !S.sim) return;
    var s = S.sim, nx = s.nx, ny = s.ny, H = s.H, per = s.per;
    var wet = 0, mx = 0, sum = 0;
    for (var i = 0; i < H.length; i++) { var d = H[i] / per; if (d > 0.02) wet++; if (d > mx) mx = d; sum += d; }
    /* 四边内侧 3 圈里"湿格"的比例：0 = 边上没水 */
    var rimWet = 0, rimAll = 0;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var rib = Math.min(i, nx - 1 - i, j, ny - 1 - j);
        if (rib > 2) continue;
        rimAll++;
        if (H[j * nx + i] / per > 0.02) rimWet++;
      }
    }
    var o = {
      tag: tag, t: +(performance.now() / 1000).toFixed(2),
      gx: +S.g.x.toFixed(2), gy: +S.g.y.toFixed(2),
      rawx: +S.raw.x.toFixed(1), rawy: +S.raw.y.toFixed(1),
      tan: +(s.tan || 0).toFixed(3), normG: +(s.normG || 0).toFixed(3),
      proAmp: +(s.proAmp || 0).toFixed(1), imbal: +(s._imbal || 0).toFixed(3),
      wet: wet, rimWet: rimAll ? +(rimWet / rimAll).toFixed(3) : 0,
      maxD: +mx.toFixed(1), sumD: +(sum / (nx * ny)).toFixed(2),
      fill: s.fill, V0: +(s.V0 || 0).toFixed(0), cell: +s.hx.toFixed(2),
      fps: +(S.frameMs ? 1000 / S.frameMs : 0).toFixed(0),
      dpr: S.dpr, W: S.W, Hh: S.H
    };
    if (window.__FLU_DBG_RENDERER && window.__FLU_DBG_RENDERER.debugInfo) {
      var d = window.__FLU_DBG_RENDERER.debugInfo();
      o.zoom = d.zoom; o.pivot = d.pivot; o.focus = d.focus; o.cellPx = d.cellPx;
    }
    log.push(o);
  }

  /* 开工前先把档位设好，并且让 sensor 走"我们没有权限"的分支：
   * app.js 只在用户点屏幕时才 requestSensor，这里直接调起监听。 */
  function boot() {
    var S = window.FLUID_STATE;
    if (!S || !S.sim) { setTimeout(boot, 200); return; }
    S.auto = false; S.calib.x = 0; S.calib.y = 0;
    var btns = document.querySelectorAll('#fillg button[data-v]');
    if (btns[CFG.fill != null ? CFG.fill : 3]) btns[CFG.fill != null ? CFG.fill : 3].click();
    if (window.__LT_SHOOT) window.__LT_SHOOT = true;
    t0 = performance.now();
    stepEnd = CFG.steps[0].s * 1000;
    sample('start');
    var frame = 0;
    (function tick() {
      requestAnimationFrame(tick);
      var el = performance.now() - t0;
      while (si < CFG.steps.length && el >= stepEnd) {
        si++;
        if (si < CFG.steps.length) stepEnd += CFG.steps[si].s * 1000;
      }
      if (si >= CFG.steps.length) {
        if (!window.__LT_DONE) { window.__LT_DONE = 1; sample('end'); finish(); }
        return;
      }
      var st = CFG.steps[si];
      S.raw.x = st.ax; S.raw.y = st.ay;
      if ((frame++ % 30) === 0) sample('s' + si);
    })();
  }

  function finish() {
    var out = document.getElementById('lt-out');
    if (out) out.textContent = JSON.stringify(log);
  }

  window.addEventListener('load', function () { setTimeout(boot, 300); });
})();
