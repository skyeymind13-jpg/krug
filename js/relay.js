// ПК-посредник для Perchance 1/2. Телефон отправляет промт через публичный
// MQTT-сервер, компьютер в браузере рисует картинку (там проверка Perchance
// уже проходит) и присылает её обратно частями. Ничего устанавливать на ПК
// не нужно: достаточно открыть страницу «Посредник (ПК)» и оставить вкладку.
import { S } from './state.js';
import { uid } from './util.js';
import { generatePerchance1, generatePerchance2, DEFAULT_NEGATIVE } from './perchance.js';

const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const TOPIC_ROOT = 'samsara/relay';
const CHUNK_SIZE = 48 * 1024;
const RELAY_TIMEOUT_MS = 240000;
const PUBLISH_TIMEOUT_MS = 15000;
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function normalizeRelayCode(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 24);
}

export function newRelayCode() {
  const bytes = new Uint8Array(10);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

export function isRelayActive() {
  return !!(S.settings?.relayEnabled && normalizeRelayCode(S.settings?.relayCode));
}

function relayTopic(code, kind) {
  return `${TOPIC_ROOT}/${normalizeRelayCode(code)}/${kind}`;
}

function abortError() {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function base64ToBlob(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'image/png' });
}

async function blobToBase64(blob) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать картинку.'));
    reader.readAsDataURL(blob);
  });
  const text = String(dataUrl || '');
  const comma = text.indexOf(',');
  return comma >= 0 ? text.slice(comma + 1) : text;
}

// Один общий помощник подключения. Сначала перебирает брокеров, после
// успешного подключения разрешает mqtt.js самому переподключаться.
function connectAny({ clientId, onConnect, onMessage, onStatus }) {
  return new Promise((resolve, reject) => {
    const mqtt = window.mqtt;
    if (!mqtt || typeof mqtt.connect !== 'function') {
      return reject(new Error('Не загружена библиотека MQTT (vendor/mqtt.min.js).'));
    }
    let idx = 0;
    let lastErr = null;
    const tryNext = () => {
      if (idx >= BROKERS.length) {
        return reject(lastErr || new Error('Не удалось подключиться к серверу посредника.'));
      }
      const url = BROKERS[idx++];
      let settled = false;
      const client = mqtt.connect(url, {
        clientId: clientId + '_' + Math.random().toString(36).slice(2, 8),
        clean: true,
        connectTimeout: 8000,
        reconnectPeriod: 0,
        keepalive: 30,
        protocolVersion: 4,
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          client.end(true);
        } catch {}
        tryNext();
      }, 9000);
      const cleanup = () => {
        clearTimeout(timer);
        client.removeListener('error', onErr);
        client.removeListener('close', onClose);
      };
      const onErr = (err) => {
        lastErr = err;
        if (settled) return;
        settled = true;
        cleanup();
        try {
          client.end(true);
        } catch {}
        tryNext();
      };
      const onClose = () => {
        if (settled) return;
        settled = true;
        cleanup();
        tryNext();
      };
      client.once('error', onErr);
      client.once('close', onClose);
      client.once('connect', () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          client.options.reconnectPeriod = 3000;
        } catch {}
        client.on('error', () => {});
        client.on('close', () => onStatus?.('offline'));
        client.on('reconnect', () => onStatus?.('reconnecting'));
        client.on('connect', () => {
          onConnect?.(client);
          onStatus?.('online');
        });
        client.on('message', (topic, buf) => {
          try {
            onMessage?.(JSON.parse(buf.toString()), topic, client);
          } catch {}
        });
        onConnect?.(client);
        onStatus?.('online');
        resolve(client);
      });
    };
    tryNext();
  });
}

function publishAsync(client, topic, payload, qos = 1) {
  return new Promise((resolve, reject) => {
    if (!client?.connected) return reject(new Error('Нет связи с сервером посредника.'));
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('Сервер посредника не подтвердил отправку.'));
    }, PUBLISH_TIMEOUT_MS);
    try {
      client.publish(topic, JSON.stringify(payload), { qos }, (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

// ---------- телефон: отправка запроса и приём картинки ----------

let phoneConn = null;
let phoneCode = '';
let phoneConnecting = null;
const phonePending = new Map();

function phoneMessage(msg) {
  if (!msg || !msg.id) return;
  const handler = phonePending.get(msg.id);
  if (handler) handler(msg);
}

async function ensurePhoneConnection(code) {
  code = normalizeRelayCode(code);
  if (phoneConn && phoneCode === code && phoneConn.connected) return phoneConn;
  if (phoneConn && phoneCode === code && phoneConnecting) return phoneConnecting;
  if (phoneConn) {
    try {
      phoneConn.end(true);
    } catch {}
    phoneConn = null;
  }
  phoneCode = code;
  phoneConnecting = connectAny({
    clientId: 'samsara_relay_phone',
    onConnect: (client) => {
      client.subscribe(relayTopic(code, 'res'), { qos: 1 }, (err) => {
        if (err) console.warn('relay subscribe', err.message);
      });
    },
    onMessage: phoneMessage,
    onStatus: () => {},
  })
    .then((client) => {
      phoneConn = client;
      return client;
    })
    .catch((e) => {
      phoneConn = null;
      throw e;
    })
    .finally(() => {
      phoneConnecting = null;
    });
  return phoneConnecting;
}

export async function generateViaRelay({
  provider,
  prompt,
  negativePrompt = DEFAULT_NEGATIVE,
  width,
  height,
  seed,
  model,
  style,
  guidanceScale,
  upscale,
  upscaleModel,
  signal,
  onEvent,
} = {}) {
  if (!S.settings?.relayEnabled) throw new Error('ПК-посредник не включён.');
  const code = normalizeRelayCode(S.settings?.relayCode);
  if (!code) throw new Error('Не указан код посредника (ПК).');
  if (provider !== 'perchance1' && provider !== 'perchance2') {
    throw new Error('ПК-посредник работает только для Perchance 1 и 2.');
  }
  const client = await ensurePhoneConnection(code);
  const id = uid('rl_');
  return await new Promise((resolve, reject) => {
    let done = false;
    let chunks = [];
    let total = 0;
    let mime = 'image/png';
    let timer = null;
    const cleanup = () => {
      clearTimeout(timer);
      phonePending.delete(id);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      cleanup();
      fn(val);
    };
    const onAbort = () => {
      try {
        client.publish(relayTopic(code, 'req'), JSON.stringify({ id, type: 'cancel' }), { qos: 0 });
      } catch {}
      finish(reject, abortError());
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () =>
        finish(
          reject,
          new Error('ПК-посредник не ответил за ' + Math.round(RELAY_TIMEOUT_MS / 1000) + ' с.')
        ),
      RELAY_TIMEOUT_MS
    );
    phonePending.set(id, (msg) => {
      if (msg.type === 'status') {
        onEvent?.({ type: 'status', text: 'Посредник (ПК): ' + (msg.text || 'работает…') });
        return;
      }
      if (msg.type === 'image-start') {
        total = Number(msg.total) || 0;
        mime = msg.mime || 'image/png';
        chunks = new Array(total);
        onEvent?.({ type: 'status', text: 'Посредник (ПК): картинка готова, передаю на телефон…' });
        return;
      }
      if (msg.type === 'image-chunk') {
        const seq = Number(msg.seq);
        if (Number.isInteger(seq) && seq >= 0 && seq < total) chunks[seq] = msg.data;
        return;
      }
      if (msg.type === 'image-end') {
        if (!total || chunks.filter(Boolean).length < total) {
          return finish(reject, new Error('ПК-посредник передал картинку не полностью.'));
        }
        try {
          finish(resolve, base64ToBlob(chunks.join(''), mime));
        } catch {
          finish(reject, new Error('ПК-посредник: не удалось собрать картинку.'));
        }
        return;
      }
      if (msg.type === 'error') {
        finish(reject, new Error('ПК-посредник: ' + (msg.message || 'ошибка генерации')));
      }
    });
    publishAsync(client, relayTopic(code, 'req'), {
      id,
      type: 'generate',
      provider,
      prompt: String(prompt || ''),
      negativePrompt: String(negativePrompt ?? ''),
      width: Number(width) || 1024,
      height: Number(height) || 1024,
      seed: Number.isFinite(Number(seed)) ? Number(seed) : undefined,
      model: String(model || ''),
      style: String(style || ''),
      guidanceScale: Number.isFinite(Number(guidanceScale)) ? Number(guidanceScale) : undefined,
      upscale: String(upscale || 'off'),
      upscaleModel: String(upscaleModel || 'art'),
    }).catch((e) =>
      finish(
        reject,
        new Error('ПК-посредник: не удалось отправить запрос (' + (e?.message || e) + ').')
      )
    );
  });
}

export async function pingRelay(code, timeoutMs = 12000) {
  code = normalizeRelayCode(code);
  if (!code) throw new Error('Не указан код посредника.');
  const client = await ensurePhoneConnection(code);
  const id = uid('rp_');
  return await new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      phonePending.delete(id);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    phonePending.set(id, (msg) => {
      if (msg.type === 'pong') finish(true);
    });
    publishAsync(client, relayTopic(code, 'req'), { id, type: 'ping' }).catch(() => finish(false));
  });
}

// ---------- ПК: принимает запросы и рисует через Perchance ----------

async function sendBlob(client, topic, id, blob) {
  const mime = blob.type || 'image/png';
  const base64 = await blobToBase64(blob);
  const total = Math.ceil(base64.length / CHUNK_SIZE);
  await publishAsync(client, topic, { id, type: 'image-start', mime, total, bytes: base64.length });
  for (let i = 0; i < total; i++) {
    await publishAsync(client, topic, {
      id,
      type: 'image-chunk',
      seq: i,
      data: base64.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
    });
  }
  await publishAsync(client, topic, { id, type: 'image-end' });
}

export async function startRelayHost({ code, onStatus, onEvent } = {}) {
  const c = normalizeRelayCode(code);
  if (!c) throw new Error('Не указан код посредника.');
  const pending = new Map();
  const resTopic = relayTopic(c, 'res');
  const reqTopic = relayTopic(c, 'req');
  let client = null;

  const handle = async (msg) => {
    if (!msg || !msg.id) return;
    if (msg.type === 'ping') {
      await publishAsync(client, resTopic, {
        id: msg.id,
        type: 'pong',
        ok: true,
        host: 'SamsaraRPG',
        version: '1.7.0',
      }).catch(() => {});
      return;
    }
    if (msg.type === 'cancel') {
      pending.get(msg.id)?.abort();
      return;
    }
    if (msg.type !== 'generate') return;
    if (pending.has(msg.id)) return;
    const ctrl = new AbortController();
    pending.set(msg.id, ctrl);
    onEvent?.({ type: 'request', id: msg.id, provider: msg.provider });
    try {
      onEvent?.({
        type: 'status',
        text: 'Рисую через ' + (msg.provider === 'perchance1' ? 'Perchance 1' : 'Perchance 2') + '…',
      });
      let blob;
      if (msg.provider === 'perchance1') {
        blob = await generatePerchance1({
          prompt: msg.prompt,
          negativePrompt: msg.negativePrompt ?? DEFAULT_NEGATIVE,
          width: msg.width,
          height: msg.height,
          seed: msg.seed,
          signal: ctrl.signal,
        });
      } else if (msg.provider === 'perchance2') {
        blob = await generatePerchance2({
          prompt: msg.prompt,
          negativePrompt: msg.negativePrompt ?? DEFAULT_NEGATIVE,
          width: msg.width,
          height: msg.height,
          seed: msg.seed,
          model: msg.model || '',
          style: msg.style || '',
          guidanceScale: msg.guidanceScale ?? 7,
          upscale: msg.upscale || 'off',
          upscaleModel: msg.upscaleModel || 'art',
          signal: ctrl.signal,
        });
      } else {
        throw new Error('Посредник умеет рисовать только через Perchance 1 и Perchance 2.');
      }
      if (!blob || !blob.size) throw new Error('Сервис вернул пустую картинку.');
      await sendBlob(client, resTopic, msg.id, blob);
      onEvent?.({ type: 'done', id: msg.id });
    } catch (e) {
      const message = e?.name === 'AbortError' ? 'запрос отменён' : e?.message || 'ошибка';
      await publishAsync(client, resTopic, { id: msg.id, type: 'error', message }).catch(() => {});
      onEvent?.({ type: 'error', id: msg.id, message });
    } finally {
      pending.delete(msg.id);
    }
  };

  client = await connectAny({
    clientId: 'samsara_relay_host',
    onConnect: (conn) => {
      conn.subscribe(reqTopic, { qos: 1 }, (err) => {
        if (err) onStatus?.('error', 'Не удалось подписаться на запросы: ' + err.message);
      });
    },
    onMessage: (msg, _topic, conn) => {
      if (!client) client = conn;
      handle(msg).catch((e) => console.warn('relay host', e));
    },
    onStatus: (state) => onStatus?.(state),
  });

  return {
    code: c,
    client,
    stop() {
      for (const ctrl of pending.values()) {
        try {
          ctrl.abort();
        } catch {}
      }
      pending.clear();
      try {
        client.end(true);
      } catch {}
    },
  };
}
