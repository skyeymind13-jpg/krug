import {
  S,
  on,
  createChat,
  saveChat,
  removeChat,
  saveFolder,
  removeFolder,
  getChat,
  chatParentId,
  chatRoot,
  detachChat,
  moveChatTreeToFolder,
} from '../state.js';
import { icon, contextMenu, promptDlg, confirmDlg, toast, menuButton } from '../ui.js';
import { esc, fmtWhen, truncate } from '../util.js';
import { navigate, parseRoute } from '../router.js';

let filter = '';
const collapsed = new Set();

function chatItem(c, { hasChildren = false, open = true, isChild = false } = {}) {
  const route = parseRoute();
  const active = route.parts[0] === 'chat' && route.parts[1] === c.id;
  return `<div class="chat-item ${active ? 'active' : ''}" data-chat="${c.id}">
    ${
      hasChildren
        ? `<button type="button" class="tree-toggle ${open ? 'open' : ''}" data-toggle="${c.id}" aria-expanded="${open}" title="${open ? 'Свернуть ветку' : 'Развернуть ветку'}">${icon('chevron', 14, 'tree-chev')}</button>`
        : ''
    }
    <div class="chat-item-main">
      <div class="chat-item-title">${esc(c.title || 'Без названия')}</div>
      <div class="chat-item-prev">${esc(truncate(c.preview || 'пусто', 46))}</div>
    </div>
    <div class="chat-item-side">
      ${
        isChild
          ? `<button type="button" class="mini-btn chat-star" data-star="${c.id}" title="Вынести чат из ветки в отдельный чат вместе с дочерними" aria-label="Вынести чат из ветки в отдельный чат">${icon('star', 15)}</button>`
          : ''
      }
      <span class="chat-item-time">${fmtWhen(c.updatedAt || c.createdAt)}</span>
      <button type="button" class="mini-btn" data-cmenu="${c.id}" title="Ещё">${icon('more', 16)}</button>
    </div>
  </div>`;
}

function treeNode(c, byParent, visited) {
  if (visited.has(c.id)) return '';
  visited.add(c.id);
  const kids = (byParent.get(c.id) || []).filter((k) => !visited.has(k.id));
  const hasChildren = kids.length > 0;
  const open = hasChildren && !collapsed.has(c.id);
  return (
    chatItem(c, { hasChildren, open, isChild: !!chatParentId(c) }) +
    (open ? `<div class="chat-children">${kids.map((k) => treeNode(k, byParent, visited)).join('')}</div>` : '')
  );
}

function group(title, chats, folderId, renderChat) {
  if (!chats.length && folderId === null) return '';
  return `<div class="side-group">
    <div class="side-group-head">
      <span>${esc(title)}</span>
      ${folderId ? `<button class="mini-btn" data-fmenu="${folderId}">${icon('more', 15)}</button>` : ''}
    </div>
    ${chats.map(renderChat).join('') || '<div class="side-empty">пока пусто</div>'}
  </div>`;
}

export function renderSidebar() {
  const el = document.getElementById('sidebar');
  if (!el) return;
  const chats = S.chats.filter((c) => c.kind !== 'scriptwriter');
  const q = filter.trim().toLowerCase();
  const visible = (c) => !q || (c.title || '').toLowerCase().includes(q) || (c.preview || '').toLowerCase().includes(q);
  const route = parseRoute();
  const navActive = (name) => (route.parts[0] === name ? 'active' : '');
  const byParent = new Map();
  const roots = [];
  for (const c of chats) {
    const pid = chatParentId(c);
    if (pid) {
      if (!byParent.has(pid)) byParent.set(pid, []);
      byParent.get(pid).push(c);
    } else {
      roots.push(c);
    }
  }
  const filtered = q ? chats.filter(visible) : null;
  const folderOf = (c) => chatRoot(c)?.folderId || null;
  const chatsInFolder = (fid) =>
    filtered ? filtered.filter((c) => folderOf(c) === fid) : roots.filter((c) => (c.folderId || null) === fid);
  const visited = new Set();
  const renderChat = (c) =>
    filtered ? chatItem(c, { isChild: !!chatParentId(c) }) : treeNode(c, byParent, visited);
  const groupHtml = (title, folderId) => group(title, chatsInFolder(folderId), folderId, renderChat);

  const oldList = el.querySelector('.side-list');
  const keepScroll = oldList ? oldList.scrollTop : 0;

  el.innerHTML = `
    <div class="side-head">
      <div class="brand"><span class="brand-mark">${icon('chat', 18)}</span><span>SamsaraRPG</span></div>
      <button class="icon-btn" id="new-chat" title="Новый чат">${icon('plus', 20)}</button>
    </div>
    <div class="side-search">
      ${icon('search', 16)}
      <input id="side-search" placeholder="Поиск по чатам" value="${esc(filter)}">
    </div>
    ${
      chats.length
        ? `<button type="button" class="side-continue" id="continue-chat" title="Открыть самый недавний чат">${icon('play', 16)}<span>Продолжить</span></button>`
        : ''
    }
    <div class="side-list">
      ${groupHtml('Без папки', null)}
      ${S.folders.map((f) => groupHtml(f.name, f.id)).join('')}
      <button class="side-add-folder" id="add-folder">${icon('plus', 15)} Папка</button>
    </div>
    ${(() => {
      const last = S.settings.lastExportAt || 0;
      const days = Math.floor((Date.now() - last) / 86400000);
      const need = chats.length && (!last || days >= 14);
      return need
        ? `<button class="side-backup" id="backup-nudge">${icon('download', 15)}<span>${last ? 'Копия не сохранена ' + days + ' дн.' : 'Сохраните резервную копию'}</span></button>`
        : '';
    })()}
    <nav class="side-foot">
      <button class="nav-btn ${navActive('blocks')}" data-nav="/blocks">${icon('book', 18)}<span>Блоки</span></button>
      <button class="nav-btn ${navActive('notebooks')}" data-nav="/notebooks">${icon('notes', 18)}<span>Блокноты</span></button>
      <button class="nav-btn ${navActive('imgtest')}" data-nav="/imgtest">${icon('image', 18)}<span>Тест картинок</span></button>
      <button class="nav-btn ${navActive('settings')}" data-nav="/settings">${icon('settings', 18)}<span>Настройки</span></button>
    </nav>`;

  const list = el.querySelector('.side-list');
  if (list) list.scrollTop = keepScroll;

  el.querySelector('#new-chat').onclick = async () => {
    const c = await createChat({ title: 'Новый чат' });
    navigate('/chat/' + c.id);
  };
  el.querySelector('#continue-chat')?.addEventListener('click', () => {
    const last = chats[0];
    if (!last) return;
    navigate('/chat/' + last.id);
    document.body.classList.remove('drawer-open');
  });
  el.querySelector('#add-folder').onclick = async () => {
    const name = await promptDlg('Новая папка', { placeholder: 'Например: Игры' });
    if (name) await saveFolder({ name });
  };
  const search = el.querySelector('#side-search');
  search.oninput = () => {
    filter = search.value;
    const pos = search.selectionStart;
    const scrollBox = el.querySelector('.side-list');
    if (scrollBox) scrollBox.scrollTop = 0;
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
      if (e.target.closest('[data-cmenu], [data-star], [data-toggle]')) return;
      navigate('/chat/' + item.dataset.chat);
      document.body.classList.remove('drawer-open');
    };
  });
  el.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggle;
      if (collapsed.has(id)) collapsed.delete(id);
      else collapsed.add(id);
      renderSidebar();
    };
  });
  el.querySelectorAll('[data-star]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const rec = await detachChat(btn.dataset.star);
      if (rec) toast('Ветка вынесена в отдельный чат');
    };
  });
  el.querySelectorAll('[data-cmenu]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const c = getChat(btn.dataset.cmenu);
      const { x, y } = menuButton(btn);
      const items = [
        { label: 'Переименовать', icon: 'edit', onClick: () => renameChat(c) },
        // Папка у дочернего чата определяется родителем; переносить его отдельно некуда.
        ...(chatParentId(c) ? [] : [{ label: 'Папка…', icon: 'folder', onClick: () => moveChat(c) }]),
        { label: 'Удалить', icon: 'trash', danger: true, onClick: () => deleteChat(c) },
      ];
      contextMenu(x, y, items);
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
    { label: 'Без папки', icon: 'folder', onClick: () => moveChatTreeToFolder(c.id, null) },
    ...S.folders.map((f) => ({ label: f.name, icon: 'folder', onClick: () => moveChatTreeToFolder(c.id, f.id) })),
    {
      label: '+ Новая папка…',
      icon: 'plus',
      onClick: async () => {
        const name = await promptDlg('Новая папка', { placeholder: 'Например: Работа' });
        if (!name) return;
        const f = await saveFolder({ name });
        await moveChatTreeToFolder(c.id, f.id);
      },
    },
  ];
  const r = document.querySelector('.chat-item.active')?.getBoundingClientRect();
  contextMenu(r ? r.right - 220 : 200, r ? r.top + 20 : 100, items);
}
export async function deleteChat(c) {
  const hasChildren = S.chats.some((x) => x.parentId === c.id);
  const tail = hasChildren ? ' Дочерние ветки останутся отдельными чатами.' : '';
  if (!(await confirmDlg(`Удалить чат «${c.title}» со всей перепиской? Это нельзя отменить.${tail}`, { danger: true }))) return;
  await removeChat(c.id);
  toast('Чат удалён');
  if (parseRoute().parts[1] === c.id) navigate('/');
}

function expandPathTo(chatId) {
  let cur = chatId ? getChat(chatId) : null;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const pid = chatParentId(cur);
    if (!pid) break;
    collapsed.delete(pid);
    cur = getChat(pid);
  }
}

export function initSidebar() {
  const initial = parseRoute();
  expandPathTo(initial.parts[0] === 'chat' ? initial.parts[1] : null);
  renderSidebar();
  on('chats', renderSidebar);
  on('folders', renderSidebar);
  window.addEventListener('hashchange', () => {
    const route = parseRoute();
    expandPathTo(route.parts[0] === 'chat' ? route.parts[1] : null);
    renderSidebar();
  });
}
