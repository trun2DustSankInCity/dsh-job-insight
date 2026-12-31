<template>
  <div class="academy-detail">
    <div class="academy-detail-top">
      <router-link class="back-link academy-back" :to="coursesLink">← 返回课程列表</router-link>
      <div class="academy-detail-top-actions">
        <AcademyAsk
          v-if="lessonDetail"
          context-type="lesson"
          :context-id="lessonDetail.lessonId !== undefined && lessonDetail.lessonId !== null ? String(lessonDetail.lessonId) : ''"
          :role-id="course && course.roleId ? String(course.roleId) : ''"
        />
        <el-button size="small" :loading="expanding" :disabled="expanding" @click="getMoreLessons">获取更多知识点</el-button>
      </div>
    </div>

    <div v-if="error" class="error-box academy-detail-error">
      {{ error }}
      <div class="academy-guide-actions academy-error-actions">
        <button class="btn ghost" @click="loadCourse">重试</button>
        <router-link class="btn ghost" :to="coursesLink">返回课程列表</router-link>
      </div>
    </div>

    <div v-else-if="loading && !course" class="loading">正在加载课程…</div>

    <template v-else-if="course">
      <div class="panel academy-detail-head">
        <div class="academy-detail-head-main">
          <div class="chips academy-detail-chips">
            <span v-if="course.difficulty" class="chip">{{ difficultyLabel(course.difficulty) }}</span>
            <span class="chip" :class="statusTone(course.status)">{{ courseStatusLabel(course.status) }}</span>
            <span v-if="course.provider || course.model" class="chip gray">{{ [course.provider, course.model].filter(Boolean).join(' · ') }}</span>
            <span v-if="course.roleTitle" class="chip gray">{{ course.roleTitle }}</span>
          </div>
          <h2 class="academy-detail-title">{{ course.title || '未命名课程' }}</h2>
          <p v-if="course.summary" class="academy-detail-summary">{{ course.summary }}</p>
        </div>
        <div class="academy-detail-progress">
          <div class="academy-detail-progress-num">{{ courseProgress }}%</div>
          <el-progress
            :percentage="courseProgress"
            :stroke-width="8"
            :show-text="false"
            color="#38bdf8"
            class="academy-progress"
          />
          <div class="academy-detail-progress-sub">已完成 {{ completedCount }} / {{ lessons.length }} 课时</div>
        </div>
      </div>

      <div v-if="!lessons.length" class="empty academy-guide">
        <div class="academy-guide-title">这门课程还没有课时</div>
        <p>课程内容可能仍在生成中，稍后回来再看看，或到「课程学习」继续生成。</p>
        <div class="academy-guide-actions">
          <router-link class="btn primary" :to="coursesLink">返回课程学习</router-link>
        </div>
      </div>

      <div v-else class="academy-detail-layout">
        <aside class="panel academy-lesson-sidebar">
          <div class="academy-lesson-sidebar-head">
            <h3 class="academy-card-title">课时目录</h3>
            <span class="academy-card-sub">{{ completedCount }} / {{ lessons.length }} 已完成</span>
          </div>
          <div class="academy-lesson-list">
            <button
              v-for="(l, i) in lessons"
              :key="lessonKey(l, i)"
              type="button"
              class="academy-lesson-item"
              :class="{ 'is-active': isActiveLesson(l), 'is-done': isLessonDone(l) }"
              :aria-current="isActiveLesson(l) ? 'true' : undefined"
              @click="selectLesson(l)"
            >
              <span class="academy-lesson-index">{{ isLessonDone(l) ? '✓' : (l.order !== undefined && l.order !== null ? l.order : i + 1) }}</span>
              <span class="academy-lesson-item-body">
                <span class="academy-lesson-item-title">{{ l.title || ('课时 ' + (i + 1)) }}</span>
                <span class="academy-lesson-item-meta">
                  <span v-if="l.estimatedMinutes" class="academy-lesson-minutes">约 {{ l.estimatedMinutes }} 分钟</span>
                  <span class="chip" :class="statusTone(l.status)">{{ lessonStatusLabel(l.status) }}</span>
                </span>
                <span class="academy-lesson-item-progress">
                  <el-progress
                    :percentage="lessonProgress(l)"
                    :stroke-width="4"
                    :show-text="false"
                    :color="isLessonDone(l) ? '#34d399' : '#60a5fa'"
                    class="academy-progress"
                  />
                </span>
              </span>
            </button>
          </div>
        </aside>

        <section class="panel academy-lesson-main">
          <div v-if="lessonError" class="error-box">
            {{ lessonError }}
            <button class="btn ghost academy-inline-retry" @click="loadLesson(activeLessonId)">重试</button>
          </div>
          <div v-else-if="lessonLoading && !lessonDetail" class="loading">正在加载课时内容…</div>
          <div v-else-if="!lessonDetail" class="empty academy-empty-sm">请选择左侧课时开始学习</div>

          <template v-else>
            <div class="academy-lesson-head">
              <div class="chips">
                <span class="chip gray">第 {{ lessonDetail.order !== undefined && lessonDetail.order !== null ? lessonDetail.order : '—' }} 课</span>
                <span v-if="lessonDetail.estimatedMinutes" class="chip gray">约 {{ lessonDetail.estimatedMinutes }} 分钟</span>
                <span class="chip" :class="statusTone(lessonDetail.status)">{{ lessonStatusLabel(lessonDetail.status) }}</span>
                <span v-if="lessonLoading" class="chip warn">更新中…</span>
              </div>
              <h2 class="academy-lesson-title">{{ lessonDetail.title || '未命名课时' }}</h2>
              <div class="academy-lesson-progress-row">
                <el-progress
                  :percentage="detailProgress"
                  :stroke-width="7"
                  :show-text="false"
                  color="#38bdf8"
                  class="academy-progress"
                />
                <span class="academy-lesson-progress-num">进度 {{ detailProgress }}%</span>
              </div>
            </div>

            <div v-if="objectives.length" class="academy-lesson-section">
              <h3 class="academy-section-title">学习目标</h3>
              <ul class="academy-objectives">
                <li v-for="(o, i) in objectives" :key="i">{{ o }}</li>
              </ul>
            </div>

            <div v-if="keyPoints.length" class="academy-lesson-section">
              <h3 class="academy-section-title">关键要点</h3>
              <ul class="academy-keypoints">
                <li v-for="(k, i) in keyPoints" :key="i">{{ k }}</li>
              </ul>
            </div>

            <div class="academy-lesson-section">
              <h3 class="academy-section-title">正文内容</h3>
              <template v-if="sections.length">
                <div v-for="(sec, i) in sections" :key="i" class="academy-lesson-block">
                  <h4 v-if="sec.heading" class="academy-lesson-block-heading">{{ sec.heading }}</h4>
                  <div v-if="sec.bodyText" class="academy-lesson-body">{{ sec.bodyText }}</div>
                </div>
              </template>
              <div v-else class="empty academy-empty-sm">本课时暂无正文内容</div>
            </div>

            <div class="academy-lesson-section">
              <div class="academy-exercise-head">
                <h3 class="academy-section-title">课内练习</h3>
                <span class="chip gray">{{ inClassExercises.length }} 题</span>
              </div>
              <QuizRunner
                v-for="(q, i) in inClassExercises"
                :key="lessonQuizPrefix + 'in-' + qidOf(q, i)"
                :question="q"
                :lesson-id="lessonDetail.lessonId !== undefined && lessonDetail.lessonId !== null ? String(lessonDetail.lessonId) : ''"
                phase="inClass"
                scope="lesson"
                :initial-attempt="q.lastAttempt || null"
                class="academy-exercise-item"
                @submitted="onExerciseSubmitted"
              />
              <div v-if="!inClassExercises.length" class="academy-hint">本课时没有课内练习。</div>
            </div>

            <div class="academy-lesson-section">
              <div class="academy-exercise-head">
                <h3 class="academy-section-title">课后练习</h3>
                <span class="chip gray">{{ afterClassExercises.length }} 题</span>
              </div>
              <QuizRunner
                v-for="(q, i) in afterClassExercises"
                :key="lessonQuizPrefix + 'after-' + qidOf(q, i)"
                :question="q"
                :lesson-id="lessonDetail.lessonId !== undefined && lessonDetail.lessonId !== null ? String(lessonDetail.lessonId) : ''"
                phase="afterClass"
                scope="lesson"
                :initial-attempt="q.lastAttempt || null"
                class="academy-exercise-item"
                @submitted="onExerciseSubmitted"
              />
              <div v-if="!afterClassExercises.length" class="academy-hint">本课时没有课后练习。</div>
            </div>

            <div v-if="sources.length" class="academy-lesson-section academy-sources">
              <h3 class="academy-section-title">参考来源</h3>
              <ul class="academy-source-list">
                <li v-for="(s, i) in sources" :key="i" class="academy-source-item">
                  <a
                    v-if="sourceUrl(s)"
                    :href="sourceUrl(s)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="academy-source-link"
                  >{{ sourceLabel(s, i) }} ↗</a>
                  <span v-else>{{ sourceLabel(s, i) }}</span>
                  <span v-if="sourceBadge(s)" class="chip gray academy-source-badge">{{ sourceBadge(s) }}</span>
                </li>
              </ul>
            </div>
          </template>
        </section>
      </div>
    </template>

    <div v-else class="empty academy-guide">
      <div class="academy-guide-title">没有找到这门课程</div>
      <p>课程可能已被删除，或链接有误。</p>
      <div class="academy-guide-actions">
        <router-link class="btn primary" :to="coursesLink">返回课程学习</router-link>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { apiGet, apiSend } from '../../api';
import { ElMessage } from 'element-plus';
import QuizRunner from '../../components/QuizRunner.vue';
import AcademyAsk from '../../components/AcademyAsk.vue';
import {
  difficultyLabel,
  courseStatusLabel,
  lessonStatusLabel,
  statusTone,
  toPercent,
  progressOf,
  toLines,
  sourceLabel,
  sourceUrl,
  sourceBadge,
  queryStr,
  clampNum,
  numOr,
} from './shared.js';

const route = useRoute();
const router = useRouter();

const course = ref(null);
const lessons = ref([]);
const sources = ref([]);
const activeLessonId = ref('');
const lessonDetail = ref(null);
const loading = ref(false);
const error = ref('');
const lessonLoading = ref(false);
const lessonError = ref('');
const expanding = ref(false);
let courseSeq = 0;
let lessonSeq = 0;
let loadedCourseId = '';

const courseId = computed(() => {
  const v = route.params.courseId;
  return Array.isArray(v) ? String(v[0] || '') : String(v || '');
});

function lessonKey(l, i) {
  if (l && l.lessonId !== undefined && l.lessonId !== null && l.lessonId !== '') return String(l.lessonId);
  return 'lesson-idx-' + i;
}
function qidOf(q, i) {
  if (q && q.questionId !== undefined && q.questionId !== null && q.questionId !== '') return String(q.questionId);
  return 'idx-' + i;
}
function normStatus(s) { return String(s || '').trim().toLowerCase(); }
function isLessonDone(l) {
  if (!l) return false;
  if (progressOf(l.progress) >= 100) return true;
  return ['completed', 'done', 'finished'].includes(normStatus(l.status));
}
function lessonProgress(l) {
  if (!l) return 0;
  const p = progressOf(l.progress);
  if (p > 0) return clampNum(p, 0, 100);
  return isLessonDone(l) ? 100 : 0;
}
function normalizeLessons(list) {
  return (Array.isArray(list) ? list : [])
    .filter((l) => l && typeof l === 'object')
    .slice()
    .sort((a, b) => numOr(a.order, 9999) - numOr(b.order, 9999));
}

const lessonsLinkQuery = computed(() => {
  const rid = course.value && course.value.roleId !== undefined && course.value.roleId !== null ? String(course.value.roleId) : '';
  return rid ? { roleId: rid } : {};
});
const coursesLink = computed(() => ({ path: '/academy/courses', query: lessonsLinkQuery.value }));

const completedCount = computed(() => lessons.value.filter(isLessonDone).length);
const courseProgress = computed(() => {
  const c = course.value;
  if (c && c.progressPercent !== undefined && c.progressPercent !== null && c.progressPercent !== '') {
    return toPercent(c.progressPercent);
  }
  if (!lessons.value.length) return 0;
  return clampNum(Math.round((completedCount.value / lessons.value.length) * 100), 0, 100);
});
const activeLesson = computed(() => lessons.value.find((l) => String(l.lessonId) === String(activeLessonId.value)) || null);
function isActiveLesson(l) {
  return !!l && String(l.lessonId) === String(activeLessonId.value);
}

const detailProgress = computed(() => {
  const l = lessonDetail.value;
  if (l) {
    const p = progressOf(l.progress);
    if (p > 0) return clampNum(p, 0, 100);
    if (isLessonDone(l)) return 100;
  }
  if (activeLesson.value) return lessonProgress(activeLesson.value);
  return 0;
});

const objectives = computed(() => toLines(lessonDetail.value && lessonDetail.value.objectives));
const keyPoints = computed(() => toLines(lessonDetail.value && lessonDetail.value.keyPoints));
// 切换课时时让答题器彻底重建，避免两个课时复用同一道题时残留上一次的作答结果
const lessonQuizPrefix = computed(() => {
  const l = lessonDetail.value;
  return l && l.lessonId !== undefined && l.lessonId !== null ? String(l.lessonId) + '-' : '';
});

function bodyTextOf(body) {
  if (body === null || body === undefined) return '';
  if (typeof body === 'string') return body;
  if (Array.isArray(body)) {
    return body.map((x) => (x === null || x === undefined ? '' : (typeof x === 'object' ? String(x.text ?? x.content ?? JSON.stringify(x)) : String(x)))).filter(Boolean).join('\n\n');
  }
  if (typeof body === 'object') return String(body.text ?? body.content ?? JSON.stringify(body, null, 2));
  return String(body);
}
const sections = computed(() => {
  const arr = lessonDetail.value && Array.isArray(lessonDetail.value.sections) ? lessonDetail.value.sections : [];
  return arr
    .map((sec) => {
      if (typeof sec === 'string') return { heading: '', bodyText: sec };
      if (!sec || typeof sec !== 'object') return { heading: '', bodyText: '' };
      return {
        heading: String(sec.heading ?? sec.title ?? ''),
        bodyText: bodyTextOf(sec.body ?? sec.content ?? sec.text ?? ''),
      };
    })
    .filter((s) => s.heading || s.bodyText);
});
const inClassExercises = computed(() => {
  const arr = lessonDetail.value && Array.isArray(lessonDetail.value.inClassExercises) ? lessonDetail.value.inClassExercises : [];
  return arr.filter((q) => q && typeof q === 'object' && q.questionId !== undefined && q.questionId !== null);
});
const afterClassExercises = computed(() => {
  const arr = lessonDetail.value && Array.isArray(lessonDetail.value.afterClassExercises) ? lessonDetail.value.afterClassExercises : [];
  return arr.filter((q) => q && typeof q === 'object' && q.questionId !== undefined && q.questionId !== null);
});

async function selectLessonById(lid, opts = {}) {
  const id = String(lid || '');
  if (!id) return;
  activeLessonId.value = id;
  if (!opts.skipQuery) {
    if (queryStr(route.query.lessonId) !== id) {
      try {
        await router.replace({ path: route.path, query: { ...route.query, lessonId: id } });
      } catch (e) { /* 忽略路由重复导航 */ }
    }
  }
  await loadLesson(id);
}

function selectLesson(l) {
  if (!l) return;
  const lid = l.lessonId === undefined || l.lessonId === null ? '' : String(l.lessonId);
  if (!lid || lid === String(activeLessonId.value)) return;
  selectLessonById(lid);
}

async function loadLesson(lid) {
  const my = ++lessonSeq;
  const id = String(lid || '');
  if (!id) {
    lessonDetail.value = null;
    lessonLoading.value = false;
    return;
  }
  lessonLoading.value = true;
  lessonError.value = '';
  if (!lessonDetail.value || String(lessonDetail.value.lessonId) !== id) lessonDetail.value = null;
  try {
    const res = await apiGet('/academy/lessons/' + encodeURIComponent(id));
    if (my !== lessonSeq || String(activeLessonId.value) !== id) return;
    const l = (res && res.lesson) || null;
    if (!l) throw new Error('未找到该课时');
    lessonDetail.value = l;
  } catch (e) {
    if (my !== lessonSeq) return;
    const msg = (e && e.message) || '';
    lessonError.value = /404|not found/i.test(msg)
      ? '未找到该课时，可能内容已更新或被删除。'
      : '加载课时失败：' + (msg || '请稍后重试');
  } finally {
    if (my === lessonSeq) lessonLoading.value = false;
  }
}

async function loadCourse() {
  const my = ++courseSeq;
  const cid = courseId.value;
  const isSwitch = loadedCourseId !== cid;
  if (isSwitch) {
    course.value = null;
    lessons.value = [];
    sources.value = [];
    activeLessonId.value = '';
    lessonDetail.value = null;
    lessonError.value = '';
    lessonLoading.value = false;
    lessonSeq++;
  }
  loading.value = true;
  error.value = '';
  try {
    if (!cid) throw new Error('缺少课程编号');
    const res = await apiGet('/academy/courses/' + encodeURIComponent(cid));
    if (my !== courseSeq || cid !== courseId.value) return;
    const c = (res && res.course) || null;
    if (!c) throw new Error('未找到课程内容');
    course.value = c;
    const srcList = Array.isArray(res.sources) ? res.sources : (Array.isArray(c.sources) ? c.sources : []);
    sources.value = srcList;
    lessons.value = normalizeLessons(res.lessons);
    loadedCourseId = cid;

    const list = lessons.value;
    let wanted = activeLessonId.value || queryStr(route.query.lessonId);
    if (!list.some((l) => String(l.lessonId) === String(wanted))) {
      const firstUnfinished = list.find((l) => !isLessonDone(l)) || list[0];
      wanted = firstUnfinished && firstUnfinished.lessonId !== undefined && firstUnfinished.lessonId !== null ? String(firstUnfinished.lessonId) : '';
    }
    if (wanted) {
      await selectLessonById(wanted);
    } else {
      activeLessonId.value = '';
      lessonDetail.value = null;
    }
  } catch (e) {
    if (my !== courseSeq) return;
    const msg = (e && e.message) || '';
    error.value = /404|not found/i.test(msg)
      ? '没有找到这门课程，可能已被删除，或链接有误。'
      : '加载课程失败：' + (msg || '请稍后重试');
  } finally {
    if (my === courseSeq) loading.value = false;
  }
}

async function refreshCourseProgress() {
  const cid = courseId.value;
  if (!cid) return;
  try {
    const res = await apiGet('/academy/courses/' + encodeURIComponent(cid));
    if (!res || cid !== courseId.value) return;
    if (res.course) course.value = res.course;
    if (Array.isArray(res.sources)) sources.value = res.sources;
    if (Array.isArray(res.lessons)) {
      lessons.value = normalizeLessons(res.lessons);
      const cur = lessons.value.find((l) => String(l.lessonId) === String(activeLessonId.value));
      if (cur && lessonDetail.value) {
        lessonDetail.value = {
          ...lessonDetail.value,
          status: cur.status !== undefined ? cur.status : lessonDetail.value.status,
          progress: cur.progress !== undefined ? cur.progress : lessonDetail.value.progress,
        };
      }
    }
  } catch (e) { /* 进度刷新失败不影响答题结果展示 */ }
}

function onExerciseSubmitted() {
  refreshCourseProgress();
}

watch(courseId, () => { loadCourse(); });
watch(
  () => route.query.lessonId,
  (val) => {
    const lid = queryStr(val);
    if (!lid || lid === String(activeLessonId.value)) return;
    if (lessons.value.some((l) => String(l.lessonId) === lid)) selectLessonById(lid);
  }
);

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function getMoreLessons() {
  if (expanding.value) return;
  const rid = course.value && course.value.roleId
    ? String(course.value.roleId)
    : (lessonDetail.value && lessonDetail.value.roleId ? String(lessonDetail.value.roleId) : '');
  if (!rid) {
    ElMessage.warning('当前课程没有关联目标岗位，无法补充知识点');
    return;
  }
  expanding.value = true;
  try {
    const res = await apiSend('/academy/roles/' + encodeURIComponent(rid) + '/generate', 'POST', {
      kind: 'more_lessons', lessonCount: 2, provider: 'auto', courseId: courseId.value,
    });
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
    if (!job) throw new Error('任务等待超时，请稍后刷新查看');
    if (job.status === 'done') {
      const added = Number(job.result && job.result.lessonsGenerated) || 0;
      ElMessage.success(added > 0 ? '已补充 ' + added + ' 节新知识点课时' : '没有新增课时');
      await loadCourse();
    } else {
      ElMessage.error('获取更多知识点失败：' + (job.error || job.message || '请稍后重试'));
    }
  } catch (e) {
    ElMessage.error('获取更多知识点失败：' + ((e && e.message) || '请稍后重试'));
  } finally {
    expanding.value = false;
  }
}

onMounted(() => {
  if (courseId.value) loadCourse();
  else error.value = '缺少课程编号，请从课程列表进入。';
});
onBeforeUnmount(() => { courseSeq++; lessonSeq++; });
</script>
