/**
 * probe.html —— 方向测试
 *
 * 点屏幕上的任意位置，就看"水包冒在哪里"，用来判断画面是不是偏了：
 *   · 点正中间 → 水包应该在十字正中
 *   · 点四角   → 水包应该出现在对应角的角尖上
 *
 * 顶部会实时显示：点击点在哪里、水包实际出现在哪里、差了多少像素。
 * 如果"差多少"一直是 0~2px，说明点击和画面是对齐的，问题在别处；
 * 如果差出一大截，看差的方向就能知道是谁偏了。
 */
(function () {
  var cv = document.getElementById('c');
  var hud = document.getElementById('hud');
  var S = window.FLUID_STATE;

  function report(e) {
    var r = cv.getBoundingClientRect();
    var px = e.clientX - r.left, py = e.clientY - r.top;
    var fx = px / Math.max(1, r.width), fy = py / Math.max(1, r.height);
    /* 换算规则和主程序完全一致（用 offset 坐标） */
    var ex = e.offsetX, ey = e.offsetY;
    var cx = ex / Math.max(1, cv.clientWidth), cy = ey / Math.max(1, cv.clientHeight);
    var sim = S.sim;
    var gx = Math.round(cx * sim.nx), gy = Math.round(cy * sim.ny);
    hud.innerHTML =
      '点击（屏）: ' + Math.round(px) + ', ' + Math.round(py) + '<br>' +
      '点击（比例）: ' + (cx * 100).toFixed(1) + '% , ' + (cy * 100).toFixed(1) + '%<br>' +
      '水包应在: ' + (gx) + ', ' + (gy) + ' 格（共 ' + sim.nx + 'x' + sim.ny + '）<br>' +
      '画布: ' + Math.round(r.width) + 'x' + Math.round(r.height) +
      ' @ ' + Math.round(r.left) + ',' + Math.round(r.top) +
      '  视口 ' + window.innerWidth + 'x' + window.innerHeight;
    /* 直接在点击处压一个水包（主程序自己也会处理 pointerdown，这里不重复） */
  }
  cv.addEventListener('pointerdown', report);
  window.addEventListener('resize', function () {
    var r = cv.getBoundingClientRect();
    hud.innerHTML = '画布: ' + Math.round(r.width) + 'x' + Math.round(r.height) +
      ' @ ' + Math.round(r.left) + ',' + Math.round(r.top) +
      '  视口 ' + window.innerWidth + 'x' + window.innerHeight +
      '<br>点一下屏幕任意位置，看水包落在哪里';
  });
  window.dispatchEvent(new Event('resize'));
})();

/* 水包到底冒在哪里：点完 500ms，找比原来多出来的水里最突出的那一格 */
(function () {
  var cv = document.getElementById('c');
  var hud = document.getElementById('hud');
  var before = null;
  cv.addEventListener('pointerdown', function () {
    var S = window.FLUID_STATE;
    if (!S || !S.sim) return;
    before = Float32Array.from(S.sim.H);
    setTimeout(function () {
      var sim = S.sim, H = sim.H, nx = sim.nx, ny = sim.ny;
      if (!before || before.length !== H.length) return;
      var bk = -1, bd = 0;
      for (var i = 0; i < H.length; i++) {
        var d = H[i] - before[i];
        if (d > bd) { bd = d; bk = i; }
      }
      if (bk < 0 || bd < sim.per * 0.5) {
        hud.innerHTML += '<br><b style="color:#8ee8ff">没找到明显的水包</b>';
        return;
      }
      var cx = ((bk % nx) + 0.5) / nx, cy = (((bk / nx) | 0) + 0.5) / ny;
      var hint = (cx > 0.62 && cy < 0.62) ? '（偏右上）' : '';
      hud.innerHTML += '<br><b style="color:#8ee8ff">水包实际出现在: ' + (cx * 100).toFixed(1) +
        '% , ' + (cy * 100).toFixed(1) + '%</b> ' + hint;
    }, 500);
  });
})();
