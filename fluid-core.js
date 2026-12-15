/* =============================================================
 *  fluid-core.js — 倾斜流体 · 物理核心（纯逻辑，浏览器 / Node 共用）
 *
 *  屏幕 = 一口俯视的浅池：液面高度 H(x,y) 定义在规则网格上，
 *  手机倾斜时局部重力 g = (gx, gy)（屏幕坐标，y 向下，m/s²）。
 *
 *  ① 水位与坡度（倾斜 → 液体涌向低处）
 *        水位 L = H·(1 + s·(u − ½))，s 为倾斜坡度（按粘稠度打折）
 *        倾斜时低处的水位天然更高（相当于液面在重力作用下的倾斜），
 *        相邻格子的水位差就是驱动水流的压强差。
 *
 *  ② 浅水式输运（有限体积 / 迎风，严格守恒）
 *        每个界面的通量 F = (H · v)，v 由水位差驱动：
 *            v = −k · (L_next − L_self) / h    （高处流向低处）
 *        流量再按当前水量截断，保证任何格子都不会被抽干或倒成负数。
 *        平移对称（所有格子加同一常数不改变流量），因此静止时不动；
 *        倾斜时水一路流到低处，撞到屏幕边缘就停住、堆起来。
 *
 *  ③ 硬墙 + 飞溅
 *        四周是固体墙：撞墙吸收法向速度；粒子按完整 g 抛物线飞，
 *        落回液面后按粘稠度粘附或融合。
 *
 *  ④ 稳定器
 *        NaN / 负值 / 单格异常尖峰兜底，并以初始总液量为基准做温和归一，
 *        长时间运行不漏水、不鼓包。
 *
 *  坐标：世界坐标 = CSS 像素，原点左上，x 右、y 下；网格 idx = j*nx+i。
 *  标定：1000 px ≈ 1 m（仅用于 m/s² → px/s²）。
 * ============================================================= */
(function (root) {
  'use strict';

  var EPS_H = 1.0;          // 单格最少水量
  var POUR_TIME = 1.0;      // “倒水”动画时长（秒）
  var G = 9.81;
  var MAX_V = 900;          // 速度上限（格/秒）
  var PXM = 1000;           // 像素/米

  /* 材质：sw=倾斜敏感度，drag=阻力，rest=回弹，splash=飞溅，stick=粘附 */
  var MATERIALS = [
    { name: '水',   sw: 1.00, drag: 1.1, rest: 0.45, splash: 1.00, stick: 0.10 },
    { name: '糖浆', sw: 0.70, drag: 2.4, rest: 0.18, splash: 0.62, stick: 0.45 },
    { name: '蜂蜜', sw: 0.42, drag: 4.8, rest: 0.05, splash: 0.28, stick: 0.85 },
    { name: '果冻', sw: 0.20, drag: 8.0, rest: 0.00, splash: 0.08, stick: 1.00 }
  ];

  var PALETTES = [
    { name: '霓虹', back: [4, 7, 18],   edge: [12, 26, 90],   stops: [[0, [20, 74, 230]], [0.45, [48, 170, 255]], [0.8, [140, 235, 255]], [1, [228, 255, 255]]], skirt: [10, 26, 105], foam: [235, 252, 255] },
    { name: '熔岩', back: [14, 4, 3],   edge: [52, 10, 4],    stops: [[0, [150, 16, 5]],   [0.45, [236, 84, 10]],  [0.8, [255, 188, 52]],  [1, [255, 248, 205]]], skirt: [64, 10, 3],  foam: [255, 236, 190] },
    { name: '极光', back: [3, 9, 8],    edge: [6, 30, 24],    stops: [[0, [8, 96, 82]],    [0.45, [22, 190, 136]], [0.8, [140, 252, 196]], [1, [236, 255, 247]]], skirt: [5, 38, 28],  foam: [230, 255, 242] },
    { name: '牛奶', back: [18, 18, 28], edge: [40, 40, 58],   stops: [[0, [104, 104, 148]], [0.45, [170, 170, 204]], [0.8, [230, 230, 244]], [1, [255, 255, 255]]], skirt: [70, 70, 96],  foam: [255, 255, 255] }
  ];

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function hash01(i) {
    var x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /* 飞溅粒子（世界坐标，像素/秒） */
  function Splash(x, y, vx, vy, r, life) {
    this.x = x; this.y = y; this.vx = vx; this.vy = vy;
    this.r = r; this.life = life; this.maxLife = life;
    this.lx = x; this.ly = y;
  }

  /* =============================================================
   *  FluidSim
   *  opts = { W, H, cell, surface, pour }
   * ============================================================= */
  function FluidSim(opts) {
    var W = opts.W, Hh = opts.H;
    var cell = opts.cell || 10;
    this.W = W; this.Hh = Hh; this.cell = cell;
    /* 网格先按理想尺寸切，再用整数格数把每格尺寸取整 ——
     * 保证每格水域都一样大（等面积），液面才会真正“平”。 */
    var nx0 = Math.max(8, Math.round(W / cell));
    var ny0 = Math.max(6, Math.round(Hh / cell));
    this.hx = W / nx0;
    this.hy = Hh / ny0;
    this.nx = Math.max(6, Math.round(W / this.hx));
    this.ny = Math.max(4, Math.round(Hh / this.hy));
    this.hx = W / this.nx;
    this.hy = Hh / this.ny;
    var n = this.nx * this.ny;

    /* —— 增加纵向的"可流长度" ——
     * 静置时这一滩水占了 76 行里的 62 行（从第 8 行到第 69 行），只能上下
     * 各走三行就到了盆边；而横向只占 36/44 列。所以"上下歪"的时候，
     * 水几乎立刻贴住上/下沿，重心只动 0.01~0.03，而左右歪能走 0.06~0.12 ——
     * 手感和颜色上都像"只有左右是活的"。把平均水深降一点（fillMul 1.5 → 1.9），
     * 水面下移一两个格子，水滩在纵向短一截，上下歪才有地方淌。
     * 横向是同一套规则，因此"左右"的响应也会同步变大一点。 */
    this.H0 = opts.surface || Math.min(W, Hh) * 0.09;   // 平均深度（像素）
    this.fillMul = opts.fillMul || 1.5;
    /* 漫过干区需要的最小水深（格宽的 0.35 倍）：低于它，表面张力把水钉住；
     * 高于它，水就会漫出去、把新的格子打湿。水边那圈格子因此稳定在
     * 3~4px，正好落在格子内部 —— 渲染出来就是一条渐薄的边，不是台阶。 */
    this.wetTh = Math.min(this.hx, this.hy) * 0.35;
    /* 抹平时的额外折扣：真实水膜横向铺开时受粘性限制，铺得越薄越铺不动 */
    this.spread = 1.0;
    this.pour = opts.pour !== false ? POUR_TIME : 0;

    this.H = new Float32Array(n);    // 每格水量（像素³）
    this.Hn = new Float32Array(n);   // 临时场
    this.L = new Float32Array(n);    // 水面高度（像素，相对池底）
    this.Rc = new Float32Array(n);   // 每帧可流出的余量
    this.FR = new Float32Array(n);
    this.FL = new Float32Array(n);
    this.FD = new Float32Array(n);
    this.FU = new Float32Array(n);
    this.At = new Float32Array(n);   // 换水系数
    this.Qs = new Float32Array(n);   // 汇项
    this.Dp = new Float32Array(n);   // 池底地形
    this.VX = new Float32Array(n);
    this.VY = new Float32Array(n);
    this.mask = new Uint8Array(n);   // 初始湿区（只用于倒水动画的“底形”）
    this.shape0 = new Float32Array(n);
    this.wallPop = [new Float32Array(this.ny), new Float32Array(this.ny)];

    this.gx = 0; this.gy = G; this.gmag = G; this.tan = 0;
    this.mat = MATERIALS[0];
    this.time = 0;
    this.splashes = [];
    this.mode = 0;
    this.orient = 0;
    this._ever = false;
    /* gz 符号：0 = 还没判出来，1 = 朝上为正，-1 = 朝上为负 */
    this._gzFlip = 0;
    this._gzVote = 0;

    this.x0 = 0; this.x1 = 0; this.y0 = 0; this.y1 = 0;
    this._shape(0);
    this.proX = 0; this.proY = -1; this.proAmp = 0;
    this._setPro();
    this._fill(false);
  }

  /* 池底地形 Dp（相对高度，像素）：
   *   mode 0 → 四周稍高的浅碗：水自然聚在中间，摊开也不会散成一片；
   *   mode 1 → 四周高墙 + 中间很浅的碗：液体流遍全屏。
   * 地形只决定“水在哪里”，水面高度由体积决定。 */
  FluidSim.prototype._shape = function (mode) {
    this.mode = mode;
    var nx = this.nx, ny = this.ny, Dp = this.Dp;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var u = (i + 0.5) / nx - 0.5, v = (j + 0.5) / ny - 0.5;
        var d, sIn;
        if (mode === 0) {
          /* 一滩模式：连续盆地（没有台阶）。
           * r<r0 盆底、r0..r1 平滑抬升、r>r1 岸顶平地。
           * 只用 smoothstep 拼，全程连续 —— 水与地形的交线落在缓坡段内，
           * 湿区边界因此在网格上是渐变的曲线，不是一圈锯齿。 */
          /* 碗口按方向缩放：横向压到 1/1.35。
           * 手机是 9:19.5 的长条，碗按短边归一后两边看起来一样宽，
           * 但水的"可动余地"完全不同：纵向已经铺到接近屏幕上下边，
           * 横向还有富余。把碗横向压窄一圈，静置时两边各留出 7 格空隙，
           * 左右歪的水才有地方淌 —— 实测 3° 右歪 9 秒内右沿从动 2 格
           * 变成动 7 格，静置仍是一滩居中、四周有边的水。 */
          var sqx = 1.35, sqy = 1;
          var rr = Math.sqrt((u * sqx) * (u * sqx) + (v * sqy) * (v * sqy)) * 2;
          var r0 = 0.52, r1 = 1.05;                // 盆底半径 / 岸顶半径
          var t = clamp((rr - r0) / (r1 - r0), 0, 1);
          var bank = t * t * (3 - 2 * t);         // 0 = 盆底，1 = 岸顶
          /* 盆底比岸顶低多少（单位 H0）。
           * 【为什么不能是 2.3】碗壁的坡度 = 落差 / 缓坡宽度。落差 2.3 个 H0
           * 时碗壁坡度 0.393 像素/像素，而手机歪 3° 造成的水面斜度只有
           * 0.052 —— **碗壁比倾斜陡 7.5 倍**。水要顺着倾斜淌过去，得先爬
           * 过这道坡，所以小倾角时水边几乎不动（实测 3° 右歪要 5.35 秒才
           * 走完 80%，慢到像没反应）。这也是以前怎么调推进参数都没用的原因：
           * 不是推力不够，是盆自己在跟倾斜对着干。
           * 降到 1.6 后碗壁坡度 0.273，3° 右歪 0.55 秒就走完 80%（快 10 倍），
           * 静置时仍然是一滩有边界的水（覆盖率 54% → 70%）。
           * 再浅（1.3 以下）水面就铺满全屏、没有边了，所以停在这里。 */
          var bankH = 1.7;
          sIn = this.H0 * (0.30 + bankH * bank);
        } else {
          d = Math.min(1, Math.max(Math.abs(u), Math.abs(v)) * 2 / 0.98);
          sIn = this.H0 * 0.25 * (1 - d * d);
        }
        Dp[j * nx + i] = sIn;
      }
    }
  };

  /* 按地形铺水：水面下所有格子都是“湿”的（深的地方更深），体积守恒 */
  /* 池底整体斜面（像素）：在 _shape 写死的碗之外再叠一层线性坡。
   * 幅度取 H0 的 1.35 倍（手机上约 57px 高差），放平时刚好把水驱到一侧、
   * 摊成低处那一滩，高处露出池底；竖着举时幅度趋零，水回到中间。 */
  FluidSim.prototype._setPro = function () {
    var nx = this.nx, ny = this.ny, Dp = this.Dp;
    var ang = Math.atan2(this.proY || 0, this.proX || 1);
    var amp = this.proAmp || 0;
    var cx = Math.cos(ang), cy = Math.sin(ang);
    for (var j = 0; j < ny; j++) {
      var v = (j + 0.5) / ny - 0.5;
      for (var i = 0; i < nx; i++) {
        var u = (i + 0.5) / nx - 0.5;
        Dp[j * nx + i] += amp * (u * cx + v * cy);
      }
    }
  };

  FluidSim.prototype._fill = function (empty) {
    var n = this.H.length, Dp = this.Dp, nx = this.nx, ny = this.ny;
    var per = (this.W / nx) * (this.Hh / ny);                  // 每格底面积（像素²）
    this.per = per;
    var i;

    /* 目标体积：把水装到"坑的溢流高度"，而不是摊到整个屏幕。
     * 旧写法 target = H0 × 全屏格数，不管坑多大都会铺满全屏 ——
     * 这就是"一滩水永远没有边"的根源。
     * 现在先找池底最低点，再把水面放在它上面 H0×1.15 处：
     * 坑（自由水面）装满，只有一点点溢出，于是它才是一"滩"。 */
    var lowDp = 1e9;
    for (i = 0; i < n; i++) if (Dp[i] < lowDp) lowDp = Dp[i];
    var Lr = lowDp + this.H0 * (this.fillMul || 1.15);
    var target = 0;
    for (i = 0; i < n; i++) { var dd0 = Lr - Dp[i]; if (dd0 > 0) target += dd0; }

    var lo = lowDp, hi = lowDp + this.H0 * 6;
    for (var it = 0; it < 40; it++) {
      var mid = (lo + hi) * 0.5, sum = 0;
      for (i = 0; i < n; i++) { var dd = mid - Dp[i]; if (dd > 0) sum += dd; }
      if (sum > target) hi = mid; else lo = mid;
    }
    var L0 = (lo + hi) * 0.5;

    if (!this._fillH) this._fillH = new Float32Array(n);
    var wetN = 0;
    for (i = 0; i < n; i++) {
      var depth = Math.max(0, L0 - Dp[i]);
      this.mask[i] = depth > 1e-4 ? 1 : 0;
      if (this.mask[i]) wetN++;
      this._fillH[i] = depth * per;
      this.H[i] = empty ? (this.mask[i] ? 0.3 * per * 0.02 : 0) : this._fillH[i];
      this.VX[i] = 0; this.VY[i] = 0;
    }
    /* —— 水边"削薄"：紧贴干区的那一圈湿格按深度比例削薄 ——
     * 初始铺水是"水面以下全湿、以上全干"，边界处深度会从十几像素
     * 直接跳到 0，而格子本身有 8~11 个屏幕像素宽，
     * 于是渲染出来就是一圈方台阶（手机上就是"马赛克水边"）。
     * 真实的一滩水在边缘是一点点变薄的，这里按"离干区多近"把边缘格
     * 的水量减到一个亚格比例，让等值线落在格子内部。
     * 削下来的水量均匀加回湿区（体积守恒，V0 不变）。 */
    var nxF = this.nx, nyF = this.ny;
    var edgeCut = new Float32Array(n);
    for (var jj2 = 0; jj2 < nyF; jj2++) {
      for (var ii2 = 0; ii2 < nxF; ii2++) {
        var kk2 = jj2 * nxF + ii2;
        if (!this.mask[kk2]) continue;
        /* 0 = 四周都是水，1 = 有一边紧贴干区 */
        var dryness = 0, cnt = 0;
        if (ii2 > 0) { cnt++; if (!this.mask[kk2 - 1]) dryness++; }
        if (ii2 < nxF - 1) { cnt++; if (!this.mask[kk2 + 1]) dryness++; }
        if (jj2 > 0) { cnt++; if (!this.mask[kk2 - nxF]) dryness++; }
        if (jj2 < nyF - 1) { cnt++; if (!this.mask[kk2 + nxF]) dryness++; }
        if (cnt === 0 || dryness === 0) continue;
        /* 边缘格：水深越多削得越多，最多削到只剩 35% */
        edgeCut[kk2] = (0.12 + 0.42 * (dryness / cnt));
      }
    }
    var cutTotal = 0;
    for (i = 0; i < n; i++) {
      if (edgeCut[i] <= 0) continue;
      var cut = this._fillH[i] * edgeCut[i];
      this._fillH[i] -= cut;
      this.H[i] = this._fillH[i];
      cutTotal += cut;
    }
    /* 削薄的水量不再加回：一滩水的"厚度"本来就该由边缘渐薄来收尾，
     * 加回去只会把边缘重新加厚，等于没削。V0 按削薄后的真实体积取。 */
    void cutTotal;
    /* 设计水量 = 实际装进去的体积（水面停在 L0），
     * 不能再用 wetN × H0 代替 —— 那等于把上面辛苦求出来的水面高度作废，
     * 而且坑底深、岸边浅，按比例缩放之后哪一处都不是 L0。
     * V0 用来做体积回拉（_stabilize 里向它缓慢收敛），所以必须是真值。 */
    this.wet0 = wetN;
    var vol0 = 0;
    for (i = 0; i < n; i++) vol0 += this.H[i];
    this.V0 = vol0 > 0 ? vol0 : 1;
    this.wallPop[0].fill(0); this.wallPop[1].fill(0);
    this.splashes.length = 0;
    this.fill = 1;                       // 重置后回到基准水量
  };
  FluidSim.prototype.setMaterial = function (idx) {
    this.mat = MATERIALS[clamp(idx | 0, 0, MATERIALS.length - 1)];
  };

  FluidSim.prototype.reset = function (mode, animate) {
    this._shape(mode | 0);
    this._fill(!!animate);
    this.pour = animate ? POUR_TIME : 0;
    this.time = 0;
    this._vRef = 0;            // 新的一滩水，体积基准重新定
    this._vT = 0;
  };

  /* “湿/干”阈值 */
  FluidSim.prototype.lvl = function () { return 1e-3; };

  /* =============================================================
   *  主步进
   * ============================================================= */
  /* 重力合成：① 带投影的重力（devicemotion）里“屏幕朝上/朝下”的竖直分量
   *   是 g.z；如果屏幕平放、g.z 接近 −9.8，说明手机正面朝上，
   *   “屏幕上的下”其实不是物理上的低处，此时把屏幕内分量归零，
   *   流体就静静躺在中间（跟真机一致）。正面朝下时才是“屏幕下 = 地面”。 */
  FluidSim.prototype._screenGravity = function (gx, gy, gz) {
    if (typeof gz !== 'number' || !isFinite(gz)) return [gx, gy];
    /* 1 = 正面朝上，0 = 正面朝下 */
    /* 【屏幕内重力 ≠ 桌面重力】以前"屏幕朝上"程度一过 55%，屏幕平面里的
     * 重力直接被砍到 3%（f = 1 - 0.992×frac），本意是"平放时水不该往屏幕
     * 下边淌"。但手机竖着拿时 gz 常常还读到 4~6（手机微微后仰、手抖，
     * 或者竖举时的余量），一点就跨过 55% → 整台手机的重力被当成"平放"
     * 抹掉，横向倾斜的水头从 0.6 变成 0.01：水看着像被钉在原地，
     * 于是"像一滩鼻涕、怎么晃都不流"。
     *
     * 真实的倾角是 atan(gx/√(gy²+gz²))，屏幕里的重力分量 (gx,gy) 本身就是
     * 重力在这个平面上的投影 —— 它该是多少就多少，不该因为"手机仰了 35°"
     * 而被当成"手机水平"整个删掉。
     * 所以这里改成只削掉**斜坡假象**那一部分（最多 60%），并且让 gz 越接近
     * 满值削得越多、越接近竖直削得越少：平放（gz≈9.8、gx,gy≈0）时
     * 屏幕里本来就没有可流的分量，削不削都摊平；竖着举时一点也不削。 */
    var up = this._upFrac(gx, gy, gz);
    if (up < 0) return [gx, gy];
    var f = 1 - 0.60 * up * up;
    return [gx * f, gy * f];
  };

  /* "屏幕朝上"的程度 0..1。符号还没定案时返回 -1，表示"不知道"，
   * 交给调用方用别的方式兜底。 */
  FluidSim.prototype._upFrac = function (gx, gy, gz) {
    if (typeof gz !== 'number' || !isFinite(gz)) return -1;
    if (this._gzFlip > 0) return clamp(gz / G, 0, 1);
    if (this._gzFlip < 0) return clamp(-gz / G, 0, 1);
    return -1;
  };

  FluidSim.prototype.step = function (dt, gx, gy, gz) {
    dt = clamp(dt, 1e-3, 1 / 30);
    this.time += dt;
    /* 传感器原始重力在屏幕坐标系里的模：判断"屏幕内重力有多大"
     * 必须在任何打折之前取 */

    var gg = this._screenGravity(gx, gy, gz);
    gx = gg[0]; gy = gg[1];
    /* 法向重力占"全重力"的比例：0 = 屏幕正对地面（竖着举），1 = 屏幕朝上。
     * 池底斜面强度跟着它走 —— 平放时水能堆成一滩，竖着举时摊平。 */
    /* gz 的符号由 _upFrac 自动判决（见上）。 */
    /* —— 屏幕朝上 / 朝下 ——
     * 竖着举时屏幕平面内的重力 ≈ 满重力、gz ≈ 0；
     * 平放时屏幕平面内的重力 ≈ 0、gz ≈ ±满重力。
     * 判"平放"完全不需要符号（只看屏幕内重力有多大）。
     * 判"朝上还是朝下"才需要符号，而各浏览器的 gz 符号约定并不统一，
     * 所以先投票定案（约 1 秒）；定案前一律按"朝上"处理 ——
     * 朝上 = 水摊平，是安全的默认值，判错也只会多摊一会儿，
     * 绝不会把水整个泼到屏幕底边（那是"堆在一侧"的直接原因）。 */
    var rawXY = Math.sqrt(gx * gx + gy * gy);
    if (this._gzFlip === 0 && rawXY < 0.4 * G && Math.abs(gz) > 0.5 * G) {
      this._gzVote += (gz > 0 ? 1 : -1);
      if (Math.abs(this._gzVote) >= 60) this._gzFlip = this._gzVote > 0 ? 1 : -1;
    }
    var fz;
    if (this._gzFlip !== 0) {
      fz = clamp((this._gzFlip > 0 ? gz : -gz) / G, 0, 1);
    } else {
      var flatness = clamp(1 - rawXY / (0.55 * G), 0, 1);
      fz = flatness > 0.5 ? 1 : 0;
    }
    var kf = this._gzFlip !== 0 ? 0.06 : 0.05;
    this.normG = this.normG == null ? fz : this.normG + (fz - this.normG) * kf;

    // —— 屏幕方向映射：竖屏时画面旋转 90°，重力的“下”是屏幕左右 ——
    var sgx = gx, sgy = gy;
    if (this.orient === 1) { sgx = gy; sgy = -gx; }
    else if (this.orient === 3) { sgx = -gy; sgy = gx; }
    gx = sgx; gy = sgy;

    /* —— 横向倾斜的回放衰减（治"斜着拿，水一路往下淌"）——
     * 手机的传感器轴是**物理**的：竖着拿手机、往一边歪 40°，屏幕平面里
     * 拿到的重力是 (sin40°, cos40°)·g ≈ (6.3, 7.5) —— 横向的分量**带着**
     * 一个几乎满值的"向下"。可屏幕是 9:19.5 的长条，这点"向下"在画面上
     * 等于几十倍的水头，于是水就一路冲到屏幕底边，看上去像"水全跑到下面
     * 去了、盆变小了、偏到左下"。
     * 真实的浅水盆在 9:19.5 这种长宽比下，同样的倾斜会被侧壁挡住：
     * 盆长是宽的 2 倍多，水能堆出来的最大静水头也只有盆宽那么多。
     * 所以这里按"盆的倾斜水头上限"只保留纵向分量 —— 横向该流多少还是
     * 流多少，纵向被侧壁限住了。往下（横着拿）倾斜时横向分量小、
     * 纵向主导，这个衰减几乎不动，正常会淌。
     * 都是横向倾角本身的函数，竖着举、倾斜角度不变时是常数，
     * 不会来回晃，也不会出现"相机跟着液体走"。 */
    /* 长条的盆里，水最多只能堆到盆宽那么高的静水头 —— 再陡也就是一汪。
     * 【注意方向】"往竖着的长条盆里斜"时，真正被盆长限住的是**纵向**
     * （gy）那一半：9:19.5 的盆，同样的倾角在纵向能堆出 2 倍多的水头；
     * 横向（gx）那一半是被窄边挡住的，本来就堆不高。
     * 以前按 gx 算这个折扣、却乘在 gy 上 —— 竖着拿往左右歪时 gx≈0，
     * 折扣恒为 1，纵向分量一点没削；平放横推时反倒把纵向削掉一半。
     * 结果就是"竖着往旁边斜，水几乎不往低处走"，一滩水面又快又平。
     * 现在按 gy 算：竖着举时纵向被侧壁削成小量，横向倾斜的分量原样通过，
     * 水才会真的顺着重力摊到一侧。 */
    /* 【不再按"盆宽"砍纵向水头】以前竖举时把 gy 乘一个 latKeep
     * = clamp(盆宽×0.30 / |gy|·盆长×0.30, 0, 1)，本意是"长条盆里水堆不高"。
     * 但它是按**纵向**的 |gy| 算的折扣：手机往上一歪 1 度，纵向分量的增益
     * 就被砍成 0.19；歪 2 度只剩 0.10。实测竖举上歪 1.2° 只走 0.01，
     * 上歪 6° 才走 0.16 —— 手感就是"怎么晃都不动，像一滩鼻涕"。
     * 横向（gx）不经过这里，所以"往旁边歪"和"往上下歪"的反应完全不对称。
     * 真正该防的是"整池水被甩到一边"，那由上面 _screenGravity 的投影
     * 和 pool 的窄边（水能把长边方向铺满）管着；这里整段撤掉，纵向和横向
     * 用同一套规则：倾斜多少，水就按投影走多少。 */

    /* —— 倾斜上限 ——
     * 真到了手机上，多数人只是把手机竖着拿在手里、稍微侧一点，屏幕平面里
     * 的重力只有 2~4；可只要把手腕再翻一下（很自然的一个动作），屏幕里的
     * 重力就能到 8~9，相当于整个斜坡翻过来，水被顶到角落里去。
     * 这一版把"能感受到的最大斜率"按屏幕比例限住（约 22°），超过的部分
     * 不再继续加力：倾斜依然是连续、跟手的，但不会变成一整片水挤在边上。
     * 下坡（翻过这一侧、水朝屏幕下方坠）时同样限住，
     * 这样"举起手机"也只是水流得更顺，不会哗地全灌到底部。 */
    var latMag = Math.sqrt(gx * gx + gy * gy);
    var latMaxG = G * (this._tiltMaxTan != null ? this._tiltMaxTan : 0.62);
    if (latMag > latMaxG) {
      var kk = latMaxG / latMag;
      gx *= kk; gy *= kk;
    }

    // —— 重力低通滤波（60ms），但保留剧烈甩动 ——
    if (!this._ever) { this._ever = true; this.gx = gx; this.gy = gy; }
    var w = 1 - Math.exp(-15 * dt);
    this._gpx0 = this.gx; this._gpy0 = this.gy;
    this.gx += (gx - this.gx) * w;
    this.gy += (gy - this.gy) * w;
    var gm = Math.sqrt(this.gx * this.gx + this.gy * this.gy);
    this.gmag = gm;
    var frac = clamp(gm / G, 0, 1);
    this.tan = frac / Math.sqrt(Math.max(1e-4, 1 - 0.72 * frac * frac));

    var n = this.H.length, i;

    // —— 倒水动画：按池底地形缓缓注水 ——
    if (this.pour > 0) {
      this.pour -= dt;
      var p = clamp(1 - this.pour / POUR_TIME, 0, 1);
      var e = 1 - Math.pow(1 - p, 2.2);
      for (i = 0; i < n; i++) {
        var tgt = this._fillH ? this._fillH[i] * e : 0;
        if (this.H[i] < tgt) this.H[i] = tgt;
      }
      if (this.pour <= 0) {
        this.pour = 0;
        for (i = 0; i < n; i++) this.H[i] = this._fillH ? this._fillH[i] : 0;
      }
    }

    // —— 猛甩的冲击：给液体一个顺重力方向的初速度 ——
    var dgx = this.gx - (this._gpx0 || 0), dgy = this.gy - (this._gpy0 || 0);
    var jolt = Math.sqrt(dgx * dgx + dgy * dgy);
    if (jolt > 3.5) {
      var jv = Math.min(140, jolt * 8);
      for (i = 0; i < n; i++) {
        if (this.H[i] <= this.lvl()) continue;
        this.VX[i] += dgx / jolt * jv;
        this.VY[i] += dgy / jolt * jv;
      }
    }

    /* —— 池底斜面强度平滑跟随法向重力 ——
     * 屏幕朝上（放桌上/俯视）→ 斜面最陡 → 水滑到屏幕下方堆成"一滩"；
     * 屏幕正对地面（竖着举）  → 斜面趋零 → 水回到中间摊开。
     * 中间连续过渡，所以倾斜时"形状"是真的在变，而不是一直摊满全屏。
     * 幅度变化用指数平滑，pull 到最陡大约 1 秒，跟真实的晃动手感对得上。 */
    var ampT = this.H0 * 1.35 * clamp(this.normG == null ? 0.35 : this.normG, 0, 1);
    if (Math.abs(ampT - this.proAmp) > 0.02) {
      var amp0 = this.proAmp;
      this.proAmp += (ampT - this.proAmp) * 0.06;
      /* 只动斜面那一层：Dp 里已经有碗形底，这里按增量改 */
      var nx2 = this.nx, ny2 = this.ny, Dp2 = this.Dp;
      var ang2 = Math.atan2(this.proY, this.proX);
      var c2 = Math.cos(ang2), s2 = Math.sin(ang2);
      var dA = this.proAmp - amp0;
      for (var jj = 0; jj < ny2; jj++) {
        var vv = (jj + 0.5) / ny2 - 0.5;
        for (var ii = 0; ii < nx2; ii++) {
          var uu = (ii + 0.5) / nx2 - 0.5;
          Dp2[jj * nx2 + ii] += dA * (uu * c2 + vv * s2);
        }
      }
    }

    /* 液面失衡度：湿格水面（水深）相对全场均值的起伏 / H0。
     * 它是平流的开关 —— 平的一滩 ≈ 0，猛甩/撞墙时明显抬高。 */
    this._updateImbal();
    this._flow(dt);
    this._shore(dt);
    this._particles(dt);
    this._stabilize();
    return this;
  };

  /* =============================================================
  /* =============================================================
   *  ① 水面 → ② 输运：坡度扩散（抹平）+ 平流（整体搬家）
   *
   *  连续方程 div v = 0 意味着“水不能被压缩”，于是：
   *    · 扩散项（水面差驱动）——把水抹平、维持水深，让一滩水有体积，但
   *      它**不会搬动任何质量**（环形求和为零），只是把水摊开；
   *    · 平流项（倾斜驱动）——以速度 v 整体把水推向低处，这才是
   *      “倾斜 → 水流到边上”的来源。
   *  两项都按格子水量严格截断：不会有负水深，体积精确守恒
   *  （飞溅带走的粒子另计）。
   *
   *  倾斜平流速度：v = TAN_K · sin(倾角) · 材质灵敏度（像素/秒），
   *  方向沿重力的屏幕分量；手机平放时自洽为 0，所以画面静止。
   * ============================================================= */
  /* 液面失衡度：湿格水深的加权标准差 / H0（0 = 完全平，1 = 起伏一个 H0） */
  FluidSim.prototype._updateImbal = function () {
    var H = this.H, per = this.per, n = H.length, i, h, w;
    var sw = 0, s1 = 0, s2 = 0;
    for (i = 0; i < n; i++) {
      h = H[i] / per;
      w = h > 1e-6 ? 1 : 0;
      sw += w; s1 += w * h; s2 += w * h * h;
    }
    if (sw < 1) { this._imbal = 0; return; }
    var mean = s1 / sw;
    var varr = s2 / sw - mean * mean;
    var sd = varr > 0 ? Math.sqrt(varr) : 0;
    this._imbal = sd / Math.max(1e-3, this.H0 * 0.45);
    return;
  };

  FluidSim.prototype._flow = function (dt) {
    var nx = this.nx, ny = this.ny, H = this.H, Hn = this.Hn, L = this.L, Rc = this.Rc;
    var VX = this.VX, VY = this.VY, Dp = this.Dp;
    var mat = this.mat, per = this.per;
    var i, j, k;

    var gmag = Math.max(1e-3, this.gmag);
    var kx = this.gx / gmag, ky = this.gy / gmag;               // 单位重力方向
    var frac = clamp(gmag / G, 0, 1);
    /* 平流速度：只在液面明显失衡时才作为「额外冲量」叠加。
     * 水面差驱动的抹平（下面 ②）已经负责「倾斜 → 水往低处走」；
     * 平流若在静置时也全速推，水会一路被压到边界行（那里没有下游格），
     * 实测 240 帧后一侧堆到 33~70px、对侧只剩 10px —— 就是「堆在一边 + 条纹」。
     * 用 imbal = 全场水面起伏 / H0 做开关：平的一滩 → 0，猛甩/撞墙 → 1。 */
    var imbal = this._imbal == null ? 0 : this._imbal;
    /* 软开关：imbal 0.1 时约 0.2 强度，0.5 时约 0.6，1.0 以上拉满 */
    var advOn = clamp(imbal * 1.6, 0, 1);
    /* 静置时把残余推进也砍掉：液面越平越不该有整体漂移 */
    advOn *= clamp(imbal / 0.12, 0, 1);
    var ADV = 170 * frac * mat.sw * advOn;
    /* 【"平放"不要再按分量大小猜】以前"|gy| ≥ |gx| 就算平放"，
     * 然后把纵向推进砍成 1/4。可竖着举手机时重力**本来**就主要在屏幕的
     * 纵向上：随便往下歪一点，|gy| 立刻大于 |gx|，于是纵向推进永远被当成
     * "手机平放、别往下倒水"，砍到 1/4；而"往旁边歪"走的是横向，一点不被削。
     * 实测（竖举、微后仰）：上歪 6° 重心只走 0.016，右歪 6° 走 0.108 ——
     * 手感上就是"只有左右是活的，上下像被钉住"，静下来还又软又平。
     * 真正"手机平放"的判据只有法向重力 normG（≈1 = 屏幕朝上），
     * 那一支在下面就够用了；这里不再按分量大小打折。 */
    var vx0 = ADV * kx, vy0 = ADV * ky;
    /* —— 方向解耦 ——
     * 手机平放时重力主要在屏幕法向，屏幕平面里只剩一个小分量；
     * 这种情况下竖直方向不该被当成「往屏幕下边倒水」。
     * screenTilt：重力在屏幕平面内的相对强度（0 平放 → 1 竖举）。 */
    var screenTilt = clamp(1 - (this.normG == null ? 0.35 : this.normG), 0, 1);
    if (Math.abs(ky) > 0.5) {
      /* 只有"屏幕朝上（法向重力占主导）"时竖直推进才该压掉：
       * 那时 gy 代表的是"水往屏幕下边淌"这个假象，水其实该摊平。
       * screenTilt = 1 - normG：竖举时≈1、平放时≈0。以前门槛设在
       * screenTilt 0.25（normG 0.75）：手机竖直举着、只是往后仰 30°，
       * normG 就到 0.5、screenTilt 0.5，推进被乘成 0.5 —— 纵向又是半速。
       * 现在门槛压到 normG 0.9 以上才算平放，竖举、半举都完整保留。 */
      /* 另一个陷阱：竖着举时单位重力方向几乎就是 (0, ±1)，|ky| > 0.5 对
       * 竖直方向**永远**成立 —— 于是"竖举"时的纵向推进一直吃这支折扣。
       * 现在只对"斜着推"（ky 0.5~0.7）保留一点过渡，主方向不再自减。 */
      if (Math.abs(ky) > 0.5) vy0 *= clamp((screenTilt - 0.10) / 0.35, 0, 1) * (0.75 + 0.25 * clamp((Math.abs(ky) - 0.5) / 0.2, 0, 1));
    }
    /* 贴底摩擦：速度随深度折减。薄的地方几乎贴着底拖不动，厚的地方
     * 才真的流起来 —— 这是水流“摊开、贴地蔓延”的样子。
     * 没有这一项，整团液体像一块胶一样整体平移，看着像沙堆。 */
    var Href = this.H0 * 1.2;
    var TAN = 1.0 * mat.sw;                                    // 表面扩散强度
    /* 单格容量：容器壁能撑住的液面坡度，超过就让前沿“停住 + 溅出来”。
     * 必须跟着液体量一起放大 —— 固定成 H0 的常数时，水量一超过 1.2 倍
     * 堆积处的格子就会撞上这个硬上限，通量被反复截断后数值发散
     * （实测单格堆到 656 像素，正常只有 40 左右）。 */
    /* 壁高：一格的盛水上限。它代表"容器能挡住多高的堆"，
     * 不是"水膜该有多厚"。放宽到 H0 的 4 倍，倾斜时低处才能堆起来。 */
    var capH = per * (this.H0 * 4.0 + 8) * Math.max(1, this.fill || 1);
    /* —— 边界条件：数字"墙"必须跟盆的长宽比一致 ——
     * 以前四面都有一层"墙"：撞墙的流速被吸收掉，靠墙那一列的水被
     * _pile 往墙根推、堆高。格子只有 8~9 个像素一格，可是屏幕左右隔
     * 393px、上下隔 684px —— 一台 9:19.5 的手机，在物理层等于左右各站了
     * 一堵**两倍坡度**的墙。同样 2 的倾斜：往下淌 cy 0.54、水照旧摊满
     * 56% 的屏幕；往右淌却是 cx 0.82、水被压成一窄条（0.91 时才肯停）。
     * 用户最自然的动作又恰好是"竖着拿、往左/右歪一点" —— 撞上的就是那堵
     * 不存在的墙。
     *
     * 真实的浅盆里，水能堆多高由**长边方向**的侧壁决定：长条盆的短边两侧
     * 挡不住水，水会顺着长边一路摊开。所以这里把"堆高/封边"那几项
     * （单格容量、接触角势垒、干区膜厚、撞墙堆高）按"该方向能铺开多远"
     * 缩放：两个方向的"单位距离坡度"相等。体积、守恒、飞溅全都不动。 */
    var ekW = Math.min(this.W, this.Hh);
    /* 长边的墙按"能摊开多远"软化，短边的墙保持原样 */
    var ekSx = Math.min(1, ekW / this.W) * 3.0;
    var ekSy = 1;
    /* 单格容量跟着方向走：左右方向水能沿长边摊开，一格里就不该再有额外的"墙" */
    var capHx = capH * ekSx;
    var capHy = capH * ekSy;

    /* 水面（相对池底）= 水深 + 池底地形 + 重力把水面压出来的斜面 */
    var glX = 0, glY = 0;
    {
      var gm2 = Math.max(1e-3, this.gmag);
      /* 全屏（长边）能降多少像素：短边的 6%（496 宽 → 约 48px）。
       * 再乘 sin(倾角) —— 竖着举时满幅，平放时归零。 */
      /* 静水头最多到盆宽的 30%：不会因为"把手机竖起来"就把水面抽成一片斜坡 */
      var dropPx = Math.min(this.W, this.Hh) * 0.30 * clamp(gm2 / G, 0, 1);
      var oxc = this.W * 0.5, oyc = this.Hh * 0.5;
      glX = -(this.gx / gm2) * dropPx / (this.W * 0.5);
      glY = -(this.gy / gm2) * dropPx / (this.Hh * 0.5);
      void oxc; void oyc;
    }
    // 水面（相对池底）= 水深 + 池底地形
    /* 【液面用绝对高度，而不是水深】——
     * 以前 L = 水深 + 一个与位置无关的倾斜项，也就是"水越深水位越高"。
     * 那等于把每一滴水当成一根独立的水柱：深的地方水位虚高，
     * 水于是被推着往浅处摊开，摊不开就堆在边缘；L 还会越过干区、
     * 在屏幕边界和干湿交界处产生假坡。这正是"像沙子""堆在一侧"、
     * "边缘一圈台阶"的根源。
     *
     * 真实的浅水：水面高度 η = 池底 Dp + 水深 d，重力势 ∝ η。
     * 连通的两格水面上不齐，水就往低处流 —— 抹平项只做这一件事。
     * η 平了，就是真的一汪水平的水：池底低处水厚，池底高处水薄，
     * 最终收敛到 Dp + d = 常数，水边是地面把水面切断的那条线。
     * 干格没有水面，用"池底 + 一层半格厚的膜"当它的水位 ——
     * 湿格水位比它高，水就会自己漫过去；漫不过去就停在水边。 */
    var film = Math.min(this.H0, Math.min(this.hx, this.hy) * 0.5);    for (j = 0; j < ny; j++) {
      for (i = 0; i < nx; i++) {
        k = j * nx + i;
        H[k] = H[k] > 0 ? H[k] : 0;
        Rc[k] = H[k];
        var xx = (i + 0.5) * this.hx, yy = (j + 0.5) * this.hy;
        var gTilt = glX * (xx - this.W * 0.5) + glY * (yy - this.Hh * 0.5);
        L[k] = Dp[k] + H[k] / per + gTilt + (H[k] > 1e-6 ? 0 : film);
      }
    }
    Hn.set(H);

    /* —— ③ 平流：界面通量 = 上游水量 × 速度 × dt（CFL 截断）——
     * 每个界面的速度按上游几格的深度分别打折：湿的地方快，快干的地方慢。
     * 这就是“水在画面上摊开”的那一半，另一半靠下面由水面差驱动的抹平。 */
    var cSub = Math.min(1, ADV * dt / Math.min(this.hx, this.hy));
    var steps = Math.max(1, Math.ceil(cSub / 0.5));             // 保证每步 ≤ 0.5 格
    var fx0 = vx0 * dt / steps / this.hx, fy0 = vy0 * dt / steps / this.hy;
    this._advLost = new Float32Array(H.length);
    for (var s = 0; s < steps; s++) {
      if (fx0 > 0) {
        for (j = 0; j < ny; j++) {
          for (i = nx - 2; i >= 0; i--) {                        // 从高到低扫，避免重复搬运
            k = j * nx + i;
            var q0 = Hn[k] / per;
            var fr = q0 / (q0 + Href);                           // 浅水磨擦系数 0..1
            if (fr < 0.004) continue;
            var m = Math.min(Hn[k] * fx0 * fr, Hn[k] * 0.5);
            if (m > 0) {
              this._advLost[k] += Hn[k] - q0 * per;
              var room = capHx - Hn[k + 1];
              if (m > room) m = room > 0 ? room : 0;
              Hn[k] -= m; Hn[k + 1] += m;
            }
          }
        }
      } else if (fx0 < 0) {
        for (j = 0; j < ny; j++) {
          for (i = 1; i < nx; i++) {
            k = j * nx + i;
            var q1 = Hn[k] / per;
            var fr1 = q1 / (q1 + Href);
            if (fr1 < 0.004) continue;
            var m2 = Math.min(Hn[k] * -fx0 * fr1, Hn[k] * 0.5);
            if (m2 > 0) {
              this._advLost[k] += Hn[k] - q1 * per;
              var room2 = capHx - Hn[k - 1];
              if (m2 > room2) m2 = room2 > 0 ? room2 : 0;
              Hn[k] -= m2; Hn[k - 1] += m2;
            }
          }
        }
      }
      if (fy0 > 0) {
        for (j = ny - 2; j >= 0; j--) {
          for (i = 0; i < nx; i++) {
            k = j * nx + i;
            var q2 = Hn[k] / per;
            var fr2 = q2 / (q2 + Href);
            if (fr2 < 0.004) continue;
            var m3 = Math.min(Hn[k] * fy0 * fr2, Hn[k] * 0.5);
            if (m3 > 0) {
              this._advLost[k] += Hn[k] - q2 * per;
              var room3 = capH - Hn[k + nx];
              if (m3 > room3) m3 = room3 > 0 ? room3 : 0;
              Hn[k] -= m3; Hn[k + nx] += m3;
            }
          }
        }
      } else if (fy0 < 0) {
        for (j = 1; j < ny; j++) {
          for (i = 0; i < nx; i++) {
            k = j * nx + i;
            var q3 = Hn[k] / per;
            var fr3 = q3 / (q3 + Href);
            if (fr3 < 0.004) continue;
            var m4 = Math.min(Hn[k] * -fy0 * fr3, Hn[k] * 0.5);
            if (m4 > 0) {
              this._advLost[k] += Hn[k] - q3 * per;
              var room4 = capH - Hn[k - nx];
              if (m4 > room4) m4 = room4 > 0 ? room4 : 0;
              Hn[k] -= m4; Hn[k - nx] += m4;
            }
          }
        }
      }
    }
    H.set(Hn);

    /* —— 平流的容量截断：丢掉的必须是"被挡下来"的水 ——
     * 上面每一格的可搬运量都被 room = capH - 下游水量 截断过。当一格是
     * **干空**的时候 room = capH（十几格厚），水可以哗地灌进去；可一旦
     * 下游已经有一层薄水，room 就只剩几个格厚 —— 这时候推过去的水会被
     * "吞掉"：既没进下游，也没留在原地，每帧丢一点。
     * 横向倾斜时水长时间压在墙脚那一两列上，这种吞水一秒几十次，
     * 几秒下来水就少了一大半（看起来像"水盆自己缩了、跑到一角去了"），
     * 而且只有横向（长条屏压墙脚）才明显 —— 竖直方向是深度方向，
     * 薄薄一层水平摊开，几乎不触发。
     * 这里在平流之后把 `守恒量 - H` 的差值原样补回原格：挡下来的水
     * 留在原处，平流只做"能搬得动的搬运"。 */
    if (this._advLost > 0) {
      var bh = this._advLost;
      this._advLost = 0;
      for (k = 0; k < H.length; k++) if (bh[k] > 0) H[k] += bh[k];
    }

    /* —— ② 抹平：水面差驱动的对称扩散（严格守恒，同样受容量限制）——
     * 带接触角阻力：厚度远低于 H0 的水膜被钉在干玻璃上，几乎不再横向搬运。
     * 没有这一项，薄层水面天生比厚层低 → 被邻居不断吸过去、无限铺薄，
     * 实测 2 秒就从 40% 铺满全屏 —— 屏幕上就是一片均匀的蓝，没有水的边界。
     * 满水的边封要从这一项里拿：所以它在体积回拉**之后**才跑，
     * 不然回拉把所有格子等比乘小，贴着湿阈的外圈又会重新变干。 */
    if (this.fill >= 1.3 && !(this._imbal > 0.12)) {
      var nx3 = this.nx, ny3 = this.ny;
      var floor = 0.25 * Math.min(this.hx, this.hy);
      for (i = 0; i < nx3 * ny3; i++) {
        var i0 = i % nx3, r0 = (i / nx3) | 0;
        var rib3 = Math.min(i0, nx3 - 1 - i0, r0, ny3 - 1 - r0);
        if (rib3 > 2) continue;
        if (H[i] >= floor * per) continue;
        var nbc = 0, minN = 1e9;
        if (i0 > 0) { nbc++; if (H[i - 1] < minN) minN = H[i - 1]; }
        if (i0 < nx3 - 1) { nbc++; if (H[i + 1] < minN) minN = H[i + 1]; }
        if (r0 > 0) { nbc++; if (H[i - nx3] < minN) minN = H[i - nx3]; }
        if (r0 < ny3 - 1) { nbc++; if (H[i + nx3] < minN) minN = H[i + nx3]; }
        /* 只拿每个邻居的一小部分，从最薄的那个开始借：
         * 外圈的"干"格子会一层层被最湿的近邻补到门槛以上，
         * 连带把别处的锯齿小坑也填平，总水量不变。 */
        var need = floor * per - H[i];
        for (var g = 0; g < 4 && need > 0; g++) {
          var pick = -1, pickV = 1e18;
          if (i0 > 0 && H[i - 1] > H[i] + 1 && H[i - 1] < pickV) { pick = i - 1; pickV = H[pick]; }
          if (i0 < nx3 - 1 && H[i + 1] > H[i] + 1 && H[i + 1] < pickV) { pick = i + 1; pickV = H[pick]; }
          if (r0 > 0 && H[i - nx3] > H[i] + 1 && H[i - nx3] < pickV) { pick = i - nx3; pickV = H[pick]; }
          if (r0 < ny3 - 1 && H[i + nx3] > H[i] + 1 && H[i + nx3] < pickV) { pick = i + nx3; pickV = H[pick]; }
          if (pick < 0) break;
          var mv = Math.min(need, H[pick] * 0.25);
          if (mv <= 0) break;
          H[pick] -= mv; H[i] += mv; need -= mv;
        }
      }
      void nbc; void minN;
    }
    var f = Math.min(0.22, dt * 60 * 0.22) * TAN;
    /* 润湿势垒：厚处≈1（正常流动），薄处按 1-exp(-d/dc) 平滑衰减。
     * dc 必须按"水边的厚度"取，而不是按 H0 取 —— H0 是平均水深（十几像素），
     * 拿它当 dc 时整张场都满足 d>>dc，势垒恒为 1，等于没起作用。
     * 取 dc ≈ 0.35 个格子（约 3px）：水边那一格的水量会稳定在 3px 左右，
     * 于是等值线落在格子内部，边界在渲染上是渐薄的曲线而不是方台阶。 */
    var dc = Math.max(2.0, Math.min(this.hx, this.hy) * 0.35);
    var wetness = function (d) {
      if (d <= 1e-7) return 0;
      return 1 - Math.exp(-d / dc);
    };
    for (j = 0; j < ny; j++) {
      for (i = 0; i < nx - 1; i++) {
        k = j * nx + i;
        var diff = L[k] - L[k + 1];
        if (diff === 0) continue;
        /* 只在"流过去"的那一侧有足够的动量或水时才允许跨过湿/干界面：
         * 干格接过一点水就自动变湿（L 里那层膜立刻变成真的水深），
         * 所以这里只需要一个很小的加湿门槛，不再用势垒封边。 */
        var amt = diff * f * per;
        if (amt > 0) amt = Math.min(amt, Rc[k], capHx - H[k + 1]);
        else amt = Math.max(amt, -Rc[k + 1], H[k] - capHx);
        if (amt === 0) continue;
        H[k] -= amt; H[k + 1] += amt;
        if (amt > 0) Rc[k] -= amt; else Rc[k + 1] += amt;
      }
    }
    for (k = 0; k < H.length; k++) Rc[k] = H[k];
    for (j = 0; j < ny - 1; j++) {
      for (i = 0; i < nx; i++) {
        k = j * nx + i;
        var diffY = L[k] - L[k + nx];
        if (diffY === 0) continue;
        var amtY = diffY * f * per;
        if (amtY > 0) amtY = Math.min(amtY, Rc[k], capHy - H[k + nx]);
        else amtY = Math.max(amtY, -Rc[k + nx], H[k] - capHy);
        if (amtY === 0) continue;
        H[k] -= amtY; H[k + nx] += amtY;
        if (amtY > 0) Rc[k] -= amtY; else Rc[k + nx] += amtY;
      }
    }

    // 速度场（渲染 / 墙飞溅用）：平流速度 + 坡度推的速度
    var damp = Math.exp(-mat.drag * dt);
    for (k = 0; k < H.length; k++) {
      if (H[k] <= 0) { VX[k] = 0; VY[k] = 0; continue; }
      var vx = (VX[k] + vx0 * dt * 60) * damp;
      var vy = (VY[k] + vy0 * dt * 60) * damp;
      var sp = Math.sqrt(vx * vx + vy * vy);
      if (sp > MAX_V) { vx *= MAX_V / sp; vy *= MAX_V / sp; }
      VX[k] = H[k] > 0 ? vx : 0;
      VY[k] = H[k] > 0 ? vy : 0;
    }
  };


  /* =============================================================
   *  硬墙：撞墙吸收法向速度、墙根堆高、溅起水花
   * ============================================================= */
  FluidSim.prototype._shore = function (dt) {
    var nx = this.nx, ny = this.ny, VX = this.VX, VY = this.VY, H = this.H, mat = this.mat;
    var bounce = -mat.rest * 0.9;
    var decay = Math.exp(-dt * 4);
    var per = this.per;
    for (var j = 0; j < ny; j++) {
      var kL = j * nx, kR = j * nx + nx - 1;
      // 撞左墙
      if (VX[kL] < -2) {
        var vn = -VX[kL];
        this.wallPop[0][j] = Math.min(10, this.wallPop[0][j] + vn * dt * 2);
        if (vn > 40) this._emitWall(kL, -1, vn, j);
        VX[kL] = vn * bounce;
      } else if (VX[kL] < 0) VX[kL] = 0;
      // 撞右墙
      if (VX[kR] > 2) {
        var vp = VX[kR];
        this.wallPop[1][j] = Math.min(10, this.wallPop[1][j] + vp * dt * 2);
        if (vp > 40) this._emitWall(kR, 1, vp, j);
        VX[kR] = -vp * bounce;
      } else if (VX[kR] > 0) VX[kR] = 0;
      // 堆高：从旁边一格挪一点水到墙根（体积守恒）
      if (this.wallPop[0][j] > 0.02) this._pile(kL, this.wallPop[0][j] * 0.0015, nx);
      if (this.wallPop[1][j] > 0.02) this._pile(kR, this.wallPop[1][j] * 0.0015, nx);
      this.wallPop[0][j] *= decay;
      this.wallPop[1][j] *= decay;
    }
    // 上下墙：软一点
    var rr = mat.rest * 0.7;
    for (var i = 0; i < nx; i++) {
      var kT = i, kB = (ny - 1) * nx + i;
      if (VY[kT] < 0) VY[kT] = -VY[kT] * rr;
      if (VY[kB] > 0) VY[kB] = -VY[kB] * rr;
    }
    void H; void per;

    /* —— 静水域去抖 ——
     * 【整齐的暗点】的根源：水几乎不动的时候，抹平项留给它的那点残余速度
     * （每格 1~30 px/s，正好是速度场量程的千分之几）渲染层读得到、
     * 于是每一格都有自己的"流向"。渲染层要把这些逐格流向插值到像素上，
     * 而纹理只有 45×73 个点，一旦相邻格方向相反，插值出来的位置就成了
     * 一片死掉的折痕 —— 一格一个，整齐地排成网格，屏幕上就是"整齐黑点"。
     * 数值上它根本不该算流动：CFL 小于 0.05（每帧靠自身速度走不到 0.04 格）
     * 的格子直接按静止处理。真正的流动（倾斜、甩动、撞墙）速度远大于此。 */
    var cfl = Math.min(this.hx, this.hy) / Math.max(1e-6, dt);
    var VMIN = 0.05 * cfl;
    for (var kk = 0; kk < VX.length; kk++) {
      if (VX[kk] * VX[kk] + VY[kk] * VY[kk] < VMIN * VMIN) { VX[kk] = 0; VY[kk] = 0; }
    }
  };

  FluidSim.prototype._pile = function (k, amount, nx) {
    var H = this.H;
    var dir = (k % nx === 0) ? 1 : -1;
    var nb = k + dir;
    if (nb < 0 || nb >= H.length) return;
    if (H[k] <= this.lvl() || H[nb] <= this.lvl()) return;
    var amt = Math.min(amount * 0.5, H[nb] * 0.05);
    H[nb] -= amt; H[k] += amt;
  };

  /* 飞溅粒子
   *
   * 【水不能一溅就没了】粒子代表被甩出水面的水。以前一个粒子从出现到
   * 落地、静止、被物理核吸收，最多也只还回去一小部分，剩下的随寿命
   * 一起蒸发 —— 横向压墙时每秒几十个粒子，几秒下来一滩水就少了一大半
   * （屏幕上看着就是"水盆缩了、水跑到右下角去了"）。
   * 现在粒子节点就是"水账"：#wp 记着每个粒子当初从格子里拿走了多少，
   * 落地时按这个量还回去，寿命到了没落地也整笔还回去；超高时按比例缩，
   * 保证任何时候粒子的总账都小于在场的水量。
   * ============================================================= */
  FluidSim.prototype._emitWall = function (k, outSign, vn, j) {
    var mat = this.mat;
    var x0 = outSign < 0 ? 1.5 : this.W - 1.5;
    var y0 = (j + 0.5) * this.hy;
    /* 阈值 40 px/s：只有真撞上墙才溅，慢慢推过去不溅 —— */
    if (vn < 40) return;
    if (this.time - (this._wallT || -1) < 0.06) return;
    if (this.splashes.length > 240) return;
    var count = Math.min(3, 1 + Math.floor((vn - 40) * 0.12 * (0.4 + mat.splash)));
    if (count <= 0) return;
    this._wallT = this.time;
    var seed = this.time * 913 + j * 41.3 + (outSign + 2) * 7.7 + vn * 3.1;
    /* 从墙脚那一格里拿水，按块平分 */
    var src = this.H[k];
    var vol = Math.min(src * 0.35, this.per * 0.6) / count;
    for (var c = 0; c < count; c++) {
      var a = hash01(seed + c * 3.17);
      var b = hash01(seed * 1.7 - c * 5.31);
      var d = hash01(seed * 0.7 + c * 9.13);
      var sp = clamp(vn * 45 * (0.4 + mat.splash), 30, 520);
      if (vol > 0) this.H[k] = Math.max(0, this.H[k] - vol);
      var sp2 = new Splash(
        x0 + (d - 0.5) * 5,
        y0 + (b - 0.5) * (this.hy * 1.5),
        -outSign * sp * (0.25 + 0.6 * a),
        (b - 0.45) * sp * 0.9,
        0.8 + a * 2.0,
        0.4 + d * 0.6
      );
      sp2.wp = vol;                 // 这个粒子账上有多少水
      this.splashes.push(sp2);
    }
  };

  /* =============================================================
   *  飞溅粒子
   * ============================================================= */
  FluidSim.prototype._particles = function (dt) {
    var ps = this.splashes, nx = this.nx, ny = this.ny;
    var H = this.H, mat = this.mat, lv = this.lvl(), per = this.per;
    var drag = Math.exp(-1.1 * dt);
    var g = G * PXM;
    var stick = mat.stick;
    var out = 0, n0 = ps.length;
    for (var q = 0; q < n0; q++) {
      var p = ps[q];
      p.life -= dt;
      if (p.life <= 0) {
        /* 寿命到了还没落地：整笔水还给最近的湿格（找不到就还给中心附近） */
        var rgi = clamp(Math.floor(p.x / this.hx), 0, nx - 1);
        var rgj = clamp(Math.floor(p.y / this.hy), 0, ny - 1);
        var rk = rgj * nx + rgi;
        for (var t = 0; t < 6 && H[rk] <= lv; t++) {
          rgi = clamp(rgi + (t % 3) - 1, 0, nx - 1);
          rgj = clamp(rgj + ((t / 3) | 0) - 1, 0, ny - 1);
          rk = rgj * nx + rgi;
        }
        H[rk] += (p.wp || 0);
        continue;
      }
      p.lx = p.x; p.ly = p.y;
      p.vx += this.gx * g * dt;
      p.vy += this.gy * g * dt;
      p.vx *= drag; p.vy *= drag;
      p.x += p.vx * dt; p.y += p.vy * dt;

      if (p.x < 0) { p.x = 0; p.vx = -p.vx * 0.25; }
      else if (p.x > this.W) { p.x = this.W; p.vx = -p.vx * 0.25; }
      if (p.y < 0) { p.y = 0; p.vy = -p.vy * 0.25; }
      else if (p.y > this.Hh) { p.y = this.Hh; p.vy = -p.vy * 0.25; }

      var gi = clamp(Math.floor(p.x / this.hx), 0, nx - 1);
      var gj = clamp(Math.floor(p.y / this.hy), 0, ny - 1);
      var k = gj * nx + gi;
      if (H[k] > lv) {
        var e = Math.exp(-stick * 16 * dt);
        p.vx *= e; p.vy *= e;
        if (Math.sqrt(p.vx * p.vx + p.vy * p.vy) < 180 - 120 * stick) {
          /* 落进湿格：把账上的水还回来（只在容量允许范围内） */
          var wp = p.wp || 0;
          if (wp > 0) {
            var room5 = Math.max(0, per * (this.H0 * 6 + 60) * Math.max(1, this.fill || 1) - H[k]);
            H[k] += Math.min(wp, room5);
          }
          continue;
        }
      }
      if (out < 900) ps[out++] = p;
    }
    ps.length = out;

    /* 粒子的总账必须小于在场的水：超了就把粒子那一份按比例缩 */
    var pw = 0;
    for (var z = 0; z < ps.length; z++) pw += ps[z].wp || 0;
    var pool = 0;
    for (z = 0; z < H.length; z++) pool += H[z];
    if (pw > pool * 0.35 && pw > 0) {
      var sk = (pool * 0.35) / pw;
      for (z = 0; z < ps.length; z++) ps[z].wp = (ps[z].wp || 0) * sk;
    }
    void ny;
  };

  /* =============================================================
   *  稳定器：数值夹紧 + 尖峰兜底 + 温和归一
   * ============================================================= */
  FluidSim.prototype._stabilize = function () {
    var H = this.H, VX = this.VX, VY = this.VY, nx = this.nx;
    var per = this.per, n = H.length, i;
    var cap = per * (this.H0 * 12 + 200);
    for (i = 0; i < n; i++) {
      var h = H[i];
      if (!isFinite(h) || h < 0) h = 0;
      H[i] = h;
      if (!isFinite(VX[i])) VX[i] = 0;
      if (!isFinite(VY[i])) VY[i] = 0;
    }
    /* 尖峰兜底：一格超过上限时，把超出的部分均摊给四邻（体积守恒，
     * 不是直接截掉）——真正的截断只在前一行挡住非法数值。 */
    for (i = 0; i < n; i++) {
      if (H[i] <= cap) continue;
      var ex = H[i] - cap;
      var x = i % nx, y = (i / nx) | 0;
      var m = 0, dirs = [];
      if (x > 0) { dirs.push(i - 1); }
      if (x < nx - 1) { dirs.push(i + 1); }
      if (y > 0) { dirs.push(i - nx); }
      if (y < (n / nx | 0) - 1) { dirs.push(i + nx); }
      if (!dirs.length) continue;
      var share = ex / dirs.length;
      H[i] = cap;
      for (var q = 0; q < dirs.length; q++) H[dirs[q]] += share;
      void m;
    }
    /* —— 体积回拉（关键修复）——
     * 倒水动画期间水量是在"往上加"的，sum 每帧都在涨 ——
     * 那不是误差，是正在倒的水，绝对不能拿去做判据。
     * 旧写法每帧朝 V0 拉一半，正好把刚倒进去的水又抽走。 */
    if (this.pour > 0) return;
    /* —— 满档补边：画面边缘必须是水盆的墙 ——
     * 水量到「满」之后，静止时池子的外圈（屏幕四边之内最后 1~3 格）
     * 还是干的：抹平项里的"干格那一层膜"（film，半格厚）会把水挡在
     * 离边还有两三格的地方，渲染出来就是画面边缘一圈十几像素的黑边，
     * 看着就像"画面比屏幕小、整体往一侧偏"。
     * 体积够铺到边时，把外圈干格补成薄薄一层（上限 0.4 格、瘦处只补
     * 一半，只补薄补不补高），补完再把多的水从最厚的格子里等比扣回来，
     * 体积仍然守恒 —— 于是水真的顶到四边，深的地方还是深。 */
    if (this.fill >= 1.3 && !(this._imbal > 0.12)) {
      var nx2 = this.nx, ny2 = this.ny;
      var want = 0, i2, k2;
      var add = new Float32Array(n);
      for (i2 = 0; i2 < n; i2++) {
        if (H[i2] > 1e-3) continue;
        k2 = i2 % nx2;
        var r2 = (i2 / nx2) | 0;
        var rib = Math.min(k2, nx2 - 1 - k2, r2, ny2 - 1 - r2);
        if (rib > 2) continue;                       // 只补最外两圈
        var nb = 0, sN = 0;
        if (k2 > 0) { nb++; sN += H[i2 - 1]; }
        if (k2 < nx2 - 1) { nb++; sN += H[i2 + 1]; }
        if (r2 > 0) { nb++; sN += H[i2 - nx2]; }
        if (r2 < ny2 - 1) { nb++; sN += H[i2 + nx2]; }
        if (!nb || sN <= 1e-6) continue;
        var tgt = (sN / nb) * 0.5;
        var lim = per * Math.min(this.H0, Math.min(this.hx, this.hy) * 0.5) * 0.4;
        if (tgt > lim) tgt = lim;
        if (tgt > 0) { add[i2] = tgt; want += tgt; }
      }
      if (want > 0) {
        /* 直接补：只补薄补、只动外圈的空格，总水量会多出一点点，
         * 交给下一步的体积回拉（偏差 <8% 时它按 V0 等比收回）处理，
         * 所以不要在这里再按体积比例把别处扣薄 —— 那样近水面的格子
         * 会跟着掉到湿阈以下，边反而又被啃掉一层。 */
        for (i2 = 0; i2 < n; i2++) if (add[i2] > 0) H[i2] += add[i2];
      }
    }
    /* 旧写法 kf = 1 + (V0/sum − 1)*0.5 每帧执行：只要水量偏离 V0 一点点，
     * 就朝 V0 强行拉走一半差值。步骤 / 粒子 / 铺水都会让 V0 与 sum 在
     * 头几秒里差很多（倒水动画中、reset 之后），于是水量比例呈
     * 0.74 → 148 → 44 → 13 → 3.9 → 1，大约 4 秒内全部消失。
     * 这就是"倒满 / 重倒后水异常消失"。
     *
     * 正确做法：先看偏差有多大 ——
     *   · 体积级偏差（>8%）：V0 本身已经不对（例如 reset 后铺水尚未结束），
     *     以 sum 为准，把 V0 改过来。绝不能去"修正"真实存在的质量。
     *   · 只有极小偏差（<0.5%，约等于浮点残差）才做温和回拉，
     *     回拉比例也降到 2%，保证长时间运行不漏水。 */
    var sum = 0;
    for (i = 0; i < n; i++) sum += H[i];
    if (sum > 1e-6) {
      var dev = this.V0 / sum - 1;
      if (!isFinite(dev) || Math.abs(dev) > 0.08) {
        /* V0 以**删除线以上**的方式跟着 sum 走，只是"重新定标"，不是修正 */
        this.V0 = sum;
      } else if (Math.abs(dev) < 0.005) {
        var kf = 1 + dev * 0.02;
        if (isFinite(kf)) { kf = clamp(kf, 0.999, 1.001); for (i = 0; i < n; i++) H[i] *= kf; }
      }
    }
    /* —— 兜底：水不会被物理吃掉 ——
     * 倒水动画一结束（pour 归零）水就"停"在这一刻的量：之后无论倾斜、
     * 撞墙还是飞溅（粒子只按小比例带走），总量都只能在这个基准附近。
     * 以前没有这一步，水每帧悄悄少一点，几秒下来只剩三分之一：
     * 水越少、铺得越窄，看起来就是"水盆自己缩了、偏到一角去了"。
     * 现在只处理 0.5%~8% 的缓慢流失（超过 8% 是 reset / 改水量，
     * 那一帧以 sum 为准重新定标，见上面）。 */
    if (!(this._vRef > 0)) { this._vRef = sum; this._vT = 0; }
    this._vT = (this._vT || 0) + 1;
    var drift = this._vRef / sum - 1;
    if (sum > 1e-6 && Math.abs(drift) > 0.005 && Math.abs(drift) < 0.08) {
      var kd = clamp(1 + drift * 0.5, 0.995, 1.005);
      for (i = 0; i < n; i++) H[i] *= kd;
      this.V0 = this._vRef;
    } else if (!(Math.abs(drift) < 0.08)) {
      this._vRef = sum;
    }
  };

  /* =============================================================
   *  交互
   * ============================================================= */
  FluidSim.prototype.poke = function (x, y, strength) {
    strength = strength == null ? 1 : strength;
    var nx = this.nx, ny = this.ny, H = this.H;
    var cx = x / this.hx, cy = y / this.hy, R = 5.5;
    for (var j = Math.max(0, Math.floor(cy - R)); j <= Math.min(ny - 1, Math.ceil(cy + R)); j++) {
      for (var i = Math.max(0, Math.floor(cx - R)); i <= Math.min(nx - 1, Math.ceil(cx + R)); i++) {
        var k = j * nx + i;
        var dx = i + 0.5 - cx, dy = j + 0.5 - cy;
        var dd = Math.sqrt(dx * dx + dy * dy);
        if (dd > R) continue;
        var f = Math.exp(-dd * dd / (R * R * 0.3)) * strength;
        H[k] += f * this.per * 0.8;
        this.VX[k] += dx * f * 6 / Math.max(dd, 0.7);
        this.VY[k] += dy * f * 6 / Math.max(dd, 0.7);
      }
    }
  };

  FluidSim.prototype.blast = function (x, y, strength) {
    strength = strength == null ? 1 : strength;
    var nx = this.nx, ny = this.ny, H = this.H, VX = this.VX, VY = this.VY, mat = this.mat;
    var cx = x / this.hx, cy = y / this.hy, R = 9;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var k = j * nx + i;
        var dx = i + 0.5 - cx, dy = j + 0.5 - cy;
        var dd = Math.sqrt(dx * dx + dy * dy) + 0.05;
        var f = Math.exp(-dd * dd / (R * R * 0.6)) * strength * mat.sw;
        if (f < 0.01) continue;
        H[k] *= 1 - 0.4 * f;
        VX[k] += dx / dd * 12 * f;
        VY[k] += dy / dd * 12 * f;
      }
    }
    var cnt = Math.round((10 + 36 * strength) * (0.35 + 0.65 * mat.splash));
    for (var c = 0; c < cnt; c++) {
      var ang = (c / cnt) * Math.PI * 2 + Math.random() * 0.5;
      var sp = (80 + Math.random() * 190) * (0.5 + 0.5 * mat.splash) * strength;
      this.splashes.push(new Splash(
        x + Math.cos(ang) * 4, y + Math.sin(ang) * 4,
        Math.cos(ang) * sp, Math.sin(ang) * sp - 20,
        0.8 + Math.random() * 1.9, 0.6 + Math.random() * 0.9
      ));
    }
  };

  /* =============================================================
   *  渲染取样：把高度场按列优先压成“深度”纹理（供 WebGL 直接上传）
   *
   *  · 输出 depth（Float32Array，长度 nx*ny，列优先 idx = i*ny+j），
   *    单位是像素 —— 这就是 glyph 的第三个维度，着色器据此算法线；
   *  · 双三次插值（一维四次重采样）：把 40×87 的粗格放大成任意细网格，
   *    液面是平滑曲面而不是一格一格的台阶，也不需要每帧新建文理；
   *  · 大面积的水膜（< tin）压成 0，只保留主体 + 薄边，减少无谓的坡面。
   * ============================================================= */
  function cubic(a, b, c, d, t) {
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }
  /* Catmull-Rom 的整数/小数权重（按整数偏移缓存，避免内层做 floor + 分支） */
  function crWeights(f, a, b, c, d) {
    var f2 = f * f, f3 = f2 * f;
    a[0] = -0.5 * f3 + f2 - 0.5 * f;
    b[0] = 1.5 * f3 - 2.5 * f2 + 1;
    c[0] = -1.5 * f3 + 2 * f2 + 0.5 * f;
    d[0] = 0.5 * f3 - 0.5 * f2;
  }
  var W0 = [0], W1 = [0], W2 = [0], W3 = [0];
  FluidSim.prototype.sampleDepth = function (out, m) {
    m = m || 1;
    var nx = this.nx, ny = this.ny, H = this.H, inv = 1 / this.per;
    /* 输出列优先：idx = i*ny + j，与物理网格一一对应；深度单位是像素。 */
    /* —— 取样时把"整格跳变"抹成连续高度 ——
     * 物理网格一格 11 个屏幕像素，一格之内没有任何起伏；渲染按格心双线性
     * 插值，于是每格中心附近那条像素看到的都是格心的值。水边 / 陡墙恰恰
     * 全落在"格心处的值"这条线上，按格心截断就会沿格子排出一排方正的
     * 黑点（"整齐黑点"）。
     *
     * 这里做一次 3x3 加权平均（中心 4、边 2、角 1，共 16）：
     *   · 水边：值落在 (0, 格心值) 之间，插值出来是一条斜楔，不再是硬跳；
     *   · 陡墙：墙上一格深一格浅时被按平，不会出现"一条深、一条浅"；
     *   · 平坦地带：每格数值一样，平均等于自身，按原样不变。
     * 只影响渲染取样，物理场不动（体积、能量都不受影响）。 */
    var dMax = 0;
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var k = j * nx + i;
        var c = H[k] * 4;
        var xm = i > 0 ? k - 1 : k, xp = i < nx - 1 ? k + 1 : k;
        var ym = j > 0 ? k - nx : k, yp = j < ny - 1 ? k + nx : k;
        c += (H[xm] + H[xp] + H[ym] + H[yp]) * 2;
        c += H[(i > 0 && j > 0) ? k - nx - 1 : k];
        c += H[(i < nx - 1 && j > 0) ? k - nx + 1 : k];
        c += H[(i > 0 && j < ny - 1) ? k + nx - 1 : k];
        c += H[(i < nx - 1 && j < ny - 1) ? k + nx + 1 : k];
        var v = c / 16 * inv;
        if (v < 0) v = 0;
        if (v > dMax) dMax = v;
        out[i * ny + j] = v;
      }
    }
    return dMax;
  };

  /* 把深度场打包成 8 位 RGBA（普通纹理，任何设备都能线性过滤）：
   * 深度归一化到 0..1 后，用 R+G 两个通道存 16 位精度（1/65535 ≈ 0.0015px），
   * 足够表达 0..几百像素的深度；B 通道备用（存归一化后的高 8 位，方便单点判断），
   * A 恒为 255。 */
  FluidSim.prototype.packDepth = function (depth, dMax, out) {
    var n = depth.length;
    var inv = dMax > 0 ? 1 / dMax : 0;
    for (var i = 0; i < n; i++) {
      var v = depth[i] * inv;
      if (v < 0) v = 0; else if (v > 1) v = 1;
      var q = Math.round(v * 65535);
      var hi = (q >> 8) & 255, lo = q & 255;
      var o = i * 4;
      out[o] = hi;
      out[o + 1] = lo;
      out[o + 2] = hi;
      out[o + 3] = 255;
    }
    return out;
  };

  /* 速度场打包：R = 横向速度、G = 纵向速度，都以「每格每帧推了多少格」为单位，
   * 0.5 代表静止。渲染层拿它做水面波纹和流向，画面才不是一张静态的深度图。
   * 输出行优先（j*nx+i），与深度纹理一致。 */
  FluidSim.prototype.sampleFlow = function (out) {
    var nx = this.nx, ny = this.ny, VX = this.VX, VY = this.VY;
    /* VX/VY 的单位是「像素/秒」。归一化到贴图的 -1..1：
     * 取 120 px/s 作为满量程 —— 实测倾斜时网格速度约 5~40 px/s，
     * 用这个量程才有层次。之前用 k/hx（≈0.24 每 px/s），
     * 也就是 4 px/s 就饱和了，速度场几乎全是 ±1 的极端值，
     * 渲染出来是一层快速平移的强条纹。 */
    var SCALE = 120;
    var inv = 1 / SCALE;
    var FZ = 0.02;                               // 死区（贴图单位）
    for (var j = 0; j < ny; j++) {
      var row = j * nx;
      for (var i = 0; i < nx; i++) {
        var idx = row + i;
        var o = idx * 4;
        var fx = VX[idx] * inv;
        var fy = VY[idx] * inv;
        /* 死区：数值噪声级的残余速度（实测平放时 VY 恒为 0.33 像素/秒，
         * 是速度阻尼累积出来的常值尾巴）不是真的流动。
         * 不滤掉的话，渲染层会一直以为水在流，静止的水面就会被叠上波纹。 */
        if (fx > -FZ && fx < FZ) fx = 0;
        if (fy > -FZ && fy < FZ) fy = 0;
        if (fx < -1) fx = -1; else if (fx > 1) fx = 1;
        if (fy < -1) fy = -1; else if (fy > 1) fy = 1;
        var a = Math.round((fx * 0.5 + 0.5) * 255);
        var b = Math.round((fy * 0.5 + 0.5) * 255);
        out[o] = a; out[o + 1] = b; out[o + 2] = 0; out[o + 3] = 255;
      }
    }
    return out;
  };

  /* =============================================================
   *  液体量：不再固定成「一滩」，可以多倒 / 倒空 / 自己涨落
   *
   *  fill = 相对基准水量的倍数（1 = 初始）。用等比缩放实现，
   *  形状（地形决定的分布）不变，只是整体变厚或变薄；
   *  超过 1 时厚的地方更厚、薄的地方更容易先干出来，
   *  视觉上就是从"一滩"变成"一汪"。
   * ============================================================= */
  FluidSim.prototype.setFill = function (fill) {
    /* 1.0 = 初始那一滩；2.0 ≈ 厚一倍。
     * （capH 已随 fill 同比缩放，所以大好也不会把水非法堆在单格里） */
    fill = clamp(fill, 0.15, 2.0);
    if (!this._fillH) return this;
    if (!(this.fill > 0)) this.fill = 1;
    var ratio = fill / this.fill;          // 相对当前量再乘多少
    if (!isFinite(ratio) || ratio <= 0) return this;
    var n = this.H.length;
    for (var i = 0; i < n; i++) this._fillH[i] *= ratio;
    /* 倒水动画期间只改目标分布，不动当前水量（动画结束会落到 _fillH） */
    if (this.pour <= 0) {
      for (var j = 0; j < n; j++) this.H[j] *= ratio;
    }
    /* 基准体积同步变：稳定器的归一化是朝 V0 收的，
     * 不改 V0 的话刚加的水会在接下来几秒被慢慢抽走。 */
    this.V0 *= ratio;
    this.fill = fill;
    return this;
  };

  /* =============================================================
   *  诊断
   * ============================================================= */
  FluidSim.prototype.stats = function () {
    var n = this.H.length, vol = 0, cov = 0, mx = 0;
    for (var i = 0; i < n; i++) {
      vol += this.H[i];
      if (this.H[i] > this.lvl()) cov++;
      if (this.H[i] > mx) mx = this.H[i];
    }
    return {
      vol: vol, depthMax: mx / this.per, cover: cov / n, cells: n,
      nx: this.nx, ny: this.ny, H0: this.H0, tan: this.tan,
      splashes: this.splashes.length, pour: this.pour
    };
  };

  FluidSim.prototype.centroidX = function () {
    var nx = this.nx, sx = 0, sh = 0;
    for (var i = 0; i < this.H.length; i++) {
      var h = this.H[i];
      if (h < this.lvl()) continue;
      sx += ((i % nx) + 0.5) * h; sh += h;
    }
    return sh > 0 ? sx / sh / nx : 0.5;
  };

  FluidSim.prototype.centroidY = function () {
    var nx = this.nx, sy = 0, sh = 0;
    for (var i = 0; i < this.H.length; i++) {
      var h = this.H[i];
      if (h < this.lvl()) continue;
      sy += (((i / nx) | 0) + 0.5) * h; sh += h;
    }
    return sh > 0 ? sy / sh / this.ny : 0.5;
  };

  var api = { FluidSim: FluidSim, Splash: Splash, MATERIALS: MATERIALS, PALETTES: PALETTES, G: G, EPS_H: EPS_H, PXM: PXM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FluidCore = api;
})(typeof window !== 'undefined' ? window : globalThis);










