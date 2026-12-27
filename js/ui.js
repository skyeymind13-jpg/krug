import { esc } from './util.js';

const P = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  send: '<path d="M4 12l16-8-6 8 6 8-16-8z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  edit: '<path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.6"/><path d="M20 5v6h-6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>',
  book: '<path d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4z"/><path d="M17 7h2v13h-2"/>',
  notes: '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h4"/>',
  chat: '<path d="M20 12a7 7 0 0 1-7 7H8l-4 3v-5a7 7 0 0 1 3-12h6a7 7 0 0 1 7 7z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-5 4 4 3-3 4 4"/>',
  more: '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>',
  check: '<path d="M5 13l4 4L19 7"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  download: '<path d="M12 4v11M8 12l4 4 4-4"/><path d="M5 19h14"/>',
  upload: '<path d="M12 20V9M8 12l4-4 4 4"/><path d="M5 5h14"/>',
  key: '<circle cx="8" cy="12" r="4"/><path d="M12 12h8M17 12v4M20 12v3"/>',
  spark: '<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5z"/>',
  branch: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="12" cy="18" r="2"/><path d="M6 8v3a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V8M12 14v2"/>',
  play: '<path d="M8 5l11 7-11 7V5z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
  alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17v.5"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
  layers: '<path d="M12 4l9 5-9 5-9-5 9-5z"/><path d="M3 14l9 5 9-5"/>',
  save: '<path d="M5 4h11l3 3v13H5V4z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  wand: '<path d="M4 20l9-9M13 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2z"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .5l2-2a4 4 0 0 0-6-6l-1 1"/><path d="M14 11a4 4 0 0 0-6-.5l-2 2a4 4 0 0 0 6 6l1-1"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8L12 3.6z"/>',
};

export function icon(name, size = 18, cls = '') {
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}

// ---------- Тосты ----------
export function toast(msg, kind = 'info', ms = 2600) {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => {
    el.classList.remove('in');
    setTimeout(() => el.remove(), 250);
  }, ms);
}

// ---------- Модальные окна ----------
export function openModal({ title = '', body = '', footer = '', size = 'md', onClose, cls = '' }) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal modal-${size} ${cls}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h2>${esc(title)}</h2>
        <button class="icon-btn" data-close aria-label="Закрыть">${icon('x', 18)}</button>
      </div>
      <div class="modal-body"></div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  const bodyEl = overlay.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);
  document.getElementById('modal-root').appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('in'));

  // Экранная клавиатура телефона уменьшает visualViewport, а не layout viewport.
  // Подгоняем окно под видимую область, чтобы кнопки не уезжали под клавиатуру.
  const vv = window.visualViewport;
  const fitViewport = () => {
    if (!vv) return;
    overlay.style.top = vv.offsetTop + 'px';
    overlay.style.height = vv.height + 'px';
    overlay.style.bottom = 'auto';
    overlay.style.setProperty('--vvh', vv.height + 'px');
  };
  fitViewport();
  if (vv) {
    vv.addEventListener('resize', fitViewport);
    vv.addEventListener('scroll', fitViewport);
  }
  window.addEventListener('resize', fitViewport);

  const close = () => {
    overlay.classList.remove('in');
    setTimeout(() => overlay.remove(), 180);
    if (vv) {
      vv.removeEventListener('resize', fitViewport);
      vv.removeEventListener('scroll', fitViewport);
    }
    window.removeEventListener('resize', fitViewport);
    onClose?.();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) close();
  });
  return { el: overlay, body: bodyEl, close };
}

export function confirmDlg(text, { ok = 'Удалить', cancel = 'Отмена', danger = false } = {}) {
  return new Promise((res) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return false;
      settled = true;
      res(value);
      return true;
    };
    const m = openModal({
      title: 'Подтвердите',
      body: `<p class="modal-text">${esc(text)}</p>`,
      footer: `<button class="btn" data-no>${esc(cancel)}</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(ok)}</button>`,
      size: 'sm',
      onClose: () => settle(false),
    });
    m.el.querySelector('[data-no]').onclick = () => {
      if (settle(false)) m.close();
    };
    m.el.querySelector('[data-yes]').onclick = () => {
      if (settle(true)) m.close();
    };
  });
}

export function promptDlg(
  title,
  { value = '', placeholder = '', multiline = false, ok = 'Сохранить', rows = 4, hint = '', allowEmpty = false } = {}
) {
  return new Promise((res) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return false;
      settled = true;
      res(value);
      return true;
    };
    const field = multiline
      ? `<textarea class="input" rows="${Math.max(2, Number(rows) || 4)}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input class="input" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
    const body = field + (hint ? `<div class="field-hint">${esc(hint)}</div>` : '');
    const m = openModal({
      title,
      body,
      footer: `<button class="btn" data-no>Отмена</button><button class="btn btn-primary" data-yes>${esc(ok)}</button>`,
      size: 'sm',
      onClose: () => settle(null),
    });
    const input = m.el.querySelector('.input');
    setTimeout(() => input?.focus(), 60);
    const done = () => {
      const v = input.value.trim();
      if (settle(allowEmpty ? v : v || null)) m.close();
    };
    m.el.querySelector('[data-no]').onclick = () => {
      if (settle(null)) m.close();
    };
    const yesBtn = m.el.querySelector('[data-yes]');
    yesBtn.onclick = done;
    // На сенсорном экране сохраняем по касанию ещё до того, как закроется
    // экранная клавиатура и кнопка может сдвинуться под пальцем.
    yesBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      input.blur();
      done();
    });
    if (!multiline)
      input.onkeydown = (e) => {
        if (e.key === 'Enter') done();
      };
  });
}

// ---------- Контекстное меню ----------
export function contextMenu(x, y, items) {
  document.querySelectorAll('.ctx').forEach((n) => n.remove());
  const menu = document.createElement('div');
  menu.className = 'ctx';
  menu.innerHTML = items
    .filter(Boolean)
    .map(
      (it, i) =>
        `<button class="ctx-item ${it.danger ? 'danger' : ''}" data-i="${i}">${it.icon ? icon(it.icon, 16) : ''}<span>${esc(it.label)}</span></button>`
    )
    .join('');
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - r.width - 10) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - r.height - 10) + 'px';
  const close = () => {
    menu.remove();
    document.removeEventListener('pointerdown', onDoc, true);
  };
  const onDoc = (e) => {
    if (!menu.contains(e.target)) close();
  };
  setTimeout(() => document.addEventListener('pointerdown', onDoc, true), 0);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const it = items.filter(Boolean)[Number(b.dataset.i)];
    close();
    it?.onClick?.();
  });
}

export function menuButton(anchor) {
  const r = anchor.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 6 };
}
