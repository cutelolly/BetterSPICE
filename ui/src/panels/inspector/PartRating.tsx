// A part's package and ratings in the inspector (the table is editor/rating.ts): choosing a package sets its rating, a
// rating typed or picked from the list (the same drop-down as the part's own value) that no package has reads Custom, and
// while the part runs over a rating the line under the fields says so. The values are notes on the part; the simulation
// never reads them.
import { readingOf, type Part } from '@/shell/adapters';
import { applyOps } from '@/state/circuit';
import { eng } from '@/shell/format';
import { floored } from '@/state/sim';
import { CUSTOM_PKG, kindOf, ratingOf, isRated, overOf, pkgAfterRating, fmtRating, type Kind, type Limit } from '@/editor/rating';
import { ParamInput } from './ParamInput';
import type { ParamDef } from './params';
import { tr, trf } from '@/i18n/tr';

const defOf = (l: Limit): ParamDef => ({ key: l.key, label: l.label, unit: l.unit, def: 0, presets: l.presets, limit: { gt: 0 }, unset: 'no rating' });

/** Package and rating fields for one part, or for several selected together (one undo step). */
export function PartRating({ parts }: { parts: Part[] }) {
  const part = parts[0], kind = kindOf(part);
  if (!kind) return null;
  const pkg = typeof part.pkg === 'string' ? part.pkg : '';
  const same = (f: (p: Part) => string) => parts.every(p => f(p) === f(part));
  const mixedPkg = !same(p => String(p.pkg ?? ''));
  const ids = parts.map(p => p.id).join(', ');
  const set = (pairs: Array<[string, unknown]>, summary: string) =>
    applyOps(parts.flatMap(p => pairs.map(([key, value]) => ({ op: 'set' as const, id: p.id, key, value }))), 'user', { summary: `${summary} of ${ids}` });
  const pick = (id: string) => {
    const k = kind.pkgs.find(q => q.id === id);
    // a package sets the rating; Custom keeps the one the part has; none clears both (the part is then never warned about)
    if (k) set([['pkg', k.id], [kind.pkgKey, k.val]], 'Package');
    else if (id === CUSTOM_PKG) set([['pkg', CUSTOM_PKG]], 'Package');
    else set([['pkg', undefined], [kind.pkgKey, undefined]], 'Package');
  };
  return (
    <>
      <div class="insp-field wide">
        <label class="insp-lab" for="f-pkg">{tr('Package')}</label>
        <select id="f-pkg" class="input" value={mixedPkg ? '' : pkg || 'none'} onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value; if (v !== '') pick(v); }}>
          {mixedPkg && <option value="">{tr('mixed')}</option>}
          <option value="none">{tr('None')}{kind.limits.length === 1 ? ` · ${tr('no rating')}` : ''}</option>
          {kind.groups.map(g => (
            <optgroup key={g} label={tr(g)}>{kind.pkgs.filter(k => k.group === g).map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</optgroup>
          ))}
          <option value={CUSTOM_PKG}>{tr('Custom')}</option>
          {/* a package the list does not name (a file from elsewhere, or the part's variant changed) is shown as it is */}
          {!mixedPkg && pkg !== '' && pkg !== CUSTOM_PKG && !kind.pkgs.some(k => k.id === pkg) && <option value={pkg}>{pkg}</option>}
        </select>
        <span class="insp-note">{kind.note ? tr(kind.note) + ' ' : ''}{tr('Notes only: the simulation does not use them.')}</span>
      </div>
      {kind.limits.map((l, n) => <LimitField key={l.key} parts={parts} kind={kind} l={l} set={set} pkg={pkg} last={n === kind.limits.length - 1} />)}
    </>
  );
}

function LimitField({ parts, kind, l, set, pkg, last }: { parts: Part[]; kind: Kind; l: Limit; set: (pairs: Array<[string, unknown]>, summary: string) => void; pkg: string; last: boolean }) {
  const part = parts[0], w = ratingOf(part, l.key);
  const mixed = !parts.every(p => String(ratingOf(p, l.key) ?? '') === String(w ?? ''));
  const sets = l.key === kind.pkgKey;   // the limit a package sets: typing it re-reads the package, clearing it clears the package too
  return (
    <div class="insp-field">
      <div class="insp-lc"><label class="insp-lab" for={'f-' + l.key}>{tr(l.label)}</label></div>
      <ParamInput id={'f-' + l.key} label={l.label} def={defOf(l)} value={mixed ? 'mixed' : w === undefined ? '' : String(w)}
        onChange={x => set(sets ? [['pkg', pkgAfterRating(pkg, x, kind)], [l.key, x]] : [[l.key, x]], l.label)}
        onUnset={() => set(sets ? [['pkg', undefined], [l.key, undefined]] : [[l.key, undefined]], l.label)} />
      {last && <OverLimit part={part} />}
    </div>
  );
}

/**
 * 将额定值超限结果格式化为当前语言的完整句子，供 Inspector 和测量列表复用。
 *
 * 背景/约束：editor/rating.ts 的 said() 保留英文原文，供模型、测试和导出使用；本函数只在
 * 展示层按 limit.key 复原其九种固定句式。读数和额定值由调用方格式化，因此不会改动数值、
 * SI 单位或 1/8 W 等数据手册写法。未知 limit.key 回退到通用“超过额定值”模板。
 *
 * @param o overOf() 返回的超限对象；limit 为 null 表示有极性元件反偏。
 * @param value 已格式化的超限读数，例如 "1.2 W"。
 * @param rating 已按数据手册习惯格式化的额定值或反偏裕量，例如 "1/4 W"。
 * @returns 当前语言的完整提示；英文界面与 rating.ts 原句一致。
 * @throws 不主动抛出异常；未知规则使用通用模板。
 * @example
 * overLimitText(o, '1.2 W', '1/4 W'); // 中文界面：“1.2 W：超过 1/4 W 的额定功率”
 */
export function overLimitText(o: NonNullable<ReturnType<typeof overOf>>, value: string, rating: string): string {
  // rating.ts 的 said() 是固定英文模板；这里按具体限额复原句子，数值和封装额定值保持原样。
  return !o.limit ? trf('{value} reverse-biased: over the {rating} a polarised part takes', { value, rating })
    : o.limit.key === 'ifmax' ? trf('{value} forward: over the {rating} maximum', { value, rating })
      : o.limit.key === 'vrmax' ? trf('{value} reverse: over the {rating} maximum', { value, rating })
        : o.limit.key === 'vwork' ? trf('{value}: over the {rating} voltage rating', { value, rating })
          : o.limit.key === 'iwork' ? trf('{value}: over the {rating} current rating', { value, rating })
            : o.limit.key === 'vmax' ? trf('{value}: over the {rating} maximum voltage', { value, rating })
              : o.limit.key === 'imax' ? trf('{value}: over the {rating} maximum current', { value, rating })
                : o.limit.key === 'pmax' ? trf('{value}: over the {rating} maximum power', { value, rating })
                  : trf('{value}: over the {rating} rating', { value, rating });
}

function OverLimit({ part }: { part: Part }) {
  const r = isRated(part) ? readingOf(part.id) : null;
  const o = r ? overOf(part, r) : null;
  if (!o) return null;
  const unit = o.unit;
  const value = eng(o.value, unit, 6), rating = fmtRating(o.rating, unit);
  const text = overLimitText(o, value, rating);
  return <div class="insp-over" role="alert" title={o.limit ? trf('{value} against a rating of {rating}', { value, rating: eng(o.rating, unit, 6) }) : trf('{value} against a margin of {rating}', { value, rating: eng(o.rating, unit, 6) })}>{text}</div>;
}
