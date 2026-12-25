import { S, saveBlock, removeBlock, saveNotebook, removeNotebook, saveNote, removeNote, notesOf } from '../state.js';
import { icon, toast, openModal, confirmDlg } from '../ui.js';
import { esc, truncate, fmtWhen } from '../util.js';
import { navigate } from '../router.js';

export function renderBlocks(root) {
  const usedIn = (id) => S.chats.filter((c) => (c.blockIds || []).includes(id)).length;
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Блоки</h1>
      <button class="btn btn-primary btn-sm" id="add-block">${icon('plus', 15)} Новый блок</button>
    </header>
    <p class="muted">Блоки — это постоянные инструкции и описания: правила игры, лор мира, характер персонажа, стиль ответов. В каждом чате их можно включать галочками, и они уходят ИИ как системный контекст.</p>
    <div class="cards">
      ${
        S.blocks
          .map(
            (b) => `<div class="card hover" data-block="${b.id}">
        <div class="card-head">
          <h2>${esc(b.name)}</h2>
          <div class="row gap">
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
  const b = existing || { name: '', content: '' };
  const m = openModal({
    title: isNew ? 'Новый блок' : 'Блок',
    body: `<div class="field"><label>Название</label><input class="input" id="b-name" value="${esc(b.name)}" placeholder="Например: Лор мира"></div>
           <div class="field"><label>Текст</label><textarea class="input mono" id="b-content" rows="12" placeholder="Полный текст инструкции или описания…">${esc(b.content)}</textarea></div>`,
    footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="b-save">Сохранить</button>`,
    size: 'lg',
  });
  m.el.querySelector('#b-save').onclick = async () => {
    const name = m.body.querySelector('#b-name').value.trim();
    const content = m.body.querySelector('#b-content').value;
    if (!name) return toast('Нужно название', 'warn');
    await saveBlock({ ...b, name, content });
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
            <h2>${esc(n.name)}</h2>
            <div class="row gap">
              <span class="tag">${count} записей</span>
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
  root.querySelector('#add-nb').onclick = async () => {
    const m = openModal({
      title: 'Новый блокнот',
      body: `<div class="field"><label>Название</label><input class="input" id="nb-name" placeholder="Например: НПС"></div>`,
      footer: `<button class="btn" data-close>Отмена</button><button class="btn btn-primary" id="nb-save">Создать</button>`,
      size: 'sm',
    });
    const inp = m.body.querySelector('#nb-name');
    inp.focus();
    const done = async () => {
      const name = inp.value.trim();
      if (!name) return;
      const nb = await saveNotebook({ name });
      m.close();
      navigate('/notebooks/' + nb.id);
    };
    m.el.querySelector('#nb-save').onclick = done;
    inp.onkeydown = (e) => e.key === 'Enter' && done();
  };
  root.querySelectorAll('[data-nb]').forEach((c) => (c.onclick = () => navigate('/notebooks/' + c.dataset.nb)));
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
      <h1>${esc(nb.name)}</h1>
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
