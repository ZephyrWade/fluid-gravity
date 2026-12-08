/* 物理核单元测试：node tests/sim.test.js
 *
 * 坐标与符号约定（屏幕坐标，y 向下）：
 *   gx > 0 → 重力指向 +x（屏幕右侧低）→ 水往右流；
 *   gy > 0 → 重力指向 +y（屏幕下方低）→ 水往下流；
 *   gz < 0 → 手机正面朝下平放（屏幕下 = 地面，流体会离开中心）；
 *   gz > 0 → 正面朝上（“屏幕上的下”不是物理低处，流体静止居中）。
 */
'use strict';
const C = require('../fluid-core.js');

let failed = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓ ' + msg);
  else { failed++; console.log('  ✗ ' + msg + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
const W = 844, H = 390, CELL = 8;
const mk = (o = {}) => new C.FluidSim(Object.assign({ W, H, cell: CELL, surface: 24, pour: false }, o));
const run = (s, n, gx, gy, gz) => { for (let i = 0; i < n; i++) s.step(1 / 60, gx, gy, gz); return s; };
const settle = (s) => run(s, 90, 0, 0, -9.81);       // 正面朝下平放 = 静止姿态
const vol = (s) => s.stats().vol;
const depthAt = (s, j, i) => s.H[j * s.nx + i] / s.per;
const rowMaxCol = (s, j) => { let mi = 0, mx = 0; for (let i = 0; i < s.nx; i++) { const d = depthAt(s, j, i); if (d > mx) { mx = d; mi = i; } } return mi; };
const colMaxRow = (s, i) => { let mi = 0, mx = 0; for (let j = 0; j < s.ny; j++) { const d = depthAt(s, j, i); if (d > mx) { mx = d; mi = j; } } return mi; };
const centroidX = (s) => s.centroidX();
const centroidY = (s) => s.centroidY();

console.log('[1] 构造 / 初始场面');
{
  const s = mk();
  ok(s.stats().nx === Math.round(W / CELL) && s.stats().ny === Math.round(H / CELL), '网格尺寸', { nx: s.nx, ny: s.ny });
  ok(Math.abs(vol(s) - s.V0) < s.V0 * 1e-3, '初始水量 = 设计水量');
  ok(s.stats().cover > 0.1 && s.stats().cover < 1.001, '初始是一滩水', { cover: s.stats().cover.toFixed(2) });
  ok(Math.abs(centroidX(s) - 0.5) < 0.02 && Math.abs(centroidY(s) - 0.5) < 0.02, '初始重心在正中',
    { x: centroidX(s).toFixed(3), y: centroidY(s).toFixed(3) });
  ok(s.splashes.length === 0, '初始没有飞溅');
}

console.log('[2] 静置（正面朝下平放）：水量、液面、重心都稳定');
{
  const s = settle(mk());
  const v0 = vol(s);
  const cx = centroidX(s), cy = centroidY(s);
  run(s, 300, 0, 0, -9.81);
  ok(Math.abs(vol(s) / v0 - 1) < 0.01, '静置 5 秒水量守恒（±1%）', { ratio: (vol(s) / v0).toFixed(4) });
  ok(Math.abs(centroidX(s) - cx) < 0.03 && Math.abs(centroidY(s) - cy) < 0.03,
    '静置 5 秒重心几乎不动', { cx: centroidX(s).toFixed(3), cy: centroidY(s).toFixed(3) });
  const c = s.nx >> 1;
  ok(centroidX(s) > 0.35 && centroidX(s) < 0.65 && centroidY(s) > 0.35 && centroidY(s) < 0.65,
    '静置时水仍聚在屏幕中间', { cx: centroidX(s).toFixed(3), cy: centroidY(s).toFixed(3) });
  void c; void rowMaxCol;

  const up = mk();
  /* 正面朝上：屏幕内重力几乎为零，重力全在法向（gz）。
   * 以前这里喂的是 gy=9.81 —— 那是"竖着举"的姿态，屏幕内重力满格，
   * 本来就该往屏幕下方流，拿它测"摊平"等于自己在造 bug。 */
  run(up, 300, 0.4, 0.5, 9.8);
  /* 物理事实：屏幕朝上时水只是被压在玻璃上摊成一滩，不会“往屏幕下方淌”。
   * 旧实现把屏幕内的 gy 当成真实低处，结果水永久堆在底部一条（弦域 70px），
   * 这正是手机上看到的“堆在一侧 + 横向条纹”。这里断言它必须摊平。 */
  const uMax = up.stats().depthMax, uMean = up.stats().vol / (up.nx * up.ny * up.per);
  ok(Math.abs(centroidY(up) - 0.5) < 0.06 && Math.abs(centroidX(up) - 0.5) < 0.06,
    '正面朝上：水摊平居中（不会堆到屏幕一侧）', { cx: centroidX(up).toFixed(3), cy: centroidY(up).toFixed(3) });
  /* 注意：这里不能拿"全场平均"当基准 —— 一滩水只占屏幕一半左右，
   * 坑底本来就深（池底盆地），全场均值会把坑底那部分算得很"深"，
   * 正常的一滩也过不了。基准应该是"湿区平均厚度"：
   * 一滩水平的水，最深处最多也就湿区平均的 2 倍左右。 */
  let wsum = 0, wcnt = 0;
  for (let k = 0; k < up.H.length; k++) {
    const d = up.H[k] / up.per;
    if (d > 1.0) { wsum += d; wcnt++; }
  }
  const wMean = wcnt ? wsum / wcnt : uMean;
  ok(uMax < Math.max(26, wMean * 1.7),
    '正面朝上：没有单侧堆积（最深处不超过湿区均厚 1.7 倍）', { max: uMax.toFixed(1), wMean: wMean.toFixed(1) });
}

console.log('[3] 倾斜 → 水往低位流（四个方向）');
{
  const R = settle(mk()); run(R, 240, 9.66, 0);
  ok(centroidX(R) > 0.55, 'gx > 0 → 水堆到右边', { cx: centroidX(R).toFixed(3) });
  ok(Math.abs(vol(R) / R.V0 - 1) < 0.05, '倾斜中水量守恒（±5%）', { ratio: (vol(R) / R.V0).toFixed(4) });
  ok(R.stats().splashes > 0 || R.stats().depthMax > 1e-4, '前沿有堆积', { maxD: R.stats().depthMax.toFixed(1) });

  const L = settle(mk()); run(L, 240, -9.66, 0);
  ok(centroidX(L) < 0.45 && centroidX(L) < centroidX(R), 'gx < 0 → 水堆到左边', { a: centroidX(L).toFixed(3), b: centroidX(R).toFixed(3) });

  const D = settle(mk()); run(D, 240, 0, 9.66);
  ok(centroidY(D) > 0.55, 'gy > 0 → 水往下堆', { cy: centroidY(D).toFixed(3) });

  const U = settle(mk()); run(U, 240, 0, -9.66);
  ok(centroidY(U) < 0.45 && centroidY(U) < centroidY(D), 'gy < 0 → 水往上堆', { a: centroidY(U).toFixed(3), b: centroidY(D).toFixed(3) });
}

console.log('[4] 撞到屏幕边缘：堆高并飞溅');
{
  const s = settle(mk());
  run(s, 90, 9.8, 0);                                 // 1.5 秒猛推到右墙
  let got = false;
  for (let f = 0; f < 90 && !got; f++) { run(s, 1, 9.8, 0); if (s.splashes.length > 0) got = true; }
  ok(got, '持续朝一侧倾斜 → 边缘溅出粒子', { n: s.splashes.length });
  const edge = depthAt(s, s.ny >> 1, s.nx - 1);
  ok(edge > 1e-3, '墙根有积水', { edge: edge.toFixed(2) });
  ok(Math.abs(vol(s) / s.V0 - 1) < 0.05, '飞溅后水量仍在 ±5%', { ratio: (vol(s) / s.V0).toFixed(4) });
  run(s, 600, 0, 0, -9.81);
  ok(s.splashes.length === 0, '平放后粒子最终消失');
}

console.log('[5] 旋转 / 甩动稳定、不漏水');
{
  const s = settle(mk());
  for (const [gx, gy] of [[9.5, 2], [6, 7.6], [0, -9.5], [-9.5, -2], [-4, 8.9], [3, 9.3]]) run(s, 120, gx, gy);
  ok(Math.abs(vol(s) / s.V0 - 1) < 0.05, '旋转 6 个姿态后水量 ±5%', { ratio: (vol(s) / s.V0).toFixed(4) });
  ok(isFinite(s.stats().depthMax) && s.stats().depthMax < 400, '没有数值爆炸', { max: s.stats().depthMax.toFixed(1) });

  const s2 = settle(mk());
  for (let i = 0; i < 600; i++) s2.step(1 / 60, Math.sin(i * 0.37) * 15, Math.cos(i * 0.23) * 15);
  ok(isFinite(vol(s2)) && vol(s2) > 0, '剧烈甩动 10 秒不出 NaN');
  ok(Math.abs(vol(s2) / s2.V0 - 1) < 0.1, '剧烈甩动 10 秒水量 ±10%', { ratio: (vol(s2) / s2.V0).toFixed(4) });
}

console.log('[6] 稠液比水慢');
{
  const w = settle(mk()); w.setMaterial(0);
  const j = settle(mk()); j.setMaterial(3);
  run(w, 60, 9.66, 0); run(j, 60, 9.66, 0);
  const dw = centroidX(w) - 0.5, dj = centroidX(j) - 0.5;
  ok(dw > dj, '同样倾斜 1 秒，水比果冻挪得远', { water: dw.toFixed(3), jelly: dj.toFixed(3) });
}

console.log('[7] 交互：点按 / 双击 / 重置');
{
  const s = settle(mk());
  s.poke(W / 2, H / 2, 1.4);
  run(s, 60, 0, 0, -9.81);
  ok(isFinite(vol(s)) && Math.abs(vol(s) / s.V0 - 1) < 0.3, 'poke 后水量基本稳定');
  s.blast(W / 2, H / 2, 1.5);
  ok(s.splashes.length > 8, 'blast 溅出粒子', { n: s.splashes.length });
  run(s, 300, 0, 0, -9.81);
  ok(s.splashes.length === 0, '粒子最终消失');
  s.reset(2, false);
  ok(Math.abs(vol(s) - s.V0) < s.V0 * 0.05, '重置后回到初始水量', { after: Math.round(vol(s)) });
  s.reset(1, false);
  ok(s.stats().cover > 0.9, '重置为“铺满”模式', { cover: s.stats().cover.toFixed(2) });
}

console.log('[8] 性能');
{
  const s = settle(mk());
  const t0 = process.hrtime.bigint();
  run(s, 600, 6.9, 6.9);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 600;
  console.log('    平均 ' + ms.toFixed(3) + ' ms/步（844×390，8px 网格）');
  ok(ms < 8, '单步物理 < 8ms', { ms: ms.toFixed(3) });
}

console.log(failed ? `\n失败 ${failed} 项` : '\n全部通过');
process.exit(failed ? 1 : 0);
