<template>
  <div>
    <div class="back-link" @click="$router.back()">← 返回</div>

    <div v-if="error" class="error-box">{{ error }} <button class="btn ghost" style="margin-left:10px" @click="load">重试</button></div>
    <div v-else-if="loading" class="loading">正在加载职位详情…</div>

    <template v-else-if="job">
      <div class="panel">
        <div class="detail-top">
          <div>
            <h1 class="detail-title">{{ job.title }}</h1>
            <div class="chips">
              <span class="chip">{{ job.company }}</span>
              <span class="chip" :class="job.jobType === '实习' ? 'chip-intern' : 'chip-fulltime'">{{ job.jobType === '实习' ? '实习' : '正式' }}</span>
              <span class="chip" :class="isMissing(job.city) ? 'chip-missing' : 'chip-city'">{{ isMissing(job.city) ? '城市未标注' : '城市 ' + job.city }}</span>
              <span class="chip" :class="isMissing(job.experience) ? 'chip-missing' : 'chip-exp'">{{ isMissing(job.experience) ? '经验未标注' : '经验 ' + job.experience }}</span>
              <span class="chip" :class="isMissing(job.education) ? 'chip-missing' : 'chip-edu'">{{ isMissing(job.education) ? '学历未标注' : '学历 ' + job.education }}</span>
              <span class="chip" :class="isMissing(job.salary) ? 'chip-missing' : 'chip-salary'">{{ isMissing(job.salary) ? '薪资未标注' : '薪资 ' + job.salary }}</span>
              <span class="chip" :class="job.vectorized ? 'green' : 'gray'" :title="job.vectorized ? '已向量化：可用于智能搜索' : '尚未建立智能搜索索引'">{{ job.vectorized ? '可智能搜索' : '未建搜索索引' }}</span>
              <span v-if="job.applied" class="chip green">✓ 已投</span>
              <span v-if="job.linkState === 'invalid' || job.linkState === 'dead'" class="chip danger">{{ job.linkState === 'invalid' ? '已失效' : '链接失效' }}</span>
              <span v-else-if="job.linkState === 'manual'" class="chip warn">需人工核验</span>
            </div>
          </div>
          <div class="chips">
            <a v-if="safeUrl(job.url)" class="btn primary" :href="safeUrl(job.url)" target="_blank" rel="noopener noreferrer">前往原始招聘页面 ↗</a>
            <button class="btn" :class="job.applied ? 'applied' : ''" @click="toggleApplied">{{ job.applied ? '✓ 已投（点击取消）' : '我已投' }}</button>
            <button class="btn" :class="job.invalid ? 'invalid' : ''" @click="toggleInvalid">{{ job.invalid ? '已失效（点击取消）' : '标记失效' }}</button>
            <button v-if="job.linkState === 'manual'" class="btn" @click="verifyLinkValid">确认链接有效</button>
            <button class="btn primary" @click="openAnalysis">职位分析</button>
            <button class="btn" @click="showEdit = true">编辑 / 补全</button>
            <button class="btn danger-solid" @click="showDelete = true">删除</button>
            <button class="btn ghost" @click="$router.push('/jobs')">浏览更多</button>
          </div>
        </div>

        <div class="meta-grid">
          <div class="meta-item"><div class="k">工作地点</div><div class="v">{{ job.location || job.city }}</div></div>
          <div class="meta-item"><div class="k">经验要求</div><div class="v">{{ job.experience }}</div></div>
          <div class="meta-item"><div class="k">学历要求</div><div class="v">{{ job.education }}</div></div>
          <div class="meta-item"><div class="k">薪资信息</div><div class="v">{{ job.salary || '未标注' }}</div></div>
          <div class="meta-item"><div class="k">工作类型</div><div class="v">{{ job.jobType || '正式' }}</div></div>
          <div class="meta-item"><div class="k">备注</div><div class="v">{{ job.notes || '暂无备注' }}</div></div>
          <div class="meta-item"><div class="k">数据来源</div><div class="v">{{ job.source }}</div></div>
          <div class="meta-item"><div class="k">采集时间</div><div class="v">{{ fmtTime(job.crawlDate) }}</div></div>
          <div class="meta-item"><div class="k">所属城市（标准名）</div><div class="v">{{ job.city }}</div></div>
          <div class="meta-item"><div class="k">职位编号</div><div class="v" style="font-size:12px;word-break:break-all">{{ job.id }}</div></div>
          <div class="meta-item"><div class="k">投递状态</div><div class="v">{{ job.applied ? '已标记「我已投」 · ' + fmtTime(job.appliedAt) : '未投递' }}</div></div>
          <div class="meta-item"><div class="k">链接状态</div><div class="v">{{ linkStateText(job) }}</div></div>
        </div>

        <div v-if="showAnalysis" class="analysis-panel">
          <div class="analysis-head">
            <h3>职位分析</h3>
            <span v-if="analysisPhase === 'done' && analysis" class="analysis-engine">引擎：{{ analysis.provider === 'local' ? '本地模型 ' + analysis.model : 'DeepSeek ' + analysis.model }} · {{ analysis.elapsedMs }}ms</span>
          </div>
          <Transition name="phase-fade" mode="out-in">
            <div v-if="analysisPhase === 'loading'" key="loading-classic" class="classic-loader">
              <div class="classic-ring"></div>
              <div class="classic-text">
                <div>正在分析职位信息…</div>
                <div class="sub">优先本地模型 qwen3:8b，必要时自动切换 DeepSeek，请稍候</div>
              </div>
            </div>
            <div v-else-if="analysisError" key="error" class="error-box">{{ analysisError }} <button class="btn ghost sm" style="margin-left:8px" @click="runAnalysis(true)">重试</button></div>
            <div v-else-if="analysisPhase === 'done' && analysis" key="result" class="analysis-result">
              <p class="analysis-summary">{{ analysis.result.summary }}</p>
              <div class="analysis-grid">
                <div>
                  <h4>职责要点</h4>
                  <ul v-if="analysis.result.responsibilities && analysis.result.responsibilities.length">
                    <li v-for="(x, i) in analysis.result.responsibilities" :key="'r' + i">{{ x }}</li>
                  </ul>
                  <div v-else class="muted-inline">未说明</div>
                </div>
                <div>
                  <h4>任职要求</h4>
                  <ul v-if="analysis.result.requirements && analysis.result.requirements.length">
                    <li v-for="(x, i) in analysis.result.requirements" :key="'q' + i">{{ x }}</li>
                  </ul>
                  <div v-else class="muted-inline">未说明</div>
                </div>
              </div>
              <div v-if="analysis.result.keywords && analysis.result.keywords.length" class="chips analysis-keywords">
                <span v-for="(k, i) in analysis.result.keywords" :key="'k' + i" class="chip chip-city">{{ k }}</span>
              </div>
              <div class="analysis-text"><strong>综合分析：</strong>{{ analysis.result.analysis }}</div>
              <div class="analysis-foot">
                <span class="analysis-disclaimer">以上内容由 AI 基于职位描述生成，仅供参考，请以原始招聘信息为准。</span>
                <button class="btn ghost sm" @click="runAnalysis(true)">重新生成</button>
              </div>
            </div>
          </Transition>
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

      <template v-if="job.related && job.related.length">
        <h3 class="section-title">相关职位</h3>
        <div class="related-list">
          <div v-for="r in job.related" :key="r.id" class="related-item" @click="openRelated(r.id)">
            <strong>{{ r.title }}</strong>
            <span>{{ r.company }} · {{ r.city }} · {{ r.experienceBucket }}</span>
          </div>
        </div>
      </template>
    </template>
    <JobEditModal v-if="showEdit && job" :job="job" @close="showEdit = false" @saved="onSaved" />
    <ConfirmModal
      v-if="showDelete && job"
      title="确认删除"
      :message="'确定要彻底删除「' + job.title + '」吗？删除后会从职位库和搜索索引中移除，无法恢复。如果只是不想看到它，请用「标记失效」隐藏（之后仍可恢复）。'"
      confirm-text="确认删除"
      :busy="deleteBusy"
      @cancel="showDelete = false"
      @confirm="confirmDelete"
    />
    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { apiGet, apiSend, safeUrl, fmtTime } from '../api';
import JobEditModal from '../components/JobEditModal.vue';
import ConfirmModal from '../components/ConfirmModal.vue';

const route = useRoute();
const router = useRouter();
const job = ref(null);
const loading = ref(true);
const error = ref('');
const toastMsg = ref('');
const showEdit = ref(false);
const showDelete = ref(false);
const deleteBusy = ref(false);
const showAnalysis = ref(false);
const analysisPhase = ref('idle'); // idle | loading | done
const analysisError = ref('');
const analysis = ref(null);
let analysisRunId = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function isMissing(v) { return !v || v === '未标注'; }
function linkStateText(j) {
  if (!j) return '';
  if (j.linkState === 'invalid') return '人工核验：已标记失效' + (j.invalidAt ? ' · ' + fmtTime(j.invalidAt) : '');
  if (j.linkState === 'dead') return '机器核验：已失效（' + [j.linkHttp ? '状态码 ' + j.linkHttp : '', j.linkReason || ''].filter(Boolean).join(' · ') + '）';
  if (j.linkState === 'manual') return '待人工核验（' + (j.linkReason || '系统无法自动确认') + (j.linkCheckedAt ? ' · ' + fmtTime(j.linkCheckedAt) : '') + '）';
  if (j.linkState === 'ok') return j.linkManual === 'valid' ? '人工核验：有效' : '机器核验：有效（' + (j.linkHttp ? '状态码 ' + j.linkHttp : (j.linkReason || '可正常访问')) + '）';
  return '未核验';
}
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2400); }

async function toggleApplied() {
  if (!job.value) return;
  try {
    const res = await apiSend('/jobs/' + job.value.id + '/applied', 'POST', { applied: !job.value.applied });
    job.value.applied = res.applied;
    job.value.appliedAt = res.appliedAt;
    toast(res.applied ? '已标记为「我已投」' : '已取消投递标记');
  } catch (e) { toast('操作失败：' + e.message); }
}

async function toggleInvalid() {
  if (!job.value) return;
  try {
    const res = await apiSend('/jobs/' + job.value.id + '/invalid', 'POST', { invalid: !job.value.invalid });
    job.value.invalid = res.invalid;
    job.value.invalidAt = res.invalidAt;
    if (res.invalid) job.value.linkState = 'invalid';
    else if (job.value.linkManual === 'valid') job.value.linkState = 'ok';
    else if (job.value.linkStatus === 'dead') job.value.linkState = 'dead';
    else if (job.value.linkStatus === 'manual') job.value.linkState = 'manual';
    else if (job.value.linkStatus === 'ok') job.value.linkState = 'ok';
    else job.value.linkState = 'unknown';
    toast(res.invalid ? '已标记为「链接失效」' : '已取消失效标记');
  } catch (e) { toast('操作失败：' + e.message); }
}

async function verifyLinkValid() {
  if (!job.value) return;
  try {
    await apiSend('/jobs/' + job.value.id + '/link-verify', 'POST', { verdict: 'valid' });
    job.value.linkManual = 'valid';
    job.value.invalid = false;
    job.value.linkState = 'ok';
    toast('已确认链接有效');
  } catch (e) { toast('操作失败：' + e.message); }
}

function onSaved(updated) {
  if (updated && job.value) Object.assign(job.value, updated);
  toast('保存成功');
}

async function confirmDelete() {
  if (!job.value || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await apiSend('/jobs/' + job.value.id, 'DELETE');
    showDelete.value = false;
    router.push('/jobs');
  } catch (e) { toast('删除失败：' + e.message); }
  finally { deleteBusy.value = false; }
}

async function openAnalysis() {
  showAnalysis.value = true;
  if (analysisPhase.value === 'idle') await runAnalysis(false);
}

async function runAnalysis(force = false) {
  if (!job.value || analysisPhase.value === 'loading') return;
  const runId = ++analysisRunId;
  analysisError.value = '';
  analysisPhase.value = 'loading';
  const started = Date.now();
  const MIN_LOADING = 1500;
  try {
    const res = await apiSend('/jobs/' + job.value.id + '/analyze', 'POST', { force });
    const remain = MIN_LOADING - (Date.now() - started);
    if (remain > 0) await sleep(remain);
    if (runId !== analysisRunId) return;
    analysis.value = res;
    analysisPhase.value = 'done';
  } catch (e) {
    if (runId !== analysisRunId) return;
    analysisError.value = '分析失败：' + e.message;
    analysisPhase.value = 'done';
  }
}

async function load() {
  const id = route.params.id;
  loading.value = true; error.value = ''; job.value = null;
  showAnalysis.value = false; analysis.value = null; analysisError.value = ''; analysisPhase.value = 'idle'; analysisRunId++;
  try { job.value = await apiGet('/jobs/' + encodeURIComponent(id)); }
  catch (e) { error.value = '加载职位详情失败：' + e.message; }
  finally { loading.value = false; }
}

function openRelated(id) { router.push('/job/' + id); }
watch(() => route.params.id, (v) => { if (v) load(); });
onMounted(load);
</script>
