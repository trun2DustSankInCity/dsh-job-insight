<template>
  <div class="resume-page">
    <div class="page-head">
      <div>
        <h1>我的简历</h1>
        <p>编辑内容会先缓存在浏览器里，不会自动写入数据库；确认无误后点击「保存全部修改」再统一保存。</p>
      </div>
      <div class="chips">
        <el-upload
          class="inline-upload"
          :show-file-list="false"
          :auto-upload="false"
          accept=".pdf,.docx,.txt,.md"
          :on-change="onUploadChange"
        >
          <el-button :loading="uploading">{{ uploading ? '识别中…' : '上传简历' }}</el-button>
        </el-upload>
        <el-button type="primary" :loading="savingAll" @click="saveAll">保存全部修改</el-button>
        <el-button v-if="hasContent || hasDraft || manualMode" type="danger" plain @click="clearAllOpen = true">删除全部</el-button>
      </div>
    </div>

    <div v-if="uploading" class="panel resume-inline-loading" style="margin-bottom:16px">
      <div class="classic-ring"></div>
      <div>
        <div>正在识别简历内容…</div>
        <div class="resume-hint">优先使用本地模型 qwen3:8b，必要时自动切换 DeepSeek，请稍候</div>
      </div>
    </div>
    <div class="resume-meta-line" v-if="hasContent || manualMode || hasDraft">
      <span class="chip gray" v-if="dirty">有未保存修改 · 已自动缓存到浏览器</span>
      <span class="chip gray" v-else-if="hasDraft">已恢复浏览器中的草稿</span>
      <span v-if="hasDraft" class="chip"><el-button link type="primary" size="small" @click="discardDraft">放弃草稿</el-button></span>
      <span v-if="resume.fileName" class="chip gray">当前文件：{{ resume.fileName }}</span>
      <span v-if="resume.parsedBy" class="chip">识别方式：{{ parsedByText(resume.parsedBy) }}</span>
      <span v-if="resume.updatedAt" class="chip gray">数据库最近保存：{{ fmtTime(resume.updatedAt) }}</span>
    </div>

    <div class="resume-layout">
    <div class="resume-main">
    <div v-if="error" class="error-box">{{ error }} <el-button size="small" style="margin-left:10px" @click="load">重试</el-button></div>
    <div v-else-if="loading" class="loading">正在加载简历…</div>
    <template v-else>
      <!-- 没有上传过 / 没有内容时，只显示空状态 -->
      <div v-if="!hasContent && !manualMode" class="resume-empty panel">
        <div class="resume-empty-title">还没有简历</div>
        <div class="resume-empty-hint">上传简历后会自动识别内容并按板块生成表单；也可以手动填写一份空白简历。</div>
        <div class="resume-empty-actions">
          <el-upload
            class="inline-upload"
            :show-file-list="false"
            :auto-upload="false"
            accept=".pdf,.docx,.txt,.md"
            :on-change="onUploadChange"
          >
            <el-button type="primary" :loading="uploading">上传简历</el-button>
          </el-upload>
          <el-button @click="startManual">手动填写</el-button>
        </div>
      </div>
      <template v-else>
      <!-- 头部：基本信息 + 个人优势 -->
      <div class="resume-hero panel">
        <div class="resume-hero-top">
          <div class="resume-avatar-col">
            <div class="resume-avatar" :class="{ 'has-img': !!profile.avatar }" title="点击更换头像" @click="avatarInput && avatarInput.click()">
              <img v-if="profile.avatar" :src="profile.avatar" alt="头像" />
              <template v-else>{{ (profile.name || '简').slice(0, 1) }}</template>
            </div>
            <div class="avatar-actions">
              <el-button size="small" text @click="avatarInput && avatarInput.click()">更换头像</el-button>
              <el-button v-if="profile.avatar" size="small" text @click="resume.profile.avatar = ''">移除</el-button>
            </div>
            <input ref="avatarInput" type="file" accept="image/png,image/jpeg,image/webp" class="hidden-file" @change="onAvatarPicked" />
          </div>
          <div class="resume-hero-fields">
            <div class="rh-main-row">
              <el-input class="rh-name" v-model="profile.name" placeholder="姓名" />
              <el-input class="rh-intent" v-model="profile.jobIntention" placeholder="求职意向：例如 后端开发工程师 · 深圳 · 15-25K" />
            </div>
            <div class="rh-contact-row">
              <el-input v-model="profile.phone" placeholder="手机号" />
              <el-input v-model="profile.email" placeholder="邮箱" />
              <el-input v-model="profile.city" placeholder="所在城市" />
            </div>
          </div>
        </div>
        <div class="resume-advantage">
          <div class="rh-label-row">
            <span class="rh-label">个人优势 / 自我评价</span>
            <el-button size="small" @click="openOptimizeProfile" :disabled="!profile.advantage || !profile.advantage.trim()">AI优化</el-button>
          </div>
          <el-input type="textarea" :rows="4" class="rh-textarea" v-model="profile.advantage" placeholder="用几句话概括自己的优势、方向与亮点…" />
        </div>
      </div>

      <div v-if="!groupedSections.length" class="resume-empty panel">
        <div class="resume-empty-title">还没有简历内容</div>
        <div class="resume-hint">点击右上角「上传简历」自动识别，或在下方添加板块后手动填写。</div>
      </div>

      <!-- 动态板块：只展示简历里实际存在的内容 -->
      <div v-for="sec in groupedSections" :key="sec.name" class="resume-section panel">
        <div class="rs-head" :class="{ 'drag-over-section': dragOverSection === sec.name }" @dragover.prevent="onSectionDragOver(sec)" @drop.prevent="onSectionDrop(sec)">
          <div class="rs-title">
            <span class="rs-icon">{{ sec.icon }}</span>
            <h2>{{ sec.name }}</h2>
            <span class="rs-count">{{ sec.items.length }} 条</span>
          </div>
          <div class="chips">
            <el-button size="small" @click="removeSection(sec)">移除板块</el-button>
            <el-button size="small" :loading="addingSection === sec.name" @click="addRow(sec.name)">+ 添加{{ sec.short }}</el-button>
          </div>
        </div>

        <div v-if="!sec.items.length" class="rs-empty">还没有{{ sec.name }}内容，点击右上角添加吧。</div>
        <div v-else class="rs-items-grid">
        <div v-for="row in sec.items" :key="row.rowId" class="rs-item"
          :class="['span-' + (row.cols || 1), { dragging: dragRowId === row.rowId, 'drag-over': dragOverRowId === row.rowId }]"
          @dragover.prevent="onRowDragOver(row)" @drop.prevent="onRowDrop(row)">
          <div class="rs-item-top">
            <span class="drag-handle" draggable="true" title="按住拖动调整顺序，也可拖到其它板块标题上移动板块" @dragstart="onRowDragStart($event, row)" @dragend="onRowDragEnd">⋮⋮ 拖动</span>
            <el-button size="small" text @click="cycleCols(row)">宽度 {{ row.cols || 1 }} 列</el-button>
          </div>
          <div class="rs-item-grid">
            <label class="rf rf-span-2">
              <span>{{ sec.labels.title }}</span>
              <el-input v-model="row.title" :placeholder="'请输入' + sec.labels.title" />
            </label>
            <label class="rf" :class="{ 'rf-span-2': !sec.labels.role }">
              <span>{{ sec.labels.organization }}</span>
              <el-select v-if="isSkillSection(sec.name)" v-model="row.organization" filterable allow-create default-first-option placeholder="选择或输入新的熟练度" style="width: 100%">
                <el-option v-for="o in proficiencyOptions(row)" :key="o" :label="o" :value="o" />
              </el-select>
              <el-input v-else v-model="row.organization" :placeholder="'请输入' + sec.labels.organization" />
            </label>
            <label v-if="sec.labels.role" class="rf">
              <span>{{ sec.labels.role }}</span>
              <el-input v-model="row.role" :placeholder="'请输入' + sec.labels.role" />
            </label>
            <label class="rf">
              <span>开始时间</span>
              <el-date-picker v-model="row.periodStart" type="date" value-format="YYYY-MM-DD" format="YYYY-MM-DD" placeholder="年-月-日" style="width: 100%" @change="syncRowPeriod(row)" />
            </label>
            <label class="rf">
              <span>结束时间</span>
              <el-date-picker v-model="row.periodEnd" type="date" value-format="YYYY-MM-DD" format="YYYY-MM-DD" placeholder="至今 / 结束日期" clearable style="width: 100%" @change="syncRowPeriod(row)" />
            </label>
          </div>
          <div class="rs-desc-wrap">
            <div class="rs-desc-head">
              <span>{{ sec.labels.description }}</span>
              <el-button size="small" @click="openOptimizeRow(row, sec.name)" :disabled="!row.description || !row.description.trim()">AI优化</el-button>
            </div>
            <el-input type="textarea" :rows="4" class="rs-desc" v-model="row.description" :placeholder="'请输入' + sec.labels.description" />
          </div>
          <div class="rs-item-foot">
            <el-button size="small" type="danger" plain @click="askDelete(row)">删除</el-button>
          </div>
        </div>
        </div>
      </div>

      <div class="resume-add-section panel">
        <div class="ras-quick">
          <span class="ras-label">快速添加板块：</span>
          <el-button v-for="name in quickSections" :key="name" size="small" @click="quickAddSection(name)">+ {{ name }}</el-button>
        </div>
        <div class="ras-custom">
          <el-input v-model="newSectionName" placeholder="或输入自定义板块名称，例如：获奖情况 / 语言能力" @keyup.enter="addCustomSection" />
          <el-button :disabled="!newSectionName.trim()" @click="addCustomSection">新增板块</el-button>
        </div>
      </div>
      </template>
    </template>
    </div>

    <aside class="resume-aside" v-if="hasContent || manualMode || screening || screeningLoading">
      <div class="panel screen-panel">
        <div class="screen-head">
          <div class="screen-title"><span>🤖</span><h3>AI 简历筛选分析</h3></div>
          <el-button size="small" :loading="screeningLoading" @click="runScreening">重新分析</el-button>
        </div>
        <div v-if="dirty && screening && !screeningLoading" class="screen-note">当前有未保存修改，以下分析基于上一次保存的内容。</div>
        <div v-if="screeningLoading" class="screen-loading">
      <div class="classic-ring"></div>
          <div>
            <div>正在分析简历…</div>
            <div class="resume-hint">本地模型先粗筛、DeepSeek 细化；本地不可用时由 DeepSeek 完成全部内容</div>
          </div>
        </div>
        <div v-else-if="screeningError" class="error-box">{{ screeningError }} <el-button size="small" style="margin-left:8px" @click="runScreening">重试</el-button></div>
        <template v-else-if="screenData">
          <div class="screen-meta">
            <span class="chip" :class="screening.provider === 'local' ? 'gray' : 'green'">{{ screenProviderText(screening.provider) }}</span>
            <span class="chip gray" v-if="screening.analyzedAt">{{ fmtTime(screening.analyzedAt) }}</span>
          </div>
          <div class="screen-section">
            <div class="screen-label">关键信息</div>
            <div class="screen-kv" v-for="kv in screenKv" :key="kv.label">
              <span class="k">{{ kv.label }}</span><span class="v">{{ kv.value || '未填写' }}</span>
            </div>
          </div>
          <div class="screen-section" v-if="screenData.keyInfo.skills && screenData.keyInfo.skills.length">
            <div class="screen-label">技能关键词</div>
            <div class="chips"><span class="chip" v-for="s in screenData.keyInfo.skills" :key="s">{{ s }}</span></div>
          </div>
          <div class="screen-section" v-if="screenData.keyInfo.highlights && screenData.keyInfo.highlights.length">
            <div class="screen-label">简历亮点</div>
            <ul class="screen-list"><li v-for="h in screenData.keyInfo.highlights" :key="h">{{ h }}</li></ul>
          </div>
          <div class="screen-section" v-if="screenData.keyInfo.risks && screenData.keyInfo.risks.length">
            <div class="screen-label">筛选风险</div>
            <ul class="screen-list risk"><li v-for="r in screenData.keyInfo.risks" :key="r">{{ r }}</li></ul>
          </div>
          <div class="screen-section" v-if="screenData.keyInfo.suggestedRoles && screenData.keyInfo.suggestedRoles.length">
            <div class="screen-label">建议投递方向</div>
            <div class="chips"><span class="chip green" v-for="r in screenData.keyInfo.suggestedRoles" :key="r">{{ r }}</span></div>
          </div>
          <div class="screen-section" v-if="screenData.keyInfo.keywords && screenData.keyInfo.keywords.length">
            <div class="screen-label">ATS 筛选关键词</div>
            <div class="chips"><span class="chip" v-for="k in screenData.keyInfo.keywords" :key="k">{{ k }}</span></div>
          </div>
          <div class="screen-section">
            <div class="screen-label">优化意见</div>
            <div class="screen-opinion" v-for="(op, i) in screenData.opinions" :key="i">
              <div class="op-title">{{ i + 1 }}. {{ op.title }}</div>
              <div class="op-detail">{{ op.detail }}</div>
            </div>
            <div v-if="!screenData.opinions.length" class="resume-hint">暂无建议</div>
          </div>
        </template>
        <div v-else class="screen-empty">
          <p>保存简历后，这里会固定显示 AI 筛选出的关键信息与优化意见，滚动页面时始终可见。</p>
          <el-button size="small" type="primary" :loading="screeningLoading" @click="runScreening">开始分析</el-button>
        </div>
      </div>
    </aside>
    </div>

    <!-- AI 优化弹窗：Git Merge 风格左右对比 -->
    <el-dialog v-if="optimizeTarget" :model-value="true" title="AI 优化对比" width="1080px" top="5vh" :close-on-click-modal="false" @update:model-value="closeOptimize">
      <div class="opt-ctx" v-if="optimizeTarget">{{ optimizeTarget.section }} · {{ optimizeTarget.title || '未命名' }}</div>
      <div v-if="optimizeLoading" class="resume-inline-loading">
      <div class="classic-ring"></div>
        <div>
          <div>正在优化这段描述…</div>
          <div class="resume-hint">优先本地模型 qwen3:8b，必要时自动切换 DeepSeek</div>
        </div>
      </div>
      <div v-else-if="optimizeError" class="error-box">{{ optimizeError }} <el-button size="small" style="margin-left:8px" @click="requestOptimize">重试</el-button></div>
      <template v-else>
        <div class="diff-legend">
          <span class="diff-legend-item"><i class="sw del"></i>原文中将被改写 / 删除的内容</span>
          <span class="diff-legend-item"><i class="sw add"></i>优化后新增 / 改写的内容</span>
          <span v-if="optimizeInfo" class="opt-engine">{{ optimizeInfo }}</span>
        </div>
        <div class="diff-table">
          <div class="diff-row diff-row-head">
            <div class="diff-side diff-side-head">原文</div>
            <div class="diff-side diff-side-head">优化后</div>
          </div>
          <div v-for="(row, i) in diffRows" :key="i" class="diff-row" :class="'diff-' + row.type">
            <div class="diff-side diff-left">
              <span v-if="row.del" class="diff-seg diff-del">{{ row.del }}</span>
              <span v-else-if="row.type === 'change' && !row.del" class="diff-empty">（无对应原文）</span>
              <span v-else>{{ row.left }}</span>
            </div>
            <div class="diff-side diff-right">
              <span v-if="row.add" class="diff-seg diff-add">{{ row.add }}</span>
              <span v-else-if="row.type === 'change' && !row.add" class="diff-empty">（已删除）</span>
              <span v-else>{{ row.right }}</span>
            </div>
          </div>
        </div>
      </template>
      <template #footer>
        <el-button :disabled="applyBusy" @click="closeOptimize">取消</el-button>
        <el-button :disabled="optimizeLoading || applyBusy" @click="requestOptimize">重新生成</el-button>
        <el-button type="primary" :loading="applyBusy" :disabled="!optimizeText.trim() || optimizeLoading" @click="applyOptimize">应用到草稿</el-button>
      </template>
    </el-dialog>

    <el-dialog v-if="cropImgUrl" :model-value="true" title="裁剪头像" width="440px" align-center :close-on-click-modal="false" @update:model-value="closeCrop">
      <div class="crop-stage">
        <canvas ref="cropCanvas" width="320" height="320" @pointerdown.prevent="onCropDown"></canvas>
      </div>
      <div class="crop-tip">拖动图片调整位置，滑动缩放</div>
      <div class="crop-zoom">
        <span>缩放</span>
        <el-slider v-model="cropZoom" :min="1" :max="3" :step="0.01" @input="drawCrop" />
      </div>
      <template #footer>
        <el-button @click="closeCrop">取消</el-button>
        <el-button type="primary" @click="applyCrop">使用这张头像</el-button>
      </template>
    </el-dialog>

    <ConfirmModal
      v-if="deleting"
      title="确认删除"
      :message="'确定要从草稿中删除「' + (deleting.title || deleting.organization || deleting.section || '这条记录') + '」吗？点击「保存全部修改」后才会从数据库移除。'"
      confirm-text="删除"
      :busy="deleteBusy"
      @cancel="deleting = null"
      @confirm="confirmDelete"
    />
    <ConfirmModal
      v-if="clearAllOpen"
      title="确认删除全部"
      message="确定要删除全部简历内容吗？基本信息、个人优势、头像、所有板块与经历都会被清空，同时会清除浏览器草稿并立即清空数据库中的简历内容，无法恢复。"
      confirm-text="确认删除全部"
      :busy="clearAllBusy"
      @cancel="clearAllOpen = false"
      @confirm="confirmClearAll"
    />
    <ConfirmModal
      v-if="removingSection"
      title="确认移除板块"
      :message="'确定要移除「' + removingSection.name + '」板块' + (removingSection.items.length ? '及其中的 ' + removingSection.items.length + ' 条内容' : '') + '吗？此操作只会修改浏览器草稿。'"
      confirm-text="移除"
      :busy="false"
      @cancel="removingSection = null"
      @confirm="confirmRemoveSection"
    />
    <ConfirmModal
      v-if="uploadPending"
      title="确认替换简历"
      :message="'上传新简历会替换当前草稿中的基本信息与 ' + resume.rows.length + ' 条经历内容，确定继续吗？'"
      confirm-text="开始识别"
      :busy="uploading"
      @cancel="cancelUpload"
      @confirm="startUpload(uploadPending)"
    />
    <div v-if="toastMsg" class="toast show">{{ toastMsg }}</div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { apiGet, apiSend, fmtTime } from '../api';
import ConfirmModal from '../components/ConfirmModal.vue';

const DRAFT_KEY = 'jobinsight-resume-draft-v1';
const resume = reactive({ id: '', name: '我的简历', fileName: '', parsedBy: '', rawText: '', updatedAt: '', profile: {}, rows: [] });
const profile = computed(() => resume.profile || (resume.profile = {}));
const screenData = computed(() => (screening.value && screening.value.screening ? screening.value.screening : null));
const screenKv = computed(() => {
  const k = (screenData.value && screenData.value.keyInfo) || {};
  return [
    { label: '姓名', value: k.name }, { label: '求职意向', value: k.jobIntention },
    { label: '城市', value: k.city }, { label: '学历 / 学校 / 专业', value: k.education },
    { label: '经验', value: k.experience },
  ];
});
function screenProviderText(v) {
  return { 'local+deepseek': '本地粗筛 + DeepSeek 细化', deepseek: 'DeepSeek 完成', local: '本地模型粗筛' }[v] || v || 'AI 分析';
}
async function loadScreening() {
  try { const res = await apiGet('/resume/screening'); screening.value = res.screening || null; }
  catch (e) { /* ignore */ }
}
async function runScreening() {
  if (screeningLoading.value) return;
  screeningLoading.value = true; screeningError.value = '';
  try {
    const res = await apiSend('/resume/screen', 'POST', {});
    screening.value = res;
  } catch (e) { screeningError.value = '分析失败：' + e.message; }
  finally { screeningLoading.value = false; }
}

const hasContent = computed(() => {
  if (resume.rows && resume.rows.length) return true;
  const p = resume.profile || {};
  return ['name', 'phone', 'email', 'city', 'jobIntention', 'advantage'].some(k => String(p[k] || '').trim() !== '');
});
function startManual() { manualMode.value = true; }
const loading = ref(true);
const error = ref('');
const uploading = ref(false);
const addingSection = ref('');
const savingAll = ref(false);
const deleting = ref(null);
const deleteBusy = ref(false);
const uploadPending = ref(null);
const newSectionName = ref('');
const customSections = ref([]);
const customLabels = ref({});
const toastMsg = ref('');
const dirty = ref(false);
const hasDraft = ref(false);
const manualMode = ref(false);
const removingSection = ref(null);
const clearAllOpen = ref(false);
const screening = ref(null);
const screeningLoading = ref(false);
const screeningError = ref('');
const clearAllBusy = ref(false);
const dragRowId = ref('');
const dragOverRowId = ref('');
const dragOverSection = ref('');
const avatarInput = ref(null);
const cropImgUrl = ref('');
const cropImage = ref(null);
const cropZoom = ref(1);
const cropX = ref(0);
const cropY = ref(0);
const cropCanvas = ref(null);
let cropDrag = null;
let suppressWatch = false;
let draftTimer = null;
let toastTimer = null;
function toast(msg) { toastMsg.value = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg.value = ''; }, 2600); }

const QUICK_SECTIONS = ['教育经历', '工作经历', '实习经历', '项目经历', '技能', '证书'];
const SECTION_LABELS = {
  '教育经历': { icon: '🎓', short: '教育经历', labels: { title: '专业 / 学历', organization: '学校', role: '学历 / 方向', description: '主修课程 / 成绩 / 荣誉' } },
  '教育背景': { icon: '🎓', short: '教育经历', labels: { title: '专业 / 学历', organization: '学校', role: '学历 / 方向', description: '主修课程 / 成绩 / 荣誉' } },
  '工作经历': { icon: '💼', short: '工作经历', labels: { title: '职位 / 核心职责', organization: '公司', role: '职位', description: '工作内容与业绩' } },
  '实习经历': { icon: '🧭', short: '实习经历', labels: { title: '实习职位', organization: '公司', role: '职位', description: '实习内容与成果' } },
  '项目经历': { icon: '🛠️', short: '项目经历', labels: { title: '项目名称', organization: '所属公司 / 团队', role: '担任角色', description: '项目描述与个人贡献' } },
  '科研经历': { icon: '🔬', short: '科研经历', labels: { title: '课题 / 论文名称', organization: '实验室 / 机构', role: '角色', description: '研究内容与成果' } },
  '校园经历': { icon: '🏫', short: '校园经历', labels: { title: '组织 / 活动名称', organization: '学校 / 社团', role: '担任职务', description: '主要职责与成果' } },
  '获奖情况': { icon: '🏆', short: '获奖情况', labels: { title: '奖项名称', organization: '颁发机构', role: '等级', description: '获奖说明' } },
  '技能': { icon: '⚡', short: '技能', labels: { title: '技能名称', organization: '熟悉程度 / 使用场景', role: '', description: '技能说明' } },
  '专业技能': { icon: '⚡', short: '技能', labels: { title: '技能名称', organization: '熟悉程度 / 使用场景', role: '', description: '技能说明' } },
  '证书': { icon: '🏅', short: '证书', labels: { title: '证书名称', organization: '颁发机构', role: '等级 / 编号', description: '证书说明' } },
};
const DEFAULT_LABELS = { title: '标题 / 名称', organization: '单位 / 机构', role: '角色 / 职位', description: '详细描述' };
const DEFAULT_ICONS = ['📌', '📋', '🗂️'];

function metaFor(name, idx) {
  if (SECTION_LABELS[name]) return { ...SECTION_LABELS[name], custom: false };
  const saved = customLabels.value[name];
  return {
    name, icon: saved && saved.icon ? saved.icon : DEFAULT_ICONS[idx % DEFAULT_ICONS.length], short: name,
    labels: saved && saved.labels ? saved.labels : DEFAULT_LABELS, custom: true,
  };
}

// 只展示简历中实际识别出的板块（以及手动新增的板块），不显示任何默认空板块
const groupedSections = computed(() => {
  const map = new Map();
  for (const r of resume.rows) {
    const name = (r.section || '其他').trim() || '其他';
    if (!map.has(name)) map.set(name, { name, items: [] });
    map.get(name).items.push(r);
  }
  for (const name of customSections.value) {
    if (!map.has(name)) map.set(name, { name, items: [] });
  }
  return [...map.values()].map((s, idx) => ({ ...s, ...metaFor(s.name, idx) }));
});
const quickSections = computed(() => QUICK_SECTIONS.filter(n => !groupedSections.value.some(s => s.name === n || (n === '教育经历' && s.name === '教育背景'))));

const DEFAULT_PROFICIENCY = ['了解', '熟悉', '熟练', '精通', '专家'];
function isSkillSection(name) {
  const n = String(name || '');
  if (n.includes('技能')) return true;
  const meta = SECTION_LABELS[n];
  return Boolean(meta && meta.labels.organization && meta.labels.organization.includes('熟悉程度'));
}
function proficiencyOptions(row) {
  const list = DEFAULT_PROFICIENCY.slice();
  const cur = String((row && row.organization) || '').trim();
  if (cur && !list.includes(cur)) list.unshift(cur);
  return list;
}
function pad2(n) { return String(n).padStart(2, '0'); }
function parseSingleDate(part) {
  const s = String(part || '').trim();
  const m = s.match(/^(\d{4})(?:[.\-/年](\d{1,2}))?(?:[.\-/月](\d{1,2}))?/);
  if (!m) return '';
  return m[1] + '-' + pad2(m[2] || '01') + '-' + pad2(m[3] || '01');
}
function parsePeriodToDates(period) {
  const s = String(period || '').trim();
  if (!s) return { start: '', end: '' };
  if (/[至~～—–到]/.test(s)) {
    const parts = s.split(/[至~～—–到]/).map(x => x.trim()).filter(Boolean);
    return { start: parseSingleDate(parts[0] || ''), end: parts[1] ? parseSingleDate(parts[1]) : '' };
  }
  const rm = s.match(/^(.+?)\s*-\s*((?:19|20)\d{2}.*)$/);
  if (rm) return { start: parseSingleDate(rm[1]), end: parseSingleDate(rm[2]) };
  return { start: parseSingleDate(s), end: '' };
}
function resolvedPeriod(row) {
  const s = row.periodStart || '', e = row.periodEnd || '';
  if (s || e) return s && e ? (s + ' 至 ' + e) : (s || e || '');
  return row.period || '';
}
function syncRowPeriod(row) {
  row.period = resolvedPeriod(row);
}

function parsedByText(v) {
  return { local: '本地模型识别', 'local+deepseek': '本地粗标 + DeepSeek 校正', rule: '规则解析（可手动补充）', deepseek: 'DeepSeek 识别', raw: '原文导入（可手动编辑）' }[v] || v || '手动编辑';
}
function newLocalId() { return 'local-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2)); }

function applyResume(data, keepDraftMeta = false) {
  suppressWatch = true;
  resume.id = data.id || resume.id || '';
  resume.name = data.name || '我的简历';
  resume.fileName = data.fileName || '';
  resume.parsedBy = data.parsedBy || '';
  resume.rawText = data.rawText || '';
  resume.updatedAt = data.updatedAt || '';
  resume.profile = data.profile || { name: '', phone: '', email: '', city: '', jobIntention: '', advantage: '' };
  resume.rows = (Array.isArray(data.rows) ? data.rows : []).map((r, i) => ({
    rowId: r.rowId || newLocalId(), section: r.section || '其他', title: r.title || '', organization: r.organization || '',
    role: r.role || '', period: r.period || '', description: r.description || '', sort: i,
    periodStart: parsePeriodToDates(r.period).start, periodEnd: parsePeriodToDates(r.period).end,
    cols: Math.min(3, Math.max(1, parseInt(r.cols, 10) || 1)),
  }));
  customSections.value = customSections.value.filter(n => resume.rows.some(r => r.section === n) || keepDraftMeta);
  nextTick(() => { suppressWatch = false; });
}

function cacheDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        resumeId: resume.id,
        profile: resume.profile,
        rows: resume.rows,
        fileName: resume.fileName,
        rawText: resume.rawText,
        parsedBy: resume.parsedBy,
        savedAt: new Date().toISOString(),
      }));
      dirty.value = true;
      hasDraft.value = true;
    } catch (e) { /* ignore quota errors */ }
  }, 250);
}

async function load() {
  loading.value = true; error.value = '';
  try {
    const data = await apiGet('/resume');
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { draft = null; }
    if (draft && Array.isArray(draft.rows) && (!draft.resumeId || draft.resumeId === data.id)) {
      applyResume({ ...data, profile: draft.profile || data.profile, rows: draft.rows, fileName: draft.fileName !== undefined ? draft.fileName : data.fileName, rawText: draft.rawText !== undefined ? draft.rawText : data.rawText, parsedBy: draft.parsedBy !== undefined ? draft.parsedBy : data.parsedBy });
      dirty.value = true; hasDraft.value = true;
    } else {
      applyResume(data);
      dirty.value = false; hasDraft.value = false;
      manualMode.value = false;
    }
    await loadScreening();
  } catch (e) { error.value = '加载简历失败：' + e.message; }
  finally { loading.value = false; }
}

watch(
  () => [resume.profile, resume.rows, resume.fileName, resume.rawText, resume.parsedBy],
  () => { if (!loading.value && !suppressWatch) cacheDraft(); },
  { deep: true }
);

function discardDraft() {
  try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
  hasDraft.value = false; dirty.value = false;
  customSections.value = [];
  load();
}

function onUploadChange(uploadFile) {
  const file = uploadFile && uploadFile.raw;
  if (!file) return;
  if (resume.rows.length || profile.advantage) { uploadPending.value = file; return; }
  startUpload(file);
}
function cancelUpload() { uploadPending.value = null; }
function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || '').replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('读取文件失败'));
    r.readAsDataURL(file);
  });
}
async function startUpload(file) {
  uploadPending.value = null;
  uploading.value = true;
  try {
    const contentBase64 = await readFileBase64(file);
    const res = await apiSend('/resume/upload', 'POST', { fileName: file.name, contentBase64, parseOnly: true });
    const draft = res.draft || {};
    suppressWatch = true;
    resume.fileName = draft.fileName || file.name;
    resume.rawText = draft.rawText || '';
    resume.parsedBy = draft.parsedBy || res.parsedBy || '';
    resume.profile = draft.profile || { name: '', phone: '', email: '', city: '', jobIntention: '', advantage: '' };
    resume.rows = (draft.rows || []).map((r, i) => ({ ...r, rowId: r.rowId || newLocalId(), sort: i, cols: Math.min(3, Math.max(1, parseInt(r.cols, 10) || 1)), periodStart: parsePeriodToDates(r.period).start, periodEnd: parsePeriodToDates(r.period).end }));
    customSections.value = [];
    customLabels.value = {};
    await nextTick();
    suppressWatch = false;
    cacheDraft();
    toast('识别完成，已缓存到浏览器（点击“保存全部修改”后写入数据库）');
  } catch (e) { toast('简历识别失败：' + e.message); }
  finally {
    uploading.value = false;
  }
}

async function saveAll() {
  if (savingAll.value) return;
  savingAll.value = true;
  try {
    const payload = {
      profile: { ...profile.value },
      fileName: resume.fileName,
      rawText: resume.rawText,
      parsedBy: resume.parsedBy,
      rows: resume.rows.map(r => ({ section: r.section, title: r.title, organization: r.organization, role: r.role, period: resolvedPeriod(r), description: r.description, cols: r.cols || 1 })),
    };
    const res = await apiSend('/resume/save-all', 'POST', payload);
    clearTimeout(draftTimer);
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    hasDraft.value = false;
    dirty.value = false;
    if (res.resume) applyResume(res.resume);
    toast('已保存到数据库');
    runScreening();
  } catch (e) { toast('保存失败：' + e.message); }
  finally { savingAll.value = false; }
}

function addRow(sectionName) {
  addingSection.value = sectionName;
  resume.rows.push({ rowId: newLocalId(), section: sectionName, title: '', organization: '', role: '', period: '', periodStart: '', periodEnd: '', description: '', cols: 1 });
  addingSection.value = '';
  toast('已添加一条' + sectionName + '（尚未保存）');
}
function askDelete(row) { deleting.value = row; }
function confirmDelete() {
  if (!deleting.value) return;
  const rowId = deleting.value.rowId;
  resume.rows = resume.rows.filter(r => r.rowId !== rowId);
  deleting.value = null;
  toast('已从草稿删除');
}
function quickAddSection(name) {
  if (!customSections.value.includes(name) && !groupedSections.value.some(s => s.name === name)) {
    customSections.value.push(name);
  }
  addRow(name);
}
function addCustomSection() {
  const name = newSectionName.value.trim().slice(0, 20);
  if (!name) return;
  if (!customSections.value.includes(name) && !groupedSections.value.some(s => s.name === name)) {
    customSections.value.push(name);
    customLabels.value[name] = { icon: '📌', labels: DEFAULT_LABELS };
    toast('已新增板块「' + name + '」（尚未保存）');
  } else {
    toast('已经存在同名板块');
  }
  newSectionName.value = '';
}
async function confirmClearAll() {
  if (clearAllBusy.value) return;
  clearAllBusy.value = true;
  try {
    await apiSend('/resume/save-all', 'POST', {
      profile: { name: '', phone: '', email: '', city: '', jobIntention: '', advantage: '', avatar: '' },
      fileName: '', rawText: '', parsedBy: '', rows: [],
    });
    clearTimeout(draftTimer);
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    dirty.value = false; hasDraft.value = false; manualMode.value = false;
    customSections.value = []; customLabels.value = {};
    screening.value = null; screeningError.value = '';
    applyResume(await apiGet('/resume'));
    clearAllOpen.value = false;
    toast('已删除全部简历内容');
  } catch (e) {
    toast('删除失败：' + e.message);
  } finally {
    clearAllBusy.value = false;
  }
}

function removeSection(sec) {
  if (sec.items.length) { removingSection.value = sec; return; }
  doRemoveSection(sec.name);
}
function confirmRemoveSection() {
  if (!removingSection.value) return;
  const name = removingSection.value.name;
  removingSection.value = null;
  doRemoveSection(name);
}
function doRemoveSection(name) {
  resume.rows = resume.rows.filter(r => (r.section || '其他') !== name);
  customSections.value = customSections.value.filter(n => n !== name);
  if (customLabels.value[name]) delete customLabels.value[name];
  toast('已移除板块「' + name + '」（尚未保存）');
}

/* ===== 头像选择与裁剪（仅本地草稿，保存时存 dataURL 到数据库） ===== */
const CROP_SIZE = 320;
function onAvatarPicked(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { toast('头像图片请控制在 5MB 以内'); e.target.value = ''; return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      cropImage.value = img;
      cropZoom.value = 1;
      cropX.value = 0; cropY.value = 0;
      cropImgUrl.value = String(reader.result);
      nextTick(drawCrop);
    };
    img.onerror = () => toast('图片读取失败，请换一张试试');
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
  e.target.value = '';
}
function closeCrop() {
  cropImgUrl.value = ''; cropImage.value = null;
  if (cropDrag) { window.removeEventListener('pointermove', onCropMove); window.removeEventListener('pointerup', onCropUp); cropDrag = null; }
}
function cropMetrics() {
  const img = cropImage.value;
  const base = Math.max(CROP_SIZE / img.width, CROP_SIZE / img.height) * cropZoom.value;
  return { w: img.width * base, h: img.height * base };
}
function clampCrop() {
  if (!cropImage.value) return;
  const { w, h } = cropMetrics();
  const maxX = Math.max(0, (w - CROP_SIZE) / 2), maxY = Math.max(0, (h - CROP_SIZE) / 2);
  cropX.value = Math.min(maxX, Math.max(-maxX, cropX.value));
  cropY.value = Math.min(maxY, Math.max(-maxY, cropY.value));
}
function drawCrop() {
  const cv = cropCanvas.value, img = cropImage.value;
  if (!cv || !img) return;
  clampCrop();
  const ctx = cv.getContext('2d');
  const { w, h } = cropMetrics();
  ctx.clearRect(0, 0, CROP_SIZE, CROP_SIZE);
  ctx.drawImage(img, (CROP_SIZE - w) / 2 + cropX.value, (CROP_SIZE - h) / 2 + cropY.value, w, h);
}
function onCropDown(e) {
  cropDrag = { x: e.clientX, y: e.clientY, cropX: cropX.value, cropY: cropY.value };
  window.addEventListener('pointermove', onCropMove);
  window.addEventListener('pointerup', onCropUp);
}
function onCropMove(e) {
  if (!cropDrag) return;
  cropX.value = cropDrag.cropX + (e.clientX - cropDrag.x);
  cropY.value = cropDrag.cropY + (e.clientY - cropDrag.y);
  drawCrop();
}
function onCropUp() {
  cropDrag = null;
  window.removeEventListener('pointermove', onCropMove);
  window.removeEventListener('pointerup', onCropUp);
}
function applyCrop() {
  const img = cropImage.value;
  if (!img) return;
  const out = document.createElement('canvas');
  out.width = 256; out.height = 256;
  const ctx = out.getContext('2d');
  const { w, h } = cropMetrics();
  const ratio = 256 / CROP_SIZE;
  ctx.drawImage(img, ((CROP_SIZE - w) / 2 + cropX.value) * ratio, ((CROP_SIZE - h) / 2 + cropY.value) * ratio, w * ratio, h * ratio);
  resume.profile.avatar = out.toDataURL('image/jpeg', 0.86);
  closeCrop();
  toast('头像已更新（保存全部修改后写入数据库）');
}

/* ===== Git Merge 风格文本对比（词级 LCS） ===== */
function tokenize(text) {
  return String(text || '').split(/(\s+|\n|[\u4e00-\u9fff]|[A-Za-z0-9]+|.)/).filter(t => t.length);
}
function computeDiffRows(original, optimized) {
  const a = tokenize(original);
  const b = tokenize(optimized);
  if (!a.length && !b.length) return [];
  if (a.length * b.length > 1500000) {
    return [{ type: 'change', left: original, right: optimized, del: original, add: optimized }];
  }
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ t: 'same', v: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: 'del', v: a[i] }); i++; }
    else { ops.push({ t: 'add', v: b[j] }); j++; }
  }
  while (i < m) { ops.push({ t: 'del', v: a[i++] }); }
  while (j < n) { ops.push({ t: 'add', v: b[j++] }); }

  const rows = [];
  let same = '', del = '', add = '';
  function flushSame() {
    if (same) { rows.push({ type: 'same', left: same, right: same, del: '', add: '' }); same = ''; }
  }
  function flushChange() {
    if (del || add) { rows.push({ type: 'change', left: del, right: add, del, add }); del = ''; add = ''; }
  }
  for (const op of ops) {
    if (op.t === 'same') { flushChange(); same += op.v; }
    else { flushSame(); if (op.t === 'del') del += op.v; else add += op.v; }
  }
  flushChange(); flushSame();
  return rows;
}
const diffRows = computed(() => computeDiffRows(optimizeTarget.value ? optimizeTarget.value.text : '', optimizeText.value));

const optimizeTarget = ref(null);
const optimizeLoading = ref(false);
const optimizeError = ref('');
const optimizeText = ref('');
const optimizeInfo = ref('');
const applyBusy = ref(false);
let optToken = 0;

function openOptimizeRow(row, sectionName) {
  optimizeTarget.value = { kind: 'row', row, text: row.description, section: sectionName, title: row.title };
  optimizeError.value = ''; optimizeText.value = ''; optimizeInfo.value = '';
  requestOptimize();
}
function openOptimizeProfile() {
  optimizeTarget.value = { kind: 'profile', row: null, text: profile.value.advantage, section: '个人优势 / 自我评价', title: profile.value.name || '我的简历' };
  optimizeError.value = ''; optimizeText.value = ''; optimizeInfo.value = '';
  requestOptimize();
}
function closeOptimize() {
  optToken++;
  optimizeTarget.value = null;
  optimizeLoading.value = false;
  optimizeError.value = '';
  applyBusy.value = false;
}
async function requestOptimize() {
  if (!optimizeTarget.value || optimizeLoading.value) return;
  const token = ++optToken;
  optimizeLoading.value = true; optimizeError.value = '';
  try {
    const res = await apiSend('/resume/optimize', 'POST', {
      text: optimizeTarget.value.text, section: optimizeTarget.value.section, title: optimizeTarget.value.title,
    });
    if (token !== optToken) return;
    optimizeText.value = res.optimized || '';
    optimizeInfo.value = (res.provider === 'local' ? '本地模型 ' : 'DeepSeek ') + res.model + ' · ' + res.elapsedMs + 'ms';
  } catch (e) {
    if (token !== optToken) return;
    optimizeError.value = '优化失败：' + e.message;
  } finally {
    if (token === optToken) optimizeLoading.value = false;
  }
}
function applyOptimize() {
  if (!optimizeTarget.value || !optimizeText.value.trim() || applyBusy.value) return;
  const target = optimizeTarget.value;
  if (target.kind === 'profile') {
    resume.profile.advantage = optimizeText.value;
  } else {
    target.row.description = optimizeText.value;
  }
  optToken++;
  optimizeTarget.value = null;
  applyBusy.value = false;
  toast('已应用到草稿（点击“保存全部修改”后写入数据库）');
}

function onRowDragStart(e, row) {
  dragRowId.value = row.rowId;
  try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.rowId); } catch (x) { /* ignore */ }
}
function onRowDragEnd() { dragRowId.value = ''; dragOverRowId.value = ''; dragOverSection.value = ''; }
function onRowDragOver(row) {
  if (!dragRowId.value || dragRowId.value === row.rowId) return;
  dragOverRowId.value = row.rowId;
}
function onRowDrop(targetRow) {
  const id = dragRowId.value;
  dragOverRowId.value = ''; dragOverSection.value = '';
  if (!id || id === targetRow.rowId) return;
  const fromIdx = resume.rows.findIndex(r => r.rowId === id);
  if (fromIdx < 0) return;
  const moved = resume.rows.splice(fromIdx, 1)[0];
  moved.section = targetRow.section || '其他';
  const toIdx = resume.rows.findIndex(r => r.rowId === targetRow.rowId);
  resume.rows.splice(toIdx < 0 ? resume.rows.length : toIdx, 0, moved);
  dragRowId.value = '';
  toast('已调整位置');
}
function onSectionDragOver(sec) {
  if (!dragRowId.value) return;
  if (!sec.items.some(r => r.rowId === dragRowId.value)) dragOverSection.value = sec.name;
}
function onSectionDrop(sec) {
  const id = dragRowId.value;
  dragOverSection.value = '';
  if (!id) return;
  if (sec.items.some(r => r.rowId === id)) { dragRowId.value = ''; return; }
  const fromIdx = resume.rows.findIndex(r => r.rowId === id);
  if (fromIdx < 0) return;
  const moved = resume.rows.splice(fromIdx, 1)[0];
  moved.section = sec.name;
  let lastIdx = -1;
  resume.rows.forEach((r, i) => { if ((r.section || '其他') === sec.name) lastIdx = i; });
  resume.rows.splice(lastIdx + 1, 0, moved);
  dragRowId.value = '';
  toast('已移动到「' + sec.name + '」');
}
function cycleCols(row) {
  row.cols = ((parseInt(row.cols, 10) || 1) % 3) + 1;
}

function onBeforeUnload(e) {
  if (!dirty.value) return;
  e.preventDefault();
  e.returnValue = '';
}
onMounted(() => {
  load();
  window.addEventListener('beforeunload', onBeforeUnload);
});
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (cropDrag) { window.removeEventListener('pointermove', onCropMove); window.removeEventListener('pointerup', onCropUp); }
});
</script>
