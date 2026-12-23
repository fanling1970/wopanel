/**
 * my-panel 容器列表“名称”列注入
 * 在容器列表“标识”列后插入“名称”列，内容取自 Compose 任务列表的任务名称。
 * 匹配规则：容器 label com.docker.compose.project -> compose 任务 name -> title
 */
(function () {
  'use strict';

  var MARK = 'data-mp-title-col';
  var STYLE_ID = 'mp-title-col-style';
  var API_BASE = '/dpanel/api';
  var CACHE_TTL = 30000;
  var COL_WIDTH = 110;

  // antd 的行悬停/选中背景由 React 动态加类实现，注入的单元格不受其管理，用 CSS 补齐
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      '.ant-table-tbody > tr:hover > td[' + MARK + ']{background-color:#fafafa;}' +
      '.ant-table-tbody > tr.ant-table-row-selected > td[' + MARK + ']{background-color:#e6f4ff;}';
    document.head.appendChild(style);
  }

  var cache = null;
  var cacheAt = 0;
  var loading = false;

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
        cb(new Error('HTTP ' + xhr.status));
      }
    };
    xhr.send(JSON.stringify(data || {}));
  }

  /* ---------- 数据：容器名 -> compose 任务名称 ---------- */

  function ensureData(cb) {
    var now = Date.now();
    if (cache && now - cacheAt < CACHE_TTL) { cb(cache); return; }
    if (loading) return;
    loading = true;
    var containers = null, composes = null, failed = false;
    function done() {
      if (failed || containers === null || composes === null) return;
      loading = false;
      var titleByProject = {};
      composes.forEach(function (c) {
        if (c && c.name) titleByProject[c.name] = c.title || '';
      });
      var map = {};
      containers.forEach(function (c) {
        var name = (c.Names && c.Names[0] ? c.Names[0] : '').replace(/^\//, '');
        if (!name) return;
        var project = (c.Labels && c.Labels['com.docker.compose.project']) || '';
        map[name] = project ? (titleByProject[project] || '') : '';
      });
      cache = map;
      cacheAt = Date.now();
      cb(cache);
    }
    apiPost('/app/container/get-list', {}, function (err, res) {
      if (err) { failed = true; loading = false; return; }
      containers = (res && res.data && res.data.list) || [];
      done();
    });
    apiPost('/app/compose/get-list', {}, function (err, res) {
      if (err) { failed = true; loading = false; return; }
      composes = (res && res.data && res.data.list) || [];
      done();
    });
  }

  /* ---------- 表格识别与注入 ---------- */

  function cellText(node) {
    return (node.textContent || '').replace(/\s+/g, '');
  }

  // 容器列表表头特征：同时存在“标识”和“镜像名称”列（Compose 列表无“镜像名称”列）
  function isContainerListHead(headRow) {
    var hasId = false, hasImage = false;
    var ths = headRow.children;
    for (var i = 0; i < ths.length; i++) {
      var text = cellText(ths[i]);
      if (text.indexOf('标识') === 0) hasId = true;
      if (text.indexOf('镜像名称') === 0) hasImage = true;
    }
    return hasId && hasImage;
  }

  function idColumnIndex(headRow) {
    var ths = headRow.children;
    for (var i = 0; i < ths.length; i++) {
      if (cellText(ths[i]).indexOf('标识') === 0) return i;
    }
    return -1;
  }

  function extractName(td) {
    var text = (td.textContent || '').trim();
    var m = text.match(/^[^\s]+/);
    return m ? m[0] : '';
  }

  function insertCol(table, idx) {
    if (table.querySelector('colgroup col[' + MARK + ']')) return;
    var cols = table.querySelectorAll('colgroup col');
    if (cols.length <= idx) return;
    var col = document.createElement('col');
    col.setAttribute(MARK, '1');
    col.style.width = COL_WIDTH + 'px';
    cols[idx].parentNode.insertBefore(col, cols[idx].nextSibling);
  }

  function insertHead(headRow, idx) {
    if (headRow.querySelector('th[' + MARK + ']')) return;
    var refTh = headRow.children[idx];
    if (!refTh) return;
    var th = document.createElement('th');
    th.className = refTh.className;
    th.setAttribute(MARK, '1');
    th.textContent = '名称';
    headRow.insertBefore(th, refTh.nextSibling);
  }

  function insertBodyCells(table, idx, baseCount, map) {
    var rows = table.querySelectorAll('tbody tr');
    for (var r = 0; r < rows.length; r++) {
      var tr = rows[r];
      // 跳过 antd 测量行（aria-hidden）和占位行
      if (tr.getAttribute('aria-hidden') === 'true') continue;
      if ((tr.className || '').indexOf('measure') >= 0) continue;
      var tds = tr.children;
      if (tds.length !== baseCount) continue; // 跳过占位行和已注入行
      var refTd = tds[idx];
      if (!refTd) continue;
      var name = extractName(refTd);
      var title = (name && map[name]) || '-';
      var td = document.createElement('td');
      td.className = 'ant-table-cell'; // 只保留基础类，避免继承固定列等样式
      td.setAttribute(MARK, '1');
      td.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:' + (COL_WIDTH + 30) + 'px;';
      td.textContent = title;
      if (title !== '-') td.setAttribute('title', title);
      tr.insertBefore(td, refTd.nextSibling);
    }
  }

  /* ---------- 行悬停：模拟 React 给注入单元格切换 ant-table-cell-row-hover ---------- */

  var HOVER_CLASS = 'ant-table-cell-row-hover';
  var HOVER_BOUND = 'data-mp-hover-bound';

  function closestTr(node) {
    while (node && node.tagName !== 'TR') node = node.parentNode;
    return node;
  }

  // 悬停整行所有单元格，与 React 管理的行渲染保持一致
  function setRowHover(tr, on) {
    if (!tr.parentNode || tr.parentNode.tagName !== 'TBODY') return;
    var tds = tr.children;
    for (var i = 0; i < tds.length; i++) {
      if (tds[i].tagName === 'TD') tds[i].classList[on ? 'add' : 'remove'](HOVER_CLASS);
    }
  }

  function bindHover(containerEl) {
    if (containerEl.getAttribute(HOVER_BOUND)) return;
    containerEl.setAttribute(HOVER_BOUND, '1');
    containerEl.addEventListener('mouseover', function (e) {
      var tr = closestTr(e.target);
      if (!tr) return;
      setRowHover(tr, true);
    });
    containerEl.addEventListener('mouseout', function (e) {
      var tr = closestTr(e.target);
      if (!tr) return;
      if (e.relatedTarget && closestTr(e.relatedTarget) === tr) return;
      setRowHover(tr, false);
    });
  }

  function processContainer(containerEl, map) {
    var tables = containerEl.querySelectorAll('table');
    var headRow = null;
    for (var i = 0; i < tables.length; i++) {
      var hr = tables[i].querySelector('thead tr');
      if (hr && isContainerListHead(hr)) { headRow = hr; break; }
    }
    if (!headRow) return;
    var idx = idColumnIndex(headRow);
    if (idx < 0) return;
    var injected = !!headRow.querySelector('th[' + MARK + ']');
    var baseCount = headRow.children.length - (injected ? 1 : 0);

    for (var j = 0; j < tables.length; j++) {
      var table = tables[j];
      insertCol(table, idx);
      var hr2 = table.querySelector('thead tr');
      if (hr2 && isContainerListHead(hr2)) insertHead(hr2, idx);
      insertBodyCells(table, idx, baseCount, map);
    }
  }

  function run() {
    ensureStyle();
    var containers = document.querySelectorAll('.ant-table-container');
    if (!containers.length) return;
    ensureData(function (map) {
      for (var i = 0; i < containers.length; i++) {
        bindHover(containers[i]);
        processContainer(containers[i], map);
      }
    });
  }

  var timer = null;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, 150);
  }

  var observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  schedule();

  /* ---------- 占用率自动刷新 ---------- */

  // 列表页只在表格加载时取一次统计（get-stat-list follow:false），停留页面时数值不会更新。
  // 这里定时读取服务端快照（不触发 docker 采集，开销很小）并回填“占用率”单元格。
  var STATS_INTERVAL = 5000;

  // antd 固定表头会把表格拆成「仅表头表」（有 thead，无数据行）和
  // 「表体表」（有 tbody 数据行，没有 thead）。列下标要从表头表取，
  // 数据行要从表体表取，两者通过列顺序对齐（名称列在两张表同样位置注入）。
  function findUsageTargets() {
    var targets = [];
    var containers = document.querySelectorAll('.ant-table-container');
    for (var i = 0; i < containers.length; i++) {
      var tables = containers[i].querySelectorAll('table');
      var idx = -1;
      for (var j = 0; j < tables.length; j++) {
        var hr = tables[j].querySelector('thead tr');
        if (hr && isContainerListHead(hr)) {
          idx = usageColumnIndex(hr);
          break;
        }
      }
      if (idx < 0) continue;
      for (var k = 0; k < tables.length; k++) {
        if (tables[k].querySelector('tbody tr[data-row-key]')) {
          targets.push({ table: tables[k], idx: idx });
        }
      }
    }
    return targets;
  }

  function usageColumnIndex(headRow) {
    var ths = headRow.children;
    for (var i = 0; i < ths.length; i++) {
      var text = cellText(ths[i]);
      if (text.indexOf('占用率') === 0 || text.indexOf('佔用率') === 0 ||
        text.indexOf('使用率') === 0 || text.indexOf('Usage') === 0) return i;
    }
    return -1;
  }

  function findStat(id, list) {
    for (var i = 0; i < list.length; i++) {
      var cid = (list[i] && list[i].container) || '';
      if (cid && (id.indexOf(cid) === 0 || cid.indexOf(id) === 0)) return list[i];
    }
    return null;
  }

  // 单元格由两个带百分比的文本节点组成（CPU、内存占比），按顺序替换，
  // 只改 nodeValue 不增删节点——React 仍持有这些节点的引用，
  // 一旦我们移除子节点（如 td.textContent=...），React 卸载时 removeChild 会抛错崩页
  function setUsage(td, stat) {
    var cpu = (Number(stat.cpu) || 0).toFixed(2) + '%';
    var memIn = Number(stat.memory && stat.memory.in) || 0;
    var memOut = Number(stat.memory && stat.memory.out) || 0;
    var mem = memOut > 0 ? (memIn / memOut * 100).toFixed(2) + '%' : '-';
    var idx = 0, node;
    var walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, null);
    while ((node = walker.nextNode())) {
      if (node.nodeValue.indexOf('%') < 0) continue;
      var value = idx === 0 ? cpu : mem;
      var next = node.nodeValue.replace(/[\d.]+%/, value);
      if (next !== node.nodeValue) node.nodeValue = next;
      idx++;
    }
  }

  function applyStats(list) {
    var targets = findUsageTargets();
    for (var t = 0; t < targets.length; t++) {
      var idx = targets[t].idx;
      var rows = targets[t].table.querySelectorAll('tbody tr[data-row-key]');
      for (var r = 0; r < rows.length; r++) {
        var tr = rows[r];
        var td = tr.children[idx];
        if (!td || !td.className || td.className.indexOf('ant-table-cell') < 0) continue;
        var stat = findStat(tr.getAttribute('data-row-key') || '', list);
        // 与官方渲染条件一致：memory.out 为 0（已停止/未采集）时保持显示 "-"
        if (stat && stat.memory && Number(stat.memory.out) > 0) setUsage(td, stat);
      }
    }
  }

  // 加载标记 + 一次性失败原因日志，便于确认浏览器跑的是新版脚本
  console.info('[my-panel] container-title.js stats-refresher v4 loaded');
  var lastSkipReason = '';
  function logSkip(reason) {
    if (reason === lastSkipReason) return;
    lastSkipReason = reason;
    console.info('[my-panel] stats refresh skipped: ' + reason);
  }

  function refreshStats() {
    if (document.hidden) return;
    if (findUsageTargets().length === 0) { logSkip('container table not found'); return; }
    apiPost('/common/home/get-stat-list', { follow: false }, function (err, res) {
      if (err || !res || !res.data || !res.data.docker) { logSkip('bad response'); return; }
      lastSkipReason = '';
      applyStats(res.data.docker);
    });
  }

  setInterval(refreshStats, STATS_INTERVAL);
})();
