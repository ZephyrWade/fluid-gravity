/* =============================================================
 *  render3d.js — 倾斜流体 · WebGL 液面渲染
 *
 *  思路：
 *    流体还是那口俯视的浅池（fluid-core.js 的高度场 H），
 *    这里把它“抬起来”看：画面上方是远、下方是近，屏幕法线带着
 *    淡淡的倾斜感，液体就有了厚度和斜面。
 *
 *  做法：
 *    · 一块 nx×ny 的网格，顶点高度 = 深度/深度上限（3D 球体 glyph 的 z），
 *      每帧把深度场写成纹理上传，顶点只改 position 之外的档位（LOD 用 3 套网格）；
 *    · 片元里从旁边的深度烘焙出法线 → 漫反射 + 高光 + 菲涅尔 + 边缘辉光；
 *    · 底下再铺一层模糊的深色“投影”，画面就不像悬空的。
 *
 *  性能：
 *    · 顶点数远小于像素数 —— 一次 drawArrays 画完，没有逐格 drawImage；
 *    · 网格按 devicePixelRatio 降级（DPR 2 时也知道自己在用几万顶点的 LOD）；
 *    · 掉帧时自动降 LOD（最多降一档），恢复时回升；像素比也跟着降。
 * ============================================================= */
import * as THREE from './vendor/three.module.js';

/* 3D 液体的着色器：网格在 XY 平面上（正交相机沿 -z 看），
 * 深度由片元从深度图实时烘焙成法线，不靠几何抬升。 */
const VERT = `
varying vec3 vPos;
varying vec2 vUv;
void main() {
  vPos = position;
  /* 顶点就是屏幕坐标：x ∈ [-1,1]，y ∈ [-1,1]（屏幕上为正），z=0。
   * 纹理列优先 nx×ny，v=0 是纹理第一行 = 屏幕最上面。 */
  vUv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/* WebGL2 的 GLSL 300 es：需要 texelFetch 来逐点取样（见 depthAt）。
 * 注意：#version 由 three 的 glslVersion 注入，position 属性也由 three 声明，
 * 两者这里都不能自己写。 */
const VERT300 = `out vec2 vUv;
void main() {
  vUv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/* 深度与颜色都用 GLSL 300 es（WebGL2），因为要 texelFetch。
 * #version 由 three 的 glslVersion 注入。 */
const FRAG300 = `precision highp float;
uniform sampler2D uTex;        // 深度场，RGBA8：R=高 8 位，G=低 8 位
uniform vec3  uLight;          // 主光方向
uniform vec3  uLight2;         // 补光方向
uniform vec3  uColDeep;        // 深处颜色
uniform vec3  uColMid;         // 中等深度
uniform vec3  uColShallow;     // 薄层颜色
uniform vec3  uColFoam;        // 泡沫 / 高光色
uniform vec2  uTexSize;        // 纹理像素尺寸
uniform vec2  uTexel;          // 1 / 纹理像素尺寸
uniform float uTime;
uniform float uRefract;        // 折射偏移强度
uniform float uHeightScale;    // 保留（旧接口）
in vec2 vUv;
out vec4 fragColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float unpack(vec4 t) {
  return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0;
}

float depthAt(vec2 uv) {
  /* 自己算双线性：部分实现（SwiftShader / 某些移动 GPU）对逐行排列的纹理
   * 在 v 方向做硬件过滤会退化成整行跳变，表现为密集横纹。
   * texelFetch 逐点取可靠，插值在着色器里手算。 */
  vec2 res = uTexSize;
  vec2 p = uv * res - 0.5;
  vec2 f = fract(p);
  vec2 c0 = floor(p);
  vec2 c1 = c0 + 1.0;
  ivec2 i00 = ivec2(clamp(c0.x, 0.0, res.x - 1.0), clamp(c0.y, 0.0, res.y - 1.0));
  ivec2 i10 = ivec2(clamp(c1.x, 0.0, res.x - 1.0), clamp(c0.y, 0.0, res.y - 1.0));
  ivec2 i01 = ivec2(clamp(c0.x, 0.0, res.x - 1.0), clamp(c1.y, 0.0, res.y - 1.0));
  ivec2 i11 = ivec2(clamp(c1.x, 0.0, res.x - 1.0), clamp(c1.y, 0.0, res.y - 1.0));
  float a = unpack(texelFetch(uTex, i00, 0));
  float b = unpack(texelFetch(uTex, i10, 0));
  float c = unpack(texelFetch(uTex, i01, 0));
  float d = unpack(texelFetch(uTex, i11, 0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/* 法线：深度沿 4 个方向各取一次，中心差分（共 5 次 texelFetch）。
 * 屏幕 y 与纹理 v 相反，所以 z 分量取正。 */
vec3 normalAt(vec2 uv) {
  vec2 o = uTexel;
  float l = depthAt(uv - vec2(o.x, 0.0));
  float r = depthAt(uv + vec2(o.x, 0.0));
  float u = depthAt(uv + vec2(0.0, o.y));
  float dn = depthAt(uv - vec2(0.0, o.y));
  return normalize(vec3(-(r - l) * 14.0, 1.0, (u - dn) * 14.0));
}

void main() {
  float d = depthAt(vUv);
  if (d < 0.0006) discard;

  vec3 n = normalAt(vUv);
  float rel = clamp(d, 0.0, 1.0);

  /* 厚度分档：薄边、水体、深处，分界点在 0.15 / 0.65，
   * 宽过渡而不是硬台阶，所以看不出等深线。 */
  float thin = smoothstep(0.0, 0.15, rel);
  float thick = smoothstep(0.55, 1.0, rel);

  vec3 col = mix(uColShallow, uColMid, thin);
  col = mix(col, uColDeep, thick);

  /* 光照：环境光 + 方向光，方向光权重更高，才有立体明暗 */
  float diff = max(dot(n, uLight), 0.0);
  float amb = 0.45 + 0.30 * n.y;
  col *= amb + 0.55 * diff;

  /* 高光：水面反光带 */
  vec3 halfDir = normalize(uLight + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, halfDir), 0.0), 28.0);
  col += uColFoam * spec * 0.45;

  /* 薄边提亮：水膜边缘最薄，反光最亮 */
  float rim = (1.0 - smoothstep(0.0, 0.22, rel));
  col += mix(uColShallow, uColFoam, 0.85) * rim * 0.35;

  /* 深处略暗，撑出体积 */
  col *= 1.0 - 0.18 * thick;

  fragColor = vec4(col, smoothstep(0.0, 0.05, d));
}
`;

const FRAG = `
precision highp float;
uniform sampler2D uTex;        // 深度场（列优先，R 通道，0..1 = 0..depthMax）
uniform vec3  uLight;          // 主光方向（世界空间）
uniform vec3  uLight2;         // 补光方向
uniform float uHeightScale;    // 世界单位 / 高度单位
uniform vec3  uColDeep;        // 深处颜色
uniform vec3  uColMid;         // 中等深度
uniform vec3  uColShallow;     // 薄层颜色
uniform vec3  uColFoam;        // 泡沫 / 高光色
uniform vec2  uTexSize;        // 纹理像素尺寸
uniform vec2  uTexel;          // 1 / 纹理像素尺寸
uniform float uTime;
uniform float uRefract;        // 折射偏移强度
varying vec3 vPos;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float unpack(vec4 t) {
  return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0;
}

float depthAt(vec2 uv) {
  /* 自己在着色器里做双线性：部分实现（SwiftShader / 某些移动 GPU）对
   * 逐行排列的纹理在 v 方向过滤会退化成整行跳变，表现为密集横纹。
   * texelFetch 逐点取是可靠的，插值我们手算。 */
  vec2 res = uTexSize;
  vec2 p = uv * res - 0.5;
  vec2 f = fract(p);
  vec2 c0 = floor(p);
  vec2 c1 = c0 + 1.0;
  float x0 = clamp(c0.x, 0.0, res.x - 1.0);
  float y0 = clamp(c0.y, 0.0, res.y - 1.0);
  float x1 = clamp(c1.x, 0.0, res.x - 1.0);
  float y1 = clamp(c1.y, 0.0, res.y - 1.0);
  float a = unpack(texelFetch(uTex, ivec2(x0, y0), 0));
  float b = unpack(texelFetch(uTex, ivec2(x1, y0), 0));
  float c = unpack(texelFetch(uTex, ivec2(x0, y1), 0));
  float d = unpack(texelFetch(uTex, ivec2(x1, y1), 0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/* 法线：深度已经是 0..1 的归一化值，用中心差分求梯度 */
vec3 normalAt(vec2 uv) {
  vec2 e = uTexel * 1.5;
  float dx = depthAt(uv + vec2(e.x, 0.0)) - depthAt(uv - vec2(e.x, 0.0));
  float dy = depthAt(uv + vec2(0.0, e.y)) - depthAt(uv - vec2(0.0, e.y));
  /* 液面几乎全平（归一化坡度 < 0.02），放大到能看出起伏又不夸张 */
  vec3 n = normalize(vec3(-dx * 26.0, 1.0, -dy * 26.0));
  return n;
}

void main() {
  float d = depthAt(vUv);
  if (d < 0.0006) discard;                      // 几乎干的地方直接不画

  float rel = clamp(d, 0.0, 1.0);
  /* 只有“明显更厚”的地方才变深：一片平铺的水应该是同一种颜色 */
  float t = smoothstep(0.72, 1.0, rel);

  vec3 n = normalAt(vUv);

  vec3 col = mix(uColMid, uColDeep, t);
  col = mix(uColShallow, col, smoothstep(0.30, 0.72, rel));

  /* 光 */
  float diff = max(dot(n, uLight), 0.0);
  vec3 h = normalize(uLight + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, h), 0.0), 28.0) * 0.55;
  float fres = pow(1.0 - max(dot(n, vec3(0.0, 0.0, 1.0)), 0.0), 3.0);

  col *= 0.78 + 0.30 * diff;
  col += uColFoam * spec;
  col += mix(uColShallow, uColFoam, 0.6) * fres * 0.18;

  /* 薄边：水膜边缘更亮一点 */
  float rim = 1.0 - smoothstep(0.35, 0.68, rel);
  col += uColFoam * rim * 0.10;

  gl_FragColor = vec4(col, 1.0);
}
`;

/* 投影：和液面同一块网格平面，只是往左下偏移一点、放大一点 */
const SHADOW_VERT = `
uniform vec2 uOffset;
uniform float uScale;
varying vec2 vUv;
void main() {
  vUv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  vec3 p = vec3(position.x * uScale + uOffset.x, position.y * uScale + uOffset.y, -0.5);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;
const SHADOW_FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uStrength;
varying vec2 vUv;
void main() {
  /* 9 点采样把深度场糊开，得到投影的软边 */
  float s = 0.0;
  for (int i = -1; i <= 1; i++) {
    for (int j = -1; j <= 1; j++) {
      s += texture2D(uTex, vUv + vec2(float(i), float(j)) * uTexel * 2.0).r;
    }
  }
  s = s / 9.0;
  float a = smoothstep(0.02, 0.55, s) * uStrength;
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}
`;

/* 注意：本文件是 ES module，由 app.js 之后的内联 <script type="module"> 动态 import。
 * 为了不依赖模块加载顺序，渲染器实例通过下面这个全局信号交回给 app.js。 */
export class FluidRenderer {
  constructor(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.opts = opts;
    this.ready = false;
    this.lod = 2;                     // 0 低，1 中，2 高（以顶点数为准）
    this.maxLod = 2;
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        alpha: true,
        antialias: false,
        powerPreference: 'high-performance',
        premultipliedAlpha: false
      });
    } catch (e) {
      this.error = e;
      this.ready = false;
      return;
    }
    void opts;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.camera.position.set(0, 0, 10);
    this.camZ = 10;

    /* 灯光 */
    this.light = new THREE.Vector3(-0.35, 0.62, 0.7).normalize();
    this.light2 = new THREE.Vector3(0.55, -0.2, 0.35).normalize();

    /* WebGL2 才用 texelFetch 版本；WebGL1 退回到 texture2D（少数环境过滤不准，
     * 但至少能画）。 */
    const isGL2 = typeof WebGL2RenderingContext !== 'undefined' &&
      (this.renderer.capabilities.isWebGL2 !== false);
    this.isGL2 = isGL2;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uLight: { value: this.light },
        uLight2: { value: this.light2 },
        uHeightScale: { value: 90 },
        uColDeep: { value: new THREE.Color(0x1848b4) },
        uColMid: { value: new THREE.Color(0x2f9bff) },
        uColShallow: { value: new THREE.Color(0x8ee8ff) },
        uColFoam: { value: new THREE.Color(0xf0feff) },
        uTexSize: { value: new THREE.Vector2(2, 2) },
        uTexel: { value: new THREE.Vector2(0.5, 0.5) },
        uTime: { value: 0 },
        uRefract: { value: 1 },
        uAspect: { value: 1.6 }
      },
      vertexShader: isGL2 ? VERT300 : VERT,
      fragmentShader: isGL2 ? FRAG300 : FRAG,
      glslVersion: isGL2 ? THREE.GLSL3 : null,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.shadowMat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: null },
        uTexel: { value: new THREE.Vector2(0.5, 0.5) },
        uStrength: { value: 0.42 },
        uOffset: { value: new THREE.Vector2(-0.014, -0.020) },
        uScale: { value: 1.01 }
      },
      vertexShader: SHADOW_VERT,
      fragmentShader: SHADOW_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending
    });

    /* 深度纹理：列优先 uploaded，用 DataTexture；格式只依赖三者最高精度 **/
    this.tex = null;
    this.texW = 0;
    this.texH = 0;

    /* 网格：3 档 LOD，每档一份静止的顶点缓冲（只建一次） */
    this.grids = [];
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.scene.add(this.mesh);

    this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2 * (this.aspect || 1.6)), this.shadowMat);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 0;
    this.scene.add(this.shadowMesh);

    this.ready = true;
  }

  /* 每帧（或在尺寸变化时）准备：深度纹理 + 网格 LOD + 相机 */
  setSize(cssW, cssH, gridNx, gridNy, dpr) {
    if (!this.ready) return;
    /* 世界坐标：x ∈ [-1,1]（对应屏幕宽度），y ∈ [-a,a]（a = 高/宽）。
     * 相机的竖直范围也用 [-1,1]，靠 uAspect 在顶点里做 y 缩放，
     * 这样一块网格在任何比例下都正好铺满屏幕。 */
    this.aspect = cssH / Math.max(1, cssW);
    this.camera.left = -1; this.camera.right = 1;
    this.camera.top = 1; this.camera.bottom = -1;
    this.camera.updateProjectionMatrix();
    this.pixPerUnitX = cssW * 0.5;

    const cw = Math.round(cssW * dpr), ch = Math.round(cssH * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch || !this._sized) {
      this.renderer.setPixelRatio(1);
      /* 注意：updateStyle=false 时 three r160 不会同步 GL viewport，
       * 它停在默认的 300×150，画面就什么都看不见 —— 这里必须手动对齐。 */
      if (this.canvas.width !== cw) this.canvas.width = cw;
      if (this.canvas.height !== ch) this.canvas.height = ch;
      this.renderer.setSize(cw, ch, false);
      this.renderer.getContext().viewport(0, 0, cw, ch);
      this._sized = true;
    }
    this.cssW = cssW; this.cssH = cssH;

    if (this.texW !== gridNx || this.texH !== gridNy) {
      this._makeTex(gridNx, gridNy);
      this._buildGrid(gridNx, gridNy);
    }
    const u = this.mat.uniforms;
    u.uAspect.value = this.aspect;
    this.shadowMesh.geometry.dispose();
    this.shadowMesh.geometry = new THREE.PlaneGeometry(2.02, this.aspect * 2.02);
  }

  _makeTex(nx, ny) {
    this.texW = nx; this.texH = ny;
    /* 深度纹理：用行优先（texel = j*nx + i）的 RGBA8 存 16 位深度。
     * 物理数据是列优先的，但网络/纹理更常见行优先，这里统一按行优先打包，
     * 避免 any 一方在索引上出错造成逐行错位。 */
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
    this.mat.uniforms.uTex.value = this.tex;
    this.mat.uniforms.uTexSize.value.set(nx, ny);
    this.mat.uniforms.uTexel.value.set(1 / nx, 1 / ny);
    this.shadowMat.uniforms.uTex.value = this.tex;
    this.shadowMat.uniforms.uTexel.value.set(1 / nx, 1 / ny);
    this.packed = new Uint8Array(nx * ny * 4);
    this.packed2 = new Uint8Array(nx * ny * 4);
    this._flip = 0;
  }

  /* 静止网格：顶点铺满 [-1,1] × [-1,1]（屏幕坐标系），正交相机正好 [-1,1]。
   * 三档 LOD 只是采样密度不同，几何覆盖范围完全一样。 */
  _buildGrid(nx, ny) {
    /* 三档 LOD：纵横采样步长越大顶点越少 */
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
          pos[p++] = tx * 2 - 1;              // x: -1..1（屏幕右为正）
          pos[p++] = 1 - tz * 2;              // y: 1..-1（屏幕 y 向下，网格第一行在顶部）
          pos[p++] = 0;                       // z 恒为 0：正交相机沿 -z 看
        }
      }
      for (let j = 0; j < cz - 1; j++) {
        for (let i = 0; i < cx - 1; i++) {
          const k = j * cx + i;
          /* 逆时针绕序（从 +z 看）+ 默认背面剔除 */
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

  /* 上传新的深度场：打包成 16 位（R 高 8 位 / G 低 8 位）写进 RGBA8 纹理。
   * 输入是物理核的列优先数组（idx = i*ny + j），纹理按行优先存（j*nx + i）。
   * 双缓冲轮换：three/GPU 驱动在“同一块 typed array 就地改写 + needsUpdate”
   * 时有概率跳过重传（实测黑屏），每帧交替两块 buffer 就稳定了。 */
  setDepth(depth, dMax) {
    if (!this.ready) return;
    const nx = this.texW, ny = this.texH;
    const inv = dMax > 0 ? 1 / dMax : 0;
    this._flip = (this._flip || 0) ^ 1;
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
    this.depthMax = depthMax;
  }

  render(time) {
    if (!this.ready) return;
    this.mat.uniforms.uTime.value = time % 1000;
    this.renderer.render(this.scene, this.camera);
    /* 立刻把顶点数报给上层，供自适应降档 */
  }

  /* 调试用：把当前渲染状态吐出来 */
  debugInfo() {
    if (!this.ready) return { ready: false, err: String(this.error) };
    return {
      lod: this.lod,
      verts: this.curVerts,
      grid: (this.mesh.geometry.getAttribute('position') || {}).count,
      tex: [this.texW, this.texH],
      texSample: this.texData ? Array.from(this.texData.slice(0, 8)).map((v) => +v.toFixed(2)) : null,
      texNonZero: this.texData ? this.texData.reduce((a, v) => a + (v > 0 ? 1 : 0), 0) : -1,
      cam: { l: this.camera.left, r: this.camera.right, t: +this.camera.top.toFixed(3), b: +this.camera.bottom.toFixed(3) },
      meshPos: this.mesh.position.toArray(),
      shaderOK: !this._shaderFailed,
      heightScale: this.mat.uniforms.uHeightScale.value
    };
  }
}
