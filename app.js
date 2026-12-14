/* =============================================================
 *  app.js — 倾斜流体 · 浏览器端
 *  传感器采集 / WebGL 液面渲染 / 点击交互 / 控制面板 / 全屏
 *  物理都在 fluid-core.js，渲染在 render3d.js，本文件只做粘合。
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
  var ui = document.getElementById('ui');
  var hint = document.getElementById('hint');
  var fallback = document.getElementById('fallback2d');

  /* ------------------------------------------------------------
   *  状态
   * ---------------------------------------------------------- */
  var S = {
    W: 0, H: 0, dpr: 1,
    mat: 0, pal: 0,
    sim: null,
    sensorKind: '',
    raw: { x: 0, y: 9.81, z: null },
    smooth: { x: 0, y: 9.81, z: null },
    g: { x: 0, y: 9.81 },
    gy0: 9.81,
    calib: { x: 0, y: 0 },
    tiltOff: { x: 0, y: 0 },        // 横着拿时记下的持机姿势（见 computeGravity）
    tiltDir: { x: 0, y: 0 },        // 画面用的倾斜方向（-1..1，几乎不滤波）
    upright: 0,                     // 1 = 竖着举（屏幕内的下 = 屏幕下沿）

    auto: false, autoT: 0,
    sensorOk: false,
    last: 0, acc: 0,
    splashCap: 900,
    frameMs: 16.7, slow: 0, fast: 0,
    dprCap: 2,
    levels: 0,                   // 不再用等值线分层（保留给 2D 兜底）
    spin: { x: 0, z: 0, vx: 0, vz: 0 },   // 液面整体的“晃动”倾斜
    hintTimer: null
  };
  window.FLUID_STATE = S;

  /* ------------------------------------------------------------
   *  渲染器
   * ---------------------------------------------------------- */
  var R = null;                 // render3d.FluidRenderer 实例
  var depthBuf = null;
  var flowTmp = null;           // 速度场打包输出（行优先 RGBA8）
  var rendererKind = '2d';
  var timeT = 0;                // 渲染用时间，自增不受 now 影响

  /* ES module 里的 render3d.js 会调它把渲染器交回来；在此之前先跑 2D 兜底。
   * 注意时序：模块可能比 boot() 早加载完（S.sim 还不存在），也可能晚于它 ——
   * 两边都要能工作，所以这里只用“已经有的东西”，剩下的交给 resize()。 */
  window.__FLUID_RENDERER_READY__ = function (inst) {
    if (!inst || !inst.ready || R) return;
    if (inst.error) { window.FLUID_RENDER_ERROR = String(inst.error.message || inst.error); return; }
    R = inst;
    rendererKind = 'webgl';
    window.__FLU_DBG_RENDERER = inst;
    if (fallback) fallback.classList.add('hide');
    canvas.classList.remove('hide');
    R.setLod(2);
    if (S.sim && depthBuf) {
      /* boot() 已经跑过：现在就把尺寸、纹理和配色装好 */
      try {
        var tx = S.sim.nx, ty = S.sim.ny;
        if (depthBuf.length !== tx * ty) {
          depthBuf = new Float32Array(tx * ty);
          flowTmp = new Uint8Array(tx * ty * 4);
        }
        R.setSize(S.W, S.H, tx, ty, S.dpr);
        applyPalette();
        /* 渲染器晚到：补偿得在这一刻补上，否则第一帧就是没补偿的 1:1 */
        applyViewCap();
      } catch (e) { }
    }
    hideHint();
  };

  function initRenderer() {
    /* 不用同步 import：index.html 直接 <script type="module"> 拉 render3d.js，
     * 成功了它就叫 __FLUID_RENDERER_READY__，失败了我们就一直是 2D。 */
    return false;
  }

  /* ------------------------------------------------------------
   *  尺寸
   * ---------------------------------------------------------- */
  /* 把"看得见的那块屏幕"换算成渲染层能用的数：
   *   S.viewCap = { w, h, left, top }，单位都是**屏幕坐标**里的画布像素：
   *   w/h = 画布方块在这个坐标系里的宽高；left/top = 水盆原点(0,0) 落在画布里的偏移。
   * 没被浏览器缩放/挪动时（差不到 4px）就当没有补偿，直接在画布上画。
   * 只要算出来的值变了就告诉渲染层 —— 不靠"有没有变大"判断，否则
   * resize() 先跑、校正后到时，视图会被算成 1:1 而把水放大。
   * 液面、背景、点击三处都用这一份数。 */
  function applyViewCap() {
    var vw = S.W, vh = S.H;
    var mv = window.__MVF_STATE;
    var cap = null;
    if (mv && mv.w > 0 && mv.h > 0 &&
        (Math.abs(mv.w / vw - 1) > 0.004 || Math.abs(mv.h / vh - 1) > 0.004 ||
         Math.abs(mv.left || 0) > 4 || Math.abs(mv.top || 0) > 4)) {
      cap = { w: mv.w, h: mv.h, left: mv.left || 0, top: mv.top || 0 };
    }
    var prev = S.viewCap;
    var same = (prev == null && cap == null) ||
      (prev && cap && Math.abs(prev.w - cap.w) < 0.5 && Math.abs(prev.h - cap.h) < 0.5 &&
       Math.abs(prev.left - cap.left) < 0.5 && Math.abs(prev.top - cap.top) < 0.5);
    if (same) return false;
    S.viewCap = cap;
    /* geometry：这一次视口更新的"全部原始数字"。探针只报这个，不做任何推理 ——
     * 以前探针自己算了个"偏差"，但它算的和它对不上是两码事，反而把真问题盖住。 */
    S.geo = { innerW: window.innerWidth, innerH: window.innerHeight,
      vvW: window.visualViewport ? window.visualViewport.width : 0,
      vvH: window.visualViewport ? window.visualViewport.height : 0,
      vvTop: window.visualViewport ? window.visualViewport.offsetTop : 0,
      canvasW: canvas.clientWidth, canvasH: canvas.clientHeight,
      cap: cap ? { w: cap.w, h: cap.h, left: cap.left, top: cap.top } : null };
    if (rendererKind === 'webgl' && R && R.setViewCap) {
      var cvW = canvas.clientWidth || vw, cvH = canvas.clientHeight || vh;
      if (cap) {
        /* 画布里的这块（屏幕坐标 w×h）对应画布的 CSS 尺寸 cvW×cvH */
        R.setViewCap({
          w: cvW * cap.w / vw, h: cvH * cap.h / vh,
          left: cvW * cap.left / vw, top: cvH * cap.top / vh
        }, cvW, cvH, vw, vh);
      } else {
        R.setViewCap(null, cvW, cvH, vw, vh);
      }
    }
    try { refreshPointers(); } catch (e) { }
    return true;
  }
  function resize() {
    /* 水盆多大 = 布局视口（innerWidth/innerHeight）。画布按这个尺寸铺满，
     * 触摸/点击也按画布的实际矩形换算（见 toWorld），两边用同一套尺寸。
     * 手机上的视口怪相（工具栏、缩放、fixed 偏移）由 mobile-fix.js 处理：
     * 它把画布实际铺满"看得见的那块屏幕"，并按实际尺寸调这里。 */
    var vw = Math.max(200, Math.round(window.innerWidth || 200));
    var vh = Math.max(200, Math.round(window.innerHeight || 200));
    S.vw = vw; S.vh = vh;
    /* 像素比取设备的一半：dpr 2.75 的手机按 1.375 画，肉眼几乎看不出差别，
     * 但着色器的计算量直接砍到四分之一 —— 以前是"先按满分辨率跑，
     * 掉帧再降档"，降档那一下画面会变、会糊；现在起点就是稳的。 */
    S.dpr = Math.min(S.dprCap, Math.max(1, (window.devicePixelRatio || 1) / 2));
    S.W = vw; S.H = vh;
    S.portrait = vh > vw * 1.05;
    document.body.classList.toggle('portrait', S.portrait);
    applyViewCap();

    if (!S.sim) {
      /* 液面用细网格：cell 只影响物理，纹理按列优先取 nx+2 × ny */
      var cell = Math.max(8, Math.round(Math.min(vw, vh) / 44));
      S.sim = new FC.FluidSim({
        W: vw, H: vh, cell: cell,
        surface: Math.max(8, Math.min(vw, vh) * 0.0315),
        pour: true
      });
      S.sim.setMaterial(S.mat);
    } else if (S.sim.W !== vw || S.sim.Hh !== vh) {
      var oldMode = S.sim.mode;
      S.sim = new FC.FluidSim({
        W: vw, H: vh, cell: Math.max(8, Math.round(Math.min(vw, vh) / 44)),
        surface: Math.max(8, Math.min(vw, vh) * 0.0315),
        pour: false
      });
      S.sim.reset(oldMode, false);
      S.sim.setMaterial(S.mat);
    }

    var tx = S.sim.nx, ty = S.sim.ny;
    if (!depthBuf || depthBuf.length !== tx * ty) {
      depthBuf = new Float32Array(tx * ty);
      flowTmp = new Uint8Array(tx * ty * 4);
    }

    /* 注意：画布的 CSS 尺寸/位置归 mobile-fix 管（它按屏幕和浏览器栏算出画布
     * 该多大、该放哪）。这里只同步"后备缓冲区的像素尺寸"和渲染器内部尺寸，
     * 不要去写 canvas.style —— 以前这里每 250ms 把样式整个写回满屏，
     * mobile-fix 按 500ms 的节奏再修回去，两者来回拉锯：
     * 手机上看就是画面每隔半秒跳一下、忽而贴顶忽而居中。 */
    if (canvas.width !== Math.round(vw * S.dpr) || canvas.height !== Math.round(vh * S.dpr)) {
      canvas.width = Math.round(vw * S.dpr);
      canvas.height = Math.round(vh * S.dpr);
    }
    if (!canvas.style.width) { canvas.style.width = vw + 'px'; canvas.style.height = vh + 'px'; }
    /* 【恢复现场时被覆盖】resize() 每 250ms（视觉视口事件）就会跑一次，
     * 它会把 mobile-fix 设好的画布尺寸/位置**整个写回去**（画布又回到满屏、
     * left/top 被清空），于是最后一句话由"谁后跑"决定：探针截图里
     * 「画布 CSS 392x735 @ 0,0、视野 未校正」就是这个顺序竞态。
     * 所以 resize 之后再让 mobile-fix 立刻重算一次，保证画布回到它该在的位置。 */
    if (window.__MVF_FORCE) { try { window.__MVF_FORCE(); } catch (e) { } }
    if (R) {
      R.setSize(vw, vh, tx, ty, S.dpr);
      applyPalette();
      /* 渲染器接上了就把 2D 兜底画布收掉 */
      if (fallback) fallback.classList.add('hide');
      canvas.classList.remove('hide');
    }
    if (rendererKind === '2d') setup2D(vw, vh);
  }

  function applyPalette() {
    if (!R) return;
    var pal = PALETTES[S.pal];
    var dMax = 1;
    try {
      dMax = S.sim.sampleDepth(depthBuf) || 1;
      R.setDepth(depthBuf, dMax);
    } catch (e) { }
    if (R.setSplash) R.setSplash(S.sim.splashes, S.W, S.H);
    R.setColors(pal, dMax);
    /* 液面整体朝向也带一点点倾斜感（跟真实相机一致：远处在上，近处在下） */
    R.light.set(-0.32, 0.58, 0.74).normalize();
  }

  /* ------------------------------------------------------------
   *  2D 兜底：没有 WebGL 时用原来的填充式画法（不做等值线条）
   * ---------------------------------------------------------- */
  var ctx2 = null;
  function setup2D(vw, vh) {
    if (!fallback) return;
    fallback.width = Math.round(vw * S.dpr);
    fallback.height = Math.round(vh * S.dpr);
    fallback.style.width = vw + 'px';
    fallback.style.height = vh + 'px';
    fallback.classList.remove('hide');
    canvas.classList.add('hide');
    ctx2 = fallback.getContext('2d');
    if (hint) hint.textContent = '你的浏览器不支持 WebGL，已用简易模式';
  }

  function draw2D() {
    if (!ctx2) return;
    var sim = S.sim, pal = PALETTES[S.pal];
    var W = S.W, H = S.H, per = sim.per;
    var dMax = 1;
    for (var k = 0; k < sim.H.length; k++) { var d = sim.H[k] / per; if (d > dMax) dMax = d; }
    ctx2.setTransform(1, 0, 0, 1, 0, 0);
    var g = ctx2.createLinearGradient(0, 0, 0, H * S.dpr);
    g.addColorStop(0, 'rgb(' + pal.edge.join(',') + ')');
    g.addColorStop(1, 'rgb(' + pal.back.join(',') + ')');
    ctx2.fillStyle = g;
    ctx2.fillRect(0, 0, W * S.dpr, H * S.dpr);
    /* 从深到浅画“填充”而不是描线：每一层都是实心台阶，叠起来像液体 */
    var N = 10;
    for (var L = N - 1; L >= 0; L--) {
      var level = dMax * (L + 0.5) / N;
      var t = L / (N - 1);
      var st = pal.stops;
      var si = Math.min(st.length - 1, Math.floor(t * (st.length - 1)));
      var col = st[si][1];
      ctx2.fillStyle = 'rgb(' + col[0] + ',' + col[1] + ',' + col[2] + ')';
      ctx2.beginPath();
      var nx = sim.nx, ny = sim.ny, hx = sim.hx, hy = sim.hy;
      for (var j = 0; j < ny; j++) {
        for (var i = 0; i < nx; i++) {
          if (sim.H[j * nx + i] / per < level) continue;
          ctx2.rect(i * hx * S.dpr, j * hy * S.dpr, hx * S.dpr + 1, hy * S.dpr + 1);
        }
      }
      ctx2.fill();
    }
    /* 飞溅 */
    var ps = sim.splashes, f = pal.foam;
    for (var q = 0; q < ps.length; q++) {
      var p = ps[q], l = Math.max(0, p.life / p.maxLife);
      ctx2.fillStyle = 'rgba(' + f[0] + ',' + f[1] + ',' + f[2] + ',' + (0.3 + 0.65 * l).toFixed(2) + ')';
      ctx2.beginPath();
      ctx2.arc(p.x * S.dpr, p.y * S.dpr, Math.max(0.8, p.r * (0.5 + 0.6 * l)) * S.dpr, 0, 6.2832);
      ctx2.fill();
    }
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
    /* 传感器坐标（竖屏）：屏幕 x = −a.x，屏幕 y = a.y，屏幕朝外 = −a.z */
    var az = a.z == null ? null : -a.z;
    feed(-(a.x || 0), a.y || 0, az);
  }

  function onOrientation(e) {
    if (S.sensorKind === 'motion' && S.sensorOk) return;
    if (e.beta == null && e.gamma == null) return;
    S.sensorKind = 'orientation';
    var beta = (e.beta || 0) * Math.PI / 180;
    var gamma = (e.gamma || 0) * Math.PI / 180;
    var gz = 9.81 * Math.cos(beta) * Math.cos(gamma);
    feed(-9.81 * Math.cos(beta) * Math.sin(gamma), 9.81 * Math.sin(beta), gz);
  }

  function feed(x, y, z) {
    var mag = Math.sqrt(x * x + y * y + (z || 0) * (z || 0));
    S.sensorOk = mag > 2.5 && mag < 45;
    S.raw.x = x; S.raw.y = y; S.raw.z = (typeof z === 'number' ? z : null);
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
      if (r === 'denied') { showHint('没有传感器权限：可点「自动」看演示'); return; }
      startListeners();
    }).catch(function () { startListeners(); });
  }

  /* 画面用的倾斜方向：把屏幕平面内的重力归一化到 -1..1，
   * 死区以上的部分按比例放大（3° 倾角在 9.81 里只有 0.51，不放大看不出来）。
   * 单独成函数，是因为 __GPSIM 调试直通也要用它。 */
  function updateTiltDir(dt, tx, ty) {
    var m = Math.sqrt(tx * tx + ty * ty);
    if (m > 0.30) {
      var n = Math.min(1, m / 4.0);
      S.tiltDir.x = tx / m * n;
      S.tiltDir.y = ty / m * n;
    } else {
      var f = 1 - Math.min(1, 8 * dt);
      S.tiltDir.x *= f;
      S.tiltDir.y *= f;
    }
  }

  function computeGravity(dt) {
    if (S.auto) {
      var t = S.autoT;
      var a = Math.sin(t * 0.55) * 1.1 + Math.sin(t * 0.23 + 1.3) * 0.35;
      S.g.x = Math.sin(a) * 9.81;
      S.g.y = Math.cos(a) * 9.81;
      S.smooth.z = -9.81;
      /* 自动演示也要让画面跟着摆（否则演示时水面纹丝不动） */
      updateTiltDir(dt, S.g.x / 9.81, S.g.y / 9.81);
      return;
    }
    var k = 1 - Math.exp(-14 * dt);

    /* —— 竖着拿：屏幕里的"半边斜坡"——
     * 用户九成时间是竖着举手机。这时屏幕平面里的重力是 (0, 9.8)：
     * 屏幕下沿就是地面方向。屏幕平放（放桌上）时靠 gz 判"朝上"、水摊平；
     * 竖直举着就只剩 y 方向 —— 水永远往屏幕底边淌，久了就只剩底下一条。
     *
     * 真实的手感不是"重力有多大"，而是"举得多正"：
     * 举得正 → 水摊开；往左/右歪 → 水顺着那一侧淌下去；
     * 把顶边压低（低头看）→ 水往顶边流。
     * 所以竖拿时只取传感器里 x 方向（横向歪）和"顶边压下去多少"，
     * 下半截那个恒定的大分量按 0.30 折掉 —— 那是持机姿势，不是倾斜。
     * z 仍然留着：平放/倒扣时物理核靠它判断"屏幕朝上"，水会摊平。 */
    S.tiltOff.x += (S.raw.x - S.tiltOff.x) * (1 - Math.exp(-dt / 2.5));
    S.upright += ((S.raw.z != null && Math.abs(S.raw.z) < 4.5 ? 1 : 0) - S.upright) * (1 - Math.exp(-dt / 1.2));
    var gxr = (S.raw.x - S.tiltOff.x - S.calib.x) * (0.30 + 0.70 * (1 - S.upright));
    /* 纵向取"顶边压低/抬高"的那一半，横向取"左右歪"的那一半，
     * 两个方向用同一个增益：以前纵向多乘一个 1-0.66·upright，竖着举时
     * 往下歪的响应只剩横向的 1/3，水几乎不往下走，摸起来是一坨不动的东西。 */
    var gyr = (S.raw.y - S.calib.y) * (0.30 + 0.70 * (1 - S.upright));
    /* —— 画面倾斜方向：另走一条快通道 ——
     * S.smooth 是喂给物理的，带 14/s 的低通，本来就钝；而"画面上看得出来
     * 手机在歪"应该跟手。S.tiltDir 专门给渲染用，几乎没有滤波 ——
     * 手机一动，水面立刻起坡。 */
    updateTiltDir(dt, S.raw.x - S.tiltOff.x - S.calib.x, S.raw.y - S.calib.y);
    S.smooth.x += (gxr - S.smooth.x) * k;
    S.smooth.y += (gyr - S.smooth.y) * k;
    var hx = S.smooth.x, hy = S.smooth.y;
    var mag = Math.sqrt(hx * hx + hy * hy);
    if (mag > S.gy0) S.gy0 = mag;
    S.gy0 += (9.81 - S.gy0) * 0.0005;
    var gu = Math.max(1.5, Math.min(S.gy0, 12));
    /* 竖拿时"下"本来就被折成 0.34·g，上限也要跟着降，别把水补回去 */
    var gu2 = gu * (1 - 0.30 * S.upright);
    if (mag <= gu2) { S.g.x = hx; S.g.y = hy; }
    else { S.g.x = hx / mag * gu2; S.g.y = hy / mag * gu2; }
    if (!isFinite(S.g.x)) S.g.x = 0;
    if (!isFinite(S.g.y)) S.g.y = gu2;
    var z = S.raw.z;
    if (z == null) S.smooth.z = null;
    else S.smooth.z = (S.smooth.z == null) ? z : S.smooth.z + (z - S.smooth.z) * k;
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

    adaptQuality(dt);

    computeGravity(dt);
    /* 调试直通：window.__GPSIM = () => ({g:{x,y}, smooth}) 可以直接摆好重力，
     * 不经过传感器 → 保证逐帧完全稳定，用来测物理本身（不影响正常使用）。 */
    if (window.__GPSIM) {
      var _gp = window.__GPSIM();
      if (_gp) { for (var _q in _gp) S[_q] = _gp[_q]; }
      /* 调试直通绕过了 computeGravity，画面用的 tiltDir 得在这里补上，
       * 否则探针/自动化里"倾斜"永远显示成没有倾斜。 */
      updateTiltDir(dt, S.g.x / 9.81, S.g.y / 9.81);
    }
    S.acc = Math.min(S.acc + dt, 0.1);
    var fixed = 1 / 60, steps = 0;
    while (S.acc >= fixed && steps < 3) {
      S.sim.step(fixed, S.g.x, S.g.y, S.smooth.z);
      if (S.sim.splashes.length > S.splashCap) S.sim.splashes.splice(0, S.sim.splashes.length - S.splashCap);
      S.acc -= fixed; steps++;
    }
    /* 把“整体晃动”叠到画面倾斜上（视觉上的惯性，不影响物理） */
    updateSpin(dt);

    if (rendererKind === 'webgl' && R) {
      var dMax = S.sim.sampleDepth(depthBuf);
      if (!(dMax > 0)) dMax = 1;
      R.setDepth(depthBuf, dMax);
      /* 速度场：做水面波纹和流向细丝 */
      if (flowTmp) {
        S.sim.sampleFlow(flowTmp);
        R.setFlow(flowTmp);
      }
      /* 背景光团跟着液体重心走，画面有方向感 */
      R.setFocus(S.sim.centroidX(), S.sim.centroidY(),
        S.tiltDir.x, S.tiltDir.y);
      /* 一摊水摊得越薄，越要抬高视觉夸张倍率，才看得出水面起伏 */
      /* 均值厚度：色带的相对基准（摊平/堆厚都能铺满整个色带） */
      var dSum = 0, dCnt = 0;
      for (var q = 0; q < depthBuf.length; q++) {
        var dv = depthBuf[q];
        if (dv > 0.5) { dSum += dv; dCnt++; }
      }
      var dMean = dCnt ? dSum / dCnt : dMax;
      R.setExag(dMax, dMean, 66.1);
      if (R.mat) {
        R.mat.uniforms.uDepthMax.value = dMax;
        R.mat.uniforms.uDepthMean.value = dMean;
      }
      /* 飞溅粒子：撞墙时溅出、落回水面时融合、寿命到了消失，
       * 这些一直由物理核在算，只是 WebGL 渲染层以前没画 —— 现在补上 */
      if (R.setSplash) R.setSplash(S.sim.splashes, S.W, S.H);
      timeT = (timeT + dt) % 100000;
      R.render(dt);
    } else {
      draw2D();
    }
  }

  function updateSpin(dt) {
    var sp = S.spin;
    var gx = S.g.x / 9.81, gy = S.g.y / 9.81;
    sp.vx += (-sp.x * 26 - sp.vx * 7) * dt;
    sp.vz += (gy * 0.055 - sp.z * 26 - sp.vz * 7) * dt;
    sp.x += sp.vx * dt;
    sp.z += sp.vz * dt;
    if (!R) return;
    var cx = Math.max(-0.05, Math.min(0.05, sp.x * 0.35 + (-gx) * 0.02));
    var cz = Math.max(-0.06, Math.min(0.06, sp.z * 0.5));
    R.camera.rotation.set(0, 0, 0);
    R.camera.position.set(0, 0, 10);
    /* 相机位置反着平移，做出“液面在晃”的错觉 */
    R.camera.position.z = 10;
    void cx; void cz;
  }

  /* 自适应画质。
   *
   * 【以前这里会"放大"画面】掉帧时它把 S.dprCap 一档档往下砍（2.0 → 1.7 →
   * 1.4 → 1.1），而 dprCap 是**从启动就封顶**的：只要第一秒掉过帧，
   * 整个会话的清晰度就永久降了，之后再也不会回升。手机上冷启动那段
   * （加载、编译着色器、铺水动画）本来就慢 —— 用户看到的"水在正中 →
   * 几秒后被放大两三次 → 变糊、偏到一边"，就是这个定时器在后台一路降档：
   * 画面内容被重新缩放、canvas 被重设尺寸，边缘就糊成一团、"像被放大"。
   *
   * 现在：掉帧时**不降**分辨率（分辨率由物理 dpr/2 封顶，见 resize），
   * 而是让着色器自己简化：远处/密处少算几层细节（uLodDrop 1 → 2）。
   * 这个开关是可逆的，不掉帧就恢复 —— 画质档位不再"一降到底"。 */
  function adaptQuality(dt) {
    var ms = S.frameMs;
    if (ms > 24) {
      if (++S.slow >= 60) {
        S.slow = 0;
        if (S.lodDrop < 2 && R && R.mat) {
          S.lodDrop = 2;
          R.mat.uniforms.uLodDrop.value = 2;
        }
      }
      S.fast = 0;
    } else if (ms < 19) {
      if (++S.fast >= 900) {
        S.fast = 0;
        if (S.lodDrop > 0 && R && R.mat) {
          S.lodDrop = 0;
          R.mat.uniforms.uLodDrop.value = 0;
        }
      }
    } else { S.slow = 0; S.fast = 0; }
    void dt;
  }

  /* ------------------------------------------------------------
   *  交互
   * ---------------------------------------------------------- */
  var tap = { t: 0, x: 0, y: 0, n: 0 };
  /* 画布 CSS 像素 → 水盆坐标的换算。
   * 画布方块的大小由浏览器决定（由 mobile-fix 记录在 S.viewCap 里），
   * 所以这里一律按"画布实际的 CSS 宽高"归一，再把水盆映射上去：
   *   x = 画布内 px / 画布宽 × 屏幕宽 / 屏幕宽 × 水盆宽
   * 只有手机浏览器把画布放大/缩小过（cap.w ≠ 屏幕宽）时才需要多除一次。 */
  var viewMap = { sx: 1, sy: 1, ox: 0, oy: 0 };
  function updateViewMap() {
    var cap = S.viewCap;
    var rectW = canvas.clientWidth || S.W, rectH = canvas.clientHeight || S.H;
    if (!cap) { viewMap.sx = S.W / rectW; viewMap.sy = S.H / rectH; viewMap.ox = 0; viewMap.oy = 0; return; }
    /* 画布 CSS 坐标 → 屏幕坐标：乘 (屏幕宽 / 画布里这块的宽) */
    viewMap.sx = S.W / Math.max(1, cap.w);
    viewMap.sy = S.H / Math.max(1, cap.h);
    viewMap.ox = cap.left || 0; viewMap.oy = cap.top || 0;
  }
  /* 触摸/点击 → 水盆坐标。
   * 用 pointer 事件自带的 offsetX/offsetY：它**相对事件目标元素的内容框**，
   * 浏览器已经替我们扣掉了工具栏、滚动、定位偏移；clientX 则是相对整个
   * 视口的，两者在手机上经常差一截（画面偏左下、点这儿冒那儿多半就是它）。
   * 只有在拿不到 offset 的浏览器里才退回 clientX - 画布矩形。 */
  function toWorld(e) {
    var w = S.W, h = S.H;
    updateViewMap();
    var px, py, el = e && e.currentTarget || canvas;
    var ox = e && e.offsetX, oy = e && e.offsetY;
    if (typeof ox === 'number' && typeof oy === 'number' && isFinite(ox) && isFinite(oy)) {
      px = ox; py = oy;
    } else {
      var r = canvas.getBoundingClientRect();
      px = (e ? e.clientX : 0) - r.left;
      py = (e ? e.clientY : 0) - r.top;
    }
    /* 画布内的像素 → 屏幕（水盆）坐标；被手机浏览器缩放/挪动过时一并扣掉 */
    return {
      x: (px - viewMap.ox) * viewMap.sx,
      y: (py - viewMap.oy) * viewMap.sy
    };
  }

  var dragging = false;
  /* 已登录的触摸点（同一时刻可能有手指正按着）。
   * 每帧按指针事件时的换算方式记下位置，视图对齐/尺寸变化后可以重新换算，
   * 不用再依赖事件里那个已经过时的 offset。 */
  var livePointers = {};
  var lastViewMap = null;
  function refreshPointers() {
    updateViewMap();
    var m = { sx: viewMap.sx, sy: viewMap.sy, ox: viewMap.ox, oy: viewMap.oy };
    if (lastViewMap) {
      var kx = m.sx / (lastViewMap.sx || 1), ky = m.sy / (lastViewMap.sy || 1);
      for (var id in livePointers) {
        var p = livePointers[id];
        /* css 坐标不变，但视野映射变了：近似地按比例重算一次水盆坐标 */
        p.x = ((p.x / (lastViewMap.sx || 1)) * kx - m.ox) / Math.max(1, S.viewCap ? S.viewCap.w : S.W) * S.W;
        p.y = ((p.y / (lastViewMap.sy || 1)) * ky - m.oy) / Math.max(1, S.viewCap ? S.viewCap.h : S.H) * S.H;
        if (dragging) { try { S.sim.poke(p.x, p.y, 0.3); } catch (e) { } }
      }
    }
    lastViewMap = m;
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (!S.auto) requestSensor();
    var p = toWorld(e);
    var now = performance.now();
    if (now - tap.t < 300 && Math.hypot(p.x - tap.x, p.y - tap.y) < Math.min(S.W, S.H) * 0.3) tap.n++;
    else tap.n = 1;
    tap.t = now; tap.x = p.x; tap.y = p.y;
    dragging = true;
    livePointers[e.pointerId] = { x: p.x, y: p.y };
    try { canvas.setPointerCapture(e.pointerId); } catch (e1) { }
    if (tap.n >= 2) {
      S.sim.blast(p.x, p.y, 1.2);
      tap.n = 0;
      if (navigator.vibrate) { try { navigator.vibrate(20); } catch (e2) { } }
    } else {
      S.sim.poke(p.x, p.y, 1.0);
      hideHint();
    }
  }, { passive: true });

  canvas.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var p = toWorld(e);
    livePointers[e.pointerId] = { x: p.x, y: p.y };
    S.sim.poke(p.x, p.y, 0.35);
  }, { passive: true });

  function endDrag(e) {
    dragging = false;
    if (e && e.pointerId != null) { try { canvas.releasePointerCapture(e.pointerId); } catch (e1) { } }
    if (e && e.pointerId != null) delete livePointers[e.pointerId];
  }
  /* 窗口失去焦点 / 页面被切走：手指可能已经不在了，别让"按住"状态卡住 */
  function dropAllPointers() { dragging = false; livePointers = {}; }
  window.addEventListener('blur', dropAllPointers);
  document.addEventListener('visibilitychange', function () { if (document.hidden) dropAllPointers(); });
  canvas.addEventListener('pointerup', endDrag, { passive: true });
  canvas.addEventListener('pointercancel', endDrag, { passive: true });
  canvas.addEventListener('pointerleave', endDrag, { passive: true });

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
  var syncMat = null, syncPal = null, syncFill = null;
  var FILL_IDX = 1;             // 液体量档位：0 少 / 1 一滩 / 2 多 / 3 满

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
  function setFill(v) {
    var fills = [0.35, 1.0, 1.35, 1.7];
    var names = ['少', '一滩', '多', '满'];
    S.fill = fills[v];
    if (R && R.setFill) R.setFill(S.fill);
    if (S.sim) {
      S.sim.setFill(S.fill);
      /* 界面加/减水时给一点轻推，让水自己滑开，比原地跳变自然 */
      if (S.sim.poke && S.W && S.H) {
        S.sim.poke(S.W * 0.5, S.H * 0.5, 0.05);
      }
    }
    showHint('液体量：' + names[v]);
  }
  function syncAll() {
    if (syncMat) syncMat();
    if (syncPal) syncPal();
    if (syncFill) syncFill();
    var a = document.getElementById('autoTilt');
    if (a) a.classList.toggle('on', S.auto);
  }
  function doReset(clear) {
    S.sim.reset(clear ? 0 : 1, true);
    if (window.__MVF_FORCE) { try { window.__MVF_FORCE(); } catch (e) { } }
    if (S.fill !== 1) S.sim.setFill(S.fill);   // 重置也保留当前液体量
    showHint(clear ? '重新倒了一滩' : '整屏倒满');
  }
  function doCalib() {
    S.calib.x = S.raw.x; S.calib.y = S.raw.y;
    /* 也把慢基线清零：校准后"现在这个角度"就是端平 */
    S.tiltOff.x = S.raw.x;
    S.upright = (S.raw.z != null && Math.abs(S.raw.z) < 4.5) ? 1 : 0;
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
    if (!hint) return;
    if (S.hintTimer) clearTimeout(S.hintTimer);
    hint.textContent = txt;
    hint.classList.remove('gone');
    S.hintTimer = setTimeout(hideHint, 2600);
  }
  function hideHint() {
    if (S.hintTimer) { clearTimeout(S.hintTimer); S.hintTimer = null; }
    if (hint) hint.classList.add('gone');
  }

  /* ------------------------------------------------------------
   *  启动
   * ---------------------------------------------------------- */
  /* 合并连续的尺寸变化：视觉视口在工具栏动画期间会连发几十次事件，
   * 每次重建物理网格会卡。只在尺寸真的变了才重建。 */
  var rsTimer = 0;
  function scheduleResize() {
    if (rsTimer) return;
    rsTimer = setTimeout(function () {
      rsTimer = 0;
      var w = Math.max(200, Math.round(window.innerWidth || 200));
      var h = Math.max(200, Math.round(window.innerHeight || 200));
      if (w !== S.W || h !== S.H) resize();
    }, 160);
  }
  function boot() {
    initRenderer();
    resize();
    syncMat = bindGroup('mattery', function () { return S.mat; }, setMat);
    syncPal = bindGroup('colorg', function () { return S.pal; }, function (v) {
      S.pal = v;
      applyPalette();
      showHint('配色：' + PALETTES[v].name);
    });
    syncFill = bindGroup('fillg', function () { return FILL_IDX; }, function (v) {
      FILL_IDX = v;
      setFill(v);
    });
    if (!S.sim.fill) S.sim.fill = 1;
    if (FILL_IDX !== 1) setFill(FILL_IDX);
    else if (R && R.setFill) R.setFill(1);
    /* 按钮与提示都是可选的：方向测试页（probe.html）不带这些控件，
     * 这里缺哪个就跳哪个，主循环和触摸照样跑。 */
    function on(id, fn) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    }
    on('calib', doCalib);
    on('autoTilt', toggleAuto);
    on('pour', function () { doReset(false); });
    on('reset', function () { doReset(true); });
    on('hideUi', toggleUI);
    on('fullscreen', toggleFullscreen);

    window.addEventListener('resize', function () { setTimeout(resize, 100); });
    /* 视觉视口变化（工具栏收起、页面缩放）后重新量一次尺寸 */
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () { setTimeout(resize, 120); });
    }
    window.FLUID_RELAYOUT = function () { scheduleResize(); };
    /* mobile-fix.js 每 0.5 秒量一次，只有对不上才调这里。
     *   cw/ch/left/top = 这块屏幕**在画布坐标里**的宽高和左上角；
     *   vp = 屏幕（视口）的宽高，也就是水盆坐标。
     * 渲染层需要的是"画布里的哪些像素对应整个屏幕"：
     *   像素块宽 = cw / 屏幕宽 × 画布 CSS 宽，其余同理。
     * 不做重建物理网格 —— 那会把水洗掉，也会让画面跳一下。 */
    window.FLUID_VIEWPORT_SYNC = function (cw, ch, left, top, vp) {
      if (!(cw > 0) || !(ch > 0)) return;
      var scrW = (vp && vp.w) || S.W, scrH = (vp && vp.h) || S.H;
      window.__MVF_STATE = { w: cw, h: ch, left: left || 0, top: top || 0, scrW: scrW, scrH: scrH };
      /* 像素比取设备的一半：dpr 2.75 的手机按 1.375 画，肉眼几乎看不出差别，
     * 但着色器的计算量直接砍到四分之一 —— 以前是"先按满分辨率跑，
     * 掉帧再降档"，降档那一下画面会变、会糊；现在起点就是稳的。 */
    S.dpr = Math.min(S.dprCap, Math.max(1, (window.devicePixelRatio || 1) / 2));
      applyViewCap();
    };
    if (screen.orientation && screen.orientation.addEventListener) {
      screen.orientation.addEventListener('change', function () { setTimeout(resize, 180); });
    }
    window.addEventListener('orientationchange', function () { setTimeout(resize, 250); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) S.last = 0; });

    var touch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;    if (!touch) {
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

  window.FLUID_RENDERER_KIND = function () { return rendererKind; };
  window.__FLUID_DBG = function () {
    return {
      kind: rendererKind,
      renderer: R ? R.debugInfo() : null,
      depthBufLen: depthBuf ? depthBuf.length : 0,
      depthNonZero: depthBuf ? depthBuf.reduce(function (a, v) { return a + (v > 0 ? 1 : 0); }, 0) : -1,
      frameMs: +S.frameMs.toFixed(1),
      lod: R ? R.lod : -1,
      pal: S.pal
    };
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
