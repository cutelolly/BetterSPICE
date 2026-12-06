// Examples mega-menu (menu Examples / key E): categories with counts, search, thumbnails, Enter opens in a new tab.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { closeDialog } from '@/state/ui';
import { Icon } from '@/shell/icons';
import { examples, categories, loadExamples, openExample, type ExampleEntry } from './data';
import { exCategory, exQuery } from './state';
import { Thumb } from './thumbs';
import { IS_WEB_APP } from '@/web/mode';
import { MSG_VENDOR_MISSING } from '@/web/vendorModels';
import { t, locale } from '@/i18n';
import { exampleCategoryName, exampleDescription, exampleDisplayName, exampleSearchText } from '@/i18n/exampleText';

const firstSentence = (s: string) => { const m = /^(.+?[.;:])(\s|$)/.exec(s); return m ? m[1].replace(/[;:]$/, '') : s; };

export function Examples() {
  useEffect(() => { loadExamples(); }, []);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState(0);
  // the last search is kept; selected, so typing starts a new one (it used to append: "rc lowvoltage divider")
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const cats = categories.value;
  const cat = exCategory.value ?? cats[0]?.name ?? null;
  const q = exQuery.value.trim().toLowerCase();
  const list = useMemo<ExampleEntry[]>(() => {
    // every word has to be in the name, description or category, in any order ("regulator buck", "op amp filter" found nothing
    // as one phrase while a dozen examples had all the words)
    if (q) { const words = q.split(/\s+/); return examples.value.filter(e => { const text = exampleSearchText(e).toLowerCase(); return words.every(w => text.includes(w)); }); }
    return examples.value.filter(e => e.category === cat);
  }, [q, cat, examples.value, locale.value]);
  useEffect(() => { setSel(0); }, [q, cat]);
  // while searching, each category counts its matches (the totals did not change as you typed)
  const hits = useMemo(() => {
    if (!q) return null;
    const n = new Map<string, number>();
    for (const e of list) n.set(e.category, (n.get(e.category) ?? 0) + 1);
    return n;
  }, [q, list]);
  useEffect(() => { listRef.current?.querySelector('.ex-item.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(list.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(0, s - 1)); }
    else if (e.key === 'ArrowRight' && !q) { e.preventDefault(); const i = cats.findIndex(c => c.name === cat); exCategory.value = cats[Math.min(cats.length - 1, i + 1)]?.name ?? cat; }
    else if (e.key === 'ArrowLeft' && !q) { e.preventDefault(); const i = cats.findIndex(c => c.name === cat); exCategory.value = cats[Math.max(0, i - 1)]?.name ?? cat; }
    else if (e.key === 'Enter' && list[sel]) { e.preventDefault(); openExample(list[sel], e.shiftKey); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDialog(); }
  };

  return (
    <div class="ex-back" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="ex" role="dialog" aria-label={t('examples.title')} onKeyDown={onKey}>
        <div class="ex-h">
          <b>{t('examples.title')}</b>
          <label class="srch"><Icon name="search" size={18} />
            <input ref={input} placeholder={t('examples.search', { count: examples.value.length })} aria-label={t('examples.searchLabel')} value={exQuery.value}
              onInput={e => { exQuery.value = (e.currentTarget as HTMLInputElement).value; }} />
          </label>
        </div>
        <div class="ex-cats" role="tablist" aria-label={t('examples.categories')}>
          {cats.map(c => (
            <button key={c.name} role="tab" aria-selected={!q && c.name === cat} class={!q && c.name === cat ? 'on' : ''}
              onClick={() => { exCategory.value = c.name; exQuery.value = ''; input.current?.focus(); }}>
              <span>{exampleCategoryName(c.name)}</span><em>{hits ? hits.get(c.name) ?? 0 : c.count}</em>
            </button>
          ))}
        </div>
        <div class="ex-list" ref={listRef} role="listbox" aria-label={t('examples.title')}>
          {list.map((e, i) => {
            const displayName = exampleDisplayName(e);
            const displayDescription = exampleDescription(e);
            return (
            <button key={e.path} role="option" aria-selected={i === sel} class={'ex-item' + (i === sel ? ' on' : '')}
              onMouseMove={() => setSel(i)} onClick={ev => openExample(e, ev.shiftKey)} title={displayDescription}>
              <Thumb e={e} /><b>{displayName}{(e.tags?.includes('vendor-models') || e.needsVendor) && (IS_WEB_APP
              ? <i class="ex-tag" data-ex-vendor title={MSG_VENDOR_MISSING}>{t('examples.needsVendor')}</i>
              : <i class="ex-tag" title={t('examples.needsLibraryTip')}>{t('examples.needsLibrary')}</i>)}</b><span>{firstSentence(displayDescription)}</span>
            </button>
            );
          })}
          {list.length === 0 && <div class="ex-none">{t('examples.none', { q: exQuery.value })}</div>}
        </div>
        <div class="ex-f"><span>{q ? `${t('examples.resultCount', { count: list.length })} · ` : ''}{t('examples.browseKeys')}</span><span>{t('examples.verified')}</span></div>
      </div>
    </div>
  );
}
