import * as db from './db.js';
import { uid, clone } from './util.js';

export const S = {
  settings: { id: 'app', defaultKeyId: null, lastExportAt: null, onboarded: false },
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
  const rec = { ...block, id: block.id || uid('b_'), updatedAt: Date.now() };
  await db.put('blocks', rec);
  const i = S.blocks.findIndex((b) => b.id === rec.id);
  if (i >= 0) S.blocks[i] = rec;
  else S.blocks.push(rec);
  S.blocks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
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
  const rec = { ...nb, id: nb.id || uid('n_') };
  await db.put('notebooks', rec);
  const i = S.notebooks.findIndex((n) => n.id === rec.id);
  if (i >= 0) S.notebooks[i] = rec;
  else S.notebooks.push(rec);
  S.notebooks.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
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
  const rec = { ...chain, id: chain.id || uid('ch_'), updatedAt: Date.now() };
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
