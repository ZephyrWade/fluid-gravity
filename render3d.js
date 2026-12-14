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
import { FRAG } from './r_frag.js';

/* 飞溅点精灵：顶点只带位置（NDC）和亮度、大小，片元画柔边圆。
 * 写法是 GLSL3（in/out、gl_PointCoord 在 GLSL3 里原生就有），
 * 配合下面 spMat 的 glslVersion: THREE.GLSL3；不要再换回 attribute/varying。 */
const SPLASH_VERT = `in float aSize;
in float aBright;
out float vBright;
void main() {
  vBright = aBright;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize;
}`;
const SPLASH_FRAG = `precision highp float;
uniform vec3 uColor;
in float vBright;
out vec4 fragColor;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q) * 2.0;
  if (r > 1.0) discard;
  float soft = 1.0 - smoothstep(0.35, 1.0, r);
  float core = 1.0 - smoothstep(0.0, 0.45, r);
  vec3 c = uColor * (0.75 + 0.45 * vBright) + core * 0.10;
  fragColor = vec4(c, soft * vBright);
}`;

/* 顶点：网格铺满 [-1,1]²，屏幕坐标直接当 NDC 用（正交相机 ±1） */
const VERT300 = `out vec2 vUv;
void main() {
  vUv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/* 液面片元着色器。
 * 注意：#version 由 three 的 glslVersion 注入，position 属性也由 three 声明。 */
/* 液面片元着色器在 r_frag.js（拆出去便于单独审校）。 */
const FRAG300 = FRAG;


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
uniform vec2  uViewScale;   // 屏幕（水盆）占画布的比例
uniform vec2  uViewOff;     // 屏幕在画布里的位置（0~1）
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  /* 画布可能比屏幕大（见 mobile-fix.js）：先把画布坐标换成屏幕坐标 */
  vec2 p = (vUv - uViewOff) / max(uViewScale, vec2(1e-4));
  vec2 c = uCenter;
  p.x *= uAspect;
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
  vec2 q = (p - 0.5) * 2.0;
  float vig = smoothstep(1.55, 0.28, length(q * vec2(1.0, 1.18)));
  col *= 0.30 + 0.70 * vig;

  /* 极轻的抖动，避免大面积渐变在 8 位屏上出现色带 */
  col += (hash(p * 1024.0 + uTime) - 0.5) * 0.006;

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
        uAspect: { value: 1 },
        uViewScale: { value: new THREE.Vector2(1, 1) },
        uViewOff: { value: new THREE.Vector2(0, 0) }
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
        uFlowOn: { value: 1 },
        uGravity: { value: new THREE.Vector2(0, 0) },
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
        uDepthMean: { value: 1 },
        uDepthMaxOn: { value: 1 },
        uLightSpin: { value: 0 },
        uZoom: { value: 1 },
        uExag: { value: 1 },
        /* 卡顿时由 app.js 调到 2：着色器少算几层细节，可逆，不改变画面尺寸 */
        uLodDrop: { value: 0 },
        uContour: { value: 0 },
        uBed: { value: new THREE.Color(0x0d2a5c) },
        uAspect: { value: 1 },
        uPivot: { value: new THREE.Vector2(0.5, 0.5) },
        uViewScale: { value: new THREE.Vector2(1, 1) },
        uViewOff: { value: new THREE.Vector2(0, 0) }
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

    /* ---------- 飞溅粒子 ---------- */
    this.splashCap = 600;
    this._spPos = new Float32Array(this.splashCap * 3);
    this._spSize = new Float32Array(this.splashCap);
    this._spBright = new Float32Array(this.splashCap);
    const spGeo = new THREE.BufferGeometry();
    spGeo.setAttribute('position', new THREE.BufferAttribute(this._spPos, 3));
    spGeo.setAttribute('aSize', new THREE.BufferAttribute(this._spSize, 1));
    spGeo.setAttribute('aBright', new THREE.BufferAttribute(this._spBright, 1));
    spGeo.setDrawRange(0, 0);
    this._spGeo = spGeo;
    this.spMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0xf0feff) } },
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      /* 飞溅点精灵在 WebGL2 下**必须**声明 GLSL3：r160 里材质没写 glslVersion 时，
       * 后面的液面材质（GLSL3）一编译成程序，渲染器就切到 GL3 模式，
       * 这个还在用 attribute/varying/gl_FragColor 的 GLSL1 着色器就被整条丢掉
       * （探针实测：THREE.WebGLProgram: Shader Error — Fragment shader is not compiled）。
       * 后果是撞墙/坍塌时溅出来的粒子一颗都不画。 */
      glslVersion: THREE.GLSL3
    });
    this.splashes = new THREE.Points(spGeo, this.spMat);
    this.splashes.frustumCulled = false;
    this.splashes.renderOrder = 20;
    this.scene.add(this.splashes);

    this.ready = true;
  }

  /* 视野补偿（手机视口校正用）：画布方块可能和"看得见的那块屏幕"不一样大，
   * 这里告诉渲染层屏幕（水盆）在画布里的比例和位置，液面和背景都只画在
   * 那块里面。cap 一律是**屏幕坐标**（innerWidth × innerHeight 这套），
   * 和画布自己的 CSS 尺寸无关 —— 画布被移动端浏览器在布局视口里挪了位置
   * 也一样能对上。
   * cap = { w, h, left, top }（画布 CSS 尺寸 + 屏幕在画布里的左上角） */
  setViewCap(cap, cssW, cssH, screenW, screenH) {
    if (!this.ready) return;
    const sw = screenW > 0 ? screenW : cssW, sh = screenH > 0 ? screenH : cssH;
    const light = (sx, sy, offx, offy, aspect) => {
      this.mat.uniforms.uViewScale.value.set(sx, sy);
      this.mat.uniforms.uViewOff.value.set(offx, offy);
      const bg = this.bgMat.uniforms;
      if (bg.uViewScale) {
        bg.uViewScale.value.set(sx, sy);
        bg.uViewOff.value.set(offx, offy);
        bg.uAspect.value = aspect;
      }
    };
    if (!cap || !(cap.w > 0) || !(cap.h > 0)) {
      light(cssW / sw, cssH / sh, 0, 0, sw / Math.max(1, sh));
      this._cap = null;
      return;
    }
    /* 画布（CSS 尺寸 cssW×cssH）里的这一块，对应整个屏幕 */
    const sx = cssW / cap.w, sy = cssH / cap.h;
    const offx = Math.max(-1, Math.min(2, (cap.left || 0) / cssW));
    const offy = Math.max(-1, Math.min(2, (cap.top || 0) / cssH));
    /* 光团/暗角按"屏幕"的比例算，不是按画布 —— 不然画布一放大，
     * 暗角就跑到画面外面去了，屏幕边上会发亮/发黑 */
    light(sx, sy, offx, offy, sw / Math.max(1, sh));
    this._cap = { sx };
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
    this.mat.uniforms.uAspect.value = cssW / Math.max(1, cssH);
    /* 每格多大（CSS 像素）：用来把"厚度 1.0"换算成像素 */
    this.cellPx = Math.min(cssW / gridNx, cssH / gridNy);
    /* 真正的绝对值在 setDepth 里按本帧 dMax 设置（纹理是归一化的），
     * 这里只给一个兜底值，尺寸变化后第一帧不至于错。 */
    if (!(this.depthMax > 0)) this.mat.uniforms.uDepthScale.value = Math.max(24, this.cellPx * 6);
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
    /* 纹理里存的是 d/dMax（每帧归一化），着色器要靠 uDepthScale 把它还原成像素。
     * 这里不能直接用本帧 dMax —— 那样每帧的色带满标都跟着变化，
     * 倾斜堆积时同一片水边会忽亮忽暗。用一个"名义满标"（约 2.2 倍 H0），
     * 它会随屏幕尺寸变化，但不随每帧的瞬时堆高抖动。 */
    if (!(this._nomScale > 0) || Math.abs(this._nomScale / Math.max(24, this.cellPx * 2.2) - 1) > 0.05) {
      this._nomScale = Math.max(24, this.cellPx * 2.2);
      this.mat.uniforms.uDepthScale.value = this._nomScale;
    }
  }

  /* 飞溅：屏幕像素坐标 → NDC，直接塞进点精灵缓冲。
   * 亮度按寿命衰减，尺寸也随寿命收小 —— 水珠该越飞越淡、越小。 */
  setSplash(list, cssW, cssH) {
    if (!this.ready || !this._spGeo) return;
    const cap = this.splashCap;
    /* 粒子大小是**画布像素**：画布被放大过（手机视口补偿）时，
     * 要乘回来才和屏幕上看到的一样大 */
    const dprScale = this.canvas && this.canvas.clientWidth
      ? (this.canvas.width / Math.max(1, (this.cssW || this.canvas.clientWidth)))
      : 1;
    let n = 0;
    if (list) {
      const sx = 2 / Math.max(1, cssW), sy = 2 / Math.max(1, cssH);
      for (let i = 0; i < list.length && n < cap; i++) {
        const p = list[i];
        const l = p.maxLife > 0 ? Math.max(0, p.life / p.maxLife) : 0;
        if (l <= 0) continue;
        const o3 = n * 3;
        this._spPos[o3] = p.x * sx - 1;
        this._spPos[o3 + 1] = 1 - p.y * sy;
        this._spPos[o3 + 2] = 0;
        this._spSize[n] = Math.max(2, p.r * 3.2 * (0.45 + 0.8 * l)) * dprScale;
        this._spBright[n] = Math.min(1, 0.35 + 0.75 * l);
        n++;
      }
    }
    this._spGeo.attributes.position.needsUpdate = true;
    this._spGeo.attributes.aSize.needsUpdate = true;
    this._spGeo.attributes.aBright.needsUpdate = true;
    this._spGeo.setDrawRange(0, n);
    this.spCount = n;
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

    /* 池底光：用配色里最浅的那个色相压暗、降低饱和 —— 跟水体同色相，
     * 这样透过水面看到的一定是同一族颜色，不会"一块蓝一块青" */
    const ref = stops[stops.length - 2][1];
    this.spMat.uniforms.uColor.value.copy(u.uColFoam.value);
    this.mat.uniforms.uBed.value.copy(
      new THREE.Color().setRGB(
        (ref[0] * 0.34 + 10) / 255, (ref[1] * 0.50 + 22) / 255, (ref[2] * 0.62 + 52) / 255,
        THREE.SRGBColorSpace));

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
   * 整个画面就有方向感，而不是一张静止的黑幕。
   *
   * 这里用**连续跟踪**（指数趋近），不是"每帧挪 5% 再夹紧到 ±0.15" ——
   * 夹紧版的中心大部分时间贴在边缘不动，等液体重心一碰边界，光团才
   * 突然开始大幅追过去，看上去就像"镜头自动放大 / 画面在动"。
   * 现在光团只在小范围内慢慢跟，没有突变。 */
  setFocus(cx, cy, gx, gy) {
    const u = this.bgMat.uniforms.uCenter.value;
    const tx = Math.max(0.35, Math.min(0.65, 0.5 + (cx - 0.5) * 0.25 + gx * 0.05));
    const ty = Math.max(0.35, Math.min(0.65, 0.5 - (cy - 0.5) * 0.25 - gy * 0.05));
    const k = 1 - Math.exp(-1.6 * 0.016);
    u.x += (tx - u.x) * k;
    u.y += (ty - u.y) * k;

    /* 倾斜方向直接喂给着色器：手机一歪，水面的坡和光照立刻跟着歪，
     * 不用等物理把水面重塑完（那要好几秒）。这里要**快**，
     * 所以用比背景光团快得多的跟随速度。 */
    const gu = this.mat.uniforms.uGravity.value;
    const gk = 1 - Math.exp(-12 * 0.016);
    gu.x += (gx - gu.x) * gk;
    gu.y += (gy - gu.y) * gk;

    /* 观察镜头：固定倍率，中心始终钉在屏幕正中。
     *
     * 以前倍率随水量变、画面中心跟着"液体重心"平移 —— 液面本身被放大了
     * 1.15~1.35 倍，铺满的水面永远比屏幕大一圈，倾斜时多余的那一圈就会被
     * 裁掉（看着像"水从边流出去又流回来"）；镜头还会跟着重心慢慢挪，
     * 左右 / 上下倾起来像画布被人推来推去，左右不对称。
     * 现在 1:1 显示：屏幕边缘就是水盆的墙，重心怎么跑都不推镜 ——
     * 四个方向完全对称，倾斜时只看到水面在盆里变高变低。 */
    const pu = this.mat.uniforms.uZoom;
    pu.value += (1.0 - pu.value) * 0.04;
    const pv = this.mat.uniforms.uPivot.value;
    pv.x += (0.5 - pv.x) * 0.04;
    pv.y += (0.5 - pv.y) * 0.04;
  }

  setFill(f) { this._fill = f || 1; }

  /* 高度夸张：不是造假，是"观察"的策略。
   *
   * 一滩水满屏摊开时，每格只有 40px 厚 —— 相当于一张纸铺满浴缸，
   * 凹凸的斜率小到光照几乎分辨不出来，画面就是一块均匀的蓝。
   * 抬高夸张倍率后，同样是这滩（物理完全不变的）水，
   * 坡度和厚度差被放大到看得见的尺度，才有"水面"的样子。
   * 倾斜堆高之后再自动收回到 1，避免过度戏剧化。
   * 每帧只微调 4%，跟倾角的变化速度匹配，观感上不会跳。 */
  setExag(depthMax, thick, scale) {
    /* 已废弃：高度夸张是上一版"条纹 / 不像水"的直接原因，
     * 现在画面只反映真实厚度。接口保留，免得 app.js 报错。 */
    void depthMax; void thick; void scale;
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
      zoom: +(this.mat.uniforms.uZoom.value).toFixed(2),
      exag: +(this.mat.uniforms.uExag.value).toFixed(2),
      dscale: +(this.mat.uniforms.uDepthScale.value).toFixed(1),
      dmax: +(this.mat.uniforms.uDepthMax.value).toFixed(1),
      pivot: this.mat.uniforms.uPivot.value.toArray().map((v) => +v.toFixed(3)),
      focus: this.bgMat.uniforms.uCenter.value.toArray().map((v) => +v.toFixed(3))
    };
  }
}
