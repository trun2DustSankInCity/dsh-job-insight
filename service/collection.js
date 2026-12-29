import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { getConfig, saveConfig } from './setup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jobs = new Map();
let activeJobId = '';
const activeChildren = new Set();
const DEFAULT_COLLECT_HOUR = 8;
const MAX_AUTO_ATTEMPTS_PER_DAY = 2;

export function stopActiveChildren() {
  for (const child of [...activeChildren]) {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2000, stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch { /* ignore */ }
    activeChildren.delete(child);
  }
}

function dataRoot() {
  const home = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh');
  return path.join(home, 'job-insight');
}
function workspaceDir() { return path.join(dataRoot(), 'workspace'); }
function planPath() { return path.join(workspaceDir(), 'search_plan.json'); }
function localDateKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function pythonCmd() {
  const cmd = process.env.PYTHON_CMD || 'python';
  return { cmd, prefix: [] };
}

function pythonMongoEnv() {
  const cfg = getConfig();
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI || cfg.mongoUri || 'mongodb://127.0.0.1:27017/job_data';
  let dbName = process.env.MONGODB_DB || '';
  if (!dbName) {
    try {
      const pathname = new URL(uri).pathname.replace(/^\/+/, '');
      dbName = decodeURIComponent(pathname) || 'job_data';
    } catch { dbName = 'job_data'; }
  }
  return { MONGODB_URI: uri, MONGODB_DB: dbName };
}

function ensureWorkspace() {
  const ws = workspaceDir();
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(path.join(ws, '_job_reanalyze'), { recursive: true });
  const src = path.join(__dirname, 'skills');
  const dst = path.join(ws, 'skills');
  try {
    if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true, force: true });
  } catch (e) { /* ignore copy errors; scripts may still exist */ }
  return ws;
}

export async function checkResumeGate() {
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return { hasResume: false, rows: 0, message: '数据库尚未连接，无法读取简历' };
    }
    const doc = await mongoose.connection.db.collection('resumes').findOne({ key: 'default' });
    const rows = doc && Array.isArray(doc.rows) ? doc.rows : [];
    const prof = (doc && doc.profile) || {};
    const hasProfileText = ['name', 'jobIntention', 'advantage'].some(k => String(prof[k] || '').trim() !== '');
    const hasResume = rows.length > 0 || hasProfileText;
    return { hasResume, rows: rows.length, name: prof.name || '', updatedAt: doc && doc.updatedAt, message: hasResume ? '' : '尚未在「我的简历」中上传并保存简历' };
  } catch (e) {
    return { hasResume: false, rows: 0, message: '读取简历失败：' + e.message };
  }
}

async function loadResumeDoc() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return null;
  return mongoose.connection.db.collection('resumes').findOne({ key: 'default' });
}

function resumeContext(doc) {
  const p = (doc && doc.profile) || {};
  const rows = (doc && Array.isArray(doc.rows)) ? doc.rows : [];
  const lines = [];
  lines.push('姓名：' + (p.name || '未填写') + '；求职意向：' + (p.jobIntention || '未填写') + '；期望城市：' + (p.city || '未填写'));
  if (p.advantage) lines.push('个人优势：' + String(p.advantage).slice(0, 1200));
  for (const r of rows.slice(0, 40)) {
    lines.push('[' + (r.section || '') + '] ' + [r.title, r.organization, r.role, r.period].filter(Boolean).join(' | ') + (r.description ? '：' + String(r.description).slice(0, 400) : ''));
  }
  return lines.join('\n').slice(0, 6000);
}

async function deepSeekJson(prompt, maxTokens = 1600) {
  const key = process.env.DEEPSEEK_API_KEY || '';
  if (!key) throw new Error('DEEPSEEK_API_KEY 未配置');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('deepseek HTTP ' + res.status);
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    return JSON.parse(content);
  } finally { clearTimeout(timer); }
}

function fallbackPlan(doc) {
  const p = (doc && doc.profile) || {};
  const rows = (doc && Array.isArray(doc.rows)) ? doc.rows : [];
  const intent = String(p.jobIntention || '').trim();
  const city = String(p.city || '').trim();
  const targetJobs = [];
  if (intent) targetJobs.push(intent.split(/[，,|]/)[0].trim().slice(0, 30));
  for (const r of rows) { if (targetJobs.length >= 5) break; const s = String(r.section || ''); if (/项目|工作|实习/.test(s) && r.title) targetJobs.push(String(r.title).slice(0, 24)); }
  if (!targetJobs.length) targetJobs.push('软件开发工程师');
  const cities = city ? [city] : ['深圳', '广州'];
  const queries = targetJobs.slice(0, 4).map(j => (cities[0] || '深圳') + ' ' + j + ' 招聘 官网 2026');
  return {
    target_jobs: [...new Set(targetJobs)].slice(0, 6), industries: [],
    search_keywords_deepseek: [...new Set(queries)].slice(0, 6), search_keywords_api: {},
    exclude_keywords: ['实习', '外包'], education_level: '', location_preference: cities, salary_expectation: '',
  };
}

async function generatePlan(doc, job) {
  const ctx = resumeContext(doc);
  const prompt = '你是求职搜索规划助手。请根据已保存的简历生成职位搜索计划，只输出 JSON，不要解释：\n' +
    '{"target_jobs":["目标岗位1","目标岗位2"],"industries":["行业1"],"search_keywords_deepseek":["搜索查询1","搜索查询2"],"search_keywords_api":{},"exclude_keywords":["排除词"],"education_level":"学历","location_preference":["城市1"],"salary_expectation":"薪资预期"}\n' +
    '要求：1) target_jobs 3-6 个与简历背景匹配的岗位；2) location_preference 优先使用简历所在城市；3) search_keywords_deepseek 生成 4-6 条用于搜索引擎的企业官网招聘查询，包含城市与岗位；4) 只用简历已有信息，不要编造；5) 全部中文。\n简历内容：\n' + ctx;
  let plan = null, provider = 'rule';
  if (process.env.JOB_INSIGHT_DISABLE_PLAN_LLM === '1') {
    if (job) job.logs.push('[plan] 已通过 JOB_INSIGHT_DISABLE_PLAN_LLM=1 跳过 DeepSeek，使用规则计划');
  } else {
    try {
      const raw = await deepSeekJson(prompt, 1400);
      plan = raw && typeof raw === 'object' ? raw : null;
      if (plan) provider = 'deepseek';
    } catch (e) {
      if (job) job.logs.push('[plan] DeepSeek 生成计划失败，使用规则计划：' + e.message);
    }
  }
  const fb = fallbackPlan(doc);
  const out = {
    target_jobs: Array.isArray(plan && plan.target_jobs) && plan.target_jobs.length ? plan.target_jobs.slice(0, 8).map(String) : fb.target_jobs,
    industries: Array.isArray(plan && plan.industries) ? plan.industries.slice(0, 8).map(String) : fb.industries,
    search_keywords_deepseek: Array.isArray(plan && plan.search_keywords_deepseek) && plan.search_keywords_deepseek.length ? plan.search_keywords_deepseek.slice(0, 8).map(String) : fb.search_keywords_deepseek,
    search_keywords_api: (plan && typeof plan.search_keywords_api === 'object' && plan.search_keywords_api) || fb.search_keywords_api,
    exclude_keywords: Array.isArray(plan && plan.exclude_keywords) ? plan.exclude_keywords.slice(0, 12).map(String) : fb.exclude_keywords,
    education_level: String((plan && plan.education_level) || fb.education_level || ''),
    location_preference: Array.isArray(plan && plan.location_preference) && plan.location_preference.length ? plan.location_preference.slice(0, 6).map(String) : fb.location_preference,
    salary_expectation: String((plan && plan.salary_expectation) || fb.salary_expectation || ''),
    generatedBy: provider, generatedAt: new Date().toISOString(),
  };
  ensureWorkspace();
  fs.writeFileSync(planPath(), JSON.stringify(out, null, 2), 'utf8');
  saveConfig({ lastPlanAt: out.generatedAt, lastPlanProvider: provider });
  return { plan: out, provider };
}

function readPlanSummary() {
  try {
    const p = JSON.parse(fs.readFileSync(planPath(), 'utf8'));
    return { exists: true, targetJobs: p.target_jobs || [], locations: p.location_preference || [], queries: (p.search_keywords_deepseek || []).slice(0, 4), generatedBy: p.generatedBy || '', generatedAt: p.generatedAt || '' };
  } catch { return { exists: false, targetJobs: [], locations: [], queries: [] }; }
}

function logJob(job, line) {
  const s = String(line || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (!s) return;
  for (const part of s.split(/\r?\n/)) {
    if (!part.trim()) continue;
    job.logs.push(part.slice(0, 500));
    if (job.logs.length > 400) job.logs.shift();
  }
}

function runPython(script, args, job) {
  return new Promise((resolve, reject) => {
    const { cmd, prefix } = pythonCmd();
    const mongoEnv = pythonMongoEnv();
    const timeoutMs = Math.max(100, Number(process.env.JOB_INSIGHT_STEP_TIMEOUT_MS) || 15 * 60 * 1000);
    const env = {
      ...process.env,
      JOB_INSIGHT_WORKSPACE: workspaceDir(),
      MONGODB_URI: mongoEnv.MONGODB_URI,
      MONGODB_DB: mongoEnv.MONGODB_DB,
      CHROMA_PATH: process.env.JOB_INSIGHT_CHROMA_PATH || path.join(workspaceDir(), 'chroma_db'),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    };
    const child = spawn(cmd, [...prefix, script, ...args], { cwd: workspaceDir(), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    activeChildren.add(child);
    let tail = '';
    const onData = (d) => { const s = d.toString('utf8'); logJob(job, s); tail = (tail + s).slice(-1500); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => { logJob(job, '[timeout] 步骤超时，终止进程'); try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); activeChildren.delete(child); reject(new Error('无法启动 Python：' + e.message)); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      if (code === 0) resolve({ code, tail });
      else reject(new Error('脚本退出码 ' + code + '：' + tail.slice(-400)));
    });
  });
}

function newJob(source = 'manual') {
  const id = crypto.randomUUID();
  const job = { id, source, status: 'running', phase: 'starting', message: '正在准备采集任务...', steps: [], logs: [], result: null, error: '', startedAt: new Date().toISOString(), finishedAt: null };
  jobs.set(id, job);
  return job;
}

function finalizeJob(job, error) {
  const failedSteps = job.steps.filter((s) => s.status === 'error').length;
  const skippedSteps = job.steps.filter((s) => s.status === 'skipped').length;
  job.finishedAt = new Date().toISOString();
  if (error) {
    job.status = 'error';
    job.phase = 'error';
    job.error = String((error && error.message) || error);
    job.message = '采集失败：' + job.error;
  } else {
    job.status = 'done';
    job.phase = 'done';
    job.error = '';
    job.message = failedSteps ? '职业信息获取完成（部分步骤失败）' : '职业信息获取完成';
  }
  const status = error ? 'error' : (failedSteps ? 'done_with_errors' : 'done');
  job.result = job.result || {};
  job.result.steps = job.steps.map((s) => ({ key: s.key, name: s.name, status: s.status, error: s.error || '', skippedReason: s.skippedReason || '' }));
  job.result.summary = { status, failedSteps, skippedSteps };
  saveConfig({
    lastCollectionRun: {
      at: job.finishedAt,
      jobId: job.id,
      source: job.source,
      status,
      failedSteps,
      skippedSteps,
      error: job.error,
      steps: job.result.steps,
    },
  });
  if (job.source === 'auto') {
    const today = localDateKey(new Date());
    if (job.status === 'done') {
      saveConfig({ lastAutoRunDate: today });
    } else {
      const cfg = getConfig();
      const attempts = cfg.autoRunAttemptDate === today ? (Number(cfg.autoRunAttempts) || 0) : 0;
      // Allow one automatic retry later the same day; after the second
      // failure stop retrying until tomorrow.
      if (attempts >= MAX_AUTO_ATTEMPTS_PER_DAY) saveConfig({ lastAutoRunDate: today });
    }
  }
  return job;
}

async function runPipeline(job) {
  const ws = ensureWorkspace();
  const doc = await loadResumeDoc();
  if (!doc) throw new Error('RESUME_REQUIRED');
  // 再次确认简历已保存
  const gate = await checkResumeGate();
  if (!gate.hasResume) throw new Error('RESUME_REQUIRED');

  job.phase = 'planning';
  job.message = '正在根据已保存的简历生成搜索计划...';
  const planOut = await generatePlan(doc, job);
  logJob(job, '[plan] 来源：' + planOut.provider + '，目标岗位：' + planOut.plan.target_jobs.join('、') + '；查询：' + planOut.plan.search_keywords_deepseek.join(' / '));
  job.result = { planProvider: planOut.provider, targetJobs: planOut.plan.target_jobs, plan: planOut.plan };

  const rawJobsPath = path.join(ws, 'raw_jobs.json');
  // A failed official-hunter step must never cause the ingestor to re-ingest
  // stale output from an earlier run.
  fs.rmSync(rawJobsPath, { force: true });
  const hkLimit = Math.min(100, Math.max(1, Number(process.env.JOB_INSIGHT_HK_LIMIT) || 15));
  const skipHk = process.env.JOB_INSIGHT_SKIP_HK === '1';
  const steps = [
    { key: 'official', name: '企业官网 Hunter', script: path.join(ws, 'skills', 'official-job-hunter', 'skill.py'), args: [] },
    { key: 'ingest', name: '职位入库', script: path.join(ws, 'skills', 'job-ingestor', 'skill.py'), args: [], dependsOn: ['official'] },
    { key: 'hk', name: '香港劳工处 jobs.gov.hk', script: path.join(ws, 'skills', 'job-ingestor', 'hk_hunter.py'), args: ['--limit', String(hkLimit), '--apply'], skipReason: skipHk ? 'JOB_INSIGHT_SKIP_HK=1' : '' },
    { key: 'vector', name: '向量化', script: path.join(ws, 'skills', 'vector-ingest', 'skill.py'), args: [], requiresAnyDone: ['ingest', 'hk'] },
  ];
  const stepStatus = {};
  let failed = 0;
  let attempted = 0;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const rec = { key: st.key, name: st.name, status: 'running', startedAt: new Date().toISOString() };
    job.steps.push(rec);
    if (st.skipReason) {
      rec.status = 'skipped';
      rec.skippedReason = st.skipReason;
      rec.finishedAt = new Date().toISOString();
      stepStatus[st.key] = 'skipped';
      logJob(job, '=== ' + st.name + ' ===（跳过：' + st.skipReason + '）');
      continue;
    }
    if (st.dependsOn && st.dependsOn.some((key) => stepStatus[key] !== 'done')) {
      rec.status = 'skipped';
      rec.skippedReason = '前置步骤未成功';
      rec.finishedAt = new Date().toISOString();
      stepStatus[st.key] = 'skipped';
      logJob(job, '=== ' + st.name + ' ===（跳过：前置步骤未成功）');
      continue;
    }
    if (st.requiresAnyDone && !st.requiresAnyDone.some((key) => stepStatus[key] === 'done')) {
      rec.status = 'skipped';
      rec.skippedReason = '没有成功的入库步骤';
      rec.finishedAt = new Date().toISOString();
      stepStatus[st.key] = 'skipped';
      logJob(job, '=== ' + st.name + ' ===（跳过：没有成功的入库步骤）');
      continue;
    }
    job.phase = st.key;
    job.message = '正在执行：' + st.name + '（' + (i + 1) + '/' + steps.length + '）';
    attempted++;
    logJob(job, '=== ' + st.name + ' ===');
    try {
      if (!fs.existsSync(st.script)) throw new Error('脚本不存在：' + st.script);
      await runPython(st.script, st.args, job);
      if (st.key === 'official') {
        let parsed = null;
        try { parsed = JSON.parse(fs.readFileSync(rawJobsPath, 'utf8')); } catch { /* handled below */ }
        if (!Array.isArray(parsed)) throw new Error('官网 Hunter 未生成有效的 raw_jobs.json');
      }
      rec.status = 'done'; rec.finishedAt = new Date().toISOString();
      stepStatus[st.key] = 'done';
    } catch (e) {
      rec.status = 'error'; rec.error = e.message; rec.finishedAt = new Date().toISOString();
      stepStatus[st.key] = 'error';
      failed++;
      logJob(job, '[' + st.name + '] 失败：' + e.message);
    }
  }
  job.result.steps = job.steps.map(s => ({ key: s.key, name: s.name, status: s.status, error: s.error || '', skippedReason: s.skippedReason || '' }));
  if (attempted === 0 || failed === attempted) throw new Error('所有实际执行的采集步骤均失败，请查看日志');
}

let schedulerTimer = null;

export function startCollectionScheduler(app) {
  if (schedulerTimer) return;
  const tick = async () => {
    try {
      const cfg = getConfig();
      if (cfg.autoCollect !== true || cfg.collectionConsent !== true) return;
      const now = new Date();
      const hour = Number(cfg.collectHour || DEFAULT_COLLECT_HOUR);
      if (now.getHours() < hour) return;
      const today = localDateKey(now);
      if (cfg.lastAutoRunDate === today) return;
      const attemptsToday = cfg.autoRunAttemptDate === today ? (Number(cfg.autoRunAttempts) || 0) : 0;
      if (attemptsToday >= MAX_AUTO_ATTEMPTS_PER_DAY) {
        saveConfig({ lastAutoRunDate: today });
        return;
      }
      if (activeJobId && jobs.get(activeJobId) && jobs.get(activeJobId).status === 'running') return;
      const gate = await checkResumeGate();
      if (!gate.hasResume) {
        const prevSkip = cfg.lastScheduledSkip;
        if (!prevSkip || localDateKey(new Date(prevSkip.at)) !== today) {
          saveConfig({ lastScheduledSkip: { at: new Date().toISOString(), reason: 'RESUME_REQUIRED', message: '尚未在「我的简历」上传并保存简历，已跳过本次自动获取职业信息。请先保存简历。' } });
        }
        console.log('[job-insight] 自动采集已跳过：尚未保存简历');
        return;
      }
      const job = newJob('auto');
      activeJobId = job.id;
      saveConfig({ autoRunAttemptDate: today, autoRunAttempts: attemptsToday + 1, lastScheduledSkip: null });
      runPipeline(job)
        .then(() => {
          finalizeJob(job);
          try { if (typeof app.locals.onCollectionDone === 'function') app.locals.onCollectionDone(); } catch { /* ignore */ }
        })
        .catch((e) => { finalizeJob(job, e); });
    } catch (e) { console.log('[job-insight] scheduler error:', e.message); }
  };
  const intervalMs = Math.max(500, Number(process.env.JOB_INSIGHT_SCHEDULER_INTERVAL_MS) || 10 * 60 * 1000);
  const initialMs = Math.max(100, Number(process.env.JOB_INSIGHT_SCHEDULER_INITIAL_MS) || 3000);
  schedulerTimer = setInterval(tick, intervalMs);
  if (schedulerTimer.unref) schedulerTimer.unref();
  setTimeout(tick, initialMs).unref?.();
}

export function registerCollectionRoutes(app) {
  startCollectionScheduler(app);
  app.get('/api/collection/status', async (req, res) => {
    try {
      const gate = await checkResumeGate();
      const cfg = getConfig();
      const running = activeJobId && jobs.get(activeJobId) && jobs.get(activeJobId).status === 'running' ? jobs.get(activeJobId) : null;
      res.json({
        ok: true, hasResume: gate.hasResume, rows: gate.rows, canRun: gate.hasResume && cfg.collectionConsent === true && !running,
        message: gate.hasResume ? '' : '请先在「我的简历」上传并保存简历，再获取职业信息。',
        consent: cfg.collectionConsent === true,
        autoCollect: cfg.autoCollect === true,
        collectHour: Number(cfg.collectHour || DEFAULT_COLLECT_HOUR),
        lastScheduledSkip: cfg.lastScheduledSkip || null,
        consentText: '职业信息获取会访问企业官网与香港劳工处（jobs.gov.hk）的公开招聘信息，仅用于为你整理职位列表；采集范围保持现状，不会采集简历以外的个人数据。',
        runningJob: running ? { id: running.id, phase: running.phase, message: running.message } : null,
        lastRun: cfg.lastCollectionRun || null,
        plan: readPlanSummary(),
      });
    } catch (e) { res.status(500).json({ error: 'collection_status_failed', message: e.message }); }
  });

  app.post('/api/collection/consent', (req, res) => {
    try {
      const accepted = req.body && req.body.accepted === true;
      if (!accepted) return res.status(400).json({ error: 'consent_required', message: '请先阅读并确认采集范围' });
      saveConfig({ collectionConsent: true, autoCollect: true, lastAutoRunDate: localDateKey(new Date()) });
      res.json({ ok: true, consent: true, autoCollect: true, message: '已确认采集范围，后台每日 08:00 自动获取已开启' });
    } catch (e) { res.status(500).json({ error: 'collection_consent_failed', message: e.message }); }
  });

  app.post('/api/collection/run', async (req, res) => {
    try {
      const gate = await checkResumeGate();
      if (!gate.hasResume) {
        return res.status(409).json({ error: 'RESUME_REQUIRED', message: '请先在「我的简历」上传并保存简历，再获取职业信息。' });
      }
      const cfg = getConfig();
      if (cfg.collectionConsent !== true) {
        return res.status(428).json({ error: 'CONSENT_REQUIRED', message: '首次获取职业信息前，请先阅读并确认采集范围说明。' });
      }
      if (activeJobId) {
        const cur = jobs.get(activeJobId);
        if (cur && cur.status === 'running') return res.status(409).json({ error: 'job_running', message: '已有采集任务在运行，请等待完成。', jobId: cur.id });
      }
      const job = newJob('manual');
      activeJobId = job.id;
      res.json({ ok: true, jobId: job.id });
      runPipeline(job).then(() => {
        finalizeJob(job);
        try { if (typeof app.locals.onCollectionDone === 'function') app.locals.onCollectionDone(); } catch { /* ignore */ }
      }).catch((e) => {
        finalizeJob(job, e);
      });
    } catch (e) { res.status(500).json({ error: 'collection_run_failed', message: e.message }); }
  });

  app.post('/api/collection/auto', (req, res) => {
    try {
      const enabled = Boolean(req.body && req.body.enabled);
      saveConfig(enabled ? { autoCollect: true, lastAutoRunDate: localDateKey(new Date()) } : { autoCollect: false });
      res.json({ ok: true, autoCollect: enabled, message: enabled ? '已开启每日自动获取（08:00 起，若已保存简历）' : '已关闭每日自动获取' });
    } catch (e) { res.status(500).json({ error: 'collection_auto_failed', message: e.message }); }
  });

  app.get('/api/collection/job/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'job_not_found' });
    res.json({ ok: true, job });
  });

  // 定时任务入口（供调度器调用）：与手动入口共用同一道门禁
  app.post('/api/collection/scheduled-check', async (req, res) => {
    try {
      const cfg = getConfig();
      if (cfg.collectionConsent !== true) {
        return res.status(428).json({ error: 'CONSENT_REQUIRED', message: '首次获取职业信息前，请先阅读并确认采集范围说明。', skipped: true });
      }
      const gate = await checkResumeGate();
      if (!gate.hasResume) {
        const msg = '尚未在「我的简历」上传并保存简历，已跳过本次职业信息获取。';
        saveConfig({ lastScheduledSkip: { at: new Date().toISOString(), reason: 'RESUME_REQUIRED', message: msg } });
        return res.status(409).json({ error: 'RESUME_REQUIRED', message: msg, skipped: true });
      }
      res.json({ ok: true, allowed: true });
    } catch (e) { res.status(500).json({ error: 'collection_scheduled_check_failed', message: e.message }); }
  });
}
