<template>
  <el-dialog :model-value="true" title="投递状态" width="600px" align-center @update:model-value="$emit('close')">
    <div class="status-job-ctx">
      <div class="status-job-title">{{ job.title }}</div>
      <div class="status-job-sub">{{ job.company }} · 投递于 {{ fmtTime(job.appliedAt) }}</div>
    </div>
    <div class="status-options">
      <button
        v-for="opt in options"
        :key="opt.value"
        class="status-option"
        :class="[{ active: status === opt.value }, 'opt-' + opt.value]"
        type="button"
        @click="status = opt.value"
      >
        <span class="status-option-dot"></span>
        <span class="status-option-main">
          <span class="status-option-label">{{ opt.label }}</span>
          <span class="status-option-desc">{{ opt.desc }}</span>
        </span>
      </button>
    </div>
    <div class="form-field" style="margin-top: 14px">
      <span>备注</span>
      <el-input type="textarea" :rows="4" v-model="note" maxlength="1000" placeholder="记录投递进展，例如：HR 已读、约了下周二一面、薪资谈不拢、对方要求线下笔试…" />
    </div>
    <div v-if="error" class="error-box" style="margin-top: 10px">{{ error }}</div>
    <template #footer>
      <el-button :disabled="saving" @click="$emit('close')">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存状态</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, watch } from 'vue';
import { apiSend, fmtTime } from '../api';
import { APPLIED_STATUS_OPTIONS } from '../appliedStatus';

const props = defineProps({ job: { type: Object, required: true } });
const emit = defineEmits(['close', 'saved']);
const options = APPLIED_STATUS_OPTIONS;
const status = ref('pending');
const note = ref('');
const saving = ref(false);
const error = ref('');

watch(() => props.job, (j) => {
  if (!j) return;
  status.value = j.appliedStatus || 'pending';
  note.value = j.appliedNote || '';
  error.value = '';
}, { immediate: true });

async function save() {
  if (saving.value) return;
  saving.value = true; error.value = '';
  try {
    const res = await apiSend('/jobs/' + props.job.id + '/applied-status', 'POST', { status: status.value, note: note.value });
    emit('saved', res);
    emit('close');
  } catch (e) {
    error.value = '保存失败：' + e.message;
  } finally {
    saving.value = false;
  }
}
</script>
