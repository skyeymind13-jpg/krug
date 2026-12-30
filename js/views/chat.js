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
  createBranchChat,
  duplicateChat,
  chainForChat,
  saveChain,
  defaultKey,
  saveSettings,
  sortedKeys,
  chatKey,
  chatReasoningEffort,
  removeChain,
  ensureNotebook,
  on,
} from '../state.js';
import { streamChat, keyLabel, listModelCatalog, reasoningSupport, effortLabel } from '../providers.js';
import { runChain } from '../chain.js';
import { chainTemplates, templateLabel } from '../templates.js';
import { newRegenAttempt, regenInstruction } from '../prompts.js';
import { runVisualizer, PERCHANCE_URL } from '../visualizer.js';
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

function modelPair(chat) {
  const key = chatKey(chat);
  if (!key) return 'Ключ не выбран';
  return `${keyLabel(key)} · ${key.model || 'модель не выбрана'}`;
}

function modelTitle(chat) {
  const pair = modelPair(chat);
  const effort = chatReasoningEffort(chat);
  return `${pair}${effort ? ` · размышления: ${effortLabel(effort)}` : ''}`;
}

function chatSubText(chat) {
  const chain = chainForChat(chat.id);
  const key = chatKey(chat);
  const parts = [];
  if (chain) parts.push(`Цепочка «${chain.name}»`);
  if (key) parts.push(key.model || 'модель не выбрана');
  const effort = chatReasoningEffort(chat);
  if (effort) parts.push('размышления: ' + effortLabel(effort));
  const blocksCount = (chat.blockIds || []).length;
  if (blocksCount) parts.push(`блоков: ${blocksCount}`);
  return parts.join(' · ');
}

function paintHeaderMeta(root, chat) {
  const btn = root.querySelector('#model-btn');
  if (btn) {
    const title = modelTitle(chat);
    btn.title = 'Модель и усилие размышлений: ' + title;
    btn.setAttribute('aria-label', 'Модель и усилие размышлений: ' + title);
    const txt = btn.querySelector('.model-pill-txt');
    if (txt) txt.textContent = modelPair(chat);
  }
  const sub = root.querySelector('#chat-sub');
  if (sub) sub.textContent = chatSubText(chat);
}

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
  try {
    localStorage.setItem('krug:lastChat', chatId);
  } catch {}
  current = { chatId, controller: null, streaming: false };

  const chain = chainForChat(chatId);
  const blocksCount = (chat.blockIds || []).length;
  root.innerHTML = `
    <div class="chat-screen">
      <header class="chat-head">
        <button class="icon-btn only-mobile" id="open-drawer" title="Меню">${icon('menu', 20)}</button>
        <div class="chat-head-main">
          <button class="chat-title" id="chat-title">${esc(chat.title)}</button>
          <div class="chat-sub" id="chat-sub">${esc(chatSubText(chat))}</div>
        </div>
        <div class="chat-head-actions">
          <button class="pill model-pill" id="model-btn" title="Модель и усилие размышлений" aria-label="Модель и усилие размышлений: ${esc(modelTitle(chat))}">${icon('spark', 16)}<span class="model-pill-txt">${esc(modelPair(chat))}</span>${icon('chevron', 14, 'model-pill-chev')}</button>
          <button class="pill" id="blocks-btn" title="Системные блоки">${icon('layers', 16)}<span class="pill-txt">Блоки</span>${blocksCount ? `<span class="badge">${blocksCount}</span>` : ''}</button>
          <button class="pill" id="chain-btn" title="Цепочка шагов">${icon('branch', 16)}<span class="pill-txt">${chain ? 'Цепочка' : 'Цепочка'}</span></button>
          <button class="pill" id="script-btn" title="Диалог со сценаристом">${icon('book', 16)}<span class="pill-txt">Сценарист</span></button>
          <button class="icon-btn" id="save-chat-btn" title="Сохранить чат (копию для экспериментов)" aria-label="Сохранить чат (копию для экспериментов)">${icon('save', 18)}</button>
          <button class="icon-btn" id="chat-menu" title="Ещё">${icon('more', 20)}</button>
        </div>
      </header>
      <div class="msgs" id="msgs"></div>
      <div class="composer-wrap">
        <div id="chain-status" class="chain-status hidden"></div>
        <div class="attachments" id="attachments"></div>
        <form class="composer" id="composer">
          <button type="button" class="icon-btn" id="attach-btn" title="Прикрепить картинку">${icon('image', 20)}</button>
          <textarea id="input" rows="1" placeholder="Напишите сообщение…" enterkeyhint="enter"></textarea>
          <button type="button" class="send-btn" id="send-btn" title="Отправить">${icon('send', 18)}</button>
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
  root.querySelector('#model-btn').onclick = () => openModelSettings(chatId, root);
  root.querySelector('#blocks-btn').onclick = () => openBlocks(chatId);
  root.querySelector('#chain-btn').onclick = () => openChainMenu(chatId);
  root.querySelector('#script-btn').onclick = () => navigate('/scriptwriter/' + chatId);
  root.querySelector('#save-chat-btn').onclick = () => saveChatCopy(chatId);

  const form = root.querySelector('#composer');
  const input = root.querySelector('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    // На телефоне и планшете Enter с экранной клавиатуры («с новой строки»)
    // должен вставлять перенос строки. Отправка — кнопкой со стрелкой.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    send(chatId);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    // На сенсорных устройствах случайная отправка формы с клавиатуры не нужна.
    if (!window.matchMedia('(pointer: coarse)').matches) send(chatId);
  });
  root.querySelector('#attach-btn').onclick = () => root.querySelector('#file-input').click();
  root.querySelector('#file-input').onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) await attachFile(f);
    e.target.value = '';
    paintAttachments(root);
  };
  root.querySelector('#send-btn').onclick = () => {
    if (current?.streaming) stop();
    else send(chatId);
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
      ${isUser ? '' : `<button class="mini-btn" data-act="regen" title="Регенерировать ответ">${icon('refresh', 15)}</button>`}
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
    // Правка меняет только текст этого сообщения. Никакой перегенерации
    // и никаких изменений в следующих сообщениях быть не должно.
    const text = await promptDlg('Изменить сообщение', {
      value: msg.content,
      multiline: true,
      hint: 'Изменится только текст этого сообщения — ответы ИИ и остальные сообщения не изменятся.',
    });
    if (text == null) return;
    await updateMessage(id, chatId, { content: text, error: null });
  }
  if (act === 'regen') await regenerateWithDialog(msg, chatId);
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
      const perchance =
        t.type === 'visualizer' && t.status === 'ok' && t.content && /промт кадра/i.test(t.name || '')
          ? `<div class="draft-actions"><button class="btn btn-sm" data-perchance="${esc(t.id)}">${icon('link', 14)} Скопировать промт и открыть Perchance</button></div>`
          : '';
      return `<div class="draft ${t.status}">
        <div class="draft-head"><b>${esc([t.code, t.name].filter(Boolean).join(' '))}</b><span class="draft-meta">${meta}</span></div>
        ${t.reason ? `<div class="draft-reason">${esc(t.reason)}</div>` : ''}
        ${t.error ? `<div class="msg-errbox">${esc(t.error)}</div>` : ''}
        ${t.content ? `<div class="md draft-body">${renderMD(t.content)}</div>` : ''}
        ${perchance}${img}${json}
      </div>`;
    })
    .join('');
  const m = openModal({
    title: 'Черновики цепочки',
    body: `<div class="drafts">${rows || '<p class="muted">Пусто</p>'}</div>`,
    size: 'lg',
  });
  m.body.querySelectorAll('.md').forEach((el) => enhanceMD(el));
  m.body.querySelectorAll('[data-perchance]').forEach((btn) => {
    btn.onclick = () => {
      const t = (msg.trace || []).find((x) => x.id === btn.dataset.perchance);
      if (!t) return;
      navigator.clipboard?.writeText(t.content || '');
      window.open(PERCHANCE_URL, '_blank', 'noopener');
      toast('Промт скопирован — вставьте его в Perchance');
    };
  });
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

function historyBefore(list, replyToId) {
  // При правке сообщения в середине чата история — только то, что было до него;
  // сообщения после этого ответа в запрос не попадают.
  const idx = replyToId ? list.findIndex((m) => m.id === replyToId) : -1;
  return idx >= 0 ? list.slice(0, idx) : list.slice(0, -1);
}

async function runPlain(chatId, text, regen = null, opts = {}) {
  const chat = getChat(chatId);
  const list = messagesOf(chatId);
  const history = historyBefore(list, opts.replyToId);
  const limit = Number(S.settings.historyLimit) || 12;
  const sys = systemText(chat);
  const messages = [];
  if (sys) messages.push({ role: 'system', content: sys });
  for (const m of history.slice(-limit)) messages.push({ role: m.role, content: m.content });
  messages.push({ role: 'user', content: text });
  if (regen) {
    // Старый ответ показываем модели только как материал для переработки;
    // в самой переписке чата его уже нет.
    if (String(regen.oldAnswer || '').trim()) {
      messages.push({ role: 'assistant', content: regen.oldAnswer });
    }
    messages.push({
      role: 'user',
      content: regenInstruction(regen.note || '', { marker: regen.marker, seed: regen.seed }),
    });
  }
  const key = chatKey(chat);
  await generate(chatId, {
    messages,
    key,
    chainName: null,
    reasoningEffort: chatReasoningEffort(chat),
    targetMessageId: opts.targetMessageId || null,
    seed: regen?.seed,
    regen,
  });
}

function regenPatch(assistant, regen) {
  if (!regen) return {};
  const history = Array.isArray(assistant?.regenHistory) ? assistant.regenHistory : [];
  return {
    regenNote: regen.note || '',
    regenHistory: [
      ...history,
      { note: regen.note || '', marker: regen.marker || '', seed: regen.seed ?? null, at: Date.now() },
    ].slice(-50),
  };
}

async function generate(chatId, { messages, key, chainName, reasoningEffort, targetMessageId = null, seed, regen = null }) {
  setBusy(true);
  const controller = new AbortController();
  current.controller = controller;
  let assistant;
  try {
    if (targetMessageId) {
      // Регенерация в существующем сообщении: его место и хронология не меняются.
      assistant = messagesOf(chatId).find((m) => m.id === targetMessageId);
      if (!assistant) throw new Error('Сообщение для регенерации не найдено');
      await updateMessage(assistant.id, chatId, {
        content: '',
        reasoning: '',
        error: null,
        stopped: false,
        ...regenPatch(assistant, regen),
      });
    } else {
      assistant = await addMessage({ chatId, role: 'assistant', content: '', chainName, ...regenPatch(null, regen) });
    }
    renderMessages();
    const bodyEl = () => document.querySelector(`[data-id="${assistant.id}"] .msg-body`);
    const stopBar = document.querySelector('#chain-status');
    if (stopBar) {
      stopBar.classList.remove('hidden');
      stopBar.innerHTML = `<span class="spin"></span> ${esc(keyLabel(key))}${reasoningEffort ? ` · ${esc(effortLabel(reasoningEffort))}` : ''} думает…`;
    }
    let acc = '';
    let lastPaint = 0;
    const r = await streamChat({
      key,
      messages,
      signal: controller.signal,
      reasoningEffort,
      seed,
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

async function runWithChain(chatId, text, chain, regen = null, opts = {}) {
  const chat = getChat(chatId);
  const list = messagesOf(chatId);
  const history = historyBefore(list, opts.replyToId);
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
    if (opts.targetMessageId) {
      assistant = messagesOf(chatId).find((m) => m.id === opts.targetMessageId);
      if (!assistant) throw new Error('Сообщение для регенерации не найдено');
      await updateMessage(assistant.id, chatId, {
        content: '',
        trace: [],
        images: [],
        error: null,
        reasoning: '',
        stopped: false,
        ...regenPatch(assistant, regen),
      });
    } else {
      assistant = await addMessage({
        chatId,
        role: 'assistant',
        content: '',
        chainName: chain.name,
        ...regenPatch(null, regen),
      });
    }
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
      regen: regen
        ? {
            note: regen.note || '',
            oldAnswer: regen.oldAnswer || '',
            oldByCode: regen.oldByCode || {},
            marker: regen.marker || '',
            seed: regen.seed,
          }
        : null,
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
    if (res.drafts) await saveChain({ ...chain, drafts: res.drafts });
    let viz = { images: [], trace: [] };
    if (chain.visualizer?.enabled && res.answer) {
      try {
        viz = await runVisualizer({
          chain,
          chat,
          answer: res.answer,
          trace: res.trace,
          history,
          userText: text,
          signal: controller.signal,
          onEvent: (ev) => {
            if (ev.type === 'status') showStatus(`<span class="spin"></span> ${esc(ev.text)}`);
          },
        });
      } catch (e) {
        if (e?.name === 'AbortError' || controller.signal.aborted) throw e;
        viz = {
          images: [],
          trace: [
            {
              id: 'viz_error',
              code: 'виз',
              name: 'Визуализатор',
              type: 'visualizer',
              status: 'error',
              error: e.message || 'Ошибка визуализатора',
            },
          ],
        };
      }
    }
    await updateMessage(assistant.id, chatId, {
      content: res.answer || '',
      trace: [...(res.trace || []), ...(viz.trace || [])],
      images: [...(res.images || []), ...(viz.images || [])],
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

function findUserBefore(list, index) {
  let userIdx = index - 1;
  while (userIdx >= 0 && list[userIdx].role !== 'user') userIdx--;
  return userIdx;
}

async function waitForChatView(chatId) {
  for (let i = 0; i < 200; i++) {
    if (current?.chatId === chatId && document.querySelector('.chat-screen #input')) return true;
    await sleep(15);
  }
  return false;
}

async function regenerateWithDialog(msg, chatId) {
  if (current?.streaming || msg.role !== 'assistant') return;
  const list = messagesOf(chatId);
  const i = list.findIndex((x) => x.id === msg.id);
  if (i < 1) return;
  const userIdx = findUserBefore(list, i);
  if (userIdx < 0) return;
  const text = list[userIdx].content;
  const willBranch = i < list.length - 1;
  const note = await promptDlg('Регенерировать ответ', {
    value: msg.regenNote || '',
    multiline: true,
    rows: 6,
    placeholder: 'Замечание к ответу — что исправить или изменить? (необязательно)',
    ok: 'Регенерировать',
    allowEmpty: true,
    hint: willBranch
      ? 'Этот ответ не последний: новый ответ появится в дочерней ветке, а текущий чат останется прежним. Прошлые указания сохранены в поле; замечание можно не писать. Метка и зерно добавляются автоматически.'
      : 'Ответ будет заменён новым в этом чате. Прошлые указания сохранены в поле; замечание можно не писать. Метка и зерно добавляются автоматически.',
  });
  if (note === null || current?.streaming) return;
  const clean = note.trim();
  const oldByCode = {};
  for (const t of msg.trace || []) {
    if (t?.code) oldByCode[t.code] = t.content || '';
  }
  const attempt = newRegenAttempt();
  const regen = {
    note: clean,
    oldAnswer: msg.content || '',
    oldByCode,
    marker: attempt.marker,
    seed: attempt.seed,
  };
  if (!willBranch) {
    await regenerateInPlace(msg, chatId, regen);
    return;
  }
  let child;
  try {
    child = await createBranchChat(chatId, msg.id);
  } catch (e) {
    toast(e.message || 'Не удалось создать ветку', 'err');
    return;
  }
  toast('Создана ветка');
  navigate('/chat/' + child.id);
  const ready = await waitForChatView(child.id);
  if (ready && current?.chatId === child.id) {
    const childUser = messagesOf(child.id)[userIdx];
    await runAfterRegen(child.id, text, regen, childUser ? { replyToId: childUser.id } : {});
  }
}

// Регенерация на месте: последний ответ и правка сообщений никогда не создают ветку.
async function regenerateInPlace(msg, chatId, regen = null) {
  if (current?.streaming) return;
  const list = messagesOf(chatId);
  const i = list.findIndex((x) => x.id === msg.id);
  if (i < 1) return;
  const userIdx = findUserBefore(list, i);
  if (userIdx < 0) return;
  const userMsg = list[userIdx];
  const text = userMsg.content;
  if (msg.images) for (const id of msg.images) await dbDel('images', id).catch(() => {});
  await runAfterRegen(chatId, text, regen, { targetMessageId: msg.id, replyToId: userMsg.id });
}

async function runAfterRegen(chatId, text, regen = null, opts = {}) {
  const chain = chainForChat(chatId);
  if (chain) await runWithChain(chatId, text, chain, regen, opts);
  else await runPlain(chatId, text, regen, opts);
}

// ---------- Модель и размышления этого чата ----------
function effortOptionLabel(value) {
  if (value === 'none') return 'Без размышлений';
  const s = effortLabel(value);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function openModelSettings(chatId, root) {
  const chat = getChat(chatId);
  if (!chat) return;
  const keys = sortedKeys();
  if (!keys.length) {
    toast('Сначала добавьте ключ в настройках', 'warn');
    navigate('/settings');
    return;
  }
  const chosenId = chat.keyId && keys.some((k) => k.id === chat.keyId) ? chat.keyId : defaultKey()?.id || keys[0].id;
  const baseKey = keys.find((k) => k.id === chosenId) || keys[0];
  let effort = chatReasoningEffort(chat);
  let catalog = [];
  let catalogState = 'loading';
  let loadSeq = 0;
  const chain = chainForChat(chatId);

  const body = `
    <p class="modal-text">${
      chain
        ? 'Настройки только для этого чата. В цепочке они действуют на шаги без собственного ключа или модели.'
        : 'Настройки только для этого чата — другие чаты не изменятся.'
    }</p>
    <div class="field" style="margin-top:14px">
      <label for="m-key">Ключ · сервис</label>
      <select class="input" id="m-key">
        ${keys.map((k) => `<option value="${k.id}" ${k.id === chosenId ? 'selected' : ''}>${esc(k.name || keyLabel(k))}</option>`).join('')}
      </select>
      <div class="muted small" id="m-key-hint"></div>
    </div>
    <div class="field">
      <label for="m-model">Модель</label>
      <div class="row gap">
        <input class="input mono" id="m-model" value="${esc((chat.keyId && keys.some((k) => k.id === chat.keyId) ? chat.model : '') || baseKey.model || '')}" placeholder="например deepseek-flash" list="m-model-list" autocomplete="off">
        <datalist id="m-model-list"></datalist>
        <button class="btn btn-sm" id="m-load" type="button">Список</button>
      </div>
      <div class="muted small" id="m-model-status">Загружаю список моделей…</div>
    </div>
    <div class="field">
      <label for="m-effort">Усилие размышлений</label>
      <select class="input" id="m-effort"></select>
      <div class="muted small" id="m-effort-hint"></div>
    </div>
    <label class="check"><input type="checkbox" id="m-default"> Сделать этот ключ основным для всех чатов</label>`;

  const m = openModal({
    title: 'Модель и размышления',
    body,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="m-save">Сохранить</button>`,
    size: 'md',
  });
  const keySel = m.body.querySelector('#m-key');
  const keyHint = m.body.querySelector('#m-key-hint');
  const modelInput = m.body.querySelector('#m-model');
  const modelStatus = m.body.querySelector('#m-model-status');
  const modelList = m.body.querySelector('#m-model-list');
  const loadBtn = m.body.querySelector('#m-load');
  const effortSel = m.body.querySelector('#m-effort');
  const effortHint = m.body.querySelector('#m-effort-hint');
  const saveBtn = m.el.querySelector('#m-save');

  const currentKey = () => {
    const k = keys.find((x) => x.id === keySel.value) || baseKey;
    return { ...k, model: modelInput.value.trim() || k.model };
  };
  const paintKeyHint = () => {
    const k = keys.find((x) => x.id === keySel.value) || baseKey;
    const bits = [];
    if (k.baseUrl) bits.push(k.baseUrl);
    if (k.model) bits.push('модель ключа: ' + k.model);
    keyHint.textContent = bits.join(' · ');
  };
  const paintEfforts = () => {
    const support = reasoningSupport(currentKey(), modelInput.value.trim(), catalog);
    const opts = [];
    let hint = '';
    let disabled = false;

    if (catalogState === 'loading') {
      opts.push({ value: '', label: 'Загружаю…' });
      if (effort) opts.push({ value: effort, label: effortOptionLabel(effort) });
      hint = 'Загружаю доступные уровни…';
      disabled = true;
    } else if (catalogState === 'failed' && !support.known) {
      opts.push({ value: '', label: 'Как у сервиса' });
      if (effort) opts.push({ value: effort, label: effortOptionLabel(effort) });
      hint = 'Не удалось проверить уровни для этой модели. Сохранённый выбор остаётся.';
      disabled = opts.length <= 1;
    } else if (!support.known) {
      opts.push({ value: '', label: 'Как у сервиса' });
      hint = 'Сервис не сообщает доступные уровни для этой модели.';
      disabled = true;
      effort = '';
    } else {
      opts.push({ value: '', label: 'Как у сервиса' });
      if (support.canDisable) opts.push({ value: 'none', label: 'Без размышлений' });
      for (const v of support.efforts) {
        if (v !== 'none' && !opts.some((o) => o.value === v)) opts.push({ value: v, label: effortOptionLabel(v) });
      }
      if (!opts.some((o) => o.value === effort)) effort = '';
      if (opts.length <= 1) {
        hint = 'Эта модель не поддерживает выбор усилия размышлений.';
      } else if (!support.efforts.length && support.canDisable) {
        hint = 'Можно выключить размышления или оставить как у сервиса.';
      } else {
        const names = opts
          .filter((o) => o.value && o.value !== 'none')
          .map((o) => o.label.toLowerCase())
          .join(', ');
        hint = `Доступные уровни: ${names}.`;
        if (support.canDisable) hint += ' Можно отключить размышления.';
        if (support.defaultEffort) hint += ` По умолчанию у сервиса: ${effortOptionLabel(support.defaultEffort).toLowerCase()}.`;
      }
      disabled = opts.length <= 1;
    }

    effortSel.innerHTML = opts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    effortSel.value = effort || '';
    effortSel.disabled = disabled;
    effortHint.textContent = hint;
  };

  const loadCatalog = async () => {
    const seq = ++loadSeq;
    catalogState = 'loading';
    catalog = [];
    modelStatus.textContent = 'Загружаю список моделей…';
    loadBtn.disabled = true;
    saveBtn.disabled = true;
    paintEfforts();
    try {
      const items = await listModelCatalog(currentKey());
      if (seq !== loadSeq) return;
      catalog = items.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      catalogState = 'loaded';
      modelList.innerHTML = catalog.map((x) => `<option value="${esc(x.id)}"></option>`).join('');
      modelStatus.textContent = catalog.length
        ? `Найдено моделей: ${catalog.length}. Начните вводить название — появятся подсказки.`
        : 'Список пуст — введите название модели вручную.';
    } catch (e) {
      if (seq !== loadSeq) return;
      catalog = [];
      catalogState = 'failed';
      modelStatus.textContent = 'Не удалось загрузить список: ' + (e.message || 'ошибка') + ' Можно ввести модель вручную.';
    } finally {
      if (seq === loadSeq) {
        loadBtn.disabled = false;
        saveBtn.disabled = false;
        paintEfforts();
      }
    }
  };

  keySel.onchange = () => {
    const k = keys.find((x) => x.id === keySel.value) || keys[0];
    modelInput.value = k.model || '';
    paintKeyHint();
    loadCatalog();
  };
  modelInput.addEventListener('input', paintEfforts);
  effortSel.onchange = () => {
    effort = effortSel.value;
  };
  loadBtn.onclick = () => loadCatalog();
  saveBtn.onclick = async () => {
    const k = keys.find((x) => x.id === keySel.value);
    const model = modelInput.value.trim();
    if (!k) return toast('Выберите ключ', 'warn');
    if (!model) return toast('Укажите модель', 'warn');
    const rec = {
      ...getChat(chatId),
      keyId: k.id,
      model,
      reasoningEffort: effortSel.value || '',
      updatedAt: Date.now(),
    };
    await saveChat(rec);
    if (m.body.querySelector('#m-default').checked) await saveSettings({ defaultKeyId: k.id });
    m.close();
    paintHeaderMeta(root, rec);
    toast('Сохранено для этого чата', 'ok');
  };

  paintKeyHint();
  paintEfforts();
  loadCatalog();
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
    { label: 'Сохранить чат (копию)', icon: 'save', onClick: () => saveChatCopy(chatId) },
    { label: 'Экспорт чата (.md)', icon: 'download', onClick: () => exportChat(chatId) },
    { label: 'Диалог со сценаристом', icon: 'book', onClick: () => navigate('/scriptwriter/' + chatId) },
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

// Кнопка «Сохранить чат»: делает отдельную копию для экспериментов.
async function saveChatCopy(chatId) {
  try {
    const copy = await duplicateChat(chatId);
    toast(`Чат сохранён: «${copy.title}» — ищите его в списке чатов`);
  } catch (e) {
    toast(e.message || 'Не удалось сохранить чат', 'err');
  }
}

// ---------- Цепочки ----------
function chainTemplateContext(chatId) {
  const chat = getChat(chatId);
  return {
    npcNotebookId: S.notebooks.find((n) => n.name === 'НПС')?.id,
    worldNotebookId: S.notebooks.find((n) => n.name === 'Глобальные события')?.id,
    blockCodes: (chat?.blockIds || [])
      .map((id) => S.blocks.find((b) => b.id === id)?.code)
      .filter(Boolean),
  };
}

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
       <div class="tpl-list">${chainTemplates(chainTemplateContext(chatId))
         .map(
           (t) => `<button class="tpl" data-tpl="${t.key}">
             <div class="tpl-name">${esc(templateLabel(t))}</div>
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
      if (['notebooks', 'images'].includes(btn.dataset.tpl)) {
        await ensureNotebook('НПС');
        await ensureNotebook('Глобальные события');
      }
      const t = chainTemplates(chainTemplateContext(chatId)).find((x) => x.key === btn.dataset.tpl);
      const ch = await saveChain({ chatId, name: t.name, nodes: t.nodes, visualizer: t.visualizer || { enabled: false } });
      await saveChat({ ...getChat(chatId), chainId: ch.id });
      m.close();
      toast('Цепочка создана');
      renderChat(document.getElementById('view'), chatId);
    };
  });
}
