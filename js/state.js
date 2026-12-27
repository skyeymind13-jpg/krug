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
