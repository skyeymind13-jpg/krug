// Посредник для сервисов, которые не пускают запросы из браузера
// (OpenCode Zen/Go, Z.ai, Zhipu и подобные).
//
// Это единственный серверный файл во всём проекте. Он ничего не хранит
// и не логирует: просто передаёт запрос дальше и возвращает ответ.
// Ключ приходит в заголовке Authorization от вашего же браузера.
//
// Разворачивается на Vercel вместе с приложением. В настройках ключа
// в поле «Посредник» укажите:  https://ваш-проект.vercel.app/api/proxy

const { Readable } = require('node:stream');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const raw = req.query && req.query.url;
  const target = Array.isArray(raw) ? raw[0] : raw;
  if (!target || !/^https:\/\//i.test(target)) {
    res.status(400).json({ error: 'Нужен параметр url с https-адресом' });
    return;
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
  }

  const headers = { 'content-type': req.headers['content-type'] || 'application/json' };
  if (req.headers.authorization) headers.authorization = req.headers.authorization;

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body,
      redirect: 'follow',
    });
    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.setHeader('content-type', ct);
    res.setHeader('Cache-Control', 'no-store');
    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end(await upstream.text());
    }
  } catch (e) {
    res.status(502).json({ error: 'Не удалось связаться с сервисом: ' + (e.message || 'ошибка') });
  }
};
