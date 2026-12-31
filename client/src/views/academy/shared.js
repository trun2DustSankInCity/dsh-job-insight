// 能力学院前端共享常量与小工具。
// 说明：这里只做展示层归一化；答案判定全部由后端完成。

export const QUESTION_KINDS = [
  { value: 'single', label: '单选题' },
  { value: 'multiple', label: '多选题' },
  { value: 'truefalse', label: '判断题' },
  { value: 'fillblank', label: '填空题' },
  { value: 'short', label: '简答题' },
  { value: 'code', label: '编程题' },
];

// 与后端约定的练习阶段筛选值：inClass 课内 / afterClass 课后 / practice 刷题
export const PHASE_OPTIONS = [
  { value: 'inClass', label: '课内练习' },
  { value: 'afterClass', label: '课后练习' },
  { value: 'practice', label: '刷题练习' },
];

// 与后端约定的题目来源
export const SOURCE_OPTIONS = [
  { value: 'generated', label: 'AI 生成' },
  { value: 'web', label: '网页来源' },
  { value: 'manual', label: '手动添加' },
  { value: 'github', label: 'GitHub 开源' },
];

export const KIND_LABELS = {
  single: '单选题',
  multiple: '多选题',
  truefalse: '判断题',
  fillblank: '填空题',
  short: '简答题',
  code: '编程题',
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] || (kind ? String(kind) : '题目');
}

const PHASE_LABELS = {
  inClass: '课内练习',
  afterClass: '课后练习',
  in_class: '课内练习',
  after_class: '课后练习',
  'in-class': '课内练习',
  'after-class': '课后练习',
  class: '课内练习',
  practice: '刷题练习',
  lesson: '课时练习',
};

export function phaseLabel(phase) {
  if (!phase) return '—';
  return PHASE_LABELS[phase] || String(phase);
}

export function difficultyLabel(d) {
  if (d === null || d === undefined || d === '') return '';
  const key = String(d).trim().toLowerCase();
  const map = {
    easy: '初级', beginner: '初级', basic: '初级', '1': '初级',
    medium: '中级', intermediate: '中级', normal: '中级', '2': '中级',
    hard: '高级', advanced: '高级', difficult: '高级', '3': '高级',
  };
  return map[key] || String(d);
}

export function levelLabel(level) {
  if (level === null || level === undefined || level === '') return '待评估';
  const key = String(level).trim().toLowerCase();
  const map = {
    weak: '薄弱', beginner: '入门', basic: '基础', elementary: '基础',
    intermediate: '进阶', medium: '进阶', advanced: '熟练', strong: '熟练',
    proficient: '熟练', expert: '精通', master: '精通',
  };
  return map[key] || String(level);
}

export function levelTone(level) {
  const key = String(level || '').trim().toLowerCase();
  if (['weak'].includes(key)) return 'warn';
  if (['beginner', 'basic', 'elementary'].includes(key)) return 'gray';
  if (['intermediate', 'medium'].includes(key)) return '';
  if (['advanced', 'strong', 'proficient', 'expert', 'master'].includes(key)) return 'green';
  return 'gray';
}

export function courseStatusLabel(status) {
  if (!status) return '未开始';
  const key = String(status).trim().toLowerCase();
  const map = {
    ready: '已就绪', partial: '部分完成', done: '已完成', completed: '已完成', active: '已就绪',
    published: '已发布', draft: '草稿', pending: '待生成', queued: '排队中',
    generating: '生成中', running: '生成中', error: '生成失败', failed: '生成失败',
  };
  return map[key] || String(status);
}

export function lessonStatusLabel(status) {
  if (!status) return '未生成';
  const key = String(status).trim().toLowerCase();
  const map = {
    generated: '已生成', skipped: '已跳过', missing: '未生成',
    completed: '已完成', done: '已完成', finished: '已完成',
    in_progress: '学习中', inprogress: '学习中', started: '学习中', active: '学习中',
    not_started: '未开始', notstarted: '未开始', pending: '未开始', todo: '未开始',
  };
  return map[key] || String(status);
}

export function statusTone(status) {
  const key = String(status || '').trim().toLowerCase();
  if (['ready', 'done', 'completed', 'active', 'published', 'finished', 'generated'].includes(key)) return 'green';
  if (['generating', 'running', 'pending', 'queued', 'draft', 'in_progress', 'inprogress', 'started', 'partial', 'skipped'].includes(key)) return 'warn';
  if (['error', 'failed'].includes(key)) return 'danger';
  return 'gray';
}

export function roleSourceLabel(source) {
  if (!source) return '手动添加';
  const key = String(source).trim().toLowerCase();
  const map = { resume: '简历同步', synced: '简历同步', education: '学历推荐', manual: '手动添加', user: '手动添加', auto: '自动识别', ai: 'AI 生成' };
  return map[key] || String(source);
}

export function questionSourceLabel(source) {
  if (!source) return '—';
  const key = String(source).trim().toLowerCase();
  const map = { generated: 'AI 生成', web: '网页来源', manual: '手动添加', github: 'GitHub 开源', ai: 'AI 生成' };
  return map[key] || String(source);
}

export function sourceBadge(src) {
  if (!src || typeof src !== 'object') return '';
  const kind = String(src.kind || '').trim().toLowerCase();
  const map = {
    'github-roadmap': 'GitHub Roadmap',
    'github-course': 'GitHub 开源课程',
    'github-questions': 'GitHub 开源题库',
    'github-repo': 'GitHub 开源项目',
    web: '公开网页',
  };
  return map[kind] || '';
}

export function jobStatusLabel(status) {
  const key = String(status || '').trim().toLowerCase();
  return ({ running: '生成中', done: '已完成', error: '生成失败' })[key] || String(status || '—');
}

// 把逗号分隔字符串或数组统一成去空字符串数组（用于 skills / keyword / tags）
export function toList(value) {
  if (value === null || value === undefined) return [];
  let arr;
  if (Array.isArray(value)) arr = value;
  else if (typeof value === 'string') arr = value.split(/[,，、;；\n\r]+/);
  else arr = [value];
  return arr
    .map((item) => {
      if (item === null || item === undefined) return '';
      if (typeof item === 'object') {
        return String(item.name ?? item.text ?? item.title ?? item.label ?? item.value ?? '');
      }
      return String(item);
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

// 用于 objectives / keyPoints：数组原样展开，字符串作为整体一条
export function toLines(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((item) => (item === null || item === undefined ? '' : (typeof item === 'object' ? String(item.text ?? item.name ?? item.title ?? JSON.stringify(item)) : String(item)))).map((s) => s.trim()).filter(Boolean);
  const s = String(value).trim();
  return s ? [s] : [];
}

export function clampNum(n, min = 0, max = 100) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

export function numOr(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// 兼容后端把比例存成 0..1 或百分数存成 0..100 的两种写法
export function toPercent(value) {
  if (value === null || value === undefined || value === '') return 0;
  let n = typeof value === 'number' ? value : parseFloat(String(value).replace('%', '').trim());
  if (!Number.isFinite(n)) return 0;
  if (n > 0 && n <= 1) n *= 100;
  return clampNum(Math.round(n * 10) / 10, 0, 100);
}

export function mapToPercent(value) {
  return toPercent(value);
}

export function progressOf(value) {
  if (value && typeof value === 'object') {
    return toPercent(value.percent ?? value.progressPercent ?? value.progress ?? value.percentComplete ?? value.value ?? 0);
  }
  return toPercent(value);
}

export function fmtNumber(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return String(Math.round(v * 10) / 10);
}

export function fmtPct(value) {
  return fmtNumber(toPercent(value)) + '%';
}

export function fmtScore(score) {
  if (score === null || score === undefined || score === '') return '—';
  const v = Number(score);
  if (!Number.isFinite(v)) return String(score);
  return String(Math.round(v * 10) / 10);
}

export function countSources(sources) {
  if (Array.isArray(sources)) return sources.length;
  if (typeof sources === 'number' && Number.isFinite(sources)) return Math.max(0, sources);
  if (sources && typeof sources === 'object') return 1;
  if (typeof sources === 'string' && sources.trim()) return 1;
  return 0;
}

export function sourceLabel(src, index = 0) {
  if (src === null || src === undefined) return '来源 ' + (index + 1);
  if (typeof src === 'string') return src;
  if (typeof src === 'object') {
    return String(src.title ?? src.name ?? src.label ?? src.url ?? src.note ?? src.text ?? ('来源 ' + (index + 1)));
  }
  return String(src);
}

export function sourceUrl(src) {
  if (!src) return '';
  if (typeof src === 'string') return /^https?:\/\//i.test(src) ? src : '';
  const url = src.url ?? src.href ?? src.link ?? '';
  return /^https?:\/\//i.test(String(url)) ? String(url) : '';
}

export function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('zh-CN', { hour12: false });
}

export function fmtDate(value) {
  if (!value) return '—';
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 把一道题的 options 归一化成 [{key,text}]；判断题缺省提供 true/false 选项
export function optionList(question) {
  const q = question || {};
  const raw = Array.isArray(q.options) ? q.options : [];
  let opts = raw.map((o, i) => {
    const letter = String.fromCharCode(65 + i);
    if (o === null || o === undefined) return { key: letter, text: '' };
    if (typeof o !== 'object') return { key: letter, text: String(o) };
    let key;
    let text;
    if (o.key !== undefined && o.key !== null) {
      key = o.key;
      text = o.text ?? o.label ?? o.content ?? o.value ?? '';
    } else if (o.value !== undefined && o.value !== null) {
      key = o.value;
      text = o.text ?? o.label ?? o.content ?? '';
    } else {
      key = o.letter ?? o.id ?? letter;
      text = o.text ?? o.label ?? o.content ?? '';
    }
    return { key: String(key), text: String(text ?? '') };
  });
  if (q.kind === 'truefalse' && !opts.length) {
    opts = [{ key: 'true', text: '正确' }, { key: 'false', text: '错误' }];
  }
  return opts;
}

// 展示答案：选择题尽量把选项 key 映射为「key. 文本」
export function fmtAnswer(answer, question) {
  if (answer === null || answer === undefined || answer === '') return '（空）';
  const kind = question && question.kind;
  const opts = optionList(question);
  const map = new Map(opts.map((o) => [o.key, o.text]));
  const one = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? '正确' : '错误';
    if (typeof v === 'object') return JSON.stringify(v, null, 2);
    const s = String(v);
    if (map.has(s)) {
      const t = map.get(s);
      if (kind === 'truefalse') return t || s;
      return t ? `${s}. ${t}` : s;
    }
    const low = s.toLowerCase();
    if (kind === 'truefalse' && (low === 'true' || low === 'false')) {
      return map.get(low) || (low === 'true' ? '正确' : '错误');
    }
    return s;
  };
  if (Array.isArray(answer)) {
    const out = answer.map(one).filter(Boolean);
    return out.length ? out.join('；') : '（空）';
  }
  return one(answer) || '（空）';
}

export function stringifyValue(value) {
  if (value === null || value === undefined) return '（空）';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : '错误';
  if (typeof value === 'number') return String(value);
  try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
}

// 安全解码路由 query 值（query 可能是数组）
export function queryStr(v) {
  if (Array.isArray(v)) return queryStr(v[0]);
  return typeof v === 'string' ? v : '';
}
