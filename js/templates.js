// Встроенные схемы цепочек и шагов. Все шаги уже используют трёхзначные
// коды и список источников; старые поля (notebooks/drafts/useBlocks) не нужны.
import { uid } from './util.js';

function node(over = {}) {
  return {
    id: uid('s_'),
    type: 'ai',
    code: null,
    name: 'Шаг',
    deps: [],
    prompt: '',
    keyId: null,
    model: '',
    history: 999,
    historyEnabled: true,
    sourceCodes: [],
    parseJSON: false,
    output: 'draft',
    draftCode: null,
    notebookCode: null,
    alsoNotebookCode: null,
    ...over,
  };
}

function finishNodes(nodes, draftStart = 1) {
  nodes.forEach((n, i) => {
    n.code = String(i + 1).padStart(3, '0');
  });
  let d = draftStart;
  for (const n of nodes) {
    if (n.type === 'ai' && n.output === 'draft') {
      n.draftCode = '3' + String(d++).padStart(2, '0');
    }
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n.type === 'condition') {
      const src = byId.get(n.sourceId);
      if (src) n.sourceCode = src.code;
    }
  }
  return nodes;
}

export function templateLabel(t) {
  return [t?.num, t?.name].filter(Boolean).join(' ');
}

export function chainTemplates(ctx = {}) {
  const blocks = [...new Set((ctx.blockCodes || []).filter(Boolean))];
  const npc = ctx.npcCode || null;
  const world = ctx.worldCode || null;
  const withNpc = [...blocks, npc].filter(Boolean);
  const withWorld = [...blocks, world].filter(Boolean);

  // 01. Один автор
  const oneAuthor = node({
    name: 'Автор',
    tplName: 'Автор: один ответ',
    output: 'answer',
    history: 999,
    sourceCodes: [...blocks],
    prompt:
      'Ты — автор интерактивной истории. Продолжай сцену живо и подробно, 3–5 абзацев. Пиши только от лица мира и персонажей, не говори за игрока и не задавай вопросов вне сцены. Учитывай всё, что уже произошло.',
  });
  finishNodes([oneAuthor]);

  // 02. Черновик → автор
  const director = node({
    name: 'Режиссёр',
    tplName: 'Режиссёр: разбор сцены',
    output: 'draft',
    history: 999,
    sourceCodes: [...blocks],
    prompt:
      'Ты — режиссёр истории. Кратко разбери последнюю сцену: что происходит, чего хотят персонажи, какие детали важны, какой поворот уместен дальше. Пиши списком, без финального художественного текста.',
  });
  const authorByDraft = node({
    name: 'Автор',
    tplName: 'Автор: по разбору',
    output: 'answer',
    deps: [director.id],
    history: 999,
    prompt:
      'Ты — автор интерактивной истории. На основе разбора режиссёра напиши продолжение сцены: 3–5 абзацев, живой язык, детали, диалоги. Не говори за игрока.',
  });
  finishNodes([director, authorByDraft]);
  authorByDraft.sourceCodes = [...blocks, director.draftCode].filter(Boolean);

  // 03. Блокноты
  const scenarist = node({
    name: 'Сценарист',
    tplName: 'Сценарист: блокнот НПС',
    output: 'draft',
    history: 999,
    sourceCodes: withNpc,
    prompt:
      'Ты — сценарист. Опираясь на блокнот с персонажами, предложи, как в этой сцене действуют и говорят НПС. Коротко: реплики, намерения, детали. Без финального текста.',
  });
  const keeper = node({
    name: 'Хранитель мира',
    tplName: 'Хранитель мира: глобальные события',
    output: 'draft',
    history: 999,
    sourceCodes: withWorld,
    prompt:
      'Ты — хранитель мира. Опираясь на блокнот глобальных событий, напомни, что сейчас важно в мире и как это влияет на сцену. Кратко, списком.',
  });
  const authorMerge = node({
    name: 'Автор',
    tplName: 'Автор: слияние материалов',
    output: 'answer',
    deps: [scenarist.id, keeper.id],
    history: 999,
    prompt:
      'Ты — автор интерактивной истории. Сшей материалы сценариста и хранителя мира в одно продолжение сцены: 3–5 абзацев, живой язык, без противоречий с уже известным. Не говори за игрока.',
  });
  finishNodes([scenarist, keeper, authorMerge]);
  authorMerge.sourceCodes = [...blocks, scenarist.draftCode, keeper.draftCode].filter(Boolean);

  // 04. Параллельные ветки
  const scene = node({
    name: 'Ветка: сцена',
    tplName: 'Ветка: сцена',
    output: 'draft',
    history: 999,
    sourceCodes: [...blocks],
    prompt: 'Ты отвечаешь только за сцену: действия, диалоги, атмосферу. Кратко набросай, что происходит в этой сцене дальше.',
  });
  const worldBranch = node({
    name: 'Ветка: мир',
    tplName: 'Ветка: мир',
    output: 'draft',
    history: 999,
    sourceCodes: [...blocks],
    prompt: 'Ты отвечаешь только за мир вокруг сцены: обстановка, время, погода, слухи, последствия. Кратко набросай 4–6 деталей.',
  });
  const merge = node({
    name: 'Слияние',
    tplName: 'Слияние: сцена и мир',
    output: 'answer',
    deps: [scene.id, worldBranch.id],
    history: 999,
    prompt:
      'Ты — автор интерактивной истории. Соедини наброски сцены и мира в одно цельное продолжение: 3–5 абзацев, живой язык, никаких следов черновиков. Не говори за игрока.',
  });
  finishNodes([scene, worldBranch, merge]);
  merge.sourceCodes = [...blocks, scene.draftCode, worldBranch.draftCode].filter(Boolean);

  // 05. Условия + картинки
  const router = node({
    name: 'Маршрутизатор',
    tplName: 'Маршрутизатор: JSON',
    output: 'draft',
    history: 999,
    sourceCodes: [...blocks],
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
  const condScene = node({
    type: 'condition',
    name: 'Условие: нужна картинка',
    tplName: 'Условие: нужна картинка',
    deps: [router.id],
    sourceId: router.id,
    path: 'image_prompt',
    op: 'truthy',
    value: '',
    output: null,
  });
  const imageScene = node({
    type: 'image',
    name: 'Картинка сцены',
    tplName: 'Картинка сцены',
    deps: [condScene.id],
    sourceId: router.id,
    imageProvider: 'pollinations',
    imageSize: 1024,
    prompt: '',
    output: null,
  });
  const condNpc = node({
    type: 'condition',
    name: 'Условие: новый НПС',
    tplName: 'Условие: новый НПС',
    deps: [router.id],
    sourceId: router.id,
    path: 'new_npc',
    op: 'truthy',
    value: '',
    output: null,
  });
  const npcWrite = node({
    name: 'Запись в блокнот «НПС»',
    tplName: 'Запись в блокнот НПС',
    deps: [condNpc.id],
    output: 'notebook',
    notebookCode: npc,
    noteTitle: '{{json:' + 'ROUTER' + '.new_npc.name}}',
    history: 999,
    sourceCodes: withNpc,
    prompt:
      'Опиши нового персонажа для блокнота: имя, внешность, характер, манера речи, чего хочет. 2–3 предложения, только факты.',
  });
  const npcPortrait = node({
    type: 'image',
    name: 'Портрет НПС',
    tplName: 'Портрет НПС',
    deps: [condNpc.id],
    sourceId: router.id,
    imageProvider: 'pollinations',
    imageSize: 1024,
    prompt: '',
    output: null,
  });
  const authorByRouter = node({
    name: 'Автор',
    tplName: 'Автор: по маршрутизатору',
    output: 'answer',
    deps: [router.id],
    history: 999,
    prompt:
      'Ты — автор интерактивной истории. Опираясь на разбор маршрутизатора, напиши продолжение сцены: 3–5 абзацев, живой язык, детали. Не говори за игрока.',
  });
  finishNodes([router, condScene, imageScene, condNpc, npcWrite, npcPortrait, authorByRouter]);
  imageScene.prompt = '{{json:' + router.code + '.image_prompt}}';
  npcWrite.noteTitle = '{{json:' + router.code + '.new_npc.name}}';
  npcPortrait.prompt =
    'Портрет персонажа: {{json:' +
    router.code +
    '.new_npc.name}}. {{json:' +
    router.code +
    '.new_npc.description}}';
  npcWrite.sourceCodes = [...withNpc, router.draftCode].filter(Boolean);
  authorByRouter.sourceCodes = [...blocks, router.draftCode].filter(Boolean);

  return [
    {
      key: 'one',
      num: '01',
      name: 'Один автор',
      about: 'Сообщение и история уходят одному ИИ, он и пишет ответ.',
      nodes: [oneAuthor],
    },
    {
      key: 'draft',
      num: '02',
      name: 'Черновик → автор',
      about: 'Сначала режиссёр разбирает сцену (скрыто), потом автор пишет финальный текст.',
      nodes: [director, authorByDraft],
    },
    {
      key: 'notebooks',
      num: '03',
      name: 'Блокноты',
      about: 'Сценарист пишет по блокноту «НПС», хранитель мира — по «Глобальным событиям», автор сшивает.',
      nodes: [scenarist, keeper, authorMerge],
    },
    {
      key: 'parallel',
      num: '04',
      name: 'Параллельные ветки',
      about: 'Две ветки работают одновременно — сцена и мир, — финальный ИИ их сливает.',
      nodes: [scene, worldBranch, merge],
    },
    {
      key: 'images',
      num: '05',
      name: 'Условия + картинки',
      about: 'Маршрутизатор решает, что произошло, рисует сцену, заводит нового НПС в блокнот — потом автор пишет текст.',
      nodes: [router, condScene, imageScene, condNpc, npcWrite, npcPortrait, authorByRouter],
    },
  ];
}

// Встроенные шаблоны шагов: каждый шаг каждой готовой цепочки. Применяются
// через ключ builtin:<chainKey>:<nodeIndex>, чтобы подставить актуальные коды
// блокнотов и блоков текущего чата.
export function builtinStepTemplates(ctx = {}) {
  const chains = chainTemplates(ctx);
  const out = [];
  let n = 1;
  for (const t of chains) {
    t.nodes.forEach((nd, idx) => {
      out.push({
        key: `builtin:${t.key}:${idx}`,
        num: String(n++).padStart(2, '0'),
        name: nd.tplName || nd.name || 'Шаг',
        about: t.name,
        builtin: true,
        chainKey: t.key,
        nodeIndex: idx,
      });
    });
  }
  return out;
}

export function builtinStepNode(chainKey, nodeIndex, ctx = {}) {
  const t = chainTemplates(ctx).find((x) => x.key === chainKey);
  const nd = t?.nodes?.[nodeIndex];
  return nd ? JSON.parse(JSON.stringify(nd)) : null;
}
