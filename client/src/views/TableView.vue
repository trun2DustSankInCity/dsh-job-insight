<template>
  <div>
    <div class="page-head">
      <div>
        <h1>职位表格</h1>
        <p>以表格形式浏览全部职业，支持在线编辑职位信息与标记投递状态。</p>
      </div>
      <div class="chips">
        <router-link class="btn ghost" to="/applied">我的投递汇总</router-link>
        <router-link class="btn ghost" to="/jobs">职位卡片</router-link>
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
          <button class="btn primary" @click="applyFilters">查询</button>
          <button class="btn ghost" @click="resetFilters">重置</button>
        </div>
      </div>
      <div class="toolbar">
        <div class="chips">
          <span class="chip gray">共 {{ total }} 条</span>
          <span v-if="filters.missing" class="chip warn">仅显示有缺失字段的职位</span>
          <span v-if="filters.applied" class="chip">投递状态：{{ filters.applied === '1' ? '仅已投' : '仅未投' }}</span>
        </div>
        <div class="chips">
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
          <select class="select" style="width:auto" v-model="filters.missing" @change="applyFilters">
            <option value="">信息完整度：全部</option>
            <option value="1">仅有缺失字段</option>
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
          <select class="select" style="width:auto" v-model.number="filters.pageSize" @change="applyFilters">
            <option :value="10">每页 10 条</option>
            <option :value="20">每页 20 条</option>
            <option :value="50">每页 50 条</option>
            <option :value="100">每页 100 条</option>
          </select>
        </div>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="loadJobs">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载表格数据…</div>
    <template v-else>
      <div v-if="!jobs.length" class="empty">没有找到匹配的职位，试试调整筛选条件吧。</div>
      <div v-else class="panel table-panel">
        <div class="table-scroll-hint">
          <span>← 左右滑动查看全部列 →</span>
          <span>操作栏固定在右侧 · 共 {{ total }} 条</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="col-title">职位</th>
                <th class="col-company">公司</th>
                <th class="col-type">类型</th>
                <th class="col-city">城市</th>
                <th class="col-exp">经验</th>
                <th class="col-edu">学历</th>
                <th class="col-salary">薪资</th>
                <th class="col-notes">备注</th>
                <th class="col-vec">智能搜索</th>
                <th class="col-applied">投递</th>
                <th class="col-invalid">链接状态</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="j in jobs" :key="j.id" :class="{ 'row-applied': j.applied, 'row-invalid': j.invalid }">
                <td class="col-title">
                  <a class="table-title" @click="openView(j)">{{ j.title }}</a>
                  <div class="table-sub">{{ j.summary }}</div>
                  <div v-if="j.missing && j.missing.length" class="chips" style="margin-top:6px">
                    <span v-for="m in j.missing" :key="m" class="chip warn">缺{{ MISSING_LABEL[m] || m }}</span>
                  </div>
                </td>
                <td class="col-company">{{ j.company }}</td>
                <td class="col-type"><span class="chip" :class="j.jobType === '实习' ? 'chip-intern' : 'chip-fulltime'">{{ j.jobType === '实习' ? '实习' : '正式' }}</span></td>
                <td class="col-city">{{ j.city }}</td>
                <td class="col-exp">{{ j.experience }}</td>
                <td class="col-edu">{{ j.education }}</td>
                <td class="col-salary">{{ j.salary || '—' }}</td>
                <td class="col-notes"><div class="notes-cell">{{ j.notes || '—' }}</div></td>
                <td class="col-vec"><span class="chip" :class="j.vectorized ? 'green' : 'gray'" :title="j.vectorized ? '已向量化：可用于智能搜索' : '尚未建立智能搜索索引'">{{ j.vectorized ? '已就绪' : '未就绪' }}</span></td>
                <td class="col-applied">
                  <template v-if="j.applied">
                    <span class="chip green">✓ 已投</span>
                    <div style="margin-top:6px"><span class="chip" :class="appliedStatusChip(j.appliedStatus || 'pending')">{{ appliedStatusLabel(j.appliedStatus || 'pending') }}</span></div>
                  </template>
                  <span v-else class="chip gray">未投</span>
                </td>
                <td class="col-invalid">
                  <span v-if="j.linkState === 'invalid'" class="chip danger">人工核验 · 失效</span>
                  <span v-else-if="j.linkState === 'dead'" class="chip danger">机器核验 · 失效</span>
                  <span v-else-if="j.linkState === 'manual'" class="chip warn">待人工核验</span>
                  <span v-else-if="j.linkState === 'ok'" class="chip green">{{ j.linkManual === 'valid' ? '人工核验 · 有效' : '机器核验 · 有效' }}</span>
                  <span v-else class="chip gray">未核验</span>
                </td>
                <td class="col-actions">
                  <div class="row-actions">
                    <button class="btn sm" @click="openView(j)">查看</button>
                    <button class="btn sm" @click="openEdit(j)">{{ j.missing && j.missing.length ? '补全' : '修改' }}</button>
                    <button class="btn sm" :class="j.applied ? 'applied' : ''" @click="toggleApplied(j)">{{ j.applied ? '取消投' : '我已投' }}</button>
                    <button v-if="j.applied" class="btn sm" @click="openStatus(j)">投递状态</button>
                    <button class="btn sm" :class="j.invalid ? 'invalid' : ''" @click="toggleInvalid(j)">{{ j.invalid ? '取消失效' : '标记失效' }}</button>
                    <a v-if="safeUrl(j.url)" class="btn sm ghost" :href="safeUrl(j.url)" target="_blank" rel="noopener noreferrer">原始 ↗</a>
                    <button class="btn sm danger-solid" @click="openDelete(j)">删除</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <PaginationBar :page="page" :total-pages="totalPages" :total="total" :page-size="filters.pageSize" @change="goPage" @size-change="onSizeChange" />
      </div>
    </template>

    <JobDetailModal v-if="viewing" :job="viewing" @close="viewing = null" />
    <JobEditModal v-if="editing" :job="editing" @close="closeEdit" @saved="onEditSaved" />
    <AppliedStatusModal v-if="statusEditing" :job="statusEditing" @close="statusEditing = null" @saved="onStatusSaved" />
    <ConfirmModal
      v-if="deleting"
      title="确认删除"
      :message="'确定要彻底删除「' + (deleting.title || '') + '」吗？删除后会从职位库和搜索索引中移除，无法恢复。如果只是不想看到它，请用「标记失效」隐藏（之后仍可恢复）。'"
      confirm-text="确认删除"
      :busy="deleteBusy"
      @cancel="deleting = null"
      @confirm="confirmDelete"
    />

    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { apiGet, apiSend, safeUrl } from '../api';
import { appliedStatusLabel, appliedStatusChip } from '../appliedStatus';
import JobEditModal from '../components/JobEditModal.vue';
import JobDetailModal from '../components/JobDetailModal.vue';
import AppliedStatusModal from '../components/AppliedStatusModal.vue';
import ConfirmModal from '../components/ConfirmModal.vue';
import PaginationBar from '../components/PaginationBar.vue';

const route = useRoute();
const router = useRouter();

const MISSING_LABEL = { company: '公司', salary: '薪资', experience: '经验', education: '学历', description: '描述', city: '城市' };
const filters = reactive({ q: '', city: '', company: '', experience: '', education: '', applied: '', missing: '', link: '', jobType: '', sort: 'newest', pageSize: 10 });
const meta = reactive({ cities: [], companies: [], experiences: [], educations: [] });
const jobs = ref([]);
const total = ref(0);
const totalPages = ref(1);
const page = ref(1);
const loading = ref(true);
const error = ref('');
const toastMsg = ref('');
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }

const editing = ref(null);
const viewing = ref(null);
const statusEditing = ref(null);
const deleting = ref(null);
const deleteBusy = ref(false);

function shorten(s, n) { return s.length > n ? s.slice(0, n) + '…' : s; }

function syncFromQuery() {
  const q = route.query;
  filters.q = q.q || '';
  filters.city = q.city || '';
  filters.company = q.company || '';
  filters.experience = q.experience || '';
  filters.education = q.education || '';
  filters.applied = q.applied || '';
  filters.missing = q.missing || '';
  filters.link = q.link || '';
  filters.jobType = q.jobType || '';
  filters.sort = q.sort || 'newest';
  filters.pageSize = [10, 20, 50, 100].includes(Number(q.pageSize)) ? Number(q.pageSize) : 10;
  page.value = Math.max(1, parseInt(q.page, 10) || 1);
}

function queryFromFilters(extra = {}) {
  const out = {};
  for (const k of ['q', 'city', 'company', 'experience', 'education', 'applied', 'missing', 'link', 'jobType']) {
    if (filters[k]) out[k] = filters[k];
  }
  if (filters.sort && filters.sort !== 'newest') out.sort = filters.sort;
  if (filters.pageSize !== 10) out.pageSize = String(filters.pageSize);
  const p = extra.page || 1;
  if (p > 1) out.page = String(p);
  return out;
}

function pushQuery(extra) { router.replace({ path: '/table', query: queryFromFilters(extra) }); }
function applyFilters() { pushQuery({ page: 1 }); }
function resetFilters() { router.replace({ path: '/table' }); }
function goPage(p) { if (p < 1 || p > totalPages.value) return; pushQuery({ page: p }); window.scrollTo({ top: 0, behavior: 'smooth' }); }
function onSizeChange(n) { filters.pageSize = n; applyFilters(); }
function openJob(id) { router.push('/job/' + id); }

async function loadJobs() {
  loading.value = true; error.value = '';
  try {
    const data = await apiGet('/jobs', {
      q: filters.q, city: filters.city, company: filters.company,
      experience: filters.experience, education: filters.education,
      applied: filters.applied, missing: filters.missing, link: filters.link, jobType: filters.jobType, sort: filters.sort,
      page: page.value, pageSize: filters.pageSize,
    });
    jobs.value = data.items;
    total.value = data.total;
    totalPages.value = data.totalPages;
    page.value = data.page;
  } catch (e) {
    error.value = '加载表格数据失败：' + e.message;
  } finally {
    loading.value = false;
  }
}

async function loadMeta() {
  try { Object.assign(meta, await apiGet('/meta')); } catch { /* ignore */ }
}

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

function openDelete(job) { deleting.value = job; }
async function confirmDelete() {
  if (!deleting.value || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await apiSend('/jobs/' + deleting.value.id, 'DELETE');
    toast('已删除');
    deleting.value = null;
    await Promise.all([loadJobs(), loadMeta()]);
  } catch (e) { toast('删除失败：' + e.message); }
  finally { deleteBusy.value = false; }
}

async function openView(job) {
  try {
    viewing.value = await apiGet('/jobs/' + job.id);
  } catch (e) {
    toast('读取职位详情失败：' + e.message);
  }
}
async function openEdit(job) {
  try {
    const full = job && job.description !== undefined ? job : await apiGet('/jobs/' + job.id);
    viewing.value = null;
    editing.value = full;
  } catch (e) {
    toast('读取职位详情失败：' + e.message);
  }
}
function openEditFromView(job) { viewing.value = null; editing.value = job; }
function openStatus(job) { statusEditing.value = job; }
function onStatusSaved(res) {
  if (statusEditing.value) {
    statusEditing.value.appliedStatus = res.appliedStatus;
    statusEditing.value.appliedStatusAt = res.appliedStatusAt;
    statusEditing.value.appliedNote = res.appliedNote;
  }
  toast('投递状态已更新');
}
function closeEdit() { editing.value = null; }
async function onEditSaved() {
  editing.value = null;
  toast('保存成功');
  await Promise.all([loadJobs(), loadMeta()]);
}

watch(() => route.query, () => {
  if (route.path !== '/table') return;
  syncFromQuery();
  loadJobs();
});

onMounted(async () => {
  syncFromQuery();
  await Promise.all([loadMeta(), loadJobs()]);
});
</script>
