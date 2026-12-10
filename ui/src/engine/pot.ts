// Potentiometer resistances as the engine computes them (bs-engine devices/passive.rs pot_split): the track splits
// at the wiper into r·f(pos) (A to wiper) and r·(1 − f(pos)) (wiper to B), each plus the end resistance r_end.
import type { BscPart } from './types';
import { engv, partNum } from './format';

/** Taper f(pos): linear, log (audio A) or reverse log (C), as in the engine. */
function taper(variant: string | undefined, position: number): number {
  const audioTaper = (normalizedPosition: number) => (10 ** (2 * normalizedPosition) - 1) / 99;
  return variant === 'log' ? audioTaper(position) : variant === 'rlog' ? 1 - audioTaper(1 - position) : position;
}

/** A–wiper and wiper–B resistance in ohms. */
export function potSplit(part: Pick<BscPart, 'variant' | 'p'>): { ra: number; rb: number } {
  const parameters = part.p || {};
  // (text values as the engine reads them: a file's "10k" was NaN here and the label showed "– / –")
  const resistance = partNum(parameters.r, 1e4), wiperPosition = Math.min(1, Math.max(0, partNum(parameters.pos, 0.5)));
  const endResistance = Math.max(0, partNum(parameters.r_end, 0.005 * resistance));
  const taperFraction = taper(part.variant, wiperPosition);
  return { ra: Math.max(1e-3, resistance * taperFraction + endResistance), rb: Math.max(1e-3, resistance * (1 - taperFraction) + endResistance) };
}

/** Value label: the resistance in use (rheostat) or both sides of the wiper. */
export function potText(part: Pick<BscPart, 'variant' | 'p'>): string {
  const { ra, rb } = potSplit(part);
  return part.variant === 'rheostat' ? engv(ra, 'Ω') : `${engv(ra, 'Ω')} / ${engv(rb, 'Ω')}`;
}
