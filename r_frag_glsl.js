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

/* 梯度噪声：只用来给高光加一点自然的闪烁，不参与明暗 */
vec2 ghash(vec2 i) {
  vec2 f = vec2(dot(i, vec2(0.06711056, 0.00583715)),
                dot(i, vec2(-0.00583715, 0.06711056)));
  f = fract(f * 52.9829189) * 2.0 - 1.0;
  return f / max(length(f), 0.35);
}
void gnoise(vec2 p, out float v, out vec2 g) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = ghash(i), gb = ghash(i + vec2(1.0, 0.0));
  vec2 gc = ghash(i + vec2(0.0, 1.0)), gd = ghash(i + vec2(1.0, 1.0));
  float a = dot(ga, f), b = dot(gb, f - vec2(1.0, 0.0));
  float c = dot(gc, f - vec2(0.0, 1.0)), d = dot(gd, f - vec2(1.0, 1.0));
  v = 2.0 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  g = 2.0 * (mix(mix(ga, gb, u.x), mix(gc, gd, u.x), u.y)
           + vec2(du.x * mix(b - a, d - c, u.y),
                  du.y * mix(c - a, d - b, u.x)));
}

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
   * 幅度只有 0.06 —— 平的水面就是平的，只有流水/晃动处才闪。 */
  float sn; vec2 sng;
  gnoise(px / 150.0 + vec2(uTime * 0.012, uTime * 0.009), sn, sng);
  vec2 slG = sng / 150.0 * 900.0 * 0.015;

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
  /* 相对本帧平均厚度的对数比例：1 = 平均，2 = 厚一倍，0.5 = 薄一半 */
  float dRef = max(uDepthMean, 1.0);
  float ratio = clamp(dpx / dRef, 0.15, 8.0);
  float rel = clamp(0.5 + 0.26 * log2(ratio), 0.0, 1.0);
  vec3 alb = mix(uColShallow, uColMid, smoothstep(0.10, 0.72, rel));
  /* 厚处：不是取 palette 的最暗端（那常常是饱和的纯色），
   * 而是中蓝压暗 + 去饱和，才像"看下去很深的水" */
  float gl = dot(alb, vec3(0.299, 0.587, 0.114));
  vec3 deepCol = mix(uColMid * 0.52 + gl * 0.10, uColDeep, 0.25);
  alb = mix(alb, deepCol, smoothstep(0.62, 1.0, rel));
  /* 薄处更透更亮（水越薄越像一片膜），厚处压暗 */
  alb *= 1.10 - 0.16 * smoothstep(0.0, 0.30, rel) - 0.20 * smoothstep(0.55, 1.0, rel);

  vec3 col = alb * lamb;
  col += uColShallow * rim * 0.10;

  /* 镜面高光：只有坡度的地方才有，平水面没有 */
  vec3 hv = normalize(L + vec3(0.0, 0.0, 1.0));
  col += uColFoam * pow(max(dot(n, hv), 0.0), 120.0) * 0.35;

  /* ---------------- 池底透光：只在薄处，低频低饱和 ---------------- */
  {
    float bv; vec2 bg;
    gnoise(px / 420.0 + vec2(7.0, 3.0), bv, bg);
    float bedN = clamp(0.5 + 0.5 * bv, 0.0, 1.0);
    vec3 refr = uBed * (0.45 + 0.75 * bedN);
    /* 只在很薄的地方透底 —— 池底是"水底下的东西"，厚的水看不见它 */
    float thru = 1.0 - smoothstep(0.02, 0.30, rel);
    col = mix(col, col * 0.70 + refr, thru * 0.30);
  }

  /* ---------------- 水边：薄处的浅色亮边 ----------------
   * "一滩水"最好认的特征是那道浅浅的水边 —— 比颜色渐变可靠得多，
   * 而且它只在薄处出现，厚的地方一丝都不会有，所以不会变成等高线。 */
  float edge = smoothstep(0.02, 0.07, rel) * (1.0 - smoothstep(0.07, 0.20, rel));
  col += uColFoam * edge * 0.30;

  /* 边缘柔和收掉：3px 以内淡出 */
  float alpha = smoothstep(0.3, 2.2, dpx);
  fragColor = vec4(col, alpha);
}
`;
