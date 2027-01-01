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
    { id: 'perchance2', provider: 'perchance2', keyId: null, model: '', enabled: true },
    { id: 'pollinations', provider: 'pollinations', keyId: null, model: '', enabled: true },
    { id: 'aihorde', provider: 'aihorde', keyId: null, model: '', enabled: true },
    { id: 'perchance1', provider: 'perchance1', keyId: null, model: '', enabled: false },
  ];
}

// ---------- Желаемые визуализации (второй, ручной режим) ----------
// Пять галочек: локация, два персонажа по имени и два НПС из сцены.
// В обычном режиме они ДОБАВЛЯЮТ обязательные кадры к 1–4 сценам
// определителя; в ручном (manualFrames) определитель пропускается.
export const WISH_IDS = ['location', 'hero1', 'hero2', 'npc1', 'npc2'];
export const WISH_LABELS = {
  location: 'Локация',
  hero1: 'Персонаж 1',
  hero2: 'Персонаж 2',
  npc1: 'НПС в сцене (1-й)',
  npc2: 'НПС в сцене (2-й)',
};
export const WISH_FORMATS = ['landscape', 'portrait', 'square'];
export const WISH_FORMAT_LABELS = {
  landscape: 'Горизонтальный',
  portrait: 'Портретный',
  square: 'Квадратный',
};
export const WISH_STYLE_DEFAULT = 'Cinematic';
export const WISH_NEGATIVE_DEFAULT = 'watermark';
export const WISH_UPSCALE_MODELS = ['art', 'anime-hq', 'video', 'photo', 'photo-hq'];
export const WISH_TIMEOUTS = {
  perchance1: 130000,
  perchance2: 240000,
  pollinations: 60000,
  aihorde: 60000,
  openai: 60000,
};

export function defaultSources() {
  return { history: false, blockIds: [], notebookIds: [] };
}

export function normalizeSources(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const cleanIds = (v) =>
    Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x))] : [];
  return {
    history: s.history === true,
    blockIds: cleanIds(s.blockIds),
    notebookIds: cleanIds(s.notebookIds),
  };
}

export function defaultWish(id) {
  return {
    id,
    enabled: false,
    name: '',
    prompt: '',
    skipPrompt: false,
    style: WISH_STYLE_DEFAULT,
    format: id === 'location' ? 'landscape' : 'portrait',
    negativePrompt: WISH_NEGATIVE_DEFAULT,
    artist: 'perchance2',
    model: 'sir-image-fast',
    guidanceScale: 7,
    upscale: 'off',
    upscaleModel: 'art',
    seed: '',
    sources: defaultSources(),
  };
}

export function defaultWishes() {
  return WISH_IDS.map((id) => defaultWish(id));
}

export function normalizeWish(raw, id) {
  const base = defaultWish(id);
  const w = { ...base, ...(raw && typeof raw === 'object' ? raw : {}) };
  w.id = id;
  w.enabled = w.enabled === true;
  w.name = typeof w.name === 'string' ? w.name : '';
  w.prompt = typeof w.prompt === 'string' ? w.prompt : '';
  w.skipPrompt = w.skipPrompt === true;
  w.style = typeof w.style === 'string' ? w.style : WISH_STYLE_DEFAULT;
  w.format = WISH_FORMATS.includes(w.format) ? w.format : base.format;
  w.negativePrompt = typeof w.negativePrompt === 'string' ? w.negativePrompt : WISH_NEGATIVE_DEFAULT;
  w.artist = typeof w.artist === 'string' && w.artist ? w.artist : 'perchance2';
  w.model = typeof w.model === 'string' ? w.model : '';
  const gs = Number(w.guidanceScale);
  w.guidanceScale = Number.isFinite(gs) ? Math.max(1, Math.min(30, Math.round(gs))) : 7;
  w.upscale = w.upscale === '2' || w.upscale === '4' ? w.upscale : 'off';
  w.upscaleModel = WISH_UPSCALE_MODELS.includes(w.upscaleModel) ? w.upscaleModel : 'art';
  const seedRaw = w.seed;
  w.seed = seedRaw === '' || seedRaw === null || seedRaw === undefined
    ? ''
    : Number.isFinite(Number(seedRaw))
      ? String(Math.trunc(Number(seedRaw)))
      : '';
  w.sources = normalizeSources(w.sources);
  return w;
}

export function normalizeWishes(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  return WISH_IDS.map((id) => {
    const found = arr.find((w) => w && w.id === id);
    return normalizeWish(found, id);
  });
}

export function defaultVisualizer() {
  return {
    enabled: false,
    manualFrames: false,
    sources: defaultSources(),
    wishes: defaultWishes(),
    planPrompt: PLAN_PROMPT,
    imagePrompt: IMAGE_PROMPT,
    perchanceNegativePrompt: DEFAULT_NEGATIVE,
    perchance2Style: WISH_STYLE_DEFAULT,
    perchance2GuidanceScale: 7,
    perchance2Upscale: 'off',
    perchance2UpscaleModel: 'art',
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
  if (typeof cfg.perchance2Style !== 'string') cfg.perchance2Style = WISH_STYLE_DEFAULT;
  const gs = Number(cfg.perchance2GuidanceScale);
  cfg.perchance2GuidanceScale = Number.isFinite(gs) ? Math.max(1, Math.min(30, Math.round(gs))) : 7;
  const up = String(cfg.perchance2Upscale ?? '').trim();
  cfg.perchance2Upscale = up === '2' || up === '4' ? up : 'off';
  cfg.perchance2UpscaleModel = WISH_UPSCALE_MODELS.includes(cfg.perchance2UpscaleModel)
    ? cfg.perchance2UpscaleModel
    : 'art';
  cfg.manualFrames = cfg.manualFrames === true;
  cfg.sources = normalizeSources(cfg.sources);
  cfg.wishes = normalizeWishes(cfg.wishes);
  // Миграция старого порядка по умолчанию (Perchance 1 → Perchance 2 → …):
  // Perchance 1 в приложении пока не работает (Perchance запрещает встраивание),
  // поэтому ставим Perchance 2 первым, а Perchance 1 оставляем в списке
  // выключенным. Индивидуальный порядок, выставленный вручную, не трогаем.
  if (
    Array.isArray(cfg.imageResources) &&
    cfg.imageResources.length === 4 &&
    ['perchance1', 'perchance2', 'pollinations', 'aihorde'].every(
      (id, i) =>
        cfg.imageResources[i] &&
        cfg.imageResources[i].id === id &&
        cfg.imageResources[i].enabled !== false
    )
  ) {
    cfg.imageResources = defaultImageResources();
  }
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
    perchance2Style: WISH_STYLE_DEFAULT,
    perchance2GuidanceScale: 7,
    perchance2Upscale: 'off',
    perchance2UpscaleModel: 'art',
    manualFrames: false,
    sources: defaultSources(),
    wishes: defaultWishes(),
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
  // Новый Perchance 2 добавляется первым — он приоритетный. Perchance 1, если
  // его ещё нет в списке, добавляется в конец выключенным: он оставлен для
  // будущих работ и пока не может работать в приложении. Существующий порядок
  // строк (в том числе ручной, стрелками) сохраняем.
  if (!seenImage.has('perchance2')) {
    seenImage.add('perchance2');
    imageRows.unshift({ id: 'perchance2', provider: 'perchance2', keyId: null, model: '', enabled: true });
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
  if (!seenImage.has('perchance1')) {
    seenImage.add('perchance1');
    imageRows.push({ id: 'perchance1', provider: 'perchance1', keyId: null, model: '', enabled: false });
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
  next.perchance2Style = typeof tpl.perchance2Style === 'string' ? tpl.perchance2Style : WISH_STYLE_DEFAULT;
  next.perchance2GuidanceScale = tpl.perchance2GuidanceScale ?? 7;
  next.perchance2Upscale = tpl.perchance2Upscale ?? 'off';
  next.perchance2UpscaleModel = tpl.perchance2UpscaleModel ?? 'art';
  next.manualFrames = tpl.manualFrames === true;
  next.sources = normalizeSources(tpl.sources);
  next.wishes = normalizeWishes(tpl.wishes);
  next.textResources = clone(tpl.textResources || []);
  next.imageResources = clone(tpl.imageResources || defaultImageResources());
  next.enabled = cfg.enabled === true;
  return ensureVisualizerResources(next);
}

// Контекст для визуализатора собирается ТОЛЬКО из отмеченных источников:
// выбранные блоки, выбранные блокноты и (если включена) последние 8 сообщений.
// Раньше сюда попадали все блокноты и все блоки чата — отсюда был «мусор».
function buildContext(sources, chat, history, userText) {
  const src = normalizeSources(sources);
  const parts = [];
  const blockIds = new Set(src.blockIds);
  const blocks = S.blocks.filter((b) => blockIds.has(b.id));
  if (blocks.length) {
    parts.push(
      '### Блоки (выбранные)\n' +
        blocks.map((b) => `${b.code || ''} ${b.name || ''}\n${b.content || ''}`).join('\n\n')
    );
  }
  const notebookIds = new Set(src.notebookIds);
  const notebooks = S.notebooks.filter((nb) => notebookIds.has(nb.id));
  if (notebooks.length) {
    const nbs = notebooks.map((nb) => {
      const entries = notesOf(nb.id);
      return `${nb.code || ''} ${nb.name || ''}\n${entries.map((e) => `${e.title ? e.title + ': ' : ''}${e.content}`).join('\n')}`;
    });
    parts.push('### Блокноты (выбранные)\n' + nbs.join('\n\n'));
  }
  if (src.history) {
    const recent = (history || []).slice(-8);
    if (recent.length) {
      parts.push(
        '### Последние 8 сообщений чата\n' +
          recent.map((m) => `${m.role === 'user' ? 'Игрок' : 'ИИ'}: ${m.content || ''}`).join('\n')
      );
    }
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
  // Это только страховка сверху: свои таймауты у Perchance 30–180 с,
  // у посредника — 240 с. Успешный ответ приходит раньше.
  perchance1: 130000,
  perchance2: 240000,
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

// Одна попытка у одного художника. Повторы и переход к следующему
// художнику — в runVisualizer: сначала дважды пробуем одного, потом идём
// дальше. Так при таймауте первого сервиса картинки обычно приходят от
// одного следующего, а не собираются с разных сервисов по кругу.
async function requestFromArtist(cfg, res, prompt, width, height, seed, signal, onEvent, override = null) {
  let key = null;
  if (res.provider === 'openai') {
    key = S.keys.find((k) => k.id === res.keyId);
    if (!key) throw new Error('Ключ для художника не найден.');
  }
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
    const p = override || {};
    const blob = await generateImage({
      provider: res.provider,
      key,
      prompt,
      width,
      height,
      seed,
      model: p.model !== undefined ? p.model : res.model || '',
      signal: ctrl.signal,
      negativePrompt: p.negativePrompt !== undefined ? p.negativePrompt : cfg.perchanceNegativePrompt ?? DEFAULT_NEGATIVE,
      style: p.style !== undefined ? p.style : cfg.perchance2Style || '',
      guidanceScale: p.guidanceScale !== undefined ? p.guidanceScale : cfg.perchance2GuidanceScale,
      upscale: p.upscale !== undefined ? p.upscale : cfg.perchance2Upscale,
      upscaleModel: p.upscaleModel !== undefined ? p.upscaleModel : cfg.perchance2UpscaleModel,
      onEvent,
    });
    if (blob && blob.size) return blob;
    throw new Error('Сервис вернул пустую картинку.');
  } catch (e) {
    if (signal?.aborted) throw abortError();
    if (e?.name === 'AbortError' && !timedOut) throw abortError();
    const msg = timedOut ? `не ответил за ${Math.round(timeoutMs / 1000)} с` : e?.message || 'ошибка';
    throw new Error(`${artistLabel(res)}: ${msg}`);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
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
// ---------- Желаемые визуализации: анализ НПС, правила и промты ----------

const NPC_ANALYSIS_PROMPT = `Ты — помощник визуализатора интерактивной истории. По последнему ответу ИИ и материалам определи НПС (не игрока), которые находятся в сцене.
Для каждого НПС укажи:
- name — имя, как в тексте;
- present — true, если НПС присутствует в сцене (даже если молчит), иначе false;
- speaking — true, если НПС ведёт прямой диалог с игроком (реплика или обращённое к игроку действие), иначе false;
- mentionIndex — позиция первого упоминания имени в последнем ответе (число, начиная с 0; 0 — самое начало).
Верни ТОЛЬКО JSON без пояснений и без markdown: {"npcs":[{"name":"имя","present":true,"speaking":false,"mentionIndex":0}]}`;

// «Карточка» — блок с именем НПС (пользователь пишет карточки в блоки).
function hasNpcCard(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return false;
  return S.blocks.some((b) => {
    const bn = String(b.name || '').trim().toLowerCase();
    const bc = String(b.content || '').trim().toLowerCase();
    return bn === n || bn.includes(n) || bc.startsWith(n);
  });
}

function rankNpcs(npcs, answer, excluded) {
  const seen = new Set();
  const out = [];
  for (const raw of npcs || []) {
    const name = String(raw?.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (excluded && excluded.has(key)) continue;
    const present = raw.present !== false;
    if (!present) continue;
    const speaking = raw.speaking === true;
    const hasCard = hasNpcCard(name);
    const idxRaw = Number(raw.mentionIndex);
    const mentionIndex =
      Number.isFinite(idxRaw) && idxRaw >= 0
        ? idxRaw
        : Math.max(0, String(answer || '').toLowerCase().indexOf(key));
    const score = (hasCard ? 4 : 0) + (speaking ? 2 : 0) + (present ? 1 : 0);
    out.push({ name, present, speaking, hasCard, mentionIndex, score });
  }
  // Больше баллов — выше. При равенстве — чья реплика/действие первая в последнем сообщении.
  out.sort((a, b) => b.score - a.score || a.mentionIndex - b.mentionIndex);
  return out;
}

function mergeSources(list) {
  const out = defaultSources();
  for (const raw of list || []) {
    const s = normalizeSources(raw);
    out.history = out.history || s.history;
    for (const id of s.blockIds) if (!out.blockIds.includes(id)) out.blockIds.push(id);
    for (const id of s.notebookIds) if (!out.notebookIds.includes(id)) out.notebookIds.push(id);
  }
  return out;
}

async function analyzeNpcs(cfg, chat, answer, history, userText, sources, excluded, signal, onEvent) {
  const context = buildContext(sources, chat, history, userText);
  const content = await callText(
    cfg,
    chat,
    [
      { role: 'system', content: NPC_ANALYSIS_PROMPT },
      {
        role: 'user',
        content: [
          '### Последний ответ ИИ',
          String(answer),
          '',
          context ? `### Материалы\n${context}` : '',
          '',
          'Верни строго JSON по инструкции.',
        ].join('\n'),
      },
    ],
    signal,
    onEvent
  );
  const j = safeJSON(content);
  const list = Array.isArray(j?.npcs) ? j.npcs : Array.isArray(j) ? j : [];
  return rankNpcs(list, answer, excluded);
}

function wishRule(wish, npc) {
  if (wish.id === 'location') {
    return 'Изобрази ТОЛЬКО место (локацию) сцены: где происходит или заканчивается сцена, обстановку и антураж. Без персонажей. Если в ответе описано несколько мест — выбери то, где сцена заканчивается.';
  }
  if (wish.id === 'hero1' || wish.id === 'hero2') {
    return `Обязательно изобрази персонажа «${wish.name.trim()}». Даже если его нет в текущей сцене, найди его описание (внешность, где он и чем занят) в последних 8 сообщениях и выбранных материалах и нарисуй по этому описанию. Не заменяй его другим персонажем.`;
  }
  if (wish.id === 'npc1' || wish.id === 'npc2') {
    const n = npc?.name || 'НПС';
    return `Обязательно изобрази НПС «${n}» в этой сцене. Возьми его описание (внешность, одежду, позу, действие) из выбранных материалов и последнего ответа; если карточки нет — опиши по тому, что есть в тексте.`;
  }
  return '';
}

async function composeWishPrompt(cfg, chat, wish, npc, answer, history, userText, signal, onEvent) {
  const context = buildContext(wish.sources, chat, history, userText);
  const parts = [];
  if (wish.prompt && wish.prompt.trim()) {
    parts.push(
      '### Главная инструкция (доминирующий промт — приоритетнее всего остального)',
      wish.prompt.trim()
    );
  } else {
    parts.push('### Главная инструкция', '(не задана — составляй промт по правилу и материалам ниже)');
  }
  parts.push('### Правило для этой визуализации', wishRule(wish, npc));
  parts.push('### Последний ответ ИИ', String(answer));
  if (context) parts.push('### Материалы (выбранные источники)', context);
  parts.push('Составь один лаконичный промт на английском языке для художника. Верни только текст промта.');
  const content = await callText(
    cfg,
    chat,
    [
      { role: 'system', content: cfg.imagePrompt },
      { role: 'user', content: parts.join('\n\n') },
    ],
    signal,
    onEvent
  );
  return cleanPrompt(content);
}

function formatSize(format) {
  if (format === 'landscape') return { width: 1536, height: 1024 };
  if (format === 'square') return { width: 1024, height: 1024 };
  return { width: 1024, height: 1536 };
}

function formatOf(width, height) {
  if (Number(width) > Number(height)) return 'landscape';
  if (Number(width) < Number(height)) return 'portrait';
  return 'square';
}

function artistRowForWish(cfg, artists, wish) {
  const id = wish.artist || 'perchance2';
  const all = Array.isArray(cfg.imageResources) ? cfg.imageResources : [];
  const pick = artists.find((a) => a.id === id) || all.find((r) => r.id === id);
  if (pick && (pick.provider !== 'openai' || S.keys.some((k) => k.id === pick.keyId))) return pick;
  return artists[0] || null;
}

async function buildWishFrames(cfg, chat, answer, history, userText, signal, onEvent, trace) {
  const out = [];
  const wishes = (cfg.wishes || []).filter((w) => w.enabled);
  if (!wishes.length) return out;
  const heroNames = new Set();
  for (const w of wishes) {
    if ((w.id === 'hero1' || w.id === 'hero2') && w.name.trim()) heroNames.add(w.name.trim().toLowerCase());
  }
  const npcWishes = wishes.filter((w) => w.id === 'npc1' || w.id === 'npc2');
  const npcNeedNames = npcWishes.filter((w) => !w.skipPrompt);
  let ranked = [];
  if (npcNeedNames.length) {
    onEvent?.({ type: 'status', text: 'Визуализатор: определяю НПС в сцене…' });
    try {
      ranked = await analyzeNpcs(
        cfg,
        chat,
        answer,
        history,
        userText,
        mergeSources(npcWishes.map((w) => w.sources)),
        heroNames,
        signal,
        onEvent
      );
      trace.push({
        id: uid('viz_'),
        code: 'виз',
        name: 'Визуализатор: НПС в сцене',
        type: 'visualizer',
        status: 'ok',
        content: JSON.stringify(
          ranked.map((n) => ({
            name: n.name,
            hasCard: n.hasCard,
            speaking: n.speaking,
            present: n.present,
            mentionIndex: n.mentionIndex,
            score: n.score,
          })),
          null,
          2
        ),
      });
    } catch (e) {
      if (e?.name === 'AbortError' || signal?.aborted) throw e;
      trace.push({
        id: uid('viz_'),
        code: 'виз',
        name: 'Визуализатор: НПС в сцене',
        type: 'visualizer',
        status: 'error',
        error: e.message || 'Не удалось определить НПС в сцене.',
      });
    }
  }
  const queue = [...ranked];
  for (const wish of wishes) {
    if (signal?.aborted) throw abortError();
    if (wish.id === 'location') {
      out.push({ kind: 'wish', wish, npc: null });
    } else if (wish.id === 'hero1' || wish.id === 'hero2') {
      if (!wish.name.trim()) {
        trace.push({
          id: uid('viz_'),
          code: 'виз',
          name: `Визуализатор: «${WISH_LABELS[wish.id]}»`,
          type: 'visualizer',
          status: 'skip',
          reason: 'Не указано имя персонажа — галочка пропущена.',
        });
        continue;
      }
      out.push({ kind: 'wish', wish, npc: null });
    } else if (wish.id === 'npc1' || wish.id === 'npc2') {
      if (wish.skipPrompt) {
        out.push({ kind: 'wish', wish, npc: null });
        continue;
      }
      const npc = queue.shift();
      if (!npc) {
        trace.push({
          id: uid('viz_'),
          code: 'виз',
          name: `Визуализатор: «${WISH_LABELS[wish.id]}»`,
          type: 'visualizer',
          status: 'skip',
          reason: 'В сцене нет подходящего НПС или кандидаты закончились — галочка пропущена.',
        });
        continue;
      }
      out.push({ kind: 'wish', wish, npc });
    }
  }
  return out;
}

// Возвращает { images, trace }. Ошибка визуализатора не должна отменять
// текстовый ответ цепочки, поэтому большинство ошибок пишется в trace,
// а текст всё равно уходит игроку. Остановка пользователем пробрасывается.
export async function runVisualizer({ chain, chat, answer, trace = [], history = [], userText = '', signal, onEvent }) {
  const cfg = normalizeVisualizer(chain?.visualizer);
  if (!cfg.enabled || !String(answer || '').trim()) return { images: [], trace: [] };
  const images = [];
  const vizTrace = [];
  const artists = imageResources(cfg).filter(
    (r) => r.provider !== 'openai' || S.keys.some((k) => k.id === r.keyId)
  );
  if (!artists.length) {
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
  const t0 = performance.now();

  // 1. Обычный режим: план сцен (1–4). В ручном режиме (manualFrames) пропускается.
  let scenes = [];
  if (!cfg.manualFrames) {
    const context = buildContext(cfg.sources, chat, history, userText);
    onEvent?.({ type: 'status', text: 'Визуализатор: продумываю сцены…' });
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
    }
    if (planText) {
      scenes = parsePlan(planText) || [];
      if (!scenes.length) {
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
    }
  }

  // 2. Желаемые визуализации (галочки) — в обычном режиме ДОБАВЛЯЮТСЯ к сценам
  //    определителя, в ручном — заменяют его.
  const wishFrames = await buildWishFrames(cfg, chat, answer, history, userText, signal, onEvent, vizTrace);
  const frames = [...scenes.map((scene) => ({ kind: 'plan', scene })), ...wishFrames];
  if (!frames.length) {
    if (cfg.manualFrames) {
      vizTrace.push({
        id: uid('viz_'),
        code: 'виз',
        name: 'Визуализатор: желаемые визуализации',
        type: 'visualizer',
        status: 'skip',
        reason: 'Ручной режим: не отмечено ни одной желаемой визуализации — кадров нет.',
      });
    }
    return { images, trace: vizTrace };
  }

  // 3. Рисование кадров. Для обычных кадров — прежний цикл художников;
  //    для желаемой визуализации первым идёт художник, выбранный в её галочке,
  //    затем остальные из общего списка. Две попытки, пауза 60 секунд.
  const RETRY_WAIT_MS = 60000;
  const PROMPT_TIMEOUT_MS = 60000;
  const ATTEMPTS_PER_ARTIST = 2;
  let artistIndex = 0;

  for (let i = 0; i < frames.length; i++) {
    if (signal?.aborted) throw abortError();
    const frame = frames[i];
    const scene = frame.scene;
    const wish = frame.wish;
    const n = i + 1;
    const started = performance.now();
    const wide = wish ? wish.format === 'landscape' : scene?.type === 'wide';
    const size = wish ? formatSize(wish.format) : { width: wide ? 1536 : 1024, height: wide ? 1024 : 1536 };
    const width = size.width;
    const height = size.height;
    const label = wish ? WISH_LABELS[wish.id] : null;
    const frameName = wish
      ? `желаемая визуализация «${label}»`
      : `кадр ${n} (${wide ? 'общий план' : 'вертикальный'})`;

    // Заглушка: промт не составляем и не рисуем; в чате остаётся кадр с
    // кнопкой «Регенерировать» и настройками этой галочки.
    if (wish && wish.skipPrompt) {
      const res = artistRowForWish(cfg, artists, wish);
      const imageId = uid('img_');
      const meta = {
        provider: res?.provider || 'perchance2',
        keyId: res?.keyId || null,
        artistId: res?.id || wish.artist || 'perchance2',
        artistLabel: res ? artistLabel(res) : 'Perchance 2',
        prompt: '',
        negativePrompt: wish.negativePrompt,
        style: wish.style,
        format: wish.format,
        width,
        height,
        model:
          res?.provider === 'perchance2'
            ? wish.model || 'sir-image-fast'
            : wish.model && wish.model !== 'sir-image-fast'
              ? wish.model
              : res?.model || '',
        seed: null,
        guidanceScale: wish.guidanceScale,
        upscale: wish.upscale,
        upscaleModel: wish.upscaleModel,
        wishId: wish.id,
        wishLabel: label,
        source: 'wish',
      };
      await dbPut('images', {
        id: imageId,
        placeholder: true,
        source: 'visualizer',
        sceneType: wide ? 'wide' : 'portrait',
        createdAt: Date.now(),
        prompt: '',
        meta,
      });
      images.push(imageId);
      vizTrace.push({
        id: uid('viz_'),
        code: 'виз',
        name: `Визуализатор: ${frameName} — заглушка`,
        type: 'visualizer',
        status: 'ok',
        content: 'Промт не составлялся: кадр-заглушка. Вставь промт и нажми «Регенерировать».',
        imageId,
        ms: Math.round(performance.now() - started),
      });
      continue;
    }

    // Промт кадра.
    let prompt = '';
    if (wish) {
      onEvent?.({ type: 'status', text: `Визуализатор: «${label}» — составляю промт…` });
      const ctrl = new AbortController();
      const onExternalAbort = () => ctrl.abort();
      if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), PROMPT_TIMEOUT_MS);
      try {
        prompt = await composeWishPrompt(cfg, chat, wish, frame.npc, answer, history, userText, ctrl.signal, onEvent);
      } catch (e) {
        if (signal?.aborted) throw abortError();
        prompt = '';
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
      if (!prompt) {
        prompt = [wish.prompt, wishRule(wish, frame.npc)].filter(Boolean).join('. ') || String(answer).slice(0, 800);
      }
      vizTrace.push({
        id: uid('viz_'),
        code: 'виз',
        name: `Визуализатор: промт — ${label}`,
        type: 'visualizer',
        status: 'ok',
        content: prompt,
        ms: Math.round(performance.now() - started),
      });
    } else {
      onEvent?.({ type: 'status', text: `Визуализатор: кадр ${n} из ${frames.length} — составляю промт…` });
      const context = buildContext(cfg.sources, chat, history, userText);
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
                  context ? `### Материалы для точности образов\n${context}` : '',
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
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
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
    }

    // Художник и рисование.
    const first = wish ? artistRowForWish(cfg, artists, wish) : null;
    const list = wish
      ? [first, ...artists.filter((a) => a.id !== first?.id)].filter(Boolean)
      : artists;
    const startIndex = wish ? 0 : artistIndex;
    let gotFrame = false;
    for (let ai = startIndex; ai < list.length && !gotFrame; ai++) {
      const res = list[ai];
      for (let attempt = 1; attempt <= ATTEMPTS_PER_ARTIST && !gotFrame; attempt++) {
        if (signal?.aborted) throw abortError();
        onEvent?.({
          type: 'status',
          text: `Визуализатор: ${wish ? `«${label}»` : `кадр ${n} из ${frames.length}`} — ${artistLabel(res)}, попытка ${attempt} из ${ATTEMPTS_PER_ARTIST}…`,
        });
        const attemptStarted = performance.now();
        try {
          const seed = wish
            ? wish.seed === ''
              ? 1 + Math.floor(Math.random() * 2147483646)
              : Number(wish.seed)
            : 1 + Math.floor(Math.random() * 2147483646);
          const override = wish
            ? {
                model:
                  res.provider === 'perchance2'
                    ? wish.model || 'sir-image-fast'
                    : wish.model && wish.model !== 'sir-image-fast'
                      ? wish.model
                      : res.model || '',
                negativePrompt: wish.negativePrompt,
                style: wish.style,
                guidanceScale: wish.guidanceScale,
                upscale: wish.upscale,
                upscaleModel: wish.upscaleModel,
              }
            : null;
          const blob = await requestFromArtist(cfg, res, prompt, width, height, seed, signal, onEvent, override);
          const imageId = uid('img_');
          const meta = {
            provider: res.provider,
            keyId: res.keyId || null,
            artistId: res.id,
            artistLabel: artistLabel(res),
            prompt,
            negativePrompt: wish ? wish.negativePrompt : cfg.perchanceNegativePrompt ?? DEFAULT_NEGATIVE,
            style: wish ? wish.style : cfg.perchance2Style || '',
            format: wish ? wish.format : formatOf(width, height),
            width,
            height,
            model: wish
              ? res.provider === 'perchance2'
                ? wish.model || 'sir-image-fast'
                : wish.model && wish.model !== 'sir-image-fast'
                  ? wish.model
                  : res.model || ''
              : res.model || '',
            seed,
            guidanceScale: wish ? wish.guidanceScale : cfg.perchance2GuidanceScale,
            upscale: wish ? wish.upscale : cfg.perchance2Upscale,
            upscaleModel: wish ? wish.upscaleModel : cfg.perchance2UpscaleModel,
            wishId: wish?.id || null,
            wishLabel: label,
            source: wish ? 'wish' : 'plan',
          };
          await dbPut('images', {
            id: imageId,
            blob,
            mime: blob.type || 'image/png',
            createdAt: Date.now(),
            prompt,
            source: 'visualizer',
            sceneType: wide ? 'wide' : 'portrait',
            meta,
          });
          images.push(imageId);
          vizTrace.push({
            id: uid('viz_'),
            code: 'виз',
            name: `Визуализатор: ${frameName}`,
            type: 'visualizer',
            status: 'ok',
            content: prompt,
            imageId,
            ms: Math.round(performance.now() - started),
          });
          if (!wish) artistIndex = ai;
          gotFrame = true;
        } catch (e) {
          if (signal?.aborted || e?.name === 'AbortError') throw abortError();
          const reason = e?.message || 'Не удалось получить картинку.';
          vizTrace.push({
            id: uid('viz_'),
            code: 'виз',
            name: `Визуализатор: ${frameName} — отказ, ${artistLabel(res)} попытка ${attempt} из ${ATTEMPTS_PER_ARTIST}`,
            type: 'visualizer',
            status: 'error',
            ms: Math.round(performance.now() - attemptStarted),
            error: reason,
          });
          if (attempt < ATTEMPTS_PER_ARTIST) {
            onEvent?.({
              type: 'status',
              text: `Визуализатор: ${artistLabel(res)} не ответил — повторю через 60 секунд…`,
            });
            await waitWithAbort(RETRY_WAIT_MS, signal);
          } else if (ai + 1 < list.length) {
            onEvent?.({
              type: 'status',
              text: `Визуализатор: ${artistLabel(res)} не ответил дважды — перехожу к ${artistLabel(list[ai + 1])}…`,
            });
          }
        }
      }
    }

    if (!gotFrame) {
      vizTrace.push({
        id: uid('viz_'),
        code: 'виз',
        name: `Визуализатор: ${frameName}`,
        type: 'visualizer',
        status: 'error',
        ms: Math.round(performance.now() - started),
        error:
          'Весь список художников не ответил по два раза — прекращаю рисовать. Отправляю ответ с уже готовыми кадрами или только текст.',
      });
      break;
    }
  }

  return { images, trace: vizTrace };
}
