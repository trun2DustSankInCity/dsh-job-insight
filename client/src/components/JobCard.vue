<template>
  <article class="job-card" :class="{ 'is-applied': job.applied, 'is-invalid': job.invalid }" @click="$emit('open', job.id)">
    <div class="job-card-head">
      <div>
        <h3 class="job-title">{{ job.title }}</h3>
        <div class="job-company">{{ job.company }}</div>
      </div>
      <div class="chips">
        <span v-if="job.linkState === 'invalid'" class="chip danger">人工核验 · 失效</span>
        <span v-else-if="job.linkState === 'dead'" class="chip danger">机器核验 · 失效</span>
        <span v-else-if="job.linkState === 'manual'" class="chip warn">待人工核验</span>
        <span v-else-if="job.linkState === 'ok' && job.linkManual === 'valid'" class="chip green">人工核验 · 有效</span>
        <span v-if="job.applied" class="chip green">✓ 已投</span>
        <span class="chip" :class="job.vectorized ? 'green' : 'gray'" :title="job.vectorized ? '已向量化：可用于智能搜索' : '尚未建立智能搜索索引'">{{ job.vectorized ? '可智能搜索' : '未建搜索索引' }}</span>
      </div>
    </div>
    <div class="chips tag-row">
      <span class="chip" :class="job.jobType === '实习' ? 'chip-intern' : 'chip-fulltime'">{{ job.jobType === '实习' ? '实习' : '正式' }}</span>
      <span class="chip" :class="isMissing(job.city) ? 'chip-missing' : 'chip-city'">{{ isMissing(job.city) ? '城市未标注' : '城市 ' + job.city }}</span>
      <span class="chip" :class="isMissing(job.experience) ? 'chip-missing' : 'chip-exp'">{{ isMissing(job.experience) ? '经验未标注' : '经验 ' + job.experience }}</span>
      <span class="chip" :class="isMissing(job.education) ? 'chip-missing' : 'chip-edu'">{{ isMissing(job.education) ? '学历未标注' : '学历 ' + job.education }}</span>
      <span class="chip" :class="isMissing(job.salary) ? 'chip-missing' : 'chip-salary'">{{ isMissing(job.salary) ? '薪资未标注' : '薪资 ' + job.salary }}</span>
    </div>
    <p class="job-summary">{{ job.summary || '暂无职位描述' }}</p>
    <p v-if="job.notes" class="job-note">备注：{{ job.notes }}</p>
    <div class="job-card-foot">
      <span class="chip gray">{{ formatDate(job.crawlDate) }}</span>
      <div class="chips">
        <a v-if="safeUrl(job.url)" class="btn ghost" :href="safeUrl(job.url)" target="_blank" rel="noopener noreferrer" @click.stop>原始链接 ↗</a>
        <button class="btn" :class="job.applied ? 'applied' : ''" @click.stop="$emit('toggle-applied', job)">{{ job.applied ? '✓ 已投' : '我已投' }}</button>
        <button class="btn" :class="job.invalid ? 'invalid' : ''" @click.stop="$emit('toggle-invalid', job)">{{ job.invalid ? '已失效' : '标记失效' }}</button>
        <button class="btn" @click.stop="$emit('open', job.id)">查看详情</button>
      </div>
    </div>
  </article>
</template>

<script setup>
import { safeUrl } from '../api';
defineProps({ job: { type: Object, required: true } });
defineEmits(['open', 'toggle-applied', 'toggle-invalid']);
function isMissing(v) { return !v || v === '未标注'; }
function formatDate(s) { return s ? String(s).slice(0, 10) : '未知日期'; }
</script>
