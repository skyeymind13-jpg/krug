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
window.addEventListener('hashchange', () => subs.forEach((f) => f(parseRoute())));
