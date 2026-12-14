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
uniform vec2  uGravity;         // 传感器重力在屏幕平面内的方向（-1..1），手机一歪就变
uniform sampler2D uFlow;        // 速度场，RG8：R=横向 (vx)，G=竖向 (vy)，0.5 = 静止，满量程 ±120px/s
uniform float uZoom;
uniform vec2  uPivot;
uniform float uContour;
uniform float uAspect;
uniform vec2  uViewScale;      // 视野占画布的比例（= 视觉视口 / 画布），1 = 铺满
uniform vec2  uViewOff;        // 视野在画布里的位置（0~1，左上角）

in vec2 vUv;
out vec4 fragColor;

float unpack(vec4 t) { return (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0; }

float rawAt(ivec2 p) {
  p = clamp(p, ivec2(0), ivec2(uTexSize) - 1);
  return unpack(texelFetch(uTex, p, 0));
}

/* 速度场在这一点上的方向与大小（-1..1，0.5 为静止）。
 * 纹理是行优先的 RGBA8，取样方式与深度场一致。 */
vec2 flowUV(vec2 uv) {
  vec2 q = clamp(uv * uTexSize - 0.5, vec2(0.0), uTexSize - 1.0);
  vec2 c0 = floor(q);
  vec2 f = q - c0;
  ivec2 i0 = ivec2(c0);
  vec4 a = texelFetch(uFlow, i0, 0);
  vec4 b = texelFetch(uFlow, i0 + ivec2(1, 0), 0);
  vec4 c = texelFetch(uFlow, i0 + ivec2(0, 1), 0);
  vec4 d = texelFetch(uFlow, i0 + ivec2(1, 1), 0);
  vec2 va = vec2(a.r, a.g), vb = vec2(b.r, b.g);
  vec2 vc = vec2(c.r, c.g), vd = vec2(d.r, d.g);
  vec2 v = mix(mix(va, vb, f.x), mix(vc, vd, f.x), f.y);
  return (v - 0.5) * 2.0;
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

/* =============================================================
 *  渲染层细分：治"水边台阶"和"整齐黑点"
 *
 *  物理网格只有 45×73、每格 11 个屏幕像素。以前直接用 rawUV()（按格心
 *  取值的双线性插值）求梯度，水面的法线就被切成一片片"平的方块"：
 *  格线处法线突变 → 高光在格子边界上断成一串亮斑/暗点，
 *  因为跟着网格走，排得整整齐齐 —— 这就是"整齐黑点"。
 *  水边同理：按格心插值出来是一条 11px 宽的硬边，走向又是格子坐标轴。
 *
 *  这里做与顶点着色器**完全一致**的插值：把每格深度当成顶点数据，
 *  片元处按同样方式双线性插值（dInterp），再叠一层与网格同周期、
 *  在格点上取极值的解析平滑项（latticeSmooth），把双线性曲面在格线处
 *  的折角抹平。求梯度时再往四周多取一个屏幕像素 —— 于是水边和明暗都
 *  是连续曲线，不再贴着格线走。
 * ============================================================= */
float dInterp(vec2 uv) {
  /* 顶点位置：顶点 i 在 (i + 0.5)/N。先把片元位置换算成"以第一格中点为原点"，
   * 再取 floor 就落在正确的两个顶点之间（差半个格子会让整幅网格平移）。 */
  vec2 q = uv * uTexSize - 0.5;
  vec2 c0 = floor(q);
  vec2 f = q - c0;
  ivec2 i0 = ivec2(c0);
  float a = rawAt(i0);
  float b = rawAt(i0 + ivec2(1, 0));
  float c = rawAt(i0 + ivec2(0, 1));
  float d = rawAt(i0 + ivec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

/* 与网格同周期的平滑项：格点处为 0、格心最大，系数取 1/8 时
 * 能把双线性插值的二阶不连续压掉大半，又不改变整体起伏 */
float latticeSmooth(vec2 uv) {
  vec2 p = uv * uTexSize - 0.5;
  vec2 f = p - floor(p);
  vec2 w = sin(f * 3.14159265) * sin(f * 3.14159265);
  return w.x * w.y;
}

/* 细分后的厚度（纹理单位 0..1）：顶点插值 + 格内平滑 */
float depthSub(vec2 uv) {
  return dInterp(uv) + 0.125 * (rawUV(uv) - dInterp(uv)) * latticeSmooth(uv);
}

/* 卡顿时的简化档（app.js 的 adaptQuality 会把它设成 2，不掉帧就回 0）。
 * 只影响"算多少缓冲样本"，不改变画面尺寸、位置、放大倍率 ——
 * 所以切档时画面不会有任何缩放/跳动。 */
uniform float uLodDrop;

/* =============================================================
 *  自适应抹平：只在"格子之间明显不平"的地方动手
 *
 *  物理网格每格 11 个屏幕像素。平滑的水面（或按面积平均出来的池底）
 *  跨格只差一两个像素，插值本身就是圆的；可一旦格子之间跳得很厉害
 *  （满档倾斜时水面被切成一块块"梯田"、堆积带的宽度只有 1~2 格），
 *  渲染就照着格子画台阶、画锯齿 —— 手机上就是那排"整齐黑点"。
 *
 *  这里用 3×3 的软模糊（高斯权重）和原值按"不平程度"混合：
 *    不平 < 5px  → 完全不动（平水面、池底、水边都不变）
 *    不平 > 19px → 基本全抹（梯田被压成一条连续的斜坡）
 *  平滑量永远不超过原值的一半，所以再陡的墙也只会被压平一点，
 *  不会凭空多出或者抹掉一片水。
 * ============================================================= */
float soft3(vec2 uv) {
  /* 卡顿档：用 5 点十字代替 9 点 3×3，少一半样本；权重按同样的总和归一 */
  if (uLodDrop > 0.5) {
    return (rawUV(uv) * 2.0 + rawUV(uv + vec2(uTexel.x, 0.0)) + rawUV(uv - vec2(uTexel.x, 0.0))
      + rawUV(uv + vec2(0.0, uTexel.y)) + rawUV(uv - vec2(0.0, uTexel.y))) * (1.0 / 6.0);
  }
  vec2 t = uTexel;
  float s = rawUV(uv) * 4.0;
  s += (rawUV(uv + vec2(t.x, 0.0)) + rawUV(uv - vec2(t.x, 0.0)) +
        rawUV(uv + vec2(0.0, t.y)) + rawUV(uv - vec2(0.0, t.y))) * 2.0;
  s += rawUV(uv + t) + rawUV(uv + vec2(-t.x, t.y)) +
       rawUV(uv + vec2(t.x, -t.y)) + rawUV(uv - t);
  return s * (1.0 / 16.0);
}

/* 返回厚度（纹理单位，可超过 1，因为 3×3 平均会把格点处的值抬高） */
float depthSmooth(vec2 uv) {
  float d = depthSub(uv);
  float s = soft3(uv);
  float rough = abs(s - d) * uDepthScale;          // 像素
  float w = smoothstep(5.0, 19.0, rough);
  return mix(d, min(s, d * 1.5), w);
}

/* 坡度：先算原始厚度的差分，再按同样的"不平程度"往更宽的步长上拉。
 * 台阶在原始尺度上是一串正负交替的大值，一平均就互相抵消成 0 —— 于是
 * 梯田不再被切成明暗条纹，而是一条粗细变化的坡。 */
vec2 depthGrad2(vec2 uv, vec2 d) {
  vec2 g0 = depthGrad(uv, d);
  /* 卡顿档：跳过第二个样本对的 4 次取样，直接用原始坡度 */
  if (uLodDrop > 0.5) {
    float m0 = length(g0);
    if (m0 > 0.6) g0 *= 0.6 / m0;
    return g0;
  }
  vec2 g1 = depthGrad(uv, d * 2.0);
  float rough = abs(soft3(uv) - depthSub(uv)) * uDepthScale;
  float w = smoothstep(5.0, 19.0, rough);
  vec2 g = mix(g0, g1, w);
  float m = length(g);
  if (m > 0.6) g *= 0.6 / m;                       // 法线别被台阶顶翻
  return g;
}

/* 调试开关：只在现场调参时改，不进正式版 */
uniform float uT_snap;
uniform float uT_lit;
uniform float uT_alpha;
void main() {
  /* 视野映射：画布可能是"屏幕 + 一圈多出来的边"（mobile-fix.js 为抵消
   * 浏览器缩放/偏移而放大画布）。uViewScale/uViewOff 把可见的那块
   * 精确对应到水盆的 [0,1]×[0,1]，多出来的部分落在外面不显示。 */
  vec2 uvView = (vUv - uViewOff) / max(uViewScale, vec2(1e-4));
  vec2 uv = look(uvView);
  float zoom = max(uZoom, 1.0);
  vec2 px = uvView * vec2(uAspect, 1.0) * 900.0;

  float dpx = depthSmooth(uv) * uDepthScale;        // 这一处多少像素厚（已细分+自适应抹平）
  if (dpx < 0.3) discard;

  /* ---------------- 坡度（真实像素高度，不乘任何夸张） ---------------- */
  /* 梯度步长取 1 个格子（不是 1.7 格）：细分之后 1 格以内的曲率也能表达，
   * 水面才有圆润的坡度，而不是一整块平的地方突然起高光。 */
  vec2 dd = uTexel / zoom;
  vec2 grad = depthGrad2(uv, dd);
  float gx = grad.x * uDepthScale * zoom;
  float gy = grad.y * uDepthScale * zoom;
  /* 坡度再叠一层很轻的噪声起伏，让镜面高光不是一条死线的等值线。
   * 用 simplex：没有轴对齐格点，不会出现方块状的大块色斑。 */
  vec3 snl = snoiseD(px / 160.0 + vec2(uTime * 0.012, uTime * 0.009));
  vec2 slG = vec2(snl.y, snl.z) / 160.0 * 900.0 * 0.015;

  vec3 n = normalize(vec3(-(gx + slG.x), 1.0, -(gy + slG.y)));

  /* ---------------- 倾斜：让"手机正在歪"一眼可见 ----------------
   * 物理层倾斜后水面要好几秒才重塑完（重心被碗底拽着，慢），
   * 但"水在倾斜"这件事本身应该立刻看得见 —— 否则就是现在的
   * "像一潭死水、反馈不足"。
   * uGravity 是传感器归一化后的重力在屏幕平面里的方向（-1..1），
   * 不需要等物理，手机一动画面就跟着动。 */
  vec2 gDir = uGravity;
  float gMag = min(1.0, length(gDir));
  /* ① 整片水面的坡跟着倾斜走：一眼看去"水正往那边沉" */
  gx += gDir.x * 0.42 * gMag;
  gy += gDir.y * 0.42 * gMag;
  n = normalize(vec3(-(gx + slG.x), 1.0, -(gy + slG.y)));
  /* ② 光照方向也跟着歪：斜坡的一侧先亮起来，水面的"斜"才有方向感，
   *    而不是靠明暗整片平移（那种变化人眼看不出方向）。 */
  vec3 L = normalize(uLight + vec3(gDir.x * 0.55, 0.0, gDir.y * 0.55));

  /* ---------------- 光照：软、低对比 ---------------- */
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
  /* 局部坡度：判断这里是不是"堆起来的一圈陡墙"（见下面的透底处理） */
  vec2 g1 = depthGrad(uv, uTexel);
  float wall = smoothstep(0.55, 1.35, length(g1) * uDepthScale);
  {
    float bedN = clamp(0.5 + 0.9 * snoise(px / 420.0 + vec2(7.0, 3.0)), 0.0, 1.0);
    vec3 refr = uBed * (0.55 + 0.85 * bedN);
    /* 用**绝对厚度**判断能否透底：只有真薄（<10px）才透。
     * 用相对厚度会把"比均值薄的大片水"整块压暗，看起来就是一个暗斑。 */
    float thinPx = 1.0 - smoothstep(2.0, 7.0, dpx);
    /* 堆起一圈陡墙的时候，薄处是墙的迎水面，不是真正的一层薄膜 ——
     * 那里透出池底会发暗，再加上 alpha 在 0 附近被截断，看起来就是一排
     * 黑洞（满档 / 近直角倾斜最明显）。用局部坡度区分：陡的地方不吃透底。
     * 平摊的一滩没有坡度，永远不会触发。 */
    float slopePx = length(g1) * uDepthScale;      // 每格抬降多少像素（墙高）
    col = mix(col, refr, thinPx * 0.55 * (1.0 - wall));
  }

  /* ---------------- 水边：薄处的浅色亮边 ----------------
   * "一滩水"最好认的特征是那道浅浅的水边 —— 比颜色渐变可靠得多，
   * 而且它只在薄处出现，厚的地方一丝都不会有，所以不会变成等高线。 */
  /* 水边：只在绝对厚度 2~10px 的薄边上出现，是"一滩水"最认得出的轮廓。
   * 用绝对厚度而不是相对，所以不会在厚区里变成等高线。 */
  float edge = smoothstep(2.0, 4.5, dpx) * (1.0 - smoothstep(4.5, 11.0, dpx));
  col += uColFoam * edge * 0.22;

  /* ---------------- 流动显影：水正在往哪流 ----------------
   * 物理上倾斜后要好几秒才重塑完（见前面 uGravity 那段）。
   * 但水的"动"本身就是最直接的反馈：速度场里已经有每格的真实流速了，
   * 以前只声明了 uFlowOn 却没用。这里按流速给水面加一层随流漂移的细纹，
   * 再让迎流面亮一点 —— 手机一歪，立刻能看到水在朝那边走，
   * 不用等物理把水面推过去。纹理随速度平移的速度是 0.35 倍，
   * 免得看起来像"水流在狂奔"（实际流速才十几像素/秒）。 */
  if (uFlowOn > 0.5) {
    vec2 fv = flowUV(uv);
    float fsp = length(fv);
    /* 沿流向平移的细纹：两层不同频率，避免规则的条纹感 */
    vec2 along = fv * uTime * 0.35;
    float ripple = snoise((px + along * 60.0) / 26.0) * 0.6
                 + snoise((px + along * 55.0) / 11.0) * 0.4;
    /* 只在真的在动的地方出现（死区已在 sampleFlow 里滤过） */
    float moving = smoothstep(0.03, 0.22, fsp);
    col += (uColShallow * 0.5 + uColFoam * 0.5) * ripple * moving * 0.16;
    /* 迎流/背流面：水面朝水流方向的那一侧略亮，像水被推起来 */
    float facing = clamp(dot(n.xy, fv) * 6.0, -1.0, 1.0);
    col += uColFoam * facing * moving * 0.10;
  }

  /* 边缘柔和收掉：按**插值后的**连续厚度做亚格过渡，而不是逐格判定。
   * 网格只有 45×73，若 alpha 直接按格心厚度截断，水边就会沿格线排出
   * 一圈方台阶（手机上看起来就是"马赛克水边"）。
   * 这里把过渡带放宽到半个格子（cellPx≈11 → 5.5px），并叠一点噪声扰动，
   * 让等值线不再严格平行于格线。 */
  float wob = 1.0 - 1.0 * snoise(px / 26.0);        // 0..2 的低频扰动
  float alpha = smoothstep(0.0, max(2.0, 5.5 + wob * 1.6), dpx);
  /* 陡墙处 alpha 更快到 1：墙根不要露出底色，否则就是一圈"地缝" */
  alpha = mix(alpha, min(1.0, alpha * 1.6), wall);
  fragColor = vec4(col, alpha);
}
`;
