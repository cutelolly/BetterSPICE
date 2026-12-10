"""Generates parts/templates/ext/<type>.json: Part Wizard templates for every DEVICES_EXT.md type.

Run from the repo root:  python parts/templates/ext/_src/build_ext_templates.py
Format: docs/BSPART.md section 12 (same as parts/templates/*.json), plus two optional keys per field:
  "param": the device param the Quick fit writes (DEVICES_EXT.md), "tier": "B" (Basic), "Q" (Quick) or "A" (Advanced),
and per template: "variants" (ids from ext-pins.ts) and "pins_by_variant".
Pin names come from ext_pins.json (dumped from ui/src/editor/symbols/ext-pins.ts by the AG7 checker).
"""
import json
import os
from collections import OrderedDict

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..")
PINS = json.load(open(os.path.join(HERE, "ext_pins.json"), encoding="utf-8"))

COLS = {"mtx": ["min", "typ", "max"], "t": ["typ"], "x": ["max"], "m": ["min"], "tx": ["typ", "max"], "mt": ["min", "typ"], "mx": ["min", "max"]}
GROUPS = {"E": "Electrical", "M": "Mechanical", "T": "Thermal", "P": "Package", "O": "Optical", "N": "Noise and ripple", "S": "Stability"}


def build_field(key, label, symbol, unit, cols, req, group, rng, hint, param=None, tier="Q"):
    field = OrderedDict([("key", key), ("label", label), ("symbol", symbol), ("unit", unit), ("columns", COLS[cols]), ("required", req),
                         ("group", GROUPS[group]), ("range", rng), ("datasheet_hint", hint)])
    if param:
        field["param"] = param
    field["tier"] = tier
    return field


def build_package_fields():
    return build_field("pin_count", "Pin count", "N_pins", "", "t", False, "P", [1, 2000],
             "Package / Pin Configuration drawing on page 1 or 2; count every terminal including the exposed pad.", None, "A")


def build_thermal_fields(rth_hint="Thermal characteristics table, \"Thermal resistance junction to ambient\"."):
    return [build_field("theta_ja", "Thermal resistance, junction to ambient", "θ_JA", "C/W", "tx", False, "T", [0.1, 2000], rth_hint, None, "A")]


T = OrderedDict()


def register_template(name, label, fields, curves=(), groups=None):
    T[name] = dict(label=label, fields=fields, curves=list(curves), groups=groups)


# ------------------------------------------------------------------ electromechanical
COIL = [
    build_field("v_coil", "Nominal coil voltage", "V_coil", "V", "t", True, "E", [0.5, 400], "Coil Data table, column \"Nominal Voltage\" (or \"Rated Voltage\") for your coil code.", "vcoil", "B"),
    build_field("r_coil", "Coil resistance", "R_coil", "Ohm", "t", True, "E", [1, 1e6], "Coil Data table, column \"Coil Resistance\" (±10 %); or nominal power P → R = V²/P.", "rcoil", "B"),
]
register_template("relay", "Electromechanical · Relay", COIL + [
    build_field("v_pickup", "Must-operate voltage", "V_op", "V", "x", False, "E", [0.1, 400], "Coil Data table, column \"Must Operate\" / \"Pick-up Voltage\" (max, typically 75 % of nominal).", "vpick"),
    build_field("v_dropout", "Must-release voltage", "V_rel", "V", "m", False, "E", [0, 400], "Coil Data table, column \"Must Release\" / \"Drop-out Voltage\" (min, typically 10 % of nominal).", "vdrop"),
    build_field("t_operate", "Operate time", "t_op", "s", "tx", False, "E", [1e-5, 1], "Characteristics table, row \"Operate Time\" at nominal voltage, without bounce.", "t_op", "B"),
    build_field("t_release", "Release time", "t_rel", "s", "tx", False, "E", [1e-5, 1], "Characteristics table, row \"Release Time\" (without coil diode).", "t_rel"),
    build_field("r_contact", "Contact resistance", "R_contact", "Ohm", "x", False, "E", [0, 10], "Contact Data, row \"Initial Contact Resistance\" (max, e.g. 100 mΩ at 6 V 1 A).", "ron", "B"),
    build_field("i_contact", "Rated contact current", "I_contact", "A", "x", False, "E", [0, 1000], "Contact Data, row \"Rated Load\" / \"Max Switching Current\".", "imax"),
    build_field("v_contact", "Max switching voltage", "V_contact", "V", "x", False, "E", [0, 100000], "Contact Data, row \"Max Switching Voltage\".", "vmax", "A"),
    build_field("bounce", "Contact bounce time", "t_bounce", "s", "x", False, "E", [0, 0.05], "Characteristics table, row \"Bounce Time\" (often in the operate-time footnote).", "bounce", "A"),
    build_field("coil_diode", "Built-in coil diode", "D_coil", "0/1", "t", False, "E", [0, 1], "Ordering code / schematic on page 1: \"with diode\" (often suffix D) → 1.", "diode"),
    build_package_fields()])
register_template("relay_latch", "Electromechanical · Latching relay", COIL + [
    build_field("v_set", "Set / reset voltage", "V_set", "V", "x", False, "E", [0.1, 400], "Coil Data table, column \"Set Voltage\" / \"Must Set\" (max).", "vpick"),
    build_field("t_set", "Set time", "t_set", "s", "tx", False, "E", [1e-5, 1], "Characteristics table, row \"Set Time\" (or Operate Time).", "t_op", "B"),
    build_field("pulse_min", "Minimum pulse width", "t_pulse", "s", "m", False, "E", [1e-4, 1], "Coil Data notes: \"Minimum pulse width\" / \"recommended set pulse\" (often 10 ms or 3 × set time).", "pulse_min", "B"),
    build_field("r_contact", "Contact resistance", "R_contact", "Ohm", "x", False, "E", [0, 10], "Contact Data, row \"Contact Resistance\".", "ron"),
    build_field("i_contact", "Rated contact current", "I_contact", "A", "x", False, "E", [0, 1000], "Contact Data, row \"Rated Load\".", "imax"),
    build_package_fields()])
register_template("ssr", "Electromechanical · Solid-state relay", [
    build_field("if_on", "LED operate current", "I_F(on)", "A", "x", True, "E", [1e-4, 0.1], "Input characteristics, row \"LED Operate Current\" / \"Trigger current\" (max).", "if_on", "B"),
    build_field("vf", "Input forward voltage", "V_F", "V", "t", False, "E", [0.5, 3], "Input characteristics, row \"LED Forward Voltage\" at I_F = 10 mA.", "vf"),
    build_field("ron", "On resistance", "R_on", "Ohm", "tx", False, "E", [1e-3, 1000], "Output characteristics, row \"On-state Resistance\" (DC / PhotoMOS).", "ron", "B"),
    build_field("vtm", "On-state voltage (AC)", "V_TM", "V", "tx", False, "E", [0, 3], "Output characteristics, row \"On-state Voltage Drop\" (triac SSR).", "vtm"),
    build_field("i_load", "Load current", "I_L", "A", "x", False, "E", [0, 100], "Output ratings, row \"Load Current\".", "imax"),
    build_field("t_on", "Turn-on time", "t_on", "s", "x", False, "E", [1e-7, 0.02], "Switching characteristics, row \"Turn-on Time\".", "t_on"),
    build_field("t_off", "Turn-off time", "t_off", "s", "x", False, "E", [1e-7, 0.02], "Switching characteristics, row \"Turn-off Time\".", "t_off"),
    build_field("ih", "Holding current (AC)", "I_H", "A", "x", False, "E", [0, 1], "Output characteristics, row \"Holding Current\".", "ih", "A"),
    build_package_fields()])
register_template("sw", "Electromechanical · Switch", [
    build_field("r_contact", "Contact resistance", "R_contact", "Ohm", "x", False, "E", [0, 10], "Electrical specifications, row \"Contact Resistance\" (max, initial).", "ron", "B"),
    build_field("i_rating", "Contact rating, current", "I_rating", "A", "x", False, "E", [0, 100], "Electrical specifications, row \"Rating\" (e.g. 50 mA 12 VDC).", "imax"),
    build_field("v_rating", "Contact rating, voltage", "V_rating", "V", "x", False, "E", [0, 1000], "Electrical specifications, row \"Rating\" (voltage part).", None, "A"),
    build_field("bounce", "Bounce time", "t_bounce", "s", "x", False, "E", [0, 0.05], "Electrical specifications, row \"Bounce Time\" (tactile switches: ≤ 5 ms typical).", "bounce"),
    build_field("positions", "Positions", "N_pos", "", "t", False, "M", [2, 12], "Mechanical specifications: number of positions (rotary / selector switches).", "positions"),
    build_field("life", "Electrical life", "N_ops", "cycles", "m", False, "M", [100, 1e8], "Life / Durability row (informational).", None, "A"),
    build_package_fields()])
register_template("encoder", "Electromechanical · Rotary encoder", [
    build_field("ppr", "Pulses per revolution", "PPR", "", "t", True, "E", [1, 1000], "Specifications: \"Resolution\" / \"Pulses / 360°\" (per channel).", "ppr", "B"),
    build_field("detents", "Detents", "N_det", "", "t", False, "M", [0, 1000], "Specifications: \"Detent\" / \"Click\" count per revolution.", "detents"),
    build_field("r_contact", "Contact resistance", "R_contact", "Ohm", "x", False, "E", [0, 100], "Electrical: \"Contact Resistance\" (max).", "ron", "A"),
    build_field("bounce", "Chattering / bounce", "t_bounce", "s", "x", False, "E", [0, 0.01], "Electrical: \"Chattering\" or \"Bounce\" (ms at a given speed).", "bounce", "A"),
    build_package_fields()])
register_template("amux", "Interface · Analog switch / multiplexer", [
    build_field("ron", "On resistance", "R_ON", "Ohm", "tx", True, "E", [0.1, 10000], "Electrical Characteristics, row \"ON Resistance\" (R_ON) at the supply you use; read the typ / max at V_IS = mid supply.", "ron", "B"),
    build_field("ron_vdd", "Supply for R_ON", "V_DD(R_ON)", "V", "t", False, "E", [1, 36], "Condition column of the R_ON row (V_CC / V_DD).", "ron_vdd"),
    build_field("ron_flat", "R_ON flatness", "R_FLAT", "Ohm", "tx", False, "E", [0, 1000], "Row \"ON-resistance flatness\" (ΔR_ON over the signal range); converted to the relative ron_flat.", "ron_flat", "A"),
    build_field("ton", "Turn-on / switching time", "t_ON", "s", "tx", False, "E", [1e-10, 1e-4], "Switching Characteristics, row \"t_ON\" / \"Propagation delay, select to output\".", "tsw"),
    build_field("qinj", "Charge injection", "Q_INJ", "C", "t", False, "E", [0, 1e-9], "Row \"Charge Injection\" (pC).", "qinj", "A"),
    build_field("cs_off", "Off capacitance (channel)", "C_S(OFF)", "F", "t", False, "E", [0, 1e-9], "Row \"Source OFF capacitance\" / \"C_IS\".", "cs", "A"),
    build_field("vdd", "Supply range", "V_DD", "V", "mx", False, "E", [1, 36], "Recommended Operating Conditions, row \"Supply Voltage\".", None, "A"),
    build_package_fields()])
register_template("opto", "Optoelectronics · Optocoupler", [
    build_field("ctr", "Current transfer ratio", "CTR", "%", "mtx", True, "E", [1, 10000], "Transfer characteristics, row \"Current Transfer Ratio\" at I_F and V_CE given in the conditions (rank letter: A 80-160 %, B 130-260 %…).", "ctr", "B"),
    build_field("if_test", "CTR test current", "I_F", "A", "t", False, "E", [1e-4, 0.1], "Condition column of the CTR row (typically 5 mA or 10 mA).", "if_test"),
    build_field("vf", "LED forward voltage", "V_F", "V", "tx", False, "E", [0.8, 2], "Input characteristics, row \"Forward Voltage\" at I_F = 10 mA / 20 mA.", "vf", "B"),
    build_field("vce_sat", "Collector-emitter saturation", "V_CE(sat)", "V", "x", False, "E", [0, 2], "Transfer characteristics, row \"Collector-emitter saturation voltage\" (informational; fit through bf).", None),
    build_field("tr", "Rise / fall time", "t_r", "s", "t", False, "E", [1e-8, 1e-3], "Switching characteristics, rows \"Rise time\" / \"Fall time\" at the given R_L.", "tr"),
    build_field("bvceo", "Collector-emitter voltage", "BV_CEO", "V", "m", False, "E", [1, 1000], "Absolute Maximum Ratings, row \"Collector-emitter voltage\".", "bvceo", "A"),
    build_field("ift", "Triac trigger current", "I_FT", "A", "x", False, "E", [1e-4, 0.1], "Triac optos (MOC30xx): row \"LED Trigger Current\" (max).", "ift"),
    build_field("ih", "Triac holding current", "I_H", "A", "t", False, "E", [0, 0.01], "Triac optos: row \"Holding Current\".", "ih", "A"),
    build_field("viso", "Isolation voltage", "V_ISO", "V", "m", False, "E", [100, 20000], "Isolation characteristics, row \"Isolation voltage\" (Vrms, 1 min; informational).", None, "A"),
    build_package_fields()])
register_template("fuse", "Protection · Fuse (fast / slow / breaker)", [
    build_field("i_rated", "Rated current", "I_N", "A", "t", True, "E", [1e-3, 1000], "Ordering table, column \"Current Rating\" (I_N).", "irated", "B"),
    build_field("v_rated", "Voltage rating", "V_N", "V", "x", False, "E", [1, 100000], "Ordering table, column \"Voltage Rating\".", "vrated"),
    build_field("r_cold", "Cold resistance", "R_cold", "Ohm", "t", False, "E", [1e-5, 100], "Ordering table, column \"Cold Resistance\" / \"Typical DC resistance\"; or voltage drop / I_N.", "r"),
    build_field("i2t", "Nominal melting I²t", "I²t", "A2s", "t", False, "E", [1e-6, 1e6], "Ordering table, column \"Nominal Melting I²t\" (A²s).", "i2t"),
    build_field("i_break", "Breaking capacity", "I_break", "A", "m", False, "E", [1, 1e6], "Ordering table, column \"Interrupting Rating\" (informational).", None, "A"),
    build_package_fields()], [OrderedDict([("key", "tcc"), ("label", "Time-current curve"), ("x", "i"), ("x_unit", "A"), ("y_unit", "s"), ("group", "Electrical"),
                          ("datasheet_hint", "Average Time Current Curves graph; read the opening time at 2×, 5×, 10× I_N to check i2t.")])])

# ------------------------------------------------------------------ protection, thermal
register_template("pptc", "Protection · Resettable fuse (PPTC)", [
    build_field("ihold", "Hold current", "I_hold", "A", "t", True, "E", [1e-3, 100], "Electrical characteristics, column \"I_hold\" at 25 °C.", "ihold", "B"),
    build_field("itrip", "Trip current", "I_trip", "A", "t", True, "E", [1e-3, 200], "Electrical characteristics, column \"I_trip\" at 25 °C.", "itrip", "B"),
    build_field("r_min", "Initial resistance (min)", "R_min", "Ohm", "m", False, "E", [1e-3, 100], "Column \"R_min\".", "r_min"),
    build_field("r1max", "Post-trip resistance (max)", "R1_max", "Ohm", "x", False, "E", [1e-3, 1000], "Column \"R1max\" (1 h after trip).", "r1max"),
    build_field("t_trip", "Time to trip", "t_trip", "s", "x", False, "E", [1e-3, 100], "Columns \"Max time to trip\": the time and its current (e.g. 0.1 s at 8 A); enter the current in i_ttrip.", "t_trip"),
    build_field("i_ttrip", "Current for time to trip", "I_t", "A", "t", False, "E", [0.01, 1000], "Same row, the current at which the time to trip is given.", "i_ttrip"),
    build_field("vmax", "Maximum voltage", "V_max", "V", "x", False, "E", [1, 1000], "Column \"V_max\".", "vmax"),
    build_package_fields()], [OrderedDict([("key", "ttt"), ("label", "Time to trip"), ("x", "i"), ("x_unit", "A"), ("y_unit", "s"), ("group", "Electrical"),
                          ("datasheet_hint", "Typical time-to-trip graph (trip time against fault current at 23 °C); read the time at 2×, 3×, 5× I_hold.")])])
register_template("ntc", "Sensors · NTC thermistor", [
    build_field("r25", "Resistance at 25 °C", "R25", "Ohm", "t", True, "E", [0.1, 1e8], "Part-number table, column \"R25\" (e.g. 103 = 10 kΩ).", "r25", "B"),
    build_field("beta", "B-constant", "B25/50", "K", "t", True, "E", [500, 10000], "Column \"B25/50\" or \"B25/85\" (state which pair in the notes).", "beta", "B"),
    build_field("dissipation", "Dissipation constant", "δ", "W/K", "t", False, "T", [1e-4, 1], "Characteristics, row \"Dissipation factor\" (mW/°C in still air).", "dissipation"),
    build_field("tau", "Thermal time constant", "τ", "s", "t", False, "T", [0.01, 1000], "Characteristics, row \"Thermal time constant\" (s in still air).", "tau"),
    build_field("pmax", "Max power", "P_max", "W", "x", False, "T", [1e-3, 50], "Absolute maximum, \"Rated power\" / \"Max power at 25 °C\".", "pmax", "A"),
    build_field("imax_icl", "Max steady current (ICL)", "I_max", "A", "x", False, "E", [0.01, 100], "Inrush limiters: \"Max. steady state current\" (informational).", None, "A"),
    build_package_fields()], [OrderedDict([("key", "rt"), ("label", "R/T table"), ("x", "t"), ("x_unit", "C"), ("y_unit", "Ohm"), ("group", "Electrical"),
                          ("datasheet_hint", "R/T characteristic table; three points (0, 25, 100 °C) give the Steinhart–Hart coefficients sh_a, sh_b, sh_c.")])])
register_template("ptc", "Sensors · PTC thermistor", [
    build_field("r25", "Resistance at 25 °C", "R25", "Ohm", "t", True, "E", [0.1, 1e6], "Ordering table, column \"R25\" / \"R_N\".", "r25", "B"),
    build_field("t_c", "Reference (switching) temperature", "T_ref", "C", "t", False, "E", [0, 300], "Ceramic PTC: \"Reference temperature T_ref\" / \"Curie temperature\".", "t_c", "B"),
    build_field("alpha", "Temperature coefficient", "α", "1/K", "t", False, "E", [-0.1, 0.5], "Silicon KTY: \"Temperature coefficient α\" (%/K → /100).", "alpha"),
    build_field("dissipation", "Dissipation constant", "δ", "W/K", "t", False, "T", [1e-4, 1], "Characteristics, \"Dissipation factor\".", "dissipation"),
    build_package_fields()])
register_template("rtd", "Sensors · RTD (Pt100 / Pt1000)", [
    build_field("r0", "Resistance at 0 °C", "R0", "Ohm", "t", True, "E", [10, 10000], "Ordering table: Pt100 / Pt1000 (R0).", "r0", "B"),
    build_field("tcr", "Temperature coefficient", "α", "1/K", "t", False, "E", [0.003, 0.007], "Specification: α = 0.00385 (IEC 60751) or 0.00392; converted to the CVD coefficients.", "cvd_a"),
    build_field("class", "Tolerance class", "class", "", "t", False, "E", [0, 3], "Class B / A / AA (informational).", None, "A"),
    build_field("dissipation", "Self-heating coefficient", "δ", "W/K", "t", False, "T", [1e-4, 1], "Row \"Self-heating\" (mK/mW → 1/value).", "dissipation", "A"),
    build_package_fields()])
register_template("tcouple", "Sensors · Thermocouple", [
    build_field("type", "Thermocouple type", "type", "", "t", True, "E", [0, 10], "Type letter (K, J, T, E, N) → variant.", None, "B"),
    build_field("r_loop", "Loop resistance", "R_loop", "Ohm", "t", False, "E", [0.1, 1000], "Wire table: Ω/m × length (both legs).", "r", "A"),
    build_field("t_max", "Max temperature", "T_max", "C", "x", False, "T", [0, 2000], "Specifications: \"Temperature range\" (informational).", None, "A")])
register_template("ldr", "Sensors · Photoresistor (LDR)", [
    build_field("r10", "Light resistance at 10 lx", "R10", "Ohm", "mx", True, "O", [10, 1e7], "Characteristics table, column \"Light resistance (10 lux)\" (often a min–max range).", "r10", "B"),
    build_field("gamma", "Gamma", "γ", "", "t", False, "O", [0.3, 1.2], "Column \"γ (100/10)\" or \"γ\".", "gamma", "B"),
    build_field("r_dark", "Dark resistance", "R_dark", "Ohm", "m", False, "O", [1e3, 1e9], "Column \"Dark resistance\" (min, after 10 s).", "r_dark"),
    build_field("t_rise", "Response time, rise", "t_r", "s", "t", False, "O", [1e-4, 1], "Column \"Response time rise / decay\" (ms).", "t_rise", "A"),
    build_field("t_fall", "Response time, decay", "t_f", "s", "t", False, "O", [1e-4, 1], "Same column, decay value.", "t_fall", "A"),
    build_package_fields()])
register_template("ferrite", "Passive · Ferrite bead", [
    build_field("z100", "Impedance at 100 MHz", "Z100", "Ohm", "t", True, "E", [1, 10000], "Ordering table, column \"Impedance at 100 MHz\" (±25 %).", "z100", "B"),
    build_field("dcr", "DC resistance", "R_DC", "Ohm", "x", False, "E", [1e-4, 10], "Ordering table, column \"DC Resistance\" (max).", "dcr", "B"),
    build_field("irated", "Rated current", "I_R", "A", "x", False, "E", [1e-3, 30], "Ordering table, column \"Rated Current\".", "irated"),
    build_field("f_srf", "Impedance peak frequency", "f_peak", "Hz", "t", False, "E", [1e6, 1e10], "Impedance vs frequency graph: frequency of the |Z| peak.", "f_srf", "A"),
    build_package_fields()])
register_template("mov", "Protection · Varistor (MOV)", [
    build_field("v1ma", "Varistor voltage at 1 mA", "V_1mA", "V", "mtx", True, "E", [1, 5000], "Ratings table, column \"Varistor Voltage V_1mA\" (±10 %).", "v1ma", "B"),
    build_field("vac_max", "Max AC voltage", "V_rms", "V", "x", False, "E", [1, 3000], "Column \"Max. allowable voltage AC (rms)\".", None),
    build_field("vc", "Clamping voltage", "V_C", "V", "x", False, "E", [1, 10000], "Column \"Max. clamping voltage V_C at I_P\"; with I_P it fits alpha.", None),
    build_field("ip", "Clamping test current", "I_P", "A", "t", False, "E", [0.1, 1000], "Same column, the test current I_P.", None),
    build_field("energy", "Energy rating", "W_max", "J", "x", False, "E", [0.01, 10000], "Column \"Energy (10/1000 µs)\".", "e_max"),
    build_field("c", "Capacitance", "C", "F", "t", False, "E", [1e-12, 1e-7], "Column \"Typical capacitance at 1 kHz\".", "c"),
    build_package_fields()])
register_template("gdt", "Protection · Gas discharge tube", [
    build_field("v_spark", "DC spark-over voltage", "V_s(DC)", "V", "mtx", True, "E", [50, 10000], "Electrical characteristics, \"DC spark-over voltage\" (100 V/s).", "v_spark", "B"),
    build_field("v_imp", "Impulse spark-over voltage", "V_s(imp)", "V", "x", False, "E", [50, 20000], "Row \"Impulse spark-over at 100 V/µs\" / \"1 kV/µs\"; fits k_imp.", None),
    build_field("v_arc", "Arc voltage", "V_arc", "V", "t", False, "E", [5, 100], "Row \"Arc voltage\".", "v_arc"),
    build_field("c", "Capacitance", "C", "F", "x", False, "E", [1e-13, 1e-10], "Row \"Capacitance\" (pF).", None, "A"),
    build_package_fields()])
register_template("esd", "Protection · ESD / TVS array", [
    build_field("vrwm", "Reverse working voltage", "V_RWM", "V", "x", True, "E", [1, 100], "Electrical characteristics, row \"Reverse working voltage V_RWM\".", "vrwm", "B"),
    build_field("vbr", "Breakdown voltage", "V_BR", "V", "m", False, "E", [1, 200], "Row \"Breakdown voltage V_BR\" at I_T.", "vbr"),
    build_field("vc", "Clamping voltage", "V_C", "V", "x", False, "E", [1, 300], "Row \"Clamping voltage\" at I_PP (8/20 µs).", "vc"),
    build_field("ipp", "Peak pulse current", "I_PP", "A", "x", False, "E", [0.1, 200], "Same row, I_PP.", "ipp", "A"),
    build_field("cj", "Line capacitance", "C_J", "F", "tx", False, "E", [1e-13, 1e-9], "Row \"Line capacitance / Junction capacitance\" (I/O to GND).", "cj", "B"),
    build_package_fields()])
register_template("diac", "Diodes · DIAC / SIDAC / TSS", [
    build_field("vbo", "Breakover voltage", "V_BO", "V", "mtx", True, "E", [5, 1000], "Electrical characteristics, row \"Breakover voltage V_BO\".", "vbo", "B"),
    build_field("dv", "Breakover voltage symmetry / fold-back", "ΔV", "V", "t", False, "E", [0, 100], "Row \"Dynamic breakover voltage ΔV\" (DIAC).", "dv"),
    build_field("ih", "Holding current", "I_H", "A", "t", False, "E", [1e-6, 1], "Row \"Holding current\" (SIDAC / TSS).", "ih", "A"),
    build_package_fields()])
register_template("crd", "Diodes · Current-regulating diode", [
    build_field("ip", "Regulated current", "I_P", "A", "mtx", True, "E", [1e-5, 0.1], "Electrical characteristics, \"Pinch-off current I_P\" at V_T.", "ip", "B"),
    build_field("vk", "Knee (limiting) voltage", "V_K", "V", "x", False, "E", [0.5, 10], "Row \"Limiting voltage V_L\" / \"knee voltage\".", "vk"),
    build_field("pov", "Peak operating voltage", "POV", "V", "x", False, "E", [5, 200], "Absolute maximum, \"Peak operating voltage\".", "vmax", "A"),
    build_package_fields()])
register_template("scr", "Diodes · SCR", [
    build_field("igt", "Gate trigger current", "I_GT", "A", "x", True, "E", [1e-6, 0.2], "Electrical characteristics, row \"Gate trigger current I_GT\" (max).", "igt", "B"),
    build_field("vgt", "Gate trigger voltage", "V_GT", "V", "x", False, "E", [0.2, 3], "Row \"Gate trigger voltage V_GT\".", "vgt"),
    build_field("ih", "Holding current", "I_H", "A", "x", False, "E", [1e-5, 0.5], "Row \"Holding current I_H\".", "ih", "B"),
    build_field("vtm", "On-state voltage", "V_TM", "V", "x", False, "E", [0.5, 3], "Row \"On-state voltage V_TM\" at I_TM.", "vtm"),
    build_field("vdrm", "Repetitive off-state voltage", "V_DRM", "V", "x", False, "E", [10, 8000], "Absolute maximum, \"V_DRM / V_RRM\".", "vdrm"),
    build_field("it_rms", "RMS on-state current", "I_T(RMS)", "A", "x", False, "E", [0.1, 5000], "Absolute maximum, \"I_T(RMS)\" (informational).", None, "A"),
    build_package_fields()])
register_template("triac", "Diodes · TRIAC", [
    build_field("igt", "Gate trigger current", "I_GT", "A", "x", True, "E", [1e-4, 0.2], "Electrical characteristics, \"I_GT\" per quadrant; use the largest of Q1–Q3.", "igt", "B"),
    build_field("ih", "Holding current", "I_H", "A", "x", False, "E", [1e-4, 0.5], "Row \"Holding current I_H\".", "ih", "B"),
    build_field("vtm", "On-state voltage", "V_TM", "V", "x", False, "E", [0.5, 3], "Row \"V_TM\" at I_TM.", "vtm"),
    build_field("vdrm", "Repetitive off-state voltage", "V_DRM", "V", "x", False, "E", [10, 2000], "Absolute maximum, \"V_DRM\".", "vdrm"),
    build_field("it_rms", "RMS on-state current", "I_T(RMS)", "A", "x", False, "E", [0.1, 100], "Absolute maximum, \"I_T(RMS)\" (informational).", None, "A"),
    build_package_fields()])
register_template("bridge", "Diodes · Bridge rectifier", [
    build_field("vf", "Forward voltage per element", "V_F", "V", "x", True, "E", [0.2, 3], "Electrical characteristics, \"Forward voltage drop per element\" at I_F.", "vf", "B"),
    build_field("if_test", "VF test current", "I_F", "A", "t", False, "E", [0.01, 100], "Condition of the V_F row.", "if_test"),
    build_field("io", "Average rectified current", "I_O", "A", "x", False, "E", [0.1, 100], "Maximum ratings, \"Average rectified output current\".", "irated", "B"),
    build_field("vrrm", "Repetitive reverse voltage", "V_RRM", "V", "x", False, "E", [10, 3000], "Maximum ratings, \"V_RRM\".", "bv"),
    build_field("ifsm", "Surge current", "I_FSM", "A", "x", False, "E", [1, 2000], "Maximum ratings, \"Peak forward surge current\" (informational).", None, "A"),
    build_package_fields()])
register_template("diode2", "Diodes · Dual diode", [
    build_field("vf", "Forward voltage", "V_F", "V", "x", True, "E", [0.1, 2], "Electrical characteristics, \"Forward voltage\" at I_F (per diode).", None, "B"),
    build_field("if_test", "VF test current", "I_F", "A", "t", False, "E", [1e-5, 1], "Condition of the V_F row.", None),
    build_field("vr", "Reverse voltage", "V_R", "V", "x", False, "E", [1, 1000], "Maximum ratings, \"V_RRM\" / \"V_R\".", "bv"),
    build_field("trr", "Reverse recovery time", "t_rr", "s", "x", False, "E", [1e-10, 1e-5], "Row \"t_rr\".", "tt", "A"),
    build_field("cj", "Junction capacitance", "C_J", "F", "x", False, "E", [1e-13, 1e-9], "Row \"C_T / C_D\" at V_R.", "cj0", "A"),
    build_package_fields()])

# ------------------------------------------------------------------ crystals, oscillators
register_template("xtal", "Timing · Crystal", [
    build_field("freq", "Nominal frequency", "f_0", "Hz", "t", True, "E", [1e3, 1e9], "Ordering code / Electrical specifications, \"Nominal frequency\".", "freq", "B"),
    build_field("cl", "Load capacitance", "C_L", "F", "t", True, "E", [1e-12, 5e-11], "Electrical specifications, \"Load capacitance C_L\" (ordering option, e.g. 12 / 18 / 20 pF).", "cl", "B"),
    build_field("esr", "Equivalent series resistance", "ESR", "Ohm", "x", False, "E", [1, 2e5], "Electrical specifications, \"ESR / Series resistance R1\" (max).", "esr", "B"),
    build_field("c0", "Shunt capacitance", "C_0", "F", "x", False, "E", [1e-13, 1e-11], "Electrical specifications, \"Shunt capacitance C0\" (max).", "c0"),
    build_field("c1", "Motional capacitance", "C_1", "F", "t", False, "E", [1e-16, 1e-13], "\"Motional capacitance C1\" (fF), often only in the extended table.", "cm"),
    build_field("tol", "Frequency tolerance", "Δf/f", "ppm", "x", False, "E", [0, 1000], "\"Frequency tolerance at 25 °C\".", "ppm", "A"),
    build_field("drive", "Drive level", "DL", "W", "x", False, "E", [1e-8, 1e-3], "\"Drive level\" (µW).", "drive_max", "A"),
    build_package_fields()])
register_template("resonator", "Timing · Ceramic resonator", [
    build_field("freq", "Oscillation frequency", "f_osc", "Hz", "t", True, "E", [1e5, 1e8], "Ordering table, \"Oscillating frequency\".", "freq", "B"),
    build_field("cl_int", "Built-in load capacitance", "C_L1, C_L2", "F", "t", False, "E", [0, 1e-10], "Ordering table, \"Built-in load capacitance\" (each side).", "cl_int", "B"),
    build_field("rm", "Resonant resistance", "R_1", "Ohm", "x", False, "E", [1, 1000], "Equivalent circuit constants table, \"R1\".", "rm", "A"),
    build_field("tol", "Frequency tolerance", "Δf/f", "%", "x", False, "E", [0, 5], "\"Initial tolerance\".", "tol", "A"),
    build_package_fields()])
register_template("xo", "Timing · Oscillator module", [
    build_field("freq", "Output frequency", "f_out", "Hz", "t", True, "E", [1e3, 2e9], "Ordering code, \"Frequency\".", "freq", "B"),
    build_field("vdd", "Supply voltage", "V_DD", "V", "mtx", False, "E", [1, 6], "Electrical specifications, \"Supply voltage\".", "vdd_min"),
    build_field("idd", "Supply current", "I_DD", "A", "x", False, "E", [1e-6, 0.1], "Electrical specifications, \"Supply current\" at your frequency, no load.", "idd"),
    build_field("tr", "Rise / fall time", "t_r", "s", "x", False, "E", [1e-10, 1e-7], "\"Rise / fall time\" (10–90 %).", "tr"),
    build_field("startup", "Start-up time", "t_start", "s", "x", False, "E", [1e-5, 0.1], "\"Start-up time\".", "startup"),
    build_field("stability", "Frequency stability", "Δf/f", "ppm", "x", False, "E", [0, 1000], "\"Frequency stability\" over temperature (informational).", None, "A"),
    build_field("pull", "Pull range (VCXO)", "APR", "ppm", "t", False, "E", [0, 1000], "VCXO: \"Absolute pull range\".", "pull", "A"),
    build_package_fields()])

# ------------------------------------------------------------------ motors, actuators, audio
register_template("dcmotor", "Motors · DC motor", [
    build_field("v_rated", "Rated voltage", "V_N", "V", "t", True, "E", [0.5, 400], "Specification table, \"Rated voltage\".", "v_rated", "B"),
    build_field("rpm_noload", "No-load speed", "n_0", "rpm", "t", True, "M", [1, 100000], "Specification table, \"No-load speed\".", "rpm_noload", "B"),
    build_field("i_noload", "No-load current", "I_0", "A", "t", False, "E", [1e-4, 100], "Specification table, \"No-load current\".", "i_noload"),
    build_field("i_stall", "Stall current", "I_S", "A", "t", True, "E", [1e-3, 1000], "Specification table, \"Stall current\" (or rated voltage / terminal resistance).", "i_stall", "B"),
    build_field("t_stall", "Stall torque", "T_S", "N·m", "t", False, "M", [1e-6, 100], "Specification table, \"Stall torque\" (mN·m, g·cm × 9.81e-5).", None),
    build_field("r_term", "Terminal resistance", "R", "Ohm", "t", False, "E", [0.01, 1000], "\"Terminal resistance\" (overrides V/I_stall).", None, "A"),
    build_field("l", "Terminal inductance", "L", "H", "t", False, "E", [1e-6, 1], "\"Terminal inductance\".", "l"),
    build_field("j", "Rotor inertia", "J", "kg·m²", "t", False, "M", [1e-10, 1], "\"Rotor inertia\" (g·cm² × 1e-7).", None, "A"),
    build_field("gear", "Gear ratio", "i", "", "t", False, "M", [1, 10000], "Gear motors: \"Reduction ratio\".", "gear"),
    build_package_fields()])
register_template("stepper", "Motors · Stepper motor", [
    build_field("step_angle", "Step angle", "θ_step", "deg", "t", True, "M", [0.1, 90], "Specification table, \"Step angle\" (1.8° → 200 steps).", "steps", "B"),
    build_field("i_rated", "Rated current per phase", "I_N", "A", "t", True, "E", [0.01, 20], "Specification table, \"Rated current\" / \"Current per phase\".", "i_rated", "B"),
    build_field("r_phase", "Phase resistance", "R_ph", "Ohm", "t", True, "E", [0.1, 1000], "Specification table, \"Phase resistance\".", "r_phase", "B"),
    build_field("l_phase", "Phase inductance", "L_ph", "H", "t", False, "E", [1e-5, 1], "Specification table, \"Phase inductance\".", "l_phase"),
    build_field("t_hold", "Holding torque", "T_H", "N·m", "t", False, "M", [1e-4, 50], "Specification table, \"Holding torque\" (kg·cm × 0.098).", "t_hold"),
    build_field("t_detent", "Detent torque", "T_D", "N·m", "t", False, "M", [0, 5], "\"Detent torque\".", "t_detent", "A"),
    build_field("j", "Rotor inertia", "J", "kg·m²", "t", False, "M", [1e-9, 0.01], "\"Rotor inertia\" (g·cm² × 1e-7).", "j"),
    build_field("gear", "Gear ratio", "i", "", "t", False, "M", [1, 1000], "Geared steppers (28BYJ-48: 63.68).", "gear"),
    build_package_fields()])
register_template("servo", "Motors · RC servo", [
    build_field("range", "Travel", "θ", "deg", "t", True, "M", [10, 360], "Specification, \"Operating angle\" / \"Travel\".", "range", "B"),
    build_field("speed", "Operating speed", "ω", "deg/s", "t", False, "M", [10, 5000], "Specification, \"Speed\" (s / 60° → 60 / value).", "speed", "B"),
    build_field("pw_min", "Pulse width at 0°", "PW_min", "s", "t", False, "E", [3e-4, 2e-3], "\"Pulse width range\" (e.g. 500–2500 µs or 1000–2000 µs).", "pw_min"),
    build_field("pw_max", "Pulse width at full travel", "PW_max", "s", "t", False, "E", [1e-3, 3e-3], "Same row, upper end.", "pw_max"),
    build_field("i_stall", "Stall current", "I_stall", "A", "x", False, "E", [0.01, 20], "\"Stall current\".", "i_stall"),
    build_field("i_idle", "Idle current", "I_idle", "A", "t", False, "E", [0, 0.1], "\"Idle / standby current\".", "i_idle", "A"),
    build_field("v_min", "Operating voltage (min)", "V_min", "V", "m", False, "E", [2, 12], "\"Operating voltage\".", "v_min"),
    build_package_fields()])
register_template("bldc", "Motors · BLDC motor", [
    build_field("kv", "Velocity constant", "Kv", "rpm/V", "t", True, "M", [1, 100000], "Specification, \"KV\".", "kv", "B"),
    build_field("r_phase", "Phase resistance", "R_ph", "Ohm", "t", True, "E", [1e-3, 100], "\"Internal resistance\" (line-to-line / 2).", "r_phase", "B"),
    build_field("poles", "Pole count", "p", "", "t", False, "M", [2, 100], "\"Configuration\" (e.g. 12N14P → 14 poles).", "poles", "B"),
    build_field("l_phase", "Phase inductance", "L_ph", "H", "t", False, "E", [1e-7, 0.1], "\"Inductance\" (line-to-line / 2).", "l_phase", "A"),
    build_package_fields()])
register_template("solenoid", "Motors · Solenoid", [
    build_field("v_rated", "Rated voltage", "V_N", "V", "t", True, "E", [1, 400], "Specification, \"Rated voltage\".", "v_rated", "B"),
    build_field("r", "Coil resistance", "R", "Ohm", "t", True, "E", [0.1, 10000], "Specification, \"Coil resistance\".", "r", "B"),
    build_field("stroke", "Stroke", "s", "m", "t", False, "M", [1e-4, 0.1], "Specification, \"Stroke\" (mm).", "stroke", "B"),
    build_field("force", "Holding force", "F", "N", "t", False, "M", [0.01, 1000], "Force vs stroke graph at rated voltage (informational; fits l_in).", None),
    build_field("duty", "Duty cycle", "ED", "%", "x", False, "T", [1, 100], "\"Duty cycle\" (informational, W_RATING for long energisation).", None, "A"),
    build_package_fields()])
register_template("buzzer", "Audio · Buzzer", [
    build_field("f0", "Resonant / rated frequency", "f_0", "Hz", "t", True, "E", [100, 20000], "Specification, \"Resonant frequency\" / \"Oscillation frequency\".", "f0", "B"),
    build_field("v_rated", "Rated voltage", "V_N", "V", "mtx", False, "E", [1, 50], "Specification, \"Rated voltage\" / \"Operating voltage\".", "v_rated", "B"),
    build_field("i_rated", "Rated current", "I_N", "A", "x", False, "E", [1e-4, 0.5], "Specification, \"Current consumption\" at rated voltage.", "i_rated", "B"),
    build_field("r", "Coil resistance (magnetic)", "R", "Ohm", "t", False, "E", [1, 1000], "Magnetic transducers: \"Coil resistance\".", "r"),
    build_field("c", "Capacitance (piezo)", "C", "F", "t", False, "E", [1e-10, 1e-6], "Piezo elements: \"Capacitance at 1 kHz\".", "c"),
    build_field("spl", "Sound pressure level", "SPL", "dB", "m", False, "E", [40, 130], "\"Sound output at 10 cm\" (informational).", None, "A"),
    build_package_fields()])
register_template("speaker", "Audio · Speaker", [
    build_field("z", "Nominal impedance", "Z", "Ohm", "t", True, "E", [1, 100], "Specification, \"Impedance\".", "z", "B"),
    build_field("re", "DC resistance", "R_e", "Ohm", "t", False, "E", [0.5, 100], "Thiele–Small table, \"Re\".", "re"),
    build_field("fs", "Resonance frequency", "f_s", "Hz", "t", False, "E", [10, 10000], "Specification, \"Resonance frequency F0 / Fs\".", "fs", "B"),
    build_field("le", "Voice-coil inductance", "L_e", "H", "t", False, "E", [1e-6, 0.01], "Thiele–Small table, \"Le\".", "le", "A"),
    build_field("qms", "Mechanical Q", "Q_ms", "", "t", False, "E", [0.5, 20], "Thiele–Small table, \"Qms\".", "qms", "A"),
    build_field("qes", "Electrical Q", "Q_es", "", "t", False, "E", [0.1, 10], "Thiele–Small table, \"Qes\".", "qes", "A"),
    build_field("p_rated", "Rated power", "P", "W", "x", False, "E", [0.01, 1000], "\"Rated input power\".", "p_rated", "B"),
    build_package_fields()])
register_template("mic", "Audio · Microphone", [
    build_field("sens", "Sensitivity", "S", "dBV/Pa", "t", True, "E", [-80, -10], "Specification, \"Sensitivity\" at 1 kHz, 94 dB SPL (dBV/Pa; dBFS for PDM).", "sens", "B"),
    build_field("i_d", "Current consumption", "I_D", "A", "x", False, "E", [1e-6, 0.01], "\"Current consumption\" (electret: at the standard load).", "i_d"),
    build_field("vdd", "Supply / operating voltage", "V_S", "V", "mtx", False, "E", [0.5, 12], "\"Standard operating voltage\".", None, "A"),
    build_field("snr", "Signal-to-noise ratio", "SNR", "dB", "t", False, "E", [30, 90], "\"S/N ratio\" (informational).", None, "A"),
    build_package_fields()])
register_template("audioamp", "Audio · Audio amplifier", [
    build_field("gain", "Voltage gain", "A_V", "V/V", "t", True, "E", [1, 1000], "Electrical characteristics, \"Gain\" (dB → 10^(dB/20)); LM386: 20 / 200.", "gain", "B"),
    build_field("pout", "Output power", "P_O", "W", "t", False, "E", [0.01, 500], "\"Output power at THD+N = 10 %\" and the load.", "pout"),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", False, "E", [1e-5, 0.2], "\"Quiescent current\".", "iq"),
    build_field("eff", "Efficiency", "η", "", "t", False, "E", [0.1, 0.98], "\"Efficiency\" at rated power.", "eff"),
    build_field("vdd", "Supply range", "V_DD", "V", "mx", False, "E", [1, 60], "Recommended operating conditions.", None, "A"),
    build_package_fields()] + build_thermal_fields())
register_template("peltier", "Motors · Peltier module", [
    build_field("imax", "Max current", "I_max", "A", "x", True, "E", [0.1, 50], "Specification, \"I_max\".", None, "B"),
    build_field("vmax", "Max voltage", "V_max", "V", "x", True, "E", [0.5, 100], "Specification, \"V_max\" (r ≈ V_max / I_max at ΔT = 0).", "r", "B"),
    build_field("dtmax", "Max temperature difference", "ΔT_max", "K", "t", False, "T", [10, 100], "Specification, \"ΔT_max\" (fits the Seebeck coefficient).", "seebeck"),
    build_package_fields()])

# ------------------------------------------------------------------ passives
register_template("pot_dual", "Passive · Dual potentiometer", [
    build_field("r", "Total resistance", "R", "Ohm", "t", True, "E", [10, 1e7], "Ordering code, \"Resistance\" (B103 = 10 kΩ linear, A = log).", "r", "B"),
    build_field("taper", "Taper", "taper", "", "t", False, "E", [0, 2], "Ordering code taper letter: B linear, A audio (log), C reverse log → variant.", None, "B"),
    build_field("tol", "Tolerance", "±tol", "%", "t", False, "E", [1, 30], "\"Total resistance tolerance\".", None, "A"),
    build_field("pmax", "Power rating", "P", "W", "x", False, "T", [0.01, 5], "\"Rated power\".", None, "A"),
    build_package_fields()])
register_template("rnet", "Passive · Resistor network", [
    build_field("r", "Resistance", "R", "Ohm", "t", True, "E", [0.1, 1e8], "Part-number decoder (e.g. 4D02WGJ0103 → 10 kΩ).", "r", "B"),
    build_field("n", "Number of resistors", "N", "", "t", True, "E", [2, 16], "Circuit diagram on page 1 (isolated / bussed and count) → variant.", None, "B"),
    build_field("tol", "Tolerance", "±tol", "%", "t", False, "E", [0.01, 20], "Tolerance letter (F 1 %, J 5 %).", "tol", "A"),
    build_package_fields()])
register_template("cmc", "Passive · Common-mode choke", [
    build_field("l", "Inductance per winding", "L", "H", "mt", True, "E", [1e-7, 1], "Ordering table, \"Inductance\" (per line, at 10 kHz / 100 kHz).", "l", "B"),
    build_field("dcr", "DC resistance per line", "R_DC", "Ohm", "x", False, "E", [1e-4, 50], "Ordering table, \"DC Resistance\".", "dcr", "B"),
    build_field("irated", "Rated current", "I_R", "A", "x", False, "E", [0.01, 100], "Ordering table, \"Rated Current\".", "irated"),
    build_field("l_leak", "Leakage inductance", "L_leak", "H", "t", False, "E", [0, 0.01], "\"Leakage inductance\" (→ k = 1 − L_leak / L).", "k", "A"),
    build_field("z100", "Common-mode impedance at 100 MHz", "Z_CM", "Ohm", "t", False, "E", [1, 100000], "Impedance graph or table (informational for USB / CAN chokes).", None, "A"),
    build_package_fields()])
register_template("cap3", "Passive · Feed-through capacitor / EMI filter", [
    build_field("c", "Capacitance", "C", "F", "t", True, "E", [1e-12, 1e-5], "Ordering table, \"Capacitance\".", "c", "B"),
    build_field("irated", "Rated current", "I_R", "A", "x", False, "E", [0.01, 50], "Ordering table, \"Rated current\" (through conductor).", None),
    build_field("rdc", "DC resistance", "R_DC", "Ohm", "x", False, "E", [1e-4, 1], "Ordering table, \"DC resistance\".", "rdc"),
    build_field("vrated", "Rated voltage", "V_R", "V", "x", False, "E", [1, 2000], "Ordering table, \"Rated voltage\".", None, "A"),
    build_package_fields()])
register_template("xfmr_multi", "Passive · Transformer (multi-winding)", [
    build_field("lp", "Primary inductance", "L_P", "H", "mt", True, "E", [1e-7, 100], "Electrical specifications, \"Primary inductance\" (at f, level).", "lp", "B"),
    build_field("ratio", "Turns ratio (Np:Ns)", "n", "", "t", True, "E", [0.001, 1000], "Electrical specifications, \"Turns ratio\" (Ns / Np as the ratio param).", "ratio", "B"),
    build_field("ratio2", "Second winding ratio", "n2", "", "t", False, "E", [0.001, 1000], "Dual / flyback aux winding turns ratio.", "ratio2"),
    build_field("l_leak", "Leakage inductance", "L_leak", "H", "x", False, "E", [0, 0.1], "\"Leakage inductance\" (secondaries shorted) → k.", "k"),
    build_field("rp", "Primary DCR", "R_P", "Ohm", "x", False, "E", [0, 1000], "\"DC resistance, primary\".", "rp"),
    build_field("rs", "Secondary DCR", "R_S", "Ohm", "x", False, "E", [0, 1000], "\"DC resistance, secondary\".", "rs"),
    build_field("n_ct", "Current transformer turns", "N", "", "t", False, "E", [1, 10000], "Current-sense transformers: \"Turns ratio 1:N\".", "n"),
    build_field("viso", "Isolation voltage", "V_ISO", "V", "m", False, "E", [100, 20000], "\"Hi-pot / isolation\" (informational).", None, "A"),
    build_package_fields()])
register_template("jumper", "Connectors · Jumper / solder jumper", [
    build_field("r", "Resistance when closed", "R", "Ohm", "x", False, "E", [0, 1], "0 Ω link datasheet, \"Resistance\" (≤ 50 mΩ typical).", "r", "A"),
    build_field("irated", "Rated current", "I_R", "A", "x", False, "E", [0.01, 50], "0 Ω link: \"Rated current\" (informational).", None, "A"),
    build_package_fields()])
register_template("net_tie", "Connectors · Net tie", [build_package_fields()])
register_template("strain", "Sensors · Strain gauge", [
    build_field("r0", "Nominal resistance", "R_0", "Ohm", "t", True, "E", [50, 10000], "Specification, \"Resistance\" (120 / 350 / 1000 Ω).", "r0", "B"),
    build_field("gf", "Gauge factor", "k", "", "t", True, "E", [0.5, 200], "Specification, \"Gauge factor\".", "gf", "B"),
    build_package_fields()])

# ------------------------------------------------------------------ transistors and switching ICs
register_template("darr", "Transistors · Darlington array", [
    build_field("vce_sat", "Collector-emitter saturation", "V_CE(sat)", "V", "x", True, "E", [0.3, 3], "Electrical characteristics, \"V_CE(sat)\" at I_C = 200 mA (or 350 mA).", "vce_sat", "B"),
    build_field("imax", "Output current per channel", "I_C", "A", "x", False, "E", [0.01, 2], "Absolute maximum, \"Output current\".", "imax", "B"),
    build_field("rin", "Input resistance", "R_IN", "Ohm", "t", False, "E", [100, 1e5], "Equivalent schematic: series input resistor (2.7 kΩ for ULN2003).", "rin"),
    build_field("vce_max", "Output voltage", "V_CE", "V", "x", False, "E", [5, 100], "Absolute maximum, \"Output voltage\" (informational).", None, "A"),
    build_package_fields()] + build_thermal_fields())
register_template("loadsw", "Power · Load switch / eFuse / ideal diode", [
    build_field("ron", "On resistance", "R_ON", "Ohm", "tx", True, "E", [1e-4, 10], "Electrical characteristics, \"ON-state resistance\" at your V_IN.", "ron", "B"),
    build_field("t_rise", "Output rise time", "t_R", "s", "t", False, "E", [1e-7, 0.1], "Switching characteristics, \"V_OUT rise time\" (often set by CT).", "t_rise", "B"),
    build_field("ilim", "Current limit", "I_LIM", "A", "mtx", False, "E", [0.01, 30], "\"Current limit\" (eFuse: formula with R_ILIM → k_ilim).", "ilim"),
    build_field("von", "ON threshold", "V_IH", "V", "x", False, "E", [0.3, 5], "\"ON pin high-level input voltage\".", "von"),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", False, "E", [1e-8, 0.01], "\"Quiescent current\".", "iq", "A"),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", False, "E", [0.5, 80], "Recommended operating conditions.", None, "A"),
    build_package_fields()] + build_thermal_fields())
register_template("hbridge2", "Motors · Dual H-bridge driver", [
    build_field("ron", "Output on resistance (HS + LS)", "R_DS(on)", "Ohm", "tx", True, "E", [0.01, 10], "Electrical characteristics, \"HS + LS on resistance\".", "ron", "B"),
    build_field("ilim", "Output current / limit", "I_OUT", "A", "x", False, "E", [0.05, 20], "\"Continuous output current\" or \"Overcurrent protection\".", "ilim"),
    build_field("vm", "Motor supply range", "V_M", "V", "mx", False, "E", [1, 60], "Recommended operating conditions, \"VM\".", None, "A"),
    build_package_fields()] + build_thermal_fields())
register_template("stepdrv", "Motors · Stepper driver", [
    build_field("rsense", "Sense resistor", "R_S", "Ohm", "t", True, "E", [0.01, 2], "Module / board: the sense resistors (R100 = 0.1 Ω, R068 = 0.068 Ω).", "rsense", "B"),
    build_field("ilim", "Current limit", "I_TRIP", "A", "t", False, "E", [0.05, 5], "From VREF: A4988 I = VREF / (8 · R_S), DRV8825 I = VREF / (5 · R_S).", "ilim", "B"),
    build_field("ron", "Output on resistance", "R_DS(on)", "Ohm", "tx", False, "E", [0.05, 5], "\"Output on resistance\" (source + sink).", "ron"),
    build_field("toff", "Fixed off time", "t_OFF", "s", "t", False, "E", [1e-6, 1e-4], "\"Fixed off-time\" (A4988 ~20 µs).", "toff", "A"),
    build_package_fields()] + build_thermal_fields())

# ------------------------------------------------------------------ analog ICs
register_template("inamp", "Analog · Instrumentation amplifier", [
    build_field("rf", "Gain-equation resistor", "R_F", "Ohm", "t", False, "E", [1000, 2e5], "Gain equation: G = 1 + 49.4 kΩ / R_G → R_F = 24.7 kΩ (AD620); INA128: 50 kΩ / R_G → 25 kΩ.", "rf", "B"),
    build_field("gain", "Fixed gain", "G", "V/V", "t", False, "E", [0.1, 10000], "Fixed-gain parts / difference amps: \"Gain\".", "gain"),
    build_field("gbw", "Gain-bandwidth", "GBW", "Hz", "t", False, "E", [1e3, 1e9], "\"Bandwidth\" at G = 1 or GBW.", "gbw", "B"),
    build_field("slew", "Slew rate", "SR", "V/s", "t", False, "E", [1e3, 1e9], "\"Slew rate\" (V/µs × 1e6).", "slew"),
    build_field("vos", "Input offset voltage", "V_OS", "V", "tx", False, "E", [0, 0.01], "\"Input offset voltage\" (RTI).", "vos"),
    build_field("cmrr", "CMRR", "CMRR", "dB", "mt", False, "E", [40, 160], "\"Common-mode rejection\" at your gain.", "cmrr_db", "A"),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", False, "E", [1e-6, 0.05], "\"Quiescent current\".", "iq", "A"),
    build_package_fields()])
register_template("csa", "Analog · Current-sense amplifier", [
    build_field("gain", "Gain", "G", "V/V", "t", True, "E", [1, 1000], "Gain option of the part number (INA180A1 = 20, A2 = 50, A3 = 100, A4 = 200).", "gain", "B"),
    build_field("bw", "Bandwidth", "BW", "Hz", "t", False, "E", [1e3, 1e8], "\"Bandwidth\" (−3 dB) at your gain.", "bw"),
    build_field("vos", "Offset voltage", "V_OS", "V", "tx", False, "E", [0, 0.01], "\"Offset voltage, RTI\".", "vos"),
    build_field("vcm", "Common-mode range", "V_CM", "V", "mx", False, "E", [-20, 120], "\"Common-mode input range\".", "vcm_max"),
    build_package_fields()])
register_template("isense_hall", "Sensors · Hall current sensor", [
    build_field("sens", "Sensitivity", "Sens", "V/A", "t", True, "E", [1e-3, 10], "Electrical characteristics, \"Sensitivity\" (mV/A) for your current range option.", "sens", "B"),
    build_field("r_ip", "Primary conductor resistance", "R_IP", "Ohm", "t", False, "E", [1e-5, 0.1], "\"Internal conductor resistance\".", "r_ip"),
    build_field("bw", "Bandwidth", "BW", "Hz", "t", False, "E", [1e3, 1e6], "\"Bandwidth\" (−3 dB) or rise time.", "bw"),
    build_field("vq", "Zero-current output", "V_IOUT(Q)", "V", "t", False, "E", [0, 5], "\"Zero current output voltage\" (V_CC × 0.5 ratiometric).", "vq", "A"),
    build_package_fields()])
register_template("mult", "Analog · Multiplier", [
    build_field("scale", "Scale factor", "SF", "V", "t", False, "E", [0.1, 20], "Transfer function W = (X1 − X2)(Y1 − Y2) / SF + Z (AD633: 10 V).", "scale", "B"),
    build_field("bw", "Bandwidth", "BW", "Hz", "t", False, "E", [1e3, 1e9], "\"Small-signal bandwidth\".", "bw"),
    build_package_fields()])
register_template("ota", "Analog · OTA", [
    build_field("gm_per_iabc", "Transconductance per I_ABC", "g_m/I_ABC", "1/V", "t", False, "E", [1, 50], "\"Forward transconductance\" vs I_ABC graph (≈ 19.2 /V at 25 °C).", None, "B"),
    build_field("iabc_max", "Max amplifier bias current", "I_ABC", "A", "x", False, "E", [1e-6, 0.01], "Absolute maximum, \"Amplifier bias current\" (informational).", None, "A"),
    build_package_fields()])

# ------------------------------------------------------------------ power
register_template("ldo", "Power · LDO regulator IC", [
    build_field("vout", "Output voltage", "V_OUT", "V", "mtx", True, "E", [0.5, 60], "Electrical characteristics, \"Output voltage\" (fixed option in the part number).", "vset", "B"),
    build_field("vref", "Reference / ADJ voltage", "V_REF", "V", "mtx", False, "E", [0.5, 2], "Adjustable parts: \"Reference voltage\" (V_OUT − V_ADJ, 1.25 V for LM317 / AMS1117-ADJ).", "vref"),
    build_field("vdo", "Dropout voltage", "V_DO", "V", "tx", False, "E", [0.01, 3], "\"Dropout voltage\" at the stated load (use the row at your current).", "vdo", "B"),
    build_field("ilim", "Output current / limit", "I_LIM", "A", "mt", False, "E", [0.01, 10], "\"Output current limit\" or \"Maximum output current\".", "ilim", "B"),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", False, "E", [1e-7, 0.02], "\"Quiescent / ground current\" at no load.", "iq"),
    build_field("ven", "Enable threshold", "V_EN", "V", "mx", False, "E", [0.2, 5], "\"EN input high threshold\".", "ven_on"),
    build_field("psrr", "PSRR", "PSRR", "dB", "t", False, "N", [10, 120], "\"PSRR\" at 1 kHz.", "psrr_db", "A"),
    build_package_fields()] + build_thermal_fields())
register_template("buckic", "Power · Buck converter IC", [
    build_field("vref", "Feedback voltage", "V_FB", "V", "mtx", True, "E", [0.1, 5], "Electrical characteristics, \"Feedback voltage\" (0.8 V / 0.6 V / 1.23 V).", "vref", "B"),
    build_field("fsw", "Switching frequency", "f_SW", "Hz", "mtx", True, "E", [1e4, 1e7], "\"Switching frequency\" (or the RT / FREQ formula).", "fsw", "B"),
    build_field("ilim", "Switch current limit", "I_LIM", "A", "mt", False, "E", [0.1, 30], "\"High-side switch current limit\" / \"Peak current limit\".", "ilim", "B"),
    build_field("ron_hs", "High-side switch R_DS(on)", "R_HS", "Ohm", "t", False, "E", [1e-3, 5], "\"High-side switch on resistance\".", "ron_hs"),
    build_field("ron_ls", "Low-side switch R_DS(on)", "R_LS", "Ohm", "t", False, "E", [1e-3, 5], "Synchronous parts: \"Low-side switch on resistance\".", "ron_ls"),
    build_field("ss_time", "Soft-start time", "t_SS", "s", "t", False, "E", [1e-5, 0.1], "\"Soft-start time\" (internal) or formula with C_SS.", "ss_time"),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", False, "E", [1, 100], "Recommended operating conditions.", None, "A"),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", False, "E", [1e-6, 0.02], "\"Quiescent current, not switching\".", "iq", "A"),
    build_package_fields()] + build_thermal_fields())
register_template("boostic", "Power · Boost converter IC", [
    build_field("vref", "Feedback voltage", "V_FB", "V", "mtx", True, "E", [0.1, 5], "Electrical characteristics, \"Feedback voltage\" (MT3608: 0.6 V).", "vref", "B"),
    build_field("fsw", "Switching frequency", "f_SW", "Hz", "mtx", True, "E", [1e4, 1e7], "\"Switching frequency\".", "fsw", "B"),
    build_field("ilim", "Switch current limit", "I_LIM", "A", "mt", False, "E", [0.1, 30], "\"Switch current limit\".", "ilim", "B"),
    build_field("ron", "Switch on resistance", "R_DS(on)", "Ohm", "t", False, "E", [1e-3, 5], "\"Switch on resistance\".", "ron"),
    build_field("dmax", "Maximum duty cycle", "D_max", "", "m", False, "E", [0.5, 0.99], "\"Maximum duty cycle\".", "dmax", "A"),
    build_package_fields()] + build_thermal_fields())
register_template("charger", "Power · Li-ion charger IC", [
    build_field("vfloat", "Regulation (float) voltage", "V_FLOAT", "V", "mtx", True, "E", [3, 4.5], "Electrical characteristics, \"Regulated output (float) voltage\".", "vfloat", "B"),
    build_field("k_prog", "PROG current constant", "K_PROG", "V", "t", True, "E", [100, 10000], "Charge-current formula: I_BAT = K / R_PROG (TP4056: 1200 V, MCP73831: 1000 V).", "k_prog", "B"),
    build_field("i_term", "Termination current ratio", "I_TERM / I_CHG", "", "t", False, "E", [0.01, 0.5], "\"Termination current\" (C/10 → 0.1).", "i_term"),
    build_field("v_trickle", "Trickle-charge threshold", "V_TRIKL", "V", "t", False, "E", [2, 3.5], "\"Trickle charge threshold voltage\".", "v_trickle"),
    build_package_fields()] + build_thermal_fields())
register_template("batprot", "Power · Battery protection IC", [
    build_field("v_oc", "Overcharge detection", "V_OCP", "V", "mtx", True, "E", [3.5, 4.6], "Electrical characteristics, \"Overcharge detection voltage\".", "v_oc", "B"),
    build_field("v_od", "Overdischarge detection", "V_ODP", "V", "mtx", True, "E", [1.5, 3.2], "\"Overdischarge detection voltage\".", "v_od", "B"),
    build_field("v_ocp", "Overcurrent detection", "V_OI1", "V", "mtx", False, "E", [0.05, 0.5], "\"Overcurrent detection voltage\" (V at CS).", "v_ocp"),
    build_field("t_oc", "Overcharge delay", "t_OC", "s", "t", False, "E", [1e-3, 2], "\"Overcharge detection delay time\".", "t_oc", "A"),
    build_field("t_od", "Overdischarge delay", "t_OD", "s", "t", False, "E", [1e-3, 1], "\"Overdischarge detection delay time\".", "t_od", "A"),
    build_field("t_ocp", "Overcurrent delay", "t_OI1", "s", "t", False, "E", [1e-4, 0.1], "\"Overcurrent detection delay time\".", "t_ocp", "A"),
    build_package_fields()])
register_template("psu_module", "Power · Power supply module", [
    build_field("vout", "Output voltage", "V_OUT", "V", "t", True, "E", [0.5, 1000], "Selection table, \"Output voltage\".", "vout", "B"),
    build_field("pout", "Output power", "P_OUT", "W", "x", True, "E", [0.1, 5000], "Selection table, \"Output power\" (or V × I).", "pout", "B"),
    build_field("eff", "Efficiency", "η", "", "t", False, "E", [0.3, 0.99], "Selection table, \"Efficiency\" at full load.", "eff"),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", False, "E", [1, 600], "Input specifications, \"Input voltage range\".", "vin_min"),
    build_field("ripple", "Output ripple and noise", "V_rip", "V", "x", False, "N", [0, 5], "Output specifications, \"Ripple & noise\" (mVp-p, 20 MHz BW).", "ripple", "A"),
    build_field("viso", "Isolation voltage", "V_ISO", "V", "m", False, "E", [100, 10000], "\"Isolation voltage\" (informational).", None, "A"),
    build_package_fields()])
register_template("offline", "Power · Off-line switcher IC", [
    build_field("ilim", "Current limit", "I_LIMIT", "A", "mtx", True, "E", [0.05, 5], "Electrical characteristics, \"Current limit\".", "ilim", "B"),
    build_field("fsw", "Switching frequency", "f_OSC", "Hz", "mtx", True, "E", [1e4, 5e5], "\"Output frequency\".", "fsw", "B"),
    build_field("vfb", "Feedback threshold", "V_FB", "V", "t", False, "E", [0.5, 5], "\"Feedback pin voltage\" / \"FB threshold\".", "vfb"),
    build_field("rds_on", "MOSFET on resistance", "R_DS(on)", "Ohm", "tx", False, "E", [0.1, 200], "\"ON-state resistance\" at 25 °C.", "rds_on"),
    build_field("vdss", "Breakdown voltage", "BV_DSS", "V", "m", False, "E", [100, 1500], "Absolute maximum, \"Drain voltage\".", "vdss", "A"),
    build_package_fields()] + build_thermal_fields())

# ------------------------------------------------------------------ opto, displays
LEDF = [build_field("vf", "Forward voltage", "V_F", "V", "tx", True, "O", [1, 5], "Electro-optical characteristics, \"Forward voltage\" at I_F (per colour / segment).", "vf", "B"),
        build_field("if_test", "Test current", "I_F", "A", "t", False, "O", [1e-4, 1], "Condition of the V_F row (10 mA / 20 mA).", "if_test"),
        build_field("if_max", "Max forward current", "I_F(max)", "A", "x", False, "O", [1e-3, 2], "Absolute maximum, \"Forward current\" (W_RATING).", None, "A")]
register_template("led_rgb", "Optoelectronics · RGB LED", [
    build_field("vf_r", "Red forward voltage", "V_F(R)", "V", "tx", True, "O", [1.5, 3], "Electro-optical table, red column, \"V_F\" at 20 mA.", "vf_r", "B"),
    build_field("vf_g", "Green forward voltage", "V_F(G)", "V", "tx", True, "O", [1.8, 4], "Green column.", "vf_g", "B"),
    build_field("vf_b", "Blue forward voltage", "V_F(B)", "V", "tx", True, "O", [2.5, 4], "Blue column.", "vf_b", "B"),
    build_field("if_test", "Test current", "I_F", "A", "t", False, "O", [1e-3, 0.1], "Condition of the V_F rows.", "if_test"),
    build_package_fields()])
register_template("led_bar", "Optoelectronics · LED bar graph", LEDF + [build_package_fields()])
register_template("seg7", "Displays · 7-segment display", LEDF + [build_field("common", "Common anode / cathode", "CA/CC", "", "t", True, "E", [0, 1], "Part number / internal circuit drawing (…AS = cathode, …BS = anode for 5161) → variant.", None, "B"), build_package_fields()])
register_template("seg7x4", "Displays · 4-digit 7-segment display", LEDF + [build_field("common", "Common anode / cathode", "CA/CC", "", "t", True, "E", [0, 1], "Internal circuit drawing → variant.", None, "B"), build_package_fields()])
register_template("ledmatrix", "Displays · LED matrix", LEDF + [build_package_fields()])
register_template("ws2812", "Optoelectronics · Addressable LED", [
    build_field("i_led", "LED current per colour", "I_LED", "A", "t", False, "E", [1e-3, 0.05], "Electrical characteristics, \"LED output current\" per channel at full brightness.", "i_led", "B"),
    build_field("t0h", "T0H (0 bit high time)", "T0H", "s", "mtx", False, "E", [1e-7, 1e-6], "Data transfer time table, \"T0H\".", None, "A"),
    build_field("t1h", "T1H (1 bit high time)", "T1H", "s", "mtx", False, "E", [3e-7, 2e-6], "Table, \"T1H\" (threshold t_th = (T0H + T1H) / 2).", "t_th", "A"),
    build_field("treset", "Reset time", "RES", "s", "m", False, "E", [5e-6, 5e-4], "Table, \"RES / Treset\".", "t_reset", "A"),
    build_field("idd", "Quiescent supply current", "I_DD", "A", "t", False, "E", [1e-5, 0.01], "\"Supply current\" with LEDs off.", "idd", "A"),
    build_package_fields()])
register_template("photodiode", "Optoelectronics · Photodiode", [
    build_field("i_light", "Light current", "I_L", "A", "t", True, "O", [1e-9, 0.01], "Electro-optical characteristics, \"Reverse light current\" at E_v (lx) or E_e (mW/cm²); divide by the illuminance → s_lux.", "s_lux", "B"),
    build_field("e_test", "Test illuminance", "E_v", "lx", "t", False, "O", [1, 1e5], "Condition of the light-current row (convert mW/cm² at 870 nm: × ~600 lx).", None),
    build_field("i_dark", "Dark current", "I_D", "A", "tx", False, "E", [1e-12, 1e-6], "\"Reverse dark current\" at V_R.", "i_dark"),
    build_field("cj", "Junction capacitance", "C_D", "F", "t", False, "E", [1e-13, 1e-9], "\"Diode capacitance\" at V_R = 0 / 3 V.", "cj0"),
    build_package_fields()])
register_template("phototr", "Optoelectronics · Phototransistor", [
    build_field("i_light", "Collector light current", "I_C(on)", "A", "mt", True, "O", [1e-7, 0.05], "Electro-optical characteristics, \"Collector light current\" at E_e / E_v, V_CE = 5 V; divide by the illuminance → s_lux.", "s_lux", "B"),
    build_field("e_test", "Test illuminance", "E_v", "lx", "t", False, "O", [1, 1e5], "Condition of that row (1 mW/cm² at 940 nm ≈ 700 lx equivalent).", None),
    build_field("i_dark", "Dark current", "I_CEO", "A", "x", False, "E", [1e-11, 1e-5], "\"Collector dark current\".", "i_dark"),
    build_field("tr", "Rise / fall time", "t_r", "s", "t", False, "E", [1e-7, 1e-3], "\"Rise time / fall time\" at R_L.", "tr"),
    build_package_fields()])
register_template("solar", "Sources · Solar cell", [
    build_field("isc", "Short-circuit current", "I_SC", "A", "t", True, "E", [1e-4, 20], "Electrical data at STC (1000 W/m²), \"I_sc\".", "isc", "B"),
    build_field("voc", "Open-circuit voltage", "V_OC", "V", "t", True, "E", [0.3, 100], "Electrical data at STC, \"V_oc\" (enter the panel value and the cell count).", "voc", "B"),
    build_field("cells", "Cells in series", "N_s", "", "t", False, "E", [1, 200], "Mechanical data, \"Cells\".", "cells", "B"),
    build_field("pmax", "Max power", "P_mpp", "W", "t", False, "E", [1e-3, 1000], "\"P_max\", with V_mpp / I_mpp (fit n and rs).", None),
    build_package_fields()])
register_template("irrx", "Optoelectronics · IR receiver module", [
    build_field("f0", "Carrier frequency", "f_0", "Hz", "t", True, "O", [2e4, 6e4], "Ordering table, \"Carrier frequency\" (36 / 38 / 40 / 56 kHz).", "f0", "B"),
    build_field("vs", "Supply voltage", "V_S", "V", "mx", False, "E", [2, 6], "Recommended operating conditions.", None, "A"),
    build_field("t_burst", "Minimum burst length", "t_pi", "cycles", "m", False, "O", [1, 100], "\"Minimum burst length\" (cycles).", "n_min", "A"),
    build_package_fields()])
register_template("lamp", "Optoelectronics · Lamp", [
    build_field("v_rated", "Rated voltage", "V_N", "V", "t", True, "E", [0.5, 400], "Lamp data, \"Voltage\".", "v_rated", "B"),
    build_field("p_rated", "Rated power", "P_N", "W", "t", False, "E", [1e-3, 1000], "Lamp data, \"Wattage\" (or I × V).", "p_rated", "B"),
    build_field("v_strike", "Striking voltage (neon)", "V_S", "V", "x", False, "E", [50, 300], "Neon lamps: \"Striking voltage\".", "v_strike"),
    build_field("v_maint", "Maintaining voltage (neon)", "V_M", "V", "t", False, "E", [40, 200], "Neon lamps: \"Maintaining voltage\".", "v_maint"),
    build_package_fields()])
register_template("display", "Displays · Display module", [
    build_field("idd", "Supply current", "I_DD", "A", "tx", True, "E", [1e-5, 1], "Electrical characteristics, \"Supply current\" (logic, backlight off).", "idd", "B"),
    build_field("vf_bl", "Backlight forward voltage", "V_F(BL)", "V", "t", False, "E", [2, 12], "Backlight characteristics, \"Forward voltage\" (LED A–K).", "vf_bl"),
    build_field("if_bl", "Backlight current", "I_F(BL)", "A", "t", False, "E", [1e-3, 0.5], "Backlight characteristics, \"Forward current\".", None),
    build_package_fields()])

# ------------------------------------------------------------------ sensors
register_template("hall", "Sensors · Hall sensor", [
    build_field("bop", "Operate point", "B_OP", "mT", "mtx", True, "E", [-100, 100], "Magnetic characteristics, \"Operate point B_OP\" (G → /10 for mT).", "bop", "B"),
    build_field("brp", "Release point", "B_RP", "mT", "mtx", False, "E", [-100, 100], "\"Release point B_RP\".", "brp", "B"),
    build_field("sens", "Sensitivity (linear)", "Sens", "mV/mT", "mtx", False, "E", [0.1, 500], "Linear parts: \"Sensitivity\" (mV/G × 10 → mV/mT).", "sens"),
    build_field("icc", "Supply current", "I_CC", "A", "tx", False, "E", [1e-6, 0.03], "\"Supply current\".", "icc"),
    build_package_fields()])
register_template("asensor", "Sensors · Analog-output sensor", [
    build_field("sens", "Sensitivity", "S", "V/unit", "t", True, "E", [-10, 10], "Electrical characteristics, \"Sensitivity\" / \"Scale factor\" (LM35: 10 mV/°C).", "sens", "B"),
    build_field("offset", "Output at x = 0", "V_0", "V", "t", False, "E", [-5, 50], "\"Offset\" / \"Output at 0 °C\" (TMP36: 0.5 V; MCP9700: 0.5 V).", "offset", "B"),
    build_field("ratiometric", "Ratiometric output", "ratiometric", "0/1", "t", False, "E", [0, 1], "Notes: \"ratiometric to V_S\" → 1 (pressure sensors, Hall linear).", "ratiometric"),
    build_field("icc", "Supply current", "I_Q", "A", "tx", False, "E", [1e-7, 0.05], "\"Quiescent current\".", "icc"),
    build_field("range", "Measurement range", "range", "unit", "mx", False, "E", [-1e6, 1e6], "\"Measurement range\" (informational).", None, "A"),
    build_package_fields()])
register_template("bridge_sensor", "Sensors · Bridge sensor / load cell", [
    build_field("sens", "Rated output", "RO", "mV/V", "t", True, "E", [0.1, 50], "Specifications, \"Rated output\" / \"Sensitivity\" at full scale.", "sens", "B"),
    build_field("r_bridge", "Bridge resistance", "R_in", "Ohm", "t", False, "E", [50, 10000], "\"Input resistance\" / \"Output resistance\".", "r_bridge", "B"),
    build_field("zero", "Zero balance", "ZB", "mV/V", "t", False, "E", [-5, 5], "\"Zero balance\" / \"Zero output\".", "zero", "A"),
    build_field("capacity", "Capacity", "FS", "unit", "t", False, "E", [0, 1e6], "\"Rated capacity\" (informational: x = load / capacity).", None, "A"),
    build_package_fields()])
register_template("gas", "Sensors · Gas sensor (MQ series)", [
    build_field("r_h", "Heater resistance", "R_H", "Ohm", "t", True, "E", [1, 1000], "Standard work condition table, \"Heater resistance R_H\".", "r_h", "B"),
    build_field("r0", "Sensing resistance in reference gas", "R_S", "Ohm", "mx", False, "E", [100, 1e7], "Characteristics, \"Sensing resistance\" in the stated gas / concentration.", "r0"),
    build_field("k", "Concentration slope", "α", "", "t", False, "E", [0.1, 2], "Sensitivity graph log(Rs/R0) vs log(ppm): the slope.", "k", "A"),
    build_package_fields()])
register_template("touch", "Sensors · Touch sensor IC", [
    build_field("t_resp", "Response time", "t_R", "s", "t", False, "E", [1e-3, 0.5], "\"Response time\" (fast / low-power mode).", "t_resp", "B"),
    build_field("idd", "Operating current", "I_DD", "A", "t", False, "E", [1e-7, 0.01], "\"Operating current\".", None, "A"),
    build_package_fields()])
register_template("pir", "Sensors · PIR motion module", [
    build_field("t_hold", "Output hold time", "t_hold", "s", "t", False, "E", [0.5, 600], "Module spec, \"Delay time\" (trimmer range).", "t_hold", "B"),
    build_field("icc", "Quiescent current", "I_Q", "A", "t", False, "E", [1e-6, 0.01], "\"Static current\".", "icc", "A")])
register_template("ultrasonic", "Sensors · Ultrasonic ranger", [
    build_field("range", "Range", "d", "m", "mx", False, "E", [0.02, 10], "Module spec, \"Ranging distance\" (informational).", None, "A"),
    build_field("icc", "Operating current", "I", "A", "t", False, "E", [1e-4, 0.1], "\"Working current\".", "icc", "A")])

# ------------------------------------------------------------------ logic, interface
LOGICF = [
    build_field("family", "Logic family", "family", "", "t", True, "E", [0, 10], "Part-number letters: HC, HCT, AHC, LVC, LS, CD4000 → family (sets thresholds, drive, tpd).", "family", "B"),
    build_field("vcc", "Supply voltage", "V_CC", "V", "mtx", False, "E", [1, 18], "Recommended operating conditions, \"Supply voltage\".", "vcc"),
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", False, "E", [1e-10, 1e-6], "Switching characteristics, \"t_PLH / t_PHL\" at your V_CC and C_L.", "tpd"),
    build_field("ioh", "Output drive current", "I_OH / I_OL", "A", "t", False, "E", [1e-4, 0.1], "\"High / low-level output current\" (fits rout_h / rout_l).", None, "A"),
    build_field("icc", "Quiescent current", "I_CC", "A", "x", False, "E", [1e-9, 0.05], "\"Quiescent supply current\".", None, "A"),
]
register_template("gate", "Logic · Gate", LOGICF + [build_package_fields()])
register_template("logic", "Logic · 74xx / 4000 IC", LOGICF + [build_package_fields()])
register_template("lvlshift", "Logic · Level translator", [
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", False, "E", [1e-10, 1e-6], "Switching characteristics at your VCCA / VCCB pair.", "tpd", "B"),
    build_field("r_pu", "Internal pull-up (TXS)", "R_PU", "Ohm", "t", False, "E", [1e3, 1e5], "Auto-direction parts: \"Integrated pull-up resistors\" (TXS0108: 10 kΩ / 4 kΩ).", "r_pu", "A"),
    build_field("vcca", "VCCA range", "V_CCA", "V", "mx", False, "E", [0.6, 6], "Recommended operating conditions.", None, "A"),
    build_field("vccb", "VCCB range", "V_CCB", "V", "mx", False, "E", [0.6, 6], "Recommended operating conditions.", None, "A"),
    build_package_fields()])
register_template("rs485", "Interface · RS-485 transceiver", [
    build_field("vod", "Differential output voltage", "V_OD", "V", "mt", False, "E", [1, 5], "Driver characteristics, \"Differential output voltage\" with R_L = 54 Ω.", "vod", "B"),
    build_field("vth", "Receiver threshold", "V_TH", "V", "mx", False, "E", [0, 0.5], "Receiver characteristics, \"Differential input threshold\".", "vth"),
    build_field("rin", "Receiver input resistance", "R_IN", "Ohm", "m", False, "E", [1e3, 1e6], "\"Receiver input resistance\" (12 kΩ = 1 unit load).", "rin", "A"),
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", False, "E", [1e-9, 1e-5], "\"Driver / receiver propagation delay\".", "tpd"),
    build_package_fields()])
register_template("can", "Interface · CAN transceiver", [
    build_field("v_dom", "Dominant differential voltage", "V_OD(D)", "V", "mtx", False, "E", [1, 4], "Driver characteristics, \"Differential output voltage, dominant\".", "v_dom", "B"),
    build_field("vth", "Receiver threshold", "V_TH", "V", "mtx", False, "E", [0.3, 1.2], "Receiver, \"Differential input threshold\".", "vth"),
    build_field("tpd", "Loop delay", "t_LOOP", "s", "x", False, "E", [1e-8, 1e-6], "\"Loop delay TXD to RXD\".", "tpd"),
    build_package_fields()])
register_template("rs232", "Interface · RS-232 transceiver", [
    build_field("v_out", "Driver output swing", "V_O", "V", "m", False, "E", [3, 15], "Driver characteristics, \"Output voltage swing\" (±).", "v_pump", "B"),
    build_field("vth", "Receiver threshold", "V_TH", "V", "t", False, "E", [0.5, 3], "Receiver, \"Input threshold low / high\".", "vth"),
    build_package_fields()])
register_template("isolator", "Interface · Digital isolator", [
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", False, "E", [1e-9, 1e-5], "Switching characteristics, \"Propagation delay\".", "tpd", "B"),
    build_field("icc", "Supply current per side", "I_CC", "A", "tx", False, "E", [1e-5, 0.05], "\"Supply current\" (side 1 / side 2, DC).", "icc", "A"),
    build_field("viso", "Isolation rating", "V_ISO", "V", "m", False, "E", [100, 10000], "\"Isolation voltage\" (informational).", None, "A"),
    build_package_fields()])
register_template("chip", "Interface · Integrated circuit", [
    build_field("idd", "Supply current", "I_DD", "A", "tx", False, "E", [1e-9, 5], "Electrical characteristics, \"Supply / operating current\" in your mode.", "idd", "B"),
    build_field("vdd", "Supply range", "V_DD", "V", "mx", False, "E", [0.5, 60], "Recommended operating conditions.", None, "A"),
    build_package_fields()])
register_template("mcu", "MCU · Microcontroller (pin level)", [
    build_field("vdd", "Supply voltage", "V_DD", "V", "mtx", False, "E", [1, 6], "Recommended operating conditions, \"V_DD\".", "vdd", "B"),
    build_field("idd", "Run current", "I_DD", "A", "t", False, "E", [1e-6, 1], "Electrical characteristics, \"Supply current, run mode\" at your clock.", "idd", "B"),
    build_field("io_rout", "GPIO output resistance", "R_OUT", "Ohm", "t", False, "E", [5, 500], "I/O characteristics: V_OH / V_OL at I_OH / I_OL → (V_DD − V_OH) / I_OH.", None, "A"),
    build_field("adc_bits", "ADC resolution", "N", "bits", "t", False, "E", [8, 24], "ADC characteristics, \"Resolution\" (for pins mapped as ain).", None, "A"),
    build_package_fields()])
register_template("timer556", "Timing · 556 dual timer", [
    build_field("family", "Technology", "family", "", "t", False, "E", [0, 1], "NE556 (bipolar) or TLC556 / ICM7556 (CMOS) → family.", "family", "B"),
    build_field("icc", "Supply current", "I_CC", "A", "tx", False, "E", [1e-5, 0.02], "\"Supply current\" (both timers).", None, "A"),
    build_package_fields()])
register_template("digipot", "Mixed-signal · Digital potentiometer", [
    build_field("r", "End-to-end resistance", "R_AB", "Ohm", "t", True, "E", [1e3, 1e6], "Ordering option, \"Resistance\" (X9C103 = 10 kΩ).", "r", "B"),
    build_field("steps", "Number of taps", "N", "", "t", True, "E", [2, 1024], "\"Resolution\" / \"Taps\" (X9C: 100, MCP4131: 129).", "steps", "B"),
    build_field("r_w", "Wiper resistance", "R_W", "Ohm", "tx", False, "E", [1, 1000], "\"Wiper resistance\".", "r_w", "A"),
    build_package_fields()])

# ------------------------------------------------------------------ connectors, board items, RF
register_template("conn", "Connectors · Connector", [
    build_field("n", "Number of positions", "N", "", "t", True, "P", [1, 200], "Part number / drawing, \"Number of positions / contacts\".", "n", "B"),
    build_field("pitch", "Pitch", "p", "m", "t", False, "P", [1e-4, 0.02], "Drawing, \"Pitch\" (informational).", None, "A"),
    build_field("i_rating", "Current rating per contact", "I", "A", "x", False, "E", [0.01, 100], "Electrical, \"Current rating\" (informational).", None, "A"),
    build_field("r_contact", "Contact resistance", "R_C", "Ohm", "x", False, "E", [0, 1], "Electrical, \"Contact resistance\" (used only when mated with r_contact > 0).", "r_contact", "A")])
register_template("tp", "Connectors · Test point", [build_package_fields()])
register_template("mhole", "Connectors · Mounting hole", [build_field("d", "Hole diameter", "d", "m", "t", False, "P", [1e-4, 0.02], "Mechanical drawing (informational).", None, "A")])
register_template("fiducial", "Connectors · Fiducial", [build_field("d", "Copper diameter", "d", "m", "t", False, "P", [1e-4, 0.01], "Board drawing (informational).", None, "A")])
register_template("antenna", "RF · Antenna", [
    build_field("f0", "Centre frequency", "f_0", "Hz", "t", True, "E", [1e5, 1e11], "Electrical specifications, \"Frequency range\" (centre).", "f0", "B"),
    build_field("z", "Impedance", "Z", "Ohm", "t", False, "E", [1, 600], "\"Impedance\" (50 Ω).", "r_rad", "B"),
    build_field("vswr", "VSWR", "VSWR", "", "x", False, "E", [1, 10], "\"VSWR\" (informational).", None, "A"),
    build_field("gain", "Peak gain", "G", "dBi", "t", False, "E", [-20, 30], "\"Peak gain\" (informational).", None, "A")])
register_template("saw", "RF · SAW / band-pass filter", [
    build_field("f0", "Centre frequency", "f_C", "Hz", "t", True, "E", [1e5, 1e10], "Electrical characteristics, \"Center frequency\".", "f0", "B"),
    build_field("bw", "Bandwidth", "BW", "Hz", "t", True, "E", [1e3, 1e9], "\"Pass bandwidth\" (−3 dB).", "bw", "B"),
    build_field("il", "Insertion loss", "IL", "dB", "tx", False, "E", [0, 20], "\"Insertion loss\".", "il_db"),
    build_package_fields()])
register_template("balun", "RF · Balun", [
    build_field("ratio", "Impedance ratio", "Z ratio", "", "t", True, "E", [0.1, 16], "\"Impedance ratio\" (1:1, 1:2, 1:4) → variant.", "ratio", "B"),
    build_field("f_range", "Frequency range", "f", "Hz", "mx", False, "E", [1e4, 1e10], "\"Frequency range\" (informational).", None, "A"),
    build_package_fields()])
register_template("rfamp", "RF · RF amplifier", [
    build_field("gain_db", "Gain", "G", "dB", "t", True, "E", [-10, 60], "Electrical characteristics, \"Small-signal gain\" at your frequency.", "gain_db", "B"),
    build_field("f3db", "Bandwidth", "f_3dB", "Hz", "t", False, "E", [1e5, 1e11], "\"Frequency range\" upper limit.", "f3db", "B"),
    build_field("p1db", "Output P1dB", "P1dB", "dBm", "t", False, "E", [-20, 40], "\"Output power at 1 dB compression\".", "p1db"),
    build_field("nf", "Noise figure", "NF", "dB", "t", False, "N", [0, 20], "\"Noise figure\".", "nf_db", "A"),
    build_field("icc", "Supply current", "I_CC", "A", "t", False, "E", [1e-4, 1], "\"Device current\".", "icc"),
    build_package_fields()])
register_template("attenuator", "RF · Attenuator", [
    build_field("atten_db", "Attenuation", "A", "dB", "t", True, "E", [0, 60], "\"Attenuation\".", "atten_db", "B"),
    build_field("z0", "Impedance", "Z_0", "Ohm", "t", False, "E", [25, 100], "\"Impedance\".", "z0", "A"),
    build_package_fields()])


def main():
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "_src"))
    import extend_templates
    extend_templates.apply(T, "ext")  # more datasheet fields and curves (parts/templates/_src/extend_templates.py)
    missing = [t for t in PINS if t not in T]
    extra = [t for t in T if t not in PINS and t != "fuse"]
    assert not missing, ("no template for", missing)
    assert not extra, ("template for unknown type", extra)
    index = []
    for name, d in T.items():
        if name == "fuse":
            pins_by_variant = OrderedDict((v, ["a", "b"]) for v in ["fast", "veryfast", "slow", "breaker", "thermal", "thermostat"])
            fam, base_label = "protection", "Fuse"
        else:
            pins_by_variant = PINS[name]["variants"]
            fam = PINS[name]["family"]
        first = next(iter(pins_by_variant.values()))
        groups = d["groups"] or list(OrderedDict.fromkeys(f["group"] for f in d["fields"]))
        js = OrderedDict([
            ("template", 1), ("name", name), ("kind", f"{fam}.{name}"), ("label", d["label"]), ("device", name),
            ("variants", [v for v in pins_by_variant if v != "*"]),
            ("groups", groups), ("pins", first), ("pins_by_variant", pins_by_variant),
            ("fields", d["fields"]), ("curves", d["curves"]),
        ])
        with open(os.path.join(OUT, f"{name}.json"), "w", encoding="utf-8", newline="\n") as fh:
            json.dump(js, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        index.append(OrderedDict([("name", name), ("kind", js["kind"]), ("label", d["label"]), ("device", name), ("fields", len(d["fields"]))]))
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"{len(index)} ext templates written")


if __name__ == "__main__":
    main()
