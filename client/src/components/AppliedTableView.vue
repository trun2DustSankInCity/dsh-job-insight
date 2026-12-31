<template>
  <div>
    <div class="panel" style="margin-bottom:16px">
      <div class="filter-bar auto-fit">
        <input class="input" v-model="filters.q" placeholder="搜索职位名称 / 公司 / 描述…" @keyup.enter="applyFilters" />
        <select class="select" v-model="filters.jobType" @change="applyFilters">
          <option value="">工作类型：全部</option>
          <option value="正式">正式</option>
          <option value="实习">实习</option>
        </select>
        <select class="select" v-model="filters.city" @change="applyFilters">
          <option value="">全部城市</option>
          <option v-for="c in meta.cities" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
        </select>
        <select class="select" v-model="filters.company" @change="applyFilters">
          <option value="">全部企业</option>
          <option v-for="c in meta.companies" :key="c.name" :value="c.name">{{ shorten(c.name, 22) }}（{{ c.count }}）</option>
        </select>
        <select class="select" v-model="filters.link" @change="applyFilters">
          <option value="">链接状态：全部</option>
          <option value="ok">有效</option>
          <option value="manual">待人工核验</option>
          <option value="unknown">未核验</option>
          <option value="bad">已失效（已隐藏）</option>
          <option value="all">全部（含失效）</option>
        </select>
        <div class="chips">
          <button class="btn primary" @click="applyFilters">查询</button>
          <button class="btn ghost" @click="resetFilters">重置</button>
        </div>
      </div>
      <div class="toolbar">
        <div class="chips">
          <span class="chip gray">共 {{ total }} 条</span>
          <span class="chip green">已投递</span>
        </div>
        <div class="chips">
          <select class="select" style="width:auto" v-model="filters.sort" @change="applyFilters">
            <option value="applied">投递时间最新</option>
            <option value="newest">最新收录</option>
            <option value="title">按职位名</option>
            <option value="company">按企业名</option>
          </select>
        </div>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="loadAll">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载已投递职位…</div>
    <template v-else>
      <div v-if="!jobs.length" class="empty">还没有符合条件的已投递职位。</div>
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
                <th class="col-applied">投递时间</th>
                <th class="col-status">投递状态</th>
                <th class="col-invalid">链接状态</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="j in jobs" :key="j.id" :class="{ 'row-applied': true, 'row-invalid': j.linkState === 'invalid' || j.linkState === 'dead' }">
                <td class="col-title">
                  <a class="table-title" @click="openView(j)">{{ j.title }}</a>
                  <div class="table-sub">{{ j.summary }}</div>
                </td>
                <td class="col-company">{{ j.company }}</td>
                <td class="col-type"><span class="chip" :class="j.jobType === '实习' ? 'chip-intern' : 'chip-fulltime'">{{ j.jobType === '实习' ? '实习' : '正式' }}</span></td>
                <td class="col-city">{{ j.city }}</td>
                <td class="col-exp">{{ j.experience }}</td>
                <td class="col-edu">{{ j.education }}</td>
                <td class="col-salary">{{ j.salary || '—' }}</td>
                <td class="col-notes"><div class="notes-cell">{{ j.notes || '—' }}</div></td>
                <td class="col-vec"><span class="chip" :class="j.vectorized ? 'green' : 'gray'">{{ j.vectorized ? '已就绪' : '未就绪' }}</span></td>
                <td class="col-applied">{{ fmtTime(j.appliedAt) }}</td>
                <td class="col-status">
                  <span class="chip" :class="appliedStatusChip(j.appliedStatus || 'pending')">{{ appliedStatusLabel(j.appliedStatus || 'pending') }}</span>
                  <div v-if="j.appliedNote" class="table-sub" :title="j.appliedNote">{{ j.appliedNote }}</div>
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
                    <button class="btn sm applied" @click="openStatus(j)">投递状态</button>
                    <button class="btn sm applied" @click="unmark(j)">取消投递</button>
                    <a v-if="safeUrl(j.url)" class="btn sm ghost" :href="safeUrl(j.url)" target="_blank" rel="noopener noreferrer">原始 ↗</a>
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
import { reactive, ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { apiGet, apiSend, safeUrl, fmtTime } from '../api';
import { appliedStatusLabel, appliedStatusChip } from '../appliedStatus';
import JobEditModal from './JobEditModal.vue';
import JobDetailModal from './JobDetailModal.vue';
import AppliedStatusModal from './AppliedStatusModal.vue';
import ConfirmModal from './ConfirmModal.vue';
import PaginationBar from './PaginationBar.vue';

const router = useRouter();
const meta = reactive({ cities: [], companies: [], experiences: [], educations: [] });
const filters = reactive({ q: '', city: '', company: '', jobType: '', link: '', sort: 'applied', pageSize: 10 });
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
function openJob(id) { router.push('/job/' + id); }

async function loadJobs() {
  loading.value = true; error.value = '';
  try {
    const data = await apiGet('/jobs', {
      q: filters.q, city: filters.city, company: filters.company, jobType: filters.jobType,
      link: filters.link, applied: '1', sort: filters.sort, page: page.value, pageSize: filters.pageSize,
    });
    jobs.value = data.items; total.value = data.total; totalPages.value = data.totalPages; page.value = data.page;
  } catch (e) { error.value = '加载已投递职位失败：' + e.message; }
  finally { loading.value = false; }
}
async function loadMeta() { try { Object.assign(meta, await apiGet('/meta')); } catch (e) { /* ignore */ } }
async function loadAll() { await Promise.all([loadMeta(), loadJobs()]); }

function applyFilters() { page.value = 1; loadJobs(); }
function resetFilters() { Object.assign(filters, { q: '', city: '', company: '', jobType: '', link: '', sort: 'applied', pageSize: 10 }); page.value = 1; loadJobs(); }
function goPage(p) { if (p < 1 || p > totalPages.value) return; page.value = p; loadJobs(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
function onSizeChange(n) { filters.pageSize = n; page.value = 1; loadJobs(); }

async function unmark(job) {
  try {
    await apiSend('/jobs/' + job.id + '/applied', 'POST', { applied: false });
    job.applied = false; job.appliedStatus = ''; job.appliedNote = '';
    toast('已取消投递标记');
    await loadJobs();
  } catch (e) { toast('操作失败：' + e.message); }
}
async function toggleInvalid(job) {
  try {
    const res = await apiSend('/jobs/' + job.id + '/invalid', 'POST', { invalid: !job.invalid });
    job.invalid = res.invalid; job.invalidAt = res.invalidAt;
    toast(res.invalid ? '已标记为「链接失效」' : '已取消失效标记');
    if (filters.link) loadJobs();
  } catch (e) { toast('操作失败：' + e.message); }
}
async function openView(job) {
  try { viewing.value = await apiGet('/jobs/' + job.id); }
  catch (e) { toast('读取职位详情失败：' + e.message); }
}
async function openEdit(job) {
  try {
    const full = job && job.description !== undefined ? job : await apiGet('/jobs/' + job.id);
    viewing.value = null;
    editing.value = full;
  } catch (e) { toast('读取职位详情失败：' + e.message); }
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
  editing.value = null; toast('保存成功');
  await Promise.all([loadJobs(), loadMeta()]);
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

onMounted(loadAll);
</script>
