(function () {
  var root = document.documentElement;
  root.setAttribute('data-dsh-embed', '1');

  function notifyRoute() {
    if (window.parent === window) return;
    try {
      window.parent.postMessage({
        type: 'job-insight:route',
        hash: window.location.hash || '#/',
      }, '*');
    } catch (e) { /* parent may be unavailable */ }
  }

  function addSetupLink() {
    // The embedded DSH panel already has a Setup guide button in its native
    // toolbar. Only a top-level window opened with ?embed=dsh needs its own.
    if (window.parent !== window) return;
    var right = document.querySelector('.app-header .header-right');
    if (!right || right.querySelector('.dsh-embed-setup')) return;
    var link = document.createElement('a');
    link.className = 'dsh-embed-setup';
    link.href = '#/setup?from=menu';
    link.textContent = '初始化向导';
    link.title = '打开职业洞察初始化向导';
    right.insertBefore(link, right.firstChild);
  }

  window.addEventListener('hashchange', notifyRoute);
  window.addEventListener('load', function () { notifyRoute(); addSetupLink(); });
  setTimeout(function () { notifyRoute(); addSetupLink(); }, 0);
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(addSetupLink).observe(root, { childList: true, subtree: true });
  }

  window.addEventListener('message', function (event) {
    if (!event || !event.data || event.source !== window.parent) return;
    if (event.data.type !== 'job-insight:navigate') return;
    var hash = event.data.hash;
    if (typeof hash === 'string' && hash.indexOf('#/') === 0) window.location.hash = hash;
  });
})();
