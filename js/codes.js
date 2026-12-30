// Трёхзначные пользовательские коды: 0xx — шаги цепочки, 1xx — блоки,
// 2xx — блокноты, 3xx — скрытые черновики. Внутренние id остаются прежними.
export const CODE_PREFIX = { step: '0', block: '1', notebook: '2', draft: '3' };

// Пользователь вводит две последние цифры; первая цифра задаётся типом.
export function digits2(value) {
  let s = String(value ?? '').trim();
  if (!s) return null;
  s = s.replace(/^0+(?=\d{3}$)/, '');
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 1 || n > 99) return null;
  return String(n).padStart(2, '0');
}

export function normCode(value, prefix) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (raw.length <= 2) {
    const d = digits2(raw);
    return d ? String(prefix) + d : null;
  }
  if (!/^\d{3}$/.test(raw)) return null;
  if (String(prefix) && raw[0] !== String(prefix)) return null;
  if (raw.slice(1) === '00') return null;
  return raw;
}

export function normSourceCode(value) {
  const raw = String(value ?? '').trim();
  if (!/^[123]\d{2}$/.test(raw)) return null;
  if (raw.slice(1) === '00') return null;
  return raw;
}

export function nextCode(prefix, used = []) {
  const set = new Set([...used].map(String));
  for (let n = 1; n <= 99; n++) {
    const code = String(prefix) + String(n).padStart(2, '0');
    if (!set.has(code)) return code;
  }
  throw new Error(`Свободные коды ${prefix}xx закончились`);
}

export function usedCodes(items, prefix) {
  const out = new Set();
  for (const item of items || []) {
    const code = normCode(item?.code, prefix);
    if (code) out.add(code);
  }
  return out;
}

// Название необязательно: если его нет, остаётся один код.
export function codeLabel(code, name) {
  const c = String(code || '').trim();
  const n = String(name || '').trim();
  if (c && n) return `${c} ${n}`;
  return c || n;
}

// Список кодов из строки «106, 212, 301». Возвращает и ошибочные фрагменты,
// чтобы редактор мог показать, что именно не распознано.
export function parseCodeList(input) {
  const parts = String(input || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const codes = [];
  const invalid = [];
  const seen = new Set();
  for (const p of parts) {
    const code = normSourceCode(p);
    if (!code) {
      invalid.push(p);
      continue;
    }
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return { codes, invalid };
}
