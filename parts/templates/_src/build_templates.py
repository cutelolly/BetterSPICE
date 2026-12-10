"""Generates parts/templates/<name>.json (the .bspart field definitions).

Run:  python parts/templates/_src/build_templates.py
The JSON files are committed; edit this script and re-run rather than editing them by hand.
See docs/BSPART.md section 12 for the template format.
"""
import json
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

COLS = {"mtx": ["min", "typ", "max"], "t": ["typ"], "x": ["max"], "m": ["min"],
        "tx": ["typ", "max"], "mt": ["min", "typ"], "mx": ["min", "max"]}
GROUPS = {"E": "Electrical", "N": "Noise and ripple", "S": "Stability", "T": "Thermal",
          "P": "Package", "W": "Electrical", "R": "Electrical"}


def build_field(key, label, symbol, unit, cols, req, group, rng, hint, conds=None):
    field = {"key": key, "label": label, "symbol": symbol, "unit": unit, "columns": COLS[cols],
             "required": req, "group": GROUPS[group], "range": rng}
    if conds:
        field["conditions"] = conds
    field["datasheet_hint"] = hint
    return field


def build_curve(key, label, x, xu, yu, group, hint):
    return {"key": key, "label": label, "x": x, "x_unit": xu, "y_unit": yu, "group": GROUPS[group],
            "datasheet_hint": hint}


def build_thermal_fields(tjmax_default_hint="Absolute Maximum Ratings table, row \"Junction Temperature\" or \"Operating Junction Temperature\" (T_J)."):
    return [
        build_field("theta_ja", "Thermal resistance, junction to ambient", "θ_JA", "C/W", "tx", False, "T", [0.1, 2000],
          "Thermal Characteristics / Thermal Information table, row \"Junction-to-Ambient\" (R_θJA); note the PCB it is quoted on (JEDEC 1s or 2s2p)."),
        build_field("theta_jc", "Thermal resistance, junction to case", "θ_JC", "C/W", "tx", False, "T", [0.01, 500],
          "Thermal Characteristics table, row \"Junction-to-Case\" (R_θJC); for power packages use the tab / bottom value."),
        build_field("tj_max", "Maximum junction temperature", "T_J(max)", "C", "x", False, "T", [50, 250], tjmax_default_hint),
        build_field("pd_max", "Power dissipation", "P_D", "W", "x", False, "T", [0.001, 5000],
          "Absolute Maximum Ratings, row \"Power Dissipation\" (P_D or P_tot) at T_A = 25 °C; if only a derating curve exists read its 25 °C value.",
          ["ta"]),
    ]


def build_package_fields():
    return [build_field("pin_count", "Pin count", "N_pins", "", "t", False, "P", [1, 2000],
              "Package / Pin Configuration drawing on page 1 or 2; count every terminal including the exposed pad.")]


T = {}

# ---------------------------------------------------------------- passives
T["resistor"] = dict(kind="passive.resistor", label="Passive · Resistor", device="res", pins=["a", "b"], fields=[
    build_field("resistance", "Resistance", "R", "Ohm", "t", True, "E", [1e-6, 1e15],
      "Ordering information or part-number decoder: the resistance code (e.g. 4K7 or 472 = 4.7 kΩ)."),
    build_field("tolerance", "Tolerance", "±tol", "%", "t", False, "E", [0.001, 50],
      "Ordering information, tolerance letter (F = 1 %, J = 5 %), or the Electrical Specifications table."),
    build_field("power_rating", "Power rating", "P_R", "W", "x", False, "R", [1e-4, 5000],
      "Electrical Specifications table, row \"Power Rating at 70 °C\" (check the derating curve above that temperature)."),
    build_field("max_voltage", "Maximum working voltage", "V_max", "V", "x", False, "R", [0.1, 100000],
      "Electrical Specifications table, row \"Maximum Working Voltage\" or \"Limiting Element Voltage\"."),
    build_field("tcr", "Temperature coefficient", "TCR", "ppm/C", "mx", False, "E", [-10000, 10000],
      "Electrical Specifications table, row \"Temperature Coefficient\" (ppm/°C), per resistance range."),
    build_field("l_parasitic", "Parasitic inductance", "L_s", "H", "t", False, "E", [0, 1e-5],
      "Rarely in the table; look for \"High Frequency Performance\" or an impedance graph, else leave empty."),
] + build_package_fields())

T["capacitor"] = dict(kind="passive.capacitor", label="Passive · Capacitor", device="cap", pins=["a", "b"], fields=[
    build_field("capacitance", "Capacitance", "C", "F", "mtx", True, "E", [1e-15, 1e4],
      "Part-number decoder or Ratings table, \"Capacitance\" (code 106 = 10 µF); for MLCCs check the DC-bias curve at your working voltage.",
      ["f", "vr"]),
    build_field("tolerance", "Tolerance", "±tol", "%", "t", False, "E", [0.01, 100],
      "Ordering code tolerance letter (K = 10 %, M = 20 %) or the Specifications table."),
    build_field("rated_voltage", "Rated voltage", "V_R", "V", "x", False, "R", [0.5, 100000],
      "Ratings table, column \"Rated Voltage\" (WV or V_R); do not use the surge voltage."),
    build_field("esr", "Equivalent series resistance", "ESR", "Ohm", "tx", False, "E", [0, 1000],
      "Electrolytics: Standard Ratings table, column \"ESR\" or \"Impedance\" at 100 kHz, 20 °C; MLCC: the ESR vs frequency graph at the switching frequency.",
      ["f", "ta"]),
    build_field("ripple_current", "Rated ripple current", "I_ripple", "A", "x", False, "R", [0, 1000],
      "Standard Ratings table, column \"Rated Ripple Current\" (mA rms) at 105 °C, 100 kHz; apply the frequency multiplier table for other frequencies.",
      ["f", "ta"]),
    build_field("leakage", "Leakage current", "I_leak", "A", "x", False, "E", [0, 1],
      "Specifications table, row \"Leakage Current\" (often a formula like 0.01CV or 3 µA, after 2 minutes at rated voltage)."),
    build_field("esl", "Equivalent series inductance", "ESL", "H", "t", False, "E", [0, 1e-6],
      "Impedance vs frequency graph: ESL = 1 / ((2π f_res)² C) from the self-resonant dip, or a stated ESL row."),
    build_field("dissipation_factor", "Dissipation factor", "tan δ", "", "x", False, "E", [0, 10],
      "Specifications table, row \"Dissipation Factor (tan δ)\" at 120 Hz."),
    build_field("lifetime", "Endurance (load life)", "L_life", "h", "m", False, "R", [0, 1e7],
      "Specifications, row \"Endurance\" or \"Load Life\": hours at the maximum category temperature."),
] + build_package_fields())

T["inductor"] = dict(kind="passive.inductor", label="Passive · Inductor", device="ind", pins=["a", "b"], fields=[
    build_field("inductance", "Inductance", "L", "H", "mtx", True, "E", [1e-12, 1e4],
      "Electrical Specifications table, column \"Inductance\" (L0 at 0 A, test frequency 100 kHz or 1 MHz).", ["f"]),
    build_field("tolerance", "Tolerance", "±tol", "%", "t", False, "E", [0.1, 100],
      "Table header or footnote, \"Inductance tolerance\" (typically ±20 %)."),
    build_field("dcr", "DC resistance", "DCR", "Ohm", "tx", False, "E", [0, 1000],
      "Electrical Specifications table, column \"DCR\" (typ and max, mΩ, at 20 °C)."),
    build_field("isat", "Saturation current", "I_sat", "A", "tx", False, "R", [0, 10000],
      "Electrical Specifications table, column \"I_sat\": the current where L drops by 10 %, 20 % or 30 % (read the footnote for which)."),
    build_field("irms", "Rated (heating) current", "I_rms", "A", "x", False, "R", [0, 10000],
      "Electrical Specifications table, column \"I_rms\" or \"I_rated\": current for a 40 K temperature rise."),
    build_field("srf", "Self-resonant frequency", "SRF", "Hz", "mt", False, "E", [1e3, 1e11],
      "Electrical Specifications table, column \"SRF\" (MHz); stay well below it."),
    build_field("shielded", "Shielded (1 = yes)", "shield", "", "t", False, "P", [0, 1],
      "Product title or construction drawing: \"shielded\", \"semi-shielded\" or \"unshielded\"."),
] + build_package_fields(), curves=[
    build_curve("l_vs_i", "Inductance vs DC current", "i", "A", "H", "E",
      "Graph \"Inductance vs DC Current\" (or \"L vs I_DC\"); read 4 to 6 points up to the saturation knee."),
])

T["transformer"] = dict(kind="passive.transformer", label="Passive · Transformer", device="xfmr", pins=["p1", "p2", "s1", "s2"], fields=[
    build_field("lp", "Primary inductance", "L_P", "H", "mtx", True, "E", [1e-9, 1e4],
      "Electrical Specifications table, row \"Primary Inductance\" (open-circuit, at the stated frequency and level).", ["f"]),
    build_field("turns_ratio", "Turns ratio (secondary / primary)", "N_S/N_P", "", "t", True, "E", [1e-4, 1e4],
      "Electrical Specifications, row \"Turns Ratio\"; write it as secondary over primary (1:0.1 for a 10:1 step-down)."),
    build_field("coupling", "Coupling coefficient", "k", "", "t", False, "E", [0, 1],
      "Not usually listed: k = sqrt(1 − L_leak / L_P) from rows \"Leakage Inductance\" and \"Primary Inductance\"."),
    build_field("leakage_inductance", "Leakage inductance", "L_lk", "H", "x", False, "E", [0, 1],
      "Electrical Specifications, row \"Leakage Inductance\" (measured with the secondary shorted)."),
    build_field("dcr_primary", "Primary DC resistance", "DCR_P", "Ohm", "tx", False, "E", [0, 10000],
      "Electrical Specifications, row \"DCR Primary\" or \"Winding Resistance\"."),
    build_field("dcr_secondary", "Secondary DC resistance", "DCR_S", "Ohm", "tx", False, "E", [0, 10000],
      "Electrical Specifications, row \"DCR Secondary\"."),
    build_field("isolation", "Isolation voltage", "V_iso", "V", "m", False, "R", [0, 100000],
      "Electrical Specifications, row \"Hipot\" or \"Isolation\" (Vrms for 1 minute)."),
    build_field("isat", "Primary saturation current", "I_sat", "A", "x", False, "R", [0, 10000],
      "Row \"Saturation Current\" or \"Peak Current\", if given (flyback transformers)."),
] + build_package_fields())

# ---------------------------------------------------------------- diodes
def diode_common(kind_word):
    return [
        build_field("vf", "Forward voltage", "V_F", "V", "tx", True, "E", [0.05, 20],
          "Electrical Characteristics table, row \"Forward Voltage\" (V_F) at the stated I_F; put that I_F in the conditions.", ["if", "ta"]),
        build_field("vrrm", "Repetitive peak reverse voltage", "V_RRM", "V", "x", False, "R", [1, 100000],
          "Absolute Maximum Ratings, row \"Peak Repetitive Reverse Voltage\" (V_RRM) or \"DC Blocking Voltage\" (V_R)."),
        build_field("if_avg", "Average forward current", "I_F(AV)", "A", "x", False, "R", [1e-4, 10000],
          "Absolute Maximum Ratings, row \"Average Rectified Forward Current\" (I_F(AV) or I_O)."),
        build_field("ifsm", "Surge forward current", "I_FSM", "A", "x", False, "R", [0, 100000],
          "Absolute Maximum Ratings, row \"Non-repetitive Peak Forward Surge Current\" (I_FSM, 8.3 ms half sine)."),
        build_field("ir", "Reverse leakage current", "I_R", "A", "x", False, "E", [0, 1],
          "Electrical Characteristics, row \"Reverse Current\" (I_R) at the rated V_R, 25 °C (the 100 °C value is much larger).", ["vr", "ta"]),
        build_field("cj", "Junction capacitance", "C_J", "F", "t", False, "E", [0, 1e-6],
          "Electrical Characteristics, row \"Junction Capacitance\" (C_J or C_T) at V_R = 4 V, 1 MHz, or the C vs V_R graph.", ["vr", "f"]),
        build_field("n_ideality", "Emission coefficient (model)", "n", "", "t", False, "E", [0.5, 5],
          f"Not in the datasheet: fit from two points of the \"Forward Current vs Forward Voltage\" graph (n = ΔV_F / (V_T·ln(I2/I1))); leave empty for the {kind_word} default."),
        build_field("rs", "Series resistance (model)", "R_S", "Ohm", "t", False, "E", [0, 1000],
          "Not in the datasheet: slope of the V_F vs I_F graph at high current (ΔV_F / ΔI_F)."),
    ]

T["diode"] = dict(kind="diode.rectifier", label="Diode · Rectifier / signal", device="diode", variants=["rectifier", "signal"], pins=["anode", "cathode"],
                  fields=diode_common("rectifier") + [
    build_field("trr", "Reverse recovery time", "t_rr", "s", "x", False, "W", [0, 1e-3],
      "Electrical Characteristics, row \"Reverse Recovery Time\" (t_rr) with its I_F / I_R / I_rr test conditions.", ["if", "ir"]),
] + build_thermal_fields() + build_package_fields(), curves=[
    build_curve("vf_vs_if", "Forward voltage vs current", "i", "A", "V", "E",
      "Graph \"Typical Forward Characteristics\" (I_F vs V_F, log current axis) at 25 °C; read 4 to 6 points."),
])

T["schottky"] = dict(kind="diode.schottky", label="Diode · Schottky", device="diode", variants=["schottky"], pins=["anode", "cathode"],
                     fields=diode_common("Schottky") + build_thermal_fields() + build_package_fields(), curves=[
    build_curve("vf_vs_if", "Forward voltage vs current", "i", "A", "V", "E",
      "Graph \"Typical Forward Characteristics\" at 25 °C; read 4 to 6 points."),
    build_curve("ir_vs_vr", "Reverse current vs voltage", "v", "V", "A", "E",
      "Graph \"Typical Reverse Characteristics\" at 25 °C (Schottky leakage rises steeply with temperature, note it)."),
])

T["zener"] = dict(kind="diode.zener", label="Diode · Zener", device="diode", variants=["zener"], pins=["anode", "cathode"], fields=[
    build_field("vz", "Zener voltage", "V_Z", "V", "mtx", True, "E", [0.5, 1000],
      "Electrical Characteristics table, row for your part number, columns V_Z min / nom / max at the test current I_ZT.", ["iz"]),
    build_field("zzt", "Dynamic impedance at I_ZT", "Z_ZT", "Ohm", "x", False, "E", [0, 10000],
      "Electrical Characteristics table, column \"Z_ZT\" (or r_dif) at I_ZT.", ["iz"]),
    build_field("zzk", "Dynamic impedance at the knee", "Z_ZK", "Ohm", "x", False, "E", [0, 100000],
      "Electrical Characteristics table, column \"Z_ZK\" at I_ZK (a small current, e.g. 0.25 mA).", ["iz"]),
    build_field("ir", "Reverse leakage current", "I_R", "A", "x", False, "E", [0, 1],
      "Electrical Characteristics table, column \"I_R\" at the stated V_R below V_Z.", ["vr"]),
    build_field("vf", "Forward voltage", "V_F", "V", "x", False, "E", [0.1, 5],
      "Electrical Characteristics header or footnote: \"V_F = 0.9 V max at I_F = 10 mA\".", ["if"]),
    build_field("tc_vz", "Temperature coefficient of V_Z", "S_Z", "V/C", "t", False, "E", [-1, 1],
      "Electrical Characteristics table, column \"Temperature Coefficient\" (mV/K); store in V/°C."),
    build_field("izm", "Maximum zener current", "I_ZM", "A", "x", False, "R", [0, 100],
      "Usually not listed: I_ZM = P_D / V_Z(max) from the Power Dissipation rating."),
] + build_thermal_fields() + build_package_fields())

T["tvs"] = dict(kind="diode.tvs", label="Diode · TVS", device="diode", variants=["tvs"], pins=["anode", "cathode"], fields=[
    build_field("vrwm", "Reverse stand-off voltage", "V_RWM", "V", "x", False, "E", [0.5, 10000],
      "Electrical Characteristics table, column \"Reverse Stand-off Voltage\" (V_RWM or V_R): the highest normal working voltage."),
    build_field("vbr", "Breakdown voltage", "V_BR", "V", "mtx", True, "E", [0.5, 10000],
      "Electrical Characteristics table, column \"Breakdown Voltage\" V_BR min / max at the test current I_T (1 mA or 10 mA).", ["iz"]),
    build_field("vc", "Clamping voltage", "V_C", "V", "x", True, "E", [0.5, 20000],
      "Electrical Characteristics table, column \"Maximum Clamping Voltage\" V_C at I_PP (8/20 µs or 10/1000 µs pulse, say which).", ["t"]),
    build_field("ipp", "Peak pulse current", "I_PP", "A", "x", True, "R", [0.01, 100000],
      "Electrical Characteristics table, column \"Peak Pulse Current\" I_PP for the same pulse shape as V_C."),
    build_field("ppp", "Peak pulse power", "P_PP", "W", "x", False, "R", [0, 1e7],
      "Absolute Maximum Ratings, row \"Peak Pulse Power Dissipation\" (P_PPM) for the 10/1000 µs waveform."),
    build_field("ir", "Reverse leakage current", "I_R", "A", "x", False, "E", [0, 1],
      "Electrical Characteristics table, column \"I_R\" at V_RWM.", ["vr"]),
    build_field("cj", "Junction capacitance", "C_J", "F", "t", False, "E", [0, 1e-6],
      "Electrical Characteristics, row \"Capacitance\" at 0 V or V_RWM, 1 MHz (matters for data lines).", ["vr", "f"]),
    build_field("bidirectional", "Bidirectional (1 = yes)", "bi", "", "t", False, "P", [0, 1],
      "Part number suffix: \"CA\" or \"C\" means bidirectional, \"A\" unidirectional."),
] + build_thermal_fields() + build_package_fields())

T["led"] = dict(kind="diode.led", label="Diode · LED", device="led", pins=["anode", "cathode"], fields=[
    build_field("vf", "Forward voltage", "V_F", "V", "mtx", True, "E", [0.5, 60],
      "Electro-Optical Characteristics table, row \"Forward Voltage\" (V_F) at I_F = 20 mA (or the stated test current).", ["if"]),
    build_field("if_max", "Continuous forward current", "I_F", "A", "x", False, "R", [1e-4, 100],
      "Absolute Maximum Ratings, row \"Forward Current\" (DC, I_F)."),
    build_field("ifp", "Peak forward current", "I_FP", "A", "x", False, "R", [0, 1000],
      "Absolute Maximum Ratings, row \"Peak Forward Current\" with its duty cycle and pulse width."),
    build_field("vr_max", "Reverse voltage", "V_R", "V", "x", False, "R", [0, 100],
      "Absolute Maximum Ratings, row \"Reverse Voltage\" (often 5 V; LEDs are not meant to block)."),
    build_field("wavelength", "Dominant wavelength", "λ_d", "m", "mtx", False, "E", [1e-7, 2e-6],
      "Electro-Optical Characteristics, row \"Dominant Wavelength\" (nm, store in metres)."),
    build_field("luminous_intensity", "Luminous intensity", "I_V", "cd", "mtx", False, "E", [0, 1e6],
      "Electro-Optical Characteristics, row \"Luminous Intensity\" (mcd) at the test current."),
    build_field("viewing_angle", "Viewing angle (2θ½)", "2θ½", "deg", "t", False, "E", [0, 360],
      "Electro-Optical Characteristics, row \"Viewing Angle\" or the radiation pattern diagram."),
    build_field("n_ideality", "Emission coefficient (model)", "n", "", "t", False, "E", [0.5, 10],
      "Not in the datasheet: fit two points of the \"Forward Current vs Forward Voltage\" graph; leave empty for 1.9."),
    build_field("rs", "Series resistance (model)", "R_S", "Ohm", "t", False, "E", [0, 1000],
      "Not in the datasheet: slope of the I_F vs V_F graph near the rated current."),
] + build_thermal_fields() + build_package_fields(), curves=[
    build_curve("vf_vs_if", "Forward voltage vs current", "i", "A", "V", "E", "Graph \"Forward Current vs Forward Voltage\" at 25 °C."),
])

# ---------------------------------------------------------------- transistors
def bjt(pol):
    s = "" if pol == "npn" else "−"
    return [
        build_field("hfe", "DC current gain", "h_FE", "", "mtx", True, "E", [1, 100000],
          f"Electrical Characteristics, \"ON Characteristics\", row \"DC Current Gain\" (h_FE) at the I_C / V_CE closest to your circuit (e.g. I_C = {s}10 mA, V_CE = {s}1 V).", ["ic", "vce"]),
        build_field("vceo", "Collector-emitter voltage", "V_CEO", "V", "x", False, "R", [1, 10000],
          "Absolute Maximum Ratings, row \"Collector-Emitter Voltage\" (V_CEO, base open). Store as a positive number."),
        build_field("ic_max", "Continuous collector current", "I_C", "A", "x", False, "R", [1e-4, 10000],
          "Absolute Maximum Ratings, row \"Collector Current - Continuous\" (I_C). Store as a positive number."),
        build_field("vce_sat", "Collector-emitter saturation voltage", "V_CE(sat)", "V", "tx", False, "E", [0, 20],
          "ON Characteristics, row \"Collector-Emitter Saturation Voltage\" at I_C / I_B = 10. Store as a positive number.", ["ic", "ib"]),
        build_field("vbe", "Base-emitter voltage", "V_BE(on)", "V", "mtx", False, "E", [0.1, 5],
          "ON Characteristics, row \"Base-Emitter On Voltage\" V_BE(on) (or V_BE(sat)) at the stated I_C. Store as a positive number.", ["ic", "vce"]),
        build_field("ft", "Transition frequency", "f_T", "Hz", "mt", False, "E", [1e3, 1e12],
          "Small-Signal Characteristics, row \"Current-Gain-Bandwidth Product\" (f_T)."),
        build_field("cob", "Output capacitance", "C_obo", "F", "x", False, "E", [0, 1e-8],
          "Small-Signal Characteristics, row \"Output Capacitance\" (C_obo, C_CB at V_CB = 5 V, 1 MHz)."),
        build_field("cib", "Input capacitance", "C_ibo", "F", "x", False, "E", [0, 1e-7],
          "Small-Signal Characteristics, row \"Input Capacitance\" (C_ibo, C_EB at V_EB = 0.5 V, 1 MHz)."),
        build_field("vaf", "Early voltage (model)", "V_AF", "V", "t", False, "E", [1, 10000],
          "Rarely listed: extrapolate the I_C vs V_CE output curves back to I_C = 0; typical 50 to 150 V for small-signal parts."),
        build_field("t_on", "Turn-on time (delay + rise)", "t_d + t_r", "s", "x", False, "W", [0, 1e-3],
          "Switching Characteristics, rows \"Delay Time\" and \"Rise Time\"; add them."),
        build_field("t_off", "Turn-off time (storage + fall)", "t_s + t_f", "s", "x", False, "W", [0, 1e-3],
          "Switching Characteristics, rows \"Storage Time\" and \"Fall Time\"; add them."),
    ] + build_thermal_fields() + build_package_fields()

T["npn"] = dict(kind="transistor.npn", label="Transistor · NPN BJT", device="npn", pins=["c", "b", "e"], fields=bjt("npn"),
                curves=[build_curve("hfe_vs_ic", "DC current gain vs collector current", "i", "A", "", "E",
                          "Graph \"DC Current Gain vs Collector Current\" at V_CE = 1 V, 25 °C.")])
T["pnp"] = dict(kind="transistor.pnp", label="Transistor · PNP BJT", device="pnp", pins=["c", "b", "e"], fields=bjt("pnp"),
                curves=[build_curve("hfe_vs_ic", "DC current gain vs collector current", "i", "A", "", "E",
                          "Graph \"DC Current Gain vs Collector Current\" at V_CE = −1 V, 25 °C (use magnitudes).")])


def mos(pol):
    s = "" if pol == "n" else "−"
    return [
        build_field("vds_max", "Drain-source voltage", "V_DS", "V", "x", False, "R", [1, 10000],
          "Absolute Maximum Ratings, row \"Drain-Source Voltage\" (V_DSS). Store as a positive number."),
        build_field("id_max", "Continuous drain current", "I_D", "A", "x", False, "R", [1e-4, 10000],
          "Absolute Maximum Ratings, row \"Continuous Drain Current\" at T_A = 25 °C (the T_C = 25 °C value assumes an ideal heatsink). Positive number."),
        build_field("vgs_th", "Gate threshold voltage", "V_GS(th)", "V", "mtx", True, "E", [0.1, 20],
          f"Electrical Characteristics, \"Static\", row \"Gate Threshold Voltage\" at V_DS = V_GS, I_D = {s}250 µA. Store as a positive number.", ["id"]),
        build_field("rds_on", "Drain-source on-resistance", "R_DS(on)", "Ohm", "tx", True, "E", [1e-5, 10000],
          f"Electrical Characteristics, row \"Static Drain-Source On-Resistance\" at the V_GS you will drive (e.g. V_GS = {s}4.5 V); put that V_GS in the conditions.", ["vgs", "id"]),
        build_field("vgs_max", "Gate-source voltage", "V_GS(max)", "V", "x", False, "R", [1, 100],
          "Absolute Maximum Ratings, row \"Gate-to-Source Voltage\" (±V_GS)."),
        build_field("ciss", "Input capacitance", "C_iss", "F", "t", False, "E", [0, 1e-6],
          "Dynamic Characteristics, row \"Input Capacitance\" (C_iss) at the stated V_DS, 1 MHz.", ["vds"]),
        build_field("coss", "Output capacitance", "C_oss", "F", "t", False, "E", [0, 1e-6],
          "Dynamic Characteristics, row \"Output Capacitance\" (C_oss)."),
        build_field("crss", "Reverse transfer capacitance", "C_rss", "F", "t", False, "E", [0, 1e-6],
          "Dynamic Characteristics, row \"Reverse Transfer Capacitance\" (C_rss, the Miller capacitance)."),
        build_field("qg", "Total gate charge", "Q_g", "C", "tx", False, "W", [0, 1e-5],
          "Dynamic Characteristics, row \"Total Gate Charge\" (Q_g) at the stated V_GS; also in the gate-charge graph.", ["vgs", "vds"]),
        build_field("gfs", "Forward transconductance", "g_fs", "S", "mt", False, "E", [0, 10000],
          "Static Characteristics, row \"Forward Transconductance\" at the stated V_DS and I_D.", ["vds", "id"]),
        build_field("vsd", "Body diode forward voltage", "V_SD", "V", "x", False, "E", [0, 5],
          "Source-Drain Diode Characteristics, row \"Diode Forward Voltage\" (V_SD) at I_S. Positive number.", ["if"]),
        build_field("trr", "Body diode reverse recovery time", "t_rr", "s", "t", False, "W", [0, 1e-4],
          "Source-Drain Diode Characteristics, row \"Reverse Recovery Time\" (t_rr)."),
    ] + build_thermal_fields() + build_package_fields()

T["nmos"] = dict(kind="transistor.nmos", label="Transistor · N-channel MOSFET", device="nmos", variants=["enh", "power", "4pin", "dep"], pins=["d", "g", "s"], fields=mos("n"),
                 curves=[build_curve("rds_vs_vgs", "On-resistance vs gate voltage", "v", "V", "Ohm", "E",
                           "Graph \"On-Resistance vs Gate-to-Source Voltage\" at the stated I_D, 25 °C."),
                         build_curve("id_vs_vgs", "Transfer characteristic", "v", "V", "A", "E",
                           "Graph \"Typical Transfer Characteristics\" (I_D vs V_GS) at 25 °C.")])
T["pmos"] = dict(kind="transistor.pmos", label="Transistor · P-channel MOSFET", device="pmos", variants=["enh", "power", "4pin", "dep"], pins=["d", "g", "s"], fields=mos("p"),
                 curves=[build_curve("rds_vs_vgs", "On-resistance vs gate voltage", "v", "V", "Ohm", "E",
                           "Graph \"On-Resistance vs Gate-to-Source Voltage\" (use magnitudes of V_GS).")])

T["jfet"] = dict(kind="transistor.jfet", label="Transistor · JFET", device="njf", devices=["njf", "pjf"], pins=["d", "g", "s"], fields=[
    build_field("vgs_off", "Gate-source cut-off voltage", "V_GS(off)", "V", "mtx", True, "E", [-50, 50],
      "Electrical Characteristics, \"OFF Characteristics\", row \"Gate-Source Cutoff Voltage\" (V_GS(off)) at V_DS = 15 V, I_D = 10 nA; keep its sign (negative for N-channel).", ["vds", "id"]),
    build_field("idss", "Zero-gate-voltage drain current", "I_DSS", "A", "mtx", True, "E", [1e-6, 10],
      "Electrical Characteristics, \"ON Characteristics\", row \"Zero-Gate-Voltage Drain Current\" (I_DSS) at V_DS = 15 V, V_GS = 0. Positive number.", ["vds"]),
    build_field("gfs", "Forward transfer admittance", "|y_fs|", "S", "mt", False, "E", [0, 10],
      "Small-Signal Characteristics, row \"Forward Transfer Admittance\" (|y_fs| or g_fs) at 1 kHz."),
    build_field("vds_max", "Drain-source voltage", "V_DS", "V", "x", False, "R", [1, 1000], "Absolute Maximum Ratings, row \"Drain-Source Voltage\"."),
    build_field("igss", "Gate reverse current", "I_GSS", "A", "x", False, "E", [0, 1e-3],
      "OFF Characteristics, row \"Gate Reverse Current\" (I_GSS) at the stated V_GS."),
    build_field("ciss", "Input capacitance", "C_iss", "F", "t", False, "E", [0, 1e-9], "Small-Signal Characteristics, row \"Input Capacitance\" (C_iss)."),
    build_field("crss", "Reverse transfer capacitance", "C_rss", "F", "t", False, "E", [0, 1e-9], "Small-Signal Characteristics, row \"Reverse Transfer Capacitance\" (C_rss)."),
    build_field("en", "Input voltage noise density", "e_n", "V/rtHz", "t", False, "N", [0, 1e-5],
      "Small-Signal Characteristics, row \"Equivalent Short-Circuit Input Noise Voltage\" (nV/√Hz) at 1 kHz.", ["f"]),
] + build_thermal_fields() + build_package_fields())

T["igbt"] = dict(kind="transistor.igbt", label="Transistor · IGBT", device="igbt", pins=["c", "g", "e"], fields=[
    build_field("vces", "Collector-emitter voltage", "V_CES", "V", "x", False, "R", [10, 10000], "Absolute Maximum Ratings, row \"Collector-Emitter Voltage\" (V_CES)."),
    build_field("ic_max", "Continuous collector current", "I_C", "A", "x", False, "R", [0.1, 10000],
      "Absolute Maximum Ratings, row \"Continuous Collector Current\" at T_C = 100 °C (more realistic than 25 °C)."),
    build_field("vge_th", "Gate threshold voltage", "V_GE(th)", "V", "mtx", True, "E", [1, 15],
      "Electrical Characteristics, row \"Gate-Emitter Threshold Voltage\" (V_GE(th)) at I_C = 250 µA..1 mA, V_CE = V_GE.", ["ic"]),
    build_field("vce_sat", "Collector-emitter saturation voltage", "V_CE(sat)", "V", "tx", True, "E", [0.3, 20],
      "Electrical Characteristics, row \"Collector-Emitter Saturation Voltage\" at the nominal I_C and V_GE = 15 V; put both in the conditions.", ["ic", "vgs"]),
    build_field("gfs", "Forward transconductance", "g_fs", "S", "t", False, "E", [0, 10000], "Electrical Characteristics, row \"Transconductance\" (g_fs), if given."),
    build_field("cies", "Input capacitance", "C_ies", "F", "t", False, "E", [0, 1e-6], "Dynamic Characteristics, row \"Input Capacitance\" (C_ies)."),
    build_field("qg", "Total gate charge", "Q_G", "C", "t", False, "W", [0, 1e-5], "Dynamic Characteristics, row \"Gate Charge Total\" (Q_G) at V_GE = 15 V."),
    build_field("eon", "Turn-on switching energy", "E_on", "J", "t", False, "W", [0, 10],
      "Switching Characteristics, row \"Turn-On Switching Loss\" (E_on) at the stated I_C, V_CE, R_G.", ["ic", "vce"]),
    build_field("eoff", "Turn-off switching energy", "E_off", "J", "t", False, "W", [0, 10],
      "Switching Characteristics, row \"Turn-Off Switching Loss\" (E_off)."),
] + build_thermal_fields() + build_package_fields())

# ---------------------------------------------------------------- analog ICs
T["opamp"] = dict(kind="analog.opamp", label="Analog · Op-amp", device="opamp", variants=["5pin", "3pin", "8pin", "sd"],
                  pins=["in+", "in-", "out", "v+", "v-"], fields=[
    build_field("vs", "Supply voltage range (total)", "V_S", "V", "mx", False, "E", [0.5, 200],
      "Recommended Operating Conditions, row \"Supply Voltage\" (V_S = V+ − V−; ±15 V means 30 V)."),
    build_field("avol", "Open-loop voltage gain", "A_OL", "dB", "mt", True, "E", [20, 200],
      "Electrical Characteristics, row \"Large-Signal Voltage Gain\" (A_VD or A_OL); convert V/mV to dB: 20·log10(V/mV × 1000).", ["rl", "vs"]),
    build_field("gbw", "Gain-bandwidth product", "GBW", "Hz", "mt", True, "E", [100, 1e11],
      "Electrical Characteristics, row \"Gain Bandwidth Product\" (GBW, or unity-gain bandwidth B_1)."),
    build_field("slew", "Slew rate", "SR", "V/s", "mt", True, "E", [100, 1e11],
      "Electrical Characteristics, row \"Slew Rate\" (V/µs; store in V/s, 13 V/µs = 1.3e7) at unity gain.", ["rl", "cl"]),
    build_field("vos", "Input offset voltage", "V_OS", "V", "tx", False, "E", [0, 0.1],
      "Electrical Characteristics, row \"Input Offset Voltage\" at 25 °C (the full-range value is larger)."),
    build_field("ib", "Input bias current", "I_B", "A", "tx", False, "E", [0, 1e-3], "Electrical Characteristics, row \"Input Bias Current\" at 25 °C."),
    build_field("ios", "Input offset current", "I_OS", "A", "tx", False, "E", [0, 1e-3], "Electrical Characteristics, row \"Input Offset Current\"."),
    build_field("iq", "Supply current per amplifier", "I_Q", "A", "tx", False, "E", [0, 0.1],
      "Electrical Characteristics, row \"Supply Current\" (no load); divide by the number of amplifiers if the row says \"all amplifiers\"."),
    build_field("vout_swing_headroom", "Output headroom to the rails", "V_DROP", "V", "t", False, "E", [0, 10],
      "Electrical Characteristics, rows \"Output Voltage Swing\" V_OH / V_OL: headroom = V+ − V_OH at your load; 0 for rail-to-rail output.", ["rl"]),
    build_field("vicm_headroom", "Input common-mode headroom", "V_ICR", "V", "t", False, "E", [-1, 10],
      "Electrical Characteristics, row \"Common-Mode Input Voltage Range\": distance from the positive rail to the top of the range."),
    build_field("rout", "Open-loop output resistance", "R_O", "Ohm", "t", False, "E", [0, 10000],
      "Row \"Open-Loop Output Impedance\" or the Z_O vs frequency graph at low frequency; often absent (use 50 to 100 Ω)."),
    build_field("isc", "Short-circuit output current", "I_SC", "A", "t", False, "E", [0, 10], "Electrical Characteristics, row \"Short-Circuit Output Current\"."),
    build_field("phase_margin", "Phase margin", "φ_m", "deg", "t", False, "S", [0, 180],
      "Row \"Phase Margin\" or the Open-Loop Gain and Phase graph at the unity-gain frequency."),
    build_field("en", "Input voltage noise density", "e_n", "V/rtHz", "t", False, "N", [0, 1e-5],
      "Electrical Characteristics, row \"Input Voltage Noise Density\" (nV/√Hz) at 1 kHz.", ["f"]),
    build_field("in_noise", "Input current noise density", "i_n", "A/rtHz", "t", False, "N", [0, 1e-9],
      "Electrical Characteristics, row \"Input Current Noise Density\" (fA/√Hz or pA/√Hz) at 1 kHz.", ["f"]),
    build_field("cmrr", "Common-mode rejection ratio", "CMRR", "dB", "mt", False, "N", [0, 200], "Electrical Characteristics, row \"Common-Mode Rejection Ratio\" (DC)."),
    build_field("psrr", "Power-supply rejection ratio", "PSRR", "dB", "mt", False, "N", [0, 200],
      "Electrical Characteristics, row \"Supply-Voltage Rejection Ratio\" (k_SVR or PSRR, DC)."),
] + build_thermal_fields() + build_package_fields(), curves=[
    build_curve("aol_vs_f", "Open-loop gain vs frequency", "f", "Hz", "dB", "E", "Graph \"Open-Loop Gain and Phase vs Frequency\"; read gain at 10 Hz, 1 kHz, 100 kHz and the unity-gain point."),
    build_curve("cmrr_vs_f", "CMRR vs frequency", "f", "Hz", "dB", "N", "Graph \"Common-Mode Rejection Ratio vs Frequency\"."),
    build_curve("psrr_vs_f", "PSRR vs frequency", "f", "Hz", "dB", "N", "Graph \"Power-Supply Rejection Ratio vs Frequency\" (use the worse of +PSRR and −PSRR)."),
    build_curve("en_vs_f", "Voltage noise vs frequency", "f", "Hz", "V/rtHz", "N", "Graph \"Input Voltage Noise vs Frequency\"; read the 1/f region and the flat band."),
])

T["comparator"] = dict(kind="analog.comparator", label="Analog · Comparator", device="comparator", pins=["in+", "in-", "out", "v+", "v-"], fields=[
    build_field("vs", "Supply voltage range (total)", "V_S", "V", "mx", False, "E", [0.5, 100], "Recommended Operating Conditions, row \"Supply Voltage\"."),
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", True, "W", [1e-11, 1e-2],
      "Switching Characteristics, row \"Response Time\" or \"Propagation Delay\" with the stated overdrive (e.g. 5 mV or 100 mV) and pull-up.", ["rl", "cl"]),
    build_field("hyst", "Input hysteresis", "V_HYST", "V", "t", False, "E", [0, 1],
      "Electrical Characteristics, row \"Input Hysteresis\"; 0 when the part has none (most LM393-class parts)."),
    build_field("output_type", "Open-drain / open-collector output (1 = yes)", "OD", "", "t", True, "E", [0, 1],
      "Block diagram or pin description: an output transistor with no internal pull-up means open collector / drain (1); push-pull is 0."),
    build_field("vos", "Input offset voltage", "V_OS", "V", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Input Offset Voltage\" at 25 °C."),
    build_field("ib", "Input bias current", "I_B", "A", "tx", False, "E", [0, 1e-3], "Electrical Characteristics, row \"Input Bias Current\"."),
    build_field("iq", "Supply current", "I_Q", "A", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Supply Current\" (per comparator)."),
    build_field("isink", "Output sink current", "I_SINK", "A", "m", False, "E", [0, 1], "Electrical Characteristics, row \"Output Sink Current\" at V_O = 1.5 V."),
    build_field("vol", "Output low voltage", "V_OL", "V", "tx", False, "E", [0, 5], "Electrical Characteristics, row \"Low-Level Output Voltage\" at the stated sink current."),
] + build_thermal_fields() + build_package_fields())

T["vref"] = dict(kind="analog.reference", label="Analog · Voltage reference", device="vref", variants=["shunt"], pins=["out", "gnd"], fields=[
    build_field("vref", "Reference voltage", "V_REF", "V", "mtx", True, "E", [0.1, 100],
      "Electrical Characteristics, row \"Reference Voltage\" (V_REF, or V_KA = V_REF for shunt references) at 25 °C and the stated cathode current.", ["iz", "iout"]),
    build_field("zout", "Output / dynamic impedance", "Z_KA", "Ohm", "tx", False, "E", [0, 1000],
      "Electrical Characteristics, row \"Dynamic Impedance\" (|Z_KA|) for shunt types, or \"Load Regulation\" (ΔV / ΔI) for series types."),
    build_field("ik_min", "Minimum cathode current", "I_K(min)", "A", "x", False, "E", [0, 0.1],
      "Electrical Characteristics, row \"Minimum Cathode Current for Regulation\" (shunt types)."),
    build_field("ik_max", "Maximum cathode / output current", "I_K(max)", "A", "x", False, "R", [0, 1],
      "Recommended Operating Conditions, row \"Cathode Current\" (shunt) or \"Output Current\" (series)."),
    build_field("vka_max", "Maximum cathode voltage", "V_KA", "V", "x", False, "R", [0, 100], "Recommended Operating Conditions, row \"Cathode Voltage\" (adjustable shunt types)."),
    build_field("tc", "Temperature drift", "TC", "ppm/C", "tx", False, "E", [0, 10000],
      "Electrical Characteristics, row \"Temperature Coefficient\" (ppm/°C), or derive from \"V_REF deviation over temperature\" ÷ (V_REF · ΔT)."),
    build_field("iref", "Reference input current", "I_REF", "A", "tx", False, "E", [0, 1e-3], "Electrical Characteristics, row \"Reference Input Current\" (adjustable shunt types)."),
    build_field("noise", "Output noise", "e_n", "V", "t", False, "N", [0, 0.01],
      "Electrical Characteristics, row \"Output Noise Voltage\" (µVrms or µVpp), note the bandwidth (0.1 to 10 Hz or 10 Hz to 10 kHz).", ["bw"]),
] + build_thermal_fields() + build_package_fields())

T["timer555"] = dict(kind="analog.timer555", label="Analog · 555 timer", device="timer555",
                     pins=["gnd", "trig", "out", "reset", "ctrl", "thr", "dis", "vcc"], fields=[
    build_field("vcc", "Supply voltage range", "V_CC", "V", "mx", True, "E", [1, 30], "Recommended Operating Conditions, row \"Supply Voltage\" (V_CC)."),
    build_field("icc", "Supply current", "I_CC", "A", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Supply Current\" with output low, no load, at V_CC = 5 V and 15 V."),
    build_field("vth_frac", "Threshold voltage (fraction of V_CC)", "V_TH/V_CC", "", "t", False, "E", [0.5, 0.8],
      "Electrical Characteristics, row \"Threshold Voltage Level\" divided by V_CC (nominally 2/3)."),
    build_field("vtrig_frac", "Trigger voltage (fraction of V_CC)", "V_TRIG/V_CC", "", "t", False, "E", [0.2, 0.5],
      "Electrical Characteristics, row \"Trigger Voltage Level\" divided by V_CC (nominally 1/3)."),
    build_field("voh_drop", "Output high drop below V_CC", "V_CC − V_OH", "V", "tx", False, "E", [0, 5],
      "Electrical Characteristics, row \"High-Level Output Voltage\" at I_OH = −100 mA: V_CC minus that value (≈1.7 V for bipolar, ≈0 for CMOS)."),
    build_field("vol", "Output low voltage", "V_OL", "V", "tx", False, "E", [0, 5], "Electrical Characteristics, row \"Low-Level Output Voltage\" at I_OL = 10 mA..100 mA.", ["iout"]),
    build_field("io_max", "Output current", "I_O", "A", "x", False, "R", [0, 1], "Absolute Maximum Ratings, row \"Output Current\" (±200 mA for NE555)."),
    build_field("tr", "Output rise time", "t_r", "s", "t", False, "W", [0, 1e-5], "Switching Characteristics, row \"Output Pulse Rise Time\"."),
    build_field("fmax", "Maximum astable frequency", "f_max", "Hz", "t", False, "W", [0, 1e8], "Electrical Characteristics, row \"Maximum Frequency\" in astable mode (typ)."),
    build_field("timing_error", "Initial timing error", "Δt/t", "%", "tx", False, "E", [0, 50], "Electrical Characteristics, row \"Timing Error, Initial Accuracy\" (monostable and astable rows)."),
] + build_thermal_fields() + build_package_fields())

# ---------------------------------------------------------------- regulators
T["ldo"] = dict(kind="regulator.ldo", label="Regulator · LDO", device="reg", reg_kind="ldo", pins=["in", "out", "gnd", "en"], fields=[
    build_field("vout", "Output voltage", "V_OUT", "V", "mtx", True, "E", [0, 60],
      "Electrical Characteristics table, row \"Output Voltage\", at the nominal load current (pick the row for your fixed-voltage option).", ["iout", "vin"]),
    build_field("vdo", "Dropout voltage", "V_DO", "V", "tx", True, "E", [0, 10],
      "Electrical Characteristics, row \"Dropout Voltage\" at I_OUT max; if only a curve exists read \"Dropout vs Load Current\" at your maximum load.", ["iout"]),
    build_field("iout_max", "Maximum output current", "I_OUT(max)", "A", "x", True, "R", [1e-4, 100],
      "Recommended Operating Conditions, row \"Output Current\" (not Absolute Maximum Ratings)."),
    build_field("ilim", "Current limit", "I_LIM", "A", "mt", False, "E", [1e-4, 100], "Electrical Characteristics, row \"Current Limit\" or \"Short Circuit Current\"."),
    build_field("iq", "Quiescent current", "I_Q", "A", "tx", True, "E", [0, 0.1],
      "Electrical Characteristics, row \"Quiescent Current\" or \"Ground Pin Current\" with no load, EN high."),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", True, "E", [0, 100], "Recommended Operating Conditions, row \"Input Voltage\"."),
    build_field("line_reg", "Line regulation", "ΔV_OUT/ΔV_IN", "%/V", "tx", False, "E", [0, 10],
      "Electrical Characteristics, row \"Line Regulation\"; convert mV/V to %/V by dividing by V_OUT."),
    build_field("load_reg", "Load regulation", "ΔV_OUT", "%", "tx", False, "E", [0, 20], "Electrical Characteristics, row \"Load Regulation\", 1 mA to I_OUT max."),
    build_field("psrr", "PSRR at 1 kHz", "PSRR", "dB", "t", False, "N", [0, 140],
      "Graph \"PSRR vs Frequency\" (or row \"Ripple Rejection\") at 1 kHz; add more points as a curve for accuracy.", ["f", "iout"]),
    build_field("noise", "Output noise", "V_N", "V", "t", False, "N", [0, 0.01],
      "Electrical Characteristics, row \"Output Noise Voltage\" (e_n or V_N, µVrms); note the bandwidth it is quoted over.", ["bw"]),
    build_field("cout_min", "Minimum output capacitor", "C_OUT(min)", "F", "m", True, "S", [0, 1],
      "Application Information, \"Output Capacitor\"; ceramic is fine when no minimum ESR is given."),
    build_field("esr_min", "Output capacitor ESR, minimum", "ESR_min", "Ohm", "m", False, "S", [0, 100],
      "Graph \"Stability Region vs ESR\", if present; leave empty for ceramic-stable parts."),
    build_field("esr_max", "Output capacitor ESR, maximum", "ESR_max", "Ohm", "x", False, "S", [0, 100], "Same graph, upper edge of the stable region."),
] + build_thermal_fields("Absolute Maximum Ratings or Recommended Operating Conditions, row \"Junction Temperature\"; also note the thermal shutdown threshold.") + build_package_fields(), curves=[
    build_curve("psrr", "PSRR vs frequency", "f", "Hz", "dB", "N", "Graph \"PSRR vs Frequency\"; read 100 Hz, 1 kHz, 10 kHz and 100 kHz at a load near yours."),
    build_curve("vdo_vs_iout", "Dropout vs load current", "i", "A", "V", "E", "Graph \"Dropout Voltage vs Output Current\" at 25 °C."),
])


def switcher(kind, label, extra):
    return dict(kind=f"regulator.{kind}", label=label, device="reg", reg_kind=kind, pins=["in", "out", "gnd", "en"], fields=[
        build_field("vin", "Input voltage range", "V_IN", "V", "mx", True, "E", [0, 1000],
          "Module: product table \"Input Voltage\"; IC: Recommended Operating Conditions, row \"Input Voltage\"."),
        build_field("vout", "Output voltage (as set)", "V_OUT", "V", "mtx", True, "E", [-1000, 1000],
          "Module: the set output (or the feedback divider formula, V_OUT = V_FB·(1 + R1/R2)); IC: \"Feedback Voltage\" row and your divider."),
        build_field("iout_max", "Maximum output current", "I_OUT(max)", "A", "x", True, "R", [1e-4, 1000],
          "Product table \"Output Current\" (continuous; module ratings often need airflow, read the derating curve)."),
        build_field("eff", "Efficiency at typical load", "η", "", "t", True, "E", [0.05, 1],
          "Graph \"Efficiency vs Output Current\" at your V_IN / V_OUT, read at your load; store 0.9 for 90 %.", ["vin", "iout"]),
        build_field("fsw", "Switching frequency", "f_SW", "Hz", "mtx", True, "W", [1e3, 1e8], "Electrical Characteristics, row \"Switching Frequency\" (f_SW or f_OSC)."),
        build_field("vripple", "Output ripple (peak-to-peak)", "V_RIPPLE", "V", "tx", False, "N", [0, 100],
          "Module: specification \"Output Ripple\" (mVpp, 20 MHz bandwidth); IC: the steady-state switching waveform in Typical Characteristics.", ["iout"]),
        build_field("ilim", "Switch current limit", "I_LIM", "A", "mt", False, "E", [0, 1000], "Electrical Characteristics, row \"Switch Current Limit\" or \"Peak Current Limit\"."),
        build_field("iq", "Quiescent / no-load input current", "I_Q", "A", "tx", False, "E", [0, 1], "Electrical Characteristics, row \"Quiescent Current\" (switching, no load) or module no-load input current."),
        build_field("t_ss", "Soft-start time", "t_SS", "s", "t", False, "W", [0, 1], "Electrical Characteristics, row \"Soft-Start Time\"; sets the live model response time constant."),
        build_field("rdson_high", "High-side switch on-resistance", "R_DS(on),HS", "Ohm", "t", False, "E", [0, 100], "Electrical Characteristics, row \"High-Side Switch On Resistance\" (integrated-switch ICs)."),
    ] + extra + build_thermal_fields() + build_package_fields(), curves=[
        build_curve("eff_vs_iout", "Efficiency vs output current", "i", "A", "", "E", "Graph \"Efficiency vs Load Current\" at your V_IN; read 5 points from 1 % to 100 % load."),
    ])

T["buck"] = switcher("buck", "Regulator · Buck module", [
    build_field("l_value", "Inductor value (module / recommended)", "L", "H", "t", False, "E", [0, 1], "Module: BOM or schematic; IC: Application Information \"Inductor Selection\" table."),
])
T["boost"] = switcher("boost", "Regulator · Boost module", [
    build_field("vout_min_over_vin", "Minimum V_OUT above V_IN", "V_OUT − V_IN", "V", "m", False, "E", [0, 100],
      "Application Information: a boost cannot regulate when V_IN approaches V_OUT; note the stated margin (output then follows V_IN − V_F)."),
])

T["chargepump"] = dict(kind="regulator.chargepump", label="Regulator · Charge pump", device="reg", reg_kind="chargepump", pins=["in", "out", "gnd"], fields=[
    build_field("mode", "Mode (−1 = inverter, 2 = doubler)", "mode", "", "t", True, "E", [-2, 3],
      "Title and Typical Application drawing: \"voltage inverter\" (−1) or \"voltage doubler\" (2)."),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", True, "E", [0, 100], "Recommended Operating Conditions, row \"Supply Voltage\"."),
    build_field("rout", "Output resistance", "R_OUT", "Ohm", "tx", True, "E", [0, 10000],
      "Electrical Characteristics, row \"Output Resistance\" (R_O) with the recommended pump capacitors (e.g. 10 µF)."),
    build_field("fsw", "Oscillator frequency", "f_OSC", "Hz", "t", False, "W", [10, 1e8], "Electrical Characteristics, row \"Oscillator Frequency\" (the pump runs at half of it on some parts)."),
    build_field("iq", "Supply current", "I_Q", "A", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Supply Current\" with no load."),
    build_field("ilim", "Maximum output current", "I_OUT", "A", "x", False, "R", [0, 10], "Recommended Operating Conditions, or Electrical Characteristics, row \"Output Current\"."),
    build_field("eff_power", "Power efficiency", "η_P", "", "t", False, "E", [0, 1], "Electrical Characteristics, row \"Power Efficiency\" at the stated load."),
    build_field("c_pump", "Recommended pump capacitor", "C_1, C_2", "F", "t", False, "S", [0, 0.01], "Typical Application drawing, values of C1 (flying) and C2 (reservoir)."),
] + build_thermal_fields() + build_package_fields())

# ---------------------------------------------------------------- logic
T["logic"] = dict(kind="logic.gate", label="Logic · Gate", device="nand", devices=["not", "and", "or", "nand", "nor", "xor"],
                  pins=["in1", "in2", "out"], fields=[
    build_field("vcc", "Supply voltage", "V_CC", "V", "mtx", True, "E", [0.5, 20],
      "Recommended Operating Conditions, row \"Supply Voltage\" (V_CC); the live model uses typ as the logic high level."),
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", True, "W", [1e-12, 1e-3],
      "Switching Characteristics, rows t_PLH / t_PHL at your V_CC and C_L = 15 or 50 pF; use the larger.", ["vcc", "cl"]),
    build_field("vih", "High-level input voltage", "V_IH", "V", "m", False, "E", [0, 20], "Recommended Operating Conditions / DC Characteristics, row \"High-Level Input Voltage\" at your V_CC."),
    build_field("vil", "Low-level input voltage", "V_IL", "V", "x", False, "E", [0, 20], "Same table, row \"Low-Level Input Voltage\"."),
    build_field("ioh", "High-level output current", "I_OH", "A", "x", False, "R", [0, 1], "Recommended Operating Conditions, row \"High-Level Output Current\" (magnitude)."),
    build_field("iol", "Low-level output current", "I_OL", "A", "x", False, "R", [0, 1], "Recommended Operating Conditions, row \"Low-Level Output Current\"."),
    build_field("icc", "Quiescent supply current", "I_CC", "A", "x", False, "E", [0, 0.1], "DC Characteristics, row \"Supply Current\" (static, inputs at a rail)."),
    build_field("cin", "Input capacitance", "C_I", "F", "t", False, "E", [0, 1e-10], "DC / Switching Characteristics, row \"Input Capacitance\" (C_I)."),
    build_field("gates", "Gates per package", "n", "", "t", False, "P", [1, 16], "Title and pinout: \"quad 2-input\" = 4."),
] + build_thermal_fields() + build_package_fields())

# ---------------------------------------------------------------- mixed-signal and controller ICs
T["mcu"] = dict(kind="digital.mcu", label="Digital · Microcontroller (ctrl block)", device="ctrl", pins=["ain", "out", "gnd"], fields=[
    build_field("vdd", "Supply / output high voltage", "V_DD", "V", "mtx", True, "E", [0.5, 20],
      "Recommended Operating Conditions, row \"Supply Voltage\" (V_DD); outputs swing to this level (vhi in the ctrl block)."),
    build_field("adc_bits", "ADC resolution", "N", "bit", "t", True, "E", [1, 32],
      "ADC Characteristics table, row \"Resolution\" (bits); use the effective value if you will oversample."),
    build_field("adc_rate", "Sample / control-loop rate", "f_S", "Hz", "x", True, "W", [1, 1e9],
      "ADC Characteristics, row \"Sampling Rate\" or \"Conversion Time\" (f_S = 1 / t_CONV); the ctrl block runs step() at this rate."),
    build_field("vref", "ADC reference voltage", "V_REF", "V", "mtx", True, "E", [0.1, 20],
      "ADC Characteristics, row \"Reference Voltage\" (V_REF+, internal reference or V_DDA): full-scale input."),
    build_field("adc_channels", "ADC input channels", "n_ch", "", "t", False, "E", [1, 64], "Pinout / ADC overview: number of analog input channels."),
    build_field("adc_inl", "ADC integral non-linearity", "INL", "LSB", "tx", False, "E", [0, 100], "ADC Characteristics, row \"Integral Linearity Error\" (±LSB)."),
    build_field("adc_rin", "ADC input impedance (sampling)", "R_AIN", "Ohm", "m", False, "E", [0, 1e12],
      "ADC Characteristics, rows \"R_AIN\" / \"C_ADC\" (or the max source impedance table); the ctrl block models 1 MΩ."),
    build_field("io_drive", "Output drive current", "I_OH / I_OL", "A", "x", False, "R", [0, 1], "I/O Port Characteristics, rows I_OH / I_OL at the V_OH / V_OL limits."),
    build_field("io_rout", "Output resistance", "R_OUT", "Ohm", "t", False, "E", [0, 10000],
      "Not listed directly: R_OUT ≈ (V_DD − V_OH) / I_OH from the I/O Port Characteristics table."),
    build_field("pwm_bits", "PWM resolution", "N_PWM", "bit", "t", False, "W", [1, 32], "Timer / PWM chapter: counter width (16-bit timer) or the high-resolution PWM step."),
    build_field("pwm_fmax", "Timer clock", "f_TIM", "Hz", "x", False, "W", [1e3, 1e10],
      "Clock tree / Timer characteristics: timer input clock; PWM resolution = log2(f_TIM / f_PWM)."),
    build_field("t_rise", "Output edge time", "t_r", "s", "tx", False, "W", [0, 1e-3], "I/O AC Characteristics, rows t_r / t_f at the selected speed setting and load."),
] + build_thermal_fields() + build_package_fields())

T["pwm-controller"] = dict(kind="controller.pwm", label="Controller · PWM (DC-DC / PFC)", device="pwmctl",
                           variants=["vmode", "cmode", "hyst", "cot", "pfc_tm", "llc", "qr"],
                           pins=["vin", "gnd", "fb", "comp", "cs", "gate", "ss", "en", "rt"], fields=[
    build_field("vref", "Feedback reference voltage", "V_FB", "V", "mtx", True, "E", [0.1, 10],
      "Electrical Characteristics, row \"Feedback Voltage\" / \"Reference Voltage\" / \"Error Amplifier Reference\" (the FB pin regulation point)."),
    build_field("fsw", "Switching frequency", "f_SW", "Hz", "mtx", True, "W", [100, 1e8],
      "Oscillator section: row \"Frequency\" at your RT / CT values, or the f_SW vs R_T graph."),
    build_field("dmax", "Maximum duty cycle", "D_MAX", "", "mt", True, "W", [0, 1],
      "Oscillator / PWM section, row \"Maximum Duty Cycle\" (store 0.95 for 95 %; 0.5 for single-output push-pull parts)."),
    build_field("dmin", "Minimum duty cycle", "D_MIN", "", "x", False, "W", [0, 1], "PWM section, row \"Minimum Duty Cycle\" or minimum on-time × f_SW."),
    build_field("ea_gain", "Error amplifier open-loop gain", "A_VOL", "dB", "mt", False, "E", [0, 160], "Error Amplifier section, row \"Open-Loop Voltage Gain\" (voltage-output error amps)."),
    build_field("ea_gm", "Error amplifier transconductance", "g_m", "S", "mtx", False, "E", [0, 1], "Error Amplifier section, row \"Transconductance\" (gm-type error amps, µmho = µS)."),
    build_field("ea_gbw", "Error amplifier bandwidth", "GBW", "Hz", "t", False, "E", [0, 1e9], "Error Amplifier section, row \"Unity Gain Bandwidth\"."),
    build_field("cs_limit", "Current-sense limit threshold", "V_CS(max)", "V", "mtx", False, "E", [0, 10],
      "Current Sense section, row \"Maximum Input Signal\" / \"Current Limit Threshold\" (V at the CS pin)."),
    build_field("cs_gain", "Current-sense gain", "A_CS", "V/V", "t", False, "E", [0, 100], "Current Sense section, row \"Gain\" (e.g. 3 V/V on UC3843: COMP-to-CS ratio)."),
    build_field("slope", "Slope compensation", "S_e", "V/s", "t", False, "S", [0, 1e9], "Current-mode parts: row \"Slope Compensation\" (mV/µs or µA through R_SLOPE); store V/s."),
    build_field("ss_time", "Soft-start time", "t_SS", "s", "t", False, "W", [0, 10], "Soft-Start section: internal t_SS, or t_SS = C_SS · V / I_SS with the stated charge current."),
    build_field("uvlo_on", "UVLO start threshold", "V_ON", "V", "mtx", False, "E", [0, 100], "Under-Voltage Lockout section, row \"Start Threshold\" (rising V_CC / V_IN)."),
    build_field("uvlo_off", "UVLO stop threshold", "V_OFF", "V", "mtx", False, "E", [0, 100], "Under-Voltage Lockout section, row \"Minimum Operating Voltage\" (falling)."),
    build_field("gate_source", "Gate drive source current", "I_SOURCE", "A", "t", False, "W", [0, 100], "Output section, row \"Peak Source Current\" (or output resistance R_OH: I ≈ V_CC / R_OH)."),
    build_field("gate_sink", "Gate drive sink current", "I_SINK", "A", "t", False, "W", [0, 100], "Output section, row \"Peak Sink Current\"."),
    build_field("deadtime", "Dead time", "t_D", "s", "t", False, "W", [0, 1e-3], "Synchronous / push-pull parts: row \"Dead Time\" or \"Shoot-Through Delay\"."),
    build_field("blanking", "Leading-edge blanking", "t_LEB", "s", "t", False, "W", [0, 1e-5], "Current Sense section, row \"Leading Edge Blanking Time\"."),
    build_field("ton", "On-time (COT parts)", "t_ON", "s", "t", False, "W", [0, 1e-3], "Constant-on-time parts: row \"On-Time\" at your R_ON / V_IN."),
    build_field("vin", "Supply / input voltage range", "V_IN", "V", "mx", False, "E", [0, 1000], "Recommended Operating Conditions, row \"V_CC\" / \"V_IN\"."),
    build_field("iq", "Operating supply current", "I_CC", "A", "tx", False, "E", [0, 1], "Supply section, row \"Operating Supply Current\" (not switching, or with the stated load)."),
] + build_thermal_fields() + build_package_fields())

T["gate-driver"] = dict(kind="driver.gate", label="Driver · Gate driver", device="gatedrv", variants=["low", "high_boot", "half_bridge", "isolated"],
                        pins=["hin", "lin", "vdd", "gnd", "ho", "hs", "lo", "vb"], fields=[
    build_field("vdd", "Supply voltage range", "V_DD", "V", "mx", True, "E", [0, 100], "Recommended Operating Conditions, row \"V_DD\" / \"V_CC\" (low-side supply)."),
    build_field("vdd_uvlo", "Supply UVLO threshold (rising)", "V_DD(on)", "V", "mtx", False, "E", [0, 50], "Electrical Characteristics, row \"V_DD Under-Voltage Lockout, rising\"."),
    build_field("src_a", "Peak source current", "I_OH", "A", "mt", True, "W", [0, 100], "Electrical Characteristics, row \"Peak Output Current, Source\" (or 'Output High Short-Circuit Pulsed Current')."),
    build_field("snk_a", "Peak sink current", "I_OL", "A", "mt", True, "W", [0, 100], "Electrical Characteristics, row \"Peak Output Current, Sink\"."),
    build_field("tpd", "Propagation delay", "t_PD", "s", "tx", True, "W", [0, 1e-4], "Switching Characteristics, rows t_ON / t_OFF (input to output); use the larger."),
    build_field("t_rise", "Output rise time", "t_r", "s", "tx", False, "W", [0, 1e-5], "Switching Characteristics, row \"Rise Time\" at C_L = 1 nF."),
    build_field("t_fall", "Output fall time", "t_f", "s", "tx", False, "W", [0, 1e-5], "Switching Characteristics, row \"Fall Time\" at C_L = 1 nF."),
    build_field("deadtime", "Built-in dead time", "t_DT", "s", "mtx", False, "W", [0, 1e-4], "Half-bridge drivers: row \"Dead Time\"; 0 for drivers that pass HIN / LIN straight through."),
    build_field("delay_match", "Delay matching", "t_MT", "s", "x", False, "W", [0, 1e-5], "Switching Characteristics, row \"Delay Matching\" (high vs low side)."),
    build_field("vb_max", "Bootstrap / high-side offset voltage", "V_HB / V_S", "V", "x", False, "R", [0, 2000], "Absolute Maximum Ratings, row \"High-Side Floating Offset Voltage\" (V_S) or \"V_HB\"."),
    build_field("iq", "Quiescent supply current", "I_QDD", "A", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Quiescent V_DD Supply Current\"."),
] + build_thermal_fields() + build_package_fields())

T["led-driver"] = dict(kind="controller.led", label="Controller · LED driver", device="ledctl", variants=["buck_cc", "boost_cc"],
                       pins=["vin", "gnd", "cs", "gate", "dim"], fields=[
    build_field("vcs", "Current-sense regulation voltage", "V_CS", "V", "mtx", True, "E", [0, 5],
      "Electrical Characteristics, row \"Current Sense Threshold\" / \"V_CS\": I_LED = V_CS / R_SENSE (average or peak, say which in the note)."),
    build_field("fsw", "Switching frequency", "f_SW", "Hz", "mtx", True, "W", [100, 1e8], "Oscillator section, row \"Switching Frequency\" (or the hysteretic frequency formula)."),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", False, "E", [0, 1000], "Recommended Operating Conditions, row \"Input Voltage\"."),
    build_field("dim_fmax", "Maximum PWM dimming frequency", "f_DIM", "Hz", "x", False, "W", [0, 1e7], "Dimming section, row \"PWM Dimming Frequency\" or minimum DIM pulse width."),
    build_field("dim_threshold", "DIM pin threshold", "V_DIM", "V", "t", False, "E", [0, 20], "Dimming section, row \"DIM High / Low Threshold\"."),
    build_field("iq", "Operating supply current", "I_Q", "A", "tx", False, "E", [0, 0.1], "Electrical Characteristics, row \"Quiescent Current\"."),
    build_field("gate_source", "Gate drive source current", "I_SOURCE", "A", "t", False, "W", [0, 10], "Gate Driver section, row \"Source Current\"."),
    build_field("gate_sink", "Gate drive sink current", "I_SINK", "A", "t", False, "W", [0, 10], "Gate Driver section, row \"Sink Current\"."),
] + build_thermal_fields() + build_package_fields())

T["charger"] = dict(kind="controller.charger", label="Controller · Battery charger", device="chgctl", variants=["cccv", "float"],
                    pins=["vin", "bat", "gnd", "cs", "gate"], fields=[
    build_field("vfloat", "Float / regulation voltage", "V_FLOAT", "V", "mtx", True, "E", [0.5, 100],
      "Electrical Characteristics, row \"Regulated Output (Float) Voltage\" / \"V_BAT(REG)\" for your cell count option."),
    build_field("ichg", "Fast-charge current (as programmed)", "I_CHG", "A", "mtx", True, "E", [0, 100],
      "Programming section: I_CHG formula with your R_PROG / R_SENSE (e.g. I = V_CS / R_SENSE or 1000 V / R_PROG)."),
    build_field("iterm", "Termination current", "I_TERM", "A", "mtx", False, "E", [0, 10], "Electrical Characteristics, row \"Termination Current Threshold\" (often C/10 of I_CHG)."),
    build_field("precharge", "Pre-charge current", "I_PRE", "A", "mtx", False, "E", [0, 10], "Electrical Characteristics, row \"Pre-charge / Trickle Current\"."),
    build_field("vprecharge", "Pre-charge threshold", "V_PRE", "V", "mtx", False, "E", [0, 100], "Electrical Characteristics, row \"Pre-charge Threshold Voltage\"."),
    build_field("vin", "Input voltage range", "V_IN", "V", "mx", False, "E", [0, 100], "Recommended Operating Conditions, row \"Input Voltage\"."),
    build_field("vcs", "Current-sense threshold", "V_CS", "V", "mtx", False, "E", [0, 2], "Electrical Characteristics, row \"Current Sense Voltage\" (switching chargers with an external shunt)."),
    build_field("fsw", "Switching frequency", "f_SW", "Hz", "t", False, "W", [0, 1e8], "Switching chargers: row \"Oscillator Frequency\"; empty for linear chargers."),
    build_field("t_safety", "Safety timer", "t_TIMER", "s", "t", False, "W", [0, 1e6], "Timer section, row \"Charge Safety Timer\"."),
] + build_thermal_fields() + build_package_fields())

T["adc"] = dict(kind="converter.adc", label="Converter · ADC", device="adc", pins=["ain", "clk", "d", "gnd"], fields=[
    build_field("bits", "Resolution", "N", "bit", "t", True, "E", [1, 32], "Electrical Characteristics, row \"Resolution\" (bits, no missing codes)."),
    build_field("fs", "Sample rate", "f_S", "Hz", "x", True, "W", [1, 1e11], "Electrical Characteristics, row \"Throughput Rate\" / \"Sample Rate\" (max)."),
    build_field("vref", "Reference / full-scale voltage", "V_REF", "V", "mtx", True, "E", [0.1, 20], "Electrical Characteristics, row \"Reference Input Voltage\" or \"Full-Scale Input Range\"."),
    build_field("arch_sd", "Sigma-delta architecture (1 = yes)", "ΣΔ", "", "t", False, "E", [0, 1], "Title / functional description: SAR, pipeline (0) or sigma-delta (1)."),
    build_field("inl", "Integral non-linearity", "INL", "LSB", "tx", False, "E", [0, 1000], "Electrical Characteristics, row \"Integral Nonlinearity\"."),
    build_field("dnl", "Differential non-linearity", "DNL", "LSB", "tx", False, "E", [0, 100], "Electrical Characteristics, row \"Differential Nonlinearity\"."),
    build_field("snr", "Signal-to-noise ratio", "SNR", "dB", "mt", False, "N", [0, 200], "AC Characteristics, row \"SNR\" at the stated input frequency."),
    build_field("enob", "Effective number of bits", "ENOB", "bit", "mt", False, "N", [0, 32], "AC Characteristics, row \"ENOB\" (or (SINAD − 1.76) / 6.02)."),
    build_field("latency", "Conversion latency", "t_LAT", "s", "t", False, "W", [0, 1], "Timing: conversion time (SAR) or digital filter latency (sigma-delta)."),
    build_field("iq", "Supply current", "I_DD", "A", "tx", False, "E", [0, 1], "Electrical Characteristics, row \"Supply Current\" at full rate."),
] + build_thermal_fields() + build_package_fields())

T["dac"] = dict(kind="converter.dac", label="Converter · DAC", device="dac", pins=["d", "out", "gnd"], fields=[
    build_field("bits", "Resolution", "N", "bit", "t", True, "E", [1, 32], "Electrical Characteristics, row \"Resolution\"."),
    build_field("vref", "Reference / full-scale voltage", "V_REF", "V", "mtx", True, "E", [0.1, 50], "Electrical Characteristics, row \"Reference Voltage\" or \"Full-Scale Output\"."),
    build_field("tsettle", "Settling time", "t_S", "s", "tx", True, "W", [0, 1], "AC Characteristics, row \"Settling Time\" (to ±0.5 LSB, full-scale step)."),
    build_field("inl", "Integral non-linearity", "INL", "LSB", "tx", False, "E", [0, 1000], "Electrical Characteristics, row \"Relative Accuracy\" / \"INL\"."),
    build_field("dnl", "Differential non-linearity", "DNL", "LSB", "tx", False, "E", [0, 100], "Electrical Characteristics, row \"DNL\" (guaranteed monotonic if < 1 LSB)."),
    build_field("glitch", "Glitch impulse", "Q_G", "Vs", "t", False, "N", [0, 1e-6], "AC Characteristics, row \"Digital-to-Analog Glitch Impulse\" (nV·s)."),
    build_field("rout", "Output resistance", "R_OUT", "Ohm", "t", False, "E", [0, 1e6], "Electrical Characteristics, row \"Output Impedance\" (buffered DACs: DC output resistance)."),
    build_field("slew", "Output slew rate", "SR", "V/s", "t", False, "W", [0, 1e10], "AC Characteristics, row \"Slew Rate\" (V/µs → V/s)."),
] + build_thermal_fields() + build_package_fields())

T["pll"] = dict(kind="timing.pll", label="Timing · PLL / VCO", device="vco", devices=["vco", "pfd", "divider"], pins=["ref", "fb", "out", "gnd"], fields=[
    build_field("f0", "VCO centre frequency", "f_0", "Hz", "mtx", True, "E", [1, 1e12], "VCO section, row \"Center Frequency\" or the f vs V_TUNE graph at mid-scale."),
    build_field("kvco", "VCO gain", "K_VCO", "Hz/V", "mtx", True, "E", [0, 1e12], "VCO section, row \"Tuning Sensitivity\" / \"K_VCO\" (MHz/V → Hz/V), or the slope of f vs V_TUNE."),
    build_field("fvco_min", "VCO minimum frequency", "f_MIN", "Hz", "m", False, "E", [0, 1e12], "VCO section, row \"Frequency Range\" (low end)."),
    build_field("fvco_max", "VCO maximum frequency", "f_MAX", "Hz", "x", False, "E", [0, 1e12], "VCO section, row \"Frequency Range\" (high end)."),
    build_field("fref_max", "Maximum reference frequency", "f_REF", "Hz", "x", False, "W", [0, 1e11], "Phase Detector section, row \"PFD Frequency\" (max)."),
    build_field("icp", "Charge-pump current", "I_CP", "A", "mtx", False, "E", [0, 1], "Charge Pump section, row \"Charge Pump Current\" (sink / source, per setting)."),
    build_field("n_max", "Feedback divider range (max N)", "N", "", "x", False, "E", [1, 1e9], "Divider section, row \"N Counter Range\"."),
    build_field("lock_time", "Lock time", "t_LOCK", "s", "t", False, "W", [0, 10], "Typical Characteristics or loop-filter application section, \"Lock Time\" with the stated loop bandwidth."),
    build_field("phase_noise", "Phase noise at 10 kHz offset", "L(10k)", "dBc/Hz", "t", False, "N", [-250, 0], "Phase Noise graph or table: value at 10 kHz offset for the stated carrier."),
    build_field("vhi", "Output high level", "V_OH", "V", "t", False, "E", [0, 20], "Output section, row \"Output High Voltage\" (CMOS outputs: V_DD)."),
] + build_thermal_fields() + build_package_fields())


def dumps(obj):
    """indent=2 JSON with arrays of scalars kept on one line."""
    import re
    txt = json.dumps(obj, indent=2, ensure_ascii=False)
    atom = r'(?:-?[\d.eE+-]+|"[^"\n]*"|true|false|null)'
    pat = re.compile(r'\[\s*(' + atom + r'(?:,\s*' + atom + r')*)\s*\]')
    txt = pat.sub(lambda m: "[" + ", ".join(x.strip() for x in re.split(r',\s*\n\s*', m.group(1))) + "]", txt)
    return txt + "\n"


# Templates superseded by AG7's extended versions (parts/templates/ext/, generated by ext/_src/build_ext_templates.py):
# the top-level file keeps its name (taxonomy "tpl:<name>") and takes the ext content, which maps to the real
# device (relay / fuse / xtal) instead of the old stand-ins (vswitch, legacy fuse, no device).
REPLACED = {"relay": "relay", "fuse": "fuse", "crystal": "xtal"}
EXT = os.path.join(OUT, "ext")
# templates written by hand in parts/templates (kept as they are, listed in index.json and the schema)
HAND = ["generic"]


def main():
    import sys
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import extend_templates
    extend_templates.apply(T, "top")  # more datasheet fields and curves (extend_templates.py)
    names = sorted(T)
    for name in names:
        t = T[name]
        doc = {"template": 1, "name": name, "kind": t["kind"], "label": t["label"], "device": t["device"]}
        for k in ("devices", "variants", "reg_kind"):
            if k in t:
                doc[k] = t[k]
        used = []
        for f in t["fields"]:
            if f["group"] not in used:
                used.append(f["group"])
        order = [g for g in dict.fromkeys(GROUPS.values()) if g in used]
        doc["groups"] = order
        doc["pins"] = t["pins"]
        keys = [f["key"] for f in t["fields"]]
        assert len(keys) == len(set(keys)), name
        doc["fields"] = t["fields"]
        doc["curves"] = t.get("curves", [])
        with open(os.path.join(OUT, name + ".json"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(dumps(doc))
    def live_params(fields):
        # field key -> device parameter (the generic mapping of docs/BSPART.md §9); the UI part loader reads it from
        # index.json so it needs no template file at start-up. "%" fields are stored in percent, devices take fractions.
        out = {}
        params = {f["key"]: f["param"] for f in fields if f.get("param")}
        if params:
            out["params"] = params
            pct = [f["key"] for f in fields if f.get("param") and f.get("unit") == "%"]
            if pct:
                out["percent"] = pct
        return out
    index = [{"name": n, "kind": T[n]["kind"], "label": T[n]["label"], "device": T[n]["device"],
              "fields": len(T[n]["fields"]), "file": n + ".json", **live_params(T[n]["fields"])} for n in names]
    for top, ext in REPLACED.items():
        with open(os.path.join(EXT, ext + ".json"), encoding="utf-8") as fh:
            doc = json.load(fh)
        doc["name"] = top
        with open(os.path.join(OUT, top + ".json"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(dumps(doc))
        index.append({"name": top, "kind": doc["kind"], "label": doc["label"], "device": doc["device"],
                      "fields": len(doc["fields"]), "file": top + ".json", **live_params(doc["fields"])})
    # every extended template (skipping the ones copied to the top level above)
    top_kinds = {e["kind"] for e in index}
    with open(os.path.join(EXT, "index.json"), encoding="utf-8") as fh:
        ext_index = json.load(fh)
    n_ext = 0
    for e in ext_index:
        if e["kind"] in top_kinds:
            continue
        with open(os.path.join(EXT, e["name"] + ".json"), encoding="utf-8") as fh:
            ext_fields = json.load(fh)["fields"]
        index.append({"name": e["name"], "kind": e["kind"], "label": e["label"], "device": e["device"],
                      "fields": e["fields"], "file": "ext/" + e["name"] + ".json", **live_params(ext_fields)})
        n_ext += 1
    # hand-written templates (not generated): generic.json, the "Any device" kind (model.live.device names the type)
    for hand in HAND:
        with open(os.path.join(OUT, hand + ".json"), encoding="utf-8") as fh:
            doc = json.load(fh)
        index.append({"name": hand, "kind": doc["kind"], "label": doc["label"], "device": doc["device"],
                      "fields": len(doc["fields"]), "file": hand + ".json", **live_params(doc["fields"])})
    index.sort(key=lambda e: e["name"])
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(index, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(f"{len(names) + len(REPLACED)} top-level templates + {n_ext} extended = {len(index)} in index.json")


if __name__ == "__main__":
    main()


# ---------------------------------------------------------------- JSON Schema for .bspart
SECTION = {"Thermal": "thermal", "Noise and ripple": "noise", "Package": "package"}


def all_templates():
    """Every template as written: top-level T, the replaced ones and every extended one (one per kind)."""
    out = [dict(T[n], name=n) for n in sorted(T)]
    for top, ext in REPLACED.items():
        with open(os.path.join(EXT, ext + ".json"), encoding="utf-8") as fh:
            out.append(dict(json.load(fh), name=top))
    for hand in HAND:
        with open(os.path.join(OUT, hand + ".json"), encoding="utf-8") as fh:
            out.append(dict(json.load(fh), name=hand))
    kinds = {t["kind"] for t in out}
    for f in sorted(os.listdir(EXT)):
        if not f.endswith(".json") or f == "index.json":
            continue
        with open(os.path.join(EXT, f), encoding="utf-8") as fh:
            t = json.load(fh)
        if t["kind"] not in kinds:
            kinds.add(t["kind"])
            out.append(t)
    return out


def symbol_defs():
    """docs/SYMBOL_FORMAT.md: the `symbol` section (same object as a .bssym file)."""
    pt = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}
    ipt = {"type": "array", "items": {"type": "integer"}, "minItems": 2, "maxItems": 2,
           "description": "connection point in whole grid units (1 unit = 20 px)"}
    box = {"type": "array", "items": {"type": "number"}, "minItems": 4, "maxItems": 4, "description": "[x0, y0, x1, y1], x1 > x0, y1 > y0"}
    sym_pin = {"type": "object", "required": ["number", "at", "side"], "properties": {
        "name": {"type": "string"}, "number": {"type": "string", "minLength": 1, "description": "package pin number, unique in the symbol"},
        "at": ipt, "side": {"enum": ["l", "r", "t", "b"]},
        "role": {"enum": ["in", "out", "bidir", "tristate", "passive", "power_in", "power_out", "open_collector", "open_emitter", "nc", "unspecified"]},
        "length": {"type": "number", "minimum": 0},
        "shape": {"enum": ["line", "inverted", "clock", "inverted_clock"]}, "hideName": {"type": "boolean"}}}
    graphic = {"type": "object", "required": ["kind"], "properties": {
        "kind": {"enum": ["line", "polyline", "rect", "circle", "arc", "text"]},
        "at": pt, "to": pt, "pts": {"type": "array", "items": pt, "minItems": 2}, "closed": {"type": "boolean"},
        "r": {"type": "number", "exclusiveMinimum": 0}, "start": {"type": "number"}, "end": {"type": "number"},
        "text": {"type": "string"}, "size": {"type": "number"}, "align": {"enum": ["left", "center", "right"]},
        "weight": {"type": "string"}, "style": {"enum": ["label", "value"]},
        "width": {"type": "number", "minimum": 0, "maximum": 4}, "dash": {"type": "boolean"},
        "fill": {"const": "none", "description": "symbols are outline only"}}}
    symbol = {"type": "object", "required": ["body", "pins"],
              "description": "Custom schematic symbol, docs/SYMBOL_FORMAT.md (id defaults to the MPN in lowercase)",
              "properties": {
                  "bssym": {"const": 1}, "id": {"type": "string", "pattern": "^[a-z0-9][a-z0-9._-]*$"},
                  "name": {"type": "string"}, "description": {"type": "string"}, "body": box,
                  "title": {"type": ["string", "null"]}, "titleAt": pt,
                  "pinNames": {"enum": ["inside", "hidden"]}, "pinNumbers": {"enum": ["outside", "hidden"]},
                  "pins": {"type": "array", "items": {"$ref": "#/$defs/symPin"}, "minItems": 1},
                  "graphics": {"type": "array", "items": {"$ref": "#/$defs/symGraphic"}},
                  "labels": {"type": "object", "properties": {"ref": {"type": "object", "properties": {
                      "at": pt, "align": {"enum": ["left", "center", "right"]}}}}},
                  "variants": {"type": "object", "additionalProperties": {"type": "object", "properties": {
                      "name": {"type": "string"}, "body": box, "title": {"type": ["string", "null"]},
                      "pins": {"type": "array", "items": {"$ref": "#/$defs/symPin"}, "minItems": 1},
                      "graphics": {"type": "array", "items": {"$ref": "#/$defs/symGraphic"}}}}}}}
    return {"symbol": symbol, "symPin": sym_pin, "symGraphic": graphic}


def build_schema():
    TT = all_templates()
    num = {"type": "number"}
    quantity = {
        "oneOf": [
            {"type": "number", "description": "Shorthand for {typ: n} in the template unit."},
            {"type": "object",
             "properties": {
                 "min": num, "typ": num, "max": num,
                 "unit": {"type": "string", "description": "Must equal the template unit (SI base unit)."},
                 "conditions": {"type": "object", "additionalProperties": {"type": "number"}},
                 "source": {"$ref": "#/$defs/source"},
                 "unverified": {"type": "boolean"},
                 "note": {"type": "string"}},
             "anyOf": [{"required": ["min"]}, {"required": ["typ"]}, {"required": ["max"]}]}]}
    source = {"type": "object", "properties": {
        "page": {"type": "integer", "minimum": 1}, "table": {"type": "string"}, "row": {"type": "string"},
        "figure": {"type": "string"}, "datasheet": {"type": "string"}}}
    curve = {"type": "object", "required": ["x_unit", "y_unit", "points"], "properties": {
        "x": {"type": "string"}, "x_unit": {"type": "string"}, "y_unit": {"type": "string"},
        "points": {"type": "array", "minItems": 1,
                   "items": {"type": "array", "prefixItems": [num, num], "minItems": 2, "maxItems": 2}},
        "conditions": {"type": "object", "additionalProperties": {"type": "number"}},
        "source": {"$ref": "#/$defs/source"}, "unverified": {"type": "boolean"},
        "x_scale": {"enum": ["lin", "log"]}, "y_scale": {"enum": ["lin", "log"]},
        "digitized": {"type": "boolean"}, "note": {"type": "string"}}}
    pin = {"type": "object", "required": ["number", "name"], "properties": {
        "number": {"type": "string", "minLength": 1}, "name": {"type": "string"}, "function": {"type": "string"}}}
    kinds = sorted(t["kind"] for t in TT)
    all_of = []
    for t in TT:
        req = {"electrical": [], "noise": [], "thermal": []}
        props = {"electrical": {}, "noise": {}, "thermal": {}}
        for f in t["fields"]:
            sec = SECTION.get(f["group"], "electrical")
            if sec == "package":
                continue
            props[sec][f["key"]] = {"$ref": "#/$defs/quantity",
                                    "description": f"{f['label']} ({f['symbol']}), unit {f['unit'] or '1'}, range {f['range'][0]}..{f['range'][1]}. {f['datasheet_hint']}"}
            if f["required"]:
                req[sec].append(f["key"])
        then = {"properties": {}}
        reqtop = []
        for sec in ("electrical", "noise", "thermal"):
            s = {"type": "object", "properties": props[sec]}
            if req[sec]:
                s["required"] = req[sec]
                reqtop.append(sec)
            then["properties"][sec] = s
        if reqtop:
            then["required"] = reqtop
        all_of.append({"if": {"properties": {"kind": {"const": t["kind"]}}, "required": ["kind"]}, "then": then})
    schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://betterspice.dev/schema/bspart.schema.json",
        "title": "BetterSPICE part (.bspart) v1",
        "description": "One real component. Spec: docs/BSPART.md. Generated from parts/templates by parts/templates/_src/build_templates.py; do not edit by hand.",
        "type": "object",
        "required": ["bspart", "kind", "identity"],
        "properties": {
            "bspart": {"type": "string", "pattern": r"^1\.[0-9]+$"},
            "kind": {"enum": kinds},
            "identity": {"type": "object", "required": ["mpn"], "properties": {
                "mpn": {"type": "string", "minLength": 1}, "manufacturer": {"type": "string"},
                "family": {"type": "string"}, "description": {"type": "string"},
                "aliases": {"type": "array", "items": {"type": "string"}},
                "polarity": {"enum": ["n", "p"]}, "topology": {"enum": ["series", "shunt"]},
                "function": {"enum": ["not", "and", "or", "nand", "nor", "xor"]},
                "color": {"type": "string"},
                "lifecycle": {"enum": ["active", "nrnd", "obsolete"]},
                "tags": {"type": "array", "items": {"type": "string"}}}},
            "package": {"type": "object", "properties": {
                "name": {"type": "string"}, "mounting": {"enum": ["smd", "tht", "chassis", "module"]},
                "pins": {"type": "array", "items": {"$ref": "#/$defs/pin"}},
                "fields": {"type": "object", "additionalProperties": {"$ref": "#/$defs/quantity"}}}},
            "electrical": {"type": "object", "additionalProperties": {"$ref": "#/$defs/quantity"}},
            "noise": {"type": "object", "additionalProperties": {"$ref": "#/$defs/quantity"}},
            "thermal": {"type": "object", "additionalProperties": {"$ref": "#/$defs/quantity"}},
            "curves": {"type": "object", "additionalProperties": {"$ref": "#/$defs/curve"}},
            "model": {"type": "object", "properties": {
                "live": {"type": "object", "properties": {
                    "device": {"type": "string"}, "variant": {"type": ["string", "null"]},
                    "p": {"type": "object"},
                    "pins": {"type": "object", "additionalProperties": {"type": "string"}}}},
                "spice": {"type": "object", "required": ["file"], "properties": {
                    "file": {"type": "string"}, "sha256": {"type": "string", "pattern": "^[0-9a-f]{64}$"},
                    "name": {"type": "string"}, "type": {"enum": ["subckt", "model"]},
                    "dialect": {"enum": ["spice3", "pspice", "ltspice", "hspice"]},
                    "pins": {"type": "array", "items": {"type": "string"}},
                    "encrypted": {"type": "boolean"}}}}},
            "provenance": {"type": "object", "properties": {
                "datasheet": {"type": "object", "properties": {
                    "file": {"type": "string"}, "sha256": {"type": "string", "pattern": "^[0-9a-f]{64}$"},
                    "url": {"type": "string"}, "revision": {"type": "string"}, "date": {"type": "string"}}},
                "author": {"type": "string"}, "created": {"type": "string"}, "tool": {"type": "string"},
                "verified_by": {"type": "array", "items": {"type": "string"}}, "notes": {"type": "string"}}},
            "symbol": {"$ref": "#/$defs/symbol"},
        },
        "allOf": all_of,
        "$defs": {"quantity": quantity, "source": source, "curve": curve, "pin": pin, **symbol_defs()},
    }
    path = os.path.join(OUT, "..", "..", "docs", "schema", "bspart.schema.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(dumps(schema))
    print("wrote", os.path.normpath(path))


if __name__ == "__main__":
    build_schema()
