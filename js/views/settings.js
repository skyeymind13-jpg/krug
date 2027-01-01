import { S, saveKey, removeKey, saveSettings, defaultKey, importReplace, sortedKeys } from '../state.js';
import { PRESETS, listModels, testKey, keyLabel } from '../providers.js';
import { exportAll, storageInfo } from '../db.js';
import { icon, toast, openModal, confirmDlg, promptDlg } from '../ui.js';
import { esc, download, bytesHuman, fmtWhen, clone } from '../util.js';
import { renderSidebar } from './sidebar.js';
import { goToChat, navigate } from '../router.js';
import { normalizeRelayCode, pingRelay } from '../relay.js';

function keyCard(k) {
  const p = PRESETS[k.provider] || PRESETS.custom;
  const starred = !!k.starred;
  return `<div class="key-card ${S.settings.defaultKeyId === k.id ? 'is-default' : ''}" data-key="${k.id}">
    <div class="key-main">
      <div class="key-name">${esc(k.name || p.label)} ${S.settings.defaultKeyId === k.id ? '<span class="tag tag-accent">по умолчанию</span>' : ''}</div>
      <div class="key-sub">${esc(p.label)} · ${esc(k.model || 'модель не выбрана')}<br><span class="mono">${esc(k.baseUrl || '—')}</span></div>
    </div>
    <div class="key-actions">
      <button class="mini-btn star-btn ${starred ? 'on' : ''}" data-star="${k.id}" title="${starred ? 'Убрать звёздочку' : 'Поставить звёздочку — ключ поднимется в начало списка'}" aria-label="${starred ? 'Убрать звёздочку' : 'Поставить звёздочку'}: ${esc(k.name || p.label)}" aria-pressed="${starred}">${icon('star', 15)}</button>
      <button class="mini-btn" data-test="${k.id}" title="Проверить">${icon('play', 15)}</button>
      <button class="mini-btn" data-edit="${k.id}" title="Изменить">${icon('edit', 15)}</button>
      <button class="mini-btn danger" data-del="${k.id}" title="Удалить">${icon('trash', 15)}</button>
    </div>
  </div>`;
}

export async function renderSettings(root) {
  const keys = sortedKeys();
  const lastExport = S.settings.lastExportAt ? `Последняя копия: ${new Date(S.settings.lastExportAt).toLocaleString('ru-RU')}` : 'Копий ещё не было';
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Настройки</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
    </header>

    <section class="card">
      <div class="card-head">
        <h2>Ключи доступа</h2>
        <button class="btn btn-primary btn-sm" id="add-key">${icon('plus', 15)} Добавить ключ</button>
      </div>
      <p class="muted small">Ключи хранятся только на этом устройстве и уходят напрямую в выбранный сервис. Никакого сервера посередине. Звёздочка у ключа поднимает его в начало списка.</p>
      <div class="key-list" id="key-list">
        ${keys.map(keyCard).join('') || '<div class="empty-line">Пока нет ни одного ключа. Без него ИИ не ответит.</div>'}
      </div>
      ${
        S.keys.length > 1
          ? `<div class="field" style="margin-top:14px">
              <label>Ключ по умолчанию</label>
              <select class="input" id="default-key">
                ${keys.map((k) => `<option value="${k.id}" ${S.settings.defaultKeyId === k.id ? 'selected' : ''}>${esc(k.name || keyLabel(k))}</option>`).join('')}
              </select>
            </div>`
          : ''
      }
    </section>

    <section class="card">
      <div class="card-head"><h2>Ответы</h2></div>
      <div class="field">
        <label>Сколько последних сообщений отправлять ИИ</label>
        <input class="input narrow" type="number" min="1" max="100" id="history-limit" value="${Number(S.settings.historyLimit) || 12}">
        <div class="muted small">Больше — ИИ помнит дальше, но каждый запрос дороже.</div>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Картинки</h2></div>
      <p class="muted small">Отдельное окно для проверки промтов и негативных промтов у разных художников. Не связано с чатами и цепочками.</p>
      <p class="muted small">Параметры Perchance 2 (негатив, стиль, guidance scale, модель, апскейл, модель апскейла) — в «Тесте картинок» и в настройках визуализатора цепочки. Perchance 2 работает в отдельной вкладке: открой её кнопкой «Открыть Perchance 2» и оставь открытой.</p>
      <div class="row gap wrap">
        <button class="btn" id="imgtest-btn">${icon('image', 16)} Тест картинок</button>
      </div>
    </section>

    <section class="card" id="relay-card">
      <div class="card-head"><h2>ПК-посредник для Perchance</h2></div>
      <p class="muted small">Если Perchance 2 не работает на телефоне, его может рисовать компьютер. На ПК открой SamsaraRPG в браузере → «Посредник (ПК)», нажми там «Открыть Perchance 2 (вкладка)», оставь обе вкладки открытыми и введи код с экрана посредника здесь. Пока включено, Perchance 2 рисует ПК. Perchance 1 пока не работает в приложении и оставлен в коде для будущих работ.</p>
      <label class="check"><input type="checkbox" id="relay-enabled" ${S.settings.relayEnabled ? 'checked' : ''}> Использовать ПК-посредника для Perchance 2</label>
      <div class="field" style="margin-top:10px">
        <label>Код посредника</label>
        <div class="row gap wrap">
          <input class="input mono" id="relay-code" value="${esc(S.settings.relayCode || '')}" placeholder="например abcde23456" autocomplete="off">
          <button class="btn btn-sm" id="relay-check">${icon('refresh', 14)} Проверить связь с ПК</button>
          <button class="btn btn-sm" id="relay-open">${icon('link', 14)} Открыть «Посредник (ПК)»</button>
        </div>
        <div class="field-hint">Код показывается на компьютере на странице «Посредник (ПК)». Пока посредник включён, телефон отправляет запросы через публичный MQTT-сервер; промты и картинки проходят через него. ПК должен быть включён, вкладка открыта, интернет работать.</div>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Резервная копия</h2></div>
      <p class="muted small">Вся переписка, блоки, блокноты и настройки живут только в этом браузере. Чтобы не потерять — сохраняйте копию в файл и держите его в облаке или на компьютере.</p>
      <div class="row gap wrap">
        <button class="btn btn-primary" id="export-btn">${icon('download', 16)} Сохранить копию</button>
        <button class="btn" id="import-btn">${icon('upload', 16)} Восстановить из файла</button>
      </div>
      <div class="muted small" style="margin-top:8px">${esc(lastExport)}</div>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </section>

    <section class="card">
      <div class="card-head"><h2>Приложение</h2></div>
      <div class="about-row"><span>Версия</span><b>1.6.0</b></div>
      <div class="about-row"><span>Хранилище</span><b id="storage-info">…</b></div>
      <div class="row gap wrap" style="margin-top:12px">
        <button class="btn" id="install-btn" hidden>${icon('download', 16)} Установить на телефон</button>
        <button class="btn btn-danger" id="wipe-btn">${icon('trash', 16)} Удалить все данные</button>
      </div>
    </section>
  </div>`;

  root.querySelector('#add-key').onclick = () => keyForm();
  root.querySelector('#to-chat').onclick = goToChat;
  root.querySelector('#imgtest-btn').onclick = () => navigate('/imgtest');
  const relayEnabledEl = root.querySelector('#relay-enabled');
  const relayCodeEl = root.querySelector('#relay-code');
  relayEnabledEl.onchange = async () => {
    const code = normalizeRelayCode(relayCodeEl.value);
    if (relayEnabledEl.checked && !code) {
      toast('Сначала введи код посредника с ПК', 'warn');
      relayEnabledEl.checked = false;
      return;
    }
    relayCodeEl.value = code;
    await saveSettings({ relayEnabled: relayEnabledEl.checked, relayCode: code });
    toast(relayEnabledEl.checked ? 'ПК-посредник включён' : 'ПК-посредник выключен', 'ok');
  };
  relayCodeEl.onchange = async () => {
    const code = normalizeRelayCode(relayCodeEl.value);
    relayCodeEl.value = code;
    await saveSettings({ relayCode: code });
  };
  root.querySelector('#relay-check').onclick = async () => {
    const code = normalizeRelayCode(relayCodeEl.value);
    if (!code) return toast('Введи код посредника с ПК', 'warn');
    relayCodeEl.value = code;
    await saveSettings({ relayCode: code });
    const btn = root.querySelector('#relay-check');
    btn.disabled = true;
    try {
      const ok = await pingRelay(code, 12000);
      toast(
        ok ? 'ПК-посредник на связи' : 'ПК-посредник не ответил. Проверь, что ПК включён и вкладка «Посредник (ПК)» открыта.',
        ok ? 'ok' : 'err',
        5000
      );
    } finally {
      btn.disabled = false;
    }
  };
  root.querySelector('#relay-open').onclick = () => navigate('/relay');
  root.querySelectorAll('[data-star]').forEach(
    (b) =>
      (b.onclick = async () => {
        const k = S.keys.find((x) => x.id === b.dataset.star);
        if (!k) return;
        const page = root.querySelector('.page');
        const top = page ? page.scrollTop : 0;
        await saveKey({ ...k, starred: !k.starred });
        await renderSettings(root);
        const next = root.querySelector('.page');
        if (next) next.scrollTop = top;
        root.querySelector(`[data-star="${k.id}"]`)?.focus({ preventScroll: true });
      })
  );
  root.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => keyForm(S.keys.find((k) => k.id === b.dataset.edit))));
  root.querySelectorAll('[data-del]').forEach(
    (b) =>
      (b.onclick = async () => {
        const k = S.keys.find((x) => x.id === b.dataset.del);
        if (await confirmDlg(`Удалить ключ «${k.name}»?`, { danger: true })) {
          await removeKey(k.id);
          renderSettings(root);
        }
      })
  );
  root.querySelectorAll('[data-test]').forEach(
    (b) =>
      (b.onclick = async () => {
        const k = S.keys.find((x) => x.id === b.dataset.test);
        b.disabled = true;
        const old = b.innerHTML;
        b.innerHTML = '<span class="spin"></span>';
        try {
          const r = await testKey(k);
          toast(r.msg, 'ok');
        } catch (e) {
          toast(e.message || 'Не удалось проверить', 'err', 5000);
        } finally {
          b.disabled = false;
          b.innerHTML = old;
        }
      })
  );
  const dk = root.querySelector('#default-key');
  if (dk) dk.onchange = () => saveSettings({ defaultKeyId: dk.value });
  const hl = root.querySelector('#history-limit');
  hl.onchange = () => saveSettings({ historyLimit: Math.max(1, Number(hl.value) || 12) });

  root.querySelector('#export-btn').onclick = async () => {
    toast('Собираю копию…');
    const dump = await exportAll();
    const name = `samsara-backup-${new Date().toISOString().slice(0, 10)}.json`;
    download(name, new Blob([JSON.stringify(dump)], { type: 'application/json' }));
    await saveSettings({ lastExportAt: Date.now() });
    toast('Копия сохранена', 'ok');
    renderSettings(root);
  };
  const fileInput = root.querySelector('#import-file');
  root.querySelector('#import-btn').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const f = fileInput.files[0];
    if (!f) return;
    if (!(await confirmDlg('Восстановить из файла? Текущие данные будут заменены.', { ok: 'Восстановить', danger: true }))) return;
    try {
      const dump = JSON.parse(await f.text());
      await importReplace(dump);
      toast('Восстановлено', 'ok');
      renderSidebar();
      renderSettings(root);
    } catch (e) {
      toast(e.message || 'Не удалось прочитать файл', 'err');
    }
  };
  root.querySelector('#wipe-btn').onclick = async () => {
    if (!(await confirmDlg('Удалить ВСЁ: чаты, ключи, блоки, блокноты? Сначала сохраните копию!', { ok: 'Удалить всё', danger: true })))
      return;
    const { clearStore } = await import('../db.js');
    for (const st of ['chats', 'messages', 'folders', 'blocks', 'notebooks', 'notes', 'keys', 'chains', 'settings', 'images'])
      await clearStore(st);
    location.reload();
  };

  if (window.__installPrompt) {
    const ib = root.querySelector('#install-btn');
    ib.hidden = false;
    ib.onclick = async () => {
      window.__installPrompt.prompt();
      window.__installPrompt = null;
      ib.hidden = true;
    };
  }

  const info = await storageInfo();
  const si = root.querySelector('#storage-info');
  if (si) si.textContent = info ? `${bytesHuman(info.usage || 0)} из ${bytesHuman(info.quota || 0)}` : '—';
}

function keyForm(existing) {
  const isNew = !existing;
  const k = existing ? clone(existing) : { provider: 'deepseek', name: '', baseUrl: PRESETS.deepseek.base, apiKey: '', model: 'deepseek-chat', proxy: '' };
  const body = `
    <div class="field">
      <label>Сервис</label>
      <select class="input" id="f-provider">
        ${Object.entries(PRESETS).map(([id, p]) => `<option value="${id}" ${k.provider === id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
      </select>
      <div class="muted small" id="f-hint"></div>
    </div>
    <div class="field"><label>Название ключа</label><input class="input" id="f-name" value="${esc(k.name)}" placeholder="Например: DeepSeek основной"></div>
    <div class="field"><label>Адрес API</label><input class="input mono" id="f-base" value="${esc(k.baseUrl)}" placeholder="https://…/v1"></div>
    <div class="field"><label>Ключ</label><input class="input mono" id="f-key" type="password" value="${esc(k.apiKey)}" placeholder="sk-…" autocomplete="off"></div>
    <div class="field">
      <label>Модель</label>
      <div class="row gap">
        <input class="input mono" id="f-model" value="${esc(k.model)}" placeholder="например deepseek-chat" list="model-list">
        <datalist id="model-list"></datalist>
        <button class="btn btn-sm" id="f-load" type="button">Список</button>
      </div>
      <div class="muted small" id="f-models"></div>
    </div>
    <details class="adv">
      <summary>Посредник (прокси) — если сервис не пускает браузер</summary>
      <div class="field"><input class="input mono" id="f-proxy" value="${esc(k.proxy || '')}" placeholder="https://ваш-проект.vercel.app/api/proxy"></div>
      <div class="muted small">OpenCode, Z.ai и некоторые другие требуют посредника. Файл для него лежит в папке <span class="mono">api/proxy.js</span> — инструкция в README.</div>
    </details>`;

  const m = openModal({
    title: isNew ? 'Новый ключ' : 'Ключ',
    body,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="f-save">Сохранить</button>`,
    size: 'md',
  });

  const pSel = m.body.querySelector('#f-provider');
  const hint = m.body.querySelector('#f-hint');
  const base = m.body.querySelector('#f-base');
  const model = m.body.querySelector('#f-model');
  const applyPreset = (reset) => {
    const p = PRESETS[pSel.value];
    hint.textContent = p.hint || '';
    model.placeholder = p.example || 'например deepseek-chat';
    if (reset) {
      base.value = p.base;
      model.value = p.models[0] || '';
    }
  };
  applyPreset(!existing);
  pSel.onchange = () => applyPreset(true);
  m.body.querySelector('#f-load').onclick = async () => {
    const btn = m.body.querySelector('#f-load');
    btn.disabled = true;
    try {
      const list = await listModels({
        provider: pSel.value,
        baseUrl: base.value.trim(),
        apiKey: m.body.querySelector('#f-key').value.trim(),
        proxy: m.body.querySelector('#f-proxy').value.trim(),
      });
      const dl = m.body.querySelector('#model-list');
      dl.innerHTML = list.map((x) => `<option value="${esc(x)}">`).join('');
      m.body.querySelector('#f-models').textContent = `Найдено моделей: ${list.length}. Начните вводить в поле «Модель» — появятся подсказки.`;
      if (list.length && !model.value) model.value = list[0];
    } catch (e) {
      m.body.querySelector('#f-models').textContent = e.message || 'Не удалось получить список';
    } finally {
      btn.disabled = false;
    }
  };
  m.el.querySelector('#f-save').onclick = async () => {
    const rec = {
      ...k,
      provider: pSel.value,
      name: m.body.querySelector('#f-name').value.trim() || PRESETS[pSel.value].label,
      baseUrl: base.value.trim().replace(/\/+$/, ''),
      apiKey: m.body.querySelector('#f-key').value.trim(),
      model: model.value.trim(),
      proxy: m.body.querySelector('#f-proxy').value.trim(),
    };
    if (!rec.baseUrl) return toast('Укажите адрес API', 'warn');
    if (!rec.model) return toast('Укажите модель', 'warn');
    await saveKey(rec);
    if (!S.settings.defaultKeyId) await saveSettings({ defaultKeyId: rec.id });
    m.close();
    toast('Ключ сохранён', 'ok');
    renderSettings(document.getElementById('view'));
  };
}
