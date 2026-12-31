<template>
  <div>
    <div class="page-head">
      <div>
        <h1>我的投递汇总</h1>
        <p>汇总所有已标记「我已投」的职位，以及投递分布概览。</p>
      </div>
      <div class="chips">
        <router-link class="btn ghost" to="/table">职位表格</router-link>
        <router-link class="btn primary" to="/jobs">继续找工作 →</router-link>
      </div>
    </div>

    <div class="sub-tabs">
      <button class="sub-tab" :class="{ active: activeTab === 'overview' }" @click="switchTab('overview')">已投递总览</button>
      <button class="sub-tab" :class="{ active: activeTab === 'table' }" @click="switchTab('table')">已投递详情</button>
    </div>

    <template v-if="activeTab === 'overview'">
    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="load">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载投递汇总…</div>

    <template v-else-if="data">
      <div v-if="!data.total" class="empty">
        还没有标记任何已投职位。去 <router-link to="/jobs">职位卡片</router-link> 或 <router-link to="/table">职位表格</router-link> 点击「我已投」标记吧。
      </div>

      <template v-else>
        <div class="kpi-grid">
          <div class="kpi">
            <div class="kpi-label">已投职位</div>
            <div class="kpi-value">{{ data.total }}</div>
            <div class="kpi-sub">已标记「我已投」的职位数</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">涉及企业</div>
            <div class="kpi-value">{{ data.companyCount }}</div>
            <div class="kpi-sub">去重后的招聘企业</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">覆盖城市</div>
            <div class="kpi-value">{{ data.cityCount }}</div>
            <div class="kpi-sub">投递职位所在城市</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">最近投递</div>
            <div class="kpi-value" style="font-size:19px;line-height:1.5">{{ data.latestAppliedAt ? fmtTime(data.latestAppliedAt) : '—' }}</div>
            <div class="kpi-sub">最近一次标记时间</div>
          </div>
        </div>

        <div class="chart-grid">
          <div class="panel">
            <div class="panel-title"><h3>投递城市分布</h3><span>点击查看该城市全部职位</span></div>
            <EChart :option="cityOption" height="280px" @chart-click="p => p && p.name && goJobs({ city: p.name })" />
          </div>
          <div class="panel">
            <div class="panel-title"><h3>投递企业分布</h3><span>点击查看该企业全部职位</span></div>
            <EChart :option="companyOption" height="280px" @chart-click="p => p && p.name && goJobs({ company: p.name })" />
          </div>
          <div class="panel">
            <div class="panel-title"><h3>投递职位经验要求</h3><span>已投职位的经验分布</span></div>
            <EChart :option="expOption" height="280px" />
          </div>
          <div class="panel">
            <div class="panel-title"><h3>投递时间线</h3><span>按天统计标记的投递数量</span></div>
            <EChart :option="dateOption" height="280px" />
          </div>
        </div>

        <div class="panel table-panel">
          <div class="panel-title" style="padding:16px 18px 4px"><h3>已投职位列表</h3><span>共 {{ data.total }} 条</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th class="col-title">职位</th>
                  <th class="col-company">公司</th>
                  <th class="col-city">城市</th>
                  <th class="col-exp">经验</th>
                  <th class="col-edu">学历</th>
                  <th class="col-applied">投递时间</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="j in data.items" :key="j.id" class="row-applied">
                  <td class="col-title">
                    <a class="table-title" @click="openJob(j.id)">{{ j.title }}</a>
                    <div v-if="j.invalid" class="chips" style="margin-top:5px"><span class="chip danger">已失效</span></div>
                    <div class="table-sub">{{ j.summary }}</div>
                  </td>
                  <td class="col-company">{{ j.company }}</td>
                  <td class="col-city">{{ j.city }}</td>
                  <td class="col-exp">{{ j.experience }}</td>
                  <td class="col-edu">{{ j.education }}</td>
                  <td class="col-applied">{{ fmtTime(j.appliedAt) }}</td>
                  <td class="col-actions">
                    <div class="row-actions">
                      <button class="btn sm" @click="openJob(j.id)">查看</button>
                      <button class="btn sm" @click="unmark(j)">取消投递</button>
                      <button class="btn sm" :class="j.invalid ? 'invalid' : ''" @click="toggleInvalid(j)">{{ j.invalid ? '取消失效' : '标记失效' }}</button>
                      <a v-if="safeUrl(j.url)" class="btn sm ghost" :href="safeUrl(j.url)" target="_blank" rel="noopener noreferrer">原始 ↗</a>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </template>

    </template>
    <AppliedTableView v-else />

    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { apiGet, apiSend, fmtTime, safeUrl } from '../api';
import EChart from '../components/EChart.vue';
import AppliedTableView from '../components/AppliedTableView.vue';
import { theme } from '../theme';
import { getChartTheme } from '../chartTheme';

const route = useRoute();
const router = useRouter();
const activeTab = ref(route.query.tab === 'table' ? 'table' : 'overview');
function switchTab(t) {
  if (activeTab.value === t) return;
  activeTab.value = t;
  router.replace({ path: '/applied', query: t === 'table' ? { tab: 'table' } : {} });
  if (t === 'overview') load();
}
const data = ref(null);
const loading = ref(true);
const error = ref('');
const toastMsg = ref('');
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }

const ct = computed(() => getChartTheme(theme.value));

const cityOption = computed(() => {
  if (!data.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const rows = data.value.byCity.slice(0, 10).slice().reverse();
  return {
    color: t.palette,
    tooltip: { trigger: 'axis', ...t.tooltip },
    grid: { left: 12, right: 24, top: 14, bottom: 10, containLabel: true },
    xAxis: { type: 'value', ...AXIS },
    yAxis: { type: 'category', data: rows.map(d => d.name), ...AXIS },
    series: [{
      type: 'bar', data: rows.map(d => d.value), barMaxWidth: 16,
      itemStyle: { borderRadius: [0, 6, 6, 0], color: t.appliedCity },
      label: { show: true, position: 'right', color: t.barLabel, fontSize: 11 },
    }],
  };
});

const companyOption = computed(() => {
  if (!data.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const rows = data.value.byCompany.slice(0, 8).slice().reverse();
  return {
    color: t.palette,
    tooltip: { trigger: 'axis', ...t.tooltip, confine: true },
    grid: { left: 12, right: 24, top: 14, bottom: 10, containLabel: true },
    xAxis: { type: 'value', ...AXIS },
    yAxis: { type: 'category', data: rows.map(d => d.name.length > 16 ? d.name.slice(0, 16) + '…' : d.name), ...AXIS, axisLabel: { ...AXIS.axisLabel, fontSize: 11, width: 140, overflow: 'truncate' } },
    series: [{
      type: 'bar', data: rows.map(d => d.value), barMaxWidth: 14,
      itemStyle: { borderRadius: [0, 5, 5, 0], color: t.appliedCompany },
      label: { show: true, position: 'right', color: t.barLabel, fontSize: 11 },
    }],
  };
});

const expOption = computed(() => {
  if (!data.value) return {};
  const t = ct.value;
  return {
    color: t.palette,
    tooltip: { trigger: 'item', ...t.tooltip, formatter: '{b}<br/>{c} 个职位 ({d}%)' },
    legend: { orient: 'vertical', right: 8, top: 'middle', textStyle: { color: t.axis.axisLabel.color, fontSize: 12 }, itemWidth: 10, itemHeight: 10 },
    series: [{
      type: 'pie', radius: ['42%', '68%'], center: ['38%', '50%'],
      itemStyle: { borderColor: t.pieBorder, borderWidth: 2, borderRadius: 6 },
      label: { color: t.pieLabel, fontSize: 11, formatter: '{b}\n{c}' },
      data: data.value.byExperience.slice(0, 8),
    }],
  };
});

const dateOption = computed(() => {
  if (!data.value) return {};
  const t = ct.value; const AXIS = t.axis;
  const rows = data.value.byDate;
  return {
    color: t.palette,
    tooltip: { trigger: 'axis', ...t.tooltip, formatter: (p) => (p[0] ? p[0].name + '<br/>标记 ' + p[0].value + ' 个职位' : '') },
    grid: { left: 12, right: 24, top: 16, bottom: 10, containLabel: true },
    xAxis: { type: 'category', data: rows.map(d => d.name), ...AXIS, boundaryGap: false },
    yAxis: { type: 'value', ...AXIS, minInterval: 1 },
    series: [{
      type: 'line', smooth: true, symbolSize: 7, data: rows.map(d => d.value),
      lineStyle: { width: 3, color: t.appliedLine },
      itemStyle: { color: t.appliedLine, borderColor: t.lineBorder, borderWidth: 2 },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: t.appliedArea[0] }, { offset: 1, color: t.appliedArea[1] }] } },
    }],
  };
});

function openJob(id) { router.push('/job/' + id); }
function goJobs(q) { router.push({ path: '/jobs', query: { ...q, applied: '1' } }); }

async function toggleInvalid(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/invalid', 'POST', { invalid: !job.invalid });
    job.invalid = res.invalid;
    job.invalidAt = res.invalidAt;
    toast(res.invalid ? '已标记为「链接失效」' : '已取消失效标记');
  } catch (e) { toast('操作失败：' + e.message); }
}

async function unmark(job) {
  try {
    await apiSend('/jobs/' + job.id + '/applied', 'POST', { applied: false });
    toast('已取消投递标记');
    await load();
  } catch (e) { toast('操作失败：' + e.message); }
}

async function load() {
  loading.value = true; error.value = '';
  try { data.value = await apiGet('/applied/summary'); }
  catch (e) { error.value = '加载投递汇总失败：' + e.message; }
  finally { loading.value = false; }
}

watch(() => route.query.tab, (v) => {
  if (route.path !== '/applied') return;
  const want = v === 'table' ? 'table' : 'overview';
  if (want !== activeTab.value) { activeTab.value = want; if (want === 'overview') load(); }
});

onMounted(load);
</script>
