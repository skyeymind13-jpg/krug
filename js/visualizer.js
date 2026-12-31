// Визуализатор ответа цепочки. Он получает только текст (ответ, историю,
// материалы), сам составляет сцены и промты, рисует картинки и складывает их
// в сообщение. Полученные картинки обратно в ИИ не отправляются.
import { S, chatKey, notesOf } from './state.js';
import { chatOnce, generateImage } from './providers.js';
import { safeJSON, uid, truncate, clone } from './util.js';
import { put as dbPut } from './db.js';
import { DEFAULT_NEGATIVE } from './perchance.js';

// У Perchance нет официального API для автоматической генерации. Ссылка
// используется только для безопасного полуручного режима: скопировать промт
// и открыть генератор в новой вкладке.
export const PERCHANCE_URL = 'https://perchance.org/isnmjdplyh';

export const PLAN_PROMPT = `Ты — визуализатор интерактивной истории. Ты НЕ пишешь продолжение и НЕ проверяешь готовые картинки. По последнему ответу ИИ, сообщению игрока и материалам определи, сколько отдельных сцен нужно показать: от 1 (обстановка и суть сцены почти не сменились) до 4 (сильное развитие сюжета, смена места или несколько ключевых моментов).

Правила:
- Все персонажи — взрослые (18+).
- Каждый кадр показывает происходящее глазами игрока. Никогда не описывай самого игрока, его тело и то, что он видит на себе: камера — это его взгляд.
- Для каждого видимого персонажа бери внешность из материалов и ответа, не выдумывай противоречащее. Опиши волосы, лицо, глаза, губы, выражение лица, телосложение и фигуру (включая грудь, талию и бёдра, если это уместно для взрослого персонажа), одежду и позу — лаконично, образно и привлекательно. Не ограничивайся одним именем.
- Портретные и средние планы — для персонажей, эмоций и диалогов (type: "portrait"). Общие планы — для места, обстановки и нескольких фигур (type: "wide").
- Сцены идут в хронологическом порядке.
Верни ТОЛЬКО JSON без пояснений и без markdown:
{"scenes":[{"type":"portrait"|"wide","summary":"что происходит в кадре","characters":[{"name":"имя","appearance":"внешность, лицо, волосы, глаза, губы, выражение","figure":"фигура, телосложение","clothing":"одежда","pose":"поза и действие"}],"setting":"место, время, свет, фон","mood":"настроение кадра"}]}`;

export const IMAGE_PROMPT = `Ты — художник-иллюстратор и составитель промтов для генератора изображений. По ответу истории, описанию сцены и материалам составь ОДИН лаконичный промт на английском языке для text-to-image.

Требования:
- Все персонажи — взрослые (18+).
- Кадр показан из глаз игрока (first-person camera). Самого игрока, его тело, лицо и руки в кадре не показывай и не описывай.
- Для каждого персонажа обязательно опиши внешность: волосы, лицо, глаза, губы, выражение, телосложение и фигуру (включая грудь, талию и бёдра, если уместно для взрослого персонажа), одежду и позу. Не ограничивайся именем персонажа.
- Опиши место, освещение, настроение, одежду, ракурс. Соблюдай тип кадра: portrait — вертикальный портрет/средний план, wide — горизонтальный общий план.
- Не добавляй в изображение текст, рамки, подписи, коллажи, водяные знаки, лишние конечности и искажённые лица.
- Верни только текст промта, без пояснений и кавычек.`;

export function defaultImageResources() {
  return [
    { id: 'perchance1', provider: 'perchance1', keyId: null, model: '', enabled: true },
    { id: 'perchance2', provider: 'perchance2', keyId: null, model: '', enabled: true },
    { id: 'pollinations', provider: 'pollinations', keyId: null, model: '', enabled: true },
    { id: 'aihorde', provider: 'aihorde', keyId: null, model: '', enabled: true },
  ];
}

export function defaultVisualizer() {
  return {
    enabled: false,
    planPrompt: PLAN_PROMPT,
    imagePrompt: IMAGE_PROMPT,
    perchanceNegativePrompt: DEFAULT_NEGATIVE,
    perchance2Style: '',
    textResources: [],
    imageResources: defaultImageResources(),
  };
}

export function normalizeVisualizer(raw) {
  const base = defaultVisualizer();
  const cfg = { ...base, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!Array.isArray(cfg.textResources)) cfg.textResources = [];
  if (!Array.isArray(cfg.imageResources)) cfg.imageResources = defaultImageResources();
  if (typeof cfg.planPrompt !== 'string' || !cfg.planPrompt.trim()) cfg.planPrompt = PLAN_PROMPT;
  if (typeof cfg.imagePrompt !== 'string' || !cfg.imagePrompt.trim()) cfg.imagePrompt = IMAGE_PROMPT;
  if (typeof cfg.perchanceNegativePrompt !== 'string') cfg.perchanceNegativePrompt = DEFAULT_NEGATIVE;
  if (typeof cfg.perchance2Style !== 'string') cfg.perchance2Style = '';
  cfg.enabled = cfg.enabled === true;
  return cfg;
}

const BUILTIN_TEMPLATES = [
  {
    key: 'standard',
    num: '01',
    name: 'Стандарт',
    builtin: true,
    planPrompt: PLAN_PROMPT,
    imagePrompt: IMAGE_PROMPT,
    perchanceNegativePrompt: DEFAULT_NEGATIVE,
    perchance2Style: '',
    textResources: [],
    imageResources: defaultImageResources(),
  },
];

export function visualizerTemplates() {
  const user = Array.isArray(S.settings.visualizerTemplates) ? S.settings.visualizerTemplates : [];
  return [
    ...BUILTIN_TEMPLATES,
    ...user.map((t) => ({ ...t, builtin: false })),
  ];
}

export function visualizerTemplateLabel(t) {
  return [t?.num, t?.name].filter(Boolean).join(' ');
}

// Все ключи должны быть видны в настройке, даже если ещё не отмечены.
export function ensureVisualizerResources(cfg) {
  const out = normalizeVisualizer(cfg);
  // Порядок строк сохраняем: он задаёт последовательность перебора при отказе.
  const textRows = [];
  const seenText = new Set();
  for (const r of out.textResources || []) {
    if (!r?.keyId || seenText.has(r.keyId) || !S.keys.some((k) => k.id === r.keyId)) continue;
    seenText.add(r.keyId);
    textRows.push({
      keyId: r.keyId,
      model: typeof r.model === 'string' ? r.model : '',
      enabled: r.enabled === true,
    });
  }
  for (const k of S.keys) {
    if (seenText.has(k.id)) continue;
    seenText.add(k.id);
    textRows.push({ keyId: k.id, model: '', enabled: false });
  }
  out.textResources = textRows;

  const imageRows = [];
  const seenImage = new Set();
  for (const r of out.imageResources || []) {
    if (!r) continue;
    if (r.id === 'perchance1' || r.id === 'perchance2' || r.id === 'pollinations' || r.id === 'aihorde') {
      if (seenImage.has(r.id)) continue;
      seenImage.add(r.id);
      imageRows.push({
        id: r.id,
        provider: r.id,
        keyId: null,
        model: typeof r.model === 'string' ? r.model : '',
        enabled: r.enabled !== false,
      });
      continue;
    }
    if (String(r.id || '').startsWith('key:')) {
      const keyId = r.id.slice(4);
      if (seenImage.has(r.id) || !S.keys.some((k) => k.id === keyId)) continue;
      seenImage.add(r.id);
      imageRows.push({
        id: r.id,
        provider: 'openai',
        keyId,
        model: typeof r.model === 'string' ? r.model : '',
        enabled: r.enabled === true,
      });
    }
  }
  // Новые Perchance-художники добавляются первыми, перед остальными. Уже
  // существующий порядок строк (в том числе ручной, стрелками) сохраняем.
  const missingP = [];
  if (!seenImage.has('perchance1')) {
    seenImage.add('perchance1');
    missingP.push({ id: 'perchance1', provider: 'perchance1', keyId: null, model: '', enabled: true });
  }
  if (!seenImage.has('perchance2')) {
    seenImage.add('perchance2');
    missingP.push({ id: 'perchance2', provider: 'perchance2', keyId: null, model: '', enabled: true });
  }
  if (missingP.length) {
    let lastP = -1;
    imageRows.forEach((r, i) => {
      if (r.id === 'perchance1' || r.id === 'perchance2') lastP = i;
    });
    imageRows.splice(lastP + 1, 0, ...missingP);
  }
  if (!seenImage.has('pollinations')) {
    seenImage.add('pollinations');
    imageRows.push({ id: 'pollinations', provider: 'pollinations', keyId: null, model: '', enabled: true });
  }
  if (!seenImage.has('aihorde')) {
    seenImage.add('aihorde');
    imageRows.push({ id: 'aihorde', provider: 'aihorde', keyId: null, model: '', enabled: true });
  }
  for (const k of S.keys) {
    const id = 'key:' + k.id;
    if (seenImage.has(id)) continue;
    seenImage.add(id);
    imageRows.push({ id, provider: 'openai', keyId: k.id, model: '', enabled: false });
  }
  out.imageResources = imageRows;
  return out;
}

export function applyVisualizerTemplate(cfg, tpl) {
  const next = ensureVisualizerResources(cfg);
  next.planPrompt = tpl.planPrompt || PLAN_PROMPT;
  next.imagePrompt = tpl.imagePrompt || IMAGE_PROMPT;
  next.perchanceNegativePrompt =
    typeof tpl.perchanceNegativePrompt === 'string' ? tpl.perchanceNegativePrompt : DEFAULT_NEGATIVE;
  next.perchance2Style = typeof tpl.perchance2Style === 'string' ? tpl.perchance2Style : '';
  next.textResources = clone(tpl.textResources || []);
  next.imageResources = clone(tpl.imageResources || defaultImageResources());
  next.enabled = cfg.enabled === true;
  return ensureVisualizerResources(next);
}

function buildContext(chat, history, userText) {
  const parts = [];
  const blocks = S.blocks.filter((b) => (chat.blockIds || []).includes(b.id));
  if (blocks.length) {
    parts.push('### Блоки чата\n' + blocks.map((b) => `${b.code || ''} ${b.name || ''}\n${b.content || ''}`).join('\n\n'));
  }
  if (S.notebooks.length) {
    const nbs = S.notebooks.map((nb) => {
      const entries = notesOf(nb.id);
      return `${nb.code || ''} ${nb.name || ''}\n${entries.map((e) => `${e.title ? e.title + ': ' : ''}${e.content}`).join('\n')}`;
    });
    parts.push('### Блокноты\n' + nbs.join('\n\n'));
  }
  const recent = (history || []).slice(-8);
  if (recent.length) {
    parts.push(
      '### Последние сообщения чата\n' +
        recent.map((m) => `${m.role === 'user' ? 'Игрок' : 'ИИ'}: ${m.content || ''}`).join('\n')
    );
  }
  if (userText) parts.push('### Последнее сообщение игрока\n' + userText);
  return parts.join('\n\n');
}

function parsePlan(content) {
  const j = safeJSON(content);
  let arr = Array.isArray(j) ? j : Array.isArray(j?.scenes) ? j.scenes : null;
  if (!arr || !arr.length) return null;
  return arr.slice(0, 4).map((s) => ({
    type: s?.type === 'wide' ? 'wide' : 'portrait',
    summary: String(s?.summary || s?.description || s?.scene || '').trim(),
    characters: Array.isArray(s?.characters) ? s.characters : [],
    setting: String(s?.setting || '').trim(),
    mood: String(s?.mood || '').trim(),
  }));
}

function cleanPrompt(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:\w+)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  s = s.replace(/^(?:prompt|image prompt|промт)\s*:\s*/i, '').trim();
  return s.replace(/^["'«]+|["'»]+$/g, '').trim();
}

function textResources(cfg, chat) {
  const out = [];
  for (const r of cfg.textResources || []) {
    if (r.enabled === false) continue;
    const key = S.keys.find((k) => k.id === r.keyId);
    if (!key) continue;
    out.push({ ...key, model: String(r.model || '').trim() || key.model });
  }
  if (!out.length) {
    const key = chatKey(chat);
    if (key) out.push(key);
  }
  return out;
}

function imageResources(cfg) {
  return (cfg.imageResources || []).filter((r) => r.enabled !== false);
}

async function callText(cfg, chat, messages, signal, onEvent) {
  const list = textResources(cfg, chat);
  if (!list.length) throw new Error('Для визуализатора не выбран ключ ИИ.');
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const key = list[i];
    try {
      const r = await chatOnce({ key, messages, signal, reasoningEffort: '' });
      if (r.content && r.content.trim()) return r.content;
      throw new Error('Сервис вернул пустой текст.');
    } catch (e) {
      if (e?.name === 'AbortError' || signal?.aborted) throw e;
      lastErr = e;
      onEvent?.({ type: 'status', text: `Визуализатор: сервис не ответил, пробую следующий (${i + 2}/${list.length})…` });
    }
  }
  throw lastErr || new Error('Визуализатор не смог получить текст.');
}

const ARTIST_TIMEOUTS = {
  perchance1: 30000,
  perchance2: 60000,
  pollinations: 60000,
  aihorde: 60000,
  openai: 60000,
};

function artistLabel(res) {
  if (res.provider === 'perchance1') return 'Perchance 1';
  if (res.provider === 'perchance2') return 'Perchance 2';
  if (res.provider === 'pollinations') return 'Pollinations';
  if (res.provider === 'aihorde') return 'AI Horde';
  return S.keys.find((k) => k.id === res.keyId)?.name || 'сервис по ключу';
}

// Один проход по списку художников — это одна попытка. Отказы отдельных
// сервисов внутри прохода не считаются «двумя отказами подряд»: Perchance 1
// и Perchance 2 могут не ответить, и всё равно пробуем Pollinations.
async function generateSceneImage(cfg, prompt, width, height, seed, signal, onEvent) {
  const list = imageResources(cfg);
  if (!list.length) throw new Error('Не отмечен ни один художник для визуализатора.');
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const res = list[i];
    let key = null;
    if (res.provider === 'openai') {
      key = S.keys.find((k) => k.id === res.keyId);
      if (!key) continue;
    }
    if (signal?.aborted) throw abortError();
    const timeoutMs = ARTIST_TIMEOUTS[res.provider] || 60000;
    const ctrl = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);
    try {
      const blob = await generateImage({
        provider: res.provider,
        key,
        prompt,
        width,
        height,
        seed,
        model: res.model || '',
        signal: ctrl.signal,
        negativePrompt: cfg.perchanceNegativePrompt ?? DEFAULT_NEGATIVE,
        style: cfg.perchance2Style || '',
      });
      if (blob && blob.size) return { blob, resource: res };
      throw new Error('Сервис вернул пустую картинку.');
    } catch (e) {
      if (signal?.aborted) throw abortError();
      const msg = timedOut
        ? `не ответил за ${Math.round(timeoutMs / 1000)} с`
        : e?.message || 'ошибка';
      lastErr = new Error(`${artistLabel(res)}: ${msg}`);
      if (i + 1 < list.length) {
        onEvent?.({
          type: 'status',
          text: `Визуализатор: ${artistLabel(res)} не ответил, пробую следующий (${i + 2}/${list.length})…`,
        });
      }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }
  throw lastErr || new Error('Ни один сервис картинок не ответил.');
}

function abortError() {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function waitWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Возвращает { images, trace }. Ошибка визуализатора не должна отменять
// текстовый ответ цепочки, поэтому большинство ошибок пишется в trace,
// а текст всё равно уходит игроку. Остановка пользователем пробрасывается.
export async function runVisualizer({ chain, chat, answer, trace = [], history = [], userText = '', signal, onEvent }) {
  const cfg = normalizeVisualizer(chain?.visualizer);
  if (!cfg.enabled || !String(answer || '').trim()) return { images: [], trace: [] };
  const images = [];
  const vizTrace = [];
  const hasArtist = imageResources(cfg).some(
    (r) => r.provider !== 'openai' || S.keys.some((k) => k.id === r.keyId)
  );
  if (!hasArtist) {
    vizTrace.push({
      id: uid('viz_'),
      code: 'виз',
      name: 'Визуализатор',
      type: 'visualizer',
      status: 'error',
      error: 'Не отмечен ни один художник — отправляю только текст.',
    });
    return { images, trace: vizTrace };
  }
  const context = buildContext(chat, history, userText);
  onEvent?.({ type: 'status', text: 'Визуализатор: продумываю сцены…' });
  const t0 = performance.now();

  let planText = '';
  try {
    planText = await callText(
      cfg,
      chat,
      [
        { role: 'system', content: cfg.planPrompt },
        {
          role: 'user',
          content: [
            '### Последний ответ ИИ цепочки',
            String(answer),
            '',
            context ? `### Материалы для точности образов\n${context}` : '',
            '',
            'Определи от 1 до 4 сцен для визуализации и верни строго JSON по инструкции.',
          ].join('\n'),
        },
      ],
      signal,
      onEvent
    );
  } catch (e) {
    if (e?.name === 'AbortError' || signal?.aborted) throw e;
    vizTrace.push({
      id: uid('viz_'),
      code: 'виз',
      name: 'Визуализатор: план сцен',
      type: 'visualizer',
      status: 'error',
      ms: Math.round(performance.now() - t0),
      error: e.message || 'Не удалось определить сцены.',
    });
    return { images, trace: vizTrace };
  }

  let scenes = parsePlan(planText);
  if (!scenes || !scenes.length) {
    scenes = [
      {
        type: 'portrait',
        summary: truncate(String(answer), 500),
        characters: [],
        setting: '',
        mood: '',
      },
    ];
  }
  vizTrace.push({
    id: uid('viz_'),
    code: 'виз',
    name: 'Визуализатор: план сцен',
    type: 'visualizer',
    status: 'ok',
    content: JSON.stringify({ scenes }, null, 2),
    ms: Math.round(performance.now() - t0),
  });

  // После отказа художника ждём 60 секунд и пробуем снова. Прекращаем
  // рисовать, когда все кадры получены или когда подряд случились два
  // отказа (ошибка сервиса или таймаут одной попытки). Успешный кадр
  // сбрасывает счётчик подряд идущих отказов. Попытка — это полный проход
  // по списку художников: отказ Perchance 1 и Perchance 2 внутри одного
  // прохода не останавливает его до Pollinations.
  const RETRY_WAIT_MS = 60000;
  const PROMPT_TIMEOUT_MS = 60000;
  const MAX_FAILS_IN_ROW = 2;
  let failsInRow = 0;

  for (let i = 0; i < scenes.length; i++) {
    if (signal?.aborted) throw abortError();
    const scene = scenes[i];
    const n = i + 1;
    const started = performance.now();

    // Промт для художника составляем один раз на кадр. Если текстовая модель
    // не ответила за 60 секунд или вернула ошибку — берём описание сцены.
    onEvent?.({ type: 'status', text: `Визуализатор: кадр ${n} из ${scenes.length} — составляю промт…` });
    let prompt = '';
    {
      const ctrl = new AbortController();
      const onExternalAbort = () => ctrl.abort();
      if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), PROMPT_TIMEOUT_MS);
      try {
        prompt = cleanPrompt(
          await callText(
            cfg,
            chat,
            [
              { role: 'system', content: cfg.imagePrompt },
              {
                role: 'user',
                content: [
                  '### Последний ответ истории',
                  String(answer),
                  '',
                  '### Описание кадра',
                  JSON.stringify(scene),
                  '',
                  'Составь один промт для художника по инструкции. Верни только текст промта.',
                ].join('\n'),
              },
            ],
            ctrl.signal,
            onEvent
          )
        );
      } catch (e) {
        if (signal?.aborted) throw abortError();
        // Ошибка или таймаут текстовой модели — ниже подставим запасной промт.
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
    }
    if (!prompt) prompt = [scene.summary, scene.setting, scene.mood].filter(Boolean).join('. ');
    if (!prompt) prompt = String(answer).slice(0, 800);
    vizTrace.push({
      id: uid('viz_'),
      code: 'виз',
      name: `Визуализатор: промт кадра ${n}`,
      type: 'visualizer',
      status: 'ok',
      content: prompt,
      ms: Math.round(performance.now() - started),
    });

    const wide = scene.type === 'wide';
    const width = wide ? 1536 : 1024;
    const height = wide ? 1024 : 1536;
    let gotFrame = false;
    let stopAll = false;
    let attempt = 0;

    while (!gotFrame) {
      if (signal?.aborted) throw abortError();
      attempt++;
      onEvent?.({
        type: 'status',
        text: `Визуализатор: рисую кадр ${n} из ${scenes.length}${attempt > 1 ? ` (попытка ${attempt})` : ''}…`,
      });
      const attemptStarted = performance.now();
      let failed = false;
      try {
        const { blob } = await generateSceneImage(
          cfg,
          prompt,
          width,
          height,
          1 + Math.floor(Math.random() * 2147483646),
          signal,
          onEvent
        );
        const imageId = uid('img_');
        await dbPut('images', {
          id: imageId,
          blob,
          mime: blob.type || 'image/png',
          createdAt: Date.now(),
          prompt,
          source: 'visualizer',
          sceneType: wide ? 'wide' : 'portrait',
        });
        images.push(imageId);
        vizTrace.push({
          id: uid('viz_'),
          code: 'виз',
          name: `Визуализатор: кадр ${n} (${wide ? 'общий план' : 'вертикальный'})`,
          type: 'visualizer',
          status: 'ok',
          content: prompt,
          imageId,
          ms: Math.round(performance.now() - started),
        });
        failsInRow = 0;
        gotFrame = true;
      } catch (e) {
        if (signal?.aborted || e?.name === 'AbortError') throw abortError();
        failed = true;
        failsInRow++;
        const reason = e?.message || 'Не удалось получить картинку.';
        vizTrace.push({
          id: uid('viz_'),
          code: 'виз',
          name: `Визуализатор: кадр ${n} — отказ, попытка ${attempt}`,
          type: 'visualizer',
          status: 'error',
          ms: Math.round(performance.now() - attemptStarted),
          error: reason,
        });
        if (failsInRow >= MAX_FAILS_IN_ROW) {
          vizTrace.push({
            id: uid('viz_'),
            code: 'виз',
            name: `Визуализатор: кадр ${n}`,
            type: 'visualizer',
            status: 'error',
            ms: Math.round(performance.now() - started),
            error: 'Два отказа подряд — прекращаю рисовать. Отправляю ответ с уже готовыми кадрами или только текст.',
          });
          stopAll = true;
        }
      }
      if (stopAll) break;
      if (failed) {
        onEvent?.({
          type: 'status',
          text: `Визуализатор: кадр ${n} из ${scenes.length} не получен — повторю через 60 секунд…`,
        });
        await waitWithAbort(RETRY_WAIT_MS, signal);
      }
    }
    if (stopAll) break;
  }

  return { images, trace: vizTrace };
}
