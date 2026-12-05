/* 物理核：倾斜方向 / 守恒 / 水位 */
'use strict';
const C = require('../fluid-core.js');
const W = 844, H = 390, CELL = 8;
function mk(o) { return new C.FluidSim(Object.assign({ W, H, cell: CELL, surface: 24, pour: false }, o || {})); }
function halfR(s) {
  let L = 0, R = 0;
  for (let j = 0; j < s.ny; j++) for (let i = 0; i < s.nx; i++) {
    const h = s.H[j * s.nx + i];
    if (i < s.nx / 2) L += h; else R += h;
  }
  return R / (L + R);
}
function topShare(s) {
  let T = 0, B = 0;
  for (let j = 0; j < s.ny; j++) for (let i = 0; i < s.nx; i++) {
    const h = s.H[j * s.nx + i];
    if (j < s.ny / 2) T += h; else B += h;
  }
  return T / (T + B);
}
const t0 = Date.now();
for (const [tag, gx, gy, gz] of [['flat', 0, 0, -9.81], ['gx+', 9.66, 1.7], ['gx-', -9.66, 1.7], ['gy+', 0.3, 9.8], ['gy-', 0.3, -9.8]]) {
  const s = mk();
  for (let i = 0; i < 240; i++) s.step(1 / 60, gx, gy, gz);
  const st = s.stats();
  console.log(tag.padEnd(5), 'cX=' + s.centroidX().toFixed(3), 'cY=' + s.centroidY().toFixed(3),
    'right=' + halfR(s).toFixed(3), 'top=' + topShare(s).toFixed(3),
    'cover=' + st.cover.toFixed(2), 'maxD=' + st.depthMax.toFixed(1), 'volR=' + (st.vol / s.V0).toFixed(4), 'splash=' + st.splashes);
}
console.log('time', Date.now() - t0, 'ms');
