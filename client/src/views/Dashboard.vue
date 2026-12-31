<template>
  <div>
    <div class="page-head">
      <div>
        <h1>职业数据总览 <span class="tip-wrap info-badge" tabindex="0">数据说明 ⓘ<span class="tip-pop">已向量化 {{ stats ? stats.vectorizedCount : 0 }} 条（{{ stats ? pct(stats.vectorizedCount, stats.total) : 0 }}%）：把职位信息转换成便于智能搜索理解的数据，用于语义检索与匹配。当前页面展示的是有效职位，已自动隐藏失效职位。</span></span></h1>
        <p>实时汇总已收集的全部职业信息，点击图表可直接查看对应职位。</p>
      </div>
      <div class="chips">
        <router-link class="btn ghost" to="/verify">待人工核验 {{ stats && stats.linkCounts ? stats.linkCounts.manual : 0 }}</router-link>
        <router-link class="btn ghost" to="/applied">我的投递汇总</router-link>
        <router-link class="btn primary" to="/jobs">浏览全部职业 →</router-link>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="load">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载统计数据…</div>

    <template v-else>
      <div class="kpi-grid kpi-6">
        <div class="kpi">
          <div class="kpi-label">职业总数</div>
          <div class="kpi-value">{{ stats.total }}</div>
          <div class="kpi-sub">当前有效职位{{ stats.excludedCount ? '（已隐藏失效 ' + stats.excludedCount + ' 条）' : '' }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">招聘企业数</div>
          <div class="kpi-value">{{ stats.companyCount }}</div>
          <div class="kpi-sub">正在招聘的企业数量</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">覆盖城市</div>
          <div class="kpi-value">{{ stats.cityCount }}</div>
          <div class="kpi-sub">职位所在的城市数量</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">待核验</div>
          <div class="kpi-value">{{ stats.verifyCounts ? stats.verifyCounts.pending : (stats.linkCounts ? stats.linkCounts.manual : 0) }}</div>
          <div class="kpi-sub">系统无法确认，需人工查看</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">机器核验</div>
          <div class="kpi-value">{{ stats.verifyCounts ? stats.verifyCounts.machine : 0 }}</div>
          <div class="kpi-sub">有效 {{ stats.verifyCounts ? stats.verifyCounts.machineOk : 0 }} · 失效 {{ stats.verifyCounts ? stats.verifyCounts.machineDead : 0 }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">人工核验</div>
          <div class="kpi-value">{{ stats.verifyCounts ? stats.verifyCounts.human : 0 }}</div>
          <div class="kpi-sub">确认有效 {{ stats.verifyCounts ? stats.verifyCounts.humanOk : 0 }} · 确认失效 {{ stats.verifyCounts ? stats.verifyCounts.humanDead : 0 }}</div>
        </div>
      </div>

      <div class="chart-grid">
        <div class="panel span-2">
          <div class="panel-title"><h3>城市职位分布</h3><span>点击柱条查看该城市职位</span></div>
          <EChart :option="cityOption" height="320px" @chart-click="onCityClick" />
        </div>

        <div class="panel">
          <div class="panel-title"><h3>热门企业 Top 12</h3><span>点击查看该企业职位</span></div>
          <EChart :option="companyOption" height="340px" @chart-click="onCompanyClick" />
        </div>

        <div class="panel">
          <div class="panel-title"><h3>职位关键词热度</h3><span>按职位标题出现次数统计</span></div>
          <EChart :option="keywordOption" height="340px" @chart-click="onKeywordClick" />
        </div>

        <div class="panel">
          <div class="panel-title"><h3>经验要求分布</h3><span>点击扇区筛选职位</span></div>
          <EChart :option="expOption" height="320px" @chart-click="onExpClick" />
        </div>

        <div class="panel">
          <div class="panel-title"><h3>学历要求分布</h3><span>点击扇区筛选职位</span></div>
          <EChart :option="eduOption" height="320px" @chart-click="onEduClick" />
        </div>

        <div class="panel span-2">
          <div class="panel-title"><h3>每日新增职位趋势</h3><span>按天统计新收录的职位数量</span></div>
          <EChart :option="dateOption" height="280px" @chart-click="onDateClick" />
        </div>
      </div>

      <div class="panel">
        <div class="panel-title"><h3>最新收录职位</h3><span><router-link to="/jobs">查看全部 →</router-link></span></div>
        <div class="quick-grid" style="margin-top:12px">
          <JobCard v-for="j in stats.recent" :key="j.id" :job="j" @open="goJob" @toggle-applied="toggleApplied" @toggle-invalid="toggleInvalid" />
        </div>
      </div>
    </template>
    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { apiGet, apiSend } from '../api';
import EChart from '../components/EChart.vue';
import JobCard from '../components/JobCard.vue';
import { theme } from '../theme';
import { getChartTheme } from '../chartTheme';

const router = useRouter();
const stats = ref(null);
const loading = ref(true);
const error = ref('');
const toastMsg = ref('');
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }

const ct = computed(() => getChartTheme(theme.value));

const baseOption = (extra) => {
  const t = ct.value;
  return {
    color: t.palette,
    tooltip: { trigger: 'axis', ...t.tooltip },
    grid: { left: 12, right: 24, top: 18, bottom: 12, containLabel: true },
    ...extra,
  };
};

const cityOption = computed(() => {
  if (!stats.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const data = stats.value.byCity.slice(0, 12).slice().reverse();
  return baseOption({
    xAxis: { type: 'value', ...AXIS, name: '职位数', nameTextStyle: { color: t.axisName } },
    yAxis: { type: 'category', data: data.map(d => d.name), ...AXIS },
    series: [{
      type: 'bar', data: data.map(d => d.value), barMaxWidth: 18,
      itemStyle: { borderRadius: [0, 6, 6, 0], color: { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: [{ offset: 0, color: t.cityBar[0] }, { offset: 1, color: t.cityBar[1] }] } },
      label: { show: true, position: 'right', color: t.barLabel, fontSize: 11 },
    }],
  });
});

const companyOption = computed(() => {
  if (!stats.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const data = stats.value.topCompanies.slice().reverse();
  const maxLen = 18;
  return baseOption({
    tooltip: { trigger: 'axis', ...t.tooltip, confine: true },
    xAxis: { type: 'value', ...AXIS },
    yAxis: { type: 'category', data: data.map(d => (d.name.length > maxLen ? d.name.slice(0, maxLen) + '…' : d.name)), ...AXIS, axisLabel: { ...AXIS.axisLabel, fontSize: 11, width: 150, overflow: 'truncate' } },
    series: [{
      type: 'bar', data: data.map(d => d.value), barMaxWidth: 14,
      itemStyle: { borderRadius: [0, 5, 5, 0], color: { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: [{ offset: 0, color: t.companyBar[0] }, { offset: 1, color: t.companyBar[1] }] } },
      label: { show: true, position: 'right', color: t.barLabel, fontSize: 11 },
    }],
  });
});

const keywordOption = computed(() => {
  if (!stats.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const data = stats.value.keywords;
  return baseOption({
    xAxis: { type: 'category', data: data.map(d => d.name), ...AXIS, axisLabel: { ...AXIS.axisLabel, fontSize: 11, interval: 0, rotate: 32 } },
    yAxis: { type: 'value', ...AXIS },
    series: [{
      type: 'bar', data: data.map(d => d.value), barMaxWidth: 22,
      itemStyle: { borderRadius: [6, 6, 0, 0], color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: t.keywordBar[0] }, { offset: 1, color: t.keywordBar[1] }] } },
      label: { show: true, position: 'top', color: t.barLabel, fontSize: 11 },
    }],
  });
});

const pieOption = (data) => {
  const t = ct.value;
  return {
    color: t.palette,
    tooltip: { trigger: 'item', ...t.tooltip, formatter: '{b}<br/>{c} 个职位 ({d}%)' },
    legend: { orient: 'vertical', right: 8, top: 'middle', textStyle: { color: t.axis.axisLabel.color, fontSize: 12 }, itemWidth: 10, itemHeight: 10 },
    series: [{
      type: 'pie', radius: ['42%', '68%'], center: ['38%', '50%'],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: t.pieBorder, borderWidth: 2, borderRadius: 6 },
      label: { color: t.pieLabel, fontSize: 11, formatter: '{b}\n{c}' },
      data,
    }],
  };
};

const expOption = computed(() => stats.value ? pieOption(stats.value.byExperience.slice(0, 8)) : {});
const eduOption = computed(() => stats.value ? pieOption(stats.value.byEducation.slice(0, 8)) : {});

const dateOption = computed(() => {
  if (!stats.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const data = stats.value.byDate;
  return baseOption({
    tooltip: { trigger: 'axis', ...t.tooltip, formatter: (p) => (p[0] ? p[0].name + '<br/>新增 ' + p[0].value + ' 个职位' : '') },
    xAxis: { type: 'category', data: data.map(d => d.name), ...AXIS, boundaryGap: false },
    yAxis: { type: 'value', ...AXIS },
    series: [{
      type: 'line', smooth: true, symbolSize: 7, data: data.map(d => d.value),
      lineStyle: { width: 3, color: t.line },
      itemStyle: { color: t.lineItem, borderColor: t.lineBorder, borderWidth: 2 },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: t.area[0] }, { offset: 1, color: t.area[1] }] } },
    }],
  });
});

function pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 : 0; }
function goJob(id) { router.push('/job/' + id); }

async function toggleApplied(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/applied', 'POST', { applied: !job.applied });
    job.applied = res.applied;
    job.appliedAt = res.appliedAt;
    toast(res.applied ? '已标记为「我已投」' : '已取消投递标记');
  } catch (e) { toast('操作失败：' + e.message); }
}

async function toggleInvalid(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/invalid', 'POST', { invalid: !job.invalid });
    job.invalid = res.invalid;
    job.invalidAt = res.invalidAt;
    toast(res.invalid ? '已标记为「链接失效」' : '已取消失效标记');
  } catch (e) { toast('操作失败：' + e.message); }
}
function onCityClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { city: p.name } }); }
function onCompanyClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { company: p.name } }); }
function onKeywordClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { q: p.name } }); }
function onExpClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { experience: p.name } }); }
function onEduClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { education: p.name } }); }
function onDateClick(p) { if (p && p.name) router.push({ path: '/jobs', query: { date: p.name } }); }

async function load() {
  loading.value = true; error.value = '';
  try { stats.value = await apiGet('/stats'); }
  catch (e) { error.value = '加载统计数据失败：' + e.message; }
  finally { loading.value = false; }
}

onMounted(load);
</script>
