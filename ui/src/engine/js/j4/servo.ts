// servo (sig, vcc, gnd): crates/bs-engine/src/devices/ext/mech.rs Servo line for line. The signal input is 10 kOhm to gnd and
// its level is vth (an edge of the signal is located as an event). A pulse of width pw (between 0.3 pw_min and 2 pw_max)
// sets the target angle (pw - pw_min) / (pw_max - pw_min) range (a change below the deadband is ignored, the target held
// within -0.1 to 1.1 range), or for the continuous kind the rotation rate speed (d / half the pulse span) with
// d = pw - the centre. The horn moves between accepted points at speed (vcc / 5) deg/s, slowing within 10 degrees of
// its target. The supply draws i_now tanh(V / 0.2): i_idle, plus a tenth of i_stall on a digital servo while it holds,
// plus i_stall (err / 10) while it moves, 0.2 i_idle below v_min (W_SUPPLY). Analog and continuous servos relax 25 ms after
// the last pulse. Only a jump of the supply current by 5 % of the larger of i_stall and i_idle restarts the integration.
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, clampf, eng } from './common-d';

const VARIANTS = ['analog', 'digital', 'continuous'];
type Kind = 'analog' | 'digital' | 'continuous';
type Wd = { code: string; message: string; fix: string; severity: 'warning'; time: number };

/** common.rs supply_warn (an infinite upper limit is written as Rust writes it: inf) */
export function supplyWarn(partId: string, voltage: number, minV: number, maxV: number, time: number): Wd {
  const isBelow = voltage < minV, limitV = isBelow ? minV : maxV;
  return { code: 'W_SUPPLY', message: `${partId} supply is ${eng(voltage, 'V')}, ${isBelow ? 'below its minimum' : 'above its maximum'} ${eng(limitV, 'V')}.`, fix: `Power ${partId} from ${eng(minV, 'V')} to ${eng(maxV, 'V')}.`, severity: 'warning', time: time };
}

class Servo extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; kind: Kind = 'analog';
  range = 180; speed = 600; pwMin = 1e-3; pwMax = 2e-3; vMin = 4; iIdle = 6e-3; iStall = 0.8; vth = 1.5; deadband = 4e-6;
  angle = 90; target = 90; rate = 0; high = false; tRise = 0; lastPulse = -1; holding = false; iNow = 6e-3; iEv = 6e-3; tAcc = 0; warned = false;
  diags: Wd[] = [];
  built = false;
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = variant === undefined || variant === null || VARIANTS.includes(variant);
    if (!this.ok) {
      this.open = true;
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for servo variant ${variant} (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      return;
    }
    // a value set on a built servo rebuilds it (mech.rs Servo has no update: live.rs set_param rebuilds the part and keeps
    // its save / restore, the angle and the target)
    const prevState = this.built ? this.save() : null;
    this.kind = (variant ?? 'analog') as Kind;
    this.range = num(part, 'range', 180); this.speed = num(part, 'speed', 600); this.pwMin = num(part, 'pw_min', 1e-3); this.pwMax = num(part, 'pw_max', 2e-3);
    this.vMin = num(part, 'v_min', 4); this.iIdle = num(part, 'i_idle', 6e-3); this.iStall = num(part, 'i_stall', 0.8); this.vth = num(part, 'vth', 1.5);
    this.deadband = num(part, 'deadband', 4e-6);
    this.angle = num(part, 'angle', 90); this.target = this.angle; this.rate = 0; this.high = false; this.tRise = 0; this.lastPulse = -1;
    this.holding = false; this.iNow = this.iIdle; this.iEv = this.iIdle; this.tAcc = 0; this.warned = false; this.diags = [];
    if (prevState) this.restore(prevState);
    this.built = true;
  }
  vcc(ctx: Ctx) { return nv(ctx, this.n[1]) - nv(ctx, this.n[2]); }
  sigHigh(ctx: Ctx) { return nv(ctx, this.n[0]) - nv(ctx, this.n[2]) > this.vth; }
  stampA(ctx: Ctx) { if (this.ok) stG(ctx, this.n[0], this.n[2], 1e-4); }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const vccNode = this.n[1], gndNode = this.n[2], supplyVolt = nv(ctx, vccNode) - nv(ctx, gndNode), tanhV = Math.tanh(supplyVolt / 0.2), conductance = this.iNow * (1 - tanhV * tanhV) / 0.2;
    stG(ctx, vccNode, gndNode, conductance); stI(ctx, vccNode, gndNode, this.iNow * tanhV - conductance * supplyVolt);
  }
  event(ctx: Ctx) { return this.ok && !ctx.dc && this.sigHigh(ctx) !== this.high; }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t, elapsed = Math.max(time - (ctx.tp ?? time), 0);
    this.tAcc = time;
    const supplyVolt = this.vcc(ctx), isPowered = supplyVolt >= this.vMin;
    if (!isPowered && supplyVolt > 0.5 && !this.warned) { this.warned = true; this.diags.push(supplyWarn(this.id, supplyVolt, this.vMin, Infinity, time)); }
    // pulse measurement
    const isSignalHigh = this.sigHigh(ctx);
    if (isSignalHigh !== this.high) {
      this.high = isSignalHigh;
      if (isSignalHigh) this.tRise = time;
      else if (!ctx.dc) {
        const pulseWidth = time - this.tRise;
        if (pulseWidth > 0.3 * this.pwMin && pulseWidth < 2 * this.pwMax) {
          this.lastPulse = time; this.holding = true;
          if (this.kind === 'continuous') {
            const pulseOffset = pulseWidth - 0.5 * (this.pwMin + this.pwMax);
            this.rate = Math.abs(pulseOffset) <= this.deadband ? 0 : this.speed * clampf(pulseOffset / (0.5 * (this.pwMax - this.pwMin)), -1, 1);
          } else {
            const targetAngle = (pulseWidth - this.pwMin) / (this.pwMax - this.pwMin) * this.range;
            if (Math.abs(targetAngle - this.target) > this.deadband / (this.pwMax - this.pwMin) * this.range) this.target = clampf(targetAngle, -0.1 * this.range, 1.1 * this.range);
          }
        }
      }
    }
    // analog servos relax 25 ms after the last pulse
    if (this.kind !== 'digital' && this.lastPulse >= 0 && time - this.lastPulse > 25e-3) { this.holding = false; this.rate = 0; }
    const maxStepSize = this.speed * Math.max(supplyVolt / 5, 0);
    let error = 0;
    if (isPowered && this.holding) {
      if (this.kind === 'continuous') {
        this.angle += this.rate * (supplyVolt / 5) * elapsed;
        error = this.rate !== 0 ? 10 : 0;
      } else {
        const angleError = this.target - this.angle, angleStep = Math.min(maxStepSize * Math.min(Math.abs(angleError) / 10, 1) * elapsed, Math.abs(angleError));
        this.angle += angleStep * Math.sign(angleError);
        error = Math.abs(this.target - this.angle);
      }
    }
    this.iNow = !isPowered ? 0.2 * this.iIdle
      : this.holding ? this.iIdle + (this.kind === 'digital' ? 0.1 * this.iStall : 0) + this.iStall * Math.min(error / 10, 1)
      : this.iIdle;
    // only a jump of the supply current restarts the integration (mech.rs: the current easing off as the horn closes in
    // is not a change)
    const currentJump = Math.abs(this.iNow - this.iEv) > 0.05 * Math.max(this.iStall, this.iIdle);
    if (currentJump) { this.iEv = this.iNow; this.changed = true; }
    this.pins(ctx);
  }
  pins(ctx: Ctx) {
    const signalCurrent = (nv(ctx, this.n[0]) - nv(ctx, this.n[2])) * 1e-4, supplyCurrent = this.iNow * Math.tanh(this.vcc(ctx) / 0.2);
    this.pinI = [signalCurrent, supplyCurrent, -signalCurrent - supplyCurrent];
  }
  maxStep() { return 5e-4; }
  save() { return this.ok ? [this.angle, this.target] : null; }
  restore(state: any) { if (Array.isArray(state) && state.length >= 2) { this.angle = state[0]; this.target = state[1]; } }
  takeDiags() { const pending = this.diags; this.diags = []; return pending; }
  extra() { return this.ok ? { angle: this.angle, target: this.target } : null; }
}

export const DEVICES: Record<string, DevCtor> = { servo: Servo };
export const DISCRETE = ['servo'];
/** mech.rs dc_info: the three pins in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'servo' ? [[0, 1, 2]] : null;
}
