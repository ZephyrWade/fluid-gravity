/* =============================================================
 *  app.js — 倾斜流体 · 浏览器端
 *  传感器采集 / Marching-Squares 液面渲染 / 点击交互 / 控制面板 / 全屏
 *  物理都在 fluid-core.js 里，本文件不碰流体方程。
 * ============================================================= */
(function () {
  'use strict';

  var FC = window.FluidCore;
  if (!FC) {
    document.body.innerHTML = '<p style="color:#fff;padding:2em">缺少 fluid-core.js</p>';
    return;
  }
  var MATERIALS = FC.MATERIALS, PALETTES = FC.PALETTES;

  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d', { alpha: false });
  var ui = document.getElementById('ui');
  var hint = document.getElementById('hint');

  /* ------------------------------------------------------------
   *  状态
   * ---------------------------------------------------------- */
  var S = {
    W: 0, H: 0, dpr: 1,
    mat: 0, pal: 0,
    sim: null,
    sensorKind: '',
    raw: { x: 0, y: 9.81 },
    smooth: { x: 0, y: 9.81 },
    g: { x: 0, y: 9.81 },
    gy0: 9.81,
    calib: { x: 0, y: 0 },
    auto: false, autoT: 0,
    sensorOk: false,
    sprite: null,
    last: 0, acc: 0,
    splashCap: 1200,
    frameMs: 16.7, slow: 0,
    levels: 20,                 // 液面分多少层
    hintTimer: null
  };
  window.FLUID_STATE = S;

  /* ------------------------------------------------------------
   *  尺寸：竖屏时提示横过来（画面仍可玩）
   * ---------------------------------------------------------- */
  function resize() {
    var vw = Math.max(200, window.innerWidth);
    var vh = Math.max(200, window.innerHeight);
    S.vw = vw; S.vh = vh;
    S.dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    S.W = vw; S.H = vh;
    S.portrait = vh > vw * 1.05;
    document.body.classList.toggle('portrait', S.portrait);

    canvas.width = Math.round(vw * S.dpr);
    canvas.height = Math.round(vh * S.dpr);
    canvas.style.width = vw + 'px';
    canvas.style.height = vh + 'px';

    var oldMat = S.sim ? S.sim.mat : null;
    var oldMode = S.sim ? S.sim.mode : 0;
    var cell = Math.max(6, Math.round(Math.min(vw, vh) / 44));
    S.sim = new FC.FluidSim({
      W: vw, H: vh, cell: cell,
      surface: Math.max(10, Math.min(vw, vh) * 0.085),
      pour: !S.sim
    });
    if (oldMat) S.sim.mat = oldMat;
    if (oldMode) S.sim.reset(oldMode, false);
    S.sim.setMaterial(S.mat);
    buildSprites();
  }

  function buildSprites() {
    var R = 48;
    var c = document.createElement('canvas');
    c.width = c.height = R * 2;
    var g = c.getContext('2d');
    var rg = g.createRadialGradient(R, R, 0, R, R, R);
    rg.addColorStop(0, 'rgba(0,0,0,0.6)');
    rg.addColorStop(0.55, 'rgba(0,0,0,0.2)');
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, R * 2, R * 2);
    S.sprite = c;
    S.spriteR = R;
  }

  /* ------------------------------------------------------------
   *  传感器
   * ---------------------------------------------------------- */
  var listening = false;
  function startListeners() {
    if (listening) return;
    listening = true;
    window.addEventListener('devicemotion', onMotion, { passive: true });
    window.addEventListener('deviceorientation', onOrientation, { passive: true });
  }

  function onMotion(e) {
    var a = e.accelerationIncludingGravity;
    if (!a || (a.x == null && a.y == null)) return;
    S.sensorKind = 'motion';
    /* 传感器坐标（竖屏）：屏幕 x = −a.x，屏幕 y = a.y，屏幕 z = −a.z
     * （a.z 在屏幕正面朝上时约 +9.8，所以屏幕内的“朝外”是 −a.z）。 */
    var az = a.z == null ? null : -a.z;
    S.sensorZ = az;
    feed(-(a.x || 0), a.y || 0, az);
  }

  function onOrientation(e) {
    if (S.sensorKind === 'motion' && S.sensorOk) return;
    if (e.beta == null && e.gamma == null) return;
    S.sensorKind = 'orientation';
    var beta = (e.beta || 0) * Math.PI / 180;
    var gamma = (e.gamma || 0) * Math.PI / 180;
    /* beta 绕屏幕 x 转、gamma 绕屏幕 y 转，世界竖直向量在屏幕坐标里是：
     *   x = −cosβ·sinγ, y = sinβ, z = cosβ·cosγ */
    var gz = 9.81 * Math.cos(beta) * Math.cos(gamma);
    S.sensorZ = gz;
    feed(-9.81 * Math.cos(beta) * Math.sin(gamma), 9.81 * Math.sin(beta), gz);
  }

  function feed(x, y, z) {
    var mag = Math.sqrt(x * x + y * y + (z || 0) * (z || 0));
    S.sensorOk = mag > 2.5 && mag < 45;
    S.raw.x = x; S.raw.y = y; S.raw.z = z;
  }

  var asked = false;
  function requestSensor() {
    if (asked) return Promise.resolve();
    asked = true;
    var p = Promise.resolve();
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        p = p.then(function () { return DeviceMotionEvent.requestPermission(); });
      }
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        p = p.then(function () { return DeviceOrientationEvent.requestPermission().catch(function () { return 'denied'; }); });
      }
    } catch (e) { }
    return p.then(function (r) {
      if (r === 'denied') { showHint('没有传感器权限：可点「自动」观看演示'); return; }
      startListeners();
    }).catch(function () { startListeners(); });
  }

  function computeGravity(dt) {
    if (S.auto) {
      var t = S.autoT;
      var a = Math.sin(t * 0.55) * 1.1 + Math.sin(t * 0.23 + 1.3) * 0.35;
      void a;
      S.g.x = Math.sin(a) * 9.81;
      S.g.y = Math.cos(a) * 9.81;
      return;
    }
    var k = 1 - Math.exp(-14 * dt);
    S.smooth.x += (S.raw.x - S.calib.x - S.smooth.x) * k;
    S.smooth.y += (S.raw.y - S.calib.y - S.smooth.y) * k;
    var hx = S.smooth.x, hy = S.smooth.y;
    var mag = Math.sqrt(hx * hx + hy * hy);
    if (mag > S.gy0) S.gy0 = mag;
    S.gy0 += (9.81 - S.gy0) * 0.0005;
    var gu = Math.max(1.5, Math.min(S.gy0, 12));
    if (mag <= gu) { S.g.x = hx; S.g.y = hy; }
    else { S.g.x = hx / mag * gu; S.g.y = hy / mag * gu; }
    if (!isFinite(S.g.x)) S.g.x = 0;
    if (!isFinite(S.g.y)) S.g.y = gu;
    /* 竖直分量也要平滑，交给物理核判断“手机是平躺还是举着” */
    var z = (typeof S.raw.z === 'number') ? S.raw.z : null;
    if (z == null) S.smooth.z = null;
    else S.smooth.z = (S.smooth.z == null) ? z : S.smooth.z + (z - S.smooth.z) * k;
  }

  /* ------------------------------------------------------------
   *  渲染
   *  Marching Squares 在高度场上取等值线：每层是封闭/开放的曲线集合，
   *  画“厚度”并竖直错开一点，层层叠起来就是有光影的液面。
   * ---------------------------------------------------------- */
  var palCache = { idx: -1, v: null };
  function palette() {
    if (palCache.idx !== S.pal) palCache = { idx: S.pal, v: PALETTES[S.pal] };
    return palCache.v;
  }
  function mix(stops, t) {
    var n = stops.length - 1, c = Math.max(0, Math.min(1, t)) * n;
    var i = Math.min(n - 1, Math.floor(c)), f = c - i;
    var a = stops[i][1], b = stops[i + 1][1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  /* 在深度场 d（每格深度，像素）上取等值线段，写入 out（世界坐标 px） */
  function contours(D, nx, ny, hx, hy, level, out) {
    for (var j = 0; j < ny - 1; j++) {
      for (var i = 0; i < nx - 1; i++) {
        var k = j * nx + i;
        var a = D[k], b = D[k + 1], c = D[k + nx + 1], d = D[k + nx];
        var idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        var x0 = i * hx, y0 = j * hy, x1 = (i + 1) * hx, y1 = (j + 1) * hy;
        var Tx = x0 + (x1 - x0) * ((level - a) / (b - a)), Ty = y0;
        var Rx = x1, Ry = y0 + (y1 - y0) * ((level - b) / (c - b));
        var Bx = x0 + (x1 - x0) * ((level - d) / (c - d)), By = y1;
        var Lx = x0, Ly = y0 + (y1 - y0) * ((level - a) / (d - a));
        switch (idx) {
          case 1: case 14: out.push(Bx, By, Lx, Ly); break;
          case 2: case 13: out.push(Rx, Ry, Bx, By); break;
          case 3: case 12: out.push(Rx, Ry, Lx, Ly); break;
          case 4: case 11: out.push(Tx, Ty, Rx, Ry); break;
          case 6: case 9: out.push(Tx, Ty, Bx, By); break;
          case 7: case 8: out.push(Tx, Ty, Lx, Ly); break;
          case 5: out.push(Tx, Ty, Lx, Ly); out.push(Rx, Ry, Bx, By); break;
          case 10: out.push(Tx, Ty, Rx, Ry); out.push(Bx, By, Lx, Ly); break;
        }
      }
    }
    return out;
  }

  function draw() {
    var sim = S.sim;
    if (!sim) return;
    var W = S.W, H = S.H, dpr = S.dpr;
    var pal = palette();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    var bg = ctx.createRadialGradient(W * dpr * 0.4, H * dpr * 0.3, 0, W * dpr * 0.5, H * dpr * 0.5, Math.max(W, H) * dpr * 0.82);
    bg.addColorStop(0, 'rgb(' + pal.edge[0] + ',' + pal.edge[1] + ',' + pal.edge[2] + ')');
    bg.addColorStop(1, 'rgb(' + pal.back[0] + ',' + pal.back[1] + ',' + pal.back[2] + ')');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W * dpr, H * dpr);

    drawShadow(sim);
    drawLiquid(sim, pal);
    drawSplashes(sim, pal);

    var vg = ctx.createRadialGradient(W * dpr * 0.5, H * dpr * 0.5, Math.min(W, H) * dpr * 0.38, W * dpr * 0.5, H * dpr * 0.5, Math.max(W, H) * dpr * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.4)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W * dpr, H * dpr);
  }

  function drawShadow(sim) {
    var spr = S.sprite;
    if (!spr) return;
    var nx = sim.nx, ny = sim.ny, per = sim.per, hx = sim.hx, hy = sim.hy;
    var dpr = S.dpr, R = S.spriteR, lv = sim.lvl();
    var w = Math.max(hx, hy) * 2.6 * dpr;
    ctx.globalAlpha = 0.5;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        if (sim.H[j * nx + i] < lv) continue;
        ctx.drawImage(spr, (i + 0.5) * hx * dpr - w / 2, (j + 1.0) * hy * dpr - w / 2, w, w);
      }
    }
    ctx.globalAlpha = 1;
  }

  var segBuf = [];
  function drawLiquid(sim, pal) {
    var nx = sim.nx, ny = sim.ny, hx = sim.hx, hy = sim.hy, per = sim.per;
    var dpr = S.dpr, lv = sim.lvl();
    var N = S.levels;
    /* 深度按本帧最大值自适应：薄薄一层水也有层次，堆高时也不会爆掉 */
    var maxD = Math.max(0.05, sim.stats().depthMax);
    var shift = Math.max(1.0, Math.min(hx, hy) * 0.28) * dpr;
    var thick = Math.max(2.0, Math.min(hx, hy) * 0.75) * dpr;

    for (var L = 0; L < N; L++) {
      // 从最深处往外叠：L=0 是外缘（最亮），L=N-1 是中心（最深）
      var level = maxD * (1 - (L + 0.5) / N);
      segBuf.length = 0;
      for (var j = 0; j < ny - 1; j++) {
        for (var i = 0; i < nx - 1; i++) {
          var k = j * nx + i;
          var a = sim.H[k] / per, b = sim.H[k + 1] / per, c = sim.H[k + nx + 1] / per, d = sim.H[k + nx] / per;
          var idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
          if (idx === 0 || idx === 15) continue;
          var x0 = i * hx, y0 = j * hy, x1 = (i + 1) * hx, y1 = (j + 1) * hy;
          var Tx = x0 + (x1 - x0) * ((level - a) / (b - a)), Ty = y0;
          var Rx = x1, Ry = y0 + (y1 - y0) * ((level - b) / (c - b));
          var Bx = x0 + (x1 - x0) * ((level - d) / (c - d)), By = y1;
          var Lx = x0, Ly = y0 + (y1 - y0) * ((level - a) / (d - a));
          switch (idx) {
            case 1: case 14: segBuf.push(Bx, By, Lx, Ly); break;
            case 2: case 13: segBuf.push(Rx, Ry, Bx, By); break;
            case 3: case 12: segBuf.push(Rx, Ry, Lx, Ly); break;
            case 4: case 11: segBuf.push(Tx, Ty, Rx, Ry); break;
            case 6: case 9: segBuf.push(Tx, Ty, Bx, By); break;
            case 7: case 8: segBuf.push(Tx, Ty, Lx, Ly); break;
            case 5: segBuf.push(Tx, Ty, Lx, Ly); segBuf.push(Rx, Ry, Bx, By); break;
            case 10: segBuf.push(Tx, Ty, Rx, Ry); segBuf.push(Bx, By, Lx, Ly); break;
          }
        }
      }
      if (!segBuf.length) continue;
      var t = L / (N - 1);
      var col = mix(pal.stops, Math.pow(t, 0.9));
      var shade = 0.82 + 0.18 * t;
      ctx.strokeStyle = 'rgb(' + Math.min(255, col[0] * shade) + ',' + Math.min(255, col[1] * shade) + ',' + Math.min(255, col[2] * shade) + ')';
      ctx.lineWidth = thick;
      ctx.lineCap = 'round';
      var oy = -L * shift;
      ctx.beginPath();
      for (var s = 0; s < segBuf.length; s += 4) {
        ctx.moveTo(segBuf[s] * dpr, segBuf[s + 1] * dpr + oy);
        ctx.lineTo(segBuf[s + 2] * dpr, segBuf[s + 3] * dpr + oy);
      }
      ctx.stroke();
    }

    // 顶层高光
    segBuf.length = 0;
    for (var j2 = 0; j2 < ny - 1; j2++) {
      for (var i2 = 0; i2 < nx - 1; i2++) {
        var k2 = j2 * nx + i2;
        var a2 = sim.H[k2] / per, b2 = sim.H[k2 + 1] / per, c2 = sim.H[k2 + nx + 1] / per, d2 = sim.H[k2 + nx] / per;
        var lv2 = maxD * 0.97;
        var idx2 = (a2 > lv2 ? 1 : 0) | (b2 > lv2 ? 2 : 0);
        if (idx2 !== 3) continue;
        var x0b = i2 * hx, y0b = j2 * hy, x1b = (i2 + 1) * hx;
        var tpb = (lv2 - a2) / (b2 - a2);
        segBuf.push(x0b + (x1b - x0b) * tpb, y0b, x0b + (x1b - x0b) * tpb, y0b);
      }
    }
    void segBuf;
    void lv;
  }

  function drawSplashes(sim, pal) {
    var ps = sim.splashes;
    if (!ps.length) return;
    var dpr = S.dpr, f = pal.foam;
    var head = 'rgba(' + Math.min(255, f[0]) + ',' + Math.min(255, f[1]) + ',' + Math.min(255, f[2]) + ',';
    ctx.lineCap = 'round';
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      var l = Math.max(0, p.life / p.maxLife);
      var r = p.r * (0.5 + 0.6 * l);
      ctx.strokeStyle = head + (0.35 * l).toFixed(3) + ')';
      ctx.lineWidth = Math.max(0.8, r * 0.8) * dpr;
      ctx.beginPath();
      ctx.moveTo(p.lx * dpr, p.ly * dpr);
      ctx.lineTo(p.x * dpr, p.y * dpr);
      ctx.stroke();
      ctx.fillStyle = head + (0.3 + 0.65 * l).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(p.x * dpr, p.y * dpr, Math.max(0.7, r * 0.75) * dpr, 0, 6.2832);
      ctx.fill();
    }
  }

  /* ------------------------------------------------------------
   *  主循环
   * ---------------------------------------------------------- */
  function frame(now) {
    requestAnimationFrame(frame);
    var t = now / 1000;
    var dt = S.last ? t - S.last : 1 / 60;
    S.last = t;
    if (dt > 0.25) dt = 0.25;
    S.autoT += dt;
    S.frameMs += ((dt * 1000) - S.frameMs) * 0.05;

    if (S.frameMs > 28) {
      if (++S.slow > 120) { S.levels = Math.max(10, S.levels - 4); S.slow = 0; }
    } else S.slow = 0;

    computeGravity(dt);
    S.acc = Math.min(S.acc + dt, 0.1);
    var fixed = 1 / 60, steps = 0;
    while (S.acc >= fixed && steps < 3) {
      S.sim.step(fixed, S.g.x, S.g.y, S.smooth.z);
      if (S.sim.splashes.length > S.splashCap) S.sim.splashes.splice(0, S.sim.splashes.length - S.splashCap);
      S.acc -= fixed; steps++;
    }
    draw();
  }

  /* ------------------------------------------------------------
   *  交互
   * ---------------------------------------------------------- */
  var tap = { t: 0, x: 0, y: 0, n: 0 };
  function toWorld(cx, cy) {
    var r = canvas.getBoundingClientRect();
    return {
      x: (cx - r.left) / Math.max(1, r.width) * S.W,
      y: (cy - r.top) / Math.max(1, r.height) * S.H
    };
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (!S.auto) requestSensor();
    var p = toWorld(e.clientX, e.clientY);
    var now = performance.now();
    if (now - tap.t < 300 && Math.hypot(p.x - tap.x, p.y - tap.y) < Math.min(S.W, S.H) * 0.3) tap.n++;
    else tap.n = 1;
    tap.t = now; tap.x = p.x; tap.y = p.y;
    if (tap.n >= 2) {
      S.sim.blast(p.x, p.y, 1.2);
      tap.n = 0;
      if (navigator.vibrate) { try { navigator.vibrate(20); } catch (e2) { } }
    } else {
      S.sim.poke(p.x, p.y, 1.0);
      hideHint();
    }
  }, { passive: true });

  window.addEventListener('keydown', function (e) {
    if (e.key >= '1' && e.key <= '4') { setMat(+e.key - 1); e.preventDefault(); }
    else if (e.key === ' ') { toggleAuto(); e.preventDefault(); }
    else if (e.key === 'r') doReset(true);
    else if (e.key === 'f') doReset(false);
    else if (e.key === 'c') doCalib();
    else if (e.key === 'h') toggleUI();
    else if (e.key === 'p') toggleFullscreen();
  });

  /* ------------------------------------------------------------
   *  UI
   * ---------------------------------------------------------- */
  var syncMat = null, syncPal = null;

  function bindGroup(id, get, set) {
    var el = document.getElementById(id);
    if (!el) return function () { };
    var btns = Array.prototype.slice.call(el.querySelectorAll('button[data-v]'));
    btns.forEach(function (b) {
      b.addEventListener('click', function () { set(+b.getAttribute('data-v')); sync(); });
    });
    function sync() { btns.forEach(function (b) { b.classList.toggle('on', +b.getAttribute('data-v') === get()); }); }
    sync();
    return sync;
  }

  function setMat(v) {
    S.mat = v;
    if (S.sim) S.sim.setMaterial(v);
    showHint('材质：' + MATERIALS[v].name);
  }
  function syncAll() {
    if (syncMat) syncMat();
    if (syncPal) syncPal();
    var a = document.getElementById('autoTilt');
    if (a) a.classList.toggle('on', S.auto);
  }
  function doReset(clear) {
    S.sim.reset(clear ? 0 : 1, true);
    showHint(clear ? '重新倒了一滩' : '整屏倒满');
  }
  function doCalib() {
    S.calib.x = S.raw.x; S.calib.y = S.raw.y;
    S.smooth.x = 0; S.smooth.y = S.gy0;
    showHint('已把当前角度记作“竖直”');
  }
  function toggleAuto() {
    S.auto = !S.auto;
    syncAll();
    showHint(S.auto ? '自动演示中，不必倾斜手机' : '已交还给重力传感器');
  }
  function toggleFullscreen() {
    var d = document.documentElement;
    if (!document.fullscreenElement && d.requestFullscreen) {
      d.requestFullscreen().then(function () {
        try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () { }); } catch (e) { }
      }).catch(function () { });
    } else if (document.exitFullscreen) document.exitFullscreen().catch(function () { });
  }
  var hidden = false;
  function toggleUI() {
    hidden = !hidden;
    ui.classList.toggle('hidden', hidden);
    var b = document.getElementById('hideUi');
    if (b) b.textContent = hidden ? '显示' : '隐藏';
  }
  function showHint(txt) {
    if (S.hintTimer) clearTimeout(S.hintTimer);
    hint.textContent = txt;
    hint.classList.remove('gone');
    S.hintTimer = setTimeout(hideHint, 2600);
  }
  function hideHint() {
    if (S.hintTimer) { clearTimeout(S.hintTimer); S.hintTimer = null; }
    hint.classList.add('gone');
  }

  /* ------------------------------------------------------------
   *  启动
   * ---------------------------------------------------------- */
  function boot() {
    resize();
    syncMat = bindGroup('mattery', function () { return S.mat; }, setMat);
    syncPal = bindGroup('colorg', function () { return S.pal; }, function (v) {
      S.pal = v; palCache.idx = -1;
      showHint('配色：' + PALETTES[v].name);
    });
    document.getElementById('calib').addEventListener('click', doCalib);
    document.getElementById('autoTilt').addEventListener('click', toggleAuto);
    document.getElementById('pour').addEventListener('click', function () { doReset(false); });
    document.getElementById('reset').addEventListener('click', function () { doReset(true); });
    document.getElementById('hideUi').addEventListener('click', toggleUI);
    var fs = document.getElementById('fullscreen');
    if (fs) fs.addEventListener('click', toggleFullscreen);

    window.addEventListener('resize', function () { setTimeout(resize, 100); });
    if (screen.orientation && screen.orientation.addEventListener) {
      screen.orientation.addEventListener('change', function () { setTimeout(resize, 180); });
    }
    window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) S.last = 0; });

    var touch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
    if (!touch) {
      S.auto = true;
      showHint('桌面上可点「自动」演示；空格切换，1-4 换材质');
    } else {
      startListeners();
    }
    syncAll();
    requestAnimationFrame(frame);

    setTimeout(function () {
      if (!S.auto && !S.sensorOk) {
        S.auto = true;
        syncAll();
        showHint('没收到传感器数据，已切到自动演示（再点「自动」可切回）');
      }
      hideHint();
    }, 15000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();






