#!/usr/bin/env node
/**
 * Isolated end-to-end test for the DSH Job Insight collection pipeline.
 *
 * Safety:
 * - Uses a unique test MongoDB database, a temporary DSH_HOME, a temporary
 *   Chroma directory and a random localhost port.
 * - Never reads or writes the production `job_data` database/config/profile.
 * - Leaves production autoCollect disabled; verifies that scheduler ticks do
 *   not run while autoCollect=false and that POST /run cannot bypass consent.
 *
 * The official-hunter source is driven by a local fixture search helper and a
 * local HTTP job-page fixture so ingestion/extraction are deterministic. The
 * Hong Kong source runs against the real public jobs.gov.hk endpoint with a
 * small --limit; failures there are recorded but do not invalidate the
 * deterministic official-hunter assertions.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const TEMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-insight-pipeline-test-'));
const CONFIG_PATH = path.join(TEMP_HOME, 'config.json');
const CHROMA_PATH = path.join(TEMP_HOME, 'chroma_db');
const WORKSPACE = path.join(TEMP_HOME, 'job-insight', 'workspace');
const DB_NAME = 'job_data_pipeline_test_' + RUN_ID + '_' + process.pid;
const DB2_NAME = DB_NAME + '_sched';
const DB3_NAME = DB_NAME + '_retry';
const MONGO_BASE = 'mongodb://127.0.0.1:27017';
const MONGO_URI = MONGO_BASE + '/' + DB_NAME;
const CONTROL_TOKEN = 'test-' + RUN_ID + '-' + process.pid;
const SKIP_HK = process.env.JI_TEST_SKIP_HK === '1';
const output = [];
const pass = [];
const fail = [];
const fixtureJobs = [
  {
    path: '/jobs/1',
    title: '高级数据平台工程师 - 星海科技有限公司招聘',
    h1: '高级数据平台工程师',
    body: [
      '公司名称：星海科技有限公司',
      '工作地点：深圳',
      '经验要求：3-5年',
      '学历要求：本科及以上',
      '薪资：20-30K·14薪',
      '职位描述：负责实时数据平台、离线数仓与数据治理建设，参与大数据平台架构设计和性能优化。',
      '任职要求：熟悉 Python、SQL、Spark、Flink、Kafka，有数据平台项目经验。',
    ].join('\n'),
  },
  {
    path: '/jobs/2',
    title: 'AI应用开发工程师（实习生） - 云帆智能科技有限公司招聘',
    h1: 'AI应用开发工程师（实习生）',
    body: [
      '公司名称：云帆智能科技有限公司',
      '工作地点：广州',
      '经验要求：经验不限',
      '学历要求：本科及以上',
      '薪资：15-20K·13薪',
      '职位描述：参与大模型应用、RAG 与 Agent 后端服务开发，使用 Python、FastAPI 与向量数据库。',
      '任职要求：计算机相关专业，具备良好的工程能力和沟通能力。',
    ].join('\n'),
  },
  {
    path: '/jobs/blocked',
    title: 'Loading https://www.zhipin.com/web/user/?seed=blocked-fixture',
    h1: '安全验证',
    body: Array(12).fill('请完成安全验证后继续访问，扫码登录或验证码校验后查看职位信息。').join('\n'),
  },
];

function log(msg) {
  const line = String(msg);
  output.push(line);
  console.log(line);
}

function check(condition, label, detail = '') {
  if (condition) {
    pass.push(label);
    log('PASS ' + label + (detail ? ' - ' + detail : ''));
  } else {
    fail.push(label + (detail ? ': ' + detail : ''));
    log('FAIL ' + label + (detail ? ' - ' + detail : ''));
  }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function htmlFor(job) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + job.title + '</title></head><body><article><h1>' + job.h1 + '</h1><pre>' + job.body + '</pre></article></body></html>';
}

function startFixtureServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
      const job = fixtureJobs.find((item) => item.path === urlPath);
      if (!job) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(htmlFor(job));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function startService(port, fixturePort, envExtra) {
  const stdout = [];
  const stderr = [];
  const child = spawn(process.execPath, ['service/index.js'], {
    cwd: ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      DSH_HOME: TEMP_HOME,
      JOB_INSIGHT_CONFIG: CONFIG_PATH,
      MONGO_URI,
      MONGODB_URI: MONGO_URI,
      MONGODB_DB: DB_NAME,
      PORT: String(port),
      CLIENT_DIST: path.join(ROOT, 'service', 'portal-dist'),
      JOB_INSIGHT_ALLOWED_ORIGIN: 'http://127.0.0.1:59999',
      JOB_INSIGHT_CONTROL_TOKEN: CONTROL_TOKEN,
      JOB_INSIGHT_CHROMA_PATH: CHROMA_PATH,
      JOB_INSIGHT_DISABLE_PLAN_LLM: '1',
      JOB_INSIGHT_HUNTER_USE_LLM: '0',
      JOB_INSIGHT_HUNTER_FETCH: 'requests',
      JOB_INSIGHT_HUNTER_MAX_PAGES: '5',
      JOB_INSIGHT_HUNTER_PAGE_WAIT_MS: '50',
      JOB_INSIGHT_SEARCH_COUNT: '3',
      JOB_INSIGHT_SEARCH_SCRIPT: path.join(TEMP_HOME, 'fixture-search.py'),
      JOB_INSIGHT_TEST_FIXTURE_PORT: String(fixturePort),
      JOB_INSIGHT_HK_LIMIT: '2',
      JOB_INSIGHT_STEP_TIMEOUT_MS: '240000',
      JOB_INSIGHT_SCHEDULER_INTERVAL_MS: '1500',
      JOB_INSIGHT_SCHEDULER_INITIAL_MS: '300',
      DEEPSEEK_API_KEY: '',
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      ...envExtra,
    },
  });
  child.stdout.on('data', (d) => stdout.push(d.toString('utf8')));
  child.stderr.on('data', (d) => stderr.push(d.toString('utf8')));
  const base = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('service exited early: ' + stdout.join('') + stderr.join(''));
    try {
      const res = await fetch(base + '/api/health', { cache: 'no-store' });
      if (res.ok) {
        const health = await res.json();
        if (health.service === 'dsh-job-insight') return { child, base, stdout, stderr, health };
      }
    } catch { /* starting */ }
    await sleep(200);
  }
  child.kill();
  throw new Error('service start timeout: ' + stdout.join('') + stderr.join(''));
}

async function stopService(service) {
  if (!service || !service.child || service.child.exitCode !== null) return;
  try {
    await fetch(service.base + '/__job_insight/shutdown', {
      method: 'POST',
      headers: { 'x-job-insight-token': CONTROL_TOKEN },
    });
  } catch { /* fall through */ }
  const deadline = Date.now() + 4000;
  while (service.child.exitCode === null && Date.now() < deadline) await sleep(100);
  if (service.child.exitCode === null) service.child.kill();
  for (let i = 0; i < 20 && service.child.exitCode === null; i++) await sleep(100);
}

async function postJson(base, pathname, body) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data };
}

async function waitJob(base, jobId, timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(base + '/api/collection/job/' + encodeURIComponent(jobId), { cache: 'no-store' });
    const data = await res.json();
    const job = data.job;
    if (job && job.status !== 'running') return job;
    await sleep(800);
  }
  throw new Error('job timeout: ' + jobId);
}

function checkChromaCount(expected) {
  const code = [
    'import os',
    'import chromadb',
    'c = chromadb.PersistentClient(path=os.environ["CHROMA_PATH"])',
    'col = c.get_collection("job_vectors")',
    'print(col.count())',
  ].join('\n');
  const result = spawnSync('python', ['-c', code], {
    env: { ...process.env, CHROMA_PATH },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  if (result.status !== 0) {
    throw new Error('chroma check failed: ' + (result.stderr || result.stdout || ''));
  }
  return Number(String(result.stdout || '').trim());
}

function seedResume(db) {
  return db.collection('resumes').insertOne({
    key: 'default',
    name: '隔离测试简历',
    fileName: 'fixture-resume.txt',
    rawText: '测试用户\n数据平台工程师\n深圳\n3年数据平台开发经验，熟悉 Python、SQL、Spark、数据治理。',
    profile: {
      name: '测试用户',
      phone: '',
      email: '',
      city: '深圳',
      jobIntention: '数据平台工程师',
      advantage: '3年数据平台开发经验，熟悉 Python、SQL、Spark 与数据治理。',
      avatar: '',
    },
    rows: [{
      rowId: 'test-row-1',
      section: '项目经历',
      title: '实时数据平台',
      organization: '测试公司',
      role: '后端工程师',
      period: '2023-2026',
      description: '负责实时数据平台、离线数仓与数据治理建设，使用 Python、Spark、Flink。',
      sort: 0,
      cols: 1,
    }],
    parsedBy: 'isolated-test-fixture',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

let fixtureServer = null;
let service = null;
let mongoClient = null;

try {
  log('== DSH Job Insight isolated collection test ' + RUN_ID + ' ==');
  log('tempHome=' + TEMP_HOME);
  log('testDb=' + DB_NAME);
  log('production config is NOT used');

  fixtureServer = await startFixtureServer();
  const fixturePort = fixtureServer.address().port;
  fs.writeFileSync(path.join(TEMP_HOME, 'fixture-search.py'), [
    'import json, os, sys',
    'try:',
    '    sys.stdout.reconfigure(encoding="utf-8")',
    'except Exception:',
    '    pass',
    'port = os.environ["JOB_INSIGHT_TEST_FIXTURE_PORT"]',
    'url = "http://127.0.0.1:" + port + "/jobs/1"',
    'url2 = "http://127.0.0.1:" + port + "/jobs/2"',
    'print(json.dumps([',
    '  {"title":"星海科技 高级数据平台工程师","url":url,"snippet":"深圳 数据平台 招聘"},',
    '  {"title":"云帆智能 AI应用开发工程师（实习生）","url":url2,"snippet":"广州 AI 后端 招聘"},',
    '  {"title":"反爬登录验证页应被过滤","url":"http://127.0.0.1:" + port + "/jobs/blocked","snippet":"security check"},',
    '  {"title":"重复 URL 应被去重","url":url,"snippet":"duplicate"}',
    '], ensure_ascii=False))',
  ].join('\n'), 'utf8');

  mongoClient = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoClient.connect();
  const db = mongoClient.db(DB_NAME);
  await seedResume(db);

  // Phase 1: config off + no consent. The startup scheduler tick must be a no-op.
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ lanAccess: false, autoCollect: false, collectionConsent: false }, null, 2), 'utf8');
  let port = await freePort();
  service = await startService(port, fixturePort, {});
  log('service1 pid=' + service.child.pid + ' port=' + port + ' health=' + service.health.service);

  await sleep(2200);
  let statusRes = await fetch(service.base + '/api/collection/status', { cache: 'no-store' });
  let status = await statusRes.json();
  check(status.autoCollect === false && status.consent === false, 'config-off status is autoCollect=false consent=false');
  check(status.runningJob === null && status.plan && status.plan.exists === false, 'scheduler tick did not start a job or generate a plan with autoCollect/config off');
  check(!fs.existsSync(WORKSPACE), 'no plugin workspace is created while collection is off');
  check((await db.collection('job_listings').countDocuments()) === 0, 'test database has no jobs while collection is off');
  let runNoConsent = await postJson(service.base, '/api/collection/run', { consent: true });
  check(runNoConsent.status === 428, 'POST /run cannot bypass missing stored consent with body.consent=true', 'status=' + runNoConsent.status);

  // Phase 2: consent=true but autoCollect=false; restart so the initial 3s scheduler tick runs.
  await stopService(service);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ lanAccess: false, autoCollect: false, collectionConsent: true }, null, 2), 'utf8');
  port = await freePort();
  service = await startService(port, fixturePort, {});
  log('service2 pid=' + service.child.pid + ' port=' + port + ' consent=true autoCollect=false');
  await sleep(2200);
  statusRes = await fetch(service.base + '/api/collection/status', { cache: 'no-store' });
  status = await statusRes.json();
  check(status.consent === true && status.autoCollect === false && status.canRun === true, 'consent=true autoCollect=false is runnable manually');
  check(status.runningJob === null && status.lastRun === null, 'scheduler does not auto-run when autoCollect=false');
  check(!fs.existsSync(WORKSPACE), 'no auto run workspace while autoCollect=false');

  // Manual run with stored consent while autoCollect stays false.
  const runRes = await postJson(service.base, '/api/collection/run', {});
  check(runRes.status === 200 && typeof runRes.data?.jobId === 'string', 'manual run accepted with stored consent while autoCollect=false', 'status=' + runRes.status);
  if (runRes.status !== 200) throw new Error('manual run was not accepted: ' + JSON.stringify(runRes.data));
  const job = await waitJob(service.base, runRes.data.jobId, 240000);
  log('job status=' + job.status + ' steps=' + JSON.stringify(job.steps));
  if (job.logs && job.logs.length) log('job log tail:\n' + job.logs.slice(-25).join('\n'));
  check(job.status === 'done', 'isolated manual pipeline finishes without fatal error', job.error || '');
  check(job.steps.find((s) => s.key === 'official')?.status === 'done', 'official hunter fixture step completed');
  check(job.steps.find((s) => s.key === 'ingest')?.status === 'done', 'ingestion step completed');
  check(job.steps.find((s) => s.key === 'vector')?.status === 'done', 'vectorization step completed');
  check(job.result?.planProvider === 'rule', 'plan generated from saved resume (rule fallback in test)');
  check(job.result?.targetJobs?.includes('数据平台工程师'), 'plan target job derived from saved resume');

  const officialDocs = await db.collection('job_listings').find({ source: 'official_hunter' }).sort({ url: 1 }).toArray();
  const hkDocs = await db.collection('job_listings').find({ source: 'hk_labour_ias' }).sort({ url: 1 }).toArray();
  const totalDocs = await db.collection('job_listings').countDocuments();
  log('officialDocs=' + officialDocs.length + ' hkDocs=' + hkDocs.length + ' total=' + totalDocs);
  for (const doc of officialDocs) {
    log('official doc: ' + JSON.stringify({
      title: doc.title, company: doc.company, city: doc.city_norm, salary: doc.salary,
      education: doc.education, experience: doc.experience, job_type: doc.job_type,
      is_vectorized: doc.is_vectorized, crawl_date: doc.crawl_date, url: doc.url,
    }));
  }
  check(officialDocs.length === 2, 'official hunter produced exactly two deduplicated fixture jobs', 'count=' + officialDocs.length);
  check(officialDocs.some((d) => d.city_norm === '深圳' && d.salary === '20-30K·14薪' && d.education === '本科及以上' && d.experience === '3-5年'), 'first fixture job normalized with city/salary/education/experience');
  check(officialDocs.some((d) => d.city_norm === '广州' && d.job_type === '实习'), 'second fixture job parsed as Guangzhou internship');
  check(officialDocs.every((d) => d.company && d.content_hash && typeof d.is_vectorized === 'boolean'), 'ingested fixture jobs have company/content_hash/vector flag');
  if (!SKIP_HK) log('real HK collector result: ' + (dkCountLabel(hkDocs.length)));

  const dailyRows = await db.collection('job_daily_stats').find({}).toArray();
  const dailySum = dailyRows.reduce((sum, r) => sum + (Number(r.count) || 0), 0);
  log('dailyStats=' + dailyRows.map((r) => r.date + ':' + r.count).join(',') + ' sum=' + dailySum);
  check(dailySum === totalDocs, 'daily stats count equals inserted job documents', dailySum + ' vs ' + totalDocs);
  check(officialDocs.some((d) => d.is_vectorized === true), 'new jobs are marked vectorized after the vector step');
  const chromaCount = checkChromaCount();
  log('chromaCount=' + chromaCount + ' mongoTotal=' + totalDocs);
  check(chromaCount >= officialDocs.length, 'Chroma contains embeddings for the newly ingested jobs', chromaCount + ' >= ' + officialDocs.length);

  // Idempotency: re-run ingestion over the same raw_jobs.json without vectorizing again.
  const before = officialDocs.map((d) => ({ url: d.url, crawl_date: d.crawl_date, is_vectorized: d.is_vectorized }));
  const ingestEnv = {
    ...process.env,
    JOB_INSIGHT_WORKSPACE: WORKSPACE,
    MONGODB_URI: MONGO_URI,
    MONGODB_DB: DB_NAME,
    DSH_HOME: TEMP_HOME,
    JOB_INSIGHT_CONFIG: CONFIG_PATH,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  };
  const rerun = spawnSync('python', [path.join(WORKSPACE, 'skills', 'job-ingestor', 'skill.py')], {
    cwd: WORKSPACE, env: ingestEnv, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  log('idempotent ingest output: ' + String(rerun.stdout || '').trim());
  if (rerun.stderr) log('idempotent ingest stderr: ' + String(rerun.stderr).trim().slice(0, 500));
  const afterDocs = await db.collection('job_listings').find({ source: 'official_hunter' }).sort({ url: 1 }).toArray();
  const unchanged = before.length === afterDocs.length && before.every((b, i) => b.url === afterDocs[i].url && b.crawl_date === afterDocs[i].crawl_date && b.is_vectorized === afterDocs[i].is_vectorized);
  check(rerun.status === 0 && unchanged, 're-ingesting unchanged raw_jobs preserves crawl_date and is_vectorized', String(rerun.stdout || '').trim());
  check((await db.collection('job_listings').countDocuments()) === totalDocs, 'idempotent re-ingest does not duplicate documents');

  // Ensure autoCollect stayed false during the manual run.
  const cfgAfter = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const statusAfterRes = await fetch(service.base + '/api/collection/status', { cache: 'no-store' });
  const statusAfter = await statusAfterRes.json();
  check(cfgAfter.autoCollect === false && cfgAfter.collectionConsent === true, 'autoCollect config remains false after manual run');
  check(statusAfter.lastRun && statusAfter.lastRun.jobId === job.id, 'last run summary is persisted in temp config');

  // Phase 3: automatic scheduling. No resume at first => skip; saving a resume
  // later the same day must unlock without restarting the service.
  await stopService(service);
  const db2 = mongoClient.db(DB2_NAME);
  const uri2 = MONGO_BASE + '/' + DB2_NAME;
  const todayLocal = (() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  })();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    lanAccess: false, autoCollect: true, collectionConsent: true, collectHour: 0, lastAutoRunDate: '',
  }, null, 2), 'utf8');
  port = await freePort();
  service = await startService(port, fixturePort, {
    MONGO_URI: uri2,
    MONGODB_URI: uri2,
    MONGODB_DB: DB2_NAME,
    JOB_INSIGHT_SKIP_HK: '1',
  });
  await sleep(2200);
  let cfgSkip = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  check(cfgSkip.lastScheduledSkip && !cfgSkip.lastAutoRunDate, 'auto schedule skips without a saved resume and does not consume the day');
  check((await db2.collection('job_listings').countDocuments()) === 0, 'no automatic jobs are produced without a saved resume');
  await seedResume(db2);
  let autoJob = null;
  const autoDeadline = Date.now() + 180000;
  let autoJobId = '';
  while (Date.now() < autoDeadline) {
    const stRes = await fetch(service.base + '/api/collection/status', { cache: 'no-store' });
    const st = await stRes.json();
    if (st.runningJob && st.runningJob.id) autoJobId = st.runningJob.id;
    if (!autoJobId && st.lastRun && st.lastRun.source === 'auto') autoJobId = st.lastRun.jobId;
    if (autoJobId) {
      const jr = await fetch(service.base + '/api/collection/job/' + encodeURIComponent(autoJobId), { cache: 'no-store' });
      const jd = await jr.json();
      if (jd.job && jd.job.status !== 'running') {
        autoJob = jd.job;
        break;
      }
    }
    await sleep(500);
  }
  if (!autoJob) throw new Error('automatic job did not finish after saving resume');
  log('auto job status=' + autoJob.status + ' source=' + autoJob.source + ' steps=' + JSON.stringify(autoJob.steps));
  check(autoJob.source === 'auto' && autoJob.status === 'done', 'same-day resume save unlocks automatic scheduling without service restart', autoJob.error || '');
  const cfgAuto = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  check(cfgAuto.lastAutoRunDate === todayLocal, 'successful automatic run records lastAutoRunDate', cfgAuto.lastAutoRunDate || '');
  check(cfgAuto.autoRunAttemptDate === todayLocal && Number(cfgAuto.autoRunAttempts) === 1, 'automatic run records one attempt for the day');
  const autoOfficial = await db2.collection('job_listings').find({ source: 'official_hunter' }).toArray();
  check(autoOfficial.length === 2, 'automatic scheduler run produces two official-hunter fixture jobs', 'count=' + autoOfficial.length);
  check(autoJob.steps.find((s) => s.key === 'hk')?.status === 'skipped', 'HK step can be skipped explicitly in isolated mode');

  // Phase 4: failure semantics. Force the official-hunter step to time out so
  // the pipeline fails; verify stale raw_jobs.json is not ingested, ingest is
  // skipped, and the scheduler retries exactly once before stopping for today.
  await stopService(service);
  const db3 = mongoClient.db(DB3_NAME);
  const uri3 = MONGO_BASE + '/' + DB3_NAME;
  await seedResume(db3);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    lanAccess: false, autoCollect: true, collectionConsent: true, collectHour: 0,
    lastAutoRunDate: '', autoRunAttemptDate: '', autoRunAttempts: 0,
  }, null, 2), 'utf8');
  port = await freePort();
  service = await startService(port, fixturePort, {
    MONGO_URI: uri3,
    MONGODB_URI: uri3,
    MONGODB_DB: DB3_NAME,
    JOB_INSIGHT_SKIP_HK: '1',
    JOB_INSIGHT_STEP_TIMEOUT_MS: '200',
  });
  let cfgRetry = null;
  const retryDeadline = Date.now() + 20000;
  while (Date.now() < retryDeadline) {
    try { cfgRetry = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { cfgRetry = null; }
    if (cfgRetry && Number(cfgRetry.autoRunAttempts) === 2 && cfgRetry.lastAutoRunDate === todayLocal) break;
    await sleep(250);
  }
  await sleep(2200);
  cfgRetry = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const retryStatusRes = await fetch(service.base + '/api/collection/status', { cache: 'no-store' });
  const retryStatus = await retryStatusRes.json();
  const lastRetryJob = retryStatus.lastRun && retryStatus.lastRun.jobId
    ? (await (await fetch(service.base + '/api/collection/job/' + encodeURIComponent(retryStatus.lastRun.jobId), { cache: 'no-store' })).json()).job
    : null;
  log('retry config attempts=' + cfgRetry.autoRunAttempts + ' lastAutoRunDate=' + cfgRetry.lastAutoRunDate + ' lastStatus=' + retryStatus.lastRun?.status);
  if (lastRetryJob) log('retry job steps=' + JSON.stringify(lastRetryJob.steps));
  check(Number(cfgRetry.autoRunAttempts) === 2 && cfgRetry.lastAutoRunDate === todayLocal, 'failed automatic run retries once and stops after the second failure', 'attempts=' + cfgRetry.autoRunAttempts);
  check(retryStatus.lastRun?.status === 'error', 'fatal auto run failure is persisted as error', retryStatus.lastRun?.status || '');
  check(lastRetryJob?.steps?.find((s) => s.key === 'official')?.status === 'error', 'official-hunter timeout is recorded as step error');
  check(lastRetryJob?.steps?.find((s) => s.key === 'ingest')?.status === 'skipped', 'ingest is skipped after official-hunter failure (no stale raw_jobs re-ingest)');
  check(lastRetryJob?.steps?.find((s) => s.key === 'vector')?.status === 'skipped', 'vectorization is skipped when no ingestion succeeded');
  check((await db3.collection('job_listings').countDocuments()) === 0, 'failed official-hunter run does not ingest stale raw_jobs.json');

  log('\n== RESULT: ' + (fail.length ? 'FAILED' : 'PASSED') + ' ==');
  log('passed=' + pass.length + ' failed=' + fail.length);
  if (fail.length) {
    for (const f of fail) log('  FAILED: ' + f);
    process.exitCode = 1;
  }
  log('SUMMARY_JSON=' + JSON.stringify({
    runId: RUN_ID, dbName: DB_NAME, jobId: job.id, officialCount: officialDocs.length,
    hkCount: hkDocs.length, totalCount: totalDocs, chromaCount, passed: pass.length, failed: fail.length,
    jobSummary: job.result?.summary || null, autoJobStatus: autoJob?.status || null,
    autoJobSummary: autoJob?.result?.summary || null,
    retryAttempts: cfgRetry?.autoRunAttempts || null,
    retryStatus: retryStatus?.lastRun?.status || null,
  }));
} catch (e) {
  console.error('TEST HARNESS ERROR:', e && e.stack ? e.stack : e);
  process.exitCode = 1;
} finally {
  try { await stopService(service); } catch { /* ignore */ }
  if (fixtureServer) await new Promise((resolve) => fixtureServer.close(() => resolve()));
  if (mongoClient) {
    try { await mongoClient.db(DB_NAME).dropDatabase(); } catch (e) { console.error('drop test DB failed:', e.message); }
    try { await mongoClient.db(DB2_NAME).dropDatabase(); } catch (e) { console.error('drop scheduler test DB failed:', e.message); }
    try { await mongoClient.db(DB3_NAME).dropDatabase(); } catch (e) { console.error('drop retry test DB failed:', e.message); }
    try { await mongoClient.close(); } catch { /* ignore */ }
  }
  try { fs.rmSync(TEMP_HOME, { recursive: true, force: true }); } catch { /* ignore */ }
}

function dkCountLabel(n) { return n > 0 ? (n + ' real jobs kept') : '0 jobs kept (endpoint/filter may have returned none; deterministic official assertions still apply)'; }
