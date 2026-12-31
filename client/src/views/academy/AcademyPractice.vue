<template>
  <div class="academy-practice">
    <!-- 正在进行的随机练习 / 错题强化 -->
    <AcademyPracticeSession
      v-if="session"
      :key="session.id"
      :questions="session.questions"
      :title="session.title"
      :subtitle="session.subtitle"
      :scope="session.scope"
      @exit="exitSession"
      @wrongbook="gotoWrongbookFromSession"
    />

    <template v-else>
      <!-- 公共岗位选择 -->
      <div class="panel academy-filter-panel academy-practice-rolebar">
        <div class="academy-filter-bar">
          <span class="academy-filter-label">目标岗位</span>
          <el-select
            v-model="filters.roleId"
            placeholder="全部岗位"
            clearable
            class="academy-filter-item academy-practice-role-select"
            aria-label="选择练习岗位"
            @change="onRoleChange"
          >
            <el-option label="全部岗位" value="" />
            <el-option v-for="r in roleOptions" :key="roleIdOf(r)" :label="roleTitle(r)" :value="roleIdOf(r)" />
          </el-select>
          <span class="academy-practice-role-hint">技能分类与错题本按所选岗位统计；不选则包含全部岗位</span>
        </div>
      </div>

      <!-- 刷题模式切换 -->
      <div class="academy-practice-subnav" role="tablist" aria-label="刷题模式">
        <button
          v-for="t in practiceTabs"
          :key="t.key"
          type="button"
          role="tab"
          class="academy-subtab"
          :class="{ 'is-active': view === t.key }"
          :aria-selected="view === t.key ? 'true' : 'false'"
          @click="switchView(t.key)"
        >
          {{ t.label }}<span v-if="t.key === 'wrong' && wrongTotal > 0" class="academy-subtab-badge">{{ wrongTotal }}</span>
        </button>
      </div>

      <!-- 技能专项练习 -->
      <template v-if="view === 'skills'">
        <div class="panel academy-skill-panel">
          <div class="academy-skill-panel-head">
            <div>
              <h3 class="academy-card-title">按技能随机练习</h3>
              <span class="academy-card-sub">每次随机抽取 5 / 10 / 15 / 20 道新题，已做过的题自动排除</span>
            </div>
            <span class="academy-practice-overview">
              <span class="chip green">可练新题 {{ overall.fresh }}</span>
              <span class="chip danger">错题 {{ overall.wrong }}</span>
              <span class="chip gray">已做 {{ overall.attempted }} / {{ overall.total }}</span>
            </span>
          </div>

          <div v-if="skillsLoading && !skills.length" class="loading">正在加载技能分类…</div>
          <div v-else-if="!skills.length" class="empty academy-empty-sm">
            当前范围还没有题库，可以先到「课程学习」生成题库，或在「内容管理」添加目标岗位。
            <div class="academy-guide-actions academy-skill-empty-actions">
              <router-link class="btn primary" to="/academy/courses">去课程学习生成</router-link>
              <router-link class="btn ghost" to="/academy/library">内容管理</router-link>
            </div>
          </div>
          <template v-else>
            <div class="academy-skill-grid">
              <div
                class="academy-skill-card"
                :class="{ 'is-active': !selectedSkill }"
                role="button"
                tabindex="0"
                :aria-pressed="!selectedSkill"
                @click="selectedSkill = ''"
                @keydown.enter="selectedSkill = ''"
                @keydown.space.prevent="selectedSkill = ''"
              >
                <span class="academy-skill-card-name">全部技能</span>
                <span class="academy-skill-card-meta">新题 {{ overall.fresh }} · 错题 {{ overall.wrong }} · 已做 {{ overall.attempted }}/{{ overall.total }}</span>
                <span class="academy-skill-card-bar" aria-hidden="true"><span :style="{ width: donePercent(overall) + '%' }"></span></span>
              </div>
              <div
                v-for="s in skills"
                :key="s.name"
                class="academy-skill-card"
                :class="{ 'is-active': selectedSkill === s.name, 'is-empty': s.fresh === 0 }"
                role="button"
                tabindex="0"
                :aria-pressed="selectedSkill === s.name"
                @click="selectedSkill = s.name"
                @keydown.enter="selectedSkill = s.name"
                @keydown.space.prevent="selectedSkill = s.name"
              >
                <span class="academy-skill-card-name">{{ s.name }}</span>
                <span class="academy-skill-card-meta">新题 {{ s.fresh }} · 错题 {{ s.wrong }} · 已做 {{ s.attempted }}/{{ s.total }}</span>
                <span class="academy-skill-card-foot">
                  <span class="academy-skill-card-bar" aria-hidden="true"><span :style="{ width: donePercent(s) + '%' }"></span></span>
                  <button
                    v-if="s.name !== '综合'"
                    type="button"
                    class="academy-skill-card-more"
                    :disabled="acquiring"
                    :title="'获取更多「' + s.name + '」专项题'"
                    @click.stop="acquireMore({ skill: s.name })"
                  >获取更多</button>
                </span>
              </div>
            </div>

            <div class="academy-practice-start-row">
              <div class="academy-practice-count">
                <span class="academy-filter-label">每次练习</span>
                <div class="academy-count-options" role="group" aria-label="每次练习题数">
                  <button
                    v-for="n in PRACTICE_COUNTS"
                    :key="n"
                    type="button"
                    class="academy-count-btn"
                    :class="{ 'is-active': practiceCount === n }"
                    :aria-pressed="practiceCount === n"
                    @click="practiceCount = n"
                  >{{ n }} 题</button>
                </div>
              </div>
              <div class="academy-practice-start-actions">
                <span class="academy-practice-start-hint">{{ skillStartHint }}</span>
                <el-button type="primary" :loading="starting" :disabled="starting || availableFresh <= 0" @click="startSkillSession">开始随机练习</el-button>
              </div>
            </div>
            <p v-if="availableFresh === 0" class="academy-practice-empty-hint">
              这个分类已经没有未做的新题了。可以到「错题本」强化错题，或切换到其他技能 / 岗位继续练习。
            </p>

            <div class="academy-acquire-row">
              <div class="academy-acquire-head">
                <span class="academy-acquire-title">按题型获取更多专项题</span>
                <span class="academy-acquire-sub">公开版来源：许可证白名单开源题库、公开资料检索与 AI 定向出题；本地自用会合并本地题库，上传版本保持合规</span>
              </div>
              <div class="academy-acquire-buttons">
                <button
                  v-for="k in QUESTION_KINDS"
                  :key="k.value"
                  type="button"
                  class="academy-count-btn academy-acquire-kind-btn"
                  :disabled="acquiring"
                  :title="selectedSkill ? '获取更多「' + selectedSkill + '」的' + k.label + '专项题' : '获取更多' + k.label + '专项题'"
                  @click="acquireMore({ skill: selectedSkill || '', questionKind: k.value })"
                >获取更多{{ k.label }}</button>
              </div>
              <div v-if="acquiring" class="academy-acquire-status">正在获取「{{ acquiringLabel }}」的专项题，需要检索资料并生成，通常 30–90 秒，请稍候…</div>
            </div>
          </template>
        </div>
      </template>

      <!-- 错题本 -->
      <template v-else-if="view === 'wrong'">
        <div class="panel academy-wrong-panel">
          <div class="academy-skill-panel-head">
            <div>
              <h3 class="academy-card-title">错题本</h3>
              <span class="academy-card-sub">最近一次作答仍错误的题目会自动收录；在错题强化中答对后自动移出</span>
            </div>
            <span class="academy-practice-overview">
              <span class="chip danger">当前错题 {{ wrongTotal }} 道</span>
            </span>
          </div>

          <div v-if="wrongLoading && !wrongQuestions.length" class="loading">正在加载错题本…</div>
          <template v-else>
            <div class="academy-practice-start-row">
              <div class="academy-practice-count">
                <span class="academy-filter-label">每次强化</span>
                <div class="academy-count-options" role="group" aria-label="错题强化题数">
                  <button
                    v-for="n in PRACTICE_COUNTS"
                    :key="n"
                    type="button"
                    class="academy-count-btn"
                    :class="{ 'is-active': wrongCount === n }"
                    :aria-pressed="wrongCount === n"
                    @click="wrongCount = n"
                  >{{ n }} 题</button>
                </div>
              </div>
              <div class="academy-practice-start-actions">
                <span class="academy-practice-start-hint">{{ wrongStartHint }}</span>
                <el-button type="primary" :loading="startingWrong" :disabled="startingWrong || wrongTotal === 0" @click="startWrongSession">开始错题强化</el-button>
              </div>
            </div>

            <div v-if="!wrongQuestions.length" class="empty academy-empty-sm">
              太棒了，当前范围没有错题。练习中答错的题会自动出现在这里。
            </div>
            <div v-else class="academy-wrong-list">
              <div v-for="(q, i) in wrongQuestions" :key="q.questionId" class="academy-wrong-item">
                <div class="academy-wrong-item-main">
                  <div class="chips">
                    <span class="academy-q-index">{{ i + 1 }}</span>
                    <span class="chip">{{ kindLabel(q.kind) }}</span>
                    <span v-for="tag in q.skillTags || []" :key="tag" class="chip">{{ tag }}</span>
                    <span class="chip gray">答错 {{ q.attempts }} 次</span>
                  </div>
                  <div class="academy-wrong-stem">{{ q.stem || '（题干为空）' }}</div>
                  <div class="academy-wrong-last">最近作答：{{ formatWrongAnswer(q) }} · {{ fmtDateTime(q.lastAttempt && q.lastAttempt.submittedAt) }}</div>
                </div>
                <div class="academy-wrong-item-actions">
                  <el-button size="small" type="primary" plain @click="openAnalysis(q)">AI 解析</el-button>
                </div>
              </div>
            </div>
          </template>
        </div>
      </template>

      <!-- 全部题库：保留原有列表、逐题刷题与 AI 提问 -->
      <template v-else>
        <div class="panel academy-filter-panel">
          <div class="academy-filter-bar">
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
      </template>
    </template>

    <!-- AI 错题解析弹窗 -->
    <el-dialog
      v-model="analysis.visible"
      title="AI 错题解析"
      width="min(780px, 94vw)"
      class="academy-dialog academy-analysis-dialog"
      :close-on-click-modal="false"
    >
      <div v-if="analysis.question" class="academy-analysis-context">
        <div class="chips">
          <span class="chip">{{ kindLabel(analysis.question.kind) }}</span>
          <span v-for="tag in analysis.question.skillTags || []" :key="tag" class="chip">{{ tag }}</span>
        </div>
        <div class="academy-analysis-stem">{{ analysis.question.stem || '（题干为空）' }}</div>
      </div>

      <div v-if="analysis.loading" class="academy-analysis-loading">
        <span class="academy-analysis-spinner" aria-hidden="true"></span>
        <div>
          <strong>正在分析这道错题…</strong>
          <p>优先使用本地模型，通常需要 10–30 秒；本地不可用时会自动切换到 API。</p>
        </div>
      </div>

      <div v-else-if="analysis.error" class="academy-analysis-error">
        <div class="error-box">{{ analysis.error }}</div>
        <el-button size="small" @click="retryAnalysis">重试</el-button>
      </div>

      <div v-else-if="analysis.data" class="academy-analysis-result">
        <div class="academy-analysis-meta">
          <span v-if="analysisProviderText" class="chip gray">{{ analysisProviderText }}</span>
          <span v-if="analysis.cached" class="chip gray">已缓存</span>
        </div>
        <div v-if="analysis.data.summary" class="academy-analysis-summary">{{ analysis.data.summary }}</div>
        <div class="academy-analysis-block">
          <div class="academy-result-k">错在哪</div>
          <div class="academy-pre academy-analysis-text">{{ analysis.data.mistake }}</div>
        </div>
        <div v-if="(analysis.data.missingKnowledge || []).length" class="academy-analysis-block">
          <div class="academy-result-k">缺少的知识点</div>
          <ul class="academy-analysis-list">
            <li v-for="(x, i) in analysis.data.missingKnowledge" :key="'m-' + i">{{ x }}</li>
          </ul>
        </div>
        <div v-if="(analysis.data.improvement || []).length" class="academy-analysis-block">
          <div class="academy-result-k">怎么加强</div>
          <ul class="academy-analysis-list">
            <li v-for="(x, i) in analysis.data.improvement" :key="'i-' + i">{{ x }}</li>
          </ul>
        </div>
        <div v-if="(analysis.data.keyPoints || []).length" class="academy-analysis-block">
          <div class="academy-result-k">关键要点</div>
          <ul class="academy-analysis-list">
            <li v-for="(x, i) in analysis.data.keyPoints" :key="'k-' + i">{{ x }}</li>
          </ul>
        </div>
      </div>

      <template #footer>
        <div class="academy-analysis-footer">
          <span class="academy-analysis-note">解析由 AI 生成，仅供学习参考；请结合教材与题目解析核对。</span>
          <div class="academy-analysis-actions">
            <el-button v-if="analysis.data && !analysis.loading" :disabled="analysis.loading" @click="retryAnalysis">重新分析</el-button>
            <el-button @click="analysis.visible = false">关闭</el-button>
          </div>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { apiGet, apiSend } from '../../api';
import QuizRunner from '../../components/QuizRunner.vue';
import AcademyAsk from '../../components/AcademyAsk.vue';
import AcademyPracticeSession from '../../components/AcademyPracticeSession.vue';
import { QUESTION_KINDS, PHASE_OPTIONS, kindLabel, queryStr, fmtAnswer, fmtDateTime } from './shared.js';

const route = useRoute();
const PAGE_SIZE = 20;
const PRACTICE_COUNTS = [5, 10, 15, 20];
const EMPTY_BUCKET = { total: 0, fresh: 0, attempted: 0, wrong: 0, correct: 0 };

const filters = reactive({
  roleId: queryStr(route.query.roleId),
  kind: '',
  phase: '',
  q: '',
});

const practiceTabs = [
  { key: 'skills', label: '技能专项练习' },
  { key: 'wrong', label: '错题本' },
  { key: 'all', label: '全部题库' },
];
const view = ref(queryStr(route.query.questionId) ? 'all' : 'skills');

// ---- 角色 ----
const roles = ref([]);
const roleOptions = computed(() => roles.value);
function roleIdOf(r) {
  if (!r) return '';
  const v = r.roleId ?? r.role_id ?? r.id ?? '';
  return v === '' || v === null || v === undefined ? '' : String(v);
}
function roleTitle(r) {
  if (!r) return '';
  return r.title || r.name || roleIdOf(r) || '未命名岗位';
}
function fs(v) { return typeof v === 'string' ? v : ''; }

async function loadRoles() {
  try {
    const res = await apiGet('/academy/roles');
    const list = Array.isArray(res) ? res : (res && res.roles);
    if (Array.isArray(list)) roles.value = list.filter(Boolean);
  } catch (e) { /* 岗位下拉加载失败不影响刷题 */ }
}

// ---- 技能专项 ----
const skills = ref([]);
const overall = ref({ ...EMPTY_BUCKET });
const skillsLoading = ref(false);
const selectedSkill = ref('');
const practiceCount = ref(10);
const starting = ref(false);
const acquiring = ref(false);
const acquiringLabel = ref('');
const session = ref(null);

const selectedSkillData = computed(() => (selectedSkill.value ? skills.value.find((s) => s.name === selectedSkill.value) : null));
const availableFresh = computed(() => (selectedSkill.value ? (selectedSkillData.value ? selectedSkillData.value.fresh : 0) : overall.value.fresh));
const skillStartHint = computed(() => {
  if (availableFresh.value <= 0) return selectedSkill.value ? '这个技能暂无未做新题' : '当前范围暂无未做新题';
  if (availableFresh.value < practiceCount.value) return '剩余新题 ' + availableFresh.value + ' 道，本次将练习 ' + availableFresh.value + ' 道';
  return '将从「' + (selectedSkill.value || '全部技能') + '」未做过的题中随机抽取 ' + practiceCount.value + ' 道';
});
const wrongTotal = ref(0);

function donePercent(bucket) {
  if (!bucket || !bucket.total) return 0;
  return Math.min(100, Math.round((bucket.attempted / bucket.total) * 100));
}

async function loadSkills() {
  skillsLoading.value = true;
  try {
    const res = await apiGet('/academy/practice/skills', { roleId: fs(filters.roleId) || undefined });
    skills.value = Array.isArray(res && res.skills) ? res.skills : [];
    overall.value = { ...EMPTY_BUCKET, ...((res && res.overall) || {}) };
    if (selectedSkill.value && !skills.value.some((s) => s.name === selectedSkill.value)) selectedSkill.value = '';
  } catch (e) {
    ElMessage.error('加载技能分类失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    skillsLoading.value = false;
  }
}

async function startSkillSession() {
  if (starting.value) return;
  if (availableFresh.value <= 0) {
    ElMessage.warning('当前分类暂无未做的新题，可以到错题本强化或切换其他分类');
    return;
  }
  starting.value = true;
  try {
    const res = await apiSend('/academy/practice/session', 'POST', {
      roleId: fs(filters.roleId) || undefined,
      skill: selectedSkill.value || '',
      count: practiceCount.value,
      mode: 'new',
    });
    const list = Array.isArray(res && res.questions) ? res.questions : [];
    if (!list.length) {
      ElMessage.warning('当前分类暂无未做的新题了，可以到错题本强化或切换其他分类');
      await loadSkills();
      return;
    }
    if (res.truncated) ElMessage.info('剩余新题不足，本次共 ' + list.length + ' 题');
    session.value = {
      id: 'skill-' + Date.now(),
      title: (selectedSkill.value || '全部技能') + ' · 随机练习',
      subtitle: '技能专项 · 随机抽取 ' + list.length + ' 题' + (res.truncated ? '（剩余新题不足）' : ''),
      scope: 'skill',
      questions: list,
    };
  } catch (e) {
    ElMessage.error('开始练习失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    starting.value = false;
  }
}

// 按技能 / 题型向目标岗位补充专项题
async function acquireMore(opts = {}) {
  if (acquiring.value) return;
  const rid = fs(filters.roleId) || (roles.value.length === 1 ? roleIdOf(roles.value[0]) : '');
  if (!rid) {
    ElMessage.warning('请先在上方选择目标岗位，再获取该专项的更多题目');
    return;
  }
  const skillName = opts.skill || '';
  const qk = opts.questionKind || '';
  acquiring.value = true;
  acquiringLabel.value = [skillName, qk ? kindLabel(qk) : ''].filter(Boolean).join(' · ') || '全部题型';
  try {
    const body = { kind: 'more_questions', provider: 'auto' };
    if (skillName) body.skill = skillName;
    if (qk) body.questionKind = qk;
    const res = await apiSend('/academy/roles/' + encodeURIComponent(rid) + '/generate', 'POST', body);
    const jobId = res && res.jobId;
    if (!jobId) throw new Error('未返回任务编号');
    let job = null;
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      await sleep(1500);
      const j = await apiGet('/academy/jobs/' + encodeURIComponent(jobId));
      job = j && j.job;
      if (job && job.status !== 'running') break;
    }
    if (!job) {
      ElMessage.warning('专项题任务仍在后台运行，请稍后刷新查看');
      return;
    }
    if (job.status === 'done') {
      const created = Number(job.result && job.result.questionsCreated) || 0;
      if (created > 0) {
        ElMessage.success('已补充 ' + created + ' 道「' + acquiringLabel.value + '」专项题');
      } else {
        const warnings = job.result && Array.isArray(job.result.warnings) ? job.result.warnings : [];
        ElMessage.warning(warnings.length ? '没有新增题目：' + warnings[0] : '没有新增题目，可能该专项已覆盖或资料不足');
      }
      await refreshPracticeStats();
    } else {
      ElMessage.error('获取专项题失败：' + (job.error || job.message || '请稍后重试'));
    }
  } catch (e) {
    ElMessage.error('获取专项题失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    acquiring.value = false;
    acquiringLabel.value = '';
  }
}

// ---- 错题本 ----
const wrongQuestions = ref([]);
const wrongLoading = ref(false);
const wrongCount = ref(10);
const startingWrong = ref(false);
const wrongStartHint = computed(() => {
  if (wrongTotal.value <= 0) return '暂无错题，先去技能练习吧';
  if (wrongTotal.value < wrongCount.value) return '当前只有 ' + wrongTotal.value + ' 道错题，本次将全部强化';
  return '将从错题本随机抽取 ' + wrongCount.value + ' 道进行强化';
});

async function loadWrong() {
  wrongLoading.value = true;
  try {
    const res = await apiGet('/academy/practice/wrongbook', { roleId: fs(filters.roleId) || undefined });
    wrongQuestions.value = Array.isArray(res && res.questions) ? res.questions : [];
    wrongTotal.value = Number(res && res.total);
    if (!Number.isFinite(wrongTotal.value)) wrongTotal.value = wrongQuestions.value.length;
  } catch (e) {
    ElMessage.error('加载错题本失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    wrongLoading.value = false;
  }
}

function formatWrongAnswer(q) {
  if (!q || !q.lastAttempt) return '（无）';
  const raw = q.lastAttempt.userAnswer;
  if (raw === null || raw === undefined || raw === '') return '（空）';
  try {
    const text = fmtAnswer(raw, q);
    return String(text).slice(0, 240);
  } catch (e) {
    return typeof raw === 'string' ? raw.slice(0, 240) : JSON.stringify(raw).slice(0, 240);
  }
}

async function startWrongSession() {
  if (startingWrong.value) return;
  if (wrongTotal.value <= 0) {
    ElMessage.warning('当前没有错题，先去技能练习吧');
    return;
  }
  startingWrong.value = true;
  try {
    const res = await apiSend('/academy/practice/session', 'POST', {
      roleId: fs(filters.roleId) || undefined,
      skill: '',
      count: wrongCount.value,
      mode: 'wrong',
    });
    const list = Array.isArray(res && res.questions) ? res.questions : [];
    if (!list.length) {
      ElMessage.info('当前没有可强化的错题了');
      await loadWrong();
      return;
    }
    if (res.truncated) ElMessage.info('当前错题不足 ' + res.requested + ' 道，本次共 ' + list.length + ' 题');
    session.value = {
      id: 'wrong-' + Date.now(),
      title: '错题强化 · 随机练习',
      subtitle: '错题强化 · 随机抽取 ' + list.length + ' 题' + (res.truncated ? '（错题不足）' : ''),
      scope: 'wrongbook',
      questions: list,
    };
  } catch (e) {
    ElMessage.error('开始错题强化失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    startingWrong.value = false;
  }
}

async function refreshPracticeStats() {
  await Promise.all([loadSkills(), loadWrong()]);
}

async function exitSession() {
  session.value = null;
  await refreshPracticeStats();
  if (view.value === 'all') await reloadWithFilters('');
}

async function gotoWrongbookFromSession() {
  session.value = null;
  view.value = 'wrong';
  await refreshPracticeStats();
}

async function switchView(next) {
  if (!['skills', 'wrong', 'all'].includes(next)) return;
  view.value = next;
  if (next === 'skills') await loadSkills();
  else if (next === 'wrong') await loadWrong();
  else await reloadWithFilters('');
}

async function onRoleChange() {
  selectedSkill.value = '';
  if (view.value === 'all') {
    await reloadWithFilters('');
  } else {
    await refreshPracticeStats();
  }
}

// ---- AI 错题解析 ----
const analysis = reactive({
  visible: false, question: null, loading: false, error: '', data: null,
  provider: '', model: '', cached: false,
});
const analysisProviderText = computed(() => {
  const p = analysis.provider === 'local' ? '本地模型' : (analysis.provider === 'deepseek' ? 'DeepSeek' : analysis.provider);
  return [p, analysis.model].filter(Boolean).join(' · ');
});

function openAnalysis(q) {
  analysis.visible = true;
  analysis.question = q;
  analysis.error = '';
  analysis.data = null;
  analysis.provider = '';
  analysis.model = '';
  analysis.cached = false;
  analyze(q, false);
}

async function analyze(q, force) {
  if (!q || analysis.loading) return;
  analysis.loading = true;
  analysis.error = '';
  if (force) analysis.data = null;
  try {
    const res = await apiSend('/academy/questions/' + encodeURIComponent(q.questionId) + '/analysis', 'POST', force ? { force: true } : {});
    analysis.data = res && res.analysis ? res.analysis : null;
    analysis.provider = res && res.provider ? String(res.provider) : '';
    analysis.model = res && res.model ? String(res.model) : '';
    analysis.cached = !!(res && res.cached);
    if (!analysis.data) analysis.error = 'AI 没有返回有效的解析内容，请重试。';
  } catch (e) {
    analysis.error = '生成解析失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    analysis.loading = false;
  }
}

function retryAnalysis() {
  if (analysis.question && !analysis.loading) analyze(analysis.question, true);
}

// ---- 全部题库（原有列表刷题逻辑） ----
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
    const sel = selectedQuestion.value;
    if (!sel || String(sel.questionId) !== curId) return;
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
    const nextRid = rid || '';
    if (nextRid !== fs(filters.roleId)) {
      filters.roleId = nextRid;
      selectedSkill.value = '';
    }
    if (qid) {
      view.value = 'all';
      reloadWithFilters(qid || '');
    } else if (view.value === 'all') {
      reloadWithFilters('');
    } else {
      refreshPracticeStats();
    }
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
  loadSkills();
  loadWrong();
  if (view.value === 'all') loadQuestions({ reset: true, preferredId: queryStr(route.query.questionId) });
});
onBeforeUnmount(() => { seq++; });
</script>
