import { S, saveBlock, removeBlock, saveNotebook, removeNotebook, saveNote, removeNote, notesOf } from '../state.js';
import { icon, toast, openModal, confirmDlg } from '../ui.js';
import { esc, truncate, fmtWhen } from '../util.js';
import { navigate, goToChat } from '../router.js';
import { nextCode, digits2, codeLabel } from '../codes.js';

function codeField(prefix, two, id, label) {
  return `<div class="field"><label>${esc(label)}</label>
    <span class="code-edit"><span class="code-fixed">${prefix}</span><input class="code-two" id="${id}" inputmode="numeric" maxlength="2" autocomplete="off" value="${esc(two || '')}" aria-label="${esc(label)}"></span>
    <div class="field-hint">Первая цифра ${prefix} закреплена. Введите две последние цифры — от 01 до 99.</div>
  </div>`;
}

function readCode(prefix, id, list, ownId, label) {
  const two = digits2(document.getElementById(id)?.value || '');
  if (!two) {
    toast(`${label}: нужны две цифры от 01 до 99`, 'warn');
    return '';
  }
  const code = prefix + two;
  if (list.some((x) => x.id !== ownId && x.code === code)) {
    toast(`Код ${code} уже занят`, 'err');
    return '';
  }
  return code;
}

export function renderBlocks(root) {
  const usedIn = (id) => S.chats.filter((c) => (c.blockIds || []).includes(id)).length;
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Блоки</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
      <button class="btn btn-primary btn-sm" id="add-block">${icon('plus', 15)} Новый блок</button>
    </header>
    <p class="muted">Блоки — это постоянные инструкции и описания: правила игры, лор мира, характер персонажа, стиль ответов. В каждом чате их можно включать галочками, и они уходят ИИ как системный контекст.</p>
    <div class="cards">
      ${
        S.blocks
          .map(
            (b) => `<div class="card hover" data-block="${b.id}">
        <div class="card-head">
          <h2>${esc(codeLabel(b.code, b.name))}</h2>
          <div class="row gap">
            <span class="tag tag-code">${esc(b.code || '')}</span>
            <span class="tag">${usedIn(b.id)} чат(ов)</span>
            <button class="mini-btn" data-edit="${b.id}">${icon('edit', 15)}</button>
            <button class="mini-btn danger" data-del="${b.id}">${icon('trash', 15)}</button>
          </div>
        </div>
        <div class="block-preview">${esc(truncate(b.content, 220))}</div>
      </div>`
          )
          .join('') || `<div class="empty-line">Пока нет блоков. Например: «Инструкция ведения игры», «Лор мира», «Персонаж: Кай».</div>`
      }
    </div>
  </div>`;

  root.querySelector('#add-block').onclick = () => blockForm();
  root.querySelector('#to-chat').onclick = goToChat;
  root.querySelectorAll('[data-edit]').forEach(
    (b) =>
      (b.onclick = (e) => {
        e.stopPropagation();
        blockForm(S.blocks.find((x) => x.id === b.dataset.edit));
      })
  );
  root.querySelectorAll('[data-del]').forEach(
    (b) =>
      (b.onclick = async (e) => {
        e.stopPropagation();
        const blk = S.blocks.find((x) => x.id === b.dataset.del);
        if (await confirmDlg(`Удалить блок «${blk.name}»? Он отключится во всех чатах.`, { danger: true })) {
          await removeBlock(blk.id);
          renderBlocks(root);
        }
      })
  );
  root.querySelectorAll('[data-block]').forEach(
    (c) => (c.onclick = () => blockForm(S.blocks.find((x) => x.id === c.dataset.block)))
  );
}

function blockForm(existing) {
  const isNew = !existing;
  const b = existing || { name: '', content: '', code: nextCode('1', S.blocks.map((x) => x.code)) };
  const two = b.code ? String(b.code).slice(1) : '';
  const m = openModal({
    title: isNew ? 'Новый блок' : 'Блок',
    body: `${codeField('1', two, 'b-code', 'Код блока')}
           <div class="field"><label>Название (необязательно)</label><input class="input" id="b-name" value="${esc(b.name)}" placeholder="Например: Лор мира. Если пусто — останется код"></div>
           <div class="field"><label>Текст</label><textarea class="input mono" id="b-content" rows="12" placeholder="Полный текст инструкции или описания…">${esc(b.content)}</textarea></div>`,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="b-save">Сохранить</button>`,
    size: 'lg',
  });
  m.el.querySelector('#b-save').onclick = async () => {
    const code = readCode('1', 'b-code', S.blocks, b.id, 'Код блока');
    if (!code) return;
    const name = m.body.querySelector('#b-name').value.trim() || code;
    const content = m.body.querySelector('#b-content').value;
    await saveBlock({ ...b, code, name, content });
    m.close();
    toast('Блок сохранён', 'ok');
    renderBlocks(document.getElementById('view'));
  };
}

export function renderNotebooks(root) {
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Блокноты</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
      <button class="btn btn-primary btn-sm" id="add-nb">${icon('plus', 15)} Новый блокнот</button>
    </header>
    <p class="muted">Блокноты — это долгая память: персонажи, события мира, места. Цепочка может читать блокнот на любом шаге и дописывать в него новое.</p>
    <div class="cards">
      ${
        S.notebooks
          .map((n) => {
            const count = notesOf(n.id).length;
            return `<div class="card hover" data-nb="${n.id}">
          <div class="card-head">
            <h2>${esc(codeLabel(n.code, n.name))}</h2>
            <div class="row gap">
              <span class="tag tag-code">${esc(n.code || '')}</span>
              <span class="tag">${count} записей</span>
              <button class="mini-btn" data-edit="${n.id}" title="Изменить код или название">${icon('edit', 15)}</button>
              <button class="mini-btn danger" data-del="${n.id}">${icon('trash', 15)}</button>
            </div>
          </div>
          <div class="muted small">${esc(truncate(notesOf(n.id).map((e) => e.title).join(' · '), 160) || 'пока пусто')}</div>
        </div>`;
          })
          .join('') || `<div class="empty-line">Например: «НПС», «Глобальные события», «Карты и места».</div>`
      }
    </div>
  </div>`;
  root.querySelector('#to-chat').onclick = goToChat;
  root.querySelector('#add-nb').onclick = () => notebookForm(null, root);
  root.querySelectorAll('[data-nb]').forEach((c) => (c.onclick = () => navigate('/notebooks/' + c.dataset.nb)));
  root.querySelectorAll('[data-edit]').forEach(
    (b) =>
      (b.onclick = (e) => {
        e.stopPropagation();
        notebookForm(
          S.notebooks.find((x) => x.id === b.dataset.edit),
          root
        );
      })
  );
  root.querySelectorAll('[data-del]').forEach(
    (b) =>
      (b.onclick = async (e) => {
        e.stopPropagation();
        const nb = S.notebooks.find((x) => x.id === b.dataset.del);
        if (await confirmDlg(`Удалить блокнот «${nb.name}» со всеми записями?`, { danger: true })) {
          await removeNotebook(nb.id);
          renderNotebooks(root);
        }
      })
  );
}

function notebookForm(existing, root) {
  const isNew = !existing;
  const nb = existing || { name: '', code: nextCode('2', S.notebooks.map((n) => n.code)) };
  const two = nb.code ? String(nb.code).slice(1) : '';
  const m = openModal({
    title: isNew ? 'Новый блокнот' : 'Блокнот',
    body: `${codeField('2', two, 'nb-code', 'Код блокнота')}
      <div class="field"><label>Название (необязательно)</label><input class="input" id="nb-name" value="${esc(nb.name)}" placeholder="Например: НПС. Если пусто — останется код"></div>`,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="nb-save">${isNew ? 'Создать' : 'Сохранить'}</button>`,
    size: 'sm',
  });
  const inp = m.body.querySelector('#nb-name');
  inp.focus();
  const done = async () => {
    const code = readCode('2', 'nb-code', S.notebooks, nb.id, 'Код блокнота');
    if (!code) return;
    const name = inp.value.trim() || code;
    const saved = await saveNotebook({ ...nb, code, name });
    m.close();
    if (isNew) navigate('/notebooks/' + saved.id);
    else renderNotebooks(root);
  };
  m.el.querySelector('#nb-save').onclick = done;
  inp.onkeydown = (e) => e.key === 'Enter' && done();
}

export function renderNotebook(root, id) {
  const nb = S.notebooks.find((n) => n.id === id);
  if (!nb) {
    root.innerHTML = '<div class="empty"><h2>Блокнот не найден</h2></div>';
    return;
  }
  const entries = notesOf(id);
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn" id="back" title="Назад">${icon('back', 20)}</button>
      <h1>${esc(codeLabel(nb.code, nb.name))}</h1>
      <button class="btn btn-sm" id="to-chat">${icon('chat', 15)} В чат</button>
      <button class="btn btn-primary btn-sm" id="add-note">${icon('plus', 15)} Запись</button>
    </header>
    <div class="cards">
      ${
        entries
          .map(
            (e) => `<div class="card note" data-note="${e.id}">
        <div class="card-head"><h3>${esc(e.title || 'Без названия')}</h3>
          <div class="row gap">
            <span class="muted small">${fmtWhen(e.updatedAt || e.createdAt)}</span>
            <button class="mini-btn" data-edit="${e.id}">${icon('edit', 15)}</button>
            <button class="mini-btn danger" data-del="${e.id}">${icon('trash', 15)}</button>
          </div>
        </div>
        <div class="note-body">${esc(e.content)}</div>
      </div>`
          )
          .join('') || '<div class="empty-line">Пока нет записей. Их может добавлять и сама цепочка — например, новый персонаж.</div>'
      }
    </div>
  </div>`;
  root.querySelector('#back').onclick = () => navigate('/notebooks');
  root.querySelector('#to-chat').onclick = goToChat;
  root.querySelector('#add-note').onclick = () => noteForm(id);
  root.querySelectorAll('[data-edit]').forEach(
    (b) =>
      (b.onclick = () =>
        noteForm(
          id,
          S.notes.find((x) => x.id === b.dataset.edit)
        ))
  );
  root.querySelectorAll('[data-del]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (await confirmDlg('Удалить запись?', { danger: true })) {
          await removeNote(b.dataset.del);
          renderNotebook(root, id);
        }
      })
  );
}

function noteForm(notebookId, existing) {
  const e = existing || { title: '', content: '' };
  const m = openModal({
    title: existing ? 'Запись' : 'Новая запись',
    body: `<div class="field"><label>Заголовок</label><input class="input" id="n-title" value="${esc(e.title)}" placeholder="Например: Кай"></div>
           <div class="field"><label>Текст</label><textarea class="input" id="n-content" rows="12" placeholder="Кто это, что важно помнить…">${esc(e.content)}</textarea></div>`,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="n-save">Сохранить</button>`,
    size: 'lg',
  });
  m.el.querySelector('#n-save').onclick = async () => {
    const title = m.body.querySelector('#n-title').value.trim();
    const content = m.body.querySelector('#n-content').value;
    if (!title && !content) return;
    await saveNote({ ...e, notebookId, title, content });
    m.close();
    renderNotebook(document.getElementById('view'), notebookId);
  };
}
