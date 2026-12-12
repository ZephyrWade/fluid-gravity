/**
 * snap.html —— 现场快照（不截图、不依赖任何 API，只画出"事实"）
 *
 * 打开就做三件事：
 *   1. 用页面最外层画满屏幕，并在**屏幕四角和正中**画标记；
 *   2. 中间跑一个和主页面一模一样的空画布，铺满"布局视口"，右下角标出它
 *      的 rect —— 这个框和四角标记差多少，就是画布偏了多少；
 *   3. 把此刻所有视口读数列在框里。
 * 你只需要把这一页**截图**发给开发者。
 */
(function () {
  function px(v) { return (Math.round(v * 100) / 100); }
  function start() {
    var cbox = document.getElementById('cbox');
    var info = document.getElementById('info');
    var vv = window.visualViewport, dpr = window.devicePixelRatio || 1;
    var c = document.getElementById('probe');
    /* 绿色框 = 被测画布实际渲染的位置；黄色角标 = 屏幕四角 */
    c.style.width = window.innerWidth + 'px';
    c.style.height = window.innerHeight + 'px';
    var r = c.getBoundingClientRect();
    cbox.style.left = r.left + 'px';
    cbox.style.top = r.top + 'px';
    cbox.style.width = r.width + 'px';
    cbox.style.height = r.height + 'px';
    var lines = [
      '屏幕 ' + screen.width + 'x' + screen.height + '  dpr ' + dpr,
      '布局视口 ' + window.innerWidth + 'x' + window.innerHeight,
      '视觉视口 ' + (vv ? [px(vv.width) + 'x' + px(vv.height), 'scale=' + px(vv.scale),
        'offset=' + vv.offsetLeft + ',' + vv.offsetTop].join(' ') : '无'),
      '画布 CSS ' + c.style.width + ' x ' + c.style.height,
      '画布 rect ' + [px(r.left), px(r.top), px(r.width), px(r.height)].join(','),
      '方向 ' + (screen.orientation ? screen.orientation.type : '?'),
      'UA ' + navigator.userAgent.slice(0, 70)
    ];
    info.textContent = lines.join('\n');
    document.getElementById('rect').textContent =
      'rect ' + [px(r.left), px(r.top), px(r.width), px(r.height)].join(',');
  }
  window.addEventListener('load', function () { setTimeout(start, 300); });
  window.addEventListener('resize', function () { setTimeout(start, 150); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { setTimeout(start, 150); });
})();
