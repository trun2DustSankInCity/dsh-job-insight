<template>
  <div class="app-shell">
    <header class="app-header">
      <router-link class="brand" to="/">
        <div class="brand-mark">职</div>
        <div class="brand-text">
          <strong>职业信息洞察</strong>
          <span>Job Insight Portal</span>
        </div>
      </router-link>
      <el-menu class="top-menu" mode="horizontal" :default-active="activeMenu" router :ellipsis="false" background-color="transparent" text-color="var(--muted)" active-text-color="var(--accent)">
        <el-menu-item index="/">数据总览</el-menu-item>
        <el-menu-item index="/resume">我的简历</el-menu-item>
        <el-menu-item index="/jobs">职位卡片</el-menu-item>
        <el-menu-item index="/table">职位表格</el-menu-item>
        <el-menu-item index="/applied">我的投递</el-menu-item>
        <el-menu-item index="/verify">人工核验</el-menu-item>
        <el-menu-item index="/academy">能力学院</el-menu-item>
      </el-menu>
      <div class="header-right"></div>
    </header>
    <main class="app-main">
      <router-view />
    </main>
    <footer class="app-footer">数据来源：本地职业数据库 · 招聘信息仅供参考，请以原始招聘页面为准</footer>
    <button v-if="showBackTop" class="back-to-top" title="回到顶部" @click="backToTop">
      <svg class="backtop-tri" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5 L21.5 19.5 H2.5 Z" fill="currentColor" /></svg>
      <span>顶部</span>
    </button>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { apiGet } from './api';

const route = useRoute();
const activeMenu = computed(() => route.path.startsWith('/academy') ? '/academy' : route.path);
const showBackTop = ref(false);
function onScroll() { showBackTop.value = window.scrollY > 280; }
function backToTop() { window.scrollTo({ top: 0, behavior: 'smooth' }); }
onMounted(async () => {
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  try {
    const st = await apiGet('/collection/status');
    if (st && st.consent && !st.hasResume) ElMessage.warning({ message: '尚未保存简历，后台职业信息获取已暂停，请先到「我的简历」上传并保存。', duration: 6000, showClose: true });
  } catch (e) { /* ignore */ }
});
onBeforeUnmount(() => { window.removeEventListener('scroll', onScroll); });
</script>
