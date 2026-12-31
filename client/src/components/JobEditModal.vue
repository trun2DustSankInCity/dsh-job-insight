<template>
  <el-dialog :model-value="true" title="编辑职位信息" width="760px" top="5vh" :close-on-click-modal="false" @update:model-value="$emit('close')">
    <div v-if="editError" class="error-box" style="margin-bottom:10px">{{ editError }}</div>
    <p style="margin:0 0 12px;color:var(--el-text-color-secondary);font-size:12px">空白或标有「缺失」的字段可以直接补全，保存后立即更新并生效。</p>
    <el-form label-position="top" class="ep-edit-form">
      <div class="form-grid">
        <el-form-item class="span-2" :label="'职位名称' + (!form.title ? '（缺失）' : '')"><el-input v-model="form.title" /></el-form-item>
        <el-form-item :label="'公司' + (!form.company ? '（缺失）' : '')"><el-input v-model="form.company" placeholder="例如：腾讯 / 字节跳动" /></el-form-item>
        <el-form-item :label="'城市（标准名）' + (!form.city_norm ? '（缺失）' : '')"><el-input v-model="form.city_norm" placeholder="例如：深圳" /></el-form-item>
        <el-form-item :label="'工作地点' + (!form.location ? '（缺失）' : '')"><el-input v-model="form.location" placeholder="例如：深圳" /></el-form-item>
        <el-form-item :label="'经验要求' + (!form.experience ? '（缺失）' : '')"><el-input v-model="form.experience" placeholder="例如：3年以上" /></el-form-item>
        <el-form-item :label="'学历要求' + (!form.education ? '（缺失）' : '')"><el-input v-model="form.education" placeholder="例如：本科及以上" /></el-form-item>
        <el-form-item label="薪资信息"><el-input v-model="form.salary" placeholder="例如：25-45万/年" /></el-form-item>
        <el-form-item label="工作类型">
          <el-select v-model="form.job_type" style="width: 100%">
            <el-option label="正式" value="正式" />
            <el-option label="实习" value="实习" />
          </el-select>
        </el-form-item>
        <el-form-item class="span-2" label="原始链接"><el-input v-model="form.url" placeholder="https://..." /></el-form-item>
        <el-form-item class="span-2" label="备注（可选）"><el-input type="textarea" :rows="3" v-model="form.notes" placeholder="补充额外信息，例如：已内推、需笔试、仅招应届、面试流程等…" /></el-form-item>
        <el-form-item class="span-2" label="职位描述"><el-input type="textarea" :rows="7" v-model="form.description" placeholder="粘贴或补全职位描述…" /></el-form-item>
      </div>
    </el-form>
    <template #footer>
      <el-button @click="$emit('close')">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存修改</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { reactive, ref, watch } from 'vue';
import { apiSend } from '../api';

const props = defineProps({ job: { type: Object, required: true } });
const emit = defineEmits(['close', 'saved']);
const form = reactive({ title: '', company: '', location: '', city_norm: '', experience: '', education: '', salary: '', job_type: '正式', notes: '', url: '', description: '' });
const editError = ref('');
const saving = ref(false);

function fill(j) {
  Object.assign(form, {
    title: j.title || '',
    company: j.companyRaw !== undefined ? (j.companyRaw || '') : (j.company === '未标注企业' ? '' : (j.company || '')),
    location: j.location || '',
    city_norm: j.city === '未标注' ? '' : (j.city || ''),
    experience: j.experience && j.experience !== '未标注' ? j.experience : '',
    education: j.education && j.education !== '未标注' ? j.education : '',
    salary: j.salary || '',
    job_type: j.jobType === '实习' ? '实习' : '正式',
    notes: j.notes || '',
    url: j.url || '',
    description: j.description || '',
  });
}

watch(() => props.job, (j) => { if (j) { fill(j); editError.value = ''; } }, { immediate: true });

async function save() {
  if (saving.value) return;
  saving.value = true; editError.value = '';
  try {
    const body = { ...form };
    if (body.url && !/^https?:\/\//i.test(body.url)) {
      editError.value = '原始链接需要以 http:// 或 https:// 开头';
      return;
    }
    const res = await apiSend('/jobs/' + props.job.id + '/edit', 'PUT', body);
    emit('saved', res.job);
    emit('close');
  } catch (e) {
    editError.value = '保存失败：' + e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.ep-edit-form :deep(.el-form-item) { margin-bottom: 12px; }
.ep-edit-form :deep(.el-form-item__label) { color: var(--el-text-color-secondary); font-size: 12px; margin-bottom: 4px; line-height: 1.4; }
.form-grid .span-2 { grid-column: span 2; }
</style>
