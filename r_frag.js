/*
 *  r_frag.js — 液面片元着色器（独立文件）
 *
 *  单独拎出来只为一件事：以前着色器是嵌在 render3d.js 里的模板字符串，
 *  改的时候稍微动下手 GLSL 就编译失败 —— 而编译失败的表现是
 *  "整片画面不画了、只剩背景"，非常难排查（项目里已经栽过好几次）。
 *  拆出来以后改动范围清楚，也方便单独 diff。
 *
 *  约定：GLSL3（three 注入 #version 300 es），position 属性由 three 声明，
 *  这里只声明自己的 in/out 和 uniform。
 */
export const FRAG = `precision highp float;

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
uniform float uDepthMean;      // 本帧平均厚度（纹理单位）
uniform float uDepthMaxOn;     // 1 = 用实测值做色带基准
uniform float uFlowOn;
uniform float uLightSpin;      // 2D 投影光每帧转的角度（弧度/秒）
uniform float uZoom;           // 视觉放大倍率（>1 = 凑近看，只影响渲染）
uniform vec2  uPivot;          // 放大中心（液体重心）
uniform float uExag;           // 高度夸张倍率（只影响光照/色带，不影响物理）
uniform float uContour;        // 等厚线强度（0 = 关）
uniform float uAspect;         // 画布宽高比（折射用的径向形状）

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

/* 把屏幕坐标映射到"相对液体自己"的位置。
 *
 * 这是解决"形状太大、看不出结构"的关键：
 * 着色器里所有的明暗、色带、透明都得用**屏幕像素**来表达，
 * 而一滩水摊满 496×807 的手机屏时，厚度只有 30~70px —— 相当于
 * 一张 3mm 厚的水膜铺满整个浴缸。用屏幕坐标算出来的画面就是
 * 一整块均匀的蓝，再好的光照也救不回来。
 *
 * 于是给"视觉观察器"加一个小倍率缩放的镜头 + 平移：
 *   uv = (屏幕 uv - pivot) * zoom + pivot
 * 也就是把液体放大来看。物理和形状完全不变（还是真实的水池），
 * 只是我们凑近了看它 —— 这才有"水面"该有的起伏和色带。
 * 边界用 ClampToEdge 钳在最外一圈，所以放大后满屏都是水、没有空洞。 */
vec2 look(vec2 uv) {
  vec2 p = (uv - uPivot) * uZoom + uPivot;
  return clamp(p, vec2(0.0), vec2(1.0));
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
  /* 屏幕坐标 → 观察坐标（放大、跟随重心，见 look()）。
   * 后面所有取样、梯度、色带都按观察坐标算。 */
  vec2 uv = look(vUv);
  float zoom = max(uZoom, 1.0);

  /* --- 法线 --- */
  /* 4 次双线性取样同时完成"去颗粒平滑 + 中心差分"（见 depthGrad）。
   * 取样半径固定为**屏幕**上的 1.8 个物理格（换算到观察坐标要除以 zoom），
   * 否则放大之后取样点会分散到很远，斜面又被抹平成一片。 */
  float dN = rawUV(uv);
  float dpx = dN * uDepthScale;

  /* 极薄的水膜直接不画：那是"快干了"的边缘，画出来是一层脏灰 */
  if (dpx < 0.35) discard;

  /* 法线用真实像素高度求梯度：斜率跟绝对厚度挂钩。
   * 注意这里**不放大** —— 放大的是"看的多近"，不是把水变成山丘。
   * 原来乘 0.72 让 1px 高的水面也算出大斜率，满屏都在反光，糊成一块。 */
  vec2 d = uTexel * 1.8 / zoom;
  vec2 grad = depthGrad(uv, d);
  float gx = grad.x * uDepthScale;
  float gy = grad.y * uDepthScale;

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

  /* ================= 光照层 ================= */
  /* 法线：梯度先按"相对本帧最厚处"归一化，再乘一个固定的视觉坡度系数。
   *
   * 为什么不用绝对像素高度：倾斜时堆起来的深度能到上万像素，
   * 那种数量级的坡度直接让法线躺平，整屏都落在同一档明暗里 ——
   * 既没有层次，也不好看。真正需要的是"这一处的坡，相对整滩水是缓是陡"。
   * 归一化后再压一个温和的系数，深堆和薄摊都有细腻的明暗过渡。 */
  float nrm = 1.0 / max(uDepthMax * uExag, 1e-4);
  /* 单帧内再做一层"自适应对比"：本帧的厚度起伏有多小，就补偿多少 */
  float ctr = clamp(uDepthScale / max(uDepthMax, 1.0), 0.0, 1.0);
  float boost = 1.0 + 5.0 * ctr;
  float GSC = 0.50 * boost;
  /* --- 水面微起伏 ---
   * 物理网格是 45×73，格长 11px：能表达的起伏最细也就一格一个。
   * 一滩水摊平后，真实起伏的坡度只有百分之几，光照根本分辨不出来 ——
   * 这就是"怎么调都像一块纯色"的根本原因。
   * 所以额外叠一层**只存在于着色器里**的低频起伏（三组方向不同的正弦，
   * 波长 8~20 格），把法线轻轻扰动一下。它不影响厚度、不影响轮廓、
   * 也不参与飞溅，纯粹是"水面本来就是不平的"这件事在画面上的体现。
   * 幅度跟着夸张倍率走：堆得越厚越收敛，摊得越平越明显。 */
  float wu = uv.x * uTexSize.x, wv = uv.y * uTexSize.y;
  float wamp = 1.15 * clamp(uExag / 6.0, 0.15, 1.0) * (0.35 + 0.65 * wet);
  float wx = sin(wu * 0.78 + wv * 0.31 + uTime * 0.55)
           + 0.62 * sin(wu * -0.42 + wv * 0.95 - uTime * 0.40)
           + 0.45 * sin(wu * 1.31 + wv * -0.66 + uTime * 0.31);
  float wy = cos(wu * 0.35 + wv * 0.82 - uTime * 0.47)
           + 0.58 * cos(wu * 0.96 + wv * -0.28 + uTime * 0.35)
           + 0.42 * cos(wu * -1.12 + wv * 0.51 - uTime * 0.28);
  vec3 n = normalize(vec3(-gx * nrm * GSC + wx * wamp * 0.055,
                          1.0,
                          gy * nrm * GSC + wy * wamp * 0.055));

  /* 光：主光 + 两盏补光。补光的作用是让"从缓到陡"这条曲线上
   * 任何位置都有亮有暗，不会整屏落在同一个亮度上。
   * 单一光源时，坡一多法线全都朝向同一侧，画面就糊成一片。 */
  float d1 = max(dot(n, uLight), 0.0);
  float d2 = max(dot(n, vec3(0.55, 0.35, -0.76)), 0.0);
  float d3 = max(dot(n, vec3(-0.62, 0.45, 0.64)), 0.0);
  /* 柔光：水和沙子的区别大半在"亮暗过渡是硬的还是软的"，
   * 硬边漫反射会让平坦的一块水像颗粒堆。 */
  float lamb = 0.34
             + 0.46 * mix(0.45, 1.0, smoothstep(0.0, 1.0, d1))
             + 0.30 * mix(0.30, 1.0, smoothstep(0.0, 1.0, d2))
             + 0.22 * mix(0.30, 1.0, smoothstep(0.0, 1.0, d3));
  /* 顶部来的环境光：平的水面（法线朝上）最亮，这是"俯视一汪水"的底气 */
  float sky = 0.88 + 0.26 * clamp(n.y, 0.0, 1.0);

  /* ================= 颜色层 ================= */
  /* 色带的基准厚度必须**本帧自适应**，不能是常数：
   *   · 用常数（≈6 格厚）→ 摊平后每格 40px 远低于常数，整屏卡在色带最浅端，
   *     画出来是一块均匀的蓝；
   *   · 用绝对厚度 → 倾斜堆高时整屏都被推到最深的一档，同样一块均匀的蓝。
   * 一摊水摊得越薄，它跟背景的对比就该越弱；堆在一角变厚，色带才整个铺开。
   * 基准每帧只由深度场最大值决定，跟倾角连续相关，不会跳变。 */
  /* 相对厚度：以本帧深度场的**均值缩放**为准。
   * 摊平时处处 40px，堆起来处处 300px —— 用均值当分母，
   * 色带在两种状态下都能铺满，不会出现"整屏同一个颜色"。 */
  float dRef = max(uDepthMean, uDepthScale * 0.35);
  float dE = dpx * uExag;                       // 夸张后的视觉厚度
  float rel = sqrt(clamp(dE / (dRef * uExag * 1.45), 0.0, 1.0));

  /* 两段插值，每段都用 smoothstep 缓动，段间斜率连续 ——
   * 没有"档位"，倾角慢慢变，颜色也慢慢变。 */
  float t1 = smoothstep(0.0, 0.55, rel);
  float t2 = smoothstep(0.40, 1.0, rel);
  vec3 alb = mix(uColShallow, uColMid, t1);
  alb = mix(alb, uColDeep, t2);
  /* 提饱和：折射色带本来就该比背景鲜亮，
   * 不然一屏蓝压一屏蓝，液体就没有存在感了。 */
  float hl = dot(alb, vec3(0.299, 0.587, 0.114));
  alb = clamp(mix(vec3(hl), alb, 1.20), 0.0, 1.0);

  /* 关键的"液体感"：薄处一律往浅白方向拉，厚处才显出本体色。
   * 沙子不管厚薄都是同一种土色，水一定越薄越透、越薄越亮。
   * 系数是绝对值（不是乘法），所以不会跟着倾角整体变亮变暗 ——
   * 之前用 body *= (0.42 + 0.62*diff) 这种乘法，倾斜后整屏一起变亮，
   * 看着就是"颜色变化过于剧烈"。 */
  alb = mix(alb, vec3(0.66, 0.76, 0.84), (1.0 - smoothstep(0.04, 0.34, rel)) * 0.60);
  /* 厚处加深：不只是色带里的深色，再压一点明度，
   * 深堆的坡底才有"看不见底"的水感。 */
  alb *= 1.0 - 0.22 * smoothstep(0.55, 1.0, rel);

  /* 光照只调明度（不染色），色相始终由厚度决定 */
  vec3 col = alb * lamb * sky;

  /* --- 高光：水面才会有的锐反光 --- */
  /* 沙子是哑光的：灯打上去只有一片均匀发亮，没有亮点。
   * 水一定会有一个跟着法线走的小亮斑，这是"湿"的核心视觉线索。 */
  vec3 h1 = normalize(uLight + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, h1), 0.0), 56.0);
  col += uColFoam * spec * 0.62;

  /* --- 菲涅尔描边：视线擦过水面时的亮边（薄处最明显） --- */
  float fres = pow(1.0 - clamp(n.y, 0.0, 1.0), 2.4);
  float edge = (1.0 - smoothstep(0.0, 0.28, rel)) * fres;
  col += mix(uColShallow, uColFoam, 0.7) * edge * 0.95;

  /* --- 透明感：薄处向背景色靠 --- */
  /* 用背景的近似色（深蓝黑）而不是直接 mix 到黑，
   * 这样边角的水膜不会变成一圈脏灰。 */
  vec3 bgGuess = vec3(0.008, 0.016, 0.040);
  float clarity = smoothstep(0.06, 0.70, rel);
  col = mix(bgGuess, col, clarity);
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

  /* --- 等厚线：把"相对厚度"画成一条很淡的等高线 ---
   * 一整滩水平铺开来时，明暗变化本来就慢，大屏上一眼看不出任何结构。
   * 加一条随 rel 走的线（约 1/10 厚度一道），是"看得见的层次"的最后一道保险；
   * 强度很低，只是让水面有可循的结构，不会变成地形图。 */
  {
    float band = fract(rel * 10.0);
    float line = smoothstep(0.80, 1.0, band) * (1.0 - smoothstep(0.0, 0.30, rel));
    col += mix(uColShallow, uColFoam, 0.45) * line * uContour * 0.30 * clarity;
  }

  /* --- 折射 ---
   * 水最直观的特征不是颜色，是"透过它看到的东西是扭的"。
   * 这里拿已经算好的法线去偏移一张解析的背景渐变：池底的光斑随水面
   * 起伏走动，镜面高光也跟着跳 —— 沙子做不出这个，一眼就能分辨。
   * 用解析渐变而不是采样背景纹理，零额外取样，移动端几乎不花代价。 */
  {
    /* 池底：一张贯穿全屏的明暗渐变（不是跟着液体走的圆斑 ——
     * 固定的池底才让人看出"水在流，底没动"）。 */
    vec2 bq = vUv - 0.5;
    bq.x *= uAspect;
    float bx = dot(bq, vec2(0.62, 0.78));
    float by = dot(bq, vec2(-0.78, 0.62));
    float bedPool = 0.55 + 0.45 * sin(bx * 3.1 + 0.7) * cos(by * 2.4 - 0.4);
    /* 水面法线把池底"拨"一下：光斑随水起伏扭动，这是液体最强的视觉线索 */
    vec2 roff = vec2(n.x, n.z) * 0.28;
    float bed = 0.55 + 0.45 * sin((bx + roff.x) * 3.1 + 0.7) * cos((by + roff.y) * 2.4 - 0.4);
    float bedSpec = pow(max(bed * bedPool, 0.0), 3.0);
    vec3 refr = vec3(0.010, 0.018, 0.048)
              + vec3(0.05, 0.17, 0.52) * bed * 0.55
              + vec3(0.35, 0.62, 1.0) * bedSpec * 0.30;
    /* 只有薄处透底：厚的水看不见池底 */
    float seeThru = 1.0 - smoothstep(0.08, 0.55, rel);
    col = mix(col, refr, seeThru * 0.62);
  }

  /* --- 透明边缘：水膜边缘柔和收掉 --- */
  float alpha = smoothstep(0.35, 2.0, dpx);

  fragColor = vec4(col, alpha);
}
`;
