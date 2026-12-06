// "My models" in the library panel (hosted web app only): the user's own SPICE model files, kept in this browser.
import { useState } from 'preact/hooks';
import { showToast, logActivity } from '@/state/ui';
import { LIMITS } from './modelParse';
import {
  userFiles, userFolders, folderState, userEntries, userModelsReady, importNote, storedBytes, indexedBytes, canPickFolder, importFiles, pickModelFiles, openModelFolder,
  reconnectFolder, scanFolder, removeFile, removeFolder, removeAll, searchEntries, sizeText, MODEL_EXT, type ModelEntry,
} from './userModels';
import { entryStatus, placeEntry, openInWizard } from './userModelCards';
import './userModels.css';
import { tr, trf } from '@/i18n/tr';

/**
 * 本地化“我的模型”中的文件、模型卡和子电路数量。
 * 用途：根据英文单复数选择完整句式，再由 trf 按当前语言替换数值。
 * 背景：不能只给数量词加 tr，否则中文语序和英文复数后缀无法同时正确处理。
 * 参数：n 为非负数量；w 为可数名词的英文单数形式，例如 file、model card。
 * 返回值：已格式化的数量短语；英文使用千位分隔符，中文由对应短语表决定语序。
 * 异常：不主动抛出异常；n 不是有限数时仍按原值生成显示文本，调用方应传入有效计数。
 * 示例：plural(1, 'file') 在中文界面返回“1 个文件”，plural(2, 'file') 返回“2 个文件”。
 */
const plural = (n: number, w: string) => trf(n === 1 ? `{count} ${w}` : `{count} ${w}s`, { count: n.toLocaleString('en-US') });

/** Add files (picker or drop): the result is told in a toast and kept in the section's note. */
export async function addFiles(files: File[]) {
  if (!files.length) return;
  const out = await importFiles(files);
  const bad = out.some(o => o.status === 'refused');
  showToast(importNote.peek() || tr('Nothing was added.'), bad ? 9000 : 4000, { kind: bad ? 'warn' : 'ok' });
  logActivity('user', trf('Model files: {added} added, {skipped} not added', { added: out.filter(o => o.status === 'added').length, skipped: out.filter(o => o.status !== 'added').length }));
}

/** One entry of a file as a library row (also used by the search results). */
export function UserModelRow({ e, hl }: { e: ModelEntry; hl?: boolean }) {
  const st = entryStatus(e);
  return (
    <div class={'urow umrow ' + st.kind + (hl ? ' hl' : '')} data-user-model={e.name}>
      <button class="mrow vres" title={`${e.name}: ${tr(st.text)}`} onClick={() => { placeEntry(e); }}>
        <span class={'exi um-' + st.kind}>{e.kind === 'subckt' ? 'SC' : e.type.slice(0, 3)}</span>
        <b>{e.name}</b><span class="d">{e.kind === 'subckt' ? tr('Subcircuit') : e.type} · {e.file.name} · {tr(st.text)}</span>
      </button>
      {e.kind === 'subckt' && <span class="uact"><button class="btn2 sm" title={trf('Open the Part Wizard with {file} attached, to map {name}\'s nodes to package pins', { file: e.file.name, name: e.name })} onClick={() => { void openInWizard(e); }}>{tr('Part Wizard…')}</button></span>}
    </div>
  );
}

/** Rows of the model files and the entries under the filter; the folders and their state. */
export function MyModelsBody() {
  const [q, setQ] = useState('');
  const [armAll, setArmAll] = useState(false);
  const [more, setMore] = useState(false);
  const files = userFiles.value, entries = userEntries.value, folders = userFolders.value;
  const hits = searchEntries(q, entries);
  const cap = more ? 1000 : 120;
  const used = storedBytes.value;
  const pct = Math.min(100, (used / LIMITS.totalBytes) * 100);
  const total = files.reduce((a, f) => a + f.models.length + f.subckts.length, 0);
  const encrypted = entries.filter(e => e.encrypted).length;
  return (
    <div class="sub myparts mymodels" data-my-models
      onDragOver={e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('drop'); } }}
      onDragLeave={e => (e.currentTarget as HTMLElement).classList.remove('drop')}
      onDrop={e => {
        const el = e.currentTarget as HTMLElement;
        el.classList.remove('drop');
        const fl = [...(e.dataTransfer?.files ?? [])];
        if (!fl.length) return;
        e.preventDefault(); e.stopPropagation();
        void addFiles(fl);
      }}>
      <div class="uhead">
        <button class="btn2 sm pri" data-import-models title={tr('Add model files (.lib .mod .sub .cir .inc .sp .txt). They are kept in this browser only. Nothing is uploaded.')} onClick={async () => { await addFiles(await pickModelFiles()); }}>{tr('Import model files…')}</button>
        {canPickFolder() && <button class="btn2 sm" data-open-model-folder title={tr('Pick a folder of model files. They are indexed in place, nothing is copied.')} onClick={async () => {
          try { const m = await openModelFolder(); if (m) showToast(m, 5000, { kind: 'ok' }); } catch (x) { showToast(trf('The folder could not be opened: {error}', { error: x instanceof Error ? x.message : String(x) }), 7000, { kind: 'warn' }); }
        }}>{tr('Open a model folder…')}</button>}
      </div>
      <div class="subc">
        <h5><span>{tr('My models')}</span><em class="lvl">{entries.length.toLocaleString('en-US')}</em><span class="sn" data-models-size>{plural(files.length, 'file')} · {sizeText(used)} {tr('of')} {sizeText(LIMITS.totalBytes)} {tr('kept in this browser')}{indexedBytes.value ? trf(' · {size} indexed in place', { size: sizeText(indexedBytes.value) }) : ''}</span></h5>
        <div class="um-meter" role="img" aria-label={trf('{percent} percent of the {total} used', { percent: Math.round(pct), total: sizeText(LIMITS.totalBytes) })}><i style={{ width: pct + '%' }} /></div>
        {!userModelsReady.value && <div class="note">{tr('Reading the saved models…')}</div>}
        {userModelsReady.value && !files.length && <div class="note" data-models-empty>{tr('Your own SPICE model files go here. Drop .lib .mod .sub .cir .inc .sp or .txt files on this section, or use Import. They stay in this browser, nothing is uploaded, and the web app never shows them to anyone else.')}{!canPickFolder() ? tr(' Your browser can pick several files at once. Folder indexing needs Chrome or Edge.') : ''}</div>}
        {importNote.value && <div class="note" data-import-note role="status">{importNote.value}</div>}
        {folders.map(f => {
          const s = folderState.value[f.id];
          return (
            <div class="note umfolder" key={f.id} data-model-folder={f.name}>
              <b>{f.name}</b> {tr('· folder ·')} {plural(f.files, 'file')} {tr('indexed in place')}{s === 'scanning' ? tr(' · reading…') : ''}{s === 'gone' ? tr(' · not found') : ''}
              <span class="uact">
                {s === 'ask' && <button class="btn2 sm pri" data-reconnect-folder title={tr('The browser asks again for permission to read the folder, once per visit')} onClick={async () => { showToast(await reconnectFolder(f.id), 5000); }}>{tr('Allow again')}</button>}
                {s === 'ok' && <button class="btn2 sm" onClick={async () => { showToast((await scanFolder(f.id)).message, 5000); }}>{tr('Rescan')}</button>}
                <button class="btn2 sm" title={trf('Forget {name} and the models listed from it. The files are not touched.', { name: f.name })} onClick={() => { void removeFolder(f.id).then(() => showToast(trf('Forgot {name}', { name: f.name }))); }}>{tr('Forget')}</button>
              </span>
              {s === 'ask' && <div class="d">{tr('Listed from its last index. Press Allow again to read the folder.')}</div>}
            </div>
          );
        })}
        {files.length > 0 && <>
          <div class="um-filter"><input class="input" placeholder={trf('Filter {count} models', { count: total.toLocaleString('en-US') })} aria-label={tr('Filter my models')} value={q} onInput={e => setQ((e.currentTarget as HTMLInputElement).value)} /></div>
          {hits.slice(0, cap).map(e => <UserModelRow key={e.key} e={e} />)}
          {hits.length > cap && <div class="note">{(hits.length - cap).toLocaleString('en-US')} {tr('more.')} {more ? tr('Narrow the filter to see them.') : <button class="more" onClick={() => setMore(true)}>{tr('Show more')}</button>}</div>}
          {!hits.length && <div class="note">{tr('No model in your files matches “')}{q}”.</div>}
          {encrypted > 0 && <div class="note">{plural(encrypted, 'encrypted PSpice model')}{tr(': desktop app only.')}</div>}
          <h5 class="um-files"><span>{tr('Files')}</span><em class="lvl">{files.length}</em></h5>
          {files.map(f => (
            <div class="urow umfile" key={f.id} data-model-file={f.name}>
              <span class="mrow vres um-file" title={`${f.name} · ${sizeText(f.size)} · SHA-256 ${f.hash.slice(0, 16)}…`}>
                <b>{f.name}</b><span class="d">{sizeText(f.size)} · {plural(f.models.filter(m => !m.in).length, 'model card')} · {plural(f.subckts.length, 'subcircuit')}{f.encrypted ? tr(' · encrypted') : ''}{f.kind === 'folder' ? ` · ${f.path}` : ''}{f.notes.length ? ' · ' + f.notes.join(', ') : ''}</span>
              </span>
              {f.kind === 'file' && <span class="uact"><button class="btn2 sm" title={trf('Remove {name} from this browser', { name: f.name })} onClick={() => { void removeFile(f.id).then(() => showToast(trf('Removed {name}', { name: f.name }))); }}>{tr('Remove')}</button></span>}
            </div>
          ))}
          <div class="uhead"><button class={'btn2 sm' + (armAll ? ' danger' : '')} data-remove-all title={tr('Remove every model file and folder from this browser')} onClick={() => {
            if (!armAll) { setArmAll(true); setTimeout(() => setArmAll(false), 4000); return; }
            setArmAll(false); void removeAll().then(() => showToast(tr('Removed every model from this browser')));
          }}>{armAll ? tr('Press again to remove all') : tr('Remove all')}</button></div>
        </>}
        {files.length === 0 && folders.length > 0 && <div class="uhead"><button class="btn2 sm" onClick={() => { void removeAll(); }}>{tr('Remove all')}</button></div>}
      </div>
    </div>
  );
}

export const isModelFile = (name: string) => MODEL_EXT.test(name);
