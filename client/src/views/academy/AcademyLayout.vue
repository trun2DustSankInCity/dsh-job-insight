<template>
  <div class="academy-layout">
    <div class="page-head academy-head">
      <div>
        <h1>能力学院</h1>
        <p>按目标岗位学习基础知识、刷面试笔试题；学习范围结合公开资料、岗位学习路线与开源资源，能力水平随练习动态更新</p>
      </div>
      <div class="academy-disclaimer">AI 整理自公开来源，仅供学习参考</div>
    </div>

    <nav class="academy-tabs" aria-label="能力学院导航">
      <router-link
        v-for="t in tabs"
        :key="t.key"
        :to="t.to"
        class="academy-tab"
        :class="{ active: isActive(t.key) }"
        :aria-current="isActive(t.key) ? 'page' : undefined"
      >
        <span class="academy-tab-dot" aria-hidden="true"></span>{{ t.label }}
      </router-link>
    </nav>

    <div class="academy-view">
      <router-view />
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import '../../academy.css';

const route = useRoute();

const tabs = [
  { key: 'overview', label: '能力总览', to: '/academy' },
  { key: 'courses', label: '课程学习', to: '/academy/courses' },
  { key: 'practice', label: '刷题练习', to: '/academy/practice' },
  { key: 'library', label: '内容管理', to: '/academy/library' },
  { key: 'reports', label: '每周评语', to: '/academy/reports' },
];

const normPath = computed(() => {
  const p = route.path || '/';
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
});

function isActive(key) {
  const p = normPath.value;
  if (key === 'overview') return p === '/academy';
  if (key === 'courses') return p === '/academy/courses' || p.startsWith('/academy/courses/');
  return p === '/academy/' + key || p.startsWith('/academy/' + key + '/');
}
</script>
