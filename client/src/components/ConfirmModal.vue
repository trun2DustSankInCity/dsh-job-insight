<template>
  <el-dialog
    :model-value="true"
    :title="title"
    width="460px"
    :close-on-click-modal="!busy"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    align-center
    @update:model-value="$emit('cancel')"
  >
    <p class="confirm-text">{{ message }}</p>
    <template #footer>
      <el-button :disabled="busy" @click="$emit('cancel')">取消</el-button>
      <el-button type="danger" :loading="busy" @click="$emit('confirm')">{{ confirmText }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
defineProps({
  title: { type: String, default: '确认操作' },
  message: { type: String, default: '' },
  confirmText: { type: String, default: '确认' },
  busy: { type: Boolean, default: false },
});
defineEmits(['cancel', 'confirm']);
</script>

<style scoped>
.confirm-text { margin: 0; color: var(--el-text-color-regular); line-height: 1.75; font-size: 13px; word-break: break-word; }
</style>
