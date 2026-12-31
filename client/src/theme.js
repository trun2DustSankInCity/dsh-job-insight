import { ref } from 'vue';

// 公开版只保留经典蓝主题。
export const THEMES = [
  { id: 'blue', name: '经典蓝', loader: 'classic', brand: '职' },
];
export const DEFAULT_THEME = 'blue';
const STORAGE_KEY = 'jobinsight-theme';
export const theme = ref(DEFAULT_THEME);

export function applyTheme(id) {
  const valid = THEMES.some(t => t.id === id) ? id : DEFAULT_THEME;
  theme.value = valid;
  document.documentElement.setAttribute('data-theme', valid);
  // Element Plus 暗色模式（本项目整体为深色界面）
  document.documentElement.classList.add('dark');
  try { localStorage.setItem(STORAGE_KEY, valid); } catch (e) { /* ignore */ }
}

export function initTheme() {
  let saved = DEFAULT_THEME;
  try { saved = localStorage.getItem(STORAGE_KEY) || DEFAULT_THEME; } catch (e) { /* ignore */ }
  applyTheme(saved);
}

export function themeMeta(id) {
  return THEMES.find(t => t.id === (id || theme.value)) || THEMES[0];
}
