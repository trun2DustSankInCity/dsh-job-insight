<template>
  <div class="academy-overview">
    <div class="academy-toolbar academy-toolbar-panel">
      <div class="academy-toolbar-left">
        <span class="academy-filter-label">目标岗位</span>
        <el-select
          v-model="selectedRoleId"
          placeholder="全部目标岗位"
          clearable
          class="academy-filter-select"
          style="width: 240px"
        >
          <el-option label="全部目标岗位" value="" />
          <el-option v-for="r in roleOptions" :key="roleIdOf(r)" :label="roleTitle(r)" :value="roleIdOf(r)" />
        </el-select>
        <span v-if="loading && dashboard" class="academy-loading-inline">正在更新…</span>
      </div>
      <div class="academy-toolbar-right">
        <el-button :loading="loading" @click="load">刷新数据</el-button>
        <router-link class="btn ghost" to="/academy/practice">刷题练习</router-link>
        <router-link class="btn primary" to="/academy/courses">课程学习 →</router-link>
      </div>
    </div>

    <div v-if="error" class="error-box">
      {{ error }}
      <button class="btn ghost academy-inline-retry" @click="load">重试</button>
    </div>

    <div v-else-if="loading && !dashboard" class="loading">正在加载能力数据…</div>

    <template v-else>
      <div v-if="noRoles" class="empty academy-guide">
        <div class="academy-guide-title">还没有目标岗位</div>
        <p>先在「内容管理」添加目标岗位（或从简历同步），再生成课程和题库，能力数据就会出现在这里。</p>
        <div class="academy-guide-actions">
          <router-link class="btn primary" to="/academy/library">去添加目标岗位</router-link>
          <router-link class="btn ghost" to="/academy/courses">看看课程学习</router-link>
        </div>
      </div>

      <template v-else>
        <div v-if="notStarted" class="academy-guide academy-guide-inline">
          <div>
            <div class="academy-guide-title">还没有开始练习</div>
            <p>到「课程学习」生成课程，或去「刷题练习」做几道题，能力统计就会慢慢亮起来。</p>
          </div>
          <div class="academy-guide-actions">
            <router-link class="btn primary" to="/academy/courses">去生成课程</router-link>
            <router-link class="btn ghost" to="/academy/practice">去刷题</router-link>
          </div>
        </div>

        <div class="kpi-grid academy-kpi-grid">
          <div class="kpi academy-kpi">
            <div class="kpi-label">目标岗位</div>
            <div class="kpi-value">{{ roleCount }}</div>
            <div class="kpi-sub">{{ selectedRole ? roleTitle(selectedRole) : '全部目标岗位' }}</div>
          </div>
          <div class="kpi academy-kpi">
            <div class="kpi-label">已学课时</div>
            <div class="kpi-value">{{ learnedLessons }}</div>
            <div class="kpi-sub">共 {{ totalLessons }} 课时 · {{ courseCount }} 门课程</div>
          </div>
          <div class="kpi academy-kpi">
            <div class="kpi-label">练习题数</div>
            <div class="kpi-value">{{ stats.questions }}</div>
            <div class="kpi-sub">已作答 {{ stats.attempts }} 次</div>
          </div>
          <div class="kpi academy-kpi">
            <div class="kpi-label">正确率</div>
            <div class="kpi-value">{{ stats.attempts > 0 ? fmtPct(stats.accuracy) : '—' }}</div>
            <div class="kpi-sub">累计学习 {{ stats.studyDays }} 天</div>
          </div>
          <div class="kpi academy-kpi">
            <div class="kpi-label">本周练习</div>
            <div class="kpi-value">{{ stats.weekAttempts }}</div>
            <div class="kpi-sub">今日已练 {{ stats.todayAttempts }} 次</div>
          </div>
        </div>

        <div class="panel academy-battle-panel">
          <div class="academy-battle-titlebar">
            <div>
              <h3 class="academy-card-title">岗位能力雷达</h3>
              <span class="academy-card-sub">按岗位查看技能掌握度 · 同题只取最近一次作答，覆盖题量越少评级越保守</span>
            </div>
            <span class="academy-battle-legend">掌握度范围 0–100</span>
          </div>
          <div v-if="battleRoles.length" class="academy-battle-layout">
            <div class="academy-battle-roster" role="tablist" aria-label="岗位能力列表">
              <button
                v-for="b in battleRoles"
                :key="b.roleId"
                type="button"
                class="academy-battle-role"
                :class="{ 'is-active': b.roleId === battleActiveRoleId }"
                role="tab"
                :aria-selected="b.roleId === battleActiveRoleId"
                @click="battleActiveRoleId = b.roleId"
              >
                <span class="academy-battle-role-main">
                  <strong>{{ b.title }}</strong>
                  <small>综合掌握度 · 已练 {{ b.practicedSkills }}/{{ b.skillCount }} 项技能</small>
                </span>
                <span class="academy-battle-role-power">{{ fmtNumber(b.mastery) }}%</span>
              </button>
            </div>
            <div class="academy-battle-stage">
              <div class="academy-battle-stage-head">
                <div>
                  <div class="academy-battle-kicker">当前岗位</div>
                  <div class="academy-battle-role-title">{{ activeBattleRole ? activeBattleRole.title : '' }}</div>
                  <div class="academy-battle-tier">综合掌握度 {{ activeBattleRole ? fmtNumber(activeBattleRole.mastery) : 0 }}% <span class="chip" :class="levelTone(activeBattleRole ? activeBattleRole.level : '')" style="margin-left: 6px">{{ levelLabel(activeBattleRole ? activeBattleRole.level : '') }}</span></div>
                </div>
                <div class="academy-battle-mini">
                  <span>练习 {{ activeBattleRole ? activeBattleRole.attempts : 0 }} 次</span>
                  <span>覆盖 {{ activeBattleRole ? activeBattleRole.questions : 0 }} 题</span>
                  <span>正确率 {{ activeBattleRole && activeBattleRole.attempts > 0 ? fmtNumber(activeBattleRole.accuracy) + '%' : '—' }}</span>
                  <span>已练技能 {{ activeBattleRole ? activeBattleRole.practicedSkills : 0 }}/{{ activeBattleRole ? activeBattleRole.skillCount : 0 }}</span>
                </div>
              </div>
              <div class="academy-battle-stage-main">
                <div class="academy-battle-radar-wrap">
                  <EChart v-if="activeBattleRole" :option="battleOption" height="340px" />
                  <div v-if="!activeBattleRole || activeBattleRole.attempts === 0" class="academy-battle-awake">该岗位还没有练习记录，完成练习后雷达图会显示真实技能掌握度</div>
                </div>
                <div class="academy-battle-dims">
                  <div class="academy-battle-dim-title">雷达轴技能</div>
                  <div v-for="d in activeBattleSkills" :key="d.name" class="academy-battle-dim">
                    <span :title="d.name">{{ d.name }}</span><strong>{{ fmtNumber(d.mastery) }}%</strong>
                    <div class="academy-battle-dim-bar"><i :style="{ width: d.mastery + '%' }"></i></div>
                    <small class="academy-battle-dim-meta">覆盖 {{ d.questions }} 题 · 练习 {{ d.attempts }} 次</small>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="empty academy-empty-sm">暂无岗位能力数据</div>
        </div>

        <div class="academy-grid">
          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">技能掌握度</h3>
                <span class="academy-card-sub">Top {{ topSkills.length }} · 按掌握度排序</span>
              </div>
            </div>
            <EChart v-if="topSkills.length" :option="skillOption" height="300px" />
            <div v-else class="empty academy-empty-sm">还没有技能数据，完成练习后会自动统计</div>
          </div>

          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">每日练习活动</h3>
                <span class="academy-card-sub">练习次数与正确率</span>
              </div>
            </div>
            <EChart v-if="daily.length" :option="dailyOption" height="300px" />
            <div v-else class="empty academy-empty-sm">最近还没有练习记录</div>
          </div>
        </div>

        <div class="academy-grid">
          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">技能掌握列表</h3>
                <span class="academy-card-sub">共 {{ skills.length }} 项技能</span>
              </div>
            </div>
            <div v-if="skills.length" class="academy-skill-list">
              <div v-for="s in skills" :key="s.name" class="academy-skill">
                <div class="academy-skill-head">
                  <span class="academy-skill-name">{{ s.name }}</span>
                  <span class="chip" :class="levelTone(s.level)">{{ levelLabel(s.level) }}</span>
                  <span class="academy-skill-pct">{{ fmtNumber(s.mastery) }}%</span>
                </div>
                <el-progress
                  :percentage="s.mastery"
                  :stroke-width="8"
                  :show-text="false"
                  :color="progressColor(s.mastery)"
                  class="academy-progress"
                />
                <div class="academy-skill-meta">
                  <span>掌握度 {{ fmtNumber(s.mastery) }}%</span>
                  <span>覆盖 {{ s.questions }} 题 · 练习 {{ s.attempts }} 次</span>
                  <span>正确率 {{ s.questions > 0 ? fmtNumber(s.accuracy) + '%' : '—' }}</span>
                  <span>置信度 {{ fmtNumber(s.confidence) }}%</span>
                  <span v-if="s.trendText" class="academy-skill-trend">{{ s.trendText }}</span>
                </div>
              </div>
            </div>
            <div v-else class="empty academy-empty-sm">暂无技能评估，先去练几题吧</div>
          </div>

          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">薄弱项建议</h3>
                <span class="academy-card-sub">优先补齐这些技能</span>
              </div>
              <router-link class="academy-link-more" :to="practiceLink">去刷题 →</router-link>
            </div>
            <div v-if="weakSkills.length" class="academy-weak-list">
              <div v-for="(w, i) in weakSkills" :key="w.name + '-' + i" class="academy-weak-item">
                <div class="academy-weak-head">
                  <span class="academy-weak-name">{{ w.name }}</span>
                  <span v-if="w.badge" class="chip warn">{{ w.badge }}</span>
                </div>
                <p v-if="w.text" class="academy-weak-text">{{ w.text }}</p>
              </div>
            </div>
            <div v-else class="empty academy-empty-sm">暂无明显薄弱项，保持练习节奏</div>
          </div>
        </div>

        <div class="academy-grid">
          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">最近练习记录</h3>
                <span class="academy-card-sub">最近 {{ recentAttempts.length }} 次作答</span>
              </div>
              <router-link class="academy-link-more" :to="practiceLink">继续练习 →</router-link>
            </div>
            <div v-if="recentAttempts.length" class="academy-attempt-list">
              <button
                v-for="(a, i) in recentAttempts"
                :key="(a.questionId || 'q') + '-' + i"
                type="button"
                class="academy-attempt"
                :title="a.questionId ? '点击再做这道题' : ''"
                @click="openAttempt(a)"
              >
                <span class="academy-attempt-verdict" :class="a.correct ? 'is-ok' : 'is-bad'">{{ a.correct ? '✓' : '✗' }}</span>
                <span class="academy-attempt-main">
                  <span class="academy-attempt-stem">{{ a.stem || '（题目 ' + (a.questionId || '') + '）' }}</span>
                  <span class="academy-attempt-meta">
                    {{ kindLabel(a.kind) }} · {{ fmtDateTime(a.submittedAt) }}<template v-if="a.score !== undefined && a.score !== null && a.score !== ''"> · 得分 {{ fmtScore(a.score) }}</template>
                  </span>
                </span>
              </button>
            </div>
            <div v-else class="empty academy-empty-sm">还没有练习记录，<router-link :to="practiceLink">去刷第一道题 →</router-link></div>
          </div>

          <div class="panel academy-card">
            <div class="academy-card-head">
              <div>
                <h3 class="academy-card-title">本周评语</h3>
                <span class="academy-card-sub">{{ reportWeekText }}</span>
              </div>
              <router-link class="academy-link-more" to="/academy/reports">查看完整评语 →</router-link>
            </div>
            <div v-if="weeklyReport" class="academy-report-preview">
              <p class="academy-report-preview-text">{{ weeklySummary }}</p>
              <p v-if="weeklyEncourage" class="academy-report-encourage">{{ weeklyEncourage }}</p>
              <div v-if="weeklyReportProvider" class="academy-report-preview-meta">{{ weeklyReportProvider }}</div>
            </div>
            <div v-else class="empty academy-empty-sm">
              本周还没有评语，<router-link to="/academy/reports">去生成 →</router-link>
            </div>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { apiGet } from '../../api';
import EChart from '../../components/EChart.vue';
import { theme } from '../../theme';
import { getChartTheme } from '../../chartTheme';
import {
  kindLabel,
  fmtPct,
  fmtNumber,
  fmtScore,
  fmtDateTime,
  toPercent,
  fmtDate,
  levelLabel,
  levelTone,
} from './shared.js';

const router = useRouter();
const ct = computed(() => getChartTheme(theme.value));

const dashboard = ref(null);
const roles = ref([]);
const courses = ref([]);
const coursesLoaded = ref(false);
const selectedRoleId = ref('');
const battleActiveRoleId = ref('');
const loading = ref(false);
const error = ref('');
let seq = 0;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function roleIdOf(r) {
  if (!r) return '';
  const v = r.roleId ?? r.role_id ?? r.id ?? '';
  return v === '' || v === null || v === undefined ? '' : String(v);
}
function roleTitle(r) {
  if (!r) return '';
  return r.title || r.name || roleIdOf(r) || '未命名岗位';
}
function shortBattleName(name) {
  const s = String(name || '');
  return s.length > 7 ? s.slice(0, 6) + '…' : s;
}

const rawStats = computed(() => (dashboard.value && typeof dashboard.value.stats === 'object' && dashboard.value.stats) || {});
const stats = computed(() => {
  const s = rawStats.value;
  return {
    roles: s.roles !== undefined && s.roles !== null ? num(s.roles) : null,
    questions: num(s.questions),
    attempts: num(s.attempts),
    accuracy: s.accuracy,
    studyDays: num(s.studyDays),
    todayAttempts: num(s.todayAttempts),
    weekAttempts: num(s.weekAttempts),
  };
});

const roleOptions = computed(() => {
  const out = [];
  const seen = new Set();
  const add = (r) => {
    if (!r) return;
    const id = roleIdOf(r);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(r);
  };
  for (const r of roles.value) add(r);
  const dr = dashboard.value && Array.isArray(dashboard.value.roles) ? dashboard.value.roles : [];
  for (const r of dr) add(r);
  return out;
});
const selectedRole = computed(() => roleOptions.value.find((r) => roleIdOf(r) === selectedRoleId.value) || null);
const effectiveRoleId = computed(() => (typeof selectedRoleId.value === 'string' ? selectedRoleId.value : ''));
const practiceLink = computed(() => ({
  path: '/academy/practice',
  query: effectiveRoleId.value ? { roleId: effectiveRoleId.value } : {},
}));

const noRoles = computed(() => roleOptions.value.length === 0 && (stats.value.roles || 0) === 0);
const notStarted = computed(() => stats.value.attempts === 0);

const roleCount = computed(() => (stats.value.roles !== null ? stats.value.roles : roleOptions.value.length));
const courseCount = computed(() => courses.value.length);
const totalLessons = computed(() => {
  if (coursesLoaded.value) return courses.value.reduce((sum, c) => sum + num(c.lessonCount), 0);
  return num(rawStats.value.totalLessons ?? rawStats.value.lessonCount, 0);
});
const learnedLessons = computed(() => {
  if (coursesLoaded.value) return courses.value.reduce((sum, c) => sum + num(c.completedLessons), 0);
  return num(rawStats.value.learnedLessons ?? rawStats.value.completedLessons, 0);
});

function trendText(trend) {
  if (trend === null || trend === undefined || trend === '') return '';
  if (typeof trend === 'number') {
    if (trend > 0) return '↑ ' + fmtNumber(trend);
    if (trend < 0) return '↓ ' + fmtNumber(Math.abs(trend));
    return '→ 持平';
  }
  const s = String(trend).trim();
  const map = { up: '↑ 上升', rising: '↑ 上升', down: '↓ 下降', falling: '↓ 下降', stable: '→ 持平', flat: '→ 持平', same: '→ 持平' };
  return map[s.toLowerCase()] || s;
}

const skills = computed(() => {
  const arr = dashboard.value && Array.isArray(dashboard.value.skills) ? dashboard.value.skills : [];
  return arr.map((raw) => {
    const s = raw && typeof raw === 'object' ? raw : { name: String(raw ?? '') };
    const attempts = num(s.attempts);
    const questions = num(s.questions, attempts);
    const accuracy = toPercent(s.accuracy);
    const mastery = s.mastery !== undefined && s.mastery !== null ? toPercent(s.mastery) : accuracy;
    return {
      name: s.name || s.skill || '未命名技能',
      attempts,
      questions,
      correct: num(s.correct),
      accuracy,
      mastery,
      level: s.level,
      confidence: num(s.confidence),
      trend: s.trend,
      trendText: trendText(s.trend),
    };
  }).filter((s) => s.name).sort((a, b) => b.mastery - a.mastery);
});

const topSkills = computed(() => skills.value.slice(0, 8));

const battleRoles = computed(() => {
  const src = dashboard.value && dashboard.value.battle && Array.isArray(dashboard.value.battle.roles)
    ? dashboard.value.battle.roles : [];
  const norm = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  return src.map((raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const rawSkills = Array.isArray(r.radarSkills) ? r.radarSkills : (Array.isArray(r.topSkills) ? r.topSkills : []);
    const radarSkills = rawSkills.filter((x) => x && x.name).map((x) => ({
      name: String(x.name), mastery: norm(x.mastery), attempts: num(x.attempts), questions: num(x.questions, num(x.attempts)),
    }));
    return {
      roleId: r.roleId !== undefined && r.roleId !== null ? String(r.roleId) : '',
      title: r.title || roleTitle(roleOptions.value.find((x) => roleIdOf(x) === String(r.roleId))) || '未命名岗位',
      attempts: num(r.attempts),
      questions: num(r.questions),
      accuracy: norm(r.accuracy),
      mastery: norm(r.mastery),
      rawMastery: norm(r.rawMastery),
      level: r.level,
      confidence: num(r.confidence),
      skillCount: num(r.skillCount) || radarSkills.length,
      practicedSkills: num(r.practicedSkills) || radarSkills.filter((s) => s.attempts > 0).length,
      radarSkills,
    };
  }).filter((r) => r.roleId).sort((a, b) => (b.mastery - a.mastery) || (b.attempts - a.attempts));
});

const activeBattleRole = computed(() => {
  const list = battleRoles.value;
  if (!list.length) return null;
  return list.find((r) => r.roleId === battleActiveRoleId.value) || list[0];
});
const activeBattleSkills = computed(() => {
  const role = activeBattleRole.value;
  if (!role || !Array.isArray(role.radarSkills)) return [];
  return role.radarSkills.map((s) => ({
    name: s.name,
    mastery: Math.max(0, Math.min(100, Math.round(Number(s.mastery) || 0))),
    attempts: num(s.attempts),
    questions: num(s.questions, num(s.attempts)),
  }));
});

const battleOption = computed(() => {
  const t = ct.value;
  const b = activeBattleRole.value;
  const skills = activeBattleSkills.value;
  const values = skills.map((s) => s.mastery);
  const name = b ? b.title : '';
  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'item',
      ...t.tooltip,
      formatter: () => {
        if (!b) return '';
        const lines = [
          '<b>' + name + '</b>',
          '综合掌握度：' + fmtNumber(b.mastery) + '%',
          '综合评级：' + levelLabel(b.level),
          '覆盖 ' + b.questions + ' 题 · 练习 ' + b.attempts + ' 次 · 正确率 ' + (b.questions > 0 ? fmtNumber(b.accuracy) + '%' : '—'),
        ];
        for (const s of skills) lines.push(s.name + '：' + fmtNumber(s.mastery) + '%（覆盖 ' + s.questions + ' 题 · 练习 ' + s.attempts + ' 次）');
        return lines.join('<br/>');
      },
    },
    radar: {
      center: ['50%', '53%'],
      radius: '64%',
      splitNumber: 4,
      shape: 'polygon',
      indicator: skills.map((s) => ({ name: shortBattleName(s.name), max: 100 })),
      axisName: { color: '#cfe0fa', fontSize: 11 },
      splitLine: { lineStyle: { color: 'rgba(96, 165, 250, 0.25)' } },
      splitArea: { areaStyle: { color: ['rgba(15, 27, 51, 0.45)', 'rgba(30, 41, 59, 0.28)'] } },
      axisLine: { lineStyle: { color: 'rgba(96, 165, 250, 0.3)' } },
    },
    series: [{
      type: 'radar',
      name: '技能掌握度',
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color: '#60a5fa', width: 2.5 },
      itemStyle: { color: '#93c5fd', borderColor: '#60a5fa', borderWidth: 1.5 },
      areaStyle: { color: 'rgba(56, 189, 248, 0.24)' },
      data: [{ value: values, name }],
    }],
  };
});

const weakSkills = computed(() => {
  const arr = dashboard.value && Array.isArray(dashboard.value.weakSkills) ? dashboard.value.weakSkills : [];
  return arr.map((raw, i) => {
    if (raw && typeof raw === 'object') {
      const name = raw.name || raw.skill || raw.title || '薄弱技能 ' + (i + 1);
      const text = raw.suggestion || raw.advice || raw.reason || raw.message || raw.description || raw.tip || '';
      let badge = '';
      if (raw.mastery !== undefined && raw.mastery !== null && raw.mastery !== '') badge = '掌握度 ' + fmtPct(raw.mastery);
      else if (raw.accuracy !== undefined && raw.accuracy !== null && raw.accuracy !== '') badge = '正确率 ' + fmtPct(raw.accuracy);
      return { name, text: typeof text === 'string' ? text : String(text ?? ''), badge };
    }
    return { name: String(raw ?? ''), text: '', badge: '' };
  }).filter((w) => w.name);
});

const daily = computed(() => {
  const arr = dashboard.value && Array.isArray(dashboard.value.daily) ? dashboard.value.daily : [];
  return arr.filter(Boolean).map((d) => ({
    date: d.date || d.day || '',
    attempts: num(d.attempts ?? d.count),
    correct: num(d.correct),
    accuracy: d.accuracy,
  })).sort((a, b) => String(a.date).localeCompare(String(b.date)));
});

const recentAttempts = computed(() => {
  const arr = dashboard.value && Array.isArray(dashboard.value.recentAttempts) ? dashboard.value.recentAttempts : [];
  return arr.filter(Boolean).map((a) => ({
    questionId: a.questionId ?? a.id ?? '',
    stem: a.stem || a.title || '',
    kind: a.kind || '',
    correct: !!a.correct,
    score: a.score,
    roleId: a.roleId ?? '',
    submittedAt: a.submittedAt || a.createdAt || '',
  }));
});

const weeklyReport = computed(() => {
  const r = dashboard.value && dashboard.value.weeklyReport;
  if (!r) return null;
  if (typeof r === 'string') return { summary: r, encouragement: '' };
  if (typeof r !== 'object') return null;
  // 后端未生成评语时可能返回空对象，按“暂无评语”处理
  const hasContent = ['summary', 'overview', 'content', 'encouragement', 'encourage', 'weekKey', 'strengths', 'improvements', 'nextWeekPlan']
    .some((k) => {
      const v = r[k];
      return Array.isArray(v) ? v.length > 0 : (v !== undefined && v !== null && v !== '');
    });
  if (!hasContent) return null;
  return r;
});
const weeklySummary = computed(() => {
  const r = weeklyReport.value;
  if (!r) return '';
  const s = r.summary || r.overview || r.content || '';
  return typeof s === 'string' && s.trim() ? s : '本周评语已生成，点击查看完整内容。';
});
const weeklyEncourage = computed(() => {
  const r = weeklyReport.value;
  if (!r) return '';
  const e = r.encouragement || r.encourage || '';
  return typeof e === 'string' ? e : '';
});
const weeklyReportProvider = computed(() => {
  const r = weeklyReport.value;
  if (!r) return '';
  return [r.provider, r.model].filter(Boolean).join(' · ');
});
const reportWeekText = computed(() => {
  const r = weeklyReport.value;
  if (!r) return '本周';
  if (r.weekKey) return String(r.weekKey);
  const a = fmtDate(r.weekStart);
  const b = fmtDate(r.weekEnd);
  if (a !== '—' || b !== '—') return [a, b].filter((x) => x !== '—').join(' ~ ');
  return '本周';
});

function shortDay(v) {
  const s = String(v || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(5, 10) : s;
}
function progressColor(mastery) {
  const v = Number(mastery) || 0;
  if (v >= 80) return '#34d399';
  if (v >= 60) return '#38bdf8';
  if (v >= 40) return '#60a5fa';
  return '#fbbf24';
}

const skillOption = computed(() => {
  const t = ct.value;
  const list = topSkills.value.slice().reverse();
  return {
    color: t.palette,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      ...t.tooltip,
      formatter: (ps) => {
        const p = Array.isArray(ps) ? ps[0] : ps;
        if (!p) return '';
        const s = topSkills.value.find((x) => x.name === p.name);
        if (!s) return String(p.name ?? '');
        const lines = [
          String(p.name),
          '掌握度 ' + fmtNumber(s.mastery) + '%',
          '评级 ' + levelLabel(s.level),
          '覆盖 ' + s.questions + ' 题 · 练习 ' + s.attempts + ' 次',
          '正确率 ' + (s.questions > 0 ? fmtNumber(s.accuracy) + '%' : '—'),
        ];
        return lines.join('<br/>');
      },
    },
    grid: { left: 12, right: 48, top: 12, bottom: 8, containLabel: true },
    xAxis: { type: 'value', min: 0, max: 100, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: '{value}%' } },
    yAxis: {
      type: 'category',
      data: list.map((s) => s.name),
      ...t.axis,
      axisLabel: { ...t.axis.axisLabel, fontSize: 11, width: 120, overflow: 'truncate' },
    },
    series: [{
      name: '掌握度',
      type: 'bar',
      data: list.map((s) => s.mastery),
      barMaxWidth: 16,
      itemStyle: {
        borderRadius: [0, 6, 6, 0],
        color: {
          type: 'linear', x: 0, y: 0, x2: 1, y2: 0,
          colorStops: [{ offset: 0, color: t.cityBar[0] }, { offset: 1, color: t.cityBar[1] }],
        },
      },
      label: { show: true, position: 'right', color: t.barLabel, fontSize: 11, formatter: '{c}%' },
    }],
  };
});

const dailyOption = computed(() => {
  const t = ct.value;
  const list = daily.value.slice(-14);
  return {
    color: t.palette,
    tooltip: { trigger: 'axis', ...t.tooltip },
    legend: {
      show: true, top: 0, right: 0,
      textStyle: { color: t.axis.axisLabel.color, fontSize: 11 },
      itemWidth: 12, itemHeight: 8,
    },
    grid: { left: 12, right: 16, top: 36, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: list.map((d) => shortDay(d.date)),
      ...t.axis,
      axisLabel: { ...t.axis.axisLabel, fontSize: 11 },
    },
    yAxis: [
      { type: 'value', minInterval: 1, ...t.axis, name: '次数', nameTextStyle: { color: t.axisName, fontSize: 11 } },
      {
        type: 'value', min: 0, max: 100, ...t.axis,
        axisLabel: { ...t.axis.axisLabel, formatter: '{value}%' },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: '练习次数',
        type: 'bar',
        data: list.map((d) => d.attempts),
        barMaxWidth: 18,
        itemStyle: {
          borderRadius: [5, 5, 0, 0],
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [{ offset: 0, color: t.keywordBar[0] }, { offset: 1, color: t.keywordBar[1] }],
          },
        },
      },
      {
        name: '正确率',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        connectNulls: true,
        data: list.map((d) => (d.accuracy === undefined || d.accuracy === null || d.accuracy === '' ? null : toPercent(d.accuracy))),
        lineStyle: { width: 2.5, color: t.line },
        itemStyle: { color: t.lineItem, borderColor: t.lineBorder, borderWidth: 2 },
      },
    ],
  };
});

function openAttempt(a) {
  if (!a || a.questionId === '' || a.questionId === null || a.questionId === undefined) return;
  const query = { questionId: String(a.questionId) };
  if (a.roleId !== '' && a.roleId !== null && a.roleId !== undefined) query.roleId = String(a.roleId);
  else if (effectiveRoleId.value) query.roleId = effectiveRoleId.value;
  router.push({ path: '/academy/practice', query });
}

async function load() {
  const my = ++seq;
  loading.value = true;
  error.value = '';
  const rid = effectiveRoleId.value;
  const params = rid ? { roleId: rid } : undefined;
  try {
    const [dashRes, rolesRes, coursesRes] = await Promise.all([
      apiGet('/academy/dashboard', params),
      apiGet('/academy/roles').catch(() => null),
      apiGet('/academy/courses', params).catch(() => null),
    ]);
    if (my !== seq) return;
    dashboard.value = dashRes && typeof dashRes === 'object' ? dashRes : null;
    const battleList = battleRoles.value;
    if (battleList.length) {
      const bySelected = selectedRoleId.value ? battleList.find((r) => r.roleId === selectedRoleId.value) : null;
      if (bySelected) battleActiveRoleId.value = bySelected.roleId;
      else if (!battleList.some((r) => r.roleId === battleActiveRoleId.value)) {
        battleActiveRoleId.value = (battleList.find((r) => r.attempts > 0) || battleList[0]).roleId;
      }
    } else {
      battleActiveRoleId.value = '';
    }
    if (rolesRes) {
      const list = Array.isArray(rolesRes) ? rolesRes : rolesRes.roles;
      if (Array.isArray(list)) roles.value = list;
    }
    if (coursesRes) {
      const list = Array.isArray(coursesRes) ? coursesRes : coursesRes.courses;
      courses.value = Array.isArray(list) ? list.filter(Boolean) : [];
      coursesLoaded.value = true;
    } else {
      courses.value = [];
      coursesLoaded.value = false;
    }
  } catch (e) {
    if (my !== seq) return;
    error.value = '加载能力数据失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    if (my === seq) loading.value = false;
  }
}

watch(selectedRoleId, () => { load(); });
onMounted(load);
</script>
