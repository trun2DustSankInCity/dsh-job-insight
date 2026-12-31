import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const name = 'dsh-job-insight';
// The runtime route and the advertised origin require DSH's web server. On a
// cold start this plugin can be applied before webServer is available, so wait
// for it instead of capturing an undefined service at apply time.
export const inject = ['webServer'];

const SERVICE_ID = 'dsh-job-insight';
const SERVICE_VERSION = '0.7.0';
const SERVICE_PROTOCOL = 2;
const RUNTIME_ROUTE = '/api/job-insight/runtime';
const PORT_TRIES = 40;
const START_TIMEOUT_MS = 20000;
const RESTART_DELAY_MS = 900;
const RETRY_DELAY_MS = 15000;

function serviceDir() {
  return path.join(__dirname, 'service');
}

function logDir() {
  const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh');
  return path.join(home, 'job-insight');
}

function preferredPort() {
  const port = Number(process.env.JOB_INSIGHT_PORT || 8787);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8787;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeService(port, timeoutMs = 700) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/api/health', { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.service !== SERVICE_ID) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function portAvailable(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { server.close(); } catch { /* ignore */ }
      resolve(ok);
    };
    server.once('error', () => finish(false));
    server.listen({ port, host, exclusive: true }, () => finish(true));
  });
}

async function portFree(port) {
  // Check both loopback and the wildcard address: the bundled service binds
  // loopback by default and may bind 0.0.0.0 when LAN access is enabled.
  if (!(await portAvailable(port, '127.0.0.1'))) return false;
  return await portAvailable(port, '0.0.0.0');
}

async function waitForService(port, child, isDisposed, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isDisposed()) return { ok: false, error: 'disposed' };
    if (!child || child.exitCode !== null) {
      return { ok: false, error: '服务进程提前退出（退出码 ' + (child && child.exitCode != null ? child.exitCode : 'unknown') + '）' };
    }
    const health = await probeService(port);
    if (health) return { ok: true, health };
    await delay(220);
  }
  return { ok: false, error: '服务启动超时' };
}

/**
 * Host half: start the bundled job-insight service on the first free port and
 * advertise the actual port to the browser half through a same-origin DSH route.
 * The browser half owns only a native main-panel view; it never mounts overlays.
 */
export function apply(ctx) {
  const controlToken = crypto.randomBytes(24).toString('hex');
  const runtime = {
    ready: false,
    starting: true,
    port: 0,
    url: '',
    pid: 0,
    error: '',
    startedAt: null,
  };

  const webServer = ctx.get('webServer');
  // getOrigin() throws until the web server has finished listening. The plugin
  // is applied before that point, so resolve the origin lazily when spawning.
  const getWebServerOrigin = () => {
    if (!webServer || typeof webServer.getOrigin !== 'function') return '';
    try { return String(webServer.getOrigin() || '').replace(/\/$/, ''); } catch { return ''; }
  };
  if (webServer && typeof webServer.register === 'function') {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: RUNTIME_ROUTE,
      // The client fetches this route with a plain same-origin fetch, without
      // DSH's internal auth headers. It only advertises the loopback service
      // port/readiness state, so anonymous access is intentional.
      auth: 'anonymous',
      resource: async () => new Response(JSON.stringify({
        service: SERVICE_ID,
        version: SERVICE_VERSION,
        protocol: SERVICE_PROTOCOL,
        ...runtime,
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      }),
    }), 'job-insight: runtime info route');
  } else {
    console.warn('[job-insight] webServer is unavailable; the panel will fall back to loopback discovery');
  }

  ctx.effect(() => {
    let disposed = false;
    let child = null;
    let restartTimer = null;
    let launching = false;
    const dir = logDir();
    const logPath = path.join(dir, 'service.log');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }

    const log = (msg) => {
      const line = '[' + new Date().toISOString() + '] ' + msg + '\n';
      try { fs.appendFileSync(logPath, line); } catch { /* ignore */ }
      try { console.log('[job-insight] ' + msg); } catch { /* ignore */ }
    };

    function scheduleLaunch(ms) {
      if (disposed) return;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        launch();
      }, ms);
    }

    async function launch() {
      if (disposed || launching) return;
      launching = true;
      try {
        const entry = path.join(serviceDir(), 'index.js');
        if (!fs.existsSync(entry)) {
          runtime.starting = false;
          runtime.error = '插件服务入口不存在：' + entry;
          log(runtime.error);
          return;
        }

        const startPort = preferredPort();
        let lastError = '';
        for (let offset = 0; offset < PORT_TRIES; offset++) {
          if (disposed) return;
          const port = startPort + offset;
          if (port > 65535) break;
          if (!(await portFree(port))) continue;
          if (disposed) return;

          runtime.starting = true;
          runtime.ready = false;
          runtime.error = '';
          log('starting bundled service, trying 127.0.0.1:' + port);

          let c;
          try {
            c = spawn(process.execPath, [entry], {
              cwd: serviceDir(),
              env: {
                ...process.env,
                ELECTRON_RUN_AS_NODE: '1',
                PORT: String(port),
                CLIENT_DIST: path.join(serviceDir(), 'portal-dist'),
                JOB_INSIGHT_SERVICE_ID: SERVICE_ID,
                JOB_INSIGHT_VERSION: SERVICE_VERSION,
                JOB_INSIGHT_ALLOWED_ORIGIN: getWebServerOrigin(),
                JOB_INSIGHT_CONTROL_TOKEN: controlToken,
              },
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
          } catch (e) {
            lastError = '无法启动服务进程：' + (e && e.message ? e.message : String(e));
            log(lastError);
            continue;
          }

          child = c;
          if (c.stdout) c.stdout.on('data', (d) => { try { fs.appendFileSync(logPath, d); } catch { /* ignore */ } });
          if (c.stderr) c.stderr.on('data', (d) => { try { fs.appendFileSync(logPath, d); } catch { /* ignore */ } });
          c.once('error', (e) => {
            lastError = '服务进程错误：' + (e && e.message ? e.message : String(e));
            log(lastError);
            if (child === c) child = null;
          });
          c.once('exit', (code, signal) => {
            log('service exited code=' + code + ' signal=' + signal);
            if (child !== c) return;
            child = null;
            const wasReady = runtime.ready;
            runtime.ready = false;
            runtime.starting = true;
            runtime.port = 0;
            runtime.url = '';
            runtime.pid = 0;
            if (!disposed && wasReady) {
              runtime.error = '';
              log('service exited unexpectedly; scheduling restart');
              scheduleLaunch(RESTART_DELAY_MS);
            }
          });

          const started = await waitForService(port, c, () => disposed, START_TIMEOUT_MS);
          if (started.ok) {
            if (disposed) {
              try { c.kill(); } catch { /* ignore */ }
              return;
            }
            runtime.ready = true;
            runtime.starting = false;
            runtime.port = port;
            runtime.url = 'http://127.0.0.1:' + port;
            runtime.pid = c.pid || 0;
            runtime.error = '';
            runtime.startedAt = new Date().toISOString();
            log('service ready at ' + runtime.url + ' pid=' + runtime.pid + ' db=' + (started.health.db || 'unknown'));
            return;
          }

          lastError = '端口 ' + port + ' 启动失败：' + (started.error || '未知原因');
          log(lastError);
          if (child === c) {
            // Detach the failed attempt before killing it so its exit handler
            // does not schedule a competing restart while this loop continues.
            child = null;
            try { c.kill(); } catch { /* ignore */ }
          }
        }

        if (!disposed) {
          runtime.ready = false;
          runtime.starting = false;
          runtime.port = 0;
          runtime.url = '';
          runtime.error = '未能在 ' + startPort + '-' + Math.min(65535, startPort + PORT_TRIES - 1) + ' 找到可用端口并启动服务。' + (lastError ? ' ' + lastError : '');
          log(runtime.error);
          scheduleLaunch(RETRY_DELAY_MS);
        }
      } finally {
        launching = false;
      }
    }

    launch();

    return () => {
      disposed = true;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      const servicePort = runtime.port;
      runtime.ready = false;
      runtime.starting = false;
      runtime.port = 0;
      runtime.url = '';
      runtime.pid = 0;
      if (child) {
        const c = child;
        child = null;
        log('stopping service with plugin lifecycle');
        (async () => {
          if (c.exitCode !== null) return;
          let exited = false;
          c.once('exit', () => { exited = true; });
          if (servicePort) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 1200);
            try {
              await fetch('http://127.0.0.1:' + servicePort + '/__job_insight/shutdown', {
                method: 'POST',
                headers: { 'x-job-insight-token': controlToken },
                signal: ctrl.signal,
              });
            } catch { /* fall through to process kill */ }
            finally { clearTimeout(timer); }
          }
          const deadline = Date.now() + 1800;
          while (!exited && c.exitCode === null && Date.now() < deadline) await delay(80);
          if (c.exitCode === null) {
            try { c.kill(); } catch { /* ignore */ }
          }
          log('service stopped with plugin lifecycle');
        })();
      }
    };
  }, 'job-insight: local service lifecycle');
}
