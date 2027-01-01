// Общение с сервисами ИИ. Ключи никуда не уходят, кроме самого сервиса.
import { generatePerchance1, generatePerchance2, DEFAULT_NEGATIVE } from './perchance.js';
import { isRelayActive, generateViaRelay } from './relay.js';

export const PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    base: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    hint: 'Ключ — на platform.deepseek.com',
  },
  tokenharbor: {
    label: 'Token Harbor (tokenharbor.ai)',
    base: 'https://tokenharbor.ai/v1',
    models: [],
    example: 'qwen4-max',
    hint: 'Ключ — на tokenharbor.ai (начинается с thk_live_). Один ключ — много моделей: нажмите «Список».',
  },
  opencode: {
    label: 'OpenCode (Zen / Go)',
    base: 'https://opencode.ai/zen/v1',
    models: [],
    hint: 'Нужен посредник: см. «Прокси» в настройках ключа',
  },
  openai: {
    label: 'OpenAI',
    base: 'https://api.openai.com/v1',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'o4-mini'],
    hint: 'Ключ — на platform.openai.com',
  },
  openrouter: {
    label: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    models: ['deepseek/deepseek-chat', 'openai/gpt-4.1-mini', 'anthropic/claude-sonnet-4'],
    hint: 'Один ключ — много моделей',
  },
  zai: {
    label: 'Z.ai (GLM)',
    base: 'https://api.z.ai/api/paas/v4',
    models: ['glm-4.6', 'glm-4.5-air'],
    hint: 'Нужен посредник: см. «Прокси»',
  },
  zhipu: {
    label: 'Zhipu (bigmodel.cn)',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.6', 'glm-4.5-air'],
    hint: 'Нужен посредник: см. «Прокси»',
  },
  custom: {
    label: 'Свой OpenAI-совместимый API',
    base: '',
    models: [],
    hint: 'Адрес вида https://…/v1',
  },
};

export const IMAGE_PRESETS = {
  perchance1: { label: 'Perchance 1 (perchance-ai-api, браузер)', kind: 'perchance1' },
  perchance2: { label: 'Perchance 2 (api-gen, браузер)', kind: 'perchance2' },
  pollinations: { label: 'Pollinations (бесплатно, без ключа)', kind: 'pollinations' },
  aihorde: { label: 'AI Horde (бесплатно, без ключа, очередь)', kind: 'aihorde' },
  openai: { label: 'OpenAI / совместимый (ключ)', kind: 'openai' },
};

export class ApiError extends Error {
  constructor(message, status, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function keyLabel(k) {
  if (!k) return 'ключ не выбран';
  return k.name || PRESETS[k.provider]?.label || 'ключ';
}

const EFFORT_LABELS = {
  none: 'без размышлений',
  minimal: 'минимум',
  low: 'низкое',
  medium: 'среднее',
  high: 'высокое',
  xhigh: 'максимум',
  max: 'максимум',
  ultra: 'максимум',
};

export function effortLabel(value) {
  return EFFORT_LABELS[value] || value;
}

const OPENAI_REASONING = /^(?:o1|o3|o4|gpt-5)/i;

function fallbackReasoning(key, model) {
  const provider = key?.provider || '';
  const base = String(key?.baseUrl || '').toLowerCase();
  const id = String(model || '').trim().toLowerCase();
  if ((provider === 'deepseek' || base.includes('api.deepseek.com')) && id.startsWith('deepseek')) {
    return { known: true, efforts: ['low', 'high', 'max'], canDisable: true, defaultEffort: 'high' };
  }
  if ((provider === 'openai' || base.includes('api.openai.com')) && OPENAI_REASONING.test(id)) {
    return { known: true, efforts: ['low', 'medium', 'high'], canDisable: false, defaultEffort: null };
  }
  return null;
}

// Что можно выбрать для модели. Token Harbor кладёт эти данные в /models;
// для известных сервисов есть запасной набор из их документации.
export function reasoningSupport(key, model, catalog = []) {
  const id = String(model || '').trim();
  const item = (catalog || []).find((m) => m?.id === id);
  if (item && Object.prototype.hasOwnProperty.call(item, 'reasoning')) {
    const r = item.reasoning;
    if (!r || typeof r !== 'object') {
      return { known: false, efforts: [], canDisable: false, defaultEffort: null };
    }
    return {
      known: true,
      efforts: Array.isArray(r.efforts) ? r.efforts.filter((x) => typeof x === 'string' && x) : [],
      canDisable: r.can_disable === true,
      defaultEffort: typeof r.default_effort === 'string' ? r.default_effort : null,
    };
  }
  return fallbackReasoning(key, model) || { known: false, efforts: [], canDisable: false, defaultEffort: null };
}

function chatBody(model, messages, stream, reasoningEffort, seed) {
  const body = { model, messages, stream };
  const effort = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  if (effort && effort !== 'auto') body.reasoning_effort = effort;
  const s = seed === null || seed === undefined || seed === '' ? NaN : Number(seed);
  if (Number.isFinite(s)) body.seed = Math.abs(Math.trunc(s)) % 2147483647;
  return body;
}

function joinURL(base, path) {
  const b = String(base || '').replace(/\/+$/, '');
  if (b.endsWith(path)) return b;
  return b + path;
}

function withProxy(key, url) {
  if (!key.proxy) return url;
  const p = key.proxy.replace(/\/+$/, '');
  return `${p}?url=${encodeURIComponent(url)}`;
}

function authHeaders(key) {
  const h = { 'Content-Type': 'application/json' };
  if (key.apiKey) h.Authorization = 'Bearer ' + key.apiKey;
  if (key.provider === 'openrouter') {
    h['HTTP-Referer'] = location.origin;
    h['X-Title'] = 'SamsaraRPG';
  }
  return h;
}

async function readError(res) {
  let text = '';
  try {
    text = await res.text();
    const j = JSON.parse(text);
    const msg =
      j?.error?.message || j?.message || j?.error?.code || (typeof j?.error === 'string' ? j.error : '');
    if (msg) text = msg;
  } catch {}
  return text.slice(0, 400);
}

function humanError(e, key) {
  if (e?.name === 'AbortError') return 'Остановлено.';
  const st = e?.status;
  if (st === 401 || st === 403)
    return `Сервис не принял ключ («${key?.name || 'ключ'}»). Проверьте ключ в настройках.`;
  if (st === 404) return `Сервис не нашёл адрес или модель. Проверьте адрес API и название модели.`;
  if (st === 402) return 'На счету сервиса закончились средства.';
  if (st === 429) return 'Слишком много запросов или закончилась квота. Подождите немного.';
  if (st >= 500) return 'Сервис временно недоступен. Попробуйте ещё раз.';
  if (e?.message?.includes('Failed to fetch') || e?.name === 'TypeError')
    return 'Не удалось связаться с сервисом. Проверьте интернет или включите посредника (прокси) для этого ключа.';
  return e?.message || 'Неизвестная ошибка';
}

function extractDelta(j) {
  const ch = j?.choices?.[0] || {};
  const d = ch.delta || ch.message || {};
  return {
    content: d.content ?? ch.text ?? '',
    reasoning: d.reasoning_content ?? d.reasoning ?? '',
    finish: ch.finish_reason || null,
  };
}

async function streamRequest({ key, messages, signal, onDelta, reasoningEffort, seed }) {
  const url = withProxy(key, joinURL(key.baseUrl, '/chat/completions'));
  let body = chatBody(key.model, messages, true, reasoningEffort, seed);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(humanError(e, key));
  }
  // Не все OpenAI-совместимые сервисы принимают поле seed. Если сервис
  // отклонил запрос из-за него, повторяем без seed; метка попытки в тексте
  // запроса при этом остаётся и делает запрос новым.
  if (!res.ok && body.seed !== undefined && [400, 422].includes(res.status)) {
    await readError(res).catch(() => '');
    body = chatBody(key.model, messages, true, reasoningEffort);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(key),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new ApiError(humanError(e, key));
    }
  }
  if (!res.ok) {
    const detail = await readError(res);
    throw new ApiError(humanError({ status: res.status, message: detail }, key), res.status, detail);
  }

  const ct = res.headers.get('content-type') || '';
  let content = '';
  let reasoning = '';

  if (!res.body || ct.includes('application/json')) {
    const j = await res.json().catch(() => null);
    if (j?.error) throw new ApiError(j.error.message || 'Ошибка сервиса', res.status, j.error.message);
    const d = extractDelta(j);
    content = d.content || '';
    reasoning = d.reasoning || '';
    onDelta?.({ content, reasoning });
    return { content, reasoning };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let doneFlag = false;
  while (!doneFlag) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      let line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        doneFlag = true;
        break;
      }
      try {
        const j = JSON.parse(data);
        if (j?.error) throw new ApiError(j.error.message || 'Ошибка сервиса', null, j.error.message);
        const d = extractDelta(j);
        if (d.content) {
          content += d.content;
          onDelta?.({ content: d.content, reasoning: '' });
        }
        if (d.reasoning) {
          reasoning += d.reasoning;
          onDelta?.({ content: '', reasoning: d.reasoning });
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
      }
    }
  }
  return { content, reasoning };
}

export async function streamChat(opts) {
  return streamRequest(opts);
}

export async function chatOnce({ key, messages, signal, reasoningEffort, seed }) {
  let content = '';
  let reasoning = '';
  const url = withProxy(key, joinURL(key.baseUrl, '/chat/completions'));
  let body = chatBody(key.model, messages, false, reasoningEffort, seed);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(humanError(e, key));
  }
  if (!res.ok && body.seed !== undefined && [400, 422].includes(res.status)) {
    await readError(res).catch(() => '');
    body = chatBody(key.model, messages, false, reasoningEffort);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: authHeaders(key),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new ApiError(humanError(e, key));
    }
  }
  if (!res.ok) {
    const detail = await readError(res);
    throw new ApiError(humanError({ status: res.status, message: detail }, key), res.status, detail);
  }
  const j = await res.json().catch(() => null);
  if (j?.error) throw new ApiError(j.error.message || 'Ошибка сервиса', res.status);
  const d = extractDelta(j);
  return { content: d.content || '', reasoning: d.reasoning || '' };
}

export async function listModelCatalog(key) {
  const url = withProxy(key, joinURL(key.baseUrl, '/models'));
  const res = await fetch(url, { headers: authHeaders(key) });
  if (!res.ok) throw new ApiError(humanError({ status: res.status }, key), res.status);
  const j = await res.json();
  const arr = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  return arr
    .map((m) => (typeof m === 'string' ? { id: m } : { ...m, id: m?.id || m?.name }))
    .filter((m) => m.id);
}

export async function listModels(key) {
  const items = await listModelCatalog(key);
  return items.map((m) => m.id).sort();
}

export async function testKey(key) {
  try {
    const models = await listModels(key);
    if (models.length) return { ok: true, msg: `Связь есть. Моделей доступно: ${models.length}`, models };
  } catch (e) {
    if (e.status && e.status !== 404) throw e;
  }
  const r = await chatOnce({ key, messages: [{ role: 'user', content: 'Скажи одно слово: привет' }] });
  if (!r.content) throw new ApiError('Сервис ответил пустым сообщением.');
  return { ok: true, msg: 'Связь есть, модель ответила.', models: [] };
}

// ---------- Картинки ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitAbortable(ms, signal) {
  if (!signal) return sleep(ms);
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function imageFromAIHorde({ prompt, width, height, model, signal }) {
  const headers = { 'Content-Type': 'application/json', apikey: '0000000000' };
  const submit = await fetch('https://aihorde.net/api/v2/generate/async', {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      prompt,
      params: {
        width: Math.max(64, Math.min(3072, Math.round(width / 64) * 64)),
        height: Math.max(64, Math.min(3072, Math.round(height / 64) * 64)),
        steps: 20,
        cfg_scale: 7,
        sampler_name: 'k_euler',
        n: 1,
      },
      models: model ? [model] : [],
      r2: true,
      nsfw: false,
      censor_nsfw: true,
    }),
  });
  if (!submit.ok) {
    const detail = await readError(submit);
    throw new ApiError('AI Horde не принял запрос (' + submit.status + '): ' + detail, submit.status, detail);
  }
  const job = await submit.json();
  if (!job?.id) throw new ApiError('AI Horde не вернул номер задания.');
  for (let i = 0; i < 200; i++) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const chk = await fetch(`https://aihorde.net/api/v2/generate/check/${job.id}`, { signal });
    const state = await chk.json().catch(() => null);
    if (!chk.ok) throw new ApiError('AI Horde: ошибка проверки задания', chk.status);
    if (state?.faulted) throw new ApiError('AI Horde не смог сгенерировать картинку.');
    if (state?.done) {
      const st = await fetch(`https://aihorde.net/api/v2/generate/status/${job.id}`, { signal });
      if (!st.ok) throw new ApiError('AI Horde: не удалось получить результат', st.status);
      const data = await st.json();
      const gen = data?.generations?.[0];
      if (!gen?.img) throw new ApiError('AI Horde вернул пустую картинку.');
      const imgRes = await fetch(gen.img.startsWith('http') ? gen.img : `https://aihorde.net${gen.img}`, { signal });
      if (!imgRes.ok) throw new ApiError('AI Horde: картинка не скачалась.', imgRes.status);
      return await imgRes.blob();
    }
    await waitAbortable(2500, signal);
  }
  throw new ApiError('AI Horde слишком долго не отвечает.');
}

export async function generateImage({
  provider,
  key,
  prompt,
  size = 1024,
  width,
  height,
  seed,
  model,
  signal,
  negativePrompt,
  style,
  guidanceScale,
  upscale,
  upscaleModel,
  numImages,
  returnAll,
  onEvent,
}) {
  const w = Math.max(64, Number(width) || Number(size) || 1024);
  const h = Math.max(64, Number(height) || Number(size) || 1024);
  if (provider === 'perchance1' || provider === 'perchance2') {
    const args = {
      prompt,
      negativePrompt: negativePrompt ?? DEFAULT_NEGATIVE,
      width: w,
      height: h,
      seed,
      model: model || '',
      style: style || '',
      guidanceScale,
      upscale,
      upscaleModel,
      numImages,
      returnAll,
      signal,
      onEvent,
    };
    if (isRelayActive()) return generateViaRelay({ provider, ...args });
    if (provider === 'perchance1') return generatePerchance1(args);
    return generatePerchance2(args);
  }
  if (provider === 'pollinations') {
    const s = seed || Math.floor(Math.random() * 1e9);
    const p = new URLSearchParams({ width: String(w), height: String(h), nologo: 'true', seed: String(s) });
    if (model) p.set('model', model);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${p.toString()}`;
    const res = await fetch(url, { signal });
    if (!res.ok) {
      const detail = await readError(res);
      throw new ApiError('Не удалось сгенерировать картинку Pollinations (' + res.status + ')' + (detail ? ': ' + detail : ''), res.status, detail);
    }
    return await res.blob();
  }
  if (provider === 'aihorde') {
    return imageFromAIHorde({ prompt, width: w, height: h, model, signal });
  }
  // OpenAI-совместимый
  if (!key) throw new ApiError('Не выбран ключ для сервиса картинок.');
  const url = withProxy(key, joinURL(key.baseUrl, '/images/generations'));
  const imgModel =
    model ||
    (String(key?.model || '').match(/gpt-image|dall-e|image/i) ? key.model : 'gpt-image-1');
  const body = {
    model: imgModel,
    prompt,
    size: `${w}x${h}`,
    n: 1,
  };
  if (seed) body.seed = Number(seed) % 2147483647;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(key),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = await readError(res);
    throw new ApiError(humanError({ status: res.status, message: detail }, key), res.status, detail);
  }
  const j = await res.json();
  const item = j?.data?.[0];
  if (item?.b64_json) {
    const bin = atob(item.b64_json);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: 'image/png' });
  }
  if (item?.url) {
    const r = await fetch(item.url);
    if (!r.ok) throw new ApiError('Картинка создана, но не скачалась.');
    return await r.blob();
  }
  throw new ApiError('Сервис не вернул картинку.');
}
