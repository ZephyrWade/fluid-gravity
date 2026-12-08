export const FRAG = `precision highp float;

uniform sampler2D uTex;        // 深度场，RGBA8：R=高 8 位，G=低 8 位
uniform vec3  uLight;
uniform vec3  uColDeep;
uniform vec3  uColMid;
uniform vec3  uColShallow;
uniform vec3  uColFoam;
uniform vec3  uBed;
uniform vec2  uTexSize;
uniform vec2  uTexel;
uniform float uTime;
uniform float uDepthScale;     // 纹理 1.0 = 多少像素厚（= cellPx*6，约 66px）
uniform float uDepthMax;
uniform float uDepthMean;
uniform float uFlowOn;
uniform float uZoom;
uniform vec2  uPivot;
uniform float uContour;
uniform float uAspect;

in vec2 vUv;
out vec4 fragColor;

float unpack(vec4 t) { return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0; }

float rawAt(ivec2 p) {
  p = clamp(p, ivec2(0), ivec2(uTexSize) - 1);
  return unpack(texelFetch(uTex, p, 0));
}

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

vec2 depthGrad(vec2 uv, vec2 d) {
  float ur = rawUV(uv + vec2(d.x, -d.y));
  float ul = rawUV(uv + vec2(-d.x, -d.y));
  float dr = rawUV(uv + vec2(d.x, d.y));
  float dl = rawUV(uv + vec2(-d.x, d.y));
  return vec2(((ur - ul) + (dr - dl)) * 0.5, ((dr - ur) + (dl - ul)) * 0.5);
}

vec2 look(vec2 uv) {
  return clamp((uv - uPivot) * uZoom + uPivot, vec2(0.0), vec2(1.0));
}

/* ---- 2D simplex 噪声（Stefan Gustavson / Ian McEwan，MIT），带解析梯度 ---- */
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x * 34.0) + 10.0) * x); }

/* 返回 (n, dn/dx, dn/dy)，n 约在 [-0.7, 0.7] */
vec3 snoiseD(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                     -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
                          + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  /* 梯度：用 8 个方向的近似单位向量，避免 normalize 的除法 */
  vec3 gx = 2.0 * fract(p * C.www) - 1.0;
  vec3 gy = abs(gx) - 0.5;
  vec3 ox = floor(gx + 0.5);
  vec3 oy = floor(gy + 0.5);
  gx = gx - ox; gy = gy - oy;
  gx *= 1.0 - 3.0 * abs(gy);            // 近似单位化
  float n0 = m.x * (gx.x * x0.x     + gy.x * x0.y);
  float n1 = m.y * (gx.y * x12.x     + gy.y * x12.y);
  float n2 = m.z * (gx.z * x12.z     + gy.z * x12.w);
  /* 解析梯度 */
  float d0 = m.x * 8.0 * (gx.x * x0.x + gy.x * x0.y);
  float d1 = m.y * 8.0 * (gx.y * x12.x + gy.y * x12.y);
  float d2 = m.z * 8.0 * (gx.z * x12.z + gy.z * x12.w);
  return vec3(n0 + n1 + n2, d0, d1 + d2);
}

/* 只要值（给池底用的低频分量） */
float snoise(vec2 v) { return snoiseD(v).x; }

void main() {
  vec2 uv = look(vUv);
  float zoom = max(uZoom, 1.0);
  vec2 px = vUv * vec2(uAspect, 1.0) * 900.0;

  float dpx = rawUV(uv) * uDepthScale;          // 这一处多少像素厚
  if (dpx < 0.3) discard;

  /* ---------------- 坡度（真实像素高度，不乘任何夸张） ---------------- */
  vec2 dd = uTexel * 1.7 / zoom;
  vec2 grad = depthGrad(uv, dd);
  float gx = grad.x * uDepthScale * zoom;
  float gy = grad.y * uDepthScale * zoom;
  /* 坡度再叠一层很轻的噪声起伏，让镜面高光不是一条死线的等值线。
   * 用 simplex：没有轴对齐格点，不会出现方块状的大块色斑。 */
  vec3 snl = snoiseD(px / 160.0 + vec2(uTime * 0.012, uTime * 0.009));
  vec2 slG = vec2(snl.y, snl.z) / 160.0 * 900.0 * 0.015;

  vec3 n = normalize(vec3(-(gx + slG.x), 1.0, -(gy + slG.y)));

  /* ---------------- 光照：软、低对比 ---------------- */
  vec3 L = normalize(uLight);
  float d1 = max(dot(n, L), 0.0);
  float d2 = max(dot(n, normalize(vec3(0.55, 0.40, -0.73))), 0.0);
  float lamb = 0.80 + 0.14 * d1 + 0.08 * d2;
  float rim = pow(1.0 - clamp(n.y, 0.0, 1.0), 3.0);

  /* ---------------- 颜色：只有厚度决定色相和明暗 ---------------- */
  /* 名义厚度 66px 为满标：摊平 42px → 0.63，堆到 270px → 1.0，
   * 边缘 3px → 0.05。整条色带单调连续，倾斜时颜色只是跟着厚度慢慢走。 */
  /* 绝对厚度映射（用名义厚度 uDepthScale ≈ 66px 当满标）：
   *   15px 的一滩   → 0.48
   *   40px 的中段   → 0.78
   *   200px 的堆积  → 1.0（压到最深）
   * 既不会"摊开就发白"，也不会"堆起来就一片死蓝"。 */
  float rel = sqrt(clamp(dpx / (uDepthScale * 1.10), 0.0, 1.0));
  vec3 alb = mix(uColShallow, uColMid, smoothstep(0.10, 0.72, rel));
  /* 厚处：不是取 palette 的最暗端（那常常是饱和的纯色），
   * 而是中蓝压暗 + 去饱和，才像"看下去很深的水" */
  float gl = dot(alb, vec3(0.299, 0.587, 0.114));
  vec3 deepCol = mix(uColMid * 0.52 + gl * 0.10, uColDeep, 0.25);
  alb = mix(alb, deepCol, smoothstep(0.62, 1.0, rel));
  /* 薄处更透更亮（水越薄越像一片膜），厚处压暗 */
  alb *= 1.06 - 0.06 * smoothstep(0.0, 0.30, rel) - 0.18 * smoothstep(0.60, 1.0, rel);

  vec3 col = alb * lamb;
  col += uColShallow * rim * 0.10;

  /* 镜面高光：只有坡度的地方才有，平水面没有 */
  vec3 hv = normalize(L + vec3(0.0, 0.0, 1.0));
  col += uColFoam * pow(max(dot(n, hv), 0.0), 120.0) * 0.22;

  /* ---------------- 池底透光：只在薄处，低频低饱和 ---------------- */
  {
    float bedN = clamp(0.5 + 0.9 * snoise(px / 420.0 + vec2(7.0, 3.0)), 0.0, 1.0);
    vec3 refr = uBed * (0.55 + 0.85 * bedN);
    /* 用**绝对厚度**判断能否透底：只有真薄（<10px）才透。
     * 用相对厚度会把"比均值薄的大片水"整块压暗，看起来就是一个暗斑。 */
    float thinPx = 1.0 - smoothstep(2.0, 7.0, dpx);
    col = mix(col, refr, thinPx * 0.55);
  }

  /* ---------------- 水边：薄处的浅色亮边 ----------------
   * "一滩水"最好认的特征是那道浅浅的水边 —— 比颜色渐变可靠得多，
   * 而且它只在薄处出现，厚的地方一丝都不会有，所以不会变成等高线。 */
  /* 水边：只在绝对厚度 2~10px 的薄边上出现，是"一滩水"最认得出的轮廓。
   * 用绝对厚度而不是相对，所以不会在厚区里变成等高线。 */
  float edge = smoothstep(2.0, 4.5, dpx) * (1.0 - smoothstep(4.5, 11.0, dpx));
  col += uColFoam * edge * 0.22;

  /* 边缘柔和收掉：按**插值后的**连续厚度做亚格过渡，而不是逐格判定。
   * 网格只有 45×73，若 alpha 直接按格心厚度截断，水边就会沿格线排出
   * 一圈方台阶（手机上看起来就是"马赛克水边"）。
   * 这里把过渡带放宽到半个格子（cellPx≈11 → 5.5px），并叠一点噪声扰动，
   * 让等值线不再严格平行于格线。 */
  float wob = 1.0 - 1.0 * snoise(px / 26.0);        // 0..2 的低频扰动
  float alpha = smoothstep(0.0, max(2.0, 5.5 + wob * 1.6), dpx);
  fragColor = vec4(col, alpha);
}
`;
