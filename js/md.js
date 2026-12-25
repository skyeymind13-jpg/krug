// Разметка ответов: markdown + подсветка кода + защита от вредных вставок
const marked = window.marked;
const DOMPurify = window.DOMPurify;

if (marked) {
  marked.setOptions({ gfm: true, breaks: true, headerIds: false, mangle: false });
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function renderMD(text) {
  if (!text) return '';
  let html = '';
  try {
    html = marked ? marked.parse(String(text)) : String(text).replace(/\n/g, '<br>');
  } catch {
    html = String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  }
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'object', 'embed', 'link', 'meta'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'style'],
  });
}

export function enhanceMD(root) {
  if (!root) return;
  root.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement;
    if (pre.dataset.enhanced) return;
    pre.dataset.enhanced = '1';
    if (window.hljs) {
      try {
        window.hljs.highlightElement(code);
      } catch {}
    }
    const btn = document.createElement('button');
    btn.className = 'code-copy';
    btn.type = 'button';
    btn.textContent = 'копировать';
    btn.addEventListener('click', () => {
      navigator.clipboard?.writeText(code.textContent || '');
      btn.textContent = 'скопировано';
      setTimeout(() => (btn.textContent = 'копировать'), 1200);
    });
    pre.appendChild(btn);
  });
  root.querySelectorAll('a[href]').forEach((a) => {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });
}
