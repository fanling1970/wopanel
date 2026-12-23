/**
 * wopanel 菜单定制（修复版）
 * 1. 删除「集群」「应用商店」「多服务端」菜单入口；
 * 2. 「操作台」从首页子菜单分离，作为独立菜单项，优先注入顶部横条菜单；
 * 3. 新增「文件管理」菜单项：页内覆盖层（iframe）打开，不离开 SPA，
 *    点击顶部其它菜单或按 ✕ 即可关闭，无需浏览器后退；
 * 4. 侧栏等任何位置的原始「操作台」入口一律隐藏，避免重复。
 */
(function () {
  'use strict';

  var MARK = 'data-mp-custom-item';

  // 需要整体隐藏的菜单标题（中英文），含原始「操作台」入口（由本脚本注入带标记的入口替代）
  var HIDE_TITLES = ['集群', 'Swarm', '应用商店', 'App Store', 'App Stores', '多服务端', 'Servers', '操作台', 'Console'];
  var CONSOLE_TITLES = ['操作台', 'Console'];
  var HOME_TITLES = ['首页', 'Dashboard'];

  var ICON_CONSOLE = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3"/><path d="M13 15h4"/></svg>';
  var ICON_FILES = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  var scriptSrc = (document.currentScript && document.currentScript.src) || '';
  var staticRoot = scriptSrc ? scriptSrc.replace(/custom-menu\.js.*$/, '') : '/dpanel/static/asset/';

  function getItemText(li) {
    var node = li.querySelector('.ant-menu-title-content');
    return ((node || li).textContent || '').trim();
  }

  function roots() {
    return Array.prototype.slice.call(document.querySelectorAll('ul.ant-menu-root'));
  }

  function isVisible(r) {
    return r.offsetParent !== null && r.offsetHeight > 0;
  }

  // 顶部横条菜单：优先 horizontal class，其次矮的可见菜单（顶部条很矮，侧栏很高）
  function horizontalRoot() {
    var vis = roots().filter(isVisible);
    var i;
    for (i = 0; i < vis.length; i++) {
      if (vis[i].className.indexOf('ant-menu-horizontal') >= 0) return vis[i];
    }
    for (i = 0; i < vis.length; i++) {
      if (vis[i].offsetHeight < 150) return vis[i];
    }
    return vis.length ? vis[vis.length - 1] : null;
  }

  function uiBase() {
    var p = window.location.pathname || '';
    var i = p.indexOf('/ui/');
    if (i >= 0) return p.slice(0, i + 3);
    return '/dpanel/ui';
  }

  /* ---------- 文件管理覆盖层（不离开 SPA） ---------- */

  var overlay = null;

  function closeFiles() {
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
  }

  // 兜底覆盖层（原生「目录」按钮不可用时使用）
  function openOverlay() {
    if (overlay) return;
    var hr = horizontalRoot();
    var top = hr ? Math.max(0, Math.round(hr.getBoundingClientRect().bottom)) : 0;
    overlay = document.createElement('div');
    overlay.id = 'mp-files-overlay';
    overlay.style.cssText = 'position:fixed;left:0;right:0;top:' + top + 'px;bottom:0;z-index:2000;background:#f5f5f5;display:flex;flex-direction:column;';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:44px;flex:none;background:#fff;border-bottom:1px solid #f0f0f0;display:flex;align-items:center;gap:12px;padding:0 16px;font-size:15px;font-weight:600;';
    var title = document.createElement('span');
    title.textContent = '文件管理';
    bar.appendChild(title);
    var close = document.createElement('button');
    close.textContent = '✕ 关闭';
    close.style.cssText = 'margin-left:auto;height:30px;padding:0 14px;border:1px solid #d9d9d9;border-radius:6px;background:#fff;cursor:pointer;font-size:13px;';
    close.onclick = closeFiles;
    bar.appendChild(close);
    var iframe = document.createElement('iframe');
    iframe.src = staticRoot + 'files.html';
    iframe.style.cssText = 'border:none;flex:1;width:100%;height:calc(100% - 44px);background:#f5f5f5;';
    overlay.appendChild(bar);
    overlay.appendChild(iframe);
    document.body.appendChild(overlay);
  }

  // SPA 内部发生路由变化时关闭覆盖层（点击顶部其它菜单等）
  var origPush = window.history.pushState;
  var origReplace = window.history.replaceState;
  window.history.pushState = function () {
    origPush.apply(window.history, arguments);
    closeFiles();
  };
  window.history.replaceState = function () {
    origReplace.apply(window.history, arguments);
    closeFiles();
  };
  window.addEventListener('popstate', closeFiles);

  /* ---------- 操作台跳转：统一走 pushState + popstate（已验证可用） ---------- */

  function goConsole() {
    var target = uiBase() + '/home/host';
    try {
      window.history.pushState({}, '', target);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      setTimeout(function () {
        if (window.location.pathname.indexOf('/home/host') < 0) {
          window.location.href = target;
        }
      }, 600);
    } catch (e) {
      window.location.href = target;
    }
  }

  /* ---------- 文件管理：优先触发原生「目录」按钮（原生抽屉，可最大化） ---------- */

  function findDirButton() {
    var els = document.querySelectorAll('button, .ant-btn');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.offsetHeight === 0 && el.offsetWidth === 0) continue;
      if ((el.textContent || '').trim() === '目录') return el;
    }
    return null;
  }

  function openFiles() {
    var btn = findDirButton();
    if (btn) {
      btn.click();
      return;
    }
    // 不在操作台页：先跳过去，再轮询等原生按钮出现
    var target = uiBase() + '/home/host';
    if (window.location.pathname.indexOf('/home/host') < 0) {
      try {
        window.history.pushState({}, '', target);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      } catch (e) {
        window.location.href = target;
      }
    }
    var tries = 0;
    var poll = setInterval(function () {
      tries += 1;
      var b = findDirButton();
      if (b) {
        clearInterval(poll);
        b.click();
      } else if (tries > 25) {
        clearInterval(poll);
        openOverlay();
      }
    }, 200);
  }

  /* ---------- 隐藏不需要的菜单项 ---------- */

  function hideUnwanted(root) {
    var items = root.querySelectorAll('li.ant-menu-item, li.ant-menu-submenu');
    for (var i = 0; i < items.length; i++) {
      var li = items[i];
      if (li.hasAttribute(MARK)) continue;
      if (HIDE_TITLES.indexOf(getItemText(li)) >= 0) li.style.display = 'none';
    }
  }

  /* ---------- 注入菜单项 ---------- */

  function buildItem(key, title, icon) {
    var li = document.createElement('li');
    li.className = 'ant-menu-item';
    li.setAttribute('role', 'menuitem');
    li.setAttribute('tabindex', '-1');
    li.setAttribute(MARK, key);
    li.innerHTML =
      '<span class="anticon" aria-hidden="true">' + icon + '</span>' +
      '<span class="ant-menu-title-content">' + title + '</span>';
    return li;
  }

  function findHomeItem(root) {
    var items = root.querySelectorAll(':scope > li.ant-menu-item, :scope > li.ant-menu-submenu');
    for (var i = 0; i < items.length; i++) {
      if (HOME_TITLES.indexOf(getItemText(items[i])) >= 0) return items[i];
    }
    return null;
  }

  function injectItems(root) {
    var existing = root.querySelectorAll('li[' + MARK + ']');
    if (existing.length === 2) return;
    for (var i = 0; i < existing.length; i++) existing[i].remove();

    var consoleLi = buildItem('console', '操作台', ICON_CONSOLE);
    consoleLi.addEventListener('click', function (event) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      closeFiles();
      goConsole();
    }, true);

    var filesLi = buildItem('files', '文件管理', ICON_FILES);
    filesLi.addEventListener('click', function (event) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      openFiles();
    }, true);

    var home = findHomeItem(root);
    if (home && home.parentNode) {
      home.parentNode.insertBefore(consoleLi, home.nextSibling);
      home.parentNode.insertBefore(filesLi, consoleLi.nextSibling);
    } else {
      root.insertBefore(consoleLi, root.firstChild);
      root.insertBefore(filesLi, consoleLi.nextSibling);
    }
  }

  function apply() {
    if (!document.body) return;
    var rs = roots();
    for (var i = 0; i < rs.length; i++) hideUnwanted(rs[i]);
    var root = horizontalRoot();
    if (root) injectItems(root);
  }

  var timer = null;
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(apply, 200);
  }

  var observer = new MutationObserver(schedule);
  function startObserve() {
    observer.observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) startObserve();
  else document.addEventListener('DOMContentLoaded', startObserve);

  // 路由切换 / 菜单重建后自动重放
  setInterval(apply, 2000);
  apply();
})();
