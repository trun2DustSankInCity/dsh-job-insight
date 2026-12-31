import { apiGet } from './api';

// 初始化向导的一次性确认状态：每个页面生命周期只向后端确认一次，成功后缓存为已确认。
let confirmedCache = null;
let pending = null;

export async function isSetupConfirmed() {
  if (confirmedCache === true) return true;
  if (pending) return pending;
  pending = (async () => {
    try {
      const res = await apiGet('/setup/state');
      confirmedCache = !!(res && res.setupConfirmed);
      return confirmedCache;
    } catch (e) {
      // 接口临时不可用时不要阻塞门户访问，交由页面自身处理错误提示。
      return true;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

export function markSetupConfirmed() {
  confirmedCache = true;
}

export function clearSetupConfirmedCache() {
  confirmedCache = null;
}
