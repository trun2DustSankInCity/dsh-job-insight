<template>
  <div class="setup-page">
    <div class="page-head">
      <div>
        <h1>初始化向导</h1>
        <p>首次使用前完成环境检查：MongoDB 数据库一键安装、Python 依赖告知、本机硬件与本地模型可选推荐。完成检查与采集范围确认后，点击「确认完成初始化」；未确认时每次默认进入本向导，确认后默认进入数据总览。</p>
      </div>
      <div class="chips">
        <el-button @click="loadAll" :loading="loading">重新检测</el-button>
        <span v-if="setupConfirmed" class="chip green">已完成初始化</span>
        <el-button v-if="setupConfirmed" @click="goHome">进入数据总览</el-button>
        <el-button v-else type="primary" :loading="confirming" :disabled="confirming" @click="confirmSetup">确认完成初始化</el-button>
      </div>
    </div>

    <div v-if="error" class="error-box" style="margin-bottom: 16px">{{ error }}</div>

    <!-- MongoDB -->
    <div class="panel setup-card">
      <div class="setup-card-head">
        <div class="setup-title"><span class="setup-step">1</span><h2>MongoDB 数据库</h2></div>
        <span class="chip" :class="mongo.ready ? 'green' : 'warn'">{{ mongo.ready ? '已连接' : '未检测到运行中的 MongoDB' }}</span>
      </div>
      <div class="setup-info-grid">
        <div><span class="k">连接地址</span><span class="v">{{ mongo.uri || 'mongodb://127.0.0.1:27017/job_data' }}</span></div>
        <div><span class="k">检测到的程序</span><span class="v">{{ mongo.exe || '未找到' }}</span></div>
        <div><span class="k">版本</span><span class="v">{{ mongo.version || (mongo.download && mongo.download.version) || '8.0' }}</span></div>
        <div><span class="k">说明</span><span class="v">不提供离线安装包，一键从 MongoDB 官方源下载安装</span></div>
      </div>

      <template v-if="!mongo.ready">
        <div class="setup-install-row">
          <el-input v-model="installDir" placeholder="选择安装目录，例如 D:\MongoDB" />
          <el-button type="primary" :loading="installingJob" :disabled="!!activeJob && activeJob.status === 'running'" @click="installMongo">一键下载并安装 MongoDB</el-button>
        </div>
        <div class="setup-hint">将从官方地址下载 MongoDB Community {{ (mongo.download && mongo.download.version) || '8.0' }} Windows x64 安装包（约 {{ (mongo.download && mongo.download.sizeMB) || 773 }}MB），校验 SHA256 后解压到你选择的目录并启动，仅监听 127.0.0.1:27017。</div>
        <div v-if="activeJob" class="setup-job">
          <el-progress :percentage="activeJob.progress && activeJob.progress.percent || 0" :status="activeJob.status === 'error' ? 'exception' : (activeJob.status === 'done' ? 'success' : undefined)" :stroke-width="12" />
          <div class="setup-job-msg">{{ activeJob.message || activeJob.phase }}</div>
          <pre v-if="activeJob.logs && activeJob.logs.length" class="setup-log">{{ activeJob.logs.join('\n') }}</pre>
        </div>
      </template>
      <div v-else class="setup-ready-row">
        <span>MongoDB 已就绪，可以继续进入门户；也可以点击测试连接确认。</span>
        <el-button size="small" :loading="testing" @click="testMongo">测试连接</el-button>
      </div>
    </div>

    <!-- Python -->
    <div class="panel setup-card">
      <div class="setup-card-head">
        <div class="setup-title"><span class="setup-step">2</span><h2>Python 运行环境（必须告知）</h2></div>
        <span class="chip" :class="python.found && python.ok ? 'green' : 'warn'">{{ python.found && python.ok ? '可用' : (python.found ? '缺少依赖' : '未安装') }}</span>
      </div>
      <div class="setup-hint" style="margin-top: 0">
        本插件使用 Python 完成：简历文件（PDF / DOCX）解析、企业官网与香港劳工处职位采集、向量化等能力；Python 依赖会被安装/使用，请在继续前确认。
      </div>
      <div class="setup-info-grid">
        <div><span class="k">Python</span><span class="v">{{ python.found ? python.version + '（' + python.command + '）' : '未检测到' }}</span></div>
        <div><span class="k">已检查依赖</span><span class="v">pypdf（PDF）、pdfminer.six（PDF 坐标）、python-docx（Word）、requests、playwright、openai、pymongo、bs4、chromadb、sentence-transformers</span></div>
        <div><span class="k">缺失依赖</span><span class="v">{{ python.missing && python.missing.length ? python.missing.join('、') : '无' }}</span></div>
      </div>
      <div v-if="!python.found" class="error-box">请安装 Python 3.11 或更高版本，并在安装时勾选 “Add python.exe to PATH”；安装后点击「重新检测」。</div>
      <div v-else-if="python.missing && python.missing.length" class="setup-hint">可打开命令行执行：pip install {{ python.missing.map(mapPkg).join(' ') }}</div>
    </div>

    <!-- Hardware & local model -->
    <div class="panel setup-card">
      <div class="setup-card-head">
        <div class="setup-title"><span class="setup-step">3</span><h2>本机硬件与本地模型（可选）</h2></div>
        <span class="chip" :class="hardwareTierChip">{{ hardware.recommendation ? hardware.recommendation.tier : '-' }}</span>
      </div>
      <div class="setup-hint" style="margin-top: 0">本地模型为可选项；推荐由本地规则根据硬件计算，不调用大模型。不安装本地模型时也可直接使用 DeepSeek API。</div>
      <div class="setup-info-grid" v-if="hardware.cpu">
        <div><span class="k">CPU</span><span class="v">{{ hardware.cpu.model }}（{{ hardware.cpu.cores }} 核）</span></div>
        <div><span class="k">内存</span><span class="v">{{ hardware.memory.totalGB }} GB（可用 {{ hardware.memory.freeGB }} GB）</span></div>
        <div><span class="k">显卡</span><span class="v">{{ (hardware.gpus || []).map(g => g.name + (g.vramGB ? ' · 约 ' + g.vramGB + 'GB 显存' : '')).join('；') || '未检测到独立显卡' }}</span></div>
        <div><span class="k">磁盘剩余</span><span class="v">{{ hardware.diskFreeGB }} GB</span></div>
      </div>
      <div v-if="hardware.recommendation" class="setup-reco">
        <div class="reco-label">推荐：{{ hardware.recommendation.label }}</div>
        <div class="setup-hint">推荐模型：{{ hardware.recommendation.models && hardware.recommendation.models.length ? hardware.recommendation.models.join(' / ') : '无（建议只使用 DeepSeek API）' }}</div>
        <ul class="reco-reasons"><li v-for="r in hardware.recommendation.reasons" :key="r">{{ r }}</li></ul>
        <div class="setup-hint">{{ hardware.recommendation.note }}</div>
        <div class="setup-model-actions" v-if="hardware.recommendation.models && hardware.recommendation.models.length">
          <span class="setup-hint" style="margin:0">选择模型：</span>
          <el-select v-model="selectedModel" style="width: 200px" size="small">
            <el-option v-for="m in hardware.recommendation.models" :key="m" :label="m" :value="m" />
          </el-select>
          <el-button type="primary" size="small" :loading="modelInstalling" @click="installLocalModel">安装本地模型（可选）</el-button>
          <el-button size="small" @click="skipLocalModel">暂不安装，仅用 DeepSeek API</el-button>
        </div>
        <div v-if="localModel.saved" class="setup-hint">当前选择：{{ localModel.saved.mode === 'local' ? '本地模型 ' + localModel.saved.model : '仅 DeepSeek API' }}<span v-if="localModel.found">；已检测到 Ollama{{ localModel.running ? '（运行中）' : '' }}</span></div>
        <div v-if="modelJob" class="setup-job">
          <el-progress :percentage="modelJob.progress && modelJob.progress.percent || 0" :status="modelJob.status === 'error' ? 'exception' : (modelJob.status === 'done' ? 'success' : undefined)" :stroke-width="12" />
          <div class="setup-job-msg">{{ modelJob.message || modelJob.phase }}</div>
          <pre v-if="modelJob.logs && modelJob.logs.length" class="setup-log">{{ modelJob.logs.slice(-40).join('\n') }}</pre>
        </div>
      </div>
    </div>
    <ConfirmModal v-if="lanConfirmOpen" title="确认开启局域网访问" message="开启后，同一内网内的任何设备都可以直接打开并修改本门户的数据（不做登录验证）。请确认当前处于可信的专用网络，不要在公共 Wi-Fi 下开启；开启后可以随时关闭。" confirm-text="确认开启" :busy="networkBusy" @cancel="lanConfirmOpen = false" @confirm="setLan(true)" />
    <!-- 内网访问 -->
    <div class="panel setup-card">
      <div class="setup-card-head">
        <div class="setup-title"><span class="setup-step">4</span><h2>内网访问（默认关闭）</h2></div>
        <span class="chip" :class="network.enabled ? 'green' : 'gray'">{{ network.enabled ? '已开启' : '仅本机' }}</span>
      </div>
      <div class="setup-hint" style="margin-top: 0">
        默认只允许本机访问。开启后，同一内网的设备可以通过下面的地址打开门户（无需登录，同一实例共享同一份数据；请只在可信的专用网络使用，公共 Wi-Fi 不建议开启）。
      </div>
      <div class="setup-ready-row" style="justify-content:flex-start">
        <el-button v-if="!network.enabled" type="warning" plain @click="lanConfirmOpen = true">开启局域网访问</el-button>
        <el-button v-else type="danger" plain :loading="networkBusy" @click="setLan(false)">关闭局域网访问</el-button>
      </div>
      <div v-if="network.enabled && network.urls && network.urls.length" class="setup-lan-urls">
        <div class="setup-hint">内网访问地址（可直接发给同网段设备）：</div>
        <div v-for="u in network.urls" :key="u" class="setup-lan-url"><code>{{ u }}</code><el-button size="small" text @click="copyUrl(u)">复制</el-button></div>
      </div>
      <div v-else-if="network.enabled" class="setup-hint">未获取到内网 IPv4 地址，请检查网络连接。</div>
      <div class="setup-firewall">
        <div class="setup-hint">如其它设备无法访问，可检查 Windows 防火墙：允许「职业信息洞察」端口仅专用网络放行。</div>
        <div class="setup-ready-row" style="justify-content:flex-start">
          <el-button size="small" :loading="firewallBusy" @click="addFirewall">添加防火墙规则（专用网络）</el-button>
          <span class="setup-hint" v-if="firewallMessage" style="margin:0">{{ firewallMessage }}</span>
        </div>
        <code v-if="firewallCommand" class="setup-cmd">{{ firewallCommand }}</code>
      </div>
    </div>
    <!-- 职业信息获取（后台能力） -->
    <div class="panel setup-card">
      <div class="setup-card-head">
        <div class="setup-title"><span class="setup-step">5</span><h2>职业信息获取（后台能力）</h2></div>
        <span class="chip" :class="collection.consent ? 'green' : 'warn'">{{ collection.consent ? '后台自动获取已开启' : '待确认采集范围' }}</span>
      </div>
      <div class="setup-hint" style="margin-top: 0">{{ collection.consentText || '职业信息获取会在后台根据已保存简历生成搜索计划，从企业官网 Hunter 与香港劳工处 jobs.gov.hk 获取公开职位信息；采集范围保持现状。' }}</div>
      <div class="collect-scope-list" style="margin:8px 0">
        <span class="chip">企业官网 Hunter</span><span class="chip">香港劳工处 jobs.gov.hk</span>
      </div>
      <div v-if="!collection.consent" class="collect-consent">
        <el-checkbox v-model="agreeCollection">我已知悉以上采集范围与用途</el-checkbox>
        <el-button type="primary" :disabled="!agreeCollection || collectionBusy" :loading="collectionBusy" @click="acceptCollection">确认并开启后台获取</el-button>
      </div>
      <div v-else>
        <div class="setup-hint">后台会在每天 {{ collection.collectHour || 8 }}:00 自动获取一次（执行前会读取数据库里已保存的简历）；如果当时没有保存简历，会跳过并在这里提示。</div>
        <div v-if="!collection.hasResume" class="error-box">尚未在「我的简历」中上传并保存简历，后台获取不会运行。请先 <router-link to="/resume">上传并保存简历</router-link>。</div>
        <div v-if="collection.lastScheduledSkip" class="setup-hint">上次后台跳过：{{ collection.lastScheduledSkip.message }}（{{ fmtTime(collection.lastScheduledSkip.at) }}）</div>
        <div v-if="collection.lastRun" class="setup-hint">最近一次后台获取：{{ fmtTime(collection.lastRun.at) }}（{{ collection.lastRun.status === 'done' ? '成功' : '部分失败' }}）</div>
        <div class="setup-ready-row" style="justify-content:flex-start">
          <el-button size="small" @click="toggleAutoCollect">{{ collection.autoCollect ? '关闭每日自动获取' : '开启每日自动获取' }}</el-button>
        </div>
      </div>
    </div>
</div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { apiGet, apiSend, fmtTime } from '../api';
import ConfirmModal from '../components/ConfirmModal.vue';
import { markSetupConfirmed } from '../setupGate';

const router = useRouter();
const loading = ref(false);
const error = ref('');
const setupConfirmed = ref(false);
const confirming = ref(false);
const mongo = reactive({ ready: false, uri: '', exe: '', version: '', dataDir: '', download: {} });
const python = reactive({ found: false, command: '', version: '', ok: false, missing: [] });
const hardware = reactive({ cpu: null, memory: null, gpus: [], diskFreeGB: 0, recommendation: null });
const installDir = ref('D:\\MongoDB');
const activeJob = ref(null);
const installingJob = computed(() => activeJob.value && activeJob.value.status === 'running');
const testing = ref(false);
const network = reactive({ enabled: false, urls: [], port: 8787 });
const networkBusy = ref(false);
const collection = reactive({ hasResume: false, rows: 0, consent: false, autoCollect: false, collectHour: 8, consentText: '', lastRun: null, lastScheduledSkip: null });
const agreeCollection = ref(false);
const collectionBusy = ref(false);
const lanConfirmOpen = ref(false);
const localModel = reactive({ found: false, running: false, models: [], saved: null });
const selectedModel = ref('');
const modelJob = ref(null);
const modelInstalling = computed(() => modelJob.value && modelJob.value.status === 'running');
const firewallBusy = ref(false);
const firewallMessage = ref('');
const firewallCommand = ref('');
let pollTimer = null;
let modelPollTimer = null;

const hardwareTierChip = computed(() => {
  const t = hardware.recommendation && hardware.recommendation.tier;
  if (t === 'recommended' || t === 'high') return 'green';
  if (t === 'light' || t === 'cpu_only') return 'warn';
  return 'gray';
});
function mapPkg(p) { return { pypdf: 'pypdf', pdfminer: 'pdfminer.six', docx: 'python-docx', requests: 'requests', playwright: 'playwright', openai: 'openai', pymongo: 'pymongo', bs4: 'beautifulsoup4', chromadb: 'chromadb', sentence_transformers: 'sentence-transformers' }[p] || p; }

async function loadAll() {
  loading.value = true; error.value = '';
  try {
    const st = await apiGet('/setup/status');
    setupConfirmed.value = !!(st && st.setupConfirmed);
    Object.assign(mongo, st.mongodb || {});
    Object.assign(python, st.python || {});
    try { const hw = await apiGet('/setup/hardware'); if (hw.hardware) Object.assign(hardware, hw.hardware); } catch (e) { /* ignore */ }
    try { const nw = await apiGet('/setup/network'); Object.assign(network, nw); } catch (e) { /* ignore */ }
    try { const lm = await apiGet('/setup/local-model'); if (lm.localModel) Object.assign(localModel, lm.localModel); if (!selectedModel.value && lm.localModel && lm.localModel.saved && lm.localModel.saved.model) selectedModel.value = lm.localModel.saved.model; } catch (e) { /* ignore */ }
    if (!selectedModel.value && hardware.recommendation && hardware.recommendation.models && hardware.recommendation.models.length) selectedModel.value = hardware.recommendation.models[0];
    try { const fw = await apiGet('/setup/firewall'); firewallCommand.value = fw.command || ''; } catch (e) { /* ignore */ }
    try { const col = await apiGet('/collection/status'); Object.assign(collection, { hasResume: col.hasResume, rows: col.rows, consent: col.consent, autoCollect: col.autoCollect, collectHour: col.collectHour, consentText: col.consentText, lastRun: col.lastRun, lastScheduledSkip: col.lastScheduledSkip }); } catch (e) { /* ignore */ }
  } catch (e) {
    error.value = '读取初始化状态失败：' + e.message;
  } finally { loading.value = false; }
}
async function confirmSetup() {
  if (confirming.value) return;
  confirming.value = true; error.value = '';
  try {
    await apiSend('/setup/confirm', 'POST', {});
    markSetupConfirmed();
    setupConfirmed.value = true;
    router.push('/');
  } catch (e) {
    error.value = '确认初始化失败：' + e.message;
  } finally { confirming.value = false; }
}
function goHome() {
  markSetupConfirmed();
  router.push('/');
}
async function installMongo() {
  if (!installDir.value.trim()) { error.value = '请填写安装目录'; return; }
  error.value = '';
  try {
    const res = await apiSend('/setup/mongo/install', 'POST', { dir: installDir.value.trim() });
    if (!res.jobId) throw new Error('未返回任务编号');
    startPolling(res.jobId);
  } catch (e) { error.value = '启动安装失败：' + e.message; }
}
function startPolling(jobId) {
  stopPolling();
  const tick = async () => {
    try {
      const res = await apiGet('/setup/job/' + jobId);
      activeJob.value = res.job;
      if (res.job.status === 'done') {
        stopPolling();
        await new Promise(r => setTimeout(r, 800));
        await loadAll();
      } else if (res.job.status === 'error') {
        stopPolling();
      }
    } catch (e) { stopPolling(); }
  };
  activeJob.value = { status: 'running', phase: 'starting', message: '正在准备安装任务...', progress: { percent: 0 }, logs: [] };
  tick();
  pollTimer = setInterval(tick, 1000);
}
function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
async function setLan(enabled) {
  if (networkBusy.value) return;
  networkBusy.value = true; error.value = '';
  lanConfirmOpen.value = false;
  try {
    const res = await apiSend('/setup/network', 'POST', { enabled });
    network.enabled = res.enabled; network.urls = res.urls || []; network.port = res.port || 8787;
  } catch (e) { error.value = '设置内网访问失败：' + e.message; }
  finally { networkBusy.value = false; }
}
function copyUrl(u) { try { navigator.clipboard.writeText(u); } catch (e) { /* ignore */ } }

async function installLocalModel() {
  if (!selectedModel.value) { error.value = '请先选择推荐模型'; return; }
  error.value = '';
  try {
    const res = await apiSend('/setup/local-model/install', 'POST', { model: selectedModel.value });
    if (!res.jobId) throw new Error('未返回任务编号');
    modelJob.value = { status: 'running', phase: 'starting', message: '正在准备本地模型安装...', progress: { percent: 0 }, logs: [] };
    startModelPolling(res.jobId);
  } catch (e) { error.value = '启动本地模型安装失败：' + e.message; }
}
function startModelPolling(jobId) {
  if (modelPollTimer) clearInterval(modelPollTimer);
  const tick = async () => {
    try {
      const res = await apiGet('/setup/job/' + jobId);
      modelJob.value = res.job;
      if (res.job.status !== 'running') {
        clearInterval(modelPollTimer); modelPollTimer = null;
        try { const lm = await apiGet('/setup/local-model'); Object.assign(localModel, lm.localModel || {}); } catch (e) { /* ignore */ }
      }
    } catch (e) { clearInterval(modelPollTimer); modelPollTimer = null; }
  };
  tick();
  modelPollTimer = setInterval(tick, 1200);
}
async function skipLocalModel() {
  try { await apiSend('/setup/local-model/skip', 'POST', {}); localModel.saved = { mode: 'api', installed: false }; error.value = ''; }
  catch (e) { error.value = '保存选择失败：' + e.message; }
}
async function addFirewall() {
  if (firewallBusy.value) return;
  firewallBusy.value = true; firewallMessage.value = '';
  try {
    const res = await apiSend('/setup/firewall/add', 'POST', {});
    firewallMessage.value = res.message || (res.ok ? '已添加防火墙规则' : '需要管理员权限');
    if (res.command) firewallCommand.value = res.command;
  } catch (e) { firewallMessage.value = '添加失败：' + e.message; }
  finally { firewallBusy.value = false; }
}

async function acceptCollection() {
  if (!agreeCollection.value || collectionBusy.value) return;
  collectionBusy.value = true; error.value = '';
  try {
    const res = await apiSend('/collection/consent', 'POST', { accepted: true });
    collection.consent = true; collection.autoCollect = res.autoCollect !== false;
  } catch (e) { error.value = '确认采集范围失败：' + e.message; }
  finally { collectionBusy.value = false; }
}
async function toggleAutoCollect() {
  try {
    const res = await apiSend('/collection/auto', 'POST', { enabled: !collection.autoCollect });
    collection.autoCollect = res.autoCollect === true;
  } catch (e) { error.value = '设置自动获取失败：' + e.message; }
}

async function testMongo() {
  if (testing.value) return;
  testing.value = true; error.value = '';
  try {
    const res = await apiSend('/setup/mongo/test', 'POST', {});
    if (!res.ready) error.value = 'MongoDB 连接失败：' + (res.message || '未知原因');
    else { await loadAll(); }
  } catch (e) { error.value = '测试连接失败：' + e.message; }
  finally { testing.value = false; }
}

onMounted(loadAll);
onBeforeUnmount(() => { stopPolling(); if (modelPollTimer) { clearInterval(modelPollTimer); modelPollTimer = null; } });
</script>

<style scoped>
.setup-page { max-width: 1120px; margin: 0 auto; }
.setup-card { padding: 18px 22px; margin-bottom: 18px; }
.setup-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
.setup-title { display: flex; align-items: center; gap: 10px; }
.setup-title h2 { margin: 0; font-size: 16px; }
.setup-step { width: 24px; height: 24px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: var(--el-color-primary); color: #fff; font-size: 13px; font-weight: 600; }
.setup-info-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin: 10px 0; }
.setup-info-grid > div { display: flex; gap: 8px; font-size: 13px; min-width: 0; }
.setup-info-grid .k { flex: 0 0 92px; color: var(--el-text-color-secondary); font-size: 12px; }
.setup-info-grid .v { flex: 1; min-width: 0; word-break: break-all; }
.setup-hint { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.7; margin: 6px 0; }
.setup-install-row { display: flex; gap: 10px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
.setup-install-row .el-input { max-width: 360px; }
.setup-job { margin-top: 14px; border: 1px solid var(--panel-border); border-radius: 8px; padding: 12px; }
.setup-job-msg { font-size: 13px; margin: 8px 0; }
.setup-log { max-height: 180px; overflow: auto; font-size: 12px; background: rgba(0, 0, 0, 0.25); padding: 8px 10px; border-radius: 6px; white-space: pre-wrap; }
.setup-ready-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; font-size: 13px; flex-wrap: wrap; }
.setup-reco { margin-top: 10px; border-top: 1px dashed var(--panel-border); padding-top: 10px; }
.reco-label { font-size: 14px; font-weight: 600; margin-bottom: 4px; }
.reco-reasons { margin: 4px 0 6px; padding-left: 18px; font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.7; }
.collect-scope-list { display: flex; flex-wrap: wrap; gap: 8px; }
.collect-consent { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-top: 8px; }
.setup-model-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 10px 0 6px; }
.setup-firewall { margin-top: 12px; border-top: 1px dashed var(--panel-border); padding-top: 10px; }
.setup-cmd { display: block; margin-top: 6px; font-size: 12px; padding: 6px 8px; border-radius: 4px; background: rgba(0,0,0,.22); word-break: break-all; }
@media (max-width: 760px) { .setup-info-grid { grid-template-columns: 1fr; } }
</style>

<style scoped>
.setup-lan-urls { margin-top: 8px; }
.setup-lan-url { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
.setup-lan-url code { font-size: 13px; padding: 3px 8px; border-radius: 4px; background: rgba(0,0,0,.22); }
</style>
