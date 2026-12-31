// 「能力学院」后端：岗位角色、课程讲义、题库练习、能力评估与周报。
//
// 说明：
// - 只依赖 express / mongoose；LLM 调用与简历读取由 index.js 通过 deps 注入：
//   deps = { callDeepSeekJson(prompt, opts), callOllamaJson(prompt, opts), getResume(), getConfig() }
// - 题目判定全部在本地确定性完成，不调用 LLM。
// - 编程题会在本机直接执行用户代码（python -I -X utf8 -c / node -e），**不是沙箱**：
//   代码以当前服务进程的用户权限运行，仅通过超时（5s）与临时工作目录做基本约束。
//   仅应让可信的本机用户使用该功能。
// - 导入本模块不会触发任何 LLM / 网络 / 数据库调用。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEARCH_SCRIPT = path.resolve(__dirname, 'skills', 'deepseek-web-search', 'skill.py');

const KINDS = ['single', 'multiple', 'truefalse', 'fillblank', 'short', 'code'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const LANGUAGES = ['python', 'javascript'];
const PHASES = ['inClass', 'afterClass', 'practice'];
const SOURCES = ['generated', 'web', 'manual', 'github'];
const CODE_TIMEOUT_MS = 5000;
const MAX_CODE_CHARS = 20000;
const GITHUB_API = 'https://api.github.com';
const GITHUB_ROADMAP_REPO = 'kamranahmedse/developer-roadmap';
const githubRepoCache = new Map(); // GitHub 仓库搜索短缓存（10 分钟），避免短时间重复消耗 search quota
const activeRoleJobs = new Map(); // roleId -> jobId（本进程内正在运行的任务）

// ============================================================================
// 通用小工具
// ============================================================================
function str(v) {
  if (typeof v === 'string') return v.trim();
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}
function clip(v, max) { return str(v).slice(0, max); }
function rawText(v, max) {
  const s = typeof v === 'string' ? v : (v == null ? '' : (typeof v === 'object' ? '' : String(v)));
  return s.replace(/\r\n?/g, '\n').trim().slice(0, max);
}
function num(v, def, min, max) {
  if (v === null || v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function int(v, def, min, max) {
  if (v === null || v === undefined || v === '') return def;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }
function iso(d) {
  if (!d) return null;
  const t = d instanceof Date ? d : new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}
function errMsg(e) { return (e && e.message) ? String(e.message) : String(e || '未知错误'); }
function parseBool(v) { return v === true || v === 'true' || v === 1 || v === '1' || v === 'on'; }
function httpError(status, error, message) {
  const e = new Error(message || error);
  e.status = status;
  e.error = error;
  e.expose = true;
  return e;
}
function bad(message, error = 'invalid_request') { return httpError(400, error, message); }
function parseJsonBody(raw) {
  if (raw == null || raw === '') return {};
  let v = raw;
  if (Buffer.isBuffer(v)) v = v.toString('utf8');
  if (typeof v === 'string') {
    if (v.length > 2 * 1024 * 1024) throw bad('请求体 JSON 过大', 'body_too_large');
    try { v = JSON.parse(v); } catch { throw bad('请求体不是合法的 JSON', 'invalid_json'); }
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('请求体必须是 JSON 对象', 'invalid_body');
  return v;
}
function escapeRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ============================================================================
// Mongoose 模型（集合名与索引按要求固定，strict:false）
// ============================================================================
function defineModel(name, collection, def) {
  if (mongoose.models[name]) return mongoose.models[name];
  return mongoose.model(name, new mongoose.Schema(def, { strict: false, collection, versionKey: false, minimize: false }));
}

const LearningRole = defineModel('LearningRole', 'learning_roles', {
  roleId: { type: String, required: true, unique: true, index: true },
  title: { type: String, default: '' },
  city: { type: String, default: '' },
  level: { type: String, default: '' },
  skills: { type: [String], default: [] },
  source: { type: String, default: 'manual' },
  notes: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningCourse = defineModel('LearningCourse', 'learning_courses', {
  courseId: { type: String, required: true, unique: true, index: true },
  roleId: { type: String, required: true },
  title: { type: String, default: '' },
  summary: { type: String, default: '' },
  difficulty: { type: String, default: 'medium' },
  status: { type: String, default: 'partial' },
  outline: { type: mongoose.Schema.Types.Mixed, default: null },
  sources: { type: [mongoose.Schema.Types.Mixed], default: [] },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  lessonCount: { type: Number, default: 0 },
  plannedLessons: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

// 课程按「岗位 + 难度」独立存储：旧版本对 roleId 建了唯一索引，首次访问时移除，避免同岗位其他难度无法创建课程。
let courseIndexesReady = false;
async function ensureCourseIndexes() {
  if (courseIndexesReady) return;
  try {
    const indexes = await LearningCourse.collection.indexes();
    for (const idx of indexes) {
      const keys = idx && idx.key ? Object.keys(idx.key) : [];
      if (idx.unique && keys.length === 1 && keys[0] === 'roleId') {
        try { await LearningCourse.collection.dropIndex(idx.name); } catch { /* 并发/已删除 */ }
      }
    }
    courseIndexesReady = true;
  } catch {
    courseIndexesReady = false;
  }
}

const LearningLesson = defineModel('LearningLesson', 'learning_lessons', {
  lessonId: { type: String, required: true, unique: true, index: true },
  courseId: { type: String, default: '', index: true },
  roleId: { type: String, default: '', index: true },
  title: { type: String, default: '' },
  order: { type: Number, default: 0 },
  estimatedMinutes: { type: Number, default: 45 },
  objectives: { type: [String], default: [] },
  keyPoints: { type: [String], default: [] },
  sections: { type: [mongoose.Schema.Types.Mixed], default: [] },
  status: { type: String, default: 'generated' },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningQuestion = defineModel('LearningQuestion', 'learning_questions', {
  questionId: { type: String, required: true, unique: true, index: true },
  kind: { type: String, default: 'single' },
  stem: { type: String, default: '' },
  options: { type: [mongoose.Schema.Types.Mixed], default: [] },
  answer: { type: mongoose.Schema.Types.Mixed, default: null },
  explanation: { type: String, default: '' },
  referenceAnswer: { type: String, default: '' },
  keywords: { type: [String], default: [] },
  language: { type: String, default: '' },
  starterCode: { type: String, default: '' },
  tests: { type: [mongoose.Schema.Types.Mixed], default: [] },
  codeSolution: { type: String, default: '' },
  difficulty: { type: String, default: 'medium' },
  skillTags: { type: [String], default: [] },
  points: { type: Number, default: 1 },
  order: { type: Number, default: 0 },
  roleId: { type: String, default: '', index: true },
  courseId: { type: String, default: '', index: true },
  lessonId: { type: String, default: '', index: true },
  phase: { type: String, default: 'practice', index: true },
  source: { type: String, default: 'manual', index: true },
  active: { type: Boolean, default: true },
  stemHash: { type: String, default: '', index: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningAttempt = defineModel('LearningAttempt', 'learning_attempts', {
  attemptId: { type: String, required: true, unique: true, index: true },
  questionId: { type: String, default: '', index: true },
  roleId: { type: String, default: '', index: true },
  courseId: { type: String, default: '' },
  lessonId: { type: String, default: '', index: true },
  skillTags: { type: [String], default: [] },
  kind: { type: String, default: '' },
  difficulty: { type: String, default: 'medium' },
  correct: { type: Boolean, default: false },
  score: { type: Number, default: 0 },
  durationMs: { type: Number, default: 0 },
  phase: { type: String, default: 'practice' },
  scope: { type: String, default: 'practice' },
  userAnswer: { type: mongoose.Schema.Types.Mixed, default: null },
  resultSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
  grading: { type: mongoose.Schema.Types.Mixed, default: null },
  stem: { type: String, default: '' },
  weekKey: { type: String, default: '', index: true },
  submittedAt: { type: Date, default: Date.now, index: true },
});

// 错题 AI 解析缓存：按「最近一次错误作答」的 attemptId 缓存，重新作答后自然失效
const LearningAnalysis = defineModel('LearningAnalysis', 'learning_analyses', {
  analysisKey: { type: String, required: true, unique: true, index: true },
  attemptId: { type: String, default: '', index: true },
  questionId: { type: String, default: '', index: true },
  roleId: { type: String, default: '', index: true },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  analysis: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningLessonProgress = defineModel('LearningLessonProgress', 'learning_lesson_progress', {
  lessonId: { type: String, required: true, unique: true, index: true },
  roleId: { type: String, default: '', index: true },
  courseId: { type: String, default: '', index: true },
  status: { type: String, default: 'not_started' },
  attempts: { type: Number, default: 0 },
  correct: { type: Number, default: 0 },
  accuracy: { type: Number, default: 0 },
  answeredQuestions: { type: Number, default: 0 },
  totalQuestions: { type: Number, default: 0 },
  percent: { type: Number, default: 0 },
  lastAttemptAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningWeeklyReport = defineModel('LearningWeeklyReport', 'learning_weekly_reports', {
  reportId: { type: String, default: '' },
  weekKey: { type: String, required: true, unique: true, index: true },
  weekStart: { type: Date, default: null, index: true },
  weekEnd: { type: Date, default: null },
  provider: { type: String, default: 'rule' },
  model: { type: String, default: '' },
  stats: { type: mongoose.Schema.Types.Mixed, default: {} },
  summary: { type: String, default: '' },
  strengths: { type: [String], default: [] },
  improvements: { type: [String], default: [] },
  nextWeekPlan: { type: [String], default: [] },
  encouragement: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningJob = defineModel('LearningJob', 'learning_jobs', {
  jobId: { type: String, required: true, unique: true, index: true },
  roleId: { type: String, default: '', index: true },
  kind: { type: String, default: 'all' },
  status: { type: String, default: 'running' },
  phase: { type: String, default: 'queued' },
  progress: { type: mongoose.Schema.Types.Mixed, default: { current: 0, total: 0, percent: 0 } },
  message: { type: String, default: '' },
  logs: { type: [String], default: [] },
  error: { type: String, default: '' },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  options: { type: mongoose.Schema.Types.Mixed, default: {} },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningResearch = defineModel('LearningResearch', 'learning_research', {
  roleId: { type: String, required: true, unique: true, index: true },
  title: { type: String, default: '' },
  roadmapIds: { type: [String], default: [] },
  sources: { type: [mongoose.Schema.Types.Mixed], default: [] },
  questionDocs: { type: [mongoose.Schema.Types.Mixed], default: [] },
  questionRepos: { type: [mongoose.Schema.Types.Mixed], default: [] },
  courseRepos: { type: [mongoose.Schema.Types.Mixed], default: [] },
  articleQAs: { type: [mongoose.Schema.Types.Mixed], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

const LearningRoleDismissal = defineModel('LearningRoleDismissal', 'learning_role_dismissals', {
  key: { type: String, required: true, unique: true, index: true },
  title: { type: String, default: '' },
  dismissedAt: { type: Date, default: Date.now },
});

// ============================================================================
// 文本 / 标签 / 题目字段规范化
// ============================================================================
function normKey(v) {
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim().toUpperCase();
  return '';
}
function compactText(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000]+/g, ''); }
function normFreeText(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000]+/g, '')
    .replace(/[，。,.!?！？;；:：、"'“”‘’()（）\[\]【】{}<>《》~`·\-_—–]/g, '');
}
function hashStem(stem) {
  return crypto.createHash('sha1').update(normFreeText(stem)).digest('hex');
}

const CN_SKILL_RE = /^[\u4e00-\u9fff]+$/;
function hasAsciiToken(text, token) {
  const esc = String(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(^|[^A-Za-z0-9+#._])' + esc + '($|[^A-Za-z0-9+#._])', 'i');
  return re.test(text);
}

// 从字符串/数组规范化标签（技能、关键词）。sep 用于字符串切分。
function normalizeList(v, max, maxLen, sep, splitArrayItems) {
  const out = [];
  const seen = new Set();
  const push = (item) => {
    let parts = [item];
    if (splitArrayItems && typeof item === 'string') parts = item.split(sep);
    for (const p of parts) {
      const s = clip(typeof p === 'number' ? String(p) : p, maxLen);
      if (!s) continue;
      const k = s.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
      if (out.length >= max) return;
    }
  };
  if (Array.isArray(v)) { for (const it of v) { if (typeof it === 'string' || typeof it === 'number') push(typeof it === 'number' ? String(it) : it); if (out.length >= max) break; } }
  else if (typeof v === 'string') { for (const p of v.split(sep)) { push(p); if (out.length >= max) break; } }
  return out;
}
function normalizeSkills(v, max = 12) { return normalizeList(v, max, 30, /[,，、;；\n\/|]+/, true); }
function normalizeKeywords(v, max = 20) { return normalizeList(v, max, 40, /[,，、;；\n]+/, true); }

// 字符串列表（目标、要点、报告条目）：数组或按行切分，不按逗号切。
function stringList(v, max = 10, maxLen = 200) {
  let arr = [];
  if (Array.isArray(v)) arr = v.map((x) => (typeof x === 'string' || typeof x === 'number') ? String(x) : '');
  else if (typeof v === 'string') arr = v.split(/\n+/);
  const out = [];
  for (const item of arr) {
    const s = clip(item, maxLen);
    if (!s) continue;
    // 去掉常见的列表前缀
    out.push(s.replace(/^(\d+[\.、\)）]|[-*•·])\s*/, ''));
    if (out.length >= max) break;
  }
  return out;
}

function normalizeKind(v) {
  const s = str(v).toLowerCase().replace(/[\s_-]+/g, '');
  if (['single', 'singlechoice', '单选', '单选题', 'radio'].includes(s)) return 'single';
  if (['multiple', 'multi', 'multiplechoice', '多选', '多选题', 'checkbox'].includes(s)) return 'multiple';
  if (['truefalse', 'true/false', 'tf', 'judge', '判断', '判断题', 'boolean', 'bool'].includes(s)) return 'truefalse';
  if (['fillblank', 'fillintheblank', 'blank', 'fill', 'cloze', '填空', '填空题'].includes(s)) return 'fillblank';
  if (['short', 'shortanswer', 'essay', '简答', '简答题', '问答', '问答题'].includes(s)) return 'short';
  if (['code', 'coding', 'programming', '编程', '编程题', '代码题'].includes(s)) return 'code';
  return '';
}
function normalizeLanguage(v) {
  const s = str(v).toLowerCase();
  if (['python', 'py', 'python3', 'python 3'].includes(s)) return 'python';
  if (['javascript', 'js', 'node', 'nodejs', 'node.js'].includes(s)) return 'javascript';
  return '';
}
function normalizeDifficulty(v) {
  const s = str(v).toLowerCase();
  if (['easy', '简单', '容易', '初级', '基础'].includes(s)) return 'easy';
  if (['medium', 'normal', '中等', '中级', '普通'].includes(s)) return 'medium';
  if (['hard', 'difficult', '困难', '高级', '难'].includes(s)) return 'hard';
  return '';
}
function difficultyLabelText(v) {
  const d = normalizeDifficulty(v) || 'medium';
  return d === 'easy' ? '初级' : d === 'hard' ? '高级' : '中级';
}
function kindLabelZh(v) {
  const k = normalizeKind(v) || '';
  return ({
    single: '单选题', multiple: '多选题', truefalse: '判断题',
    fillblank: '填空题', short: '简答题', code: '编程题',
  })[k] || '题目';
}
function defaultPoints(kind) {
  return kind === 'multiple' ? 3 : kind === 'short' ? 5 : kind === 'code' ? 10 : kind === 'single' ? 2 : kind === 'fillblank' ? 3 : 1;
}
function normalizeTF(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : null;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase().replace(/[.。!！\s]/g, '');
    if (['true', 'a', 't', '1', '正确', '对', '是的', 'yes', 'y', '√', 'right', '对的'].includes(s)) return true;
    if (['false', 'b', 'f', '0', '错误', '错', '不是', 'no', 'n', '×', 'x', 'wrong', '错的'].includes(s)) return false;
  }
  return null;
}

function normalizeOptions(raw) {
  let arr = raw;
  if (arr && !Array.isArray(arr) && typeof arr === 'object') {
    arr = Object.keys(arr).map((k) => ({ key: k, text: arr[k] }));
  }
  if (!Array.isArray(arr)) return [];
  const out = [];
  const used = new Set();
  for (const o of arr.slice(0, 10)) {
    let key = '';
    let text = '';
    if (typeof o === 'string' || typeof o === 'number') text = str(o);
    else if (o && typeof o === 'object') {
      key = normKey(o.key !== undefined ? o.key : (o.id !== undefined ? o.id : o.value));
      text = str(o.text !== undefined ? o.text : (o.label !== undefined ? o.label : (o.content !== undefined ? o.content : (o.title !== undefined ? o.title : ''))));
    }
    if (!text) continue;
    if (!key) key = String.fromCharCode(65 + out.length);
    key = key.slice(0, 8);
    let finalKey = key;
    let n = 0;
    while (used.has(finalKey)) { n += 1; finalKey = key + n; }
    used.add(finalKey);
    out.push({ key: finalKey, text: clip(text, 800) });
  }
  return out;
}

function toKeyList(raw, options) {
  const tokens = [];
  const push = (v) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) { for (const x of v) push(x); return; }
    if (typeof v === 'number') { const o = options[v]; if (o) tokens.push(o.key); return; }
    if (typeof v === 'boolean') return;
    const s = String(v).trim();
    if (!s) return;
    const byKey = options.find((o) => o.key.toUpperCase() === s.toUpperCase());
    if (byKey) { tokens.push(byKey.key); return; }
    const byText = options.find((o) => o.text === s);
    if (byText) { tokens.push(byText.key); return; }
    const parts = s.split(/[,，、;；|\s]+/).filter(Boolean);
    if (parts.length > 1) { for (const p of parts) push(p); return; }
    if (parts.length === 1 && parts[0].length > 1) {
      const chars = [...parts[0]];
      const allKeys = chars.every((ch) => options.some((o) => o.key.toUpperCase() === ch.toUpperCase()));
      if (allKeys) {
        for (const ch of chars) {
          const o = options.find((x) => x.key.toUpperCase() === ch.toUpperCase());
          if (o) tokens.push(o.key);
        }
      }
    }
  };
  push(raw);
  const uniq = [];
  for (const t of tokens) if (!uniq.includes(t)) uniq.push(t);
  return options.filter((o) => uniq.includes(o.key)).map((o) => o.key);
}

function normalizeTests(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const t of arr.slice(0, 12)) {
    if (!t || typeof t !== 'object') continue;
    const expectedRaw = t.expected !== undefined ? t.expected : (t.output !== undefined ? t.output : (t.stdout !== undefined ? t.stdout : t.answer));
    if (expectedRaw === undefined || expectedRaw === null) continue;
    const expected = String(expectedRaw).replace(/\r\n?/g, '\n');
    if (!expected.trim()) continue;
    const inputRaw = t.input !== undefined ? t.input : (t.stdin !== undefined ? t.stdin : (t.inputData !== undefined ? t.inputData : ''));
    out.push({
      name: clip(t.name !== undefined ? t.name : (t.title !== undefined ? t.title : ''), 80) || ('用例 ' + (out.length + 1)),
      input: clip(inputRaw == null ? '' : String(inputRaw), 6000),
      expected: clip(expected, 6000),
    });
  }
  return out;
}

function countFillBlanks(stem) {
  const m = String(stem || '').match(/_{2,}|＿{2,}|【\s*】/g);
  return m ? m.length : 0;
}

function normalizeBlankValue(v) {
  return String(v == null ? '' : v)
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[“”"'`]/g, '')
    .replace(/[。；;]+$/g, '');
}

function normalizeFillAnswers(raw, blanks) {
  let arr = [];
  if (Array.isArray(raw)) arr = raw.map((x) => str(x)).filter(Boolean);
  else if (typeof raw === 'string') arr = str(raw) ? [str(raw)] : [];
  const n = Math.max(1, Number(blanks) || 1);
  if (!arr.length) throw bad('填空题需要提供答案（answer）', 'invalid_answer');
  if (arr.length < n) throw bad(`填空题有 ${n} 个空，answer 需要提供 ${n} 个答案的数组（每个元素可用 | 分隔多个可接受答案）`, 'invalid_answer');
  return arr.slice(0, n).map((x) => clip(x, 300));
}

/**
 * 规范化题目字段。manual 创建/更新严格校验（不合法抛 400）；
 * LLM 生成题目在调用方用 try/catch 转为 null 丢弃。
 */
function normalizeQuestionFields(input, opts = {}) {
  const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const kind = normalizeKind(src.kind);
  if (!kind) throw bad('题型 kind 必须为 single/multiple/truefalse/fillblank/short/code 之一', 'invalid_kind');
  const stem = rawText(src.stem, 6000);
  if (!stem) throw bad('题干 stem 不能为空', 'stem_required');
  let options = normalizeOptions(src.options);
  const keywords = normalizeKeywords(src.keywords, 20);
  const explanation = rawText(src.explanation, 6000);
  let answer = null;
  let referenceAnswer = '';
  let language = '';
  let starterCode = '';
  let tests = [];
  let codeSolution = '';

  if (kind === 'single') {
    if (options.length < 2) throw bad('单选题至少需要 2 个选项（options）', 'options_required');
    let a = src.answer;
    if (Array.isArray(a)) a = a[0];
    if (typeof a === 'number') a = options[a] ? options[a].key : '';
    let key = normKey(a);
    if (!key || !options.some((o) => o.key === key)) {
      const byText = options.find((o) => normKey(o.text) === key);
      if (byText) key = byText.key;
      else {
        const rawStr = str(a);
        const byExactText = rawStr ? options.find((o) => o.text === rawStr) : null;
        if (byExactText) key = byExactText.key;
      }
    }
    if (!key || !options.some((o) => o.key === key)) throw bad('单选题 answer 必须是某个选项的 key', 'invalid_answer');
    answer = key;
    referenceAnswer = clip(src.referenceAnswer, 6000);
  } else if (kind === 'multiple') {
    if (options.length < 2) throw bad('多选题至少需要 2 个选项（options）', 'options_required');
    const keys = toKeyList(src.answer, options);
    if (!keys.length) throw bad('多选题 answer 必须是正确选项 key 的数组（至少 1 项）', 'invalid_answer');
    answer = keys;
    referenceAnswer = clip(src.referenceAnswer, 6000);
  } else if (kind === 'truefalse') {
    if (options.length < 2) options = [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }];
    let tf = normalizeTF(src.answer);
    if (tf === null && typeof src.answer === 'string') {
      const a = src.answer.trim();
      if (a && options[0] && a === options[0].text) tf = true;
      else if (a && options[1] && a === options[1].text) tf = false;
    }
    if (tf === null) throw bad('判断题 answer 必须为布尔值或 A/B', 'invalid_answer');
    answer = tf;
    referenceAnswer = clip(src.referenceAnswer, 6000);
  } else if (kind === 'short') {
    const aSrc = src.answer != null && typeof src.answer !== 'object' ? src.answer : (Array.isArray(src.answer) ? src.answer.map(String).join('\n') : (src.referenceAnswer != null ? src.referenceAnswer : ''));
    const ref = rawText(aSrc, 6000) || rawText(src.referenceAnswer, 6000);
    if (!ref && !keywords.length) throw bad('简答题需要提供参考答案（answer / referenceAnswer）或关键词（keywords）', 'invalid_answer');
    answer = ref;
    referenceAnswer = ref;
  } else if (kind === 'fillblank') {
    const blanks = countFillBlanks(stem);
    if (!blanks) throw bad('填空题题干需要用两个以上下划线标出空格，例如 "HTTP 默认端口是 ____。"', 'blanks_required');
    const rawAns = src.answer !== undefined && src.answer !== null ? src.answer
      : (src.answers !== undefined && src.answers !== null ? src.answers : src.referenceAnswer);
    answer = normalizeFillAnswers(rawAns, blanks);
    referenceAnswer = answer.join('；');
  } else if (kind === 'code') {
    language = normalizeLanguage(src.language) || 'python';
    starterCode = rawText(src.starterCode, MAX_CODE_CHARS);
    codeSolution = rawText(src.codeSolution, MAX_CODE_CHARS);
    tests = normalizeTests(src.tests);
    if (opts.generated) {
      if (!codeSolution) codeSolution = rawText(src.answer, MAX_CODE_CHARS) || rawText(src.referenceAnswer, MAX_CODE_CHARS);
      if (!codeSolution) throw bad('生成的编程题缺少 codeSolution', 'code_solution_required');
      if (!tests.length) throw bad('生成的编程题缺少有效测试用例', 'tests_required');
    } else if (!tests.length) {
      throw bad('编程题至少需要 1 个包含 expected 的测试用例（tests）', 'tests_required');
    }
    answer = null;
    referenceAnswer = codeSolution;
  }

  return {
    kind, stem, options, answer, explanation, referenceAnswer, keywords,
    language, starterCode, tests, codeSolution,
    difficulty: normalizeDifficulty(src.difficulty) || 'medium',
    skillTags: normalizeSkills(src.skillTags, 10),
    points: int(src.points, defaultPoints(kind), 1, 100),
    order: int(src.order, 0, 0, 100000),
    roleId: clip(src.roleId, 80),
    courseId: clip(src.courseId, 80),
    lessonId: clip(src.lessonId, 80),
    phase: PHASES.includes(src.phase) ? src.phase : 'practice',
    source: SOURCES.includes(src.source) ? src.source : (SOURCES.includes(opts.sourceDefault) ? opts.sourceDefault : 'manual'),
    active: !(src.active === false || src.active === 'false' || src.active === 0 || src.active === '0'),
    sourceUrl: clip(src.sourceUrl, 500),
    sourceRepo: clip(src.sourceRepo, 120),
    sourceStars: int(src.sourceStars, 0, 0, 10000000),
    sourceLicense: clip(src.sourceLicense, 60),
  };
}

function questionFilterFromQuery(q = {}) {
  const src = (q && typeof q === 'object') ? q : {};
  const filter = {};
  const roleId = clip(src.roleId, 80);
  const courseId = clip(src.courseId, 80);
  const lessonId = clip(src.lessonId, 80);
  const kind = str(src.kind);
  const phase = str(src.phase);
  const source = str(src.source);
  if (roleId) filter.roleId = roleId;
  if (courseId) filter.courseId = courseId;
  if (lessonId) filter.lessonId = lessonId;
  if (kind) { if (!KINDS.includes(kind)) throw bad('kind 参数不合法', 'invalid_kind'); filter.kind = kind; }
  if (phase) { if (!PHASES.includes(phase)) throw bad('phase 参数不合法（inClass|afterClass|practice）', 'invalid_phase'); filter.phase = phase; }
  if (source) { if (!SOURCES.includes(source)) throw bad('source 参数不合法（generated|web|manual|github）', 'invalid_source'); filter.source = source; }
  const keyword = clip(src.q, 80);
  if (keyword) {
    const rx = new RegExp(escapeRegex(keyword), 'i');
    filter.$or = [{ stem: rx }, { skillTags: rx }];
  }
  return filter;
}

function answerText(q) {
  if (q.kind === 'single') return String(q.answer == null ? '' : q.answer);
  if (q.kind === 'multiple') return Array.isArray(q.answer) ? q.answer.join('、') : String(q.answer == null ? '' : q.answer);
  if (q.kind === 'truefalse') return q.answer ? '正确' : '错误';
  if (q.kind === 'fillblank') return Array.isArray(q.answer) ? q.answer.map((x, i) => `第${i + 1}空：${x}`).join('；') : String(q.answer == null ? '' : q.answer);
  if (q.kind === 'short') return String(q.answer || q.referenceAnswer || '');
  if (q.kind === 'code') return '见参考代码';
  return '';
}
function deriveExplanation(q) {
  const t = answerText(q);
  return t ? ('正确答案：' + clip(t, 500)) : '请参考参考答案。';
}

/** 把 LLM 返回的练习对象转为规范化题目字段；无法判定时返回 null。 */
function normalizeGeneratedExercise(raw, ctx) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    ctx = ctx && typeof ctx === 'object' ? ctx : {};
    const obj = { ...raw };
    if (!obj.kind) {
      if (Array.isArray(obj.tests) && obj.tests.length) obj.kind = 'code';
      else if (Array.isArray(obj.options) && obj.options.length) obj.kind = Array.isArray(obj.answer) ? 'multiple' : 'single';
      else if (typeof obj.answer === 'boolean') obj.kind = 'truefalse';
      else if (countFillBlanks(obj.stem) && (obj.answer !== undefined || obj.referenceAnswer !== undefined)) obj.kind = 'fillblank';
      else if (obj.referenceAnswer !== undefined || obj.keywords !== undefined) obj.kind = 'short';
      else return null;
    }
    const kind = normalizeKind(obj.kind);
    if (!kind) return null;
    obj.kind = kind;
    if (kind === 'short') {
      if ((obj.answer === undefined || obj.answer === null || obj.answer === '') && obj.referenceAnswer != null) obj.answer = obj.referenceAnswer;
      if ((obj.referenceAnswer === undefined || obj.referenceAnswer === null || obj.referenceAnswer === '') && obj.answer != null) obj.referenceAnswer = obj.answer;
    }
    if (kind === 'code') {
      // 课程/题库生成时由语言策略约束：非编程课或非技术岗位不保留代码题；指定语言时不允许混入另一种语言。
      if (ctx.allowCode === false) return null;
      if (!obj.codeSolution) {
        if (typeof obj.answer === 'string') obj.codeSolution = obj.answer;
        else if (typeof obj.referenceAnswer === 'string') obj.codeSolution = obj.referenceAnswer;
      }
      const wanted = LANGUAGES.includes(ctx.codeLanguage) ? ctx.codeLanguage : '';
      let lang = normalizeLanguage(obj.language);
      if (wanted) {
        if (!lang) lang = wanted;
        else if (lang !== wanted) return null;
        if (wanted === 'javascript') {
          const sol = String(obj.codeSolution || obj.answer || obj.referenceAnswer || '');
          // 防止模型把 Python 解法错误标记成 JavaScript：前端课程出现明显 Python 解法时直接丢弃该题。
          if (/(^|\n)\s*(?:def\s+\w+\s*\(|from\s+\w+\s+import|import\s+sys\b|print\s*\()/.test(sol)) return null;
        }
      } else if (!lang) {
        lang = 'python';
      }
      obj.language = lang;
    }
    if (!Array.isArray(obj.skillTags) && typeof obj.skillTags !== 'string') obj.skillTags = [];
    if ((!obj.skillTags || !obj.skillTags.length) && Array.isArray(ctx.defaultSkillTags) && ctx.defaultSkillTags.length) obj.skillTags = ctx.defaultSkillTags.slice(0, 2);
    obj.phase = ctx.phase;
    obj.source = 'generated';
    obj.active = true;
    obj.roleId = ctx.roleId || '';
    obj.courseId = ctx.courseId || '';
    obj.lessonId = ctx.lessonId || '';
    obj.order = ctx.order || 0;
    const f = normalizeQuestionFields(obj, { sourceDefault: 'generated', generated: true });
    if (!f.explanation) f.explanation = deriveExplanation(f);
    return f;
  } catch {
    return null;
  }
}

function normalizeExercises(rawList, ctx, phase) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(rawList) ? rawList : [])) {
    const f = normalizeGeneratedExercise(raw, { ...ctx, phase, order: out.length + 1 });
    if (!f) continue;
    const h = hashStem(f.stem);
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(f);
    if (out.length >= 3) break;
  }
  return out;
}

function normalizeSections(raw) {
  let arr = raw;
  if (typeof arr === 'string') arr = [{ heading: '讲义', body: arr }];
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const s of arr.slice(0, 8)) {
    if (!s || typeof s !== 'object') continue;
    const heading = clip(s.heading !== undefined ? s.heading : (s.title !== undefined ? s.title : s.name), 120);
    const body = rawText(s.body !== undefined ? s.body : (s.content !== undefined ? s.content : s.text), 8000);
    if (!heading && !body) continue;
    out.push({ heading: heading || '讲义', body });
    if (out.length >= 6) break;
  }
  return out;
}

function normalizeLessonContent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = (raw.lesson && typeof raw.lesson === 'object' && !Array.isArray(raw.lesson)) ? { ...raw, ...raw.lesson } : raw;
  const sections = normalizeSections(obj.sections !== undefined ? obj.sections : (obj.content !== undefined ? obj.content : obj.chapters));
  if (!sections.length) return null;
  const inRaw = Array.isArray(obj.inClassExercises) ? obj.inClassExercises : (Array.isArray(obj.inClass) ? obj.inClass : []);
  const afterRaw = Array.isArray(obj.afterClassExercises) ? obj.afterClassExercises : (Array.isArray(obj.afterClass) ? obj.afterClass : []);
  return {
    sections,
    objectives: stringList(obj.objectives, 8, 200),
    keyPoints: stringList(obj.keyPoints, 10, 200),
    estimatedMinutes: int(obj.estimatedMinutes, 45, 5, 480),
    inClassExercises: inRaw.slice(0, 8),
    afterClassExercises: afterRaw.slice(0, 8),
  };
}

function normalizeOutline(raw, role, lessonCount, requestedDifficulty) {
  if (!raw || typeof raw !== 'object') return null;
  let obj = raw;
  if (Array.isArray(raw)) obj = { lessons: raw };
  else if (raw.course && typeof raw.course === 'object' && !Array.isArray(raw.course)) obj = { ...raw, ...raw.course };
  const listRaw = [obj.lessons, obj.curriculum, obj.chapters, obj.outline, obj.modules, obj.units].find(Array.isArray);
  if (!listRaw) return null;
  const maxLessons = Math.max(1, Math.min(12, int(lessonCount, 4, 1, 12)));
  const lessons = [];
  for (const l of listRaw.slice(0, 24)) {
    if (!l) continue;
    let title = '';
    let summary = '';
    let objectives = [];
    let keyPoints = [];
    if (typeof l === 'string') title = clip(l, 120);
    else if (typeof l === 'object') {
      title = clip(l.title !== undefined ? l.title : (l.name !== undefined ? l.name : l.topic), 120);
      summary = clip(l.summary !== undefined ? l.summary : (l.description !== undefined ? l.description : l.goal), 500);
      objectives = stringList(l.objectives !== undefined ? l.objectives : l.goals, 8, 200);
      keyPoints = stringList(l.keyPoints !== undefined ? l.keyPoints : (l.points !== undefined ? l.points : l.keywords), 10, 200);
    }
    if (!title) continue;
    lessons.push({ title, summary, objectives, keyPoints });
    if (lessons.length >= maxLessons) break;
  }
  if (!lessons.length) return null;
  return {
    title: clip(obj.title !== undefined ? obj.title : (obj.courseTitle !== undefined ? obj.courseTitle : (obj.name !== undefined ? obj.name : '')), 120) || `${role.title || '目标岗位'} 能力提升课程`,
    summary: clip(obj.summary !== undefined ? obj.summary : (obj.description !== undefined ? obj.description : ''), 1000),
    difficulty: normalizeDifficulty(requestedDifficulty) || normalizeDifficulty(obj.difficulty) || 'medium',
    lessons,
  };
}

// ============================================================================
// 序列化
// ============================================================================
function defaultProgress(lessonId) {
  return {
    lessonId: lessonId || '', status: 'not_started', attempts: 0, correct: 0, accuracy: 0,
    answeredQuestions: 0, totalQuestions: 0, percent: 0, progressPercent: 0,
    lastAttemptAt: null, completedAt: null, updatedAt: null,
  };
}
function mergeProgress(lessonId, p) {
  const base = defaultProgress(lessonId);
  if (!p) return base;
  const percent = num(p.percent, 0, 0, 100);
  return {
    lessonId: lessonId || p.lessonId || '',
    status: ['not_started', 'in_progress', 'completed'].includes(p.status) ? p.status : 'not_started',
    attempts: Number(p.attempts) || 0,
    correct: Number(p.correct) || 0,
    accuracy: Number(p.accuracy) || 0,
    answeredQuestions: Number(p.answeredQuestions) || 0,
    totalQuestions: Number(p.totalQuestions) || 0,
    percent,
    progressPercent: percent,
    lastAttemptAt: iso(p.lastAttemptAt),
    completedAt: iso(p.completedAt),
    updatedAt: iso(p.updatedAt),
  };
}

function sanitizeQuestion(q) {
  const base = {
    questionId: q.questionId,
    kind: q.kind || 'single',
    stem: q.stem || '',
    options: Array.isArray(q.options) ? q.options.map((o) => ({ key: o && o.key !== undefined ? String(o.key) : '', text: o && o.text !== undefined ? String(o.text) : '' })) : [],
    points: Number(q.points) || 0,
    difficulty: DIFFICULTIES.includes(q.difficulty) ? q.difficulty : 'medium',
    skillTags: Array.isArray(q.skillTags) ? q.skillTags : [],
    language: q.language || '',
    starterCode: q.starterCode || '',
    phase: PHASES.includes(q.phase) ? q.phase : 'practice',
    roleId: q.roleId || '',
    courseId: q.courseId || '',
    lessonId: q.lessonId || '',
    source: SOURCES.includes(q.source) ? q.source : 'manual',
    sourceUrl: clip(q.sourceUrl, 500),
    sourceRepo: clip(q.sourceRepo, 120),
    sourceStars: int(q.sourceStars, 0, 0, 10000000),
    sourceLicense: clip(q.sourceLicense, 60),
    order: Number(q.order) || 0,
    active: q.active !== false,
    createdAt: iso(q.createdAt),
    updatedAt: iso(q.updatedAt),
  };
  // 仅编程题暴露测试用例；公共响应不含答案 / 解析 / 参考代码 / 关键词
  if (q.kind === 'code') {
    base.tests = Array.isArray(q.tests) ? q.tests.map((t) => ({
      name: t && t.name !== undefined ? String(t.name) : '',
      input: t && t.input != null ? String(t.input) : '',
      expected: t && t.expected != null ? String(t.expected) : '',
    })) : [];
  }
  return base;
}

function fullQuestion(q) {
  return {
    ...sanitizeQuestion(q),
    answer: q.answer === undefined ? null : q.answer,
    explanation: q.explanation || '',
    referenceAnswer: q.referenceAnswer || '',
    keywords: Array.isArray(q.keywords) ? q.keywords : [],
    codeSolution: q.codeSolution || '',
  };
}

async function latestAttemptsForQuestions(questionIds) {
  const ids = Array.isArray(questionIds) ? [...new Set(questionIds.filter(Boolean))] : [];
  const map = new Map();
  if (!ids.length) return map;
  const rows = await LearningAttempt.aggregate([
    { $match: { questionId: { $in: ids } } },
    { $sort: { submittedAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$questionId',
        attemptId: { $first: '$attemptId' },
        kind: { $first: '$kind' },
        correct: { $first: '$correct' },
        score: { $first: '$score' },
        userAnswer: { $first: '$userAnswer' },
        resultSnapshot: { $first: '$resultSnapshot' },
        grading: { $first: '$grading' },
        submittedAt: { $first: '$submittedAt' },
        attempts: { $sum: 1 },
      },
    },
  ]);
  for (const row of rows) {
    if (row && row._id) map.set(String(row._id), row);
  }
  return map;
}

function attemptResultSnapshot(q, graded) {
  const g = graded && typeof graded === 'object' ? graded : {};
  const snap = {
    correct: !!g.correct,
    score: round4(Number(g.score) || 0),
    userAnswer: g.userAnswer === undefined ? null : g.userAnswer,
    answer: g.answer === undefined ? null : g.answer,
    explanation: (q && q.explanation) || g.explanation || '',
  };
  for (const key of ['referenceAnswer', 'keywords', 'matchedKeywords', 'missingKeywords', 'testResults', 'blankResults', 'grading']) {
    if (g[key] !== undefined) snap[key] = g[key];
  }
  return snap;
}

// 旧作答没有 resultSnapshot 时，用题目数据和作答记录构造最小可展示结果。
function fallbackResultSnapshot(q, att) {
  const kind = (q && q.kind) || '';
  const ref = String((q && (q.answer || q.referenceAnswer)) || '');
  const snap = {
    correct: !!(att && att.correct),
    score: Number.isFinite(Number(att && att.score)) ? round4(Number(att.score)) : ((att && att.correct) ? 1 : 0),
    userAnswer: att && att.userAnswer !== undefined ? att.userAnswer : null,
    answer: q && q.answer !== undefined ? q.answer : null,
    explanation: (q && q.explanation) || '',
  };
  if (kind === 'short') {
    snap.answer = ref;
    snap.referenceAnswer = ref;
    snap.keywords = Array.isArray(q && q.keywords) ? q.keywords : [];
  } else if (kind === 'fillblank') {
    snap.referenceAnswer = ref;
  } else if (kind === 'code') {
    snap.referenceAnswer = (q && (q.codeSolution || q.referenceAnswer)) || '';
  }
  if (att && att.grading) snap.grading = att.grading;
  return snap;
}

function attemptAnswerText(raw) {
  if (raw === null || raw === undefined || raw === '') return '（空）';
  if (Array.isArray(raw)) return raw.map((x) => String(x)).join('、');
  if (typeof raw === 'object') {
    try { return JSON.stringify(raw); } catch { return String(raw); }
  }
  return String(raw);
}

function normalizeWrongAnalysis(data) {
  const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const summary = rawText(src.summary || src.verdict || src.errorSummary, 500);
  const mistake = rawText(src.mistake || src.whereWrong || src.explanation || src.analysis, 4000);
  const normalizeItems = (v) => {
    const arr = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(/\n+/) : []);
    const out = [];
    for (const item of arr) {
      let s = '';
      if (typeof item === 'string' || typeof item === 'number') s = String(item);
      else if (item && typeof item === 'object') {
        const name = rawText(item.name || item.title || item.knowledge || item.point, 120);
        const desc = rawText(item.description || item.detail || item.explanation || item.content || item.advice, 400);
        s = [name, desc].filter(Boolean).join('：');
      }
      s = clip(s.replace(/^(\d+[\.、\)）]|[-*•·])\s*/, ''), 400);
      if (s) out.push(s);
      if (out.length >= 8) break;
    }
    return out;
  };
  const missingKnowledge = normalizeItems(src.missingKnowledge || src.missing || src.knowledgeGaps);
  const improvement = normalizeItems(src.improvement || src.advice || src.howToImprove || src.suggestions);
  const keyPoints = normalizeItems(src.keyPoints || src.takeaways || src.keyTakeaways);
  if (!mistake && !summary && !missingKnowledge.length) return null;
  return {
    summary: summary || clip(mistake, 200),
    mistake: mistake || summary,
    missingKnowledge: missingKnowledge.slice(0, 6),
    improvement: improvement.slice(0, 6),
    keyPoints: keyPoints.slice(0, 5),
  };
}

function qaMatchesFocusSkill(qa, focusSkill) {
  const target = String(focusSkill || '').trim().toLowerCase();
  if (!target) return true;
  if (['综合', '未分类', '未标注'].includes(target)) return false;
  const tags = Array.isArray(qa && qa.skillTags) ? qa.skillTags : [];
  if (tags.some((t) => String(t || '').trim().toLowerCase() === target)) return true;
  const text = String((qa && qa.stem) || '') + '\n' + String((qa && qa.answer) || '');
  return text.toLowerCase().includes(target);
}

function mergeFocusSkill(tags, focusSkill) {
  const out = [];
  const seen = new Set();
  const add = (t) => {
    const name = clip(t, 30);
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(name);
  };
  if (focusSkill) add(focusSkill);
  for (const t of (Array.isArray(tags) ? tags : [])) add(t);
  return out.slice(0, 4);
}

function serializeJob(job) {
  const p = job.progress && typeof job.progress === 'object' ? job.progress : {};
  return {
    jobId: job.jobId,
    roleId: job.roleId || '',
    kind: job.kind || 'all',
    status: job.status || 'running',
    phase: job.phase || 'queued',
    progress: { current: Number(p.current) || 0, total: Number(p.total) || 0, percent: Number(p.percent) || 0 },
    message: job.message || '',
    logs: Array.isArray(job.logs) ? job.logs.slice(-80) : [],
    error: job.error || '',
    result: job.result === undefined ? null : job.result,
    createdAt: iso(job.createdAt),
    updatedAt: iso(job.updatedAt),
  };
}

function sanitizeSources(sources) {
  if (!Array.isArray(sources)) return [];
  return sources.slice(0, 16).map((s) => ({
    title: clip(s && s.title, 160),
    url: clip(s && s.url, 500),
    snippet: clip(s && s.snippet, 300),
    excerpt: clip(s && s.excerpt, 1800),
    kind: clip(s && s.kind, 30),
    repo: clip(s && s.repo, 120),
    stars: int(s && s.stars, 0, 0, 10000000),
    language: clip(s && s.language, 40),
    license: clip(s && s.license, 40),
  }));
}

// ============================================================================
// 日期 / 周 / 能力计算
// ============================================================================
function localDateKey(d) {
  const t = d instanceof Date ? d : new Date(d);
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}
function getWeekKey(date = new Date()) {
  const d = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = day.getDay() || 7; // 周一=1 ... 周日=7
  day.setDate(day.getDate() + 4 - dayNum);
  const yearStart = new Date(day.getFullYear(), 0, 1);
  const weekNo = Math.ceil((((day.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${day.getFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}
function weekRange(weekKey) {
  const m = /^(\d{4})-W(\d{1,2})$/.exec(String(weekKey || ''));
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() || 7;
  const week1Monday = new Date(year, 0, 4 - (jan4Day - 1));
  const start = new Date(week1Monday.getFullYear(), week1Monday.getMonth(), week1Monday.getDate() + (week - 1) * 7);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return { start, end };
}
function normalizeWeekKey(v) {
  const m = /^(\d{4})-?W(\d{1,2})$/i.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (year < 2000 || year > 2100 || week < 1 || week > 53) return null;
  const key = `${year}-W${String(week).padStart(2, '0')}`;
  const r = weekRange(key);
  if (!r) return null;
  // 该年不存在这一周时（如 2025-W53），计算出的周一属于下一年的第 1 周
  if (getWeekKey(r.start) !== key) return null;
  return key;
}

function accuracyPercent(attempts) {
  if (!attempts || !attempts.length) return 0;
  let c = 0;
  for (const a of attempts) if (a.correct) c += 1;
  return Math.round(100 * c / attempts.length);
}
function attemptWeight(a, nowMs) {
  const w = a.difficulty === 'hard' ? 2 : a.difficulty === 'easy' ? 1 : 1.5;
  const t = new Date(a.submittedAt).getTime();
  const days = Number.isFinite(t) ? Math.max(0, (nowMs - t) / 86400000) : 0;
  return w * Math.max(0.2, Math.exp(-days / 30));
}
function weightedMastery(attempts, nowMs = Date.now()) {
  let sw = 0;
  let sws = 0;
  for (const a of attempts || []) {
    const w = attemptWeight(a, nowMs);
    const raw = Number(a.score);
    const sc = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : (a.correct ? 1 : 0);
    sw += w;
    sws += w * sc;
  }
  return sw > 0 ? Math.round(100 * sws / sw) : 0;
}
// 能力评估先按题目去重：同一道题只取最后一次提交，重复练习不会重复加分。
function latestAttemptsByQuestion(attempts) {
  const latest = new Map();
  for (const a of (Array.isArray(attempts) ? attempts : [])) {
    if (!a || typeof a !== 'object') continue;
    const key = String(a.questionId || a.attemptId || '');
    if (!key) continue;
    const t = new Date(a.submittedAt).getTime();
    const ts = Number.isFinite(t) ? t : 0;
    const prev = latest.get(key);
    if (!prev) { latest.set(key, a); continue; }
    const pt = new Date(prev.submittedAt).getTime();
    const pts = Number.isFinite(pt) ? pt : 0;
    if (ts > pts || (ts === pts && String(a.attemptId || '') > String(prev.attemptId || ''))) latest.set(key, a);
  }
  return [...latest.values()];
}

// 综合能力值：先算去重后的加权得分，再向保守先验（40 分）按样本量收缩。
// 覆盖题目越少，分数越接近先验；重复做同一道题不会增加样本量。
const ABILITY_PRIOR = 40;
const ABILITY_PRIOR_WEIGHT = 4;
function abilityStats(attempts, nowMs = Date.now()) {
  const list = Array.isArray(attempts) ? attempts : [];
  const unique = latestAttemptsByQuestion(list);
  const n = unique.length;
  const rawMastery = weightedMastery(unique, nowMs);
  const mastery = n
    ? Math.round((rawMastery * n + ABILITY_PRIOR * ABILITY_PRIOR_WEIGHT) / (n + ABILITY_PRIOR_WEIGHT))
    : 0;
  const correct = unique.filter((a) => a && a.correct).length;
  const accuracy = n ? Math.round(100 * correct / n) : 0;
  const confidence = Math.min(100, n * 10);
  return {
    mastery, rawMastery, attempts: list.length, questions: n,
    correct, accuracy, confidence, level: skillLevel(n, mastery),
  };
}
function skillLevel(attempts, mastery) {
  const n = Array.isArray(attempts) ? latestAttemptsByQuestion(attempts).length : (Number(attempts) || 0);
  if (!n) return '待评估';
  const m = Number(mastery) || 0;
  const base = m < 40 ? '入门' : (m < 60 ? '基础' : (m < 80 ? '进阶' : '熟练'));
  // 评级还要看覆盖了多少道不同的题：题量越少，评级上限越低；小题库最多只能到基础/进阶。
  const cap = n < 3 ? '初步' : (n < 6 ? '基础' : (n < 10 ? '进阶' : '熟练'));
  const rank = { '待评估': 0, '初步': 1, '入门': 2, '基础': 3, '进阶': 4, '熟练': 5 };
  return rank[base] <= rank[cap] ? base : cap;
}
function skillTrend(attempts, nowMs) {
  const DAY = 86400000;
  const recent = [];
  const prior = [];
  for (const a of latestAttemptsByQuestion(attempts || [])) {
    const t = new Date(a.submittedAt).getTime();
    if (!Number.isFinite(t)) continue;
    if (t >= nowMs - 7 * DAY && t <= nowMs + 60000) recent.push(a);
    else if (t >= nowMs - 14 * DAY && t < nowMs - 7 * DAY) prior.push(a);
  }
  if (!recent.length || !prior.length) return 'stable';
  const diff = accuracyPercent(recent) - accuracyPercent(prior);
  if (diff > 5) return 'up';
  if (diff < -5) return 'down';
  return 'stable';
}

// 岗位战力图：根据真实作答结果动态计算战斗力与六维能力（非固定展示数据）
function battleRank(power) {
  const p = Number(power) || 0;
  if (p >= 40000) return '传说';
  if (p >= 31000) return '宗师';
  if (p >= 25000) return '强者';
  if (p >= 19000) return '精英';
  if (p >= 13000) return '战士';
  if (p >= 8000) return '新星';
  return '初醒';
}

function battleMetricsForRole(role, attempts, nowMs = Date.now()) {
  const list = Array.isArray(attempts) ? attempts : [];
  const total = list.length;
  const uniqueList = latestAttemptsByQuestion(list);
  const uniqueTotal = uniqueList.length;
  const roleId = (role && role.roleId) || '';
  const title = (role && role.title) || '';
  const emptyStats = { attack: 0, accuracy: 0, endurance: 0, technique: 0, challenge: 0, burst: 0 };
  const skillMap = new Map();
  const addSkill = (rawName) => {
    const name = clip(rawName, 40);
    if (!name) return null;
    const key = name.toLowerCase();
    if (!skillMap.has(key)) skillMap.set(key, { name, attempts: [] });
    return skillMap.get(key);
  };
  // 雷达轴优先使用岗位定义的真实技能；技能为空时用岗位规则补齐，避免出现无意义的空图
  const storedSkills = Array.isArray(role && role.skills) ? role.skills : [];
  const storedGeneric = storedSkills.includes('岗位核心技能') || storedSkills.includes('专业知识');
  for (const s of (storedGeneric ? defaultSkillsForRole(title) : storedSkills)) addSkill(s);
  if (skillMap.size < 4) {
    for (const s of defaultSkillsForRole(title)) addSkill(s);
  }
  let scoreSum = 0;
  let diffSum = 0;
  for (const a of list) {
    for (const tag of (Array.isArray(a.skillTags) ? a.skillTags : [])) {
      const entry = addSkill(tag);
      if (entry) entry.attempts.push(a);
    }
  }
  for (const a of uniqueList) {
    const raw = Number(a.score);
    scoreSum += Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : (a.correct ? 1 : 0);
    diffSum += a.difficulty === 'hard' ? 3 : a.difficulty === 'easy' ? 1 : 1.5;
  }
  const allSkills = [...skillMap.values()].map((e) => ({ name: e.name, ...abilityStats(e.attempts, nowMs) }));
  const attemptedSkills = allSkills.filter((s) => s.questions > 0)
    .sort((a, b) => (b.questions - a.questions) || (b.mastery - a.mastery));
  const unattemptedSkills = allSkills.filter((s) => s.questions === 0);
  const radarSkills = [...attemptedSkills, ...unattemptedSkills].slice(0, 6);
  const skillCount = allSkills.length;
  const practicedSkills = attemptedSkills.length;
  if (!total) {
    return {
      roleId, title, power: 0, rank: '未觉醒', attempts: 0, questions: 0, accuracy: 0, mastery: 0,
      rawMastery: 0, level: '待评估', confidence: 0,
      stats: emptyStats, topSkills: [], radarSkills, skillCount, practicedSkills,
    };
  }
  const roleStats = abilityStats(list, nowMs);
  const mastery = roleStats.mastery;
  const accuracy = roleStats.accuracy;
  const roleSkillCount = Array.isArray(role && role.skills) ? role.skills.length : 0;
  const skillBase = Math.max(roleSkillCount, attemptedSkills.length, 1);
  const endurance = Math.min(100, Math.round(Math.sqrt(uniqueTotal) * 28));
  const technique = Math.min(100, Math.round(100 * practicedSkills / skillBase));
  const challenge = uniqueTotal ? Math.min(100, Math.round(((diffSum / uniqueTotal - 1) / 2) * 100)) : 0;
  const burst = uniqueTotal ? Math.round(Math.min(100, (scoreSum / uniqueTotal) * 100)) : 0;
  const experience = Math.min(1, Math.sqrt(uniqueTotal / 10));
  const raw = 200 + mastery * 10 * experience + accuracy * 8 * experience
    + endurance * 4 + technique * 5 + challenge * 5 + burst * 5;
  const power = Math.round(raw * 10);
  const topSkills = [...attemptedSkills].sort((a, b) => (b.mastery - a.mastery) || (b.questions - a.questions)).slice(0, 5);
  return {
    roleId, title, power, rank: battleRank(power), attempts: total, questions: roleStats.questions,
    accuracy, mastery, rawMastery: roleStats.rawMastery, level: roleStats.level, confidence: roleStats.confidence,
    stats: { attack: mastery, accuracy, endurance, technique, challenge, burst },
    topSkills, radarSkills, skillCount, practicedSkills,
  };
}

// ============================================================================
// 答案判定（确定性，不调用 LLM）
// ============================================================================
function shortSimilarity(user, ref) {
  const u = normFreeText(user);
  const r = normFreeText(ref);
  if (!u || !r) return 0;
  if (u === r) return 1;
  if (u.includes(r) && r.length >= 2) return 1;
  if (r.includes(u) && u.length >= 2) return Math.min(1, 0.75 + 0.25 * (u.length / r.length));
  const bigrams = (s) => {
    const m = new Map();
    if (s.length === 1) { m.set(s, 1); return m; }
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const bu = bigrams(u);
  const br = bigrams(r);
  let cu = 0;
  let cr = 0;
  let overlap = 0;
  for (const n of bu.values()) cu += n;
  for (const n of br.values()) cr += n;
  for (const [g, n] of bu) if (br.has(g)) overlap += Math.min(n, br.get(g));
  return (2 * overlap) / (cu + cr || 1);
}

function buildShortGradePrompt(q, userAnswer) {
  const keywords = Array.isArray(q.keywords) ? q.keywords.map((k) => String(k || '').trim()).filter(Boolean).join('、') : '';
  const ref = rawText(q.referenceAnswer || q.answer || '', 3500);
  const stem = rawText(q.stem || '', 3500);
  const explanation = rawText(q.explanation || '', 2000);
  const answer = rawText(userAnswer, 3500);
  return [
    '你是严谨、公正的中文阅卷老师。请判断学生对简答题的作答是否在语义上正确，只输出 JSON，不要输出 Markdown 代码块或多余文字。',
    '题目：\n' + stem,
    ref ? '参考答案：\n' + ref : '',
    keywords ? '参考得分点/关键词：' + keywords : '',
    explanation ? '题目原有解析：\n' + explanation : '',
    '学生答案：\n' + (answer || '（空）'),
    '判分标准：',
    '1. 不要求逐字一致或完整匹配参考字符；学生答案只要表达了参考答案的核心概念、关键步骤或等价说法，即可判 correct=true。',
    '2. 同义表述、不同措辞、合理举例、正确使用英文术语或中文简称，都应视为正确。',
    '3. 若学生答案缺少关键得分点、概念错误、答非所问、只写无关内容，或只复述题目，判 correct=false。',
    '4. 数学、公式或代码片段只要含义正确即可，不因格式差异误判。',
    '5. score 为 0 到 1 的小数，与 correct 保持一致：正确时 score ≥ 0.75，错误时 score < 0.75。',
    '6. reason 用简短中文说明判分依据，指出答对或遗漏的关键点，不超过 120 字。',
    '只输出 JSON：{"correct":true,"score":0.9,"reason":"..."}',
  ].filter(Boolean).join('\n');
}

function normalizeShortGrade(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const rawCorrect = data.correct !== undefined ? data.correct : (data.pass !== undefined ? data.pass : data.passed);
  let correct = null;
  if (typeof rawCorrect === 'boolean') correct = rawCorrect;
  else if (typeof rawCorrect === 'number') correct = rawCorrect === 1 ? true : (rawCorrect === 0 ? false : null);
  else if (typeof rawCorrect === 'string') {
    const s = rawCorrect.trim().toLowerCase();
    if (['true', 'yes', '1', '正确', '对', 'pass', 'passed'].includes(s)) correct = true;
    else if (['false', 'no', '0', '错误', '错', 'fail', 'failed'].includes(s)) correct = false;
  }
  let score = null;
  const rawScore = data.score !== undefined ? data.score : data.points;
  if (typeof rawScore === 'number' && Number.isFinite(rawScore)) score = rawScore;
  else if (typeof rawScore === 'string' && rawScore.trim() !== '') {
    const s = rawScore.trim();
    const n = Number(s.replace('%', ''));
    if (Number.isFinite(n)) score = s.endsWith('%') ? n / 100 : n;
  }
  if (score !== null) {
    if (score > 1 && score <= 100) score /= 100;
    score = Math.max(0, Math.min(1, score));
  }
  if (correct === null && score !== null) correct = score >= 0.6;
  if (correct === null) return null;
  if (score === null) score = correct ? 1 : 0;
  // 保证展示分与对错一致，避免“正确但 0 分”或“错误但接近满分”的冲突。
  if (correct) score = Math.max(score, 0.75);
  else score = Math.min(score, 0.74);
  const reason = clip(data.reason || data.explanation || data.feedback || data.comment || '', 800);
  return { correct, score: round4(score), reason };
}

function normalizeOutput(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/g, '')).join('\n').trim();
}

function killChildTree(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32') {
      if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2000, stdio: 'ignore' });
    } else if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
}

/**
 * 在本机运行一次编程题测试。用户代码通过 stdin 读取 input，stdout 与 expected 比较。
 * 注意：本地执行，不是安全沙箱。
 */
function runCodeTest(language, code, input, cwd, timeoutMs) {
  const started = Date.now();
  const isJs = language === 'javascript';
  const meta = isJs
    ? { cmd: process.env.ACADEMY_NODE_CMD || 'node', args: ['-e', code], label: 'Node.js' }
    : { cmd: process.env.PYTHON_CMD || 'python', args: ['-I', '-X', 'utf8', '-c', code], label: 'Python' };
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(meta.cmd, meta.args, {
        cwd,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      resolve({ meta, stdout: '', stderr: '', exitCode: null, signal: null, timedOut: false, spawnError: e, durationMs: Date.now() - started });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    const finish = (exitCode, signal, spawnError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ meta, stdout, stderr, exitCode, signal, timedOut, spawnError: spawnError || null, durationMs: Date.now() - started });
    };
    timer = setTimeout(() => {
      timedOut = true;
      killChildTree(child);
      const t2 = setTimeout(() => finish(child.exitCode, 'SIGKILL', null), 1500);
      if (t2.unref) t2.unref();
    }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => { if (stdout.length < 65536) stdout += d.toString('utf8'); });
    if (child.stderr) child.stderr.on('data', (d) => { if (stderr.length < 16384) stderr += d.toString('utf8'); });
    child.on('error', (e) => finish(null, null, e));
    child.on('close', (c, s) => finish(c, s, null));
    try {
      if (child.stdin) {
        child.stdin.on('error', () => { /* 忽略 EPIPE */ });
        child.stdin.end(input == null ? '' : String(input), 'utf8');
      }
    } catch { /* ignore */ }
  });
}

async function gradeAnswer(q, userAnswer, code) {
  const kind = q.kind;
  const answer = q.answer;
  const explanation = q.explanation || '';

  if (kind === 'single') {
    const key = normKey(userAnswer);
    const ca = normKey(answer);
    const correct = !!key && key === ca;
    return { correct, score: correct ? 1 : 0, userAnswer: key, answer: answer == null ? '' : String(answer), explanation };
  }
  if (kind === 'multiple') {
    const ua = Array.isArray(userAnswer) ? [...new Set(userAnswer.map(normKey).filter(Boolean))].sort() : [];
    const ca = (Array.isArray(answer) ? answer.map(normKey).filter(Boolean) : []).sort();
    const correct = ua.length > 0 && ua.length === ca.length && ua.every((k, i) => k === ca[i]);
    return { correct, score: correct ? 1 : 0, userAnswer: ua, answer: ca, explanation };
  }
  if (kind === 'truefalse') {
    const ua = normalizeTF(userAnswer);
    const ca = normalizeTF(answer);
    const correct = ua !== null && ca !== null && ua === ca;
    return { correct, score: correct ? 1 : 0, userAnswer: ua === null ? userAnswer : ua, answer: ca === null ? answer : ca, explanation };
  }
  if (kind === 'fillblank') {
    const blanks = Math.max(1, countFillBlanks(q.stem) || 1);
    const answers = Array.isArray(answer) ? answer.map((x) => String(x == null ? '' : x)) : [String(answer == null ? '' : answer)];
    const ua = Array.isArray(userAnswer)
      ? userAnswer.map((x) => String(x == null ? '' : x))
      : [String(userAnswer == null ? '' : userAnswer)];
    const blankResults = [];
    let passed = 0;
    for (let i = 0; i < blanks; i += 1) {
      const accepted = String(answers[i] || '').split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
      const userVal = ua[i] === undefined || ua[i] === null ? '' : String(ua[i]);
      const ok = userVal.trim() !== '' && accepted.some((a) => normalizeBlankValue(a) === normalizeBlankValue(userVal));
      if (ok) passed += 1;
      blankResults.push({ index: i + 1, userAnswer: userVal, accepted, correct: ok });
    }
    const score = round4(passed / blanks);
    return {
      correct: passed === blanks,
      score,
      userAnswer: ua.slice(0, blanks),
      answer: answers.slice(0, blanks),
      explanation,
      blankResults,
    };
  }
  if (kind === 'short') {
    const ua = typeof userAnswer === 'string' ? userAnswer : (Array.isArray(userAnswer) ? userAnswer.map(String).join('\n') : String(userAnswer == null ? '' : userAnswer));
    const keywords = Array.isArray(q.keywords) ? q.keywords.map((k) => String(k || '').trim()).filter(Boolean) : [];
    const ref = String(q.answer || q.referenceAnswer || '');
    let score = 0;
    const matched = [];
    const missing = [];
    if (ua.trim()) {
      if (keywords.length) {
        const uCompact = compactText(ua);
        for (const kw of keywords) {
          const kc = compactText(kw);
          if (kc && uCompact.includes(kc)) matched.push(kw);
          else missing.push(kw);
        }
        score = matched.length / keywords.length;
      } else {
        score = shortSimilarity(ua, ref);
      }
    }
    score = round4(score);
    const correct = score >= 0.75;
    return {
      correct, score, userAnswer: ua.trim().slice(0, 8000), answer: ref, referenceAnswer: ref,
      explanation, keywords, matchedKeywords: matched, missingKeywords: missing,
    };
  }
  if (kind === 'code') {
    const tests = Array.isArray(q.tests) ? q.tests : [];
    const language = q.language === 'javascript' ? 'javascript' : 'python';
    const solution = q.codeSolution || '';
    const meta = { label: language === 'javascript' ? 'Node.js' : 'Python' };
    const userCode = String(code == null ? '' : code);
    const total = tests.length;
    if (!total) {
      return {
        correct: false, score: 0, userAnswer: userCode, answer: solution, referenceAnswer: solution, explanation,
        testResults: [{ name: '测试用例', passed: false, actual: '', stderr: '', error: '该编程题缺少可评测的测试用例', durationMs: 0 }],
      };
    }
    const timeoutMs = int(process.env.ACADEMY_CODE_TIMEOUT_MS, CODE_TIMEOUT_MS, 500, 60000);
    const testResults = [];
    let passed = 0;
    let dir = '';
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-insight-academy-'));
    } catch (e) {
      dir = os.tmpdir();
    }
    try {
      for (const t of tests) {
        const input = t && t.input != null ? String(t.input) : '';
        const expected = t && t.expected != null ? String(t.expected) : '';
        const r = await runCodeTest(language, userCode, input, dir, timeoutMs);
        let error = '';
        if (r.spawnError) {
          const code2 = r.spawnError && r.spawnError.code;
          error = `当前环境无法启动 ${meta.label}（${code2 === 'ENOENT' ? '未找到可执行文件 ' + r.meta.cmd : (r.spawnError.message || '未知错误')}）`;
        } else if (r.timedOut) {
          error = `运行超时（超过 ${timeoutMs}ms），请检查是否存在死循环或等待输入`;
        } else if (r.signal) {
          error = `进程被终止（${r.signal}）`;
        } else if (r.exitCode !== 0) {
          const se = r.stderr.trim().slice(-500);
          error = `运行出错（退出码 ${r.exitCode}）` + (se ? '：' + se : '');
        }
        const ok = !error && normalizeOutput(r.stdout) === normalizeOutput(expected);
        if (ok) passed += 1;
        testResults.push({
          name: t && t.name ? String(t.name) : ('用例 ' + (testResults.length + 1)),
          passed: ok,
          input: clip(input, 1000),
          expected: clip(expected, 1000),
          actual: r.stdout.slice(0, 2000),
          stderr: r.stderr.trim().slice(-500),
          error,
          durationMs: r.durationMs,
        });
      }
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    const score = round4(passed / total);
    return {
      correct: passed === total, score, userAnswer: userCode.slice(0, MAX_CODE_CHARS),
      answer: solution, referenceAnswer: solution, explanation, testResults,
    };
  }
  return { correct: false, score: 0, userAnswer, answer: answer == null ? '' : answer, explanation };
}

// ============================================================================
// 简历 → 角色同步
// ============================================================================
const SKILL_VOCAB = [
  'Python', 'Java', 'JavaScript', 'TypeScript', 'Go', 'C++', 'C#', 'Rust', 'PHP', 'SQL', 'MySQL', 'PostgreSQL',
  'MongoDB', 'Redis', 'Linux', 'Git', 'Docker', 'Kubernetes', 'React', 'Vue', 'Angular', 'Node.js', 'Next.js',
  'Spring Boot', 'Spring Cloud', 'Django', 'Flask', 'FastAPI', 'MyBatis', 'HTML', 'CSS', 'Webpack', 'Vite',
  '小程序', 'Android', 'iOS', 'Flutter', '数据结构', '算法', '计算机网络', '操作系统', '数据库原理', '机器学习',
  '深度学习', '大模型', 'LLM', 'AIGC', 'NLP', '自然语言处理', '计算机视觉', '推荐系统', '数据分析', '数据挖掘',
  'Excel', 'Tableau', 'Power BI', 'Spark', 'Hadoop', 'Flink', 'Kafka', 'Elasticsearch', '软件测试', '测试用例设计',
  '自动化测试', 'Selenium', 'Pytest', 'JMeter', '性能测试', '云计算', 'AWS', '阿里云', '微服务', '分布式', '高并发',
  '产品设计', '原型设计', 'Axure', '需求分析', '用户研究', '项目管理', '沟通能力', '团队协作', '英语',
];

function extractSkillsFromText(text) {
  const t = String(text || '');
  const found = [];
  for (const name of SKILL_VOCAB) {
    const hit = CN_SKILL_RE.test(name) ? t.includes(name) : hasAsciiToken(t, name);
    if (hit && !found.includes(name)) found.push(name);
    if (found.length >= 16) break;
  }
  return found;
}

function defaultSkillsForRole(title) {
  const t = String(title || '').toLowerCase();
  const pick = (...keys) => keys.some((k) => t.includes(k));
  if (pick('前端', 'web前端', 'h5', '小程序开发')) return ['HTML', 'CSS', 'JavaScript', 'TypeScript', 'React / Vue', '浏览器原理', 'HTTP / 网络', '前端工程化', '性能优化', '前端安全', '无障碍访问', '数据结构与算法', '测试与调试'];
  if (pick('算法', '机器学习', '深度学习', '大模型', 'llm', '人工智能', 'nlp', '自然语言', '视觉', '推荐', '数据挖掘', 'aigc')) return ['Python', '数学基础', '机器学习', '深度学习', '大模型', '数据结构与算法', '模型评估', 'NLP', '数据处理', '项目实战'];
  if (pick('后端', '服务端', 'java', 'golang', 'go开发', 'php', 'python开发', 'node')) return ['数据结构与算法', '计算机网络', '数据库原理', '操作系统', 'Linux', 'HTTP / API', '缓存', '消息队列', '分布式与微服务', '系统设计', 'Docker', '测试与调试'];
  if (pick('大数据', '数据开发', '数据工程', '数据仓库', 'etl')) return ['SQL', 'Python', '大数据', 'Hadoop', 'Spark', '数据仓库', '分布式计算', 'Linux', '数据建模', '数据质量'];
  if (pick('数据分析', '数据运营', '商业分析', 'bi')) return ['SQL', 'Excel', 'Python', '数据分析', '统计基础', 'Tableau / Power BI', '业务分析'];
  if (/(软件测试|测试工程师|测试开发|自动化测试|接口测试|\bqa\b|^测试$)/.test(t)) return ['软件测试', '测试用例设计', '自动化测试', '接口测试', 'Python', 'Selenium / Pytest', '性能测试'];
  if (pick('运维', 'devops', 'sre', '云计算', '网络工程', '系统管理员')) return ['Linux', '计算机网络', 'Shell', 'Docker', 'Kubernetes', '云计算', '监控与排障'];
  if (pick('产品', 'product')) return ['需求分析', '产品设计', '原型设计', '数据分析', '项目管理', '用户研究', '沟通能力'];
  if (pick('运营', 'operation')) return ['内容运营', '用户运营', '数据分析', '活动策划', '文案写作', '沟通能力', '项目管理'];
  if (pick('法务', '律师', '法律', '合规', '知识产权')) return ['法律检索', '合同审查', '民商法基础', '公司法', '劳动法', '合规管理', '法律写作', '沟通谈判'];
  if (pick('护理', '护士')) return ['护理学基础', '基础护理操作', '健康评估', '护理文书', '院感防控', '急救护理', '沟通关怀', '护理管理'];
  if (pick('药学', '药剂', '制药')) return ['药理学', '药剂学', '药物分析', '药事管理与法规', '药品调剂', '用药咨询', 'GMP/GSP', '临床药学'];
  if (pick('医学', '临床', '医生', '健康管理', '公共卫生')) return ['基础医学', '临床医学', '诊断思维', '医学伦理', '病历书写', '医患沟通', '临床指南', '文献阅读'];
  if (pick('教师', '老师', '教育', '教学', '教务')) return ['学科教学法', '课程设计', '课堂管理', '教育心理学', '教学评价', '教案写作', '沟通表达', '教育技术'];
  if (pick('机械', '制造', '质量工程', '工业工程', '车辆工程', '材料成型')) return ['机械制图', '工程力学', '机械设计', '公差配合', 'CAD / SolidWorks', '制造工艺', '质量管理', '设备维护'];
  if (pick('土木', '建筑', '造价', '施工', '工程管理', '路桥', '给排水')) return ['工程制图', '结构力学', '施工技术', '工程测量', '造价基础', '项目管理', '安全规范', '现场协调'];
  if (pick('化学', '化工', '材料', '高分子', '冶金')) return ['化学基础', '材料性能', '实验设计', '仪器分析', '工艺优化', '质量检测', '安全规范', '数据记录'];
  if (pick('生物', '食品', '环境', '生态', '农学', '园艺')) return ['生物学基础', '食品营养与检测', '微生物检验', '环境监测', '实验室安全', '样品处理', '数据分析', '质量体系'];
  if (pick('物流', '供应链', '采购', '仓储', '交通运输')) return ['供应链管理', '仓储管理', '采购管理', '库存控制', '物流运营', 'Excel', 'ERP 系统', '数据分析'];
  if (pick('旅游', '酒店', '会展')) return ['旅游策划', '酒店运营', '宾客服务', '线路设计', '成本核算', '沟通表达', '应急处置', '英语'];
  if (pick('心理', '人力资源', '招聘', '人事')) return ['普通心理学', '心理测量', '用户研究', '访谈技巧', '数据分析', '人力资源', '沟通共情', '伦理规范'];
  if (pick('行政', '文秘', '办公室', '公共事业', '社会工作')) return ['公文写作', '办公室管理', '会议组织', '档案管理', '沟通协调', 'Excel', '商务礼仪', '基础财务'];
  if (pick('翻译', '英语', '日语', '法语', '德语', '西班牙语', '俄语', '外贸', '国际贸易', '跨境电商')) return ['外语听说读写', '笔译', '口译', '跨文化沟通', '国际贸易实务', '外贸函电', '跨境电商', '商务谈判'];
  if (pick('新闻', '传播', '编辑', '记者', '文案', '新媒体', '内容', '汉语言', '文学', '广告')) return ['写作', '编辑校对', '内容策划', '新媒体运营', '采访沟通', '逻辑分析', '行业研究', '版权常识'];
  if (pick('音乐', '美术', '舞蹈', '体育', '表演', '播音', '戏剧', '动画', '艺术')) return ['艺术基础', '创作实践', '软件工具', '审美与表达', '作品集', '活动策划', '教学或训练', '沟通协作'];
  if (pick('研究', '科研', '学术', '历史', '哲学', '社会学', '政治学', '地理', '考古')) return ['文献检索', '研究设计', '资料整理', '写作', '逻辑分析', '数据处理', '学术规范', '行业研究'];
  if (pick('管理培训生', '管培生')) return ['管理基础', '沟通协调', '数据分析', '项目管理', '轮岗业务', 'Excel', '写作', '行业研究'];
  if (pick('fde', 'forward deployed', 'forward-deployed', '交付工程师', '解决方案工程师')) return ['客户需求分析', '解决方案设计', 'Python', 'SQL', 'API / 系统集成', '云原生部署', '沟通表达', '项目管理', '数据分析'];
  if (pick('设计', 'ui', 'ux', '视觉', '交互')) return ['视觉设计', '交互设计', '设计规范', '原型设计', '用户研究', 'Figma / Sketch', '作品集'];
  if (pick('嵌入式', '硬件', '电子', '单片机', '芯片', '驱动')) return ['C / C++', '嵌入式系统', '单片机', '操作系统', '计算机网络', '硬件调试', '项目实践'];
  if (pick('人力', 'hr', '招聘', '人事')) return ['招聘流程', '劳动法基础', '面试评估', '沟通协调', 'Excel', '公文写作', '人力资源管理'];
  if (pick('财务', '会计', '审计', '金融', '证券', '银行')) return ['财务报表分析', 'Excel', '会计准则', '税法基础', '风险管理', '数据分析', '沟通表达'];
  return ['专业知识', '岗位核心技能', '项目实践', '沟通表达', '问题分析', '行业认知', '英语'];
}

// 只有明确的软件/算法/工程开发类岗位才要求代码题；文商医法等岗位不强行出编程题。
function rolePrefersCode(role) {
  const title = String((role && role.title) || role || '');
  return /(前端|后端|全栈|软件开发|软件工程师|程序|算法工程师|算法开发|测试开发|自动化测试|运维工程师|devops|sre|嵌入式|网络安全|信息安全|数据库开发|人工智能工程师|机器学习|深度学习|大模型|java|python开发|python工程师|javascript|node\.?js|golang|go开发|c\+\+|c#|php|ruby|android|ios|小程序|爬虫|区块链|数据开发|大数据开发|数据工程师|\betl\b)/i.test(title);
}

// 编程题语言跟随岗位技术栈：前端/Web/JS 生态使用 JavaScript，其余支持的语言默认 Python。
function preferredCodeLanguage(role) {
  const title = String((role && role.title) || role || '');
  if (/(前端|web\s*前端|web\s*开发|web工程师|h5|html|css|javascript|typescript|node\.?js|react|vue|angular|next\.?js|nuxt|小程序|全栈)/i.test(title)) return 'javascript';
  return 'python';
}

// 课程编程题策略：非技术岗位一律不出代码题；纯 HTML/CSS/概念理论课不出代码题；只有确实涉及编程实践的本课才可出代码题。
function lessonCodePolicy(role, outline, plan) {
  if (!rolePrefersCode(role)) return { allowCode: false, reason: 'non-technical' };
  const o = outline && typeof outline === 'object' ? outline : {};
  const p = plan && typeof plan === 'object' ? plan : {};
  const text = [
    o.title, o.summary,
    p.title, p.summary,
    Array.isArray(p.objectives) ? p.objectives.join(' ') : '',
    Array.isArray(p.keyPoints) ? p.keyPoints.join(' ') : '',
  ].filter(Boolean).join(' ').toLowerCase();
  const programming = /(javascript|typescript|node\.?js|react|vue|angular|next\.?js|nuxt|es6|promise|async|await|闭包|作用域|事件循环|宏任务|微任务|异步|函数|算法|数据结构|编程|编码|调试|测试|工程化|webpack|vite|jest|防抖|节流|dom|事件|原型|继承|模块化|浏览器|组件|hook|路由|状态管理|redux|pinia|express|koa|接口调用)/i.test(text);
  const htmlCss = /(html|css|盒模型|flexbox|grid|选择器|响应式|无障碍|语义化|表单|网页结构|页面布局)/i.test(text);
  if (htmlCss && !programming) return { allowCode: false, reason: 'html-css-theory' };
  if (!programming) return { allowCode: false, reason: 'no-programming-content' };
  return { allowCode: true, reason: 'programming-topic' };
}

// 编程题提示词规范：避免把前端岗位的编程题固定成 Python。
function codePromptSpec(language) {
  const isJs = language === 'javascript';
  const label = isJs ? 'JavaScript（Node.js）' : 'Python';
  return {
    language: isJs ? 'javascript' : 'python',
    label,
    languageRule: isJs
      ? 'language 固定 "javascript"；程序使用 Node.js 从 stdin 读取输入并向 stdout 输出结果（不要依赖第三方包），starterCode 给出读取 stdin 的 Node.js 起始代码'
      : 'language 固定 "python"；程序从 stdin 读取输入并向 stdout 输出结果，starterCode 给出读取 stdin 的 Python 起始代码',
    solutionRule: isJs
      ? 'codeSolution 为可通过全部用例的完整 Node.js 代码（只使用内置模块）'
      : 'codeSolution 为可通过全部用例的完整 Python 代码（只使用标准库）',
  };
}

function mergeSkills(a, b, max = 12) {
  const out = [];
  const seen = new Set();
  for (const item of [...(a || []), ...(b || [])]) {
    const s = clip(item, 40);
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

// 根据岗位名称给出技能建议：本地岗位规则 + GitHub Roadmap 核心主题（都不命中时由调用方决定是否用 AI）
function suggestSkillsByRules(title) {
  const clean = canonicalRoleTitle(title) || clip(title, 60);
  const roadmapIds = inferRoadmapIds({ title: clean, skills: [] });
  const roadmapSkills = roadmapSkillHints(roadmapIds);
  const ruleSkills = defaultSkillsForRole(clean);
  const generic = ruleSkills.includes('岗位核心技能') || ruleSkills.includes('专业知识');
  const skills = mergeSkills(roadmapSkills, ruleSkills, 18);
  const groups = [];
  if (!generic) {
    groups.push({
      source: '岗位能力规则',
      reason: `根据岗位名称「${clean}」匹配到对应岗位能力方向。`,
      skills: ruleSkills.slice(0, 10),
    });
  }
  if (roadmapSkills.length) {
    groups.push({
      source: 'GitHub Roadmap',
      reason: `参考 GitHub developer-roadmap 的 ${roadmapIds.join(' / ')} 路线图核心主题。`,
      skills: roadmapSkills.slice(0, 12),
    });
  }
  return { title: clean, skills, groups, specific: (!generic || roadmapSkills.length > 0), roadmapIds };
}

function buildSkillSuggestionPrompt(title) {
  return [
    '你是岗位能力分析专家。用户只知道岗位名称，不知道具体需要哪些技能。请根据岗位名称给出实用、具体、可学习的核心技能建议，只输出 JSON，不要输出解释或 Markdown 代码块。',
    `岗位名称：${title}`,
    '要求：1. 技能 6-10 项，具体可检索、可学习（如工具、方法、知识领域），每项简洁（2-15 个字），不要用长句或括号解释，不要只写空泛词；2. 如果岗位名称较泛或不确定，按最可能的岗位方向给出建议；3. explanation 用 1-2 句话说明推荐依据；4. 只输出 JSON：{"skills":["技能1","技能2"],"direction":"岗位方向","explanation":"推荐依据"}',
  ].join('\n');
}

function normTitleKey(s) { return str(s).toLowerCase().replace(/\s+/g, ''); }

// 岗位名称规范化：去掉「（外援）/（外包）/（实习）」等用工形式与级别修饰，避免同一岗位重复建角色。
function canonicalRoleTitle(s) {
  let t = str(s).replace(/^[\s\-–—:：·•]+|[\s\-–—:：·•]+$/g, '');
  t = t.replace(/^(求职意向|意向岗位|应聘职位|目标岗位|期望职位)\s*[:：]?\s*/, '');
  t = t.replace(/[（(【\[][^）)】\]]*(?:外援|外包|驻场|派遣|劳务|兼职|全职|实习|校招|社招|应届|校园招聘|社会招聘|初级|中级|高级|资深|专家)[^）)】\]]*[）)】\]]/g, '');
  t = t.replace(/[\s\-_—·]*(?:外援|外包|驻场|派遣|劳务|兼职|实习|校招|社招)$/g, '');
  return clip(t.replace(/\s+/g, ' ').trim(), 60);
}

function roleIdentityKey(s) {
  return canonicalRoleTitle(s)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^(高级|资深|初级|中级|高级|senior|junior)/i, '')
    .replace(/开发(?=(工程师|developer|engineer)$)/g, '')
    .replace(/(工程师|developer|engineer)$/i, '')
    .replace(/开发$/g, '');
}

function deriveRoleTitles(resume) {
  const profile = resume.profile && typeof resume.profile === 'object' ? resume.profile : {};
  const rows = Array.isArray(resume.rows) ? resume.rows : [];
  const rawText = String(resume.rawText || '');
  const advantage = String(profile.advantage || '');
  const out = [];
  const push = (t) => {
    const s = canonicalRoleTitle(t);
    if (!s || s.length < 2) return;
    if (out.some((x) => roleIdentityKey(x) === roleIdentityKey(s))) return;
    out.push(s);
  };
  const intention = str(profile.jobIntention);
  if (intention) {
    for (const part of intention.split(/[\/、,，;；|｜]+|\s{2,}|或/)) push(part);
  }
  if (!out.length) {
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      if (/工作|实习|实践/.test(String(r.section || ''))) {
        if (str(r.role)) push(r.role);
        if (out.length >= 2) break;
      }
    }
  }
  if (!out.length) {
    const known = ['前端开发工程师', '后端开发工程师', '全栈工程师', '算法工程师', '大模型应用开发工程师', 'AI应用开发工程师', '数据分析师', '产品经理', '测试工程师', '运维工程师', 'Java开发工程师', 'Python开发工程师', '嵌入式开发工程师', 'UI设计师', '运营专员', '人力资源专员', '财务分析师'];
    for (const k of known) {
      if (rawText.includes(k) || advantage.includes(k)) push(k);
      if (out.length >= 3) break;
    }
  }
  if (!out.length) push('目标岗位');
  return out.slice(0, 3);
}

// ============================================================================
// 学历 → 备选岗位推荐
// ============================================================================
const EDUCATION_ROLE_RULES = [
  { name: '数据分析', test: /数据科学|数据分析|大数据|商业分析|应用统计|统计学|数据挖掘|数据智能/, roles: ['数据分析师', '大数据开发工程师'] },
  { name: '人工智能', test: /人工智能|机器学习|深度学习|智能科学|模式识别|计算机视觉|自然语言|大模型|智能工程/, roles: ['人工智能工程师', '算法工程师'] },
  { name: '计算机与信息', test: /计算机|软件工程|信息工程|信息管理与信息系统|网络工程|信息安全|物联网|数字媒体技术|电子信息|通信工程|电子科学与技术/, roles: ['后端开发工程师', '测试工程师'] },
  { name: '数学', test: /数学|应用数学|计算数学/, roles: ['数据分析师', '算法工程师'] },
  { name: '机械制造', test: /机械|智能制造|工业工程|车辆工程|过程装备|材料成型/, roles: ['机械设计工程师', '制造工艺工程师', '质量工程师'] },
  { name: '自动化与电子', test: /自动化|电气|控制工程|测控/, roles: ['嵌入式开发工程师', '测试工程师'] },
  { name: '法学', test: /法学|法律|知识产权|民商法|刑法|宪法|国际法/, roles: ['法务专员', '律师助理', '合规专员'] },
  { name: '护理', test: /护理|护士/, roles: ['护士', '健康管理师', '护理管理'] },
  { name: '药学', test: /药学|药物|制药|药剂/, roles: ['药剂师', '药品注册专员', '临床研究助理'] },
  { name: '医学与健康', test: /临床医学|基础医学|口腔医学|中医学|中西医|预防医学|公共卫生|医学影像|麻醉学|康复治疗|医学/, roles: ['临床医师', '医学编辑', '临床研究助理'] },
  { name: '教育', test: /教育学|师范|学科教学|学前教育|小学教育|中学教育|教育技术|教师|思想政治教育|马克思主义理论/, roles: ['教师', '课程设计专员', '教育产品经理'] },
  { name: '土木建筑', test: /土木|建筑|工程造价|工程管理|道路桥梁|给排水/, roles: ['土木工程师', '造价工程师', '施工技术员'] },
  { name: '化工材料', test: /化学|化工|材料|高分子|冶金|新能源材料/, roles: ['化工工艺工程师', '实验研发工程师', '质量检测工程师'] },
  { name: '生物食品环境', test: /生物|食品|环境|生态|农学|园艺|动物医学/, roles: ['实验技术员', '食品质检员', '环保工程师'] },
  { name: '物流供应链', test: /物流|供应链|采购|交通运输/, roles: ['物流专员', '供应链专员', '采购专员'] },
  { name: '旅游酒店', test: /旅游|酒店|会展/, roles: ['旅游策划', '酒店管理培训生', '会展运营'] },
  { name: '人力资源与心理', test: /心理学|应用心理|人力资源|劳动关系/, roles: ['人力资源专员', '用户研究员', '招聘专员'] },
  { name: '行政管理', test: /行政管理|公共事业管理|文秘|社会工作/, roles: ['行政专员', '人事专员', '社区工作者'] },
  { name: '金融财经', test: /金融|经济|会计|财务|审计/, roles: ['数据分析师', '金融分析师'] },
  { name: '外语外贸', test: /英语|日语|法语|德语|西班牙语|俄语|翻译|商务英语|国际贸易|外贸/, roles: ['翻译', '外贸业务员', '跨境电商运营'] },
  { name: '文学传媒', test: /汉语言|中国语言文学|新闻|传播|广告|编辑出版|网络与新媒体|广播电视/, roles: ['内容编辑', '新媒体运营', '文案策划'] },
  { name: '测绘地理', test: /测绘|地理信息|地理科学|遥感/, roles: ['测绘工程师', 'GIS 工程师', '数据分析师'] },
  { name: '数理基础', test: /物理|天文|力学/, roles: ['数据分析师', '研发工程师', '算法工程师'] },
  { name: '人文社科', test: /历史|哲学|社会学|政治学|考古|人类学|教育学原理/, roles: ['行业研究员', '内容编辑', '运营专员'] },
  { name: '设计', test: /视觉传达|数字媒体艺术|交互设计|工业设计|产品设计|环境设计|服装设计|平面设计|艺术设计|设计学/, roles: ['UI设计师', '前端开发工程师', '视觉设计师'] },
  { name: '音乐', test: /音乐/, roles: ['音乐教师', '艺术培训师', '活动策划'] },
  { name: '舞蹈', test: /舞蹈/, roles: ['舞蹈教师', '艺术培训师', '活动策划'] },
  { name: '美术', test: /美术|绘画|雕塑/, roles: ['美术教师', '视觉设计师', '活动策划'] },
  { name: '体育', test: /体育|运动训练/, roles: ['体育教师', '健身教练', '活动策划'] },
  { name: '表演艺术', test: /表演|播音|戏剧|动画/, roles: ['艺术教师', '活动策划', '新媒体运营'] },
  { name: '电子商务', test: /电子商务|电商/, roles: ['电商运营', '运营专员', '数据分析师'] },
  { name: '管理营销', test: /市场营销|工商管理|企业管理|商务管理|国际贸易/, roles: ['产品经理', '运营专员', '市场专员'] },
];

function parseDegreeLevel(text) {
  const t = String(text || '');
  if (/博士|ph\.?d|doctor/i.test(t)) return { rank: 4, label: '博士' };
  if (/硕士|研究生|master|mba/i.test(t)) return { rank: 3, label: '硕士' };
  if (/本科|学士|bachelor/i.test(t)) return { rank: 2, label: '本科' };
  if (/专科|大专|高职|associate/i.test(t)) return { rank: 1, label: '专科' };
  return { rank: 0, label: '' };
}

function extractEducationEntries(resume) {
  const rows = Array.isArray(resume && resume.rows) ? resume.rows : [];
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const section = str(row.section);
    if (!/教育|学历|学习经历/.test(section)) continue;
    const major = str(row.title);
    const school = str(row.organization);
    const roleText = str(row.role);
    if (!major && !school) continue;
    const degree = parseDegreeLevel([roleText, major].filter(Boolean).join(' '));
    // 教育经历里可能混入项目/科研条目（没有学位且标题含项目）——这些不是专业学历
    if (!degree.label && (!school || /项目|小组|科研|课程设计|实习|竞赛/.test(major))) continue;
    if (!major) continue;
    out.push({
      degree: degree.label || '学历',
      degreeRank: degree.rank,
      major,
      school,
      period: str(row.period),
      description: str(row.description),
    });
  }
  out.sort((a, b) => (b.degreeRank - a.degreeRank) || 0);
  return out.slice(0, 6);
}

function deriveEducationRoleSuggestions(resume, limit = 3) {
  const entries = extractEducationEntries(resume);
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const matched = EDUCATION_ROLE_RULES.filter((rule) => rule.test.test(entry.major));
    if (!matched.length) continue;
    const groups = matched.map((rule) => rule.roles);
    let addedForEntry = 0;
    for (let round = 0; round < 3 && out.length < limit; round += 1) {
      for (const group of groups) {
        if (out.length >= limit) break;
        const title = group[round];
        if (!title) continue;
        const key = roleIdentityKey(title);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const reason = `根据学历推荐：${entry.degree} · ${entry.major}${entry.school ? `（${entry.school}）` : ''}｜方向：${matched.map((r) => r.name).join('、')}`;
        out.push({ title, reason, degree: entry.degree, major: entry.major, school: entry.school });
        addedForEntry += 1;
      }
    }
    if (addedForEntry && out.length >= limit) break;
  }
  // 专业不在规则表里时，不默认推计算机岗位，而是给出通用的管培/运营/行政备选
  if (!out.length && entries.length) {
    const entry = entries[0];
    const genericRoles = entry.degreeRank >= 3
      ? ['管理培训生', '行业研究员', '运营专员']
      : ['管理培训生', '运营专员', '行政专员'];
    for (const title of genericRoles) {
      const key = roleIdentityKey(title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const reason = `根据学历推荐：${entry.degree} · ${entry.major}${entry.school ? `（${entry.school}）` : ''}｜方向：综合能力`;
      out.push({ title, reason, degree: entry.degree, major: entry.major, school: entry.school });
      if (out.length >= limit) break;
    }
  }
  return out.slice(0, limit);
}

// ============================================================================
// 联网检索（Python 搜索脚本 + 页面抓取）
// ============================================================================
function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function runWebSearch(query, timeoutMs = 25000) {
  return new Promise((resolve) => {
    if (!fs.existsSync(SEARCH_SCRIPT)) { resolve([]); return; }
    let child;
    try {
      child = spawn(process.env.PYTHON_CMD || 'python', [SEARCH_SCRIPT, query], {
        cwd: path.dirname(SEARCH_SCRIPT),
        env: { ...process.env, JOB_INSIGHT_SEARCH_COUNT: '6', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch { resolve([]); return; }
    let out = '';
    let settled = false;
    let timer = null;
    const finish = (list) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(list);
    };
    timer = setTimeout(() => { killChildTree(child); finish([]); }, timeoutMs);
    if (child.stdout) child.stdout.on('data', (d) => { if (out.length < 500000) out += d.toString('utf8'); });
    if (child.stderr) child.stderr.on('data', () => { /* 忽略搜索告警 */ });
    child.on('error', () => finish([]));
    child.on('close', () => {
      try {
        const a = out.indexOf('[');
        const b = out.lastIndexOf(']');
        if (a < 0 || b <= a) { finish([]); return; }
        const arr = JSON.parse(out.slice(a, b + 1));
        if (!Array.isArray(arr)) { finish([]); return; }
        const list = [];
        const seen = new Set();
        for (const r of arr) {
          if (!r || typeof r !== 'object') continue;
          const url = String(r.url || '').trim();
          if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
          seen.add(url);
          list.push({ title: clip(r.title, 160), url: url.slice(0, 500), snippet: clip(r.snippet, 300) });
          if (list.length >= 10) break;
        }
        finish(list);
      } catch { finish([]); }
    });
  });
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/section|\/article)\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchPageExcerpt(url, timeoutMs = 12000) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      },
    }, timeoutMs);
    if (!res.ok) return '';
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct && !/text|html|json|xml/.test(ct)) return '';
    let body = await res.text();
    if (!body) return '';
    if (body.length > 400000) body = body.slice(0, 400000);
    const text = /<html|<body|<div|<p[\s>]|<h[1-6][\s>]/i.test(body) ? stripHtml(body) : body.replace(/\s+/g, ' ').trim();
    return text.slice(0, 1800);
  } catch {
    return '';
  }
}

// ============================================================================
// GitHub 开源资源检索（developer-roadmap / 高星课程 / 开源题库）
// ============================================================================
const ROADMAP_CORE_SKILLS = {
  frontend: ['HTML', 'CSS', 'JavaScript', 'TypeScript', 'React / Vue', '浏览器原理', 'HTTP / 网络', '前端工程化', '性能优化', '前端安全', '无障碍访问', '数据结构与算法', '测试与调试'],
  javascript: ['JavaScript', 'ES6+', '闭包与作用域', '原型与继承', '异步与事件循环', 'Promise', '模块化', 'DOM 与事件', '浏览器原理', '性能优化', '设计模式', '测试'],
  typescript: ['TypeScript', '类型系统', '泛型', '类型推断', '类型体操', '工程配置'],
  react: ['React', 'JSX', 'Hooks', '状态管理', '组件设计', '虚拟 DOM', '路由', '性能优化', '测试'],
  vue: ['Vue', '模板语法', '响应式原理', '组件通信', 'Vue Router', 'Pinia', '生命周期', '性能优化', '测试'],
  backend: ['数据结构与算法', '计算机网络', '数据库原理', '操作系统', 'Linux', 'HTTP / API', '缓存', '消息队列', '分布式与微服务', '系统设计', 'Docker', '测试与调试'],
  'full-stack': ['HTML', 'CSS', 'JavaScript', 'TypeScript', '前端框架', 'Node.js', '数据库', 'HTTP / API', '系统设计', 'Docker', 'Git', '测试'],
  python: ['Python', '数据结构与算法', '面向对象', '标准库', '并发编程', '数据库', 'Web 框架', '测试'],
  java: ['Java', '面向对象', '集合与并发', 'JVM', 'Spring Boot', '数据库', '分布式', '设计模式', '测试'],
  'data-analyst': ['SQL', 'Excel', 'Python', '数据分析', '统计基础', '数据可视化', 'Tableau / Power BI', '业务分析', '数据清洗'],
  'data-engineer': ['SQL', 'Python', '大数据', 'Hadoop', 'Spark', '数据仓库', '分布式计算', 'Linux', '数据建模', '数据质量'],
  'ai-engineer': ['Python', '数学基础', '机器学习', '深度学习', '大模型', 'NLP', '数据结构与算法', '模型评估', '数据处理', '项目实战'],
  'machine-learning': ['Python', '数学基础', '机器学习', '深度学习', '特征工程', '模型评估', '数据结构与算法', '项目实战'],
  qa: ['软件测试', '测试用例设计', '自动化测试', '接口测试', 'Python', 'Selenium / Pytest', '性能测试', '测试与调试'],
  devops: ['Linux', '计算机网络', 'Shell', 'Docker', 'Kubernetes', '云计算', 'CI/CD', '监控与排障'],
  'product-manager': ['需求分析', '产品设计', '原型设计', '数据分析', '项目管理', '用户研究', '沟通能力'],
  'ux-design': ['视觉设计', '交互设计', '设计规范', '原型设计', '用户研究', 'Figma / Sketch', '作品集'],
  'forward-deployed-engineer': ['客户需求分析', '解决方案设计', 'Python', 'SQL', 'API / 系统集成', '云原生部署', '沟通表达', '项目管理', '数据分析'],
};

const ROADMAP_ID_BY_SKILL = {
  react: ['react'], 'react / vue': ['react', 'vue'], vue: ['vue'], angular: ['angular'],
  javascript: ['javascript'], typescript: ['typescript'], 'node.js': ['nodejs'], nodejs: ['nodejs'],
  python: ['python'], java: ['java'], 'spring boot': ['spring-boot'], sql: ['sql'], mysql: ['sql'],
  mongodb: ['mongodb'], redis: ['redis'], docker: ['docker'], kubernetes: ['kubernetes'],
  linux: ['linux'], git: ['git-github'], '数据结构与算法': ['datastructures-and-algorithms'],
  '算法': ['datastructures-and-algorithms'], '系统设计': ['system-design'],
  '软件测试': ['qa'], '自动化测试': ['qa'], '测试与调试': ['qa'],
  '数据分析': ['data-analyst'], '机器学习': ['machine-learning'], '深度学习': ['ai-engineer'],
  '大模型': ['ai-engineer'], 'llm': ['ai-engineer'], 'nlp': ['machine-learning'],
};

function githubHeaders(accept = 'application/vnd.github+json') {
  const headers = {
    'User-Agent': 'dsh-job-insight-academy',
    'Accept': accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = str(process.env.GITHUB_TOKEN || process.env.GH_TOKEN);
  if (token) headers.Authorization = 'Bearer ' + token;
  return headers;
}

async function githubFetchJson(url, timeoutMs = 15000) {
  try {
    const res = await fetchWithTimeout(url, { headers: githubHeaders() }, timeoutMs);
    if (!res.ok) return { ok: false, status: res.status, data: null };
    return { ok: true, status: res.status, data: await res.json() };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: errMsg(e) };
  }
}

async function githubFetchText(url, timeoutMs = 15000) {
  try {
    const res = await fetchWithTimeout(url, { headers: githubHeaders('application/vnd.github.raw+json') }, timeoutMs);
    if (!res.ok) return '';
    const text = await res.text();
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

function inferEnglishRole(role) {
  const title = String((role && role.title) || role || '').toLowerCase();
  const skills = Array.isArray(role && role.skills) ? role.skills.join(' ').toLowerCase() : '';
  const all = title + ' ' + skills;
  if (/前端|web前端|h5/.test(title) || /\bhtml\b|\bcss\b|\breact\b|\bvue\b|typescript/.test(all)) return 'frontend';
  if (/全栈|full[\s-]*stack/.test(title)) return 'full stack';
  if (/后端|服务端|back[\s-]*end|java|golang|go开发|php|python开发|\bnode\b/.test(all)) return 'backend';
  if (/(软件测试|测试工程师|测试开发|自动化测试|接口测试|\bqa\b)/.test(title)) return 'software testing';
  if (/运维|devops|sre|云计算|网络工程/.test(title)) return 'devops';
  if (/数据分析|数据运营|商业分析|\bbi\b/.test(title)) return 'data analyst';
  if (/大数据|数据开发|数据工程|数据仓库|\betl\b/.test(title)) return 'data engineering';
  if (/算法|机器学习|深度学习|大模型|\bllm\b|人工智能|\bnlp\b|自然语言|计算机视觉|机器视觉|推荐系统|数据挖掘|\baigc\b/.test(all)) return 'machine learning';
  if (/^fde$|forward[\s-]*deployed|交付工程师|解决方案工程师/.test(title)) return 'forward deployed engineer';
  if (/产品/.test(title)) return 'product manager';
  if (/法务|律师|法律|合规|知识产权/.test(title)) return 'law legal';
  if (/护理|护士/.test(title)) return 'nursing';
  if (/药学|药剂|制药/.test(title)) return 'pharmacy pharmaceutical';
  if (/医学|临床|医生|健康管理|公共卫生/.test(title)) return 'medical clinical';
  if (/教师|老师|教育|教学|教务/.test(title)) return 'education teaching';
  if (/机械|制造|质量工程|工业工程|车辆工程/.test(title)) return 'mechanical engineering manufacturing';
  if (/土木|建筑|造价|施工|工程管理|路桥|给排水/.test(title)) return 'civil engineering construction';
  if (/化学|化工|材料|高分子|冶金/.test(title)) return 'chemical engineering materials';
  if (/生物|食品|环境|生态|农学|园艺/.test(title)) return 'biotechnology food environment';
  if (/物流|供应链|采购|仓储|交通运输/.test(title)) return 'logistics supply chain';
  if (/旅游|酒店|会展/.test(title)) return 'tourism hospitality';
  if (/心理|人力资源|招聘|人事|\bhr\b/.test(title)) return 'human resources psychology';
  if (/行政|文秘|办公室/.test(title)) return 'administration office management';
  if (/翻译|英语|日语|法语|德语|西班牙语|俄语|外贸|国际贸易|跨境电商/.test(title)) return 'translation international trade';
  if (/新闻|传播|编辑|记者|文案|新媒体|内容|汉语言|文学|广告/.test(title)) return 'content writing journalism';
  if (/音乐|美术|舞蹈|体育|表演|播音|戏剧|动画|艺术/.test(title)) return 'arts sports';
  if (/研究|科研|学术|历史|哲学|社会学|政治学/.test(title)) return 'research academic';
  if (/管理培训生|管培生|工商管理|市场营销/.test(title)) return 'business management';
  if (/设计|\bui\b|\bux\b|视觉|交互/.test(title)) return 'ui ux design';
  if (/安卓|android/.test(title)) return 'android';
  if (/\bios\b/.test(all)) return 'ios';
  if (/嵌入式|硬件|电子|单片机|芯片|驱动/.test(title)) return 'embedded systems';
  if (/网络安全|信息安全|渗透/.test(title)) return 'cybersecurity';
  if (/\bjava\b/.test(all)) return 'java';
  if (/\bpython\b/.test(all)) return 'python';
  if (/golang|\bgo\b/.test(all)) return 'golang';
  return 'software development';
}

function inferRoadmapIds(role) {
  const title = String((role && role.title) || role || '').toLowerCase();
  const ids = [];
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id); };
  let base = '';
  if (/前端|web前端|h5|小程序开发/.test(title)) base = 'frontend';
  else if (/全栈|full[\s-]*stack/.test(title)) base = 'full-stack';
  else if (/^fde$|forward[\s-]*deployed|交付工程师|解决方案工程师/.test(title)) base = 'forward-deployed-engineer';
  else if (/后端|服务端|back[\s-]*end/.test(title)) base = 'backend';
  else if (/大数据|数据开发|数据工程|数据仓库|\betl\b/.test(title)) base = 'data-engineer';
  else if (/数据分析|商业分析|\bbi\b/.test(title)) base = 'data-analyst';
  else if (/算法|机器学习|深度学习|大模型|\bllm\b|人工智能|\baigc\b/.test(title)) base = 'ai-engineer';
  else if (/软件测试|测试工程师|测试开发|自动化测试|\bqa\b/.test(title)) base = 'qa';
  else if (/运维|devops|sre|云计算/.test(title)) base = 'devops';
  else if (/产品/.test(title)) base = 'product-manager';
  else if (/ui设计师|ux|交互设计|视觉设计|视觉传达|平面设计|工业设计|产品设计|服装设计|艺术设计|设计学|设计师/.test(title)) base = 'ux-design';
  else if (/安卓|android/.test(title)) base = 'android';
  else if (/\bios\b/.test(title)) base = 'ios';
  else if (/嵌入式|硬件|电子|单片机|芯片|驱动/.test(title)) base = 'cpp';
  else if (/网络安全|信息安全|渗透/.test(title)) base = 'cyber-security';
  else if (/\bjava\b/.test(title)) base = 'java';
  else if (/\bpython\b/.test(title)) base = 'python';
  else if (/\bgo\b|golang/.test(title)) base = 'golang';
  else if (/软件|程序员|架构师|系统架构|软件架构|开发工程师|软件工程师/.test(title)) base = 'software-design-architecture';
  if (base) add(base);
  const skills = Array.isArray(role && role.skills) ? role.skills : [];
  const skillSet = new Set(skills.map((s) => String(s || '').toLowerCase()));
  // 先按岗位方向选强相关的 Roadmap，避免被简历里的其它语言（如前端简历中的 Python/Java）带偏
  const preferred = {
    frontend: [['javascript', 'javascript'], ['typescript', 'typescript'], ['react', 'react'], ['vue', 'vue'], ['angular', 'angular'], ['nextjs', 'nextjs']],
    'full-stack': [['javascript', 'javascript'], ['nodejs', 'node.js'], ['react', 'react'], ['sql', 'sql'], ['docker', 'docker']],
    backend: [['sql', 'sql'], ['nodejs', 'node.js'], ['docker', 'docker'], ['redis', 'redis'], ['mongodb', 'mongodb'], ['system-design', '系统设计']],
    'data-engineer': [['sql', 'sql'], ['python', 'python'], ['docker', 'docker'], ['mongodb', 'mongodb']],
    'data-analyst': [['sql', 'sql'], ['python-data-analysis', 'python'], ['python', 'python']],
    'ai-engineer': [['python', 'python'], ['machine-learning', '机器学习'], ['prompt-engineering', '大模型']],
    'machine-learning': [['python', 'python'], ['machine-learning', '机器学习'], ['ai-engineer', '深度学习']],
    qa: [['qa', '软件测试'], ['javascript', 'javascript'], ['python', 'python']],
    devops: [['docker', 'docker'], ['kubernetes', 'kubernetes'], ['linux', 'linux']],
    'product-manager': [['product-manager', '需求分析'], ['sql', 'sql']],
    'ux-design': [['ux-design', '交互设计']],
  };
  for (const [rid, skill] of (preferred[base] || [])) {
    if (ids.length >= 3) break;
    if (skillSet.has(skill) || rid === base) add(rid);
  }
  if (ids.length < 3 && ROADMAP_CORE_SKILLS[base]) add(base);
  for (const s of skills) {
    if (ids.length >= 3) break;
    const mapped = ROADMAP_ID_BY_SKILL[String(s || '').toLowerCase()];
    if (Array.isArray(mapped)) for (const id of mapped) { if (ids.length < 3) add(id); }
  }
  return ids.slice(0, 3);
}

function roadmapSkillHints(ids) {
  const out = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    for (const s of (ROADMAP_CORE_SKILLS[id] || [])) if (!out.includes(s)) out.push(s);
  }
  return out;
}

function normalizeGithubRepo(item) {
  if (!item || typeof item !== 'object' || item.fork) return null;
  const fullName = clip(item.full_name, 120);
  if (!/^[^/\s]+\/[^/\s]+$/.test(fullName)) return null;
  return {
    full_name: fullName,
    html_url: clip(item.html_url || ('https://github.com/' + fullName), 500),
    description: clip(item.description, 300),
    stars: int(item.stargazers_count, 0, 0, 10000000),
    language: clip(item.language, 40),
    license: clip(item.license && (item.license.spdx_id || item.license.name), 40),
    topics: Array.isArray(item.topics) ? item.topics.slice(0, 8).map((t) => clip(t, 40)) : [],
    default_branch: clip(item.default_branch, 60) || 'main',
  };
}

async function githubSearchRepos(query, perPage = 6) {
  const key = query + '|' + perPage;
  const now = Date.now();
  const cached = githubRepoCache.get(key);
  if (cached && now - cached.at < 10 * 60 * 1000) return cached.items;
  const url = `${GITHUB_API}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${perPage}`;
  const r = await githubFetchJson(url, 18000);
  if (!r.ok || !r.data || !Array.isArray(r.data.items)) return [];
  const items = r.data.items.map(normalizeGithubRepo).filter(Boolean);
  if (githubRepoCache.size > 80) githubRepoCache.clear();
  githubRepoCache.set(key, { at: now, items });
  return items;
}

async function fetchDeveloperRoadmap(role, log) {
  const say = typeof log === 'function' ? log : () => {};
  const roadmapIds = inferRoadmapIds(role);
  if (!roadmapIds.length) return { sources: [], roadmapIds: [], fallback: false };
  const out = [];
  let usedFallback = false;
  const fallback = (id) => {
    const hints = ROADMAP_CORE_SKILLS[id] || defaultSkillsForRole(role && role.title).slice(0, 10);
    return {
      title: `${GITHUB_ROADMAP_REPO} · ${id} 路线图（核心主题）`,
      url: `https://github.com/${GITHUB_ROADMAP_REPO}/tree/master/roadmaps/${id}`,
      kind: 'github-roadmap', repo: GITHUB_ROADMAP_REPO, stars: 0,
      snippet: 'developer-roadmap 开发者学习路线图核心主题',
      excerpt: clip('核心主题：' + hints.join('、'), 1800),
    };
  };
  const meta = await githubFetchJson(`${GITHUB_API}/repos/${GITHUB_ROADMAP_REPO}`, 15000);
  if (!meta.ok || !meta.data) {
    await say('GitHub API 暂不可用或已限流，Roadmap 使用内置核心主题');
    return { sources: roadmapIds.map(fallback), roadmapIds, fallback: true };
  }
  const repo = meta.data.full_name || GITHUB_ROADMAP_REPO;
  const stars = int(meta.data.stargazers_count, 0, 0, 10000000);
  const branch = str(meta.data.default_branch) || 'master';
  const repoUrl = str(meta.data.html_url) || ('https://github.com/' + repo);
  const treeRes = await githubFetchJson(`${GITHUB_API}/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, 25000);
  const tree = (treeRes.ok && treeRes.data && Array.isArray(treeRes.data.tree)) ? treeRes.data.tree : [];
  for (const id of roadmapIds) {
    const prefix = `roadmaps/${id}/content/`;
    const topics = [];
    for (const row of tree) {
      if (!row || row.type !== 'blob' || !String(row.path || '').startsWith(prefix) || !/\.md$/i.test(row.path)) continue;
      const base = String(row.path).slice(prefix.length).replace(/\.md$/i, '');
      const topic = base.split('@')[0].replace(/-/g, ' ').trim();
      if (topic && !topics.includes(topic)) topics.push(topic);
    }
    if (!topics.length) {
      out.push(fallback(id));
      usedFallback = true;
      continue;
    }
    const topicText = topics.slice(0, 90).join('、');
    out.push({
      title: `${repo} · ${id} 路线图${topics.length ? `（${topics.length} 个主题）` : ''}`,
      url: `${repoUrl}/tree/${branch}/roadmaps/${id}`,
      kind: 'github-roadmap',
      repo,
      stars,
      language: clip(meta.data.language, 40),
      license: clip(meta.data.license && (meta.data.license.spdx_id || meta.data.license.name), 40),
      snippet: clip(meta.data.description || '开发者学习路线图', 300),
      excerpt: clip((topics.length ? `路线图主题（${topics.length} 个）：${topicText}` : (meta.data.description || '开发者学习路线图')), 1800),
      topics: topics.slice(0, 120),
    });
  }
  await say(`GitHub Roadmap：已读取 ${roadmapIds.join(' / ')} 的能力主题（${out.map((s) => s.title).join('；')}）`);
  return { sources: out, roadmapIds, fallback: usedFallback };
}

async function fetchRepoFileText(fullName, branch, filePath, timeoutMs = 16000) {
  if (!fullName || !filePath) return '';
  const safeBranch = encodeURIComponent(branch || 'main');
  const segments = String(filePath).split('/').map(encodeURIComponent).join('/');
  const quickUrls = [
    `https://cdn.jsdelivr.net/gh/${fullName}@${safeBranch}/${segments}`,
    `https://raw.githubusercontent.com/${fullName}/${safeBranch}/${segments}`,
  ];
  const perTry = Math.min(timeoutMs, 6000);
  for (const url of quickUrls) {
    try {
      const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, perTry);
      if (!res.ok) continue;
      const text = await res.text();
      if (typeof text === 'string' && text.trim().length > 0) return text;
    } catch { /* 尝试下一个镜像/来源 */ }
  }
  // 最后兜底：GitHub Contents API（受 core 配额限制）
  return githubFetchText(`${GITHUB_API}/repos/${fullName.split('/').map(encodeURIComponent).join('/')}/contents/${segments}?ref=${safeBranch}`, Math.min(timeoutMs, 9000));
}

async function fetchRepoReadme(repo, timeoutMs = 16000) {
  if (!repo || !repo.full_name) return '';
  const branches = [...new Set([repo.default_branch || 'main', 'main', 'master'].filter(Boolean))];
  const perTry = Math.min(timeoutMs, 5000);
  for (const branch of branches) {
    for (const name of ['README.md', 'readme.md']) {
      const url = `https://cdn.jsdelivr.net/gh/${repo.full_name}@${encodeURIComponent(branch)}/${name}`;
      try {
        const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, perTry);
        if (!res.ok) continue;
        const text = await res.text();
        if (typeof text === 'string' && text.trim().length > 100) return text.slice(0, 800000);
      } catch { /* 尝试下一个 */ }
    }
  }
  // 非标准 README 文件名
  const raw = await githubFetchText(`${GITHUB_API}/repos/${repo.full_name.split('/').map(encodeURIComponent).join('/')}/readme`, Math.min(timeoutMs, 10000));
  return raw.slice(0, 800000);
}

function markdownToReadable(md) {
  const codes = [];
  const protect = (code) => { codes.push(code); return `\u0000CODE${codes.length - 1}\u0000`; };
  let text = String(md || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (m, code) => ' ' + protect(code) + ' ')
    .replace(/`([^`\n]+)`/g, (m, code) => ' ' + protect(code) + ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[`*#>]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.replace(/\u0000CODE(\d+)\u0000/g, (m, idx) => codes[Number(idx)] || '');
}

function deriveQuestionKeywords(answer) {
  const text = String(answer || '');
  const code = [];
  for (const m of text.matchAll(/`([^`\n]{2,30})`/g)) code.push(m[1].trim());
  const ascii = text.match(/\b[A-Za-z][A-Za-z0-9.+#_-]{2,22}\b/g) || [];
  const stop = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'has', 'have', 'not', 'but', 'can', 'will', 'you', 'your', 'use', 'using', 'used', 'when', 'what', 'which', 'how', 'why', 'function', 'value', 'object', 'example', 'code', 'will', 'they', 'them', 'into', 'than', 'then', 'also', 'because', 'about', 'more', 'most', 'some', 'such', 'only', 'does', 'each', 'other', 'there', 'their', 'would', 'should', 'could', 'all', 'any', 'describe', 'difference', 'differences', 'between', 'explain', 'compare', 'these', 'those', 'ways', 'way', 'works', 'work', 'attaches', 'one', 'combined', 'ordinary', 'depends', 'call', 'calls', 'created', 'javascript', 'event', 'events']);
  const out = [];
  for (const raw of code) {
    const t = raw.trim();
    if (!t || t.length < 2) continue;
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= 5) break;
  }
  for (const raw of ascii) {
    if (out.length >= 5) break;
    const t = raw.trim();
    if (!t || t.length < 2 || stop.has(t.toLowerCase())) continue;
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
  }
  return out.length >= 2 ? out.slice(0, 4) : [];
}

function extractQAsFromMarkdown(md, max = 6) {
  const text = String(md || '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const sections = [];
  let current = null;
  const headingRe = /^\s{0,8}(?:(\d+)[.)]\s+)?(#{2,4})\s+(.+?)\s*$/;
  const generic = /^(table of contents|contents|license|licence|contributing|contributors|about|installation|usage|目录|目录结构|参考|参考资料|声明|致谢|前言|作者)$/i;
  const questionCue = /[?？]\s*$|^(?:what|why|how|when|which|who|whom|whose|can|does|do|is|are|should|would|could|has|have|explain|describe|compare|difference|differences|discuss|tell|list|define|what's|什么是|为什么|如何|怎么|怎样|哪些|是否|区别|差异|解释|简述|介绍一下|谈谈|说说|有哪些|能否|可以|请问)/i;
  for (let i = 0; i < lines.length; i += 1) {
    const m = headingRe.exec(lines[i]);
    if (m) {
      if (current) sections.push(current);
      current = null;
      const rawTitle = m[3];
      const title = markdownToReadable(rawTitle).replace(/^\d+[.)、]\s*/, '').trim();
      if (title && title.length >= 6 && title.length <= 260 && !generic.test(title) && questionCue.test(title)) {
        current = { title, rawTitle, bodyLines: [] };
      }
      continue;
    }
    if (current) current.bodyLines.push(lines[i]);
  }
  if (current) sections.push(current);
  const out = [];
  const seen = new Set();
  for (const sec of sections) {
    const answer = markdownToReadable(sec.bodyLines.join('\n'))
      .replace(/(?:^|\n)\s*⬆\s*Back to Top\s*(?=\n|$)/g, '\n').trim().slice(0, 2400).trim();
    const stem = clip(sec.title, 500);
    if (!stem || answer.length < 40) continue;
    const key = stem.toLowerCase().replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ stem, answer, keywords: deriveQuestionKeywords(String(sec.rawTitle || '') + '\n' + answer) });
    if (out.length >= max) break;
  }
  return out;
}

function extractArticleQA(md, filePath = '') {
  const text = String(md || '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let rawTitle = '';
  let titleIdx = -1;
  for (let i = 0; i < Math.min(lines.length, 40); i += 1) {
    const m = /^#\s+(.+?)\s*$/.exec(lines[i]);
    if (m) { rawTitle = m[1]; titleIdx = i; break; }
  }
  if (!rawTitle) {
    rawTitle = String(filePath || '').split('/').pop().replace(/\.md$/i, '').replace(/_/g, ' ');
  }
  const title = markdownToReadable(rawTitle)
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/^面试官\s*[:：]\s*/, '')
    .replace(/^面试题\s*[:：]\s*/, '')
    .trim();
  const body = titleIdx >= 0 ? lines.slice(titleIdx + 1).join('\n') : text;
  const answer = markdownToReadable(body).slice(0, 4000).trim();
  if (!title || title.length < 4 || title.length > 300 || answer.length < 80) return null;
  if (/^(目录|前言|序言|参考|参考资料|声明|致谢|关于|更新日志|版本|如何学习|转载声明|联系作者)$/.test(title)) return null;
  return {
    stem: clip(title, 500),
    answer,
    keywords: deriveQuestionKeywords(rawTitle + '\n' + answer),
  };
}

function extractLydiaChoiceQuestions(md, max = 50) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    // 题目标题形如 "###### 1. What's the output?"；答案解析里的 "#### Answer: D" 不能当作新题起点
    if (/^#{4,6}\s*Answer\s*[:：]/i.test(lines[i])) continue;
    if (/^#{4,6}\s+(?:\d+[.)]\s*)?/.test(lines[i])) starts.push(i);
  }
  const out = [];
  for (let s = 0; s < starts.length && out.length < max; s += 1) {
    const start = starts[s];
    const end = s + 1 < starts.length ? starts[s + 1] : lines.length;
    const block = lines.slice(start + 1, end);
    const rawTitle = lines[start].replace(/^#{4,6}\s+/, '').replace(/^\d+[.)]\s*/, '').trim();
    if (!rawTitle) continue;
    const options = [];
    let detailsStart = -1;
    let firstOptIdx = -1;
    for (let i = 0; i < block.length; i += 1) {
      const line = block[i];
      if (/^<details/i.test(line) || /^#{2,6}\s*Answer\s*:|^Answer\s*[:：]/i.test(line.trim())) {
        detailsStart = i;
        break;
      }
      const om = /^\s*[-*]\s*([A-Z])[:：]\s*(.+?)\s*$/.exec(line);
      if (om) {
        if (firstOptIdx < 0) firstOptIdx = i;
        options.push({ key: om[1].toUpperCase(), text: markdownToReadable(om[2]) });
      }
    }
    const stemEnd = firstOptIdx >= 0 ? firstOptIdx : (detailsStart >= 0 ? detailsStart : block.length);
    const stem = markdownToReadable([rawTitle, ...block.slice(0, stemEnd)].join('\n')).slice(0, 3000).trim();
    if (!stem || options.length < 2) continue;
    let answerKey = '';
    let ansIdx = -1;
    for (let i = (firstOptIdx >= 0 ? firstOptIdx : 0); i < block.length; i += 1) {
      const m = /^#{2,6}\s*Answer\s*[:：]\s*([A-Z])/i.exec(block[i].trim()) || /^Answer\s*[:：]\s*([A-Z])/i.exec(block[i].trim());
      if (m) { answerKey = m[1].toUpperCase(); ansIdx = i; break; }
    }
    if (!answerKey || !options.some((o) => o.key === answerKey)) continue;
    const expLines = [];
    if (ansIdx >= 0) {
      for (let i = ansIdx + 1; i < block.length; i += 1) {
        if (/^<\/?details|^<\/?p>|^---\s*$/i.test(block[i].trim())) break;
        expLines.push(block[i]);
      }
    }
    const explanation = markdownToReadable(expLines.join('\n')).slice(0, 2000).trim();
    out.push({
      kind: 'single', stem, options: options.slice(0, 6), answer: answerKey, explanation,
      keywords: deriveQuestionKeywords(rawTitle + '\n' + explanation), skillTags: ['JavaScript'],
    });
  }
  return out;
}

async function fetchLicensedQuestionBanks(role, log) {
  const say = typeof log === 'function' ? log : () => {};
  const roleText = `${(role && role.title) || ''} ${(role && Array.isArray(role.skills) ? role.skills.join(' ') : '')}`.toLowerCase();
  if (!/前端|javascript|typescript|react|vue|node|web|小程序|html|css|全栈|浏览器|工程化/.test(roleText)) {
    return { articleQAs: [], sources: [] };
  }
  const targets = [
    { repo: 'lydiahallie/javascript-questions', type: 'lydia', label: 'JavaScript 选择题', tags: ['JavaScript'] },
    { repo: 'sudheerj/reactjs-interview-questions', type: 'qa', label: 'React 面试问答', tags: ['React'] },
  ];
  const articleQAs = [];
  const sources = [];
  for (const target of targets) {
    const meta = await githubFetchJson(`${GITHUB_API}/repos/${target.repo}`, 12000);
    if (!meta.ok || !meta.data) {
      await say(`开源题库 ${target.repo} 暂不可用，已跳过`);
      continue;
    }
    const lic = meta.data.license && (meta.data.license.spdx_id || meta.data.license.name);
    if (!isAllowedContentLicense(lic)) {
      await say(`开源题库 ${target.repo} 的许可证为 ${lic || '未知'}，不在允许导入的宽松许可列表内，已跳过`);
      continue;
    }
    const branch = meta.data.default_branch || 'main';
    const stars = int(meta.data.stargazers_count, 0, 0, 10000000);
    const repoUrl = meta.data.html_url || `https://github.com/${target.repo}`;
    const repoObj = {
      full_name: target.repo, html_url: repoUrl, stars, license: clip(lic, 40),
      default_branch: branch, description: meta.data.description || target.label,
    };
    const md = await fetchRepoReadme(repoObj, 20000);
    if (!md) {
      await say(`开源题库 ${target.repo} README 获取失败，已跳过`);
      continue;
    }
    const qas = target.type === 'lydia'
      ? extractLydiaChoiceQuestions(md, 60)
      : extractQAsFromMarkdown(md, 60).map((qa) => ({ ...qa, kind: 'short' }));
    if (!qas.length) {
      await say(`开源题库 ${target.repo} 未解析出可用题目，已跳过`);
      continue;
    }
    articleQAs.push({ repo: repoObj, qas });
    sources.push({
      title: `${target.repo} · ${target.label}（${qas.length} 题，${clip(lic, 40)}）`,
      url: repoUrl, kind: 'github-questions', repo: target.repo, stars, license: clip(lic, 40),
      snippet: target.label,
      excerpt: `${clip(lic, 40)} 许可开源题库：${target.label}，本次读取 ${qas.length} 题。`,
    });
    await say(`合规开源题库：已从 ${target.repo} 读取 ${qas.length} 题（${target.label}，许可证 ${clip(lic, 40)}）`);
  }
  return { articleQAs, sources };
}

const ALLOWED_CONTENT_LICENSES = ['mit', 'mit license', 'apache-2.0', 'apache license 2.0', 'bsd-2-clause', 'bsd-3-clause', 'isc', 'cc-by-4.0', 'cc-by-3.0', 'cc0-1.0', 'unlicense', 'mpl-2.0'];

function isAllowedContentLicense(license) {
  const s = String(license || '').trim().toLowerCase();
  return !!s && ALLOWED_CONTENT_LICENSES.some((allowed) => s === allowed || s.startsWith(allowed + ' '));
}

function repoMatchesRole(repo, enRole, mode, extraRoleText = '') {
  // 只从有明确宽松许可证的开源仓库导入/引用内容，许可证未知（null/NOASSERTION/AGPL 等）一律跳过
  if (!isAllowedContentLicense(repo && repo.license)) return false;
  const text = [repo.full_name, repo.description, ...(repo.topics || [])].join(' ').toLowerCase();
  const roleWords = enRole.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const roleHit = roleWords.some((w) => text.includes(w)) || (extraRoleText && text.includes(String(extraRoleText).toLowerCase()));
  if (roleWords.length && !roleHit) return false;
  const kindRe = mode === 'question'
    ? /(interview|question|questions|quiz|面试|面经|题库|八股|leetcode|exam)/i
    : mode === 'course'
      ? /(course|tutorial|curriculum|bootcamp|learning|study|awesome|free|guide|学习|课程|教程|路线)/i
      : /(roadmap|learning|study|guide|路线|学习)/i;
  if (!kindRe.test(text)) return false;
  if (mode === 'course' && /(planner|starter|template|boilerplate|clone|portfolio|dashboard)/i.test(repo.description || '')) return false;
  return (repo.stars || 0) >= 100;
}

async function researchGitHub(role, log) {
  const say = typeof log === 'function' ? log : () => {};
  const enRole = inferEnglishRole(role);
  const shortRole = canonicalRoleTitle(role && role.title)
    .replace(/^(高级|资深|初级|中级)/, '')
    .replace(/开发(?=(工程师|developer|engineer)$)/i, '')
    .replace(/(工程师|developer|engineer)$/i, '')
    .trim() || canonicalRoleTitle(role && role.title) || enRole;
  const roadmapRes = await fetchDeveloperRoadmap(role, say);
  const [qRaw, qZh, cRaw, rRaw] = await Promise.all([
    githubSearchRepos(`${enRole} interview questions in:name,description`, 6).catch(() => []),
    githubSearchRepos(`${shortRole} 面试题 in:name,description`, 6).catch(() => []),
    githubSearchRepos(`${enRole} course in:name,description`, 6).catch(() => []),
    githubSearchRepos(`${enRole} roadmap in:name,description`, 6).catch(() => []),
  ]);
  const seenQ = new Set();
  const pickQ = (list, max) => list.filter((r) => {
    if (!r || seenQ.has(r.full_name)) return false;
    seenQ.add(r.full_name);
    return repoMatchesRole(r, enRole, 'question', shortRole);
  }).sort((a, b) => (b.stars || 0) - (a.stars || 0)).slice(0, max);
  // 英文高星题库通常把问答直接写在 README；中文高星题库作为来源补充（部分 README 只有目录）
  const questionRepos = [...pickQ(qRaw, 2), ...pickQ(qZh, 2)].slice(0, 4);
  const courseRepos = cRaw.filter((r) => repoMatchesRole(r, enRole, 'course', shortRole) && !questionRepos.some((q) => q.full_name === r.full_name)).slice(0, 3);
  const roadmapRepos = rRaw.filter((r) => repoMatchesRole(r, enRole, 'roadmap', shortRole) && !questionRepos.some((q) => q.full_name === r.full_name) && !courseRepos.some((c) => c.full_name === r.full_name)).slice(0, 2);
  await say(`GitHub 检索（${enRole}）：题库 ${questionRepos.length} 个、课程 ${courseRepos.length} 个、路线图 ${roadmapRepos.length} 个候选`);
  const sources = [...roadmapRes.sources];
  const readmeCache = new Map();
  const readmeFor = async (repo) => {
    if (readmeCache.has(repo.full_name)) return readmeCache.get(repo.full_name);
    const text = await fetchRepoReadme(repo, 16000).catch(() => '');
    readmeCache.set(repo.full_name, text);
    return text;
  };
  const licensedPromise = fetchLicensedQuestionBanks(role, say).catch((e) => {
    say('抓取合规开源题库失败：' + clip(errMsg(e), 200));
    return { articleQAs: [], sources: [] };
  });
  // 并行获取各仓库 README 与合规开源题库，避免串行网络等待拖慢任务
  await Promise.all([licensedPromise, ...[...roadmapRepos, ...courseRepos, ...questionRepos].map((repo) => readmeFor(repo))]);
  // 作为补充的高星 roadmap / 学习路线仓库
  for (const repo of roadmapRepos) {
    const md = await readmeFor(repo);
    const excerpt = markdownToReadable(md).slice(0, 1100);
    sources.push({
      title: `${repo.full_name} · 学习路线`,
      url: repo.html_url, kind: 'github-roadmap', repo: repo.full_name, stars: repo.stars,
      language: repo.language, license: repo.license, snippet: repo.description || '',
      excerpt: excerpt || repo.description || '开源学习路线项目',
    });
  }
  // 高星开源课程
  for (const repo of courseRepos) {
    const md = await readmeFor(repo);
    sources.push({
      title: `${repo.full_name} · 开源课程${repo.stars ? `（★${repo.stars}）` : ''}`,
      url: repo.html_url, kind: 'github-course', repo: repo.full_name, stars: repo.stars,
      language: repo.language, license: repo.license, snippet: repo.description || '',
      excerpt: markdownToReadable(md).slice(0, 1400) || repo.description || '开源课程项目',
    });
  }
  // 开源题库（同时保留 README 供导入题目，避免二次请求）
  const questionSources = [];
  const questionDocs = [];
  for (const repo of questionRepos) {
    const md = await readmeFor(repo);
    questionSources.push({
      title: `${repo.full_name} · 开源题库${repo.stars ? `（★${repo.stars}）` : ''}`,
      url: repo.html_url, kind: 'github-questions', repo: repo.full_name, stars: repo.stars,
      language: repo.language, license: repo.license, snippet: repo.description || '',
      excerpt: markdownToReadable(md).slice(0, 1000) || repo.description || '开源面试题库',
    });
    questionDocs.push({ repo, readme: md });
  }
  sources.push(...questionSources);
  const licensed = await licensedPromise;
  const articleQAs = licensed && Array.isArray(licensed.articleQAs) ? licensed.articleQAs : [];
  if (licensed && Array.isArray(licensed.sources)) sources.push(...licensed.sources);
  return { sources, roadmapIds: roadmapRes.roadmapIds, roadmapFallback: !!roadmapRes.fallback, questionRepos, courseRepos, roadmapRepos, questionDocs, articleQAs };
}

async function researchRole(role, log) {
  const title = str(role && role.title) || '目标岗位';
  const queries = [
    `${title} 面试题 笔试 基础知识`,
    `${title} 常见面试题 答案`,
    `${title} 学习路线`,
  ];
  const say = typeof log === 'function' ? log : () => {};
  say('联网检索：' + queries.join(' ｜ '));
  const settled = await Promise.all(queries.map((q) => runWebSearch(q, 25000).catch(() => [])));
  const seen = new Set();
  const all = [];
  for (const list of settled) {
    for (const r of list) {
      if (!r || !r.url || seen.has(r.url)) continue;
      seen.add(r.url);
      all.push(r);
      if (all.length >= 16) break;
    }
    if (all.length >= 16) break;
  }
  const chosen = all.slice(0, 6);
  if (!chosen.length) {
    // 网页搜索失败时仍继续 GitHub 检索
    let gh = { sources: [], roadmapIds: inferRoadmapIds(role), questionRepos: [], courseRepos: [], questionDocs: [], articleQAs: [] };
    try { gh = await researchGitHub(role, say); } catch (e) { say('GitHub 检索失败：' + clip(errMsg(e), 200)); }
    return gh;
  }
  const fetchTargets = chosen.slice(0, 4);
  const excerpts = await Promise.all(fetchTargets.map((r) => fetchPageExcerpt(r.url, 12000)));
  const webSources = chosen.map((r, i) => {
    const excerpt = (i < 4 && excerpts[i]) ? excerpts[i] : '';
    return {
      title: clip(r.title, 160),
      url: r.url,
      snippet: clip(r.snippet, 300),
      excerpt: clip(excerpt || r.snippet || '', 1800),
      kind: 'web',
    };
  });
  let gh = { sources: [], roadmapIds: inferRoadmapIds(role), questionRepos: [], courseRepos: [], questionDocs: [], articleQAs: [] };
  try { gh = await researchGitHub(role, say); } catch (e) { say('GitHub 检索失败：' + clip(errMsg(e), 200)); }
  const merged = [];
  const ghSources = Array.isArray(gh.sources) ? gh.sources : [];
  const maxLen = Math.max(ghSources.length, webSources.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (ghSources[i]) merged.push(ghSources[i]);
    if (webSources[i]) merged.push(webSources[i]);
  }
  return { ...gh, sources: merged.slice(0, 16) };
}

// 针对某个技能 / 题型的专项资料检索：公开网页 + 许可证白名单内的 GitHub 题库
async function researchFocus(role, focusSkill, focusKind, log) {
  const say = typeof log === 'function' ? log : () => {};
  const parts = [role && role.title, focusSkill, focusKind ? kindLabelZh(focusKind) : ''].filter(Boolean);
  const query = parts.join(' ') + ' 面试题 答案';
  const sources = [];
  const articleQAs = [];
  try {
    const list = await runWebSearch(query, 25000).catch(() => []);
    const chosen = (Array.isArray(list) ? list : []).filter((r) => r && r.url).slice(0, 4);
    if (chosen.length) {
      const excerpts = await Promise.all(chosen.slice(0, 2).map((r) => fetchPageExcerpt(r.url, 8000).catch(() => '')));
      chosen.forEach((r, i) => {
        sources.push({
          title: clip(r.title, 160), url: r.url, snippet: clip(r.snippet, 300),
          excerpt: clip((i < 2 && excerpts[i]) || r.snippet || '', 1500), kind: 'web',
        });
      });
    }
    await say(`专项资料检索：${query}（${sources.length} 条公开结果）`);
  } catch (e) {
    await say('专项公开资料检索失败：' + clip(errMsg(e), 160));
  }
  if (focusSkill) {
    try {
      const rawRepos = await githubSearchRepos(`${focusSkill} interview questions in:name,description`, 6).catch(() => []);
      const repos = (Array.isArray(rawRepos) ? rawRepos : [])
        .filter((r) => r && isAllowedContentLicense(r.license))
        .sort((a, b) => (b.stars || 0) - (a.stars || 0))
        .slice(0, 2);
      for (const repo of repos) {
        const md = await fetchRepoReadme(repo, 14000).catch(() => '');
        if (!md) continue;
        const qas = extractQAsFromMarkdown(md, 80).map((q) => ({ ...q, kind: 'short' }));
        if (qas.length) articleQAs.push({ repo, qas });
        sources.push({
          title: `${repo.full_name} · 专项开源题库${repo.stars ? `（★${repo.stars}）` : ''}`,
          url: repo.html_url, kind: 'github-questions', repo: repo.full_name, stars: repo.stars,
          language: repo.language, license: repo.license, snippet: repo.description || '',
          excerpt: markdownToReadable(md).slice(0, 1000) || repo.description || '开源面试题库',
        });
      }
      if (repos.length) await say(`专项合规开源检索：${repos.map((r) => r.full_name).join('、')}`);
    } catch (e) {
      await say('专项开源题库检索失败：' + clip(errMsg(e), 160));
    }
  }
  return { sources, articleQAs };
}

function sourcesBlock(sources, maxChars = 5000) {
  if (!Array.isArray(sources) || !sources.length) return '（本次未获取到可用联网资料，请基于你已有的准确知识编写，不要虚构引用或链接。）';
  let out = '';
  let used = 0;
  const list = sources.slice(0, 12);
  const perSource = Math.max(240, Math.floor(maxChars / Math.max(1, Math.min(list.length, 10))) - 160);
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i] || {};
    const kindText = s.kind === 'github-roadmap' ? 'GitHub Roadmap'
      : (s.kind === 'github-course' ? 'GitHub 高星开源课程'
        : (s.kind === 'github-questions' ? 'GitHub 开源题库'
          : (s.kind === 'github-repo' ? 'GitHub 开源项目' : '公开网页')));
    const starText = s.stars ? ` ★${Number(s.stars).toLocaleString('en-US')}` : '';
    const piece = `[资料${i + 1}·${kindText}] ${clip(s.title, 120)}${starText}${s.url ? '（' + clip(s.url, 300) + '）' : ''}\n${clip(s.excerpt || s.snippet || '', perSource)}\n`;
    if (out && used + piece.length > maxChars) break;
    out += piece;
    used += piece.length;
    if (used >= maxChars) break;
  }
  return out.trim() || '（本次未获取到可用联网资料，请基于你已有的准确知识编写。）';
}

// ============================================================================
// Prompt 构造
// ============================================================================
function buildOutlinePrompt(role, lessonCount, sources, resumeBrief, difficulty) {
  const requestedDifficulty = normalizeDifficulty(difficulty) || 'medium';
  const diffLabel = difficultyLabelText(requestedDifficulty);
  return [
    '你是「能力学院」的课程设计专家。请为下面的目标岗位设计一套系统、可落地的中文学习课程，只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    `目标岗位：${role.title || ''}`,
    `城市：${role.city || '不限'}；岗位层级：${role.level || '不限'}`,
    `核心技能：${(role.skills || []).join('、') || '（未提供，请根据岗位推断）'}`,
    `目标课程难度：${diffLabel}（${requestedDifficulty}）`,
    resumeBrief ? `学习者背景：${resumeBrief}` : '',
    '【联网资料（含公开网页、GitHub Roadmap、GitHub 高星开源课程/题库；仅作选题参考；如与准确知识冲突，以准确知识为准）】\n' + sourcesBlock(sources, 7000),
    '要求：',
    '1. 课程标题紧扣目标岗位；summary 用 2-3 句话说明学完能获得什么。',
    '2. 学习范围不能只依据简历或已有技能：优先参考资料中的 GitHub Roadmap 主题列表、GitHub 高星开源课程与公开学习路线，梳理该岗位完整的能力范围（基础知识、核心技能、工程实践、面试高频考点），再规划课程。',
    `3. 课程难度必须为「${diffLabel}」：初级侧重零基础概念、基础操作与入门练习；中级侧重知识应用、常见面试考点与综合练习；高级侧重底层原理、架构设计、复杂场景与进阶挑战。讲义深度、示例、题目难度和 points 要匹配所选等级。`,
    `4. 目标课时数为 ${lessonCount} 节，请由浅入深、覆盖上述完整能力范围与面试高频考点，每节课聚焦一个主题；如果岗位知识点不足以支撑 ${lessonCount} 节，不要硬凑或重复凑数，可以少规划几节，实际课时数会按你返回的 lessons 数量生成并向用户提示；如果资料给出了 Roadmap 主题，请尽量映射到各节课的学习目标中。`,
    '5. 每节课给出 title、summary（1-2 句话）、objectives（3-4 条可检验的学习目标）、keyPoints（3-5 个核心知识点）。',
    `6. 只输出 JSON：{"title":"课程标题","summary":"课程简介","difficulty":"${requestedDifficulty}","lessons":[{"title":"第1课标题","summary":"本课简介","objectives":["..."],"keyPoints":["..."]}]}`,
  ].filter(Boolean).join('\n');
}

function buildLessonPrompt(role, outline, plan, order, sources) {
  const courseDifficulty = normalizeDifficulty(outline && outline.difficulty) || 'medium';
  const codePolicy = lessonCodePolicy(role, outline, plan);
  const codeSpec = codePromptSpec(preferredCodeLanguage(role));
  return [
    '你是「能力学院」的资深讲师。请为下面这节课编写完整、准确、适合自学的中文讲义与练习题，只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    `目标岗位：${role.title || ''}；核心技能：${(role.skills || []).join('、') || '（未提供）'}`,
    `课程：《${outline.title}》——${outline.summary || ''}`,
    `课程难度：${difficultyLabelText(courseDifficulty)}（${courseDifficulty}）；讲义深度、示例和练习题难度必须与课程难度一致。`,
    `第 ${order} 课（共 ${outline.lessons.length} 课）：${plan.title}`,
    plan.summary ? `本课简介：${plan.summary}` : '',
    (plan.objectives && plan.objectives.length) ? `大纲学习目标：${plan.objectives.join('；')}` : '',
    (plan.keyPoints && plan.keyPoints.length) ? `大纲核心知识点：${plan.keyPoints.join('；')}` : '',
    '【联网资料（含公开网页、GitHub Roadmap、GitHub 高星开源课程/题库；仅作参考，如与准确知识冲突，以准确知识为准）】\n' + sourcesBlock(sources, 6000),
    '要求：',
    '1. sections：2-4 个章节，每节 {"heading":"小节标题","body":"小节正文"}。body 写充实的中文讲义（每节 300-700 字，可含编号、要点、简短示例或代码片段），讲清原理、步骤与常见误区，避免空话和重复。',
    '2. objectives：3-4 条学习目标；keyPoints：3-5 条核心要点；estimatedMinutes：建议学习时长（整数分钟，30-90）。',
    '3. inClassExercises：2-3 道课内练习；afterClassExercises：2-3 道课后练习。',
    codePolicy.allowCode
      ? '4. 题型混合：single（单选）、multiple（多选）、truefalse（判断）、fillblank（填空）、short（简答）；本课内容确实涉及编程或算法实践时，最多可包含 1 道 code（编程）题；若本课以概念讲解为主、不涉及编程实践，不要强行出 code。文商医法、教育、设计、运营、职能等非技术岗位不要出编程题。每题必须自带答案与解析：'
      : '4. 题型混合：single（单选）、multiple（多选）、truefalse（判断）、fillblank（填空）、short（简答）；本课以理论或基础概念为主，不涉及编程实践，不要出 code（编程）题，可用填空题、简答或案例分析替代。每题必须自带答案与解析：',
    '   - single：options 为 4 个 {"key":"A","text":"..."}，answer 为正确选项 key（如 "B"）。',
    '   - multiple：options 为 4 个，answer 为正确 key 数组（如 ["A","C"]），至少 2 个正确项。',
    '   - truefalse：answer 为 true 或 false。',
    '   - fillblank：stem 用 2 个以上下划线 "____" 标出空格（例如 "HTTP 默认端口是 ____。"）；answer 为字符串数组，每个元素对应一个空，可用 "|" 分隔多个可接受答案（如 ["80| eighty"]）；每题 1-2 个空，用于巩固基础术语、命令或关键结论。',
    '   - short：answer 为参考答案（referenceAnswer 同 answer），keywords 为 4-8 个参考关键词/得分点；简答题由模型按语义判分，不要求逐字一致，explanation 说明得分点。',
    codePolicy.allowCode
      ? `   - code：${codeSpec.languageRule}；tests 为 3-4 个 {"name":"用例1","input":"标准输入","expected":"标准输出"}，程序从 stdin 读取输入并向 stdout 输出结果，expected 为去掉首尾空白后的完整输出；${codeSpec.solutionRule}。`
      : '',
    '5. 每题字段：kind, stem, options, answer, explanation, keywords, referenceAnswer, language, starterCode, tests, codeSolution, difficulty（easy|medium|hard）, skillTags（从岗位技能中选 1-3 个）, points（整数，单选2/多选3/判断1/填空3/简答5/编程10）。',
    '6. 题目与讲解必须准确、自洽、可直接判分；选择题的正确选项不要集中在同一个字母上。题目 difficulty 要与课程难度匹配：初级以 easy 为主，中级以 medium 为主，高级可使用 medium/hard。参考 GitHub 资料时请改写为自己的表述，不要大段照抄受版权保护的原文。',
    '7. 只输出 JSON：{"sections":[{"heading":"...","body":"..."}],"objectives":["..."],"keyPoints":["..."],"estimatedMinutes":45,"inClassExercises":[{...}],"afterClassExercises":[{...}]}',
  ].filter(Boolean).join('\n');
}

function buildBankPrompt(role, sources, opts = {}) {
  const more = opts.more === true;
  const count = int(opts.count, 10, 4, 16);
  const focusSkill = clip(opts.focusSkill, 40);
  const focusKind = normalizeKind(opts.focusKind);
  const focusKindLabel = focusKind ? kindLabelZh(focusKind) : '';
  const existingStems = Array.isArray(opts.existingStems) ? opts.existingStems.slice(0, 60).filter(Boolean) : [];
  const codeSpec = codePromptSpec(preferredCodeLanguage(role));
  let baseRule;
  if (focusKind || focusSkill) {
    const targetParts = [];
    if (focusSkill) targetParts.push(`专项技能「${focusSkill}」`);
    if (focusKind) targetParts.push(`专项题型「${focusKindLabel}（kind:${focusKind}）」`);
    const kindRule = focusKind
      ? `所有题目 kind 必须为 ${focusKind}，不要输出其他题型；`
      : '题型继续混合：single 2-3 道、multiple 2 道、truefalse 1-2 道、fillblank 2-3 道、short 1-2 道；仅当岗位实际涉及编程时加入 code 1 道，非技术岗位不要强行出编程题；';
    const tagRule = focusSkill ? `每题 skillTags 必须包含「${focusSkill}」` : 'skillTags 从岗位技能中选择';
    baseRule = `1. 本次为专项补充：共 ${count} 道新题，必须围绕${targetParts.join('、')}，且不能与已有题目重复或只改几个字。${kindRule}知识点必须聚焦该专项，优先覆盖高频考点、易错点、同类变式和实际应用；${tagRule}。`;
  } else {
    baseRule = more
      ? `1. 共 ${count} 道新题，必须是已有题目之外的新增补充题；优先补充基础概念、易错点、同类变式或尚未覆盖的考点。选择题与填空题侧重基础巩固，简答/编程侧重综合理解。题型必须混合：single 2-3 道、multiple 2 道、truefalse 1-2 道、fillblank 2-3 道、short 1-2 道；仅当岗位实际涉及编程时加入 code 1 道，非技术岗位不要强行出编程题。`
      : '1. 共 14-16 道题，覆盖岗位核心技能、基础概念与面试高频考点，不能只围绕简历已有技能；请参考资料中的岗位学习路线（技术岗位参考 Roadmap）和开源题库/面经来选择考点。选择题与填空题应侧重基础巩固（概念、术语、命令、关键结论），简答/编程侧重综合理解。题型必须混合：single 3-4 道、multiple 2-3 道、truefalse 2 道、fillblank 3-4 道、short 2-3 道；仅当岗位实际涉及编程时加入 code 1-2 道，文商医法、教育、设计、运营、职能等非技术岗位不要强行出编程题。';
  }
  return [
    '你是「能力学院」的题库专家。请为下面的目标岗位出一套中文练习题，只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    `目标岗位：${role.title || ''}；城市：${role.city || '不限'}；核心技能：${(role.skills || []).join('、') || '（未提供）'}`,
    focusSkill ? `本次专项技能：${focusSkill}（所有题目必须围绕该技能，skillTags 必须包含该技能名称）` : '',
    focusKind ? `本次专项题型：${focusKindLabel}（kind 固定为 ${focusKind}，所有题目必须为该题型）` : '',
    '【联网资料（含公开网页、GitHub Roadmap、GitHub 高星开源课程/题库；仅作考点参考，如与准确知识冲突，以准确知识为准）】\n' + sourcesBlock(sources, 6500),
    more && existingStems.length ? '【已有题目（不要重复，也不要只改几个字）】\n' + existingStems.map((s, i) => `${i + 1}. ${clip(s, 140)}`).join('\n') : '',
    '要求：',
    baseRule,
    '2. 字段规范：',
    '   - single：options 为 4 个 {"key":"A","text":"..."}，answer 为正确选项 key，explanation 为解析。',
    '   - multiple：options 为 4 个，answer 为正确 key 数组（至少 2 个正确项），explanation 为解析。',
    '   - truefalse：answer 为 true 或 false，explanation 为解析。',
    '   - fillblank：stem 用 2 个以上下划线 "____" 标出空格（例如 "HTTP 默认端口是 ____。"）；answer 为字符串数组，每个元素对应一个空，可用 "|" 分隔多个可接受答案（如 ["80| eighty"]）；每题 1-2 个空，explanation 说明依据。',
    '   - short：answer 为参考答案（referenceAnswer 同 answer），keywords 为 4-8 个参考关键词/得分点；简答题由模型按语义判分，不要求逐字一致，explanation 说明得分点。',
    `   - code：${codeSpec.languageRule}；tests 为 3-4 个 {"name":"用例1","input":"标准输入","expected":"标准输出"}，程序从 stdin 读取输入并向 stdout 输出结果，expected 为去掉首尾空白后的完整输出；${codeSpec.solutionRule}；explanation 讲解思路。`,
    '3. 每题都必须有 kind、stem、answer、explanation、difficulty（easy|medium|hard）、skillTags（从岗位技能中选 1-3 个）、points（整数）。',
    '4. 题目必须准确、无歧义、可直接判分；选择题的正确选项不要集中在同一个字母上。参考开源题库时请改写表述，不要直接照抄。',
    '5. 只输出 JSON：{"questions":[{...}]}',
  ].join('\n');
}

function buildCodeQuestionPrompt(role, sources) {
  const codeSpec = codePromptSpec(preferredCodeLanguage(role));
  return [
    `你是「能力学院」的题库专家。请为目标岗位补充 2 道中文${codeSpec.label}编程题（面试/笔试风格），只输出 JSON，不要输出任何解释或 Markdown 代码块。`,
    `目标岗位：${role.title || ''}；核心技能：${(role.skills || []).join('、') || '（未提供）'}`,
    '【联网资料（仅作考点参考）】\n' + sourcesBlock(sources, 3000),
    '要求：',
    `1. ${codeSpec.languageRule}（不要用函数名判题）。`,
    '2. tests：3-4 个 {"name":"用例1","input":"标准输入","expected":"标准输出"}，expected 为去掉首尾空白后的完整输出；input 可以为空字符串。',
    `3. ${codeSpec.solutionRule}。`,
    '4. 每题必须包含 kind:"code"、stem、explanation（思路与复杂度）、difficulty（easy|medium|hard）、skillTags（从岗位技能中选 1-2 个）、points（整数）。',
    '5. 只输出 JSON：{"questions":[{...}]}',
  ].join('\n');
}

function buildExpandLessonsPrompt(role, course, existingLessons, extraCount, sources, resumeBrief) {
  const existingTitles = existingLessons.map((l) => l.title || '').filter(Boolean);
  return [
    '你是「能力学院」的课程设计专家。请为下面这门已有课程补充新的课时，只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    `目标岗位：${role.title || ''}；核心技能：${(role.skills || []).join('、') || '（未提供）'}`,
    `已有课程：《${course.title || ''}》——${course.summary || ''}`,
    `课程难度：${difficultyLabelText(course.difficulty)}（${normalizeDifficulty(course.difficulty) || 'medium'}）；补充课时的深度与题目难度应与原课程难度一致。`,
    existingTitles.length ? `已有课时（必须避免重复）：${existingTitles.join('；')}` : '',
    existingLessons.length ? `已有课时大纲：${existingLessons.map((l) => l.title || '').filter(Boolean).join('；')}` : '',
    resumeBrief ? `学习者背景：${resumeBrief}` : '',
    '【参考资料（含公开网页、GitHub Roadmap、GitHub 高星开源课程/题库；如与准确知识冲突，以准确知识为准）】\n' + sourcesBlock(sources, 6000),
    `要求：正好设计 ${extraCount} 节新的补充课时，必须与已有课时主题不重复，用于补充尚未覆盖的知识点、实践案例、易错点或面试高频考点；由浅入深，每节课聚焦一个主题。`,
    '每节课给出 title、summary（1-2 句话）、objectives（3-4 条可检验目标）、keyPoints（3-5 条核心知识点）。',
    '只输出 JSON：{"lessons":[{"title":"课时标题","summary":"课时简介","objectives":["..."],"keyPoints":["..."]}]}',
  ].filter(Boolean).join('\n');
}

function buildAskPrompt(context, question) {
  return [
    '你是「能力学院」的学习助教。请根据下面的题目/课时上下文，用中文清晰、准确、鼓励式地回答学习者的问题；只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    '【上下文】\n' + clip(context, 6500),
    '【学习者的问题】\n' + clip(question, 800),
    '回答要求：直接回答问题；需要时给出简明例子或步骤；若上下文不足以回答，请说明并给出一般性解释，不要编造内容。',
    '只输出 JSON：{"answer":"你的中文回答"}',
  ].join('\n');
}

function buildWrongAnalysisPrompt(roleTitle, q, attempt) {
  const kind = q.kind || 'single';
  const options = Array.isArray(q.options) && q.options.length
    ? '\n选项：' + q.options.map((o) => `${o.key}. ${o.text}`).join('；') : '';
  let correct = '';
  if (kind === 'code') {
    correct = rawText(q.codeSolution || q.referenceAnswer || '', 2500);
  } else if (kind === 'short') {
    correct = rawText(q.referenceAnswer || q.answer || q.explanation || '', 2000);
  } else {
    correct = answerText(q) || rawText(q.referenceAnswer || '', 1500);
  }
  const userAns = clip(attemptAnswerText(attempt && attempt.userAnswer), 2500);
  const tags = Array.isArray(q.skillTags) ? q.skillTags.join('、') : '';
  return [
    '你是严谨的中文错题教练。请基于以下题目、学习者作答与正确答案，给出具体、可执行的中文错题解析。只输出 JSON 对象，不要 Markdown、不要多余文字。',
    roleTitle ? `目标岗位：${clip(roleTitle, 80)}` : '',
    `知识点标签：${tags || '（未标注）'}`,
    `题型：${kind}`,
    `题目：\n${clip(q.stem || '', 4500)}${options}`,
    `正确答案/参考答案：\n${correct || '（未提供，请根据题目准确作答）'}`,
    q.explanation ? `题目原有解析：\n${clip(q.explanation, 1800)}` : '',
    `学习者答案：\n${userAns}`,
    `判定：回答错误${attempt && Number.isFinite(Number(attempt.score)) ? `（得分 ${round4(attempt.score)}）` : ''}`,
    '输出要求：',
    '1. summary：一句话指出最核心的错误原因。',
    '2. mistake：详细解释错在哪里，对比学习者答案与正确答案，说明正确推理过程和关键区别，不要泛泛而谈。',
    '3. missingKnowledge：字符串数组（每项为字符串，不要对象），列出 2-5 个缺少或混淆的知识点，格式“知识点名称：简短准确说明”。',
    '4. improvement：字符串数组，给出 3-5 条具体可执行的加强方法（练什么、怎么练、如何自检）。',
    '5. keyPoints：字符串数组，列出 2-4 条需要记住的关键点或易错提醒。',
    '准确性要求：技术表述必须严谨；不确定时宁可不写，不要编造；不要把“提升声明”和“初始化/可访问性”混为一谈。',
    '只输出 JSON：{"summary":"...","mistake":"...","missingKnowledge":["..."],"improvement":["..."],"keyPoints":["..."]}',
  ].filter(Boolean).join('\n');
}

function buildWeeklyPrompt(stats, weekKey) {
  const slim = {
    weekKey,
    attempts: stats.attempts,
    correct: stats.correct,
    accuracy: stats.accuracy,
    studyDays: stats.studyDays,
    durationMinutes: stats.durationMinutes,
    byRole: stats.byRole.map((r) => ({ title: r.title, attempts: r.attempts, accuracy: r.accuracy })),
    bySkill: stats.bySkill.slice(0, 10).map((s) => ({ name: s.name, attempts: s.attempts, accuracy: s.accuracy, mastery: s.mastery })),
    topSkills: stats.topSkills,
    weakSkills: stats.weakSkills,
  };
  return [
    '你是「能力学院」的学习教练。请根据下面这位学习者本周的练习数据，用中文写一份真诚、具体、可执行的周报，只输出 JSON，不要输出任何解释或 Markdown 代码块。',
    `周次：${weekKey}`,
    `学习数据：${JSON.stringify(slim)}`,
    '要求：',
    '1. summary：2-3 句话总结本周学习情况，引用具体数字（练习次数、正确率、学习天数等）。',
    '2. strengths：2-4 条本周做得好的地方，结合 topSkills 与数据。',
    '3. improvements：2-4 条需要改进的地方，结合 weakSkills 与正确率。',
    '4. nextWeekPlan：3-5 条下周可执行的具体计划（可量化，例如每天几题、复习哪节课、如何复盘错题）。',
    '5. encouragement：1-2 句温和而坚定的鼓励，不要空泛。',
    '6. 只输出 JSON：{"summary":"...","strengths":["..."],"improvements":["..."],"nextWeekPlan":["..."],"encouragement":"..."}',
  ].join('\n');
}

function resumeBriefForRole(role, resume) {
  if (!resume || typeof resume !== 'object') return '';
  const p = resume.profile && typeof resume.profile === 'object' ? resume.profile : {};
  const rows = Array.isArray(resume.rows) ? resume.rows : [];
  const parts = [];
  if (p.name) parts.push('姓名：' + clip(p.name, 30));
  if (p.jobIntention) parts.push('求职意向：' + clip(p.jobIntention, 100));
  if (p.advantage) parts.push('个人优势：' + clip(p.advantage, 300));
  const rel = rows.slice(0, 8).map((r) => [r && r.section, r && r.title, r && r.role, r && r.organization].filter(Boolean).join(' ')).filter(Boolean).join('；');
  if (rel) parts.push('经历：' + clip(rel, 300));
  return parts.join('\n').slice(0, 600);
}

// ============================================================================
// 周报内容规范化 / 规则兜底
// ============================================================================
function normalizeReportContent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = (raw.report && typeof raw.report === 'object' && !Array.isArray(raw.report)) ? { ...raw, ...raw.report } : raw;
  const summary = rawText(obj.summary !== undefined ? obj.summary : (obj.overview !== undefined ? obj.overview : obj.summaryText), 1200);
  if (!summary) return null;
  const strengths = stringList(obj.strengths !== undefined ? obj.strengths : obj.highlights, 6, 300);
  const improvements = stringList(obj.improvements !== undefined ? obj.improvements : (obj.weaknesses !== undefined ? obj.weaknesses : obj.suggestions), 6, 300);
  const nextWeekPlan = stringList(obj.nextWeekPlan !== undefined ? obj.nextWeekPlan : (obj.plan !== undefined ? obj.plan : obj.plans), 8, 300);
  const encouragement = rawText(obj.encouragement !== undefined ? obj.encouragement : (obj.motivation !== undefined ? obj.motivation : obj.encouragementText), 500);
  return { summary, strengths, improvements, nextWeekPlan, encouragement };
}

function ruleBasedReport(stats, weekKey) {
  const { attempts, accuracy, studyDays, byRole, topSkills, weakSkills } = stats;
  const summary = `${weekKey} 本周共完成 ${attempts} 次练习，正确率 ${accuracy}%，学习 ${studyDays} 天。`
    + (byRole.length ? `主要练习方向：${byRole.slice(0, 2).map((r) => r.title).join('、')}。` : '');
  const strengths = [];
  if (topSkills.length) strengths.push(`掌握较好的技能：${topSkills.join('、')}`);
  if (accuracy >= 80) strengths.push(`整体正确率 ${accuracy}%，基础扎实`);
  else if (accuracy >= 60) strengths.push(`整体正确率 ${accuracy}%，大部分知识点已经掌握`);
  if (studyDays >= 4) strengths.push(`本周学习 ${studyDays} 天，保持了良好的学习节奏`);
  if (!strengths.length) strengths.push(`完成了 ${attempts} 次练习，迈出了持续学习的第一步`);
  const improvements = [];
  if (weakSkills.length) improvements.push(`薄弱技能：${weakSkills.join('、')}，建议回顾对应讲义并做专项练习`);
  if (accuracy < 80) improvements.push(`整体正确率 ${accuracy}%，错题需要逐题复盘：定位原因、提炼方法、再用新题验证`);
  if (!improvements.length) improvements.push('可以尝试更高难度的题目，或挑战编程题来检验综合应用能力');
  const nextWeekPlan = [];
  if (weakSkills.length) nextWeekPlan.push(`每天针对「${weakSkills[0]}」完成 2-3 道专项练习，并整理错题原因`);
  nextWeekPlan.push('完成本周课程的课后练习，并尝试做一次限时小测');
  if (accuracy < 80) nextWeekPlan.push('周末复盘本周错题，针对薄弱技能做一次专项强化');
  else nextWeekPlan.push('保持练习节奏，挑战 1-2 道编程题或综合应用题');
  nextWeekPlan.push('下周保持至少 3 天学习，每次 30 分钟以上');
  let encouragement = '坚持练习就是进步，继续保持这份节奏。';
  if (attempts >= 20) encouragement = '本周练习量很可观，这份坚持很了不起，继续保持。';
  else if (studyDays >= 4) encouragement = '能持续多天学习很不容易，每一次练习都在积累底气。';
  else if (accuracy >= 80) encouragement = '正确率很高，说明方法有效，下周可以适当提升题目难度。';
  return {
    summary: clip(summary, 1200),
    strengths: strengths.slice(0, 5),
    improvements: improvements.slice(0, 5),
    nextWeekPlan: nextWeekPlan.slice(0, 6),
    encouragement,
  };
}

async function buildWeeklyStats(attempts) {
  const nowMs = Date.now();
  const roles = await LearningRole.find({}, { roleId: 1, title: 1 }).lean();
  const roleTitle = new Map(roles.map((r) => [r.roleId, r.title || '未命名角色']));
  const correct = attempts.filter((a) => a.correct).length;
  const studyDays = new Set(attempts.map((a) => localDateKey(new Date(a.submittedAt)))).size;
  const byRoleMap = new Map();
  for (const a of attempts) {
    const k = a.roleId || '';
    if (!byRoleMap.has(k)) byRoleMap.set(k, { roleId: k, title: roleTitle.get(k) || '未关联角色', attempts: 0, correct: 0 });
    const r = byRoleMap.get(k);
    r.attempts += 1;
    if (a.correct) r.correct += 1;
  }
  const byRole = [...byRoleMap.values()].map((r) => ({ ...r, accuracy: r.attempts ? Math.round(100 * r.correct / r.attempts) : 0 })).sort((a, b) => b.attempts - a.attempts);
  const skillNames = new Map();
  for (const a of attempts) {
    for (const t of (Array.isArray(a.skillTags) ? a.skillTags : [])) {
      const name = clip(t, 40);
      if (!name) continue;
      const k = name.toLowerCase();
      if (!skillNames.has(k)) skillNames.set(k, name);
    }
  }
  const allSkills = [];
  for (const [k, name] of skillNames) {
    const sk = attempts.filter((a) => (Array.isArray(a.skillTags) ? a.skillTags : []).some((t) => String(t).toLowerCase() === k));
    allSkills.push({ name, ...abilityStats(sk, nowMs) });
  }
  allSkills.sort((a, b) => (b.questions - a.questions) || (b.mastery - a.mastery) || a.name.localeCompare(b.name, 'zh'));
  const topSkills = [...allSkills].filter((s) => s.questions >= 2).sort((a, b) => (b.mastery - a.mastery) || (b.questions - a.questions)).slice(0, 4).map((s) => s.name);
  const weakSkills = [...allSkills].filter((s) => s.mastery < 60).sort((a, b) => (a.mastery - b.mastery) || (b.questions - a.questions)).slice(0, 4).map((s) => s.name);
  const kindsMap = new Map();
  for (const a of attempts) kindsMap.set(a.kind || 'other', (kindsMap.get(a.kind || 'other') || 0) + 1);
  return {
    attempts: attempts.length,
    correct,
    accuracy: attempts.length ? Math.round(100 * correct / attempts.length) : 0,
    studyDays,
    durationMinutes: Math.round(attempts.reduce((s, a) => s + (Number(a.durationMs) || 0), 0) / 60000),
    byRole,
    bySkill: allSkills.slice(0, 12),
    topSkills,
    weakSkills,
    kinds: [...kindsMap.entries()].map(([kind, count]) => ({ kind, count })),
  };
}

function serializeReport(doc) {
  if (!doc) return null;
  return {
    reportId: doc.reportId || '',
    weekKey: doc.weekKey || '',
    weekStart: iso(doc.weekStart),
    weekEnd: iso(doc.weekEnd),
    provider: doc.provider || 'rule',
    model: doc.model || '',
    stats: doc.stats || {},
    summary: doc.summary || '',
    strengths: Array.isArray(doc.strengths) ? doc.strengths : [],
    improvements: Array.isArray(doc.improvements) ? doc.improvements : [],
    nextWeekPlan: Array.isArray(doc.nextWeekPlan) ? doc.nextWeekPlan : [],
    encouragement: doc.encouragement || '',
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
  };
}
function reportSummary(doc) {
  const r = serializeReport(doc);
  return {
    weekKey: r.weekKey, weekStart: r.weekStart, weekEnd: r.weekEnd,
    provider: r.provider, model: r.model, createdAt: r.createdAt,
    summary: r.summary, strengths: r.strengths, improvements: r.improvements,
    nextWeekPlan: r.nextWeekPlan, encouragement: r.encouragement,
    attempts: Number(r.stats && r.stats.attempts) || 0,
    accuracy: Number(r.stats && r.stats.accuracy) || 0,
    studyDays: Number(r.stats && r.stats.studyDays) || 0,
  };
}

// ============================================================================
// 任务文档辅助
// ============================================================================
async function setJobFields(jobId, patch) {
  try { await LearningJob.updateOne({ jobId }, { $set: { ...patch, updatedAt: new Date() } }); } catch { /* ignore */ }
}
async function appendJobLog(jobId, line) {
  let time = '';
  try { time = new Date().toLocaleTimeString('zh-CN', { hour12: false }); } catch { time = new Date().toISOString().slice(11, 19); }
  const text = `[${time}] ${clip(line, 400)}`;
  try {
    await LearningJob.updateOne({ jobId }, { $push: { logs: { $each: [text], $slice: -80 } }, $set: { updatedAt: new Date() } });
  } catch { /* ignore */ }
}
function makeProgress(jobId) {
  return {
    current: 0,
    total: 0,
    async set(current, total, message) {
      const c = Math.max(0, Math.round(Number(current) || 0));
      const t = Math.max(0, Math.round(Number(total) || 0));
      this.current = c;
      this.total = t;
      const percent = t > 0 ? Math.round(100 * Math.min(1, c / t)) : 0;
      const patch = { progress: { current: c, total: t, percent }, updatedAt: new Date() };
      if (message !== undefined) patch.message = String(message).slice(0, 300);
      try { await LearningJob.updateOne({ jobId }, { $set: patch }); } catch { /* ignore */ }
    },
    async phase(phase, message) {
      const patch = { phase, updatedAt: new Date() };
      if (message !== undefined) patch.message = String(message).slice(0, 300);
      try { await LearningJob.updateOne({ jobId }, { $set: patch }); } catch { /* ignore */ }
    },
  };
}

function parseMaybeJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') throw new Error('模型返回为空');
  let s = raw.trim();
  if (!s) throw new Error('模型返回为空');
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(s); } catch { /* 继续尝试截取 */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* ignore */ } }
  const a2 = s.indexOf('[');
  const b2 = s.lastIndexOf(']');
  if (a2 >= 0 && b2 > a2) { try { return JSON.parse(s.slice(a2, b2 + 1)); } catch { /* ignore */ } }
  throw new Error('模型返回的不是合法 JSON');
}

function providerName(p) {
  return p === 'deepseek' ? (process.env.DEEPSEEK_ANALYSIS_MODEL || 'deepseek-chat') : (process.env.OLLAMA_ANALYSIS_MODEL || 'qwen3:8b');
}

function providerChain(kind, requested) {
  const env = String(process.env.ACADEMY_LLM_PROVIDER || '').trim().toLowerCase();
  const req = String(requested || 'auto').trim().toLowerCase();
  // 简答题判分固定优先本地模型，本地不可用/输出不合规时再使用 DeepSeek API 兜底；
  // 如需强制覆盖可用 ACADEMY_SHORTGRADE_PROVIDER=local|deepseek。
  if (kind === 'shortgrade') {
    const reqExplicit = ['deepseek', 'local'].includes(req) ? req : '';
    const gradeEnv = String(process.env.ACADEMY_SHORTGRADE_PROVIDER || '').trim().toLowerCase();
    if (reqExplicit) return [reqExplicit];
    if (['deepseek', 'local'].includes(gradeEnv)) return [gradeEnv];
    return ['local', 'deepseek'];
  }
  const explicit = ['deepseek', 'local'].includes(env) ? env : (['deepseek', 'local'].includes(req) ? req : '');
  if (explicit) return [explicit];
  // 周报与错题解析优先本地模型，失败或输出不合规时再回落到 DeepSeek
  return kind === 'weekly' || kind === 'analysis' ? ['local', 'deepseek'] : ['deepseek', 'local'];
}

async function removeLessonDeep(lessonId) {
  await Promise.all([
    LearningQuestion.deleteMany({ lessonId }),
    LearningLessonProgress.deleteMany({ lessonId }),
    LearningLesson.deleteOne({ lessonId }),
  ]);
}

async function refreshCourseAfterLesson(courseId, plannedTotal) {
  const count = await LearningLesson.countDocuments({ courseId });
  const status = (plannedTotal > 0 && count >= plannedTotal) ? 'ready' : 'partial';
  await LearningCourse.updateOne({ courseId }, { $set: { lessonCount: count, plannedLessons: plannedTotal, status, updatedAt: new Date() } });
  return status;
}

// ============================================================================
// 路由注册
// ============================================================================
/**
 * 挂载 /api/academy/* 路由。
 * @param {import('express').Express} app
 * @param {{callDeepSeekJson?:Function, callOllamaJson?:Function, getResume?:Function, getConfig?:Function}} deps
 */
export function registerAcademyRoutes(app, deps = {}) {
  const D = (deps && typeof deps === 'object') ? deps : {};

  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      const status = (e && e.status && e.status >= 400 && e.status < 600) ? e.status : 500;
      const expose = Boolean(e && e.expose);
      if (!expose) console.error('[academy]', (e && e.message) || e);
      const error = expose && e.error ? e.error : 'internal_error';
      const message = expose ? (e.message || error) : '服务器内部错误，请稍后重试';
      if (!res.headersSent) res.status(status).json({ error, message });
    }
  };

  function readBody(req) {
    if (req.body === undefined && typeof req.rawBody === 'string') return parseJsonBody(req.rawBody);
    if (typeof req.rawBody === 'string' && (req.body === undefined || (req.body && typeof req.body === 'object' && Object.keys(req.body).length === 0))) {
      // 某些环境只提供 rawBody（例如未启用 express.json 的测试 app）
      return parseJsonBody(req.rawBody);
    }
    if (req.body === undefined || req.body === null) return {};
    if (typeof req.body === 'string') return parseJsonBody(req.body);
    if (typeof req.body !== 'object' || Array.isArray(req.body)) throw bad('请求体必须是 JSON 对象', 'invalid_body');
    return req.body;
  }

  // ---- LLM 调用（带 provider 回退、结构化校验与日志）----
  async function callLLM(kind, requested, prompt, opts, transform, log) {
    const say = typeof log === 'function' ? log : () => {};
    const chain = providerChain(kind, requested);
    const errors = [];
    for (const p of chain) {
      try {
        say(`调用 ${p === 'deepseek' ? 'DeepSeek' : '本地 Ollama'} 生成（${kind}）…`);
        let raw;
        if (p === 'deepseek') {
          if (typeof D.callDeepSeekJson !== 'function') throw new Error('callDeepSeekJson 未提供');
          raw = await D.callDeepSeekJson(prompt, { max_tokens: opts.maxTokens, timeoutMs: opts.timeoutMs });
        } else {
          if (typeof D.callOllamaJson !== 'function') throw new Error('callOllamaJson 未提供');
          raw = await D.callOllamaJson(prompt, {
            num_ctx: opts.numCtx || 4096,
            num_predict: opts.numPredict || opts.maxTokens || 800,
            timeoutMs: opts.localTimeoutMs || opts.timeoutMs || 60000,
          });
        }
        const data = parseMaybeJson(raw);
        const out = await transform(data);
        if (out === null || out === undefined) throw new Error('模型返回结构不符合要求');
        return { provider: p, model: providerName(p), data: out };
      } catch (e) {
        const msg = clip(errMsg(e), 300);
        errors.push(`${p}: ${msg}`);
        say(`LLM(${p}) 失败：${msg}`);
      }
    }
    throw new Error(`LLM 调用失败（${kind}）：${errors.join(' | ').slice(0, 700)}`);
  }

  // ---- 简答题语义判分：本地模型优先，失败或不合规时回落到 DeepSeek API，最后才用规则兜底 ----
  async function gradeShortWithModel(q, userAnswer) {
    const ua = typeof userAnswer === 'string'
      ? userAnswer
      : (Array.isArray(userAnswer) ? userAnswer.map(String).join('\n') : String(userAnswer == null ? '' : userAnswer));
    const ref = String(q.answer || q.referenceAnswer || '');
    const keywords = Array.isArray(q.keywords) ? q.keywords.map((k) => String(k || '').trim()).filter(Boolean) : [];
    const base = {
      userAnswer: ua.trim().slice(0, 8000),
      answer: ref,
      referenceAnswer: ref,
      explanation: q.explanation || '',
      keywords,
      matchedKeywords: [],
      missingKeywords: [],
    };
    const providerRaw = String(process.env.ACADEMY_SHORTGRADE_PROVIDER || '').trim().toLowerCase();
    const provider = ['local', 'deepseek'].includes(providerRaw) ? providerRaw : 'auto';
    const prompt = buildShortGradePrompt(q, ua);
    const opts = {
      maxTokens: int(process.env.ACADEMY_SHORT_GRADE_MAX_TOKENS, 450, 120, 1200),
      timeoutMs: int(process.env.ACADEMY_SHORT_GRADE_TIMEOUT_MS, 45000, 5000, 180000),
      numCtx: int(process.env.ACADEMY_SHORT_GRADE_NUM_CTX, 4096, 1024, 8192),
      numPredict: int(process.env.ACADEMY_SHORT_GRADE_NUM_PREDICT, 300, 80, 800),
      localTimeoutMs: int(process.env.ACADEMY_SHORT_GRADE_LOCAL_TIMEOUT_MS, 90000, 5000, 300000),
    };
    try {
      const res = await callLLM('shortgrade', provider, prompt, opts, normalizeShortGrade, () => {});
      return {
        ...base,
        correct: !!res.data.correct,
        score: round4(res.data.score),
        grading: {
          provider: res.provider,
          model: res.model,
          reason: res.data.reason || '',
          mode: 'model',
        },
      };
    } catch (e) {
      const fallback = await gradeAnswer(q, ua, '');
      return {
        ...fallback,
        grading: {
          provider: 'rule',
          model: 'rule-fallback',
          reason: '本地模型与 API 均不可用，已使用规则兜底判分。',
          mode: 'rule',
          warning: clip(errMsg(e), 300),
        },
      };
    }
  }

  // ---- 简历 → 角色 ----
  async function dedupeRoles() {
    const roles = await LearningRole.find({}).sort({ createdAt: 1, _id: 1 }).lean();
    const groups = new Map();
    for (const r of roles) {
      const key = roleIdentityKey(r.title);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    let merged = 0;
    for (const group of groups.values()) {
      if (!Array.isArray(group) || group.length < 2) continue;
      const preferred = [...group].sort((a, b) => {
        const ca = canonicalRoleTitle(a.title) === a.title ? 0 : 1;
        const cb = canonicalRoleTitle(b.title) === b.title ? 0 : 1;
        return (ca - cb)
          || (String(a.title || '').length - String(b.title || '').length)
          || (new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
      })[0];
      const dups = group.filter((r) => r.roleId !== preferred.roleId);
      if (!dups.length) continue;
      const dupIds = dups.map((r) => r.roleId);
      const skills = mergeSkills(group.flatMap((r) => (Array.isArray(r.skills) ? r.skills : [])), [], 18);
      const patch = {
        title: canonicalRoleTitle(preferred.title) || preferred.title || '',
        skills,
        updatedAt: new Date(),
      };
      for (const field of ['city', 'level', 'notes']) {
        if (!str(preferred[field])) {
          const fromDup = group.map((r) => str(r[field])).find(Boolean);
          if (fromDup) patch[field] = fromDup;
        }
      }
      await Promise.all([
        LearningCourse.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId, updatedAt: new Date() } }),
        LearningLesson.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId } }),
        LearningQuestion.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId } }),
        LearningAttempt.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId } }),
        LearningLessonProgress.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId } }),
        LearningJob.updateMany({ roleId: { $in: dupIds } }, { $set: { roleId: preferred.roleId } }),
      ]);
      await LearningRole.updateOne({ roleId: preferred.roleId }, { $set: patch });
      await LearningRole.deleteMany({ roleId: { $in: dupIds } });
      merged += dupIds.length;
    }
    return merged;
  }

  async function syncResumeRoles() {
    await dedupeRoles();
    let resume = null;
    try { resume = typeof D.getResume === 'function' ? await D.getResume() : null; } catch { resume = null; }
    if (!resume || typeof resume !== 'object') return { added: 0 };
    const profile = resume.profile && typeof resume.profile === 'object' ? resume.profile : {};
    const raw = String(resume.rawText || '');
    const rows = Array.isArray(resume.rows) ? resume.rows : [];
    const hasContent = Boolean(raw.trim() || rows.length || str(profile.jobIntention) || str(profile.advantage));
    if (!hasContent) return { added: 0 };
    const titles = deriveRoleTitles(resume);
    const existing = await LearningRole.find({}, { title: 1 }).lean();
    const existingKeys = new Set(existing.map((r) => roleIdentityKey(r.title)));
    const dismissed = await LearningRoleDismissal.find({}, { key: 1 }).lean();
    const blockedKeys = new Set(dismissed.map((d) => d.key).filter(Boolean));
    const textForSkills = [raw, profile.advantage, profile.jobIntention, rows.map((r) => [r && r.title, r && r.role, r && r.description].filter(Boolean).join(' ')).join('\n')].join('\n').slice(0, 30000);
    const extracted = extractSkillsFromText(textForSkills).slice(0, 10);
    const city = clip(profile.city, 40);
    const now = new Date();
    let added = 0;
    for (const title of titles) {
      const key = roleIdentityKey(title);
      if (!key || existingKeys.has(key) || blockedKeys.has(key)) continue;
      existingKeys.add(key);
      const skills = mergeSkills(defaultSkillsForRole(title), extracted, 18);
      await LearningRole.create({
        roleId: crypto.randomUUID(), title: clip(title, 60), city, level: '', skills,
        source: 'resume', notes: '', createdAt: now, updatedAt: now,
      });
      added += 1;
    }
    // 根据学历/专业推荐备选岗位；用户删除过的推荐不再自动加入
    const suggestions = deriveEducationRoleSuggestions(resume, 3);
    let addedEducation = 0;
    for (const s of suggestions) {
      const key = roleIdentityKey(s.title);
      if (!key || existingKeys.has(key) || blockedKeys.has(key)) continue;
      existingKeys.add(key);
      const skills = mergeSkills(
        defaultSkillsForRole(s.title),
        roadmapSkillHints(inferRoadmapIds({ title: s.title, skills: [] })),
        18,
      );
      await LearningRole.create({
        roleId: crypto.randomUUID(), title: clip(s.title, 60), city, level: '', skills,
        source: 'education', notes: clip(s.reason, 500), createdAt: now, updatedAt: now,
      });
      added += 1;
      addedEducation += 1;
    }
    return { added, addedEducation };
  }

  async function rolesWithStats(roles) {
    if (!roles || !roles.length) return [];
    const ids = roles.map((r) => r.roleId);
    const nowMs = Date.now();
    const [attempts, qCounts, cCounts] = await Promise.all([
      LearningAttempt.find({ roleId: { $in: ids } }, { roleId: 1, score: 1, correct: 1, difficulty: 1, submittedAt: 1 }).lean(),
      LearningQuestion.aggregate([{ $match: { roleId: { $in: ids }, active: { $ne: false } } }, { $group: { _id: '$roleId', n: { $sum: 1 } } }]),
      LearningCourse.aggregate([{ $match: { roleId: { $in: ids } } }, { $group: { _id: '$roleId', n: { $sum: 1 } } }]),
    ]);
    const byRole = new Map();
    for (const a of attempts) {
      if (!byRole.has(a.roleId)) byRole.set(a.roleId, []);
      byRole.get(a.roleId).push(a);
    }
    const qMap = new Map(qCounts.map((x) => [x._id, x.n]));
    const cMap = new Map(cCounts.map((x) => [x._id, x.n]));
    return roles.map((r) => {
      const as = byRole.get(r.roleId) || [];
      const st = abilityStats(as, nowMs);
      let last = 0;
      for (const a of as) { const t = new Date(a.submittedAt).getTime(); if (Number.isFinite(t) && t > last) last = t; }
      return {
        roleId: r.roleId, title: r.title || '', city: r.city || '', level: r.level || '',
        skills: Array.isArray(r.skills) ? r.skills : [], source: r.source || 'manual', notes: r.notes || '',
        createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
        stats: {
          courses: cMap.get(r.roleId) || 0,
          questions: qMap.get(r.roleId) || 0,
          attempts: as.length,
          practicedQuestions: st.questions,
          accuracy: st.accuracy,
          mastery: st.mastery,
          level: st.level,
          confidence: st.confidence,
          lastAttemptAt: last ? iso(last) : null,
        },
      };
    });
  }

  async function serializeCourses(courses) {
    if (!courses || !courses.length) return [];
    const courseIds = courses.map((c) => c.courseId);
    const [lessons, progresses] = await Promise.all([
      LearningLesson.find({ courseId: { $in: courseIds } }, { lessonId: 1, courseId: 1 }).lean(),
      LearningLessonProgress.find({ courseId: { $in: courseIds } }, { lessonId: 1, status: 1, percent: 1 }).lean(),
    ]);
    const lessonsByCourse = new Map();
    for (const l of lessons) {
      if (!lessonsByCourse.has(l.courseId)) lessonsByCourse.set(l.courseId, []);
      lessonsByCourse.get(l.courseId).push(l);
    }
    const progByLesson = new Map(progresses.map((p) => [p.lessonId, p]));
    return courses.map((c) => {
      const ls = lessonsByCourse.get(c.courseId) || [];
      let completed = 0;
      let percentSum = 0;
      for (const l of ls) {
        const p = progByLesson.get(l.lessonId);
        if (!p) continue;
        if (p.status === 'completed') completed += 1;
        percentSum += num(p.percent, 0, 0, 100);
      }
      const lessonCount = ls.length;
      return {
        courseId: c.courseId,
        roleId: c.roleId,
        title: c.title || '',
        summary: c.summary || '',
        difficulty: DIFFICULTIES.includes(c.difficulty) ? c.difficulty : 'medium',
        status: c.status === 'ready' ? 'ready' : 'partial',
        lessonCount,
        completedLessons: completed,
        progressPercent: lessonCount ? Math.round(percentSum / lessonCount) : 0,
        sources: sanitizeSources(c.sources),
        provider: c.provider || '',
        model: c.model || '',
        outline: c.outline || null,
        plannedLessons: Number(c.plannedLessons) || lessonCount,
        createdAt: iso(c.createdAt),
        updatedAt: iso(c.updatedAt),
      };
    });
  }

  // ---- 学员进度 ----
  async function updateLessonProgress(lessonId) {
    const lesson = await LearningLesson.findOne({ lessonId }).lean();
    if (!lesson) return null;
    const [qList, attempts, existing] = await Promise.all([
      LearningQuestion.find({ lessonId, active: { $ne: false } }, { questionId: 1 }).lean(),
      LearningAttempt.find({ lessonId }, { questionId: 1, correct: 1, score: 1 }).lean(),
      LearningLessonProgress.findOne({ lessonId }).lean(),
    ]);
    const qIds = new Set(qList.map((q) => q.questionId));
    const answered = new Set();
    for (const a of attempts) if (qIds.has(a.questionId)) answered.add(a.questionId);
    const totalQuestions = qList.length;
    const distinct = answered.size;
    const correct = attempts.filter((a) => a.correct).length;
    const percent = totalQuestions > 0 ? Math.round(100 * Math.min(1, distinct / totalQuestions)) : 0;
    const status = (totalQuestions > 0 && distinct >= totalQuestions) ? 'completed' : (attempts.length > 0 ? 'in_progress' : 'not_started');
    const now = new Date();
    const completedAt = status === 'completed' ? (existing && existing.completedAt ? existing.completedAt : now) : null;
    const set = {
      lessonId, roleId: lesson.roleId || '', courseId: lesson.courseId || '', status,
      attempts: attempts.length, correct,
      accuracy: attempts.length ? Math.round(100 * correct / attempts.length) : 0,
      answeredQuestions: distinct, totalQuestions, percent,
      lastAttemptAt: now, completedAt, updatedAt: now,
    };
    const doc = await LearningLessonProgress.findOneAndUpdate(
      { lessonId },
      { $set: set, $setOnInsert: { createdAt: now } },
      { upsert: true, new: true, lean: true },
    );
    return mergeProgress(lessonId, doc);
  }

  // ---- 课程生成 ----
  async function generateCourse(role, { sources, force, lessonCount, provider, kind, log, resumeBrief, prog, difficulty = 'medium' }) {
    const say = typeof log === 'function' ? log : () => {};
    await ensureCourseIndexes();
    const existing = await LearningCourse.findOne({ roleId: role.roleId, difficulty }).lean();
    const existingLessons = existing ? await LearningLesson.find({ courseId: existing.courseId }).lean() : [];
    const byOrder = new Map(existingLessons.map((l) => [Number(l.order), l]));
    if (existing && !force) {
      let complete = true;
      for (let i = 1; i <= lessonCount; i += 1) {
        if (!byOrder.has(i)) { complete = false; break; }
      }
      if (complete) {
        await say(`课程已生成（${lessonCount} 节课均已存在），跳过（如需重新生成请开启 force）`);
        await prog.set(1, kind === 'all' ? 2 : 1, '课程已存在，跳过生成');
        return {
          courseId: existing.courseId, title: existing.title || '', status: existing.status || 'ready', skipped: true,
          totalLessons: existingLessons.length, lessonsGenerated: 0, lessonsSkipped: lessonCount, warnings: [],
        };
      }
    }

    await prog.phase('outline', '正在设计课程大纲…');
    await prog.set(0, 0, '正在设计课程大纲…');
    const warnings = [];
    const outlinePrompt = buildOutlinePrompt(role, lessonCount, sources, resumeBrief, difficulty);
    const outlineDefaultTokens = Math.min(8000, Math.max(1800, lessonCount * 500));
    const outlineRes = await callLLM(
      'outline', provider, outlinePrompt,
      {
        maxTokens: int(process.env.ACADEMY_OUTLINE_MAX_TOKENS, outlineDefaultTokens, 400, 8000),
        timeoutMs: int(process.env.ACADEMY_OUTLINE_TIMEOUT_MS, 120000, 5000, 300000),
        numCtx: 8192, numPredict: Math.min(5000, Math.max(1500, lessonCount * 400)),
        localTimeoutMs: int(process.env.ACADEMY_OUTLINE_LOCAL_TIMEOUT_MS, 180000, 5000, 600000),
      },
      (data) => normalizeOutline(data, role, lessonCount, difficulty), say,
    );
    const outline = outlineRes.data;
    await say(`课程大纲已生成：《${outline.title}》，共 ${outline.lessons.length} 节课，难度 ${difficultyLabelText(outline.difficulty)}（${outlineRes.provider}）`);
    if (outline.lessons.length < lessonCount) {
      const w = `课程大纲实际规划出 ${outline.lessons.length} 节（请求 ${lessonCount} 节）。知识点不足时不会硬凑，本次按 ${outline.lessons.length} 节生成；可减少课时数，或之后使用「获取更多知识点」追加新课时。`;
      warnings.push(w);
      await say(w);
    }

    const now = new Date();
    let course;
    if (existing) {
      course = { ...existing, title: outline.title, summary: outline.summary, difficulty: outline.difficulty, outline, provider: outlineRes.provider, model: outlineRes.model, sources, plannedLessons: outline.lessons.length };
      await LearningCourse.updateOne({ courseId: existing.courseId }, {
        $set: {
          title: outline.title, summary: outline.summary, difficulty: outline.difficulty, outline,
          provider: outlineRes.provider, model: outlineRes.model, sources: sanitizeSources(sources),
          plannedLessons: outline.lessons.length, status: 'partial', updatedAt: now,
        },
      });
      if (force) {
        for (const l of existingLessons) {
          if (!(Number(l.order) >= 1 && Number(l.order) <= outline.lessons.length)) await removeLessonDeep(l.lessonId);
        }
      }
    } else {
      course = {
        courseId: crypto.randomUUID(), roleId: role.roleId, title: outline.title, summary: outline.summary,
        difficulty: outline.difficulty, outline, provider: outlineRes.provider, model: outlineRes.model,
        sources: sanitizeSources(sources), plannedLessons: outline.lessons.length, lessonCount: 0,
        status: 'partial', createdAt: now, updatedAt: now,
      };
      await LearningCourse.create(course);
    }

    const totalForJob = outline.lessons.length + (kind === 'all' ? 1 : 0);
    let generated = 0;
    let skipped = 0;
    await prog.phase('lesson', '开始逐课编写讲义与练习…');
    for (let i = 0; i < outline.lessons.length; i += 1) {
      const plan = outline.lessons[i];
      const order = i + 1;
      await prog.set(i, totalForJob, `正在编写第 ${order}/${outline.lessons.length} 课：${plan.title}`);
      const existingLesson = await LearningLesson.findOne({ courseId: course.courseId, order }).lean();
      if (existingLesson && !force) {
        skipped += 1;
        await say(`第 ${order} 课《${existingLesson.title || plan.title}》已存在，跳过`);
        continue;
      }
      const lessonId = existingLesson ? existingLesson.lessonId : crypto.randomUUID();
      const codePolicy = lessonCodePolicy(role, outline, plan);
      const ctx = {
        roleId: role.roleId, courseId: course.courseId, lessonId,
        defaultSkillTags: (role.skills || []).slice(0, 2),
        allowCode: codePolicy.allowCode, codeLanguage: preferredCodeLanguage(role),
      };
      const lessonPrompt = buildLessonPrompt(role, outline, plan, order, sources);
      const lessonRes = await callLLM(
        'lesson', provider, lessonPrompt,
        {
          maxTokens: int(process.env.ACADEMY_LESSON_MAX_TOKENS, 6000, 800, 12000),
          timeoutMs: int(process.env.ACADEMY_LESSON_TIMEOUT_MS, 120000, 5000, 600000),
          numCtx: 8192, numPredict: 3000,
          localTimeoutMs: int(process.env.ACADEMY_LESSON_LOCAL_TIMEOUT_MS, 180000, 5000, 900000),
        },
        (data) => {
          const content = normalizeLessonContent(data);
          if (!content) return null;
          const inEx = normalizeExercises(content.inClassExercises, ctx, 'inClass');
          const afterEx = normalizeExercises(content.afterClassExercises, ctx, 'afterClass');
          if (!inEx.length || !afterEx.length) return null;
          return { ...content, inEx, afterEx };
        },
        say,
      );
      const content = lessonRes.data;
      const nowL = new Date();
      if (existingLesson) {
        await Promise.all([
          LearningQuestion.deleteMany({ lessonId }),
          LearningLessonProgress.deleteOne({ lessonId }),
        ]);
      }
      const lessonSet = {
        courseId: course.courseId, roleId: role.roleId, title: plan.title, order,
        estimatedMinutes: content.estimatedMinutes,
        objectives: content.objectives.length ? content.objectives : plan.objectives,
        keyPoints: content.keyPoints.length ? content.keyPoints : plan.keyPoints,
        sections: content.sections, status: 'generated',
        provider: lessonRes.provider, model: lessonRes.model, updatedAt: nowL,
      };
      if (existingLesson) {
        await LearningLesson.updateOne({ lessonId }, { $set: lessonSet });
      } else {
        await LearningLesson.create({ lessonId, ...lessonSet, createdAt: nowL });
      }
      const buildDocs = (list, phase) => list.map((f, idx) => ({
        questionId: crypto.randomUUID(),
        kind: f.kind, stem: f.stem, options: f.options, answer: f.answer, explanation: f.explanation,
        referenceAnswer: f.referenceAnswer || '', keywords: f.keywords || [], language: f.language || '',
        starterCode: f.starterCode || '', tests: f.tests || [], codeSolution: f.codeSolution || '',
        difficulty: f.difficulty || 'medium', skillTags: f.skillTags || [], points: f.points || defaultPoints(f.kind),
        order: idx + 1, roleId: role.roleId, courseId: course.courseId, lessonId, phase,
        source: 'generated', active: true, stemHash: hashStem(f.stem), createdAt: nowL, updatedAt: nowL,
      }));
      const qDocs = [...buildDocs(content.inEx, 'inClass'), ...buildDocs(content.afterEx, 'afterClass')];
      if (qDocs.length) await LearningQuestion.insertMany(qDocs, { ordered: false });
      if (content.inEx.length < 2 || content.afterEx.length < 2) {
        const w = `第 ${order} 课有效练习数量偏少（课内 ${content.inEx.length}、课后 ${content.afterEx.length}）`;
        warnings.push(w);
        await say(w);
      }
      generated += 1;
      await refreshCourseAfterLesson(course.courseId, outline.lessons.length);
      await say(`第 ${order} 课《${plan.title}》已生成：讲义 ${content.sections.length} 节，课内练习 ${content.inEx.length} 题，课后练习 ${content.afterEx.length} 题`);
      await prog.set(i + 1, totalForJob, `第 ${order}/${outline.lessons.length} 课已完成`);
    }
    const status = await refreshCourseAfterLesson(course.courseId, outline.lessons.length);
    await LearningCourse.updateOne({ courseId: course.courseId }, { $set: { sources: sanitizeSources(sources), updatedAt: new Date() } });
    return {
      courseId: course.courseId, title: outline.title, status,
      difficulty: outline.difficulty, requestedLessons: lessonCount, totalLessons: outline.lessons.length,
      lessonsGenerated: generated, lessonsSkipped: skipped, warnings,
    };
  }

  // ---- 按需补充课程知识点（在已有课程后追加新课时，不覆盖原有学习进度）----
  async function expandCourseLessons(role, { sources, extraCount, provider, log, resumeBrief, prog, courseId = '' }) {
    const say = typeof log === 'function' ? log : () => {};
    await ensureCourseIndexes();
    let existing = null;
    if (courseId) {
      existing = await LearningCourse.findOne({ courseId, roleId: role.roleId }).lean();
      if (!existing) throw httpError(404, 'course_not_found', '课程不存在或不属于当前岗位');
    } else {
      // 兼容旧调用：未指定课程时取该岗位最早创建的课程
      existing = await LearningCourse.findOne({ roleId: role.roleId }).sort({ createdAt: 1 }).lean();
    }
    if (!existing) throw bad('还没有课程，请先生成课程后再获取更多知识点', 'course_required');
    const existingLessons = await LearningLesson.find({ courseId: existing.courseId }).sort({ order: 1, createdAt: 1 }).lean();
    const maxOrder = existingLessons.reduce((m, l) => Math.max(m, Number(l.order) || 0), 0);
    const existingTitleKeys = new Set(existingLessons.map((l) => normTitleKey(l.title)));
    await prog.phase('outline', '正在规划补充知识点…');
    await prog.set(0, extraCount + 1, '正在规划补充知识点…');
    const prompt = buildExpandLessonsPrompt(role, existing, existingLessons, extraCount, sources, resumeBrief);
    const outlineRes = await callLLM(
      'outline', provider, prompt,
      {
        maxTokens: int(process.env.ACADEMY_OUTLINE_MAX_TOKENS, 1800, 400, 8000),
        timeoutMs: int(process.env.ACADEMY_OUTLINE_TIMEOUT_MS, 60000, 5000, 300000),
        numCtx: 8192, numPredict: 1500,
        localTimeoutMs: int(process.env.ACADEMY_OUTLINE_LOCAL_TIMEOUT_MS, 90000, 5000, 600000),
      },
      (data) => {
        const outline = normalizeOutline(data, role, extraCount, existing.difficulty || 'medium');
        if (!outline) return null;
        const fresh = outline.lessons.filter((l) => !existingTitleKeys.has(normTitleKey(l.title)));
        if (!fresh.length) return null;
        return { ...outline, lessons: fresh.slice(0, extraCount) };
      },
      say,
    );
    const newPlans = outlineRes.data.lessons;
    await say(`补充知识点规划完成：新增 ${newPlans.length} 节（${outlineRes.provider}）`);
    const warnings = [];
    if (newPlans.length < extraCount) {
      const w = `补充知识点实际规划出 ${newPlans.length} 节（请求 ${extraCount} 节）；知识点不足以支撑更多课时时不会硬凑。`;
      warnings.push(w);
      await say(w);
    }
    let generated = 0;
    for (let i = 0; i < newPlans.length; i += 1) {
      const plan = newPlans[i];
      const order = maxOrder + i + 1;
      await prog.set(i, newPlans.length + 1, `正在编写补充课时 ${order}：${plan.title}`);
      const lessonId = crypto.randomUUID();
      const allPlans = [...(Array.isArray(existing.outline && existing.outline.lessons) ? existing.outline.lessons : []), ...newPlans];
      const lessonOutline = {
        title: existing.title || '', summary: existing.summary || '',
        difficulty: existing.difficulty || 'medium', lessons: allPlans,
      };
      const codePolicy = lessonCodePolicy(role, lessonOutline, plan);
      const ctx = {
        roleId: role.roleId, courseId: existing.courseId, lessonId,
        defaultSkillTags: (role.skills || []).slice(0, 2),
        allowCode: codePolicy.allowCode, codeLanguage: preferredCodeLanguage(role),
      };
      const lessonPrompt = buildLessonPrompt(role, lessonOutline, plan, order, sources);
      const lessonRes = await callLLM(
        'lesson', provider, lessonPrompt,
        {
          maxTokens: int(process.env.ACADEMY_LESSON_MAX_TOKENS, 6000, 800, 12000),
          timeoutMs: int(process.env.ACADEMY_LESSON_TIMEOUT_MS, 120000, 5000, 600000),
          numCtx: 8192, numPredict: 3000,
          localTimeoutMs: int(process.env.ACADEMY_LESSON_LOCAL_TIMEOUT_MS, 180000, 5000, 900000),
        },
        (data) => {
          const content = normalizeLessonContent(data);
          if (!content) return null;
          const inEx = normalizeExercises(content.inClassExercises, ctx, 'inClass');
          const afterEx = normalizeExercises(content.afterClassExercises, ctx, 'afterClass');
          if (!inEx.length || !afterEx.length) return null;
          return { ...content, inEx, afterEx };
        },
        say,
      );
      const content = lessonRes.data;
      const nowL = new Date();
      await LearningLesson.create({
        lessonId, courseId: existing.courseId, roleId: role.roleId, title: plan.title, order,
        estimatedMinutes: content.estimatedMinutes,
        objectives: content.objectives.length ? content.objectives : plan.objectives,
        keyPoints: content.keyPoints.length ? content.keyPoints : plan.keyPoints,
        sections: content.sections, status: 'generated',
        provider: lessonRes.provider, model: lessonRes.model, createdAt: nowL, updatedAt: nowL,
      });
      const buildDocs = (list, phase) => list.map((f, idx) => ({
        questionId: crypto.randomUUID(),
        kind: f.kind, stem: f.stem, options: f.options, answer: f.answer, explanation: f.explanation,
        referenceAnswer: f.referenceAnswer || '', keywords: f.keywords || [], language: f.language || '',
        starterCode: f.starterCode || '', tests: f.tests || [], codeSolution: f.codeSolution || '',
        difficulty: f.difficulty || 'medium', skillTags: f.skillTags || [], points: f.points || defaultPoints(f.kind),
        order: idx + 1, roleId: role.roleId, courseId: existing.courseId, lessonId, phase,
        source: 'generated', active: true, stemHash: hashStem(f.stem), createdAt: nowL, updatedAt: nowL,
      }));
      const qDocs = [...buildDocs(content.inEx, 'inClass'), ...buildDocs(content.afterEx, 'afterClass')];
      if (qDocs.length) await LearningQuestion.insertMany(qDocs, { ordered: false });
      if (content.inEx.length < 2 || content.afterEx.length < 2) {
        const w = `补充课时 ${order} 有效练习数量偏少（课内 ${content.inEx.length}、课后 ${content.afterEx.length}）`;
        warnings.push(w);
        await say(w);
      }
      generated += 1;
      await say(`补充课时 第 ${order} 课《${plan.title}》已生成：讲义 ${content.sections.length} 节，课内练习 ${content.inEx.length} 题，课后练习 ${content.afterEx.length} 题`);
      await prog.set(i + 1, newPlans.length + 1, `补充课时 ${order} 已完成`);
    }
    const planned = maxOrder + newPlans.length;
    const status = await refreshCourseAfterLesson(existing.courseId, planned);
    const existingOutlineLessons = Array.isArray(existing.outline && existing.outline.lessons) ? existing.outline.lessons : [];
    const mergedOutline = {
      ...(existing.outline && typeof existing.outline === 'object' ? existing.outline : {}),
      title: existing.title || '', summary: existing.summary || '', difficulty: existing.difficulty || 'medium',
      lessons: [...existingOutlineLessons, ...newPlans],
    };
    await LearningCourse.updateOne(
      { courseId: existing.courseId },
      { $set: { outline: mergedOutline, plannedLessons: planned, updatedAt: new Date() } },
    );
    return {
      courseId: existing.courseId, title: existing.title || '', status,
      difficulty: existing.difficulty || 'medium',
      totalLessons: planned, lessonsGenerated: generated, lessonsSkipped: 0,
      addedLessons: newPlans.map((p, i) => ({ order: maxOrder + i + 1, title: p.title })), warnings,
    };
  }

  // ---- 岗位题库生成 ----
  async function generateQuestionBank(role, { sources, force, provider, log, prog, more = false, count = 10, focusSkill = '', focusKind = '' }) {
    const say = typeof log === 'function' ? log : () => {};
    const wantKind = normalizeKind(focusKind);
    const bankFilter = {
      roleId: role.roleId, phase: 'practice', source: 'generated',
      $or: [{ lessonId: '' }, { lessonId: null }, { lessonId: { $exists: false } }],
    };
    const existingBank = await LearningQuestion.find(bankFilter, { questionId: 1 }).lean();
    if (existingBank.length > 0 && !force && !more) {
      await say(`岗位题库已有 ${existingBank.length} 道生成练习题，跳过（如需重新生成请开启 force）`);
      return { skipped: true, created: 0, total: existingBank.length, code: 0, warnings: [] };
    }
    const allExisting = await LearningQuestion.find({ roleId: role.roleId }, { questionId: 1, stemHash: 1, stem: 1, phase: 1, source: 1, lessonId: 1, active: 1 }).lean();
    const replacedIds = new Set(existingBank.map((q) => q.questionId));
    const isReplaced = (q) => force && !more && replacedIds.has(q.questionId);
    const existingHashes = new Set();
    for (const q of allExisting) {
      if (isReplaced(q)) continue;
      existingHashes.add(q.stemHash || hashStem(q.stem || ''));
    }

    const bankOpts = {
      maxTokens: int(process.env.ACADEMY_BANK_MAX_TOKENS, 5500, 800, 12000),
      timeoutMs: int(process.env.ACADEMY_BANK_TIMEOUT_MS, 120000, 5000, 600000),
      numCtx: 8192, numPredict: 3000,
      localTimeoutMs: int(process.env.ACADEMY_BANK_LOCAL_TIMEOUT_MS, 180000, 5000, 900000),
    };
    const collect = (data, onlyCode) => {
      const list = Array.isArray(data)
        ? data
        : ((data && Array.isArray(data.questions)) ? data.questions : ((data && Array.isArray(data.items)) ? data.items : []));
      const out = [];
      const localSeen = new Set();
      for (const raw of list.slice(0, 40)) {
        const f = normalizeGeneratedExercise(raw, {
          roleId: role.roleId, courseId: '', lessonId: '', phase: 'practice', order: out.length + 1, defaultSkillTags: [],
          allowCode: wantKind === 'code' || rolePrefersCode(role), codeLanguage: preferredCodeLanguage(role),
        });
        if (!f) continue;
        if (onlyCode && f.kind !== 'code') continue;
        if (wantKind && f.kind !== wantKind) continue;
        if (focusSkill) f.skillTags = mergeFocusSkill(f.skillTags, focusSkill);
        const h = hashStem(f.stem);
        if (localSeen.has(h) || existingHashes.has(h)) continue;
        localSeen.add(h);
        out.push({ ...f, order: out.length + 1 });
        if (onlyCode && out.length >= 3) break;
      }
      return out.length ? out : null;
    };

    const prompt = buildBankPrompt(role, sources, { more, count, existingStems: allExisting.map((q) => q.stem), focusSkill, focusKind: wantKind || '' });
    const first = await callLLM('questions', provider, prompt, bankOpts, (data) => collect(data, false), say);
    const warnings = [];
    let usedProvider = first.provider;
    let usedModel = first.model;
    const questions = [...first.data];

    const needCode = wantKind === 'code' || (!wantKind && rolePrefersCode(role));
    if (needCode && !questions.some((q) => q.kind === 'code')) {
      await say(wantKind === 'code' ? '模型未返回可用的专项编程题，追加一次编程题生成…' : '模型未返回可用的编程题，追加一次编程题生成…');
      try {
        const codePrompt = buildCodeQuestionPrompt(role, sources);
        const codeRes = await callLLM(
          'questions', provider, codePrompt,
          { ...bankOpts, maxTokens: Math.min(bankOpts.maxTokens, 2600), timeoutMs: Math.min(bankOpts.timeoutMs, 90000) },
          (data) => collect(data, true), say,
        );
        for (const f of codeRes.data) {
          const h = hashStem(f.stem);
          if (questions.some((q) => hashStem(q.stem) === h)) continue;
          questions.push(f);
        }
        if (!questions.some((q) => q.kind === 'code')) warnings.push(wantKind === 'code' ? '未能生成可评测的专项编程题' : '未能生成可评测的编程题');
      } catch (e) {
        const w = '未能生成可评测的编程题：' + clip(errMsg(e), 200);
        warnings.push(w);
        await say(w);
      }
    }
    if (questions.length < 4) {
      const w = `本次仅生成 ${questions.length} 道有效${focusSkill || wantKind ? '专项' : ''}题目（少于预期的 10-12 道）`;
      warnings.push(w);
      await say(w);
    }

    const now = new Date();
    const docs = questions.map((q, i) => ({
      questionId: crypto.randomUUID(),
      kind: q.kind, stem: q.stem, options: q.options, answer: q.answer, explanation: q.explanation,
      referenceAnswer: q.referenceAnswer || '', keywords: q.keywords || [], language: q.language || '',
      starterCode: q.starterCode || '', tests: q.tests || [], codeSolution: q.codeSolution || '',
      difficulty: q.difficulty || 'medium', skillTags: q.skillTags || [], points: q.points || defaultPoints(q.kind),
      order: i + 1, roleId: role.roleId, courseId: '', lessonId: '', phase: 'practice',
      source: 'generated', active: true, stemHash: hashStem(q.stem), createdAt: now, updatedAt: now,
    }));
    if (docs.length) await LearningQuestion.insertMany(docs, { ordered: false });
    if (force && !more) {
      const newIds = new Set(docs.map((d) => d.questionId));
      const oldIds = [...replacedIds].filter((id) => !newIds.has(id));
      if (oldIds.length) await LearningQuestion.deleteMany({ questionId: { $in: oldIds } });
    }
    const codeCount = docs.filter((d) => d.kind === 'code').length;
    const focusText = [focusSkill ? `技能 ${focusSkill}` : '', wantKind ? `题型 ${kindLabelZh(wantKind)}` : ''].filter(Boolean).join(' / ');
    await say(`${more ? (focusText ? `已补充专项题（${focusText}）` : '已补充') : '岗位题库已生成'}：${docs.length} 道题（编程题 ${codeCount} 道，provider=${usedProvider}）`);
    void prog;
    return {
      skipped: false, created: docs.length, total: docs.length, code: codeCount,
      provider: usedProvider, model: usedModel, warnings,
    };
  }

  // ---- 从 GitHub 开源题库导入已有 Q&A（非模型生成，带来源与星标）----
  async function importGitHubQuestions(role, questionDocs, log, articleQAs = [], opts = {}) {
    const say = typeof log === 'function' ? log : () => {};
    const focusSkill = clip(opts.focusSkill, 40);
    const focusKind = normalizeKind(opts.focusKind);
    const docsList = Array.isArray(questionDocs) ? questionDocs.filter((x) => x && x.repo && x.readme) : [];
    const articleList = Array.isArray(articleQAs) ? articleQAs.filter((x) => x && x.repo && Array.isArray(x.qas) && x.qas.length) : [];
    if (!docsList.length && !articleList.length) return { skipped: true, created: 0, total: 0, warnings: [] };
    const MAX_TOTAL = 160;
    const MAX_PER_REPO = 40;
    const MAX_PER_RUN = 80;
    // 合规导入上限只统计带许可证信息的公开来源题；本地自用补充题库（sourceLicense 为空）不计入
    const existing = await LearningQuestion.find({ roleId: role.roleId, source: 'github', sourceLicense: { $ne: '' } }, { stemHash: 1, stem: 1 }).lean();
    if (existing.length >= MAX_TOTAL) {
      await say(`GitHub 开源题库已导入 ${existing.length} 道，达到上限，跳过`);
      return { skipped: true, created: 0, total: existing.length, warnings: [] };
    }
    const allRoleQuestions = await LearningQuestion.find({ roleId: role.roleId }, { stemHash: 1, stem: 1 }).lean();
    const hashes = new Set(allRoleQuestions.map((q) => q.stemHash || hashStem(q.stem || '')));
    const now = new Date();
    let created = 0;
    const repoStats = [];
    const warnings = [];
    const perRepo = new Map();
    const work = [];
    const usedRepo = new Set();
    // 先导入已校验许可证的专题题库（选择题/结构化问答），再用普通题库 README 补足
    for (const item of articleList.slice(0, 4)) {
      const repo = item && item.repo;
      if (!repo || !repo.full_name || usedRepo.has(repo.full_name)) continue;
      if (!isAllowedContentLicense(repo.license)) continue;
      if (!Array.isArray(item.qas) || !item.qas.length) continue;
      usedRepo.add(repo.full_name);
      work.push({ repo, qas: item.qas });
    }
    for (const item of docsList.slice(0, 5)) {
      const repo = item && item.repo;
      if (!repo || !repo.full_name || usedRepo.has(repo.full_name)) continue;
      if (!isAllowedContentLicense(repo.license)) continue;
      usedRepo.add(repo.full_name);
      work.push({ repo, qas: extractQAsFromMarkdown(item.readme, 240) });
    }
    for (const item of work) {
      const repo = item.repo;
      const qas = item.qas;
      let importedHere = 0;
      for (const qa of qas) {
        if (created >= MAX_PER_RUN || existing.length + created >= MAX_TOTAL) break;
        if ((perRepo.get(repo.full_name) || 0) >= MAX_PER_REPO) break;
        if (!qa || !qa.stem) continue;
        const qaKind = normalizeKind(qa.kind) === 'single' ? 'single' : 'short';
        if (focusKind && qaKind !== focusKind) continue;
        if (focusSkill && !qaMatchesFocusSkill(qa, focusSkill)) continue;
        const h = hashStem(qa.stem);
        if (hashes.has(h)) continue;
        const isChoice = normalizeKind(qa.kind) === 'single';
        if (isChoice) {
          let fields = null;
          try {
            fields = normalizeQuestionFields({
              kind: 'single', stem: qa.stem, options: qa.options, answer: qa.answer,
              explanation: qa.explanation || '',
              keywords: Array.isArray(qa.keywords) ? qa.keywords : [],
              difficulty: 'medium',
              skillTags: mergeFocusSkill(
                Array.isArray(qa.skillTags) && qa.skillTags.length ? qa.skillTags : mergeSkills((role.skills || []).slice(0, 2), [], 2),
                focusSkill,
              ),
              points: 2, phase: 'practice', source: 'github', roleId: role.roleId,
              sourceUrl: repo.html_url, sourceRepo: repo.full_name, sourceStars: repo.stars, sourceLicense: repo.license || '',
            }, { sourceDefault: 'github' });
          } catch { fields = null; }
          if (!fields) continue;
          await LearningQuestion.create({
            questionId: crypto.randomUUID(), ...fields,
            explanation: fields.explanation || `来自 GitHub 开源题库 ${repo.full_name}（★${repo.stars}，${repo.license} 许可）；答案与解析整理自原题。`,
            order: created + importedHere + 1, courseId: '', lessonId: '',
            active: true, stemHash: h, createdAt: now, updatedAt: now,
          });
          hashes.add(h);
          created += 1;
          importedHere += 1;
          perRepo.set(repo.full_name, (perRepo.get(repo.full_name) || 0) + 1);
          continue;
        }
        const stem = clip(qa.stem, 2000);
        const answer = clip(qa.answer, 4000);
        if (!stem || answer.length < 40) continue;
        const detectedTags = extractSkillsFromText(stem + '\n' + answer).slice(0, 2);
        const categoryTags = {
          JavaScript: ['JavaScript'], es6: ['JavaScript'], css: ['CSS', 'HTML'],
          http: ['HTTP / 网络'], React: ['React'], vue: ['Vue'], vue3: ['Vue'],
          typescript: ['TypeScript'], webpack: ['前端工程化'], NodeJS: ['Node.js'],
          algorithm: ['数据结构与算法'], design: ['设计模式'], git: ['Git'], linux: ['Linux'],
        };
        const importedTags = mergeFocusSkill(
          (qa.category && categoryTags[qa.category])
            || (detectedTags.length ? detectedTags : mergeSkills((role.skills || []).slice(0, 2), [], 2)),
          focusSkill,
        );
        await LearningQuestion.create({
          questionId: crypto.randomUUID(),
          kind: 'short', stem, options: [], answer, referenceAnswer: answer,
          keywords: Array.isArray(qa.keywords) ? qa.keywords : [],
          explanation: `来自 GitHub 开源题库 ${repo.full_name}（★${repo.stars}，${repo.license} 许可），已整理为简答题；参考答案仅供参考。`,
          language: '', starterCode: '', tests: [], codeSolution: '',
          difficulty: 'medium', skillTags: importedTags, points: 5,
          order: created + importedHere + 1, roleId: role.roleId, courseId: '', lessonId: '', phase: 'practice',
          source: 'github', sourceUrl: repo.html_url, sourceRepo: repo.full_name,
          sourceStars: repo.stars, sourceLicense: repo.license || '',
          active: true, stemHash: h, createdAt: now, updatedAt: now,
        });
        hashes.add(h);
        created += 1;
        importedHere += 1;
        perRepo.set(repo.full_name, (perRepo.get(repo.full_name) || 0) + 1);
      }
      if (importedHere > 0) repoStats.push(`${repo.full_name}:${importedHere}`);
      if (created >= MAX_PER_RUN || existing.length + created >= MAX_TOTAL) break;
    }
    await say(`GitHub 开源题库已导入 ${created} 道题（${repoStats.join('、') || '未解析出可用题目'}）`);
    if (!created && existing.length === 0) warnings.push('GitHub 开源题库未解析出可用题目（可能是 README 格式或网络限制）');
    return { created, total: existing.length + created, repoStats, warnings };
  }

  // ---- 本地自用题库补充（仓库外可选脚本；公开安装默认不存在，不影响合规路径） ----
  async function importLocalFocusQuestions(role, focusSkill, focusKind, log) {
    const say = typeof log === 'function' ? log : () => {};
    const skill = clip(focusSkill, 40);
    const wantKind = normalizeKind(focusKind);
    if (!skill && !wantKind) return { created: 0, skipped: true, repoStats: [], warnings: [] };
    const localDir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'job-insight', 'local-tools');
    const file = path.join(localDir, 'focus-extra-banks.mjs');
    if (!fs.existsSync(file)) return { created: 0, skipped: true, repoStats: [], warnings: [] };
    let items = [];
    try {
      const mod = await import(pathToFileURL(file).href + '?t=' + Date.now());
      if (typeof mod.fetchFocusQuestions !== 'function') return { created: 0, skipped: true, repoStats: [], warnings: [] };
      items = await mod.fetchFocusQuestions({
        role: { title: role.title || '', skills: Array.isArray(role.skills) ? role.skills : [] },
        skill, kind: wantKind || '', max: 40,
      });
    } catch (e) {
      const w = '本地自用专项题库读取失败：' + clip(errMsg(e), 200);
      await say(w);
      return { created: 0, skipped: true, repoStats: [], warnings: [w] };
    }
    if (!Array.isArray(items) || !items.length) return { created: 0, skipped: false, repoStats: [], warnings: [] };
    const allExisting = await LearningQuestion.find({ roleId: role.roleId }, { stemHash: 1, stem: 1, order: 1 }).lean();
    const hashes = new Set(allExisting.map((q) => q.stemHash || hashStem(q.stem || '')));
    let maxOrder = allExisting.reduce((m, q) => Math.max(m, Number(q.order) || 0), 0);
    const now = new Date();
    const docs = [];
    const perRepo = new Map();
    const repoSet = new Set();
    for (const raw of items.slice(0, 600)) {
      if (docs.length >= 40) break;
      if (!raw || !raw.stem) continue;
      const k = normalizeKind(raw.kind) || 'short';
      if (wantKind && k !== wantKind) continue;
      try {
        const fields = normalizeQuestionFields({
          ...raw, kind: k, roleId: role.roleId, courseId: '', lessonId: '', phase: 'practice', source: 'github',
          difficulty: raw.difficulty || 'medium', points: raw.points || defaultPoints(k),
          skillTags: mergeFocusSkill(raw.skillTags, skill), explanation: raw.explanation || '',
          sourceLicense: raw.sourceLicense || '', sourceUrl: raw.sourceUrl || '',
          sourceRepo: raw.sourceRepo || 'local-extra', sourceStars: raw.sourceStars || 0,
          active: true,
        }, { sourceDefault: 'github' });
        const h = hashStem(fields.stem);
        if (hashes.has(h)) continue;
        const repo = fields.sourceRepo || 'local-extra';
        if ((perRepo.get(repo) || 0) >= 40) continue;
        hashes.add(h);
        perRepo.set(repo, (perRepo.get(repo) || 0) + 1);
        maxOrder += 1;
        docs.push({
          questionId: crypto.randomUUID(), ...fields,
          explanation: fields.explanation || `来自本地自用开源题库 ${repo}（未声明许可证；仅本地自用）；已整理为${kindLabelZh(k)}，参考答案仅供参考。`,
          order: maxOrder, stemHash: h, createdAt: now, updatedAt: now,
        });
        repoSet.add(repo);
      } catch { /* 单题格式不合规则跳过 */ }
    }
    if (docs.length) await LearningQuestion.insertMany(docs, { ordered: false });
    if (docs.length) await say(`本地自用专项题库：已补充 ${docs.length} 道题（${[...repoSet].join('、')}，仅保存在本机）`);
    return { created: docs.length, skipped: false, repoStats: [...repoSet], warnings: [] };
  }

  // ---- 后台任务执行 ----
  async function runJob(jobId) {
    let job = null;
    try { job = await LearningJob.findOne({ jobId }).lean(); } catch { job = null; }
    if (!job) return;
    const allowedJobKinds = ['all', 'course', 'questions', 'more_questions', 'more_lessons'];
    const kind = allowedJobKinds.includes(job.kind) ? job.kind : 'all';
    const options = job.options && typeof job.options === 'object' ? job.options : {};
    const force = !!options.force;
    const lessonCount = int(options.lessonCount, kind === 'more_lessons' ? 2 : 4, 1, kind === 'more_lessons' ? 6 : 12);
    const provider = ['deepseek', 'local'].includes(options.provider) ? options.provider : 'auto';
    const difficulty = ['easy', 'medium', 'hard'].includes(options.difficulty) ? options.difficulty : 'medium';
    const targetCourseId = clip(options.courseId, 80);
    const focusSkill = kind === 'more_questions' ? clip(options.skill, 40) : '';
    const focusKind = kind === 'more_questions' && KINDS.includes(options.questionKind) ? options.questionKind : '';
    const log = (line) => appendJobLog(jobId, line);
    const prog = makeProgress(jobId);
    try {
      const role = await LearningRole.findOne({ roleId: job.roleId }).lean();
      if (!role) throw new Error('目标角色不存在或已被删除');
      const kindLabelText = kind === 'all' ? '课程 + 题库' : kind === 'course' ? '课程' : (kind === 'more_lessons' ? '补充知识点/课时' : (kind === 'more_questions' ? '补充更多题目' : '题库'));
      await prog.phase('research', '正在联网检索岗位面经、GitHub Roadmap 与开源课程/题库…');
      await log(`开始生成：${role.title || role.roleId}（${kindLabelText}，force=${force}）`);
      let research = null;
      try {
        const cached = await LearningResearch.findOne({ roleId: role.roleId }).lean();
        const ageMs = cached && cached.updatedAt ? Date.now() - new Date(cached.updatedAt).getTime() : Infinity;
        if (cached && ageMs >= 0 && ageMs < 6 * 3600 * 1000 && !process.env.ACADEMY_REFRESH_RESEARCH) {
          research = {
            sources: Array.isArray(cached.sources) ? cached.sources : [],
            roadmapIds: Array.isArray(cached.roadmapIds) && cached.roadmapIds.length ? cached.roadmapIds : inferRoadmapIds(role),
            questionDocs: Array.isArray(cached.questionDocs) ? cached.questionDocs : [],
            questionRepos: Array.isArray(cached.questionRepos) ? cached.questionRepos : [],
            courseRepos: Array.isArray(cached.courseRepos) ? cached.courseRepos : [],
            articleQAs: Array.isArray(cached.articleQAs) ? cached.articleQAs : [],
          };
          await log(`使用 ${Math.max(1, Math.round(ageMs / 60000))} 分钟内缓存的研究资料；设置 ACADEMY_REFRESH_RESEARCH=1 可强制刷新`);
        }
      } catch { research = null; }
      if (!research) {
        research = { sources: [], roadmapIds: inferRoadmapIds(role), questionDocs: [], articleQAs: [] };
        try {
          const researched = await researchRole(role, log);
          if (Array.isArray(researched)) research = { ...research, sources: researched };
          else if (researched && typeof researched === 'object') research = { ...research, ...researched };
          const sources = research.sources || [];
          await log(sources.length ? `已整理 ${sources.length} 条参考资料` : '未检索到可用资料，将基于模型知识生成');
          const questionSources = sources.filter((s) => s && s.kind === 'github-questions').length;
          const readmeReady = Array.isArray(research.questionDocs) && research.questionDocs.some((d) => d && d.repo && d.readme);
          const articlesReady = Array.isArray(research.articleQAs) && research.articleQAs.some((d) => d && d.repo && Array.isArray(d.qas) && d.qas.length);
          const docsReady = readmeReady || articlesReady;
          if (sources.length && (!questionSources || docsReady) && !research.roadmapFallback) {
            await LearningResearch.findOneAndUpdate(
              { roleId: role.roleId },
              {
                $set: {
                  roleId: role.roleId, title: role.title || '', roadmapIds: research.roadmapIds || [],
                  sources, questionDocs: research.questionDocs || [], questionRepos: research.questionRepos || [],
                  courseRepos: research.courseRepos || [], articleQAs: research.articleQAs || [], updatedAt: new Date(),
                },
                $setOnInsert: { createdAt: new Date() },
              },
              { upsert: true },
            );
          }
        } catch (e) {
          await log('联网检索失败，将基于模型知识生成：' + errMsg(e));
        }
      }
      const sources = Array.isArray(research.sources) ? research.sources : [];
      // 用 GitHub Roadmap 的能力主题扩展角色技能范围，避免学习范围只被简历限制
      try {
        const roadmapHints = roadmapSkillHints(research.roadmapIds || []);
        const mergedSkills = mergeSkills(roadmapHints, mergeSkills(defaultSkillsForRole(role.title), role.skills || [], 18), 18);
        if (mergedSkills.length && JSON.stringify(mergedSkills) !== JSON.stringify(role.skills || [])) {
          await LearningRole.updateOne({ roleId: role.roleId }, { $set: { skills: mergedSkills, updatedAt: new Date() } });
          role.skills = mergedSkills; // 当前任务立刻使用扩展后的范围
          await log(Array.isArray(research.roadmapIds) && research.roadmapIds.length
            ? `能力范围已扩展为 ${mergedSkills.length} 项（参考 GitHub Roadmap）`
            : `岗位能力范围已整理为 ${mergedSkills.length} 项（按岗位专业能力）`);
        }
      } catch (e) { await log('扩展角色技能范围失败：' + errMsg(e)); }
      let focusArticleQAs = [];
      if (kind === 'more_questions' && (focusSkill || focusKind)) {
        await prog.phase('research', '正在检索专项资料与合规开源题库…');
        try {
          const focusRes = await researchFocus(role, focusSkill, focusKind, log);
          if (focusRes && Array.isArray(focusRes.sources)) sources.push(...focusRes.sources);
          if (focusRes && Array.isArray(focusRes.articleQAs)) focusArticleQAs = focusRes.articleQAs;
        } catch (e) {
          await log('专项资料检索失败，将基于已有资料生成：' + clip(errMsg(e), 200));
        }
      }
      let resumeBrief = '';
      try {
        if (typeof D.getResume === 'function') resumeBrief = resumeBriefForRole(role, await D.getResume());
      } catch { resumeBrief = ''; }

      const result = {
        kind, sources: sources.length, lessonsGenerated: 0, lessonsSkipped: 0, questionsCreated: 0, warnings: [],
        focus: { skill: focusSkill, questionKind: focusKind },
      };
      if (kind === 'more_lessons') {
        await prog.phase('outline', '正在规划补充知识点…');
        await log(`开始补充知识点：计划新增 ${lessonCount} 节课`);
        const courseRes = await expandCourseLessons(role, {
          sources, extraCount: lessonCount, provider, log, resumeBrief, prog, courseId: targetCourseId,
        });
        result.course = courseRes;
        result.lessonsGenerated = courseRes.lessonsGenerated || 0;
        result.lessonsSkipped = 0;
        if (Array.isArray(courseRes.warnings)) result.warnings.push(...courseRes.warnings);
      }
      if (kind === 'course' || kind === 'all') {
        const courseRes = await generateCourse(role, { sources, force, lessonCount, provider, kind, log, resumeBrief, prog, difficulty });
        result.course = courseRes;
        result.lessonsGenerated = courseRes.lessonsGenerated || 0;
        result.lessonsSkipped = courseRes.lessonsSkipped || 0;
        if (Array.isArray(courseRes.warnings)) result.warnings.push(...courseRes.warnings);
      }
      if (kind === 'questions' || kind === 'all' || kind === 'more_questions') {
        const isMoreQuestions = kind === 'more_questions';
        const mergedArticleQAs = isMoreQuestions ? [...focusArticleQAs, ...(Array.isArray(research.articleQAs) ? research.articleQAs : [])] : (research.articleQAs || []);
        const hasGithubQuestions = (Array.isArray(research.questionDocs) && research.questionDocs.length)
          || mergedArticleQAs.length;
        if (hasGithubQuestions) {
          await prog.phase('questions', '正在导入 GitHub 开源题库…');
          try {
            const githubImport = await importGitHubQuestions(role, research.questionDocs || [], log, mergedArticleQAs, {
              focusSkill: isMoreQuestions ? focusSkill : '',
              focusKind: isMoreQuestions ? focusKind : '',
            });
            result.githubQuestions = githubImport;
            result.questionsCreated += githubImport.created || 0;
            if (Array.isArray(githubImport.warnings)) result.warnings.push(...githubImport.warnings);
          } catch (e) {
            const w = '导入 GitHub 开源题库失败：' + clip(errMsg(e), 200);
            result.warnings.push(w);
            await log(w);
          }
        }
        if (isMoreQuestions && (focusSkill || focusKind)) {
          await prog.phase('questions', '正在读取本地自用专项题库…');
          try {
            const localImport = await importLocalFocusQuestions(role, focusSkill, focusKind, log);
            result.localExtraQuestions = localImport;
            result.questionsCreated += localImport.created || 0;
            if (Array.isArray(localImport.warnings)) result.warnings.push(...localImport.warnings);
          } catch (e) {
            const w = '读取本地自用专项题库失败：' + clip(errMsg(e), 200);
            result.warnings.push(w);
            await log(w);
          }
        }
        await prog.phase('questions', isMoreQuestions ? '正在生成更多补充题目…' : '正在生成岗位练习题库…');
        await prog.set(prog.current, Math.max(prog.total, prog.current + 1), isMoreQuestions ? '正在生成更多补充题目…' : '正在生成岗位练习题库…');
        const bankRes = await generateQuestionBank(role, {
          sources, force: isMoreQuestions ? false : force, provider, log, prog,
          more: isMoreQuestions, count: 10, focusSkill: isMoreQuestions ? focusSkill : '', focusKind: isMoreQuestions ? focusKind : '',
        });
        result.questions = bankRes;
        result.questionsCreated += bankRes.created || 0;
        if (Array.isArray(bankRes.warnings)) result.warnings.push(...bankRes.warnings);
        await prog.set(prog.current + 1, Math.max(prog.total, prog.current + 1), isMoreQuestions ? '补充题目生成完成' : '岗位题库生成完成');
      }
      const finalTotal = Math.max(prog.total, prog.current, 1);
      await setJobFields(jobId, {
        status: 'done', phase: 'done', message: (kind === 'more_questions' || kind === 'more_lessons') ? '补充完成' : '生成完成', error: '', result,
        progress: { current: finalTotal, total: finalTotal, percent: 100 },
      });
      await log('任务完成');
    } catch (e) {
      const msg = clip(errMsg(e), 800) || '未知错误';
      await setJobFields(jobId, { status: 'error', phase: 'error', error: msg, message: '生成失败：' + msg });
      await log('生成失败：' + msg);
    }
  }

  // ==========================================================================
  // 角色路由
  // ==========================================================================
  const skillSuggestionCache = new Map();
  app.post('/api/academy/skills/suggest', wrap(async (req, res) => {
    const body = readBody(req);
    const title = clip(canonicalRoleTitle(body.title) || body.title, 60);
    if (!title || title.length < 2) throw bad('请先填写岗位名称（至少 2 个字符）', 'title_required');
    const cacheKey = title.toLowerCase();
    const cached = skillSuggestionCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
      res.json({ ...cached.data, cached: true });
      return;
    }
    const providerRaw = str(body.provider).toLowerCase() || 'auto';
    if (body.provider !== undefined && body.provider !== '' && !['auto', 'deepseek', 'local'].includes(providerRaw)) {
      throw bad('provider 必须为 auto / deepseek / local 之一', 'invalid_provider');
    }
    const provider = ['deepseek', 'local'].includes(providerRaw) ? providerRaw : 'auto';
    const matched = suggestSkillsByRules(title);
    let skills = matched.skills.slice(0, 18);
    let groups = matched.groups;
    let source = groups.length > 1 ? groups.map((g) => g.source).join(' + ') : (groups[0] ? groups[0].source : '岗位能力规则');
    let aiUsed = false;
    let specific = matched.specific;
    if (!matched.specific) {
      try {
        const ai = await callLLM(
          'skills', provider, buildSkillSuggestionPrompt(title),
          { maxTokens: 700, timeoutMs: 30000, numCtx: 4096, numPredict: 500, localTimeoutMs: 30000 },
          (data) => {
            const list = normalizeSkills(data && (data.skills !== undefined ? data.skills : (data.items !== undefined ? data.items : data.keywords)), 20).slice(0, 12);
            if (list.length < 3) return null;
            return { skills: list, explanation: rawText(data && (data.explanation !== undefined ? data.explanation : data.reason), 800) };
          },
        );
        skills = ai.data.skills.slice(0, 18);
        groups = [{ source: 'AI 推荐', reason: ai.data.explanation || '模型根据岗位名称给出的能力建议。', skills }];
        source = 'AI 推荐';
        aiUsed = true;
        specific = true;
      } catch (e) { /* AI 不可用时回退到通用建议 */ }
    }
    if (!specific) {
      skills = defaultSkillsForRole(title).slice(0, 18);
      groups = [{ source: '通用建议', reason: '暂未匹配到专门岗位规则，以下是通用起步技能，请按实际岗位要求补充。', skills }];
      source = '通用建议';
    }
    const out = {
      title,
      skills,
      groups,
      source,
      aiUsed,
      cached: false,
      explanation: specific
        ? `已根据岗位名称「${title}」自动整理 ${skills.length} 项建议技能（来源：${source}）。这些只是备选起点，请结合目标岗位的实际要求修改、删除或添加后再保存。`
        : `暂未匹配到「${title}」的专门能力规则，已填入通用起步技能；请按目标岗位的实际要求手动补充具体技能后再保存。`,
      note: aiUsed ? '本次使用了 AI 生成建议；技能列表可自由增删，保存后仍可在内容管理中编辑。' : '技能列表可自由增删，保存后仍可在内容管理中编辑。',
    };
    if (skillSuggestionCache.size > 100) skillSuggestionCache.clear();
    skillSuggestionCache.set(cacheKey, { at: Date.now(), data: out });
    res.json(out);
  }));

  app.get('/api/academy/roles', wrap(async (req, res) => {
    try { await syncResumeRoles(); } catch (e) { console.error('[academy] sync resume roles failed:', errMsg(e)); }
    const roles = await LearningRole.find({}).sort({ createdAt: 1 }).lean();
    res.json({ roles: await rolesWithStats(roles) });
  }));

  app.post('/api/academy/roles/sync-resume', wrap(async (req, res) => {
    const r = await syncResumeRoles();
    const roles = await LearningRole.find({}).sort({ createdAt: 1 }).lean();
    res.json({ roles: await rolesWithStats(roles), added: r.added || 0, addedEducation: r.addedEducation || 0 });
  }));

  app.post('/api/academy/roles', wrap(async (req, res) => {
    const body = readBody(req);
    const title = canonicalRoleTitle(body.title) || clip(body.title, 60);
    if (!title) throw bad('角色名称（title）不能为空', 'title_required');
    const existingRoles = await LearningRole.find({}, { roleId: 1, title: 1 }).lean();
    const duplicate = existingRoles.find((r) => roleIdentityKey(r.title) === roleIdentityKey(title));
    if (duplicate) throw httpError(409, 'role_exists', `已存在相同目标岗位「${duplicate.title}」`);
    let skills = normalizeSkills(body.skills, 20).slice(0, 18);
    if (!skills.length) {
      const auto = suggestSkillsByRules(title);
      skills = auto.skills.length ? auto.skills.slice(0, 18) : defaultSkillsForRole(title).slice(0, 18);
    }
    const now = new Date();
    const doc = await LearningRole.create({
      roleId: crypto.randomUUID(), title, city: clip(body.city, 40), level: clip(body.level, 30),
      skills, source: 'manual', notes: clip(body.notes, 2000), createdAt: now, updatedAt: now,
    });
    await LearningRoleDismissal.deleteOne({ key: roleIdentityKey(title) }).catch(() => {});
    const [role] = await rolesWithStats([doc.toObject()]);
    res.status(201).json({ role });
  }));

  app.put('/api/academy/roles/:roleId', wrap(async (req, res) => {
    const roleId = clip(req.params.roleId, 80);
    const role = await LearningRole.findOne({ roleId }).lean();
    if (!role) throw httpError(404, 'role_not_found', '角色不存在');
    const body = readBody(req);
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    const upd = { updatedAt: new Date() };
    if (has('title')) {
      const t = canonicalRoleTitle(body.title) || clip(body.title, 60);
      if (!t) throw bad('角色名称（title）不能为空', 'title_required');
      const others = await LearningRole.find({ roleId: { $ne: roleId } }, { roleId: 1, title: 1 }).lean();
      if (others.some((r) => roleIdentityKey(r.title) === roleIdentityKey(t))) {
        throw httpError(409, 'role_exists', '已存在相同目标岗位');
      }
      const oldKey = roleIdentityKey(role.title);
      const newKey = roleIdentityKey(t);
      if (oldKey && newKey !== oldKey && ['resume', 'education'].includes(role.source)) {
        await LearningRoleDismissal.updateOne(
          { key: oldKey },
          { $set: { key: oldKey, title: role.title || '', dismissedAt: new Date() } },
          { upsert: true },
        );
      }
      if (newKey) await LearningRoleDismissal.deleteOne({ key: newKey }).catch(() => {});
      upd.title = t;
    }
    if (has('city')) upd.city = clip(body.city, 40);
    if (has('level')) upd.level = clip(body.level, 30);
    if (has('notes')) upd.notes = clip(body.notes, 2000);
    if (has('skills')) upd.skills = normalizeSkills(body.skills, 20).slice(0, 18);
    const updated = await LearningRole.findOneAndUpdate({ roleId }, { $set: upd }, { new: true }).lean();
    const [out] = await rolesWithStats([updated]);
    res.json({ role: out });
  }));

  app.delete('/api/academy/roles/:roleId', wrap(async (req, res) => {
    const roleId = clip(req.params.roleId, 80);
    const role = await LearningRole.findOne({ roleId }).lean();
    if (!role) throw httpError(404, 'role_not_found', '角色不存在');
    const dismissKey = roleIdentityKey(role.title);
    if (dismissKey) {
      await LearningRoleDismissal.updateOne(
        { key: dismissKey },
        { $set: { key: dismissKey, title: role.title || '', dismissedAt: new Date() } },
        { upsert: true },
      );
    }
    const [c, l, q, a, p, j, _rs, an] = await Promise.all([
      LearningCourse.deleteMany({ roleId }),
      LearningLesson.deleteMany({ roleId }),
      LearningQuestion.deleteMany({ roleId }),
      LearningAttempt.deleteMany({ roleId }),
      LearningLessonProgress.deleteMany({ roleId }),
      LearningJob.deleteMany({ roleId }),
      LearningResearch.deleteMany({ roleId }),
      LearningAnalysis.deleteMany({ roleId }),
    ]);
    await LearningRole.deleteOne({ roleId });
    for (const [rid, jid] of [...activeRoleJobs.entries()]) {
      if (rid === roleId) activeRoleJobs.delete(rid);
    }
    res.json({
      ok: true,
      deleted: {
        courses: c.deletedCount || 0, lessons: l.deletedCount || 0, questions: q.deletedCount || 0,
        attempts: a.deletedCount || 0, progress: p.deletedCount || 0, jobs: j.deletedCount || 0,
        analyses: an.deletedCount || 0,
      },
    });
  }));

  // ==========================================================================
  // 课程 / 课时路由
  // ==========================================================================
  app.get('/api/academy/courses', wrap(async (req, res) => {
    const roleId = clip(req.query.roleId, 80);
    const filter = roleId ? { roleId } : {};
    const courses = await LearningCourse.find(filter).sort({ createdAt: 1 }).lean();
    res.json({ courses: await serializeCourses(courses) });
  }));

  app.get('/api/academy/courses/:courseId', wrap(async (req, res) => {
    const courseId = clip(req.params.courseId, 80);
    const course = await LearningCourse.findOne({ courseId }).lean();
    if (!course) throw httpError(404, 'course_not_found', '课程不存在');
    const lessons = await LearningLesson.find({ courseId }).sort({ order: 1, createdAt: 1 }).lean();
    const progresses = await LearningLessonProgress.find({ lessonId: { $in: lessons.map((l) => l.lessonId) } }).lean();
    const progByLesson = new Map(progresses.map((p) => [p.lessonId, p]));
    const [serialized] = await serializeCourses([course]);
    const lessonItems = lessons.map((l) => {
      const progress = mergeProgress(l.lessonId, progByLesson.get(l.lessonId));
      return {
        lessonId: l.lessonId,
        title: l.title || '',
        order: Number(l.order) || 0,
        estimatedMinutes: Number(l.estimatedMinutes) || 0,
        status: 'generated',
        progress,
      };
    });
    res.json({ course: serialized, lessons: lessonItems, sources: serialized.sources });
  }));

  app.delete('/api/academy/courses/:courseId', wrap(async (req, res) => {
    const courseId = clip(req.params.courseId, 80);
    const course = await LearningCourse.findOne({ courseId }).lean();
    if (!course) throw httpError(404, 'course_not_found', '课程不存在');
    const [l, q, p] = await Promise.all([
      LearningLesson.deleteMany({ courseId }),
      LearningQuestion.deleteMany({ courseId }),
      LearningLessonProgress.deleteMany({ courseId }),
    ]);
    await LearningCourse.deleteOne({ courseId });
    res.json({ ok: true, deleted: { course: 1, lessons: l.deletedCount || 0, questions: q.deletedCount || 0, progress: p.deletedCount || 0 } });
  }));

  app.get('/api/academy/lessons/:lessonId', wrap(async (req, res) => {
    const lessonId = clip(req.params.lessonId, 80);
    const lesson = await LearningLesson.findOne({ lessonId }).lean();
    if (!lesson) throw httpError(404, 'lesson_not_found', '课时不存在');
    const [questions, prog] = await Promise.all([
      LearningQuestion.find({ lessonId, active: { $ne: false } }).sort({ order: 1, createdAt: 1 }).lean(),
      LearningLessonProgress.findOne({ lessonId }).lean(),
    ]);
    const attMap = await latestAttemptsForQuestions(questions.map((q) => q.questionId));
    const withLastAttempt = (q) => {
      const clean = sanitizeQuestion(q);
      const att = attMap.get(String(q.questionId));
      if (!att) return clean;
      const snapshot = (att.resultSnapshot && typeof att.resultSnapshot === 'object' && !Array.isArray(att.resultSnapshot))
        ? att.resultSnapshot
        : fallbackResultSnapshot(q, att);
      clean.lastAttempt = {
        attemptId: att.attemptId || '',
        submittedAt: iso(att.submittedAt),
        userAnswer: att.userAnswer === undefined ? null : att.userAnswer,
        result: snapshot,
      };
      return clean;
    };
    const inClass = questions.filter((q) => q.phase === 'inClass').map(withLastAttempt);
    const afterClass = questions.filter((q) => q.phase === 'afterClass').map(withLastAttempt);
    const progress = mergeProgress(lessonId, prog);
    res.json({
      lesson: {
        lessonId: lesson.lessonId,
        courseId: lesson.courseId || '',
        roleId: lesson.roleId || '',
        title: lesson.title || '',
        order: Number(lesson.order) || 0,
        estimatedMinutes: Number(lesson.estimatedMinutes) || 0,
        objectives: Array.isArray(lesson.objectives) ? lesson.objectives : [],
        keyPoints: Array.isArray(lesson.keyPoints) ? lesson.keyPoints : [],
        sections: normalizeSections(lesson.sections),
        status: 'generated',
        progress,
        inClassExercises: inClass,
        afterClassExercises: afterClass,
        provider: lesson.provider || '',
        model: lesson.model || '',
        createdAt: iso(lesson.createdAt),
        updatedAt: iso(lesson.updatedAt),
      },
    });
  }));

  // ==========================================================================
  // 题库路由
  // ==========================================================================
  app.get('/api/academy/questions', wrap(async (req, res) => {
    const q = req.query || {};
    const filter = questionFilterFromQuery(q);
    const limit = int(q.limit, 50, 1, 200);
    const offset = int(q.offset, 0, 0, 1000000);
    const includeAnswers = ['1', 'true', 'yes'].includes(str(q.includeAnswers).toLowerCase());
    const [rows, total] = await Promise.all([
      LearningQuestion.find(filter).sort({ createdAt: -1, _id: -1 }).skip(offset).limit(limit).lean(),
      LearningQuestion.countDocuments(filter),
    ]);
    res.json({ questions: rows.map((r) => (includeAnswers ? fullQuestion(r) : sanitizeQuestion(r))), total });
  }));

  app.get('/api/academy/questions/summary', wrap(async (req, res) => {
    const q = req.query || {};
    const base = questionFilterFromQuery({ roleId: q.roleId, courseId: q.courseId, lessonId: q.lessonId, q: q.q });
    const rows = await LearningQuestion.find(base, { kind: 1, phase: 1, source: 1 }).lean();
    const byKind = {};
    const byPhase = {};
    const bySource = {};
    for (const r of rows) {
      const k = r.kind || 'unknown';
      const p = r.phase || 'practice';
      const s = r.source || 'manual';
      byKind[k] = (byKind[k] || 0) + 1;
      byPhase[p] = (byPhase[p] || 0) + 1;
      bySource[s] = (bySource[s] || 0) + 1;
    }
    res.json({ total: rows.length, byKind, byPhase, bySource });
  }));

  app.post('/api/academy/questions/batch', wrap(async (req, res) => {
    const body = readBody(req);
    const action = str(body.action).toLowerCase();
    if (!['delete', 'update'].includes(action)) throw bad('action 必须为 delete 或 update', 'invalid_action');
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map((x) => clip(x, 80)).filter(Boolean))].slice(0, 5000) : [];
    const mode = str(body.mode).toLowerCase() || (ids.length ? 'ids' : 'filter');
    let filter;
    if (mode === 'ids') {
      if (!ids.length) throw bad('请先选择题目', 'ids_required');
      filter = { questionId: { $in: ids } };
    } else if (mode === 'filter') {
      const f = (body.filter && typeof body.filter === 'object' && !Array.isArray(body.filter)) ? body.filter : {};
      const probe = questionFilterFromQuery(f);
      if (!Object.keys(probe).length) {
        if (body.all !== true) throw bad('请至少提供一个筛选条件，避免误操作全部题目', 'filter_required');
        filter = {};
      } else {
        filter = probe;
      }
    } else {
      throw bad('mode 必须为 ids 或 filter', 'invalid_mode');
    }
    const matched = await LearningQuestion.countDocuments(filter);
    if (!matched) return res.json({ ok: true, action, matched: 0, modified: 0 });
    if (action === 'delete') {
      const r = await LearningQuestion.deleteMany(filter);
      return res.json({ ok: true, action, matched, modified: r.deletedCount || 0, deleted: r.deletedCount || 0 });
    }
    const p = (body.patch && typeof body.patch === 'object' && !Array.isArray(body.patch)) ? body.patch : {};
    const has = (k) => Object.prototype.hasOwnProperty.call(p, k);
    const set = {};
    const addTags = [];
    if (has('difficulty')) {
      const v = normalizeDifficulty(p.difficulty);
      if (!v) throw bad('difficulty 必须为 easy / medium / hard', 'invalid_difficulty');
      set.difficulty = v;
    }
    if (has('phase')) {
      const v = str(p.phase);
      if (!PHASES.includes(v)) throw bad('phase 必须为 inClass / afterClass / practice', 'invalid_phase');
      set.phase = v;
    }
    if (has('points')) {
      const v = int(p.points, 0, 1, 100);
      if (!v) throw bad('points 必须为 1-100 的整数', 'invalid_points');
      set.points = v;
    }
    if (has('active')) set.active = p.active === true || p.active === 'true' || p.active === 1 || p.active === '1';
    if (has('skillTags')) set.skillTags = normalizeSkills(p.skillTags, 20).slice(0, 10);
    if (has('addSkillTags')) {
      const tags = normalizeSkills(p.addSkillTags, 20).slice(0, 10);
      if (tags.length) addTags.push(...tags);
    }
    if (!Object.keys(set).length && !addTags.length) throw bad('没有可更新的字段', 'empty_patch');
    set.updatedAt = new Date();
    const update = { $set: set };
    if (addTags.length) update.$addToSet = { skillTags: { $each: addTags } };
    const r = await LearningQuestion.updateMany(filter, update);
    res.json({ ok: true, action, matched, modified: r.modifiedCount || 0 });
  }));

  // ---- 技能专项练习 / 错题本 ----
  app.get('/api/academy/practice/skills', wrap(async (req, res) => {
    const roleId = clip(req.query && req.query.roleId, 80);
    const filter = { active: { $ne: false } };
    if (roleId) filter.roleId = roleId;
    const questions = await LearningQuestion.find(filter, { questionId: 1, skillTags: 1 }).lean();
    const attMap = await latestAttemptsForQuestions(questions.map((q) => q.questionId));
    const makeBucket = (name) => ({ name, total: 0, fresh: 0, attempted: 0, wrong: 0, correct: 0 });
    const add = (bucket, att) => {
      bucket.total += 1;
      if (att) {
        bucket.attempted += 1;
        if (att.correct === false) bucket.wrong += 1;
        else bucket.correct += 1;
      } else {
        bucket.fresh += 1;
      }
    };
    const skillMap = new Map();
    const overall = makeBucket('全部技能');
    for (const q of questions) {
      const rawTags = Array.isArray(q.skillTags) ? q.skillTags.map((x) => clip(x, 40)).filter(Boolean) : [];
      const uniqueTags = [];
      const seen = new Set();
      for (const tag of rawTags) {
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueTags.push(tag);
      }
      if (!uniqueTags.length) uniqueTags.push('综合');
      const att = attMap.get(String(q.questionId));
      add(overall, att);
      for (const tag of uniqueTags) {
        const key = tag.toLowerCase();
        if (!skillMap.has(key)) skillMap.set(key, makeBucket(tag));
        add(skillMap.get(key), att);
      }
    }
    const skills = [...skillMap.values()].sort((a, b) => (b.fresh - a.fresh) || (b.total - a.total) || a.name.localeCompare(b.name, 'zh-CN'));
    res.json({ roleId, skills, overall });
  }));

  app.post('/api/academy/practice/session', wrap(async (req, res) => {
    const body = readBody(req);
    const roleId = clip(body.roleId, 80);
    const rawCount = (body.count === undefined || body.count === null || body.count === '') ? 10 : Number(body.count);
    if (![5, 10, 15, 20].includes(rawCount)) throw bad('每次练习题数只能选择 5 / 10 / 15 / 20', 'invalid_count');
    const mode = str(body.mode).toLowerCase() || 'new';
    if (!['new', 'wrong'].includes(mode)) throw bad('mode 必须为 new 或 wrong', 'invalid_mode');
    const skillRaw = clip(body.skill, 60);
    const skill = skillRaw && !['all', '全部', '全部技能'].includes(skillRaw.toLowerCase()) ? skillRaw : '';
    const filter = { active: { $ne: false } };
    if (roleId) filter.roleId = roleId;
    let questions = await LearningQuestion.find(filter).lean();
    if (skill) {
      const skillKey = skill.toLowerCase();
      questions = questions.filter((q) => {
        const tags = (Array.isArray(q.skillTags) ? q.skillTags : []).map((t) => String(t).trim()).filter(Boolean);
        if (['综合', '未分类', '未标注'].includes(skillKey)) {
          return tags.length === 0 || tags.some((t) => t.toLowerCase() === skillKey);
        }
        return tags.some((t) => t.toLowerCase() === skillKey);
      });
    }
    const attMap = await latestAttemptsForQuestions(questions.map((q) => q.questionId));
    let pool;
    if (mode === 'new') {
      // 新题练习：排除所有已经作答过的题目
      pool = questions.filter((q) => !attMap.has(String(q.questionId)));
    } else {
      // 错题强化：只取最近一次作答仍错误的题目
      pool = questions.filter((q) => {
        const att = attMap.get(String(q.questionId));
        return att && att.correct === false;
      });
    }
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(i + 1);
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    const available = pool.length;
    const picked = pool.slice(0, rawCount);
    res.json({
      mode, skill: skill || '', roleId, requested: rawCount, returned: picked.length,
      available, truncated: picked.length < rawCount,
      questions: picked.map(sanitizeQuestion),
    });
  }));

  app.get('/api/academy/practice/wrongbook', wrap(async (req, res) => {
    const q = req.query || {};
    const roleId = clip(q.roleId, 80);
    const filter = { active: { $ne: false } };
    if (roleId) filter.roleId = roleId;
    const questions = await LearningQuestion.find(filter).lean();
    const attMap = await latestAttemptsForQuestions(questions.map((x) => x.questionId));
    const wrong = [];
    for (const item of questions) {
      const att = attMap.get(String(item.questionId));
      if (!att || att.correct !== false) continue;
      wrong.push({
        ...sanitizeQuestion(item),
        attempts: Number(att.attempts) || 0,
        lastAttempt: {
          attemptId: att.attemptId || '',
          userAnswer: att.userAnswer === undefined ? null : att.userAnswer,
          score: Number(att.score) || 0,
          submittedAt: iso(att.submittedAt),
        },
      });
    }
    wrong.sort((a, b) => new Date(b.lastAttempt.submittedAt || 0).getTime() - new Date(a.lastAttempt.submittedAt || 0).getTime());
    res.json({ roleId, total: wrong.length, questions: wrong });
  }));

  app.get('/api/academy/questions/:questionId', wrap(async (req, res) => {
    const questionId = clip(req.params.questionId, 80);
    const row = await LearningQuestion.findOne({ questionId }).lean();
    if (!row) throw httpError(404, 'question_not_found', '题目不存在');
    const includeAnswers = ['1', 'true', 'yes'].includes(str(req.query.includeAnswers).toLowerCase());
    res.json({ question: includeAnswers ? fullQuestion(row) : sanitizeQuestion(row) });
  }));

  app.post('/api/academy/questions', wrap(async (req, res) => {
    const body = readBody(req);
    const fields = normalizeQuestionFields(body, { sourceDefault: 'manual' });
    if (fields.roleId) {
      const roleExists = await LearningRole.exists({ roleId: fields.roleId });
      if (!roleExists) throw bad('roleId 对应的角色不存在', 'role_not_found');
    }
    const now = new Date();
    const doc = {
      questionId: crypto.randomUUID(), ...fields,
      stemHash: hashStem(fields.stem), createdAt: now, updatedAt: now,
    };
    await LearningQuestion.create(doc);
    res.status(201).json({ question: fullQuestion(doc) });
  }));

  app.put('/api/academy/questions/:questionId', wrap(async (req, res) => {
    const questionId = clip(req.params.questionId, 80);
    const existing = await LearningQuestion.findOne({ questionId }).lean();
    if (!existing) throw httpError(404, 'question_not_found', '题目不存在');
    const body = readBody(req);
    const merged = { ...existing };
    const editable = ['kind', 'stem', 'options', 'answer', 'explanation', 'referenceAnswer', 'keywords', 'language', 'starterCode', 'tests', 'codeSolution', 'difficulty', 'skillTags', 'points', 'order', 'roleId', 'courseId', 'lessonId', 'phase', 'source', 'active', 'sourceUrl', 'sourceRepo', 'sourceStars', 'sourceLicense'];
    for (const k of editable) {
      if (Object.prototype.hasOwnProperty.call(body, k)) merged[k] = body[k];
    }
    const fields = normalizeQuestionFields(merged, { sourceDefault: existing.source || 'manual' });
    if (fields.roleId && fields.roleId !== (existing.roleId || '')) {
      const roleExists = await LearningRole.exists({ roleId: fields.roleId });
      if (!roleExists) throw bad('roleId 对应的角色不存在', 'role_not_found');
    }
    const updated = await LearningQuestion.findOneAndUpdate(
      { questionId },
      { $set: { ...fields, stemHash: hashStem(fields.stem), updatedAt: new Date() } },
      { new: true },
    ).lean();
    res.json({ question: fullQuestion(updated) });
  }));

  app.delete('/api/academy/questions/:questionId', wrap(async (req, res) => {
    const questionId = clip(req.params.questionId, 80);
    const r = await LearningQuestion.deleteOne({ questionId });
    if (!r.deletedCount) throw httpError(404, 'question_not_found', '题目不存在');
    await LearningAnalysis.deleteMany({ questionId });
    res.json({ ok: true, deleted: { question: 1 } });
  }));

  // ---- 作答提交（确定性判分） ----
  app.post('/api/academy/questions/:questionId/attempt', wrap(async (req, res) => {
    const body = readBody(req);
    const questionId = clip(req.params.questionId, 80);
    const q = await LearningQuestion.findOne({ questionId }).lean();
    if (!q) throw httpError(404, 'question_not_found', '题目不存在或已被删除');
    if (q.active === false) throw bad('该题目已停用，无法作答', 'question_inactive');
    const kind = q.kind;

    let userAnswer;
    let code = '';
    if (kind === 'code') {
      code = typeof body.code === 'string' ? body.code : (typeof body.answer === 'string' ? body.answer : '');
      if (!code.trim()) throw bad('请提交代码（code）后再作答', 'missing_code');
      if (code.length > MAX_CODE_CHARS) throw bad(`代码过长（最多 ${MAX_CODE_CHARS} 字符）`, 'code_too_long');
      code = code.replace(/\r\n?/g, '\n');
      userAnswer = code;
    } else {
      if (body.answer === undefined || body.answer === null) throw bad('请提交答案（answer）', 'missing_answer');
      userAnswer = body.answer;
    }
    const durationMs = Math.round(num(body.durationMs, 0, 0, 24 * 3600 * 1000));
    const lessonId = clip(body.lessonId, 80) || q.lessonId || '';
    const phase = PHASES.includes(body.phase) ? body.phase : (PHASES.includes(q.phase) ? q.phase : 'practice');
    const scope = clip(body.scope, 40) || (lessonId ? 'lesson' : 'practice');

    const graded = kind === 'short' ? await gradeShortWithModel(q, userAnswer) : await gradeAnswer(q, userAnswer, code);
    const resultSnapshot = attemptResultSnapshot(q, graded);
    const now = new Date();
    const attemptDoc = {
      attemptId: crypto.randomUUID(),
      questionId: q.questionId,
      roleId: q.roleId || '',
      courseId: q.courseId || '',
      lessonId,
      skillTags: Array.isArray(q.skillTags) ? q.skillTags : [],
      kind,
      difficulty: DIFFICULTIES.includes(q.difficulty) ? q.difficulty : 'medium',
      correct: !!graded.correct,
      score: round4(graded.score),
      durationMs,
      phase,
      scope,
      userAnswer: typeof userAnswer === 'string' ? userAnswer.slice(0, MAX_CODE_CHARS) : userAnswer,
      resultSnapshot,
      grading: graded.grading || null,
      stem: clip(q.stem, 500),
      weekKey: getWeekKey(now),
      submittedAt: now,
    };
    await LearningAttempt.create(attemptDoc);

    let progress = null;
    if (lessonId) {
      try { progress = await updateLessonProgress(lessonId); } catch (e) { console.error('[academy] update lesson progress failed:', errMsg(e)); }
    }

    const out = {
      correct: attemptDoc.correct,
      score: attemptDoc.score,
      userAnswer: graded.userAnswer,
      answer: graded.answer === undefined ? null : graded.answer,
      explanation: q.explanation || '',
      submittedAt: now.toISOString(),
      attemptId: attemptDoc.attemptId,
    };
    if (graded.referenceAnswer !== undefined) out.referenceAnswer = graded.referenceAnswer;
    if (graded.keywords !== undefined) out.keywords = graded.keywords;
    if (graded.matchedKeywords !== undefined) out.matchedKeywords = graded.matchedKeywords;
    if (graded.missingKeywords !== undefined) out.missingKeywords = graded.missingKeywords;
    if (graded.testResults !== undefined) out.testResults = graded.testResults;
    if (graded.blankResults !== undefined) out.blankResults = graded.blankResults;
    if (graded.grading !== undefined) out.grading = graded.grading;
    if (progress) out.progress = progress;
    res.json(out);
  }));

  // ---- 错题 AI 解析（默认本地模型优先，失败/不合规时回落 DeepSeek，并按作答缓存） ----
  app.post('/api/academy/questions/:questionId/analysis', wrap(async (req, res) => {
    const body = readBody(req);
    const questionId = clip(req.params.questionId, 80);
    const q = await LearningQuestion.findOne({ questionId }).lean();
    if (!q) throw httpError(404, 'question_not_found', '题目不存在或已被删除');
    const attempt = await LearningAttempt.findOne({ questionId }).sort({ submittedAt: -1, _id: -1 }).lean();
    if (!attempt) throw bad('这道题还没有作答记录，无法生成错题解析', 'no_attempt');
    if (attempt.correct) throw bad('这道题最近一次已经答对，不在错题本中，无需生成错题解析', 'not_wrong');
    const force = parseBool(body.force);
    const cached = await LearningAnalysis.findOne({ analysisKey: attempt.attemptId }).lean();
    if (cached && cached.analysis && !force) {
      res.json({ analysis: cached.analysis, provider: cached.provider || '', model: cached.model || '', cached: true, attemptId: attempt.attemptId, questionId });
      return;
    }
    const providerRaw = str(body.provider).toLowerCase() || 'auto';
    if (body.provider !== undefined && body.provider !== '' && !['auto', 'local', 'deepseek'].includes(providerRaw)) {
      throw bad('provider 必须为 auto / local / deepseek 之一', 'invalid_provider');
    }
    const provider = ['local', 'deepseek'].includes(providerRaw) ? providerRaw : 'auto';
    const role = q.roleId ? await LearningRole.findOne({ roleId: q.roleId }, { title: 1 }).lean() : null;
    const prompt = buildWrongAnalysisPrompt(role && role.title, q, attempt);
    try {
      const result = await callLLM(
        'analysis', provider, prompt,
        {
          maxTokens: int(process.env.ACADEMY_ANALYSIS_MAX_TOKENS, 1500, 400, 4000),
          timeoutMs: int(process.env.ACADEMY_ANALYSIS_TIMEOUT_MS, 60000, 5000, 180000),
          numCtx: 8192, numPredict: int(process.env.ACADEMY_ANALYSIS_NUM_PREDICT, 900, 300, 2500),
          localTimeoutMs: int(process.env.ACADEMY_ANALYSIS_LOCAL_TIMEOUT_MS, 120000, 5000, 300000),
        },
        (data) => normalizeWrongAnalysis(data),
        () => {},
      );
      const now = new Date();
      await LearningAnalysis.updateOne(
        { analysisKey: attempt.attemptId },
        {
          $set: {
            analysisKey: attempt.attemptId, attemptId: attempt.attemptId, questionId,
            roleId: q.roleId || '', provider: result.provider, model: result.model,
            analysis: result.data, updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
      res.json({ analysis: result.data, provider: result.provider, model: result.model, cached: false, attemptId: attempt.attemptId, questionId });
    } catch (e) {
      throw httpError(503, 'analysis_failed', '错题解析生成失败，请稍后重试：' + clip(errMsg(e), 220));
    }
  }));

  // ==========================================================================
  // 生成任务路由
  // ==========================================================================
  app.post('/api/academy/ask', wrap(async (req, res) => {
    const body = readBody(req);
    const userQuestion = rawText(body.question, 800);
    if (!userQuestion) throw bad('请输入你想问的问题', 'question_required');
    const questionId = clip(body.questionId, 80);
    const lessonId = clip(body.lessonId, 80);
    let roleId = clip(body.roleId, 80);
    let context = '';
    if (questionId) {
      const q = await LearningQuestion.findOne({ questionId }).lean();
      if (!q) throw httpError(404, 'question_not_found', '题目不存在');
      if (!roleId && q.roleId) roleId = q.roleId;
      const options = Array.isArray(q.options) && q.options.length
        ? '\n选项：' + q.options.map((o) => `${o.key}. ${o.text}`).join('；') : '';
      const ref = q.kind === 'code'
        ? `\n参考代码：${q.codeSolution || q.referenceAnswer || ''}`
        : `\n参考答案：${q.answer && typeof q.answer === 'object' ? JSON.stringify(q.answer) : String(q.answer ?? q.referenceAnswer ?? '')}`;
      context = `[题目类型：${q.kind || ''}]\n题目：${q.stem || ''}${options}${ref}\n解析：${q.explanation || ''}\n知识点标签：${(Array.isArray(q.skillTags) ? q.skillTags : []).join('、')}`;
    } else if (lessonId) {
      const lesson = await LearningLesson.findOne({ lessonId }).lean();
      if (!lesson) throw httpError(404, 'lesson_not_found', '课时不存在');
      if (!roleId && lesson.roleId) roleId = lesson.roleId;
      const sections = (Array.isArray(lesson.sections) ? lesson.sections : [])
        .map((s) => `【${s && s.heading ? s.heading : ''}】${clip(s && s.body, 1800)}`).join('\n').slice(0, 4500);
      context = `[课时] ${lesson.title || ''}\n学习目标：${(Array.isArray(lesson.objectives) ? lesson.objectives : []).join('；')}\n关键要点：${(Array.isArray(lesson.keyPoints) ? lesson.keyPoints : []).join('；')}\n正文摘录：\n${sections}`;
    } else {
      throw bad('请提供题目或课时的上下文（questionId / lessonId）', 'context_required');
    }
    if (roleId) {
      const role = await LearningRole.findOne({ roleId }, { title: 1 }).lean();
      if (role && role.title) context = `目标岗位：${role.title}\n` + context;
    }
    const providerRaw = str(body.provider).toLowerCase() || 'auto';
    if (body.provider !== undefined && body.provider !== '' && !['auto', 'deepseek', 'local'].includes(providerRaw)) {
      throw bad('provider 必须为 auto / deepseek / local 之一', 'invalid_provider');
    }
    const provider = ['deepseek', 'local'].includes(providerRaw) ? providerRaw : 'auto';
    try {
      const result = await callLLM(
        'ask', provider, buildAskPrompt(context, userQuestion),
        {
          maxTokens: int(process.env.ACADEMY_ASK_MAX_TOKENS, 1200, 200, 4000),
          timeoutMs: int(process.env.ACADEMY_ASK_TIMEOUT_MS, 60000, 5000, 180000),
          numCtx: 4096, numPredict: 900,
          localTimeoutMs: int(process.env.ACADEMY_ASK_LOCAL_TIMEOUT_MS, 60000, 5000, 300000),
        },
        (data) => {
          const ans = rawText(data && (data.answer !== undefined ? data.answer : (data.content !== undefined ? data.content : data.text)), 6000);
          return ans ? { answer: ans } : null;
        },
      );
      res.json({ answer: result.data.answer, provider: result.provider, model: result.model });
    } catch (e) {
      throw httpError(503, 'ask_failed', 'AI 暂时无法回答，请稍后重试：' + clip(errMsg(e), 120));
    }
  }));

  app.post('/api/academy/roles/:roleId/generate', wrap(async (req, res) => {
    const body = readBody(req);
    const roleId = clip(req.params.roleId, 80);
    const existingJobId = activeRoleJobs.get(roleId);
    if (existingJobId) {
      res.status(409).json({ error: 'already_running', jobId: existingJobId, message: '该角色已有生成任务在进行中，请稍候' });
      return;
    }
    const role = await LearningRole.findOne({ roleId }).lean();
    if (!role) throw httpError(404, 'role_not_found', '角色不存在');
    const kindRaw = str(body.kind).toLowerCase() || 'all';
    const allowedKinds = ['all', 'course', 'questions', 'more_questions', 'more_lessons'];
    if (body.kind !== undefined && body.kind !== '' && !allowedKinds.includes(kindRaw)) {
      throw bad('kind 必须为 all / course / questions / more_questions / more_lessons 之一', 'invalid_kind');
    }
    const kind = allowedKinds.includes(kindRaw) ? kindRaw : 'all';
    const force = parseBool(body.force);
    const lessonCount = int(body.lessonCount, kind === 'more_lessons' ? 2 : 4, 1, kind === 'more_lessons' ? 6 : 12);
    const hasDifficulty = body.difficulty !== undefined && body.difficulty !== null && body.difficulty !== '';
    const difficultyRaw = hasDifficulty ? normalizeDifficulty(body.difficulty) : 'medium';
    if (hasDifficulty && !difficultyRaw) throw bad('difficulty 必须为 easy / medium / hard 或 初级 / 中级 / 高级', 'invalid_difficulty');
    const difficulty = difficultyRaw || 'medium';
    const providerRaw = str(body.provider).toLowerCase() || 'auto';
    if (body.provider !== undefined && body.provider !== '' && !['auto', 'deepseek', 'local'].includes(providerRaw)) {
      throw bad('provider 必须为 auto / deepseek / local 之一', 'invalid_provider');
    }
    const provider = ['auto', 'deepseek', 'local'].includes(providerRaw) ? providerRaw : 'auto';
    const targetCourseId = clip(body.courseId, 80);
    const focusSkill = kind === 'more_questions' ? clip(body.skill, 40) : '';
    let focusKind = '';
    if (body.questionKind !== undefined && body.questionKind !== null && body.questionKind !== '') {
      focusKind = normalizeKind(body.questionKind);
      if (!focusKind) throw bad('questionKind 必须为 single / multiple / truefalse / fillblank / short / code 之一', 'invalid_question_kind');
    }
    if (kind !== 'more_questions') focusKind = '';
    if (kind === 'more_lessons' && targetCourseId) {
      const targetCourse = await LearningCourse.findOne({ courseId: targetCourseId, roleId }).lean();
      if (!targetCourse) throw httpError(404, 'course_not_found', '课程不存在或不属于当前岗位');
    }
    await ensureCourseIndexes();

    // 先同步占位，避免同一角色的并发请求同时通过检查
    const lockId = crypto.randomUUID();
    activeRoleJobs.set(roleId, lockId);
    try {
      // 进程重启后遗留的 running 任务标记为中断
      await LearningJob.updateMany(
        { roleId, status: 'running', jobId: { $ne: lockId } },
        { $set: { status: 'error', phase: 'error', error: '任务已中断（服务重启或超时）', message: '任务已中断', updatedAt: new Date() } },
      );
      const jobId = crypto.randomUUID();
      activeRoleJobs.set(roleId, jobId);
      const now = new Date();
      await LearningJob.create({
        jobId, roleId, kind, status: 'running', phase: 'queued', message: '任务已创建，等待开始',
        progress: { current: 0, total: 0, percent: 0 }, logs: [], error: '', result: null,
        options: { force, lessonCount, provider, difficulty, courseId: targetCourseId, skill: focusSkill, questionKind: focusKind }, createdAt: now, updatedAt: now,
      });
      setImmediate(() => {
        Promise.resolve()
          .then(() => runJob(jobId))
          .catch((e) => console.error('[academy] job crashed:', errMsg(e)))
          .finally(() => { if (activeRoleJobs.get(roleId) === jobId) activeRoleJobs.delete(roleId); });
      });
      res.json({ jobId });
    } catch (e) {
      if (activeRoleJobs.get(roleId) === lockId) activeRoleJobs.delete(roleId);
      throw e;
    }
  }));

  app.get('/api/academy/jobs/:jobId', wrap(async (req, res) => {
    const jobId = clip(req.params.jobId, 80);
    let job = await LearningJob.findOne({ jobId }).lean();
    if (!job) throw httpError(404, 'job_not_found', '任务不存在');
    if (job.status === 'running' && activeRoleJobs.get(job.roleId) !== jobId) {
      await LearningJob.updateOne(
        { jobId, status: 'running' },
        { $set: { status: 'error', phase: 'error', error: '任务已中断（服务重启或异常退出）', message: '任务已中断', updatedAt: new Date() } },
      );
      job = await LearningJob.findOne({ jobId }).lean();
    }
    res.json({ job: serializeJob(job) });
  }));

  // ==========================================================================
  // 仪表盘（动态能力评估）
  // ==========================================================================
  app.get('/api/academy/dashboard', wrap(async (req, res) => {
    const roleId = clip(req.query.roleId, 80);
    const now = new Date();
    const nowMs = now.getTime();
    const [allRoles, allAttempts, allQuestions] = await Promise.all([
      LearningRole.find({}).sort({ createdAt: 1 }).lean(),
      LearningAttempt.find({}, { attemptId: 1, questionId: 1, roleId: 1, correct: 1, score: 1, difficulty: 1, skillTags: 1, kind: 1, stem: 1, submittedAt: 1 }).lean(),
      LearningQuestion.find({ active: { $ne: false } }, { roleId: 1, skillTags: 1, stem: 1 }).lean(),
    ]);
    const roles = roleId ? allRoles.filter((r) => r.roleId === roleId) : allRoles;
    const roleIds = new Set(roles.map((r) => r.roleId));
    const attempts = roleId ? allAttempts.filter((a) => a.roleId === roleId) : allAttempts;
    const questions = roleId ? allQuestions.filter((q) => roleIds.has(q.roleId)) : allQuestions;

    const todayKey = localDateKey(now);
    const currentWeekKey = getWeekKey(now);
    const studyDaySet = new Set();
    let todayAttempts = 0;
    let weekAttempts = 0;
    for (const a of attempts) {
      const d = new Date(a.submittedAt);
      const dk = localDateKey(d);
      studyDaySet.add(dk);
      if (dk === todayKey) todayAttempts += 1;
      if (getWeekKey(d) === currentWeekKey) weekAttempts += 1;
    }
    const overallAbility = abilityStats(attempts, nowMs);
    const stats = {
      roles: roles.length,
      questions: questions.length,
      attempts: attempts.length,
      accuracy: accuracyPercent(attempts),
      studyDays: studyDaySet.size,
      todayAttempts,
      weekAttempts,
      practicedQuestions: overallAbility.questions,
      abilityMastery: overallAbility.mastery,
      abilityLevel: overallAbility.level,
      abilityConfidence: overallAbility.confidence,
    };

    const attemptsByRole = new Map();
    for (const a of attempts) {
      const k = a.roleId || '';
      if (!attemptsByRole.has(k)) attemptsByRole.set(k, []);
      attemptsByRole.get(k).push(a);
    }
    const roleSummaries = roles.map((r) => {
      const as = attemptsByRole.get(r.roleId) || [];
      const st = abilityStats(as, nowMs);
      return {
        roleId: r.roleId, title: r.title || '', attempts: as.length, questions: st.questions,
        accuracy: st.accuracy, mastery: st.mastery, level: st.level, confidence: st.confidence,
      };
    });

    const skillMap = new Map(); // lower -> display
    const addSkill = (name) => {
      const s = clip(name, 40);
      if (!s) return;
      const k = s.toLowerCase();
      if (!skillMap.has(k)) skillMap.set(k, s);
    };
    for (const r of roles) for (const s of (Array.isArray(r.skills) ? r.skills : [])) addSkill(s);
    for (const q of questions) for (const s of (Array.isArray(q.skillTags) ? q.skillTags : [])) addSkill(s);
    for (const a of attempts) for (const s of (Array.isArray(a.skillTags) ? a.skillTags : [])) addSkill(s);

    const skills = [];
    for (const [k, name] of skillMap) {
      const sk = attempts.filter((a) => (Array.isArray(a.skillTags) ? a.skillTags : []).some((t) => String(t).toLowerCase() === k));
      const st = abilityStats(sk, nowMs);
      skills.push({
        name, ...st,
        trend: skillTrend(sk, nowMs),
      });
    }
    skills.sort((a, b) => (b.questions - a.questions) || (b.mastery - a.mastery) || a.name.localeCompare(b.name, 'zh'));

    const dailyMap = new Map();
    for (let i = 13; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = localDateKey(d);
      dailyMap.set(key, { date: key, attempts: 0, correct: 0, accuracy: 0 });
    }
    for (const a of attempts) {
      const row = dailyMap.get(localDateKey(new Date(a.submittedAt)));
      if (row) {
        row.attempts += 1;
        if (a.correct) row.correct += 1;
      }
    }
    const daily = [...dailyMap.values()].map((r) => ({ date: r.date, attempts: r.attempts, correct: r.correct, accuracy: r.attempts ? Math.round(100 * r.correct / r.attempts) : 0 }));

    const stemMap = new Map();
    for (const q of allQuestions) stemMap.set(q.questionId, q.stem || '');
    const recent = [...attempts].sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()).slice(0, 12);
    const recentAttempts = recent.map((a) => ({
      attemptId: a.attemptId || '',
      questionId: a.questionId,
      stem: clip(a.stem || stemMap.get(a.questionId) || '', 300),
      kind: a.kind || '',
      correct: !!a.correct,
      score: Number(a.score) || 0,
      roleId: a.roleId || '',
      submittedAt: iso(a.submittedAt),
    }));

    const weakSkills = skills
      .filter((s) => s.questions > 0 && s.mastery < 60)
      .sort((a, b) => (a.mastery - b.mastery) || (b.questions - a.questions))
      .slice(0, 6)
      .map((s) => s.name);

    const reportDoc = await LearningWeeklyReport.findOne({ weekKey: currentWeekKey }).lean();
    const attemptsByRoleAll = new Map();
    for (const a of allAttempts) {
      const k = a.roleId || '';
      if (!attemptsByRoleAll.has(k)) attemptsByRoleAll.set(k, []);
      attemptsByRoleAll.get(k).push(a);
    }
    const battleRoles = allRoles.map((r) => battleMetricsForRole(r, attemptsByRoleAll.get(r.roleId) || [], nowMs))
      .sort((a, b) => (b.power - a.power) || (b.attempts - a.attempts));
    res.json({
      stats, roles: roleSummaries, skills, daily, recentAttempts, weakSkills,
      battle: { roles: battleRoles },
      weeklyReport: reportDoc ? serializeReport(reportDoc) : null,
    });
  }));

  // ==========================================================================
  // 周报路由
  // ==========================================================================
  app.get('/api/academy/reports/weekly', wrap(async (req, res) => {
    const weekParam = str(req.query.week);
    let weekKey = null;
    if (weekParam) {
      weekKey = normalizeWeekKey(weekParam);
      if (!weekKey) throw bad('周标识格式不正确，应为 YYYY-Www（如 2026-W53）', 'invalid_week');
    }
    const currentKey = getWeekKey(new Date());
    let report = null;
    if (weekKey) {
      report = await LearningWeeklyReport.findOne({ weekKey }).lean();
    } else {
      report = await LearningWeeklyReport.findOne({ weekKey: currentKey }).lean();
      if (!report) report = await LearningWeeklyReport.findOne({}).sort({ weekStart: -1, createdAt: -1 }).lean();
    }
    const rows = await LearningWeeklyReport.find({}).sort({ weekStart: -1, createdAt: -1 }).limit(200).lean();
    res.json({ report: report ? serializeReport(report) : null, reports: rows.map(reportSummary) });
  }));

  app.post('/api/academy/reports/weekly', wrap(async (req, res) => {
    const body = readBody(req);
    const weekParam = str(body.week);
    let weekKey;
    if (weekParam) {
      weekKey = normalizeWeekKey(weekParam);
      if (!weekKey) throw bad('周标识格式不正确，应为 YYYY-Www（如 2026-W53）', 'invalid_week');
    } else {
      weekKey = getWeekKey(new Date());
    }
    const force = parseBool(body.force);
    const providerRaw = str(body.provider).toLowerCase() || 'auto';
    if (body.provider !== undefined && body.provider !== '' && !['auto', 'deepseek', 'local'].includes(providerRaw)) {
      throw bad('provider 必须为 auto / deepseek / local 之一', 'invalid_provider');
    }
    const requestedProvider = ['deepseek', 'local'].includes(providerRaw) ? providerRaw : 'auto';

    const existing = await LearningWeeklyReport.findOne({ weekKey }).lean();
    if (existing && !force) {
      res.json({ report: serializeReport(existing), cached: true });
      return;
    }
    const range = weekRange(weekKey);
    const attempts = await LearningAttempt.find({ submittedAt: { $gte: range.start, $lt: range.end } }).lean();
    if (!attempts.length) {
      throw httpError(400, 'no_attempts', `${weekKey} 这一周还没有练习记录，先完成一些题目再生成周报吧。`);
    }
    const stats = await buildWeeklyStats(attempts);
    const rule = ruleBasedReport(stats, weekKey);
    let content = null;
    let providerUsed = 'rule';
    let modelUsed = 'rule-engine';
    let fallbackNote = '';
    try {
      const prompt = buildWeeklyPrompt(stats, weekKey);
      const resLLM = await callLLM(
        'weekly', requestedProvider, prompt,
        {
          maxTokens: int(process.env.ACADEMY_REPORT_MAX_TOKENS, 1200, 400, 4000),
          timeoutMs: int(process.env.ACADEMY_REPORT_TIMEOUT_MS, 60000, 5000, 300000),
          numCtx: 4096, numPredict: 900,
          localTimeoutMs: int(process.env.ACADEMY_REPORT_LOCAL_TIMEOUT_MS, 90000, 5000, 600000),
        },
        (data) => normalizeReportContent(data),
        (line) => console.log('[academy] ' + line),
      );
      const c = resLLM.data;
      content = {
        summary: c.summary || rule.summary,
        strengths: c.strengths.length ? c.strengths : rule.strengths,
        improvements: c.improvements.length ? c.improvements : rule.improvements,
        nextWeekPlan: c.nextWeekPlan.length ? c.nextWeekPlan : rule.nextWeekPlan,
        encouragement: c.encouragement || rule.encouragement,
      };
      providerUsed = resLLM.provider;
      modelUsed = resLLM.model;
    } catch (e) {
      fallbackNote = clip(errMsg(e), 300);
      console.warn('[academy] weekly report LLM unavailable, fallback to rule:', fallbackNote);
      content = rule;
      providerUsed = 'rule';
      modelUsed = 'rule-engine';
    }

    const now = new Date();
    const doc = {
      reportId: (existing && existing.reportId) || crypto.randomUUID(),
      weekKey,
      weekStart: range.start,
      weekEnd: range.end,
      provider: providerUsed,
      model: modelUsed,
      stats,
      summary: content.summary,
      strengths: content.strengths,
      improvements: content.improvements,
      nextWeekPlan: content.nextWeekPlan,
      encouragement: content.encouragement,
      createdAt: now,
      updatedAt: now,
    };
    let saved = null;
    try {
      saved = await LearningWeeklyReport.findOneAndUpdate({ weekKey }, { $set: doc }, { upsert: true, new: true }).lean();
    } catch (e) {
      if (e && e.code === 11000) saved = await LearningWeeklyReport.findOne({ weekKey }).lean();
      else throw e;
    }
    if (!saved) saved = await LearningWeeklyReport.findOne({ weekKey }).lean();
    const out = { report: serializeReport(saved), cached: false };
    if (fallbackNote) out.note = '大模型生成失败，已使用规则生成周报';
    res.json(out);
  }));

  // 请求体 JSON 解析失败（express.json 抛出的错误发生在路由之前）统一转为 JSON 错误响应；
  // 其他错误继续交给后续错误处理器 / Express 默认处理。
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      if (!res.headersSent) res.status(400).json({ error: 'invalid_json', message: '请求体不是合法的 JSON' });
      return;
    }
    if (err && err.type === 'entity.too.large') {
      if (!res.headersSent) res.status(413).json({ error: 'body_too_large', message: '请求体过大' });
      return;
    }
    next(err);
  });
}

// 便于单元测试与排查导出内部纯函数（不属于路由契约）
export const __academyInternals = {
  getWeekKey, weekRange, normalizeWeekKey, normalizeQuestionFields, normalizeGeneratedExercise,
  sanitizeQuestion, fullQuestion, gradeAnswer, weightedMastery, latestAttemptsByQuestion, abilityStats, skillLevel, skillTrend,
  normalizeOutput, shortSimilarity, normalizeOutline, normalizeLessonContent, normalizeReportContent,
  ruleBasedReport, defaultSkillsForRole, extractSkillsFromText, deriveRoleTitles, stripHtml,
  providerChain, accuracyPercent, normalizeTF, normalizeKind, normalizeTests, normalizeOptions,
  canonicalRoleTitle, roleIdentityKey, inferEnglishRole, inferRoadmapIds, roadmapSkillHints,
  extractQAsFromMarkdown, deriveQuestionKeywords, researchGitHub,
  parseDegreeLevel, extractEducationEntries, deriveEducationRoleSuggestions,
  rolePrefersCode, preferredCodeLanguage, lessonCodePolicy, codePromptSpec,
  buildLessonPrompt, buildBankPrompt, buildCodeQuestionPrompt,
  buildShortGradePrompt, normalizeShortGrade, attemptResultSnapshot, fallbackResultSnapshot,
  extractArticleQA, extractLydiaChoiceQuestions, fetchLicensedQuestionBanks, isAllowedContentLicense,
  countFillBlanks, normalizeBlankValue, questionFilterFromQuery,
  battleMetricsForRole, battleRank,
  suggestSkillsByRules, buildSkillSuggestionPrompt,
  normalizeWrongAnalysis, buildWrongAnalysisPrompt,
};
