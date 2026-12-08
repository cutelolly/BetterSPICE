// Via Advanced view: the thermal pad and cross-section drawings (mockup viPad, viXs).
import { tr } from '@/i18n/tr';
import { mm, um, n3 } from '../pcbphys';
import { FILL, type ViResult } from './model';

export function viPad(r: ViResult): string {
  const V = r.V, W = 360, H = 170, sc = Math.min(150 / V.padL, 150 / V.padW), x0 = 14, y0 = (H - V.padW * sc) / 2;
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><rect x="${x0}" y="${y0}" width="${V.padL * sc}" height="${V.padW * sc}" fill="#C9A15A" opacity=".85"/>`;
  const a = r.A0, pf = r.pitchFit(V.pitch), sx = x0 + (V.padL - (a.nx - 1) * pf) / 2 * sc, sy = y0 + (V.padW - (a.ny - 1) * pf) / 2 * sc;
  // at most 24 vias a side are drawn, spread over the same span (the pad is 150 px wide: more are under 7 px apart, and a
  // 1e9 mm pad drew until the page ran out of memory, HX3-7); the text below gives the real count
  const DRAW = 24, dx = Math.min(a.nx, DRAW), dy = Math.min(a.ny, DRAW);
  const stx = dx > 1 ? (a.nx - 1) * pf / (dx - 1) : 0, sty = dy > 1 ? (a.ny - 1) * pf / (dy - 1) : 0;
  for (let i = 0; i < dx; i++) for (let j = 0; j < dy; j++) { const cx = sx + i * stx * sc, cy = sy + j * sty * sc; s += `<circle cx="${cx}" cy="${cy}" r="${r.dd / 2 * sc}" fill="#D58A3A"/><circle cx="${cx}" cy="${cy}" r="${V.d / 2 * sc}" fill="${V.fill === 'cu' ? '#B87333' : V.fill === 'open' ? '#0D0D0D' : V.fill === 'cond' ? '#8a8a8a' : '#3a3a2a'}"/>`; }
  const tx = x0 + V.padL * sc + 18, L: [string, string][] = [[`${mm(V.padL)} × ${mm(V.padW)} pad`, '#FF6B00'], [`${a.nx} × ${a.ny} vias at ${mm(V.pitch)}`, '#fff'], [FILL[V.fill].name, '#bbb'], [`${n3(r.o.th1, 3)} K/W per via`, '#bbb'], [`laminate between: ${n3(a.thFR, 3)} K/W`, '#888']];
  L.forEach(([t, c], i) => { s += `<text x="${tx}" y="${H / 2 - 40 + i * 22}" fill="${c}" font-size="14">${t}</text>`; });
  return s + '</svg>';
}
export function viXs(r: ViResult): string {
  const V = r.V, W = 380, H = 230, bx = 90, bw = 250, by = 30, bh = 150, sc = bh / V.h, cx = bx + bw / 2;
  const hr = Math.max(5, V.d * sc / 2 * (V.h > 1e-3 ? 1 : 0.6)), t = 3, pw = Math.max(hr + 12, V.pad * sc / 2 * (V.h > 1e-3 ? 1 : 0.6)), aw = Math.max(pw + 8, V.anti * sc / 2 * (V.h > 1e-3 ? 1 : 0.6));
  const thr = V.type === 'through';
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="#1F2A1A" stroke="#2A2A2A"/>`;
  const nl = 6; for (let i = 1; i < nl - 1; i++) { const y = by + bh * i / (nl - 1); s += `<rect x="${bx}" y="${y - 1.5}" width="${cx - aw - bx}" height="3" fill="#B87333" opacity=".55"/><rect x="${cx + aw}" y="${y - 1.5}" width="${bx + bw - cx - aw}" height="3" fill="#B87333" opacity=".55"/>`; }
  const yEnd = by + bh, ySig = by + V.depth * sc;
  s += `<rect x="${cx - hr - t}" y="${by - 3}" width="${t}" height="${yEnd - by + 6}" fill="#D58A3A"/><rect x="${cx + hr}" y="${by - 3}" width="${t}" height="${yEnd - by + 6}" fill="#D58A3A"/>`;
  if (thr && r.stub > 0) { const ys = V.back === 'yes' ? by + bh - V.resid * sc : ySig; s += `<rect x="${cx - hr - t - 1}" y="${ys}" width="${2 * hr + 2 * t + 2}" height="${by + bh + 3 - ys}" fill="#EF4444" opacity=".35"/><text x="${cx + aw + 10}" y="${(ys + by + bh) / 2 + 4}" fill="#EF4444" font-size="12">stub ${mm(r.stub)}</text>`; }
  if (V.back === 'yes' && thr) s += `<rect x="${cx - hr - t - 4}" y="${ySig + 4}" width="${2 * hr + 2 * t + 8}" height="${by + bh - V.resid * sc - ySig - 4}" fill="#0D0D0D"/><text x="${cx}" y="${ySig + 30}" fill="#888" font-size="11" text-anchor="middle">${tr('drilled out')}</text>`;
  s += `<rect x="${cx - pw}" y="${by - 6}" width="${pw - hr - t}" height="4" fill="#C9A15A"/><rect x="${cx + hr + t}" y="${by - 6}" width="${pw - hr - t}" height="4" fill="#C9A15A"/>`;
  if (!thr) s += `<rect x="${cx - pw}" y="${by + bh}" width="${2 * pw}" height="4" fill="#C9A15A"/><text x="${cx + pw + 6}" y="${by + bh + 4}" fill="#888" font-size="11">${tr('target pad')}</text>`;
  s += `<path d="M${bx} ${ySig}H${cx - hr - t}" stroke="#FF6B00" stroke-width="3"/><text x="${bx - 6}" y="${ySig + 4}" fill="#FF6B00" font-size="12" text-anchor="end">${tr('signal')}</text>`;
  s += `<path d="M${bx - 30} ${by}V${by + bh}M${bx - 35} ${by}h10M${bx - 35} ${by + bh}h10" stroke="#888" stroke-width="1.2"/><text x="${bx - 38}" y="${by + bh / 2 + 4}" fill="#888" font-size="12" text-anchor="end">${mm(V.h)}</text>`;
  s += `<text x="${cx}" y="${by + bh + 22}" fill="#fff" font-size="12" text-anchor="middle">hole ${mm(V.d)} (drill ${mm(r.drill)}), plating ${um(V.tp)}, pad ${mm(V.pad)}, antipad ${mm(V.anti)}</text>`;
  s += `<text x="${cx}" y="${by + bh + 38}" fill="#888" font-size="12" text-anchor="middle">${thr ? 'through via' : V.type === 'blind' ? 'blind via' : 'microvia'} · aspect ${r.aspect.toFixed(1)} : 1</text>`;
  return s + '</svg>';
}
