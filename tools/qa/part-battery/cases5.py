# 0.9.0 examples run, agent EX1 (ENG-01): one functional case per part type of the analog, power, passive, sensor, RF,
# protection and source group. Each case names its outside reference in `note`: a hand calculation from the part's
# documented law or a datasheet / standard table value.
from core import *
from cases1 import *
import math

def assert_absolute_final_voltage(n, e, rel=0.01, ab=1e-3, frac=0.1):
    """|V(n)| at the end of the run."""
    return (f"|V({n})| final = {e:g}", lambda s: (is_close(abs(final_value(s, n, frac)), e, rel, ab), f"got {abs(final_value(s, n, frac)):.5g} want {e:g}"))

def assert_amplitude(n, e, rel=0.03, ab=1e-3, t0=0.0):
    """Amplitude of a sine on net n after t0: half of the peak-to-peak."""
    def f(s):
        w = window(s, n, t0, 1e9)
        a = (max(w) - min(w)) / 2
        return is_close(a, e, rel, ab), f"amplitude {a:.5g} want {e:g}"
    return (f"amplitude of {n} = {e:g}", f)

def vsin(i, a, b, amp, freq):
    return (i, "vsin", [a, b], {"amp": amp, "freq": freq})

def idc(i, a, b, v):
    return (i, "idc", [a, b], {"i": v})

# PIR module: output is 3.3 V push-pull while motion is on (DEVICES_EXT B7)
case("pir_motion_on", [make_dc_source("V1", "vcc", 0, 5), ("X1", "pir", ["vcc", "out", "0"], {"motion": 1}), make_resistor("RL", "out", 0, 100000)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 3.3, 0.02, 0.05)], note="motion on: 3.3 V output into 100k")
case("pir_motion_off", [make_dc_source("V1", "vcc", 0, 5), ("X1", "pir", ["vcc", "out", "0"], {"motion": 0}), make_resistor("RL", "out", 0, 100000)],
     5e-3, 1e-5, [assert_range("OUT", -0.05, 0.1)], note="no motion: output stays low")

# incandescent lamp: steady state R = V^2 / P (12 V, 5 W: 28.8 ohm hot); 1 ohm in series makes a divider
case("lamp_hot_steady", [make_dc_source("V1", "a", 0, 12), make_resistor("R1", "a", "b", 1), ("X1", "lamp", ["b", "0"], {"v_rated": 12, "p_rated": 5})],
     0.5, 1e-3, [assert_final_voltage("B", 12 * 28.8 / 29.8, 0.02, 0.1, frac=0.1)], note="hot resistance 12^2 / 5 = 28.8 ohm: 12 V * 28.8 / 29.8 = 11.6 V")

# Pt100 (IEC 60751): R(100 C) = 138.51 ohm, R(0 C) = 100 ohm; 1 mA from an ideal source, self-heating removed
for T, r in ((100, 138.51), (0, 100.0), (200, 175.86)):
    case(f"rtd_pt100_{T}C", [idc("I1", "a", 0, 1e-3), ("X1", "rtd", ["a", "0"], {"r0": 100, "t_amb": T, "dissipation": 1000}, {"variant": "pt100"})],
         5e-3, 1e-5, [assert_final_voltage("A", r * 1e-3, 0.003, 2e-5)], note=f"IEC 60751 table: Pt100 at {T} C = {r} ohm, 1 mA")

# instrumentation amplifier, gain 1 + 2 * 24.7k / Rg = 100.0 for Rg = 494 ohm; 10 mV in gives 1.0 V
case("inamp_gain100", [make_dc_source("VP", "vp", 0, 5), make_dc_source("VN", 0, "vn", 5), make_dc_source("VI", "inp", 0, 0.01),
                       ("U1", "inamp", ["inp", "0", "g1", "g2", "0", "out", "vp", "vn"], {"rf": 24700, "rail": 0.05}, {"variant": "rg"}), make_resistor("RG", "g1", "g2", 494)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 0.01 * (1 + 2 * 24700 / 494), 0.015, 0.01)], note="gain = 1 + 2 rf / Rg = 100.0 (AD620 style equation): 10 mV gives 1.0 V")

# strain gauge: R = R0 (1 + GF * strain): 350 ohm, GF 2, 1000 microstrain = 350.7 ohm in a divider with 350 ohm
case("strain_1000ue", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 350), ("X1", "strain", ["b", "0"], {"r0": 350, "gf": 2, "strain": 1000})],
     2e-3, 1e-5, [assert_final_voltage("B", 5 * 350.7 / 700.7, 0.0005, 1e-4)], note="R = 350 (1 + 2 * 1e-3) = 350.7 ohm: B = 5 * 350.7 / 700.7")

# MQ-2 gas sensor: 10 kohm at 574 ppm (datasheet curve point of the part); heater 33 ohm from 5 V, 10 kohm load: Rs = RL
case("gas_mq2_574ppm", [make_dc_source("V1", "vcc", 0, 5), ("X1", "gas", ["vcc", "0", "vcc", "sig"], {"ppm": 574}, {"variant": "mq2"}), make_resistor("RL", "sig", 0, 10000)],
     0.2, 1e-4, [assert_final_voltage("SIG", 2.5, 0.01, 0.02)], note="Rs = 10 kohm at 574 ppm = RL: SIG = 2.5 V")

# photodiode: 5e-8 A per lux (the part's responsivity); 100 lux = 5 uA through 10 kohm from a 5 V reverse bias
case("photodiode_100lux", [make_dc_source("V1", "k", 0, 5), ("D1", "photodiode", ["a", "k"], {"lux": 100, "s_lux": 5e-8}, {"variant": "pin"}), make_resistor("RL", "a", 0, 10000)],
     2e-3, 1e-5, [assert_final_voltage("A", 5e-6 * 10000, 0.01, 1e-3)], note="photocurrent 100 lux * 5e-8 A/lx = 5 uA into 10 kohm = 50 mV")

# phototransistor (2 pin): collector current = s_lux * lux (1e-6 A/lx): 100 lux = 100 uA into a 10 kohm emitter resistor
case("phototr_100lux", [make_dc_source("V1", "c", 0, 5), ("Q1", "phototr", ["c", "e"], {"lux": 100, "s_lux": 1e-6}, {"variant": "2pin"}), make_resistor("RE", "e", 0, 10000)],
     5e-3, 1e-5, [assert_final_voltage("E", 100e-6 * 10000, 0.03, 0.02)], note="IL = 1e-6 A/lx * 100 lx = 100 uA through 10 kohm = 1.0 V")

# Peltier: v = r i + seebeck dT; with seebeck 0 the module is a 2 ohm resistor
case("peltier_resistive", [idc("I1", "a", 0, 1.0), ("X1", "peltier", ["a", "0"], {"r": 2, "seebeck": 0})],
     5e-3, 1e-5, [assert_final_voltage("A", 2.0, 0.005, 1e-3)], note="seebeck 0: 1 A through 2 ohm = 2 V")

# SAW filter in a 50 ohm system at its centre frequency (1 MHz instead of 433.92 MHz so that the step is cheap): V_L = 0.5 * 10^(-IL/20)
case("saw_centre_il", [vsin("V1", "src", 0, 1.0, 1e6), make_resistor("RS", "src", "a", 50), ("F1", "saw", ["a", "b", "0"], {"f0": 1e6, "bw": 2e5, "il_db": 2.5}), make_resistor("RL", "b", 0, 50)],
     60e-6, 2e-8, [assert_amplitude("B", 0.5 * 10 ** (-2.5 / 20), 0.03, 5e-3, t0=40e-6)], note="2.5 dB insertion loss in 50 ohm both ends: 0.5 * 10^(-2.5/20) = 0.3745 of the source amplitude")

# RF gain block: S21 = 20 dB in a 50 ohm system: V_L = (V_s / 2) * 10^(20/20) = 5 V_s ; 10 mV source
case("rfamp_gain20", [vsin("V1", "src", 0, 0.01, 1e6), make_resistor("RS", "src", "a", 50), make_dc_source("V3", "vcc", 0, 3.3), ("U1", "rfamp", ["a", "o", "vcc", "0"], {"gain_db": 20, "f3db": 3e9, "p1db": 30}), make_resistor("RL", "o", 0, 50)],
     30e-6, 2e-8, [assert_amplitude("O", 0.01 * 0.5 * 10, 0.03, 2e-3, t0=10e-6)], note="|S21| = 20 dB between 50 ohm terminations: load amplitude = 0.01 / 2 * 10 = 50 mV")

# attenuator 6 dB: pi pad between 50 ohm source and load: V_L = 0.5 * 10^(-6/20)
case("attenuator_6db", [vsin("V1", "src", 0, 1.0, 1e6), make_resistor("RS", "src", "a", 50), ("AT", "attenuator", ["a", "b", "0"], {"atten_db": 6}), make_resistor("RL", "b", 0, 50)],
     30e-6, 2e-8, [assert_amplitude("B", 0.5 * 10 ** (-6 / 20), 0.02, 2e-3, t0=10e-6)], note="matched 6 dB pad: 0.5 * 10^(-6/20) = 0.2506 of the source amplitude")

# 1:4 balun: 200 ohm balanced load looks like 50 ohm to a 50 ohm source: V(load) = 2 * 0.5 V_s = V_s
case("balun_1to4_match", [vsin("V1", "src", 0, 1.0, 1e6), make_resistor("RS", "src", "a", 50), ("T1", "balun", ["a", "0", "bp", "bn"], {"lp": 1e-3}, {"variant": "1:4"}), make_resistor("RL", "bp", "bn", 200), make_resistor("RB", "bn", 0, 1e6)],
     40e-6, 2e-8, [assert_amplitude("BP", 1.0, 0.03, 0.01, t0=10e-6)], note="turns ratio 2: 50 ohm source into 200 ohm: input is V_s / 2, secondary 2 * V_s / 2 = V_s (lp 1 mH so the magnetizing branch is 6.3 kohm at 1 MHz, the 200 nH default is 1.3 ohm and shorts a 50 ohm source at 1 MHz)")

# antenna (monopole variant) is its radiation resistance to ground at the carrier: 100 ohm from a 100 ohm DC source divider
case("antenna_radiation_r", [make_dc_source("V1", "a", 0, 5), make_resistor("RS", "a", "f", 100), ("ANT", "antenna", ["f"], {"r_rad": 100, "x": 0})],
     5e-3, 1e-5, [assert_final_voltage("F", 2.5, 0.01, 0.01)], note="r_rad 100 ohm from the feed to ground: 5 V * 100 / 200")

# current-controlled voltage source: V = rt * I(sense); 10 mA through the sense port, rt 100 ohm
case("ccvs_rt100", [idc("I1", "a", 0, 0.01), ("X1", "ccvs", ["o", "0", "a", "s"], {"rt": 100}), make_resistor("RS", "s", 0, 47), make_resistor("RL", "o", 0, 10000)],
     5e-3, 1e-5, [assert_final_voltage("O", 1.0, 0.01, 1e-3)], note="rt 100 ohm x 10 mA = 1.0 V (DEVICES.md H source)")
# current-controlled current source: gain * I(sense) = 10 * 1 mA = 10 mA through 100 ohm to a 5 V node... 1 V
case("cccs_gain10",
     [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "s", 5000), make_resistor("R2", "a", "k", 100), ("X1", "cccs", ["k", "0", "s", "0"], {"gain": 10})],
     5e-3, 1e-5, [assert_final_voltage("K", 5 - 10e-3 * 100, 0.01, 5e-3)], note="1 mA in the sense port, gain 10: 10 mA through 100 ohm, K = 5 - 1 = 4 V")
# voltage-controlled current source gm 1 mS, 0.5 V control into 1 kohm: output current 0.5 mA, magnitude 0.5 V
case("vccs_gm1m", [make_dc_source("V1", "c", 0, 0.5), ("G1", "vccs", ["0", "o", "c", "0"], {"gm": 1e-3}), make_resistor("RL", "o", 0, 1000)],
     5e-3, 1e-5, [assert_final_voltage("O", 0.5, 0.01, 1e-3)], note="gm 1 mS x 0.5 V = 0.5 mA into 1 kohm = 0.5 V")
# OTA: Iout = Iabc tanh(Vd / 2VT): Iabc 1 mA (set through a 28.8k from a 15 V node to the pin at -15+1.2), 26 mV input, 1 kohm load
case("ota_tanh", [make_dc_source("VP", "vp", 0, 15), make_dc_source("VN", 0, "vn", 15), make_dc_source("VC", "c", 0, 15), make_resistor("RC", "c", "ib", 28800), make_dc_source("VI", "in", 0, 0.0258),
                  ("U1", "ota", ["in", "0", "ib", "o", "vp", "vn"], {}), make_resistor("RL", "o", 0, 1000)],
     5e-3, 1e-5, [assert_absolute_final_voltage("O", 1e-3 * math.tanh(0.0258 / (2 * 0.02585)) * 1000, 0.05, 0.02)], note="Iabc = (15 + 13.8) / 28.8k = 1.0 mA, tanh(0.0258/0.0517) = 0.462: 0.46 mA into 1 kohm, magnitude 0.46 V (Iabc pin at V- + 2 VBE per DEVICES_EXT)")
# Hall linear: out = VCC/2 + sens * B = 2.5 + 0.014 * 50 = 3.2 V
case("hall_linear", [make_dc_source("V1", "vcc", 0, 5), ("H1", "hall", ["vcc", "0", "out"], {"b": 50, "sens": 14}, {"variant": "linear"})],
     5e-3, 1e-5, [assert_final_voltage("OUT", 2.5 + 0.014 * 50, 0.01, 0.02)], note="linear Hall: VCC/2 + 14 mV/mT x 50 mT = 3.2 V")
# ACS712-style Hall current sensor: out = 2.5 + 0.185 * I at 5 V; 4 A
case("isense_hall_4A", [make_dc_source("V1", "vcc", 0, 5), idc("I1", "ip", "0", 4.0), ("U1", "isense_hall", ["ip", "0", "vcc", "0", "out", "f"], {"sens": 0.185}), make_resistor("RF", "f", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 2.5 + 0.185 * 4, 0.01, 0.02)], note="2.5 V + 0.185 V/A x 4 A = 3.24 V (ACS712-5B datasheet sensitivity)")
# current-sense amplifier gain 50: 20 mV across the shunt -> 1.0 V (plus the part's vos 100 uV x 50 = 5 mV)
case("csa_gain50", [make_dc_source("V1", "vs", 0, 5), make_dc_source("V2", "p", 0, 12), make_resistor("RS", "p", "n", 0.01), idc("I1", 0, "n", 2.0), ("U1", "csa", ["p", "n", "out", "vs", "0"], {"gain": 50}, {"variant": "uni"})],
     5e-3, 1e-5, [assert_final_voltage("OUT", 50 * 0.02, 0.02, 0.01)], note="2 A x 10 mohm = 20 mV x gain 50 = 1.0 V")
# type J thermocouple: NIST tables 200 C 10.777 mV, 25 C 1.277 mV, 10 ohm loop into 1 Meg
case("tcouple_J_200", [("T1", "tcouple", ["a", "0"], {"t_hot": 200, "t_cold": 25}, {"variant": "J"}), make_resistor("RL", "a", 0, 1e6)],
     1e-3, 1e-5, [assert_absolute_final_voltage("A", 9.5e-3 * 1e6 / (1e6 + 10), 0.01, 2e-5)], note="NIST type J: 10.777 - 1.277 = 9.500 mV")
# PTC (silicon-like check at 25 C): switching PTC cold resistance r25 in a 10 ohm divider; r25 5 ohm cold (current small)
case("ptc_cold_r25", [make_dc_source("V1", "a", 0, 0.1), make_resistor("R1", "a", "b", 10), ("X1", "ptc", ["b", "0"], {"r25": 5, "dissipation": 1000})],
     0.5, 1e-3, [assert_final_voltage("B", 0.1 * 5 / 15, 0.02, 1e-3)], note="cold PTC (heat removed): 5 ohm: 0.1 V * 5 / 15 = 33 mV (small signal keeps self-heating out)")

# ---- round 2: one case for each of the 16 types that still had fewer than three examples ----
# supervisor (DEVICES.md rows): reset = push-pull from VIN, high once VIN has been above vth + hys for `delay`; uvlo high above vth; window high between vth and vth_hi
case("supervisor_reset_released", [make_dc_source("V1", "vin", 0, 3.3), ("U1", "supervisor", ["vin", "0", "out"], {"vth": 2.93, "delay": 1e-3}, {"variant": "reset"}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 3.3, 0.01, 0.02)], note="3.3 V is above 2.93 V and the 1 ms delay is over: push-pull output at VIN")
case("supervisor_uvlo_low", [make_dc_source("V1", "vin", 0, 2.5), ("U1", "supervisor", ["vin", "0", "out"], {"vth": 2.93}, {"variant": "uvlo"}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_range("OUT", -0.05, 0.05)], note="2.5 V is below the 2.93 V threshold: output low")
case("supervisor_window_inside", [make_dc_source("V1", "vin", 0, 5.0), ("U1", "supervisor", ["vin", "0", "out"], {"vth": 4.5, "vth_hi": 5.5}, {"variant": "window"}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 5.0, 0.01, 0.02)], note="5.0 V is inside 4.5 V to 5.5 V: output high (= VIN)")
case("supervisor_window_above", [make_dc_source("V1", "vin", 0, 6.0), ("U1", "supervisor", ["vin", "0", "out"], {"vth": 4.5, "vth_hi": 5.5}, {"variant": "window"}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_range("OUT", -0.05, 0.05)], note="6.0 V is above 5.5 V: output low")
# ocp: output goes high (vhi 5 V) when V(cs) - V(gnd) stays above vth for tdelay, and stays (latch)
case("ocp_trips", [make_dc_source("V1", "cs", 0, 0.2), ("U1", "ocp", ["cs", "out", "0"], {"vth": 0.1, "tdelay": 1e-5, "latch": 1}), make_resistor("RL", "out", 0, 1e6)],
     1e-3, 1e-5, [assert_final_voltage("OUT", 5.0, 0.02, 0.05)], note="0.2 V is above the 0.1 V threshold for longer than 10 us: output at vhi = 5 V (DEVICES.md ocp row)")
case("ocp_below", [make_dc_source("V1", "cs", 0, 0.05), ("U1", "ocp", ["cs", "out", "0"], {"vth": 0.1, "tdelay": 1e-5, "latch": 1}), make_resistor("RL", "out", 0, 1e6)],
     1e-3, 1e-5, [assert_range("OUT", -0.05, 0.05)], note="0.05 V is below the 0.1 V threshold: output stays low")
# batprot (DW01A): OD and OC are push-pull drives of the cell voltage (1 kohm); overcharge above v_oc after t_oc takes OC low
case("batprot_normal", [make_dc_source("V1", "vcc", 0, 3.7), ("U1", "batprot", ["od", "cs", "oc", "td", "vcc", "0"], {}, {"variant": "dw01a"}), make_resistor("R1", "od", 0, 1e6), make_resistor("R2", "oc", 0, 1e6), make_resistor("R3", "cs", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OD", 3.7, 0.01, 0.02), assert_final_voltage("OC", 3.7, 0.01, 0.02)], note="3.7 V is inside 2.4 V to 4.25 V: both gates high at the cell voltage (DEVICES_EXT batprot row)")
case("batprot_overcharge", [make_dc_source("V1", "vcc", 0, 4.4), ("U1", "batprot", ["od", "cs", "oc", "td", "vcc", "0"], {"t_oc": 1e-3}, {"variant": "dw01a"}), make_resistor("R1", "od", 0, 1e6), make_resistor("R2", "oc", 0, 1e6), make_resistor("R3", "cs", 0, 1e6)],
     5e-3, 1e-5, [assert_range("OC", -0.05, 0.05), assert_final_voltage("OD", 4.4, 0.01, 0.02)], note="4.4 V is above the 4.25 V overcharge level for longer than 1 ms: OC low (charge switch off), OD stays high")
# chgctl cccv: holds iset * rsense = 0.5 A * 0.1 ohm = 50 mV across the sense resistor while the cell is below vfloat (a 3.6 V source stands for it)
case("chgctl_cc", [make_dc_source("V1", "vin", 0, 5), ("Q1", "pmos", ["cs", "gate", "vin"], {"vto": -1.5, "kp": 20}, {"variant": "power"}),
                   ("U1", "chgctl", ["vin", "bat", "0", "cs", "gate"], {"ichg": 0.5, "vfloat": 4.2, "rsense": 0.1, "vpre": 1.0}, {"variant": "cccv"}), make_resistor("RS", "cs", "bat", 0.1), make_dc_source("V2", "bat", 0, 3.6)],
     5e-3, 1e-5, [assert_final_voltage("CS", 3.65, 0.005, 0.01)], note="constant current: V(cs) - V(bat) = ichg * rsense = 50 mV on top of the 3.6 V cell")
case("chgctl_float_cv", [make_dc_source("V1", "vin", 0, 15), ("Q1", "pmos", ["cs", "gate", "vin"], {"vto": -1.5, "kp": 20}, {"variant": "power"}),
                         ("U1", "chgctl", ["vin", "bat", "0", "cs", "gate"], {"ichg": 1.0, "vfloat": 13.0, "rsense": 0.1}, {"variant": "float"}), make_resistor("RS", "cs", "bat", 0.1), make_resistor("RB", "bat", 0, 100.0)],
     5e-3, 1e-5, [assert_final_voltage("BAT", 13.0, 0.01, 0.05)], note="float variant: a 100 ohm load asks for 0.13 A, below the 1 A limit, so the voltage rules: BAT held at vfloat = 13.0 V")
# offline (averaged): FB below vfb passes ilim / 2 = 0.125 A from D to S; above vfb the switch is off (crates/bs-engine/tests/ext_power2.rs)
case("offline_on", [make_dc_source("VD", "d", 0, 100), make_resistor("RL", "s", 0, 100), make_dc_source("VF", "fb", "s", 0.0), make_resistor("CB", "bp", "s", 1e6), ("U1", "offline", ["d", "s", "fb", "bp"], {}, {"variant": "buck"})],
     5e-3, 1e-5, [assert_final_voltage("S", 12.5, 0.02, 0.1)], note="FB at the source level (below 1.65 V): 0.125 A (ilim 0.25 A / 2) into 100 ohm = 12.5 V")
case("offline_off", [make_dc_source("VD", "d", 0, 100), make_resistor("RL", "s", 0, 100), make_dc_source("VF", "fb", "s", 3.0), make_resistor("CB", "bp", "s", 1e6), ("U1", "offline", ["d", "s", "fb", "bp"], {}, {"variant": "buck"})],
     5e-3, 1e-5, [assert_range("S", -0.05, 0.1)], note="FB 3 V above the source (above vfb): switch off, no output")
# dual-gang potentiometer: one pos drives both gangs; 5 V across each 10 kohm gang at pos 0.25 gives 1.25 V on both wipers (pin order a1 b1 w1 a2 b2 w2)
case("pot_dual_quarter", [make_dc_source("V1", "a", 0, 5), ("P1", "pot_dual", ["a", "0", "w1", "a", "0", "w2"], {"r": 10000, "pos": 0.25}, {"variant": "lin"}), make_resistor("R1", "w1", 0, 1e6), make_resistor("R2", "w2", 0, 1e6)],
     2e-3, 1e-5, [assert_final_voltage("W1", 3.75, 0.01, 0.03), assert_final_voltage("W2", 3.75, 0.01, 0.03)], note="linear taper, pos 0.25 measured from the a end: 5 V * 0.75 = 3.75 V on each gang (1 Mohm loads and the 0.5 percent end resistance: within 1 percent)")
# ceramic resonator 2pin kicked by i0 (2 mA) rings at its motional resonance: the free ring frequency is the part's freq (BVD, Lm from freq), within 2 percent
case("resonator_ring_frequency", [("X1", "resonator", ["a", "0"], {"freq": 1e6, "rm": 20, "i0": 2e-3}, {"variant": "2pin"}), make_resistor("RL", "a", 0, 10000)],
     2e-5, 1e-8, [("ring frequency = 1 MHz within 2 percent", lambda s: (lambda f: (f is not None and abs(f - 1e6) < 2e4, f"f = {f}"))(freq(s, "A", 0.0, t0=2e-7)))], note="free ring of the motional branch at 1 MHz (DEVICES_EXT A15: Lm from freq): measured 0.994 MHz")
# resistor network: iso4 = four independent resistors of r each; two of them in series from 5 V make a divider
case("rnet_iso4_divider", [make_dc_source("V1", "a", 0, 5), ("N1", "rnet", ["a", "m", "m", "0", "0", "0", "0", "0"], {"r": 10000}, {"variant": "iso4"})],
     2e-3, 1e-5, [assert_final_voltage("M", 2.5, 0.005, 0.01)], note="a1 - b1 and a2 - b2 in series, 10 kohm each: 2.5 V at the middle")
case("rnet_bus4_common", [make_dc_source("V1", "a", 0, 5), ("N1", "rnet", ["a", "n1", "n2", "n3", "n4"], {"r": 10000}, {"variant": "bus4"}), make_resistor("R1", "n1", 0, 10000), make_resistor("R2", "n2", 0, 10000)],
     2e-3, 1e-5, [assert_final_voltage("N1", 2.5, 0.005, 0.01), assert_final_voltage("N2", 2.5, 0.005, 0.01)], note="bussed network: common pin at 5 V, each leg 10 kohm to a 10 kohm load: 2.5 V")
# boost IC (async): Vout = vref (1 + R1 / R2) = 0.6 * (1 + 191k / 10k) = 12.06 V
case("boostic_12v", [make_dc_source("V1", "vin", 0, 5), ("L1", "ind", ["vin", "sw"], {"l": 10e-6, "dcr": 0.05}), ("U1", "boostic", ["sw", "0", "fb", "vin", "vin"], {"vref": 0.6, "fsw": 1.2e6, "ss_time": 1e-4}, {"variant": "async"}),
                     ("D1", "diode", ["sw", "out"], {}, {"variant": "schottky"}), ("C1", "cap", ["out", "0"], {"c": 22e-6, "esr": 0.01}), make_resistor("R1", "out", "fb", 191000), make_resistor("R2", "fb", 0, 10000), make_resistor("RL", "out", 0, 100)],
     1.2e-3, 2e-8, [assert_final_voltage("OUT", 0.6 * (1 + 191 / 10), 0.02, 0.15, 0.2)], note="vref * (1 + R1 / R2) = 12.06 V (MT3608 class, 0.6 V reference)")
# current-regulating diode: i = ip tanh(1.3 v / vk) (1 + v / 1000): at about 19 V across it, 10.19 mA through 100 ohm = 1.019 V
case("crd_regulates", [make_dc_source("V1", "a", 0, 20), ("X1", "crd", ["a", "n"], {"ip": 0.01, "vk": 2.5}), make_resistor("R1", "n", 0, 100)],
     2e-3, 1e-5, [assert_final_voltage("N", 1.019, 0.02, 0.01)], note="ip 10 mA, tanh saturated, (1 + 19 / 1000) slope: 10.19 mA * 100 ohm")
# IGBT: Vce(sat) = vce_sat (1.5 V) at ic_vce (1 A) with the gate at 15 V
case("igbt_vce_sat", [make_dc_source("V1", "vcc", 0, 12), make_dc_source("VG", "g", 0, 15), make_resistor("RC", "vcc", "c", 1.0), ("Q1", "igbt", ["c", "g", "0"], {"vce_sat": 2.0, "ic_vce": 10.0})],
     2e-3, 1e-5, [assert_final_voltage("C", 2.0, 0.03, 0.05)], note="datasheet point Vce(sat) = 2.0 V at 10 A with the gate at 15 V: 12 V through 1 ohm leaves 10 A at 2.0 V (DEVICES.md igbt ic_vce row)")

# ---- round 3a (EX1): one functional case for each type of the sensor, protection, charger and power-management chunk that had none yet ----
def assert_mean_differential_voltage(a, b, e, rel=0.01, ab=5e-3, frac=0.1):
    """Mean of V(a) - V(b) over the last `frac` of the run."""
    return (f"V({a}) - V({b}) = {e:g}", lambda s: (lambda d: (is_close(d, e, rel, ab), f"got {d:.5g} want {e:g}"))(final_value(s, a, frac) - final_value(s, b, frac)))

def vsin_ph(i, a, b, amp, freq, phase):
    return (i, "vsin", [a, b], {"amp": amp, "freq": freq, "phase": phase})

# TMP36 style analog temperature sensor: out = offset + sens x = 0.5 + 0.01 * 35 = 0.85 V (datasheet 500 mV at 0 C, 10 mV/C)
case("r3a_asensor_tmp36", [make_dc_source("V1", "vcc", 0, 5), ("U1", "asensor", ["vcc", "0", "out"], {"x": 35, "sens": 0.01, "offset": 0.5}, {"variant": "temp"}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 0.85, 0.005, 0.003)], note="TMP36 transfer function 0.5 V + 10 mV/C at 35 C = 0.85 V (1 Mohm load)")
# load cell: differential output = excitation * sens * x = 5 V * 2 mV/V * 0.75 = 7.5 mV, mid-point at half the excitation
case("r3a_bridge_loadcell", [make_dc_source("V1", "ep", 0, 5), ("U1", "bridge_sensor", ["ep", "0", "op", "on"], {"r_bridge": 350, "sens": 2, "x": 0.75}, {"variant": "loadcell"}), make_resistor("R1", "op", 0, 1e7), make_resistor("R2", "on", 0, 1e7)],
     5e-3, 1e-5, [assert_mean_differential_voltage("OP", "ON", 7.5e-3, 0.01, 1e-4), assert_final_voltage("OP", 2.5 + 3.75e-3, 0.002, 2e-3)], note="rated output 2 mV/V x 5 V x 0.75 of full scale = 7.5 mV, mid-point 2.5 V (DEVICES_EXT bridge_sensor row)")
# electret microphone: 94 dB SPL at -42 dBV/Pa gives 10^(-42/20) * sqrt(2) = 11.2 mV peak into the 2.2 kohm bias resistor
case("r3a_mic_electret", [make_dc_source("V1", "vcc", 0, 5), make_resistor("RB", "vcc", "out", 2200), ("U1", "mic", ["out", "0"], {"sens": -42, "spl": 94, "tone_f": 1000}, {"variant": "electret"})],
     5e-3, 2e-6, [assert_amplitude("OUT", 10 ** (-42 / 20) * math.sqrt(2), 0.04, 3e-4, 1e-3)], note="-42 dBV/Pa at 94 dB SPL: 7.94 mV rms = 11.2 mV peak (DEVICES_EXT mic row: into the datasheet's 2.2 kohm the output is the rated sensitivity)")
# HC-SR04: a 20 us trigger starts a burst, ECHO is high for 2 d / 343 m/s = 2.915 ms for 0.5 m, starting 0.25 ms after the trigger
case("r3a_ultrasonic_echo", [make_dc_source("V1", "vcc", 0, 5), ("VT", "vpulse", ["trig", "0"], {"v1": 0, "v2": 5, "delay": 1e-3, "width": 20e-6, "period": 1, "rise": 1e-7, "fall": 1e-7}),
                             ("U1", "ultrasonic", ["vcc", "trig", "echo", "0"], {"dist": 0.5}), make_resistor("RL", "echo", 0, 1e6)],
     7e-3, 5e-6, [assert_voltage_at_time("ECHO", 3e-3, 5, 0.03, 0.1), assert_voltage_at_time("ECHO", 5e-3, 0, 0.01, 0.05), assert_voltage_at_time("ECHO", 1.1e-3, 0, 0.01, 0.05)], note="echo window 1.25 ms to 4.165 ms for 0.5 m: high at 3 ms, low at 1.1 ms and 5 ms (DEVICES_EXT ultrasonic row)")
# TVS (esd 1ch): clamping voltage vc = 2.4 vrwm = 12 V at ipp 5 A
case("r3a_esd_clamp", [("I1", "idc", ["io", "0"], {"i": 5}), ("U1", "esd", ["io", "0"], {"vrwm": 5, "ipp": 5}, {"variant": "1ch"})],
     1e-3, 1e-6, [assert_final_voltage("IO", 12, 0.05, 0.3)], note="5 A at ipp: the clamp voltage vc = 2.4 x 5 V = 12 V (DEVICES_EXT esd row)")
# gas discharge tube: a 200 V step through 1 kohm fires it (impulse spark-over about 150 V), the glow current 0.137 A is below i_glow 0.5 A, so it sits at v_glow = 0.7 x 90 = 63 V
case("r3a_gdt_glow", [("VS", "vpulse", ["s", "0"], {"v1": 0, "v2": 200, "delay": 1e-6, "width": 1, "period": 2, "rise": 1e-6, "fall": 1e-6}), make_resistor("R1", "s", "a", 1000), ("G1", "gdt", ["a", "0"], {"v_spark": 90})],
     3e-5, 2e-8, [assert_final_voltage("A", 63, 0.05, 1.0, 0.2)], note="fires and glows at v_glow = 0.7 x v_spark = 63 V while the current (200 - 63) / 1k = 0.137 A is under i_glow (DEVICES_EXT gdt row)")
# polymer fuse: below the hold current its resistance is between r_min 0.15 and rmax 0.27 ohm, 0.3 A gives 45 to 81 mV
case("r3a_pptc_hold", [("I1", "idc", ["a", "0"], {"i": 0.3}), ("F1", "pptc", ["a", "0"], {"ihold": 0.5, "itrip": 1.0})],
     0.05, 1e-3, [assert_range("A", 0.04, 0.085, 5e-3)], note="0.3 A is under ihold 0.5 A: V = I x R with R between r_min 0.15 and rmax 0.27 ohm (DEVICES_EXT A9)")
# TP4056: Ichg = 1200 V / R_PROG = 1.0 A at 1.2 kohm, measured across 0.1 ohm to a 3.6 V source standing for the cell (constant-current phase)
case("r3a_charger_tp4056_cc", [make_dc_source("V1", "vcc", 0, 5), ("U1", "charger", ["0", "prog", "0", "vcc", "bat", "stdby", "chrg", "vcc"], {"k_prog": 1200}, {"variant": "tp4056"}), make_resistor("RP", "prog", 0, 1200),
                               make_resistor("RS", "bat", "cell", 0.1), make_dc_source("VB", "cell", 0, 3.6), make_resistor("R1", "vcc", "stdby", 1e5), make_resistor("R2", "vcc", "chrg", 1e5)],
     0.02, 2e-5, [assert_mean_differential_voltage("BAT", "CELL", 0.1, 0.03, 3e-3)], note="Ichg = k_prog / R_PROG = 1200 / 1200 = 1.0 A: 0.1 V across the 0.1 ohm (TP4056 datasheet formula)")
# common-mode choke, 1 mH per winding, k = 0.995: common-mode impedance 2 pi f l (1 + k) = 1253 ohm at 100 kHz, differential 2 pi f l (1 - k) = 3.1 ohm
case("r3a_cmc_common_mode", [vsin("V1", "a", 0, 1, 1e5), ("L1", "cmc", ["a", "b1", "a", "b2"], {"l": 1e-3, "k": 0.995, "dcr": 0}), make_resistor("R1", "b1", 0, 100), make_resistor("R2", "b2", 0, 100)],
     3e-4, 1e-7, [assert_amplitude("B1", 100 / math.sqrt(100 ** 2 + (2 * math.pi * 1e5 * 1e-3 * 1.995) ** 2), 0.04, 2e-3, 2.2e-4)], note="both windings carry the same current: Z = 2 pi f l (1 + k): 100 / |100 + j 1253| = 0.0796 of 1 V (measured after 11 time constants of L / R = 20 us)")
case("r3a_cmc_differential", [vsin("V1", "a", 0, 1, 1e5), vsin_ph("V2", "c", 0, 1, 1e5, 180), ("L1", "cmc", ["a", "b1", "c", "b2"], {"l": 1e-3, "k": 0.995, "dcr": 0}), make_resistor("R1", "b1", 0, 100), make_resistor("R2", "b2", 0, 100)],
     6e-5, 5e-8, [assert_amplitude("B1", 100 / math.sqrt(100 ** 2 + (2 * math.pi * 1e5 * 1e-3 * 0.005) ** 2), 0.02, 2e-3, 2e-5)], note="opposite currents: only the leakage inductance l (1 - k) = 5 uH acts, 3.1 ohm: 100 / |100 + j 3.1| = 0.9995 of 1 V")
# soft-start block: the output ramps to vset
case("r3a_softstart_ramp", [make_dc_source("VE", "en", 0, 5), ("U1", "softstart", ["en", "out", "0"], {"vset": 4, "tss": 1e-3, "vhi": 5}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 4, 0.01, 0.02), assert_voltage_at_time("OUT", 0.2e-3, 0.3, 1.0, 0.3)], note="after tss 1 ms the output is at vset = 4 V (DEVICES.md softstart row); the early ramp is below 0.6 V at 0.2 ms")
# UVLO block: on above von (4.5 V by default), off below voff (von - 0.5 V); logic level vhi
case("r3a_uvlo_on", [make_dc_source("V1", "in", 0, 5.2), ("U1", "uvlo", ["in", "out", "0"], {"von": 4.5, "voff": 4.0, "vhi": 5}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_final_voltage("OUT", 5, 0.02, 0.05)], note="5.2 V is above von 4.5 V: output at vhi = 5 V")
case("r3a_uvlo_off", [make_dc_source("V1", "in", 0, 3.5), ("U1", "uvlo", ["in", "out", "0"], {"von": 4.5, "voff": 4.0, "vhi": 5}), make_resistor("RL", "out", 0, 1e6)],
     5e-3, 1e-5, [assert_range("OUT", -0.05, 0.05)], note="3.5 V is below voff 4.0 V: output low")
# isolated DC-DC module (B0505S class): 5 V output behind rout 0.05 ohm, measured between its own outputs, the secondary referenced to ground through 1 Mohm
case("r3a_psu_module_dcdc_iso", [make_dc_source("V1", "vin", 0, 5), ("U1", "psu_module", ["vin", "0", "op", "on"], {"vout": 5, "pout": 1, "rout": 0.05}, {"variant": "dcdc_iso"}), make_resistor("RL", "op", "on", 100), make_resistor("RG", "on", 0, 1e6)],
     5e-3, 1e-5, [assert_mean_differential_voltage("OP", "ON", 5 - 0.05 * 0.05, 0.01, 0.03)], note="vout 5 V behind rout 0.05 ohm into 100 ohm (50 mA): 4.9975 V")


# ---- round 3b (EX1): one functional case for each of the types that had fewer than three examples and no case yet ----
def assert_final_differential_voltage(a, b, e, rel=0.03, ab=5e-3, frac=0.1):
    """Mean of V(a) - V(b) over the last `frac` of the run."""
    return (f"V({a}) - V({b}) final = {e:g}", lambda s: (is_close(final_value(s, a, frac) - final_value(s, b, frac), e, rel, ab), f"got {final_value(s, a, frac) - final_value(s, b, frac):.5g} want {e:g}"))
# single-ended audio amplifier module: out = VDD / 2 + gain * vin (DEVICES_EXT audioamp row), here 2.5 V + 4 * 0.1 V
case("audioamp_se_gain4", [make_dc_source("V1", "vdd", 0, 5), make_dc_source("VI", "in", 0, 0.1), ("U1", "audioamp", ["in", "out", "vdd", "0", "vdd"], {"gain": 4}, {"variant": "se"}), make_resistor("RL", "out", 0, 10000)],
     2e-3, 1e-5, [assert_final_voltage("OUT", 2.9, 0.01, 0.02)], note="out = VDD / 2 + gain x vin = 2.5 V + 4 x 0.1 V = 2.9 V (DEVICES_EXT audioamp row)")
# bridge-tied amplifier: the outputs swing in opposite directions, the voltage across the load is gain x vin = 12 x 0.1 V
case("audioamp_btl_gain12", [make_dc_source("V1", "vdd", 0, 5), make_dc_source("VI", "inp", 0, 0.1), ("U1", "audioamp", ["inp", "0", "op", "on", "vdd", "0", "vdd"], {"gain": 12}, {"variant": "btl"}), make_resistor("RL", "op", "on", 100.0), make_resistor("RP", "op", 0, 1e6), make_resistor("RN", "on", 0, 1e6)],
     2e-3, 1e-5, [assert_final_differential_voltage("OP", "ON", 1.2, 0.03, 0.02)], note="load voltage = gain x vin = 12 x 0.1 V = 1.2 V (DEVICES_EXT audioamp row, BTL)")
# async buck IC: Vout = vref (1 + R1 / R2) = 0.8 (1 + 52.3 / 10) = 4.984 V
case("buckic_async_5v", [make_dc_source("V1", "vin", 0, 12), ("U1", "buckic", ["vin", "sw", "0", "fb", "vin", "bst"], {"vref": 0.8, "fsw": 500000, "ss_time": 1e-4}, {"variant": "async"}), ("CB", "cap", ["bst", "sw"], {"c": 1e-7}),
                         ("D1", "diode", ["0", "sw"], {}, {"variant": "schottky"}), ("L1", "ind", ["sw", "out"], {"l": 1e-5, "dcr": 0.02}), ("C1", "cap", ["out", "0"], {"c": 47e-6, "esr": 0.01}),
                         make_resistor("R1", "out", "fb", 52300), make_resistor("R2", "fb", 0, 10000), make_resistor("RL", "out", 0, 10.0)],
     1.5e-3, 5e-8, [assert_final_voltage("OUT", 0.8 * (1 + 52.3 / 10), 0.03, 0.05, 0.2)], note="regulates V(FB) = vref, so Vout = 0.8 x (1 + 52.3 k / 10 k) = 4.98 V (DEVICES_EXT buckic row)")
# feed-through filter: c from the midpoint to ground: 10 MHz through 50 ohm leaves |Zc| / 50 = 0.159 / 50 of the source amplitude
case("cap3_shunt_10mhz", [vsin("V1", "src", 0, 1.0, 10e6), make_resistor("RS", "src", "in", 5.0), ("C3", "cap3", ["in", "out", "0"], {"c": 100e-9, "l_thru": 2e-9, "rdc": 0.01}), make_resistor("RL", "out", 0, 1e6)],
     6e-6, 2e-9, [assert_amplitude("OUT", 31.79e-3, 0.03, 5e-4, t0=3e-6)], note="Zc = 1 / (2 pi 10 MHz 100 nF) = 0.159 ohm against 5 ohm: 31.8 mV (series half-inductance 1 nH adds 0.06 ohm, negligible; RS x C = 0.5 us settles in the first 3 us)")
# ULN2003 Darlington channel: Vce(sat) = vce_sat (0.9 V) at 200 mA: 12 V through 55 ohm leaves 0.2018 A
case("darr_uln2003_vce_sat", [make_dc_source("V1", "vcc", 0, 12), make_dc_source("VI", "in1", 0, 3.3), make_resistor("RL", "vcc", "o1", 55.0),
                              ("U1", "darr", ["in1", "0", "0", "0", "0", "0", "0", "0", "vcc", "0", "0", "0", "0", "0", "0", "o1"], {"vce_sat": 0.9}, {"variant": "uln2003"})],
     2e-3, 1e-5, [assert_final_voltage("O1", 0.9, 0.05, 0.03)], note="datasheet point VCE(sat) = 0.9 V at 200 mA with 3.3 V on the 2.7 kohm input (DEVICES_EXT darr row)")
# dual diode common cathode: 5 V on anode 1 into 10 kohm: Shockley I = Is (exp(V / nVt) - 1), Is 1e-14, n 1, Vt 25.85 mV at 27 C
def _vd(rl=10000.0, vs=5.0, i_s=1e-14, vt=0.025852):
    import math
    v = 0.6
    for _ in range(100):
        i = (vs - v) / rl; v = vt * math.log(i / i_s + 1)
    return vs - v
case("diode2_cc_forward", [make_dc_source("V1", "a", 0, 5), ("D1", "diode2", ["a", "0", "k"], {"is": 1e-14, "n": 1.0, "rs": 0.0}, {"variant": "cc"}), make_resistor("RL", "k", 0, 10000)],
     2e-3, 1e-5, [assert_final_voltage("K", _vd(), 0.01, 0.01)], note="one anode forward biased, the other at 0 V reversed: Vk = 5 V - Vt ln(I / Is) at I about 0.43 mA, solved by iteration")
# frequency divider by 4: 1 kHz in, 250 Hz out
case("divider_by_4", [("V1", "vsquare", ["a", "0"], {"vlo": 0, "vhi": 5, "freq": 1000, "duty": 0.5}), ("U1", "divider", ["a", "o", "0"], {"n": 4, "vhi": 5})],
     30e-3, 2e-6, [assert_frequency("O", 2.5, 250, 0.01, 4e-3)], note="n = 4: one output period every 4 input periods, 1 kHz / 4 = 250 Hz")
# ferrite bead at DC: only dcr (0.15 ohm) in series: 5 V into 10 ohm = 4.926 V
case("ferrite_dc_drop", [make_dc_source("V1", "a", 0, 5), ("FB1", "ferrite", ["a", "o"], {"z100": 600, "dcr": 0.15}), make_resistor("RL", "o", 0, 10.0)],
     2e-3, 1e-5, [assert_final_voltage("O", 5 * 10 / 10.15, 0.002, 0.005)], note="inductance is a short at DC: 5 V x 10 / (10 + 0.15) = 4.926 V")
# P-channel JFET with gate tied to source: Idss = beta vto^2 = 1 mA/V^2 x 4 V^2 = 4 mA
case("pjf_idss", [make_dc_source("V1", "s", 0, 12), ("J1", "pjf", ["d", "s", "s"], {"vto": 2, "beta": 1e-3}), make_resistor("RL", "d", 0, 1000.0)],
     2e-3, 1e-5, [assert_final_voltage("D", 4.0, 0.01, 0.02)], note="Idss = beta x vto^2 = 4 mA, 4 V across 1 kohm (DEVICES.md njf / pjf row)")
# coupled pair, ideal variant, vf 0.5, 0.3 m: delay 2 ns; a 1 V step through 50 ohm reaches the far end 2 ns after it leaves the source
case("tline_diff_delay", [("V1", "vpulse", ["s", "0"], {"v1": 0, "v2": 1, "delay": 1e-9, "rise": 1e-10, "fall": 1e-10, "width": 1e-6, "period": 2e-6}), make_resistor("RS", "s", "a1", 50), make_resistor("RA", "a2", 0, 50.0), make_resistor("RB1", "b1", 0, 50.0), make_resistor("RB2", "b2", 0, 50.0),
                          ("T1", "tline_diff", ["a1", "a2", "b1", "b2", "0", "0"], {"len": 0.3, "z0o": 50, "z0e": 70, "vf": 0.5}, {"variant": "ideal"})],
     8e-9, 1e-11, [assert_voltage_at_time("B1", 2.9e-9, 0.0, 0.0, 5e-3), (" B1 rises after 3.0 ns (delay 2 ns after the 1 ns edge)", lambda s: (lambda t: (t is not None and abs(t - 3.05e-9) < 0.2e-9, f"first 10 pct crossing at {t}"))((lambda c: c[0] if c else None)(crossings(s, "B1", 0.1 * max(s["B1"]))))) ],
     note="ideal pair, length 0.3 m at 0.5 c: delay 0.3 / (0.5 x 3e8) = 2.0 ns after the 1 ns edge start")
# triac conducts in both polarities once its gate has current: 20 V peak into 100 ohm with Vtm 1.5 V
case("triac_both_polarities", [vsin("V1", "line", 0, 20.0, 100.0), make_resistor("RL", "line", "mt2", 100.0), ("T1", "triac", ["0", "mt2", "g"], {"igt": 2e-3, "ih": 5e-3, "vtm": 1.5, "quadrants": "1234"}), make_dc_source("VG", "gs", 0, 5.0), make_resistor("RG", "gs", "g", 1000.0)],
     0.05, 2e-5, [assert_min_max("LINE", -20.0, 20.0, 0.04, 0.02), (" current flows in both half-cycles (V across the triac stays within +-3 V)", lambda s: (lambda w: (max(w) < 3.0 and min(w) > -3.0, f"mt2 {min(w):.3g} .. {max(w):.3g}"))(window(s, "MT2", 0.02, 0.05)))],
     note="quadrants 1234, gate current 4.4 mA above igt 2 mA: both polarities conduct, the triac drops about 1.5 V (DEVICES_EXT triac row)")
# oscillator module: 1 MHz output after its start-up time
case("xo_1mhz", [make_dc_source("V1", "vdd", 0, 3.3), ("X1", "xo", ["vdd", "0", "out", "vdd"], {"freq": 1e6, "startup": 1e-6}, {"variant": "xo"}), make_resistor("RL", "out", 0, 10000.0)],
     20e-6, 2e-8, [assert_frequency("OUT", 1.65, 1e6, 0.002, 3e-6), assert_range("OUT", -0.05, 3.4, 3e-6)], note="freq = 1 MHz after the 1 us start-up (DEVICES_EXT A16)")
