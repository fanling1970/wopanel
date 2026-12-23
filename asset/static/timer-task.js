/**
 * my-panel 定时任务快捷创建入口
 * 在"计划任务"列表页的"添加计划任务"按钮前注入"添加定时任务"按钮，
 * 以简化表单（目标 + 操作 + 频率）创建 dpanel 计划任务，后端逻辑完全复用。
 *
 * 弹窗样式跟随系统设置（localStorage dpanel-theme-config → dialog.*）：
 *   maskCloseMode / maskStyle / drawerPlacement / keyboard / mode / size
 */
(function () {
  'use strict';

  var BTN_ID = 'mp-timer-task-btn';
  var MODAL_ID = 'mp-timer-task-modal';
  var API_BASE = '/dpanel/api';

  function getToken() {
    var t = localStorage.getItem('dpanel-token') || '';
    if (t.charAt(0) === '"') {
      try { t = JSON.parse(t); } catch (e) { /* keep raw */ }
    }
    return t;
  }

  // 一次性读取"系统设置-基础主题风格"中与弹窗相关的 dialog 配置
  // 与官方 dpanel dp-dialog wrapper 同源（localStorage dpanel-theme-config → dialog.*）
  // 注意：mode 字段官方值是 modal/drawer/auto，不是 dialog！
  function getThemeConfig() {
    var cfg = null;
    try {
      var raw = localStorage.getItem('dpanel-theme-config');
      if (raw) cfg = JSON.parse(raw);
    } catch (e) { /* ignore */ }
    var dlg = cfg && cfg.dialog || {};
    var sizeMap = { sm: 420, md: 560, lg: 720 };
    var sizePx = sizeMap[dlg.size] || 560;
    return {
      maskCloseMode: (dlg.maskCloseMode === 'doubleClick' || dlg.maskCloseMode === 'none') ? dlg.maskCloseMode : 'click',
      maskStyle: (dlg.maskStyle === 'glass' || dlg.maskStyle === 'none') ? dlg.maskStyle : 'default',
      drawerPlacement: (dlg.drawerPlacement === 'left' || dlg.drawerPlacement === 'top' || dlg.drawerPlacement === 'bottom') ? dlg.drawerPlacement : 'right',
      keyboard: dlg.keyboard !== false,
      mode: (dlg.mode === 'modal') ? 'dialog' : 'drawer',
      sizePx: sizePx
    };
  }

  function apiPost(path, data, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', (window.BASE_URL || '') + API_BASE + path, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    var token = getToken();
    if (token) xhr.setRequestHeader('X-DPanel-Authorization', 'Bearer ' + token);
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var body = null;
      try { body = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        cb(null, body);
      } else {
        var msg = (body && (body.message || body.error)) || ('请求失败 HTTP ' + xhr.status);
        if (typeof msg !== 'string') msg = JSON.stringify(msg);
        cb(new Error(msg));
      }
    };
    xhr.send(JSON.stringify(data || {}));
  }

  /* ---------- 自定义主题（跟随"系统设置-自定义主题风格"） ---------- */

  // 自定义主题保存在服务端 setting 表，这里走官方同一读取路径
  // /common/setting/get-setting，取 themeUserConfig.token（antd seed token），
  // 映射到抽屉需要的颜色/圆角/线框化；读取失败时用 dpanel 默认值
  var DEFAULT_THEME = {
    primary: '#1677ff',
    bgContainer: '#ffffff',
    bgElevated: '#ffffff',
    border: '#d9d9d9',
    textBase: '#000000',
    radius: 6,
    wireframe: false
  };
  var THEME = DEFAULT_THEME;

  function parseColor(color) {
    var c = String(color || '').trim();
    var m = /^#([0-9a-fA-F]{3,8})$/.exec(c);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var a = 1;
      if (h.length === 8) {
        a = parseInt(h.slice(6, 8), 16) / 255;
        h = h.slice(0, 6);
      }
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: a };
    }
    var m2 = /^rgba?\(([^)]+)\)$/.exec(c);
    if (m2) {
      var p = m2[1].split(',').map(function (x) { return parseFloat(x); });
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    }
    return null;
  }

  // antd 由 colorTextBase 派生出 colorText/Secondary/Tertiary（固定透明度），
  // 这里同样处理，避免用户把基础文本设为全透明时文字直接消失
  function tint(color, alpha) {
    var p = parseColor(color);
    if (!p) return alpha === undefined ? color : 'rgba(0,0,0,' + alpha + ')';
    if (alpha === undefined) return 'rgba(' + p.r + ',' + p.g + ',' + p.b + ',' + p.a + ')';
    return 'rgba(' + p.r + ',' + p.g + ',' + p.b + ',' + alpha + ')';
  }

  function isHex(color) {
    return typeof color === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color);
  }

  // 主题面板里未设置的色块会以 #00000000（全透明）呈现，
  // 这里视作"未设置"回落到默认值，避免抽屉整体变透明
  function pickColor(value, fallback) {
    var p = parseColor(value);
    return p && p.a > 0 ? value : fallback;
  }

  function loadTheme(cb) {
    apiPost('/common/setting/get-setting', { groupName: 'setting', name: 'themeUserConfig' }, function (err, res) {
      var cfg = !err && res && res.data ? res.data : null;
      var token = (cfg && cfg.token) || {};
      THEME = {
        primary: isHex(token.colorPrimary) ? token.colorPrimary : DEFAULT_THEME.primary,
        bgContainer: pickColor(token.colorBgContainer, DEFAULT_THEME.bgContainer),
        bgElevated: pickColor(token.colorBgElevated, DEFAULT_THEME.bgElevated),
        border: pickColor(token.colorBorder, DEFAULT_THEME.border),
        textBase: parseColor(token.colorTextBase) ? token.colorTextBase : DEFAULT_THEME.textBase,
        radius: typeof token.borderRadius === 'number' ? token.borderRadius : DEFAULT_THEME.radius,
        wireframe: token.wireframe === true
      };
      if (cb) cb(THEME);
    });
  }

  /* ---------- 数据加载 ---------- */

  function loadContainers(cb) {
    apiPost('/app/container/get-list', {}, function (err, res) {
      if (err) { cb(err); return; }
      var list = (res && res.data && res.data.list) || [];
      var items = list.map(function (c) {
        var name = (c.Names && c.Names[0] ? c.Names[0] : '').replace(/^\//, '');
        return { name: name, image: c.Image, state: c.State };
      }).filter(function (c) { return c.name; });
      items.sort(function (a, b) { return a.name.localeCompare(b.name); });
      cb(null, items);
    });
  }

  function loadCompose(cb) {
    apiPost('/app/compose/get-list', {}, function (err, res) {
      if (err) { cb(err); return; }
      var list = (res && res.data && res.data.list) || [];
      var items = list.map(function (c) {
        return { name: c.name, title: c.title || c.name };
      }).filter(function (c) { return c.name; });
      items.sort(function (a, b) { return a.name.localeCompare(b.name); });
      cb(null, items);
    });
  }

  /* ---------- cron 表达式 ---------- */

  // 6 段（秒 分 时 日 月 周）
  function buildCron(state) {
    var t = (state.time || '08:00').split(':');
    var h = String(parseInt(t[0], 10) || 0);
    var m = String(parseInt(t[1], 10) || 0);
    switch (state.freq) {
      case 'daily':    return '0 ' + m + ' ' + h + ' * * *';
      case 'workday':  return '0 ' + m + ' ' + h + ' * * 1-5';
      case 'weekly':   return '0 ' + m + ' ' + h + ' * * ' + state.weekday;
      case 'monthly':  return '0 ' + m + ' ' + h + ' ' + (state.monthday || 1) + ' * *';
      case 'interval':
        if (state.intervalUnit === 'hour')   return '0 0 */' + state.interval + ' * * *';
        if (state.intervalUnit === 'day')    return '0 0 0 */' + state.interval + ' * *';
        return '0 */' + state.interval + ' * * * *';
      case 'custom':
        var code = (state.customCron || '').trim();
        if (code.split(/\s+/).length === 5) code = '0 ' + code;
        return code;
      default: return '';
    }
  }

  var WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];

  function cronHuman(state) {
    var t = state.time || '08:00';
    switch (state.freq) {
      case 'daily':    return '每天 ' + t;
      case 'workday':  return '工作日（周一至周五）' + t;
      case 'weekly':   return '每周' + WEEK_CN[state.weekday] + ' ' + t;
      case 'monthly':  return '每月 ' + (state.monthday || 1) + ' 日 ' + t;
      case 'interval':
        var unit = state.intervalUnit === 'hour' ? '小时' : state.intervalUnit === 'day' ? '天' : '分钟';
        return '每隔 ' + state.interval + ' ' + unit;
      case 'custom':   return '自定义表达式';
      default: return '';
    }
  }

  /* ---------- 脚本生成 ---------- */

  function buildScript(state) {
    var name = state.target;
    if (state.targetType === 'compose') {
      var filter = 'IDS=$(docker ps -aq --filter "label=com.docker.compose.project=' + name + '"); ';
      switch (state.action) {
        case 'start':   return filter + 'if [ -n "$IDS" ]; then docker start $IDS; else echo "未找到 compose 项目 ' + name + ' 的容器"; fi';
        case 'stop':    return filter + 'if [ -n "$IDS" ]; then docker stop $IDS; else echo "未找到 compose 项目 ' + name + ' 的容器"; fi';
        case 'restart': return filter + 'if [ -n "$IDS" ]; then docker restart $IDS; else echo "未找到 compose 项目 ' + name + ' 的容器"; fi';
        case 'upgrade': return '/app/server/dpanel compose:deploy -f /app/server/config.yaml --name=' + name + ' --pull-image command';
      }
    } else {
      switch (state.action) {
        case 'start':   return 'docker start ' + name;
        case 'stop':    return 'docker stop ' + name;
        case 'restart': return 'docker restart ' + name;
        case 'upgrade': return '/app/server/dpanel container:upgrade -f /app/server/config.yaml --name=' + name + ' --upgrade 1';
      }
    }
    return '';
  }

  /* ---------- UI ---------- */

  function el(tag, style, text) {
    var node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function row(labelText) {
    var tr = el('div', 'display:flex;align-items:center;margin-bottom:16px;');
    var label = el('div', 'width:90px;flex:none;text-align:right;margin-right:12px;color:' + tint(THEME.textBase, .88) + ';font-size:14px;', labelText);
    var body = el('div', 'flex:1;min-width:0;');
    tr.appendChild(label);
    tr.appendChild(body);
    return { tr: tr, body: body };
  }

  function segGroup(options, current, onChange) {
    var wrap = el('div', 'display:inline-flex;background:' + tint(THEME.textBase, .04) + ';border-radius:' + THEME.radius + 'px;padding:2px;gap:2px;flex-wrap:wrap;');
    function render() {
      wrap.innerHTML = '';
      options.forEach(function (opt) {
        var active = opt.value === current();
        var b = el('button', 'border:none;outline:none;cursor:pointer;font-size:14px;padding:4px 11px;border-radius:' + Math.max(2, THEME.radius - 2) + 'px;transition:all .2s;' +
          (active ? 'background:' + THEME.primary + ';color:#fff;' : 'background:transparent;color:' + tint(THEME.textBase, .88) + ';'), opt.label);
        b.type = 'button';
        b.onclick = function () { onChange(opt.value); render(); };
        wrap.appendChild(b);
      });
    }
    render();
    wrap._refresh = render;
    return wrap;
  }

  function inputStyle(extra) {
    return 'box-sizing:border-box;width:100%;padding:4px 11px;font-size:14px;line-height:22px;' +
      'border:1px solid ' + THEME.border + ';border-radius:' + THEME.radius + 'px;' +
      'background:' + THEME.bgContainer + ';color:' + tint(THEME.textBase, .88) + ';' +
      'outline:none;transition:border .2s;' + (extra || '');
  }

  var state;

  function defaultState() {
    return {
      title: '',
      targetType: 'container',
      target: '',
      action: 'restart',
      freq: 'daily',
      time: '08:00',
      weekday: 1,
      monthday: 1,
      interval: 30,
      intervalUnit: 'minute',
      customCron: '0 8 * * *',
      enable: true
    };
  }

  /**
   * 根据 themeConfig 计算 overlay（蒙层）样式
   * @param {Object} cfg getThemeConfig() 结果
   */
  function computeOverlayStyle(cfg) {
    var bg;
    if (cfg.maskStyle === 'glass') {
      bg = 'background:rgba(0,0,0,.25);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);';
    } else if (cfg.maskStyle === 'none') {
      bg = 'background:rgba(0,0,0,.12);';
    } else {
      bg = 'background:rgba(0,0,0,.45);';
    }
    return 'position:fixed;inset:0;' + bg + 'z-index:1000;opacity:0;transition:opacity .25s ease;';
  }

  /**
   * 根据 themeConfig 计算 dialog（抽屉/对话框）样式 + 初始 transform + 打开 transform + 关闭 transform
   * 返回 { style, openTransform, closeTransform, height, width }
   */
  function computeDialogTransform(cfg) {
    var s = cfg.sizePx;
    var placement = cfg.drawerPlacement;
    var mode = cfg.mode;

    if (mode === 'dialog') {
      // 居中对话框
      return {
        position: 'position:fixed;left:50%;top:50%;',
        size: 'width:' + s + 'px;max-width:92vw;max-height:85vh;',
        border: 'border-radius:12px;',
        boxShadow: 'box-shadow:0 8px 32px rgba(0,0,0,.24);',
        transitionProp: 'transition:opacity .25s ease,transform .28s cubic-bezier(.4,0,.2,1);',
        openTransform: 'translate(-50%,-50%) scale(1)',
        closeTransform: 'translate(-50%,-50%) scale(.9)',
        openOpacity: '1',
        closeOpacity: '0'
      };
    }

    // 抽屉模式：根据 placement 计算
    var posSize = '', posTransformOpen = '', posTransformClose = '', shadowDir = '', radiusDir = '';
    var hSize = s === 420 ? 360 : (s === 720 ? 600 : 480); // 上下方向的高度映射
    if (placement === 'right') {
      posSize = 'right:0;top:0;height:100%;width:' + s + 'px;max-width:100vw;';
      posTransformOpen = 'translateX(0)';
      posTransformClose = 'translateX(100%)';
      shadowDir = 'box-shadow:-6px 0 16px rgba(0,0,0,.12);';
    } else if (placement === 'left') {
      posSize = 'left:0;top:0;height:100%;width:' + s + 'px;max-width:100vw;';
      posTransformOpen = 'translateX(0)';
      posTransformClose = 'translateX(-100%)';
      shadowDir = 'box-shadow:6px 0 16px rgba(0,0,0,.12);';
    } else if (placement === 'top') {
      posSize = 'top:0;left:0;width:100%;height:' + hSize + 'px;max-height:80vh;';
      posTransformOpen = 'translateY(0)';
      posTransformClose = 'translateY(-100%)';
      shadowDir = 'box-shadow:0 6px 16px rgba(0,0,0,.12);';
    } else { // bottom
      posSize = 'bottom:0;left:0;width:100%;height:' + hSize + 'px;max-height:80vh;';
      posTransformOpen = 'translateY(0)';
      posTransformClose = 'translateY(100%)';
      shadowDir = 'box-shadow:0 -6px 16px rgba(0,0,0,.12);';
    }

    return {
      position: 'position:absolute;',
      size: posSize,
      border: radiusDir,
      boxShadow: shadowDir,
      transitionProp: 'transition:transform .28s cubic-bezier(.4,0,.2,1);',
      openTransform: posTransformOpen,
      closeTransform: posTransformClose,
      openOpacity: '',
      closeOpacity: ''
    };
  }

  function openModal() {
    if (document.getElementById(MODAL_ID)) return;
    // 先取自定义主题（本地请求，毫秒级），再按主题构建，避免先渲染默认色再跳变
    loadTheme(function () { buildModal(); });
  }

  function buildModal() {
    if (document.getElementById(MODAL_ID)) return;
    state = defaultState();

    var cfg = getThemeConfig();
    var dt = computeDialogTransform(cfg);

    var overlay = el('div', computeOverlayStyle(cfg));
    overlay.id = MODAL_ID;

    // 弹出窗背景色/边框色/圆角/线框化跟随自定义主题
    var radiusPx = (cfg.mode === 'dialog' ? Math.max(0, THEME.radius + 2) : 0) + 'px';
    var dialogStyle = dt.position + dt.size + (THEME.wireframe ? '' : dt.boxShadow) + dt.transitionProp +
      'background:' + THEME.bgElevated + ';border-radius:' + radiusPx + ';' +
      (THEME.wireframe ? 'border:1px solid ' + THEME.border + ';' : '') +
      'display:flex;flex-direction:column;transform:' + dt.closeTransform + ';' +
      (dt.closeOpacity ? 'opacity:' + dt.closeOpacity + ';' : '');
    var dialog = el('div', dialogStyle);
    overlay.appendChild(dialog);

    // header
    var header = el('div', 'display:flex;align-items:center;justify-content:space-between;padding:16px 24px;border-bottom:1px solid ' + THEME.border + ';flex:none;');
    header.appendChild(el('div', 'font-size:16px;font-weight:600;color:' + tint(THEME.textBase, .88) + ';', '新增定时任务'));
    var closeX = el('button', 'border:none;background:none;font-size:16px;cursor:pointer;color:' + tint(THEME.textBase, .45) + ';padding:0;line-height:1;', '✕');
    closeX.type = 'button';
    header.appendChild(closeX);
    dialog.appendChild(header);

    var body = el('div', 'flex:1;min-height:0;padding:20px 24px;overflow-y:auto;');
    dialog.appendChild(body);

    // 任务名称
    var r1 = row('任务名称');
    var titleInput = el('input', inputStyle());
    titleInput.placeholder = '例如: 每天早8点启动';
    r1.body.appendChild(titleInput);
    body.appendChild(r1.tr);

    // 目标类型
    var r2 = row('目标类型');
    var targetTypeSeg = segGroup(
      [{ value: 'container', label: '容器' }, { value: 'compose', label: 'Compose项目' }],
      function () { return state.targetType; },
      function (v) { state.targetType = v; state.target = ''; renderTargetSelect(); }
    );
    r2.body.appendChild(targetTypeSeg);
    body.appendChild(r2.tr);

    // 选择目标
    var r3 = row('选择目标');
    var targetSelect = el('select', inputStyle());
    r3.body.appendChild(targetSelect);
    body.appendChild(r3.tr);

    // 操作类型
    var r4 = row('操作类型');
    var actionSeg = segGroup(
      [{ value: 'start', label: '启动' }, { value: 'stop', label: '停止' }, { value: 'restart', label: '重启' }, { value: 'upgrade', label: '更新' }],
      function () { return state.action; },
      function (v) { state.action = v; updateRulePreview(); }
    );
    r4.body.appendChild(actionSeg);
    body.appendChild(r4.tr);

    // 执行频率
    var r5 = row('执行频率');
    var freqSeg = segGroup(
      [{ value: 'daily', label: '每天' }, { value: 'workday', label: '工作日' }, { value: 'weekly', label: '每周' },
       { value: 'monthly', label: '每月' }, { value: 'interval', label: '间隔' }, { value: 'custom', label: '自定义' }],
      function () { return state.freq; },
      function (v) { state.freq = v; renderFreqDetail(); updateRulePreview(); }
    );
    r5.body.appendChild(freqSeg);
    body.appendChild(r5.tr);

    // 频率细节（时间 / 周几 / 几号 / 间隔 / 自定义）
    var freqDetail = el('div', '');
    body.appendChild(freqDetail);

    // 执行规则预览
    var r6 = row('执行规则');
    var rulePreview = el('div', 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;');
    var ruleCode = el('code', 'background:' + tint(THEME.primary, .1) + ';color:' + THEME.primary + ';padding:3px 10px;border-radius:' + Math.max(2, THEME.radius - 2) + 'px;font-size:13px;');
    var ruleText = el('span', 'color:' + tint(THEME.textBase, .65) + ';font-size:14px;');
    rulePreview.appendChild(ruleCode);
    rulePreview.appendChild(ruleText);
    r6.body.appendChild(rulePreview);
    body.appendChild(r6.tr);

    // 启用开关
    var r7 = row('启用');
    var toggle = el('button', 'position:relative;width:44px;height:22px;border:none;border-radius:11px;cursor:pointer;transition:background .2s;background:' + THEME.primary + ';');
    toggle.type = 'button';
    var knob = el('span', 'position:absolute;top:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .2s;left:24px;');
    toggle.appendChild(knob);
    toggle.onclick = function () {
      state.enable = !state.enable;
      toggle.style.background = state.enable ? THEME.primary : 'rgba(0,0,0,.25)';
      knob.style.left = state.enable ? '24px' : '2px';
    };
    r7.body.appendChild(toggle);
    body.appendChild(r7.tr);

    // footer
    var footer = el('div', 'display:flex;justify-content:flex-end;gap:8px;padding:12px 24px;border-top:1px solid ' + THEME.border + ';flex:none;');
    var btnRadius = Math.max(2, THEME.radius) + 'px';
    var cancelBtn = el('button', 'padding:5px 16px;font-size:14px;border:1px solid ' + THEME.border + ';border-radius:' + btnRadius + ';background:transparent;cursor:pointer;color:' + tint(THEME.textBase, .88) + ';', '取消');
    cancelBtn.type = 'button';
    var okBtn = el('button', 'padding:5px 16px;font-size:14px;border:none;border-radius:' + btnRadius + ';background:' + THEME.primary + ';color:#fff;cursor:pointer;', '确定');
    okBtn.type = 'button';
    footer.appendChild(cancelBtn);
    footer.appendChild(okBtn);
    dialog.appendChild(footer);

    document.body.appendChild(overlay);
    requestAnimationFrame(function () {
      overlay.style.opacity = '1';
      dialog.style.transform = dt.openTransform;
      if (dt.openOpacity) dialog.style.opacity = dt.openOpacity;
    });

    /* ------ close 函数（transform 方向感知） ------ */
    var escHandler = null;
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      overlay.style.opacity = '0';
      dialog.style.transform = dt.closeTransform;
      if (dt.closeOpacity) dialog.style.opacity = dt.closeOpacity;
      if (escHandler) { window.removeEventListener('keydown', escHandler); escHandler = null; }
      setTimeout(function () { overlay.remove(); }, 280);
    }
    cancelBtn.onclick = close;
    closeX.onclick = close;

    // 蒙层关闭方式跟随系统设置
    if (cfg.maskCloseMode === 'doubleClick') {
      overlay.ondblclick = function (e) { if (e.target === overlay) close(); };
    } else if (cfg.maskCloseMode !== 'none') {
      overlay.onclick = function (e) { if (e.target === overlay) close(); };
    }

    // Esc 关闭（跟随 dialog.keyboard 设置，默认 true）
    if (cfg.keyboard) {
      escHandler = function (e) { if (e.key === 'Escape' || e.keyCode === 27) close(); };
      window.addEventListener('keydown', escHandler);
    }

    /* ------ 目标下拉 ------ */
    function renderTargetSelect() {
      targetSelect.innerHTML = '';
      var loading = el('option', '', '加载中...');
      targetSelect.appendChild(loading);
      var loader = state.targetType === 'compose' ? loadCompose : loadContainers;
      loader(function (err, items) {
        targetSelect.innerHTML = '';
        if (err) {
          targetSelect.appendChild(el('option', '', '加载失败: ' + err.message));
          return;
        }
        if (!items.length) {
          targetSelect.appendChild(el('option', '', state.targetType === 'compose' ? '暂无 Compose 项目' : '暂无容器'));
          return;
        }
        items.forEach(function (item) {
          var label = state.targetType === 'compose'
            ? item.title + '（' + item.name + '）'
            : item.name + '（' + (item.image || '') + '）';
          var opt = el('option', '', label);
          opt.value = item.name;
          targetSelect.appendChild(opt);
        });
        state.target = items[0].name;
        targetSelect.value = items[0].name;
      });
    }
    targetSelect.onchange = function () { state.target = targetSelect.value; };

    /* ------ 频率细节 ------ */
    function renderFreqDetail() {
      freqDetail.innerHTML = '';
      function timeRow() {
        var r = row('执行时间');
        var wrap = el('div', 'display:flex;align-items:center;gap:6px;max-width:220px;');
        var hourSel = el('select', inputStyle('width:88px;'));
        for (var hh = 0; hh <= 23; hh++) {
          var opt = el('option', '', (hh < 10 ? '0' : '') + hh);
          opt.value = String(hh);
          hourSel.appendChild(opt);
        }
        var colon = el('span', 'color:' + tint(THEME.textBase, .65) + ';', ':');
        var minSel = el('select', inputStyle('width:88px;'));
        for (var mm = 0; mm <= 59; mm++) {
          var opt2 = el('option', '', (mm < 10 ? '0' : '') + mm);
          opt2.value = String(mm);
          minSel.appendChild(opt2);
        }
        var cur = (state.time || '08:00').split(':');
        hourSel.value = String(parseInt(cur[0], 10) || 0);
        minSel.value = String(parseInt(cur[1], 10) || 0);
        function sync() {
          state.time = (hourSel.value.length < 2 ? '0' : '') + hourSel.value + ':' +
            (minSel.value.length < 2 ? '0' : '') + minSel.value;
          updateRulePreview();
        }
        hourSel.onchange = sync;
        minSel.onchange = sync;
        wrap.appendChild(hourSel);
        wrap.appendChild(colon);
        wrap.appendChild(minSel);
        r.body.appendChild(wrap);
        freqDetail.appendChild(r.tr);
      }
      if (state.freq === 'daily' || state.freq === 'workday') {
        timeRow();
      } else if (state.freq === 'weekly') {
        var rw = row('每周');
        var ws = el('select', inputStyle('max-width:200px;'));
        WEEK_CN.forEach(function (cn, i) {
          var o = el('option', '', '星期' + cn);
          o.value = String(i);
          ws.appendChild(o);
        });
        ws.value = String(state.weekday);
        ws.onchange = function () { state.weekday = parseInt(ws.value, 10); updateRulePreview(); };
        rw.body.appendChild(ws);
        freqDetail.appendChild(rw.tr);
        timeRow();
      } else if (state.freq === 'monthly') {
        var rm = row('每月');
        var ms = el('select', inputStyle('max-width:200px;'));
        for (var d = 1; d <= 31; d++) {
          var o2 = el('option', '', d + ' 日');
          o2.value = String(d);
          ms.appendChild(o2);
        }
        ms.value = String(state.monthday);
        ms.onchange = function () { state.monthday = parseInt(ms.value, 10); updateRulePreview(); };
        rm.body.appendChild(ms);
        freqDetail.appendChild(rm.tr);
        timeRow();
      } else if (state.freq === 'interval') {
        var ri = row('间隔');
        var wrap = el('div', 'display:flex;gap:8px;max-width:320px;');
        var num = el('input', inputStyle());
        num.type = 'number';
        num.min = '1';
        num.value = String(state.interval);
        num.onchange = function () { state.interval = Math.max(1, parseInt(num.value, 10) || 1); num.value = String(state.interval); updateRulePreview(); };
        var unit = el('select', inputStyle());
        [['minute', '分钟'], ['hour', '小时'], ['day', '天']].forEach(function (pair) {
          var o3 = el('option', '', pair[1]);
          o3.value = pair[0];
          unit.appendChild(o3);
        });
        unit.value = state.intervalUnit;
        unit.onchange = function () { state.intervalUnit = unit.value; updateRulePreview(); };
        wrap.appendChild(num);
        wrap.appendChild(unit);
        ri.body.appendChild(wrap);
        freqDetail.appendChild(ri.tr);
      } else if (state.freq === 'custom') {
        var rc = row('Cron 表达式');
        var ci = el('input', inputStyle(), '');
        ci.value = state.customCron;
        ci.placeholder = '5 段或 6 段（含秒）cron 表达式，如 0 8 * * *';
        ci.onchange = function () { state.customCron = ci.value.trim(); updateRulePreview(); };
        rc.body.appendChild(ci);
        var hint = el('div', 'margin-top:4px;color:' + tint(THEME.textBase, .45) + ';font-size:12px;', '支持标准 5 段（分 时 日 月 周）或 6 段（秒 分 时 日 月 周）格式');
        rc.body.appendChild(hint);
        freqDetail.appendChild(rc.tr);
      }
    }

    function updateRulePreview() {
      ruleCode.textContent = buildCron(state);
      ruleText.textContent = cronHuman(state);
    }

    /* ------ 提交 ------ */
    okBtn.onclick = function () {
      state.title = titleInput.value.trim();
      if (!state.title) { alert('请输入任务名称'); titleInput.focus(); return; }
      if (!state.target) { alert('请选择目标'); return; }
      var cron = buildCron(state);
      if (!cron) { alert('请设置执行频率'); return; }
      var script = buildScript(state);
      if (!script) { alert('请选择操作类型'); return; }

      okBtn.disabled = true;
      okBtn.textContent = '提交中...';
      apiPost('/common/cron/create', {
        title: state.title,
        triggerType: 'cron',
        expression: [{ unit: 'code', code: cron }],
        script: script,
        containerName: '',
        entryShell: '/bin/sh',
        disable: !state.enable,
        keepLogTotal: 10,
        scriptRunTimeout: 3600,
        enableRunBlock: true,
        environment: [{ name: 'MP_TARGET', value: state.target }]
      }, function (err) {
        okBtn.disabled = false;
        okBtn.textContent = '确定';
        if (err) { alert('创建失败: ' + err.message); return; }
        close();
        refreshList();
      });
    };

    renderTargetSelect();
    renderFreqDetail();
    updateRulePreview();
  }

  /* 创建成功后触发列表刷新：点击页面上的"查询"按钮 */
  function refreshList() {
    var btns = document.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].textContent.trim() === '查 询' || btns[i].textContent.trim() === '查询') {
        btns[i].click();
        return;
      }
    }
    location.reload();
  }

  /* ---------- 按钮注入 ---------- */

  function tryInject() {
    if (document.getElementById(BTN_ID)) return;
    var btns = document.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].textContent.trim() === '添加计划任务') {
        var btn = document.createElement('button');
        btn.id = BTN_ID;
        btn.type = 'button';
        btn.className = btns[i].className;
        btn.style.marginRight = '8px';
        var span = document.createElement('span');
        span.textContent = '添加定时任务';
        btn.appendChild(span);
        btns[i].parentNode.insertBefore(btn, btns[i]);
        btn.onclick = openModal;
        return;
      }
    }
  }

  var timer = null;
  var observer = new MutationObserver(function () {
    if (timer) clearTimeout(timer);
    timer = setTimeout(tryInject, 200);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  tryInject();
})();
