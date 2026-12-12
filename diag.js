/**
 * diag.html —— 手机现场诊断
 *
 * 只在独立页面里跑，不改动主程序。用纯净的原生 DOM/Canvas API
 * 测量"屏幕、视口、设备像素"三者的关系，把数值打印在页面上，
 * 方便直接截图。
 *
 * 测完之后需要一个读数（只需看一眼）：
 *   ① 页面上方那条红色框线是否紧贴屏幕的四个边（四边都不留缝、也不出界）
 *   ② 屏幕中间那个十字是否正好在红色框的正中间
 *   ③ "真机情况"里 CSS 宽/高 和 布局视口 是否相等
 */
(function () {
  var out = [];
  function log(k, v) { out.push(k + ': ' + v); }

  function px(v) { return (Math.round(v * 100) / 100); }

  window.addEventListener('load', function () {
    setTimeout(measure, 400);
  });
  /* 每次尺寸/视口变化都重新测一遍（工具栏收放就是一次） */
  window.addEventListener('resize', function () { setTimeout(measure, 120); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () { setTimeout(measure, 120); });
  }
  document.getElementById('again').addEventListener('click', function () { measure(); });
  document.getElementById('copy').addEventListener('click', function () {
    var t = document.getElementById('txt').textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () {
        document.getElementById('tip').textContent = '已复制，直接粘贴发给开发者';
      }, function () { document.getElementById('tip').textContent = '复制失败，请截图这一页'; });
    } else {
      document.getElementById('tip').textContent = '复制失败，请截图这一页';
    }
  });

  function measure() {
    out.length = 0;
    var vv = window.visualViewport;
    var cv = document.getElementById('c');
    var ui = document.getElementById('ui');
    var uw = document.getElementById('uw');
    var uh = document.getElementById('uh');
    var cx = document.getElementById('cross');
    var dpr = window.devicePixelRatio || 1;

    log('UA', navigator.userAgent);
    log('屏幕.screen', window.screen.width + 'x' + window.screen.height +
      ' (avail ' + screen.availWidth + 'x' + screen.availHeight + ')');
    log('屏幕方向', (screen.orientation ? screen.orientation.type + ' ' + screen.orientation.angle + '°' : '?'));
    log('设备像素比', dpr + (window.devicePixelRatio !== dpr ? '' : ''));
    log('布局视口 innerWidth/innerHeight', window.innerWidth + 'x' + window.innerHeight);
    log('documentElement.client', document.documentElement.clientWidth + 'x' + document.documentElement.clientHeight);
    log('body.client', document.body.clientWidth + 'x' + document.body.clientHeight);
    log('视觉视口 visualViewport', vv ? [px(vv.width), px(vv.height), 'scale=' + vv.scale,
      'offset=' + vv.offsetLeft + ',' + vv.offsetTop, 'page=' + vv.pageLeft + ',' + vv.pageTop].join(' ') : '无');
    log('滚动', 'scroll=' + window.scrollX + ',' + window.scrollY);

    /* 主程序不在这个页面上：这三行只作参考，缺了也照常测 */
    var rc = null;
    if (cv) rc = cv.getBoundingClientRect();
    log('主画布 #c rect', rc ? [px(rc.left), px(rc.top), px(rc.width), px(rc.height)].join(',') : '（本页没有主程序，略）');
    log('主画布 #c style', cv ? cv.style.width + ' / ' + cv.style.height + ' / left ' + cv.style.left + ' / top ' + cv.style.top : '-');
    var rui = ui ? ui.getBoundingClientRect() : null;
    log('底栏 #ui rect', rui ? [px(rui.left), px(rui.top), px(rui.width), px(rui.height)].join(',') : '-');

    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    uw.textContent = '宽 ' + px(vw) + ' / 高 ' + px(vh) + ' / dpr ' + dpr;
    uh.textContent = 'visualViewport ' + (vv ? 'scale=' + px(vv.scale) : '无');
    document.getElementById('wx').textContent = '布局视口 ' + window.innerWidth + 'x' + window.innerHeight;
    document.getElementById('wh').textContent = '屏幕 ' + window.screen.width + 'x' + window.screen.height;

    cx.style.left = (vw / 2 - 20) + 'px';
    cx.style.top = (vh / 2 - 20) + 'px';

    log('——', '');
    log('真机情况', '红色框 = visualViewport 大小；十字 = 它的正中心');
    log('① 红框四边是否贴屏幕边', '（人工看）');
    log('② 十字是否在红框正中', '（人工看）');
    log('Δ 布局视口-视觉视口 宽/高', (window.innerWidth - vw).toFixed(1) + ' / ' + (window.innerHeight - vh).toFixed(1));
    log('建议上报这一整段', '截图或点"复制"');

    document.getElementById('txt').textContent = out.join('\n');

    /* 红框画成 visualViewport 在原页面里的位置（多半是 0,0 + 宽高） */
    var fr = document.getElementById('frame');
    fr.style.left = (vv ? vv.offsetLeft || 0 : 0) + 'px';
    fr.style.top = (vv ? vv.offsetTop || 0 : 0) + 'px';
    fr.style.width = vw + 'px';
    fr.style.height = vh + 'px';
  }
})();
