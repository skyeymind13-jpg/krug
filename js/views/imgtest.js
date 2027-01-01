// Отдельное окно «Тест картинок»: не связано с чатами и цепочками. Нужно,
// чтобы проверить, как разные художники реагируют на промт и негативный
// промт. Картинки не сохраняются в чат — только показываются на экране.
import { S, keyById } from '../state.js';
import { generateImage, keyLabel } from '../providers.js';
import {
  DEFAULT_NEGATIVE,
  PERCHANCE1_PAGE,
  PERCHANCE2_PAGE,
  PERCHANCE2_STYLES,
  PERCHANCE2_UPSCALE_MODELS,
  PERCHANCE2_UPSCALE_MODEL_LABELS,
  checkPerchance2,
  openPerchance2Tab,
} from '../perchance.js';
import { icon, toast } from '../ui.js';
import { esc } from '../util.js';
import { goToChat } from '../router.js';
import { isRelayActive, pingRelay } from '../relay.js';

const TIMEOUTS = {
  // Свои таймауты у Perchance и посредника меньше; это страховка сверху.
  perchance1: 130000,
  perchance2: 240000,
  pollinations: 60000,
  aihorde: 60000,
  openai: 60000,
};

const ARTIST_LABEL = {
  perchance1: 'Perchance 1 (perchance-ai-api)',
  perchance2: 'Perchance 2 (api-gen)',
  pollinations: 'Pollinations',
  aihorde: 'AI Horde',
  openai: 'Ключ',
};

const history = [];
let busy = false;
let last = null;

function abortError() {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function formatSize(format) {
  if (format === 'landscape') return { width: 1536, height: 1024 };
  if (format === 'square') return { width: 1024, height: 1024 };
  return { width: 1024, height: 1536 };
}

function artistChoices() {
  const out = [
    `<option value="auto">По очереди: Perchance 2 → Pollinations → AI Horde</option>`,
    `<option value="perchance1">Perchance 1 (perchance-ai-api) — пока не работает</option>`,
    `<option value="perchance2">Perchance 2 (api-gen)</option>`,
    `<option value="pollinations">Pollinations</option>`,
    `<option value="aihorde">AI Horde</option>`,
  ];
  for (const k of S.keys) {
    out.push(`<option value="key:${esc(k.id)}">Ключ: ${esc(keyLabel(k))}</option>`);
  }
  return out.join('');
}

function parseArtist(value) {
  if (value.startsWith('key:')) {
    const key = keyById(value.slice(4));
    return key ? { provider: 'openai', key, label: 'Ключ: ' + keyLabel(key) } : null;
  }
  return { provider: value, key: null, label: ARTIST_LABEL[value] || value };
}

function artistsFor(value) {
  if (value === 'auto') {
    // Perchance 1 в приложении пока не работает (CSP запрещает встраивание),
    // поэтому в автоматический перебор он не входит; его можно выбрать вручную.
    const list = ['perchance2', 'pollinations', 'aihorde'].map((p) => parseArtist(p));
    for (const k of S.keys) list.push({ provider: 'openai', key: k, label: 'Ключ: ' + keyLabel(k) });
    return list;
  }
  const one = parseArtist(value);
  return one ? [one] : [];
}

function resultHTML() {
  if (!history.length) return '<div class="empty-line">Здесь появятся сгенерированные картинки.</div>';
  const current = last || history[0];
  const urls = Array.isArray(current.urls) && current.urls.length ? current.urls : [current.url];
  return `<div class="it-result">
      <div class="it-imgs${urls.length > 1 ? ' multi' : ''}">${urls.map((u) => `<img src="${esc(u)}" alt="Результат">`).join('')}</div>
      <div class="it-meta">Художник: ${esc(current.artist)} · ${(current.ms / 1000).toFixed(1)} с
Промт: ${esc(current.prompt)}
Негатив: ${esc(current.negative || '(пусто)')}</div>
      <div class="it-actions">
        <a class="btn btn-sm" href="${esc(current.url)}" download="samsara-test.png">${icon('download', 14)} Скачать</a>
        <button class="btn btn-sm" id="it-again">${icon('refresh', 14)} Ещё раз</button>
      </div>
    </div>
    ${
      history.length > 1
        ? `<div class="it-hist">${history
            .slice(1)
            .map(
              (h, i) =>
                `<button class="it-hist-item" data-it-hist="${i + 1}" title="Показать"><img src="${esc(h.url)}" alt=""><span>${esc(h.artist)}</span></button>`
            )
            .join('')}</div>`
        : ''
    }`;
}

export async function renderImageTest(root) {
  document.title = 'Тест картинок — SamsaraRPG';
  root.innerHTML = `
  <div class="page">
    <header class="page-head">
      <button class="icon-btn only-mobile" onclick="document.body.classList.toggle('drawer-open')">${icon('menu', 20)}</button>
      <h1>Тест картинок</h1>
      <button class="btn btn-sm" id="it-to-chat">${icon('chat', 15)} В чат</button>
    </header>
    <p class="muted small">Отдельное окно, не связанное с чатами. Напиши промт, при желании поправь негатив, выбери художника и формат. Удобно проверять, как сервисы реагируют на разные термины. Картинки здесь не сохраняются в чат.</p>

    <section class="card">
      <div class="field">
        <label>Промт</label>
        <textarea class="input" id="it-prompt" rows="5" placeholder="Например: a calm seaside pier at sunset, soft warm light"></textarea>
      </div>
      <div class="field">
        <label>Негативный промт</label>
        <textarea class="input" id="it-negative" rows="3" placeholder="blurry, low quality, text, watermark">${esc(DEFAULT_NEGATIVE)}</textarea>
        <div class="field-hint">По умолчанию без NSFW и nudity. Можно стереть или заменить на свой текст.</div>
      </div>
      <div class="grid2">
        <div class="field">
          <label>Художник</label>
          <select class="input" id="it-artist">${artistChoices()}</select>
        </div>
        <div class="field">
          <label>Формат</label>
          <select class="input" id="it-format">
            <option value="portrait">Вертикальный (портрет)</option>
            <option value="landscape">Горизонтальный (общий план)</option>
            <option value="square">Квадратный</option>
          </select>
        </div>
        <div class="field">
          <label>Зерно (seed, необязательно)</label>
          <input class="input mono" id="it-seed" type="number" placeholder="случайно">
        </div>
        <div class="field">
          <label>Стиль для Perchance 2 (необязательно)</label>
          <input class="input" id="it-style" list="it-styles" placeholder="например Cinematic">
        </div>
      </div>
      <datalist id="it-styles">${PERCHANCE2_STYLES.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
      <div class="field-hint" style="margin-top:2px">Параметры ниже относятся только к Perchance 2 (api-gen); остальные художники их не используют.</div>
      <div class="grid2">
        <div class="field">
          <label>Guidance scale (Perchance 2)</label>
          <input class="input mono" id="it-guidance" type="number" min="1" max="30" step="1" value="7">
          <div class="field-hint">1–30, по умолчанию 7. Чем выше, тем строже модель следует промту.</div>
        </div>
        <div class="field">
          <label>Модель (Perchance 2)</label>
          <select class="input" id="it-model">
            <option value="sir-image-fast">sir-image-fast — быстрее</option>
            <option value="sir-image-full">sir-image-full — полное качество</option>
          </select>
        </div>
        <div class="field">
          <label>Апскейл (Perchance 2)</label>
          <select class="input" id="it-upscale">
            <option value="off">Off — выключен</option>
            <option value="2">2× (AI)</option>
            <option value="4">4× (AI)</option>
          </select>
          <div class="field-hint">Увеличение картинки в браузере. На телефоне 4× может быть медленным.</div>
        </div>
        <div class="field">
          <label>Модель апскейла (Perchance 2)</label>
          <select class="input" id="it-upscale-model">
            ${PERCHANCE2_UPSCALE_MODELS.map((m) => `<option value="${esc(m)}">${esc(PERCHANCE2_UPSCALE_MODEL_LABELS[m] || m)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Сколько картинок (Perchance 2)</label>
          <select class="input" id="it-count">
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="4">4</option>
          </select>
          <div class="field-hint">За один запрос. Через ПК-посредника всегда приходит одна картинка.</div>
        </div>
      </div>
      <div class="row gap wrap">
        <button class="btn btn-primary" id="it-run">${icon('spark', 16)} Сгенерировать</button>
        <button class="btn btn-sm" id="it-open-p1">${icon('link', 14)} Открыть Perchance 1</button>
        <button class="btn btn-sm" id="it-open-p2">${icon('link', 14)} Открыть Perchance 2</button>
        <button class="btn btn-sm" id="it-check-p2">${icon('refresh', 14)} Проверить связь с Perchance 2</button>
      </div>
      <div class="field-hint" style="margin-top:8px">Perchance 2 (api-gen) работает в отдельной вкладке: нажми «Открыть Perchance 2», оставь вкладку открытой и вернись в приложение. Если вкладка закрыта или заснула, Perchance 2 не ответит — открой её снова. Perchance 1 пока не работает в приложении: Perchance запрещает встраивать свои окна проверки на чужие сайты; он оставлен в списке для будущих работ. Если включён ПК-посредник, Perchance рисует через него (для Perchance 2 на ПК тоже нужна открытая вкладка Perchance 2). Логин и пароль Perchance приложению не нужны.</div>
      <div class="muted small" id="it-status" role="status" aria-live="polite"></div>
    </section>

    <section class="card" id="it-result-box">${resultHTML()}</section>
  </div>`;

  root.querySelector('#it-to-chat').onclick = goToChat;
  root.querySelector('#it-open-p1').onclick = () => window.open(PERCHANCE1_PAGE, '_blank', 'noopener');
  root.querySelector('#it-open-p2').onclick = () => {
    if (!openPerchance2Tab()) {
      toast('Браузер не дал открыть вкладку. Открой вручную: ' + PERCHANCE2_PAGE, 'warn');
    }
  };

  const statusEl = root.querySelector('#it-status');
  const runBtn = root.querySelector('#it-run');
  const resultBox = root.querySelector('#it-result-box');

  const paintResults = () => {
    resultBox.innerHTML = resultHTML();
    resultBox.querySelector('#it-again')?.addEventListener('click', () => run());
    resultBox.querySelectorAll('[data-it-hist]').forEach((btn) => {
      btn.onclick = () => {
        last = history[Number(btn.dataset.itHist)];
        paintResults();
      };
    });
  };

  root.querySelector('#it-check-p2').onclick = async () => {
    if (isRelayActive()) {
      statusEl.textContent = 'Проверяю ПК-посредника…';
      const ok = await pingRelay(S.settings.relayCode, 12000);
      statusEl.textContent = ok
        ? 'ПК-посредник на связи: Perchance рисует через ПК.'
        : 'ПК-посредник не отвечает. Проверь, что ПК включён и вкладка «Посредник (ПК)» открыта.';
      return;
    }
    statusEl.textContent = 'Проверяю связь с Perchance 2…';
    try {
      const ok = await checkPerchance2(12000);
      statusEl.textContent = ok
        ? 'Perchance 2 на связи (MQTT-мост отвечает).'
        : 'Perchance 2 не отвечает. Нажми «Открыть Perchance 2», оставь вкладку открытой и проверь снова.';
    } catch (e) {
      statusEl.textContent = 'Perchance 2: ' + (e?.message || e);
    }
  };

  const run = async () => {
    if (busy) return;
    const prompt = root.querySelector('#it-prompt').value.trim();
    if (!prompt) return toast('Напиши промт', 'warn');
    const negative = root.querySelector('#it-negative').value;
    const artistValue = root.querySelector('#it-artist').value;
    const format = root.querySelector('#it-format').value;
    const seedRaw = root.querySelector('#it-seed').value.trim();
    const seed = seedRaw === '' ? undefined : Number(seedRaw);
    const style = root.querySelector('#it-style').value.trim();
    const guidanceRaw = root.querySelector('#it-guidance').value.trim();
    const guidanceScale = guidanceRaw === '' ? 7 : Number(guidanceRaw);
    const p2Model = root.querySelector('#it-model').value;
    const upscale = root.querySelector('#it-upscale').value;
    const upscaleModel = root.querySelector('#it-upscale-model').value;
    const count = Math.max(1, Math.min(24, Math.trunc(Number(root.querySelector('#it-count').value) || 1)));
    const { width, height } = formatSize(format);
    const artists = artistsFor(artistValue);
    if (!artists.length) return toast('Не выбран художник', 'warn');

    busy = true;
    runBtn.disabled = true;
    const errors = [];
    let done = false;
    for (let i = 0; i < artists.length; i++) {
      const a = artists[i];
      const timeoutMs = TIMEOUTS[a.provider] || 60000;
      statusEl.textContent = `Рисую: ${a.label}…`;
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs);
      const t0 = performance.now();
      try {
        const isP2 = a.provider === 'perchance2';
        // Через ПК-посредник приходит одна картинка; количество — только напрямую.
        const wantCount = isP2 && !isRelayActive() ? count : 1;
        const result = await generateImage({
          provider: a.provider,
          key: a.key,
          prompt,
          negativePrompt: negative,
          width,
          height,
          seed,
          model: isP2 ? p2Model : '',
          style,
          guidanceScale,
          upscale,
          upscaleModel,
          numImages: wantCount,
          returnAll: wantCount > 1,
          signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev?.type === 'status' && ev.text) statusEl.textContent = ev.text;
          },
        });
        clearTimeout(timer);
        const blobs = (Array.isArray(result) ? result : [result]).filter((b) => b && b.size);
        if (!blobs.length) throw new Error('пустая картинка');
        const urls = blobs.map((b) => URL.createObjectURL(b));
        const rec = {
          url: urls[0],
          urls,
          prompt,
          negative,
          artist: a.label,
          ms: Math.round(performance.now() - t0),
        };
        history.unshift(rec);
        while (history.length > 12) {
          const old = history.pop();
          for (const u of old.urls || [old.url]) {
            try {
              URL.revokeObjectURL(u);
            } catch {}
          }
        }
        last = rec;
        done = true;
        statusEl.textContent =
          `Готово: ${a.label} · ${(rec.ms / 1000).toFixed(1)} с` +
          (blobs.length > 1 ? ` · ${blobs.length} шт.` : '');
        break;
      } catch (e) {
        clearTimeout(timer);
        const msg = timedOut
          ? `не ответил за ${Math.round(timeoutMs / 1000)} с`
          : e?.message || 'ошибка';
        errors.push(`${a.label}: ${msg}`);
        if (i + 1 < artists.length) statusEl.textContent = `${a.label} не ответил, пробую следующий…`;
      }
    }
    if (!done) {
      statusEl.textContent = 'Не получилось: ' + errors.join(' · ');
      toast('Картинка не получена', 'err');
    }
    busy = false;
    runBtn.disabled = false;
    paintResults();
  };
  runBtn.onclick = run;
  paintResults();
}
