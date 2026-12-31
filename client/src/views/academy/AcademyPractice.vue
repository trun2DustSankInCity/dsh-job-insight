<template>
  <div class="academy-practice">
    <div class="panel academy-filter-panel">
      <div class="academy-filter-bar">
        <el-select v-model="filters.roleId" placeholder="全部岗位" clearable class="academy-filter-item" aria-label="按岗位筛选" @change="onSearch">
          <el-option label="全部岗位" value="" />
          <el-option v-for="r in roleOptions" :key="roleIdOf(r)" :label="roleTitle(r)" :value="roleIdOf(r)" />
        </el-select>
        <el-select v-model="filters.kind" placeholder="全部题型" clearable class="academy-filter-item" aria-label="按题型筛选" @change="onSearch">
          <el-option v-for="k in QUESTION_KINDS" :key="k.value" :label="k.label" :value="k.value" />
        </el-select>
        <el-select v-model="filters.phase" placeholder="全部阶段" clearable class="academy-filter-item" aria-label="按阶段筛选" @change="onSearch">
          <el-option v-for="p in PHASE_OPTIONS" :key="p.value" :label="p.label" :value="p.value" />
        </el-select>
        <el-input
          v-model="filters.q"
          placeholder="搜索题干关键词…"
          clearable
          class="academy-filter-search"
          aria-label="搜索题目"
          @keyup.enter="onSearch"
        />
        <div class="academy-filter-actions">
          <el-button type="primary" :loading="loading" @click="onSearch">查询</el-button>
          <el-button :disabled="loading" @click="resetFilters">重置</el-button>
          <el-button :loading="expanding" :disabled="expanding || loading" @click="getMoreQuestions">获取更多题目</el-button>
        </div>
      </div>
    </div>

    <div v-if="error" class="error-box">
      {{ error }}
      <button class="btn ghost academy-inline-retry" @click="reloadWithFilters(queryStr(route.query.questionId))">重试</button>
    </div>

    <div v-else-if="loading && !questions.length" class="loading">正在加载题目…</div>

    <div v-else-if="!questions.length" class="empty academy-guide">
      <div class="academy-guide-title">{{ hasActiveFilters ? '没有符合条件的题目' : '题库还是空的' }}</div>
      <p v-if="hasActiveFilters">换个筛选条件试试，或清空筛选查看全部题目。</p>
      <p v-else>还没有练习题。可以到「课程学习」按目标岗位生成题库，或在「内容管理」先添加目标岗位。</p>
      <div class="academy-guide-actions">
        <template v-if="hasActiveFilters">
          <el-button type="primary" @click="resetFilters">清空筛选</el-button>
        </template>
        <template v-else>
          <router-link class="btn primary" to="/academy/courses">去课程学习生成</router-link>
          <router-link class="btn ghost" to="/academy/library">内容管理</router-link>
        </template>
      </div>
    </div>

    <div v-else class="academy-practice-layout">
      <aside class="panel academy-question-panel">
        <div class="academy-question-panel-head">
          <h3 class="academy-card-title">题目列表</h3>
          <span class="academy-card-sub">共 {{ Math.max(total, questions.length) }} 题</span>
        </div>
        <div class="academy-question-list">
          <button
            v-for="(q, i) in questions"
            :key="questionKey(q, i)"
            type="button"
            class="academy-question-item"
            :class="{ 'is-active': i === selectedIndex, 'is-done': isDone(q) }"
            :aria-current="i === selectedIndex ? 'true' : undefined"
            @click="selectIndex(i)"
          >
            <span class="academy-q-top">
              <span class="academy-q-index">{{ i + 1 }}</span>
              <span class="chip">{{ kindLabel(q.kind) }}</span>
              <span v-if="isDone(q)" class="chip green">已作答</span>
            </span>
            <span class="academy-q-stem">{{ q.stem || '（题干为空）' }}</span>
          </button>
        </div>
        <div v-if="hasMore" class="academy-load-more">
          <el-button size="small" :loading="loadingMore" :disabled="loadingMore" @click="loadMore">加载更多题目</el-button>
        </div>
      </aside>

      <section class="panel academy-practice-main">
        <div class="academy-practice-nav">
          <div class="academy-practice-progress">
            <strong>第 {{ selectedIndex + 1 }} 题</strong>
            <span class="academy-practice-total">/ 共 {{ Math.max(total, questions.length) }} 题</span>
            <span v-if="sessionStats.answered > 0" class="chip gray academy-practice-session">
              本次已答 {{ sessionStats.answered }} 题 · 正确率 {{ sessionAccuracy }}%
            </span>
          </div>
          <div class="academy-practice-navbtns">
            <AcademyAsk
              v-if="selectedQuestion"
              context-type="question"
              :context-id="selectedQuestion.questionId !== undefined && selectedQuestion.questionId !== null ? String(selectedQuestion.questionId) : ''"
              :role-id="selectedQuestion.roleId ? String(selectedQuestion.roleId) : fs(filters.roleId)"
            />
            <el-button size="small" :disabled="selectedIndex <= 0" @click="goPrev">上一题</el-button>
            <el-button size="small" :disabled="!hasNext" :loading="loadingMore && selectedIndex + 1 >= questions.length" @click="goNext">下一题</el-button>
          </div>
        </div>

        <QuizRunner
          v-if="selectedQuestion"
          :key="quizKey"
          :question="selectedQuestion"
          :phase="filters.phase || selectedQuestion.phase || undefined"
          scope="practice"
          @submitted="onSubmitted"
        />
        <div v-else class="empty academy-empty-sm">请选择左侧题目开始练习</div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { apiGet, apiSend } from '../../api';
import QuizRunner from '../../components/QuizRunner.vue';
import AcademyAsk from '../../components/AcademyAsk.vue';
import { QUESTION_KINDS, PHASE_OPTIONS, kindLabel, queryStr } from './shared.js';

const route = useRoute();
const PAGE_SIZE = 20;

const filters = reactive({
  roleId: queryStr(route.query.roleId),
  kind: '',
  phase: '',
  q: '',
});

const roles = ref([]);
const questions = ref([]);
const total = ref(0);
const serverLoaded = ref(0);
const selectedIndex = ref(-1);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref('');
const doneSet = ref(new Set());
const sessionStats = reactive({ answered: 0, correct: 0 });
const expanding = ref(false);
let seq = 0;

function roleIdOf(r) {
  if (!r) return '';
  const v = r.roleId ?? r.role_id ?? r.id ?? '';
  return v === '' || v === null || v === undefined ? '' : String(v);
}
function roleTitle(r) {
  if (!r) return '';
  return r.title || r.name || roleIdOf(r) || '未命名岗位';
}
const roleOptions = computed(() => roles.value);
const selectedQuestion = computed(() => questions.value[selectedIndex.value] || null);
const quizKey = computed(() => {
  const q = selectedQuestion.value;
  if (!q) return 'empty';
  return q.questionId !== undefined && q.questionId !== null && q.questionId !== '' ? 'q-' + String(q.questionId) : 'idx-' + selectedIndex.value;
});
const hasMore = computed(() => serverLoaded.value < total.value);
const hasNext = computed(() => selectedIndex.value + 1 < questions.value.length || hasMore.value);
const hasActiveFilters = computed(() => !!(fs(filters.roleId) || fs(filters.kind) || fs(filters.phase) || fs(filters.q).trim()));
const sessionAccuracy = computed(() => (sessionStats.answered > 0 ? Math.round((sessionStats.correct / sessionStats.answered) * 1000) / 10 : 0));

function fs(v) { return typeof v === 'string' ? v : ''; }
function questionKey(q, i) {
  if (q && q.questionId !== undefined && q.questionId !== null && q.questionId !== '') return 'q-' + String(q.questionId);
  return 'idx-' + i;
}
function isDone(q) {
  return !!(q && q.questionId !== undefined && q.questionId !== null && doneSet.value.has(String(q.questionId)));
}

function buildParams(offset = 0, limit = PAGE_SIZE) {
  const params = { limit, offset, includeAnswers: 0 };
  if (fs(filters.roleId)) params.roleId = filters.roleId;
  if (fs(filters.kind)) params.kind = filters.kind;
  if (fs(filters.phase)) params.phase = filters.phase;
  const q = fs(filters.q).trim();
  if (q) params.q = q;
  return params;
}

async function loadRoles() {
  try {
    const res = await apiGet('/academy/roles');
    const list = Array.isArray(res) ? res : (res && res.roles);
    if (Array.isArray(list)) roles.value = list.filter(Boolean);
  } catch (e) { /* 岗位下拉加载失败不影响题目列表 */ }
}

async function fetchSingleQuestion(id) {
  try {
    const res = await apiGet('/academy/questions/' + encodeURIComponent(id), { includeAnswers: 0 });
    const q = res && (res.question || res);
    if (q && typeof q === 'object' && q.questionId !== undefined && q.questionId !== null) return q;
    return null;
  } catch (e) {
    return null;
  }
}

async function restoreSelection(preferredId, notify = true, token) {
  const pid = preferredId ? String(preferredId) : '';
  if (pid) {
    let idx = questions.value.findIndex((q) => String(q.questionId) === pid);
    if (idx < 0) {
      const extra = await fetchSingleQuestion(pid);
      if (token !== undefined && token !== seq) return; // 等待期间筛选已变化，丢弃过期结果
      if (extra) {
        questions.value = [extra, ...questions.value];
        idx = 0;
      }
    }
    if (idx >= 0) {
      selectedIndex.value = idx;
      return;
    }
    if (notify && questions.value.length) ElMessage.info('未找到指定题目，已为你显示其他题目');
  }
  selectedIndex.value = questions.value.length ? 0 : -1;
}

async function loadQuestions(opts = {}) {
  const reset = opts.reset !== false;
  const preferredId = opts.preferredId || '';
  const my = ++seq;
  if (reset) loading.value = true;
  else loadingMore.value = true;
  if (reset) error.value = '';
  const offset = reset ? 0 : serverLoaded.value;
  const limit = reset && opts.limit ? opts.limit : PAGE_SIZE;
  let ok = false;
  try {
    const res = await apiGet('/academy/questions', buildParams(offset, limit));
    if (my !== seq) return;
    const raw = Array.isArray(res) ? res : (res && res.questions);
    const list = (Array.isArray(raw) ? raw : []).filter((q) => q && typeof q === 'object');
    const t = Number(res && res.total);
    if (reset) {
      questions.value = list;
      total.value = Number.isFinite(t) ? t : list.length;
      serverLoaded.value = list.length;
    } else {
      const seen = new Set(questions.value.map((q) => String(q.questionId)));
      questions.value = questions.value.concat(list.filter((q) => !seen.has(String(q.questionId))));
      serverLoaded.value += list.length;
      total.value = Number.isFinite(t) ? t : Math.max(total.value, serverLoaded.value);
    }
    ok = true;
  } catch (e) {
    if (my !== seq) return;
    const msg = '加载题目失败：' + ((e && e.message) || '请稍后重试');
    if (reset) error.value = msg;
    else ElMessage.error(msg);
  } finally {
    if (my === seq) {
      loading.value = false;
      loadingMore.value = false;
    }
  }
  if (!ok || my !== seq) return;
  if (reset) {
    await restoreSelection(preferredId, true, my);
  }
}

function reloadWithFilters(preferredId = '') {
  selectedIndex.value = -1;
  questions.value = [];
  total.value = 0;
  serverLoaded.value = 0;
  error.value = '';
  return loadQuestions({ reset: true, preferredId });
}

function onSearch() {
  reloadWithFilters('');
}

function resetFilters() {
  filters.roleId = '';
  filters.kind = '';
  filters.phase = '';
  filters.q = '';
  reloadWithFilters('');
}

function selectIndex(i) {
  if (i < 0 || i >= questions.value.length) return;
  selectedIndex.value = i;
}

function loadMore() {
  if (loadingMore.value || loading.value || !hasMore.value) return Promise.resolve();
  return loadQuestions({ reset: false });
}

async function goNext() {
  if (selectedIndex.value + 1 < questions.value.length) {
    selectedIndex.value += 1;
    return;
  }
  if (hasMore.value) {
    await loadMore();
    if (selectedIndex.value + 1 < questions.value.length) selectedIndex.value += 1;
  }
}

function goPrev() {
  if (selectedIndex.value > 0) selectedIndex.value -= 1;
}

function onSubmitted(result) {
  const q = selectedQuestion.value;
  if (!q) return;
  const id = q.questionId !== undefined && q.questionId !== null ? String(q.questionId) : '';
  if (id) {
    const next = new Set(doneSet.value);
    next.add(id);
    doneSet.value = next;
  }
  sessionStats.answered += 1;
  if (result && result.correct) sessionStats.correct += 1;
  refreshAfterSubmit();
}

async function refreshAfterSubmit() {
  const cur = selectedQuestion.value;
  const curId = cur && cur.questionId !== undefined && cur.questionId !== null ? String(cur.questionId) : '';
  if (!curId) return;
  const my = ++seq;
  try {
    const limit = Math.max(PAGE_SIZE, serverLoaded.value);
    const res = await apiGet('/academy/questions', buildParams(0, limit));
    if (my !== seq) return;
    const raw = Array.isArray(res) ? res : (res && res.questions);
    const list = (Array.isArray(raw) ? raw : []).filter((q) => q && typeof q === 'object');
    const t = Number(res && res.total);
    // 用户已切到别的题时，不再把选中项拉回刚刚提交的题
    const sel = selectedQuestion.value;
    if (!sel || String(sel.questionId) !== curId) return;
    // 只有当前题仍在刷新后的列表里才替换，避免异常响应把当前题和答题结果一起换走
    if (Array.isArray(raw) && list.some((q) => String(q.questionId) === curId)) {
      questions.value = list;
      serverLoaded.value = list.length;
      total.value = Number.isFinite(t) ? t : list.length;
      selectedIndex.value = questions.value.findIndex((q) => String(q.questionId) === curId);
    }
  } catch (e) { /* 列表刷新失败不打断当前答题 */ }
  finally {
    if (my === seq) { loading.value = false; loadingMore.value = false; }
  }
}

watch(
  () => [queryStr(route.query.roleId), queryStr(route.query.questionId)],
  ([rid, qid]) => {
    if ((rid || '') !== fs(filters.roleId)) filters.roleId = rid || '';
    reloadWithFilters(qid || '');
  }
);

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function getMoreQuestions() {
  if (expanding.value) return;
  const rid = fs(filters.roleId)
    || (selectedQuestion.value && selectedQuestion.value.roleId ? String(selectedQuestion.value.roleId) : '')
    || (roles.value.length === 1 ? roleIdOf(roles.value[0]) : '');
  if (!rid) {
    ElMessage.warning('请先选择要补充题目的目标岗位');
    return;
  }
  expanding.value = true;
  try {
    const res = await apiSend('/academy/roles/' + encodeURIComponent(rid) + '/generate', 'POST', { kind: 'more_questions', provider: 'auto' });
    const jobId = res && res.jobId;
    if (!jobId) throw new Error('未返回任务编号');
    let job = null;
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      await sleep(1500);
      const j = await apiGet('/academy/jobs/' + encodeURIComponent(jobId));
      job = j && j.job;
      if (job && job.status !== 'running') break;
    }
    if (!job) throw new Error('任务等待超时，请稍后刷新查看');
    if (job.status === 'done') {
      const created = Number(job.result && job.result.questionsCreated) || 0;
      ElMessage.success(created > 0 ? '已获取 ' + created + ' 道新题' : '没有新增题目，可能当前题库已覆盖相关知识点');
      await Promise.all([loadRoles(), loadQuestions({ reset: true, preferredId: '' })]);
    } else {
      ElMessage.error('获取更多题目失败：' + (job.error || job.message || '请稍后重试'));
    }
  } catch (e) {
    ElMessage.error('获取更多题目失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    expanding.value = false;
  }
}

onMounted(() => {
  loadRoles();
  loadQuestions({ reset: true, preferredId: queryStr(route.query.questionId) });
});
onBeforeUnmount(() => { seq++; });
</script>
