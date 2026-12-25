// Мелкие общие помощники
export const uid = (p = '') =>
  p + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7);

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function fmtTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function fmtWhen(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return fmtTime(ts);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function fmtDuration(ms) {
  if (ms == null) return '';
  if (ms < 1000) return ms + ' мс';
  return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' с';
}

export function truncate(s, n = 80) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function download(filename, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function readText(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsText(file);
  });
}

export function blobToDataURL(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

export function dataURLToBlob(url) {
  const [head, body] = String(url).split(',');
  const mime = (head.match(/data:([^;]+)/) || [])[1] || 'image/png';
  const bin = atob(body);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

export function bytesHuman(n) {
  if (n < 1024) return n + ' Б';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' КБ';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' МБ';
  return (n / 1024 / 1024 / 1024).toFixed(1) + ' ГБ';
}

// Кэш object-url для картинок, чтобы не течь памятью
const urlCache = new Map();
export function imageURL(imageId, blob) {
  if (urlCache.has(imageId)) return urlCache.get(imageId);
  const u = URL.createObjectURL(blob);
  urlCache.set(imageId, u);
  return u;
}
export function dropImageURL(imageId) {
  const u = urlCache.get(imageId);
  if (u) {
    URL.revokeObjectURL(u);
    urlCache.delete(imageId);
  }
}

export function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 220) + 'px';
}

export function scrollToBottom(el, force = false) {
  if (!el) return;
  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  if (near || force) el.scrollTop = el.scrollHeight;
}

export function safeJSON(text) {
  if (text == null) return null;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const objStart = s.indexOf('{');
  const arrStart = s.indexOf('[');
  let start = -1;
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) start = objStart;
  else if (arrStart >= 0) start = arrStart;
  if (start > 0) s = s.slice(start);
  const lastBrace = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (lastBrace >= 0) s = s.slice(0, lastBrace + 1);
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export function getPath(obj, path) {
  if (!path) return obj;
  return String(path)
    .split('.')
    .reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

export function fillTemplate(tpl, ctx) {
  return String(tpl || '').replace(/\{\{\s*([a-z]+):([^}]+)\}\}/gi, (m, kind, arg) => {
    const key = arg.trim();
    if (kind === 'draft') return ctx.draft(key) ?? m;
    if (kind === 'json') {
      const [node, ...rest] = key.split('.');
      const v = getPath(ctx.json(node), rest.join('.'));
      return v == null ? '' : String(v);
    }
    if (kind === 'input') return ctx.input ?? '';
    if (kind === 'notebook') return ctx.notebook(key) ?? m;
    return m;
  });
}
