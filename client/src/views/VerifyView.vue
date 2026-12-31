<template>
  <div>
    <div class="page-head">
      <div>
        <h1>人工核验</h1>
        <p>系统无法自动确认的链接会列在这里（例如打不开、超时、需要登录、验证页面、内容为空等），请打开链接后人工确认。</p>
      </div>
      <div class="chips">
        <router-link class="btn ghost" to="/table">职位表格</router-link>
        <router-link class="btn ghost" to="/jobs">职位卡片</router-link>
      </div>
    </div>

    <div class="kpi-grid" v-if="stats">
      <div class="kpi">
        <div class="kpi-label">待人工核验</div>
        <div class="kpi-value">{{ stats.linkCounts ? stats.linkCounts.manual : 0 }}</div>
        <div class="kpi-sub">系统无法确认，需要您查看</div>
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
      <div class="kpi">
        <div class="kpi-label">未核验</div>
        <div class="kpi-value">{{ stats.linkCounts ? stats.linkCounts.unknown : 0 }}</div>
        <div class="kpi-sub">还没有检查过的链接</div>
      </div>
    </div>

    <div class="panel" style="margin-bottom:16px">
      <div class="filter-bar" style="grid-template-columns: minmax(220px, 1.8fr) minmax(160px, 1fr) auto">
        <input class="input" v-model="filters.q" placeholder="搜索职位名称 / 公司 / 描述…" @keyup.enter="applyFilters" />
        <select class="select" v-model="filters.link" @change="applyFilters">
          <option value="manual">待人工核验</option>
          <option value="unknown">未核验</option>
          <option value="ok">有效（全部）</option>
          <option value="dead">机器核验失效</option>
          <option value="invalid">人工核验失效</option>
          <option value="bad">全部失效</option>
          <option value="all">全部状态（含已隐藏）</option>
        </select>
        <div class="chips">
          <button class="btn primary" @click="applyFilters">查询</button>
          <button class="btn ghost" @click="resetFilters">重置</button>
        </div>
      </div>
      <div class="toolbar">
        <div class="chips">
          <span class="chip gray">共 {{ total }} 条</span>
          <span v-if="stats" class="chip warn">待人工核验 {{ stats.linkCounts ? stats.linkCounts.manual : 0 }}</span>
        </div>
        <div class="chips">
          <select class="select" style="width:auto" v-model="filters.sort" @change="applyFilters">
            <option value="newest">最新收录</option>
            <option value="title">按职位名</option>
            <option value="company">按企业名</option>
          </select>
        </div>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="loadAll">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载核验列表…</div>
    <template v-else>
      <div v-if="!jobs.length" class="empty">
        {{ filters.link === 'manual' ? '太棒了，目前没有待人工核验的链接~' : '没有找到符合条件的职位。' }}
      </div>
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
                <th class="col-city">城市</th>
                <th class="col-link">原始链接</th>
                <th class="col-check">机器核验结果</th>
                <th class="col-checked">核验时间</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="j in jobs" :key="j.id" :class="{ 'row-applied': j.applied, 'row-invalid': j.linkState === 'invalid' || j.linkState === 'dead' }">
                <td class="col-title">
                  <a class="table-title" @click="openJob(j.id)">{{ j.title }}</a>
                  <div class="table-sub">{{ j.summary }}</div>
                  <div class="chips" style="margin-top:6px">
                    <span v-if="j.linkState === 'invalid'" class="chip danger">人工核验 · 失效</span>
                    <span v-else-if="j.linkState === 'dead'" class="chip danger">机器核验 · 失效</span>
                    <span v-else-if="j.linkState === 'manual'" class="chip warn">待人工核验</span>
                    <span v-else-if="j.linkState === 'ok'" class="chip green">{{ j.linkManual === 'valid' ? '人工核验 · 有效' : '机器核验 · 有效' }}</span>
                    <span v-else class="chip gray">未核验</span>
                    <span v-if="j.applied" class="chip green">✓ 已投</span>
                  </div>
                </td>
                <td class="col-company">{{ j.company }}</td>
                <td class="col-city">{{ j.city }}</td>
                <td class="col-link">
                  <a v-if="safeUrl(j.url)" :href="safeUrl(j.url)" target="_blank" rel="noopener noreferrer" class="link-cell">{{ shortUrl(j.url) }}</a>
                  <span v-else class="muted">无链接</span>
                </td>
                <td class="col-check">
                  <div class="check-reason">
                    <span class="chip gray" v-if="j.linkHttp">状态码 {{ j.linkHttp }}</span>
                    <span>{{ j.linkReason || '尚未检查' }}</span>
                  </div>
                </td>
                <td class="col-checked">{{ j.linkCheckedAt ? fmtTime(j.linkCheckedAt) : '—' }}</td>
                <td class="col-actions">
                  <div class="row-actions">
                    <a v-if="safeUrl(j.url)" class="btn sm ghost" :href="safeUrl(j.url)" target="_blank" rel="noopener noreferrer">打开链接 ↗</a>
                    <button class="btn sm" :class="j.linkState === 'ok' ? 'applied' : ''" @click="verify(j, 'valid')" :disabled="busyId === j.id">确认有效</button>
                    <button class="btn sm" :class="j.linkState === 'invalid' || j.linkState === 'dead' ? 'invalid' : ''" @click="verify(j, 'dead')" :disabled="busyId === j.id">确认失效</button>
                    <button class="btn sm ghost" @click="openJob(j.id)">详情</button>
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
import { apiGet, apiSend, safeUrl, fmtTime } from '../api';
import ConfirmModal from '../components/ConfirmModal.vue';
import PaginationBar from '../components/PaginationBar.vue';

const route = useRoute();
const router = useRouter();
const filters = reactive({ q: '', link: 'manual', sort: 'newest', pageSize: 10 });
const jobs = ref([]);
const total = ref(0);
const totalPages = ref(1);
const page = ref(1);
const loading = ref(true);
const error = ref('');
const stats = ref(null);
const busyId = ref('');
const deleting = ref(null);
const deleteBusy = ref(false);
const toastMsg = ref('');
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }

function shortUrl(u) {
  try {
    const x = new URL(u);
    const s = x.host + x.pathname + (x.search ? x.search.slice(0, 24) + (x.search.length > 24 ? '…' : '') : '');
    return s.length > 46 ? s.slice(0, 46) + '…' : s;
  } catch { return (u || '').slice(0, 46); }
}
function syncFromQuery() {
  const q = route.query;
  filters.q = q.q || '';
  filters.link = q.link !== undefined ? q.link : 'manual';
  filters.sort = q.sort || 'newest';
  filters.pageSize = [10, 20, 50, 100].includes(Number(q.pageSize)) ? Number(q.pageSize) : 10;
  page.value = Math.max(1, parseInt(q.page, 10) || 1);
}
function queryFromFilters(extra = {}) {
  const out = {};
  if (filters.q) out.q = filters.q;
  if (filters.link !== 'manual') out.link = filters.link;
  if (filters.sort && filters.sort !== 'newest') out.sort = filters.sort;
  if (filters.pageSize !== 10) out.pageSize = String(filters.pageSize);
  const p = extra.page || 1;
  if (p > 1) out.page = String(p);
  return out;
}
function pushQuery(extra) { router.replace({ path: '/verify', query: queryFromFilters(extra) }); }
function applyFilters() { pushQuery({ page: 1 }); }
function resetFilters() { router.replace({ path: '/verify' }); }
function goPage(p) { if (p < 1 || p > totalPages.value) return; pushQuery({ page: p }); window.scrollTo({ top: 0, behavior: 'smooth' }); }
function onSizeChange(n) { filters.pageSize = n; applyFilters(); }
function openJob(id) { router.push('/job/' + id); }

function openDelete(job) { deleting.value = job; }
async function confirmDelete() {
  if (!deleting.value || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await apiSend('/jobs/' + deleting.value.id, 'DELETE');
    toast('已删除');
    deleting.value = null;
    await loadAll();
  } catch (e) { toast('删除失败：' + e.message); }
  finally { deleteBusy.value = false; }
}

async function loadJobs() {
  loading.value = true; error.value = '';
  try {
    const data = await apiGet('/jobs', { q: filters.q, link: filters.link, sort: filters.sort, page: page.value, pageSize: filters.pageSize });
    jobs.value = data.items; total.value = data.total; totalPages.value = data.totalPages; page.value = data.page;
  } catch (e) { error.value = '加载核验列表失败：' + e.message; }
  finally { loading.value = false; }
}
async function loadStats() {
  try { stats.value = await apiGet('/stats'); } catch { /* ignore */ }
}
async function loadAll() { await Promise.all([loadJobs(), loadStats()]); }

async function verify(job, verdict) {
  busyId.value = job.id;
  try {
    await apiSend('/jobs/' + job.id + '/link-verify', 'POST', { verdict });
    toast(verdict === 'valid' ? '已确认链接有效' : '已确认链接失效');
    await loadAll();
  } catch (e) { toast('操作失败：' + e.message); }
  finally { busyId.value = ''; }
}

watch(() => route.query, () => {
  if (route.path !== '/verify') return;
  syncFromQuery();
  loadAll();
});
onMounted(async () => { syncFromQuery(); await loadAll(); });
</script>

<style scoped>
.link-cell { color: #93c5fd; word-break: break-all; font-size: 12px; line-height: 1.5; }
.link-cell:hover { text-decoration: underline; }
.check-reason { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: #c7d6ef; line-height: 1.5; min-width: 120px; }
.check-reason .chip { align-self: flex-start; }
.muted { color: #8ea3c4; font-size: 12px; }
.data-table th.col-link, .data-table td.col-link { min-width: 210px; max-width: 280px; }
.data-table th.col-check, .data-table td.col-check { min-width: 200px; max-width: 280px; }
.data-table th.col-checked, .data-table td.col-checked { min-width: 150px; white-space: nowrap; font-size: 12px; color: #b6c8e4; }
</style>
