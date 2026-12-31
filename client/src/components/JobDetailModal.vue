<template>
  <el-dialog :model-value="true" title="职位详情" width="980px" top="4vh" class="job-detail-dialog" @update:model-value="$emit('close')">
    <div class="detail-modal-scroll">
      <div class="detail-top">
        <div>
          <h1 class="detail-title">{{ job.title || '未命名职位' }}</h1>
          <div class="chips">
            <span class="chip">{{ job.company || '未标注企业' }}</span>
            <span class="chip" :class="job.jobType === '实习' ? 'chip-intern' : 'chip-fulltime'">{{ job.jobType === '实习' ? '实习' : '正式' }}</span>
            <span class="chip" :class="isMissing(job.city) ? 'chip-missing' : 'chip-city'">{{ isMissing(job.city) ? '城市未标注' : '城市 ' + job.city }}</span>
            <span class="chip" :class="isMissing(job.experience) ? 'chip-missing' : 'chip-exp'">{{ isMissing(job.experience) ? '经验未标注' : '经验 ' + job.experience }}</span>
            <span class="chip" :class="isMissing(job.education) ? 'chip-missing' : 'chip-edu'">{{ isMissing(job.education) ? '学历未标注' : '学历 ' + job.education }}</span>
            <span class="chip" :class="isMissing(job.salary) ? 'chip-missing' : 'chip-salary'">{{ isMissing(job.salary) ? '薪资未标注' : '薪资 ' + job.salary }}</span>
            <span class="chip" :class="job.vectorized ? 'green' : 'gray'" :title="job.vectorized ? '已向量化：可用于智能搜索' : '尚未建立智能搜索索引'">{{ job.vectorized ? '可智能搜索' : '未建搜索索引' }}</span>
            <span v-if="job.applied" class="chip green">✓ 已投</span>
            <span v-if="job.applied && job.appliedStatus" class="chip" :class="appliedStatusChip(job.appliedStatus)">投递 · {{ appliedStatusLabel(job.appliedStatus) }}</span>
            <span v-if="job.linkState === 'invalid' || job.linkState === 'dead'" class="chip danger">{{ job.linkState === 'invalid' ? '已失效' : '链接失效' }}</span>
            <span v-else-if="job.linkState === 'manual'" class="chip warn">需人工核验</span>
          </div>
        </div>
      </div>

      <div class="meta-grid">
        <div class="meta-item"><div class="k">工作地点</div><div class="v">{{ job.location || job.city || '未标注' }}</div></div>
        <div class="meta-item"><div class="k">经验要求</div><div class="v">{{ job.experience || '未标注' }}</div></div>
        <div class="meta-item"><div class="k">学历要求</div><div class="v">{{ job.education || '未标注' }}</div></div>
        <div class="meta-item"><div class="k">薪资信息</div><div class="v">{{ job.salary || '未标注' }}</div></div>
        <div class="meta-item"><div class="k">工作类型</div><div class="v">{{ job.jobType || '正式' }}</div></div>
        <div class="meta-item"><div class="k">备注</div><div class="v">{{ job.notes || '暂无备注' }}</div></div>
        <div class="meta-item"><div class="k">数据来源</div><div class="v">{{ job.source || '未知' }}</div></div>
        <div class="meta-item"><div class="k">采集时间</div><div class="v">{{ fmtTime(job.crawlDate) }}</div></div>
        <div class="meta-item"><div class="k">所属城市（标准名）</div><div class="v">{{ job.city || '未标注' }}</div></div>
        <div class="meta-item"><div class="k">职位编号</div><div class="v" style="font-size:12px;word-break:break-all">{{ job.id }}</div></div>
        <div class="meta-item"><div class="k">投递状态</div><div class="v">{{ job.applied ? '已标记「我已投」 · ' + fmtTime(job.appliedAt) : '未投递' }}</div></div>
        <div class="meta-item"><div class="k">投递回复</div><div class="v">{{ job.applied ? appliedStatusLabel(job.appliedStatus || 'pending') + (job.appliedStatusAt ? ' · ' + fmtTime(job.appliedStatusAt) : '') : '未投递' }}<template v-if="job.appliedNote"> · {{ job.appliedNote }}</template></div></div>
        <div class="meta-item"><div class="k">链接状态</div><div class="v">{{ linkStateText(job) }}</div></div>
        <div class="meta-item"><div class="k">原始链接</div><div class="v" style="word-break:break-all;font-size:12px"><a v-if="safeUrl(job.url)" :href="safeUrl(job.url)" target="_blank" rel="noopener noreferrer">{{ job.url }}</a><span v-else>{{ job.url || '暂无' }}</span></div></div>
      </div>

      <div v-if="job.missing && job.missing.length" class="detail-missing-row">
        <span class="muted-inline">缺失字段：</span>
        <span v-for="m in job.missing" :key="m" class="chip warn">缺{{ MISSING_LABEL[m] || m }}</span>
      </div>

      <template v-if="job.notes">
        <h3 class="section-title">备注</h3>
        <div class="note-box">{{ job.notes }}</div>
      </template>

      <h3 class="section-title">职位描述</h3>
      <div v-if="job.description" class="desc-block">{{ job.description }}</div>
      <div v-else class="empty" style="padding:26px">该职位暂无详细描述。</div>

      <template v-if="safeUrl(job.url)">
        <h3 class="section-title">原始链接</h3>
        <div class="desc-block" style="font-size:13px"><a :href="safeUrl(job.url)" target="_blank" rel="noopener noreferrer">{{ job.url }}</a></div>
      </template>
    </div>

    <template #footer>
      <div class="detail-dialog-foot">
        <el-button v-if="safeUrl(job.url)" tag="a" :href="safeUrl(job.url)" target="_blank" rel="noopener noreferrer">前往原始招聘页面 ↗</el-button>
        <el-button type="primary" @click="$emit('close')">关闭</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { fmtTime, safeUrl } from '../api';
import { appliedStatusLabel, appliedStatusChip } from '../appliedStatus';

const props = defineProps({ job: { type: Object, required: true } });
defineEmits(['close']);

const MISSING_LABEL = { company: '公司', salary: '薪资', experience: '经验', education: '学历', description: '描述', city: '城市' };
function isMissing(v) { return !v || v === '未标注'; }
function linkStateText(j) {
  if (!j) return '';
  if (j.linkState === 'invalid') return '人工核验：已标记失效' + (j.invalidAt ? ' · ' + fmtTime(j.invalidAt) : '');
  if (j.linkState === 'dead') return '机器核验：已失效（' + [j.linkHttp ? '状态码 ' + j.linkHttp : '', j.linkReason || ''].filter(Boolean).join(' · ') + '）';
  if (j.linkState === 'manual') return '待人工核验（' + (j.linkReason || '系统无法自动确认') + (j.linkCheckedAt ? ' · ' + fmtTime(j.linkCheckedAt) : '') + '）';
  if (j.linkState === 'ok') return j.linkManual === 'valid' ? '人工核验：有效' : '机器核验：有效（' + (j.linkHttp ? '状态码 ' + j.linkHttp : (j.linkReason || '可正常访问')) + '）';
  return '未核验';
}
</script>

<style scoped>
.detail-modal-scroll { max-height: 74vh; overflow-y: auto; padding-right: 6px; }
.detail-modal-scroll .detail-top { margin-bottom: 14px; }
.detail-modal-scroll .meta-grid { margin-bottom: 14px; }
.detail-modal-scroll .section-title { margin-top: 18px; }
.detail-modal-scroll .desc-block { max-height: none; overflow: visible; }
.detail-dialog-foot { display: flex; align-items: center; justify-content: flex-end; gap: 14px; }
.detail-dialog-foot .el-button + .el-button { margin-left: 0; }
.detail-missing-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 4px 0 10px; }
</style>
