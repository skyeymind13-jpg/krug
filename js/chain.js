// Движок цепочек: шаги, ветки, условия, картинки.
import { S, keyById, chatKey, notesOf, chatReasoningEffort } from './state.js';
import { chatOnce, streamChat, generateImage } from './providers.js';
import { getPath, fillTemplate, safeJSON, uid, truncate } from './util.js';
import { put as dbPut } from './db.js';
import { regenContext } from './prompts.js';

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

function blocksText(chat) {
  const ids = chat?.blockIds || [];
  const parts = S.blocks
    .filter((b) => ids.includes(b.id))
    .map((b) => `### ${b.name}\n${b.content}`);
  return parts.join('\n\n');
}

function notebookText(ref) {
  const nb = S.notebooks.find((n) => n.id === ref.notebookId);
  if (!nb) return '';
  let entries = notesOf(nb.id);
  if (ref.mode === 'last') entries = entries.slice(-num(ref.limit, 5));
  if (!entries.length) return '';
  const body = entries.map((e) => `— ${e.title ? e.title + ': ' : ''}${e.content}`).join('\n');
  return `### Блокнот «${nb.name}»\n${body}`;
}

function buildMessages(node, ctx) {
  const { chat, history, userText } = ctx;
  const sys = [];
  if (node.useBlocks !== false) {
    const bt = blocksText(chat);
    if (bt) sys.push(bt);
  }
  for (const ref of node.notebooks || []) {
    const t = notebookText(ref);
    if (t) sys.push(t);
  }
  const draftIds = node.drafts && node.drafts.length ? node.drafts : node.deps || [];
  for (const id of draftIds) {
    const r = ctx.results.get(id);
    const n = ctx.byId.get(id);
    if (r?.content) sys.push(`### Материал шага «${n?.name || id}»\n${r.content}`);
  }
  if (node.prompt) sys.push(node.prompt.trim());
  if (ctx.regen?.note) {
    const rc = regenContext(ctx.regen.note, ctx.regen.oldAnswer);
    if (rc) sys.push(rc);
  }

  const messages = [];
  if (sys.length) messages.push({ role: 'system', content: sys.join('\n\n') });
  const n = Math.max(0, num(node.history, 6));
  const hist = n > 0 ? history.slice(-n) : [];
  for (const m of hist) messages.push({ role: m.role, content: m.content });
  messages.push({ role: 'user', content: userText });
  return messages;
}

function evalCondition(node, ctx) {
  const src = ctx.results.get(node.sourceId);
  const json = src?.json ?? null;
  const pick = () => {
    if (json == null) return undefined;
    return getPath(json, node.path);
  };
  const val = pick();
  const target = String(node.value ?? '').trim();
  switch (node.op || 'eq') {
    case 'eq':
      return { ok: String(val ?? '').trim() === target, val };
    case 'neq':
      return { ok: String(val ?? '').trim() !== target, val };
    case 'contains':
      if (Array.isArray(val)) return { ok: val.map(String).includes(target), val };
      return { ok: String(val ?? '').includes(target), val };
    case 'truthy':
      return { ok: !!val && val !== 'false' && val !== 'null', val };
    case 'empty':
      return { ok: !val, val };
    default:
      return { ok: false, val };
  }
}

function showVal(v) {
  if (v == null) return '—';
  if (typeof v === 'object') return Array.isArray(v) ? v.map(String).join(', ') : v.name || 'есть';
  return String(v);
}

async function runNode(node, ctx) {
  const { signal, onEvent, userText } = ctx;
  if (node.type === 'condition') {
    const r = evalCondition(node, ctx);
    if (!r.ok)
      return {
        status: 'skip',
        reason: `условие не выполнено: ${node.path || '—'} = ${truncate(showVal(r.val), 40)}`,
      };
    return { status: 'ok', content: `Условие выполнено: ${node.path} = ${truncate(showVal(r.val), 60)}` };
  }

  if (node.type === 'image') {
    const key = keyById(node.imageKeyId);
    const prompt = fillTemplate(node.prompt || userText, {
      input: userText,
      draft: (id) => ctx.results.get(id)?.content || '',
      json: (id) => ctx.results.get(id)?.json,
      notebook: (name) => {
        const nb = S.notebooks.find((n) => n.name === name);
        return nb ? notebookText({ notebookId: nb.id }) : '';
      },
    }).trim();
    if (!prompt) throw new Error('Не задан текст для картинки.');
    onEvent?.({ type: 'status', text: 'Рисую картинку…' });
    const blob = await generateImage({
      provider: node.imageProvider || 'pollinations',
      key,
      prompt,
      size: num(node.imageSize, 1024),
    });
    const imageId = uid('img_');
    await dbPut('images', {
      id: imageId,
      blob,
      mime: blob.type || 'image/png',
      createdAt: Date.now(),
      prompt,
    });
    return { status: 'ok', imageId, content: prompt };
  }

  // шаг с ИИ
  const usesChat = !node.keyId && !node.model;
  const key = usesChat ? chatKey(ctx.chat) : keyById(node.keyId);
  if (!key) throw new Error('Не выбран ключ. Добавьте ключ в настройках.');
  const effKey = node.model ? { ...key, model: node.model } : key;
  if (!effKey.model) throw new Error('У ключа не указана модель.');
  const reasoningEffort = usesChat ? chatReasoningEffort(ctx.chat) : '';
  const messages = buildMessages(node, ctx);

  if (node.output === 'answer') {
    let acc = '';
    let reason = '';
    const r = await streamChat({
      key: effKey,
      messages,
      signal,
      reasoningEffort,
      onDelta: ({ content, reasoning }) => {
        if (content) {
          acc += content;
          onEvent?.({ type: 'answer-delta', nodeId: node.id, text: content });
        }
        if (reasoning) {
          reason += reasoning;
          onEvent?.({ type: 'answer-reasoning', text: reasoning });
        }
      },
    });
    return { status: 'ok', content: r.content || acc, reasoning: reason, messages };
  }

  const r = await chatOnce({ key: effKey, messages, signal, reasoningEffort });
  const out = { status: 'ok', content: r.content, reasoning: r.reasoning, messages, json: null };
  if (node.parseJSON) out.json = safeJSON(r.content);
  if (node.output === 'notebook') {
    const nbId = node.notebookId;
    if (!nbId) throw new Error('Не выбран блокнот для записи.');
    const { saveNote } = await import('./state.js');
    const title = fillTemplate(node.noteTitle || node.name || 'Запись', {
      input: userText,
      draft: (id) => ctx.results.get(id)?.content || '',
      json: (id) => ctx.results.get(id)?.json,
    }).slice(0, 120);
    await saveNote({ notebookId: nbId, title, content: r.content });
    out.notebookId = nbId;
  }
  if (node.alsoNotebook) {
    const { saveNote } = await import('./state.js');
    const title = fillTemplate(node.noteTitle || node.name || 'Запись', {
      input: userText,
      draft: (id) => ctx.results.get(id)?.content || '',
      json: (id) => ctx.results.get(id)?.json,
    }).slice(0, 120);
    await saveNote({ notebookId: node.alsoNotebook, title, content: r.content });
  }
  return out;
}

export async function runChain({ chain, chat, history, userText, signal, onEvent, regen }) {
  const nodes = (chain?.nodes || []).filter((n) => !n.disabled);
  if (!nodes.length) throw new Error('В цепочке нет шагов.');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    for (const d of n.deps || []) {
      if (!byId.has(d)) throw new Error(`Шаг «${n.name}» ссылается на удалённый шаг.`);
    }
  }
  const ctx = { chat, history, userText, signal, onEvent, regen, results: new Map(), byId };
  const pending = new Set(nodes.map((n) => n.id));
  const done = new Set();
  const trace = [];
  const images = [];
  let answer = '';
  let answerNodeId = null;

  while (pending.size) {
    const ready = [...pending].filter((id) => (byId.get(id).deps || []).every((d) => done.has(d)));
    if (!ready.length) throw new Error('В цепочке получился замкнутый круг.');
    await Promise.all(
      ready.map(async (id) => {
        const node = byId.get(id);
        const t0 = performance.now();
        const depResults = (node.deps || []).map((d) => ctx.results.get(d));
        if (depResults.some((r) => !r || r.status !== 'ok')) {
          ctx.results.set(id, { status: 'skip' });
          trace.push({ id, name: node.name, type: node.type, status: 'skip', ms: 0, reason: 'пропущен вместе с веткой' });
          onEvent?.({ type: 'node', node, status: 'skip' });
          done.add(id);
          pending.delete(id);
          return;
        }
        onEvent?.({ type: 'node', node, status: 'start' });
        try {
          const r = await runNode(node, ctx);
          const ms = Math.round(performance.now() - t0);
          ctx.results.set(id, r);
          trace.push({ id, name: node.name, type: node.type, ms, ...r });
          if (r.imageId) images.push(r.imageId);
          if (node.type === 'ai' && node.output === 'answer' && r.content) {
            answer += (answer ? '\n\n' : '') + r.content;
          }
          onEvent?.({ type: 'node', node, status: r.status === 'skip' ? 'skip' : 'ok', result: r });
        } catch (e) {
          if (signal?.aborted || e.name === 'AbortError') {
            done.add(id);
            pending.delete(id);
            throw e;
          }
          const ms = Math.round(performance.now() - t0);
          ctx.results.set(id, { status: 'error', error: e.message });
          trace.push({ id, name: node.name, type: node.type, status: 'error', ms, error: e.message });
          onEvent?.({ type: 'node', node, status: 'error', error: e.message });
          throw new Error(`Шаг «${node.name}»: ${e.message}`);
        } finally {
          done.add(id);
          pending.delete(id);
        }
      })
    );
  }

  return { answer, trace, images };
}

// ---------- Готовые схемы ----------
function n(over = {}) {
  return {
    id: uid('s_'),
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
    ...over,
  };
}

export function templates(ctx = {}) {
  const npc = ctx.npcNotebookId || null;
  const world = ctx.worldNotebookId || null;

  const t1 = {
    key: 'one',
    name: 'Один автор',
    about: 'Сообщение и история уходят одному ИИ, он и пишет ответ.',
    nodes: [
      n({
        name: 'Автор',
        output: 'answer',
        history: 12,
        prompt:
          'Ты — автор интерактивной истории. Продолжай сцену живо и подробно, 3–5 абзацев. Пиши только от лица мира и персонажей, не говори за игрока и не задавай вопросов вне сцены. Учитывай всё, что уже произошло.',
      }),
    ],
  };

  const t2 = {
    key: 'draft',
    name: 'Черновик → автор',
    about: 'Сначала режиссёр разбирает сцену (скрыто), потом автор пишет финальный текст.',
    nodes: [
      n({
        name: 'Режиссёр',
        output: 'draft',
        history: 10,
        prompt:
          'Ты — режиссёр истории. Кратко разбери последнюю сцену: что происходит, чего хотят персонажи, какие детали важны, какой поворот уместен дальше. Пиши списком, без финального художественного текста.',
      }),
      n({
        name: 'Автор',
        output: 'answer',
        history: 10,
        prompt:
          'Ты — автор интерактивной истории. На основе разбора режиссёра напиши продолжение сцены: 3–5 абзацев, живой язык, детали, диалоги. Не говори за игрока.',
      }),
    ],
  };
  t2.nodes[1].deps = [t2.nodes[0].id];

  const t3 = {
    key: 'notebooks',
    name: 'Блокноты',
    about: 'Сценарист пишет по блокноту «НПС», хранитель мира — по «Глобальным событиям», автор сшивает.',
    nodes: [
      n({
        name: 'Сценарист',
        output: 'draft',
        history: 8,
        notebooks: npc ? [{ notebookId: npc, mode: 'full' }] : [],
        prompt:
          'Ты — сценарист. Опираясь на блокнот с персонажами, предложи, как в этой сцене действуют и говорят НПС. Коротко: реплики, намерения, детали. Без финального текста.',
      }),
      n({
        name: 'Хранитель мира',
        output: 'draft',
        history: 8,
        notebooks: world ? [{ notebookId: world, mode: 'full' }] : [],
        prompt:
          'Ты — хранитель мира. Опираясь на блокнот глобальных событий, напомни, что сейчас важно в мире и как это влияет на сцену. Кратко, списком.',
      }),
      n({
        name: 'Автор',
        output: 'answer',
        history: 10,
        prompt:
          'Ты — автор интерактивной истории. Сшей материалы сценариста и хранителя мира в одно продолжение сцены: 3–5 абзацев, живой язык, без противоречий с уже известным. Не говори за игрока.',
      }),
    ],
  };
  t3.nodes[2].deps = [t3.nodes[0].id, t3.nodes[1].id];

  const t4 = {
    key: 'parallel',
    name: 'Параллельные ветки',
    about: 'Две ветки работают одновременно — сцена и мир, — финальный ИИ их сливает.',
    nodes: [
      n({
        name: 'Ветка: сцена',
        output: 'draft',
        history: 8,
        prompt: 'Ты отвечаешь только за сцену: действия, диалоги, атмосферу. Кратко набросай, что происходит в этой сцене дальше.',
      }),
      n({
        name: 'Ветка: мир',
        output: 'draft',
        history: 8,
        prompt: 'Ты отвечаешь только за мир вокруг сцены: обстановка, время, погода, слухи, последствия. Кратко набросай 4–6 деталей.',
      }),
      n({
        name: 'Слияние',
        output: 'answer',
        history: 10,
        prompt:
          'Ты — автор интерактивной истории. Соедини наброски сцены и мира в одно цельное продолжение: 3–5 абзацев, живой язык, никаких следов черновиков. Не говори за игрока.',
      }),
    ],
  };
  t4.nodes[2].deps = [t4.nodes[0].id, t4.nodes[1].id];

  const router = n({
    name: 'Маршрутизатор',
    output: 'draft',
    history: 8,
    parseJSON: true,
    prompt: `Ты — режиссёр-маршрутизатор. Проанализируй последнее сообщение игрока и историю.
Верни ТОЛЬКО JSON без пояснений, в таком виде:
{
  "event_type": "спокойно" | "важно" | "опасно",
  "image_prompt": "описание сцены для художника, по-английски, 20-40 слов, без текста на картинке",
  "new_npc": null | { "name": "Имя", "description": "кто это, 1-2 предложения" }
}
image_prompt заполняй всегда. new_npc — только если в сцене появился новый персонаж, иначе null.`,
  });
  const condScene = n({
    type: 'condition',
    name: 'Условие: нужна картинка',
    deps: [router.id],
    sourceId: router.id,
    path: 'image_prompt',
    op: 'truthy',
    value: '',
  });
  const imageScene = n({
    type: 'image',
    name: 'Картинка сцены',
    deps: [condScene.id],
    imageProvider: 'pollinations',
    imageSize: 1024,
    prompt: '{{json:' + router.id + '.image_prompt}}',
  });
  const condNpc = n({
    type: 'condition',
    name: 'Условие: новый НПС',
    deps: [router.id],
    sourceId: router.id,
    path: 'new_npc',
    op: 'truthy',
    value: '',
  });
  const npcWrite = n({
    name: 'Запись в блокнот «НПС»',
    deps: [condNpc.id],
    output: 'notebook',
    notebookId: npc,
    noteTitle: '{{json:' + router.id + '.new_npc.name}}',
    history: 4,
    useBlocks: false,
    prompt:
      'Опиши нового персонажа для блокнота: имя, внешность, характер, манера речи, чего хочет. 2–3 предложения, только факты.',
  });
  const npcPortrait = n({
    type: 'image',
    name: 'Портрет НПС',
    deps: [condNpc.id],
    imageProvider: 'pollinations',
    imageSize: 1024,
    prompt: 'Портрет персонажа: {{json:' + router.id + '.new_npc.name}}. {{json:' + router.id + '.new_npc.description}}',
  });
  const author = n({
    name: 'Автор',
    output: 'answer',
    history: 12,
    draftIds: [router.id],
    deps: [router.id],
    prompt:
      'Ты — автор интерактивной истории. Опираясь на разбор маршрутизатора, напиши продолжение сцены: 3–5 абзацев, живой язык, детали. Не говори за игрока.',
  });
  const t5 = {
    key: 'images',
    name: 'Условия + картинки',
    about: 'Маршрутизатор решает, что произошло, рисует сцену, заводит нового НПС в блокнот — потом автор пишет текст.',
    nodes: [router, condScene, imageScene, condNpc, npcWrite, npcPortrait, author],
  };

  return [t1, t2, t3, t4, t5];
}
