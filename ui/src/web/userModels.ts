// "My models" of the hosted web app: SPICE model files the user brings (file picker, drop, or a folder they point at) are kept
// in this browser only (IndexedDB "betterspice-models"). Nothing is uploaded and the files are not part of the app, so the
// open-licence rule that decides what the web app ships does not apply to them: they are the user's own copies.
//
// Kept per file: its name, size, a SHA-256 hash, every .SUBCKT (name, nodes) and .MODEL (name, type, parameters) found, and
// whether it is encrypted. A file added by hand keeps its text too (a Blob, so a 20 MB file does not sit in the list); a file
// indexed from a folder keeps no copy, only what was read from it and the folder's handle (Chromium's showDirectoryPicker).
import { signal, computed } from '@preact/signals';
import { tr, trf } from '@/i18n/tr';
import { LIMITS, parseModelFile, type ParsedModel, type ParsedSubckt } from './modelParse';

export const MODEL_EXT = /\.(lib|mod|sub|subckt|cir|inc|sp|spi|spice|txt|ckt|cki|model|mdl)$/i;
/** accept= of the file pickers */
export const MODEL_ACCEPT = '.lib,.mod,.sub,.subckt,.cir,.inc,.sp,.spi,.spice,.txt,.ckt,.cki,.model,.mdl';

export interface ModelFile {
  /** "f:<hash>" for a file added by hand, "d:<folder id>:<path>" for one indexed from a folder */
  id: string;
  name: string;
  size: number;
  /** SHA-256 (hex) of the bytes */
  hash: string;
  kind: 'file' | 'folder';
  /** folder files: the folder id and the path inside it */
  folder?: string;
  path?: string;
  modified?: number;
  added: number;
  encrypted: boolean;
  subckts: ParsedSubckt[];
  models: ParsedModel[];
  globals: Record<string, string>;
  /** things the reader should know (long lines cut, ...) */
  notes: string[];
}
export interface FolderInfo { id: string; name: string; added: number; files: number; scanned: number }
export type FolderState = 'ok' | 'ask' | 'scanning' | 'gone';

/** One entry of the library list: a model card or a subcircuit of a file. */
export interface ModelEntry {
  key: string;
  kind: 'model' | 'subckt';
  name: string;
  /** model cards: D, NPN, NMOS, ... ; subcircuits: 'SUBCKT' */
  type: string;
  file: ModelFile;
  nodes?: string[];
  params?: Record<string, string>;
  encrypted: boolean;
}

export const userFiles = signal<ModelFile[]>([]);
export const userFolders = signal<FolderInfo[]>([]);
export const folderState = signal<Record<string, FolderState>>({});
export const userModelsReady = signal(false);
/** The last thing the importer did, in words (shown in the section and as a toast). */
export const importNote = signal('');

export const storedBytes = computed(() => userFiles.value.reduce((a, f) => a + (f.kind === 'file' ? f.size : 0), 0));
export const indexedBytes = computed(() => userFiles.value.reduce((a, f) => a + (f.kind === 'folder' ? f.size : 0), 0));

/** Every entry of every file, encrypted ones included (the library says what each can do). Inner models of a subcircuit
 *  (defined inside it) are not listed on their own: they cannot be used without it. */
export const userEntries = computed<ModelEntry[]>(() => {
  const out: ModelEntry[] = [];
  for (const f of userFiles.value) {
    for (const s of f.subckts) if (!s.in) out.push({ key: `${f.id}|s|${s.name}`, kind: 'subckt', name: s.name, type: 'SUBCKT', file: f, nodes: s.nodes, encrypted: !!s.encrypted || (f.encrypted && !f.subckts.some(x => x.encrypted)) });
    for (const m of f.models) if (!m.in) out.push({ key: `${f.id}|m|${m.name}`, kind: 'model', name: m.name, type: m.type, file: f, params: m.params, encrypted: false });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return out;
});
export const entryCount = computed(() => userEntries.value.length);

/* ------------------------------------------------------------ storage (IndexedDB) */
const DB = 'betterspice-models';
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('IndexedDB is not available in this browser')); return; }
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('files', { keyPath: 'id' }); d.createObjectStore('text', { keyPath: 'id' }); d.createObjectStore('folders', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(new Error(`Cannot open the models database: ${r.error?.message || 'unknown error'}`)); };
  }));
}
function tx<T>(stores: string | string[], mode: IDBTransactionMode, f: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  return db().then(d => new Promise<T | undefined>((res, rej) => {
    const t = d.transaction(stores, mode);
    const q = f(t);
    t.oncomplete = () => res(q ? (q.result as T) : undefined);
    t.onerror = () => rej(t.error ?? new Error('database error'));
    t.onabort = () => rej(t.error ?? new Error('The browser refused to store the file (is the storage full?)'));
  }));
}
const getAll = <T>(store: string) => tx<T[]>(store, 'readonly', t => t.objectStore(store).getAll()).then(x => x ?? []);

/** Read the saved files and folders (once at start-up; again to refresh). */
export async function loadUserModels(): Promise<void> {
  try {
    const files = await getAll<ModelFile>('files');
    const folders = await getAll<FolderInfo>('folders');
    userFiles.value = files.sort((a, b) => a.name.localeCompare(b.name));
    userFolders.value = folders.sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    importNote.value = trf('The saved models could not be read: {error}', { error: e instanceof Error ? e.message : String(e) });
  }
  userModelsReady.value = true;
}

/** The kept text of a file added by hand, or the text re-read from its folder (needs the folder's permission). */
export async function modelText(f: ModelFile): Promise<string | null> {
  try {
    if (f.kind === 'file') {
      const row = await tx<{ id: string; blob: Blob }>('text', 'readonly', t => t.objectStore('text').get(f.id));
      return row ? await row.blob.text() : null;
    }
    const h = await folderHandle(f.folder!);
    if (!h || (await h.queryPermission?.({ mode: 'read' })) !== 'granted') return null;
    let d: any = h;
    const parts = (f.path ?? f.name).split('/');
    for (let i = 0; i < parts.length - 1; i++) d = await d.getDirectoryHandle(parts[i]);
    const fh = await d.getFileHandle(parts[parts.length - 1]);
    return await (await fh.getFile()).text();
  } catch { return null; }
}

/* ------------------------------------------------------------ reading one file */
async function sha256(buf: ArrayBuffer, text: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { /* an insecure page has no subtle: fall through */ }
  // no SubtleCrypto (a page not served over https or localhost): a 64-bit FNV-1a of the text, enough to tell two files apart
  let a = 0x811c9dc5, b = 0x84222325;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ (c >> 3), 0x01000193) >>> 0; }
  return 'fnv' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

export type Outcome = { name: string; status: 'added' | 'duplicate' | 'refused'; message: string; models: number; subckts: number };

/** Words for a size ("1.4 MB"). */
export const sizeText = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : trf('{count} bytes', { count: n }));

interface Read { text: string; hash: string; file: Omit<ModelFile, 'id' | 'kind' | 'added'> | null; refusal?: string }
async function readOne(f: File): Promise<Read> {
  const none = (refusal: string): Read => ({ text: '', hash: '', file: null, refusal });
  if (f.size > LIMITS.fileBytes) return none(trf('{name} is {size}. Files over {limit} are not read. Split the file, or point the app at the folder it is in.', { name: f.name, size: sizeText(f.size), limit: sizeText(LIMITS.fileBytes) }));
  if (f.size === 0) return none(trf('{name} is empty.', { name: f.name }));
  const buf = await f.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(4096, buf.byteLength));
  if (head.includes(0)) return none(trf('{name} is not a text file.', { name: f.name }));
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  const r = parseModelFile(text);
  if (r.tooMany) return none(trf('{name} holds more than {count} models. Files with more are not read. Split it into smaller files.', { name: f.name, count: LIMITS.models.toLocaleString('en-US') }));
  if (r.timedOut) return none(trf('{name} could not be read in {seconds} seconds, so it was left out. It may not be a SPICE model file.', { name: f.name, seconds: Math.round(LIMITS.parseMs / 1000) }));
  if (!r.models.length && !r.subckts.length) return none(trf('{name} has no .MODEL or .SUBCKT card, so there is nothing to list from it.', { name: f.name }));
  const hash = await sha256(buf, text);
  const notes: string[] = [];
  if (r.longLines) notes.push(r.longLines === 1
    ? trf('{count} very long line was read only in part', { count: r.longLines })
    : trf('{count} very long lines were read only in part', { count: r.longLines }));
  return { text, hash, file: { name: f.name, size: f.size, hash, modified: f.lastModified, encrypted: r.encrypted, subckts: r.subckts, models: r.models, globals: { ...r.globals }, notes } };
}

/** Add files the user chose or dropped. Refusals are returned with their reason, never thrown. */
export async function importFiles(files: File[]): Promise<Outcome[]> {
  const out: Outcome[] = [];
  let total = storedBytes.peek();
  for (const f of files) {
    try {
      if (!MODEL_EXT.test(f.name)) { out.push({ name: f.name, status: 'refused', message: trf('{name} is not a model file (.lib .mod .sub .cir .inc .sp .txt).', { name: f.name }), models: 0, subckts: 0 }); continue; }
      if (total + f.size > LIMITS.totalBytes) { out.push({ name: f.name, status: 'refused', message: trf('{name} would take the stored models over {limit}. Remove some first, or open the folder instead of copying the files.', { name: f.name, limit: sizeText(LIMITS.totalBytes) }), models: 0, subckts: 0 }); continue; }
      const r = await readOne(f);
      if (!r.file) { out.push({ name: f.name, status: 'refused', message: r.refusal!, models: 0, subckts: 0 }); continue; }
      const id = 'f:' + r.hash;
      const have = userFiles.peek().find(x => x.id === id);
      if (have) {
        const message = have.name !== f.name
          ? trf('{name} is already in My models as {existing}.', { name: f.name, existing: have.name })
          : trf('{name} is already in My models.', { name: f.name });
        out.push({ name: f.name, status: 'duplicate', message, models: r.file.models.length, subckts: r.file.subckts.length });
        continue;
      }
      const rec: ModelFile = { ...r.file, id, kind: 'file', added: Date.now() };
      await tx(['files', 'text'], 'readwrite', t => { t.objectStore('files').put(rec); t.objectStore('text').put({ id, blob: new Blob([r.text], { type: 'text/plain' }) }); });
      total += f.size;
      userFiles.value = [...userFiles.peek(), rec].sort((a, b) => a.name.localeCompare(b.name));
      out.push({ name: f.name, status: 'added', message: summaryOf(rec), models: rec.models.length, subckts: rec.subckts.length });
    } catch (e) {
      out.push({ name: f.name, status: 'refused', message: trf('{name} could not be stored: {error}', { name: f.name, error: e instanceof Error ? e.message : String(e) }), models: 0, subckts: 0 });
    }
  }
  importNote.value = reportText(out);
  return out;
}

const plural = (n: number, w: string) => trf(n === 1 ? `{count} ${w}` : `{count} ${w}s`, { count: n });
export function summaryOf(f: Pick<ModelFile, 'name' | 'models' | 'subckts' | 'encrypted'>): string {
  const cards = f.models.length ? plural(f.models.filter(m => !m.in).length || f.models.length, 'model card') : '';
  const subckts = f.subckts.length ? plural(f.subckts.length, 'subcircuit') : '';
  const bits = cards && subckts ? trf('{cards} and {subcircuits}', { cards, subcircuits: subckts }) : cards || subckts;
  return trf('{name}: {summary}{encrypted}.', { name: f.name, summary: bits, encrypted: f.encrypted ? tr(', encrypted') : '' });
}
export function reportText(out: Outcome[]): string {
  const ok = out.filter(o => o.status === 'added');
  const rest = out.filter(o => o.status !== 'added');
  const parts: string[] = [];
  if (ok.length === 1) parts.push(trf('Added {message}', { message: ok[0].message }));
  else if (ok.length > 1) {
    const entries = ok.reduce((a, o) => a + o.models + o.subckts, 0);
    const entryText = entries === 1 ? trf('{count} entry', { count: entries }) : trf('{count} entries', { count: entries });
    parts.push(trf('Added {files} ({entries}).', { files: plural(ok.length, 'file'), entries: entryText }));
  }
  for (const o of rest.slice(0, 8)) parts.push(o.message);
  if (rest.length > 8) parts.push(trf('{count} more were not added.', { count: rest.length - 8 }));
  return parts.join(' ');
}

/* ------------------------------------------------------------ removing */
export async function removeFile(id: string): Promise<void> {
  await tx(['files', 'text'], 'readwrite', t => { t.objectStore('files').delete(id); t.objectStore('text').delete(id); });
  userFiles.value = userFiles.peek().filter(f => f.id !== id);
}
export async function removeAll(): Promise<void> {
  await tx(['files', 'text', 'folders'], 'readwrite', t => { t.objectStore('files').clear(); t.objectStore('text').clear(); t.objectStore('folders').clear(); });
  userFiles.value = []; userFolders.value = []; folderState.value = {};
  importNote.value = tr('Removed every model.');
}
export async function removeFolder(id: string): Promise<void> {
  const mine = userFiles.peek().filter(f => f.folder === id).map(f => f.id);
  await tx(['files', 'folders'], 'readwrite', t => { for (const k of mine) t.objectStore('files').delete(k); t.objectStore('folders').delete(id); });
  userFiles.value = userFiles.peek().filter(f => f.folder !== id);
  userFolders.value = userFolders.peek().filter(f => f.id !== id);
  const s = { ...folderState.peek() }; delete s[id]; folderState.value = s;
}

/* ------------------------------------------------------------ folders (Chromium) */
type Dir = any;
export const canPickFolder = () => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
async function folderHandle(id: string): Promise<Dir | null> {
  const row = await tx<{ id: string; handle: Dir }>('folders', 'readonly', t => t.objectStore('folders').get(id));
  return row?.handle ?? null;
}
const setState = (id: string, s: FolderState) => { folderState.value = { ...folderState.peek(), [id]: s }; };

const MAX_DEPTH = 6, MAX_FILES = 3000;
/** Index a folder: every model file in it (and its sub-folders) is read and listed; nothing is copied. */
export async function scanFolder(id: string): Promise<{ files: number; skipped: number; message: string }> {
  const h = await folderHandle(id);
  if (!h) { setState(id, 'gone'); return { files: 0, skipped: 0, message: tr('The folder is no longer there.') }; }
  setState(id, 'scanning');
  const old = new Map(userFiles.peek().filter(f => f.folder === id).map(f => [f.path!, f]));
  const found: ModelFile[] = [];
  let skipped = 0, seen = 0;
  const walk = async (dir: Dir, prefix: string, depth: number): Promise<void> => {
    for await (const e of dir.values()) {
      if (seen >= MAX_FILES) { skipped++; continue; }
      if (e.kind === 'directory') { if (depth < MAX_DEPTH && !e.name.startsWith('.')) await walk(e, prefix + e.name + '/', depth + 1); continue; }
      if (!MODEL_EXT.test(e.name)) continue;
      seen++;
      const path = prefix + e.name;
      try {
        const f: File = await e.getFile();
        const before = old.get(path);
        if (before && before.size === f.size && before.modified === f.lastModified) { found.push(before); continue; }
        const r = await readOne(f);
        if (!r.file) { skipped++; continue; }
        found.push({ ...r.file, id: `d:${id}:${path}`, kind: 'folder', folder: id, path, added: Date.now() });
      } catch { skipped++; }
    }
  };
  try { await walk(h, '', 0); } catch (e) { setState(id, 'ask'); return { files: 0, skipped, message: trf('The folder could not be read: {error}', { error: e instanceof Error ? e.message : String(e) }) }; }
  await tx(['files', 'folders'], 'readwrite', t => {
    const fs = t.objectStore('files');
    for (const k of old.values()) fs.delete(k.id);
    for (const f of found) fs.put(f);
    const info: FolderInfo = { id, name: h.name, added: userFolders.peek().find(x => x.id === id)?.added ?? Date.now(), files: found.length, scanned: Date.now() };
    t.objectStore('folders').put({ ...info, handle: h });
  });
  userFiles.value = [...userFiles.peek().filter(f => f.folder !== id), ...found].sort((a, b) => a.name.localeCompare(b.name));
  userFolders.value = [...userFolders.peek().filter(x => x.id !== id), { id, name: h.name, added: userFolders.peek().find(x => x.id === id)?.added ?? Date.now(), files: found.length, scanned: Date.now() }].sort((a, b) => a.name.localeCompare(b.name));
  setState(id, 'ok');
  const entries = found.reduce((a, f) => a + f.models.length + f.subckts.length, 0);
  const params = { files: plural(found.length, 'file'), count: entries.toLocaleString('en-US'), name: h.name, skipped };
  const message = skipped
    ? trf('Indexed {files} ({count} entries) in {name}, {skipped} left out. Nothing was copied.', params)
    : trf('Indexed {files} ({count} entries) in {name}. Nothing was copied.', params);
  return { files: found.length, skipped, message };
}

/** Chromium: choose a folder, remember its handle, index it. Throws AbortError text as a null result when cancelled. */
export async function openModelFolder(): Promise<string | null> {
  const pick = (globalThis as { showDirectoryPicker?: (o: unknown) => Promise<Dir> }).showDirectoryPicker;
  if (!pick) return null;
  let h: Dir;
  try { h = await pick({ id: 'bs-models', mode: 'read' }); } catch (e) { if ((e as Error)?.name === 'AbortError') return null; throw e; }
  // the same folder again (isSameEntry) is indexed again, not twice
  let id = '';
  for (const fo of userFolders.peek()) { const old = await folderHandle(fo.id); if (old && (await old.isSameEntry?.(h))) { id = fo.id; break; } }
  if (!id) id = 'dir' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await tx('folders', 'readwrite', t => { t.objectStore('folders').put({ id, name: h.name, added: Date.now(), files: 0, scanned: 0, handle: h }); });
  if (!userFolders.peek().some(x => x.id === id)) userFolders.value = [...userFolders.peek(), { id, name: h.name, added: Date.now(), files: 0, scanned: 0 }];
  const r = await scanFolder(id);
  importNote.value = r.message;
  return r.message;
}

/** At start-up: a folder whose permission is still granted is indexed again quietly; the others wait for a click (the
 *  browser only asks for permission in answer to one). */
export async function checkFolders(): Promise<void> {
  for (const fo of userFolders.peek()) {
    try {
      const h = await folderHandle(fo.id);
      if (!h) { setState(fo.id, 'gone'); continue; }
      const p = await h.queryPermission?.({ mode: 'read' });
      if (p === 'granted') void scanFolder(fo.id); else setState(fo.id, 'ask');
    } catch { setState(fo.id, 'ask'); }
  }
}
/** The click that asks for the folder's permission again, then indexes it. */
export async function reconnectFolder(id: string): Promise<string> {
  const h = await folderHandle(id);
  if (!h) { setState(id, 'gone'); return tr('The folder is no longer there. Remove it and open it again.'); }
  const p = await h.requestPermission?.({ mode: 'read' });
  if (p !== 'granted') { setState(id, 'ask'); return tr('Permission was not given, so the folder is listed from its last index.'); }
  const r = await scanFolder(id);
  importNote.value = r.message;
  return r.message;
}

/** Files from <input type=file multiple> (every browser; Chromium too, when the user prefers it). */
export function pickModelFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const i = document.createElement('input');
    i.type = 'file'; i.multiple = true; i.accept = MODEL_ACCEPT;
    i.setAttribute('data-model-input', '');
    i.style.display = 'none';
    document.body.appendChild(i);
    let done = false;
    const end = (fl: File[]) => { if (done) return; done = true; i.remove(); resolve(fl); };
    i.onchange = () => end([...(i.files ?? [])]);
    i.addEventListener('cancel', () => end([]));
    i.click();
  });
}

/** Entries whose name, type or file name contain every word of the query. */
export function searchEntries(q: string, list: ModelEntry[] = userEntries.value): ModelEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter(e => { const hay = `${e.name} ${e.type} ${e.file.name} ${e.kind === 'subckt' ? 'subcircuit' : 'model'}`.toLowerCase(); return words.every(w => hay.includes(w)); });
}

/** Look an entry up by what a placed part remembers: file name and entry name. The first file that has it. */
export function findEntry(file: string, name: string): ModelEntry | undefined {
  const all = userEntries.peek();
  return all.find(e => e.file.name === file && e.name === name) ?? all.find(e => e.name === name);
}
