/* =============================================================
 *  render3d.js — 倾斜流体 · WebGL 液面渲染
 *
 *  思路：
 *    流体还是那口俯视的浅池（fluid-core.js 的高度场 H），这里把它当成
 *    一层有厚度的液体来打光：厚度决定颜色（薄处透亮、厚处发深），
 *    表面法线决定高光（水面会跟着光走），速度场决定波纹和流向。
 *
 *  针对"看起来像沙子"的几处修正：
 *    ① 法线改用**真实像素高度**求梯度，不再用归一化深度 ——
 *       斜率跟实际厚度挂钩，堆高了才有陡坡，平铺就是平的。
 *    ② 求梯度前先按几十像素的半径平滑一遍，抹掉 11px 网格的方块感；
 *       原来的逐像素差分把网格本身的凹凸全放大了，颗粒感极强。
 *    ③ 颜色按厚度单调走「薄→深」的折射色带，不再分三段插值；
 *       倾斜时厚度只是慢慢变化，颜色也就跟着慢慢变，不会一跳一跳。
 *    ④ 加一层随流速漂移的水面波纹 + 顺着流向的细丝，画面是"动的"。
 *    ⑤ 背景不再是纯黑，而是一块会随液体倾斜方向缓慢移动的渐变光。
 * ============================================================= */
import * as THREE from './vendor/three.module.js';

/* 顶点：网格铺满 [-1,1]²，屏幕坐标直接当 NDC 用（正交相机 ±1） */
const VERT300 = `out vec2 vUv;
void main() {
  vUv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/* 液面片元着色器。
 * 注意：#version 由 three 的 glslVersion 注入，position 属性也由 three 声明。 */
const FRAG300 = `precision highp float;

uniform sampler2D uTex;        // 深度场，RGBA8：R=高 8 位，G=低 8 位
uniform sampler2D uFlow;       // 速度场，R=x 速度、G=y 速度（0.5 = 静止）
uniform vec3  uLight;          // 主光方向
uniform vec3  uColDeep;        // 最厚处（深色）
uniform vec3  uColMid;         // 中等厚度
uniform vec3  uColShallow;     // 薄层
uniform vec3  uColFoam;        // 高光 / 浪花
uniform vec2  uTexSize;
uniform vec2  uTexel;
uniform float uTime;
uniform float uDepthScale;     // 纹理 1.0 = 多少像素厚（用于波纹等绝对量）
uniform float uDepthMax;       // 本帧实测最大厚度（纹理单位），色带基准
uniform float uDepthMaxOn;     // 1 = 用实测值做色带基准
uniform float uFlowOn;
uniform float uLightSpin;      // 2D 投影光每帧转的角度（弧度/秒）

in vec2 vUv;
out vec4 fragColor;

/* ---------------- 采样 ---------------- */
float unpack(vec4 t) { return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0; }

/* 双线性：SwiftShader / 部分移动 GPU 对逐行纹理做硬件过滤会退化成整行跳变，
 * 所以逐点 texelFetch、在着色器里自己插值。 */
float rawAt(ivec2 p) {
  p = clamp(p, ivec2(0), ivec2(uTexSize) - 1);
  return unpack(texelFetch(uTex, p, 0));
}

/* 按纹理像素坐标采样（u/v 单位换成像素，便于做任意半径的模糊） */
float rawUV(vec2 uv) {
  vec2 p = uv * uTexSize - 0.5;
  vec2 c0 = floor(p);
  vec2 f = p - c0;
  ivec2 i0 = ivec2(c0);
  float a = rawAt(i0);
  float b = rawAt(i0 + ivec2(1, 0));
  float c = rawAt(i0 + ivec2(0, 1));
  float d = rawAt(i0 + ivec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/* 法线：一次性求出 x/y 两个方向的梯度。
 *
 * 关键优化：不再"5 次 blurUV、每次 5 个采样"这样叠（那要 30+ 次纹理取样，
 * 移动端直接掉帧）。双线性采样本身就是一个 2×2 的加权平均，
 * 所以只要取 4 个**斜对角**位置，两两相减就同时得到：
 *   · 中心差分（对角相减天然含 (ur-ul) 与 (dr-dl) 的平均）
 *   · 2×2 平均（每个采样点自带）
 * 总共 4 次双线性取样 = 16 次 texelFetch，比原来少一半以上，
 * 平滑效果反而更强（对角平均比十字更接近高斯）。 */
vec2 depthGrad(vec2 uv, vec2 d) {
  float ur = rawUV(uv + vec2(d.x, -d.y));
  float ul = rawUV(uv + vec2(-d.x, -d.y));
  float dr = rawUV(uv + vec2(d.x, d.y));
  float dl = rawUV(uv + vec2(-d.x, d.y));
  float gx = ((ur - ul) + (dr - dl)) * 0.5;
  float gy = ((dr - ur) + (dl - ul)) * 0.5;
  return vec2(gx, gy);
}

/* 速度场（0.5 为静止） */
vec2 flowAt(vec2 uv) {
  vec2 p = uv * uTexSize - 0.5;
  ivec2 i0 = ivec2(floor(p));
  ivec2 i1 = i0 + ivec2(1);
  i0 = clamp(i0, ivec2(0), ivec2(uTexSize) - 1);
  i1 = clamp(i1, ivec2(0), ivec2(uTexSize) - 1);
  vec4 a = texelFetch(uFlow, i0, 0);
  vec4 b = texelFetch(uFlow, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(uFlow, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(uFlow, i1, 0);
  vec2 f = fract(p);
  vec4 m = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  return (m.rg - 0.5) * 2.0;
}

/* 水面波纹：频率必须落在物理网格能表达的尺度上。
 *
 * 之前用 37~71 的倍频，比 11px 的网格细了十几倍 —— 那是在"画"一个网格
 * 根本存不下的东西，结果就是全屏摩尔纹，像一张壁纸。
 * 现在波长按 ~6 格算（约 4~6 个周期横跨屏幕），幅度只有几个像素，
 * 只在有水的地方轻轻起伏，让水面不是死的，也不破坏液体轮廓。 */
float ripple(vec2 uv, vec2 vel) {
  float t = uTime;
  float u = uv.x * uTexSize.x;          // 换成"格"单位，频率才可控
  float v = uv.y * uTexSize.y;
  float a = sin(u * 0.34 + v * 0.12 + t * 1.15 + vel.x * t * 1.6);
  float b = sin(u * -0.17 + v * 0.41 - t * 0.87 + vel.y * t * 1.3);
  float amp = 0.35 + 0.65 * clamp(length(vel) * 2.5, 0.0, 1.0);
  return (a * 0.62 + b * 0.38) * amp;
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main() {
  vec2 uv = vUv;

  /* --- 法线 --- */
  /* 4 次双线性取样同时完成"去颗粒平滑 + 中心差分"（见 depthGrad）。
   * 取样半径约 1.8 个物理格：比网格尺度大一点，才抹得掉格子的方形感。 */
  float dN = rawUV(uv);
  float dpx = dN * uDepthScale;

  /* 极薄的水膜直接不画：那是"快干了"的边缘，画出来是一层脏灰 */
  if (dpx < 0.55) discard;

  vec2 d = uTexel * 1.8;
  vec2 grad = depthGrad(uv, d);
  float gx = grad.x * uDepthScale * 0.72;
  float gy = grad.y * uDepthScale * 0.72;

  /* 速度场与波纹。
   * 注意：静态水（手机平放）时速度恒为 0，这里绝不能
   * 让任何周期函数无条件参与着色 —— 否则静止的水面会变成一张壁纸。 */
  vec2 vel = uFlowOn > 0.5 ? flowAt(uv) : vec2(0.0);
  float wet = smoothstep(2.0, 14.0, dpx);

  /* 波纹不加法线，只用**解析导数**给一个很轻的明暗调制。
   * 之前的做法是把波纹当高度叠进梯度再归一化，结果是整屏都是正弦条纹，
   * 液体本身的形状被完全盖住 —— 看着像壁纸。改成只调亮度 ±3%，
   * 水面有呼吸感但不抢戏。
   *
   * 重要：波纹**只**在测到水的流动时才出现（用流速判断）。
   * 否则静止的一滩水（手机平放）也会被叠上波纹，看起来是一张壁纸。 */
  float speed = length(vel);
  float moving = smoothstep(0.10, 0.42, speed);
  float rshade = 1.0 + ripple(uv, vel) * 0.035 * wet * moving;

  vec3 n = normalize(vec3(-gx, 1.0, gy));

  /* --- 光 --- */
  float diff = max(dot(n, uLight), 0.0);
  /* 环境项随法线朝向轻微变化，让斜面能分出明暗 */
  float amb = 0.52 + 0.22 * n.y;

  /* --- 颜色：按厚度单调折射 --- */
  /* 归一化厚度。用**本帧实测的最大厚度**做基准，而不是 uDepthScale：
   * 后者是与水量无关的常数，水量一变整个色带就跟着整体跳色 ——
   * 正是"角度变化颜色变化过快"的来源。
   * 钉在实测最大值上，颜色就永远只反映"相对当前这一滩有多厚"，
   * 倾斜或加水量时色带范围稳定，只有形状在变。 */
  float dRef = uDepthMaxOn > 0.5 ? max(uDepthMax, 6.0) : max(uDepthScale * 0.42, 8.0);
  /* sqrt 让薄处层次丰富、厚处饱和，符合看水的直觉 */
  float rel = sqrt(clamp(dpx / dRef, 0.0, 1.0));

  /* 两段插值，但每段都用 smoothstep 缓动，段间斜率连续 ——
   * 没有"档位"，倾角慢慢变，颜色也慢慢变。 */
  float t1 = smoothstep(0.0, 0.58, rel);
  float t2 = smoothstep(0.42, 1.0, rel);
  vec3 body = mix(uColShallow, uColMid, t1);
  body = mix(body, uColDeep, t2);
  /* 提饱和：折射色带本来就该比背景鲜亮，
   * 不然一屏蓝压一屏蓝，液体就没有存在感了。 */
  float lum = dot(body, vec3(0.299, 0.587, 0.114));
  body = mix(vec3(lum), body, 1.28);
  body = clamp(body, 0.0, 1.0);

  /* 厚度决定透明度感：越薄越像玻璃，加背光透射 */
  vec3 col = body * (amb + 0.62 * diff);

  /* --- 高光：水面的锐反光 --- */
  vec3 h1 = normalize(uLight + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, h1), 0.0), 64.0);
  col += uColFoam * spec * 0.85;

  /* --- 菲涅尔描边：视线擦过水面时的亮边（薄处最明显） --- */
  float fres = pow(1.0 - clamp(n.y, 0.0, 1.0), 2.6);
  float edge = (1.0 - smoothstep(0.0, 0.35, rel)) * fres;
  col += mix(uColShallow, uColFoam, 0.7) * edge * 0.9;

  /* --- 透明感：薄处向背景色靠 --- */
  /* 用背景的近似色（深蓝黑）而不是直接 mix 到黑，
   * 这样边角的水膜不会变成一圈脏灰。
   * 注意这里跟色带一样用**相对厚度**（dpx/dRef），不是绝对像素：
   * 液体摊满全屏时绝对厚度处处接近，用绝对值判断的话整屏都会被
   * 判成"很浓"，画出来就是一块死板的蓝，一点层次都没有。 */
  vec3 bgGuess = vec3(0.008, 0.016, 0.040);
  float clarity = smoothstep(0.05, 0.62, rel);
  /* 边缘厚度梯度再补一层：越靠近轮廓越透，
   * 液体才有"一汪水摊开"的边界感。 */
  float thickness = clamp(dpx / max(dRef * 0.35, 6.0), 0.0, 1.0);
  col = mix(mix(bgGuess, col, 0.42), col, max(clarity, thickness * 0.55));

  /* --- 流向高光：不再用周期条纹 ---
   * 之前这里画顺流向的 sin 条纹，无论频率调到多低，都会在液体表面
   * 留下一层可辨认的周期性纹理，看着像绸子或壁纸。
   * 改成：只在流动明显的地方，把高光稍微往流向偏一点。
   * 这是肉眼真能看到的东西（流动处水面更亮），而且没有周期。 */
  if (uFlowOn > 0.5) {
    float sp = length(vel);
    float flowLit = smoothstep(0.10, 0.55, sp) * wet * clarity;
    col += mix(uColShallow, uColFoam, 0.5) * flowLit * 0.10;
  }

  /* 去掉原先对法线做的 sin 扫光：任何"对表面做周期性调制"的项
   * 都会在液面上留下看得见的波纹纹理，得不偿失。 */
  col *= rshade;

  /* --- 透明边缘：水膜边缘柔和收掉 --- */
  float alpha = smoothstep(0.55, 2.6, dpx);

  fragColor = vec4(col, alpha);
}
`;

/* 背景：一块缓慢漂移的径向渐变 + 暗角。
 * 用三角形扇铺满全屏（正交 +-1），比 setClearColor 的纯色好看得多。 */
const BG_VERT = `varying vec2 vUv;
void main() {
  vUv = vec2((position.x + 1.0) * 0.5, (position.y + 1.0) * 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const BG_FRAG = `precision highp float;
uniform vec2  uCenter;      // 光团位置（跟着液体的低处走）
uniform vec3  uGlowA;       // 主渐变色
uniform vec3  uGlowB;       // 次渐变色
uniform vec3  uBase;        // 底色（不是纯黑）
uniform float uTime;
uniform float uAspect;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 p = vUv;
  p.x *= uAspect;
  vec2 c = uCenter;
  c.x *= uAspect;

  float r = length((p - c) * vec2(1.0, 1.15));
  float glow = exp(-r * r * 2.6);
  /* 第二团光在对角，给一点层次 */
  float r2 = length((p - vec2((1.0 - uCenter.x) * uAspect, 1.0 - uCenter.y)) * vec2(1.0, 1.3));
  float glow2 = exp(-r2 * r2 * 3.4);

  vec3 col = uBase;
  col += uGlowA * glow * 0.42;
  col += uGlowB * glow2 * 0.30;

  /* 暗角 */
  vec2 q = (vUv - 0.5) * 2.0;
  float vig = smoothstep(1.55, 0.28, length(q * vec2(1.0, 1.18)));
  col *= 0.30 + 0.70 * vig;

  /* 极轻的抖动，避免大面积渐变在 8 位屏上出现色带 */
  col += (hash(vUv * 1024.0 + uTime) - 0.5) * 0.006;

  gl_FragColor = vec4(col, 1.0);
}
`;

/* 注意：本文件是 ES module，由 index.html 的内联 <script type="module"> 动态 import。
 * 为了不依赖模块加载顺序，渲染器实例通过 window.__FLUID_RENDERER_READY__ 交回 app.js。 */
export class FluidRenderer {
  constructor(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.opts = opts;
    this.ready = false;
    this.lod = 2;                     // 0 低，1 中，2 高
    this.maxLod = 2;
    this._lightSpin = 0;
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        alpha: false,
        antialias: false,
        powerPreference: 'high-performance',
        premultipliedAlpha: false
      });
    } catch (e) {
      this.error = e;
      this.ready = false;
      return;
    }
    this.renderer.setClearColor(0x050a16, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.camera.position.set(0, 0, 10);

    this.light = new THREE.Vector3(-0.35, 0.62, 0.7).normalize();

    const isGL2 = typeof WebGL2RenderingContext !== 'undefined' &&
      (this.renderer.capabilities.isWebGL2 !== false);
    this.isGL2 = isGL2;

    /* ---------- 背景 ---------- */
    this.bgMat = new THREE.ShaderMaterial({
      uniforms: {
        uCenter: { value: new THREE.Vector2(0.5, 0.55) },
        uGlowA: { value: new THREE.Color(0x18346b) },
        uGlowB: { value: new THREE.Color(0x0a1730) },
        uBase: { value: new THREE.Color(0x050a16) },
        uTime: { value: 0 },
        uAspect: { value: 1 }
      },
      vertexShader: BG_VERT,
      fragmentShader: BG_FRAG,
      depthTest: false,
      depthWrite: false
    });
    this.bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bgMat);
    this.bg.frustumCulled = false;
    this.bg.renderOrder = -10;
    this.scene.add(this.bg);

    /* ---------- 液面 ---------- */
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uFlow: { value: null },
        uLight: { value: this.light },
        uColDeep: { value: new THREE.Color(0x0f3aa8) },
        uColMid: { value: new THREE.Color(0x2f9bff) },
        uColShallow: { value: new THREE.Color(0x8ee8ff) },
        uColFoam: { value: new THREE.Color(0xf0feff) },
        uTexSize: { value: new THREE.Vector2(2, 2) },
        uTexel: { value: new THREE.Vector2(0.5, 0.5) },
        uTime: { value: 0 },
        uDepthScale: { value: 64 },
        uDepthMax: { value: 1 },
        uDepthMaxOn: { value: 1 },
        uFlowOn: { value: 1 },
        uLightSpin: { value: 0 }
      },
      vertexShader: VERT300,
      fragmentShader: FRAG300,
      glslVersion: isGL2 ? THREE.GLSL3 : null,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending
    });
    if (!isGL2) {
      /* 没有 WebGL2 就没有 texelFetch，这个着色器跑不起来；
       * 交给 app.js 退回 2D 简易模式。 */
      this.error = new Error('需要 WebGL2');
      this.ready = false;
      return;
    }

    this.tex = null;
    this.flowTex = null;
    this.texW = 0;
    this.texH = 0;

    this.grids = [];
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.scene.add(this.mesh);

    this.ready = true;
  }

  setSize(cssW, cssH, gridNx, gridNy, dpr) {
    if (!this.ready) return;
    this.aspect = cssH / Math.max(1, cssW);
    this.camera.left = -1; this.camera.right = 1;
    this.camera.top = 1; this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();
    this.pixPerUnitX = cssW * 0.5;

    const cw = Math.round(cssW * dpr), ch = Math.round(cssH * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch || !this._sized) {
      this.renderer.setPixelRatio(1);
      /* 注意：updateStyle=false 时 three r160 不会同步 GL viewport，
       * 它停在默认的 300×150，画面就什么都看不见 —— 必须手动对齐。 */
      this.canvas.width = cw;
      this.canvas.height = ch;
      this.renderer.setSize(cw, ch, false);
      this.renderer.getContext().viewport(0, 0, cw, ch);
      this._sized = true;
    }
    this.cssW = cssW; this.cssH = cssH;

    if (this.texW !== gridNx || this.texH !== gridNy) {
      this._makeTex(gridNx, gridNy);
      this._buildGrid(gridNx, gridNy);
    }
    this.bgMat.uniforms.uAspect.value = cssW / Math.max(1, cssH);
    /* 每格多大（CSS 像素）：用来把"厚度 1.0"换算成像素 */
    this.cellPx = Math.min(cssW / gridNx, cssH / gridNy);
    this.mat.uniforms.uDepthScale.value = Math.max(24, this.cellPx * 6);
  }

  _makeTex(nx, ny) {
    this.texW = nx; this.texH = ny;
    const data = new Uint8Array(nx * ny * 4);
    this.texData = data;
    this.tex = new THREE.DataTexture(data, nx, ny, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.wrapS = THREE.ClampToEdgeWrapping;
    this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.generateMipmaps = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.unpackAlignment = 1;
    this.tex.needsUpdate = true;

    /* 速度场纹理 */
    const fdata = new Uint8Array(nx * ny * 4);
    for (let i = 0; i < nx * ny; i++) { fdata[i * 4] = 128; fdata[i * 4 + 1] = 128; fdata[i * 4 + 3] = 255; }
    this.flowData = fdata;
    this.flowTex = new THREE.DataTexture(fdata, nx, ny, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.flowTex.magFilter = THREE.LinearFilter;
    this.flowTex.minFilter = THREE.LinearFilter;
    this.flowTex.wrapS = THREE.ClampToEdgeWrapping;
    this.flowTex.wrapT = THREE.ClampToEdgeWrapping;
    this.flowTex.generateMipmaps = false;
    this.flowTex.colorSpace = THREE.NoColorSpace;
    this.flowTex.unpackAlignment = 1;
    this.flowTex.needsUpdate = true;

    this.mat.uniforms.uTex.value = this.tex;
    this.mat.uniforms.uFlow.value = this.flowTex;
    this.mat.uniforms.uTexSize.value.set(nx, ny);
    this.mat.uniforms.uTexel.value.set(1 / nx, 1 / ny);

    /* 双缓冲：same typed array 就地改写 + needsUpdate 会被驱动跳过（实测黑屏） */
    this.packed = new Uint8Array(nx * ny * 4);
    this.packed2 = new Uint8Array(nx * ny * 4);
    this.flowA = new Uint8Array(nx * ny * 4);
    this.flowB = new Uint8Array(nx * ny * 4);
    this._flip = 0;
    this._flowFlip = 0;
  }

  _buildGrid(nx, ny) {
    const lods = [
      { sx: 3, sz: 3 },
      { sx: 2, sz: 2 },
      { sx: 1, sz: 1 }
    ];
    this.grids.length = 0;
    for (const L of lods) {
      const cx = Math.max(8, Math.ceil((nx + 1) / L.sx) + 1);
      const cz = Math.max(8, Math.ceil((ny + 1) / L.sz) + 1);
      const vcount = cx * cz;
      const pos = new Float32Array(vcount * 3);
      const idx = new Uint16Array((cx - 1) * (cz - 1) * 6);
      let p = 0, q = 0;
      for (let j = 0; j < cz; j++) {
        const tz = j / (cz - 1);
        for (let i = 0; i < cx; i++) {
          const tx = i / (cx - 1);
          pos[p++] = tx * 2 - 1;
          pos[p++] = 1 - tz * 2;
          pos[p++] = 0;
        }
      }
      for (let j = 0; j < cz - 1; j++) {
        for (let i = 0; i < cx - 1; i++) {
          const k = j * cx + i;
          idx[q++] = k; idx[q++] = k + 1; idx[q++] = k + cx;
          idx[q++] = k + 1; idx[q++] = k + cx + 1; idx[q++] = k + cx;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      this.grids.push({ geo: g, cx: cx, cz: cz, verts: vcount });
    }
    this.GX = nx; this.GZ = ny;
    this._applyLod();
  }

  _applyLod() {
    const L = Math.min(this.lod, this.grids.length - 1);
    this.mesh.geometry = this.grids[L].geo;
    this.curVerts = this.grids[L].verts;
  }

  setLod(level) {
    const l = Math.max(0, Math.min(this.maxLod, level | 0));
    if (l === this.lod) return;
    this.lod = l;
    this._applyLod();
  }

  /* 上传深度场：输入是物理核的列优先数组（idx = i*ny+j），
   * 纹理按行优先存（j*nx+i）。packed 与 packed2 每帧交替。 */
  setDepth(depth, dMax) {
    if (!this.ready) return;
    const nx = this.texW, ny = this.texH;
    const inv = dMax > 0 ? 1 / dMax : 0;
    this._flip ^= 1;
    const out = this._flip ? this.packed : this.packed2;
    for (let j = 0; j < ny; j++) {
      const rowBase = j * nx;
      for (let i = 0; i < nx; i++) {
        let v = depth[i * ny + j] * inv;
        if (v < 0) v = 0; else if (v > 1) v = 1;
        const q = Math.round(v * 65535);
        const o = (rowBase + i) * 4;
        const hi = q >> 8;
        out[o] = hi; out[o + 1] = q & 255; out[o + 2] = hi; out[o + 3] = 255;
      }
    }
    this.tex.image.data = out;
    this.tex.needsUpdate = true;
    this.depthMax = dMax;
    /* 归一化用的绝对厚度：dMax 是物理像素深度，
     * 厚度色带按它换算，倾斜时整体变薄变厚颜色才跟着慢慢变 */
    this._absMax = dMax;
  }

  /* 上传速度场（已在 fluid-core.sampleFlow 里打包成行优先 RGBA） */
  setFlow(buf) {
    if (!this.ready || !this.flowTex) return;
    this._flowFlip ^= 1;
    const dst = this._flowFlip ? this.flowA : this.flowB;
    dst.set(buf);
    this.flowTex.image.data = dst;
    this.flowTex.needsUpdate = true;
  }

  setColors(pal, depthMax) {
    const u = this.mat.uniforms;
    const stops = pal.stops;
    const c = (s) => new THREE.Color().setRGB(
      s[0] / 255, s[1] / 255, s[2] / 255, THREE.SRGBColorSpace);
    u.uColDeep.value.copy(c(stops[0][1]));
    u.uColMid.value.copy(c(stops[Math.floor(stops.length * 0.5)][1]));
    u.uColShallow.value.copy(c(stops[stops.length - 2][1]));
    u.uColFoam.value.copy(c(pal.foam));
    this.pal = pal;
    this.depthMax = depthMax;

    /* 背景跟随配色：底色不用纯黑，用配色里最深的那个色相
     * 提亮一点、去饱和一点，画面就有天空感而不是黑洞 */
    const b = pal.back, e = pal.edge;
    const mixc = (a, x, t) => a.map((v, i) => v + (x[i] - v) * t);
    const deep = stops[0][1];
    this.bgMat.uniforms.uGlowA.value.copy(
      new THREE.Color().setRGB(
        (e[0] * 0.55 + deep[0] * 0.45) / 255,
        (e[1] * 0.55 + deep[1] * 0.45) / 255,
        (e[2] * 0.55 + deep[2] * 0.45) / 255, THREE.SRGBColorSpace));
    this.bgMat.uniforms.uGlowB.value.copy(
      new THREE.Color().setRGB(e[0] / 255 * 0.55 + 0.02, e[1] / 255 * 0.55 + 0.025, e[2] / 255 * 0.55 + 0.05, THREE.SRGBColorSpace));
    const base = mixc(b, [0, 0, 0], 0.25);
    this.bgMat.uniforms.uBase.value.copy(
      new THREE.Color().setRGB(base[0] / 255 + 0.012, base[1] / 255 + 0.016, base[2] / 255 + 0.03, THREE.SRGBColorSpace));
  }

  /* 背景光团跟随液体重心：倾斜时液流向低处，背景光也往那边压过去，
   * 整个画面就有方向感，而不是一张静止的黑幕。 */
  setFocus(cx, cy, gx, gy) {
    const u = this.bgMat.uniforms.uCenter.value;
    const tx = 0.5 + (cx - 0.5) * 0.55 + gx * 0.10;
    const ty = 0.5 - (cy - 0.5) * 0.55 - gy * 0.10;
    u.x += (Math.max(-0.15, Math.min(1.15, tx)) - u.x) * 0.05;
    u.y += (Math.max(-0.15, Math.min(1.15, ty)) - u.y) * 0.05;
  }

  render(dt) {
    if (!this.ready) return;
    const d = Math.min(0.1, Math.max(0, dt || 0.016));
    this._time = (this._time || 0) + d;
    this._lightSpin += d * 0.35;
    this.mat.uniforms.uTime.value = this._time;
    this.mat.uniforms.uLightSpin.value = this._lightSpin;
    this.bgMat.uniforms.uTime.value = this._time;
    this.renderer.render(this.scene, this.camera);
  }

  debugInfo() {
    if (!this.ready) return { ready: false, err: String(this.error) };
    return {
      lod: this.lod,
      verts: this.curVerts,
      tex: [this.texW, this.texH],
      cellPx: +(this.cellPx || 0).toFixed(2),
      depthScale: +(this.mat.uniforms.uDepthScale.value).toFixed(1),
      depthMax: +(this._absMax || 0).toFixed(2),
      focus: this.bgMat.uniforms.uCenter.value.toArray().map((v) => +v.toFixed(3))
    };
  }
}
