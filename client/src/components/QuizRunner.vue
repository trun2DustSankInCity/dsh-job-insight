<template>
  <div v-if="question" class="academy-quiz">
    <div class="academy-quiz-head">
      <div class="chips">
        <span class="chip">{{ kindText }}</span>
        <span v-if="hasPoints" class="chip gray">{{ question.points }} 分</span>
        <span v-if="difficulty" class="chip gray">难度 {{ difficulty }}</span>
        <span v-for="tag in skillTags" :key="tag" class="chip">{{ tag }}</span>
      </div>
    </div>

    <div class="academy-quiz-stem">{{ question.stem || '（题干为空）' }}</div>

    <div class="academy-quiz-body">
      <!-- 单选 / 判断 -->
      <el-radio-group
        v-if="kind === 'single' || kind === 'truefalse'"
        v-model="answer"
        class="academy-quiz-options"
        :disabled="locked"
      >
        <el-radio
          v-for="opt in displayOptions"
          :key="opt.key"
          :value="opt.key"
          class="academy-quiz-option"
        >
          <span class="academy-opt-key">{{ opt.badge }}</span>
          <span class="academy-opt-text">{{ opt.text }}</span>
        </el-radio>
      </el-radio-group>

      <!-- 多选 -->
      <el-checkbox-group
        v-else-if="kind === 'multiple'"
        v-model="answer"
        class="academy-quiz-options"
        :disabled="locked"
      >
        <el-checkbox
          v-for="opt in displayOptions"
          :key="opt.key"
          :value="opt.key"
          class="academy-quiz-option"
        >
          <span class="academy-opt-key">{{ opt.badge }}</span>
          <span class="academy-opt-text">{{ opt.text }}</span>
        </el-checkbox>
      </el-checkbox-group>

      <!-- 填空 -->
      <div v-else-if="kind === 'fillblank'" class="academy-fillblank">
        <div class="academy-fillblank-list">
          <label v-for="(v, i) in blankCount" :key="i" class="academy-fillblank-item">
            <span class="academy-fillblank-label">第 {{ i + 1 }} 空</span>
            <el-input
              v-model="answer[i]"
              :disabled="locked"
              :placeholder="'请填写第 ' + (i + 1) + ' 空'"
            />
          </label>
        </div>
        <div class="academy-fillblank-hint">填空题可能有多个空；判分时忽略大小写与空格。</div>
      </div>

      <!-- 简答 -->
      <el-input
        v-else-if="kind === 'short'"
        v-model="answer"
        type="textarea"
        :rows="4"
        :disabled="locked"
        placeholder="请写出你的答案…"
      />

      <!-- 编程 -->
      <div v-else-if="kind === 'code'" class="academy-code">
        <div class="academy-code-head">
          <span class="chip gray">{{ codeLangLabel }}</span>
          <span class="academy-code-hint">代码在本机子进程运行，请勿粘贴不可信代码</span>
        </div>
        <textarea
          v-model="answer"
          class="academy-code-editor"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          :disabled="locked"
          :aria-label="codeLangLabel + ' 代码编辑器'"
          placeholder="在这里编写代码…"
        ></textarea>
      </div>

      <!-- 未知题型兜底 -->
      <el-input
        v-else
        v-model="answer"
        type="textarea"
        :rows="4"
        :disabled="locked"
        placeholder="请写出你的答案…"
      />
    </div>

    <div v-if="error" class="error-box academy-quiz-error">{{ error }}</div>

    <div class="academy-quiz-actions">
      <el-button
        v-if="kind === 'code' && !result"
        size="small"
        :disabled="locked"
        @click="resetCode"
      >恢复初始代码</el-button>
      <el-button
        v-if="!result"
        type="primary"
        :loading="submitting"
        :disabled="submitting"
        @click="submit"
      >{{ kind === 'code' ? '运行测试并提交' : '提交答案' }}</el-button>
      <el-button v-if="result" type="primary" plain :disabled="submitting" @click="resetAll">重新作答</el-button>
    </div>

    <div v-if="result" class="academy-quiz-result" :class="isCorrect ? 'is-correct' : 'is-wrong'">
      <div class="academy-result-head">
        <span class="academy-result-verdict">{{ isCorrect ? '回答正确' : '回答错误' }}</span>
        <span v-if="hasScore" class="academy-result-score">得分 {{ scoreText }}</span>
      </div>

      <div v-if="gradingInfo" class="academy-result-block">
        <div class="academy-result-k">判分方式</div>
        <div class="academy-pre">{{ gradingInfo }}</div>
      </div>

      <div class="academy-result-block">
        <div class="academy-result-k">你的答案</div>
        <div class="academy-pre">{{ userAnswerText }}</div>
      </div>

      <div v-if="hasCorrectAnswer" class="academy-result-block">
        <div class="academy-result-k">正确答案</div>
        <div class="academy-pre">{{ correctAnswerText }}</div>
      </div>

      <div v-if="referenceText" class="academy-result-block">
        <div class="academy-result-k">参考答案</div>
        <div class="academy-pre">{{ referenceText }}</div>
      </div>

      <div v-if="explanation" class="academy-result-block">
        <div class="academy-result-k">解析</div>
        <div class="academy-pre">{{ explanation }}</div>
      </div>

      <div v-if="keywords.length" class="academy-result-block">
        <div class="academy-result-k">关键词</div>
        <div class="chips">
          <span v-for="kw in keywords" :key="kw" class="chip">{{ kw }}</span>
        </div>
      </div>

      <div v-if="testResults.length" class="academy-result-block">
        <div class="academy-result-k">测试结果（通过 {{ passedCount }} / {{ testResults.length }}）</div>
        <div class="academy-test-list">
          <div
            v-for="(t, i) in testResults"
            :key="i"
            class="academy-test"
            :class="t.passed ? 'is-passed' : 'is-failed'"
          >
            <div class="academy-test-head">
              <span class="academy-test-icon" aria-hidden="true">{{ t.passed ? '✓' : '✗' }}</span>
              <strong class="academy-test-name">{{ t.name }}</strong>
              <span class="chip" :class="t.passed ? 'green' : 'danger'">{{ t.passed ? '通过' : '未通过' }}</span>
            </div>
            <div class="academy-test-cells">
              <div v-if="t.hasInput" class="academy-test-cell">
                <div class="academy-test-k">输入</div>
                <pre class="academy-test-value">{{ t.inputText }}</pre>
              </div>
              <div class="academy-test-cell">
                <div class="academy-test-k">期望</div>
                <pre class="academy-test-value">{{ t.expectedText }}</pre>
              </div>
              <div class="academy-test-cell">
                <div class="academy-test-k">实际</div>
                <pre class="academy-test-value">{{ t.actualText }}</pre>
              </div>
              <div v-if="t.errorText" class="academy-test-cell academy-test-cell-error">
                <div class="academy-test-k">错误</div>
                <pre class="academy-test-value">{{ t.errorText }}</pre>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="blankResults.length" class="academy-result-block">
        <div class="academy-result-k">逐空判定（答对 {{ passedBlankCount }} / {{ blankResults.length }}）</div>
        <div class="academy-blank-results">
          <div
            v-for="b in blankResults"
            :key="b.index"
            class="academy-blank-result"
            :class="b.correct ? 'is-passed' : 'is-failed'"
          >
            <span class="academy-test-icon" aria-hidden="true">{{ b.correct ? '✓' : '✗' }}</span>
            <span>第 {{ b.index }} 空：{{ b.userAnswer || '（未填）' }}<span class="muted-inline">　参考答案：{{ b.accepted.join(' / ') }}</span></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { apiSend } from '../api';
import {
  kindLabel,
  difficultyLabel,
  optionList,
  fmtAnswer,
  toList,
  stringifyValue,
} from '../views/academy/shared.js';

const props = defineProps({
  question: { type: Object, required: true },
  lessonId: { type: [String, Number], default: '' },
  phase: { type: String, default: '' },
  scope: { type: String, default: '' },
  initialAttempt: { type: Object, default: null },
});
const emit = defineEmits(['submitted']);

const answer = ref('');
const result = ref(null);
const error = ref('');
const submitting = ref(false);
const answerSnapshot = ref('');
const startedAt = ref(Date.now());
let currentQid = '';

const kind = computed(() => (props.question && props.question.kind) || '');
const kindText = computed(() => kindLabel(kind.value));
const blankCount = computed(() => {
  const m = String((props.question && props.question.stem) || '').match(/_{2,}|＿{2,}|【\s*】/g);
  return Math.max(1, m ? m.length : 1);
});
const options = computed(() => optionList(props.question));
// 判断题用 A/B 作视觉标号，但真正提交的仍是选项 key
const displayOptions = computed(() => options.value.map((o, i) => ({
  ...o,
  badge: kind.value === 'truefalse' ? String.fromCharCode(65 + i) : o.key,
})));
const skillTags = computed(() => toList(props.question && props.question.skillTags));
const difficulty = computed(() => difficultyLabel(props.question && props.question.difficulty));
const hasPoints = computed(() => {
  const p = props.question && props.question.points;
  return p !== undefined && p !== null && p !== '';
});
const codeLangLabel = computed(() => {
  const raw = props.question && props.question.language;
  const key = String(raw || '').toLowerCase();
  return ({ python: 'Python', py: 'Python', javascript: 'JavaScript', js: 'JavaScript', node: 'JavaScript' })[key] || raw || '代码';
});

const locked = computed(() => submitting.value || !!result.value);
const isCorrect = computed(() => !!(result.value && result.value.correct));
const hasScore = computed(() => {
  const s = result.value && result.value.score;
  return s !== undefined && s !== null && s !== '';
});
const scoreText = computed(() => {
  const s = result.value && result.value.score;
  if (s === undefined || s === null || s === '') return '';
  const n = Number(s);
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : String(s);
});
const hasCorrectAnswer = computed(() => {
  const r = result.value;
  return !!r && r.answer !== undefined && r.answer !== null && r.answer !== '' && !(Array.isArray(r.answer) && !r.answer.length);
});
const correctAnswerText = computed(() => fmtAnswer(result.value && result.value.answer, props.question));
const referenceText = computed(() => {
  const r = result.value;
  if (!r) return '';
  const ref = r.referenceAnswer;
  if (ref === undefined || ref === null || ref === '') return '';
  if (hasCorrectAnswer.value && String(ref) === String(r.answer)) return '';
  return typeof ref === 'string' ? ref : stringifyValue(ref);
});
const explanation = computed(() => {
  const e = result.value && result.value.explanation;
  if (e === undefined || e === null || e === '') return '';
  return typeof e === 'string' ? e : stringifyValue(e);
});
const keywords = computed(() => toList(result.value && result.value.keywords));
const userAnswerText = computed(() => {
  const r = result.value;
  const ua = r && r.userAnswer !== undefined && r.userAnswer !== null ? r.userAnswer : answerSnapshot.value;
  if (ua === '' || ua === undefined || ua === null || (Array.isArray(ua) && !ua.length)) return '（空）';
  if (Array.isArray(ua) && ua.length === 0) return '（空）';
  return fmtAnswer(ua, props.question);
});
const testResults = computed(() => {
  const list = result.value && Array.isArray(result.value.testResults) ? result.value.testResults : [];
  return list.map((t, i) => {
    const item = t && typeof t === 'object' ? t : {};
    const passed = item.passed !== undefined ? item.passed
      : item.ok !== undefined ? item.ok
        : item.success !== undefined ? item.success
          : item.result === 'passed' || item.result === 'pass';
    return {
      name: item.name || item.title || ('测试 ' + (i + 1)),
      passed: !!passed,
      hasInput: item.input !== undefined && item.input !== null,
      inputText: stringifyValue(item.input),
      expectedText: stringifyValue(item.expected),
      actualText: stringifyValue(item.actual),
      errorText: item.error ? stringifyValue(item.error) : '',
    };
  });
});
const passedCount = computed(() => testResults.value.filter((t) => t.passed).length);
const blankResults = computed(() => {
  const list = result.value && Array.isArray(result.value.blankResults) ? result.value.blankResults : [];
  return list.map((b, i) => ({
    index: Number(b && b.index) || i + 1,
    userAnswer: b && b.userAnswer != null ? String(b.userAnswer) : '',
    accepted: b && Array.isArray(b.accepted) ? b.accepted.map(String) : [],
    correct: !!(b && b.correct),
  }));
});
const passedBlankCount = computed(() => blankResults.value.filter((b) => b.correct).length);
const gradingInfo = computed(() => {
  const g = result.value && result.value.grading;
  if (!g || typeof g !== 'object') return '';
  const provider = String(g.provider || '');
  const model = String(g.model || '');
  const label = provider === 'local' ? '本地模型' : (provider === 'deepseek' ? 'DeepSeek API' : (provider === 'rule' ? '规则兜底' : (provider || '模型')));
  const head = label + (model ? ' · ' + model : '');
  const reason = String(g.reason || '').trim();
  return reason ? head + '：' + reason : head;
});

function initialAnswer(q) {
  if (!q) return '';
  if (q.kind === 'multiple') return [];
  if (q.kind === 'fillblank') {
    const m = String(q.stem || '').match(/_{2,}|＿{2,}|【\s*】/g);
    const n = Math.max(1, m ? m.length : 1);
    return Array.from({ length: n }, () => '');
  }
  if (q.kind === 'code') {
    if (typeof q.starterCode === 'string') return q.starterCode;
    return q.starterCode === undefined || q.starterCode === null ? '' : String(q.starterCode);
  }
  return '';
}

function restoredAnswer(q, attempt) {
  if (!q) return '';
  const resultData = attempt && attempt.result;
  const raw = attempt && attempt.userAnswer !== undefined && attempt.userAnswer !== null
    ? attempt.userAnswer
    : (resultData && resultData.userAnswer);
  const pick = raw;
  if (q.kind === 'multiple') {
    if (Array.isArray(pick)) return pick.map((x) => String(x));
    return [];
  }
  if (q.kind === 'fillblank') {
    const n = blankCount.value;
    const arr = Array.isArray(pick) ? pick.map((x) => String(x == null ? '' : x)) : [];
    return Array.from({ length: n }, (_, i) => (arr[i] !== undefined ? arr[i] : ''));
  }
  if (q.kind === 'truefalse') {
    const opts = options.value;
    const trueKey = (opts[0] && opts[0].key) || 'A';
    const falseKey = (opts[1] && opts[1].key) || 'B';
    if (pick === true || pick === 1 || pick === '1') return trueKey;
    if (pick === false || pick === 0 || pick === '0') return falseKey;
    const s = String(pick === undefined || pick === null ? '' : pick).trim();
    const low = s.toLowerCase();
    if (['true', 'a', 't', '正确', '对', '是的', 'yes', 'y'].includes(low)) return trueKey;
    if (['false', 'b', 'f', '错误', '错', '不是', 'no', 'n'].includes(low)) return falseKey;
    if (opts.some((o) => String(o.key) === s)) return s;
    return initialAnswer(q);
  }
  if (pick === undefined || pick === null) return initialAnswer(q);
  if (typeof pick === 'object') return initialAnswer(q);
  return String(pick);
}

watch(
  () => [
    props.question ? props.question.questionId : undefined,
    props.initialAttempt && props.initialAttempt.attemptId ? props.initialAttempt.attemptId : '',
  ],
  ([id]) => {
    currentQid = id === undefined || id === null ? '' : String(id);
    error.value = '';
    submitting.value = false;
    startedAt.value = Date.now();
    const att = props.initialAttempt;
    if (att && att.result && typeof att.result === 'object' && !Array.isArray(att.result)) {
      result.value = att.result;
      answer.value = restoredAnswer(props.question, att);
      answerSnapshot.value = att.userAnswer !== undefined && att.userAnswer !== null ? att.userAnswer : '';
    } else {
      answer.value = initialAnswer(props.question);
      result.value = null;
      answerSnapshot.value = '';
    }
  },
  { immediate: true }
);

function resetAll() {
  if (submitting.value) return;
  answer.value = initialAnswer(props.question);
  result.value = null;
  error.value = '';
  answerSnapshot.value = '';
  startedAt.value = Date.now();
}

function resetCode() {
  if (locked.value) return;
  answer.value = initialAnswer(props.question);
}

function warn(msg) {
  ElMessage.warning(msg);
}

async function submit() {
  if (!props.question || submitting.value || result.value) return;
  const q = props.question;
  if (!q.questionId) {
    error.value = '题目缺少编号，无法提交';
    return;
  }
  let payloadAnswer;
  if (q.kind === 'fillblank') {
    const arr = Array.isArray(answer.value) ? answer.value.map((x) => String(x == null ? '' : x)) : [];
    if (!arr.length || arr.some((x) => !x.trim())) { warn('请填写所有空格'); return; }
    payloadAnswer = arr;
  } else if (q.kind === 'multiple') {
    const arr = Array.isArray(answer.value) ? answer.value.slice() : [];
    if (!arr.length) { warn('请至少选择一个选项'); return; }
    payloadAnswer = arr;
  } else {
    const text = answer.value === undefined || answer.value === null ? '' : String(answer.value);
    if (!text.trim()) { warn(q.kind === 'code' ? '请先编写代码' : '请先作答'); return; }
    payloadAnswer = text;
  }

  const submittingQid = currentQid;
  submitting.value = true;
  error.value = '';
  const body = {
    answer: payloadAnswer,
    durationMs: Math.max(0, Date.now() - startedAt.value),
  };
  if (q.kind === 'code') body.code = payloadAnswer;
  if (props.lessonId !== '' && props.lessonId !== null && props.lessonId !== undefined) body.lessonId = props.lessonId;
  if (props.phase) body.phase = props.phase;
  if (props.scope) body.scope = props.scope;

  try {
    const res = await apiSend('/academy/questions/' + encodeURIComponent(q.questionId) + '/attempt', 'POST', body);
    if (currentQid !== submittingQid) return; // 题目已切换，丢弃过期结果
    result.value = res && typeof res === 'object' ? res : { correct: false };
    answerSnapshot.value = payloadAnswer;
    emit('submitted', result.value);
  } catch (e) {
    if (currentQid !== submittingQid) return;
    error.value = '提交失败：' + ((e && e.message) || '请稍后重试');
    ElMessage.error(error.value);
  } finally {
    if (currentQid === submittingQid) submitting.value = false;
  }
}
</script>
