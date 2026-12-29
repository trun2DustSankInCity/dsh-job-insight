#!/usr/bin/env node
/**
 * Real-network isolated smoke test for the Job Insight collection pipeline.
 * - Temp DSH_HOME, temp Mongo DB, temp Chroma, random localhost port.
 * - Real search helper, real official-hunter fetching/fallback, real HK endpoint.
 * - autoCollect is false and stays false; manual run only.
 * - Never touches production job_data/config/profile.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const TEMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-insight-real-test-'));
const CONFIG_PATH = path.join(TEMP_HOME, 'config.json');
const CHROMA_PATH = path.join(TEMP_HOME, 'chroma_db');
const DB_NAME = 'job_data_real_test_' + RUN_ID + '_' + process.pid;
const MONGO_URI = 'mongodb://127.0.0.1:27017/' + DB_NAME;
const CONTROL_TOKEN = 'real-test-' + RUN_ID + '-' + process.pid;
const passed = [];
const failed = [];
const skipped = [];

function log(msg) { console.log(msg); }
function check(cond, label, detail = '') {
  if (cond) { passed.push(label); log('PASS ' + label + (detail ? ' - ' + detail : '')); }
  else { failed.push(label + (detail ? ': ' + detail : '')); log('FAIL ' + label + (detail ? ' - ' + detail : '')); }
}
function checkExternal(cond, label, detail = '', skipReason = '') {
  if (cond) { passed.push(label); log('PASS ' + label + (detail ? ' - ' + detail : '')); }
  else { skipped.push(label + (skipReason ? ': ' + skipReason : '')); log('SKIP ' + label + (detail ? ' - ' + detail : '') + (skipReason ? ' [' + skipReason + ']' : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function seedResume(db) {
  return db.collection('resumes').insertOne({
    key: 'default', name: '真实外网隔离测试简历', fileName: 'real-smoke.txt',
    rawText: '测试用户\n数据平台工程师\n深圳\n3年数据平台开发经验，熟悉 Python、SQL、Spark、数据治理。',
    profile: { name: '测试用户', phone: '', email: '', city: '深圳', jobIntention: '数据平台工程师', advantage: '3年数据平台开发经验，熟悉 Python、SQL、Spark 与数据治理。', avatar: '' },
    rows: [{ rowId: 'r1', section: '项目经历', title: '实时数据平台', organization: '测试公司', role: '后端工程师', period: '2023-2026', description: '负责实时数据平台、离线数仓与数据治理建设，使用 Python、Spark、Flink。', sort: 0, cols: 1 }],
    parsedBy: 'real-network-test', createdAt: new Date(), updatedAt: new Date(),
  });
}

let service = null;
let mongo = null;

async function stopService() {
  if (!service || service.child.exitCode !== null) return;
  try { await fetch(service.base + '/__job_insight/shutdown', { method: 'POST', headers: { 'x-job-insight-token': CONTROL_TOKEN } }); } catch { /* ignore */ }
  const deadline = Date.now() + 4000;
  while (service.child.exitCode === null && Date.now() < deadline) await sleep(100);
  if (service.child.exitCode === null) service.child.kill();
  for (let i = 0; i < 20 && service.child.exitCode === null; i++) await sleep(100);
}

try {
  log('== Real-network isolated Job Insight pipeline test ' + RUN_ID + ' ==');
  log('testDb=' + DB_NAME + ' tempHome=' + TEMP_HOME);
  mongo = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongo.connect();
  const db = mongo.db(DB_NAME);
  await seedResume(db);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ lanAccess: false, autoCollect: false, collectionConsent: true }, null, 2), 'utf8');
  const port = await freePort();
  const stdout = [];
  const stderr = [];
  const child = spawn(process.execPath, ['service/index.js'], {
    cwd: ROOT, windowsHide: true,
    env: {
      ...process.env,
      DSH_HOME: TEMP_HOME,
      JOB_INSIGHT_CONFIG: CONFIG_PATH,
      MONGO_URI, MONGODB_URI: MONGO_URI, MONGODB_DB: DB_NAME,
      PORT: String(port), CLIENT_DIST: path.join(ROOT, 'service', 'portal-dist'),
      JOB_INSIGHT_ALLOWED_ORIGIN: 'http://127.0.0.1:59999',
      JOB_INSIGHT_CONTROL_TOKEN: CONTROL_TOKEN,
      JOB_INSIGHT_CHROMA_PATH: CHROMA_PATH,
      JOB_INSIGHT_DISABLE_PLAN_LLM: '1',
      JOB_INSIGHT_HUNTER_USE_LLM: '0',
      JOB_INSIGHT_HUNTER_MAX_PAGES: '2',
      JOB_INSIGHT_HUNTER_PAGE_WAIT_MS: '500',
      JOB_INSIGHT_SEARCH_COUNT: '3',
      JOB_INSIGHT_HK_LIMIT: '2',
      JOB_INSIGHT_STEP_TIMEOUT_MS: '240000',
      JOB_INSIGHT_SCHEDULER_INITIAL_MS: '3000',
      DEEPSEEK_API_KEY: '',
      HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
    },
  });
  child.stdout.on('data', (d) => stdout.push(d.toString('utf8')));
  child.stderr.on('data', (d) => stderr.push(d.toString('utf8')));
  const base = 'http://127.0.0.1:' + port;
  service = { child, base };
  let healthOk = false;
  for (let i = 0; i < 80 && !healthOk; i++) {
    if (child.exitCode !== null) throw new Error('service exited early: ' + stdout.join('') + stderr.join(''));
    try { const r = await fetch(base + '/api/health'); if (r.ok) healthOk = true; } catch { /* starting */ }
    if (!healthOk) await sleep(200);
  }
  check(healthOk, 'isolated plugin service is listening');
  if (!healthOk) throw new Error('service start timeout');

  const runRes = await fetch(base + '/api/collection/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const runData = await runRes.json();
  check(runRes.status === 200 && runData.jobId, 'manual run accepted with autoCollect=false and stored consent', 'status=' + runRes.status);
  if (!runData.jobId) throw new Error('manual run not accepted: ' + JSON.stringify(runData));
  let job = null;
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const jr = await fetch(base + '/api/collection/job/' + encodeURIComponent(runData.jobId), { cache: 'no-store' });
    const jd = await jr.json();
    if (jd.job && jd.job.status !== 'running') { job = jd.job; break; }
    await sleep(1000);
  }
  if (!job) throw new Error('real-network job timed out');
  log('job status=' + job.status + ' steps=' + JSON.stringify(job.steps));
  log('job log tail:\n' + (job.logs || []).slice(-35).join('\n'));
  check(job.status === 'done', 'real-network pipeline finishes without fatal error', job.error || '');
  check(job.steps.find((s) => s.key === 'official')?.status === 'done', 'real official-hunter step completed');
  check(job.steps.find((s) => s.key === 'ingest')?.status === 'done', 'real ingestion step completed');
  check(job.steps.find((s) => s.key === 'hk')?.status === 'done', 'real HK collector step completed');
  check(job.steps.find((s) => s.key === 'vector')?.status === 'done', 'real vectorization step completed');

  const official = await db.collection('job_listings').find({ source: 'official_hunter' }).toArray();
  const hk = await db.collection('job_listings').find({ source: 'hk_labour_ias' }).toArray();
  const total = await db.collection('job_listings').countDocuments();
  const vectorized = await db.collection('job_listings').countDocuments({ is_vectorized: true });
  const dailySum = (await db.collection('job_daily_stats').find({}).toArray()).reduce((s, r) => s + (Number(r.count) || 0), 0);
  log('official=' + official.length + ' hk=' + hk.length + ' total=' + total + ' vectorized=' + vectorized + ' dailySum=' + dailySum);
  for (const d of official.slice(0, 5)) log('official sample: ' + JSON.stringify({ title: d.title, company: d.company, city: d.city_norm, salary: d.salary, source: d.source, url: d.url }));
  for (const d of hk.slice(0, 5)) log('hk sample: ' + JSON.stringify({ title: d.title, company: d.company, city: d.city_norm, salary: d.salary, source: d.source }));
  // Public job boards may return CAPTCHA/login pages at any time. The anti-bot filter
  // intentionally yields zero rows in that case; this external condition is not a
  // product failure. Deterministic fixture coverage lives in test-collection-isolated.mjs.
  checkExternal(official.length >= 1, 'real search + page fetch produces at least one official_hunter job', 'count=' + official.length, 'external search/anti-bot produced no usable page this run');
  check(hk.length >= 1, 'real jobs.gov.hk endpoint produces at least one HK job', 'count=' + hk.length);
  check(total === official.length + hk.length, 'total Mongo rows equal official + HK sources');
  check(vectorized === total, 'all newly ingested jobs are vectorized', vectorized + '/' + total);
  check(dailySum === total, 'daily stats match inserted jobs', dailySum + '/' + total);

  const code = [
    'import os, chromadb',
    'c = chromadb.PersistentClient(path=os.environ["CHROMA_PATH"])',
    'print(c.get_collection("job_vectors").count())',
  ].join('\n');
  const cr = spawnSync('python', ['-c', code], { env: { ...process.env, CHROMA_PATH }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const chromaCount = cr.status === 0 ? Number(String(cr.stdout || '').trim()) : -1;
  check(chromaCount >= total, 'real Chroma collection contains the vectorized jobs', 'chroma=' + chromaCount + ' jobs=' + total);
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  check(cfg.autoCollect === false, 'autoCollect stayed false after real-network manual run');

  log('\n== RESULT: ' + (failed.length ? 'FAILED' : 'PASSED') + ' ==');
  log('passed=' + passed.length + ' skipped=' + skipped.length + ' failed=' + failed.length);
  log('SUMMARY_JSON=' + JSON.stringify({ runId: RUN_ID, dbName: DB_NAME, officialCount: official.length, hkCount: hk.length, total, vectorized, chromaCount, dailySum, passed: passed.length, skipped: skipped.length, failed: failed.length }));
  if (failed.length) { for (const f of failed) log('FAILED: ' + f); process.exitCode = 1; }
} catch (e) {
  console.error('REAL TEST ERROR:', e && e.stack ? e.stack : e);
  process.exitCode = 1;
} finally {
  try { await stopService(); } catch { /* ignore */ }
  if (mongo) {
    try { await mongo.db(DB_NAME).dropDatabase(); } catch (e) { console.error('drop test DB failed:', e.message); }
    try { await mongo.close(); } catch { /* ignore */ }
  }
  try { fs.rmSync(TEMP_HOME, { recursive: true, force: true }); } catch { /* ignore */ }
}
