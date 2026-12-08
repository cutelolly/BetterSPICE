// "My parts" library family: parts and symbols the user (Part Wizard, Symbol editor) or an AI agent saved, plus the
// repo parts in parts/library. Click places the part; "Edit symbol" opens the symbol editor; user items can be removed.
import { signal } from '@preact/signals';
import { useMemo } from 'preact/hooks';
import { userParts, userLibReady, userLibLocation, placeUserPart, removeUserItem, userPartSvg, type UserPart } from '@/editor/userlib';
import { activeTool, showToast, logActivity } from '@/state/ui';
import { tr, trf } from '@/i18n/tr';
import { locale } from '@/i18n/core';
import { partTypeName } from '@/panels/inspector/params';

/** 器件变体的中文名；未收录时回退全局短语或原文，避免把 via 图等其它语境下的 signal 误译。 */
const VARIANT_ZH: Record<string, string> = {
  rectifier: '整流', signal: '小信号', fast: '快速', slow: '慢速', schottky: '肖特基', zener: '稳压',
  switching: '开关', avalanche: '雪崩', default: '默认', general: '通用', bridge: '桥式', tvs: 'TVS',
  varactor: '变容', photo: '光电', led: 'LED',
};
function variantName(variant: string): string {
  return locale.value === 'zh' ? (VARIANT_ZH[variant.toLowerCase()] ?? tr(variant)) : variant;
}

/**
 * 将用户器件加载错误中的英文说明译成中文，动态值与文件名保持原样。
 *
 * 背景/约束：错误文本由 symbol/bspart 解析器生成并带文件名前缀，不能整句查表；
 * 这里只匹配已知的两类消息，未知错误原样返回，避免影响诊断。
 */
function localizeUserError(msg: string): string {
  if (locale.value !== 'zh' || !msg) return msg;
  const id = /id: (.*?) is not a valid symbol id\. Use lowercase letters, digits, "\."\s*, "_" and "-" \(e\.g\. "lm5116"\)/.exec(msg);
  if (id) return msg.replace(id[0], trf('id: {id} is not a valid symbol id. Use lowercase letters, digits, ".", "_" and "-" (e.g. "lm5116")', { id: id[1] }));
  const ver = /(bssym|bspart): version (.*?) is not supported\. This reader handles (1\.x|1)/.exec(msg);
  if (ver) return msg.replace(ver[0], trf('{kind}: version {version} is not supported. This reader handles {handles}', { kind: ver[1], version: ver[2], handles: ver[3] }));
  return msg;
}

/** Id of the item whose Remove button was pressed once (second press removes). */
const armed = signal<string | null>(null);

/** Opens the symbol editor: a new standalone symbol (saved to My parts), or the symbol of a library item. */
export async function openSymbolEditorFor(it?: UserPart) {
  const { openSymbolEditor } = await import('@/symbol-editor/index');
  if (!it) { openSymbolEditor({ kind: 'bssym' }); return; }
  if (it.kind === 'symbol') openSymbolEditor({ kind: 'bssym', symbol: it.data });
  else openSymbolEditor({ kind: 'bspart', bspart: it.data });
}

export function placeLibraryItem(it: UserPart) {
  if (it.error) { showToast(localizeUserError(it.error)); return; }
  activeTool.value = 'place';
  if (!placeUserPart(it.id)) { activeTool.value = 'select'; showToast(trf('{name} cannot be placed. See Diagnostics', { name: it.name })); }
}

function ItemRow({ it }: { it: UserPart }) {
  const svg = useMemo(() => userPartSvg(it.id, { width: 40, height: 28 }), [it]);
  const isArmed = armed.value === it.id;
  const sub = it.error ? localizeUserError(it.error) : [it.kind === 'symbol' ? tr('Symbol') : partTypeName(it.type ?? 'part') + (it.variant ? ' · ' + variantName(it.variant) : ''), tr(it.description ?? '')].filter(Boolean).join(' · ');
  return (
    <div class={'urow' + (it.source === 'library' ? ' lib' : '') + (it.error ? ' bad' : '')}>
      <button class="mrow vres" title={it.error ? localizeUserError(it.error) : trf('Place {name} ({file})', { name: it.name, file: it.file })} onClick={() => placeLibraryItem(it)}>
        {svg ? <span class="usym" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} /> : <span class="exi">{tr('IC')}</span>}
        <b>{it.name}</b><span class="d">{sub}</span>
      </button>
      <span class="uact">
        {it.kind === 'part' && <button class="btn2 sm" disabled={!it.data} title={it.source === 'user' ? trf('Edit {name} in the Part Wizard (Save replaces {file})', { name: it.name, file: it.file }) : trf('Open a copy of {name} in the Part Wizard (saves to My parts)', { name: it.name })}
          onClick={() => { void import('@/panels/wizard/open').then(m => m.editPartInWizard(it)); }}>{tr('Edit part')}</button>}
        <button class="btn2 sm" disabled={!!it.error && !it.data} title={trf('Edit the symbol of {name}', { name: it.name })} onClick={() => { openSymbolEditorFor(it); }}>{tr('Edit symbol')}</button>
        {it.source === 'user' && <button class={'btn2 sm' + (isArmed ? ' danger' : '')} title={isArmed ? trf('Press again to remove {file}', { file: it.file }) : trf('Remove {file} from My parts', { file: it.file })}
          onClick={() => {
            if (!isArmed) { armed.value = it.id; setTimeout(() => { if (armed.peek() === it.id) armed.value = null; }, 4000); return; }
            armed.value = null;
            removeUserItem(it.id).then(ok => { if (ok) { logActivity('user', trf('Removed {file} from My parts', { file: it.file })); showToast(trf('Removed {name}', { name: it.name })); } })
              .catch(e => showToast(trf('Could not remove {file}: {error}', { file: it.file, error: e instanceof Error ? e.message : String(e) })));
          }}>{isArmed ? tr('Confirm') : tr('Remove')}</button>}
      </span>
    </div>
  );
}

export function MyPartsBody() {
  const items = userParts.value;
  const mine = items.filter(i => i.source === 'user');
  const lib = items.filter(i => i.source === 'library');
  return (
    <div class="sub myparts">
      <div class="uhead">
        <button class="btn2 sm" onClick={() => { openSymbolEditorFor(); }}>{tr('New symbol…')}</button>
        <button class="btn2 sm" title={tr('Part Wizard: a new part (an unfinished new-part draft opens where you left it)')} onClick={() => { void import('@/panels/wizard/open').then(m => m.openNewPart()); }}>{tr('New part…')}</button>
      </div>
      <div class="subc">
        <h5><span>{tr('My parts')}</span><em class="lvl">{mine.length}</em></h5>
        {!userLibReady.value && <div class="note">{tr('Reading the parts folder…')}</div>}
        {userLibReady.value && !mine.length && <div class="note">{tr('Nothing saved yet. Parts from the Part Wizard (Save to My parts), the Symbol editor and AI agents appear here.')}</div>}
        {mine.map(it => <ItemRow key={it.id} it={it} />)}
        {userLibLocation.value && <div class="note">{tr('Stored in')} {userLibLocation.value}</div>}
      </div>
      {lib.length > 0 && <div class="subc">
        <h5><span>{tr('Part library')}</span><em class="lvl">{lib.length}</em></h5>
        {lib.map(it => <ItemRow key={it.id} it={it} />)}
      </div>}
    </div>
  );
}

export const myPartsCount = () => userParts.value.length;
