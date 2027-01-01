import * as db from './db.js';
import { uid, clone } from './util.js';
import { nextCode, normCode, normSourceCode } from './codes.js';

export const S = {
  settings: { id: 'app', defaultKeyId: null, lastExportAt: null, onboarded: false, historyLimit: 999 },
  keys: [],
  chats: [],
  folders: [],
  blocks: [],
  notebooks: [],
  notes: [],
  chains: [],
  messages: new Map(), // chatId -> [messages]
};

const listeners = new Map();
export function on(topic, fn) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(fn);
  return () => listeners.get(topic)?.delete(fn);
}
export function emit(topic, payload) {
  listeners.get(topic)?.forEach((fn) => {
    try {
      fn(payload);
    } catch (e) {
      console.error(e);
    }
  });
  listeners.get('*')?.forEach((fn) => fn({ topic, payload }));
}

export async function boot() {
  await db.openDB();
  const [settings, keys, chats, folders, blocks, notebooks, notes, chains] = await Promise.all([
    db.getAll('settings'),
    db.getAll('keys'),
    db.getAll('chats'),
    db.getAll('folders'),
    db.getAll('blocks'),
    db.getAll('notebooks'),
    db.getAll('notes'),
    db.getAll('chains'),
  ]);
  S.settings = settings[0] || S.settings;
  S.keys = keys;
  S.chats = chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  S.folders = folders.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  S.blocks = blocks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  S.notebooks = notebooks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  S.notes = notes;
  S.chains = chains;
  await migrateCodes();
}

// ---------- Трёхзначные коды сущностей ----------
// Старые записи не имели кодов. Назначаем их при загрузке один раз и
// переводим прежние ссылки (по внутренним id) в пользовательские коды.
async function migrateEntityCodes(items, prefix, store) {
  const used = new Set();
  for (const item of items) {
    const parsed = normCode(item.code, prefix);
    let code = parsed;
    if (!code || used.has(code)) code = nextCode(prefix, used);
    if (item.code !== code) {
      item.code = code;
      await db.put(store, item);
    }
    used.add(code);
  }
}

function nodeDraftSlot(chain, node) {
  const code = node?.draftCode;
  if (!code) return null;
  if (!chain.drafts || typeof chain.drafts !== 'object' || Array.isArray(chain.drafts)) chain.drafts = {};
  let slot = chain.drafts[code];
  if (!slot || typeof slot !== 'object') slot = {};
  chain.drafts[code] = {
    code,
    title: slot.title || node.name || '',
    producerNodeId: node.id,
    content: typeof slot.content === 'string' ? slot.content : '',
    updatedAt: slot.updatedAt || 0,
  };
  return chain.drafts[code];
}

async function migrateChains() {
  const blockById = new Map(S.blocks.map((b) => [b.id, b]));
  const notebookById = new Map(S.notebooks.map((n) => [n.id, n]));
  for (const chain of S.chains) {
    const before = JSON.stringify(chain);
    const nodes = Array.isArray(chain.nodes) ? chain.nodes : [];
    const chat = S.chats.find((c) => c.id === chain.chatId) || null;

    // 1. Коды шагов 0xx внутри цепочки.
    const usedSteps = new Set();
    for (const node of nodes) {
      let code = normCode(node.code, '0');
      if (!code || usedSteps.has(code)) code = nextCode('0', usedSteps);
      node.code = code;
      usedSteps.add(code);
    }

    // 2. Черновики 3xx и блокноты 2xx, назначенные шагам.
    const usedDrafts = new Set();
    const usedNotebookOutputs = new Set();
    for (const node of nodes) {
      if (node.type !== 'ai') continue;
      let dc = normCode(node.draftCode, '3');
      if (node.output === 'draft' && (!dc || usedDrafts.has(dc))) dc = nextCode('3', usedDrafts);
      if (dc && usedDrafts.has(dc)) dc = nextCode('3', usedDrafts);
      if (dc) {
        node.draftCode = dc;
        usedDrafts.add(dc);
      } else {
        node.draftCode = null;
      }
      if (node.output === 'notebook') {
        let nc = normCode(node.notebookCode, '2');
        if (!nc && node.notebookId) nc = notebookById.get(node.notebookId)?.code || null;
        if (nc) {
          node.notebookCode = nc;
          usedNotebookOutputs.add(nc);
        }
      } else if (node.notebookCode) {
        node.notebookCode = normCode(node.notebookCode, '2');
      }
      const also =
        normCode(node.alsoNotebookCode, '2') ||
        (node.alsoNotebook ? notebookById.get(node.alsoNotebook)?.code : null) ||
        null;
      if (also) node.alsoNotebookCode = also;
      else delete node.alsoNotebookCode;
      if (typeof node.historyEnabled !== 'boolean') {
        node.historyEnabled = !(node.history !== undefined && Number(node.history) <= 0);
      }
    }

    // 3. Старые списки блоков/блокнотов/черновиков -> список кодов 1xx/2xx/3xx.
    for (const node of nodes) {
      if (node.type !== 'ai') continue;
      if (!Array.isArray(node.sourceCodes)) {
        const codes = [];
        const add = (c) => {
          const code = normSourceCode(c);
          if (code && !codes.includes(code)) codes.push(code);
        };
        if (node.useBlocks !== false) {
          for (const bid of chat?.blockIds || []) add(blockById.get(bid)?.code);
        }
        for (const ref of node.notebooks || []) add(notebookById.get(ref?.notebookId)?.code);
        const draftSources =
          Array.isArray(node.drafts) && node.drafts.length ? node.drafts : Array.isArray(node.deps) ? node.deps : [];
        for (const sid of draftSources) {
          const dep = nodes.find((x) => x.id === sid);
          if (!dep || dep.type !== 'ai') continue;
          // Раньше ссылка на зависимость могла брать результат любого шага.
          // Чтобы сохранить это, шагу без черновика назначаем код 3xx и
          // копию результата в черновик (его основной вывод не меняется).
          if (!dep.draftCode) {
            dep.draftCode = nextCode('3', usedDrafts);
            usedDrafts.add(dep.draftCode);
          }
          add(dep.draftCode);
        }
        node.sourceCodes = codes;
      } else {
        node.sourceCodes = [...new Set(node.sourceCodes.map(normSourceCode).filter(Boolean))];
      }
      delete node.useBlocks;
      delete node.notebooks;
      delete node.drafts;
      delete node.alsoNotebook;
    }

    // 4. Условия раньше ссылались на внутренний id шага; основной теперь код.
    const idToCode = new Map(nodes.map((x) => [x.id, x.code]));
    for (const node of nodes) {
      if (node.type === 'condition') {
        if (!node.sourceCode) {
          const src = nodes.find((x) => x.id === node.sourceId);
          if (src) node.sourceCode = src.code;
        }
        node.sourceCode = normCode(node.sourceCode, '0');
      }
      if (typeof node.prompt === 'string' && node.prompt.includes('{{')) {
        node.prompt = node.prompt
          .replace(/\{\{\s*json:([^}.\s]+)\./g, (m, id) => {
            const code = idToCode.get(id);
            return code ? `{{json:${code}.` : m;
          })
          .replace(/\{\{\s*draft:([^}\s]+)\s*\}\}/g, (m, id) => {
            const dep = nodes.find((x) => x.id === id);
            return dep?.draftCode ? `{{draft:${dep.draftCode}}}` : m;
          });
      }
    }

    // 5. Заводим слоты черновиков для всех шагов, которые их создают.
    for (const node of nodes) {
      if (node.type === 'ai' && node.draftCode) nodeDraftSlot(chain, node);
    }

    // 6. 1.7.0: у всех шагов истории — 999 сообщений (раньше было 6/8/10/12),
    // стиль по умолчанию — Cinematic, негатив — watermark. Мигрируем один раз
    // на цепочку; дальше пользователь может менять сам.
    if (!chain.v17Migrated) {
      for (const node of nodes) {
        if (node.type === 'ai') node.history = 999;
      }
      const viz = chain.visualizer;
      if (viz && typeof viz === 'object') {
        viz.perchanceNegativePrompt = 'watermark';
        viz.perchance2Style = 'Cinematic';
      }
      chain.v17Migrated = true;
    }

    if (JSON.stringify(chain) !== before) await db.put('chains', chain);
  }
  if (!S.settings.v17TemplatesMigrated) {
    if (Array.isArray(S.settings.visualizerTemplates)) {
      for (const t of S.settings.visualizerTemplates) {
        if (t && typeof t === 'object') {
          t.perchanceNegativePrompt = 'watermark';
          t.perchance2Style = 'Cinematic';
        }
      }
    }
    S.settings.v17TemplatesMigrated = true;
    await db.put('settings', S.settings);
  }
}

async function migrateCodes() {
  await migrateEntityCodes(S.blocks, '1', 'blocks');
  await migrateEntityCodes(S.notebooks, '2', 'notebooks');
  await migrateChains();
}

export function blockByCode(code) {
  return S.blocks.find((b) => b.code === code) || null;
}

export function notebookByCode(code) {
  return S.notebooks.find((n) => n.code === code) || null;
}

// Если код блока/блокнота меняют вручную, ссылки в шагах цепочек
// переносятся на новый код, чтобы доступ к материалу не потерялся.
async function replaceSourceCode(oldCode, newCode) {
  if (!oldCode || !newCode || oldCode === newCode) return;
  for (const chain of S.chains) {
    let changed = false;
    for (const node of chain.nodes || []) {
      if (!Array.isArray(node.sourceCodes)) continue;
      const next = node.sourceCodes.map((c) => (c === oldCode ? newCode : c));
      if (next.join(',') !== node.sourceCodes.join(',')) {
        node.sourceCodes = [...new Set(next)];
        changed = true;
      }
    }
    if (changed) {
      await db.put('chains', chain);
      emit('chains', chain);
    }
  }
}

export async function saveSettings(patch = {}) {
  S.settings = { ...S.settings, ...patch, id: 'app' };
  await db.put('settings', S.settings);
  emit('settings');
}

// ---------- Ключи ----------
export async function saveKey(key) {
  const rec = { ...key, id: key.id || uid('k_') };
  await db.put('keys', rec);
  const i = S.keys.findIndex((k) => k.id === rec.id);
  if (i >= 0) S.keys[i] = rec;
  else S.keys.push(rec);
  emit('keys');
  return rec;
}
export async function removeKey(id) {
  await db.del('keys', id);
  S.keys = S.keys.filter((k) => k.id !== id);
  if (S.settings.defaultKeyId === id) await saveSettings({ defaultKeyId: S.keys[0]?.id || null });
  emit('keys');
}
export function defaultKey() {
  return S.keys.find((k) => k.id === S.settings.defaultKeyId) || S.keys[0] || null;
}
export function keyById(id) {
  return (id && S.keys.find((k) => k.id === id)) || defaultKey();
}
// Ключ и модель, выбранные для конкретного чата. Если ключ чата удалён,
// возвращаемся к ключу по умолчанию и не тащим за ним чужую модель.
export function chatKey(chat) {
  const chosenId = chat?.keyId;
  if (chosenId) {
    const chosen = S.keys.find((k) => k.id === chosenId);
    if (!chosen) return defaultKey();
    return chat.model ? { ...chosen, model: chat.model } : chosen;
  }
  const base = defaultKey();
  if (!base) return null;
  return chat?.model ? { ...base, model: chat.model } : base;
}
export function chatReasoningEffort(chat) {
  return typeof chat?.reasoningEffort === 'string' ? chat.reasoningEffort : '';
}
// Ветки чатов: parentId ссылается на родительский чат. Старые чаты без
// parentId — корневые; битые ссылки и циклы не должны ломать дерево.
export function chatParentId(chat) {
  const pid = chat?.parentId;
  if (!pid || pid === chat.id) return null;
  if (!S.chats.some((c) => c.id === pid)) return null;
  const seen = new Set([chat.id]);
  let cur = S.chats.find((c) => c.id === pid);
  while (cur) {
    if (seen.has(cur.id)) return null;
    seen.add(cur.id);
    if (!cur.parentId) break;
    cur = S.chats.find((c) => c.id === cur.parentId);
  }
  return pid;
}
export function chatChildren(chatId) {
  return S.chats.filter((c) => c.parentId === chatId);
}
export function chatDescendantIds(chatId) {
  const out = [];
  const seen = new Set([chatId]);
  const stack = [chatId];
  while (stack.length) {
    const id = stack.pop();
    for (const c of S.chats) {
      if (c.parentId === id && !seen.has(c.id)) {
        seen.add(c.id);
        out.push(c.id);
        stack.push(c.id);
      }
    }
  }
  return out;
}
export function chatRoot(chat) {
  let cur = chat;
  for (let guard = 0; cur && guard <= S.chats.length; guard++) {
    const pid = chatParentId(cur);
    if (!pid) break;
    cur = S.chats.find((c) => c.id === pid) || cur;
  }
  return cur || chat;
}
// Для показа: ключи со звёздочкой идут первыми, остальные сохраняют прежний порядок.
export function sortedKeys() {
  return [...S.keys].sort((a, b) => Number(!!b.starred) - Number(!!a.starred));
}

// ---------- Папки ----------
export async function saveFolder(folder) {
  const rec = { ...folder, id: folder.id || uid('f_') };
  await db.put('folders', rec);
  const i = S.folders.findIndex((f) => f.id === rec.id);
  if (i >= 0) S.folders[i] = rec;
  else S.folders.push(rec);
  S.folders.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  emit('folders');
  return rec;
}
export async function removeFolder(id) {
  const affected = S.chats.filter((c) => c.folderId === id);
  for (const c of affected) await saveChat({ ...c, folderId: null });
  await db.del('folders', id);
  S.folders = S.folders.filter((f) => f.id !== id);
  emit('folders');
  emit('chats');
}

// ---------- Чаты ----------
export async function saveChat(chat) {
  const rec = { ...chat, id: chat.id || uid('c_') };
  await db.put('chats', rec);
  const i = S.chats.findIndex((c) => c.id === rec.id);
  if (i >= 0) S.chats[i] = rec;
  else S.chats.unshift(rec);
  S.chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  emit('chats', rec);
  return rec;
}
export function getChat(id) {
  return S.chats.find((c) => c.id === id) || null;
}
export async function createChat({ title = 'Новый чат', folderId = null, chainId = null } = {}) {
  const chat = {
    id: uid('c_'),
    parentId: null,
    title,
    folderId,
    blockIds: [],
    chainId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    preview: '',
  };
  await saveChat(chat);
  S.messages.set(chat.id, []);
  return chat;
}
export async function removeChat(id) {
  // У основного чата может быть теневой чат-сценарист — удаляем его вместе с
  // хозяином, но никогда не показываем в обычном списке чатов.
  for (const comp of S.chats.filter((c) => c.kind === 'scriptwriter' && c.hostChatId === id)) {
    await removeChat(comp.id);
  }
  // Ветки не удаляем вместе с родителем: они становятся отдельными чатами.
  for (const child of S.chats.filter((c) => c.parentId === id)) {
    await saveChat({ ...child, parentId: null });
  }
  const msgs = await db.byIndex('messages', 'chatId', id);
  await db.delMany('messages', msgs.map((m) => m.id));
  const imgs = msgs.flatMap((m) => m.images || []);
  for (const imgId of imgs) {
    try {
      await db.del('images', imgId);
    } catch {}
  }
  const chain = S.chains.find((c) => c.chatId === id);
  if (chain) await removeChain(chain.id);
  await db.del('chats', id);
  S.chats = S.chats.filter((c) => c.id !== id);
  S.messages.delete(id);
  emit('chats');
}
// Перенести корень ветки в папку вместе со всеми потомками.
export async function moveChatTreeToFolder(chatId, folderId) {
  const fid = folderId || null;
  for (const id of [chatId, ...chatDescendantIds(chatId)]) {
    const i = S.chats.findIndex((c) => c.id === id);
    if (i < 0) continue;
    const rec = { ...S.chats[i], folderId: fid };
    await db.put('chats', rec);
    S.chats[i] = rec;
  }
  emit('chats');
}
// Вырвать дочернюю ветку из родителя; её дети остаются с ней.
export async function detachChat(chatId) {
  const chat = getChat(chatId);
  if (!chat || !chatParentId(chat)) return null;
  const parent = getChat(chat.parentId);
  const rec = {
    ...chat,
    parentId: null,
    folderId: parent ? parent.folderId || null : chat.folderId || null,
  };
  await saveChat(rec);
  return rec;
}
function nextBranchTitle(parent) {
  const base = String(parent.title || '').trim() || 'Чат';
  const used = new Set(S.chats.map((c) => c.title || ''));
  let n = 1;
  let title = `${base} · ветка ${n}`;
  while (used.has(title)) {
    n++;
    title = `${base} · ветка ${n}`;
  }
  return title;
}
// Создать дочерний чат из сообщений до beforeMessageId (сам ответ не копируется).
export async function createBranchChat(parentId, beforeMessageId) {
  const parent = getChat(parentId);
  if (!parent) throw new Error('Чат не найден');
  const list = await loadMessages(parentId);
  const cut = list.findIndex((m) => m.id === beforeMessageId);
  if (cut < 0) throw new Error('Сообщение не найдено');
  const prefix = list.slice(0, cut);
  const newId = uid('c_');
  const now = Date.now();

  // У ветки своя копия цепочки, чтобы правки в одной не меняли другую.
  let newChainId = null;
  const parentChain = chainForChat(parentId);
  if (parentChain) {
    const copy = clone(parentChain);
    copy.id = uid('ch_');
    copy.chatId = newId;
    await saveChain(copy);
    newChainId = copy.id;
  }

  const msgs = await copyMessagesForNewChat(prefix, newId);
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
  const newChat = {
    ...parent,
    id: newId,
    title: nextBranchTitle(parent),
    parentId,
    folderId: parent.folderId || null,
    blockIds: [...(parent.blockIds || [])],
    chainId: newChainId,
    createdAt: now,
    updatedAt: now,
    preview: (lastUser?.content || '').slice(0, 120),
  };
  S.messages.set(newId, msgs);
  await saveChat(newChat);
  if (msgs.length) emit('messages', newId);
  return newChat;
}
// Скопировать сообщения в новый чат: новые id, свои копии картинок.
async function copyMessagesForNewChat(source, newChatId) {
  const imageMap = new Map();
  for (const m of source) {
    const ids = new Set(m.images || []);
    for (const t of m.trace || []) if (t?.imageId) ids.add(t.imageId);
    for (const oldId of ids) {
      if (imageMap.has(oldId)) continue;
      const img = await db.get('images', oldId);
      if (!img) continue;
      const copyId = uid('img_');
      await db.put('images', { ...img, id: copyId });
      imageMap.set(oldId, copyId);
    }
  }
  const msgs = source.map((m) => {
    const rec = { ...clone(m), id: uid('m_'), chatId: newChatId };
    if (Array.isArray(rec.images)) {
      rec.images = rec.images.map((oldId) => imageMap.get(oldId)).filter(Boolean);
    }
    if (Array.isArray(rec.trace)) {
      rec.trace = rec.trace.map((t) => (t?.imageId ? { ...t, imageId: imageMap.get(t.imageId) || null } : t));
    }
    return rec;
  });
  for (const m of msgs) await db.put('messages', m);
  return msgs;
}
// «Сохранить чат»: независимая корневая копия всего чата для экспериментов.
// Оригинал не меняется; у копии своя переписка, цепочка и картинки.
export async function duplicateChat(chatId) {
  const source = getChat(chatId);
  if (!source) throw new Error('Чат не найден');
  const sourceMsgs = await loadMessages(chatId);
  const newId = uid('c_');
  const now = Date.now();

  let newChainId = null;
  const sourceChain = chainForChat(chatId);
  if (sourceChain) {
    const copy = clone(sourceChain);
    copy.id = uid('ch_');
    copy.chatId = newId;
    await saveChain(copy);
    newChainId = copy.id;
  }

  const msgs = await copyMessagesForNewChat(sourceMsgs, newId);
  S.messages.set(newId, msgs);

  const base = String(source.title || '').trim() || 'Чат';
  const used = new Set(S.chats.map((c) => c.title || ''));
  let title = `${base} (копия)`;
  let n = 2;
  while (used.has(title)) title = `${base} (копия ${n++})`;
  const last = msgs[msgs.length - 1];
  const newChat = {
    ...source,
    id: newId,
    title,
    parentId: null,
    folderId: source.folderId || null,
    blockIds: [...(source.blockIds || [])],
    chainId: newChainId,
    createdAt: now,
    updatedAt: now,
    preview: source.preview || (last?.content || '').slice(0, 120),
  };
  await saveChat(newChat);
  if (msgs.length) emit('messages', newId);
  return newChat;
}
export async function touchChat(id, patch = {}) {
  const c = getChat(id);
  if (!c) return;
  await saveChat({ ...c, ...patch, updatedAt: Date.now() });
}

// ---------- Сообщения ----------
export async function loadMessages(chatId) {
  if (S.messages.has(chatId)) return S.messages.get(chatId);
  const list = await db.byIndex('messages', 'chatId', chatId);
  list.sort((a, b) => a.createdAt - b.createdAt);
  S.messages.set(chatId, list);
  return list;
}
export function messagesOf(chatId) {
  return S.messages.get(chatId) || [];
}
export async function addMessage(msg) {
  const rec = {
    id: msg.id || uid('m_'),
    createdAt: msg.createdAt || Date.now(),
    role: 'user',
    content: '',
    ...msg,
  };
  await db.put('messages', rec);
  const list = S.messages.get(rec.chatId) || [];
  list.push(rec);
  list.sort((a, b) => a.createdAt - b.createdAt);
  S.messages.set(rec.chatId, list);
  const chat = getChat(rec.chatId);
  if (chat) {
    const preview = rec.role === 'user' ? rec.content : chat.preview;
    await saveChat({ ...chat, preview: (preview || '').slice(0, 120), updatedAt: Date.now() });
  }
  emit('messages', rec.chatId);
  return rec;
}
export async function updateMessage(id, chatId, patch) {
  const list = S.messages.get(chatId) || [];
  const i = list.findIndex((m) => m.id === id);
  if (i < 0) return null;
  const rec = { ...list[i], ...patch };
  await db.put('messages', rec);
  list[i] = rec;
  emit('messages', chatId);
  return rec;
}
export async function removeMessage(id, chatId) {
  const list = S.messages.get(chatId) || [];
  const m = list.find((x) => x.id === id);
  if (m?.images) for (const imgId of m.images) await db.del('images', imgId).catch(() => {});
  await db.del('messages', id);
  S.messages.set(
    chatId,
    list.filter((x) => x.id !== id)
  );
  emit('messages', chatId);
}
export async function clearChatMessages(chatId) {
  const msgs = S.messages.get(chatId) || [];
  await db.delMany('messages', msgs.map((m) => m.id));
  S.messages.set(chatId, []);
  emit('messages', chatId);
}

// ---------- Блоки ----------
export async function saveBlock(block) {
  const prev = S.blocks.find((b) => b.id === block.id);
  const rec = { ...block, id: block.id || uid('b_'), updatedAt: Date.now() };
  if (!rec.code) rec.code = nextCode('1', S.blocks.map((b) => b.code));
  await db.put('blocks', rec);
  const i = S.blocks.findIndex((b) => b.id === rec.id);
  if (i >= 0) S.blocks[i] = rec;
  else S.blocks.push(rec);
  S.blocks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  if (prev && prev.code && prev.code !== rec.code) await replaceSourceCode(prev.code, rec.code);
  emit('blocks');
  return rec;
}
export async function removeBlock(id) {
  await db.del('blocks', id);
  S.blocks = S.blocks.filter((b) => b.id !== id);
  for (const c of S.chats.filter((ch) => (ch.blockIds || []).includes(id))) {
    await saveChat({ ...c, blockIds: c.blockIds.filter((x) => x !== id) });
  }
  emit('blocks');
}

// ---------- Блокноты ----------
export async function saveNotebook(nb) {
  const prev = S.notebooks.find((n) => n.id === nb.id);
  const rec = { ...nb, id: nb.id || uid('n_') };
  if (!rec.code) rec.code = nextCode('2', S.notebooks.map((n) => n.code));
  await db.put('notebooks', rec);
  const i = S.notebooks.findIndex((n) => n.id === rec.id);
  if (i >= 0) S.notebooks[i] = rec;
  else S.notebooks.push(rec);
  S.notebooks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  if (prev && prev.code && prev.code !== rec.code) await replaceSourceCode(prev.code, rec.code);
  emit('notebooks');
  return rec;
}
export async function removeNotebook(id) {
  const entries = S.notes.filter((n) => n.notebookId === id);
  await db.delMany('notes', entries.map((e) => e.id));
  S.notes = S.notes.filter((n) => n.notebookId !== id);
  await db.del('notebooks', id);
  S.notebooks = S.notebooks.filter((n) => n.id !== id);
  emit('notebooks');
  emit('notes');
}
export async function ensureNotebook(name) {
  const found = S.notebooks.find((n) => n.name.toLowerCase() === name.toLowerCase());
  if (found) return found.id;
  const nb = await saveNotebook({ name });
  return nb.id;
}
export function notesOf(notebookId) {
  return S.notes.filter((n) => n.notebookId === notebookId).sort((a, b) => a.createdAt - b.createdAt);
}
export async function saveNote(note) {
  const rec = { ...note, id: note.id || uid('e_'), updatedAt: Date.now() };
  if (!rec.createdAt) rec.createdAt = Date.now();
  await db.put('notes', rec);
  const i = S.notes.findIndex((n) => n.id === rec.id);
  if (i >= 0) S.notes[i] = rec;
  else S.notes.push(rec);
  emit('notes', rec.notebookId);
  return rec;
}
export async function removeNote(id) {
  const n = S.notes.find((x) => x.id === id);
  await db.del('notes', id);
  S.notes = S.notes.filter((x) => x.id !== id);
  emit('notes', n?.notebookId);
}

// ---------- Цепочки ----------
export function chainForChat(chatId) {
  return S.chains.find((c) => c.chatId === chatId) || null;
}
export async function saveChain(chain) {
  const rec = { ...chain, id: chain.id || uid('ch_'), updatedAt: Date.now(), v17Migrated: true };
  await db.put('chains', rec);
  const i = S.chains.findIndex((c) => c.id === rec.id);
  if (i >= 0) S.chains[i] = rec;
  else S.chains.push(rec);
  emit('chains', rec);
  return rec;
}
export async function removeChain(id) {
  await db.del('chains', id);
  S.chains = S.chains.filter((c) => c.id !== id);
  emit('chains');
}

export async function importReplace(dump) {
  await db.importAll(dump, { replace: true });
  S.messages.clear();
  await boot();
  emit('chats');
  emit('keys');
  emit('blocks');
  emit('notebooks');
  emit('chains');
  emit('settings');
}
