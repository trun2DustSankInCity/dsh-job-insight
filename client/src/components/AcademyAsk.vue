<template>
  <span class="academy-ask-wrap">
    <el-button size="small" class="academy-ask-trigger" @click="open">向 AI 提问</el-button>
    <el-dialog
      v-model="visible"
      title="向 AI 提问"
      width="min(700px, 94vw)"
      class="academy-dialog academy-ask-dialog"
      :close-on-click-modal="false"
    >
      <div class="academy-ask-context">{{ contextLabel }}</div>
      <div class="academy-ask-quick">
        <button
          v-for="p in quickPrompts"
          :key="p"
          type="button"
          class="chip academy-ask-quick-item"
          :disabled="asking"
          @click="question = p"
        >{{ p }}</button>
      </div>
      <el-input
        v-model="question"
        type="textarea"
        :rows="3"
        maxlength="500"
        show-word-limit
        :disabled="asking"
        placeholder="输入你想问的问题，例如：这道题考什么知识点？"
        @keydown.ctrl.enter="ask"
      />
      <div v-if="error" class="error-box academy-ask-error">{{ error }}</div>
      <div v-if="answer" class="academy-ask-answer">
        <div class="academy-ask-answer-head">
          <span>AI 回答</span>
          <span v-if="providerLabel" class="chip gray">{{ providerLabel }}</span>
        </div>
        <div class="academy-ask-answer-body">{{ answer }}</div>
      </div>
      <div class="academy-ask-actions">
        <span class="academy-ask-hint">回答由 AI 生成，仅供学习参考</span>
        <div class="academy-ask-buttons">
          <el-button :disabled="asking" @click="visible = false">关闭</el-button>
          <el-button type="primary" :loading="asking" :disabled="!question.trim()" @click="ask">发送提问</el-button>
        </div>
      </div>
    </el-dialog>
  </span>
</template>

<script setup>
import { ref, computed } from 'vue';
import { ElMessage } from 'element-plus';
import { apiSend } from '../api';

const props = defineProps({
  contextType: { type: String, default: 'question' },
  contextId: { type: [String, Number], default: '' },
  roleId: { type: [String, Number], default: '' },
});

const visible = ref(false);
const question = ref('');
const answer = ref('');
const error = ref('');
const asking = ref(false);
const provider = ref('');
const model = ref('');

const contextLabel = computed(() => (props.contextType === 'lesson'
  ? '当前课时：向 AI 询问本课知识点、例子或面试考点。'
  : '当前题目：向 AI 询问这道题的思路、考点或易错点。'));

const quickPrompts = computed(() => (props.contextType === 'lesson'
  ? ['总结本课核心知识点', '能举一个实际例子吗？', '这一课有哪些面试高频考点？']
  : ['这道题考的是什么知识点？', '能给我一个类似例子吗？', '这道题最容易错在哪里？']));

const providerLabel = computed(() => [provider.value, model.value].filter(Boolean).join(' · '));

function open() {
  visible.value = true;
  answer.value = '';
  error.value = '';
  question.value = '';
  provider.value = '';
  model.value = '';
}

async function ask() {
  if (asking.value) return;
  const q = question.value.trim();
  if (!q) {
    ElMessage.warning('请输入你想问的问题');
    return;
  }
  const cid = props.contextId === undefined || props.contextId === null ? '' : String(props.contextId);
  if (!cid) {
    ElMessage.warning('当前没有可提问的内容');
    return;
  }
  asking.value = true;
  error.value = '';
  answer.value = '';
  provider.value = '';
  model.value = '';
  try {
    const body = { question: q };
    if (props.contextType === 'lesson') body.lessonId = cid;
    else body.questionId = cid;
    if (props.roleId !== undefined && props.roleId !== null && String(props.roleId) !== '') body.roleId = String(props.roleId);
    const res = await apiSend('/academy/ask', 'POST', body);
    answer.value = res && res.answer ? String(res.answer) : '';
    provider.value = res && res.provider ? String(res.provider) : '';
    model.value = res && res.model ? String(res.model) : '';
    if (!answer.value) error.value = 'AI 没有返回有效回答，请换个问法再试。';
  } catch (e) {
    error.value = '提问失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    asking.value = false;
  }
}
</script>
