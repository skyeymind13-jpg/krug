import { S, getChat, chainForChat, saveChain, saveChat, removeChain, ensureNotebook, sortedKeys } from '../state.js';
import { templates } from '../chain.js';
import { icon, toast, openModal, confirmDlg, promptDlg, contextMenu, menuButton } from '../ui.js';
import { esc, truncate, clone } from '../util.js';
import { navigate } from '../router.js';

let chain = null;
let chatId = null;
let saveTimer = null;

const TYPE_LABEL = { ai: 'шаг ИИ', condition: 'условие', image: 'картинка' };
const TYPE_ICON = { ai: 'spark', condition: 'branch', image: 'image' };

function touch(cb) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await saveChain(chain);
    cb?.();
  }, 350);
}

function numOf(id) {
  return chain.nodes.findIndex((n) => n.id === id) + 1;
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

  const hasAnswer = chain.nodes.some((n) => n.type === 'ai' && n.output === 'answer');
  root.innerHTML = `
  <div class="page chain-page">
    <header class="page-head">
      <button class="icon-btn" id="back" title="К чату">${icon('back', 20)}</button>
      <h1>Цепочка</h1>
      <button class="btn btn-sm" id="tpl-btn">${icon('layers', 15)} Шаблоны</button>
    </header>
    <p class="muted small">Чат: ${esc(chat.title)}. Шаги выполняются по порядку. У каждого шага свой промпт, свой ключ и своё назначение результата.</p>

    <div class="chain-name-field">
      <input class="input" id="chain-name" value="${esc(chain.name)}" placeholder="Название цепочки">
    </div>

    ${!hasAnswer ? `<div class="notice warn">${icon('alert', 16)} Ни один шаг не отдаёт ответ игроку. В ответе будет пусто — выберите «Ответ игроку» хотя бы у одного шага.</div>` : ''}

    <div class="chain-list" id="chain-list">
      ${chain.nodes.map((n, i) => nodeCard(n, i)).join('') || '<div class="empty-line">Пока нет шагов.</div>'}
    </div>

    <div class="chain-add">
      <button class="btn" data-add="ai">${icon('plus', 15)} Шаг</button>
      <button class="btn" data-add="parallel">${icon('branch', 15)} Параллельно</button>
      <button class="btn" data-add="condition">${icon('branch', 15)} Условие</button>
      <button class="btn" data-add="image">${icon('image', 15)} Картинка</button>
    </div>

    <div class="chain-foot">
      <button class="btn btn-primary" id="to-chat">${icon('chat', 16)} Вернуться в чат</button>
      <button class="btn" id="del-chain">${icon('trash', 16)} Удалить цепочку</button>
    </div>
  </div>`;

  bind(root);
}

function renderEmpty(root) {
  const tpl = templates({
    npcNotebookId: S.notebooks.find((n) => n.name === 'НПС')?.id,
    worldNotebookId: S.notebooks.find((n) => n.name === 'Глобальные события')?.id,
  });
  root.innerHTML = `
  <div class="page chain-page">
    <header class="page-head">
      <button class="icon-btn" id="back">${icon('back', 20)}</button>
      <h1>Цепочка</h1>
    </header>
    <p class="muted">У этого чата пока обычный режим: одно сообщение — один ответ. Можно собрать цепочку из нескольких ИИ-шагов или начать с готовой схемы.</p>
    <div class="tpl-list">
      ${tpl
        .map(
          (t) => `<button class="tpl" data-tpl="${t.key}">
        <div class="tpl-name">${esc(t.name)}</div><div class="tpl-about">${esc(t.about)}</div>
      </button>`
        )
        .join('')}
    </div>
    <div class="row gap" style="margin-top:16px"><button class="btn" id="blank">${icon('plus', 15)} Собрать с нуля</button></div>
  </div>`;
  root.querySelector('#back').onclick = () => navigate('/chat/' + chatId);
  root.querySelector('#blank').onclick = async () => {
    chain = await saveChain({ chatId, name: 'Моя цепочка', nodes: [] });
    await saveChat({ ...getChat(chatId), chainId: chain.id });
    renderChainEditor(root, chatId);
  };
  root.querySelectorAll('[data-tpl]').forEach((b) => {
    b.onclick = async () => {
      let npcId = S.notebooks.find((n) => n.name === 'НПС')?.id;
      let worldId = S.notebooks.find((n) => n.name === 'Глобальные события')?.id;
      if (['notebooks', 'images'].includes(b.dataset.tpl)) {
        npcId = await ensureNotebook('НПС');
        worldId = await ensureNotebook('Глобальные события');
      }
      const t = templates({ npcNotebookId: npcId, worldNotebookId: worldId }).find((x) => x.key === b.dataset.tpl);
      chain = await saveChain({ chatId, name: t.name, nodes: t.nodes });
      await saveChat({ ...getChat(chatId), chainId: chain.id });
      renderChainEditor(root, chatId);
    };
  });
}

function nodeCard(n, i) {
  const deps = (n.deps || []).map(numOf).filter(Boolean);
  return `<div class="node node-${n.type}" data-node="${n.id}">
    <div class="node-head">
      <div class="node-title">
        <span class="node-num">${i + 1}</span>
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
      ${TYPE_LABEL[n.type]}
      ${deps.length ? ` · после шагов ${deps.join(', ')}` : ' · первый шаг'}
      ${n.output === 'answer' && n.type === 'ai' ? ' · <b class="accent">ответ игроку</b>' : ''}
    </div>
    ${n.type === 'ai' ? aiFields(n) : n.type === 'condition' ? conditionFields(n) : imageFields(n)}
  </div>`;
}

function depPicker(n) {
  const others = chain.nodes.filter((x) => x.id !== n.id);
  return `<details class="adv">
    <summary>Зависимости: ${(n.deps || []).map(numOf).filter(Boolean).join(', ') || 'нет'}</summary>
    <div class="hint">Шаг запускается после выбранных. Если ничего не выбрано — это стартовый шаг.</div>
    <div class="pick-list tight">
      ${others
        .map(
          (x) => `<label class="pick small"><input type="checkbox" data-dep="${x.id}" ${(n.deps || []).includes(x.id) ? 'checked' : ''}><div><div class="pick-title">${numOf(x.id)}. ${esc(x.name)}</div></div></label>`
        )
        .join('') || '<div class="muted small">Других шагов нет</div>'}
    </div>
  </details>`;
}

function keyOptions(selectedId) {
  return `<option value="">ключ по умолчанию</option>${sortedKeys().map((k) => `<option value="${k.id}" ${selectedId === k.id ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}`;
}

function aiFields(n) {
  return `
  <div class="field"><label>Промпт шага</label><textarea class="input" data-f="prompt" rows="4" placeholder="Что должен сделать этот шаг…">${esc(n.prompt || '')}</textarea></div>
  <div class="grid2">
    <div class="field"><label>Ключ</label><select class="input" data-f="keyId">${keyOptions(n.keyId)}</select></div>
    <div class="field"><label>Модель (если другая)</label><input class="input mono" data-f="model" value="${esc(n.model || '')}" placeholder="по умолчанию"></div>
    <div class="field"><label>Сколько истории</label><input class="input" type="number" min="0" max="60" data-f="history" value="${Number(n.history) || 0}"></div>
    <div class="field"><label>Куда результат</label>
      <select class="input" data-f="output">
        <option value="draft" ${n.output === 'draft' ? 'selected' : ''}>скрытый черновик</option>
        <option value="answer" ${n.output === 'answer' ? 'selected' : ''}>ответ игроку</option>
        <option value="notebook" ${n.output === 'notebook' ? 'selected' : ''}>запись в блокнот</option>
      </select>
    </div>
  </div>
  ${n.output === 'notebook' ? `<div class="field"><label>Блокнот</label><select class="input" data-f="notebookId"><option value="">— выберите —</option>${S.notebooks.map((b) => `<option value="${b.id}" ${n.notebookId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>` : ''}
  <div class="field"><label>Также дописать в блокнот</label>
    <select class="input" data-f="alsoNotebook"><option value="">— не нужно —</option>${S.notebooks.map((b) => `<option value="${b.id}" ${n.alsoNotebook === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
  </div>
  <details class="adv"><summary>Блокноты как источник (${(n.notebooks || []).length})</summary>
    <div class="pick-list tight">
      ${S.notebooks
        .map((b) => {
          const ref = (n.notebooks || []).find((r) => r.notebookId === b.id);
          return `<div class="pick small">
            <input type="checkbox" data-nb="${b.id}" ${ref ? 'checked' : ''}>
            <div class="pick-row">
              <div class="pick-title">${esc(b.name)}</div>
              ${ref ? `<select class="input tiny" data-nbmode="${b.id}">
                <option value="full" ${ref.mode !== 'last' ? 'selected' : ''}>целиком</option>
                <option value="last" ${ref.mode === 'last' ? 'selected' : ''}>последние</option>
              </select>
              <input class="input tiny num" type="number" min="1" data-nblimit="${b.id}" value="${Number(ref.limit) || 5}">` : ''}
            </div></div>`;
        })
        .join('') || '<div class="muted small">Блокнотов ещё нет</div>'}
    </div>
  </details>
  ${depPicker(n)}
  <label class="check"><input type="checkbox" data-f="parseJSON" ${n.parseJSON ? 'checked' : ''}> Разбирать ответ как JSON (для маршрутизатора)</label>
  <label class="check"><input type="checkbox" data-f="useBlocks" ${n.useBlocks !== false ? 'checked' : ''}> Добавлять системные блоки чата</label>`;
}

function conditionFields(n) {
  const aiNodes = chain.nodes.filter((x) => x.type === 'ai');
  return `<div class="grid2">
    <div class="field"><label>Шаг-источник (вернул JSON)</label>
      <select class="input" data-f="sourceId"><option value="">—</option>${aiNodes.map((x) => `<option value="${x.id}" ${n.sourceId === x.id ? 'selected' : ''}>${numOf(x.id)}. ${esc(x.name)}</option>`).join('')}</select>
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
  const keySel = `<div class="field"><label>Ключ (для платного сервиса)</label><select class="input" data-f="imageKeyId">${keyOptions(n.imageKeyId)}</select></div>`;
  return `<div class="grid2">
    <div class="field"><label>Сервис картинок</label>
      <select class="input" data-f="imageProvider">
        <option value="pollinations" ${n.imageProvider !== 'openai' ? 'selected' : ''}>Pollinations (бесплатно)</option>
        <option value="openai" ${n.imageProvider === 'openai' ? 'selected' : ''}>OpenAI-совместимый (ключ)</option>
      </select>
    </div>
    <div class="field"><label>Размер</label><input class="input" type="number" data-f="imageSize" value="${Number(n.imageSize) || 1024}"></div>
  </div>
  ${n.imageProvider === 'openai' ? keySel : ''}
  <div class="field"><label>Что нарисовать</label><textarea class="input" data-f="prompt" rows="3" placeholder="Можно вставлять {{json:ID.поле}} или {{input}}">${esc(n.prompt || '')}</textarea></div>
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
  root.querySelector('#back').onclick = () => navigate('/chat/' + chatId);
  root.querySelector('#to-chat').onclick = () => navigate('/chat/' + chatId);
  root.querySelector('#tpl-btn').onclick = () => tplModal(root);
  root.querySelector('#chain-name').onchange = (e) => {
    chain.name = e.target.value.trim() || 'Моя цепочка';
    touch();
  };
  root.querySelector('#del-chain').onclick = async () => {
    if (!(await confirmDlg('Удалить цепочку? Чат вернётся к обычному режиму.', { danger: true }))) return;
    await removeChain(chain.id);
    await saveChat({ ...getChat(chatId), chainId: null });
    navigate('/chat/' + chatId);
  };

  root.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => addNode(b.dataset.add, root);
  });

  root.querySelectorAll('.node').forEach((el) => {
    const id = el.dataset.node;
    const node = chain.nodes.find((n) => n.id === id);
    el.querySelector('[data-del]').onclick = async () => {
      if (!(await confirmDlg(`Удалить шаг «${node.name}»?`, { danger: true }))) return;
      chain.nodes = chain.nodes.filter((x) => x.id !== id);
      for (const n of chain.nodes) {
        n.deps = (n.deps || []).filter((d) => d !== id);
        n.drafts = (n.drafts || []).filter((d) => d !== id);
        if (n.sourceId === id) n.sourceId = '';
      }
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

    el.querySelectorAll('[data-f]').forEach((inp) => {
      inp.onchange = () => {
        const f = inp.dataset.f;
        let v = inp.type === 'checkbox' ? inp.checked : inp.value;
        if (['history', 'imageSize'].includes(f)) v = Number(v) || 0;
        node[f] = v;
        if (f === 'output' || f === 'imageProvider') {
          touch();
          renderChainEditor(document.getElementById('view'), chatId);
          return;
        }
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

    el.querySelectorAll('[data-nb]').forEach((cb) => {
      cb.onchange = () => {
        const nbId = cb.dataset.nb;
        let refs = node.notebooks || [];
        if (cb.checked) refs = [...refs, { notebookId: nbId, mode: 'full', limit: 5 }];
        else refs = refs.filter((r) => r.notebookId !== nbId);
        node.notebooks = refs;
        touch();
        renderChainEditor(document.getElementById('view'), chatId);
      };
    });
    el.querySelectorAll('[data-nbmode]').forEach((sel) => {
      sel.onchange = () => {
        const ref = (node.notebooks || []).find((r) => r.notebookId === sel.dataset.nbmode);
        if (ref) ref.mode = sel.value;
        touch();
      };
    });
    el.querySelectorAll('[data-nblimit]').forEach((inp) => {
      inp.onchange = () => {
        const ref = (node.notebooks || []).find((r) => r.notebookId === inp.dataset.nblimit);
        if (ref) ref.limit = Number(inp.value) || 5;
        touch();
      };
    });
  });
}

function addNode(kind, root) {
  const last = chain.nodes[chain.nodes.length - 1];
  const base = {
    id: 's_' + Math.random().toString(36).slice(2, 9),
    type: 'ai',
    name: 'Шаг',
    deps: [],
    prompt: '',
    keyId: null,
    model: '',
    history: 6,
    notebooks: [],
    drafts: [],
    useBlocks: true,
    output: 'draft',
  };
  let node;
  if (kind === 'ai') node = { ...base, name: `Шаг ${chain.nodes.length + 1}`, deps: last ? [last.id] : [] };
  if (kind === 'parallel')
    node = { ...base, name: `Ветка ${chain.nodes.length + 1}`, deps: last ? [...(last.deps || [])] : [] };
  if (kind === 'condition')
    node = {
      ...base,
      type: 'condition',
      name: 'Условие',
      output: null,
      deps: last ? [last.id] : [],
      sourceId: last ? last.id : '',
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
  touch();
  renderChainEditor(root, chatId);
  setTimeout(() => {
    document.querySelector(`[data-node="${node.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 50);
}

function tplModal(root) {
  const list = templates({
    npcNotebookId: S.notebooks.find((n) => n.name === 'НПС')?.id,
    worldNotebookId: S.notebooks.find((n) => n.name === 'Глобальные события')?.id,
  });
  const m = openModal({
    title: 'Готовые схемы',
    body: `<p class="muted small">Шаблон заменит текущие шаги цепочки.</p><div class="tpl-list">${list
      .map((t) => `<button class="tpl" data-tpl="${t.key}"><div class="tpl-name">${esc(t.name)}</div><div class="tpl-about">${esc(t.about)}</div></button>`)
      .join('')}</div>`,
    size: 'md',
  });
  m.el.querySelectorAll('[data-tpl]').forEach((b) => {
    b.onclick = async () => {
      let npcId = S.notebooks.find((n) => n.name === 'НПС')?.id;
      let worldId = S.notebooks.find((n) => n.name === 'Глобальные события')?.id;
      if (['notebooks', 'images'].includes(b.dataset.tpl)) {
        npcId = await ensureNotebook('НПС');
        worldId = await ensureNotebook('Глобальные события');
      }
      const t = templates({ npcNotebookId: npcId, worldNotebookId: worldId }).find((x) => x.key === b.dataset.tpl);
      chain.nodes = clone(t.nodes);
      chain.name = t.name;
      await saveChain(chain);
      m.close();
      renderChainEditor(root, chatId);
      toast('Схема применена', 'ok');
    };
  });
}
