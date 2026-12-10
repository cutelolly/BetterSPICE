// Legacy session/state keys for the Buck/Boost calculator. These maps cover calculator inputs only. Catalog
// regulator ratings (q.vin, q.vout, q.fs, q.ilim), inductor parameters (ind.l) and capacitor parameters (cout.esr,
// cout.vr) deliberately keep their part-model names.

export const BUCK_VALUE_KEY_ALIASES = {
  vin: 'inputVoltage',
  vout: 'outputVoltage',
  iout: 'outputCurrent',
  fs: 'switchingFrequency',
  eff: 'efficiencyPercent',
  vd: 'diodeForwardVoltage',
  l: 'inductance',
  ripple: 'ripplePercent',
  dv: 'allowedRippleVoltage',
  esr: 'capacitorEsr',
} as const;

export const BUCK_OPERATING_KEY_ALIASES = {
  vinMin: 'inputVoltageMin',
  vinNom: 'inputVoltageNominal',
  vinMax: 'inputVoltageMax',
  vout: 'outputVoltage',
  ioutMax: 'outputCurrentMax',
  ioutMin: 'outputCurrentMin',
  fs: 'switchingFrequency',
  ripple: 'ripplePercent',
  ta: 'ambientTemperature',
  ilim: 'currentLimit',
  tdly: 'driverDelay',
  tonMin: 'minimumOnTime',
  toffMin: 'minimumOffTime',
  tss: 'softStartDuration',
  se: 'slopeCompensation',
} as const;

export const BUCK_OUTPUT_CAP_KEY_ALIASES = {
  dvMax: 'allowedRippleVoltage',
} as const;

function migrateKeyAliases<T extends Record<string, any>>(
  raw: T,
  aliases: Record<string, string>,
  honorLaterLegacyOverrides = false,
): T {
  const values: Record<string, any> = { ...raw };
  const keys = Object.keys(raw);
  let changed = false;
  for (const [oldKey, newKey] of Object.entries(aliases)) {
    if (!(oldKey in values)) continue;
    const oldIndex = keys.indexOf(oldKey);
    const newIndex = keys.indexOf(newKey);
    // Direct pre-rename callers often start with a full defaults object and then append an old-key override. At that
    // compatibility boundary only, a later old property is treated as the edit. Saved-session migration never uses
    // this exception and always lets an existing new key win.
    const laterLegacyOverride = honorLaterLegacyOverrides && oldIndex > newIndex;
    if (laterLegacyOverride || (values[newKey] === undefined && values[oldKey] !== undefined)) values[newKey] = values[oldKey];
    delete values[oldKey];
    changed = true;
  }
  return (changed ? values : raw) as T;
}

/** 新键优先，仅在新键缺失时复制旧键；映射过的旧键删除，其他未知键保留。 */
export function normalizeBuckValues<T extends Record<string, any>>(raw: T): T {
  return migrateKeyAliases(raw, BUCK_VALUE_KEY_ALIASES);
}

/** 旧脚本直接调用 solve/actions 时的兼容入口，额外识别后追加的旧键覆盖。 */
export function normalizeBuckCallValues<T extends Record<string, any>>(raw: T): T {
  return migrateKeyAliases(raw, BUCK_VALUE_KEY_ALIASES, true);
}

/** Advanced 会话迁移：只处理工作范围 p 与输出电容纹波限制，保留其他器件参数和未知键。 */
export function normalizeAdvancedBuckState<T extends Record<string, any>>(raw: T): T {
  if (!raw || typeof raw !== 'object') return raw;
  const p = raw.p && typeof raw.p === 'object' && !Array.isArray(raw.p) ? migrateKeyAliases(raw.p, BUCK_OPERATING_KEY_ALIASES) : raw.p;
  const cout = raw.cout && typeof raw.cout === 'object' && !Array.isArray(raw.cout) ? migrateKeyAliases(raw.cout, BUCK_OUTPUT_CAP_KEY_ALIASES) : raw.cout;
  if (p === raw.p && cout === raw.cout) return raw;
  return { ...raw, p, cout } as T;
}

/** 高级模型直接接收旧 Design 时的兼容入口，规则与 normalizeBuckCallValues 相同。 */
export function normalizeAdvancedBuckDesign<T extends Record<string, any>>(raw: T): T {
  const state: Record<string, any> = { ...raw };
  if (state.p && typeof state.p === 'object' && !Array.isArray(state.p)) state.p = migrateKeyAliases(state.p, BUCK_OPERATING_KEY_ALIASES, true);
  if (state.cout && typeof state.cout === 'object' && !Array.isArray(state.cout)) state.cout = migrateKeyAliases(state.cout, BUCK_OUTPUT_CAP_KEY_ALIASES, true);
  return state as T;
}

/** vinsOf 只接收工作范围 p，不接收完整 Design。 */
export function normalizeBuckOperatingValues<T extends Record<string, any>>(raw: T): T {
  return migrateKeyAliases(raw, BUCK_OPERATING_KEY_ALIASES, true);
}
