window.__ModuleLoader__.load({
  id: 'dsh-job-insight',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const SERVICE_ID = 'dsh-job-insight';
    const RUNTIME_ENDPOINT = '/api/job-insight/runtime';
    const FALLBACK_PORT_START = 8787;
    const FALLBACK_PORT_COUNT = 40;
    const NS = 'job-insight';

    const MESSAGES = {
      zh: {
        navLabel: '职业洞察',
        panelTitle: '职业洞察',
        back: '返回对话',
        backTitle: '返回 DSH 对话（保留当前会话）',
        refresh: '刷新',
        refreshTitle: '刷新职业洞察页面',
        openExternal: '独立窗口',
        openExternalTitle: '在独立浏览器窗口中打开职业洞察',
        setup: '初始化向导',
        setupTitle: '打开职业洞察初始化向导',
        iframeTitle: '职业信息洞察',
        serviceStatus: '本机服务状态',
        loadingTitle: '正在打开职业洞察',
        loadingDesc: '正在启动本机服务，请稍候…',
        errorTitle: '暂时无法打开职业洞察',
        retry: '重试',
        errorHint: '可查看日志：%DSH_HOME%/job-insight/service.log',
        'status.ready': '服务已连接',
        'status.loading': '服务启动中',
        'status.error': '服务连接失败',
      },
      en: {
        navLabel: 'Job insight',
        panelTitle: 'Job insight',
        back: 'Back to chat',
        backTitle: 'Return to the DSH conversation without changing the current session',
        refresh: 'Refresh',
        refreshTitle: 'Reload the Job insight view',
        openExternal: 'Open separately',
        openExternalTitle: 'Open Job insight in a separate browser window',
        setup: 'Setup guide',
        setupTitle: 'Open the Job insight setup guide',
        iframeTitle: 'Job insight portal',
        serviceStatus: 'Local service status',
        loadingTitle: 'Opening Job insight',
        loadingDesc: 'Starting the local service, one moment…',
        errorTitle: 'Job insight is not available right now',
        retry: 'Retry',
        errorHint: 'Check the log at %DSH_HOME%/job-insight/service.log',
        'status.ready': 'Service connected',
        'status.loading': 'Service starting',
        'status.error': 'Service unavailable',
      },
    };

    const CSS_TEXT = `
.ji-root {
  display: flex; flex: 1 1 auto; flex-direction: column;
  width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-family: inherit; box-sizing: border-box;
}
.ji-root *, .ji-root *::before, .ji-root *::after { box-sizing: border-box; }
.ji-topbar {
  display: flex; flex: 0 0 auto; align-items: center; flex-wrap: wrap; gap: 8px 10px;
  min-height: 44px; padding: 6px 12px;
  background: var(--dsw-alias-bg-base);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.ji-back, .ji-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 30px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 7px; background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12px; line-height: 1; white-space: nowrap; cursor: pointer;
}
.ji-back { font-weight: 600; background: var(--dsw-alias-bg-layer-1); }
.ji-back:hover, .ji-btn:not(:disabled):hover { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l2); }
.ji-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ji-back:focus-visible, .ji-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;
}
.ji-title {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 13px; font-weight: 600;
}
.ji-status {
  display: inline-flex; align-items: center; gap: 6px;
  color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap;
}
.ji-dot {
  width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto;
  background: var(--dsw-alias-state-idle-primary);
}
.ji-status[data-phase="ready"] .ji-dot { background: var(--dsw-alias-state-success-primary); }
.ji-status[data-phase="error"] .ji-dot { background: var(--dsw-alias-state-error-primary); }
.ji-status[data-phase="loading"] .ji-dot { background: var(--dsw-alias-state-warn-primary); }
.ji-spacer { flex: 1 1 auto; }
.ji-body {
  position: relative; flex: 1 1 auto; min-width: 0; min-height: 0;
  background: var(--dsw-alias-bg-base);
}
.ji-frame {
  display: block; width: 100%; height: 100%; border: 0;
  background: var(--dsw-alias-bg-base);
}
.ji-state {
  position: absolute; inset: 0; z-index: 1; display: flex; align-items: center; justify-content: center;
  padding: 24px; background: var(--dsw-alias-bg-base);
}
.ji-card { width: min(460px, 100%); text-align: center; }
.ji-spinner {
  width: 28px; height: 28px; margin: 0 auto 14px; border-radius: 50%;
  border: 2.5px solid var(--dsw-alias-border-l2);
  border-top-color: var(--dsw-alias-brand-primary);
  animation: ji-spin 0.8s linear infinite;
}
@keyframes ji-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ji-spinner { animation-duration: 1.8s; } }
.ji-state-title { margin: 0 0 8px; font-size: 15px; font-weight: 600; }
.ji-state-desc { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.65; white-space: pre-wrap; }
.ji-state-actions { margin-top: 16px; }
.ji-error-mark {
  display: grid; place-items: center; width: 36px; height: 36px; margin: 0 auto 12px;
  border-radius: 50%; color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2); font-size: 18px; font-weight: 700;
}
@media (max-width: 720px) {
  .ji-topbar { gap: 6px; padding: 6px 8px; }
  .ji-title { font-size: 12px; }
  .ji-status span:last-child { display: none; }
}
`;

    function withTimeoutFetch(url, timeoutMs) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      return Promise.resolve()
        .then(() => fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: ctrl.signal }))
        .then(async (res) => {
          if (!res.ok) return null;
          try { return await res.json(); } catch { return null; }
        })
        .catch(() => null)
        .finally(() => clearTimeout(timer));
    }

    function isSetupHash(hash) {
      return /^#\/setup(?:\?|\/|$)/.test(String(hash || ''));
    }

    let rememberedRoute = '#/';
    try {
      const savedRoute = window.sessionStorage.getItem('dsh-job-insight.route');
      if (typeof savedRoute === 'string' && savedRoute.startsWith('#/') && savedRoute.length < 512 && !isSetupHash(savedRoute)) rememberedRoute = savedRoute;
      else if (typeof savedRoute === 'string' && isSetupHash(savedRoute)) window.sessionStorage.removeItem('dsh-job-insight.route');
    } catch { /* storage may be unavailable */ }

    async function discoverRuntime() {
      const advertised = await withTimeoutFetch(RUNTIME_ENDPOINT, 1600);
      if (advertised && advertised.service === SERVICE_ID) {
        if (advertised.ready && advertised.url) {
          return { phase: 'ready', url: advertised.url, error: '' };
        }
        if (advertised.error) {
          return { phase: 'error', url: '', error: advertised.error };
        }
        return { phase: 'loading', url: '', error: '' };
      }

      // The runtime route is the normal path. Keep a loopback probe as a
      // fallback for hosts without the route; an unrelated service on 8787
      // (for example the standalone portal) is rejected by the service marker.
      for (let i = 0; i < FALLBACK_PORT_COUNT; i++) {
        const port = FALLBACK_PORT_START + i;
        const health = await withTimeoutFetch('http://127.0.0.1:' + port + '/api/health', 320);
        if (health && health.service === SERVICE_ID) {
          return { phase: 'ready', url: 'http://127.0.0.1:' + port, error: '' };
        }
      }
      return { phase: 'loading', url: '', error: '' };
    }

    function JobInsightPanel(props) {
      const t = props.t;
      const [runtime, setRuntime] = React.useState({ phase: 'loading', url: '', error: '' });
      const [frameKey, setFrameKey] = React.useState(0);
      const [retryKey, setRetryKey] = React.useState(0);
      const iframeRef = React.useRef(null);
      const routeRef = React.useRef(rememberedRoute);

      React.useEffect(() => {
        let cancelled = false;
        let timer = null;
        let attempts = 0;

        async function tick() {
          if (cancelled) return;
          attempts += 1;
          const info = await discoverRuntime();
          if (cancelled) return;
          if (info.phase === 'ready') {
            setRuntime(info);
            timer = setTimeout(tick, 8000);
            return;
          }
          if (info.phase === 'error') {
            setRuntime(info);
            timer = setTimeout(tick, 5000);
            return;
          }
          if (attempts > 45) {
            setRuntime({ phase: 'error', url: '', error: '本机服务启动超时，请重试或查看日志。' });
            return;
          }
          setRuntime({ phase: 'loading', url: '', error: '' });
          timer = setTimeout(tick, attempts < 4 ? 250 : 900);
        }

        tick();
        return () => {
          cancelled = true;
          if (timer) clearTimeout(timer);
        };
      }, [retryKey]);

      React.useEffect(() => {
        function onMessage(event) {
          if (!runtime.url || event.origin !== runtime.url) return;
          const frame = iframeRef.current;
          if (!frame || event.source !== frame.contentWindow) return;
          const data = event.data;
          if (!data || data.type !== 'job-insight:route') return;
          const hash = typeof data.hash === 'string' && data.hash.startsWith('#/') && data.hash.length < 512 ? data.hash : '#/';
          // 初始化向导只作为当前会话的手动入口，不写入默认路由记忆，避免下次打开面板仍进入向导。
          if (!isSetupHash(hash)) {
            rememberedRoute = hash;
            try { window.sessionStorage.setItem('dsh-job-insight.route', hash); } catch { /* storage may be unavailable */ }
          }
          routeRef.current = hash;
        }
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
      }, [runtime.url]);

      const openSetup = React.useCallback(() => {
        const frame = iframeRef.current;
        if (!frame || !frame.contentWindow || !runtime.url) return;
        frame.contentWindow.postMessage({ type: 'job-insight:navigate', hash: '#/setup?from=menu' }, runtime.url);
      }, [runtime.url]);

      const message = runtime.error || '';
      const stateTitle = runtime.phase === 'error' ? t('errorTitle') : t('loadingTitle');
      const stateDesc = runtime.phase === 'error' ? message : t('loadingDesc');

      return h('div', { className: 'ji-root', 'data-job-insight-panel': 'true' },
        h('style', null, CSS_TEXT),
        h('div', { className: 'ji-topbar' },
          h('button', {
            type: 'button',
            className: 'ji-back',
            title: t('backTitle'),
            'aria-label': t('backTitle'),
            onClick: () => { if (typeof props.onBack === 'function') props.onBack(); },
          }, '← ', t('back')),
          h('span', { className: 'ji-title' }, t('panelTitle')),
          h('span', {
            className: 'ji-status',
            'data-phase': runtime.phase,
            role: 'status',
            'aria-live': 'polite',
            'aria-label': t('serviceStatus'),
          },
            h('span', { className: 'ji-dot', 'aria-hidden': 'true' }),
            h('span', null, t('status.' + runtime.phase)),
          ),
          h('span', { className: 'ji-spacer', 'aria-hidden': 'true' }),
          h('button', {
            type: 'button',
            className: 'ji-btn',
            title: t('setupTitle'),
            'aria-label': t('setupTitle'),
            disabled: runtime.phase !== 'ready',
            onClick: openSetup,
          }, '⚙ ', t('setup')),
          h('button', {
            type: 'button',
            className: 'ji-btn',
            title: t('refreshTitle'),
            'aria-label': t('refreshTitle'),
            disabled: runtime.phase !== 'ready',
            onClick: () => setFrameKey((value) => value + 1),
          }, '↻ ', t('refresh')),
          h('button', {
            type: 'button',
            className: 'ji-btn',
            title: t('openExternalTitle'),
            'aria-label': t('openExternalTitle'),
            disabled: runtime.phase !== 'ready',
            onClick: () => {
              if (!runtime.url) return;
              const route = routeRef.current && routeRef.current !== '#/' ? routeRef.current : '';
              window.open(runtime.url + '/?embed=dsh' + route, '_blank', 'noopener,noreferrer');
            },
          }, '↗ ', t('openExternal')),
        ),
        h('div', { className: 'ji-body' },
          runtime.phase === 'ready'
            ? h('iframe', {
                key: frameKey,
                ref: iframeRef,
                className: 'ji-frame',
                src: runtime.url + '/?embed=dsh' + (routeRef.current && routeRef.current !== '#/' ? routeRef.current : ''),
                title: t('iframeTitle'),
                allow: 'clipboard-read; clipboard-write; fullscreen',
                allowFullScreen: true,
              })
            : h('div', { className: 'ji-state', role: runtime.phase === 'error' ? 'alert' : 'status' },
                h('div', { className: 'ji-card' },
                  runtime.phase === 'error'
                    ? h('div', { className: 'ji-error-mark', 'aria-hidden': 'true' }, '!')
                    : h('div', { className: 'ji-spinner', 'aria-hidden': 'true' }),
                  h('h2', { className: 'ji-state-title' }, stateTitle),
                  h('p', { className: 'ji-state-desc' }, stateDesc),
                  runtime.phase === 'error'
                    ? h('p', { className: 'ji-state-desc', style: { marginTop: '10px' } }, t('errorHint'))
                    : null,
                  runtime.phase === 'error'
                    ? h('div', { className: 'ji-state-actions' },
                        h('button', {
                          type: 'button',
                          className: 'ji-btn',
                          onClick: () => {
                            setRuntime({ phase: 'loading', url: '', error: '' });
                            setRetryKey((value) => value + 1);
                          },
                        }, t('retry')),
                      )
                    : null,
                ),
              ),
        ),
      );
    }

    function JobInsightIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 20 20', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.55,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
        style: { display: 'block', flex: '0 0 auto' },
      },
        h('rect', { x: 2.75, y: 6.1, width: 14.5, height: 10.1, rx: 2.4 }),
        h('path', { d: 'M7 6.1V4.85A1.85 1.85 0 0 1 8.85 3h2.3A1.85 1.85 0 0 1 13 4.85V6.1' }),
        h('path', { d: 'M5.9 13.1l2.35-2.25 1.83 1.65 3.65-3.6' }),
        h('path', { d: 'M11.75 8.9h2.15v2.15' }),
      );
    }

    function apply(ctx) {
      const locale = ctx.locale;
      ctx.effect(() => locale.register(NS, MESSAGES), 'job-insight: locale dictionaries');
      const t = locale.bind(NS);

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: 'job-insight',
        order: 12,
        label: () => t('navLabel'),
      }, JobInsightIcon));

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: 'job-insight',
        locale: NS,
        inject: () => ({ onBack: () => ctx.layout.selectPanel(null) }),
      }, JobInsightPanel));
    }

    return { inject: ['slots', 'layout', 'locale'], apply };
  },
});
