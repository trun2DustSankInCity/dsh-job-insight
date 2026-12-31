<template>
  <div class="academy-courses">
    <div class="academy-toolbar academy-toolbar-panel">
      <div class="academy-toolbar-left">
        <span class="academy-filter-label">目标岗位</span>
        <span class="academy-current-role">{{ currentRole ? roleTitle(currentRole) : '未选择' }}</span>
        <span v-if="roles.length" class="chip gray">{{ roles.length }} 个岗位</span>
      </div>
      <div class="academy-toolbar-right">
        <el-button :loading="syncing" :disabled="syncing" @click="syncResume">从简历同步岗位</el-button>
        <router-link class="btn ghost" to="/academy/library">内容管理</router-link>
      </div>
    </div>

    <div v-if="loadError" class="error-box">
      {{ loadError }}
      <button class="btn ghost academy-inline-retry" @click="init">重试</button>
    </div>

    <div v-else-if="rolesLoading && !roles.length" class="loading">正在加载目标岗位…</div>

    <div v-else-if="!roles.length" class="empty academy-guide">
      <div class="academy-guide-title">还没有目标岗位</div>
      <p>可以先从简历同步岗位，或到「内容管理」手动添加目标岗位，然后生成课程。</p>
      <div class="academy-guide-actions">
        <el-button type="primary" :loading="syncing" :disabled="syncing" @click="syncResume">从简历同步岗位</el-button>
        <router-link class="btn ghost" to="/academy/library">去内容管理添加</router-link>
      </div>
    </div>

    <template v-else>
      <div class="academy-role-cards">
        <button
          v-for="r in roles"
          :key="roleIdOf(r)"
          type="button"
          class="academy-role-card"
          :class="{ 'is-active': roleIdOf(r) === selectedRoleId }"
          :aria-pressed="roleIdOf(r) === selectedRoleId"
          @click="selectRole(roleIdOf(r))"
        >
          <span class="academy-role-card-head">
            <strong class="academy-role-title">{{ roleTitle(r) }}</strong>
            <span v-if="roleIdOf(r) === selectedRoleId" class="chip">当前</span>
          </span>
          <span v-if="r.city || r.level" class="chips academy-role-meta">
            <span v-if="r.city" class="chip gray">{{ r.city }}</span>
            <span v-if="r.level" class="chip gray">{{ r.level }}</span>
          </span>
          <span v-if="skillsOf(r).length" class="chips academy-role-skills">
            <span v-for="s in skillsOf(r).slice(0, 6)" :key="s" class="chip">{{ s }}</span>
            <span v-if="skillsOf(r).length > 6" class="chip gray">+{{ skillsOf(r).length - 6 }}</span>
          </span>
          <span v-if="r.notes" class="academy-role-notes">{{ r.notes }}</span>
          <span v-if="roleStatsText(r)" class="academy-role-stats">{{ roleStatsText(r) }}</span>
        </button>
      </div>

      <div v-if="currentRole" class="panel academy-current-panel">
        <div class="academy-current-head">
          <div>
            <h3 class="academy-card-title">{{ roleTitle(currentRole) }}</h3>
            <p class="academy-current-sub">{{ currentRoleSummary }}</p>
          </div>
          <span v-if="currentRole.source" class="chip gray">{{ roleSourceLabel(currentRole.source) }}</span>
        </div>
        <div v-if="skillsOf(currentRole).length" class="chips academy-role-skills">
          <span v-for="s in skillsOf(currentRole)" :key="s" class="chip">{{ s }}</span>
        </div>
        <p v-if="currentRole.notes" class="academy-current-notes">{{ currentRole.notes }}</p>

        <div class="academy-actions-row">
          <div class="academy-action-group">
            <span class="academy-action-label">课程</span>
            <el-select
              v-model="lessonCount"
              class="academy-lesson-count-select"
              style="width: 124px"
              :disabled="generating"
              aria-label="课程课时数"
            >
              <el-option v-for="n in lessonCountOptions" :key="n.value" :label="n.label" :value="n.value" />
            </el-select>
            <el-select
              v-model="courseDifficulty"
              class="academy-difficulty-select"
              style="width: 118px"
              :disabled="generating"
              aria-label="课程难度"
              @change="onDifficultyChange"
            >
              <el-option label="初级" value="easy" />
              <el-option label="中级" value="medium" />
              <el-option label="高级" value="hard" />
            </el-select>
            <el-button
              type="primary"
              :loading="isBusyFor('course')"
              :disabled="generating && !isBusyFor('course')"
              @click="startGenerate('course')"
            >{{ selectedDifficultyCourse ? '继续生成' + selectedDifficultyText + '课程' : '生成' + selectedDifficultyText + '课程' }}</el-button>
          </div>

          <div class="academy-action-group">
            <el-button
              :loading="isBusyFor('questions')"
              :disabled="generating && !isBusyFor('questions')"
              @click="startGenerate('questions')"
            >{{ hasQuestionsForCurrent ? '刷新题库' : '生成题库' }}</el-button>
          </div>

          <div class="academy-action-group">
            <el-button
              type="warning"
              plain
              :loading="isBusyFor('all')"
              :disabled="generating && !isBusyFor('all')"
              @click="regenerateAll"
            >重新生成</el-button>
          </div>
        </div>
        <p class="academy-hint">生成时会联网检索公开面经、岗位学习路线、开源课程与题库（技术岗位会参考 GitHub Roadmap 与高星开源课程/题库），能力范围不再只限简历；课程分级可选初级 / 中级 / 高级，讲义深度与练习题难度会按所选等级生成，且不同级别是独立课程、可分别保留，切换级别不会覆盖已有课程。AI 整理需要一些时间，「重新生成」只会覆盖当前所选级别的课程与对应的 AI 题库，其他级别不受影响。实际课时以模型规划为准：如果知识点不足以支撑所选课时数，会少于所选数量并明确提示，不会硬凑。</p>
      </div>

      <div v-if="activeJob" class="panel academy-job" :class="'is-' + jobStatus">
        <div class="academy-job-head">
          <div class="academy-job-title-wrap">
            <h3 class="academy-card-title">生成任务 · {{ activeJobRoleTitle }}</h3>
            <div class="chips">
              <span class="chip">{{ kindJobLabel(activeJob.kind) }}</span>
              <span class="chip" :class="statusTone(jobStatus)">{{ jobStatusLabel(jobStatus) }}</span>
              <span v-if="jobPhaseText" class="chip gray">{{ jobPhaseText }}</span>
            </div>
          </div>
          <div class="academy-job-head-right">
            <span class="academy-job-percent">{{ jobPercent }}%</span>
            <el-button v-if="!jobRunning" size="small" @click="dismissJob">关闭</el-button>
          </div>
        </div>
        <el-progress
          :percentage="jobPercent"
          :status="jobStatus === 'error' ? 'exception' : (jobStatus === 'done' ? 'success' : undefined)"
          :stroke-width="10"
          class="academy-progress"
        />
        <div class="academy-job-msg">
          <span>{{ jobMessage }}</span>
          <span v-if="jobProgressText" class="academy-job-counter">{{ jobProgressText }}</span>
        </div>
        <div v-if="jobError" class="error-box academy-job-error">{{ jobError }}</div>
        <pre v-if="jobLogTail.length" class="academy-job-logs">{{ jobLogTail.join('\n') }}</pre>
        <div v-if="jobWarnings.length" class="academy-job-warnings">
          <div v-for="(w, i) in jobWarnings" :key="i" class="academy-job-warning">{{ w }}</div>
        </div>
        <div v-if="jobPollError && jobRunning" class="academy-hint">任务状态获取失败，正在重试：{{ jobPollError }}</div>
      </div>

      <div class="academy-card-head academy-courses-head">
        <div>
          <h3 class="academy-card-title">课程列表</h3>
          <span class="academy-card-sub">{{ currentRole ? roleTitle(currentRole) : '' }} · 共 {{ courses.length }} 门课程</span>
        </div>
        <el-button size="small" :loading="coursesLoading" @click="loadCourses">刷新课程</el-button>
      </div>

      <div v-if="coursesError" class="error-box">
        {{ coursesError }}
        <button class="btn ghost academy-inline-retry" @click="loadCourses">重试</button>
      </div>
      <div v-else-if="coursesLoading && !courses.length" class="loading">正在加载课程…</div>
      <div v-else-if="!courses.length" class="empty academy-guide">
        <div class="academy-guide-title">这个岗位还没有课程</div>
        <p>点击上方「生成课程」，系统会结合公开面经、岗位学习路线、开源课程与题库，生成系统化的学习内容。</p>
        <div class="academy-guide-actions">
          <el-button
            type="primary"
            :loading="isBusyFor('course')"
            :disabled="generating"
            @click="startGenerate('course')"
          >生成课程</el-button>
        </div>
      </div>
      <div v-else class="academy-course-grid">
        <div v-for="c in courses" :key="c.courseId" class="academy-course-card">
          <div class="academy-course-head">
            <h4 class="academy-course-title">{{ c.title || '未命名课程' }}</h4>
            <el-progress
              :percentage="courseProgress(c)"
              :stroke-width="7"
              :show-text="false"
              color="#38bdf8"
              class="academy-progress"
            />
          </div>
          <p v-if="c.summary" class="academy-course-summary">{{ c.summary }}</p>
          <div class="chips academy-course-meta">
            <span v-if="c.difficulty" class="chip">{{ difficultyLabel(c.difficulty) }}</span>
            <span class="chip" :class="statusTone(c.status)">{{ courseStatusLabel(c.status) }}</span>
            <span class="chip gray">{{ num(c.completedLessons) }} / {{ num(c.lessonCount) }} 课时</span>
            <span class="chip gray">来源 {{ countSources(c.sources) }} 条</span>
          </div>
          <div class="academy-course-foot">
            <span class="academy-course-date">{{ c.createdAt ? '创建于 ' + fmtDateTime(c.createdAt) : '' }}</span>
            <router-link class="btn primary" :to="courseLink(c)">进入学习 →</router-link>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apiGet, apiSend } from '../../api';
import {
  toList,
  toPercent,
  numOr,
  queryStr,
  roleSourceLabel,
  difficultyLabel,
  courseStatusLabel,
  statusTone,
  jobStatusLabel,
  countSources,
  fmtDateTime,
  clampNum,
} from './shared.js';

const route = useRoute();

const roles = ref([]);
const rolesLoading = ref(false);
const loadError = ref('');
const selectedRoleId = ref('');
const courses = ref([]);
const coursesLoading = ref(false);
const coursesError = ref('');
const syncing = ref(false);
const lessonCount = ref(0);
const courseDifficulty = ref('medium');
const difficultyTouched = ref(false);
const selectedDifficultyCourse = computed(() => {
  const d = ['easy', 'medium', 'hard'].includes(courseDifficulty.value) ? courseDifficulty.value : 'medium';
  return courses.value.find((c) => c && (['easy', 'medium', 'hard'].includes(c.difficulty) ? c.difficulty : 'medium') === d) || null;
});
const selectedDifficultyText = computed(() => difficultyLabel(courseDifficulty.value));
const lessonCountOptions = [
  { label: '默认课时（4 节）', value: 0 },
  { label: '5 课时', value: 5 },
  { label: '8 课时', value: 8 },
  { label: '12 课时', value: 12 },
];

const activeJob = ref(null);
let pollTimer = null;
let coursesSeq = 0;
let alive = true;

function num(v) { return numOr(v, 0); }
function roleIdOf(r) {
  if (!r) return '';
  const v = r.roleId ?? r.role_id ?? r.id ?? '';
  return v === '' || v === null || v === undefined ? '' : String(v);
}
function roleTitle(r) {
  if (!r) return '';
  return r.title || r.name || roleIdOf(r) || '未命名岗位';
}
function skillsOf(r) {
  return toList(r && r.skills);
}
function roleStatsText(r) {
  const s = r && r.stats;
  if (!s || typeof s !== 'object') return '';
  const parts = [];
  if (s.courses !== undefined || s.courseCount !== undefined) parts.push('课程 ' + num(s.courses ?? s.courseCount));
  if (s.questions !== undefined || s.questionCount !== undefined) parts.push('题库 ' + num(s.questions ?? s.questionCount));
  if (s.attempts !== undefined) parts.push('作答 ' + num(s.attempts) + ' 次');
  return parts.join(' · ');
}

const currentRole = computed(() => roles.value.find((r) => roleIdOf(r) === selectedRoleId.value) || null);
const currentRoleSummary = computed(() => {
  const r = currentRole.value;
  if (!r) return '';
  return [r.city, r.level, r.source ? roleSourceLabel(r.source) : ''].filter(Boolean).join(' · ');
});
const hasCoursesForCurrent = computed(() => {
  if (courses.value.length > 0) return true;
  const s = currentRole.value && currentRole.value.stats;
  return !!(s && typeof s === 'object' && (num(s.courses) > 0 || num(s.courseCount) > 0));
});
const hasQuestionsForCurrent = computed(() => {
  const s = currentRole.value && currentRole.value.stats;
  return !!(s && typeof s === 'object' && (num(s.questions) > 0 || num(s.questionCount) > 0));
});

const jobRunning = computed(() => !!(activeJob.value && activeJob.value.job && activeJob.value.job.status === 'running'));
const generating = computed(() => jobRunning.value);
const activeJobRoleTitle = computed(() => (activeJob.value && activeJob.value.roleTitle) || '目标岗位');
const jobStatus = computed(() => (activeJob.value && activeJob.value.job && activeJob.value.job.status) || 'running');
const jobPercent = computed(() => {
  const job = (activeJob.value && activeJob.value.job) || {};
  let p = NaN;
  if (job.progress && typeof job.progress === 'object') {
    p = Number(job.progress.percent);
    if (!Number.isFinite(p)) {
      const cur = Number(job.progress.current);
      const tot = Number(job.progress.total);
      if (Number.isFinite(cur) && Number.isFinite(tot) && tot > 0) p = (cur / tot) * 100;
    }
  }
  if (!Number.isFinite(p)) p = job.status === 'done' ? 100 : 0;
  if (job.status === 'done' && p <= 0) p = 100;
  return clampNum(Math.round(p), 0, 100);
});
const jobProgressText = computed(() => {
  const pr = activeJob.value && activeJob.value.job && activeJob.value.job.progress;
  if (pr && typeof pr === 'object') {
    const total = Number(pr.total);
    if (Number.isFinite(total) && total > 0) return '步骤 ' + (Number(pr.current) || 0) + ' / ' + total;
  }
  return '';
});
const jobPhaseText = computed(() => {
  const ph = activeJob.value && activeJob.value.job && activeJob.value.job.phase;
  return ph ? String(ph) : '';
});
const jobMessage = computed(() => {
  const j = activeJob.value && activeJob.value.job;
  if (j && j.message) return String(j.message);
  return jobStatusLabel(jobStatus.value);
});
const jobError = computed(() => {
  const j = activeJob.value && activeJob.value.job;
  return j && j.error ? String(j.error) : '';
});
const jobPollError = computed(() => (activeJob.value && activeJob.value.pollError) || '');
const jobLogTail = computed(() => {
  const j = activeJob.value && activeJob.value.job;
  const logs = j && j.logs;
  let arr = [];
  if (Array.isArray(logs)) arr = logs.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  else if (typeof logs === 'string') arr = logs.split(/\r?\n/);
  return arr.filter((x) => x !== undefined && x !== null && String(x).trim() !== '').slice(-12);
});
const jobWarnings = computed(() => {
  const j = activeJob.value && activeJob.value.job;
  const r = j && j.result && typeof j.result === 'object' ? j.result : null;
  const list = r && Array.isArray(r.warnings) ? r.warnings : [];
  return list.map((x) => String(x || '').trim()).filter(Boolean);
});

function kindJobLabel(kind) {
  return ({ all: '课程 + 题库', course: '课程', questions: '题库' })[kind] || kind || '生成';
}
function isBusyFor(kind) {
  return jobRunning.value && !!activeJob.value && activeJob.value.kind === kind;
}
function courseProgress(c) {
  if (c && c.progressPercent !== undefined && c.progressPercent !== null && c.progressPercent !== '') {
    return toPercent(c.progressPercent);
  }
  const total = num(c && c.lessonCount);
  const done = num(c && c.completedLessons);
  return total > 0 ? clampNum(Math.round((done / total) * 100), 0, 100) : 0;
}
function courseLink(c) {
  return '/academy/courses/' + encodeURIComponent(c && c.courseId !== undefined ? c.courseId : '');
}

function selectRole(rid) {
  if (!rid || rid === selectedRoleId.value) return;
  difficultyTouched.value = false;
  selectedRoleId.value = rid;
}
function onDifficultyChange() { difficultyTouched.value = true; }

async function loadRoles(silent = false) {
  if (!silent) {
    rolesLoading.value = true;
    loadError.value = '';
  }
  try {
    const res = await apiGet('/academy/roles');
    const list = Array.isArray(res) ? res : (res && res.roles);
    if (Array.isArray(list)) roles.value = list.filter(Boolean);
  } catch (e) {
    if (!silent) loadError.value = '加载目标岗位失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    if (!silent) rolesLoading.value = false;
  }
}

async function loadCourses() {
  const my = ++coursesSeq;
  const rid = selectedRoleId.value;
  coursesError.value = '';
  if (!rid) {
    courses.value = [];
    coursesLoading.value = false;
    return;
  }
  coursesLoading.value = true;
  try {
    const res = await apiGet('/academy/courses', { roleId: rid });
    if (my !== coursesSeq || rid !== selectedRoleId.value) return;
    const list = Array.isArray(res) ? res : (res && res.courses);
    courses.value = Array.isArray(list) ? list.filter(Boolean) : [];
    if (!difficultyTouched.value) {
      const first = courses.value.find((c) => c && ['easy', 'medium', 'hard'].includes(c.difficulty));
      if (first) courseDifficulty.value = first.difficulty;
    }
  } catch (e) {
    if (my !== coursesSeq) return;
    coursesError.value = '加载课程失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    if (my === coursesSeq) coursesLoading.value = false;
  }
}

async function init() {
  await loadRoles(false);
  let rid = queryStr(route.query.roleId);
  if (!roles.value.some((r) => roleIdOf(r) === rid)) {
    rid = roles.value.length ? roleIdOf(roles.value[0]) : '';
  }
  if (rid !== selectedRoleId.value) {
    selectedRoleId.value = rid; // 触发 watch -> loadCourses
  } else {
    await loadCourses();
  }
}

async function syncResume() {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const res = await apiSend('/academy/roles/sync-resume', 'POST', {});
    const oldIds = new Set(roles.value.map(roleIdOf));
    let added = Number(res && res.added);
    if (!Number.isFinite(added)) added = 0;
    const list = res && Array.isArray(res.roles) ? res.roles.filter(Boolean) : null;
    if (list) roles.value = list;
    let target = selectedRoleId.value;
    if (!roles.value.some((r) => roleIdOf(r) === target)) target = '';
    if (added > 0) {
      const fresh = roles.value.find((r) => !oldIds.has(roleIdOf(r)));
      if (fresh) target = roleIdOf(fresh);
    }
    if (!target && roles.value.length) target = roleIdOf(roles.value[0]);
    ElMessage.success(added > 0 ? '已从简历同步，新增 ' + added + ' 个目标岗位' : '已从简历同步，没有新的目标岗位');
    if (target !== selectedRoleId.value) {
      selectedRoleId.value = target;
    } else {
      await loadRoles(true);
      await loadCourses();
    }
  } catch (e) {
    ElMessage.error('同步简历岗位失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    syncing.value = false;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}
function schedulePoll(jobId, delay = 1000) {
  if (!alive) return;
  stopPolling();
  pollTimer = setTimeout(() => {
    pollTimer = null;
    pollJob(jobId);
  }, delay);
}

async function startGenerate(kind, force = false) {
  const role = currentRole.value;
  if (!role) return;
  if (generating.value) {
    ElMessage.warning('有生成任务正在进行，请稍候再试');
    return;
  }
  const rid = roleIdOf(role);
  if (!rid) return;
  const body = { kind, force: !!force };
  if (kind === 'course' || kind === 'all') {
    if (Number(lessonCount.value) > 0) body.lessonCount = Number(lessonCount.value);
    if (['easy', 'medium', 'hard'].includes(courseDifficulty.value)) body.difficulty = courseDifficulty.value;
  }
  try {
    const res = await apiSend('/academy/roles/' + encodeURIComponent(rid) + '/generate', 'POST', body);
    const jobId = res && res.jobId !== undefined && res.jobId !== null ? String(res.jobId) : '';
    if (!jobId) throw new Error('后端未返回任务编号');
    stopPolling();
    activeJob.value = {
      roleId: rid,
      roleTitle: roleTitle(role),
      kind,
      jobId,
      job: {
        jobId, status: 'running', phase: 'starting',
        progress: { percent: 0, current: 0, total: 0 },
        message: '正在启动生成任务…', logs: [], error: '',
      },
      pollError: '',
      failCount: 0,
    };
    schedulePoll(jobId, 600);
  } catch (e) {
    const msg = (e && e.message) || '启动生成任务失败';
    if (/409|运行中|正在运行|已有|in progress|running/i.test(msg)) {
      ElMessage.warning('已有生成任务在运行：' + msg);
    } else {
      ElMessage.error('启动生成任务失败：' + msg);
    }
  }
}

async function regenerateAll() {
  const role = currentRole.value;
  if (!role) return;
  try {
    await ElMessageBox.confirm(
      '确定要重新生成「' + roleTitle(role) + '」的「' + selectedDifficultyText.value + '」级别课程与题库吗？只会覆盖该级别课程及其 AI 题库，其他级别课程不受影响；该级别原有学习进度可能受影响。',
      '重新生成确认',
      { confirmButtonText: '重新生成', cancelButtonText: '取消', type: 'warning' }
    );
  } catch (e) {
    return;
  }
  startGenerate('all', true);
}

function onJobFinished(active) {
  stopPolling();
  if (!alive) return;
  const job = (active && active.job) || {};
  if (job.status === 'done') {
    const result = job.result && typeof job.result === 'object' ? job.result : {};
    const warnings = Array.isArray(result.warnings) ? result.warnings.filter(Boolean) : [];
    if (warnings.length) ElMessage.warning({ message: '生成完成，但有提示：' + warnings[0], duration: 6000, showClose: true });
    else ElMessage.success('生成完成，课程列表已刷新');
  }
  else if (job.status === 'error') ElMessage.error('生成失败：' + (job.error || job.message || '请稍后重试'));
  loadCourses();
  loadRoles(true);
}

async function pollJob(jobId) {
  if (!alive) return;
  const cur = activeJob.value;
  if (!cur || cur.jobId !== jobId) return;
  try {
    const res = await apiGet('/academy/jobs/' + encodeURIComponent(jobId));
    if (!alive) return;
    const now = activeJob.value;
    if (!now || now.jobId !== jobId) return;
    const job = (res && res.job) || res || {};
    now.job = job;
    now.pollError = '';
    now.failCount = 0;
    if (job.status === 'running') {
      schedulePoll(jobId, 1000);
      return;
    }
    onJobFinished(now);
  } catch (e) {
    if (!alive) return;
    const now = activeJob.value;
    if (!now || now.jobId !== jobId) return;
    now.pollError = (e && e.message) || '网络错误';
    now.failCount = (now.failCount || 0) + 1;
    if (now.failCount < 6) {
      schedulePoll(jobId, 1500);
    } else {
      now.job = { ...(now.job || {}), status: 'error', error: '任务状态获取失败：' + now.pollError };
      onJobFinished(now);
    }
  }
}

function dismissJob() {
  if (jobRunning.value) return;
  stopPolling();
  activeJob.value = null;
}

watch(selectedRoleId, () => {
  // 切换岗位时先清空旧列表，避免短暂显示上一个岗位的课程
  courses.value = [];
  coursesError.value = '';
  loadCourses();
});
onMounted(init);
onBeforeUnmount(() => { alive = false; stopPolling(); });
</script>
