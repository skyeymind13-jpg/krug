// Экран «Посредник (ПК)». Открывается на компьютере: пока вкладка открыта,
// ПК рисует картинки Perchance по запросам с телефона и отправляет их назад.
import { S, saveSettings } from '../state.js';
import { icon, toast, confirmDlg } from '../ui.js';
import { esc } from '../util.js';
import { goToChat, parseRoute } from '../router.js';
import {
  normalizeRelayCode,
  newRelayCode,
  startRelayHost,
  pingRelay,
} from '../relay.js';
import { PERCHANCE2_PAGE, openPerchance2Tab } from '../perchance.js';

let host = null;
let cleanup = null;

function stopHost() {
  if (cleanup) {
    try {
      cleanup();
    } catch {}
    cleanup = null;
  }
  if (host) {
    try {
      host.stop();
    } catch {}
    host = null;
  }
}

export async function renderRelay(root) {
  document.title = 'Посредник (ПК) — SamsaraRPG';
  stopHost();

  let code = normalizeRelayCode(S.settings.relayCode);
  if (!code) {
    code = newRelayCode();
    await saveSettings({ relayCode: code });
  }

  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Посредник (ПК)</h1>
      <button class="btn btn-sm" id="rl-to-chat">${icon('chat', 15)} В чат</button>
    </header>
    <p class="muted small">Этот экран открывают на компьютере. Пока он открыт, компьютер рисует картинки Perchance 2 по запросам с телефона. Устанавливать ничего не нужно.</p>

    <section class="card">
      <div class="card-head"><h2>Код посредника</h2></div>
      <div class="row gap wrap" style="align-items:center">
        <code class="relay-code" id="rl-code">${esc(code)}</code>
        <button class="btn btn-sm" id="rl-copy">${icon('save', 14)} Скопировать</button>
        <button class="btn btn-sm" id="rl-new">${icon('refresh', 14)} Новый код</button>
      </div>
      <div class="field-hint">Введи этот код на телефоне: Настройки → «ПК-посредник для Perchance» → включи и вставь код. После смены кода на телефоне нужно будет ввести новый.</div>
      <div class="relay-status" id="rl-status" role="status" aria-live="polite">Подключаюсь к серверу посредника…</div>
      <div class="row gap wrap" style="margin-top:10px">
        <button class="btn btn-sm" id="rl-open-p2">${icon('link', 14)} Открыть Perchance 2 (вкладка)</button>
        <button class="btn btn-sm" id="rl-test">${icon('play', 14)} Проверить связь</button>
      </div>
      <div class="muted small" style="margin-top:8px">Для Perchance 2 на этом компьютере тоже нужна открытая вкладка Perchance 2 — нажми кнопку выше и оставь её открытой. Держи и эту вкладку открытой, компьютер включённым, а браузер — с интернетом. Лучше открыть их в отдельных окнах и не сворачивать: браузер может замедлять фоновые вкладки. Perchance 1 пока не работает в приложении (Perchance запрещает встраивание) и оставлен в коде для будущих работ.</div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Что происходит</h2></div>
      <div class="relay-log" id="rl-log">Пока запросов не было.</div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Как это работает</h2></div>
      <p class="muted small">Телефон и компьютер обмениваются сообщениями через публичный MQTT-сервер (это как почтовый ящик для программ). Код случайный, он защищает от чужих запросов, но сообщения идут не напрямую и не по домашней сети. Промты и картинки проходят через сторонний сервер. Если нужна полная приватность, можно сделать вариант только по домашнему Wi-Fi — для него на ПК придётся запускать маленький сервер.</p>
    </section>
  </div>`;

  const statusEl = root.querySelector('#rl-status');
  const logEl = root.querySelector('#rl-log');
  const lines = [];
  const setStatus = (kind, text) => {
    statusEl.textContent = text;
    statusEl.className = 'relay-status' + (kind === 'ok' ? ' ok' : kind === 'err' ? ' err' : '');
  };
  const log = (text) => {
    lines.unshift(new Date().toLocaleTimeString('ru-RU') + ' — ' + text);
    if (lines.length > 12) lines.length = 12;
    logEl.textContent = lines.join('\n');
  };

  root.querySelector('#rl-to-chat').onclick = goToChat;
  root.querySelector('#rl-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Код скопирован', 'ok');
    } catch {
      toast('Не удалось скопировать. Выдели код и скопируй вручную.', 'warn');
    }
  };
  root.querySelector('#rl-new').onclick = async () => {
    if (
      !(await confirmDlg('Сменить код? На телефоне нужно будет ввести новый код.', {
        ok: 'Сменить',
      }))
    )
      return;
    const next = newRelayCode();
    await saveSettings({ relayCode: next });
    await renderRelay(root);
  };
  root.querySelector('#rl-open-p2').onclick = () => {
    if (!openPerchance2Tab()) {
      toast('Браузер не дал открыть вкладку. Открой вручную: ' + PERCHANCE2_PAGE, 'warn');
    }
  };
  root.querySelector('#rl-test').onclick = async () => {
    setStatus('', 'Проверяю связь через сервер посредника…');
    const ok = await pingRelay(code, 12000);
    if (ok) {
      setStatus('ok', 'На связи. Посредник отвечает.');
      toast('Посредник отвечает', 'ok');
    } else {
      setStatus('err', 'Нет ответа. Проверь интернет и что вкладка открыта.');
      toast('Посредник не ответил', 'err');
    }
  };

  const onHash = () => {
    if (parseRoute().parts[0] !== 'relay') stopHost();
  };
  const onPageHide = () => stopHost();
  window.addEventListener('hashchange', onHash);
  window.addEventListener('pagehide', onPageHide);
  cleanup = () => {
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('pagehide', onPageHide);
  };

  setStatus('', 'Подключаюсь к серверу посредника…');
  try {
    const started = await startRelayHost({
      code,
      onStatus: (state, detail) => {
        if (state === 'online') {
          setStatus('ok', 'На связи. Жду запросы с телефона. Не закрывай эту вкладку.');
          log('Подключено. Жду запросы.');
        } else if (state === 'offline') {
          setStatus('err', 'Связь с сервером потеряна — переподключаюсь…');
        } else if (state === 'reconnecting') {
          setStatus('', 'Переподключаюсь к серверу…');
        } else if (state === 'error') {
          setStatus('err', detail || 'Ошибка подключения.');
        }
      },
      onEvent: (ev) => {
        if (ev.type === 'request') {
          log('Запрос с телефона: ' + (ev.provider === 'perchance1' ? 'Perchance 1' : 'Perchance 2'));
        } else if (ev.type === 'status') {
          log(ev.text);
        } else if (ev.type === 'done') {
          log('Картинка отправлена на телефон.');
        } else if (ev.type === 'error') {
          log('Ошибка: ' + ev.message);
        }
      },
    });
    // Пока подключались, пользователь мог уйти с экрана.
    if (!document.body.contains(statusEl) || parseRoute().parts[0] !== 'relay') {
      started.stop();
      return;
    }
    host = started;
  } catch (e) {
    if (document.body.contains(statusEl)) {
      setStatus('err', e?.message || 'Не удалось запустить посредника.');
      log('Ошибка запуска: ' + (e?.message || e));
    }
  }
}
