/* 每帧统计（调试用不加载，留档） */
'use strict';
const C = require('../fluid-core.js');
const W = 844, H = 390;
const s = new C.FluidSim({ W, H, cell: 8, surface: 33, pour: false });
const v = () => s.stats();
const log = (t) => { const st = v(); console.log(t.padEnd(10), 'cover', st.cover.toFixed(2), 'maxD', st.depthMax.toFixed(1), 'cX', s.centroidX().toFixed(3), 'cY', s.centroidY().toFixed(3), 'splash', st.splashes, 'volR', (st.vol / s.V0).toFixed(4)); };
for (let f = 0; f < 180; f++) s.step(1 / 60, 0, 0, -9.81);
log('flat');
for (let f = 0; f < 180; f++) s.step(1 / 60, -9.6, 0.5);
log('tilt x-');
for (let f = 0; f < 60; f++) s.step(1 / 60, -9.6, 0.5);
log('tilt x- +1s');
