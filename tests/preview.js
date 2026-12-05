/* 用与 app.js 相同的 marching-squares 分层渲染把状态画成 PNG（预览用）：
 *   node tests/preview.js settle     → preview_settle.png
 *   node tests/preview.js tilt       → preview_tilted.png
 */
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const C = require('../fluid-core.js');
const W = 480, H = 222;
const sim = new C.FluidSim({ W, H, cell: 6, surface: 15, pour: false });
const kind = process.argv[2] || 'settle';
for (let f = 0; f < 150; f++) sim.step(1 / 60, 0, 9.81);
if (kind !== 'settle') {
  // 横着放（液体会朝低处一侧变深）
  for (let f = 0; f < 150; f++) sim.step(1 / 60, -9.6, 0.5);
  sim.poke(W * 0.25, H * 0.5, 1.6);
  for (let f = 0; f < 40; f++) sim.step(1 / 60, -9.6, 0.5);
}
const nx = sim.nx, ny = sim.ny, hx = sim.hx, hy = sim.hy, per = sim.per;
const img = new Float32Array(W * H * 3);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const d = Math.min(1, Math.hypot(x / W - 0.4, y / H - 0.3));
  const k = (y * W + x) * 3;
  img[k] = 12 + 30 * (1 - d); img[k + 1] = 20 + 40 * (1 - d); img[k + 2] = 50 + 70 * (1 - d);
}
function plot(px, py, r, g, b) {
  if (px < 0 || py < 0 || px >= W || py >= H) return;
  const k = (Math.floor(py) * W + Math.floor(px)) * 3;
  img[k] = r; img[k + 1] = g; img[k + 2] = b;
}
const levels = 14, maxD = 1.1;
const shift = Math.max(1, Math.min(hx, hy) * 0.45), thick = Math.max(4, Math.min(hx, hy) * 2.6);
function color(t) { return [30 + 210 * t, 110 + 140 * t, 250 - 10 * t]; }
const dmax = Math.max(0.03, sim.stats().depthMax);
for (let L = 0; L < levels; L++) {
  // 从最深处往外叠：L=0 是外缘（最亮），L=levels-1 是中心（最深）
  const level = dmax * (1 - (L + 0.5) / levels);
  const col = color(L / (levels - 1));
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const k = j * nx + i;
    const a = sim.H[k] / per, b = sim.H[k + 1] / per, c = sim.H[k + nx + 1] / per, d = sim.H[k + nx] / per;
    const idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
    if (!idx || idx === 15) continue;
    const x0 = i * hx, y0 = j * hy, x1 = (i + 1) * hx, y1 = (j + 1) * hy;
    const Tx = x0 + (x1 - x0) * ((level - a) / (b - a)), Ty = y0;
    const Rx = x1, Ry = y0 + (y1 - y0) * ((level - b) / (c - b));
    const Bx = x0 + (x1 - x0) * ((level - d) / (c - d)), By = y1;
    const Lx = x0, Ly = y0 + (y1 - y0) * ((level - a) / (d - a));
    const segs = [];
    switch (idx) {
      case 1: case 14: segs.push([Bx, By, Lx, Ly]); break;
      case 2: case 13: segs.push([Rx, Ry, Bx, By]); break;
      case 3: case 12: segs.push([Rx, Ry, Lx, Ly]); break;
      case 4: case 11: segs.push([Tx, Ty, Rx, Ry]); break;
      case 6: case 9: segs.push([Tx, Ty, Bx, By]); break;
      case 7: case 8: segs.push([Tx, Ty, Lx, Ly]); break;
      case 5: segs.push([Tx, Ty, Lx, Ly], [Rx, Ry, Bx, By]); break;
      case 10: segs.push([Tx, Ty, Rx, Ry], [Bx, By, Lx, Ly]); break;
    }
    for (const s of segs) {
      const ddx = 0, ddy = 0; void ddx; void ddy;
      const dx = s[2] - s[0], dy = s[3] - s[1];
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
      for (let t2 = 0; t2 <= n; t2++) {
        const px = s[0] + dx * t2 / n, py = s[1] + dy * t2 / n - L * shift;
        for (let oy = -thick / 2; oy <= thick / 2; oy += 0.5)
          for (let ox = -thick / 2; ox <= thick / 2; ox += 0.5)
            plot(px + ox, py + oy, col[0] * (0.85 + 0.15 * L / levels), col[1] * (0.85 + 0.15 * L / levels), col[2]);
      }
    }
  }
}
for (const p of sim.splashes) for (let o = -1; o <= 1; o += 0.5) { plot(p.x, p.y + o, 240, 252, 255); plot(p.x + o, p.y, 240, 252, 255); }
const raw = Buffer.alloc((W * 3 + 1) * H);
let q = 0;
for (let y = 0; y < H; y++) { raw[q++] = 0; for (let x = 0; x < W; x++) { const k = (y * W + x) * 3; raw[q++] = Math.max(0, Math.min(255, img[k])); raw[q++] = Math.max(0, Math.min(255, img[k + 1])); raw[q++] = Math.max(0, Math.min(255, img[k + 2])); } }
const idat = zlib.deflateSync(raw, { level: 9 });
function crc(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const t = Buffer.from(type); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, cr]); }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
const out = path.join(__dirname, '..', 'preview_' + (kind === 'settle' ? 'settle' : 'tilted') + '.png');
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
console.log('wrote', out, 'splashes', sim.splashes.length, 'cover', sim.stats().cover.toFixed(2), 'maxDepth', sim.stats().depthMax.toFixed(2));


