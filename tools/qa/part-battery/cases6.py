# Direct functional cases for the part types of the 0.9.0 examples run (agent EX2), ENG-01. Each case names its outside
# reference in `note`: a truth table, the documented law of the part, or a datasheet figure.
from core import *
from cases1 import *
import math
H, L_ = 5.0, 0.0  # logic levels of the behavioural gates (vdd = 5 by default)
def pwl(levels, step=1e-3, edge=1e-6):
    """PWL points that hold levels[k] (volts) during [k*step, (k+1)*step), with short edges."""
    pts = [[0, levels[0]]]
    for k in range(1, len(levels)):
        pts += [[k * step, levels[k - 1]], [k * step + edge, levels[k]]]
    pts.append([len(levels) * step, levels[-1]])
    return pts
def sample(net, k, want, step=1e-3, tol=0.2):
    """Check V(net) near the end of interval k equals `want` volts (within tol)."""
    t = (k + 0.8) * step
    return assert_voltage_at_time(net, t, want, 0.0, tol)
# truth tables of the five two-input gates, in1 / in2 stepped through 00 01 10 11
A = [0, 0, 5, 5]; B = [0, 5, 0, 5]
for kind, tt in (("and", [0, 0, 0, 1]), ("or", [0, 1, 1, 1]), ("nand", [1, 1, 1, 0]), ("nor", [1, 0, 0, 0]), ("xor", [0, 1, 1, 0])):
    case(f"gate_{kind}", [("VA", "vpwl", ["a", "0"], {"points": pwl(A)}), ("VB", "vpwl", ["b", "0"], {"points": pwl(B)}),
         ("U1", kind, ["a", "b", "y"], {}), make_resistor("RL", "y", 0, 100000)],
         4e-3, 1e-5, [sample("Y", k, 5.0 * tt[k]) for k in range(4)],
         note=f"truth table of {kind.upper()}: inputs 00 01 10 11 give {tt}")
# NOR as an inverter (inputs tied) and an AND from inverted inputs (De Morgan): the circuit of nor-only-logic-not-or-and
case("gate_nor_universal", [("VA", "vpwl", ["a", "0"], {"points": pwl(A)}), ("VB", "vpwl", ["b", "0"], {"points": pwl(B)}),
     ("N1", "nor", ["a", "a", "na"], {}), ("N2", "nor", ["b", "b", "nb"], {}), ("N3", "nor", ["na", "nb", "y"], {}), make_resistor("RL", "y", 0, 100000)],
     4e-3, 1e-5, [sample("Y", k, 5.0 * [0, 0, 0, 1][k]) for k in range(4)], note="NOR(NOT A, NOT B) = A AND B (De Morgan)")
# ---- mechanical and PCB parts
# wire: R = rho L / A, copper 1.68e-8 ohm m at 20 C (1 m of 0.5 mm2 = 33.6 mohm); 1 A flows, so V = R
case("wireseg_1m", [("I1", "idc", ["a", "0"], {"i": 1.0}), ("W1", "wireseg", ["a", "0"], {"len": 1, "mm2": 0.5})],
     1e-3, 1e-5, [assert_final_voltage("A", 0.0336, 0.04, 5e-4)], note="rho Cu 1.68e-8 * 1 m / 0.5e-6 m2 = 33.6 mohm, 1 A")
case("wireseg_10m_1mm2", [("I1", "idc", ["a", "0"], {"i": 1.0}), ("W1", "wireseg", ["a", "0"], {"len": 10, "mm2": 1.0})],
     1e-3, 1e-5, [assert_final_voltage("A", 0.168, 0.04, 2e-3)], note="1.68e-8 * 10 / 1e-6 = 168 mohm, 1 A")
# solder jumper: closed bridges with its small resistance, open is a gap (1e12)
case("jumper_closed", [make_dc_source("V1", "a", 0, 5), ("JP1", "jumper", ["a", "b"], {"state": 1}, {"variant": "closed"}), make_resistor("RL", "b", 0, 1000)],
     1e-3, 1e-5, [assert_final_voltage("B", 5 * 1000 / 1000.001, 1e-4, 1e-3)], note="closed jumper: 1 mohm in series with 1k")
case("jumper_open", [make_dc_source("V1", "a", 0, 5), ("JP1", "jumper", ["a", "b"], {"state": 0}, {"variant": "open"}), make_resistor("RL", "b", 0, 1000)],
     1e-3, 1e-5, [assert_final_voltage("B", 0, 0, 5e-3)], note="open jumper passes nothing")
for st, rb in ((0, 1000), (1, 3000)):
    case(f"jumper_3way_{st}", [make_dc_source("V1", "c", 0, 6), ("JP1", "jumper", ["a", "b", "c"], {"state": st}, {"variant": "3way"}), make_resistor("RA", "a", 0, 1000), make_resistor("RB", "b", 0, 3000), make_resistor("RT", "c", "m", 1000), make_resistor("RM", "m", 0, 1000)],
         1e-3, 1e-5, [assert_final_voltage("A", 6 * 1000 / 1000.001 * (1 if st == 0 else 0), 1e-3, 5e-3), assert_final_voltage("B", 6 * (1 if st == 1 else 0), 1e-3, 5e-3)],
         note="state 0 joins the centre pad c to a (6 V on A, B floats to 0 through RB), state 1 joins c to b")
# net tie: the pins are one net
case("net_tie_2", [make_dc_source("V1", "a", 0, 5), ("NT1", "net_tie", ["a", "b"], {}, {"variant": "2"}), make_resistor("RL", "b", 0, 1000)],
     1e-3, 1e-5, [assert_final_voltage("B", 5, 1e-6, 1e-4)], note="a net tie merges its pins: 5 V on the far side too, no drop (both pins are one net, so one trace)")
# test point, mounting hole and fiducial change nothing: a 10k / 10k divider keeps its 2.5 V
case("tp_divider", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 10000), make_resistor("R2", "b", 0, 10000), ("TP1", "tp", ["b"], {}, {"variant": "pad"})],
     1e-3, 1e-5, [assert_final_voltage("B", 2.5, 1e-4, 1e-3)], note="a test point is only a pad: divider 5 V * 10k / 20k")
case("mhole_pad_ground", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 1000), make_resistor("R2", "b", 0, 1000), ("MH1", "mhole", ["0"], {}, {"variant": "pad"})],
     1e-3, 1e-5, [assert_final_voltage("B", 2.5, 1e-4, 1e-3)], note="a plated mounting hole tied to ground does not load the circuit")
case("fiducial_ground", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 1000), make_resistor("R2", "b", 0, 1000), ("FID1", "fiducial", ["0"], {}, {"variant": "global"})],
     1e-3, 1e-5, [assert_final_voltage("B", 2.5, 1e-4, 1e-3)], note="a fiducial is not an electrical part")
# solenoid: at steady state the coil is its resistance (24 ohm, 12 V rated): I = 12 / (24 + 0.1) through a 0.1 ohm shunt
case("solenoid_dc", [make_dc_source("V1", "a", 0, 12), ("L1", "solenoid", ["a", "s"], {"v_rated": 12, "r": 24}), make_resistor("RS", "s", 0, 0.1)],
     0.5, 1e-4, [assert_final_voltage("S", 0.1 * 12 / 24.1, 0.03, 5e-4)], note="steady coil current V / r, 12 V across 24.1 ohm, 0.1 ohm shunt reads 49.8 mV")
# ---- 556 dual timer, one-shot half: pulse width = 1.1 R C (datasheet) = 11 ms for 10k and 1 uF, 9 V supply
n556 = ["tc", "tc", "k1", "vcc", "out1", "trig", "0", "t2", "out2", "vcc", "k2", "t2", "d2", "vcc"]
case("timer556_oneshot", [make_dc_source("VCC", "vcc", 0, 9), ("VT", "vpwl", ["trig", "0"], {"points": [[0, 9], [1e-3, 9], [1.001e-3, 0], [2e-3, 0], [2.001e-3, 9], [0.04, 9]]}),
     make_resistor("RT", "vcc", "tc", 10000), ("CT", "cap", ["tc", "0"], {"c": 1e-6}), ("U1", "timer556", n556, {}), make_resistor("RL", "out1", 0, 100000)],
     0.04, 1e-5, [assert_voltage_at_time("OUT1", 5e-3, 7.3, 0.0, 0.5), assert_voltage_at_time("OUT1", 15e-3, 0, 0, 0.5), assert_voltage_at_time("OUT1", 0.5e-3, 0, 0, 0.5)],
     note="one-shot: output high for 1.1 R C = 11 ms after the trigger at 1 ms, so high at 5 ms, low at 15 ms; the bipolar 555 high level is Vcc - 1.7 V (NE555 datasheet), 7.3 V from 9 V")
# ---- IR receiver: active-low output while the NEC frame replays (leader burst 10 to 19.3 ms), VS 5 V
case("irrx_nec_leader", [make_dc_source("VS", "vs", 0, 5), ("U1", "irrx", ["out", "0", "vs"], {"code": 16717031})],
     0.03, 1e-5, [assert_voltage_at_time("OUT", 5e-3, 5, 0.03, 0.2), assert_voltage_at_time("OUT", 15e-3, 0, 0, 0.5), assert_voltage_at_time("OUT", 21e-3, 5, 0.03, 0.2)],
     note="NEC frame at 10 ms: a 9 ms leader burst holds the open-collector output low (10.3 to 19.3 ms), a 4.5 ms gap lets it float high")
# ---- TTP223 touch IC: touched with AHLB and TOG low (direct mode, active high): Q = VDD; not touched: Q = 0; AHLB high inverts
for t, a, want, why in ((1, 0, 3.3, "touched, active high: Q = VDD"), (0, 0, 0, "not touched: Q low"), (1, 1, 0, "touched, AHLB high (active low): Q low"), (0, 1, 3.3, "not touched, active low: Q = VDD")):
    case(f"touch_t{t}_a{a}", [make_dc_source("VDD", "vdd", 0, 3.3), make_dc_source("VA", "ahlb", 0, 3.3 * a), ("U1", "touch", ["q", "0", "pad", "ahlb", "vdd", "0"], {"touch": t}), make_resistor("RL", "q", 0, 1e6)],
         0.1, 1e-4, [assert_final_voltage("Q", want, 0.03, 0.05)], note=why)
# ---- digital potentiometers (X9C103 style, 100 steps; MCP4131 style, 128 steps): wiper = code / steps of the 5 V track, 100 Meg load
case("digipot_updown_code", [make_dc_source("VCC", "vcc", 0, 5), ("VI", "vpwl", ["inc", "0"], {"points": [[0, 5], [1e-3, 5], [1.001e-3, 0], [1.5e-3, 0], [1.501e-3, 5], [3e-3, 5], [3.001e-3, 0], [3.5e-3, 0], [3.501e-3, 5], [8e-3, 5]]}),
     ("U1", "digipot", ["inc", "vcc", "vcc", "0", "w", "0", "0", "vcc"], {"r": 10000, "code": 50}, {"variant": "updown"}), make_resistor("RL", "w", 0, 1e8)],
     8e-3, 1e-5, [assert_voltage_at_time("W", 0.5e-3, 2.5, 0.02, 0.05), assert_voltage_at_time("W", 7e-3, 5 * 52 / 100, 0.02, 0.05)],
     note="X9C103 class: 100 steps, wiper = code / 100 of 5 V; two falling edges on INC with U/D high move code 50 to 52 (2.6 V)")
# ---- level translator 1t45: A side 3.3 V logic to a B side on 5 V (DIR high = A to B)
for a, want in ((3.3, 5.0), (0.0, 0.0)):
    case(f"lvlshift_1t45_a{int(a)}", [make_dc_source("VA", "vcca", 0, 3.3), make_dc_source("VB", "vccb", 0, 5), make_dc_source("VIN", "a", 0, a), make_dc_source("VD", "dir", 0, 3.3), ("U1", "lvlshift", ["vcca", "0", "a", "b", "dir", "vccb"], {}, {"variant": "1t45"}), make_resistor("RL", "b", 0, 100000)],
         1e-3, 1e-5, [assert_final_voltage("B", want, 0.03, 0.2)], note=f"A input {a} V on the 3.3 V side comes out as {want} V on the 5 V side")
# ---- brushless motor with Hall sensors on a three-phase sine drive: the rotor locks to the 50 Hz field, so each Hall output
# (open drain, 10k pull-up to 5 V) is a 50 Hz square wave after the start
case("bldc_hall_lock", [("VU", "vsin", ["pu", "0"], {"amp": 8, "freq": 50, "phase": 0}), ("VV", "vsin", ["pv", "0"], {"amp": 8, "freq": 50, "phase": -120}),
     ("VW", "vsin", ["pw", "0"], {"amp": 8, "freq": 50, "phase": -240}), make_dc_source("V5", "vcc", 0, 5),
     ("M1", "bldc", ["pu", "pv", "pw", "ha", "hb", "hc", "vcc", "0"], {"kv": 200, "r_phase": 2, "l_phase": 1e-3, "poles": 8, "j": 2e-6}, {"variant": "hall"}),
     make_resistor("RA", "vcc", "ha", 10000), make_resistor("RB", "vcc", "hb", 10000), make_resistor("RC", "vcc", "hc", 10000)],
     0.4, 1e-4, [assert_frequency("HA", 2.5, 50, 0.02, 0.15), assert_frequency("HB", 2.5, 50, 0.02, 0.15)],
     note="four pole pairs, 50 Hz field: electrical frequency of the Hall signals is 50 Hz")
# ---- round 3 (EX2): the logic half types that had no case. Each note names its reference.
def wspts(frames, vhi, end, t0=2e-6):
    """WS2812 data waveform, 1.25 us per bit, 0 = 0.4 us high, 1 = 0.8 us high, GRB order, 60 us low after a frame."""
    pts, t, tr = [[0, 0]], t0, 5e-9
    def edge(tt, v): pts.extend([[round(tt, 9), pts[-1][1]], [round(tt + tr, 9), v]])
    for fr in frames:
        for g, r, b in fr:
            for v in (g, r, b):
                for k in range(7, -1, -1):
                    hi = 0.8e-6 if (v >> k) & 1 else 0.4e-6; edge(t, vhi); edge(t + hi, 0); t += 1.25e-6
        t += 60e-6
    pts.append([end, 0]); return pts
# adc, SAR, 8 bits, vref 5 V: code = floor(vin / vref * 256), converted on the rising clock edge
for vin, bit, code in ((2.5, 7, 128), (1.25, 6, 64)):
    case(f"adc_sar_code_{code}", [make_dc_source("VA", "ain", 0, vin), ("VC", "vpulse", ["clk", "0"], {"v1": 0, "v2": 5, "delay": 1e-3, "width": 1e-3, "period": 1, "rise": 1e-8, "fall": 1e-8}),
         ("U1", "adc", ["ain", "clk"] + [f"d{k}" for k in range(8)] + ["0"], {"bits": 8, "fs": 0, "vref": 5, "vhi": 5, "arch": "sar"})] + [make_resistor(f"RD{k}", f"d{k}", 0, 1e6) for k in range(8)],
         3e-3, 1e-5, [assert_voltage_at_time(f"D{bit}", 2.5e-3, 5.0, 0.0, 0.1)] + [assert_voltage_at_time(f"D{k}", 2.5e-3, 0.0, 0.0, 0.1) for k in range(8) if k != bit],
         note=f"ideal 8 bit SAR: {vin} V of 5 V is code {code}, only bit {bit} is set")
# amux 1x8 (4051): Y_k = 0.5 k V, S2 S1 S0 = 011 selects Y3 = 1.5 V; Z loaded with 1 Meg sees 1.5 V * 1M / (1M + 100)
muxparts = [make_dc_source(f"VY{k}", f"y{k}", 0, 0.5 * k) for k in range(8)]
for en, want, why in ((0, 1.5 * 1e6 / (1e6 + 100), "EN low, S=011: Z = Y3 through Ron 100 ohm"), (5, 14 * 1e6 / 1e9, "EN high opens every channel: only the 1 Gohm leakage of the eight channels (sum of Y = 14 V) reaches the 1 Meg load, 14 mV")):
    case(f"amux_1x8_{'sel3' if en == 0 else 'off'}", muxparts + [make_dc_source("VS0", "s0", 0, 5), make_dc_source("VS1", "s1", 0, 5), make_dc_source("VS2", "s2", 0, 0), make_dc_source("VEN", "en", 0, en), make_dc_source("VD", "vdd", 0, 5), make_resistor("RZ", "z", 0, 1e6),
         ("U1", "amux", [f"y{k}" for k in range(8)] + ["z", "s0", "s1", "s2", "en", "vdd", "0", "0"], {"ron": 100, "family": "hc"}, {"variant": "1x8"})],
         1e-3, 1e-5, [assert_final_voltage("Z", want, 1e-3, 5e-4)], note=why)
# dead time: input rises at 100 us, falls at 600 us, td = 20 us: both outputs low during each gap
case("deadtime_gap", [("VI", "vpulse", ["in", "0"], {"v1": 0, "v2": 5, "delay": 1e-4, "width": 5e-4, "period": 1, "rise": 1e-8, "fall": 1e-8}),
     ("U1", "deadtime", ["in", "a", "b", "0"], {"td": 2e-5, "vhi": 5}), make_resistor("RA", "a", 0, 1e5), make_resistor("RB", "b", 0, 1e5)],
     1e-3, 1e-6, [assert_voltage_at_time("A", 1.1e-4, 0, 0, 0.3), assert_voltage_at_time("B", 1.1e-4, 0, 0, 0.3), assert_voltage_at_time("A", 1.4e-4, 5, 0, 0.3), assert_voltage_at_time("B", 1.4e-4, 0, 0, 0.3),
                  assert_voltage_at_time("A", 6.1e-4, 0, 0, 0.3), assert_voltage_at_time("B", 6.1e-4, 0, 0, 0.3), assert_voltage_at_time("B", 6.4e-4, 5, 0, 0.3), assert_voltage_at_time("B", 5e-5, 5, 0, 0.3)],
     note="complementary outputs with a 20 us gap at each edge: both low 10 us after the edge, the new one high 40 us after, B high before the first edge")
# phase-frequency detector: REF leads FB by 250 us (90 degrees at 1 kHz): UP is high from the REF edge to the FB edge, DN stays low
for lead, hi, lo in (("ref", "UP", "DN"), ("fb", "DN", "UP")):
    dr, df = (0, 2.5e-4) if lead == "ref" else (2.5e-4, 0)
    case(f"pfd_{lead}_leads", [("VR", "vpulse", ["ref", "0"], {"v1": 0, "v2": 5, "delay": dr, "width": 5e-4, "period": 1e-3, "rise": 1e-8, "fall": 1e-8}),
         ("VF", "vpulse", ["fb", "0"], {"v1": 0, "v2": 5, "delay": df, "width": 5e-4, "period": 1e-3, "rise": 1e-8, "fall": 1e-8}),
         ("U1", "pfd", ["ref", "fb", "up", "dn", "0"], {"vhi": 5}), make_resistor("RU", "up", 0, 1e5), make_resistor("RD", "dn", 0, 1e5)],
         3e-3, 1e-6, [assert_voltage_at_time(hi, 2.12e-3, 5, 0, 0.3), assert_voltage_at_time(lo, 2.12e-3, 0, 0, 0.3), assert_voltage_at_time(hi, 2.4e-3, 0, 0, 0.3)],
         note=f"{lead.upper()} leads by 90 degrees: {hi} is high for the 250 us between the two rising edges, {lo} stays low")
# encoder (EC11 class): 60 rpm with 20 pulses per revolution, so each channel toggles at 20 Hz
case("encoder_20ppr_60rpm", [make_dc_source("V5", "vcc", 0, 5), ("E1", "encoder", ["a", "c", "b"], {"ppr": 20, "rpm": 60}, {"variant": "3pin"}), make_resistor("RC", "c", 0, 1), make_resistor("RA", "vcc", "a", 10000), make_resistor("RB", "vcc", "b", 10000)],
     0.3, 1e-4, [assert_frequency("A", 2.5, 20, 0.05), assert_frequency("B", 2.5, 20, 0.05)], note="60 rpm = 1 turn/s, 20 pulses per turn: 20 Hz on A and on B")
# gate driver (low side): output follows the input between its supply rails
for vin, want in ((5.0, 12.0), (0.0, 0.0)):
    case(f"gatedrv_low_{int(vin)}", [make_dc_source("VD", "vdd", 0, 12), make_dc_source("VI", "in", 0, vin), ("U1", "gatedrv", ["in", "vdd", "0", "out"], {}, {"variant": "low"}), make_resistor("RL", "out", 0, 1e4)],
         1e-3, 1e-6, [assert_final_voltage("OUT", want, 0.01, 0.1)], note="non-inverting driver, 12 V supply: IN 5 V gives OUT = VDD, IN 0 V gives 0 V")
# H-bridge: IN1 high, IN2 low drives OUT1 to VM and OUT2 to ground; a 100 ohm load between them sees VM
for i1, i2, a, b in ((5, 0, 12, 0), (0, 5, 0, 12)):
    case(f"hbridge_{i1}{i2}", [make_dc_source("VM", "vm", 0, 12), make_dc_source("V1", "in1", 0, i1), make_dc_source("V2", "in2", 0, i2), ("U1", "hbridge", ["vm", "0", "in1", "in2", "o1", "o2"], {}, {"variant": "in1_in2"}), make_resistor("RL", "o1", "o2", 100)],
         1e-3, 1e-6, [assert_final_voltage("O1", a, 0.02, 0.3), assert_final_voltage("O2", b, 0.02, 0.3)], note=f"IN1 {i1} V IN2 {i2} V: OUT1 {a} V, OUT2 {b} V (load current 0.12 A, drop of rds_on only)")
# LEDs: each colour through 330 ohm from 5 V sits near its forward voltage (red 2.0, green 3.1, blue 3.1 at 20 mA, lower at 5 to 9 mA)
case("led_bar_vf", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "a", 330), ("B1", "led_bar", ["a", "0"] + ["0", "0"] * 7, {"vf": 2.0, "color": "green"}, {"variant": "8"})],
     1e-3, 1e-5, [assert_final_voltage("A", 1.9, 0.07, 0.1)], note="a bar LED of VF 2.0 V at 20 mA carries 9 mA here: about 1.9 V")
case("led_rgb_cc_vf", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "r", 330), make_resistor("R2", "v", "g", 330), make_resistor("R3", "v", "b", 330), ("D1", "led_rgb", ["r", "g", "b", "0"], {}, {"variant": "cc"})],
     1e-3, 1e-5, [assert_final_voltage("R", 1.95, 0.05, 0.1), assert_final_voltage("G", 2.95, 0.05, 0.15), assert_final_voltage("B", 2.95, 0.05, 0.15)], note="red VF 2.0 V at 20 mA, green and blue 3.1 V at 20 mA, at 9 mA and 6 mA a little lower")
case("ledmatrix_pixel_vf", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "r1", 330), ("M1", "ledmatrix", ["r1"] + ["0"] * 15, {"vf": 2.0, "color": "red"}, {"variant": "row_anode"})],
     1e-3, 1e-5, [assert_final_voltage("R1", 1.9, 0.07, 0.1)], note="row 1 driven high through 330 ohm, every column at 0 V: the pixel (1,1) sits near VF 2.0 V")
case("seg7x4_segment_vf", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "a", 330), ("DS", "seg7x4", ["a"] + ["0"] * 11, {"vf": 2.0, "color": "red"}, {"variant": "cc"})],
     1e-3, 1e-5, [assert_final_voltage("A", 1.9, 0.07, 0.1)], note="segment a with digit 1 at 0 V: one LED near its VF of 2.0 V")
# current-mode LED controller: with CS below its 0.2 V threshold the gate is set at every clock edge, so GATE runs at fsw
case("ledctl_gate_fsw", [make_dc_source("VIN", "vin", 0, 12), make_dc_source("VD", "dim", 0, 12), ("U1", "ledctl", ["vin", "0", "cs", "gate", "dim"], {"vcs": 0.2, "fsw": 3e5}, {"variant": "buck_cc"}), make_resistor("RC", "cs", 0, 1), make_resistor("RG", "gate", 0, 1e5)],
     5e-5, 1e-8, [assert_frequency("GATE", 6, 3e5, 0.03, 1e-5)], note="gate pulses at the clock frequency, 300 kHz, while the sense voltage is low")
# latching relay, single coil, 125 ohm / 5 V: +5 V pulse sets (com to no), -5 V pulse resets, no coil current holds either state
case("relay_latch_single_coil", [("VP", "vpwl", ["cp", "0"], {"points": [[0, 0], [0.01, 0], [0.0101, 5], [0.04, 5], [0.0401, 0], [0.1, 0], [0.1001, -5], [0.13, -5], [0.1301, 0], [0.2, 0]]}),
     make_dc_source("VS", "s", 0, 5), ("K1", "relay_latch", ["cp", "0", "s", "no", "nc"], {"vcoil": 5, "rcoil": 125, "t_op": 3e-3, "pulse_min": 10e-3, "state": 0}, {"variant": "single_coil"}), make_resistor("RN", "no", 0, 1000), make_resistor("RC", "nc", 0, 1000)],
     0.2, 1e-4, [assert_voltage_at_time("NO", 5e-3, 0, 0, 0.1), assert_voltage_at_time("NC", 5e-3, 5, 0.01, 0.1), assert_voltage_at_time("NO", 0.08, 5, 0.01, 0.1), assert_voltage_at_time("NC", 0.08, 0, 0, 0.1), assert_voltage_at_time("NO", 0.19, 0, 0, 0.1), assert_voltage_at_time("NC", 0.19, 5, 0.01, 0.1)],
     note="bistable: reset at the start, +5 V pulse (10 to 40 ms) sets it and it holds with the coil at 0 V, a -5 V pulse (100 to 130 ms) resets it")
# servo at rest: idle supply current 6 mA (datasheet class value) through a 10 ohm resistor drops 60 mV
case("servo_idle_current", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "vc", 10), ("M1", "servo", ["sig", "vc", "0"], {"angle": 90}, {"variant": "analog"}), make_resistor("RS", "sig", 0, 1e4)],
     0.2, 1e-4, [assert_final_voltage("VC", 5 - 10 * 6e-3, 0.002, 5e-3)], note="idle current 6 mA drops 60 mV across 10 ohm")
# WS2812: green 255 latched draws 1 mA + 12 mA = 13 mA, which drops 130 mV across a 10 ohm series resistor from 5 V
case("ws2812_green_current", [make_dc_source("V1", "v", 0, 5), make_resistor("R1", "v", "vw", 10), ("VD", "vpwl", ["din", "0"], {"points": wspts([[(255, 0, 0)]], 5, 1.4e-4)}), ("W1", "ws2812", ["vw", "dout", "0", "din"], {}), make_resistor("RO", "dout", 0, 1e6)],
     1.4e-4, 1e-8, [assert_voltage_at_time("VW", 1.3e-4, 5 - 10 * 13e-3, 0.004, 0.005), assert_voltage_at_time("VW", 1e-5, 5 - 10 * 1e-3, 0.004, 0.005)], note="idd 1 mA idle, plus 12 mA for green at 255: 13 mA once the frame is latched")
# step/dir driver (A4988): VREF 0.8 V on 0.1 ohm gives ilim = VREF / (8 * rsense) = 1.0 A; at rest in full-step mode each winding holds 0.707 A
case("stepdrv_a4988_hold_current", [make_dc_source("VM", "vm", 0, 12), make_dc_source("VD", "vdd", 0, 5), make_dc_source("VR", "vref", 0, 0.8), make_dc_source("VE", "en", 0, 0), make_dc_source("VH", "hi", 0, 5),
     ("U1", "stepdrv", ["en", "0", "0", "0", "hi", "hi", "0", "0", "vm", "0", "a1", "b1", "a2", "b2", "vdd", "vref"], {"rsense": 0.1}, {"variant": "a4988"}),
     make_resistor("RA", "a1", "b1", 2), make_resistor("RB", "a2", "b2", 2), make_resistor("RK1", "b1", 0, 1e6), make_resistor("RK2", "b2", 0, 1e6), ("E1", "vcvs", ["d", "0", "a1", "b1"], {"gain": 1}), make_resistor("RDD", "d", 0, 1e6)],
     8e-3, 1e-6, [assert_final_voltage("D", 1.414, 0.08, 0.05, 0.3)], note="chopper holds 70.7 % of ilim = 0.707 A in a 2 ohm winding load: 1.414 V across it")
# PWM generator: duty = (ctrl - ramp_lo) / (ramp_hi - ramp_lo) = 1.25 / 5 = 0.25 at 2 kHz, so the filtered output is 0.25 * 5 V
case("pwmgen_duty_quarter", [make_dc_source("VC", "c", 0, 1.25), ("U1", "pwmgen", ["c", "out", "0"], {"freq": 2000, "vramp_lo": 0, "vramp_hi": 5, "vhi": 5}), make_resistor("RF", "out", "f", 10000), ("CF", "cap", ["f", "0"], {"c": 1e-6})],
     0.08, 1e-5, [assert_frequency("OUT", 2.5, 2000, 0.02, 0.02), assert_final_voltage("F", 1.25, 0.06, 0.05, 0.1)], note="25 % duty at 2 kHz: output frequency 2 kHz, filtered mean 1.25 V")
# finite state machine block: two states, A (out low) to B (out high) after 10 ms, B back to A after 20 ms, so OUT is low 0 to 10, high 10 to 30, low 30 to 50 ms
case("fsm_two_state_timer", [("U1", "fsm", ["in", "out", "0"], {"inputs": 1, "outputs": 1, "clk": 0, "vhi": 5, "initial": "a", "states": [{"name": "a", "out": [0]}, {"name": "b", "out": [1]}],
     "transitions": [{"from": "a", "to": "b", "after": 0.01}, {"from": "b", "to": "a", "after": 0.02}]}), make_resistor("RI", "in", 0, 1e5), make_resistor("RO", "out", 0, 1e5)],
     0.05, 1e-5, [assert_voltage_at_time("OUT", 5e-3, 0, 0, 0.2), assert_voltage_at_time("OUT", 0.02, 5, 0, 0.2), assert_voltage_at_time("OUT", 0.035, 0, 0, 0.2)], note="timed transitions, then it repeats: low 0 to 10 ms, high 10 to 30 ms, low 30 to 40 ms")
