/**
 * my-panel 服务器镜像导入
 * 在"镜像管理 - 导入镜像"抽屉中新增"服务器镜像"一项：
 * 从面板数据目录（容器内 /dpanel，即路由器上的数据卷目录）浏览并选择 .tar / .tar.gz / .tgz，
 * 选中后由官方"确定"提交，路径合并进 localUrl，导入逻辑完全复用后端 import-by-image-tar。
 *
 * 目录列表复用 /common/explorer/get-path-list（mountPoint=local:dpanel）。
 */
(function () {
  'use strict';

  var API_BASE = '/dpanel/api';
  var BLOCK_ID = 'mp-server-image-block';
  var PICKER_ID = 'mp-server-image-picker';
  var MOUNT_POINT = 'local:dpanel';
  // 该挂载点根目录是面板数据目录（容器内 /dpanel），
  // 而导入接口的 localUrl 以“保存根目录”（数据目录/storage）为基准，
  // 因此浏览起点与路径前缀都固定在 /storage
  var BROWSE_ROOT = '/storage';
  var ACCEPT_RE = /\.(tar|tar\.gz|tgz)$/i;

  // 已选中的服务端文件（相对数据目录的路径，与官方 upload 返回的 path 同格式）
  var selected = [];

  function getToken() {
    var t = localStorage.getItem('dpanel-token') || '';
    if (t.charAt(0) === '"') {
      try { t = JSON.parse(t); } catch (e) { /* keep raw */ }
    }
    return t;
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

  function el(tag, style, text) {
    var node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function humanSize(size) {
    var n = Number(size) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  /* ---------- 提交拦截：把选中的服务器文件合并进 localUrl ---------- */

  var rawSend = XMLHttpRequest.prototype.send;
  var rawOpen = XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mpUrl = String(url || '');
    return rawOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (this.__mpUrl && this.__mpUrl.indexOf('/app/image/import-by-image-tar') >= 0 &&
        selected.length > 0 && typeof body === 'string') {
        var data = JSON.parse(body);
        data.localUrl = (data.localUrl || []).concat(selected.slice());
        body = JSON.stringify(data);
        // 官方提交成功后抽屉会自行关闭，这里在响应返回后清空选择
        var paths = selected.slice();
        var xhr = this;
        var prev = xhr.onreadystatechange;
        xhr.onreadystatechange = function () {
          if (xhr.readyState === 4 && xhr.status >= 200 && xhr.status < 300) {
            selected = selected.filter(function (p) { return paths.indexOf(p) < 0; });
            renderSelected();
          }
          if (prev) return prev.apply(this, arguments);
        };
      }
    } catch (e) { /* ignore */ }
    return rawSend.call(this, body);
  };

  /* ---------- 目录选择器 ---------- */

  function openPicker() {
    if (document.getElementById(PICKER_ID)) return;
    var currentPath = '';
    var picked = {}; // path -> {path, name, size}

    var overlay = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:3000;display:flex;align-items:center;justify-content:center;');
    overlay.id = PICKER_ID;

    var card = el('div', 'width:640px;max-width:94vw;max-height:86vh;background:#fff;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.24);display:flex;flex-direction:column;overflow:hidden;');
    overlay.appendChild(card);

    var header = el('div', 'display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid #f0f0f0;flex:none;');
    header.appendChild(el('div', 'font-size:16px;font-weight:600;color:rgba(0,0,0,.88);', '选择服务器镜像文件'));
    var closeX = el('button', 'border:none;background:none;font-size:16px;cursor:pointer;color:rgba(0,0,0,.45);line-height:1;', '✕');
    closeX.type = 'button';
    closeX.onclick = close;
    header.appendChild(closeX);
    card.appendChild(header);

    var toolbar = el('div', 'display:flex;align-items:center;gap:8px;padding:10px 20px;border-bottom:1px solid #f5f5f5;flex:none;font-size:12px;color:rgba(0,0,0,.45);');
    var upBtn = el('button', 'border:1px solid #d9d9d9;background:#fff;border-radius:6px;padding:2px 10px;font-size:12px;cursor:pointer;color:rgba(0,0,0,.88);', '上一级');
    upBtn.type = 'button';
    upBtn.onclick = function () {
      var p = currentPath.replace(/\/+$/, '');
      if (p === BROWSE_ROOT || p.indexOf(BROWSE_ROOT + '/') !== 0) {
        load(BROWSE_ROOT);
        return;
      }
      var idx = p.lastIndexOf('/');
      load(idx < BROWSE_ROOT.length ? BROWSE_ROOT : p.slice(0, idx));
    };
    var rootBtn = el('button', 'border:1px solid #d9d9d9;background:#fff;border-radius:6px;padding:2px 10px;font-size:12px;cursor:pointer;color:rgba(0,0,0,.88);', '存储目录');
    rootBtn.type = 'button';
    rootBtn.onclick = function () { load(BROWSE_ROOT); };
    var pathText = el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:4px;');
    toolbar.appendChild(upBtn);
    toolbar.appendChild(rootBtn);
    toolbar.appendChild(pathText);
    card.appendChild(toolbar);

    var listBox = el('div', 'flex:1;min-height:220px;max-height:52vh;overflow:auto;padding:8px 12px;');
    card.appendChild(listBox);

    var footer = el('div', 'display:flex;align-items:center;justify-content:space-between;padding:12px 20px;border-top:1px solid #f0f0f0;flex:none;');
    var tip = el('span', 'font-size:12px;color:rgba(0,0,0,.45);', '仅显示 .tar / .tar.gz / .tgz，可多选');
    var btnGroup = el('div', 'display:flex;gap:8px;');
    var cancelBtn = el('button', 'padding:5px 16px;font-size:14px;border:1px solid #d9d9d9;border-radius:6px;background:#fff;cursor:pointer;color:rgba(0,0,0,.88);', '取消');
    cancelBtn.type = 'button';
    cancelBtn.onclick = close;
    var okBtn = el('button', 'padding:5px 16px;font-size:14px;border:none;border-radius:6px;background:#1677ff;color:#fff;cursor:pointer;', '确定');
    okBtn.type = 'button';
    btnGroup.appendChild(cancelBtn);
    btnGroup.appendChild(okBtn);
    footer.appendChild(tip);
    footer.appendChild(btnGroup);
    card.appendChild(footer);

    function refreshOk() {
      var n = Object.keys(picked).length;
      okBtn.textContent = n > 0 ? '确定（' + n + '）' : '确定';
      okBtn.style.opacity = n > 0 ? '1' : '.5';
    }

    okBtn.onclick = function () {
      var list = Object.keys(picked).map(function (p) { return p; });
      if (list.length === 0) return;
      list.forEach(function (p) {
        var exist = selected.some(function (s) { return s === p; });
        if (!exist) selected.push(p);
      });
      close();
      renderSelected();
    };

    function close() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function load(path) {
      listBox.innerHTML = '';
      listBox.appendChild(el('div', 'padding:24px 8px;text-align:center;color:rgba(0,0,0,.45);font-size:13px;', '加载中…'));
      apiPost('/common/explorer/get-path-list', { mountPoint: MOUNT_POINT, path: path }, function (err, res) {
        if (document.getElementById(PICKER_ID) !== overlay) return;
        if (err) {
          listBox.innerHTML = '';
          listBox.appendChild(el('div', 'padding:24px 8px;text-align:center;color:#ff4d4f;font-size:13px;', '读取目录失败：' + err.message));
          return;
        }
        var data = (res && res.data) || {};
        currentPath = data.currentPath || path || '/';
        pathText.textContent = currentPath;
        pathText.title = currentPath;
        renderList(data.list || []);
      });
    }

    function renderList(list) {
      listBox.innerHTML = '';
      var dirs = list.filter(function (i) { return i.isDir; });
      var files = list.filter(function (i) { return !i.isDir && ACCEPT_RE.test(i.name || ''); });
      if (dirs.length === 0 && files.length === 0) {
        listBox.appendChild(el('div', 'padding:24px 8px;text-align:center;color:rgba(0,0,0,.45);font-size:13px;', '当前目录没有可选文件，请把镜像包放到面板存储目录（数据目录/storage）下'));
        return;
      }
      dirs.forEach(function (item) {
        var row = el('div', 'display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:6px;cursor:pointer;font-size:14px;color:rgba(0,0,0,.88);');
        row.appendChild(el('span', 'width:16px;text-align:center;color:#faad14;', '▸'));
        row.appendChild(el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', item.name));
        row.onmouseenter = function () { row.style.background = '#f5f5f5'; };
        row.onmouseleave = function () { row.style.background = 'transparent'; };
        row.onclick = function () { load(item.path || ((currentPath.replace(/\/+$/, '') + '/' + item.name) || '/')); };
        listBox.appendChild(row);
      });
      files.forEach(function (item) {
        var abs = String(item.path || '');
        // 只接受存储目录内的文件，保证 localUrl 能按保存根目录正确解析
        if (abs.indexOf(BROWSE_ROOT + '/') !== 0) return;
        var rel = abs.slice(BROWSE_ROOT.length + 1);
        var row = el('div', 'display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:6px;cursor:pointer;font-size:14px;color:rgba(0,0,0,.88);');
        var box = el('input', 'margin:0;cursor:pointer;');
        box.type = 'checkbox';
        box.checked = !!picked[rel];
        row.appendChild(box);
        row.appendChild(el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', item.name));
        row.appendChild(el('span', 'flex:none;color:rgba(0,0,0,.45);font-size:12px;', humanSize(item.size)));
        function toggle() {
          if (picked[rel]) delete picked[rel];
          else picked[rel] = { path: rel, name: item.name, size: item.size };
          box.checked = !!picked[rel];
          refreshOk();
        }
        row.onclick = function (e) {
          if (e.target === box) return;
          toggle();
        };
        box.onclick = function (e) { e.stopPropagation(); toggle(); };
        listBox.appendChild(row);
      });
      refreshOk();
    }

    document.body.appendChild(overlay);
    refreshOk();
    load(BROWSE_ROOT);
  }

  /* ---------- 抽屉中的自定义区块 ---------- */

  function renderSelected() {
    var box = document.getElementById(BLOCK_ID + '-list');
    if (!box) return;
    box.innerHTML = '';
    if (selected.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    selected.forEach(function (p) {
      var chip = el('div', 'display:flex;align-items:center;gap:6px;padding:4px 8px;margin:0 8px 8px 0;background:#f5f5f5;border-radius:6px;font-size:12px;color:rgba(0,0,0,.88);max-width:100%;');
      chip.appendChild(el('span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', p));
      var rm = el('button', 'border:none;background:none;color:rgba(0,0,0,.45);cursor:pointer;font-size:12px;line-height:1;padding:0;', '✕');
      rm.type = 'button';
      rm.onclick = function () {
        selected = selected.filter(function (s) { return s !== p; });
        renderSelected();
      };
      chip.appendChild(rm);
      box.appendChild(chip);
    });
  }

  function buildBlock() {
    var wrap = el('div', 'display:flex;margin-bottom:24px;');
    wrap.id = BLOCK_ID;
    var label = el('div', 'flex:0 0 auto;width:auto;min-width:0;text-align:right;padding-right:8px;font-size:14px;line-height:32px;color:rgba(0,0,0,.88);', '服务器镜像');
    var body = el('div', 'flex:1;min-width:0;');
    wrap.appendChild(label);
    wrap.appendChild(body);

    var actions = el('div', 'display:flex;align-items:center;gap:10px;');
    var pickBtn = el('button', 'border:1px dashed #d9d9d9;background:#fafafa;border-radius:6px;padding:6px 14px;font-size:14px;cursor:pointer;color:rgba(0,0,0,.88);', '选择服务器文件');
    pickBtn.type = 'button';
    pickBtn.onclick = openPicker;
    actions.appendChild(pickBtn);
    actions.appendChild(el('span', 'font-size:12px;color:rgba(0,0,0,.45);', '从面板存储目录中选择已放置的镜像包'));
    body.appendChild(actions);

    var chooseList = el('div', 'display:none;margin-top:10px;');
    chooseList.id = BLOCK_ID + '-list';
    body.appendChild(chooseList);
    body.appendChild(el('div', 'margin-top:6px;font-size:12px;color:rgba(0,0,0,.45);', '选好后点右下角“确定”开始导入'));
    return wrap;
  }

  function findImportDrawer() {
    var drawers = document.querySelectorAll('.ant-drawer-content');
    for (var i = 0; i < drawers.length; i++) {
      var text = drawers[i].textContent || '';
      if (text.indexOf('本地镜像') >= 0 && text.indexOf('远程地址') >= 0) return drawers[i];
    }
    return null;
  }

  function injectBlock() {
    var drawer = findImportDrawer();
    if (!drawer) {
      // 抽屉已关闭，丢弃残留选择
      if (selected.length > 0 && !document.getElementById(BLOCK_ID)) selected = [];
      return;
    }
    if (drawer.querySelector('#' + BLOCK_ID)) {
      renderSelected();
      return;
    }
    var body = drawer.querySelector('.ant-drawer-body') || drawer;
    var block = buildBlock();
    var items = body.querySelectorAll('.ant-form-item');
    var anchor = null;
    for (var i = 0; i < items.length; i++) {
      var t = (items[i].textContent || '').trim();
      if (t.indexOf('远程地址') === 0) { anchor = items[i]; break; }
    }
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(block, anchor.nextSibling);
    } else {
      body.appendChild(block);
    }
    renderSelected();
  }

  var scheduled = false;
  var observer = new MutationObserver(function () {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(function () {
      scheduled = false;
      injectBlock();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });

  console.info('[my-panel] server-image-import.js v1 loaded');
})();
