// Trace Advanced view: the cross-section drawing (mockup trXs).
import { tr } from '@/i18n/tr';
import { clamp, mm, um } from '../pcbphys';
import type { TrResult } from './model';

export function trXs(r: TrResult): string {
  const T = r.T, ext = T.layer === 'ext', W = 420, H = 210, x0 = 20, x1 = W - 20, ytop = 46, bh = 120;
  const scl = bh / T.tb, tpx = Math.max(4, r.W.t * scl * 4), wpx = clamp(T.w * scl, 30, 260), cx = W / 2;
  const yTr = ext ? ytop - tpx : ytop + Math.min(bh * 0.3, T.pd * scl + 8);
  const yPl = ext ? ytop + Math.max(T.pd * scl, 8) : yTr + tpx + Math.max(T.pd * scl, 8);
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><rect x="${x0}" y="${ytop}" width="${x1 - x0}" height="${bh}" fill="#1F2A1A" stroke="#2A2A2A"/>`;
  if (T.plane === 'yes') s += `<rect x="${x0}" y="${yPl}" width="${x1 - x0}" height="5" fill="#B87333" opacity=".7"/><text x="${x1 - 4}" y="${yPl + 17}" fill="#888" font-size="12" text-anchor="end">${tr('plane')}</text>`;
  const wTop = Math.max(wpx - Math.min(wpx * 0.25, T.etch * scl * 6), 4);
  s += `<path d="M${cx - wpx / 2} ${yTr + tpx}L${cx - wTop / 2} ${yTr}H${cx + wTop / 2}L${cx + wpx / 2} ${yTr + tpx}Z" fill="#D58A3A"/>`;
  s += `<path d="M${cx - wpx / 2} ${yTr - 14}h${wpx}M${cx - wpx / 2} ${yTr - 19}v10M${cx + wpx / 2} ${yTr - 19}v10" stroke="#FF6B00" stroke-width="1.3"/><text x="${cx}" y="${yTr - 22}" fill="#FF6B00" font-size="13" font-weight="600" text-anchor="middle">${mm(T.w)} drawn, ${mm(r.W.w)} worst</text>`;
  s += `<text x="${x0 + 6}" y="${ytop + bh - 26}" fill="#bbb" font-size="12">copper ${um(r.th.nom)} nominal · ${um(r.th.min)} IPC-6012 minimum</text>`;
  if (T.plane === 'yes') s += `<path d="M${x0 + 30} ${yTr + tpx}V${yPl}" stroke="#fff" stroke-width="1" stroke-dasharray="2 2"/><text x="${x0 + 36}" y="${(yTr + tpx + yPl) / 2 + 4}" fill="#fff" font-size="12">${mm(T.pd)}</text>`;
  s += `<text x="${x0 + 6}" y="${ytop + bh - 8}" fill="#6E6E6E" font-size="12">board ${mm(T.tb)}, k ${T.kd} W/(m K)</text>`;
  s += `<text x="${x0}" y="${H - 8}" fill="#888" font-size="12">${ext ? 'outer layer, foil + plating' : 'inner layer'} · thickness drawn 4× · ${r.n > 1 ? r.n + ' copies in parallel' : 'one trace'}</text>`;
  return s + '</svg>';
}
