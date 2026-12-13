/* =============================================================
 *  collapse.js — 倾斜流体 · 重力场坍塌（内置玩法）
 *
 *  现象来源：用户发现"倒满 / 重倒之后，液体几秒内慢慢漏光"。
 *  那本来是个 bug（体积回拉每帧抽水），但也挺酷。
 *  这里把它做成一个真正由物理驱动、稳定可复现的玩法：
 *
 *      「重力场坍塌」—— 水面被拉成漏斗，整池水塌进中心然后全部喷掉
 *
 *  触发条件（缺一不可，避免正常玩的时候自己炸）：
 *    ① 水面上有真正的漏斗：湿区最大深度 ≥ 2.2 倍湿区平均深度
 *    ② 池子够满：湿格占屏幕 ≥ 55%（"满"档 1.7 / 2.0 时才满足）
 *    ③ 水面不是平的：屏幕倾角够大，或者最近被猛甩过
 *        （静止平放的一滩永远满足不了这一条）
 *
 *  触发之后：
 *    · 水面坡度驱动放大 2.6 倍，整池水往漏斗里塌（真的会看见它塌下去）
 *    · 水面低点变成一个"泄流口"，水一帧帧流掉（体积真的在减少）
 *    · 同时从泄流口、从四周墙喷出大量水珠（这些水珠会蒸发消失）
 *    · 最多 4 秒，最少把水排到原来的 22% 为止
 *  冷却 6 秒内不会再触发；冷却结束后只要再满足条件就会再来一次。
 *
 *  关闭方式：默认关闭（见下方 ON 的说明）；地址栏 ?collapse=1 打开。
 * ============================================================= */
(function (root) {
  'use strict';
  var FC = root.FluidCore;
  if (!FC || FC.__collapseLoaded) return;
  FC.__collapseLoaded = true;

  var proto = FC.FluidSim.prototype;
  var origFlow = proto._flow;
  var origStep = proto.step;

  var ON = true;
  try {
    if (typeof location !== 'undefined' && /[?&]collapse=0/.test(location.search)) ON = false;
  } catch (e) { }
  /* 「重力场坍塌」是一个独立玩法，但它的触发条件在真机上太容易满足：
   * 竖着拿手机（最常见）本身就是"大倾斜"，水面一有点起伏
   * （maxDepth/mean > 2.2）、湿区一过 55%，它就把整池水塌掉喷光。
   * 用户看到的"水在某一侧缩成一条 / 几秒后水没了"，很大一部分就是它。
   * 现在默认关掉，想要就 ?collapse=1。 */
  try {
    if (typeof location !== 'undefined' && /[?&]collapse=1/.test(location.search)) ON = true;
    else if (typeof location !== 'undefined') ON = false;
  } catch (e) { }

  /* —— ① 让水面坡度驱动能放大（坍塌时水塌得更凶） —— */
  proto._flow = function (dt) {
    var tau = ON ? (this._clTorque || 0) : 0;
    if (tau <= 0) return origFlow.call(this, dt);
    /* 坍塌扭矩：把水面坡度驱动放大到最多 2.6 倍。
     * 直接乘在 spread 上 —— 它就是抹平项的强度系数（默认 1）。 */
    var base = this.spread == null ? 1 : this.spread;
    this.spread = base * (1 + 1.6 * tau);
    var r;
    try { r = origFlow.call(this, dt); } finally { this.spread = base; }
    return r;
  };

  /* —— ② 每步之后推进坍塌状态机 —— */
  proto.step = function (dt, gx, gy, gz) {
    var r = origStep.call(this, dt, gx, gy, gz);
    if (!ON) return r;
    this._collapseTick(dt, gx, gy, gz);
    return r;
  };

  proto._collapseTick = function (dt, gx, gy, gz) {
    var H = this.H, per = this.per, n = H.length, nx = this.nx, ny = this.ny, i, k;
    if (!this._clCool) this._clCool = 0;

    /* 湿区统计 + 最深点 */
    var sum = 0, cnt = 0, mx = 0, mk = -1, vol = 0;
    var hot = false;
    for (i = 0; i < n; i++) {
      var d = H[i] / per;
      vol += H[i];
      if (d <= 1.0) continue;
      sum += d; cnt++;
      if (d > mx) { mx = d; mk = i; }
    }
    var filled = cnt / n;
    var mean = cnt ? sum / cnt : 0;

    /* 猛甩检测：重力方向在 0.5 秒内转过很大的角度，或加速度突变 */
    var gx0 = this.gx, gy0 = this.gy;
    var tilt = clamp01(Math.sqrt(gx0 * gx0 + gy0 * gy0) / 6.0);
    var shake = this._clShake || 0;
    if (this._clGpx != null) {
      var dg = Math.sqrt((gx0 - this._clGpx) * (gx0 - this._clGpx) + (gy0 - this._clGpy) * (gy0 - this._clGpy));
      shake = Math.max(shake * Math.exp(-dt * 1.6), Math.min(1, dg / 8));
    }
    this._clGpx = gx0; this._clGpy = gy0; this._clShake = shake;

    var funnel = mean > 1 ? mx / mean : 0;

    /* —— 状态机 —— */
    if (this._clT > 0) {
      /* 坍塌中 */
      this._clT -= dt;
      var prog = 1 - this._clT / this._clDur;          // 0 → 1
      this._clTorque = Math.min(1, prog * 4);          // 前 25% 时间把扭矩拉满
      /* 水面塌陷：把水往最深处收（体积守恒，只是搬家） */
      var pull = 1.9 * dt;
      if (mk >= 0 && cnt > 8) {
        var cx = (mk % nx) + 0.5, cy = ((mk / nx) | 0) + 0.5;
        for (var j2 = 1; j2 < ny - 1; j2++) {
          for (var i2 = 1; i2 < nx - 1; i2++) {
            var k2 = j2 * nx + i2;
            var d2 = H[k2] / per;
            if (d2 <= 0.2) continue;
            var dx = (i2 + 0.5) - cx, dy = (j2 + 0.5) - cy;
            var rr = Math.sqrt(dx * dx + dy * dy) + 0.35;
            if (rr < 0.6) continue;
            var step = Math.min(H[k2] * pull / rr, H[k2] * 0.25);
            /* 朝漏斗中心挪一格（体积守恒） */
            var ti = Math.round(i2 + dx / rr), tj = Math.round(j2 + dy / rr);
            ti = ti < 1 ? 1 : (ti > nx - 2 ? nx - 2 : ti);
            tj = tj < 1 ? 1 : (tj > ny - 2 ? ny - 2 : tj);
            H[k2] -= step;
            H[tj * nx + ti] += step;
          }
        }
      }
      /* 喷 + 排水
       * 判据对着"触发那一刻的水量"算（_clVol0），不要对着 V0：
       * V0 是稳定器的基准，排水时它必须同步缩小，否则下一帧就被补回来；
       * 拿它当阈值就成了自己和自己的比较，永远排不掉。 */
      var keepRatio = 0.20;
      var left = this._clVol0 > 0 ? vol / this._clVol0 : 0;
      if (left > keepRatio) {
        /* 前期排得快（视觉上是"一下子塌掉了"），后期放缓 */
        var drip = (0.9 - 0.55 * prog) * dt;
        var kf2 = Math.max(0, 1 - drip);
        for (i = 0; i < n; i++) H[i] *= kf2;
        this.V0 *= kf2;
      }
      if (this._clSpl < 2400) {
        var emit = Math.round((10 + 26 * prog) * (left > keepRatio ? 1 : 0.35));
        for (var c = 0; c < emit; c++) {
          var a = Math.random() * Math.PI * 2;
          var sp = 140 + Math.random() * 420;
          var sx, sy;
          if (mk >= 0 && Math.random() < 0.5) {
            /* 从漏斗中心向上喷 */
            sx = ((mk % nx) + 0.5) * this.hx;
            sy = (((mk / nx) | 0) + 0.5) * this.hy;
            this.splashes.push(new FC.Splash(sx, sy,
              Math.cos(a) * sp * 0.7, Math.sin(a) * sp * 0.7, 1.2 + Math.random() * 2.4, 0.55 + Math.random() * 0.9));
          } else {
            /* 从四周墙上溅出来（水是被甩出去的） */
            var side = (Math.random() * 4) | 0;
            var u = Math.random();
            sx = side === 0 ? 2 : side === 1 ? this.W - 2 : u * this.W;
            sy = side === 2 ? 2 : side === 3 ? this.Hh - 2 : u * this.Hh;
            this.splashes.push(new FC.Splash(sx, sy,
              (side === 0 ? -1 : side === 1 ? 1 : 0.35 * (u - 0.5)) * sp,
              (side === 2 ? -1 : side === 3 ? 1 : 0.35 * (u - 0.5)) * sp,
              1.0 + Math.random() * 2.2, 0.5 + Math.random() * 0.8));
          }
          this._clSpl++;
        }
      }
      /* 结束条件：时间到 / 水排到 20% / 漏斗已经抚平，三者取一 */
      if (this._clT <= 0 || left <= keepRatio * 0.9 || (prog > 0.6 && funnel < 1.9)) {
        this._clT = 0; this._clTorque = 0;
        this._clCool = 6.0;
        this._clDone = (this._clDone || 0) + 1;
        this._clSpl = 0;
      }
      return;
    }

    /* 冷却 */
    if (this._clCool > 0) { this._clCool -= dt; this._clTorque = 0; return; }

    /* —— 触发判定 —— */
    /* 漏斗 + 够满 + 不平（倾斜或刚被甩过） */
    var notFlat = tilt > 0.55 || shake > 0.35;
    if (funnel > 2.2 && filled > 0.55 && notFlat) {
      this._clT = this._clDur = 3.6;
      this._clTorque = 0.3;
      this._clSpl = 0;
      this._clVol0 = vol;
      this.collapseBase = vol;
      if (this.onCollapse) { try { this.onCollapse(); } catch (e) { } }
    }
  };

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  proto.setCollapse = function (v) { ON = v !== false; return this; };
  proto.collapseInfo = function () {
    var H = this.H, per = this.per, sum = 0, cnt = 0, mx = 0, vol = 0;
    for (var i = 0; i < H.length; i++) {
      vol += H[i];
      var d = H[i] / per;
      if (d <= 1.0) continue;
      sum += d; cnt++;
      if (d > mx) mx = d;
    }
    var mean = cnt ? sum / cnt : 0;
    return {
      funnel: mean > 1 ? mx / mean : 0,
      filled: cnt / H.length,
      /* 相对"这一轮开始时的水量"：排水时 V0 同步缩小，拿它当分母恒等于 1 */
      volRatio: this._clVol0 > 0 ? vol / this._clVol0 : 1,
      active: this._clT > 0,
      cool: this._clCool || 0,
      done: this._clDone || 0
    };
  };

  FC.COLLAPSE_READY = true;
})(typeof window !== 'undefined' ? window : globalThis);
