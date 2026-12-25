import { S, on, createChat, saveChat, removeChat, saveFolder, removeFolder, getChat } from '../state.js';
import { icon, contextMenu, promptDlg, confirmDlg, toast, menuButton } from '../ui.js';
import { esc, fmtWhen, truncate } from '../util.js';
import { navigate, parseRoute } from '../router.js';

let filter = '';

function chatItem(c) {
  const route = parseRoute();
  const active = route.parts[0] === 'chat' && route.parts[1] === c.id;
  return `<div class="chat-item ${active ? 'active' : ''}" data-chat="${c.id}">
    <div class="chat-item-main">
      <div class="chat-item-title">${esc(c.title || 'Без названия')}</div>
      <div class="chat-item-prev">${esc(truncate(c.preview || 'пусто', 46))}</div>
    </div>
    <div class="chat-item-side">
      <span class="chat-item-time">${fmtWhen(c.updatedAt || c.createdAt)}</span>
      <button class="mini-btn" data-cmenu="${c.id}" title="Ещё">${icon('more', 16)}</button>
    </div>
  </div>`;
}

function group(title, chats, folderId) {
  if (!chats.length && folderId === null) return '';
  return `<div class="side-group">
    <div class="side-group-head">
      <span>${esc(title)}</span>
      ${folderId ? `<button class="mini-btn" data-fmenu="${folderId}">${icon('more', 15)}</button>` : ''}
    </div>
    ${chats.map(chatItem).join('') || '<div class="side-empty">пока пусто</div>'}
  </div>`;
}

export function renderSidebar() {
  const el = document.getElementById('sidebar');
  const q = filter.trim().toLowerCase();
  const visible = (c) => !q || (c.title || '').toLowerCase().includes(q) || (c.preview || '').toLowerCase().includes(q);
  const chats = S.chats.filter(visible);
  const byFolder = (fid) => chats.filter((c) => (c.folderId || null) === fid);
  const route = parseRoute();
  const navActive = (name) => (route.parts[0] === name ? 'active' : '');

  el.innerHTML = `
    <div class="side-head">
      <div class="brand"><span class="brand-mark">${icon('chat', 18)}</span><span>Круг</span></div>
      <button class="icon-btn" id="new-chat" title="Новый чат">${icon('plus', 20)}</button>
    </div>
    <div class="side-search">
      ${icon('search', 16)}
      <input id="side-search" placeholder="Поиск по чатам" value="${esc(filter)}">
    </div>
    <div class="side-list">
      ${group('Без папки', byFolder(null), null)}
      ${S.folders.map((f) => group(f.name, byFolder(f.id), f.id)).join('')}
      <button class="side-add-folder" id="add-folder">${icon('plus', 15)} Папка</button>
    </div>
    ${(() => {
      const last = S.settings.lastExportAt || 0;
      const days = Math.floor((Date.now() - last) / 86400000);
      const need = S.chats.length && (!last || days >= 14);
      return need
        ? `<button class="side-backup" id="backup-nudge">${icon('download', 15)}<span>${last ? 'Копия не сохранена ' + days + ' дн.' : 'Сохраните резервную копию'}</span></button>`
        : '';
    })()}
    <nav class="side-foot">
      <button class="nav-btn ${navActive('blocks')}" data-nav="/blocks">${icon('book', 18)}<span>Блоки</span></button>
      <button class="nav-btn ${navActive('notebooks')}" data-nav="/notebooks">${icon('notes', 18)}<span>Блокноты</span></button>
      <button class="nav-btn ${navActive('settings')}" data-nav="/settings">${icon('settings', 18)}<span>Настройки</span></button>
    </nav>`;

  el.querySelector('#new-chat').onclick = async () => {
    const c = await createChat({ title: 'Новый чат' });
    navigate('/chat/' + c.id);
  };
  el.querySelector('#add-folder').onclick = async () => {
    const name = await promptDlg('Новая папка', { placeholder: 'Например: Игры' });
    if (name) await saveFolder({ name });
  };
  const search = el.querySelector('#side-search');
  search.oninput = () => {
    filter = search.value;
    const pos = search.selectionStart;
    renderSidebar();
    const again = document.getElementById('side-search');
    again.focus();
    again.setSelectionRange(pos, pos);
  };
  el.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => navigate(b.dataset.nav)));
  const nudge = el.querySelector('#backup-nudge');
  if (nudge) nudge.onclick = () => navigate('/settings');
  el.querySelectorAll('[data-chat]').forEach((item) => {
    item.onclick = (e) => {
      if (e.target.closest('[data-cmenu]')) return;
      navigate('/chat/' + item.dataset.chat);
      document.body.classList.remove('drawer-open');
    };
  });
  el.querySelectorAll('[data-cmenu]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const c = getChat(btn.dataset.cmenu);
      const { x, y } = menuButton(btn);
      contextMenu(x, y, [
        { label: 'Переименовать', icon: 'edit', onClick: () => renameChat(c) },
        { label: 'Папка…', icon: 'folder', onClick: () => moveChat(c) },
        { label: 'Удалить', icon: 'trash', danger: true, onClick: () => deleteChat(c) },
      ]);
    };
  });
  el.querySelectorAll('[data-fmenu]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const f = S.folders.find((x) => x.id === btn.dataset.fmenu);
      const { x, y } = menuButton(btn);
      contextMenu(x, y, [
        {
          label: 'Переименовать',
          icon: 'edit',
          onClick: async () => {
            const name = await promptDlg('Название папки', { value: f.name });
            if (name) await saveFolder({ ...f, name });
          },
        },
        {
          label: 'Удалить папку',
          icon: 'trash',
          danger: true,
          onClick: async () => {
            if (await confirmDlg(`Удалить папку «${f.name}»? Чаты останутся, просто без папки.`))
              await removeFolder(f.id);
          },
        },
      ]);
    };
  });
}

export async function renameChat(c) {
  const title = await promptDlg('Название чата', { value: c.title });
  if (title) await saveChat({ ...c, title, updatedAt: Date.now() });
}
export async function moveChat(c) {
  const items = [
    { label: 'Без папки', icon: 'folder', onClick: () => saveChat({ ...c, folderId: null }) },
    ...S.folders.map((f) => ({ label: f.name, icon: 'folder', onClick: () => saveChat({ ...c, folderId: f.id }) })),
    {
      label: '+ Новая папка…',
      icon: 'plus',
      onClick: async () => {
        const name = await promptDlg('Новая папка', { placeholder: 'Например: Работа' });
        if (!name) return;
        const f = await saveFolder({ name });
        await saveChat({ ...c, folderId: f.id });
      },
    },
  ];
  const r = document.querySelector('.chat-item.active')?.getBoundingClientRect();
  contextMenu(r ? r.right - 220 : 200, r ? r.top + 20 : 100, items);
}
export async function deleteChat(c) {
  if (!(await confirmDlg(`Удалить чат «${c.title}» со всей перепиской? Это нельзя отменить.`, { danger: true })))
    return;
  await removeChat(c.id);
  toast('Чат удалён');
  if (parseRoute().parts[1] === c.id) navigate('/');
}

export function initSidebar() {
  renderSidebar();
  on('chats', renderSidebar);
  on('folders', renderSidebar);
}
