// The "Checked against datasheet" mark and its details (spec, datasheet value with its page, model value, verdict).
// Shown only for a model that has a stored result (dsCheckStore.ts); otherwise nothing, or the quiet "not checked" line.
import { useState } from 'preact/hooks';
import { isCorrected, isUnverified, UNVERIFIED_TIP, fmtSI, SPEC_LABEL, overallText, type Check } from './dsCheckStore';
import { tr, trf } from '@/i18n/tr';

const VERDICT_TEXT = { PASS: 'Pass', FLAG: 'Flag', NOTE: 'Note' } as const;

/**
 * 将核对结论转换为当前界面语言。
 *
 * 背景/约束：overallText/checkSentence 的英文结果也供模型信息代理使用，不能直接改写数据源；
 * 本函数只在 React 展示层按固定结构翻译。具体规格名通过 SPEC_LABEL 词条本地化，数值、页数、
 * 系列数据手册型号和无法核对数量保持原样。未知结构回退英文，避免吞掉诊断详情。
 *
 * @param c 数据手册核对记录。
 * @param includeOverall 是否在结论前加入“已核对/标记”标题；列表 tooltip 为 true，
 * 详情面板已有独立标题时为 false。
 * @returns 当前语言的一句话核对结论；中文缺译模板时保留英文原文。
 * @example
 * checkSummaryText(c); // '已按数据手册核对：8 项规格在手册范围内。'
 * checkSummaryText(c, false); // '8 项规格在手册范围内。'
 */
function checkSummaryText(c: Check, includeOverall = true): string {
  const overall = overallText(c);
  const localizedOverall = c.g
    ? trf(c.o === 'FLAG' ? 'Series datasheet check: flagged ({group})' : 'Checked against the series datasheet ({group})', { group: c.g })
    : tr(overall);
  const flagged = c.s.filter(s => s.r === 'FLAG');
  const sentence = flagged.length
    ? trf('{specs} outside the sheet\'s limits.', { specs: flagged.map(s => tr(SPEC_LABEL[s.i] ?? s.i)).join(', ') })
    : c.n
      ? trf('{count} specs within the sheet, {unchecked} could not be checked.', { count: c.s.length, unchecked: c.n })
      : trf('{count} specs within the sheet.', { count: c.s.length });
  return includeOverall ? `${localizedOverall}: ${sentence}` : sentence;
}

/** Small mark for a list row or the inspector header. */
export function CheckMark({ c }: { c: Check }) {
  return <span class={'dsc dsc-' + c.o.toLowerCase()} data-dsc-mark={c.o} title={checkSummaryText(c)}>{c.o === 'FLAG' ? tr('! datasheet') : tr('✓ datasheet')}</span>;
}

/** Amber tag for a catalog model with no datasheet-check record. */
export function UnverifiedMark() {
  return <span class="dsc dsc-unv" data-dsc-unverified title={tr(UNVERIFIED_TIP)}>{tr('Unverified')}</span>;
}
/** Tag for a catalog model with no record; nothing for a checked one. */
export function UnverifiedFor({ m }: { m: { id?: string } }) {
  return isUnverified(m) ? <UnverifiedMark /> : null;
}
/** Quiet tag for an entry rewritten from its datasheet; the tooltip names the vendor file it came from. */
export function CorrectedMark({ m }: { m: { origin?: string; originalFile?: string } }) {
  if (!isCorrected(m)) return null;
  return <span class="dsc dsc-fix" data-dsc-corrected title={m.originalFile ? trf('Original vendor file: {file}', { file: m.originalFile }) : tr('Corrected from its datasheet')}>{tr('Corrected from datasheet')}</span>;
}

/** The mark with a click for the details, or the quiet unchecked line (`quiet`) when there is no record. */
export function CheckPanel({ c, quiet }: { c: Check | undefined; quiet?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!c) return quiet ? <div class="dsc-none" data-dsc-none>{tr('Not checked against a datasheet yet.')}</div> : null;
  return (
    <div class={'dsc-box dsc-' + c.o.toLowerCase()} data-dsc-box={c.o}>
      <button type="button" class="dsc-btn" aria-expanded={open} onClick={() => setOpen(!open)} title={tr('Show what was checked')}>
        <span class="dsc-ic" aria-hidden="true">{c.o === 'FLAG' ? '!' : '✓'}</span>
        <span class="dsc-t"><b>{c.g ? trf(c.o === 'FLAG' ? 'Series datasheet check: flagged ({group})' : 'Checked against the series datasheet ({group})', { group: c.g }) : tr(overallText(c))}</b><span class="dsc-s">{checkSummaryText(c, false)}</span></span>
        <span class="dsc-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && <CheckDetails c={c} />}
    </div>
  );
}

export function CheckDetails({ c }: { c: Check }) {
  return (
    <div class="dsc-det" data-dsc-details>
      <table>
        <thead><tr><th>{tr('Spec')}</th><th>{tr('Datasheet')}</th><th>{tr('Model')}</th><th></th></tr></thead>
        <tbody>
          {c.s.map(s => (
            <tr key={s.i} class={'v-' + s.r.toLowerCase()} title={s.w}>
              <td>{tr(SPEC_LABEL[s.i] ?? s.i)}</td>
              <td>{[s.lo != null ? trf('min {value}', { value: fmtSI(s.lo, s.u) }) : '', s.ty != null ? trf('typ {value}', { value: fmtSI(s.ty, s.u) }) : '', s.hi != null ? trf('max {value}', { value: fmtSI(s.hi, s.u) }) : ''].filter(Boolean).join(' · ')}<span class="dsc-pg"> {tr('· page')} {s.p}</span></td>
              <td>{fmtSI(s.m, s.u)}</td>
              <td class="dsc-v">{tr(VERDICT_TEXT[s.r])}{s.q ? <span class="dsc-pg" title={tr('The sheet reading was not confirmed by a second reader')}> ?</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {c.n > 0 && <p class="dsc-p">{c.n === 1
        ? trf('{count} more spec of this part could not be read from the sheet and are not marked.', { count: c.n })
        : trf('{count} more specs of this part could not be read from the sheet and are not marked.', { count: c.n })}</p>}
      <p class="dsc-p">{c.t}{c.u ? <> · <a href={c.u} target="_blank" rel="noopener noreferrer">{tr('source')}</a></> : null} {tr('· checked')} {c.d}</p>
    </div>
  );
}
