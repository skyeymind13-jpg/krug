import {
  S,
  getChat,
  loadMessages,
  messagesOf,
  addMessage,
  updateMessage,
  removeMessage,
  clearChatMessages,
  saveChat,
  chainForChat,
  saveChain,
  defaultKey,
  removeChain,
  ensureNotebook,
  on,
} from '../state.js';
import { streamChat, keyLabel } from '../providers.js';
import { runChain, templates } from '../chain.js';
import { renderMD, enhanceMD } from '../md.js';
import {
  esc,
  fmtTime,
  fmtDuration,
  autoGrow,
  scrollToBottom,
  uid,
  imageURL,
  truncate,
  download,
} from '../util.js';
import { icon, toast, openModal, confirmDlg, promptDlg, contextMenu, menuButton } from '../ui.js';
import { navigate } from '../router.js';
import { renameChat, deleteChat, moveChat } from './sidebar.js';
import { put as dbPut, get as dbGet, del as dbDel } from '../db.js';

let unsubs = [];
let current = null; // { chatId, controller, streaming }
let pendingImages = [];

function cleanup() {
  unsubs.forEach((f) => f());
  unsubs = [];
  if (current?.controller) {
    try {
      current.controller.abort();
    } catch {}
  }
  current = null;
  pendingImages = [];
}

export async function renderChat(root, chatId) {
  cleanup();
  const chat = getChat(chatId);
  if (!chat) {
    root.innerHTML = `<div class="empty"><h2>Чат не найден</h2><button class="btn" onclick="location.hash='/'">На главную</button></div>`;
    return;
  }
  await loadMessages(chatId);
  current = { chatId, controller: null, streaming: false };

  const chain = chainForChat(chatId);
  const blocksCount = (chat.blockIds || []).length;
  root.innerHTML = `
    <div class="chat-screen">
      <header class="chat-head">
        <button class="icon-btn only-mobile" id="open-drawer" title="Меню">${icon('menu', 20)}</button>
        <div class="chat-head-main">
          <button class="chat-title" id="chat-title">${esc(chat.title)}</button>
          <div class="chat-sub">
            ${chain ? `Цепочка «${esc(chain.name)}»` : 'Обычный ответ'}
            ${blocksCount ? ` · блоков: ${blocksCount}` : ''}
          </div>
        </div>
        <div class="chat-head-actions">
          <button class="pill" id="blocks-btn" title="Системные блоки">${icon('layers', 16)}<span class="pill-txt">Блоки</span>${blocksCount ? `<span class="badge">${blocksCount}</span>` : ''}</button>
          <button class="pill" id="chain-btn" title="Цепочка шагов">${icon('branch', 16)}<span class="pill-txt">${chain ? 'Цепочка' : 'Цепочка'}</span></button>
          <button class="icon-btn" id="chat-menu" title="Ещё">${icon('more', 20)}</button>
        </div>
      </header>
      <div class="msgs" id="msgs"></div>
      <div class="composer-wrap">
        <div id="chain-status" class="chain-status hidden"></div>
        <div class="attachments" id="attachments"></div>
        <form class="composer" id="composer">
          <button type="button" class="icon-btn" id="attach-btn" title="Прикрепить картинку">${icon('image', 20)}</button>
          <textarea id="input" rows="1" placeholder="Напишите сообщение…"></textarea>
          <button type="submit" class="send-btn" id="send-btn" title="Отправить">${icon('send', 18)}</button>
        </form>
        <div class="composer-hint">Enter — отправить · Shift+Enter — новая строка</div>
        <input type="file" id="file-input" accept="image/*" hidden multiple>
      </div>
    </div>`;

  bind(root, chat);
  renderMessages(true);
  enhanceAll();
  scrollToBottom(root.querySelector('#msgs'), true);

  unsubs.push(
    on('messages', (cid) => {
      if (cid !== chatId || current?.streaming) return;
      renderMessages();
      enhanceAll();
      scrollToBottom(root.querySelector('#msgs'));
    }),
    on('chats', () => {
      const c = getChat(chatId);
      if (!c) return;
      const t = root.querySelector('#chat-title');
      if (t) t.textContent = c.title;
    })
  );
}

function bind(root, chat) {
  const chatId = chat.id;
  root.querySelector('#open-drawer').onclick = () => document.body.classList.toggle('drawer-open');
  root.querySelector('#chat-title').onclick = () => renameChat(getChat(chatId));
  root.querySelector('#chat-menu').onclick = (e) => chatMenu(e.currentTarget, chatId);
  root.querySelector('#blocks-btn').onclick = () => openBlocks(chatId);
  root.querySelector('#chain-btn').onclick = () => openChainMenu(chatId);

  const form = root.querySelector('#composer');
  const input = root.querySelector('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(chatId);
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send(chatId);
  });
  root.querySelector('#attach-btn').onclick = () => root.querySelector('#file-input').click();
  root.querySelector('#file-input').onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) await attachFile(f);
    e.target.value = '';
    paintAttachments(root);
  };
  root.querySelector('#send-btn').onclick = (e) => {
    if (current?.streaming) {
      e.preventDefault();
      stop();
    }
  };
  root.querySelector('#msgs').addEventListener('click', (e) => messageAction(e, chatId));
}

function paintAttachments(root) {
  const box = root.querySelector('#attachments');
  if (!box) return;
  box.innerHTML = pendingImages
    .map(
      (a) => `<div class="att" data-att="${a.id}">
        <img src="${a.url}" alt="">
        <button class="att-x" data-rm="${a.id}" title="Убрать">${icon('x', 14)}</button>
      </div>`
    )
    .join('');
  box.querySelectorAll('[data-rm]').forEach((b) => {
    b.onclick = () => {
      pendingImages = pendingImages.filter((x) => x.id !== b.dataset.rm);
      paintAttachments(root);
    };
  });
  box.classList.toggle('has', pendingImages.length > 0);
}

async function attachFile(file) {
  const id = uid('img_');
  const blob = file.slice(0, file.size, file.type);
  await dbPut('images', { id, blob, mime: file.type, createdAt: Date.now(), source: 'user' });
  pendingImages.push({ id, url: URL.createObjectURL(blob) });
}

function messageHTML(m) {
  const isUser = m.role === 'user';
  const imgs = (m.images || []).map((id) => `<div class="msg-img" data-img="${id}"><span class="img-load">картинка…</span></div>`).join('');
  const trace = m.trace || null;
  const draftsBtn = trace?.length
    ? `<button class="chip-btn" data-drafts="${m.id}">${icon('eye', 14)} черновики · ${trace.length}</button>`
    : '';
  const chainChip = m.chainName && !trace ? `<span class="chip plain">${esc(m.chainName)}</span>` : '';
  const reasoning = m.reasoning
    ? `<details class="reasoning"><summary>размышления модели</summary><div class="md">${renderMD(m.reasoning)}</div></details>`
    : '';
  return `<div class="msg ${isUser ? 'msg-user' : 'msg-ai'} ${m.error ? 'msg-error' : ''}" data-id="${m.id}">
    <div class="msg-top">
      <span class="msg-role">${isUser ? 'вы' : 'ии'}</span>
      <span class="msg-time">${fmtTime(m.createdAt)}</span>
      ${draftsBtn}${chainChip}
    </div>
    ${reasoning}
    <div class="msg-body md">${m.error ? '' : renderMD(m.content)}</div>
    ${m.error ? `<div class="msg-errbox">${icon('alert', 16)}<div>${esc(m.error)}</div></div>` : ''}
    ${imgs}
    <div class="msg-actions">
      <button class="mini-btn" data-act="copy" title="Копировать">${icon('copy', 15)}</button>
      <button class="mini-btn" data-act="edit" title="Изменить">${icon('edit', 15)}</button>
      ${isUser ? '' : `<button class="mini-btn" data-act="regen" title="Сгенерировать заново">${icon('refresh', 15)}</button>`}
      <button class="mini-btn danger" data-act="del" title="Удалить">${icon('trash', 15)}</button>
    </div>
  </div>`;
}

function renderMessages(scroll = false) {
  const box = document.querySelector('#msgs');
  if (!box || !current) return;
  const list = messagesOf(current.chatId);
  box.innerHTML =
    list.map(messageHTML).join('') ||
    `<div class="chat-empty">
      <div class="chat-empty-icon">${icon('spark', 26)}</div>
      <p>Напишите первое сообщение — история сохранится на этом устройстве.</p>
    </div>`;
  loadImages();
  if (scroll) scrollToBottom(box, true);
}

async function loadImages() {
  const nodes = document.querySelectorAll('[data-img]');
  for (const n of nodes) {
    if (n.dataset.done) continue;
    n.dataset.done = '1';
    const img = await dbGet('images', n.dataset.img);
    if (!img) {
      n.innerHTML = '<span class="img-load">картинка не найдена</span>';
      continue;
    }
    const url = imageURL(img.id, img.blob);
    n.innerHTML = `<img src="${url}" alt="" loading="lazy">`;
    n.onclick = () => window.open(url, '_blank');
  }
}

function enhanceAll() {
  document.querySelectorAll('#msgs .msg-body').forEach((el) => enhanceMD(el));
}

async function messageAction(e, chatId) {
  const btn = e.target.closest('[data-act]');
  const draftsBtn = e.target.closest('[data-drafts]');
  const msgEl = e.target.closest('.msg');
  if (!msgEl) return;
  const id = msgEl.dataset.id;
  const msg = messagesOf(chatId).find((m) => m.id === id);
  if (!msg) return;

  if (draftsBtn) return openDrafts(msg);

  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'copy') {
    await navigator.clipboard?.writeText(msg.content || '');
    toast('Скопировано');
  }
  if (act === 'edit') {
    const text = await promptDlg('Изменить сообщение', { value: msg.content, multiline: true });
    if (text == null) return;
    await updateMessage(id, chatId, { content: text, error: null });
    if (msg.role === 'user') {
      const list = messagesOf(chatId);
      const i = list.findIndex((m) => m.id === id);
      const next = list[i + 1];
      if (next && next.role === 'assistant') await regenerate(next, chatId);
    }
  }
  if (act === 'regen') await regenerate(msg, chatId);
  if (act === 'del') {
    if (!(await confirmDlg('Удалить это сообщение?', { danger: true }))) return;
    await removeMessage(id, chatId);
  }
}

function openDrafts(msg) {
  const rows = (msg.trace || [])
    .map((t) => {
      const statusMap = { ok: 'готово', skip: 'пропущено', error: 'ошибка' };
      const meta = [statusMap[t.status] || t.status, t.ms ? fmtDuration(t.ms) : ''].filter(Boolean).join(' · ');
      const img = t.imageId ? `<div class="draft-img" data-draft-img="${t.imageId}"></div>` : '';
      const json = t.json ? `<details class="draft-json"><summary>данные (JSON)</summary><pre>${esc(JSON.stringify(t.json, null, 2))}</pre></details>` : '';
      return `<div class="draft ${t.status}">
        <div class="draft-head"><b>${esc(t.name || 'шаг')}</b><span class="draft-meta">${meta}</span></div>
        ${t.reason ? `<div class="draft-reason">${esc(t.reason)}</div>` : ''}
        ${t.error ? `<div class="msg-errbox">${esc(t.error)}</div>` : ''}
        ${t.content ? `<div class="md draft-body">${renderMD(t.content)}</div>` : ''}
        ${img}${json}
      </div>`;
    })
    .join('');
  const m = openModal({
    title: 'Черновики цепочки',
    body: `<div class="drafts">${rows || '<p class="muted">Пусто</p>'}</div>`,
    size: 'lg',
  });
  m.body.querySelectorAll('.md').forEach((el) => enhanceMD(el));
  m.body.querySelectorAll('[data-draft-img]').forEach(async (n) => {
    const img = await dbGet('images', n.dataset.draftImg);
    if (!img) return;
    const url = imageURL(img.id, img.blob);
    n.innerHTML = `<img src="${url}" alt="">`;
  });
}

// ---------- Отправка ----------
async function send(chatId) {
  if (current?.streaming) return;
  const input = document.querySelector('#input');
  const text = input.value.trim();
  if (!text) return;
  const chat = getChat(chatId);
  const chain = chainForChat(chatId);
  if (!defaultKey()) {
    toast('Сначала добавьте ключ в настройках', 'warn');
    navigate('/settings');
    return;
  }
  const imageIds = pendingImages.map((p) => p.id);
  pendingImages = [];
  paintAttachments(document);
  input.value = '';
  autoGrow(input);
  const user = await addMessage({ chatId, role: 'user', content: text, images: imageIds });
  renderMessages();
  enhanceAll();
  scrollToBottom(document.querySelector('#msgs'), true);
  if (chat.title === 'Новый чат' && !(chat.blockIds || []).length) {
    await saveChat({ ...chat, title: truncate(text, 40) });
  }
  if (chain) await runWithChain(chatId, text, chain);
  else await runPlain(chatId, text);
}

function setBusy(on) {
  if (!current) return;
  current.streaming = on;
  const btn = document.querySelector('#send-btn');
  const status = document.querySelector('#chain-status');
  if (btn) {
    btn.classList.toggle('stop', on);
    btn.innerHTML = on ? icon('stop', 18) : icon('send', 18);
    btn.title = on ? 'Остановить' : 'Отправить';
  }
  if (status && !on) status.classList.add('hidden');
}

function stop() {
  if (current?.controller) current.controller.abort();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function systemText(chat) {
  return S.blocks
    .filter((b) => (chat.blockIds || []).includes(b.id))
    .map((b) => `### ${b.name}\n${b.content}`)
    .join('\n\n');
}

async function runPlain(chatId, text) {
  const chat = getChat(chatId);
  const list = messagesOf(chatId);
  const history = list.slice(0, -1);
  const limit = Number(S.settings.historyLimit) || 12;
  const sys = systemText(chat);
  const messages = [];
  if (sys) messages.push({ role: 'system', content: sys });
  for (const m of history.slice(-limit)) messages.push({ role: m.role, content: m.content });
  messages.push({ role: 'user', content: text });
  const key = defaultKey();
  await generate(chatId, { messages, key, chainName: null });
}

async function generate(chatId, { messages, key, chainName }) {
  setBusy(true);
  const controller = new AbortController();
  current.controller = controller;
  let assistant;
  try {
    assistant = await addMessage({ chatId, role: 'assistant', content: '', chainName });
    renderMessages();
    const bodyEl = () => document.querySelector(`[data-id="${assistant.id}"] .msg-body`);
    const stopBar = document.querySelector('#chain-status');
    if (stopBar) {
      stopBar.classList.remove('hidden');
      stopBar.innerHTML = `<span class="spin"></span> ${esc(keyLabel(key))} думает…`;
    }
    let acc = '';
    let lastPaint = 0;
    const r = await streamChat({
      key,
      messages,
      signal: controller.signal,
      onDelta: ({ content }) => {
        if (!content) return;
        acc += content;
        const el = bodyEl();
        if (el) {
          el.textContent = acc;
          const now = performance.now();
          if (now - lastPaint > 90) {
            lastPaint = now;
            scrollToBottom(document.querySelector('#msgs'));
          }
        }
      },
    });
    if (!r.content && !acc) throw new Error('Сервис вернул пустой ответ.');
    await updateMessage(assistant.id, chatId, { content: r.content || acc, reasoning: r.reasoning || '' });
  } catch (e) {
    const aborted = e.name === 'AbortError' || controller.signal.aborted;
    if (assistant) {
      if (aborted) {
        const partial = document.querySelector(`[data-id="${assistant.id}"] .msg-body`)?.textContent || '';
        await updateMessage(assistant.id, chatId, {
          content: partial,
          error: partial ? null : 'Остановлено.',
          stopped: true,
        });
      } else {
        await updateMessage(assistant.id, chatId, { error: e.message || 'Ошибка' });
      }
    } else toast(e.message || 'Ошибка', 'err');
  } finally {
    setBusy(false);
    current.controller = null;
    renderMessages();
    enhanceAll();
    scrollToBottom(document.querySelector('#msgs'));
    if (assistant) highlightNew(assistant.id);
  }
}

async function runWithChain(chatId, text, chain) {
  const chat = getChat(chatId);
  const list = messagesOf(chatId);
  const history = list.slice(0, -1);
  setBusy(true);
  const controller = new AbortController();
  current.controller = controller;
  const statusBar = document.querySelector('#chain-status');
  const showStatus = (html) => {
    if (!statusBar) return;
    statusBar.classList.remove('hidden');
    statusBar.innerHTML = html;
  };
  let assistant;
  try {
    assistant = await addMessage({ chatId, role: 'assistant', content: '', chainName: chain.name });
    renderMessages();
    const total = (chain.nodes || []).filter((n) => !n.disabled).length;
    let step = 0;
    showStatus(`<span class="spin"></span> Цепочка «${esc(chain.name)}»: готовлю шаги…`);
    let acc = '';
    const res = await runChain({
      chain,
      chat,
      history,
      userText: text,
      signal: controller.signal,
      onEvent: (ev) => {
        if (ev.type === 'node') {
          if (ev.status === 'start') {
            step++;
            showStatus(`<span class="spin"></span> Шаг ${step} из ${total}: ${esc(ev.node.name)}`);
          }
        }
        if (ev.type === 'answer-delta') {
          acc += ev.text;
          const el = document.querySelector(`[data-id="${assistant.id}"] .msg-body`);
          if (el) el.textContent = acc;
          scrollToBottom(document.querySelector('#msgs'));
        }
        if (ev.type === 'status') showStatus(`<span class="spin"></span> ${esc(ev.text)}`);
      },
    });
    await updateMessage(assistant.id, chatId, {
      content: res.answer || '',
      trace: res.trace,
      images: res.images || [],
      error: res.answer ? null : 'Цепочка не дала текста игроку. Проверьте, у какого шага выбрано «Ответ игроку».',
    });
  } catch (e) {
    const aborted = e.name === 'AbortError' || controller.signal.aborted;
    if (assistant)
      await updateMessage(assistant.id, chatId, {
        content: '',
        error: aborted ? 'Остановлено.' : e.message || 'Ошибка',
      });
  } finally {
    setBusy(false);
    if (statusBar) {
      statusBar.classList.add('hidden');
      statusBar.innerHTML = '';
    }
    current.controller = null;
    renderMessages();
    enhanceAll();
    scrollToBottom(document.querySelector('#msgs'));
    if (assistant) highlightNew(assistant.id);
  }
}

function highlightNew(id) {
  const el = document.querySelector(`[data-id="${id}"]`);
  if (el) el.classList.add('flash');
}

async function regenerate(msg, chatId) {
  if (current?.streaming) return;
  const list = messagesOf(chatId);
  const i = list.findIndex((x) => x.id === msg.id);
  if (i < 1) return;
  let userIdx = i - 1;
  while (userIdx >= 0 && list[userIdx].role !== 'user') userIdx--;
  if (userIdx < 0) return;
  const text = list[userIdx].content;
  const chat = getChat(chatId);
  const chain = chainForChat(chatId);
  if (msg.images) for (const id of msg.images) await dbDel('images', id).catch(() => {});
  await removeMessage(msg.id, chatId);
  if (chain) await runWithChain(chatId, text, chain);
  else await runPlain(chatId, text);
}

// ---------- Блоки ----------
function openBlocks(chatId) {
  const chat = getChat(chatId);
  const body = `<div class="pick-list">${
    S.blocks
      .map(
        (b) => `<label class="pick">
        <input type="checkbox" value="${b.id}" ${(chat.blockIds || []).includes(b.id) ? 'checked' : ''}>
        <div><div class="pick-title">${esc(b.name)}</div><div class="pick-sub">${esc(truncate(b.content, 110))}</div></div>
      </label>`
      )
      .join('') || `<p class="muted">Пока нет блоков. Создайте их в разделе «Блоки» — например, инструкцию для игры или описание мира.</p>`
  }</div>`;
  const m = openModal({
    title: 'Системные блоки чата',
    body,
    footer: `<button class="btn" data-go>Управлять блоками</button><button class="btn btn-primary" data-close>Готово</button>`,
    size: 'md',
  });
  m.body.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    cb.onchange = async () => {
      const ids = Array.from(m.body.querySelectorAll('input:checked')).map((x) => x.value);
      await saveChat({ ...getChat(chatId), blockIds: ids, updatedAt: Date.now() });
      const btn = document.querySelector('#blocks-btn');
      if (btn) btn.innerHTML = `${icon('layers', 16)}<span class="pill-txt">Блоки</span>${ids.length ? `<span class="badge">${ids.length}</span>` : ''}`;
    };
  });
  m.el.querySelector('[data-go]').onclick = () => {
    m.close();
    navigate('/blocks');
  };
}

// ---------- Меню чата ----------
function chatMenu(anchor, chatId) {
  const chat = getChat(chatId);
  const { x, y } = menuButton(anchor);
  contextMenu(x - 140, y, [
    { label: 'Переименовать', icon: 'edit', onClick: () => renameChat(chat) },
    { label: 'Папка…', icon: 'folder', onClick: () => moveChat(chat) },
    { label: 'Экспорт чата (.md)', icon: 'download', onClick: () => exportChat(chatId) },
    {
      label: 'Очистить переписку',
      icon: 'refresh',
      onClick: async () => {
        if (await confirmDlg('Удалить все сообщения в этом чате?', { danger: true })) {
          await clearChatMessages(chatId);
          renderMessages();
        }
      },
    },
    { label: 'Удалить чат', icon: 'trash', danger: true, onClick: () => deleteChat(chat) },
  ]);
}

async function exportChat(chatId) {
  const chat = getChat(chatId);
  const list = messagesOf(chatId);
  const md = [`# ${chat.title}`, '', ...list.map((m) => `**${m.role === 'user' ? 'Вы' : 'ИИ'}** · ${new Date(m.createdAt).toLocaleString('ru-RU')}\n\n${m.content}\n`)].join('\n');
  download(`${(chat.title || 'чат').replace(/[^\wа-яё ]+/gi, '')}.md`, new Blob([md], { type: 'text/markdown' }));
}

// ---------- Цепочки ----------
function openChainMenu(chatId) {
  const chat = getChat(chatId);
  const chain = chainForChat(chatId);
  const body = chain
    ? `<p class="modal-text">К чату привязана цепочка «${esc(chain.name)}» из ${chain.nodes.length} шагов.</p>
       <div class="row gap">
         <button class="btn btn-primary" data-edit>Редактировать цепочку</button>
         <button class="btn" data-off>Отключить (обычный ответ)</button>
       </div>`
    : `<p class="modal-text">Обычный режим: одно сообщение — один ответ. Цепочка позволяет прогнать сообщение через несколько ИИ-шагов: черновик, блокноты, ветки, картинки.</p>
       <div class="tpl-list">${templates({ npcNotebookId: S.notebooks.find((n) => n.name === 'НПС')?.id, worldNotebookId: S.notebooks.find((n) => n.name === 'Глобальные события')?.id })
         .map(
           (t) => `<button class="tpl" data-tpl="${t.key}">
             <div class="tpl-name">${esc(t.name)}</div>
             <div class="tpl-about">${esc(t.about)}</div>
           </button>`
         )
         .join('')}</div>
       <div class="row gap" style="margin-top:14px"><button class="btn" data-empty>Собрать с нуля</button></div>`;

  const m = openModal({ title: 'Цепочка шагов', body, size: 'md' });
  m.el.querySelector('[data-edit]')?.addEventListener('click', () => {
    m.close();
    navigate('/chain/' + chatId);
  });
  m.el.querySelector('[data-off]')?.addEventListener('click', async () => {
    await removeChain(chain.id);
    await saveChat({ ...getChat(chatId), chainId: null });
    m.close();
    toast('Цепочка отключена');
    renderChat(document.getElementById('view'), chatId);
  });
  m.el.querySelector('[data-empty]')?.addEventListener('click', async () => {
    const ch = await saveChain({ chatId, name: 'Моя цепочка', nodes: [] });
    m.close();
    navigate('/chain/' + chatId);
  });
  m.el.querySelectorAll('[data-tpl]').forEach((btn) => {
    btn.onclick = async () => {
      let npcId = S.notebooks.find((n) => n.name === 'НПС')?.id;
      let worldId = S.notebooks.find((n) => n.name === 'Глобальные события')?.id;
      if (['notebooks', 'images'].includes(btn.dataset.tpl)) {
        npcId = await ensureNotebook('НПС');
        worldId = await ensureNotebook('Глобальные события');
      }
      const t = templates({ npcNotebookId: npcId, worldNotebookId: worldId }).find((x) => x.key === btn.dataset.tpl);
      const ch = await saveChain({ chatId, name: t.name, nodes: t.nodes });
      await saveChat({ ...getChat(chatId), chainId: ch.id });
      m.close();
      toast('Цепочка создана');
      renderChat(document.getElementById('view'), chatId);
    };
  });
}
