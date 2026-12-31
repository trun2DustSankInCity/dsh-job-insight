const DEV_PORT = ['5173', '4173'].includes(location.port);
// 生产环境（含内网/局域网访问）使用同源 /api，开发服务器仍指向本机 8787
export const API_BASE = DEV_PORT ? ('http://' + (location.hostname === '::1' ? '127.0.0.1' : location.hostname) + ':8787/api') : '/api';

export async function apiGet(path, params) {
  const url = new URL(API_BASE + path, location.origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    }
  }
  const res = await fetch(url.toString());
  if (!res.ok) throw new Error('API ' + res.status);
  return res.json();
}

export async function apiSend(path, method, body) {
  const res = await fetch(API_BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error((data && (data.message || data.error)) || ('API ' + res.status));
  return data;
}

export function safeUrl(u) {
  return /^https?:\/\//i.test(u || '') ? u : '';
}

export function fmtTime(s) {
  if (!s) return '未知';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString('zh-CN', { hour12: false });
}
