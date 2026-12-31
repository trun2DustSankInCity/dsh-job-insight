import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerSetupRoutes, getConfig } from './setup.js';
import { registerCollectionRoutes, stopActiveChildren } from './collection.js';
import { registerAcademyRoutes } from './academy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const BOOT_CONFIG = (() => { try { return getConfig(); } catch { return {}; } })();
let MONGO_URI = process.env.MONGO_URI || BOOT_CONFIG.mongoUri || 'mongodb://127.0.0.1:27017/job_data';
const CLIENT_DIST = process.env.CLIENT_DIST || path.resolve(__dirname, 'portal-dist');
const CACHE_TTL = 5 * 60 * 1000;
const VECTOR_DELETE_SCRIPT = path.resolve(__dirname, 'skills', 'vector-ingest', 'delete_vector.py');

const ALLOWED_DSH_ORIGIN = String(process.env.JOB_INSIGHT_ALLOWED_ORIGIN || '').replace(/\/$/, '');
const CONTROL_TOKEN = String(process.env.JOB_INSIGHT_CONTROL_TOKEN || '');

function isPrivateIpv4(host) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const parts = host.split('.').map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  return parts[0] === 10 || parts[0] === 127
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168);
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const normalized = origin.replace(/\/$/, '');
  if (ALLOWED_DSH_ORIGIN && normalized === ALLOWED_DSH_ORIGIN) return true;
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1' || u.hostname === '[::1]';
  if (u.port === String(PORT) && local) return true;
  if (u.protocol === 'http:' && u.port === String(PORT) && isPrivateIpv4(u.hostname)) {
    try { return getConfig().lanAccess === true; } catch { return false; }
  }
  return false;
}

const app = express();
app.disable('x-powered-by');
app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || isAllowedOrigin(origin));
  },
}));
// State-changing requests from arbitrary web pages are rejected even when a
// browser would still send them as a no-CORS form/fetch.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: 'origin_forbidden', message: '请求来源不被允许' });
  }
  next();
});
app.use(express.json({ limit: '12mb' }));

// Host-only graceful shutdown used when the DSH plugin is disabled/unloaded.
// The random per-activation token is passed through the child environment.
app.post('/__job_insight/shutdown', (req, res) => {
  const provided = String(req.headers['x-job-insight-token'] || '');
  const expected = CONTROL_TOKEN;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  res.json({ ok: true });
  setImmediate(() => shutdownService('host control request'));
});

// 局域网访问开关（默认关闭）：只有配置 lanAccess=true 才允许非本机来源访问
app.use((req, res, next) => {
  let cfg = {};
  try { cfg = getConfig(); } catch { cfg = {}; }
  if (cfg.lanAccess === true) return next();
  const ip = String((req.socket && req.socket.remoteAddress) || '');
  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (isLocal) return next();
  return res.status(403).json({ error: 'lan_disabled', message: '局域网访问尚未开启，请在本机初始化向导或设置中开启。' });
});

const Job = mongoose.model('Job', new mongoose.Schema({}, { strict: false, collection: 'job_listings', versionKey: false }));
const DailyStat = mongoose.model('DailyStat', new mongoose.Schema({
  date: { type: String, required: true, unique: true, index: true },
  count: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now },
}, { strict: false, collection: 'job_daily_stats', versionKey: false }));

const Resume = mongoose.model('Resume', new mongoose.Schema({
  key: { type: String, required: true, unique: true, index: true },
  name: { type: String, default: '我的简历' },
  fileName: { type: String, default: '' },
  rawText: { type: String, default: '' },
  rows: { type: [mongoose.Schema.Types.Mixed], default: [] },
  profile: { type: mongoose.Schema.Types.Mixed, default: {} },
  screening: { type: mongoose.Schema.Types.Mixed, default: null },
  parsedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
}, { strict: false, collection: 'resumes', versionKey: false }));

const JobAnalysis = mongoose.model('JobAnalysis', new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  descHash: { type: String, default: '' },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  elapsedMs: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
}, { strict: false, collection: 'job_analyses', versionKey: false }));

const JobMark = mongoose.model('JobMark', new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  applied: { type: Boolean, default: false },
  appliedAt: { type: Date, default: null },
  appliedStatus: { type: String, default: '' },
  appliedStatusAt: { type: Date, default: null },
  appliedNote: { type: String, default: '' },
  invalid: { type: Boolean, default: false },
  invalidAt: { type: Date, default: null },
  linkStatus: { type: String, default: '' },
  linkHttp: { type: Number, default: null },
  linkFinalUrl: { type: String, default: '' },
  linkReason: { type: String, default: '' },
  linkCheckedAt: { type: Date, default: null },
  linkManual: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now },
}, { strict: false, collection: 'job_marks', versionKey: false }));

const SKILL_KEYWORDS = ['大模型', 'AI', '算法', '数据', '平台', '后端', '前端', '测试', '安全', '云', '芯片', '嵌入式', '研究员', '架构', '产品', '运营', '销售', '硬件', '网络', '客户端', '游戏', '推荐', '搜索', '运维'];

function str(v) { return typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()); }

function parseCities(doc) {
  const cn = str(doc.city_norm);
  let raw = str(doc.location);
  const extras = [];
  if (raw) {
    raw = raw.replace(/^中国\//, '').replace(/市/g, '');
    for (let p of raw.split(/[、,，/|\s·]+/)) {
      p = p.trim();
      if (!p) continue;
      if (p.length >= 2 && p.length <= 3 && !/[区县基地部镇街]/.test(p)) extras.push(p);
    }
  }
  const uniq = [...new Set([cn, ...extras].filter(Boolean))];
  return uniq.length ? uniq : ['未标注'];
}

function normExp(v) {
  const s = str(v);
  if (!s) return '未标注';
  if (s.includes('不限')) return '不限';
  if (s.includes('应届') || s.includes('在校')) return '应届';
  if (s.includes('实习')) return '实习';
  if (s.includes('经验优先')) return '经验优先';
  let m = s.match(/^(\d+)\s*[-~到—]\s*(\d+)\s*年/);
  if (m) return m[1] + '-' + m[2] + '年';
  if (/^1\s*年以内$/.test(s) || /^\d+\s*年以内$/.test(s)) return s.replace(/\s+/g, '');
  m = s.match(/^(\d+)\s*年以上/);
  if (m) return m[1] + '年以上';
  m = s.match(/^(\d+)\s*年$/);
  if (m) return m[1] + '年以上';
  return s;
}

function inferJobType(title, description) {
  const t = str(title);
  const d = str(description);
  if (/实习生|见习|实习|\bintern(ship)?\b/i.test(t)) return '实习';
  if (/\bintern(ship)?\b/i.test(d)) return '实习';
  if (/(实习生|实习岗位|实习机会|实习招聘|日常实习|暑期实习|寒假实习|实习期|招聘实习|社招实习|可转正|提供转正)/.test(d)) return '实习';
  return '正式';
}

function normEdu(v) {
  const s = str(v);
  if (!s) return '未标注';
  if (s.includes('博士')) return '博士';
  if (s.includes('硕士')) return '硕士';
  if (s.includes('本科')) return '本科';
  if (s.includes('大专')) return '大专';
  if (s.includes('不限')) return '不限';
  return '其他';
}

function derive(doc) {
  const d = doc.toObject ? doc.toObject() : doc;
  const cities = parseCities(d);
  const company = str(d.company);
  const description = str(d.description);
  const title = str(d.title) || '未命名职位';
  const crawlRaw = d.crawl_date;
  const crawlDate = crawlRaw instanceof Date ? crawlRaw.toISOString() : str(crawlRaw);
  const missing = [];
  if (!company) missing.push('company');
  if (!str(d.salary)) missing.push('salary');
  if (!str(d.experience)) missing.push('experience');
  if (!str(d.education)) missing.push('education');
  if (!description) missing.push('description');
  if (cities[0] === '未标注') missing.push('city');
  return {
    id: String(d._id),
    title,
    company: company || '未标注企业',
    companyRaw: company,
    city: cities[0],
    cities,
    location: str(d.location) || cities.join('、'),
    experience: str(d.experience) || '未标注',
    experienceBucket: normExp(d.experience),
    education: str(d.education) || '未标注',
    educationBucket: normEdu(d.education),
    salary: str(d.salary) || '',
    jobType: (str(d.job_type) === '实习' || str(d.job_type) === '正式') ? str(d.job_type) : inferJobType(title, str(d.description)),
    notes: str(d.notes),
    description,
    url: str(d.url),
    source: str(d.source) || '未知',
    vectorized: Boolean(d.is_vectorized),
    crawlDate,
    dateKey: crawlDate.slice(0, 10),
    applied: false,
    appliedAt: null,
    appliedStatus: '',
    appliedStatusAt: null,
    appliedNote: '',
    invalid: false,
    invalidAt: null,
    linkStatus: '',
    linkHttp: null,
    linkFinalUrl: '',
    linkReason: '',
    linkCheckedAt: null,
    linkManual: '',
    linkState: 'unknown',
    missing,
  };
}

function toBrief(j) {
  return {
    id: j.id, title: j.title, company: j.company, city: j.city, cities: j.cities,
    location: j.location, experience: j.experience, experienceBucket: j.experienceBucket,
    education: j.education, educationBucket: j.educationBucket,
    salary: j.salary, url: j.url, source: j.source, vectorized: j.vectorized,
    jobType: j.jobType, notes: j.notes,
    crawlDate: j.crawlDate, applied: j.applied, appliedAt: j.appliedAt,
    appliedStatus: j.appliedStatus, appliedStatusAt: j.appliedStatusAt, appliedNote: j.appliedNote,
    invalid: j.invalid, invalidAt: j.invalidAt,
    linkState: j.linkState, linkStatus: j.linkStatus, verifyBy: j.verifyBy, linkHttp: j.linkHttp,
    linkFinalUrl: j.linkFinalUrl, linkReason: j.linkReason, linkCheckedAt: j.linkCheckedAt,
    linkManual: j.linkManual, missing: j.missing,
    summary: j.description.replace(/\s+/g, ' ').slice(0, 140),
  };
}

function countBy(items, keyFn, limit) {
  const map = new Map();
  for (const it of items) {
    const keys = keyFn(it);
    for (const k of keys) map.set(k, (map.get(k) || 0) + 1);
  }
  const arr = [...map.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  return limit ? arr.slice(0, limit) : arr;
}

let cache = { at: 0, jobs: [], stats: null, meta: null, pending: null };

function invalidateCache() { cache.at = 0; cache.pending = null; }

async function buildData() {
  const [docs, marks, dailyRows] = await Promise.all([
    Job.find({}).lean(),
    JobMark.find({}).lean(),
    DailyStat.find({}).sort({ date: 1 }).lean(),
  ]);
  const markMap = new Map(marks.map(m => [String(m.jobId), m]));
  const jobs = docs.map(derive);
  for (const j of jobs) {
    const m = markMap.get(j.id);
    if (m) {
      if (m.applied) {
        j.applied = true;
        j.appliedAt = m.appliedAt ? new Date(m.appliedAt).toISOString() : null;
        j.appliedStatus = m.appliedStatus || 'pending';
        j.appliedStatusAt = m.appliedStatusAt ? new Date(m.appliedStatusAt).toISOString() : null;
        j.appliedNote = m.appliedNote || '';
      }
      if (m.invalid) {
        j.invalid = true;
        j.invalidAt = m.invalidAt ? new Date(m.invalidAt).toISOString() : null;
      }
      j.linkStatus = m.linkStatus || '';
      j.linkHttp = (m.linkHttp === undefined ? null : m.linkHttp);
      j.linkFinalUrl = m.linkFinalUrl || '';
      j.linkReason = m.linkReason || '';
      j.linkCheckedAt = m.linkCheckedAt ? new Date(m.linkCheckedAt).toISOString() : null;
      j.linkManual = m.linkManual || '';
    }
  }
  for (const j of jobs) {
    if (j.invalid) j.linkState = 'invalid';
    else if (j.linkManual === 'valid') j.linkState = 'ok';
    else if (j.linkStatus === 'dead') j.linkState = 'dead';
    else if (j.linkStatus === 'manual') j.linkState = 'manual';
    else if (j.linkStatus === 'ok') j.linkState = 'ok';
    else j.linkState = 'unknown';
  }
  const linkCounts = { ok: 0, manual: 0, dead: 0, invalid: 0, unknown: 0 };
  for (const j of jobs) linkCounts[j.linkState] = (linkCounts[j.linkState] || 0) + 1;
  const verifyCounts = { machine: 0, human: 0, pending: 0, machineOk: 0, machineDead: 0, humanOk: 0, humanDead: 0 };
  for (const j of jobs) {
    if (j.linkState === 'ok' && j.linkManual === 'valid') { j.verifyBy = 'human'; verifyCounts.human++; verifyCounts.humanOk++; }
    else if (j.linkState === 'invalid') { j.verifyBy = 'human'; verifyCounts.human++; verifyCounts.humanDead++; }
    else if (j.linkState === 'ok') { j.verifyBy = 'machine'; verifyCounts.machine++; verifyCounts.machineOk++; }
    else if (j.linkState === 'dead') { j.verifyBy = 'machine'; verifyCounts.machine++; verifyCounts.machineDead++; }
    else { j.verifyBy = ''; verifyCounts.pending++; }
  }
  // 采集日期趋势：优先读独立表 job_daily_stats；首次为空时用现有数据补建并落表
  let daily = dailyRows.map(r => ({ name: String(r.date), value: Number(r.count) || 0 }));
  if (!daily.length && jobs.length) {
    const map = new Map();
    for (const j of jobs) map.set(j.dateKey, (map.get(j.dateKey) || 0) + 1);
    const rows = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    try {
      await DailyStat.bulkWrite(rows.map(([date, count]) => ({
        updateOne: { filter: { date }, update: { $setOnInsert: { date, count, updatedAt: new Date() } }, upsert: true },
      })), { ordered: false });
    } catch (e) { console.error('[job-insight] seed daily stats failed:', e.message); }
    daily = rows.map(([date, count]) => ({ name: date, value: count }));
  }
  daily = daily.slice(-30);

  // 逻辑删除：链接状态为 invalid/dead 的职位默认不参与列表与统计（保留在库中，不物理删除）
  const activeJobs = jobs.filter(j => j.linkState !== 'invalid' && j.linkState !== 'dead');
  const excludedCount = jobs.length - activeJobs.length;
  const appliedJobs = activeJobs.filter(j => j.applied);
  const stats = {
    generatedAt: new Date().toISOString(),
    total: activeJobs.length,
    totalAll: jobs.length,
    excludedCount,
    companyCount: new Set(activeJobs.map(j => j.companyRaw).filter(Boolean)).size,
    cityCount: new Set(activeJobs.map(j => j.city).filter(c => c && c !== '未标注')).size,
    vectorizedCount: activeJobs.filter(j => j.vectorized).length,
    withDescription: activeJobs.filter(j => j.description).length,
    withSalary: activeJobs.filter(j => j.salary).length,
    appliedCount: appliedJobs.length,
    invalidCount: jobs.filter(j => j.invalid).length,
    linkCounts,
    verifyCounts,
    missingCount: activeJobs.filter(j => j.missing.length).length,
    byCity: countBy(activeJobs, j => [j.city]).filter(x => x.name !== '未标注' || x.value > 0),
    topCompanies: countBy(activeJobs, j => j.companyRaw ? [j.companyRaw] : [], 12),
    byExperience: countBy(activeJobs, j => [j.experienceBucket]),
    byEducation: countBy(activeJobs, j => [j.educationBucket]),
    byJobType: countBy(activeJobs, j => [j.jobType]),
    byDate: [], // 由独立表 job_daily_stats 提供，不扫描 job_listings
    bySource: countBy(activeJobs, j => [j.source]),
    keywords: SKILL_KEYWORDS.map(k => {
      const re = k === 'AI' ? /ai/i : new RegExp(k, 'i');
      return { name: k, value: activeJobs.filter(j => re.test(j.title)).length };
    }).filter(x => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 14),
    recent: [...activeJobs].sort((a, b) => b.crawlDate.localeCompare(a.crawlDate)).slice(0, 6).map(toBrief),
  };
  if (daily.length) stats.byDate = daily; else stats.byDate = [];

  const meta = {
    total: activeJobs.length,
    totalAll: jobs.length,
    excludedCount,
    invalidCount: jobs.filter(j => j.invalid).length,
    linkCounts,
    verifyCounts,
    missingCount: activeJobs.filter(j => j.missing.length).length,
    cities: countBy(activeJobs, j => [j.city]).map(x => ({ name: x.name, count: x.value })),
    companies: countBy(activeJobs, j => j.companyRaw ? [j.companyRaw] : [], 200).map(x => ({ name: x.name, count: x.value })),
    experiences: countBy(activeJobs, j => [j.experienceBucket]).map(x => ({ name: x.name, count: x.value })),
    educations: countBy(activeJobs, j => [j.educationBucket]).map(x => ({ name: x.name, count: x.value })),
    jobTypes: countBy(activeJobs, j => [j.jobType]).map(x => ({ name: x.name, count: x.value })),
    dates: countBy(activeJobs, j => [j.dateKey]).map(x => ({ name: x.name, count: x.value })).sort((a, b) => b.name.localeCompare(a.name)),
    sources: countBy(activeJobs, j => [j.source]).map(x => ({ name: x.name, count: x.value })),
  };
  return { jobs, stats, meta };
}

async function getData(force = false) {
  if (!force && cache.stats && Date.now() - cache.at < CACHE_TTL) return cache;
  if (!cache.pending) {
    cache.pending = buildData().then(data => {
      cache = { ...data, at: Date.now(), pending: null };
      return cache;
    }).catch(err => { cache.pending = null; throw err; });
  }
  return cache.pending;
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: mongoose.connection.readyState === 1,
    service: 'dsh-job-insight',
    version: process.env.JOB_INSIGHT_VERSION || '0.7.0',
    protocol: 2,
    pid: process.pid,
    db: ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState] || 'unknown',
    port: PORT,
    time: new Date().toISOString(),
  });
});

app.get('/api/stats', async (req, res) => {
  try { const d = await getData(); res.json(d.stats); }
  catch (e) { res.status(500).json({ error: 'stats_failed', message: e.message }); }
});

app.get('/api/meta', async (req, res) => {
  try { const d = await getData(); res.json(d.meta); }
  catch (e) { res.status(500).json({ error: 'meta_failed', message: e.message }); }
});

app.get('/api/jobs', async (req, res) => {
  try {
    const d = await getData();
    const q = str(req.query.q).toLowerCase();
    const city = str(req.query.city);
    const company = str(req.query.company);
    const experience = str(req.query.experience);
    const education = str(req.query.education);
    const date = str(req.query.date);
    const vectorized = str(req.query.vectorized);
    const applied = str(req.query.applied);
    const missing = str(req.query.missing);
    const invalid = str(req.query.invalid);
    const link = str(req.query.link);
    const jobType = str(req.query.jobType);
    const sort = str(req.query.sort) || 'newest';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 12));

    let items = d.jobs;
    if (q) {
      const terms = q.split(/\s+/).filter(Boolean);
      items = items.filter(j => {
        const hay = (j.title + ' ' + j.company + ' ' + j.location + ' ' + j.description + ' ' + j.experience + ' ' + j.education).toLowerCase();
        return terms.every(t => hay.includes(t));
      });
    }
    if (city) items = items.filter(j => j.city === city || j.cities.includes(city));
    if (company) items = items.filter(j => j.companyRaw === company);
    if (experience) items = items.filter(j => j.experienceBucket === experience);
    if (education) items = items.filter(j => j.educationBucket === education);
    if (date) items = items.filter(j => j.dateKey === date);
    if (vectorized === '1' || vectorized === 'true') items = items.filter(j => j.vectorized);
    if (vectorized === '0' || vectorized === 'false') items = items.filter(j => !j.vectorized);
    if (applied === '1' || applied === 'true') items = items.filter(j => j.applied);
    if (applied === '0' || applied === 'false') items = items.filter(j => !j.applied);
    if (missing === '1' || missing === 'true') items = items.filter(j => j.missing && j.missing.length);
    if (missing === '0' || missing === 'false') items = items.filter(j => !j.missing || !j.missing.length);
    if (invalid === '1' || invalid === 'true') items = items.filter(j => j.invalid);
    if (invalid === '0' || invalid === 'false') items = items.filter(j => !j.invalid);
    if (jobType) items = items.filter(j => j.jobType === jobType);
    if (link === 'all') { /* 全部（含逻辑删除的失效职位） */ }
    else if (link === 'bad') items = items.filter(j => j.linkState === 'invalid' || j.linkState === 'dead');
    else if (link === 'ok') items = items.filter(j => j.linkState === 'ok');
    else if (link === 'manual') items = items.filter(j => j.linkState === 'manual');
    else if (link === 'dead') items = items.filter(j => j.linkState === 'dead');
    else if (link === 'invalid') items = items.filter(j => j.linkState === 'invalid');
    else if (link === 'unknown') items = items.filter(j => j.linkState === 'unknown');
    else if (!invalid) items = items.filter(j => j.linkState !== 'invalid' && j.linkState !== 'dead');

    items = [...items];
    if (sort === 'title') items.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
    else if (sort === 'company') items.sort((a, b) => a.company.localeCompare(b.company, 'zh') || a.title.localeCompare(b.title, 'zh'));
    else if (sort === 'applied') items.sort((a, b) => (Number(b.applied) - Number(a.applied)) || String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')) || b.crawlDate.localeCompare(a.crawlDate));
    else items.sort((a, b) => b.crawlDate.localeCompare(a.crawlDate) || a.title.localeCompare(b.title, 'zh'));

    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const p = Math.min(page, totalPages);
    const slice = items.slice((p - 1) * pageSize, p * pageSize).map(toBrief);
    res.json({ total, page: p, pageSize, totalPages, appliedTotal: d.jobs.filter(j => j.applied).length, items: slice });
  } catch (e) { res.status(500).json({ error: 'jobs_failed', message: e.message }); }
});

app.get('/api/applied/summary', async (req, res) => {
  try {
    const d = await getData();
    const applied = d.jobs.filter(j => j.applied)
      .sort((a, b) => String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')));
    res.json({
      generatedAt: new Date().toISOString(),
      total: applied.length,
      companyCount: new Set(applied.map(j => j.companyRaw).filter(Boolean)).size,
      cityCount: new Set(applied.map(j => j.city)).size,
      vectorizedCount: applied.filter(j => j.vectorized).length,
      latestAppliedAt: applied.length ? applied[0].appliedAt : null,
      byCity: countBy(applied, j => [j.city]),
      byCompany: countBy(applied, j => [j.companyRaw || '未标注企业'], 10),
      byExperience: countBy(applied, j => [j.experienceBucket]),
      byDate: countBy(applied, j => [String(j.appliedAt || '').slice(0, 10)]).filter(x => x.name && x.name !== 'null').sort((a, b) => a.name.localeCompare(b.name)),
      items: applied.map(toBrief),
    });
  } catch (e) { res.status(500).json({ error: 'applied_summary_failed', message: e.message }); }
});

const EDITABLE_FIELDS = ['title', 'company', 'location', 'city_norm', 'experience', 'education', 'salary', 'job_type', 'notes', 'description', 'url'];

app.put(['/api/jobs/:id', '/api/jobs/:id/edit'], async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const exists = await Job.exists({ _id: id });
    if (!exists) return res.status(404).json({ error: 'not_found' });
    const body = req.body || {};
    const updates = {};
    for (const f of EDITABLE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(body, f)) {
        if (typeof body[f] !== 'string') return res.status(400).json({ error: 'invalid_field', field: f });
        const max = f === 'description' ? 20000 : 500;
        updates[f] = body[f].trim().slice(0, max);
      }
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'no_fields' });
    if (updates.url && !/^https?:\/\//i.test(updates.url)) return res.status(400).json({ error: 'invalid_url' });
    if (Object.prototype.hasOwnProperty.call(updates, 'job_type') && !['正式', '实习'].includes(updates.job_type)) return res.status(400).json({ error: 'invalid_job_type' });
    await Job.updateOne({ _id: id }, { $set: updates });
    invalidateCache();
    const d = await getData();
    const job = d.jobs.find(j => j.id === id);
    res.json({ ok: true, job: job || null });
  } catch (e) { res.status(500).json({ error: 'update_failed', message: e.message }); }
});

app.post('/api/jobs/:id/applied', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const exists = await Job.exists({ _id: id });
    if (!exists) return res.status(404).json({ error: 'not_found' });
    const applied = Boolean(req.body && req.body.applied);
    const now = new Date();
    if (applied) {
      await JobMark.updateOne({ jobId: id }, { $set: { applied: true, appliedAt: now, updatedAt: now }, $setOnInsert: { appliedStatus: 'pending', appliedNote: '' } }, { upsert: true });
    } else {
      await JobMark.updateOne({ jobId: id }, { $set: { applied: false, appliedAt: null, appliedStatus: '', appliedStatusAt: null, updatedAt: now } }, { upsert: true });
    }
    invalidateCache();
    res.json({ ok: true, id, applied, appliedAt: applied ? now.toISOString() : null, appliedStatus: applied ? 'pending' : '' });
  } catch (e) { res.status(500).json({ error: 'mark_failed', message: e.message }); }
});

const APPLIED_STATUSES = ['pending', 'replied', 'rejected', 'declined'];

app.post('/api/jobs/:id/applied-status', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const exists = await Job.exists({ _id: id });
    if (!exists) return res.status(404).json({ error: 'not_found' });
    const status = APPLIED_STATUSES.includes(req.body && req.body.status) ? req.body.status : 'pending';
    const note = str(req.body && req.body.note).slice(0, 1000);
    const now = new Date();
    await JobMark.updateOne({ jobId: id }, {
      $set: { applied: true, appliedAt: now, appliedStatus: status, appliedStatusAt: now, appliedNote: note, updatedAt: now },
      $setOnInsert: { invalid: false, invalidAt: null },
    }, { upsert: true });
    invalidateCache();
    res.json({ ok: true, id, appliedStatus: status, appliedStatusAt: now.toISOString(), appliedNote: note });
  } catch (e) { res.status(500).json({ error: 'applied_status_failed', message: e.message }); }
});

app.post('/api/jobs/:id/invalid', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const exists = await Job.exists({ _id: id });
    if (!exists) return res.status(404).json({ error: 'not_found' });
    const invalid = Boolean(req.body && req.body.invalid);
    const now = new Date();
    if (invalid) {
      await JobMark.updateOne({ jobId: id }, { $set: { invalid: true, invalidAt: now, updatedAt: now } }, { upsert: true });
    } else {
      await JobMark.updateOne({ jobId: id }, { $set: { invalid: false, invalidAt: null, updatedAt: now } }, { upsert: true });
    }
    invalidateCache();
    res.json({ ok: true, id, invalid, invalidAt: invalid ? now.toISOString() : null });
  } catch (e) { res.status(500).json({ error: 'invalid_mark_failed', message: e.message }); }
});

function analysisHash(job) {
  return crypto.createHash('sha1').update([job.title, job.company, job.location, job.experience, job.education, job.salary, job.jobType, job.description].join('\x00')).digest('hex');
}

function normalizeAnalysis(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const strArr = (v) => Array.isArray(v) ? v.map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 8) : [];
  const summary = String(obj.summary || '').trim();
  const analysis = String(obj.analysis || '').trim();
  if (!summary && !analysis) return null;
  return {
    summary: summary || analysis,
    responsibilities: strArr(obj.responsibilities),
    requirements: strArr(obj.requirements),
    keywords: strArr(obj.keywords),
    analysis: analysis || summary,
  };
}

function analysisPrompt(job) {
  const info = {
    title: job.title || '', company: job.company || '', location: job.location || '', jobType: job.jobType || '',
    experience: job.experience || '', education: job.education || '', salary: job.salary || '',
    description: (job.description || '').slice(0, 3000),
  };
  return '你是资深招聘顾问。根据下方职位信息，输出结构化、简洁、忠于原文的中文分析，只输出 JSON，不要编造原文没有的信息（没有就写"未说明"）。\n' +
    'JSON 结构：\n{"summary":"1-2句话概括这个岗位","responsibilities":["职责要点1","职责要点2"],"requirements":["硬性要求1","硬性要求2"],"keywords":["关键词1","关键词2"],"analysis":"2-3句话分析岗位定位、适合人群、需要注意的点"}\n' +
    '职位信息：' + JSON.stringify(info);
}

async function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(timer); }
}

async function analyzeByLocalLocal(prompt) {
  const ollamaUrl = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
  const model = process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b';
  const res = await fetchWithTimeout(ollamaUrl + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false, format: 'json', think: false, keep_alive: '5m', options: { temperature: 0.2, num_ctx: 4096, num_predict: 650 } }),
  }, Number(process.env.OLLAMA_ANALYSIS_TIMEOUT_MS || 40000));
  if (!res.ok) throw new Error('ollama HTTP ' + res.status);
  const data = await res.json();
  const content = data && data.message && data.message.content;
  const parsed = JSON.parse(content);
  const result = normalizeAnalysis(parsed);
  if (!result) throw new Error('ollama invalid result');
  return { provider: 'local', model, result };
}

async function analyzeByDeepSeek(prompt) {
  const key = process.env.DEEPSEEK_API_KEY || '';
  if (!key) throw new Error('DEEPSEEK_API_KEY not configured');
  const model = process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat';
  const res = await fetchWithTimeout('https://api.deepseek.com/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_tokens: 800, response_format: { type: 'json_object' } }),
  }, Number(process.env.DEEPSEEK_ANALYSIS_TIMEOUT_MS || 45000));
  if (!res.ok) throw new Error('deepseek HTTP ' + res.status);
  const data = await res.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  const result = normalizeAnalysis(JSON.parse(content));
  if (!result) throw new Error('deepseek invalid result');
  return { provider: 'deepseek', model, result };
}

async function ensureResume() {
  let doc = await Resume.findOne({ key: 'default' });
  if (!doc) doc = await Resume.create({ key: 'default', name: '我的简历', fileName: '', rawText: '', rows: [], parsedBy: '' });
  return doc;
}

function normalizeProfile(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const f = (v, max) => str(v).trim().slice(0, max);
  const av = str(p.avatar);
  return {
    name: f(p.name, 40), phone: f(p.phone, 40), email: f(p.email, 80),
    city: f(p.city, 40), jobIntention: f(p.jobIntention, 120), advantage: f(p.advantage, 3000),
    avatar: /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(av) ? av.slice(0, 800000) : '',
  };
}

function serializeResume(doc) {
  const rows = (doc.rows || []).slice().sort((a, b) => (a.sort || 0) - (b.sort || 0)).map(r => ({
    rowId: r.rowId || '', section: r.section || '', title: r.title || '', organization: r.organization || '',
    role: r.role || '', period: r.period || '', description: r.description || '',
    cols: Math.min(3, Math.max(1, parseInt(r.cols, 10) || 1)),
  }));
  return { id: String(doc._id), name: doc.name || '我的简历', fileName: doc.fileName || '', rawText: doc.rawText || '', rows, profile: normalizeProfile(doc.profile), screening: doc.screening || null, parsedBy: doc.parsedBy || '', createdAt: doc.createdAt, updatedAt: doc.updatedAt };
}

function cleanResumeRow(body) {
  const f = (v, max) => str(v).slice(0, max);
  const cols = Math.min(3, Math.max(1, parseInt(body.cols, 10) || 1));
  return {
    section: f(body.section, 40) || '其他',
    title: f(body.title, 120),
    organization: f(body.organization, 120),
    role: f(body.role, 100),
    period: f(body.period, 80),
    description: f(body.description, 4000),
    cols,
  };
}

function normalizeResumeRows(rawRows) {
  if (!Array.isArray(rawRows)) return [];
  const rows = [];
  for (const r of rawRows.slice(0, 80)) {
    if (!r || typeof r !== 'object') continue;
    const row = cleanResumeRow(r);
    row.rowId = crypto.randomUUID();
    row.sort = rows.length;
    if (row.section || row.title || row.organization || row.role || row.period || row.description) rows.push(row);
  }
  return rows;
}

async function callOllamaJson(prompt, opts = {}) {
  const ollamaUrl = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
  const model = opts.model || process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b';
  const res = await fetchWithTimeout(ollamaUrl + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false, format: 'json', think: false, keep_alive: '5m', options: { temperature: 0.2, num_ctx: opts.num_ctx || 4096, num_predict: opts.num_predict || 650 } }),
  }, opts.timeoutMs || 30000);
  if (!res.ok) throw new Error('ollama HTTP ' + res.status);
  const data = await res.json();
  const content = data && data.message && data.message.content;
  return JSON.parse(content);
}

async function callDeepSeekJson(prompt, opts = {}) {
  const key = process.env.DEEPSEEK_API_KEY || '';
  if (!key) throw new Error('DEEPSEEK_API_KEY not configured');
  const model = opts.model || process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat';
  const res = await fetchWithTimeout('https://api.deepseek.com/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_tokens: opts.max_tokens || 1600, response_format: { type: 'json_object' } }),
  }, opts.timeoutMs || 55000);
  if (!res.ok) throw new Error('deepseek HTTP ' + res.status);
  const data = await res.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return JSON.parse(content);
}

function ruleParseResume(text) {
  const rawLines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  const profile = { name: '', phone: '', email: '', city: '', jobIntention: '', advantage: '', avatar: '' };
  const head = rawLines.slice(0, 12);
  const phone = text.match(/1[3-9]\d{9}/); if (phone) profile.phone = phone[0];
  const email = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/); if (email) profile.email = email[0];
  const intent = rawLines.find(l => /求职意向|意向岗位|应聘职位|目标职位/.test(l));
  if (intent) profile.jobIntention = intent.replace(/(?:求职意向|意向岗位|应聘职位|目标职位)\s*[:：]?/, '').trim().slice(0, 120);
  const cityLine = rawLines.find(l => /^(所在城市|现居|居住地|城市)/.test(l));
  if (cityLine) profile.city = cityLine.replace(/^(所在城市|现居地?|居住地|城市)\s*[:：]?/, '').trim().slice(0, 40);
  const nameLine = head.find(l => /^[\u4e00-\u9fa5]{2,4}$/.test(l));
  if (nameLine) profile.name = nameLine;
  const advLine = head.find(l => /^(个人优势|自我评价|自我介绍|个人总结)\s*[:：]/.test(l));
  if (advLine) profile.advantage = advLine.replace(/^(个人优势|自我评价|自我介绍|个人总结)\s*[:：]/, '').trim().slice(0, 3000);

  const SECTION_RE = /^(教育经历|教育背景|学习经历|工作经历|工作经验|实习经历|实习经验|项目经历|项目经验|科研经历|科研项目|校园经历|校园实践|获奖情况|获奖经历|荣誉奖项|荣誉证书|证书|资格证书|专业技能|技能特长|技能|个人优势|自我评价|自我介绍|个人总结|语言能力|培训经历)/;
  const DATE_RE = /((?:19|20)\d{2})\s*[.\-\/年]?\s*(?:\d{1,2}\s*[月.]?)?\s*(?:-|–|—|~|至|到)\s*(?:(?:19|20)\d{2}\s*[.\-\/年]?\s*(?:\d{1,2}\s*[月.]?)?|至今|现在)/;
  const blocks = [];
  let cur = null;
  for (const line of rawLines) {
    const compact = line.replace(/^[#*\-\s]+/, '').replace(/[:：]$/, '').trim();
    if (compact.length <= 18 && SECTION_RE.test(compact) && !DATE_RE.test(compact)) {
      const name = compact.match(SECTION_RE)[1];
      cur = { name, lines: [] };
      blocks.push(cur);
      continue;
    }
    if (cur) cur.lines.push(line);
  }

  const rows = [];
  for (const b of blocks) {
    const secName = b.name;
    const advKey = /个人优势|自我评价|自我介绍|个人总结/.test(secName);
    if (advKey) {
      if (!profile.advantage) profile.advantage = b.lines.join('\n').slice(0, 3000);
      else profile.advantage = (profile.advantage + '\n' + b.lines.join('\n')).slice(0, 3000);
      continue;
    }
    if (!b.lines.length) continue;
    const hasDates = b.lines.some(l => DATE_RE.test(l));
    if (!hasDates) {
      rows.push({ section: secName, title: '', organization: '', role: '', period: '', description: b.lines.join('\n').slice(0, 2000) });
      continue;
    }
    let item = null;
    const items = [];
    for (const line of b.lines) {
      const dm = line.match(DATE_RE);
      if (dm) {
        if (item) items.push(item);
        item = { header: line, period: dm[0], desc: [] };
      } else if (item) {
        item.desc.push(line);
      } else {
        item = { header: line, period: '', desc: [] };
      }
    }
    if (item) items.push(item);
    for (const it of items) {
      let rest = it.header.replace(it.period, '').replace(/^[|｜,，;；\s\-]+/, '').trim();
      const toks = rest.split(/\s*[|｜]\s*|\s{2,}|\s*[·•]\s*/).filter(Boolean);
      let title = '', org = '', role = '';
      if (toks.length >= 2) {
        org = toks[0]; title = toks.slice(1).join(' ').slice(0, 120);
      } else {
        rest = toks[0] || rest;
        const orgMatch = rest.match(/([\u4e00-\u9fa5A-Za-z0-9（）()]{2,20}(?:有限公司|有限责任公司|股份有限公司|集团|公司|银行|研究院|研究所|实验室|大学|学院|学校|中心))/);
        if (orgMatch) org = orgMatch[0];
        const roleMatch = rest.match(/([一-龥A-Za-z0-9]{1,12}(?:实习生|工程师|经理|专员|主管|设计师|分析师|研究员|顾问|助理|开发|运营|产品经理|教师|讲师))/);
        if (roleMatch) role = roleMatch[0];
        const leftover = rest.replace(org, '').replace(role, '').replace(/^[\s\-—,，]+|[\s\-—,，]+$/g, '');
        if (secName.includes('教育')) {
          if (!org) { const sc = rest.match(/([\u4e00-\u9fa5]{2,12}(?:大学|学院|学校))/); if (sc) org = sc[0]; }
          title = leftover.replace(org, '').trim();
        } else if (secName.includes('技能') || secName.includes('证书')) {
          title = leftover.trim() || rest;
        } else {
          title = leftover.trim() || role || rest;
        }
      }
      rows.push({
        section: secName, title, organization: org,
        role: secName.includes('教育') ? (rest.match(/(本科|硕士|博士|研究生|专科|大专|学士|高中)/) || [''])[0] : role,
        period: it.period, description: it.desc.join('\n').slice(0, 2000),
      });
    }
  }
  return { profile, rows: rows.slice(0, 80) };
}

function resumeParseScore(rows, prof) {
  let score = Math.min(rows.length, 20) * 1;
  for (const r of rows.slice(0, 30)) {
    for (const k of ['title', 'organization', 'role', 'period', 'description']) if (r && str(r[k])) score += 1;
  }
  score += new Set((rows || []).map(r => r && r.section).filter(Boolean)).size * 2;
  for (const k of ['name', 'phone', 'email', 'city', 'jobIntention', 'advantage']) if (prof && str(prof[k])) score += 1;
  return score;
}

function mergeProfiles(primary, fallback) {
  const a = normalizeProfile(primary), b = normalizeProfile(fallback);
  const out = {};
  for (const k of Object.keys(b)) out[k] = a[k] || b[k];
  return out;
}

function layoutToText(layout, maxLines, maxChars) {
  if (!layout || !Array.isArray(layout.lines) || !layout.lines.length) return '';
  const out = [];
  let total = 0;
  for (const l of layout.lines.slice(0, maxLines)) {
    const parts = ['P' + (l.page || 1), 'x=' + Math.round(l.x || 0), 'y=' + Math.round(l.y || 0)];
    if (l.x1) parts.push('x1=' + Math.round(l.x1));
    if (l.size) parts.push('s=' + l.size);
    if (l.bold) parts.push('bold');
    if (l.style) parts.push('[' + l.style + ']');
    const line = parts.join(' ') + ' | ' + String(l.text || '').slice(0, 200);
    if (total + line.length + 1 > maxChars) break;
    out.push(line);
    total += line.length + 1;
  }
  return out.join('\n');
}

async function extractResumeRowsLLM(text, fileName, layout, mode) {
  const layoutLocal = layoutToText(layout, 130, 3500);
  const layoutFull = layoutToText(layout, 420, 12000);
  const hasLayout = Boolean(layoutLocal);

  const rulesText = '规则：\n' +
    '1. section 优先使用简历原文中的板块标题（如 教育背景、教育经历、实习经历、工作经历、项目经历、科研经历、校园经历、获奖情况、专业技能、证书）；原文没有明确标题时，根据内容归纳中文板块名，不要硬套原文没有的板块。\n' +
    '2. 根据内容判断字段归属：学校/公司/机构 → organization；职位/角色/学位 → role；起止时间 → period；项目名/专业名/技能名/证书名 → title；职责、成果、课程、成绩、亮点等 → description。\n' +
    '3. 同一段经历或同一项内容合并在一条记录里；单位、时间或板块变化时拆分成新记录。\n' +
    '4. 只提取原文已有信息，缺失字段填空字符串，不要编造；数字和时间原样保留。\n' +
    '5. 自我评价/个人优势放 profile.advantage；姓名、手机号、邮箱、城市、求职意向放 profile 对应字段。\n';
  const coordRules = '6. 你必须结合坐标判断版面结构：y 越小越靠上、x 越小越靠左；若同一 y 区域同时存在明显靠左（x 小）和靠右（x 大）的两组内容，说明是左右分栏，应分别按栏自上而下阅读，不要把左右栏拼成一行。\n' +
    '7. 板块标题通常单独成行、x 较小、s（字号）较大或 bold；从该标题的 y 往下一直到下一个板块标题之前的条目都属于该板块。\n' +
    '8. 同一板块里，时间/单位/职位行通常靠左对齐并开启一条新记录；其下方 y 略大且 x 与该条目同栏的描述行都归入这条记录，即使它出现在其他栏目文字之后。\n' +
    '9. [Table] 表示表格单元格：同一行的 y 相同、不同列 x 不同；请按 y 归行、按 x 分列判断每个单元格归属，不要把表格内容平均塞进同一字段。\n' +
    '10. 如果判断不确定，优先保持原文板块名和条目数量，宁可将描述放长也不要丢弃内容。\n';

  const buildPrompt = (contentBlock, extra, useCoords) => {
    const jsonShape = '{"profile":{"name":"姓名","phone":"手机号","email":"邮箱","city":"所在城市","jobIntention":"求职意向","advantage":"个人优势/自我评价"},"rows":[{"section":"板块名","title":"条目标题","organization":"单位","role":"角色/职位/学位","period":"时间范围","description":"详细描述"}]}';
    return '你是专业的简历结构化助手。请把简历解析成结构化 JSON，只输出 JSON，不要解释：\n' + jsonShape + '\n' +
      rulesText + (useCoords ? coordRules : '') +
      (extra || '') +
      '文件名：' + fileName + '\n' +
      (useCoords ? '带坐标文本行：\n' + contentBlock : '简历文本：\n' + contentBlock);
  };

  let lastErr = '';
  const rule = ruleParseResume(text);
  const ruleRows = normalizeResumeRows(rule.rows);
  const ruleProfile = normalizeProfile(rule.profile);
  const ruleScore = resumeParseScore(ruleRows, ruleProfile);
  let best = { provider: 'rule', model: '规则解析', rows: ruleRows, profile: ruleProfile, score: ruleScore };
  const minGood = () => !ruleRows.length ? 1 : Math.max(8, ruleScore * 0.8);
  const accept = (rows, profile) => rows.length && resumeParseScore(rows, profile) >= minGood();

  // ===== 测试模式：用于对比 API 能力与坐标效果 =====
  if (mode === 'api-text') {
    const raw = await callDeepSeekJson(buildPrompt(text.slice(0, 9000), '', false), { timeoutMs: 60000, max_tokens: 2800 });
    const rows = normalizeResumeRows(raw && raw.rows);
    return { provider: 'test-api-text', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', rows, profile: normalizeProfile(raw && raw.profile) };
  }
  if (mode === 'api-coords') {
    const raw = await callDeepSeekJson(buildPrompt(hasLayout ? layoutFull : text.slice(0, 9000), '', hasLayout), { timeoutMs: 60000, max_tokens: 2800 });
    const rows = normalizeResumeRows(raw && raw.rows);
    return { provider: 'test-api-coords', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', rows, profile: normalizeProfile(raw && raw.profile) };
  }
  if (mode === 'local-coords') {
    const raw = await callOllamaJson(buildPrompt(hasLayout ? layoutLocal : text.slice(0, 3600), '', hasLayout), { timeoutMs: 60000, num_ctx: 8192, num_predict: 2400 });
    const rows = normalizeResumeRows(raw && raw.rows);
    return { provider: 'test-local-coords', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', rows, profile: normalizeProfile(raw && raw.profile) };
  }
  if (mode === 'local-text') {
    const raw = await callOllamaJson(buildPrompt(text.slice(0, 3600), '', false), { timeoutMs: 60000, num_ctx: 8192, num_predict: 2400 });
    const rows = normalizeResumeRows(raw && raw.rows);
    return { provider: 'test-local-text', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', rows, profile: normalizeProfile(raw && raw.profile) };
  }

  // 1) 本地模型：带坐标先做粗标（无坐标时用纯文本）
  let localOut = null;
  let localScore = 0;
  try {
    const content = hasLayout ? layoutLocal : text.slice(0, 3600);
    const raw = await callOllamaJson(buildPrompt(content), { timeoutMs: Number(process.env.RESUME_LOCAL_TIMEOUT_MS || 40000), num_ctx: 8192, num_predict: 2200 });
    const rows = normalizeResumeRows(raw && raw.rows);
    const profile = mergeProfiles(raw && raw.profile, ruleProfile);
    const score = resumeParseScore(rows, profile);
    localOut = { rows, profile, score };
    localScore = score;
    if (rows.length && score > best.score) best = { provider: 'local', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', rows, profile, score };
    if (rows.length && !hasLayout && accept(rows, profile)) {
      return { provider: 'local', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', rows, profile };
    }
    if (!rows.length) lastErr = 'local empty rows';
  } catch (e) { lastErr = 'local: ' + e.message; }

  // 2) DeepSeek：带坐标时对本地粗标结果做矫正；本地失败则直接解析
  try {
    let content = hasLayout ? layoutFull : text.slice(0, 9000);
    let extra = '';
    if (hasLayout && localOut && localOut.rows.length) {
      const draft = { profile: localOut.profile, rows: localOut.rows.map(r => ({ section: r.section, title: r.title, organization: r.organization, role: r.role, period: r.period, description: r.description })) };
      extra = '\n以下是本地模型的初步解析结果（可能有字段错位、板块拆分不准或遗漏），请依据带坐标原文逐条校正、合并或拆分，输出校正后的完整结果：\n' + JSON.stringify(draft).slice(0, 5000) + '\n';
    }
    const raw = await callDeepSeekJson(buildPrompt(content, extra), { timeoutMs: 60000, max_tokens: 2800 });
    const rows = normalizeResumeRows(raw && raw.rows);
    const profile = mergeProfiles(raw && raw.profile, ruleProfile);
    const score = resumeParseScore(rows, profile);
    const isCorrection = hasLayout && localOut && localOut.rows.length;
    const localUsable = Boolean(localOut && localOut.rows.length);
    if (rows.length && (!localUsable || accept(rows, profile) || score >= localScore)) {
      return { provider: isCorrection ? 'local+deepseek' : 'deepseek', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', rows, profile };
    }
    if (rows.length && score > best.score) best = { provider: isCorrection ? 'local+deepseek' : 'deepseek', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', rows, profile, score };
    lastErr += ' | deepseek: ' + (rows.length ? 'low quality' : 'empty rows');
  } catch (e) { lastErr += ' | deepseek: ' + e.message; }

  // 3) 兜底：本地 / 规则解析结果
  if (localOut && localOut.rows.length && localOut.score >= best.score) {
    return { provider: 'local', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', rows: localOut.rows, profile: localOut.profile };
  }
  if (best.rows.length) return { provider: best.provider, model: best.model, rows: best.rows, profile: best.profile };
  throw new Error(lastErr || 'resume parse failed');
}

async function optimizeResumeText(text, section, title) {
  const prompt = '你是资深简历优化顾问。请优化下面这段简历描述文字，使其更专业、简洁、结果导向，突出职责、技术和成果；保持原有事实，不要编造原文没有的数据或经历；使用中文；只输出 JSON，不要解释：{"optimized":"优化后的文字"}\n' +
    '所属板块：' + (section || '') + '；标题：' + (title || '') + '\n原文：\n' + text;
  let lastErr = '';
  try {
    const raw = await callOllamaJson(prompt, { timeoutMs: Number(process.env.RESUME_OPTIMIZE_LOCAL_TIMEOUT_MS || 30000), num_ctx: 4096, num_predict: 700 });
    const optimized = str(raw && raw.optimized);
    if (optimized) return { provider: 'local', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', optimized };
    lastErr = 'local empty';
  } catch (e) { lastErr = 'local: ' + e.message; }
  try {
    const raw = await callDeepSeekJson(prompt, { timeoutMs: 50000, max_tokens: 900 });
    const optimized = str(raw && raw.optimized);
    if (optimized) return { provider: 'deepseek', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', optimized };
    lastErr += ' | deepseek empty';
  } catch (e) { lastErr += ' | deepseek: ' + e.message; }
  throw new Error(lastErr);
}

app.get('/api/resume', async (req, res) => {
  try {
    const doc = await ensureResume();
    let data = serializeResume(doc);
    const q = str(req.query.q).toLowerCase();
    if (q) data = { ...data, rows: data.rows.filter(r => (r.section + ' ' + r.title + ' ' + r.organization + ' ' + r.role + ' ' + r.period + ' ' + r.description).toLowerCase().includes(q)) };
    res.json(data);
  } catch (e) { res.status(500).json({ error: 'resume_get_failed', message: e.message }); }
});

function resumeForScreening(doc) {
  const p = normalizeProfile(doc.profile);
  const rows = serializeResume(doc).rows;
  const lines = [];
  lines.push('姓名：' + (p.name || '未填写') + '；求职意向：' + (p.jobIntention || '未填写') + '；城市：' + (p.city || '未填写'));
  lines.push('手机：' + (p.phone || '未填写') + '；邮箱：' + (p.email || '未填写'));
  if (p.advantage) lines.push('个人优势/自我评价：' + p.advantage);
  for (const r of rows) {
    lines.push('[' + (r.section || '') + '] ' + [r.title, r.organization, r.role, r.period].filter(Boolean).join(' | ') + (r.description ? '\n' + r.description : ''));
  }
  return lines.join('\n').slice(0, 7000);
}

function normalizeScreening(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const ki = r.keyInfo && typeof r.keyInfo === 'object' ? r.keyInfo : {};
  const arr = (v, max = 12) => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? v.split(/[、,，;；\n]/) : []))
    .map(x => str(typeof x === 'object' ? (x.title || x.name || JSON.stringify(x)) : x).trim()).filter(Boolean).slice(0, max);
  const strField = (v, max = 120) => str(v).trim().slice(0, max);
  const opinions = (Array.isArray(r.opinions) ? r.opinions : []).slice(0, 8).map(o => {
    if (typeof o === 'string') return { title: '建议', detail: o.slice(0, 600) };
    return { title: strField(o && (o.title || o.name), 60) || '建议', detail: str(o && (o.detail || o.content || o.text || '')).trim().slice(0, 800) };
  }).filter(o => o.detail);
  return {
    keyInfo: {
      name: strField(ki.name, 40), jobIntention: strField(ki.jobIntention, 120), city: strField(ki.city, 40),
      education: strField(ki.education, 120), experience: strField(ki.experience, 120),
      skills: arr(ki.skills, 20), highlights: arr(ki.highlights, 12), risks: arr(ki.risks, 10),
      suggestedRoles: arr(ki.suggestedRoles, 10), keywords: arr(ki.keywords, 20),
    },
    opinions,
  };
}

async function screenResumeContent(summary) {
  const shape = '{"keyInfo":{"name":"姓名","jobIntention":"求职意向","city":"城市","education":"最高学历/学校/专业","experience":"工作或实习年限（如 应届生 / 2年）","skills":["技能关键词"],"highlights":["简历亮点"],"risks":["筛选时的风险或短板"],"suggestedRoles":["适合投递的岗位方向"],"keywords":["HR/ATS 筛选关键词"]},"opinions":[{"title":"建议标题","detail":"具体可执行的修改建议"}]}';
  const prompt = '你是资深招聘顾问兼 ATS 简历筛选专家。请根据下面这份简历，站在 HR 筛选简历的角度：\n' +
    '1) 提取筛选时最关注的关键信息（姓名、求职意向、城市、学历、经验、技能、亮点、风险、建议岗位、筛选关键词）；\n' +
    '2) 给出 4-6 条具体、可执行的优化意见（title 简短，detail 说明原因和怎么改）。\n' +
    '只基于简历已有信息，不要编造；缺失的信息写“未填写”或留空数组。只输出 JSON，不要解释：\n' + shape + '\n简历内容：\n' + summary;
  let localOut = null; let localErr = '';
  try {
    const raw = await callOllamaJson(prompt, { timeoutMs: Number(process.env.RESUME_SCREEN_LOCAL_TIMEOUT_MS || 35000), num_ctx: 6144, num_predict: 1400 });
    localOut = normalizeScreening(raw);
    const usable = localOut.keyInfo.skills.length + localOut.keyInfo.highlights.length + localOut.opinions.length;
    if (usable < 2) localOut = null;
  } catch (e) { localErr = e.message; }
  // API 细走：本地有结果则校正补全；本地不可用则直接由 API 完成全部内容
  try {
    const extra = localOut ? '\n以下是本地模型的初步筛选结果，请校正、补充并完善（可修正字段、增加/改写意见）：\n' + JSON.stringify(localOut).slice(0, 5000) + '\n' : '';
    const raw = await callDeepSeekJson(prompt.replace('只输出 JSON，不要解释：', extra + '只输出 JSON，不要解释：'), { timeoutMs: 60000, max_tokens: 2200 });
    const out = normalizeScreening(raw);
    const usable = out.keyInfo.skills.length + out.keyInfo.highlights.length + out.opinions.length;
    if (usable >= 2) return { provider: localOut ? 'local+deepseek' : 'deepseek', model: process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat', screening: out };
  } catch (e) { localErr += ' | deepseek: ' + e.message; }
  if (localOut) return { provider: 'local', model: process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b', screening: localOut };
  throw new Error(localErr || 'resume screening failed');
}

app.get('/api/resume/screening', async (req, res) => {
  try {
    const doc = await ensureResume();
    res.json({ ok: true, screening: doc.screening || null });
  } catch (e) { res.status(500).json({ error: 'resume_screening_get_failed', message: e.message }); }
});

app.post('/api/resume/screen', async (req, res) => {
  try {
    const doc = await ensureResume();
    const summary = resumeForScreening(doc);
    if (!summary || summary.length < 20) return res.status(400).json({ error: 'empty_resume', message: '简历内容为空，请先填写并保存简历' });
    const started = Date.now();
    const out = await screenResumeContent(summary);
    const record = { provider: out.provider, model: out.model, screening: out.screening, analyzedAt: new Date().toISOString(), elapsedMs: Date.now() - started };
    doc.screening = record;
    doc.markModified('screening');
    await doc.save();
    res.json({ ok: true, ...record });
  } catch (e) { res.status(502).json({ error: 'resume_screening_failed', message: e.message }); }
});

app.post('/api/resume/save-all', async (req, res) => {
  try {
    const doc = await ensureResume();
    const body = req.body || {};
    if (body.profile) {
      doc.profile = normalizeProfile(body.profile);
      doc.markModified('profile');
    }
    if (typeof body.fileName === 'string') doc.fileName = body.fileName.slice(0, 200);
    if (typeof body.rawText === 'string') doc.rawText = body.rawText.slice(0, 40000);
    if (typeof body.parsedBy === 'string') doc.parsedBy = body.parsedBy.slice(0, 40);
    if (Array.isArray(body.rows)) {
      const rows = normalizeResumeRows(body.rows);
      doc.rows = rows;
      doc.markModified('rows');
    }
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, resume: serializeResume(doc) });
  } catch (e) { res.status(500).json({ error: 'resume_save_all_failed', message: e.message }); }
});

app.put('/api/resume/profile', async (req, res) => {
  try {
    const doc = await ensureResume();
    doc.profile = normalizeProfile(req.body || {});
    doc.markModified('profile');
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, profile: normalizeProfile(doc.profile), updatedAt: doc.updatedAt });
  } catch (e) { res.status(500).json({ error: 'resume_profile_failed', message: e.message }); }
});

app.put('/api/resume/meta', async (req, res) => {
  try {
    const doc = await ensureResume();
    if (req.body && typeof req.body.name === 'string') doc.name = req.body.name.trim().slice(0, 60) || '我的简历';
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, resume: serializeResume(doc) });
  } catch (e) { res.status(500).json({ error: 'resume_meta_failed', message: e.message }); }
});

app.post('/api/resume/rows', async (req, res) => {
  try {
    const doc = await ensureResume();
    const row = cleanResumeRow(req.body || {});
    row.rowId = crypto.randomUUID();
    row.sort = (doc.rows && doc.rows.length) ? Math.max(...doc.rows.map(r => Number(r.sort) || 0)) + 1 : 0;
    doc.rows.push(row);
    doc.markModified('rows');
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, row });
  } catch (e) { res.status(500).json({ error: 'resume_row_add_failed', message: e.message }); }
});

app.put('/api/resume/rows/:rowId', async (req, res) => {
  try {
    const doc = await ensureResume();
    const row = (doc.rows || []).find(r => r.rowId === req.params.rowId);
    if (!row) return res.status(404).json({ error: 'row_not_found' });
    const cleaned = cleanResumeRow({ ...row, ...(req.body || {}) });
    Object.assign(row, cleaned);
    doc.markModified('rows');
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, row });
  } catch (e) { res.status(500).json({ error: 'resume_row_update_failed', message: e.message }); }
});

app.delete('/api/resume/rows/:rowId', async (req, res) => {
  try {
    const doc = await ensureResume();
    const before = (doc.rows || []).length;
    doc.rows = (doc.rows || []).filter(r => r.rowId !== req.params.rowId);
    if (doc.rows.length === before) return res.status(404).json({ error: 'row_not_found' });
    doc.markModified('rows');
    doc.updatedAt = new Date();
    await doc.save();
    res.json({ ok: true, rowsCount: doc.rows.length });
  } catch (e) { res.status(500).json({ error: 'resume_row_delete_failed', message: e.message }); }
});

app.post('/api/resume/upload', async (req, res) => {
  try {
    const fileName = str(req.body && req.body.fileName) || 'resume.txt';
    const b64 = String((req.body && req.body.contentBase64) || '').replace(/^data:[^,]*,/, '');
    if (!b64) return res.status(400).json({ error: 'empty_file', message: '没有收到文件内容' });
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) return res.status(400).json({ error: 'empty_file', message: '文件内容为空' });
    if (buf.length > 10 * 1024 * 1024) return res.status(413).json({ error: 'file_too_large', message: '文件不能超过 10MB' });
    const ext = path.extname(fileName).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.txt';
    if (!['.pdf', '.docx', '.txt', '.md', '.markdown'].includes(ext)) return res.status(400).json({ error: 'unsupported_type', message: '仅支持 PDF、DOCX、TXT、MD 文件' });
    const dir = path.resolve(__dirname, 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, 'resume_' + Date.now() + ext);
    fs.writeFileSync(filePath, buf);
    let text = ''; let layout = null;
    try {
      const rawOut = execFileSync('python', [path.join(__dirname, 'extract_resume.py'), '--json', filePath], { encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }).trim();
      try {
        const parsed = JSON.parse(rawOut);
        text = String(parsed.text || '');
        layout = parsed.layout || null;
      } catch (e) { text = rawOut; }
    } catch (e) {
      return res.status(400).json({ error: 'extract_failed', message: '读取简历文本失败（扫描版 PDF 可能无法提取文字）' });
    }
    if (!text || text.length < 15) return res.status(400).json({ error: 'empty_text', message: '没有从文件中识别到文字，请换用可复制文字的 PDF 或 Word/文本文件' });
    let rows = []; let parsedBy = 'raw'; let profile = null;
    try {
      const out = await extractResumeRowsLLM(text, fileName, layout, (req.body && req.body.mode) || '');
      rows = out.rows; parsedBy = out.provider; profile = out.profile;
    } catch (e) {
      rows = [{ rowId: crypto.randomUUID(), section: '简历原文', title: fileName, organization: '', role: '', period: '', description: text.slice(0, 5000), sort: 0 }];
      parsedBy = 'raw';
    }
    if (!profile) {
      const head = text.slice(0, 400);
      profile = {
        phone: (text.match(/1[3-9]\d{9}/) || [''])[0],
        email: (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [''])[0],
        name: '', city: '', jobIntention: '', advantage: '',
      };
    }
    if (req.body && req.body.parseOnly) {
      return res.json({
        ok: true,
        parsedBy,
        draft: {
          fileName,
          rawText: text.slice(0, 40000),
          parsedBy,
          profile: normalizeProfile(profile),
          rows: rows.map((r, i) => ({ ...r, rowId: 'local-' + crypto.randomUUID(), sort: i })),
        },
      });
    }
    const doc = await ensureResume();
    doc.fileName = fileName;
    doc.rawText = text.slice(0, 40000);
    doc.profile = normalizeProfile(profile);
    doc.markModified('profile');
    doc.rows = rows.map((r, i) => ({ ...r, sort: i }));
    doc.parsedBy = parsedBy;
    doc.updatedAt = new Date();
    doc.markModified('rows');
    await doc.save();
    res.json({ ok: true, parsedBy, resume: serializeResume(doc) });
  } catch (e) { res.status(500).json({ error: 'resume_upload_failed', message: e.message }); }
});

app.post('/api/resume/optimize', async (req, res) => {
  try {
    const text = str(req.body && req.body.text);
    if (!text || text.length < 4) return res.status(400).json({ error: 'empty_text', message: '请先填写需要优化的描述' });
    if (text.length > 5000) return res.status(400).json({ error: 'text_too_long', message: '单段描述请控制在 5000 字以内' });
    const started = Date.now();
    const out = await optimizeResumeText(text, str(req.body && req.body.section), str(req.body && req.body.title));
    res.json({ ok: true, provider: out.provider, model: out.model, optimized: out.optimized, elapsedMs: Date.now() - started });
  } catch (e) { res.status(502).json({ error: 'optimize_failed', message: e.message }); }
});

app.get('/api/jobs/:id/analysis', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const d = await getData();
    const job = d.jobs.find(j => j.id === id);
    if (!job) return res.status(404).json({ error: 'not_found' });
    const cached = await JobAnalysis.findOne({ jobId: id }).lean();
    if (!cached || cached.descHash !== analysisHash(job)) return res.json({ exists: false });
    res.json({ exists: true, cached: true, provider: cached.provider, model: cached.model, result: cached.result, generatedAt: cached.createdAt });
  } catch (e) { res.status(500).json({ error: 'analysis_get_failed', message: e.message }); }
});

app.post('/api/jobs/:id/analyze', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const d = await getData();
    const job = d.jobs.find(j => j.id === id);
    if (!job) return res.status(404).json({ error: 'not_found' });
    const hash = analysisHash(job);
    const force = Boolean(req.body && req.body.force);
    if (!force) {
      const cached = await JobAnalysis.findOne({ jobId: id }).lean();
      if (cached && cached.descHash === hash) {
        return res.json({ ok: true, cached: true, provider: cached.provider, model: cached.model, result: cached.result, generatedAt: cached.createdAt, elapsedMs: cached.elapsedMs || 0 });
      }
    }
    if (!job.description || job.description.trim().length < 10) return res.status(400).json({ error: 'no_description', message: '该职位缺少描述，无法分析' });
    const prompt = analysisPrompt(job);
    const started = Date.now();
    let out = null; let lastErr = '';
    try { out = await analyzeByLocalLocal(prompt); }
    catch (e1) { lastErr = 'local: ' + e1.message; }
    if (!out) {
      try { out = await analyzeByDeepSeek(prompt); }
      catch (e2) { lastErr += ' | deepseek: ' + e2.message; }
    }
    if (!out) return res.status(502).json({ error: 'analyze_failed', message: lastErr });
    const elapsedMs = Date.now() - started;
    const now = new Date();
    const doc = { jobId: id, descHash: hash, result: out.result, provider: out.provider, model: out.model, elapsedMs, createdAt: now };
    await JobAnalysis.updateOne({ jobId: id }, { $set: doc }, { upsert: true });
    res.json({ ok: true, cached: false, provider: out.provider, model: out.model, result: out.result, generatedAt: now, elapsedMs });
  } catch (e) { res.status(500).json({ error: 'analysis_failed', message: e.message }); }
});

app.delete('/api/jobs/:id', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const doc = await Job.findById(id).lean();
    if (!doc) return res.status(404).json({ error: 'not_found' });
    await Job.deleteOne({ _id: id });
    await JobMark.deleteOne({ jobId: id });
    let vectorDeleted = false;
    try {
      if (fs.existsSync(VECTOR_DELETE_SCRIPT)) {
        execFileSync('python', [VECTOR_DELETE_SCRIPT, id], { timeout: 15000, windowsHide: true, stdio: 'ignore' });
        vectorDeleted = true;
      }
    } catch (e) { console.error('[job-insight] vector delete failed:', e.message); }
    invalidateCache();
    res.json({ ok: true, id, deletedFrom: 'job_listings', vectorDeleted });
  } catch (e) { res.status(500).json({ error: 'delete_failed', message: e.message }); }
});

app.post('/api/jobs/:id/link-verify', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const exists = await Job.exists({ _id: id });
    if (!exists) return res.status(404).json({ error: 'not_found' });
    const verdict = str(req.body && req.body.verdict);
    if (!['valid', 'dead'].includes(verdict)) return res.status(400).json({ error: 'invalid_verdict' });
    const now = new Date();
    if (verdict === 'valid') {
      await JobMark.updateOne({ jobId: id }, { $set: { linkManual: 'valid', invalid: false, invalidAt: null, updatedAt: now } }, { upsert: true });
    } else {
      await JobMark.updateOne({ jobId: id }, { $set: { linkManual: '', invalid: true, invalidAt: now, updatedAt: now } }, { upsert: true });
    }
    invalidateCache();
    res.json({ ok: true, id, verdict });
  } catch (e) { res.status(500).json({ error: 'link_verify_failed', message: e.message }); }
});

app.get('/api/jobs/:id', async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'invalid_id' });
    const d = await getData();
    const job = d.jobs.find(j => j.id === id);
    if (!job) return res.status(404).json({ error: 'not_found' });
    let related = job.companyRaw ? d.jobs.filter(j => j.id !== job.id && j.companyRaw === job.companyRaw) : [];
    if (related.length < 3) {
      related = related.concat(d.jobs.filter(j => j.id !== job.id && j.city === job.city && !related.some(r => r.id === j.id)));
    }
    res.json({ ...job, related: related.slice(0, 6).map(toBrief) });
  } catch (e) { res.status(500).json({ error: 'job_failed', message: e.message }); }
});

app.post('/api/refresh', async (req, res) => {
  try { const d = await getData(true); res.json({ ok: true, total: d.jobs.length }); }
  catch (e) { res.status(500).json({ error: 'refresh_failed', message: e.message }); }
});

registerSetupRoutes(app);
registerCollectionRoutes(app);
registerAcademyRoutes(app, {
  callDeepSeekJson,
  callOllamaJson,
  getConfig,
  getResume: async () => serializeResume(await ensureResume()),
});
app.locals.onCollectionDone = () => { try { invalidateCache(); } catch { /* ignore */ } };

// Assets used only by the DSH-embedded portal view. The normal standalone portal
// keeps its own HTML/CSS bundle unchanged.
app.get('/api/job-insight/embed.css', (req, res) => {
  res.type('text/css').set('Cache-Control', 'no-store').sendFile(path.join(__dirname, 'embed.css'));
});
app.get('/api/job-insight/embed.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').sendFile(path.join(__dirname, 'embed.js'));
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

if (fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  // Let the catch-all below own '/' so ?embed=dsh can inject the compact
  // header assets. Assets remain served directly by express.static.
  app.use(express.static(CLIENT_DIST, { index: false }));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    if (req.query.embed !== 'dsh') return res.sendFile(path.join(CLIENT_DIST, 'index.html'));
    try {
      const html = fs.readFileSync(path.join(CLIENT_DIST, 'index.html'), 'utf8');
      const injected = html.replace('</head>', '<link rel="stylesheet" href="/api/job-insight/embed.css">\n    <script src="/api/job-insight/embed.js"></script>\n  </head>');
      res.type('html').set('Cache-Control', 'no-store').send(injected);
    } catch (e) {
      res.status(500).type('text').send('嵌入式页面初始化失败：' + e.message);
    }
  });
} else {
  app.get('/', (req, res) => res.type('text').send('Job Insight API is running. Build client: cd client && npm run build'));
}

async function connectMongo(uri) {
  if (uri) MONGO_URI = uri;
  try {
    try { await mongoose.disconnect(); } catch { /* ignore */ }
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    invalidateCache();
    console.log('[job-insight] MongoDB connected:', MONGO_URI);
  } catch (e) {
    console.error('[job-insight] MongoDB connection failed:', e.message);
  }
}
app.locals.onMongoStarted = async (uri) => { await connectMongo(uri); };

let httpServer = null;
let shuttingDown = false;
function startListening(host) {
  const bindHost = host || '127.0.0.1';
  return new Promise((resolve, reject) => {
    const s = app.listen(PORT, bindHost, () => {
      httpServer = s;
      console.log('[job-insight] server listening at http://' + bindHost + ':' + PORT);
      resolve();
    });
    s.once('error', reject);
  });
}
app.locals.applyListen = async (host) => {
  const prev = httpServer;
  if (prev) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; resolve(); };
      try { prev.close(finish); } catch { finish(); }
      try { if (typeof prev.closeAllConnections === 'function') prev.closeAllConnections(); } catch { /* ignore */ }
      const timer = setTimeout(finish, 1500);
      if (timer.unref) timer.unref();
    });
  }
  await startListening(host || '127.0.0.1');
};

async function shutdownService(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[job-insight] shutting down:', reason);
  try { stopActiveChildren(); } catch (e) { console.error('[job-insight] stop children failed:', e.message); }
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  const server = httpServer;
  httpServer = null;
  if (!server) {
    process.exit(0);
    return;
  }
  server.close(() => process.exit(0));
  try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch { /* ignore */ }
  const timer = setTimeout(() => process.exit(0), 1200);
  if (timer.unref) timer.unref();
}
process.on('SIGTERM', () => { shutdownService('SIGTERM'); });
process.on('SIGINT', () => { shutdownService('SIGINT'); });

async function start() {
  await connectMongo();
  const host = (BOOT_CONFIG && BOOT_CONFIG.lanAccess) ? '0.0.0.0' : '127.0.0.1';
  await startListening(host);
}

start().catch((e) => {
  console.error('[job-insight] failed to start:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
