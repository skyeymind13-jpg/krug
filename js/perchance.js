// Perchance 1 (perchance-ai-api) — браузерная обёртка вокруг официального
// text-to-image-plugin: страница генератора грузится в iframe и присылает
// результат через postMessage. Perchance 2 (api-gen) — страница с MQTT-мостом:
// её нужно открыть в ОТДЕЛЬНОЙ вкладке (Perchance запрещает встраивать свои
// служебные окна проверки на чужие сайты, CSP frame-ancestors). Приложение
// подключается к тому же публичному брокеру, отправляет JSON-запрос и получает
// URL готовой картинки; вкладка Perchance 2 при этом остаётся открытой.
import { uid } from './util.js';

export const PERCHANCE1_URL = 'https://a485ca10d45752b37a2b42b5434df493.perchance.org/perchance-ai-api';
export const PERCHANCE1_PAGE = 'https://perchance.org/perchance-ai-api';
export const PERCHANCE2_URL = 'https://01e9c68588f4cf75fe100b22047b68d6.perchance.org/perchance-image-api';
export const PERCHANCE2_PAGE = 'https://perchance.org/perchance-image-api';
// Негатив по умолчанию — без NSFW/nudity: они избыточно режут взрослые кадры.
export const DEFAULT_NEGATIVE = 'blurry, low quality, text, watermark';

// Значения из формы api-gen (список стилей — из выпадающего списка страницы).
export const PERCHANCE2_STYLES = [
  'Painted Anime',
  'Casual Photo',
  'Cinematic',
  'Digital Painting',
  'Concept Art',
  '𝗡𝗼 𝘀𝘁𝘆𝗹𝗲',
  '3D Disney Character',
  '2D Disney Character',
  'Disney Sketch',
  'Concept Sketch',
  'Painterly',
  'Oil Painting',
  'Oil Painting - Realism',
  'Oil Painting - Old',
  'Oil Painting - 70s Pulp',
  'Professional Photo',
  'Anime',
  'Drawn Anime',
  'Anime Screencap',
  'Cute Anime',
  'Soft Anime',
  'Fantasy Painting',
  'Fantasy Landscape',
  'Fantasy Portrait',
  'Studio Ghibli',
  '50s Enamel Sign',
  'Vintage Comic',
  'Franco-Belgian Comic',
  'Tintin Comic',
  'Medieval',
  'Pixel Art',
  'Furry - Oil',
  'Furry - Cinematic',
  'Furry - Painted',
  'Furry - Drawn',
  'Cute Figurine',
  '3D Emoji',
  'Illustration',
  'Cute Illustration',
  'Flat Illustration',
  'Watercolor',
  '1990s Photo',
  '1980s Photo',
  '1970s Photo',
  '1960s Photo',
  '1950s Photo',
  '1940s Photo',
  '1930s Photo',
  '1920s Photo',
  'Vintage Pulp Art',
  '50s Infomercial Anime',
  '3D Pokemon',
  'Painted Pokemon',
  '2D Pokemon',
  'Vintage Anime',
  'Neon Vintage Anime',
  'Manga',
  'Fantasy World Map',
  'Fantasy City Map',
  'Old World Map',
  '3D Isometric Icon',
  'Flat Style Icon',
  'Flat Style Logo',
  'Game Art Icon',
  'Digital Painting Icon',
  'Concept Art Icon',
  'Cute 3D Icon',
  'Cute 3D Icon 𝗦𝗲𝘁',
  'Crayon Drawing',
  'Pencil',
  'Tattoo Design',
  'Waifu',
  'YuGiOh Art',
  'Traditional Japanese',
  'Nihonga Painting',
  'Claymation',
  'Cartoon',
  'Cursed Photo',
  'MTG Card',
];
export const PERCHANCE2_MODELS = ['sir-image-fast', 'sir-image-full'];
export const PERCHANCE2_UPSCALES = ['off', '2', '4'];
export const PERCHANCE2_UPSCALE_MODELS = ['art', 'anime-hq', 'video', 'photo', 'photo-hq'];
export const PERCHANCE2_UPSCALE_MODEL_LABELS = {
  art: 'art — fast',
  'anime-hq': 'anime — HQ',
  video: 'video — tiny',
  photo: 'photo — fast',
  'photo-hq': 'photo — HQ',
};

const P2_TOKEN = 'y2ohi9ws70y5il8w';
const P2_TOPIC_REQ = 'perchance/api/i4li6fels55eddocompw/req';
const P2_TOPIC_RES = 'perchance/api/i4li6fels55eddocompw/res';
const P2_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const P2_CLIENT = 'samsara-app';

// У Perchance 1 (perchance-ai-api) проверка «я человек» показывается внутри
// самой страницы. В скрытом iframe её не видно, поэтому на телефоне окно
// .pch-overlay показывается автоматически. У Perchance 2 окна внутри
// приложения больше нет: он открывается отдельной вкладкой (см. ниже).
function isMobilePerchance() {
  try {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    const narrow = window.innerWidth <= 1100;
    return !!(coarse && narrow);
  } catch {
    return false;
  }
}

const pchOverlays = new Map();
let p1ShowOnNext = false;
let p1ActiveFrame = null;
let p2WorkerTab = null;

function ensureOverlay(kind) {
  if (pchOverlays.has(kind)) return pchOverlays.get(kind);
  const el = document.createElement('div');
  el.className = 'pch-overlay pch-hidden';
  el.dataset.pchOverlay = kind;
  const title = kind === 'perchance1' ? 'Perchance 1' : 'Perchance 2';
  el.innerHTML = `<div class="pch-card">
      <div class="pch-head">
        <b>${title} — окно проверки</b>
        <button type="button" class="btn btn-sm" data-pch-min>Свернуть</button>
      </div>
      <div class="pch-hint">Если появится проверка «я человек» — нажмите её. Окно закроется само, когда придёт картинка.</div>
      <div class="pch-host" data-pch-host></div>
    </div>
    <button type="button" class="pch-reopen" data-pch-reopen>Показать окно Perchance 1</button>`;
  (document.body || document.documentElement).appendChild(el);
  const state = {
    el,
    host: el.querySelector('[data-pch-host]'),
    kind,
    visible: false,
    minimized: false,
  };
  el.querySelector('[data-pch-min]').addEventListener('click', () => {
    state.minimized = true;
    state.visible = true;
    el.classList.remove('pch-hidden', 'pch-show');
    el.classList.add('pch-min');
  });
  el.querySelector('[data-pch-reopen]').addEventListener('click', () => {
    state.minimized = false;
    state.visible = true;
    el.classList.remove('pch-hidden', 'pch-min');
    el.classList.add('pch-show');
  });
  pchOverlays.set(kind, state);
  return state;
}

function showOverlay(state) {
  state.visible = true;
  state.minimized = false;
  state.el.classList.remove('pch-hidden', 'pch-min');
  state.el.classList.add('pch-show');
}

function hideOverlay(state) {
  state.visible = false;
  state.minimized = false;
  state.el.classList.remove('pch-show', 'pch-min');
  state.el.classList.add('pch-hidden');
}

function makeFrame(src) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'width:100%;height:100%;border:0;background:#fff;';
  frame.src = src;
  return frame;
}

// Perchance 2 открывается в отдельной вкладке: её страница сама держит
// MQTT-мост, а приложение общается с ней через брокер. Имя вкладки постоянное,
// поэтому повторное нажатие кнопки переиспользует уже открытую вкладку.
export function openPerchance2Tab() {
  try {
    if (p2WorkerTab && !p2WorkerTab.closed) {
      p2WorkerTab.focus();
      return true;
    }
  } catch {}
  try {
    p2WorkerTab = window.open(PERCHANCE2_PAGE, 'samsara_perchance2');
    return !!p2WorkerTab;
  } catch {
    return false;
  }
}

export function isPerchance2TabOpen() {
  try {
    return !!(p2WorkerTab && !p2WorkerTab.closed);
  } catch {
    return false;
  }
}

// Показать окно проверки Perchance 1 (у Perchance 2 окна внутри приложения
// больше нет — он работает в отдельной вкладке). Если сейчас нет активной
// страницы Perchance 1, возвращает false.
export function revealPerchanceWindow(provider) {
  if (provider && provider !== 'perchance1') return false;
  const state = pchOverlays.get('perchance1');
  if (!state || !p1ActiveFrame) return false;
  showOverlay(state);
  return true;
}

function abortError() {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function sleepAbortable(ms, signal) {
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

function withAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      }
    );
  });
}

// ---------- Perchance 1: iframe + postMessage ----------

export function perchance1Resolution(width, height) {
  if (Number(height) > Number(width)) return '512x768';
  if (Number(width) > Number(height)) return '768x512';
  return '768x768';
}

export function generatePerchance1({
  prompt,
  negativePrompt = DEFAULT_NEGATIVE,
  width = 1024,
  height = 1536,
  seed,
  guidanceScale = 7,
  timeoutMs,
  signal,
} = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  const show = isMobilePerchance() || p1ShowOnNext;
  const overlay = ensureOverlay('perchance1');
  if (show) showOverlay(overlay);
  const id = uid('p1_');
  const p = new URLSearchParams({
    prompt: String(prompt || ''),
    negativePrompt: String(negativePrompt ?? ''),
    resolution: perchance1Resolution(width, height),
    guidanceScale: String(guidanceScale),
    format: 'json',
    id,
  });
  if (Number.isFinite(Number(seed))) p.set('seed', String(Math.trunc(Number(seed))));

  return new Promise((resolve, reject) => {
    const frame = makeFrame(PERCHANCE1_URL + '?' + p.toString());
    p1ActiveFrame = frame;
    overlay.host.appendChild(frame);

    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      signal?.removeEventListener('abort', onAbort);
      if (p1ActiveFrame === frame) p1ActiveFrame = null;
      frame.remove();
      if (!overlay.host.children.length) hideOverlay(overlay);
      fn(val);
    };
    const effectiveTimeout = timeoutMs ?? (show ? 60000 : 30000);
    const timer = setTimeout(
      () => {
        p1ShowOnNext = true;
        finish(
          reject,
          new Error(
            'Perchance 1 не ответил за ' +
              Math.round(effectiveTimeout / 1000) +
              ' с (возможно, не прошла проверка страницы).'
          )
        );
      },
      effectiveTimeout
    );
    const onAbort = () => finish(reject, abortError());
    const onMsg = async (e) => {
      const d = e.data || {};
      if (d.api !== 'perchance-image-api' || !d.result || d.result.id !== id) return;
      if (!/^https:\/\/([a-z0-9]+\.)?perchance\.org$/.test(e.origin || '')) return;
      const r = d.result;
      if (!r.ok) return finish(reject, new Error('Perchance 1: ' + (r.error || 'ошибка генерации')));
      try {
        const res = await fetch(r.url, { signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        p1ShowOnNext = false;
        finish(resolve, await res.blob());
      } catch (err) {
        finish(
          reject,
          err?.name === 'AbortError'
            ? err
            : new Error('Perchance 1: не удалось скачать картинку (' + (err?.message || err) + ')')
        );
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('message', onMsg);
  });
}

// ---------- Perchance 2: MQTT-мост api-gen ----------

let p2Client = null;
let p2Connecting = null;
const p2Pending = new Map();

function p2OnMessage(msg) {
  if (!msg || typeof msg !== 'object' || !msg.id) return;
  const handler = p2Pending.get(msg.id);
  if (handler) handler(msg);
}

function p2Connect() {
  return new Promise((resolve, reject) => {
    const mq = window.mqtt;
    if (!mq || typeof mq.connect !== 'function') {
      return reject(new Error('Не загружена библиотека MQTT (vendor/mqtt.min.js).'));
    }
    let idx = 0;
    const tryNext = () => {
      if (idx >= P2_BROKERS.length) {
        return reject(new Error('Не удалось подключиться к MQTT-брокеру Perchance 2.'));
      }
      const url = P2_BROKERS[idx++];
      let settled = false;
      const c = mq.connect(url, {
        clientId: 'samsara_' + Math.random().toString(36).slice(2, 12),
        clean: true,
        connectTimeout: 7000,
        reconnectPeriod: 0,
        keepalive: 30,
        protocolVersion: 4,
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          c.end(true);
        } catch {}
        tryNext();
      }, 8000);
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          c.end(true);
        } catch {}
        tryNext();
      };
      c.on('error', fail);
      c.on('connect', () => {
        if (settled) return;
        c.subscribe(P2_TOPIC_RES, { qos: 0 }, (err) => {
          if (err) return fail();
          settled = true;
          clearTimeout(timer);
          p2Client = c;
          c.on('message', (topic, buf) => {
            try {
              p2OnMessage(JSON.parse(buf.toString()));
            } catch {}
          });
          c.on('close', () => {
            if (p2Client === c) p2Client = null;
          });
          c.on('error', () => {});
          resolve(c);
        });
      });
      c.on('close', fail);
    };
    tryNext();
  });
}

async function ensureP2Client(signal) {
  if (p2Client && p2Client.connected) return p2Client;
  if (!p2Connecting) {
    p2Connecting = p2Connect().finally(() => {
      p2Connecting = null;
    });
  }
  return await withAbort(p2Connecting, signal);
}

async function p2Ping(timeoutMs, signal) {
  const c = await ensureP2Client(signal);
  const id = uid('p2p_');
  return await new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p2Pending.delete(id);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    p2Pending.set(id, (msg) => {
      if (msg.type === 'pong') finish(true);
    });
    try {
      c.publish(
        P2_TOPIC_REQ,
        JSON.stringify({ id, token: P2_TOKEN, client: P2_CLIENT, name: 'SamsaraRPG', type: 'ping' }),
        { qos: 0 },
        (err) => {
          if (err) finish(false);
        }
      );
    } catch {
      finish(false);
    }
  });
}

async function waitPerchance2Bridge(timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw abortError();
    try {
      if (await p2Ping(Math.min(2500, Math.max(500, deadline - Date.now())), signal)) return true;
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
    }
    await sleepAbortable(Math.min(1000, Math.max(0, deadline - Date.now())), signal);
  }
  return false;
}

function p2Request(payload, timeoutMs, signal, onEvent) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const id = payload.id;
    let done = false;
    const chunks = [];
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p2Pending.delete(id);
      signal?.removeEventListener('abort', onAbort);
      fn(val);
    };
    const timer = setTimeout(
      () =>
        finish(
          reject,
          new Error('Perchance 2 не ответил за ' + Math.round(timeoutMs / 1000) + ' с.')
        ),
      timeoutMs
    );
    const onAbort = () => finish(reject, abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    p2Pending.set(id, (msg) => {
      if (msg.type === 'error') {
        return finish(
          reject,
          new Error('Perchance 2: ' + (msg.message || msg.hint || msg.error || 'ошибка генерации'))
        );
      }
      if (msg.type === 'ack') {
        onEvent?.({ type: 'status', text: 'Perchance 2: запрос принят, рисую…' });
        return;
      }
      if (msg.type === 'image' && msg.url) {
        chunks.push(msg);
        return;
      }
      if (msg.type === 'result') {
        if (Array.isArray(msg.images)) chunks.push(...msg.images);
        if (msg.complete === false) return;
        // Одинаковые URL могли прийти и в image, и в result — оставляем по одному.
        const seen = new Set();
        const imgs = chunks.filter((x) => x && x.url && !seen.has(x.url) && seen.add(x.url));
        if (imgs.length) finish(resolve, imgs);
        else finish(reject, new Error('Perchance 2 не вернул картинку.'));
      }
    });
    try {
      p2Client.publish(P2_TOPIC_REQ, JSON.stringify(payload), { qos: 0 }, (err) => {
        if (err) finish(reject, new Error('Perchance 2: ошибка отправки запроса.'));
      });
    } catch (e) {
      finish(reject, new Error('Perchance 2: ошибка отправки запроса.'));
    }
  });
}

export function perchance2Shape(width, height) {
  if (Number(height) > Number(width)) return 'Portrait';
  if (Number(width) > Number(height)) return 'Landscape';
  return 'Square';
}

function clampGuidance(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 7;
  return Math.max(1, Math.min(30, Math.round(n)));
}

function normalizeUpscale(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return v === '2' || v === '4' ? v : 'off';
}

export async function generatePerchance2({
  prompt,
  negativePrompt = DEFAULT_NEGATIVE,
  width = 1024,
  height = 1536,
  seed,
  guidanceScale = 7,
  model = '',
  style = '',
  upscale = 'off',
  upscaleModel = 'art',
  numImages = 1,
  returnAll = false,
  timeoutMs = 60000,
  bridgeTimeoutMs,
  signal,
  onEvent,
} = {}) {
  // Вкладку-воркер открываем сразу, пока браузер ещё считает это действием
  // пользователя (иначе всплывающее окно заблокируется). Если вкладка уже
  // открыта нами — используем её; если её открыли вручную, пинг ниже всё равно
  // найдёт мост.
  const openedNow = !isPerchance2TabOpen() && openPerchance2Tab();
  const knownTab = isPerchance2TabOpen();
  const bridgeWait = bridgeTimeoutMs ?? (openedNow || knownTab ? 60000 : 6000);
  const bridgeOk = await waitPerchance2Bridge(bridgeWait, signal);
  if (!bridgeOk) {
    throw new Error(
      'Perchance 2 не на связи. Открой Perchance 2 в отдельной вкладке (кнопка «Открыть Perchance 2» в настройках визуализатора или в «Тесте картинок») и оставь её открытой, затем попробуй снова.'
    );
  }
  const modelName = PERCHANCE2_MODELS.includes(String(model || '').trim())
    ? String(model).trim()
    : 'sir-image-fast';
  const up = normalizeUpscale(upscale);
  const count = Math.max(1, Math.min(24, Math.trunc(Number(numImages) || 1)));
  const id = uid('p2_');
  const payload = {
    id,
    token: P2_TOKEN,
    client: P2_CLIENT,
    name: 'SamsaraRPG',
    type: 'generate',
    prompt: String(prompt || ''),
    negativePrompt: String(negativePrompt ?? ''),
    shape: perchance2Shape(width, height),
    numImages: count,
    guidanceScale: clampGuidance(guidanceScale),
    model: modelName,
    verify: false,
    stream: false,
    progress: 'none',
    steps: false,
    distribute: false,
  };
  if (Number.isFinite(Number(seed))) payload.seed = Math.trunc(Number(seed));
  if (String(style || '').trim()) payload.style = String(style).trim();
  if (up === '2' || up === '4') {
    payload.upscale = Number(up);
    payload.upscaleModel = PERCHANCE2_UPSCALE_MODELS.includes(String(upscaleModel || '').trim())
      ? String(upscaleModel).trim()
      : 'art';
  }
  const effectiveTimeout = Math.max(
    Number(timeoutMs) || 60000,
    up === '4' ? 180000 : up === '2' ? 120000 : 0,
    modelName === 'sir-image-full' ? 180000 : 0,
    count > 1 ? 90000 + count * 15000 : 0
  );
  const imgs = await p2Request(payload, effectiveTimeout, signal, onEvent);
  const blobs = [];
  for (const img of imgs.slice(0, count)) {
    const res = await fetch(img.url, { signal });
    if (!res.ok) throw new Error('Perchance 2: не удалось скачать картинку (HTTP ' + res.status + ').');
    blobs.push(await res.blob());
  }
  if (!blobs.length) throw new Error('Perchance 2 не вернул картинку.');
  return returnAll ? blobs : blobs[0];
}

// Проверка связи с мостом Perchance 2 (для окна «Тест картинок»).
export async function checkPerchance2(timeoutMs = 15000) {
  return await waitPerchance2Bridge(timeoutMs);
}
