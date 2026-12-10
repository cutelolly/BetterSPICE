# Part types the first 83 cases did not cover (ENG-01). Each case names its outside reference in `note`:
# a hand calculation from the part's documented law, or a published table (NIST ITS-90 thermocouple tables).
from core import *
from cases1 import *
import math
def assert_absolute_final_voltage(n, e, rel=0.01, ab=1e-3, frac=0.1):
    """|V(n)| at the end of the run (for parts whose polarity is not the point of the test)."""
    return (f"|V({n})| final = {e:g}", lambda s: (is_close(abs(final_value(s, n, frac)), e, rel, ab), f"got {abs(final_value(s, n, frac)):.5g} want {e:g}"))
# light dependent resistor: R = R10 (lux/10)^-gamma, R10 = resistance at 10 lux (the usual LDR datasheet law)
r100 = 15000 * (100 / 10) ** -0.7
case("ldr_100lux", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 10000), ("X1", "ldr", ["b", "0"], {"r10": 15000, "gamma": 0.7, "lux": 100})],
     0.2, 1e-4, [assert_final_voltage("B", 5 * r100 / (10000 + r100), 0.005, 2e-3)], note="LDR 15k at 10 lux, gamma 0.7, at 100 lux: R = %.1f ohm in a 10k divider" % r100)
case("ldr_10lux", [make_dc_source("V1", "a", 0, 5), make_resistor("R1", "a", "b", 10000), ("X1", "ldr", ["b", "0"], {"r10": 15000, "gamma": 0.7, "lux": 10})],
     0.2, 1e-4, [assert_final_voltage("B", 3.0, 0.003, 2e-3)], note="at 10 lux R = R10 = 15k: 5 V * 15k / 25k = 3 V")
# thermocouple: EMF = E(t_hot) - E(t_cold) from the NIST ITS-90 tables (K 100 C 4.096 mV, 25 C 1.000 mV; J 5.269 / 1.277;
# T 4.279 / 0.992), 10 ohm source resistance into a 1 Meg load
for kind, hot, cold in (("K", 4.096, 1.000), ("J", 5.269, 1.277), ("T", 4.279, 0.992)):
    e = (hot - cold) * 1e-3 * 1e6 / (1e6 + 10)
    case(f"tcouple_{kind}", [("T1", "tcouple", ["a", "0"], {"t_hot": 100, "t_cold": 25}, {"variant": kind}), make_resistor("RL", "a", 0, 1e6)],
         1e-3, 1e-5, [assert_absolute_final_voltage("A", e, 0.015, 2e-5)], note=f"type {kind}: NIST table 100 C minus 25 C = {hot - cold:.3f} mV")
# metal oxide varistor: i = 1 mA (v / V1mA)^alpha (the part's own definition; V1mA is the datasheet's varistor voltage at 1 mA)
case("mov_1mA", [("I1", "idc", ["a", "0"], {"i": 1e-3}), ("Z1", "mov", ["a", "0"], {"v1ma": 470, "alpha": 30})],
     1e-3, 1e-5, [assert_absolute_final_voltage("A", 470, 0.005, 0.5)], note="1 mA through a 470 V (1 mA) varistor reads 470 V by definition")
case("mov_10mA", [("I1", "idc", ["a", "0"], {"i": 1e-2}), ("Z1", "mov", ["a", "0"], {"v1ma": 470, "alpha": 30})],
     1e-3, 1e-5, [assert_absolute_final_voltage("A", 470 * 10 ** (1 / 30) + 0.01, 0.005, 0.5)], note="10 mA, alpha 30: 470 * 10^(1/30) = %.1f V" % (470 * 10 ** (1 / 30)))
# switch (SPST): closed = Ron in series, open = no path
case("sw_closed", [make_dc_source("V1", "a", 0, 5), ("S1", "sw", ["a", "b"], {"ron": 0.02, "state": 1}), make_resistor("RL", "b", 0, 1000)],
     1e-3, 1e-5, [assert_final_voltage("B", 5 * 1000 / 1000.02, 1e-4, 1e-3)], note="5 V * 1000 / (1000 + 0.02 ohm)")
case("sw_open", [make_dc_source("V1", "a", 0, 5), ("S1", "sw", ["a", "b"], {"ron": 0.02, "state": 0}), make_resistor("RL", "b", 0, 1000)],
     1e-3, 1e-5, [assert_final_voltage("B", 0, 0, 5e-3)], note="open switch passes nothing")
# Hall switch (open drain, active low like the A3144): field above Bop pulls the output low, below Brp lets the pull-up win
for b, lo, hi, why in ((20, 0, 0.4, "B = 20 mT above Bop 10 mT: output low"), (0, 4.9, 5.1, "no field: pulled up to 5 V")):
    case(f"hall_switch_b{b}", [make_dc_source("V1", "vcc", 0, 5), make_resistor("RP", "vcc", "out", 10000), ("H1", "hall", ["vcc", "0", "out"], {"b": b, "bop": 10, "brp": 7})],
         1e-3, 1e-6, [assert_range("OUT", lo, hi, 2e-4)], note=why)
# solar cell: short-circuit current = Isc * G / 1000 (datasheet definition), into 1 ohm the cell is near short circuit
case("solar_isc_1000", [("P1", "solar", ["a", "0"], {"isc": 0.1, "voc": 0.6, "g": 1000}), make_resistor("RL", "a", 0, 1)],
     1e-3, 1e-5, [assert_absolute_final_voltage("A", 0.1, 0.03, 2e-3)], note="Isc 0.1 A at 1000 W/m2 into 1 ohm: about 0.1 V")
case("solar_isc_500", [("P1", "solar", ["a", "0"], {"isc": 0.1, "voc": 0.6, "g": 500}), make_resistor("RL", "a", 0, 1)],
     1e-3, 1e-5, [assert_absolute_final_voltage("A", 0.05, 0.03, 2e-3)], note="half the light, half the current: about 0.05 V")
