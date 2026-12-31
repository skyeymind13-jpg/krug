// Отдельное окно «Тест картинок»: не связано с чатами и цепочками. Нужно,
// чтобы проверить, как разные художники реагируют на промт и негативный
// промт. Картинки не сохраняются в чат — только показываются на экране.
import { S, keyById } from '../state.js';
import { generateImage, keyLabel } from '../providers.js';
import {
  DEFAULT_NEGATIVE,
  PERCHANCE1_PAGE,
  PERCHANCE2_PAGE,
  checkPerchance2,
} from '../perchance.js';
import { icon, toast } from '../ui.js';
import { esc } from '../util.js';
import { goToChat } from '../router.js';

const TIMEOUTS = {
  perchance1: 30000,
  perchance2: 60000,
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
    `<option value="auto">По очереди: Perchance 1 → Perchance 2 → Pollinations → AI Horde</option>`,
    `<option value="perchance1">Perchance 1 (perchance-ai-api)</option>`,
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
    const list = ['perchance1', 'perchance2', 'pollinations', 'aihorde'].map((p) => parseArtist(p));
    for (const k of S.keys) list.push({ provider: 'openai', key: k, label: 'Ключ: ' + keyLabel(k) });
    return list;
  }
  const one = parseArtist(value);
  return one ? [one] : [];
}

function resultHTML() {
  if (!history.length) return '<div class="empty-line">Здесь появятся сгенерированные картинки.</div>';
  const current = last || history[0];
  return `<div class="it-result">
      <img src="${esc(current.url)}" alt="Результат">
      <div class="it-meta">Художник: ${esc(current.artist)} · ${(current.ms / 1000).toFixed(1)} с
Промт: ${esc(current.prompt)}
Негатив: ${esc(current.negative || '(пусто)')}</div>
      <div class="it-actions">
        <a class="btn btn-sm" href="${esc(current.url)}" download="krug-test.png">${icon('download', 14)} Скачать</a>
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
  document.title = 'Тест картинок — Круг';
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
          <input class="input" id="it-style" placeholder="например Photorealistic">
        </div>
      </div>
      <div class="row gap wrap">
        <button class="btn btn-primary" id="it-run">${icon('spark', 16)} Сгенерировать</button>
        <button class="btn btn-sm" id="it-open-p1">${icon('link', 14)} Открыть Perchance 1</button>
        <button class="btn btn-sm" id="it-open-p2">${icon('link', 14)} Открыть Perchance 2</button>
        <button class="btn btn-sm" id="it-check-p2">${icon('refresh', 14)} Проверить связь с Perchance 2</button>
      </div>
      <div class="field-hint" style="margin-top:8px">Perchance 1 и 2 работают через браузер. Первый рисует в скрытом iframe. Второй держит MQTT-мост на своей странице — она загружается в скрытом iframe автоматически; если мост не отвечает, нажми «Открыть Perchance 2» и оставь вкладку открытой. Логин и пароль Perchance приложению не нужны.</div>
      <div class="muted small" id="it-status" role="status" aria-live="polite"></div>
    </section>

    <section class="card" id="it-result-box">${resultHTML()}</section>
  </div>`;

  root.querySelector('#it-to-chat').onclick = goToChat;
  root.querySelector('#it-open-p1').onclick = () => window.open(PERCHANCE1_PAGE, '_blank', 'noopener');
  root.querySelector('#it-open-p2').onclick = () => window.open(PERCHANCE2_PAGE, '_blank', 'noopener');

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
    statusEl.textContent = 'Проверяю связь с Perchance 2…';
    try {
      const ok = await checkPerchance2(20000);
      statusEl.textContent = ok
        ? 'Perchance 2 на связи (MQTT-мост отвечает).'
        : 'Perchance 2 не отвечает. Открой страницу Perchance 2 в отдельной вкладке и оставь её открытой.';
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
        const blob = await generateImage({
          provider: a.provider,
          key: a.key,
          prompt,
          negativePrompt: negative,
          width,
          height,
          seed,
          model: '',
          style,
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!blob || !blob.size) throw new Error('пустая картинка');
        const url = URL.createObjectURL(blob);
        const rec = {
          url,
          prompt,
          negative,
          artist: a.label,
          ms: Math.round(performance.now() - t0),
        };
        history.unshift(rec);
        while (history.length > 12) {
          const old = history.pop();
          try {
            URL.revokeObjectURL(old.url);
          } catch {}
        }
        last = rec;
        done = true;
        statusEl.textContent = `Готово: ${a.label} · ${(rec.ms / 1000).toFixed(1)} с`;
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
