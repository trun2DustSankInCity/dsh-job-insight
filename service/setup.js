import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import https from 'node:https';
import http from 'node:http';
import { spawn, spawnSync, execFile } from 'node:child_process';

const MONGO_PORT = 27017;
const MONGO_URI = 'mongodb://127.0.0.1:27017/job_data';
const MONGO_VERSION = '8.0.40';
const MONGO_ZIP = 'mongodb-windows-x86_64-' + MONGO_VERSION + '.zip';
const MONGO_ZIP_URL = 'https://fastdl.mongodb.org/windows/' + MONGO_ZIP;
const MONGO_SHA_URL = MONGO_ZIP_URL + '.sha256';

const jobs = new Map();

function dataRoot() {
  const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh');
  return path.join(home, 'job-insight');
}
function configPath() { return process.env.JOB_INSIGHT_CONFIG || path.join(dataRoot(), 'config.json'); }
export function getConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')) || {}; } catch { return {}; }
}
export function saveConfig(patch) {
  const cur = getConfig();
  const next = { ...cur, ...patch };
  try { fs.mkdirSync(path.dirname(configPath()), { recursive: true }); fs.writeFileSync(configPath(), JSON.stringify(next, null, 2), 'utf8'); } catch (e) { /* ignore */ }
  return next;
}

// 初始化向导的一次性确认状态：新用户未确认前默认进入向导；已确认或旧版本已完成采集确认的用户默认进入数据总览。
function setupConfirmedState(cfg = getConfig()) {
  if (cfg.setupConfirmed === true) return { setupConfirmed: true, setupConfirmedAt: cfg.setupConfirmedAt || null, legacy: false };
  if (cfg.setupConfirmed === undefined && cfg.collectionConsent === true) {
    return { setupConfirmed: true, setupConfirmedAt: cfg.setupConfirmedAt || null, legacy: true };
  }
  return { setupConfirmed: false, setupConfirmedAt: cfg.setupConfirmedAt || null, legacy: false };
}

function tcpProbe(port, host = '127.0.0.1', timeoutMs = 900) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    let done = false;
    const finish = (ok) => { if (done) return; done = true; try { socket.destroy(); } catch { /* ignore */ } resolve(ok); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function findMongodExe() {
  const cfg = getConfig();
  const candidates = [];
  if (cfg.mongoExe) candidates.push(cfg.mongoExe);
  if (process.env.MONGOD_PATH) candidates.push(process.env.MONGOD_PATH);
  try {
    const r = spawnSync('where', ['mongod'], { encoding: 'utf8', windowsHide: true, timeout: 2500 });
    if (r.status === 0) for (const line of String(r.stdout || '').split(/\r?\n/)) if (line.trim()) candidates.push(line.trim());
  } catch { /* ignore */ }
  for (const c of ['D:\\mongoDB\\bin\\mongod.exe', 'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe', 'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe']) candidates.push(c);
  for (const p of candidates) { try { if (p && fs.existsSync(p)) return p; } catch { /* ignore */ } }
  return '';
}

function getPythonInfo() {
  let cmd = 'python';
  let r = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
  if (r.error || r.status !== 0) {
    const r2 = spawnSync('py', ['-3', '--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    if (!r2.error && r2.status === 0) { cmd = 'py'; r = r2; } else {
      return { found: false, command: '', version: '', ok: false, missing: ['python'], message: '未检测到可用的 Python，请安装 Python 3.11 或更高版本并勾选 Add to PATH。' };
    }
  }
  const version = String((r.stdout || r.stderr || '')).trim();
  const checkArgs = ['-c', 'import importlib.util,json;print(json.dumps({k: bool(importlib.util.find_spec(m)) for k,m in [("pypdf","pypdf"),("pdfminer","pdfminer"),("docx","docx"),("requests","requests"),("playwright","playwright"),("openai","openai"),("pymongo","pymongo"),("bs4","bs4"),("chromadb","chromadb"),("sentence_transformers","sentence_transformers")]}))'];
  const args = cmd === 'py' ? ['-3', ...checkArgs] : checkArgs;
  const r2 = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 8000 });
  let missing = [];
  if (r2.status === 0) {
    try { const o = JSON.parse(String(r2.stdout || '{}').trim().split(/\r?\n/).pop()); missing = Object.keys(o).filter(k => !o[k]); } catch { missing = []; }
  }
  return { found: true, command: cmd, version, ok: missing.length === 0, missing, packages: ['pypdf', 'pdfminer.six', 'python-docx', 'requests', 'playwright'].filter(p => (p === 'pypdf' ? missing.includes('pypdf') : p === 'pdfminer.six' ? missing.includes('pdfminer') : p === 'python-docx' ? missing.includes('docx') : missing.includes(p))) };
}

function getHardwareInfo() {
  const cpus = os.cpus() || [];
  const totalMemGB = +(os.totalmem() / 1024 ** 3).toFixed(1);
  const freeMemGB = +(os.freemem() / 1024 ** 3).toFixed(1);
  const gpus = [];
  // nvidia-smi first (accurate VRAM)
  try {
    const r = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    if (r.status === 0 && r.stdout) {
      for (const line of String(r.stdout).split(/\r?\n/)) {
        const [name, vram] = line.split(',').map(s => (s || '').trim());
        if (name) gpus.push({ name, vramGB: vram ? +(Number(vram) / 1024).toFixed(1) : 0, source: 'nvidia-smi' });
      }
    }
  } catch { /* ignore */ }
  if (!gpus.length) {
    try {
      const ps = 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress';
      const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      if (r.status === 0 && r.stdout) {
        let arr = JSON.parse(String(r.stdout).trim());
        if (!Array.isArray(arr)) arr = [arr];
        for (const g of arr) {
          if (!g || !g.Name) continue;
          let bytes = Number(g.AdapterRAM || 0);
          if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
          // AdapterRAM is uint32 and overflows for >=4GB cards; cap at 4GB marker
          const vramGB = bytes ? +(bytes / 1024 ** 3).toFixed(1) : 0;
          gpus.push({ name: g.Name, vramGB: Math.min(vramGB, 4.0), source: 'wmi' });
        }
      }
    } catch { /* ignore */ }
  }
  let diskFreeGB = 0;
  try { const st = fs.statfsSync(path.parse(process.cwd()).root || 'C:\\'); diskFreeGB = +((st.bavail * st.bsize) / 1024 ** 3).toFixed(1); } catch { /* ignore */ }
  const maxVram = gpus.reduce((m, g) => Math.max(m, Number(g.vramGB) || 0), 0);
  let tier = 'not_recommended', label = '不推荐本地模型，建议直接使用 DeepSeek API', models = [];
  const reasons = [];
  if (maxVram >= 16 && totalMemGB >= 32) {
    tier = 'high'; label = '可流畅运行 14B 级量化模型，或 8B 高上下文'; models = ['qwen3:14b', 'qwen3:8b'];
    reasons.push('显存 ≥ 16GB 且内存 ≥ 32GB');
  } else if (maxVram >= 8 && totalMemGB >= 16) {
    tier = 'recommended'; label = '推荐 7B-8B 量化模型（如 qwen3:8b）'; models = ['qwen3:8b'];
    reasons.push('显存 ≥ 8GB 且内存 ≥ 16GB');
  } else if (maxVram >= 6 && totalMemGB >= 16) {
    tier = 'light'; label = '可运行 3B-4B 级量化模型（能力有限，速度尚可）'; models = ['qwen3:4b'];
    reasons.push('显存 6-8GB 且内存 ≥ 16GB');
  } else if (totalMemGB >= 16) {
    tier = 'cpu_only'; label = '没有足够显存，仅建议小模型或直接用 API'; models = ['qwen3:1.7b'];
    reasons.push('显存不足 6GB，CPU 推理速度较慢');
  } else {
    tier = 'not_recommended'; label = '硬件资源不足，不建议安装本地模型'; models = [];
    reasons.push('内存低于 16GB 或缺少可用显卡');
  }
  if (diskFreeGB && diskFreeGB < 20) reasons.push('磁盘剩余空间偏小（小于 20GB），安装模型前请先清理空间');
  return {
    cpu: { model: (cpus[0] && cpus[0].model ? String(cpus[0].model).trim() : 'Unknown'), cores: cpus.length },
    memory: { totalGB: totalMemGB, freeGB: freeMemGB },
    gpus, maxVramGB: maxVram, diskFreeGB,
    recommendation: { tier, label, models, reasons, needApiFallback: tier === 'not_recommended' || tier === 'cpu_only' },
    note: '以上为本地规则推荐，不调用大模型；本地模型为可选项，可随时只用 DeepSeek API。',
  };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', d => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}
function httpGetText(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'job-insight-setup/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(httpGetText(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => resolve(data));
    });
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
function downloadFile(url, dest, onProgress, redirects = 5) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'job-insight-setup/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), dest, onProgress, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const total = Number(res.headers['content-length'] || 0);
      let downloaded = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (chunk) => { downloaded += chunk.length; if (onProgress) onProgress(downloaded, total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve({ downloaded, total })));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(60000, () => req.destroy(new Error('download timeout')));
    req.on('error', reject);
  });
}
function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message || err).slice(0, 500)));
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
function lanUrls(port) {
  const out = [];
  const ifaces = os.networkInterfaces() || {};
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info && info.family === 'IPv4' && !info.internal && info.address && !info.address.startsWith('169.254.')) {
        out.push('http://' + info.address + ':' + port + '/#/');
      }
    }
  }
  return [...new Set(out)];
}

function makeJob(type) {
  const id = crypto.randomUUID();
  const job = { id, type, status: 'running', phase: 'starting', message: '', progress: { downloaded: 0, total: 0, percent: 0 }, logs: [], result: null, error: '', startedAt: new Date().toISOString(), finishedAt: null };
  jobs.set(id, job);
  return job;
}
function pushJobLog(job, msg) { job.logs.push(new Date().toISOString().slice(11, 19) + ' ' + msg); if (job.logs.length > 200) job.logs.shift(); }

async function waitPort(port, tries = 40, intervalMs = 500) {
  for (let i = 0; i < tries; i++) {
    if (await tcpProbe(port, '127.0.0.1', 800)) return true;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return false;
}

async function installMongoJob(job, targetDir) {
  const dir = path.resolve(targetDir);
  const downloads = path.join(dataRoot(), 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  const zipPath = path.join(downloads, MONGO_ZIP);
  pushJobLog(job, '安装目录：' + dir);
  pushJobLog(job, '下载源：' + MONGO_ZIP_URL);
  job.phase = 'downloading';
  job.message = '正在下载 MongoDB 官方安装包（约 810MB）...';
  let needDownload = true;
  if (fs.existsSync(zipPath) && fs.statSync(zipPath).size > 100 * 1024 * 1024) {
    needDownload = false;
    job.progress.percent = 100;
    pushJobLog(job, '检测到已下载的安装包，跳过下载');
  }
  if (needDownload) {
    const part = zipPath + '.part';
    await downloadFile(MONGO_ZIP_URL, part, (downloaded, total) => {
      job.progress.downloaded = downloaded; job.progress.total = total;
      job.progress.percent = total ? Math.min(99, Math.round(downloaded / total * 100)) : 0;
    });
    fs.renameSync(part, zipPath);
  }
  job.progress.percent = 100;
  job.phase = 'verifying';
  job.message = '正在校验 SHA256...';
  try {
    const shaText = (await httpGetText(MONGO_SHA_URL)).trim();
    const expected = (shaText.split(/\s+/)[0] || '').toLowerCase();
    const actual = (await sha256File(zipPath)).toLowerCase();
    pushJobLog(job, 'SHA256 ' + (expected === actual ? '校验通过' : '不匹配'));
    if (expected && expected !== actual) throw new Error('SHA256 校验失败，安装包可能不完整，请重试');
  } catch (e) {
    pushJobLog(job, 'SHA256 校验跳过或失败：' + e.message);
    if (/校验失败/.test(e.message)) throw e;
  }
  job.phase = 'extracting';
  job.message = '正在解压安装包...';
  const tmpExtract = path.join(dataRoot(), 'mongo-extract-' + Date.now());
  fs.mkdirSync(tmpExtract, { recursive: true });
  await runCmd('tar', ['-xf', zipPath, '-C', tmpExtract]);
  let srcRoot = tmpExtract;
  const entries = fs.readdirSync(tmpExtract, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) srcRoot = path.join(tmpExtract, entries[0].name);
  const srcExe = path.join(srcRoot, 'bin', 'mongod.exe');
  if (!fs.existsSync(srcExe)) throw new Error('解压后没有找到 bin/mongod.exe');
  fs.cpSync(srcRoot, dir, { recursive: true, force: true });
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  const exe = path.join(dir, 'bin', 'mongod.exe');
  const dbPath = path.join(dir, 'data', 'db');
  const logPath = path.join(dir, 'log', 'mongod.log');
  fs.mkdirSync(dbPath, { recursive: true });
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const cfgPath = path.join(dir, 'mongod.cfg');
  const cfgText = 'storage:\n  dbPath: "' + dbPath.replace(/\\/g, '/') + '"\nsystemLog:\n  destination: file\n  path: "' + logPath.replace(/\\/g, '/') + '"\n  logAppend: true\nnet:\n  port: ' + MONGO_PORT + '\n  bindIp: 127.0.0.1\n';
  fs.writeFileSync(cfgPath, cfgText, 'utf8');
  pushJobLog(job, '已写入配置：' + cfgPath);
  job.phase = 'starting';
  job.message = '正在启动 MongoDB...';
  if (await tcpProbe(MONGO_PORT)) {
    pushJobLog(job, '检测到 27017 已有 MongoDB 在运行，直接使用现有实例');
  } else {
    const child = spawn(exe, ['--config', cfgPath], { detached: true, stdio: 'ignore', windowsHide: true, cwd: dir });
    child.unref();
    if (!(await waitPort(MONGO_PORT, 40, 500))) {
      throw new Error('MongoDB 启动超时，可能被防火墙/杀毒软件拦截，或端口 27017 被占用。日志：' + logPath);
    }
  }
  saveConfig({ mongoExe: exe, mongoDir: dir, mongoCfg: cfgPath, mongoUri: MONGO_URI, mongoVersion: MONGO_VERSION, mongoInstalledAt: new Date().toISOString() });
  job.result = { exe, dir, cfgPath, uri: MONGO_URI, version: MONGO_VERSION };
  pushJobLog(job, 'MongoDB 已启动并连通：' + MONGO_URI);
}

function findOllamaExe() {
  const cfg = getConfig();
  const cands = [];
  if (cfg.ollamaExe) cands.push(cfg.ollamaExe);
  try { const r = spawnSync('where', ['ollama'], { encoding: 'utf8', windowsHide: true, timeout: 2500 }); if (r.status === 0) for (const l of String(r.stdout || '').split(/\r?\n/)) if (l.trim()) cands.push(l.trim()); } catch { /* ignore */ }
  if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
  cands.push('C:\\Program Files\\Ollama\\ollama.exe');
  for (const x of cands) { try { if (x && fs.existsSync(x)) return x; } catch { /* ignore */ } }
  return '';
}
async function ollamaReachable() {
  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 1500);
    try { const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: ctrl.signal }); if (!r.ok) return null; return await r.json(); }
    finally { clearTimeout(t); }
  } catch { return null; }
}
function localModelStatus() {
  const cfg = getConfig();
  return { found: Boolean(findOllamaExe()), exe: findOllamaExe(), saved: cfg.localModel || null, models: [] };
}

export function registerSetupRoutes(app) {
  app.get('/api/setup/state', (req, res) => {
    try {
      const state = setupConfirmedState(getConfig());
      res.json({ ok: true, ...state });
    } catch (e) { res.status(500).json({ error: 'setup_state_failed', message: e.message }); }
  });
  app.post('/api/setup/confirm', (req, res) => {
    try {
      const now = new Date().toISOString();
      const saved = saveConfig({ setupConfirmed: true, setupConfirmedAt: now });
      res.json({ ok: true, setupConfirmed: true, setupConfirmedAt: saved.setupConfirmedAt || now, legacy: false });
    } catch (e) { res.status(500).json({ error: 'setup_confirm_failed', message: e.message }); }
  });
  app.get('/api/setup/status', async (req, res) => {
    try {
      const cfg = getConfig();
      const confirmed = setupConfirmedState(cfg);
      const running = await tcpProbe(MONGO_PORT);
      const exe = findMongodExe();
      res.json({ ok: true, ...confirmed, mongodb: { ready: running, port: MONGO_PORT, uri: MONGO_URI, exe: exe || cfg.mongoExe || '', dataDir: cfg.mongoDir || '', version: cfg.mongoVersion || '', download: { version: MONGO_VERSION, url: MONGO_ZIP_URL, sizeMB: 773 } }, python: getPythonInfo(), configPath: configPath() });
    } catch (e) { res.status(500).json({ error: 'setup_status_failed', message: e.message }); }
  });
  app.get('/api/setup/hardware', (req, res) => {
    try { res.json({ ok: true, hardware: getHardwareInfo() }); } catch (e) { res.status(500).json({ error: 'setup_hardware_failed', message: e.message }); }
  });
  app.get('/api/setup/python', (req, res) => {
    try { res.json({ ok: true, python: getPythonInfo() }); } catch (e) { res.status(500).json({ error: 'setup_python_failed', message: e.message }); }
  });
  app.get('/api/setup/network', (req, res) => {
    const cfg = getConfig();
    const enabled = cfg.lanAccess === true;
    res.json({ ok: true, enabled, port: Number(process.env.PORT || 8787), urls: enabled ? lanUrls(Number(process.env.PORT || 8787)) : [] });
  });
  app.post('/api/setup/network', async (req, res) => {
    try {
      const enabled = Boolean(req.body && req.body.enabled);
      saveConfig({ lanAccess: enabled });
      const port = Number(process.env.PORT || 8787);
      res.json({ ok: true, enabled, port, urls: enabled ? lanUrls(port) : [], message: enabled ? '已开启局域网访问' : '已关闭局域网访问' });
      // Rebind after the response has left the old listener. Keeping the HTTP
      // port closed to other interfaces is the default and is restored here
      // when LAN access is switched off.
      res.once('finish', () => {
        setTimeout(() => {
          if (typeof app.locals.applyListen !== 'function') return;
          app.locals.applyListen(enabled ? '0.0.0.0' : '127.0.0.1')
            .catch((e) => console.error('[job-insight] relisten failed:', e.message));
        }, 40);
      });
    } catch (e) { res.status(500).json({ error: 'network_setting_failed', message: e.message }); }
  });
  app.get('/api/setup/local-model', async (req, res) => {
    try {
      const st = localModelStatus();
      const tags = await ollamaReachable();
      st.running = Boolean(tags);
      st.models = tags && Array.isArray(tags.models) ? tags.models.map(m => m.name) : [];
      res.json({ ok: true, localModel: st });
    } catch (e) { res.status(500).json({ error: 'local_model_status_failed', message: e.message }); }
  });
  app.post('/api/setup/local-model/skip', (req, res) => {
    try { saveConfig({ localModel: { mode: 'api', installed: false, savedAt: new Date().toISOString() } }); res.json({ ok: true, mode: 'api' }); }
    catch (e) { res.status(500).json({ error: 'local_model_skip_failed', message: e.message }); }
  });
  app.post('/api/setup/local-model/install', (req, res) => {
    const model = String((req.body && req.body.model) || '').trim();
    if (!/^[A-Za-z0-9._:/-]{2,60}$/.test(model)) return res.status(400).json({ error: 'invalid_model', message: '请选择推荐的本地模型' });
    const job = makeJob('local-model-install');
    res.json({ ok: true, jobId: job.id });
    (async () => {
      try {
        let exe = findOllamaExe();
        if (!exe) {
          job.phase = 'downloading'; job.message = '正在下载 Ollama 官方安装包...'; job.progress = { downloaded: 0, total: 0, percent: 0 };
          const dl = path.join(dataRoot(), 'downloads'); fs.mkdirSync(dl, { recursive: true });
          const installer = path.join(dl, 'OllamaSetup.exe');
          if (!fs.existsSync(installer) || fs.statSync(installer).size < 50 * 1024 * 1024) {
            await downloadFile('https://ollama.com/download/OllamaSetup.exe', installer, (d, t) => { job.progress.downloaded = d; job.progress.total = t; job.progress.percent = t ? Math.min(99, Math.round(d / t * 100)) : 0; });
          }
          job.progress.percent = 100;
          job.phase = 'installing'; job.message = '正在静默安装 Ollama（仅当前用户）...';
          await runCmd(installer, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], { timeout: 5 * 60 * 1000 });
          for (let i = 0; i < 20 && !exe; i++) { await new Promise(r => setTimeout(r, 1000)); exe = findOllamaExe(); }
          if (!exe) throw new Error('Ollama 安装后未找到 ollama.exe，请手动安装 https://ollama.com/download');
        }
        saveConfig({ ollamaExe: exe });
        let tags = await ollamaReachable();
        if (!tags) {
          job.phase = 'starting'; job.message = '正在启动 Ollama...';
          try { const ch = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }); ch.unref(); } catch { /* ignore */ }
          for (let i = 0; i < 30 && !tags; i++) { await new Promise(r => setTimeout(r, 1000)); tags = await ollamaReachable(); }
          if (!tags) throw new Error('Ollama 启动超时，请手动打开 Ollama 后重试');
        }
        job.phase = 'pulling'; job.message = '正在下载本地模型 ' + model + '（体积较大，请耐心等待）...';
        await new Promise((resolve, reject) => {
          const child = spawn(exe, ['pull', model], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          const onData = (d) => { const s = d.toString('utf8'); for (const line of s.split(/\r?\n/)) { if (line.trim()) { pushJobLog(job, line.trim().slice(0, 300)); job.message = '正在下载模型：' + line.trim().slice(0, 120); } } };
          child.stdout.on('data', onData); child.stderr.on('data', onData);
          child.on('error', reject);
          child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('ollama pull 退出码 ' + code)));
        });
        saveConfig({ localModel: { mode: 'local', model, installed: true, exe, installedAt: new Date().toISOString() } });
        job.result = { model, exe }; pushJobLog(job, '本地模型安装完成：' + model);
      } catch (e) { throw e; }
    })().then(() => { job.status = 'done'; job.phase = 'done'; job.message = '本地模型安装完成'; job.finishedAt = new Date().toISOString(); })
      .catch((e) => { job.status = 'error'; job.phase = 'error'; job.error = e.message; job.message = '本地模型安装失败：' + e.message; job.finishedAt = new Date().toISOString(); pushJobLog(job, '错误：' + e.message); });
  });
  app.get('/api/setup/firewall', (req, res) => {
    try {
      const port = Number(process.env.PORT || 8787);
      const r = spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=Job Insight Portal'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const out = String((r.stdout || '') + (r.stderr || ''));
      const exists = r.status === 0 && /Job Insight Portal/i.test(out);
      res.json({ ok: true, port, ruleExists: exists, command: 'netsh advfirewall firewall add rule name="Job Insight Portal" dir=in action=allow protocol=TCP localport=' + port + ' profile=private' });
    } catch (e) { res.status(500).json({ error: 'firewall_check_failed', message: e.message }); }
  });
  app.post('/api/setup/firewall/add', async (req, res) => {
    try {
      const port = Number(process.env.PORT || 8787);
      const args = ['advfirewall', 'firewall', 'add', 'rule', 'name=Job Insight Portal', 'dir=in', 'action=allow', 'protocol=TCP', 'localport=' + port, 'profile=private'];
      let out = '';
      try { const r = await runCmd('netsh', args); out = r.stdout || r.stderr || ''; } catch (e) { out = e.message; }
      const ok = !/requires elevation|需要提升|Access is denied|拒绝访问/i.test(out);
      res.json({ ok, message: ok ? '已添加 Windows 防火墙规则（仅专用网络，端口 ' + port + '）' : '添加防火墙规则需要管理员权限，请右键以管理员身份运行命令行执行手动命令。', command: 'netsh advfirewall firewall add rule name="Job Insight Portal" dir=in action=allow protocol=TCP localport=' + port + ' profile=private', detail: out.slice(0, 300) });
    } catch (e) { res.status(500).json({ error: 'firewall_add_failed', message: e.message }); }
  });
  app.post('/api/setup/mongo/install', (req, res) => {
    const dir = String((req.body && req.body.dir) || '').trim();
    if (!dir || !/^[A-Za-z]:[\\/]/.test(dir)) return res.status(400).json({ error: 'invalid_dir', message: '请填写带盘符的绝对安装路径，例如 D:\\MongoDB' });
    const job = makeJob('mongo-install');
    res.json({ ok: true, jobId: job.id });
    installMongoJob(job, dir).then(() => {
      job.status = 'done'; job.phase = 'done'; job.message = 'MongoDB 安装并启动完成'; job.finishedAt = new Date().toISOString();
      try { if (typeof app.locals.onMongoStarted === 'function') app.locals.onMongoStarted(MONGO_URI); } catch { /* ignore */ }
    }).catch((e) => {
      job.status = 'error'; job.phase = 'error'; job.error = e.message; job.message = '安装失败：' + e.message; job.finishedAt = new Date().toISOString();
      pushJobLog(job, '错误：' + e.message);
    });
  });
  app.get('/api/setup/job/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'job_not_found' });
    res.json({ ok: true, job });
  });
  app.post('/api/setup/mongo/start', async (req, res) => {
    try {
      const cfg = getConfig();
      if (await tcpProbe(MONGO_PORT)) return res.json({ ok: true, running: true, message: 'MongoDB 已在运行' });
      const exe = cfg.mongoExe || findMongodExe();
      if (!exe || !fs.existsSync(exe)) return res.status(400).json({ error: 'mongo_not_installed', message: '未找到 MongoDB，请先使用向导安装。' });
      const args = cfg.mongoCfg && fs.existsSync(cfg.mongoCfg) ? ['--config', cfg.mongoCfg] : ['--dbpath', path.join(cfg.mongoDir || path.dirname(exe), 'data', 'db'), '--port', String(MONGO_PORT), '--bind_ip', '127.0.0.1'];
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: cfg.mongoDir || path.dirname(exe) });
      child.unref();
      const up = await waitPort(MONGO_PORT, 30, 500);
      if (up && typeof app.locals.onMongoStarted === 'function') app.locals.onMongoStarted(MONGO_URI).catch(() => {});
      res.json({ ok: true, running: up, message: up ? 'MongoDB 已启动' : '等待 MongoDB 启动超时' });
    } catch (e) { res.status(500).json({ error: 'mongo_start_failed', message: e.message }); }
  });
  app.post('/api/setup/mongo/test', async (req, res) => {
    try {
      const ready = await tcpProbe(MONGO_PORT);
      if (ready && typeof app.locals.onMongoStarted === 'function') app.locals.onMongoStarted(MONGO_URI).catch(() => {});
      res.json({ ok: true, ready, message: ready ? '连接成功' : '无法连接 127.0.0.1:27017' });
    } catch (e) { res.status(500).json({ error: 'mongo_test_failed', message: e.message }); }
  });
}
