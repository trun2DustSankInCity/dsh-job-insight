<template>
  <div class="academy-reports">
    <div class="academy-toolbar academy-toolbar-panel">
      <div class="academy-toolbar-left">
        <span class="academy-filter-label">每周评语</span>
        <span class="chip gray">AI 根据练习数据生成</span>
      </div>
      <div class="academy-toolbar-right">
        <el-button :loading="loading" :disabled="loading || generating" @click="load()">刷新</el-button>
      </div>
    </div>

    <div class="academy-note">
      <strong>省 Token 说明：</strong>每周评语生成后会按周缓存，同一周不会重复调用 AI；只有点击「重新生成」并确认后才会覆盖已有评语。评语由 AI 根据练习数据整理，仅供学习参考。
    </div>

    <div v-if="error" class="error-box">
      {{ error }}
      <button class="btn ghost academy-inline-retry" @click="load()">重试</button>
    </div>

    <div v-else-if="loading && !loaded" class="loading">正在加载每周评语…</div>

    <template v-else>
      <section class="panel academy-report-current">
        <div class="academy-section-head">
          <div>
            <h3 class="academy-card-title">
              本周评语
              <span v-if="currentWeekLabel" class="academy-section-week">{{ currentWeekLabel }}</span>
            </h3>
            <span class="academy-card-sub">{{ currentReport ? '已有本周评语' : '本周还没有评语' }}</span>
          </div>
          <div class="academy-report-btns">
            <span v-if="currentReport" class="chip green">已有本周评语</span>
            <el-button
              v-if="!currentReport"
              type="primary"
              :loading="generating"
              :disabled="generating"
              @click="generate(false)"
            >生成本周评语</el-button>
            <el-button
              v-else
              type="primary"
              plain
              :loading="generating"
              :disabled="generating"
              @click="generate(true)"
            >重新生成本周评语</el-button>
          </div>
        </div>

        <div v-if="actionError" class="error-box academy-action-error">{{ actionError }}</div>

        <ReportBlock v-if="currentReport" :report="currentReport" />
        <div v-else class="academy-report-empty">
          <p>本周还没有评语。完成一些练习后，点击「生成本周评语」，AI 会根据你的练习数据给出总结、改进建议和下周计划。</p>
        </div>
      </section>

      <section class="panel academy-report-history">
        <div class="academy-section-head">
          <div>
            <h3 class="academy-card-title">历史周评语</h3>
            <span class="academy-card-sub">共 {{ historyReports.length }} 条</span>
          </div>
        </div>

        <div v-if="!historyReports.length" class="empty academy-empty-sm">还没有历史周评语</div>
        <div v-else class="academy-history-list">
          <div v-for="(r, i) in historyReports" :key="(r && r.weekKey) || ('report-' + i)" class="academy-history-item">
            <div class="academy-history-main">
              <div class="chips">
                <span class="chip">{{ (r && r.weekKey) || ('第 ' + (i + 1) + ' 条') }}</span>
                <span v-if="rangeOf(r)" class="chip gray">{{ rangeOf(r) }}</span>
                <span v-if="r && (r.provider || r.model)" class="chip gray">{{ [r.provider, r.model].filter(Boolean).join(' · ') }}</span>
              </div>
              <p class="academy-history-summary">{{ historySummary(r) }}</p>
            </div>
            <div class="academy-history-side">
              <span v-if="r && r.createdAt" class="academy-history-time">{{ fmtDate(r.createdAt) }}</span>
              <el-button size="small" @click="openHistory(r)">查看详情</el-button>
            </div>
          </div>
        </div>
      </section>
    </template>

    <el-dialog
      v-model="historyDialog"
      :title="historyTitle"
      width="min(760px, 94vw)"
      top="6vh"
      class="academy-dialog academy-report-dialog"
      @closed="onHistoryClosed"
    >
      <div v-if="historyLoading" class="loading">正在加载评语…</div>
      <div v-else-if="historyError" class="error-box">
        {{ historyError }}
        <button class="btn ghost academy-inline-retry" @click="fetchHistoryDetail">重试</button>
      </div>
      <ReportBlock v-else-if="historyReport" :report="historyReport" />
      <div v-else class="empty academy-empty-sm">没有找到这条评语的内容</div>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apiGet, apiSend } from '../../api';
import ReportBlock from './ReportBlock.vue';
import { fmtDate } from './shared.js';

const loading = ref(false);
const loaded = ref(false);
const error = ref('');
const report = ref(null);
const reports = ref([]);
const generating = ref(false);
const actionError = ref('');

const historyDialog = ref(false);
const historyLoading = ref(false);
const historyError = ref('');
const historyReport = ref(null);
const historyTarget = ref(null);

function nonEmptyObj(v) {
  return !!(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0);
}
const currentReport = computed(() => (nonEmptyObj(report.value) ? report.value : null));

function rangeOf(r) {
  if (!r || typeof r !== 'object') return '';
  const a = r.weekStart ? fmtDate(r.weekStart) : '';
  const b = r.weekEnd ? fmtDate(r.weekEnd) : '';
  if (a && b) return a + ' ~ ' + b;
  return a || b || '';
}

const currentWeekLabel = computed(() => {
  const r = currentReport.value;
  if (!r) return '';
  return r.weekKey || rangeOf(r);
});

const historyReports = computed(() => {
  const curKey = currentReport.value && currentReport.value.weekKey;
  const arr = Array.isArray(reports.value) ? reports.value.filter(Boolean) : [];
  return arr.filter((r) => !(curKey && r && r.weekKey && r.weekKey === curKey));
});

const historyTitle = computed(() => {
  const r = historyReport.value || historyTarget.value;
  if (r && r.weekKey) return '周评语 · ' + r.weekKey;
  return '周评语详情';
});

function historySummary(r) {
  if (!r || typeof r !== 'object') return '（无摘要）';
  const s = r.summary || r.encouragement || '';
  if (typeof s === 'string' && s.trim()) return s;
  return '（这条评语没有摘要，点击「查看详情」查看完整内容）';
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const res = await apiGet('/academy/reports/weekly');
    report.value = nonEmptyObj(res && res.report) ? res.report : null;
    reports.value = res && Array.isArray(res.reports) ? res.reports.filter(Boolean) : [];
    loaded.value = true;
  } catch (e) {
    const msg = '加载每周评语失败：' + ((e && e.message) || '请稍后重试');
    if (!silent) error.value = msg;
    else ElMessage.error(msg);
  } finally {
    if (!silent) loading.value = false;
  }
}

async function generate(force) {
  if (generating.value) return;
  const cur = currentReport.value;
  if (force) {
    try {
      await ElMessageBox.confirm(
        '将重新调用 AI 生成并覆盖本周已有评语，是否继续？',
        '重新生成本周评语',
        { confirmButtonText: '重新生成', cancelButtonText: '取消', type: 'warning' }
      );
    } catch (e) {
      return;
    }
  }
  generating.value = true;
  actionError.value = '';
  const body = {};
  if (force) {
    body.force = true;
    if (cur && cur.weekKey) body.week = cur.weekKey;
  }
  try {
    const res = await apiSend('/academy/reports/weekly', 'POST', body);
    const r = res && res.report;
    if (!nonEmptyObj(r)) throw new Error('后端未返回评语内容');
    report.value = r;
    loaded.value = true;
    ElMessage.success(force ? '本周评语已重新生成' : '本周评语已生成');
    await load(true);
    // 若随后刷新列表时 GET 暂时没有返回 report，保留刚生成的结果
    if (!report.value) report.value = r;
  } catch (e) {
    actionError.value = '生成评语失败：' + ((e && e.message) || '请稍后重试');
    ElMessage.error(actionError.value);
  } finally {
    generating.value = false;
  }
}

function openHistory(r) {
  if (!r) return;
  historyTarget.value = r;
  historyReport.value = r; // 先用列表里的摘要兜底，详情返回后覆盖
  historyError.value = '';
  historyDialog.value = true;
  fetchHistoryDetail();
}

async function fetchHistoryDetail() {
  const r = historyTarget.value;
  if (!r) return;
  const week = r.weekKey;
  historyLoading.value = true;
  historyError.value = '';
  try {
    const res = week
      ? await apiGet('/academy/reports/weekly', { week })
      : await apiGet('/academy/reports/weekly');
    if (historyTarget.value !== r || !historyDialog.value) return;
    if (res && nonEmptyObj(res.report)) {
      historyReport.value = res.report;
    } else if (res && Array.isArray(res.reports)) {
      const found = res.reports.find((x) => x && x.weekKey === week);
      if (found) historyReport.value = found;
    }
  } catch (e) {
    if (historyTarget.value !== r) return;
    historyError.value = '加载评语详情失败：' + ((e && e.message) || '请稍后重试');
  } finally {
    if (historyTarget.value === r) historyLoading.value = false;
  }
}

function onHistoryClosed() {
  historyTarget.value = null;
  historyReport.value = null;
  historyError.value = '';
  historyLoading.value = false;
}

onMounted(() => { load(); });
</script>
