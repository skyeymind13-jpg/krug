// Perchance 1 (perchance-ai-api) — браузерная обёртка вокруг официального
// text-to-image-plugin: страница генератора грузится в скрытом iframe и
// присылает результат через postMessage. Perchance 2 (api-gen) — страница
// с MQTT-мостом: её скрытый iframe держит соединение с публичным брокером,
// а мы отправляем JSON-запрос и получаем URL готовой картинки.
import { uid } from './util.js';

export const PERCHANCE1_URL = 'https://a485ca10d45752b37a2b42b5434df493.perchance.org/perchance-ai-api';
export const PERCHANCE1_PAGE = 'https://perchance.org/perchance-ai-api';
export const PERCHANCE2_URL = 'https://01e9c68588f4cf75fe100b22047b68d6.perchance.org/perchance-image-api';
export const PERCHANCE2_PAGE = 'https://perchance.org/perchance-image-api';
// Негатив по умолчанию — без NSFW/nudity: они избыточно режут взрослые кадры.
export const DEFAULT_NEGATIVE = 'blurry, low quality, text, watermark';

const P2_TOKEN = 'y2ohi9ws70y5il8w';
const P2_TOPIC_REQ = 'perchance/api/i4li6fels55eddocompw/req';
const P2_TOPIC_RES = 'perchance/api/i4li6fels55eddocompw/res';
const P2_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const P2_CLIENT = 'krug-app';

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
  timeoutMs = 30000,
  signal,
} = {}) {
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
    if (signal?.aborted) return reject(abortError());
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText =
      'position:fixed;left:0;top:0;width:360px;height:260px;border:0;opacity:0;pointer-events:none;z-index:-1;';
    frame.src = PERCHANCE1_URL + '?' + p.toString();

    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      signal?.removeEventListener('abort', onAbort);
      frame.remove();
      fn(val);
    };
    const timer = setTimeout(
      () =>
        finish(
          reject,
          new Error(
            'Perchance 1 не ответил за ' + Math.round(timeoutMs / 1000) + ' с (возможно, не прошла проверка страницы).'
          )
        ),
      timeoutMs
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
    document.body.appendChild(frame);
  });
}

// ---------- Perchance 2: MQTT-мост api-gen ----------

let p2Frame = null;
let p2Client = null;
let p2Connecting = null;
const p2Pending = new Map();

function ensurePerchance2Frame() {
  if (p2Frame && document.body.contains(p2Frame)) return p2Frame;
  p2Frame = document.createElement('iframe');
  p2Frame.setAttribute('aria-hidden', 'true');
  p2Frame.tabIndex = -1;
  p2Frame.style.cssText =
    'position:fixed;left:0;top:0;width:360px;height:260px;border:0;opacity:0;pointer-events:none;z-index:-1;';
  p2Frame.src = PERCHANCE2_URL;
  document.body.appendChild(p2Frame);
  return p2Frame;
}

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
        clientId: 'krug_' + Math.random().toString(36).slice(2, 12),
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
        JSON.stringify({ id, token: P2_TOKEN, client: P2_CLIENT, name: 'Круг', type: 'ping' }),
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
  ensurePerchance2Frame();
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
        finish(resolve, msg);
        return;
      }
      if (msg.type === 'result') {
        if (Array.isArray(msg.images)) chunks.push(...msg.images);
        if (msg.complete === false) return;
        const img = chunks.find((x) => x && x.url);
        if (img) finish(resolve, img);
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

export async function generatePerchance2({
  prompt,
  negativePrompt = DEFAULT_NEGATIVE,
  width = 1024,
  height = 1536,
  seed,
  guidanceScale = 7,
  model = '',
  style = '',
  timeoutMs = 60000,
  bridgeTimeoutMs = 25000,
  signal,
  onEvent,
} = {}) {
  ensurePerchance2Frame();
  if (!(await waitPerchance2Bridge(bridgeTimeoutMs, signal))) {
    throw new Error(
      'Perchance 2 не на связи. Откройте ' + PERCHANCE2_PAGE + ' в отдельной вкладке и попробуйте снова.'
    );
  }
  const id = uid('p2_');
  const payload = {
    id,
    token: P2_TOKEN,
    client: P2_CLIENT,
    name: 'Круг',
    type: 'generate',
    prompt: String(prompt || ''),
    negativePrompt: String(negativePrompt ?? ''),
    shape: perchance2Shape(width, height),
    numImages: 1,
    guidanceScale: Number.isFinite(Number(guidanceScale)) ? Number(guidanceScale) : 7,
    model: String(model || '').trim() || 'sir-image-fast',
    verify: false,
    stream: false,
    progress: 'none',
    steps: false,
    distribute: false,
  };
  if (Number.isFinite(Number(seed))) payload.seed = Math.trunc(Number(seed));
  if (String(style || '').trim()) payload.style = String(style).trim();
  const img = await p2Request(payload, timeoutMs, signal, onEvent);
  const res = await fetch(img.url, { signal });
  if (!res.ok) throw new Error('Perchance 2: не удалось скачать картинку (HTTP ' + res.status + ').');
  return await res.blob();
}

// Проверка связи с мостом Perchance 2 (для окна «Тест картинок»).
export async function checkPerchance2(timeoutMs = 15000) {
  ensurePerchance2Frame();
  const ok = await waitPerchance2Bridge(timeoutMs);
  return ok;
}
