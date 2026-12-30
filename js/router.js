import { S } from './state.js';

const subs = [];
export function onRoute(fn) {
  subs.push(fn);
}
export function parseRoute() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const parts = raw.split('/').filter(Boolean);
  return { raw, parts };
}
export function navigate(path) {
  const target = '#' + path;
  if (location.hash === target) {
    subs.forEach((f) => f(parseRoute()));
  } else {
    location.hash = path;
  }
}
export function lastChatId() {
  try {
    return localStorage.getItem('krug:lastChat') || '';
  } catch {
    return '';
  }
}
export function goToChat() {
  const id = lastChatId();
  const found = S.chats.find((c) => c.id === id && c.kind !== 'scriptwriter');
  if (found) return navigate('/chat/' + found.id);
  const last = S.chats.find((c) => c.kind !== 'scriptwriter');
  navigate(last ? '/chat/' + last.id : '/');
}
window.addEventListener('hashchange', () => subs.forEach((f) => f(parseRoute())));
