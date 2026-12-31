<template>
  <div class="academy-library">
    <div class="academy-toolbar academy-toolbar-panel">
      <div class="academy-toolbar-left">
        <span class="chip">目标岗位 {{ roles.length }}</span>
        <span class="chip">课程 {{ courses.length }}</span>
        <span class="chip">题目 {{ total }}<template v-if="hasQuestionFilters">（当前筛选）</template></span>
      </div>
      <div class="academy-toolbar-right">
        <el-button :loading="syncing" :disabled="syncing" @click="syncResume">从简历同步岗位</el-button>
        <el-button type="primary" @click="openAddRole">＋ 添加目标岗位</el-button>
      </div>
    </div>

    <!-- 目标岗位 -->
    <section class="panel academy-library-section">
      <div class="academy-section-head">
        <div>
          <h3 class="academy-card-title">目标岗位</h3>
          <span class="academy-card-sub">岗位是课程与题库的生成依据；简历经历与学历推荐的岗位会出现在备选列表，可编辑或删除，删除后不再自动推荐</span>
        </div>
        <el-button size="small" :loading="rolesLoading" @click="loadRoles">刷新</el-button>
      </div>

      <div v-if="roleError" class="error-box">
        {{ roleError }}
        <button class="btn ghost academy-inline-retry" @click="loadRoles">重试</button>
      </div>
      <div v-else-if="rolesLoading && !roles.length" class="loading">正在加载目标岗位…</div>
      <div v-else-if="!roles.length" class="empty academy-empty-sm">
        还没有目标岗位。
        <button class="btn sm primary academy-inline-btn" @click="openAddRole">添加第一个岗位</button>
      </div>
      <div v-else class="academy-lib-role-grid">
        <div v-for="r in roles" :key="roleIdOf(r)" class="academy-lib-role-card">
          <div class="academy-role-card-head">
            <strong class="academy-role-title">{{ roleTitle(r) }}</strong>
            <span v-if="r.source" class="chip gray">{{ roleSourceLabel(r.source) }}</span>
          </div>
          <div v-if="r.city || r.level" class="chips">
            <span v-if="r.city" class="chip gray">{{ r.city }}</span>
            <span v-if="r.level" class="chip gray">{{ r.level }}</span>
          </div>
          <div v-if="skillsOf(r).length" class="chips academy-role-skills">
            <span v-for="s in skillsOf(r)" :key="s" class="chip">{{ s }}</span>
          </div>
          <p v-if="r.notes" class="academy-role-notes">{{ r.notes }}</p>
          <span v-if="roleStatsText(r)" class="academy-role-stats">{{ roleStatsText(r) }}</span>
          <div class="academy-lib-role-actions">
            <el-button size="small" :disabled="!!roleDeleting" @click="goGenerate(r)">生成内容</el-button>
            <el-button size="small" :disabled="!!roleDeleting" @click="openEditRole(r)">编辑</el-button>
            <el-button
              size="small"
              type="danger"
              plain
              :loading="roleDeleting === roleIdOf(r)"
              :disabled="!!roleDeleting"
              @click="deleteRole(r)"
            >删除</el-button>
          </div>
        </div>
      </div>
    </section>

    <!-- 课程管理 -->
    <section class="panel academy-library-section">
      <div class="academy-section-head">
        <div>
          <h3 class="academy-card-title">课程管理</h3>
          <span class="academy-card-sub">共 {{ courses.length }} 门课程 · 删除课程会同时移除它的课时与练习</span>
        </div>
        <el-button size="small" :loading="coursesLoading" @click="loadCourses">刷新</el-button>
      </div>

      <div v-if="coursesError" class="error-box">
        {{ coursesError }}
        <button class="btn ghost academy-inline-retry" @click="loadCourses">重试</button>
      </div>
      <div v-else-if="coursesLoading && !courses.length" class="loading">正在加载课程…</div>
      <div v-else-if="!courses.length" class="empty academy-empty-sm">
        还没有课程，去「课程学习」选择岗位后生成课程吧。
        <router-link class="academy-inline-link" to="/academy/courses">去课程学习 →</router-link>
      </div>
      <div v-else class="academy-table-wrap">
        <table class="data-table academy-table">
          <thead>
            <tr>
              <th>课程</th>
              <th>目标岗位</th>
              <th>难度</th>
              <th>状态</th>
              <th>课时</th>
              <th>来源</th>
              <th>创建时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in courses" :key="c.courseId">
              <td class="academy-col-main">
                <router-link class="academy-course-link" :to="courseLink(c)">{{ c.title || '未命名课程' }}</router-link>
                <div v-if="c.summary" class="academy-table-sub">{{ c.summary }}</div>
              </td>
              <td>{{ courseRoleTitle(c) }}</td>
              <td>{{ difficultyLabel(c.difficulty) || '—' }}</td>
              <td><span class="chip" :class="statusTone(c.status)">{{ courseStatusLabel(c.status) }}</span></td>
              <td class="academy-nowrap">{{ num(c.completedLessons) }} / {{ num(c.lessonCount) }}</td>
              <td>{{ countSources(c.sources) }}</td>
              <td class="academy-nowrap">{{ fmtDate(c.createdAt) }}</td>
              <td>
                <div class="academy-table-actions">
                  <router-link class="btn sm ghost" :to="courseLink(c)">查看</router-link>
                  <el-button
                    size="small"
                    type="danger"
                    plain
                    :loading="courseDeleting === String(c.courseId)"
                    :disabled="!!courseDeleting"
                    @click="deleteCourse(c)"
                  >删除</el-button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 题库管理 -->
    <section class="panel academy-library-section">
      <div class="academy-section-head">
        <div>
          <h3 class="academy-card-title">题库管理</h3>
          <span class="academy-card-sub">共 {{ total }} 题{{ hasQuestionFilters ? '（当前筛选）' : '' }} · 支持按岗位 / 题型 / 阶段筛选、勾选批量处理与按当前筛选整体处理</span>
        </div>
        <div class="academy-question-tools">
          <span class="academy-show-answers-label">显示答案</span>
          <el-switch v-model="showAnswers" aria-label="显示答案" @change="onFilterChange" />
          <el-button size="small" :loading="questionsLoading" @click="loadQuestions">刷新</el-button>
        </div>
      </div>

      <div class="academy-filter-bar academy-library-filter-bar">
        <el-select v-model="filters.roleId" placeholder="全部岗位" clearable class="academy-filter-item" aria-label="按岗位筛选" @change="onFilterChange">
          <el-option label="全部岗位" value="" />
          <el-option v-for="r in roles" :key="roleIdOf(r)" :label="roleTitle(r)" :value="roleIdOf(r)" />
        </el-select>
        <el-select v-model="filters.kind" placeholder="全部题型" clearable class="academy-filter-item" aria-label="按题型筛选" @change="onFilterChange">
          <el-option v-for="k in QUESTION_KINDS" :key="k.value" :label="k.label" :value="k.value" />
        </el-select>
        <el-select v-model="filters.phase" placeholder="全部阶段" clearable class="academy-filter-item" aria-label="按阶段筛选" @change="onFilterChange">
          <el-option v-for="p in PHASE_OPTIONS" :key="p.value" :label="p.label" :value="p.value" />
        </el-select>
        <div class="academy-filter-actions">
          <el-button :disabled="!hasQuestionFilters" @click="resetQuestionFilters">清空筛选</el-button>
        </div>
      </div>

      <div class="academy-batch-bar">
        <div class="academy-kind-summary">
          <span class="academy-filter-label">题型分布</span>
          <button
            v-for="k in QUESTION_KINDS"
            :key="k.value"
            type="button"
            class="chip academy-kind-chip"
            :class="{ 'is-active': filters.kind === k.value }"
            :title="'按' + k.label + '筛选'"
            @click="toggleKindFilter(k.value)"
          >{{ k.label }} {{ summary.byKind && summary.byKind[k.value] ? summary.byKind[k.value] : 0 }}</button>
        </div>
        <div class="academy-batch-actions">
          <span class="academy-batch-count">已选 {{ selectedIds.length }} 题</span>
          <el-button size="small" :disabled="!selectedIds.length || !!batchBusy" :loading="batchBusy === 'deleteSelected'" @click="batchDeleteSelected">批量删除选中</el-button>
          <el-select v-model="batchPhase" size="small" placeholder="批量改阶段" style="width: 132px" :disabled="!selectedIds.length || !!batchBusy" aria-label="批量修改阶段" @change="applyBatchPhase">
            <el-option label="设为课内练习" value="inClass" />
            <el-option label="设为课后练习" value="afterClass" />
            <el-option label="设为刷题练习" value="practice" />
          </el-select>
          <el-select v-model="batchDifficulty" size="small" placeholder="批量改难度" style="width: 132px" :disabled="!selectedIds.length || !!batchBusy" aria-label="批量修改难度" @change="applyBatchDifficulty">
            <el-option label="设为初级" value="easy" />
            <el-option label="设为中级" value="medium" />
            <el-option label="设为高级" value="hard" />
          </el-select>
          <el-button size="small" type="danger" plain :disabled="!hasQuestionFilters || total === 0 || !!batchBusy" :loading="batchBusy === 'deleteFiltered'" @click="batchDeleteFiltered">按当前筛选整体删除（{{ total }} 题）</el-button>
        </div>
      </div>

      <div v-if="questionsError" class="error-box">
        {{ questionsError }}
        <button class="btn ghost academy-inline-retry" @click="loadQuestions">重试</button>
      </div>
      <div v-else-if="questionsLoading && !questions.length" class="loading">正在加载题库…</div>
      <div v-else-if="!questions.length" class="empty academy-empty-sm">
        {{ hasQuestionFilters ? '没有符合条件的题目。' : '题库还是空的，去「课程学习」生成题库吧。' }}
      </div>
      <div v-else class="academy-table-wrap">
        <table class="data-table academy-table academy-question-table">
          <thead>
            <tr>
              <th class="academy-select-col">
                <el-checkbox
                  :model-value="pageAllSelected"
                  :indeterminate="pageIndeterminate"
                  :disabled="!questions.length"
                  aria-label="选择本页全部题目"
                  @change="toggleSelectPage"
                />
              </th>
              <th>题目</th>
              <th>岗位</th>
              <th>题型</th>
              <th>阶段</th>
              <th>来源</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="q in questions" :key="q.questionId">
              <td class="academy-select-col">
                <el-checkbox
                  :model-value="selectedIds.includes(String(q.questionId))"
                  :aria-label="'选择题目 ' + (q.stem || '')"
                  @change="(checked) => toggleSelectOne(q, checked)"
                />
              </td>
              <td class="academy-col-main">
                <div class="academy-stem-text">{{ q.stem || '（题干为空）' }}</div>
                <div v-if="q.difficulty || toList(q.skillTags).length" class="chips academy-q-tags">
                  <span v-if="q.difficulty" class="chip gray">难度 {{ difficultyLabel(q.difficulty) }}</span>
                  <span v-for="t in toList(q.skillTags)" :key="t" class="chip">{{ t }}</span>
                </div>
                <a
                  v-if="externalUrl(q.sourceUrl)"
                  :href="externalUrl(q.sourceUrl)"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="academy-inline-link academy-q-source-link"
          >来源：{{ q.sourceRepo || 'GitHub 开源题库' }}<template v-if="q.sourceLicense"> · {{ q.sourceLicense }}</template><template v-if="q.sourceStars"> ★{{ q.sourceStars }}</template> ↗</a>
                <div v-if="showAnswers" class="academy-answer-box">
                  <div class="academy-answer-row">
                    <span class="academy-answer-label">答案</span>
                    <span class="academy-answer-text">{{ fmtAnswer(q.answer, q) }}</span>
                  </div>
                  <div v-if="q.referenceAnswer !== undefined && q.referenceAnswer !== null && q.referenceAnswer !== ''" class="academy-answer-row">
                    <span class="academy-answer-label">参考答案</span>
                    <span class="academy-answer-text">{{ stringifyValue(q.referenceAnswer) }}</span>
                  </div>
                  <div v-if="q.explanation !== undefined && q.explanation !== null && q.explanation !== ''" class="academy-answer-row">
                    <span class="academy-answer-label">解析</span>
                    <span class="academy-answer-text">{{ stringifyValue(q.explanation) }}</span>
                  </div>
                  <div v-if="toList(q.keywords).length" class="chips">
                    <span v-for="k in toList(q.keywords)" :key="k" class="chip gray">{{ k }}</span>
                  </div>
                </div>
              </td>
              <td>{{ questionRoleTitle(q) }}</td>
              <td><span class="chip">{{ kindLabel(q.kind) }}</span></td>
              <td>{{ phaseLabel(q.phase) }}</td>
              <td>{{ questionSourceLabel(q.source) }}</td>
              <td>
                <div class="academy-table-actions">
                  <el-button size="small" @click="goPractice(q)">去练习</el-button>
                  <el-button
                    size="small"
                    type="danger"
                    plain
                    :loading="questionDeleting === String(q.questionId)"
                    :disabled="!!questionDeleting"
                    @click="deleteQuestion(q)"
                  >删除</el-button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="total > pageSize" class="academy-pagination-row">
        <span class="academy-total-text">第 {{ page }} 页 · 共 {{ total }} 题</span>
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          layout="prev, pager, next"
          background
          @current-change="onPageChange"
        />
      </div>
    </section>

    <!-- 添加 / 编辑岗位 -->
    <el-dialog
      v-model="roleDialog"
      :title="roleDialogMode === 'edit' ? '编辑目标岗位' : '添加目标岗位'"
      width="min(560px, 94vw)"
      :close-on-click-modal="false"
      class="academy-dialog"
      @closed="onRoleDialogClosed"
    >
      <form class="academy-role-form" @submit.prevent="saveRole">
        <div class="academy-form-field">
          <label class="academy-form-label" for="academy-role-title">岗位名称 <em>*</em></label>
          <el-input
            id="academy-role-title"
            v-model="roleForm.title"
            placeholder="例如：数据分析师 / 前端开发工程师"
            maxlength="80"
            :disabled="roleSaving"
            @input="onRoleTitleInput"
            @blur="onRoleTitleBlur"
          />
        </div>
        <div class="academy-form-grid">
          <div class="academy-form-field">
            <label class="academy-form-label" for="academy-role-city">城市</label>
            <el-input id="academy-role-city" v-model="roleForm.city" placeholder="例如：上海" maxlength="40" :disabled="roleSaving" />
          </div>
          <div class="academy-form-field">
            <label class="academy-form-label" for="academy-role-level">级别</label>
            <el-input id="academy-role-level" v-model="roleForm.level" placeholder="例如：初级 / 中级 / 校招" maxlength="40" :disabled="roleSaving" />
          </div>
        </div>
        <div class="academy-form-field">
          <div class="academy-skill-label-row">
            <label class="academy-form-label" for="academy-role-skills">技能关键词</label>
            <el-button
              size="small"
              :loading="skillSuggesting"
              :disabled="roleSaving || skillSuggesting"
              @click="fetchSkillSuggestions(true)"
            >自动获取技能</el-button>
          </div>
          <el-input
            id="academy-role-skills"
            v-model="roleForm.skills"
            placeholder="用逗号分隔，例如：Python, SQL, 数据分析"
            maxlength="300"
            :disabled="roleSaving"
          />
          <div class="academy-form-hint">不知道岗位需要哪些技能？填写岗位名称后会自动获取建议；建议只是起点，可自由修改、删除或添加，保存前不会锁定。</div>
          <div v-if="skillSuggesting" class="academy-skill-suggestion is-loading">正在根据岗位名称整理技能建议…</div>
          <div v-else-if="skillSuggestion" class="academy-skill-suggestion">
            <div class="academy-skill-suggestion-head">
              <span>已根据「{{ skillSuggestion.title }}」整理 {{ skillSuggestion.skills.length }} 项建议</span>
              <span class="chip gray">{{ skillSuggestion.source }}</span>
            </div>
            <div class="academy-skill-suggestion-text">{{ skillSuggestion.explanation }}</div>
            <div v-for="g in skillSuggestion.groups" :key="g.source" class="academy-skill-suggestion-reason">
              {{ g.source }}：{{ g.reason }}
            </div>
            <div class="chips academy-skill-suggestion-chips">
              <span v-for="s in skillSuggestion.skills" :key="s" class="chip">{{ s }}</span>
            </div>
            <div v-if="skillSuggestion.note" class="academy-skill-suggestion-note">{{ skillSuggestion.note }}</div>
          </div>
        </div>
        <div class="academy-form-field">
          <label class="academy-form-label" for="academy-role-notes">备注</label>
          <el-input
            id="academy-role-notes"
            v-model="roleForm.notes"
            type="textarea"
            :rows="3"
            placeholder="岗位说明、目标公司或学习目标…"
            maxlength="500"
            :disabled="roleSaving"
          />
        </div>
        <div v-if="roleFormError" class="error-box academy-form-error">{{ roleFormError }}</div>
        <div class="academy-form-actions">
          <el-button :disabled="roleSaving" @click="roleDialog = false">取消</el-button>
          <el-button type="primary" native-type="submit" :loading="roleSaving">{{ roleDialogMode === 'edit' ? '保存修改' : '添加岗位' }}</el-button>
        </div>
      </form>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apiGet, apiSend } from '../../api';
import {
  QUESTION_KINDS,
  PHASE_OPTIONS,
  kindLabel,
  phaseLabel,
  difficultyLabel,
  courseStatusLabel,
  statusTone,
  roleSourceLabel,
  questionSourceLabel,
  toList,
  fmtAnswer,
  fmtDate,
  countSources,
  stringifyValue,
  numOr,
} from './shared.js';

const router = useRouter();

const roles = ref([]);
const rolesLoading = ref(false);
const roleError = ref('');

const courses = ref([]);
const coursesLoading = ref(false);
const coursesError = ref('');

const questions = ref([]);
const total = ref(0);
const questionsLoading = ref(false);
const questionsError = ref('');
const page = ref(1);
const pageSize = 15;
const showAnswers = ref(false);
function externalUrl(u) { return /^https?:\/\//i.test(String(u || '')) ? String(u) : ''; }
const filters = reactive({ roleId: '', kind: '', phase: '' });
const selectedIds = ref([]);
const summary = ref({ total: 0, byKind: {}, byPhase: {}, bySource: {} });
const batchBusy = ref('');
const batchPhase = ref('');
const batchDifficulty = ref('');

const syncing = ref(false);
const roleDeleting = ref('');
const courseDeleting = ref('');
const questionDeleting = ref('');

const roleDialog = ref(false);
const roleDialogMode = ref('add');
const roleEditingId = ref('');
const roleForm = reactive({ title: '', city: '', level: '', skills: '', notes: '' });
const roleFormError = ref('');
const roleSaving = ref(false);
const skillSuggesting = ref(false);
const skillSuggestion = ref(null);
let skillSuggestSeq = 0;

const hasQuestionFilters = computed(() => !!(filters.roleId || filters.kind || filters.phase));
const pageAllSelected = computed(() => questions.value.length > 0 && questions.value.every((q) => selectedIds.value.includes(String(q.questionId))));
const pageIndeterminate = computed(() => selectedIds.value.length > 0 && !pageAllSelected.value && questions.value.some((q) => selectedIds.value.includes(String(q.questionId))));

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
function roleTitleById(id) {
  if (id === undefined || id === null || id === '') return '';
  const found = roles.value.find((r) => roleIdOf(r) === String(id));
  return found ? roleTitle(found) : '';
}
function courseRoleTitle(c) {
  return c.roleTitle || roleTitleById(c.roleId) || (c.roleId !== undefined && c.roleId !== null && c.roleId !== '' ? String(c.roleId) : '—');
}
function questionRoleTitle(q) {
  return q.roleTitle || (q.role && q.role.title) || roleTitleById(q.roleId) || (q.roleId !== undefined && q.roleId !== null && q.roleId !== '' ? String(q.roleId) : '—');
}
function courseLink(c) {
  return '/academy/courses/' + encodeURIComponent(c && c.courseId !== undefined ? c.courseId : '');
}

async function loadRoles() {
  rolesLoading.value = true;
  roleError.value = '';
  try {
    const res = await apiGet('/academy/roles');
    const list = Array.isArray(res) ? res : (res && res.roles);
    roles.value = Array.isArray(list) ? list.filter(Boolean) : [];
  } catch (e) {
    roleError.value = '加载目标岗位失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    rolesLoading.value = false;
  }
}

async function loadCourses() {
  coursesLoading.value = true;
  coursesError.value = '';
  try {
    const res = await apiGet('/academy/courses');
    const list = Array.isArray(res) ? res : (res && res.courses);
    courses.value = Array.isArray(list) ? list.filter(Boolean) : [];
  } catch (e) {
    coursesError.value = '加载课程失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    coursesLoading.value = false;
  }
}

async function loadSummary() {
  try {
    const params = {};
    if (filters.roleId) params.roleId = filters.roleId;
    const res = await apiGet('/academy/questions/summary', params);
    if (res && typeof res === 'object') {
      summary.value = {
        total: Number(res.total) || 0,
        byKind: res.byKind && typeof res.byKind === 'object' ? res.byKind : {},
        byPhase: res.byPhase && typeof res.byPhase === 'object' ? res.byPhase : {},
        bySource: res.bySource && typeof res.bySource === 'object' ? res.bySource : {},
      };
    }
  } catch (e) { /* 统计失败不影响题目列表 */ }
}

async function loadQuestions() {
  selectedIds.value = [];
  questionsLoading.value = true;
  questionsError.value = '';
  let rollback = false;
  const params = {
    limit: pageSize,
    offset: (Math.max(1, page.value) - 1) * pageSize,
    includeAnswers: showAnswers.value ? 1 : 0,
  };
  if (filters.roleId) params.roleId = filters.roleId;
  if (filters.kind) params.kind = filters.kind;
  if (filters.phase) params.phase = filters.phase;
  try {
    const res = await apiGet('/academy/questions', params);
    const raw = Array.isArray(res) ? res : (res && res.questions);
    const list = Array.isArray(raw) ? raw.filter((q) => q && typeof q === 'object') : [];
    const t = Number(res && res.total);
    questions.value = list;
    total.value = Number.isFinite(t) ? Math.max(0, t) : list.length;
    loadSummary();
    // 删除最后一页的最后一题后，自动回退到有内容的页码
    if (!list.length && page.value > 1) {
      const lastPage = Math.max(1, Math.ceil(total.value / pageSize));
      if (lastPage < page.value) {
        page.value = lastPage;
        rollback = true;
      }
    }
  } catch (e) {
    questionsError.value = '加载题库失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    questionsLoading.value = false;
  }
  if (rollback) await loadQuestions();
}

function onFilterChange() {
  page.value = 1;
  loadQuestions();
}
function onPageChange(p) {
  const next = Number(p) || 1;
  if (next === page.value) return;
  page.value = next;
  loadQuestions();
}
function resetQuestionFilters() {
  filters.roleId = '';
  filters.kind = '';
  filters.phase = '';
  page.value = 1;
  loadQuestions();
}

function toggleKindFilter(kind) {
  filters.kind = filters.kind === kind ? '' : kind;
  onFilterChange();
}
function questionIdOf(q) { return q && q.questionId !== undefined && q.questionId !== null ? String(q.questionId) : ''; }
function toggleSelectOne(q, checked) {
  const id = questionIdOf(q);
  if (!id) return;
  const set = new Set(selectedIds.value);
  if (checked) set.add(id); else set.delete(id);
  selectedIds.value = [...set];
}
function toggleSelectPage(checked) {
  selectedIds.value = checked ? questions.value.map(questionIdOf).filter(Boolean) : [];
}
function currentQuestionFilter() {
  const f = {};
  if (filters.roleId) f.roleId = filters.roleId;
  if (filters.kind) f.kind = filters.kind;
  if (filters.phase) f.phase = filters.phase;
  return f;
}
async function runBatch(body, successMsg) {
  if (batchBusy.value) return;
  batchBusy.value = body.action === 'delete' ? (body.mode === 'filter' ? 'deleteFiltered' : 'deleteSelected') : 'update';
  try {
    const res = await apiSend('/academy/questions/batch', 'POST', body);
    ElMessage.success(typeof successMsg === 'function' ? successMsg(res || {}) : successMsg);
    await Promise.all([loadQuestions(), loadRoles()]);
  } catch (e) {
    ElMessage.error('批量操作失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    batchBusy.value = '';
    batchPhase.value = '';
    batchDifficulty.value = '';
  }
}
async function batchDeleteSelected() {
  if (!selectedIds.value.length || batchBusy.value) return;
  const count = selectedIds.value.length;
  try {
    await ElMessageBox.confirm('确定要删除选中的 ' + count + ' 道题目吗？删除后不可恢复。', '批量删除题目', {
      confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning',
    });
  } catch (e) { return; }
  await runBatch({ action: 'delete', mode: 'ids', ids: selectedIds.value.slice() }, (res) => '已删除 ' + (Number(res.deleted) || count) + ' 道题目');
}
async function batchDeleteFiltered() {
  if (!hasQuestionFilters.value || !total.value || batchBusy.value) return;
  const parts = [];
  if (filters.roleId) parts.push('岗位：' + (roleTitleById(filters.roleId) || '当前岗位'));
  if (filters.kind) parts.push('题型：' + kindLabel(filters.kind));
  if (filters.phase) parts.push('阶段：' + phaseLabel(filters.phase));
  try {
    await ElMessageBox.confirm(
      '确定删除当前筛选条件下的 ' + total.value + ' 道题目吗？条件：' + parts.join('，') + '。删除后不可恢复。',
      '按当前筛选整体删除',
      { confirmButtonText: '确认整体删除', cancelButtonText: '取消', type: 'warning' },
    );
  } catch (e) { return; }
  await runBatch({ action: 'delete', mode: 'filter', filter: currentQuestionFilter() }, (res) => '已整体删除 ' + (Number(res.deleted) || 0) + ' 道题目');
}
async function applyBatchPhase(val) {
  if (!val || !selectedIds.value.length) { batchPhase.value = ''; return; }
  await runBatch(
    { action: 'update', mode: 'ids', ids: selectedIds.value.slice(), patch: { phase: val } },
    (res) => '已将 ' + (Number(res.modified) || 0) + ' 道题设为' + phaseLabel(val),
  );
}
async function applyBatchDifficulty(val) {
  if (!val || !selectedIds.value.length) { batchDifficulty.value = ''; return; }
  await runBatch(
    { action: 'update', mode: 'ids', ids: selectedIds.value.slice(), patch: { difficulty: val } },
    (res) => '已将 ' + (Number(res.modified) || 0) + ' 道题设为' + difficultyLabel(val),
  );
}

async function syncResume() {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const res = await apiSend('/academy/roles/sync-resume', 'POST', {});
    const added = Number(res && res.added);
    ElMessage.success(Number.isFinite(added) && added > 0
      ? '已从简历同步，新增 ' + added + ' 个目标岗位'
      : '已从简历同步，没有新的目标岗位');
    await Promise.all([loadRoles(), loadCourses(), loadQuestions()]);
  } catch (e) {
    ElMessage.error('同步简历岗位失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    syncing.value = false;
  }
}

function resetRoleForm() {
  roleForm.title = '';
  roleForm.city = '';
  roleForm.level = '';
  roleForm.skills = '';
  roleForm.notes = '';
  roleFormError.value = '';
  skillSuggestSeq += 1;
  skillSuggesting.value = false;
  skillSuggestion.value = null;
}
function openAddRole() {
  roleDialogMode.value = 'add';
  roleEditingId.value = '';
  resetRoleForm();
  roleDialog.value = true;
}
function openEditRole(r) {
  roleDialogMode.value = 'edit';
  roleEditingId.value = roleIdOf(r);
  roleForm.title = r.title || '';
  roleForm.city = r.city || '';
  roleForm.level = r.level || '';
  roleForm.skills = toList(r.skills).join(', ');
  roleForm.notes = r.notes || '';
  roleFormError.value = '';
  skillSuggestSeq += 1;
  skillSuggesting.value = false;
  skillSuggestion.value = null;
  roleDialog.value = true;
}
function onRoleDialogClosed() {
  roleFormError.value = '';
  skillSuggestSeq += 1;
  skillSuggesting.value = false;
  skillSuggestion.value = null;
}

function onRoleTitleInput() {
  skillSuggestSeq += 1;
  skillSuggesting.value = false;
  skillSuggestion.value = null;
}
function onRoleTitleBlur() {
  const title = String(roleForm.title || '').trim();
  if (title.length >= 2 && !String(roleForm.skills || '').trim() && !skillSuggestion.value && !skillSuggesting.value && !roleSaving.value) {
    fetchSkillSuggestions(false);
  }
}
async function fetchSkillSuggestions(manual = false) {
  const title = String(roleForm.title || '').trim();
  if (title.length < 2) {
    if (manual) ElMessage.warning('请先填写岗位名称（至少 2 个字符）');
    return;
  }
  const seq = ++skillSuggestSeq;
  skillSuggesting.value = true;
  try {
    const res = await apiSend('/academy/skills/suggest', 'POST', { title });
    if (seq !== skillSuggestSeq) return;
    const list = toList(res && res.skills);
    if (!list.length) throw new Error('未返回建议技能');
    skillSuggestion.value = {
      title: (res && res.title) || title,
      skills: list,
      source: (res && res.source) || '自动建议',
      explanation: (res && res.explanation) || '',
      note: (res && res.note) || '',
      groups: res && Array.isArray(res.groups) ? res.groups : [],
    };
    if (manual || !String(roleForm.skills || '').trim()) {
      roleForm.skills = list.join(', ');
      if (manual) ElMessage.success('已自动填入 ' + list.length + ' 项建议技能，可继续修改或添加');
    }
  } catch (e) {
    if (seq === skillSuggestSeq && manual) {
      ElMessage.warning('自动获取技能失败：' + ((e && e.message) || '请手动填写技能'));
    }
  } finally {
    if (seq === skillSuggestSeq) skillSuggesting.value = false;
  }
}

async function saveRole() {
  if (roleSaving.value) return;
  const title = String(roleForm.title || '').trim();
  if (!title) {
    roleFormError.value = '请填写岗位名称';
    return;
  }
  roleFormError.value = '';
  roleSaving.value = true;
  const body = {
    title,
    city: String(roleForm.city || '').trim(),
    level: String(roleForm.level || '').trim(),
    skills: toList(roleForm.skills),
    notes: String(roleForm.notes || '').trim(),
  };
  try {
    if (roleDialogMode.value === 'edit') {
      if (!roleEditingId.value) throw new Error('缺少岗位编号');
      await apiSend('/academy/roles/' + encodeURIComponent(roleEditingId.value), 'PUT', body);
    } else {
      await apiSend('/academy/roles', 'POST', body);
    }
    ElMessage.success(roleDialogMode.value === 'edit' ? '目标岗位已更新' : '目标岗位已添加');
    roleDialog.value = false;
    await Promise.all([loadRoles(), loadQuestions()]);
  } catch (e) {
    roleFormError.value = '保存失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    roleSaving.value = false;
  }
}

async function deleteRole(r) {
  const id = roleIdOf(r);
  if (!id || roleDeleting.value) return;
  try {
    await ElMessageBox.confirm(
      '确定要删除目标岗位「' + roleTitle(r) + '」吗？该岗位下的课程与题库可能一并删除，操作不可恢复。',
      '删除目标岗位',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' }
    );
  } catch (e) {
    return;
  }
  roleDeleting.value = id;
  try {
    await apiSend('/academy/roles/' + encodeURIComponent(id), 'DELETE');
    ElMessage.success('目标岗位已删除');
    if (filters.roleId === id) {
      filters.roleId = '';
      page.value = 1;
    }
    await Promise.all([loadRoles(), loadCourses(), loadQuestions()]);
  } catch (e) {
    ElMessage.error('删除目标岗位失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    roleDeleting.value = '';
  }
}

async function deleteCourse(c) {
  const id = c && c.courseId !== undefined && c.courseId !== null ? String(c.courseId) : '';
  if (!id || courseDeleting.value) return;
  try {
    await ElMessageBox.confirm(
      '确定要删除课程「' + (c.title || '未命名课程') + '」吗？该课程的课时与练习会一并删除，操作不可恢复。',
      '删除课程',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' }
    );
  } catch (e) {
    return;
  }
  courseDeleting.value = id;
  try {
    await apiSend('/academy/courses/' + encodeURIComponent(id), 'DELETE');
    ElMessage.success('课程已删除');
    await Promise.all([loadCourses(), loadRoles(), loadQuestions()]);
  } catch (e) {
    ElMessage.error('删除课程失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    courseDeleting.value = '';
  }
}

async function deleteQuestion(q) {
  const id = q && q.questionId !== undefined && q.questionId !== null ? String(q.questionId) : '';
  if (!id || questionDeleting.value) return;
  const stem = String(q.stem || '').slice(0, 40);
  try {
    await ElMessageBox.confirm(
      '确定要删除题目「' + (stem || '未命名题目') + (String(q.stem || '').length > 40 ? '…' : '') + '」吗？删除后不可恢复。',
      '删除题目',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' }
    );
  } catch (e) {
    return;
  }
  questionDeleting.value = id;
  try {
    await apiSend('/academy/questions/' + encodeURIComponent(id), 'DELETE');
    ElMessage.success('题目已删除');
    await Promise.all([loadQuestions(), loadRoles()]);
  } catch (e) {
    ElMessage.error('删除题目失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    questionDeleting.value = '';
  }
}

function goPractice(q) {
  if (!q || q.questionId === undefined || q.questionId === null) return;
  const query = { questionId: String(q.questionId) };
  if (q.roleId !== undefined && q.roleId !== null && q.roleId !== '') query.roleId = String(q.roleId);
  router.push({ path: '/academy/practice', query });
}

function goGenerate(r) {
  const id = roleIdOf(r);
  if (!id) return;
  router.push({ path: '/academy/courses', query: { roleId: id } });
}

onMounted(() => {
  loadRoles();
  loadCourses();
  loadQuestions();
});
</script>
