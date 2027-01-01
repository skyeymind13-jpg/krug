import {
  S,
  getChat,
  chainForChat,
  saveChain,
  saveChat,
  removeChain,
  ensureNotebook,
  sortedKeys,
  saveSettings,
} from '../state.js';
import { chainTemplates, builtinStepTemplates, builtinStepNode, templateLabel } from '../templates.js';
import { IMAGE_PRESETS, keyLabel } from '../providers.js';
import {
  normalizeVisualizer,
  ensureVisualizerResources,
  visualizerTemplates,
  visualizerTemplateLabel,
  applyVisualizerTemplate,
  PERCHANCE_URL,
} from '../visualizer.js';
import { icon, toast, openModal, confirmDlg, promptDlg } from '../ui.js';
import { esc, clone, uid } from '../util.js';
import { navigate } from '../router.js';
import { digits2, nextCode, normCode, parseCodeList, codeLabel } from '../codes.js';
import {
  PERCHANCE2_MODELS,
  PERCHANCE2_PAGE,
  PERCHANCE2_STYLES,
  PERCHANCE2_UPSCALE_MODELS,
  PERCHANCE2_UPSCALE_MODEL_LABELS,
  checkPerchance2,
  openPerchance2Tab,
} from '../perchance.js';

let chain = null;
let chatId = null;
let saveTimer = null;

const TYPE_LABEL = { ai: 'шаг ИИ', condition: 'условие', image: 'картинка' };
const TYPE_ICON = { ai: 'spark', condition: 'branch', image: 'image' };

function touch(cb) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!chain) return;
    syncDraftSlots();
    chain = await saveChain(chain);
    cb?.();
  }, 350);
}

async function flushTouch() {
  clearTimeout(saveTimer);
  if (!chain) return;
  syncDraftSlots();
  chain = await saveChain(chain);
}

function nodeOf(id) {
  return chain?.nodes?.find((n) => n.id === id) || null;
}
function codeOf(id) {
  return nodeOf(id)?.code || '???';
}

function editorTemplateContext() {
  const chat = getChat(chatId);
  return {
    npcNotebookId: S.notebooks.find((n) => n.name === 'НПС')?.id,
    worldNotebookId: S.notebooks.find((n) => n.name === 'Глобальные события')?.id,
    blockCodes: (chat?.blockIds || []).map((id) => S.blocks.find((b) => b.id === id)?.code).filter(Boolean),
  };
}

async function ensureForTemplate(chainKey) {
  if (['notebooks', 'images'].includes(chainKey)) {
    await ensureNotebook('НПС');
    await ensureNotebook('Глобальные события');
  }
}

function userChainTemplates() {
  return Array.isArray(S.settings.chainTemplates) ? S.settings.chainTemplates : [];
}
function userStepTemplates() {
  return Array.isArray(S.settings.stepTemplates) ? S.settings.stepTemplates : [];
}

function allChainTemplateOptions() {
  const built = chainTemplates(editorTemplateContext());
  return [
    ...built.map((t) => ({ value: 'builtin:' + t.key, label: templateLabel(t) })),
    ...userChainTemplates().map((t) => ({ value: 'user:' + t.id, label: templateLabel(t) })),
  ];
}

function allStepTemplateOptions() {
  const built = builtinStepTemplates(editorTemplateContext());
  return [
    ...built.map((t) => ({ value: t.key, label: templateLabel(t) })),
    ...userStepTemplates().map((t) => ({ value: 'user:' + t.id, label: templateLabel(t) })),
  ];
}

async function resolveChainTemplate(value) {
  if (!value) return null;
  if (value.startsWith('user:')) {
    const t = userChainTemplates().find((x) => x.id === value.slice(5));
    return t ? clone(t) : null;
  }
  if (value.startsWith('builtin:')) {
    const key = value.slice(8);
    await ensureForTemplate(key);
    return clone(chainTemplates(editorTemplateContext()).find((x) => x.key === key) || null);
  }
  return null;
}

async function resolveStepTemplate(value) {
  if (!value) return null;
  if (value.startsWith('user:')) {
    const t = userStepTemplates().find((x) => x.id === value.slice(5));
    return t?.node ? clone(t.node) : null;
  }
  if (value.startsWith('builtin:')) {
    const [, chainKey, idx] = value.split(':');
    await ensureForTemplate(chainKey);
    return builtinStepNode(chainKey, Number(idx), editorTemplateContext());
  }
  return null;
}

function syncDraftSlots() {
  if (!chain) return;
  if (!chain.drafts || typeof chain.drafts !== 'object' || Array.isArray(chain.drafts)) chain.drafts = {};
  // Указанный в источниках код 3xx сразу создаёт слот черновика (пока пустой),
  // даже если шаг-производитель ещё не назначен.
  for (const n of chain.nodes || []) {
    for (const raw of n.sourceCodes || []) {
      const code = normCode(raw, '3');
      if (code && !chain.drafts[code]) {
        chain.drafts[code] = { code, title: '', producerNodeId: null, content: '', updatedAt: 0 };
      }
    }
  }
  for (const n of chain.nodes || []) {
    if (n.type !== 'ai') continue;
    const code = normCode(n.draftCode, '3');
    if (!code) continue;
    n.draftCode = code;
    const prev = chain.drafts[code] && typeof chain.drafts[code] === 'object' ? chain.drafts[code] : {};
    chain.drafts[code] = {
      code,
      title: n.name || prev.title || '',
      producerNodeId: n.id,
      content: typeof prev.content === 'string' ? prev.content : '',
      updatedAt: prev.updatedAt || 0,
    };
  }
}

function usedDraftCodes(exceptNodeId = null) {
  const set = new Set();
  for (const n of chain.nodes || []) {
    if (n.id === exceptNodeId) continue;
    const c = normCode(n.draftCode, '3');
    if (c) set.add(c);
  }
  return set;
}

function freeDraftCode(exceptNodeId = null) {
  return nextCode('3', [...usedDraftCodes(exceptNodeId), ...Object.keys(chain.drafts || {})]);
}

function renameDraftReferences(oldCode, newCode) {
  for (const n of chain.nodes || []) {
    if (Array.isArray(n.sourceCodes)) {
      n.sourceCodes = [
        ...new Set(n.sourceCodes.map((c) => (c === oldCode ? newCode : c)).filter(Boolean)),
      ];
    }
    if (typeof n.prompt === 'string') {
      if (newCode) n.prompt = n.prompt.replaceAll(`{{draft:${oldCode}}}`, `{{draft:${newCode}}}`);
      else n.prompt = n.prompt.replaceAll(`{{draft:${oldCode}}}`, '');
    }
  }
}

function renameDraftSlot(oldCode, newCode) {
  if (!chain.drafts || !oldCode || oldCode === newCode) return;
  if (newCode && chain.drafts[oldCode]) {
    chain.drafts[newCode] = { ...chain.drafts[oldCode], code: newCode };
    delete chain.drafts[oldCode];
  } else if (!newCode && chain.drafts[oldCode] && !chain.drafts[oldCode].content) {
    delete chain.drafts[oldCode];
  }
}

function renameStepReferences(oldCode, newCode) {
  for (const n of chain.nodes || []) {
    if (n.type === 'condition' && n.sourceCode === oldCode) n.sourceCode = newCode;
    if (typeof n.prompt === 'string') {
      n.prompt = n.prompt
        .replaceAll(`{{json:${oldCode}.`, `{{json:${newCode}.`)
        .replaceAll(`{{json:${oldCode}}}`, `{{json:${newCode}}}`);
    }
  }
}

export async function renderChainEditor(root, cid) {
  chatId = cid;
  const chat = getChat(cid);
  if (!chat) {
    root.innerHTML = '<div class="empty"><h2>Чат не найден</h2></div>';
    return;
  }
  chain = chainForChat(cid);
  if (!chain) return renderEmpty(root);
  if (!chain.nodes) chain.nodes = [];
  syncDraftSlots();
  chain.visualizer = normalizeVisualizer(chain.visualizer);

  const hasAnswer = chain.nodes.some((n) => n.type === 'ai' && n.output === 'answer');
  const opts = allChainTemplateOptions();
  root.innerHTML = `
  <div class="page chain-page">
    <header class="page-head">
      <button class="icon-btn" id="back" title="К чату">${icon('back', 20)}</button>
      <h1>Цепочка</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
      <button class="btn btn-sm" id="save-chain-tpl">${icon('save', 15)} В шаблоны</button>
    </header>
    <p class="muted small">Чат: ${esc(chat.title)}. Шаги выполняются по зависимостям. У каждого шага свой промт, доступ к материалам и назначение результата.</p>

    <div class="field chain-tpl-bar">
      <label>Шаблон цепочки</label>
      <select class="input" id="chain-tpl-select">
        <option value="">Выберите шаблон, чтобы заменить шаги…</option>
        ${opts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}
      </select>
      <div class="field-hint">Списки шаблонов цепочек и шагов — выпадающие. Свои шаблоны сохраняются в настройках приложения.</div>
    </div>

    <div class="chain-name-field">
      <input class="input" id="chain-name" value="${esc(chain.name)}" placeholder="Название цепочки">
    </div>

    ${!hasAnswer ? `<div class="notice warn">${icon('alert', 16)} Ни один шаг не отдаёт ответ игроку. В ответе будет пусто — выберите «Ответ игроку» хотя бы у одного шага.</div>` : ''}

    <div id="visualizer-box"></div>

    <div class="chain-list" id="chain-list">
      ${chain.nodes.map((n, i) => nodeCard(n, i)).join('') || '<div class="empty-line">Пока нет шагов.</div>'}
    </div>

    <div class="chain-add">
      <button class="btn" data-add="ai">${icon('plus', 15)} Шаг</button>
      <button class="btn" data-add="parallel">${icon('branch', 15)} Параллельно</button>
      <button class="btn" data-add="condition">${icon('branch', 15)} Условие</button>
      <button class="btn" data-add="image">${icon('image', 15)} Картинка</button>
    </div>
    <div class="chain-add chain-add-tpl">
      <select class="input" id="step-tpl-add" aria-label="Шаблон шага для добавления">
        <option value="">Шаблон шага…</option>
        ${allStepTemplateOptions().map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}
      </select>
      <button class="btn" id="add-step-tpl">${icon('plus', 15)} Добавить из шаблона</button>
    </div>

    <div class="chain-foot">
      <button class="btn btn-primary" id="to-chat2">${icon('chat', 16)} Вернуться в чат</button>
      <button class="btn" id="del-chain">${icon('trash', 16)} Удалить цепочку</button>
    </div>
  </div>`;

  bind(root);
  renderVisualizerBox(root);
}

function renderEmpty(root) {
  const opts = allChainTemplateOptions();
  const built = opts.filter((o) => o.value.startsWith('builtin:')).length;
  root.innerHTML = `
  <div class="page chain-page">
    <header class="page-head">
      <button class="icon-btn" id="back">${icon('back', 20)}</button>
      <h1>Цепочка</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
    </header>
    <p class="muted">У этого чата пока обычный режим: одно сообщение — один ответ. Можно собрать цепочку из шагов или начать с готовой схемы.</p>
    <div class="tpl-list">
      ${opts
        .map(
          (o) => `<button class="tpl" data-tpl="${esc(o.value)}">
        <div class="tpl-name">${esc(o.label)}</div>
        <div class="tpl-about">${o.value.startsWith('user:') ? 'Мой шаблон' : 'Встроенная схема'}</div>
      </button>`
        )
        .join('')}
    </div>
    <div class="row gap" style="margin-top:16px"><button class="btn" id="blank">${icon('plus', 15)} Собрать с нуля</button></div>
  </div>`;
  const goChat = () => navigate('/chat/' + chatId);
  root.querySelector('#back').onclick = goChat;
  root.querySelector('#to-chat').onclick = goChat;
  root.querySelector('#blank').onclick = async () => {
    chain = await saveChain({ chatId, name: 'Моя цепочка', nodes: [], drafts: {}, visualizer: { enabled: false } });
    await saveChat({ ...getChat(chatId), chainId: chain.id });
    renderChainEditor(root, chatId);
  };
  root.querySelectorAll('[data-tpl]').forEach((b) => {
    b.onclick = async () => {
      const t = await resolveChainTemplate(b.dataset.tpl);
      if (!t) return;
      chain = await saveChain({
        chatId,
        name: t.name,
        nodes: clone(t.nodes),
        drafts: {},
        visualizer: t.visualizer ? clone(t.visualizer) : { enabled: false },
      });
      await saveChat({ ...getChat(chatId), chainId: chain.id });
      renderChainEditor(root, chatId);
    };
  });
}

function codeInput(prefix, two, attrs = '') {
  return `<span class="code-edit"><span class="code-fixed">${prefix}</span><input class="code-two" inputmode="numeric" maxlength="2" autocomplete="off" ${attrs} value="${esc(two || '')}"></span>`;
}

function outputText(n) {
  if (n.type !== 'ai') return '';
  if (n.output === 'answer') {
    return ` · <b class="accent">ответ игроку</b>${n.draftCode ? ` · копия в черновик ${esc(n.draftCode)}` : ''}`;
  }
  if (n.output === 'draft') return ` · → черновик ${esc(n.draftCode || '?')}`;
  if (n.output === 'notebook') return ` · → блокнот ${esc(n.notebookCode || '?')}`;
  return '';
}

function nodeCard(n, i) {
  const deps = (n.deps || []).map(codeOf).filter(Boolean);
  const two = (n.code || String(i + 1).padStart(3, '0')).slice(1);
  return `<div class="node node-${n.type}" data-node="${n.id}">
    <div class="node-head">
      <div class="node-title">
        ${codeInput('0', two, `data-code aria-label="Код шага" title="Код шага 0xx. Первая цифра 0 закреплена; измените две последние."`)}
        ${icon(TYPE_ICON[n.type], 15)}
        <input class="node-name" data-f="name" value="${esc(n.name)}" placeholder="Название шага">
      </div>
      <div class="node-tools">
        <button class="mini-btn" data-move="up" title="Выше">${icon('up', 14)}</button>
        <button class="mini-btn" data-move="down" title="Ниже">${icon('down', 14)}</button>
        <button class="mini-btn danger" data-del title="Удалить шаг">${icon('trash', 15)}</button>
      </div>
    </div>
    <div class="node-sub">
      ${TYPE_LABEL[n.type]} · код ${esc(n.code)}
      ${deps.length ? ` · после шагов ${deps.join(', ')}` : ' · без зависимостей'}
      ${outputText(n)}
    </div>
    ${n.type === 'ai' ? aiFields(n) : n.type === 'condition' ? conditionFields(n) : imageFields(n)}
    <div class="node-tpl-row">
      <button class="btn btn-sm" data-apply-step-tpl>${icon('layers', 14)} Шаблон шага</button>
      <button class="btn btn-sm" data-save-step-tpl>${icon('save', 14)} Сохранить как шаблон</button>
    </div>
  </div>`;
}

function depPicker(n) {
  const others = chain.nodes.filter((x) => x.id !== n.id);
  return `<details class="adv">
    <summary>Зависимости (после каких шагов запускать): ${(n.deps || []).map(codeOf).filter(Boolean).join(', ') || 'нет'}</summary>
    <div class="hint">Шаг запускается после выбранных. Если ничего не выбрано — это стартовый шаг. Зависимости задают только порядок, доступ к материалам настраивается списком кодов ниже.</div>
    <div class="pick-list tight">
      ${others
        .map(
          (x) => `<label class="pick small"><input type="checkbox" data-dep="${x.id}" ${(n.deps || []).includes(x.id) ? 'checked' : ''}><div><div class="pick-title">${esc(codeLabel(x.code, x.name))}</div></div></label>`
        )
        .join('') || '<div class="muted small">Других шагов нет</div>'}
    </div>
  </details>`;
}

function keyOptions(selectedId) {
  return `<option value="">ключ по умолчанию</option>${sortedKeys().map((k) => `<option value="${k.id}" ${selectedId === k.id ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}`;
}

function notebookOptions(selectedCode, emptyLabel = '— выберите —') {
  return `<option value="">${esc(emptyLabel)}</option>${S.notebooks
    .slice()
    .sort((a, b) => (a.code || '').localeCompare(b.code || ''))
    .map((b) => `<option value="${b.code}" ${selectedCode === b.code ? 'selected' : ''}>${esc(codeLabel(b.code, b.name))}</option>`)
    .join('')}`;
}

function materialChoices() {
  const blocks = S.blocks
    .filter((b) => b.code)
    .map((b) => ({ code: b.code, title: codeLabel(b.code, b.name) }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const notebooks = S.notebooks
    .filter((n) => n.code)
    .map((n) => ({ code: n.code, title: codeLabel(n.code, n.name) }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const draftMap = new Map();
  for (const [code, slot] of Object.entries(chain.drafts || {})) {
    if (normCode(code, '3')) draftMap.set(code, slot);
  }
  for (const n of chain.nodes || []) {
    const code = normCode(n.draftCode, '3');
    if (code) draftMap.set(code, { ...(draftMap.get(code) || {}), title: n.name || draftMap.get(code)?.title || '' });
  }
  const drafts = [...draftMap.entries()]
    .map(([code, slot]) => ({ code, title: codeLabel(code, slot.title || '') }))
    .sort((a, b) => a.code.localeCompare(b.code));
  return { blocks, notebooks, drafts };
}

function sourceChoices(n) {
  const selected = new Set(n.sourceCodes || []);
  const { blocks, notebooks, drafts } = materialChoices();
  const group = (title, items, emptyText) => `<div class="src-group">
    <div class="src-group-title">${title}</div>
    ${
      items.length
        ? items
            .map(
              (x) => `<label class="pick small"><input type="checkbox" data-src="${x.code}" ${selected.has(x.code) ? 'checked' : ''}><div><div class="pick-title">${esc(x.title)}</div></div></label>`
            )
            .join('')
        : `<div class="muted small">${emptyText}</div>`
    }
  </div>`;
  return `${group('Блоки 1xx', blocks, 'Блоков пока нет')}
    ${group('Блокноты 2xx', notebooks, 'Блокнотов пока нет')}
    ${group('Черновики 3xx', drafts, 'Черновиков пока нет — впишите код в поле списка')}`;
}

function sourceField(n) {
  return `<div class="field">
    <label>Откуда брать информацию (коды через запятую или пробел)</label>
    <input class="input mono" data-f="sourceInput" value="${esc((n.sourceCodes || []).join(', '))}" placeholder="106, 212, 301" spellcheck="false">
    <div class="field-hint">1xx — блок, 2xx — блокнот, 3xx — черновик. Черновик можно указать заранее, даже если его ещё никто не создал. Эти материалы уходят ИИ отдельно от промта и не считаются инструкциями.</div>
  </div>
  <details class="adv"><summary>Выбрать материалы галочками (${(n.sourceCodes || []).length})</summary>
    <div class="src-picker">${sourceChoices(n)}</div>
  </details>`;
}

function aiFields(n) {
  const draftTwo = normCode(n.draftCode, '3')?.slice(1) || '';
  const isNotebookOut = n.output === 'notebook';
  return `
  <div class="field"><label>Промпт шага — главная инструкция для этого ИИ</label><textarea class="input" data-f="prompt" rows="4" placeholder="Что должен сделать этот шаг…">${esc(n.prompt || '')}</textarea></div>
  <div class="grid2">
    <div class="field"><label>Ключ</label><select class="input" data-f="keyId">${keyOptions(n.keyId)}</select></div>
    <div class="field"><label>Модель (если другая)</label><input class="input mono" data-f="model" value="${esc(n.model || '')}" placeholder="по умолчанию"></div>
    <div class="field"><label>Куда результат</label>
      <select class="input" data-f="output">
        <option value="draft" ${n.output === 'draft' ? 'selected' : ''}>скрытый черновик</option>
        <option value="answer" ${n.output === 'answer' ? 'selected' : ''}>ответ игроку</option>
        <option value="notebook" ${n.output === 'notebook' ? 'selected' : ''}>запись в блокнот</option>
      </select>
    </div>
    ${
      isNotebookOut
        ? `<div class="field"><label>Блокнот для записи (2xx)</label><select class="input" data-f="notebookCode">${notebookOptions(n.notebookCode)}</select></div>`
        : `<div class="field"><label>Черновик 3xx ${n.output === 'draft' ? '(куда результат)' : '(необязательная копия)'}</label>
            ${codeInput('3', draftTwo, `data-f="draft2" aria-label="Код черновика"`)}
            <div class="field-hint">${n.output === 'draft' ? 'Обязателен для скрытого черновика.' : 'Можно оставить пустым.'}</div>
          </div>`
    }
  </div>
  ${sourceField(n)}
  <div class="access-row">
    <label class="check"><input type="checkbox" data-f="historyEnabled" ${n.historyEnabled !== false ? 'checked' : ''}> История чата</label>
    <input class="input tiny num" type="number" min="0" max="60" data-f="history" value="${Number(n.history) || 0}" ${n.historyEnabled === false ? 'disabled' : ''} aria-label="Сколько сообщений истории">
    <span class="muted small">сообщений</span>
  </div>
  <div class="field"><label>Также дописать в блокнот</label>
    <select class="input" data-f="alsoNotebookCode">${notebookOptions(n.alsoNotebookCode, '— не нужно —')}</select>
  </div>
  <label class="check"><input type="checkbox" data-f="parseJSON" ${n.parseJSON ? 'checked' : ''}> Разбирать ответ как JSON (для маршрутизатора)</label>
  ${depPicker(n)}`;
}

function conditionFields(n) {
  const aiNodes = chain.nodes.filter((x) => x.type === 'ai');
  return `<div class="grid2">
    <div class="field"><label>Шаг-источник (вернул JSON)</label>
      <select class="input" data-f="sourceCode"><option value="">—</option>${aiNodes.map((x) => `<option value="${x.code}" ${n.sourceCode === x.code ? 'selected' : ''}>${esc(codeLabel(x.code, x.name))}</option>`).join('')}</select>
    </div>
    <div class="field"><label>Поле</label><input class="input mono" data-f="path" value="${esc(n.path || '')}" placeholder="например new_npc"></div>
    <div class="field"><label>Проверка</label>
      <select class="input" data-f="op">
        <option value="truthy" ${n.op === 'truthy' ? 'selected' : ''}>есть значение</option>
        <option value="eq" ${n.op === 'eq' ? 'selected' : ''}>равно</option>
        <option value="neq" ${n.op === 'neq' ? 'selected' : ''}>не равно</option>
        <option value="contains" ${n.op === 'contains' ? 'selected' : ''}>содержит</option>
        <option value="empty" ${n.op === 'empty' ? 'selected' : ''}>пусто</option>
      </select>
    </div>
    <div class="field"><label>Значение</label><input class="input" data-f="value" value="${esc(n.value || '')}" placeholder="например опасно"></div>
  </div>
  <p class="muted small">Если условие не выполнено, шаги, которые от него зависят, пропускаются.</p>
  ${depPicker(n)}`;
}

function imageFields(n) {
  const provider = n.imageProvider || 'pollinations';
  const info = IMAGE_PRESETS[provider];
  const needsKey = info?.kind === 'openai';
  const keySel = needsKey
    ? `<div class="field"><label>Ключ (для сервиса с ключом)</label><select class="input" data-f="imageKeyId">${keyOptions(n.imageKeyId)}</select></div>`
    : '';
  return `<div class="grid2">
    <div class="field"><label>Сервис картинок</label>
      <select class="input" data-f="imageProvider">
        ${Object.entries(IMAGE_PRESETS)
          .map(([key, p]) => `<option value="${key}" ${provider === key ? 'selected' : ''}>${esc(p.label)}</option>`)
          .join('')}
      </select>
    </div>
    <div class="field"><label>Размер (длина/ширина, px)</label><input class="input" type="number" data-f="imageSize" value="${Number(n.imageSize) || 1024}"></div>
    <div class="field"><label>Модель картинок (необязательно)</label><input class="input mono" data-f="imageModel" value="${esc(n.imageModel || '')}" placeholder="например flux или gpt-image-1"></div>
  </div>
  ${keySel}
  <div class="field"><label>Что нарисовать</label><textarea class="input" data-f="prompt" rows="3" placeholder="Можно вставлять {{json:001.поле}}, {{draft:301}} или {{input}}">${esc(n.prompt || '')}</textarea></div>
  ${depPicker(n)}`;
}

function bind(root) {
  root.querySelectorAll('textarea.input').forEach((t) => {
    const grow = () => {
      t.style.height = 'auto';
      t.style.height = Math.min(t.scrollHeight + 2, 280) + 'px';
    };
    grow();
    t.addEventListener('input', grow);
  });
  const goChat = () => navigate('/chat/' + chatId);
  root.querySelector('#back').onclick = goChat;
  root.querySelector('#to-chat').onclick = goChat;
  root.querySelector('#to-chat2').onclick = goChat;
  root.querySelector('#chain-name').onchange = (e) => {
    chain.name = e.target.value.trim() || 'Моя цепочка';
    touch();
  };
  root.querySelector('#chain-tpl-select').onchange = async (e) => {
    const value = e.target.value;
    e.target.value = '';
    if (!value) return;
    const tpl = await resolveChainTemplate(value);
    if (!tpl) return;
    if (chain.nodes?.length) {
      const ok = await confirmDlg('Заменить текущие шаги шаблоном? Несохранённые ручные изменения шагов будут потеряны.', { danger: true });
      if (!ok) return;
    }
    await flushTouch();
    chain.nodes = clone(tpl.nodes || []);
    chain.name = tpl.name || chain.name;
    chain.drafts = {};
    chain.visualizer = tpl.visualizer ? clone(tpl.visualizer) : { enabled: false };
    syncDraftSlots();
    chain = await saveChain(chain);
    renderChainEditor(root, chatId);
    toast('Шаблон цепочки применён', 'ok');
  };
  root.querySelector('#save-chain-tpl').onclick = async () => {
    const name = await promptDlg('Сохранить цепочку как шаблон', {
      value: chain.name || 'Моя цепочка',
      hint: 'Сохранятся шаги, их настройки и настройки визуализации. Содержимое черновиков в шаблон не входит.',
    });
    if (name === null) return;
    const clean = name.trim();
    if (!clean) return toast('Нужно название шаблона', 'warn');
    const existing = userChainTemplates();
    const built = chainTemplates(editorTemplateContext()).length;
    const nums = [...existing.map((t) => Number(t.num) || 0), built];
    const num = String(Math.max(0, ...nums) + 1).padStart(2, '0');
    await flushTouch();
    await saveSettings({
      chainTemplates: [
        ...existing,
        {
          id: uid('ct_'),
          num,
          name: clean,
          about: 'Мой шаблон цепочки',
          nodes: clone(chain.nodes || []),
          visualizer: clone(chain.visualizer || { enabled: false }),
          user: true,
        },
      ],
    });
    toast('Шаблон цепочки сохранён', 'ok');
    renderChainEditor(root, chatId);
  };
  root.querySelector('#del-chain').onclick = async () => {
    if (!(await confirmDlg('Удалить цепочку? Чат вернётся к обычному режиму.', { danger: true }))) return;
    clearTimeout(saveTimer);
    await removeChain(chain.id);
    await saveChat({ ...getChat(chatId), chainId: null });
    navigate('/chat/' + chatId);
  };

  root.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => addNode(b.dataset.add, root);
  });
  root.querySelector('#add-step-tpl').onclick = async () => {
    const sel = root.querySelector('#step-tpl-add');
    const value = sel.value;
    if (!value) return toast('Выберите шаблон шага', 'warn');
    const base = await resolveStepTemplate(value);
    if (!base) return;
    await addNodeFromTemplate(base, root);
  };

  root.querySelectorAll('.node').forEach((el) => {
    const id = el.dataset.node;
    const node = nodeOf(id);
    if (!node) return;
    el.querySelector('[data-del]').onclick = async () => {
      if (!(await confirmDlg(`Удалить шаг «${node.name || node.code}»?`, { danger: true }))) return;
      chain.nodes = chain.nodes.filter((x) => x.id !== id);
      for (const x of chain.nodes) {
        x.deps = (x.deps || []).filter((d) => d !== id);
        if (x.type === 'condition' && x.sourceCode === node.code) x.sourceCode = '';
      }
      syncDraftSlots();
      touch();
      renderChainEditor(document.getElementById('view'), chatId);
    };
    el.querySelectorAll('[data-move]').forEach((b) => {
      b.onclick = () => {
        const i = chain.nodes.indexOf(node);
        const to = b.dataset.move === 'up' ? i - 1 : i + 1;
        if (to < 0 || to >= chain.nodes.length) return;
        chain.nodes.splice(i, 1);
        chain.nodes.splice(to, 0, node);
        touch();
        renderChainEditor(document.getElementById('view'), chatId);
      };
    });

    const codeInp = el.querySelector('[data-code]');
    if (codeInp) {
      codeInp.onchange = () => {
        const two = digits2(codeInp.value);
        if (!two) {
          toast('Код шага — две цифры от 01 до 99', 'warn');
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        const newCode = '0' + two;
        if (chain.nodes.some((x) => x.id !== node.id && x.code === newCode)) {
          toast(`Код ${newCode} уже занят другим шагом`, 'err');
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        if (newCode !== node.code) {
          const old = node.code;
          node.code = newCode;
          renameStepReferences(old, newCode);
        }
        touch();
        renderChainEditor(document.getElementById('view'), chatId);
      };
    }

    el.querySelectorAll('[data-f]').forEach((inp) => {
      inp.onchange = async () => {
        const f = inp.dataset.f;
        let v = inp.type === 'checkbox' ? inp.checked : inp.value;

        if (f === 'sourceInput') {
          const parsed = parseCodeList(v);
          if (parsed.invalid.length) {
            toast('Не распознаны коды: ' + parsed.invalid.join(', ') + '. Нужны три цифры: 1xx, 2xx или 3xx.', 'err');
            renderChainEditor(document.getElementById('view'), chatId);
            return;
          }
          node.sourceCodes = parsed.codes;
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        if (f === 'historyEnabled') {
          node.historyEnabled = v;
          if (v && !(Number(node.history) > 0)) node.history = 6;
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        if (f === 'draft2') {
          const raw = String(v).trim();
          if (!raw) {
            if (node.output === 'draft') {
              toast('Для скрытого черновика укажите код 3xx', 'warn');
              renderChainEditor(document.getElementById('view'), chatId);
              return;
            }
            const old = normCode(node.draftCode, '3');
            node.draftCode = null;
            if (old) {
              renameDraftReferences(old, null);
              renameDraftSlot(old, null);
            }
            syncDraftSlots();
            touch();
            renderChainEditor(document.getElementById('view'), chatId);
            return;
          }
          const two = digits2(raw);
          if (!two) {
            toast('Код черновика — две цифры от 01 до 99', 'warn');
            renderChainEditor(document.getElementById('view'), chatId);
            return;
          }
          const newCode = '3' + two;
          if (chain.nodes.some((x) => x.id !== node.id && x.draftCode === newCode)) {
            toast(`Черновик ${newCode} уже создаёт другой шаг`, 'err');
            renderChainEditor(document.getElementById('view'), chatId);
            return;
          }
          const old = normCode(node.draftCode, '3');
          if (old !== newCode) {
            node.draftCode = newCode;
            if (old) renameDraftReferences(old, newCode);
            renameDraftSlot(old, newCode);
          }
          syncDraftSlots();
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        if (['history', 'imageSize'].includes(f)) v = Number(v) || 0;
        node[f] = v;
        if (f === 'output') {
          if (v === 'draft' && !normCode(node.draftCode, '3')) node.draftCode = freeDraftCode(node.id);
          if (v === 'notebook' && !normCode(node.notebookCode, '2')) node.notebookCode = S.notebooks[0]?.code || null;
          syncDraftSlots();
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        if (f === 'imageProvider') {
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
        touch();
      };
    });

    el.querySelectorAll('[data-src]').forEach((cb) => {
      cb.onchange = () => {
        const set = new Set(node.sourceCodes || []);
        if (cb.checked) set.add(cb.dataset.src);
        else set.delete(cb.dataset.src);
        node.sourceCodes = [...set];
        const list = el.querySelector('[data-f="sourceInput"]');
        if (list) list.value = node.sourceCodes.join(', ');
        touch();
      };
    });

    el.querySelectorAll('[data-dep]').forEach((cb) => {
      cb.onchange = () => {
        const set = new Set(node.deps || []);
        if (cb.checked) set.add(cb.dataset.dep);
        else set.delete(cb.dataset.dep);
        node.deps = [...set];
        touch();
        renderChainEditor(document.getElementById('view'), chatId);
      };
    });

    el.querySelector('[data-apply-step-tpl]').onclick = () => openStepTemplateModal(node);
    el.querySelector('[data-save-step-tpl]').onclick = () => saveStepTemplate(node);
  });
}

function openStepTemplateModal(node) {
  const built = builtinStepTemplates(editorTemplateContext());
  const user = userStepTemplates();
  const rows = [
    ...built.map((t) => ({
      value: t.key,
      label: templateLabel(t),
      about: t.about,
    })),
    ...user.map((t) => ({
      value: 'user:' + t.id,
      label: templateLabel(t),
      about: t.about || 'Мой шаблон шага',
    })),
  ];
  const m = openModal({
    title: 'Шаблон шага',
    body: `<p class="muted small">Выбранный шаблон заменит настройки шага «${esc(node.code)} ${esc(node.name || '')}», сохранив его код и зависимости.</p>
      <div class="tpl-list">${rows
        .map(
          (r) => `<button class="tpl" data-step-tpl="${esc(r.value)}"><div class="tpl-name">${esc(r.label)}</div><div class="tpl-about">${esc(r.about || '')}</div></button>`
        )
        .join('')}</div>`,
    size: 'md',
  });
  m.el.querySelectorAll('[data-step-tpl]').forEach((btn) => {
    btn.onclick = async () => {
      const base = await resolveStepTemplate(btn.dataset.stepTpl);
      if (!base) return;
      applyStepTemplateToNode(node, base);
      m.close();
    };
  });
}

function applyStepTemplateToNode(node, base) {
  const tpl = clone(base);
  const tplDraft = normCode(tpl.draftCode, '3');
  let newDraft = null;
  if (tplDraft || tpl.output === 'draft') {
    const used = usedDraftCodes(node.id);
    newDraft = tplDraft && !used.has(tplDraft) ? tplDraft : freeDraftCode(node.id);
    if (tplDraft && newDraft !== tplDraft) {
      tpl.sourceCodes = (tpl.sourceCodes || []).map((c) => (c === tplDraft ? newDraft : c));
      if (typeof tpl.prompt === 'string') tpl.prompt = tpl.prompt.replaceAll(`{{draft:${tplDraft}}}`, `{{draft:${newDraft}}}`);
    }
  }
  const next = { ...tpl, id: node.id, code: node.code, deps: [...(node.deps || [])], draftCode: newDraft };
  delete next.tplName;
  for (const k of Object.keys(node)) {
    if (!(k in next)) delete node[k];
  }
  Object.assign(node, next);
  if (node.type === 'ai' && node.output === 'draft' && !node.draftCode) node.draftCode = freeDraftCode(node.id);
  syncDraftSlots();
  touch();
  renderChainEditor(document.getElementById('view'), chatId);
  toast('Шаблон шага применён', 'ok');
}

async function saveStepTemplate(node) {
  const name = await promptDlg('Сохранить шаг как шаблон', {
    value: node.tplName || node.name || 'Шаг',
    hint: 'Сохранятся тип шага, промт, ключ и модель, доступы к материалам, назначение результата и прочие настройки шага.',
  });
  if (name === null) return;
  const clean = name.trim();
  if (!clean) return toast('Нужно название шаблона', 'warn');
  const snapshot = clone(node);
  delete snapshot.id;
  delete snapshot.deps;
  delete snapshot.code;
  delete snapshot.tplName;
  const existing = userStepTemplates();
  const built = builtinStepTemplates(editorTemplateContext());
  const nums = [...built.map((t) => Number(t.num) || 0), ...existing.map((t) => Number(t.num) || 0)];
  const num = String(Math.max(0, ...nums) + 1).padStart(2, '0');
  await saveSettings({
    stepTemplates: [
      ...existing,
      { id: uid('st_'), num, name: clean, about: 'Мой шаблон шага', user: true, node: snapshot },
    ],
  });
  toast('Шаблон шага сохранён', 'ok');
  renderChainEditor(document.getElementById('view'), chatId);
}

function prepareNodeFromTemplate(base, { deps = [] } = {}) {
  const tpl = clone(base);
  const stepCode = nextCode('0', chain.nodes.map((n) => n.code));
  const tplDraft = normCode(tpl.draftCode, '3');
  let draftCode = null;
  if (tplDraft || tpl.output === 'draft') {
    const used = usedDraftCodes();
    draftCode = tplDraft && !used.has(tplDraft) ? tplDraft : freeDraftCode();
    if (tplDraft && draftCode !== tplDraft) {
      tpl.sourceCodes = (tpl.sourceCodes || []).map((c) => (c === tplDraft ? draftCode : c));
      if (typeof tpl.prompt === 'string') tpl.prompt = tpl.prompt.replaceAll(`{{draft:${tplDraft}}}`, `{{draft:${draftCode}}}`);
    }
  }
  const node = {
    ...tpl,
    id: uid('s_'),
    code: stepCode,
    deps: [...deps],
    draftCode,
  };
  delete node.tplName;
  return node;
}

async function addNodeFromTemplate(base, root) {
  const last = chain.nodes[chain.nodes.length - 1];
  const node = prepareNodeFromTemplate(base, { deps: last ? [last.id] : [] });
  if (node.type === 'ai' && node.output === 'draft' && !node.draftCode) node.draftCode = freeDraftCode(node.id);
  if (!Array.isArray(node.sourceCodes)) node.sourceCodes = node.type === 'ai' ? [...editorTemplateContext().blockCodes] : [];
  chain.nodes.push(node);
  syncDraftSlots();
  touch();
  renderChainEditor(root, chatId);
  setTimeout(() => {
    document.querySelector(`[data-node="${node.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 50);
}

function addNode(kind, root) {
  const last = chain.nodes[chain.nodes.length - 1];
  const base = {
    id: 's_' + Math.random().toString(36).slice(2, 9),
    type: 'ai',
    code: nextCode('0', chain.nodes.map((n) => n.code)),
    name: 'Шаг',
    deps: [],
    prompt: '',
    keyId: null,
    model: '',
    history: 6,
    historyEnabled: true,
    sourceCodes: kind === 'ai' || kind === 'parallel' ? [...editorTemplateContext().blockCodes] : [],
    parseJSON: false,
    output: 'draft',
    draftCode: null,
    notebookCode: null,
    alsoNotebookCode: null,
  };
  let node;
  if (kind === 'ai') node = { ...base, name: `Шаг ${chain.nodes.length + 1}`, deps: last ? [last.id] : [], draftCode: freeDraftCode() };
  if (kind === 'parallel') {
    node = {
      ...base,
      name: `Ветка ${chain.nodes.length + 1}`,
      deps: last ? [...(last.deps || [])] : [],
      draftCode: freeDraftCode(),
    };
  }
  if (kind === 'condition')
    node = {
      ...base,
      type: 'condition',
      name: 'Условие',
      output: null,
      deps: last ? [last.id] : [],
      sourceCode: last?.type === 'ai' ? last.code : '',
      sourceId: last?.id || '',
      path: '',
      op: 'truthy',
      value: '',
    };
  if (kind === 'image')
    node = {
      ...base,
      type: 'image',
      name: 'Картинка',
      output: null,
      imageProvider: 'pollinations',
      imageSize: 1024,
      prompt: '',
      deps: last ? [last.id] : [],
    };
  chain.nodes.push(node);
  syncDraftSlots();
  touch();
  renderChainEditor(root, chatId);
  setTimeout(() => {
    document.querySelector(`[data-node="${node.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 50);
}

function renderVisualizerBox(root) {
  const box = root.querySelector('#visualizer-box');
  if (!box) return;
  const cfg = ensureVisualizerResources(chain.visualizer);
  chain.visualizer = cfg;
  const tpls = visualizerTemplates();
  const textRows = cfg.textResources
    .map((r) => {
      const k = S.keys.find((x) => x.id === r.keyId);
      if (!k) return '';
      return `<div class="viz-res-row">
        <label class="check viz-check"><input type="checkbox" data-viz-res data-viz-kind="text" data-viz-id="${esc(r.keyId)}" ${r.enabled ? 'checked' : ''}> ${esc(keyLabel(k))}</label>
        <input class="input mono viz-model" data-viz-model data-viz-kind="text" data-viz-id="${esc(r.keyId)}" value="${esc(r.model || '')}" placeholder="${esc(k.model || 'модель из ключа')}" aria-label="Модель для ${esc(keyLabel(k))}">
        <button class="mini-btn" data-viz-move="up" data-viz-kind="text" data-viz-id="${esc(r.keyId)}" title="Выше">${icon('up', 14)}</button>
        <button class="mini-btn" data-viz-move="down" data-viz-kind="text" data-viz-id="${esc(r.keyId)}" title="Ниже">${icon('down', 14)}</button>
      </div>`;
    })
    .join('');

  const imageRows = cfg.imageResources
    .map((r) => {
      const key = r.provider === 'openai' ? S.keys.find((k) => k.id === r.keyId) : null;
      if (r.provider === 'openai' && !key) return '';
      const label =
        r.provider === 'openai'
          ? `Ключ: ${keyLabel(key)}`
          : IMAGE_PRESETS[r.provider]?.label || r.provider;
      const placeholder =
        r.provider === 'openai'
          ? 'gpt-image-1'
          : r.provider === 'pollinations'
            ? 'например flux'
            : r.provider === 'perchance1'
              ? 'не используется'
              : r.provider === 'perchance2'
                ? 'sir-image-fast / sir-image-full'
                : 'модель (необязательно)';
      const modelControl =
        r.provider === 'perchance2'
          ? `<select class="input mono viz-model" data-viz-model data-viz-kind="image" data-viz-id="${esc(r.id)}" aria-label="Модель для ${esc(label)}">
              ${PERCHANCE2_MODELS.map((m) => `<option value="${esc(m)}" ${(r.model || 'sir-image-fast') === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
            </select>`
          : `<input class="input mono viz-model" data-viz-model data-viz-kind="image" data-viz-id="${esc(r.id)}" value="${esc(r.model || '')}" placeholder="${placeholder}" aria-label="Модель для ${esc(label)}">`;
      return `<div class="viz-res-row">
        <label class="check viz-check"><input type="checkbox" data-viz-res data-viz-kind="image" data-viz-id="${esc(r.id)}" ${r.enabled ? 'checked' : ''}> ${esc(label)}</label>
        ${modelControl}
        <button class="mini-btn" data-viz-move="up" data-viz-kind="image" data-viz-id="${esc(r.id)}" title="Выше">${icon('up', 14)}</button>
        <button class="mini-btn" data-viz-move="down" data-viz-kind="image" data-viz-id="${esc(r.id)}" title="Ниже">${icon('down', 14)}</button>
      </div>`;
    })
    .join('');

  box.innerHTML = `<section class="card viz-card">
    <div class="card-head">
      <h2>${icon('image', 18)} Визуализатор</h2>
      <label class="check viz-enabled"><input type="checkbox" id="viz-enabled" ${cfg.enabled ? 'checked' : ''}> Включён для цепочки</label>
    </div>
    <p class="muted small">После ответа последнего ИИ-шага визуализатор сам определит 1–4 сцены, составит промты и нарисует картинки. Картинки никогда не отправляются ИИ и не проверяются им. Художники перебираются сверху вниз; по умолчанию сначала Perchance 2, потом Pollinations, AI Horde и Perchance 1 (выключен). Каждый художник получает две попытки: если первая не удалась, визуализатор ждёт 60 секунд и пробует его же ещё раз; после второго отказа переходит к следующему. Первый ответивший художник рисует и остальные кадры. Если весь список не ответил по два раза — приходит ответ с уже готовыми кадрами или только текст. Портретные кадры вертикальные, общие планы — горизонтальные.</p>

    <div class="field">
      <label>Шаблон визуализатора</label>
      <div class="row gap wrap">
        <select class="input" id="viz-tpl-select">
          <option value="">Выберите шаблон промтов и ресурсов…</option>
          ${tpls
            .map((t) => {
              const value = t.builtin ? 'b:' + t.key : 'u:' + t.id;
              return `<option value="${esc(value)}">${esc(visualizerTemplateLabel(t))}</option>`;
            })
            .join('')}
        </select>
        <button class="btn btn-sm" id="viz-save-tpl">${icon('save', 14)} Сохранить как шаблон</button>
      </div>
      <div class="field-hint">Шаблон сохраняет промты, логику и порядок ресурсов. Галочка «Включён» остаётся настройкой этой цепочки.</div>
    </div>

    <details class="adv" ${cfg.enabled ? 'open' : ''}>
      <summary>Логика и промты визуализатора</summary>
      <div class="field" style="margin-top:10px">
        <label>Промт определения сцен (сколько сцен и что в каждой)</label>
        <textarea class="input" data-viz-field="planPrompt" rows="10">${esc(cfg.planPrompt)}</textarea>
      </div>
      <div class="field">
        <label>Промт составления промта для художника</label>
        <textarea class="input" data-viz-field="imagePrompt" rows="10">${esc(cfg.imagePrompt)}</textarea>
      </div>
    </details>

    <details class="adv" ${cfg.enabled ? 'open' : ''}>
      <summary>Параметры Perchance 2 (api-gen)</summary>
      <div class="field">
        <label>Негативный промт для Perchance 1 и 2</label>
        <textarea class="input" data-viz-field="perchanceNegativePrompt" rows="3" placeholder="blurry, low quality, text, watermark">${esc(cfg.perchanceNegativePrompt)}</textarea>
        <div class="field-hint">По умолчанию здесь нет NSFW и nudity — только blurry, low quality, text, watermark. Можно изменить или оставить пустым.</div>
      </div>
      <div class="field">
        <label>Art Style (стиль Perchance 2, необязательно)</label>
        <input class="input" data-viz-field="perchance2Style" list="viz-p2-styles" value="${esc(cfg.perchance2Style || '')}" placeholder="например Cinematic или Painted Anime">
        <div class="field-hint">Название стиля из api-gen (79 вариантов — подсказываются при вводе). Пусто — без стиля: промт идёт как есть. У Perchance 1 выбора стиля нет.</div>
      </div>
      <datalist id="viz-p2-styles">${PERCHANCE2_STYLES.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
      <div class="grid2">
        <div class="field">
          <label>Guidance scale</label>
          <input class="input mono" type="number" min="1" max="30" step="1" data-viz-field="perchance2GuidanceScale" value="${esc(cfg.perchance2GuidanceScale)}">
          <div class="field-hint">1–30, по умолчанию 7. Чем выше, тем строже модель следует промту.</div>
        </div>
        <div class="field">
          <label>Upscale (увеличение)</label>
          <select class="input" data-viz-field="perchance2Upscale">
            <option value="off" ${cfg.perchance2Upscale === 'off' ? 'selected' : ''}>Off — выключен</option>
            <option value="2" ${cfg.perchance2Upscale === '2' ? 'selected' : ''}>2× (AI)</option>
            <option value="4" ${cfg.perchance2Upscale === '4' ? 'selected' : ''}>4× (AI)</option>
          </select>
        </div>
        <div class="field">
          <label>Upscale model (модель увеличения)</label>
          <select class="input" data-viz-field="perchance2UpscaleModel">
            ${PERCHANCE2_UPSCALE_MODELS.map((m) => `<option value="${esc(m)}" ${cfg.perchance2UpscaleModel === m ? 'selected' : ''}>${esc(PERCHANCE2_UPSCALE_MODEL_LABELS[m] || m)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field-hint">Модель (sir-image-fast / sir-image-full) выбирается в строке «Perchance 2» в списке художников ниже. Формат кадра визуализатор задаёт сам (портрет или общий план), зерно — случайное на каждый кадр, картинка всегда одна на кадр. Shape, Seed и How many можно задать в «Тесте картинок».</div>
    </details>

    <div class="viz-block">
      <div class="viz-block-title">ИИ для плана и промтов</div>
      <div class="field-hint">Отмеченные ключи перебираются сверху вниз. Если сервис недоступен или отказал, запрос уходит следующему. Если ни один не отмечен, используется ключ чата.</div>
      <div class="viz-res-list">${textRows || '<div class="muted small">Ключей пока нет — будет использован ключ чата после его добавления.</div>'}</div>
    </div>

    <div class="viz-block">
      <div class="viz-block-title">Художники (генераторы картинок)</div>
      <div class="field-hint">Тоже перебираются сверху вниз. Perchance 2 (api-gen) работает через отдельную вкладку: нажми «Открыть Perchance 2» ниже, оставь вкладку открытой и вернись в приложение. Perchance 1 пока не работает в приложении (Perchance запрещает встраивание) и оставлен в списке выключенным для будущих работ. Если в Настройках включён ПК-посредник, Perchance рисует компьютер. Если не отмечен ни один художник, картинки не рисуются.</div>
      <div class="viz-res-list">${imageRows}</div>
    </div>

    <div class="viz-block">
      <div class="viz-block-title">Perchance 2 и тест картинок</div>
      <div class="field-hint">Вкладку Perchance 2 нужно открыть один раз и оставить открытой (можно в фоне). Если она закрылась или заснула, Perchance 2 не ответит — открой её снова. В «Тесте картинок» есть все поля Perchance 2: промт, негатив, стиль, формат, seed, guidance scale, модель, апскейл и количество картинок.</div>
      <div class="row gap wrap" style="margin-top:8px">
        <button class="btn btn-sm" id="viz-open-p2">${icon('link', 14)} Открыть Perchance 2</button>
        <button class="btn btn-sm" id="viz-check-p2">${icon('refresh', 14)} Проверить связь с Perchance 2</button>
        <button class="btn btn-sm" id="viz-imgtest">${icon('image', 14)} Тест картинок</button>
        <button class="btn btn-sm" id="viz-relay">${icon('link', 14)} Посредник (ПК)</button>
        <button class="btn btn-sm" id="viz-perchance">${icon('link', 14)} Открыть Perchance (ручной режим)</button>
      </div>
    </div>
  </section>`;

  box.querySelectorAll('textarea.input').forEach((t) => {
    const grow = () => {
      t.style.height = 'auto';
      t.style.height = Math.min(t.scrollHeight + 2, 360) + 'px';
    };
    grow();
    t.addEventListener('input', grow);
  });

  const saveBox = () => {
    chain.visualizer = cfg;
    touch();
  };
  box.querySelector('#viz-enabled').onchange = (e) => {
    cfg.enabled = e.target.checked;
    saveBox();
    renderVisualizerBox(root);
  };
  box.querySelector('#viz-perchance').onclick = () => window.open(PERCHANCE_URL, '_blank', 'noopener');
  box.querySelector('#viz-imgtest').onclick = () => navigate('/imgtest');
  box.querySelector('#viz-relay').onclick = () => navigate('/relay');
  box.querySelector('#viz-open-p2').onclick = () => {
    if (!openPerchance2Tab()) {
      toast('Браузер не дал открыть вкладку. Открой вручную: ' + PERCHANCE2_PAGE, 'warn');
    }
  };
  box.querySelector('#viz-check-p2').onclick = async () => {
    toast('Проверяю связь с Perchance 2…', 'info');
    const ok = await checkPerchance2(10000);
    toast(
      ok
        ? 'Perchance 2 на связи'
        : 'Perchance 2 не отвечает. Открой вкладку Perchance 2 и оставь её открытой.',
      ok ? 'ok' : 'warn'
    );
  };
  box.querySelector('#viz-tpl-select').onchange = (e) => {
    const value = e.target.value;
    e.target.value = '';
    if (!value) return;
    const tpl = value.startsWith('b:')
      ? tpls.find((t) => t.builtin && t.key === value.slice(2))
      : tpls.find((t) => !t.builtin && t.id === value.slice(2));
    if (!tpl) return;
    chain.visualizer = applyVisualizerTemplate(chain.visualizer, tpl);
    touch();
    renderVisualizerBox(root);
    toast('Шаблон визуализатора применён', 'ok');
  };
  box.querySelector('#viz-save-tpl').onclick = async () => {
    const name = await promptDlg('Сохранить визуализатор как шаблон', {
      value: '',
      hint: 'Сохранятся промты, параметры Perchance 2, порядок и выбор текстовых ресурсов и художников.',
    });
    if (name === null) return;
    const clean = name.trim();
    if (!clean) return toast('Нужно название шаблона', 'warn');
    const existing = Array.isArray(S.settings.visualizerTemplates) ? S.settings.visualizerTemplates : [];
    const built = tpls.filter((t) => t.builtin).length;
    const nums = [...existing.map((t) => Number(t.num) || 0), built];
    const num = String(Math.max(0, ...nums) + 1).padStart(2, '0');
    const rec = {
      id: uid('vt_'),
      num,
      name: clean,
      planPrompt: cfg.planPrompt,
      imagePrompt: cfg.imagePrompt,
      perchanceNegativePrompt: cfg.perchanceNegativePrompt,
      perchance2Style: cfg.perchance2Style,
      perchance2GuidanceScale: cfg.perchance2GuidanceScale,
      perchance2Upscale: cfg.perchance2Upscale,
      perchance2UpscaleModel: cfg.perchance2UpscaleModel,
      textResources: clone(cfg.textResources),
      imageResources: clone(cfg.imageResources),
      user: true,
    };
    await saveSettings({ visualizerTemplates: [...existing, rec] });
    toast('Шаблон визуализатора сохранён', 'ok');
    renderVisualizerBox(root);
  };
  box.querySelectorAll('[data-viz-field]').forEach((inp) => {
    inp.onchange = () => {
      if (inp.dataset.vizField === 'perchance2GuidanceScale') {
        const n = Number(inp.value);
        cfg.perchance2GuidanceScale = Number.isFinite(n) ? Math.max(1, Math.min(30, Math.round(n))) : 7;
        inp.value = String(cfg.perchance2GuidanceScale);
      } else {
        cfg[inp.dataset.vizField] = inp.value;
      }
      saveBox();
    };
  });
  const rowList = (kind) => (kind === 'text' ? cfg.textResources : cfg.imageResources);
  const rowId = (kind, r) => (kind === 'text' ? r.keyId : r.id);
  box.querySelectorAll('[data-viz-res]').forEach((cb) => {
    cb.onchange = () => {
      const row = rowList(cb.dataset.vizKind).find((r) => rowId(cb.dataset.vizKind, r) === cb.dataset.vizId);
      if (row) row.enabled = cb.checked;
      saveBox();
    };
  });
  box.querySelectorAll('[data-viz-model]').forEach((inp) => {
    inp.onchange = () => {
      const row = rowList(inp.dataset.vizKind).find((r) => rowId(inp.dataset.vizKind, r) === inp.dataset.vizId);
      if (row) row.model = inp.value.trim();
      saveBox();
    };
  });
  box.querySelectorAll('[data-viz-move]').forEach((btn) => {
    btn.onclick = () => {
      const kind = btn.dataset.vizKind;
      const list = rowList(kind);
      const idx = list.findIndex((r) => rowId(kind, r) === btn.dataset.vizId);
      const to = idx + (btn.dataset.vizMove === 'up' ? -1 : 1);
      if (idx < 0 || to < 0 || to >= list.length) return;
      [list[idx], list[to]] = [list[to], list[idx]];
      saveBox();
      renderVisualizerBox(root);
    };
  });
}
