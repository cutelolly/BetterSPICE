// Library categories and symbol variants (types / variants from docs/DEVICES.md).
export interface Variant { label: string; sym: string; type: string; variant?: string }
export interface Category {
  id: string; label: string; sym: string; note?: string; summary?: string;
  /** model catalog categories that belong here */
  modelCats: string[];
  variants: Variant[];
  /** sub-headings for model rows keyed by model `sub` field */
  modelHeading?: string;
}

export const CATEGORIES: Category[] = [
  { id: 'power', label: 'Power blocks', sym: 'blk_ldo', summary: 'fast behavioural', modelCats: [],
    note: 'Averaged models with switching ripple, dropout, PSRR, efficiency and load transients. Fast enough for the live view.',
    variants: [
      { label: 'LDO', sym: 'blk_ldo', type: 'reg', variant: 'ldo' }, { label: 'Buck module', sym: 'blk_buck', type: 'reg', variant: 'buck' },
      { label: 'Boost module', sym: 'blk_boost', type: 'reg', variant: 'boost' }, { label: 'Buck-boost', sym: 'blk_bb', type: 'reg', variant: 'buckboost' },
      { label: 'Charge pump', sym: 'blk_qp', type: 'reg', variant: 'chargepump' }, { label: 'Isolated DC/DC', sym: 'blk_iso', type: 'reg', variant: 'iso' },
    ] },
  { id: 'passives', label: 'Passives', sym: 'res', summary: 'R C L, fuses', modelCats: ['passive', 'capacitor', 'inductor', 'resistor'],
    variants: [
      { label: 'Resistor', sym: 'res', type: 'res' }, { label: 'Capacitor', sym: 'cap', type: 'cap' }, { label: 'Electrolytic', sym: 'capPol', type: 'cap', variant: 'polarized' },
      { label: 'Inductor', sym: 'ind', type: 'ind' }, { label: 'Potentiometer', sym: 'pot', type: 'pot' }, { label: 'Fuse', sym: 'fuse', type: 'fuse' },
    ] },
  { id: 'sources', label: 'Sources', sym: 'vac', modelCats: ['source', 'battery'],
    variants: [
      { label: 'DC voltage', sym: 'vdc', type: 'vdc' }, { label: 'Sine', sym: 'vac', type: 'vsin' }, { label: 'Square wave', sym: 'vsq', type: 'vsquare' },
      { label: 'Triangle wave', sym: 'vtri', type: 'vfunc', variant: 'triangle' }, { label: 'Sawtooth wave', sym: 'vsaw', type: 'vfunc', variant: 'sawtooth' },
      { label: 'Function generator', sym: 'vac', type: 'vfunc', variant: 'square' }, { label: 'Pulse / PWM', sym: 'vpulse', type: 'vpulse' },
      { label: 'Function gen. (current)', sym: 'ifn', type: 'ifunc', variant: 'square' },
      { label: 'Piecewise linear', sym: 'vpwl', type: 'vpwl' }, { label: 'DC current', sym: 'idc', type: 'idc' }, { label: 'Battery', sym: 'battery', type: 'battery' },
      { label: 'VCVS (E)', sym: 'vcvs', type: 'vcvs' }, { label: 'VCCS (G)', sym: 'vccs', type: 'vccs' }, { label: 'CCVS (H)', sym: 'ccvs', type: 'ccvs' }, { label: 'CCCS (F)', sym: 'cccs', type: 'cccs' }, { label: 'Ground', sym: 'gnd', type: 'gnd' },
      // power flags: a net name (Shift+G), or with a voltage an ideal source from the net to the main ground (engine/powerSource.ts)
      { label: 'Power flag', sym: 'pwrflag', type: 'power', variant: 'name' }, { label: 'Rail +5V', sym: 'pwr5', type: 'power', variant: 'v5' },
      { label: 'Rail +3.3V', sym: 'pwr3v3', type: 'power', variant: 'v3v3' }, { label: 'Rail +12V', sym: 'pwr12', type: 'power', variant: 'v12' },
      { label: 'Rail -12V', sym: 'pwrm12', type: 'power', variant: 'vm12' }, { label: 'Rail -5V', sym: 'pwrm5', type: 'power', variant: 'vm5' }, { label: 'Isolated ground', sym: 'gndIso', type: 'gnd', variant: 'iso' },
    ] },
  { id: 'diodes', label: 'Diodes', sym: 'diode', modelCats: ['diode', 'zener', 'schottky', 'led', 'tvs'],
    variants: [
      { label: 'Rectifier', sym: 'diode', type: 'diode', variant: 'rectifier' }, { label: 'Schottky', sym: 'schottky', type: 'diode', variant: 'schottky' },
      { label: 'Zener', sym: 'zener', type: 'diode', variant: 'zener' }, { label: 'LED', sym: 'led', type: 'led' },
      { label: 'TVS', sym: 'tvs', type: 'diode', variant: 'tvs' }, { label: 'Varactor', sym: 'varactor', type: 'diode', variant: 'varactor' },
    ] },
  { id: 'bjt', label: 'BJTs', sym: 'npn', modelCats: ['bjt', 'npn', 'pnp'],
    variants: [
      { label: 'NPN', sym: 'npn', type: 'npn' }, { label: 'PNP', sym: 'pnp', type: 'pnp' }, { label: 'Darlington', sym: 'darl', type: 'npn', variant: 'darlington' },
    ] },
  { id: 'mosfet', label: 'MOSFETs', sym: 'nmos', modelCats: ['mosfet', 'nmos', 'pmos'], modelHeading: 'Models',
    variants: [
      { label: 'N-ch enh.', sym: 'nmos', type: 'nmos', variant: 'enh' }, { label: 'P-ch enh.', sym: 'pmos', type: 'pmos', variant: 'enh' },
      { label: 'N-ch depl.', sym: 'ndep', type: 'nmos', variant: 'dep' }, { label: 'N-ch 4-pin', sym: 'nmos4', type: 'nmos', variant: '4pin' },
      { label: 'Power N + diode', sym: 'npwr', type: 'nmos', variant: 'power' }, { label: 'Power P + diode', sym: 'ppwr', type: 'pmos', variant: 'power' },
    ] },
  { id: 'jfet', label: 'JFETs / IGBTs', sym: 'njf', modelCats: ['jfet', 'igbt', 'njf', 'pjf'],
    variants: [
      { label: 'N-JFET', sym: 'njf', type: 'njf' }, { label: 'P-JFET', sym: 'pjf', type: 'pjf' }, { label: 'IGBT', sym: 'igbt', type: 'igbt' },
    ] },
  { id: 'opamp', label: 'Op-amps & comparators', sym: 'op3', modelCats: ['opamp', 'comparator'],
    variants: [
      { label: 'Ideal, 3 pin', sym: 'op3', type: 'opamp', variant: '3pin' }, { label: 'Supplies, 5 pin', sym: 'op5', type: 'opamp', variant: '5pin' },
      { label: 'Offset null, 8 pin', sym: 'op8', type: 'opamp', variant: '8pin' }, { label: 'With shutdown', sym: 'opsd', type: 'opamp', variant: 'sd' },
      { label: 'Comparator', sym: 'comp', type: 'comparator' }, // no 'Fully diff.' tile: the engine has no fully differential op-amp (it ran as a 3-pin one); vendor FDA models are in the library
    ] },
  { id: 'regs', label: 'Regulators & references', sym: 'reg', modelCats: ['regulator', 'reference', 'ldo', 'switcher'],
    variants: [
      { label: 'Regulator IC', sym: 'reg', type: 'reg', variant: 'ldo' }, { label: 'Reference', sym: 'vref', type: 'vref' },
      { label: 'Shunt (TL431)', sym: 'shunt', type: 'vref', variant: 'shunt' },
    ] },
  { id: 'logic', label: 'Timers & logic', sym: 'timer', modelCats: ['timer', 'logic'],
    variants: [
      { label: '555 timer', sym: 'timer', type: 'timer555' }, { label: 'NOT', sym: 'not', type: 'not' }, { label: 'AND', sym: 'and', type: 'and' },
      { label: 'NAND', sym: 'nand', type: 'nand' }, { label: 'OR', sym: 'or', type: 'or' }, { label: 'NOR', sym: 'nor', type: 'nor' },
      { label: 'XOR', sym: 'xor', type: 'xor' }, { label: 'D flip-flop', sym: 'dff', type: 'dff' }, { label: '4-bit counter', sym: 'counter', type: 'counter4' },
      { label: 'JK flip-flop', sym: 'jkff', type: 'jkff' }, { label: 'T flip-flop', sym: 'tff', type: 'tff' }, { label: 'D latch', sym: 'dlatch', type: 'dlatch' },
      { label: 'SR latch', sym: 'srlatch', type: 'srlatch' },
    ] },
  { id: 'digital', label: 'Digital control', sym: 'ctrl', summary: 'code drives the circuit', modelCats: ['controller', 'ctrl', 'pwm'],
    note: 'The Controller runs your Rhai code every 1/fs: it samples analog inputs and drives PWM, digital and DAC outputs. The other blocks are ready-made pieces of a digital loop.',
    variants: [
      { label: 'Controller (code)', sym: 'ctrl', type: 'ctrl' }, { label: 'PWM generator', sym: 'pwmgen', type: 'pwmgen' }, { label: 'PID', sym: 'ic', type: 'pid' },
      { label: 'ADC', sym: 'ic', type: 'adc' }, { label: 'DAC', sym: 'ic', type: 'dac' }, { label: 'Sample and hold', sym: 'ic', type: 'sh' },
      { label: 'Digital filter', sym: 'ic', type: 'filter' }, { label: 'State machine', sym: 'ic', type: 'fsm' }, { label: 'Lookup table', sym: 'ic', type: 'lut' },
      { label: 'Dead time', sym: 'ic', type: 'deadtime' }, { label: 'VCO', sym: 'ic', type: 'vco' }, { label: 'Phase detector', sym: 'ic', type: 'pfd' },
      { label: 'Divider ÷N', sym: 'ic', type: 'divider' },
    ] },
  { id: 'drivers', label: 'Controllers & drivers', sym: 'reg', summary: 'switcher ICs, gate drivers', modelCats: ['pwmctl', 'gatedrv', 'driver'],
    note: 'Behavioural controller and driver ICs with real pin tables: build a converter from a PWM controller, a gate driver and discrete MOSFETs.',
    variants: [
      { label: 'Generic IC', sym: 'ic', type: 'subckt' }, { label: 'PWM, voltage mode', sym: 'ic', type: 'pwmctl', variant: 'vmode' }, { label: 'PWM, current mode', sym: 'ic', type: 'pwmctl', variant: 'cmode' },
      { label: 'Hysteretic', sym: 'ic', type: 'pwmctl', variant: 'hyst' }, { label: 'Constant on-time', sym: 'ic', type: 'pwmctl', variant: 'cot' },
      { label: 'PFC', sym: 'ic', type: 'pwmctl', variant: 'pfc_tm' }, { label: 'LLC', sym: 'ic', type: 'pwmctl', variant: 'llc' },
      { label: 'Gate driver, low side', sym: 'ic', type: 'gatedrv', variant: 'low' }, { label: 'Gate driver, bootstrap', sym: 'ic', type: 'gatedrv', variant: 'high_boot' },
      { label: 'Half-bridge driver', sym: 'ic', type: 'gatedrv', variant: 'half_bridge' }, { label: 'Gate driver, isolated', sym: 'ic', type: 'gatedrv', variant: 'isolated' },
      { label: 'H-bridge', sym: 'ic', type: 'hbridge' },
      { label: 'LED driver', sym: 'ic', type: 'ledctl' }, { label: 'Charger', sym: 'ic', type: 'chgctl' },
      { label: 'Supervisor', sym: 'ic', type: 'supervisor' }, { label: 'Soft-start', sym: 'ic', type: 'softstart' }, { label: 'UVLO', sym: 'ic', type: 'uvlo' },
      { label: 'Current limit', sym: 'ic', type: 'ocp' },
    ] },
  { id: 'switches', label: 'Switches & relays', sym: 'sw', modelCats: ['switch', 'relay'],
    variants: [
      // one Switch and one Relay: the push button and relay entries here were a plain switch and a voltage switch under
      // other names (the electromechanical switch and relay types, with their variants, are added below from the catalog)
      { label: 'Switch', sym: 'sw', type: 'switch' }, { label: 'Voltage switch', sym: 'vsw', type: 'vswitch' },
    ] },
  { id: 'xfmr', label: 'Transformers', sym: 'xfmr', modelCats: ['transformer'],
    variants: [
      { label: 'Transformer', sym: 'xfmr', type: 'xfmr' }, { label: 'Centre tap', sym: 'xfmrCt', type: 'xfmr', variant: 'ct' },
      { label: 'Coupled L', sym: 'ind', type: 'xfmr', variant: 'coupled' },
      // windings and taps of your own; the variants are starting templates (editor/xfmr.ts)
      { label: 'Transformer, windings & taps', sym: 'xfmr', type: 'xfmr_wdg', variant: 'two' },
      { label: 'Flyback transformer', sym: 'xfmr', type: 'xfmr_wdg', variant: 'flyback' },
      { label: 'Forward, with reset winding', sym: 'xfmr', type: 'xfmr_wdg', variant: 'forward' },
      { label: 'Push-pull, centre-tapped', sym: 'xfmrCt', type: 'xfmr_wdg', variant: 'pushpull' },
      { label: 'Half-bridge transformer', sym: 'xfmrCt', type: 'xfmr_wdg', variant: 'halfbridge' },
      { label: 'Full-bridge transformer', sym: 'xfmrCt', type: 'xfmr_wdg', variant: 'fullbridge' },
      { label: 'Centre-tapped output', sym: 'xfmrCt', type: 'xfmr_wdg', variant: 'ctout' },
      { label: 'Multi-output transformer', sym: 'xfmr', type: 'xfmr_wdg', variant: 'multi' },
      { label: 'Tapped inductor', sym: 'xfmr_wdg', type: 'xfmr_wdg', variant: 'tapped' },
    ] },
  { id: 'other', label: 'Other subcircuits', sym: 'ic', summary: 'vendor .subckt', modelCats: ['other'],
    note: 'Vendor subcircuits the indexer could not classify (sensors, drivers, modules). Place a generic IC and assign one of these models.',
    variants: [{ label: 'Generic IC', sym: 'ic', type: 'subckt' }] },
  { id: 'probes', label: 'Probes', sym: 'probeV', modelCats: [],
    variants: [
      { label: 'Voltage', sym: 'probeV', type: 'probe', variant: 'v' }, { label: 'Current', sym: 'probeI', type: 'probe', variant: 'i' },
      { label: 'Differential', sym: 'probeVd', type: 'probe', variant: 'vd' }, { label: 'Net label', sym: 'label', type: 'label' },
    ] },
];

// Every type the editor knows (docs/DEVICES.md + DEVICES_EXT.md) appears in the library: types not listed above are
// added to the category of their family, or to a new category per family, so new device types show up without edits here.
import { CATALOG } from '@/editor';
const FAMILY_CAT: Record<string, string> = {
  passive: 'passives', source: 'sources', semi: 'diodes', analog: 'opamp', power: 'drivers', digital: 'logic', electromech: 'switches', interface: 'logic',
};
const FAMILY_LABEL: Record<string, string> = {
  opto: 'Optoelectronics', sensor: 'Sensors', connector: 'Connectors', rf: 'RF and wireless', display: 'Displays', memory: 'Memory', mcu: 'Microcontrollers',
  protection: 'Protection', audio: 'Audio', thermal: 'Thermal', mechanical: 'Mechanical',
};
(function addCatalogTypes() {
  const have = new Set(CATEGORIES.flatMap(c => c.variants.map(v => v.type)));
  const probes = CATEGORIES.findIndex(c => c.id === 'probes');
  for (const t of Object.values(CATALOG)) {
    if (have.has(t.type) || t.type === 'gnd') continue;
    const catId = FAMILY_CAT[t.family] ?? `fam-${t.family}`;
    let cat = CATEGORIES.find(c => c.id === catId);
    if (!cat) {
      cat = { id: catId, label: FAMILY_LABEL[t.family] ?? t.family.replace(/^./, ch => ch.toUpperCase()), sym: 'ic', modelCats: [], variants: [] };
      CATEGORIES.splice(probes >= 0 ? CATEGORIES.findIndex(c => c.id === 'probes') : CATEGORIES.length, 0, cat);
    }
    cat.variants.push({ label: t.name, sym: 'ic', type: t.type });
    have.add(t.type);
  }
})();
