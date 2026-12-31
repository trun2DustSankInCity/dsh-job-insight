<template>
  <div v-if="questions.length" class="academy-session">
    <template v-if="!finished">
      <div class="panel academy-session-head">
        <div class="academy-detail-top">
          <div>
            <h3 class="academy-card-title">{{ title }}</h3>
            <span class="academy-card-sub">{{ subtitle || ('共 ' + questions.length + ' 题') }}</span>
          </div>
          <div class="academy-detail-top-actions">
            <el-button size="small" @click="$emit('exit')">退出练习</el-button>
          </div>
        </div>
        <div class="academy-session-progress-row">
          <span class="academy-session-count">第 {{ index + 1 }} / {{ questions.length }} 题</span>
          <div class="academy-session-bar" aria-hidden="true">
            <span class="academy-session-bar-fill" :style="{ width: barWidth }"></span>
          </div>
          <span class="academy-session-stat">已答 {{ answeredCount }} 题 · 正确 {{ correctCount }} 题</span>
        </div>
      </div>

      <section class="panel academy-practice-main academy-session-main">
        <QuizRunner
          v-if="current"
          :key="currentKey"
          :question="current"
          :scope="scope"
          @submitted="onSubmitted"
        />
        <div class="academy-session-actions">
          <span class="academy-session-hint">
            {{ hasCurrentResult ? '本题已提交，可继续下一题' : '提交答案后可进入下一题；答错的题会自动收录到错题本' }}
          </span>
          <el-button
            v-if="!isLast"
            type="primary"
            :disabled="!hasCurrentResult"
            @click="goNext"
          >下一题</el-button>
          <el-button
            v-else
            type="primary"
            :disabled="!hasCurrentResult"
            @click="finish"
          >完成练习</el-button>
        </div>
      </section>
    </template>

    <div v-else class="panel academy-session-summary">
      <div class="academy-session-summary-icon" aria-hidden="true">✓</div>
      <h3 class="academy-card-title">练习完成</h3>
      <p class="academy-session-summary-sub">{{ title }}</p>
      <div class="academy-session-summary-stats">
        <div class="academy-session-summary-cell">
          <strong>{{ questions.length }}</strong><span>本次题数</span>
        </div>
        <div class="academy-session-summary-cell">
          <strong>{{ answeredCount }}</strong><span>已作答</span>
        </div>
        <div class="academy-session-summary-cell is-correct">
          <strong>{{ correctCount }}</strong><span>答对</span>
        </div>
        <div class="academy-session-summary-cell is-wrong">
          <strong>{{ wrongCount }}</strong><span>答错</span>
        </div>
        <div class="academy-session-summary-cell">
          <strong>{{ accuracyText }}</strong><span>正确率</span>
        </div>
      </div>
      <p class="academy-session-summary-tip">
        {{ wrongCount > 0 ? '答错的题已自动收录到错题本，可以查看 AI 解析或继续错题强化。' : '本次全部答对，继续保持。答过的题不会再次出现在新题随机练习中。' }}
      </p>
      <div class="academy-session-summary-actions">
        <el-button @click="$emit('exit')">返回</el-button>
        <el-button v-if="wrongCount > 0" type="primary" @click="$emit('wrongbook')">去错题本强化</el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue';
import QuizRunner from './QuizRunner.vue';

const props = defineProps({
  questions: { type: Array, required: true },
  title: { type: String, default: '随机练习' },
  subtitle: { type: String, default: '' },
  scope: { type: String, default: 'skill' },
});
defineEmits(['exit', 'wrongbook']);

const index = ref(0);
const results = ref({});
const finished = ref(false);

const current = computed(() => props.questions[index.value] || null);
const currentKey = computed(() => {
  const q = current.value;
  return q && q.questionId ? 'session-q-' + String(q.questionId) : 'session-idx-' + index.value;
});
const currentId = computed(() => (current.value && current.value.questionId ? String(current.value.questionId) : ''));
const hasCurrentResult = computed(() => !!results.value[currentId.value]);
const isLast = computed(() => index.value >= props.questions.length - 1);
const answeredCount = computed(() => Object.keys(results.value).length);
const correctCount = computed(() => Object.values(results.value).filter((r) => r && r.correct).length);
const wrongCount = computed(() => Math.max(0, answeredCount.value - correctCount.value));
const accuracyText = computed(() => {
  const total = answeredCount.value;
  if (!total) return '0%';
  return Math.round((correctCount.value / total) * 1000) / 10 + '%';
});
const barWidth = computed(() => {
  const total = Math.max(1, props.questions.length);
  const done = Math.min(total, index.value + (hasCurrentResult.value ? 1 : 0));
  return Math.round((done / total) * 100) + '%';
});

function onSubmitted(result) {
  const id = currentId.value;
  if (!id) return;
  if (results.value[id]) return;
  results.value = { ...results.value, [id]: result || { correct: false } };
}

function goNext() {
  if (!hasCurrentResult.value || isLast.value) return;
  index.value += 1;
}

function finish() {
  if (!hasCurrentResult.value) return;
  finished.value = true;
}
</script>
