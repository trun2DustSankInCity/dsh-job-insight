<template>
  <div>
    <div class="page-head">
      <div>
        <h1>职位卡片</h1>
        <p>支持按关键词、城市、企业、经验、学历筛选，共 {{ total }} 个职位。</p>
      </div>
    </div>

    <div class="panel" style="margin-bottom:16px">
      <div class="filter-bar">
        <input class="input" v-model="filters.q" placeholder="搜索职位名称 / 公司 / 描述…" @keyup.enter="applyFilters" />
        <select class="select" v-model="filters.city">
          <option value="">全部城市</option>
          <option v-for="c in meta.cities" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
        </select>
        <select class="select" v-model="filters.company">
          <option value="">全部企业</option>
          <option v-for="c in meta.companies" :key="c.name" :value="c.name">{{ shorten(c.name, 22) }}（{{ c.count }}）</option>
        </select>
        <select class="select" v-model="filters.experience">
          <option value="">全部经验</option>
          <option v-for="c in meta.experiences" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
        </select>
        <select class="select" v-model="filters.education">
          <option value="">全部学历</option>
          <option v-for="c in meta.educations" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
        </select>
        <div class="chips">
          <button class="btn primary" @click="applyFilters">筛选</button>
          <button class="btn ghost" @click="resetFilters">重置</button>
        </div>
      </div>
      <div class="toolbar">
        <div class="chips">
          <span v-if="filters.date" class="chip">日期：{{ filters.date }} <a style="cursor:pointer;margin-left:4px" @click="clearFilter('date')">×</a></span>
          <span v-if="filters.vectorized" class="chip">{{ filters.vectorized === '1' ? '可智能搜索' : '未建搜索索引' }} <a style="cursor:pointer;margin-left:4px" @click="clearFilter('vectorized')">×</a></span>
        </div>
        <div class="chips">
          <label class="chip gray" style="cursor:pointer">
            <input type="checkbox" :checked="filters.vectorized === '1'" @change="toggleVectorized" style="margin-right:6px" />
            仅看可智能搜索
          </label>
          <select class="select" style="width:auto" v-model="filters.jobType" @change="applyFilters">
            <option value="">工作类型：全部</option>
            <option value="正式">正式</option>
            <option value="实习">实习</option>
          </select>
          <select class="select" style="width:auto" v-model="filters.link" @change="applyFilters">
            <option value="">链接状态：默认（不显示已失效）</option>
            <option value="ok">有效</option>
            <option value="manual">需人工核验</option>
            <option value="unknown">未核验</option>
            <option value="bad">已失效（已隐藏）</option>
            <option value="all">全部（含失效）</option>
          </select>
          <select class="select" style="width:auto" v-model="filters.applied" @change="applyFilters">
            <option value="">投递状态：全部</option>
            <option value="1">仅已投</option>
            <option value="0">仅未投</option>
          </select>
          <select class="select" style="width:auto" v-model="filters.sort" @change="applyFilters">
            <option value="newest">最新收录</option>
            <option value="applied">已投优先</option>
            <option value="title">按职位名</option>
            <option value="company">按企业名</option>
          </select>
        </div>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="loadJobs">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载职位列表…</div>
    <template v-else>
      <div v-if="!jobs.length" class="empty">
        没有找到匹配的职位，试试调整筛选条件吧。
      </div>
      <div v-else class="jobs-grid">
        <JobCard v-for="j in jobs" :key="j.id" :job="j" @open="openJob" @toggle-applied="toggleApplied" @toggle-invalid="toggleInvalid" />
      </div>
      <div v-if="totalPages > 1" class="pagination">
        <button class="btn ghost" :disabled="page <= 1" @click="goPage(page - 1)">← 上一页</button>
        <span class="page-info">第 {{ page }} / {{ totalPages }} 页</span>
        <button class="btn ghost" :disabled="page >= totalPages" @click="goPage(page + 1)">下一页 →</button>
      </div>
    </template>
    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { apiGet, apiSend } from '../api';
import JobCard from '../components/JobCard.vue';

const route = useRoute();
const router = useRouter();

const filters = reactive({ q: '', city: '', company: '', experience: '', education: '', date: '', vectorized: '', applied: '', link: '', jobType: '', sort: 'newest' });
let toastTimer = null;
const toastMsg = ref('');
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }
const meta = reactive({ cities: [], companies: [], experiences: [], educations: [] });
const jobs = ref([]);
const total = ref(0);
const totalPages = ref(1);
const page = ref(1);
const loading = ref(true);
const error = ref('');

function shorten(s, n) { return s.length > n ? s.slice(0, n) + '…' : s; }

function syncFromQuery() {
  const q = route.query;
  filters.q = q.q || '';
  filters.city = q.city || '';
  filters.company = q.company || '';
  filters.experience = q.experience || '';
  filters.education = q.education || '';
  filters.date = q.date || '';
  filters.vectorized = q.vectorized || '';
  filters.applied = q.applied || '';
  filters.link = q.link || '';
  filters.jobType = q.jobType || '';
  filters.sort = q.sort || 'newest';
  page.value = Math.max(1, parseInt(q.page, 10) || 1);
}

function queryFromFilters(extra = {}) {
  const out = {};
  for (const k of ['q', 'city', 'company', 'experience', 'education', 'date', 'vectorized', 'applied', 'link', 'jobType']) {
    if (filters[k]) out[k] = filters[k];
  }
  if (filters.sort && filters.sort !== 'newest') out.sort = filters.sort;
  const p = extra.page || 1;
  if (p > 1) out.page = String(p);
  return out;
}

function pushQuery(extra) {
  router.replace({ path: '/jobs', query: queryFromFilters(extra) });
}

function applyFilters() { pushQuery({ page: 1 }); }
function clearFilter(key) { filters[key] = ''; applyFilters(); }
function toggleVectorized(e) { filters.vectorized = e.target.checked ? '1' : ''; applyFilters(); }
function goPage(p) { if (p < 1 || p > totalPages.value) return; pushQuery({ page: p }); window.scrollTo({ top: 0, behavior: 'smooth' }); }
function resetFilters() { router.replace({ path: '/jobs' }); }
function openJob(id) { router.push('/job/' + id); }

async function toggleApplied(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/applied', 'POST', { applied: !job.applied });
    job.applied = res.applied;
    job.appliedAt = res.appliedAt;
    toast(res.applied ? '已标记为「我已投」' : '已取消投递标记');
    if (filters.applied) loadJobs();
  } catch (e) { toast('操作失败：' + e.message); }
}

async function toggleInvalid(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/invalid', 'POST', { invalid: !job.invalid });
    job.invalid = res.invalid;
    job.invalidAt = res.invalidAt;
    toast(res.invalid ? '已标记为「链接失效」' : '已取消失效标记');
    if (filters.link) loadJobs();
  } catch (e) { toast('操作失败：' + e.message); }
}

async function loadJobs() {
  loading.value = true; error.value = '';
  try {
    const data = await apiGet('/jobs', {
      q: filters.q, city: filters.city, company: filters.company,
      experience: filters.experience, education: filters.education,
      date: filters.date, vectorized: filters.vectorized, applied: filters.applied, link: filters.link, jobType: filters.jobType,
      sort: filters.sort, page: page.value, pageSize: 12,
    });
    jobs.value = data.items;
    total.value = data.total;
    totalPages.value = data.totalPages;
    page.value = data.page;
  } catch (e) {
    error.value = '加载职位列表失败：' + e.message;
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try { Object.assign(meta, await apiGet('/meta')); } catch { /* ignore */ }
}

watch(() => route.query, () => {
  if (route.path !== '/jobs') return;
  syncFromQuery();
  loadJobs();
});

onMounted(async () => {
  syncFromQuery();
  await Promise.all([loadMeta(), loadJobs()]);
});
</script>
