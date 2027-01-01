import { boot, S, createChat, defaultKey, on } from './state.js';
import { onRoute, parseRoute, navigate } from './router.js';
import { initSidebar, renderSidebar } from './views/sidebar.js';
import { renderChat } from './views/chat.js';
import { renderSettings } from './views/settings.js';
import { renderBlocks, renderNotebooks, renderNotebook } from './views/library.js';
import { renderChainEditor } from './views/chains.js';
import { renderScriptwriter } from './views/scriptwriter.js';
import { renderImageTest } from './views/imgtest.js';
import { renderRelay } from './views/relay.js';
import { icon, toast } from './ui.js';
import { esc } from './util.js';

const view = document.getElementById('view');

function welcome() {
  const hasKey = !!defaultKey();
  const lastChat = S.chats.find((c) => c.kind !== 'scriptwriter');
  view.innerHTML = `
  <div class="welcome">
    <div class="welcome-inner">
      <div class="welcome-mark">${icon('chat', 30)}</div>
      <h1>SamsaraRPG</h1>
      <p class="welcome-lead">Личный чат с ИИ: несколько моделей, библиотека блоков, блокноты и цепочки шагов. Всё хранится только на этом устройстве.</p>
      ${!hasKey ? `<div class="notice warn">${icon('key', 16)}<div>Пока не добавлен ключ доступа. Без него ИИ не ответит. <button class="link" id="w-go">Добавить ключ</button></div></div>` : ''}
      <div class="welcome-actions">
        <button class="btn btn-primary" id="w-new">${icon('plus', 16)} Новый чат</button>
        ${lastChat ? `<button class="btn" id="w-last">Продолжить: ${esc(lastChat.title)}</button>` : ''}
      </div>
      <div class="welcome-cards">
        <button class="w-card" data-go="/blocks">${icon('book', 20)}<b>Блоки</b><span>Инструкции и лор, общие для чатов</span></button>
        <button class="w-card" data-go="/notebooks">${icon('notes', 20)}<b>Блокноты</b><span>Долгая память: персонажи и события</span></button>
        <button class="w-card" data-go="/settings">${icon('settings', 20)}<b>Настройки</b><span>Ключи, модели, резервные копии</span></button>
      </div>
      <p class="welcome-foot">Установите приложение на телефон: меню браузера → «Установить приложение». Тогда оно откроется с иконки и не потеряет данные.</p>
    </div>
  </div>`;
  view.querySelector('#w-new')?.addEventListener('click', async () => {
    const c = await createChat({ title: 'Новый чат' });
    navigate('/chat/' + c.id);
  });
  view.querySelector('#w-last')?.addEventListener('click', () => navigate('/chat/' + lastChat.id));
  view.querySelector('#w-go')?.addEventListener('click', () => navigate('/settings'));
  view.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => navigate(b.dataset.go)));
}

async function route(r) {
  const [head, arg] = r.parts;
  document.body.classList.remove('drawer-open');
  try {
    if (!head) return welcome();
    if (head === 'chat' && arg) return await renderChat(view, arg);
    if (head === 'settings') return await renderSettings(view);
    if (head === 'blocks') return renderBlocks(view);
    if (head === 'notebooks' && arg) return renderNotebook(view, arg);
    if (head === 'notebooks') return renderNotebooks(view);
    if (head === 'chain' && arg) return await renderChainEditor(view, arg);
    if (head === 'scriptwriter' && arg) return await renderScriptwriter(view, arg);
    if (head === 'imgtest') return await renderImageTest(view);
    if (head === 'relay') return await renderRelay(view);
    welcome();
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="empty"><h2>Что-то пошло не так</h2><p class="muted">${esc(e.message || '')}</p><button class="btn" onclick="location.hash='/'">На главную</button></div>`;
  }
  const chatId = r.parts[0] === 'chat' ? r.parts[1] : null;
  if (chatId) document.title = (S.chats.find((c) => c.id === chatId)?.title || 'SamsaraRPG') + ' — SamsaraRPG';
  else if (r.parts[0] === 'scriptwriter') document.title = 'Сценарист — SamsaraRPG';
  else if (r.parts[0] === 'imgtest') document.title = 'Тест картинок — SamsaraRPG';
  else if (r.parts[0] === 'relay') document.title = 'Посредник (ПК) — SamsaraRPG';
  else document.title = 'SamsaraRPG';
}

function initDrawer() {
  const overlay = document.createElement('div');
  overlay.className = 'drawer-overlay';
  document.body.appendChild(overlay);
  overlay.onclick = () => document.body.classList.remove('drawer-open');
}

function storageFail(e) {
  document.getElementById('view').innerHTML = `
  <div class="welcome"><div class="welcome-inner">
    <div class="welcome-mark">${icon('alert', 26)}</div>
    <h1>Нужен обычный браузер</h1>
    <p class="welcome-lead">Похоже, приложение открыто в предпросмотре внутри чата. Там браузер запрещает сохранять данные, а SamsaraRPG без этого нельзя.</p>
    <p class="welcome-lead">Откройте его по обычной ссылке (после публикации) или запустите локально — тогда всё заработает.</p>
    <p class="muted small">Техническая причина: ${esc(e?.message || 'хранилище недоступно')}</p>
  </div></div>`;
}

async function start() {
  initDrawer();
  try {
    await boot();
  } catch (e) {
    console.error(e);
    storageFail(e);
    return;
  }
  initSidebar();
  onRoute(route);
  await route(parseRoute());
  on('chats', () => {
    if (!parseRoute().parts.length) welcome();
  });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    // Если новая версия уже установилась, старая открытая вкладка не должна
    // продолжать работать на старом JS — перезагружаем её один раз.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {}))
      .catch((e) => console.warn('SW', e));
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    window.__installPrompt = e;
    const btn = document.getElementById('install-btn');
    if (btn) btn.hidden = false;
  });
}

start();
