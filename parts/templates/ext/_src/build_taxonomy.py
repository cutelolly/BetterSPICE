"""Generates the shared category taxonomy and the LCSC coverage matrix from one data source.

Outputs (committed; edit this script and re-run instead of editing them by hand):
  ui/public/catalog/taxonomy.json   library tree, examples, templates, importers (AG3, AG5, AG8)
  docs/CATEGORIES.md                human-readable taxonomy
  docs/PART_COVERAGE.md             LCSC category -> our type/variant -> status -> simulation level

Run from the repo root:  python parts/templates/ext/_src/build_taxonomy.py
"""
import json
import os
import re
from collections import OrderedDict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))

# ------------------------------------------------------------------ device status
# Types the engine (crates/bs-engine on main) already simulates.
ENGINE = set("""res cap ind pot xfmr switch vswitch fuse vdc vsin vpulse vpwl idc isin vcvs vccs gnd battery diode led npn pnp
nmos pmos njf pjf igbt opamp comparator vref timer555 reg not and or nand nor xor dff counter4 pwmgen ctrl wireseg vsquare vfunc ifunc ccvs cccs""".split())
# Types specified in DEVICES.md (contract) but not yet in the engine.
DEVICES_MD = set("""pwmctl gatedrv ledctl chgctl hbridge supervisor adc dac sh vco pfd divider pid filter fsm lut deadtime softstart uvlo
ocp relay relay_latch ssr sw amux opto subckt probe label""".split())
# Types specified in DEVICES_EXT.md (new).
EXT = set("""relay relay_latch ssr sw encoder amux opto pptc ntc ptc rtd tcouple xtal resonator xo dcmotor stepper servo bldc solenoid
buzzer speaker pot_dual rnet ferrite cmc cap3 xfmr_multi jumper net_tie strain peltier bridge diode2 esd crd scr triac diac mov gdt
darr loadsw hbridge2 stepdrv inamp csa isense_hall mult ota audioamp ldo buckic boostic charger batprot psu_module offline led_rgb
led_bar seg7 seg7x4 ledmatrix ws2812 photodiode phototr ldr solar irrx lamp display hall asensor bridge_sensor gas mic touch pir
ultrasonic gate logic lvlshift rs485 can rs232 isolator chip mcu timer556 digipot conn tp mhole fiducial antenna saw balun rfamp
attenuator tline tline_diff""".split())

EXACT = set("""res cap ind pot xfmr switch vdc vsin vpulse vpwl idc isin vcvs vccs ccvs cccs gnd diode led npn pnp nmos pmos njf pjf rnet ferrite
cmc cap3 xfmr_multi bridge diode2 esd darr pot_dual strain xtal resonator speaker antenna saw balun attenuator bridge_sensor led_rgb
led_bar seg7 seg7x4 ledmatrix photodiode solar jumper tline tline_diff""".split())
PASS = set("conn tp mhole fiducial net_tie probe label".split())
PLACEHOLDER = set("chip subckt".split())
# Variants of placeholder types that have a functional model (devices/ext/chip_mem.rs, chip_uart.rs, chip_reg.rs;
# chip:generic is a documented IC box whose inside can be drawn as a sheet).
FUNCTIONAL = set("chip:eeprom chip:spi_flash chip:rtc chip:usb_uart chip:i2c_dev chip:spi_dev chip:generic".split())


def level(t):
    if t in PASS:
        return "pass-through"
    if t in PLACEHOLDER:
        return "placeholder"
    if t in EXACT:
        return "exact"
    return "behavioural"


def status(t):
    if t in ENGINE:
        return "engine" + (" + ext spec" if t in EXT or t in ("fuse", "pot", "cap", "ind", "diode", "led", "npn", "battery", "timer555") else "")
    if t in DEVICES_MD and t in EXT:
        return "spec (DEVICES.md seed + DEVICES_EXT)"
    if t in DEVICES_MD:
        return "spec (DEVICES.md)"
    if t in EXT:
        return "spec (DEVICES_EXT)"
    return "missing"


# ------------------------------------------------------------------ taxonomy
# family: (id, label, summary, [subcategories])
# subcategory: (id, label, [parts "type" or "type:variant"], hotkey or "", model catalog kinds, template ids)
# hotkey: a draft hotkey already in docs/HOTKEYS.md, or "~X" = suggested (AG3 assigns the final key).
F = []


def fam(fid, label, summary, subs):
    F.append(dict(id=fid, label=label, summary=summary, subs=subs))


def build_subcategory(sid, label, parts, hotkey="", models=(), templates=(), note=""):
    return dict(id=sid, label=label, parts=parts.split(), hotkey=hotkey, models=list(models), templates=list(templates), note=note)


fam("passives", "Passives", "resistors, capacitors, inductors, transformers, ferrites", [
    build_subcategory("resistor", "Resistors", "res", "R", ["resistor", "passive"], ["resistor"], "0 Ω links: res with r = 0 or jumper:link0"),
    build_subcategory("rnet", "Resistor networks and arrays", "rnet:iso4 rnet:iso2 rnet:iso8 rnet:bus4 rnet:bus8"),
    build_subcategory("pot", "Potentiometers and trimmers", "pot pot:log pot:trimmer pot:slide pot:rheostat pot_dual", "~Shift+P"),
    build_subcategory("capacitor", "Capacitors", "cap cap:ceramic cap:polarized cap:tantalum cap:polymer cap:film cap:safety_x cap:safety_y", "C", ["capacitor", "passive"], ["capacitor"]),
    build_subcategory("supercap", "Supercapacitors", "cap:supercap"),
    build_subcategory("trimcap", "Variable and trimmer capacitors", "cap:trimmer"),
    build_subcategory("feedthrough", "Feed-through capacitors and EMI filters", "cap3"),
    build_subcategory("inductor", "Inductors", "ind ind:power ind:rf ind:adjustable", "L", ["inductor"], ["inductor"]),
    build_subcategory("ferrite", "Ferrite beads", "ferrite"),
    build_subcategory("cmc", "Common-mode chokes", "cmc"),
    build_subcategory("wire", "Wires and cables", "wireseg", note="a plain length of wire: resistance and self-inductance from length, size (mm², AWG or diameter), material and temperature"),
    build_subcategory("transformer", "Transformers", "xfmr xfmr_multi:ct xfmr_multi:ct_pri xfmr_multi:dual xfmr_multi:flyback xfmr_multi:current xfmr_wdg:two xfmr_wdg:flyback xfmr_wdg:forward xfmr_wdg:pushpull xfmr_wdg:halfbridge xfmr_wdg:fullbridge xfmr_wdg:ctout xfmr_wdg:multi xfmr_wdg:tapped", "~Alt+T", ["transformer"], ["transformer"]),
])
fam("sources", "Sources", "voltage and current sources, batteries, solar cells, ground", [
    build_subcategory("vsrc", "Voltage sources", "vdc vsin vpulse vpwl", "V", ["source"], note="pulse source: Alt+A"),
    build_subcategory("acsrc", "AC source", "vsin", "A"),
    build_subcategory("isrc", "Current sources", "idc isin", "I"),
    build_subcategory("controlled", "Controlled sources", "vcvs vccs ccvs cccs"),
    build_subcategory("battery", "Batteries", "battery battery:liion battery:lifepo4 battery:nimh battery:alkaline battery:coin battery:leadacid", "", ["battery"]),
    build_subcategory("solar", "Solar cells", "solar"),
    build_subcategory("ground", "Ground and power flags", "gnd gnd:iso", "G", note="an isolated ground has its own name (ISO1, ...) and is a separate ground domain"),
])
fam("diodes", "Diodes and thyristors", "rectifier, signal, Schottky, Zener, varactor, bridges, thyristors", [
    build_subcategory("rectifier", "Rectifier diodes", "diode:rectifier diode:fast", "D", ["diode"], ["diode"]),
    build_subcategory("signal", "Switching and signal diodes", "diode:signal diode:switching diode2:cc diode2:ca diode2:series diode2:dual", "", ["diode"]),
    build_subcategory("schottky", "Schottky diodes", "diode:schottky", "", ["schottky"], ["schottky"]),
    build_subcategory("zener", "Zener diodes", "diode:zener", "~Shift+D", ["zener"], ["zener"]),
    build_subcategory("varactor", "Varactors", "diode:varactor"),
    build_subcategory("bridge", "Bridge rectifiers", "bridge"),
    build_subcategory("crd", "Current-regulating diodes", "crd"),
    build_subcategory("thyristor", "Thyristors (SCR, TRIAC, DIAC, SIDAC)", "scr triac diac:diac diac:sidac"),
])
fam("transistors", "Transistors", "BJT, MOSFET, JFET, IGBT, arrays", [
    build_subcategory("bjt", "Bipolar transistors", "npn pnp npn:darlington npn:prebias", "Q", ["npn", "pnp", "bjt"], ["npn", "pnp"], "PNP: Shift+Q"),
    build_subcategory("mosfet", "MOSFETs", "nmos:enh pmos:enh nmos:power pmos:power nmos:dep nmos:4pin nmos:gan nmos:sic", "M", ["nmos", "pmos", "mosfet"], ["nmos", "pmos"], "P-channel: Shift+M"),
    build_subcategory("jfet", "JFETs", "njf pjf", "J", ["jfet"], ["jfet"]),
    build_subcategory("igbt", "IGBTs and power modules", "igbt", "", ["igbt"], ["igbt"]),
    build_subcategory("darr", "Transistor and Darlington arrays", "darr:uln2003 darr:uln2803"),
])
fam("analog", "Analog ICs", "op-amps, comparators, instrumentation and current-sense amps, references", [
    build_subcategory("opamp", "Op-amps", "opamp:3pin opamp:5pin opamp:8pin opamp:sd", "U", ["opamp"], ["opamp"]),
    build_subcategory("comparator", "Comparators", "comparator", "~Shift+U", ["comparator"], ["comparator"]),
    build_subcategory("inamp", "Instrumentation and difference amps", "inamp:rg inamp:fixed inamp:diff"),
    build_subcategory("csa", "Current-sense amplifiers", "csa:uni csa:bidir csa:hs"),
    build_subcategory("mult", "Multipliers and OTAs", "mult ota"),
    build_subcategory("vref", "Voltage references", "vref vref:shunt", "", ["reference"], ["vref"]),
    build_subcategory("filter", "Active filters and sample/hold", "opamp:5pin sh filter"),
    build_subcategory("video", "Video amplifiers", "opamp:5pin", note="video amps are op-amps with high GBW"),
])
fam("power", "Power management", "regulators, converters, chargers, protection and power switches", [
    build_subcategory("block", "Power blocks (fast behavioural)", "reg:ldo reg:buck reg:boost reg:buckboost reg:chargepump reg:iso reg:ref", "B", templates=["buck", "boost", "chargepump"]),
    build_subcategory("ldo", "Linear regulators (LDO)", "ldo:fixed3 ldo:adj3 ldo:en5 ldo:en_pg ldo:neg3 ldo:ams1117 ldo:adj5 reg:ldo", "~Shift+B", ["regulator", "ldo"], ["ldo"]),
    build_subcategory("dcdc", "DC/DC converters and controllers", "buckic:async buckic:sync buckic:module boostic:async boostic:sync pwmctl:vmode pwmctl:cmode pwmctl:hyst pwmctl:cot", "", ["switcher"], ["buck", "boost"]),
    build_subcategory("acdc", "AC/DC, off-line and PFC", "offline:buck offline:flyback pwmctl:qr pwmctl:llc pwmctl:pfc_tm"),
    build_subcategory("gatedrv", "Gate drivers", "gatedrv:low gatedrv:high_boot gatedrv:half_bridge gatedrv:isolated", "", ["driver"]),
    build_subcategory("led", "LED drivers and current regulators", "ledctl:buck_cc ledctl:boost_cc crd"),
    build_subcategory("charger", "Battery chargers", "charger:tp4056 charger:mcp73831 chgctl:cccv chgctl:float"),
    build_subcategory("batmgmt", "Battery protection and management", "batprot"),
    build_subcategory("loadsw", "Load switches, eFuses, ideal diodes", "loadsw:loadsw loadsw:efuse loadsw:ideal_diode loadsw:hiside"),
    build_subcategory("supervisor", "Supervisors and monitors", "supervisor:reset supervisor:uvlo supervisor:window uvlo softstart ocp"),
    build_subcategory("modules", "Power supply modules", "psu_module:dcdc psu_module:dcdc_iso psu_module:acdc reg:iso"),
    build_subcategory("special", "Special-purpose power ICs", "chip:generic", note="energy metering, PoE, RMS-to-DC, fan / thermal controllers: placeholder"),
])
fam("electromech", "Electromechanical", "relays, switches, buttons, encoders", [
    build_subcategory("relay", "Relays", "relay:spdt relay:spst_no relay:spst_nc relay:dpst_no relay:dpdt relay:4pdt", "K", ["relay"], ["relay"]),
    build_subcategory("relay_latch", "Latching relays", "relay_latch:single_coil relay_latch:single_coil_2p relay_latch:dual_coil relay_latch:dual_coil_2p", "~Shift+K"),
    build_subcategory("reed_relay", "Reed relays", "relay:reed"),
    build_subcategory("ssr", "Solid-state relays", "ssr:dc ssr:ac ssr:photomos"),
    build_subcategory("switch", "Toggle, slide and rocker switches", "sw:spst sw:spdt sw:dpst sw:dpdt sw:toggle sw:slide switch", "S"),
    build_subcategory("pushbutton", "Push buttons and tactile switches", "sw:push_no sw:push_nc sw:tact4", "~Shift+S"),
    build_subcategory("dip", "DIP switches", "sw:dip1 sw:dip2 sw:dip3 sw:dip4 sw:dip5 sw:dip6 sw:dip8 sw:dip10"),
    build_subcategory("rotary", "Rotary and selector switches", "sw:rotary"),
    build_subcategory("micro", "Micro and limit switches", "sw:micro"),
    build_subcategory("reed", "Reed switches", "sw:reed"),
    build_subcategory("encoder", "Rotary encoders", "encoder:3pin encoder:5pin"),
    build_subcategory("vswitch", "Ideal controlled switch", "vswitch"),
])
fam("protection", "Protection", "fuses, resettable fuses, TVS, varistors, GDT, ESD arrays", [
    build_subcategory("fuse", "Fuses", "fuse:fast fuse:slow fuse", "~Shift+F", templates=["fuse"]),
    build_subcategory("pptc", "Resettable fuses (PPTC)", "pptc"),
    build_subcategory("breaker", "Circuit breakers", "fuse:breaker"),
    build_subcategory("thermal", "Thermal cut-offs and thermostats", "fuse:thermal fuse:thermostat"),
    build_subcategory("tvs", "TVS diodes and surge protection", "diode:tvs diode:tvs_bi", "", ["tvs"], ["tvs"]),
    build_subcategory("esd", "ESD protection arrays", "esd:1ch esd:2ch esd:4ch esd:2ch_vbus esd:4ch_vbus esd:usblc6"),
    build_subcategory("mov", "Varistors (MOV)", "mov"),
    build_subcategory("gdt", "Gas discharge tubes", "gdt:2pin gdt:3pin"),
    build_subcategory("tss", "Thyristor surge suppressors", "diac:tss"),
    build_subcategory("icl", "Inrush current limiters", "ntc:icl"),
])
fam("opto", "Optoelectronics", "LEDs, optocouplers, photodetectors, lamps", [
    build_subcategory("led", "LEDs", "led led:laser", "Alt+D", ["led"], ["led"]),
    build_subcategory("led_rgb", "RGB LEDs", "led_rgb:cc led_rgb:ca"),
    build_subcategory("addressable", "Addressable LEDs", "ws2812:ws2812b ws2812:sk6812_rgbw"),
    build_subcategory("ledarray", "LED arrays and bar graphs", "led_bar:10 led_bar:8 led_bar:4"),
    build_subcategory("laser", "Laser diodes", "led:laser"),
    build_subcategory("lamp", "Lamps and indicators", "lamp:lamp lamp:neon"),
    build_subcategory("optocoupler", "Optocouplers", "opto:transistor opto:transistor_b opto:darlington opto:triac opto:triac_zc opto:logic", "~Shift+O"),
    build_subcategory("photodetector", "Photodiodes and phototransistors", "photodiode:pin photodiode:ir photodiode:uv phototr:2pin phototr:3pin"),
    build_subcategory("interrupter", "Photo-interrupters and reflective sensors", "opto:slot opto:reflective"),
    build_subcategory("irrx", "IR receiver modules", "irrx"),
    build_subcategory("fiber", "Fiber-optic transmitters and receivers", "chip:generic led:laser", note="placeholder; discrete emitters use led"),
])
fam("sensors", "Sensors", "temperature, light, magnetic, current, pressure, motion, gas", [
    build_subcategory("temperature", "Temperature sensors", "ntc:sensor ptc:switching ptc:linear rtd:pt100 rtd:pt1000 tcouple:K asensor:temp chip:i2c_dev", "~Shift+T"),
    build_subcategory("light", "Light sensors", "ldr photodiode:pin asensor:light"),
    build_subcategory("magnetic", "Magnetic and Hall sensors", "hall:switch hall:latch hall:omni hall:linear", "~Shift+Z"),
    build_subcategory("current", "Current sensors", "isense_hall csa:uni"),
    build_subcategory("pressure", "Pressure, force and strain", "bridge_sensor:loadcell bridge_sensor:pressure asensor:pressure strain"),
    build_subcategory("motion", "Motion, tilt and vibration", "asensor:accel chip:i2c_dev sw:spst"),
    build_subcategory("humidity", "Humidity and moisture", "asensor:humidity chip:i2c_dev"),
    build_subcategory("gas", "Gas and particle sensors", "gas:mq2 gas:mq135 gas:mq7 chip:generic"),
    build_subcategory("proximity", "Proximity, distance and level", "pir ultrasonic sw:reed"),
    build_subcategory("touch", "Touch sensors", "touch"),
    build_subcategory("position", "Position and angle sensors", "pot encoder chip:i2c_dev"),
    build_subcategory("generic", "Generic analog sensor", "asensor:generic", "~Z"),
    build_subcategory("other", "Other sensors (modules, cameras, flow)", "chip:generic"),
])
fam("logic", "Logic and digital", "gates, flip-flops, counters, shift registers, translators", [
    build_subcategory("gates", "Gates and inverters", "gate:nand2 gate:and2 gate:or2 gate:nor2 gate:xor2 gate:xnor2 gate:inv gate:buf gate:inv_st not and or nand nor xor", "~Alt+G", ["logic"], ["logic"]),
    build_subcategory("buffers", "Buffers and bus transceivers", "gate:buf gate:tri_buf logic:125 logic:244 logic:245"),
    build_subcategory("flipflops", "Flip-flops and latches", "dff logic:74 logic:573 logic:574"),
    build_subcategory("counters", "Counters and dividers", "counter4 logic:161 logic:4017 logic:4040 logic:4060"),
    build_subcategory("shift", "Shift registers", "logic:595 logic:164 logic:165"),
    build_subcategory("mux", "Decoders and multiplexers", "logic:138 logic:151 logic:157 logic:4511"),
    build_subcategory("monostable", "Monostables (multivibrators)", "logic:123"),
    build_subcategory("single", "Single-gate logic (1G)", "logic:1g00 logic:1g04 logic:1g08 logic:1g14 logic:1g32 logic:1g86 logic:1g125"),
    build_subcategory("translators", "Level translators", "lvlshift:txs2 lvlshift:txs8 lvlshift:1t45 lvlshift:2t45"),
    build_subcategory("packages", "Classic 74xx / 4000 packages", "logic:00 logic:02 logic:04 logic:08 logic:14 logic:32 logic:86", "~Alt+L"),
    build_subcategory("other", "Other logic (FIFO, parity, comparators)", "chip:generic"),
])
fam("interface", "Interface", "analog switches and muxes, transceivers, isolators, bridges", [
    build_subcategory("amux", "Analog switches and multiplexers", "amux:1x8 amux:1x4 amux:1x16 amux:2x4 amux:3x2 amux:spst_quad amux:spst amux:spdt amux:dual_spdt", "~Shift+A"),
    build_subcategory("transceiver", "Line transceivers (RS-485, CAN, RS-232)", "rs485 can:5v can:3v3 rs232:max232 rs232:max3232"),
    build_subcategory("isolator", "Digital isolators", "isolator:2ch isolator:4ch isolator:i2c"),
    build_subcategory("controllers", "Interface controllers and bridges", "chip:usb_uart chip:i2c_dev chip:spi_dev chip:generic", "~Shift+X"),
])
fam("timing", "Timing", "crystals, resonators, oscillators, timers, RTCs, clock ICs", [
    build_subcategory("crystal", "Crystals", "xtal:2pin xtal:4pin", "~Y", templates=["crystal"]),
    build_subcategory("resonator", "Ceramic resonators", "resonator:3pin resonator:2pin"),
    build_subcategory("oscillator", "Oscillator modules (XO, TCXO, VCXO, MEMS)", "xo:xo xo:tcxo xo:vcxo xo:mems", "~Shift+Y"),
    build_subcategory("timer", "Timers (555 / 556)", "timer555 timer556", "", ["timer"], ["timer555"]),
    build_subcategory("rtc", "Real-time clocks", "chip:rtc"),
    build_subcategory("clockgen", "Clock generators, buffers, PLLs, DDS", "vco pfd divider chip:generic"),
])
fam("mixed", "Mixed-signal", "ADC, DAC, digital pots, PLL and control blocks", [
    build_subcategory("adc", "ADCs and analog front ends", "adc chip:i2c_dev"),
    build_subcategory("dac", "DACs", "dac"),
    build_subcategory("digipot", "Digital potentiometers", "digipot:updown digipot:spi digipot:i2c"),
    build_subcategory("pll", "PLL building blocks", "vco pfd divider"),
    build_subcategory("blocks", "Control blocks", "pid filter fsm lut deadtime sh pwmgen"),
])
fam("mcu", "Microcontrollers and programmable", "code-driven controller, MCUs, FPGAs, memories", [
    build_subcategory("controller", "Controller (code)", "ctrl"),
    build_subcategory("mcu", "Microcontrollers and processors", "mcu:generic mcu:atmega328p_tqfp32 mcu:attiny85_dip8 mcu:stm32f103c8_lqfp48"),
    build_subcategory("fpga", "FPGAs, CPLDs, PLDs", "chip:generic"),
    build_subcategory("memory", "Memories (EEPROM, flash, RAM)", "chip:eeprom chip:spi_flash chip:generic"),
    build_subcategory("subckt", "Subcircuit / unknown IC", "subckt chip:generic", "X"),
])
fam("connectors", "Connectors and mechanical", "headers, terminals, USB, jacks, test points, mounting holes", [
    build_subcategory("header", "Headers, terminals and board connectors", "conn:1xN conn:2xN", "~H"),
    build_subcategory("usb", "USB and video connectors", "conn:usb_c conn:usb_micro conn:usb_a"),
    build_subcategory("power_jack", "DC power jacks", "conn:barrel"),
    build_subcategory("power", "Power and mains connectors", "conn:1xN"),
    build_subcategory("audio", "Audio jacks", "conn:trs conn:trs_sw"),
    build_subcategory("rf", "RF connectors", "conn:sma"),
    build_subcategory("modular", "Modular / Ethernet jacks", "conn:rj45"),
    build_subcategory("card", "Card and memory sockets", "conn:microsd conn:1xN"),
    build_subcategory("battery_holder", "Battery holders", "conn:bat_holder"),
    build_subcategory("test_jack", "Banana and test jacks", "conn:banana"),
    build_subcategory("jumper", "Jumpers, solder jumpers, net ties", "jumper:open jumper:closed jumper:3way jumper:link0 net_tie:2 net_tie:3"),
    build_subcategory("testpoint", "Test points", "tp:pad tp:loop", "~Shift+H"),
    build_subcategory("mounting", "Mounting holes, fiducials, shields", "mhole:pad mhole:np fiducial:global fiducial:local"),
])
fam("rf", "RF", "antennas, RF filters, baluns, amplifiers, RF switches", [
    build_subcategory("antenna", "Antennas", "antenna:mono antenna:dipole antenna:chip antenna:pcb"),
    build_subcategory("filter", "RF, SAW and ceramic filters", "saw"),
    build_subcategory("balun", "Baluns and RF transformers", "balun:1:1 balun:1:2 balun:1:4"),
    build_subcategory("amp", "RF amplifiers and front ends", "rfamp"),
    build_subcategory("attenuator", "Attenuators", "attenuator"),
    build_subcategory("switch", "RF switches", "amux:spdt"),
    build_subcategory("passive", "Couplers, splitters, circulators", "chip:generic xfmr_multi:ct"),
    build_subcategory("ics", "RF transceivers, modules, RFID", "chip:generic mcu:generic"),
])
fam("tlines", "Transmission lines", "controlled-impedance lines: PCB traces, wires, cables, differential pairs", [
    build_subcategory("wires", "Plain wire", "wireseg", note="no ground plane or return path: the wire's own R and L"),
    build_subcategory("lines", "Lines, traces and cables", "tline:ideal tline:microstrip tline:stripline tline:cpwg tline:wire tline:pair tline:coax tline:twisted",
      note="Z0, delay and losses from the length and cross section; the inspector shows the computed impedance"),
    build_subcategory("diffpairs", "Differential pairs", "tline_diff:microstrip tline_diff:stripline tline_diff:twisted tline_diff:wires tline_diff:ideal",
      note="even / odd modes: Zdiff = 2 Zodd, Zcm = Zeven / 2"),
])
fam("audio", "Audio", "buzzers, speakers, microphones, audio amplifiers", [
    build_subcategory("buzzer", "Buzzers and piezo elements", "buzzer:magnetic buzzer:piezo buzzer:active buzzer:active_piezo", "~Shift+E"),
    build_subcategory("speaker", "Speakers", "speaker"),
    build_subcategory("mic", "Microphones", "mic:electret mic:mems_analog mic:mems_pdm"),
    build_subcategory("amp", "Audio amplifiers", "audioamp:btl audioamp:se audioamp:lm386"),
    build_subcategory("codec", "Codecs and voice ICs", "chip:generic"),
])
fam("motors", "Motors and actuators", "DC, stepper, servo, BLDC motors, solenoids, motor drivers", [
    build_subcategory("dc", "DC motors, fans, vibration motors", "dcmotor:brushed dcmotor:fan dcmotor:vibration dcmotor:gear", "~Alt+M"),
    build_subcategory("stepper", "Stepper motors", "stepper:bipolar stepper:unipolar6 stepper:unipolar5"),
    build_subcategory("servo", "RC servos", "servo:analog servo:digital servo:continuous"),
    build_subcategory("bldc", "BLDC motors", "bldc:sensorless bldc:hall"),
    build_subcategory("solenoid", "Solenoids and valves", "solenoid:pull solenoid:push solenoid:valve solenoid:lock"),
    build_subcategory("drivers", "Motor drivers", "hbridge:pwm_dir hbridge:in1_in2 hbridge2:in_in hbridge2:pwm_dir stepdrv:a4988 stepdrv:drv8825"),
    build_subcategory("thermal", "Peltier modules", "peltier"),
])
fam("displays", "Displays", "7-segment, LED matrix, character and graphic displays", [
    build_subcategory("seg7", "7-segment displays", "seg7:cc seg7:ca seg7x4:cc seg7x4:ca"),
    build_subcategory("matrix", "LED dot matrix", "ledmatrix:row_anode ledmatrix:row_cathode"),
    build_subcategory("lcd", "Character LCD / OLED", "display:hd44780"),
    build_subcategory("graphic", "Graphic displays (OLED, TFT, e-paper)", "display:oled_i2c display:oled_spi display:tft_spi display:epaper"),
    build_subcategory("drivers", "Display drivers", "logic:4511 chip:generic"),
])
fam("measure", "Measurement", "probes and net labels (no physics)", [
    build_subcategory("probe", "Probes", "probe:v probe:i probe:vd", "P"),
    build_subcategory("label", "Net labels", "label", "N"),
])

# ------------------------------------------------------------------ LCSC categories that appear on schematics
# (LCSC "All Categories", lcsc.com/products, surveyed 2026-10-18). Format: "Top > Sub [> Leaf]" -> "family.sub" [, note]
L = OrderedDict()


def lc(top, items):
    for it in items:
        if isinstance(it, tuple):
            name, dest, note = it if len(it) == 3 else (it[0], it[1], "")
        else:
            raise ValueError(it)
        L[f"{top} > {name}"] = (dest, note)


lc("Audio Products", [("Alarms, Buzzers, and Sirens", "audio.buzzer"), ("Buzzer Elements, Piezo Benders", "audio.buzzer"),
                      ("Microphones", "audio.mic"), ("Speakers", "audio.speaker")])
lc("Battery", [("Batteries Non-Rechargeable (Primary)", "sources.battery"), ("Batteries Rechargeable (Secondary)", "sources.battery"),
               ("Battery Holders, Clips, Contacts", "connectors.battery_holder")])
lc("Circuit Protection", [
    ("Circuit Breakers", "protection.breaker"), ("Electrical, Specialty Fuses", "protection.fuse"),
    ("Fuseholders", "protection.fuse", "holder alone is pass-through; place the fuse in it"), ("Fuses", "protection.fuse"),
    ("Gas Discharge Tube Arresters (GDT)", "protection.gdt"), ("Inrush Current Limiters (ICL)", "protection.icl"),
    ("PTC Resettable Fuses", "protection.pptc"), ("Surge Suppression ICs", "protection.esd"), ("Thermal Cutoffs (Thermal Fuses)", "protection.thermal"),
    ("Transient Voltage Suppressors (TVS) > Mixed Technology", "protection.tvs", "combine tvs / mov / gdt parts"),
    ("Transient Voltage Suppressors (TVS) > Surge Protection Devices (SPDs)", "protection.mov", "MOV / GDT based"),
    ("Transient Voltage Suppressors (TVS) > Thyristors", "protection.tss"), ("Transient Voltage Suppressors (TVS) > TVS Diodes", "protection.tvs"),
    ("Varistors, MOVs", "protection.mov")])
P = "pass-through"
lc("Connectors, Interconnects", [
    ("AC Power Connectors", "connectors.power"), ("Backplane Connectors", "connectors.header"), ("Banana and Tip Connectors", "connectors.test_jack"),
    ("Barrel Connectors > Audio Connectors", "connectors.audio"), ("Barrel Connectors > Power Connectors", "connectors.power_jack"),
    ("Between Series Adapters", "connectors.rf"), ("Blade Type Power Connectors", "connectors.power"), ("Card Edge Connectors", "connectors.header"),
    ("Circular Connectors", "connectors.header"), ("Coaxial Connectors (RF)", "connectors.rf"),
    ("Contacts (pogo pins, leadframe, multi purpose)", "connectors.header"), ("D-Sub, D-Shaped Connectors", "connectors.header"),
    ("FFC, FPC (Flat Flexible) Connectors", "connectors.header"), ("Fiber Optic Connectors", "connectors.header"),
    ("Heavy Duty Connectors", "connectors.header"), ("Keystone Connectors", "connectors.modular"), ("LGH Connectors", "connectors.header"),
    ("Memory Connectors", "connectors.card"), ("Modular Connectors", "connectors.modular"),
    ("Modular/Ethernet Connectors (incl. jacks with magnetics)", "connectors.modular", "magjack magnetics: add xfmr_multi:ct if needed"),
    ("Photovoltaic (Solar Panel) Connectors", "connectors.power"), ("Pluggable Connectors", "connectors.header"),
    ("Rectangular Connectors (headers, receptacles, board-to-board, wire-to-board)", "connectors.header"),
    ("Shunts, Jumpers", "connectors.jumper"), ("Sockets for ICs, Transistors", "connectors.header", "socket = pins joined 1:1 with the IC (mate)"),
    ("Solid State Lighting Connectors", "connectors.header"), ("Terminal Blocks", "connectors.header"), ("Terminal Junction Systems", "connectors.header"),
    ("Terminal Strips and Turret Boards", "connectors.header"), ("Terminals", "connectors.header"), ("USB, DVI, HDMI Connectors", "connectors.usb")])
lc("Discrete Semiconductors", [
    ("Current Regulation - Diodes, Transistors", "diodes.crd"), ("Diodes > Bridge Rectifiers", "diodes.bridge"), ("Diodes > Rectifiers", "diodes.rectifier"),
    ("Diodes > RF Diodes", "diodes.signal", "PIN / RF Schottky via diode params"), ("Diodes > Variable Capacitance (Varicaps, Varactors)", "diodes.varactor"),
    ("Diodes > Zener", "diodes.zener"), ("JFETs", "transistors.jfet"), ("Power Driver Modules", "transistors.igbt", "IGBT / MOSFET half-bridge modules: two igbt / nmos parts"),
    ("Thyristors > DIACs, SIDACs", "diodes.thyristor"), ("Thyristors > SCRs", "diodes.thyristor"), ("Thyristors > SCRs - Modules", "diodes.thyristor"),
    ("Thyristors > TRIACs", "diodes.thyristor"), ("Transistors > Bipolar (BJT)", "transistors.bjt"), ("Transistors > FETs, MOSFETs", "transistors.mosfet"),
    ("Transistors > IGBTs", "transistors.igbt"), ("Transistors > Programmable Unijunction", "diodes.thyristor", "PUT approximated by scr"),
    ("Transistors > Special Purpose", "transistors.darr")])
lc("Filters", [("Feed Through, Pass Through Capacitors", "passives.feedthrough")])
lc("Integrated Circuits (ICs)", [
    ("Audio Special Purpose", "audio.amp"),
    ("Clock/Timing > Application Specific Clock/Timing", "timing.clockgen"), ("Clock/Timing > Clock Buffers, Drivers", "timing.clockgen"),
    ("Clock/Timing > Clock Generators, PLLs, Frequency Synthesizers", "timing.clockgen"), ("Clock/Timing > Programmable Timers and Oscillators", "timing.timer"),
    ("Clock/Timing > Real Time Clocks", "timing.rtc"),
    ("Data Acquisition > ADCs/DACs - Special Purpose", "mixed.adc"), ("Data Acquisition > Analog Front End (AFE)", "mixed.adc"),
    ("Data Acquisition > Analog to Digital Converters (ADC)", "mixed.adc"), ("Data Acquisition > Digital Potentiometers", "mixed.digipot"),
    ("Data Acquisition > Digital to Analog Converters (DAC)", "mixed.dac"), ("Data Acquisition > Touch Screen Controllers", "interface.controllers"),
    ("Embedded > Application Specific Microcontrollers", "mcu.mcu"), ("Embedded > CPLDs", "mcu.fpga"), ("Embedded > DSP", "mcu.mcu"),
    ("Embedded > FPGAs", "mcu.fpga"), ("Embedded > FPGAs with Microcontrollers", "mcu.fpga"), ("Embedded > Microcontrollers", "mcu.mcu"),
    ("Embedded > Microcontrollers, Microprocessor, FPGA Modules", "mcu.mcu"), ("Embedded > Microprocessors", "mcu.mcu"), ("Embedded > PLDs", "mcu.fpga"),
    ("Embedded > System On Chip (SoC)", "mcu.mcu"),
    ("Interface > Analog Switches - Special Purpose", "interface.amux"), ("Interface > Analog Switches, Multiplexers, Demultiplexers", "interface.amux"),
    ("Interface > CODECS", "audio.codec"), ("Interface > Controllers", "interface.controllers"), ("Interface > Direct Digital Synthesis (DDS)", "timing.clockgen"),
    ("Interface > Drivers, Receivers, Transceivers", "interface.transceiver"), ("Interface > Encoders, Decoders, Converters", "interface.controllers"),
    ("Interface > Filters - Active", "analog.filter"), ("Interface > I/O Expanders", "interface.controllers"), ("Interface > Interface Controllers", "interface.controllers"),
    ("Interface > Modems - ICs and Modules", "interface.controllers"), ("Interface > Modules", "interface.controllers"),
    ("Interface > Sensor and Detector Interfaces", "interface.controllers"), ("Interface > Sensor, Capacitive Touch", "sensors.touch"),
    ("Interface > Serializers, Deserializers", "interface.controllers"), ("Interface > Signal Buffers, Repeaters, Splitters", "interface.transceiver"),
    ("Interface > Signal Terminators", "passives.rnet"), ("Interface > Specialized", "interface.controllers"), ("Interface > Telecom", "interface.controllers"),
    ("Interface > UARTs", "interface.controllers"), ("Interface > Voice Record and Playback", "audio.codec"),
    ("Linear > Amplifiers", "analog.opamp", "incl. instrumentation (inamp), current sense (csa), audio (audioamp)"),
    ("Linear > Analog Multipliers, Dividers", "analog.mult"), ("Linear > Comparators", "analog.comparator"), ("Linear > Linear Comparators", "analog.comparator"),
    ("Linear > Video Processing", "analog.video"),
    ("Logic > Buffers, Drivers, Receivers, Transceivers", "logic.buffers"), ("Logic > Comparators", "logic.other"), ("Logic > Counters, Dividers", "logic.counters"),
    ("Logic > FIFOs Memory", "logic.other"), ("Logic > Flip Flops", "logic.flipflops"), ("Logic > Gates and Inverters", "logic.gates"),
    ("Logic > Gates and Inverters - Multi-Function, Configurable", "logic.gates"), ("Logic > Latches", "logic.flipflops"), ("Logic > Logic Comparators", "logic.other"),
    ("Logic > Multivibrators", "logic.monostable"), ("Logic > Parity Generators and Checkers", "logic.other"), ("Logic > Shift Registers", "logic.shift"),
    ("Logic > Signal Switches, Multiplexers, Decoders", "logic.mux"), ("Logic > Specialty Logic", "logic.other"),
    ("Logic > Translators, Level Shifters", "logic.translators"), ("Logic > Universal Bus Functions", "logic.buffers"),
    ("Memory > Batteries", "sources.battery"), ("Memory > Configuration PROMs for FPGAs", "mcu.memory"), ("Memory > Controllers", "mcu.memory"),
    ("Memory > Memory", "mcu.memory"), ("Memory > Memory Controllers", "mcu.memory"),
    ("Power Management (PMIC) > AC DC Converters, Offline Switchers", "power.acdc"), ("Power Management (PMIC) > Battery Chargers", "power.charger"),
    ("Power Management (PMIC) > Battery Management", "power.batmgmt"), ("Power Management (PMIC) > Current Regulation/Management", "power.led"),
    ("Power Management (PMIC) > DC DC Switching Controllers", "power.dcdc"), ("Power Management (PMIC) > Display Drivers", "displays.drivers"),
    ("Power Management (PMIC) > Energy Metering", "power.special"), ("Power Management (PMIC) > Full, Half-Bridge (H Bridge) Drivers", "motors.drivers"),
    ("Power Management (PMIC) > Gate Drivers", "power.gatedrv"), ("Power Management (PMIC) > Hot Swap Controllers", "power.loadsw"),
    ("Power Management (PMIC) > Laser Drivers", "power.led"), ("Power Management (PMIC) > LED Drivers", "power.led"),
    ("Power Management (PMIC) > Lighting, Ballast Controllers", "power.led"), ("Power Management (PMIC) > Motor Drivers, Controllers", "motors.drivers"),
    ("Power Management (PMIC) > OR Controllers, Ideal Diodes", "power.loadsw"), ("Power Management (PMIC) > PFC (Power Factor Correction)", "power.acdc"),
    ("Power Management (PMIC) > Power Distribution Switches, Load Drivers", "power.loadsw"), ("Power Management (PMIC) > Power Management - Specialized", "power.special"),
    ("Power Management (PMIC) > Power Over Ethernet (PoE) Controllers", "power.special"),
    ("Power Management (PMIC) > Power Supply Controllers, Monitors", "power.supervisor"), ("Power Management (PMIC) > RMS to DC Converters", "power.special"),
    ("Power Management (PMIC) > Special Purpose Regulators", "power.dcdc"), ("Power Management (PMIC) > Supervisors", "power.supervisor"),
    ("Power Management (PMIC) > Thermal Management", "power.special"), ("Power Management (PMIC) > V/F and F/V Converters", "mixed.pll", "V/F = vco"),
    ("Power Management (PMIC) > Voltage Reference", "analog.vref"), ("Power Management (PMIC) > Voltage Regulators - DC DC Switching Regulators", "power.dcdc"),
    ("Power Management (PMIC) > Voltage Regulators - Linear + Switching", "power.dcdc"),
    ("Power Management (PMIC) > Voltage Regulators - Linear Regulator Controllers", "power.ldo", "external pass transistor + opamp, or reg:ldo"),
    ("Power Management (PMIC) > Voltage Regulators - Linear, Low Drop Out (LDO) Regulators", "power.ldo"),
    ("Specialized ICs", "interface.controllers")])
lc("Isolators", [("Digital Isolators", "interface.isolator"), ("Isolators - Gate Drivers", "power.gatedrv"),
                 ("Optocouplers, Optoisolators > Logic Output Optoisolators", "opto.optocoupler"),
                 ("Optocouplers, Optoisolators > Transistor, Photovoltaic Output Optoisolators", "opto.optocoupler", "photovoltaic (MOSFET driver) output: ssr:photomos"),
                 ("Optocouplers, Optoisolators > Triac, SCR Output Optoisolators", "opto.optocoupler"), ("Special Purpose Isolators", "interface.isolator")])
lc("Measuring & Inspecting", [("Inspecting > Test Points", "connectors.testpoint")])
lc("Motors, Actuators, Solenoids and Drivers", [("Motor Driver Boards, Modules", "motors.drivers"),
                                                ("Motors - AC, DC", "motors.dc", "steppers / servos / BLDC: their own subcategories")])
lc("Optoelectronics", [
    ("Circuit Board Indicators, Arrays, Light Bars, Bar Graphs", "opto.ledarray"), ("Display Backlights", "opto.led"),
    ("Fiber Optic Receivers", "opto.fiber"), ("Fiber Optic Transceiver Modules", "opto.fiber"), ("Fiber Optic Transmitters - Discrete", "opto.led"),
    ("Fiber Optic Transmitters - Drive Circuitry Integrated", "opto.fiber"), ("Incandescent, Neon Lamps", "opto.lamp"), ("Laser Diodes, Modules", "opto.laser"),
    ("LCD, OLED Character and Numeric", "displays.lcd"), ("LCD, OLED, Graphic", "displays.graphic"), ("LED Addressable, Specialty", "opto.addressable"),
    ("LED Character and Numeric", "displays.seg7"), ("LED COBs, Engines, Modules, Strips", "opto.led"), ("LED Color Lighting", "opto.led"),
    ("LED Dot Matrix and Cluster", "displays.matrix"), ("LED Emitters - Infrared, UV, Visible", "opto.led"), ("LED Indication - Discrete", "opto.led"),
    ("LED White Lighting", "opto.led"), ("Panel Indicators, Pilot Lights", "opto.lamp"), ("Vacuum Fluorescent (VFD)", "displays.graphic", "placeholder"),
    ("Xenon Lighting", "opto.lamp", "approximated by lamp:neon (strike / maintain)")])
lc("Passives", [
    ("Capacitors > Aluminum - Polymer Capacitors", "passives.capacitor"), ("Capacitors > Aluminum Electrolytic Capacitors", "passives.capacitor"),
    ("Capacitors > Capacitor Networks, Arrays", "passives.capacitor"), ("Capacitors > Ceramic Capacitors", "passives.capacitor"),
    ("Capacitors > Electric Double Layer Capacitors (EDLC), Supercapacitors", "passives.supercap"), ("Capacitors > Film Capacitors", "passives.capacitor"),
    ("Capacitors > Lithium-ion Capacitors", "passives.supercap"), ("Capacitors > Mica and PTFE Capacitors", "passives.capacitor"),
    ("Capacitors > Motor Start, Motor Run Capacitors (AC)", "passives.capacitor"), ("Capacitors > Niobium Oxide Capacitors", "passives.capacitor"),
    ("Capacitors > Silicon Capacitors", "passives.capacitor"), ("Capacitors > Tantalum - Polymer Capacitors", "passives.capacitor"),
    ("Capacitors > Tantalum Capacitors", "passives.capacitor"), ("Capacitors > Thin Film Capacitors", "passives.capacitor"),
    ("Capacitors > Trimmers, Variable Capacitors", "passives.trimcap"),
    ("Crystals, Oscillators, Resonators > Crystals", "timing.crystal"), ("Crystals, Oscillators, Resonators > Oscillators", "timing.oscillator"),
    ("Crystals, Oscillators, Resonators > Pin Configurable/Selectable Oscillators", "timing.oscillator"),
    ("Crystals, Oscillators, Resonators > Programmable Oscillators", "timing.oscillator"), ("Crystals, Oscillators, Resonators > Resonators", "timing.resonator"),
    ("Crystals, Oscillators, Resonators > VCOs (Voltage Controlled Oscillators)", "timing.oscillator", "xo:vcxo, or the vco block"),
    ("Filters > Ceramic Filters", "rf.filter"), ("Filters > Common Mode Chokes", "passives.cmc"), ("Filters > EMI/RFI Filters (LC, RC Networks)", "passives.feedthrough"),
    ("Filters > Ferrite Beads and Chips", "passives.ferrite"), ("Filters > Monolithic Crystals", "rf.filter"), ("Filters > Power Line Filter Modules", "passives.feedthrough", "or cmc + X/Y caps"),
    ("Filters > RF Filters", "rf.filter"), ("Filters > SAW Filters", "rf.filter"),
    ("Inductors, Coils, Chokes > Adjustable Inductors", "passives.inductor"), ("Inductors, Coils, Chokes > Arrays", "passives.inductor"),
    ("Inductors, Coils, Chokes > Signal Transformers", "passives.transformer"), ("Inductors, Coils, Chokes > Delay Lines", "passives.inductor", "LC ladder of ind + cap"),
    ("Inductors, Coils, Chokes > Fixed Inductors", "passives.inductor"), ("Inductors, Coils, Chokes > Wireless Charging Coils", "passives.inductor", "pair two with xfmr (low k)"),
    ("Potentiometers, Variable Resistors > Adjustable Power Resistor", "passives.pot"), ("Potentiometers, Variable Resistors > Rotary Potentiometers", "passives.pot"),
    ("Potentiometers, Variable Resistors > Rheostats", "passives.pot"), ("Potentiometers, Variable Resistors > Slide Potentiometers", "passives.pot"),
    ("Potentiometers, Variable Resistors > Thumbwheel Potentiometers", "passives.pot"), ("Potentiometers, Variable Resistors > Trimmer Potentiometers", "passives.pot"),
    ("Potentiometers, Variable Resistors > Value Display Potentiometers", "passives.pot"),
    ("Resistors > Chassis Mount Resistors", "passives.resistor"), ("Resistors > Chip Resistor - Surface Mount", "passives.resistor"),
    ("Resistors > Current Sense Resistors", "passives.resistor"), ("Resistors > Resistor Networks, Arrays", "passives.rnet"),
    ("Resistors > Specialized Resistors", "passives.resistor"), ("Resistors > Through Hole Resistors", "passives.resistor")])
lc("Power Supplies - Board Mount", [("AC DC Converters", "power.modules"), ("DC DC Converters", "power.modules"), ("LED Drivers", "power.modules", "constant-current module: psu_module with ilim")])
lc("Relays", [
    ("Automotive Relays", "electromech.relay"), ("Contactors (Electromechanical)", "electromech.relay"), ("Contactors (Solid State)", "electromech.ssr"),
    ("High Frequency (RF) Relays", "electromech.relay"), ("I/O Relay Modules", "electromech.relay"), ("Industrial Relays", "electromech.relay"),
    ("Power Relays, Over 2 Amps", "electromech.relay"), ("Reed Relays", "electromech.reed_relay"), ("Relay Sockets", "connectors.header", "pass-through"),
    ("Safety Relays", "electromech.relay", "force-guided contacts: relay:4pdt"), ("Signal Relays, Up to 2 Amps", "electromech.relay"),
    ("Solid State Relays (SSR)", "electromech.ssr")])
lc("RF and Wireless", [
    ("Attenuators", "rf.attenuator"), ("Balun", "rf.balun"), ("RF Amplifiers", "rf.amp"), ("RF Antennas", "rf.antenna"),
    ("RF Circulators and Isolators", "rf.passive", "placeholder"), ("RF Detectors", "rf.ics"), ("RF Directional Coupler", "rf.passive"),
    ("RF Front End (LNA + PA)", "rf.amp"), ("RF Misc ICs and Modules", "rf.ics"), ("RF Mixers", "rf.ics", "placeholder; mult as an ideal mixer"),
    ("RF Modulators", "rf.ics"), ("RF Multiplexers", "rf.switch"), ("RF Power Controller ICs", "rf.ics"), ("RF Power Dividers/Splitters", "rf.passive"),
    ("RF Receivers", "rf.ics"), ("RF Shields", "connectors.mounting", "mhole:pad tied to GND"), ("RF Switches", "rf.switch"),
    ("RF Transceiver ICs", "rf.ics"), ("RF Transceiver Modules and Modems", "rf.ics"), ("RF Transmitters", "rf.ics"),
    ("RFID Antennas", "rf.antenna"), ("RFID Reader Modules", "rf.ics"), ("RFID, RF Access, Monitoring ICs", "rf.ics")])
lc("Sensors, Transducers", [
    ("Color Sensors", "sensors.light", "chip:i2c_dev (register map)"), ("Current Sensors", "sensors.current"), ("Encoders", "electromech.encoder"),
    ("Float, Level Sensors", "sensors.proximity", "reed-switch floats: sw:reed"), ("Flow Sensors", "sensors.other", "Hall pulse output: hall:switch driven by a vpulse"),
    ("Force Sensors, Load Cells", "sensors.pressure"), ("Gas Sensors", "sensors.gas"), ("Humidity, Moisture Sensors", "sensors.humidity"),
    ("IrDA Transceiver Modules", "opto.irrx"), ("LVDT Transducers", "sensors.other", "xfmr_multi:dual with a moving k"),
    ("Magnetic Sensors > Compass, Magnetic Field (Modules)", "sensors.magnetic"), ("Magnetic Sensors > Linear, Compass (ICs)", "sensors.magnetic"),
    ("Magnetic Sensors > Position, Proximity, Speed (Modules)", "sensors.magnetic"), ("Magnetic Sensors > Switches (Solid State)", "sensors.magnetic"),
    ("Motion Sensors > Accelerometers", "sensors.motion"), ("Motion Sensors > Gyroscopes", "sensors.motion"), ("Motion Sensors > IMUs", "sensors.motion"),
    ("Motion Sensors > Inclinometers", "sensors.motion"), ("Motion Sensors > Optical Motion Sensors", "sensors.motion"),
    ("Motion Sensors > Tilt Switches", "sensors.motion", "sw:spst"), ("Motion Sensors > Vibration Sensors", "sensors.motion", "sw:spst or buzzer:piezo as a sensor"),
    ("Multifunction", "sensors.other"),
    ("Optical Sensors > Ambient Light, IR, UV Sensors", "sensors.light"), ("Optical Sensors > Camera Modules", "sensors.other"),
    ("Optical Sensors > Distance Measuring", "sensors.proximity"), ("Optical Sensors > Image Sensors, Camera", "sensors.other"),
    ("Optical Sensors > Photo Detectors - CdS Cells", "sensors.light"), ("Optical Sensors > Photo Detectors - Logic Output", "opto.photodetector"),
    ("Optical Sensors > Photo Detectors - Remote Receiver", "opto.irrx"), ("Optical Sensors > Photodiodes", "opto.photodetector"),
    ("Optical Sensors > Photointerrupters - Slot Type - Logic Output", "opto.interrupter"),
    ("Optical Sensors > Photointerrupters - Slot Type - Transistor Output", "opto.interrupter"),
    ("Optical Sensors > Photonics - Counters, Detectors, SPCM", "sensors.other"), ("Optical Sensors > Phototransistors", "opto.photodetector"),
    ("Optical Sensors > Reflective - Analog Output", "opto.interrupter"), ("Optical Sensors > Reflective - Logic Output", "opto.interrupter"),
    ("Particle, Dust Sensors", "sensors.gas"), ("Photoresistors", "sensors.light"), ("Position Sensors > Angle, Linear Position Measuring", "sensors.position"),
    ("Pressure Sensors, Transducers", "sensors.pressure"), ("Proximity Sensors", "sensors.proximity"), ("Sensor, Transducer Amplifiers", "analog.inamp"),
    ("Shock Sensors", "sensors.motion"), ("Solar Cells", "sources.solar"), ("Specialized Sensors", "sensors.other"), ("Strain Gauges", "sensors.pressure"),
    ("Temperature Sensors > Analog and Digital Output", "sensors.temperature"), ("Temperature Sensors > NTC Thermistors", "sensors.temperature"),
    ("Temperature Sensors > PTC Thermistors", "sensors.temperature"), ("Temperature Sensors > RTD (Resistance Temperature Detector)", "sensors.temperature"),
    ("Temperature Sensors > Thermocouples, Temperature Probes", "sensors.temperature"),
    ("Temperature Sensors > Thermostats - Mechanical", "protection.thermal", "fuse:thermostat (self-resetting)"),
    ("Temperature Sensors > Thermostats - Solid State", "sensors.temperature", "asensor:temp + comparator, or hall-style digital out"),
    ("Touch Sensors", "sensors.touch"), ("Ultrasonic Receivers, Transmitters", "sensors.proximity", "transducer element: buzzer:piezo")])
lc("Switches", [
    ("Cable Pull Switches", "electromech.switch"), ("Configurable Switch Components", "electromech.switch"), ("DIP Switches", "electromech.dip"),
    ("Disconnect Switch Components", "electromech.switch"), ("Emergency Stop (E-Stop) Switches", "electromech.pushbutton", "sw:push_nc latching"),
    ("Interlock Switches", "electromech.switch"), ("Keylock Switches", "electromech.switch"), ("Limit Switches", "electromech.micro"),
    ("Magnetic, Reed Switches", "electromech.reed"), ("Metal Dome Pot", "electromech.pushbutton"), ("Navigation Switches, Joystick", "electromech.pushbutton", "one push_no per direction; analog joystick = two pots"),
    ("Pushbutton Switches", "electromech.pushbutton"), ("Pushbutton Switches - Hall Effect", "sensors.magnetic"), ("Rocker Switches", "electromech.switch"),
    ("Rotary Switches", "electromech.rotary"), ("Selector Switches", "electromech.rotary"), ("Slide Switches", "electromech.switch"),
    ("Tactile Switches", "electromech.pushbutton"), ("Thumbwheel Switches", "electromech.rotary", "BCD thumbwheel: dip4 driven by position"),
    ("Toggle Switches", "electromech.switch")])
lc("Transformers", [("Audio Transformers", "passives.transformer"), ("Current Sense Transformers", "passives.transformer"),
                    ("Isolation Transformers and Autotransformers, Step Up, Step Down", "passives.transformer"), ("Power Transformers", "passives.transformer"),
                    ("Pulse Transformers", "passives.transformer"), ("Specialty Transformers", "passives.transformer"),
                    ("Switching Converter, SMPS Transformers", "passives.transformer")])
lc("(schematic-only items, no LCSC category)", [("Mounting holes", "connectors.mounting"), ("Fiducials", "connectors.mounting"), ("Net ties", "connectors.jumper"),
                                                 ("Net labels and power flags", "measure.label"), ("Probes", "measure.probe")])

EXCLUDED = [
    "Battery > Battery Product Accessories", "Boxes, Enclosures, Racks (all)", "Cable Assemblies (all)", "Cables, Wires (all)", "Cables, Wires - Management (all)",
    "Capacitors > Accessories", "Circuit Protection > Circuit breaker / protection accessories", "Computer Equipment (all)",
    "Connectors > accessories, backshells, hoods, jackscrews, faceplates (third level)", "Connectors > Patchbay, Jack Panel Accessories",
    "Development Boards, Kits, Programmers (all)", "Embedded Computers (all)", "Fans, Blowers, Thermal Management (heat sinks, pads, heaters)",
    "Fans, Thermal Management, HVAC (fans as finished units, heat sinks; a fan on a PCB connector is dcmotor:fan)", "Finished Cable Assemblies", "Hardware, Fasteners, Accessories (all)",
    "Industrial Automation and Controls (finished industrial units)", "Kits (all)", "Labels, Signs, Barriers, Identification", "Lighting (work lights)",
    "Line Protection, Distribution, Backups", "Maintenance, Repair & Operations (duplicates of other branches; schematic items mapped there)",
    "Maker/DIY, Educational", "Material Handling", "Measuring & Inspecting (instruments; Test Points mapped)", "Memory - Modules, Cards", "Motors > Accessories, VFDs",
    "Networking Solutions", "Office Supplies", "Optoelectronics > Lenses, Light Pipes, Reflectors, Spacers, Accessories, Fiber Optic Attenuators",
    "Passives > Magnetics components (bobbins, cores)", "Passives > Resistor Kits, Cable Ferrites, Scale Dials, crystal accessories and programmers",
    "Power Supplies - External/Internal (Off-Board)", "Prototyping, Fabrication Products", "Relays > Accessories, I/O Relay Module Racks",
    "Resistors > Accessories", "RF and Wireless > RF Accessories, RFI/EMI gaskets and absorbers, RFID tags, SIM cards, finished RF units", "Safety Products",
    "Sensors > Magnets, sensor cables and accessories, finished occupancy units", "Soldering, Desoldering, Rework Products", "Switches > Accessories, boots, caps",
    "Tapes, Adhesives, Materials", "Temporary (uncategorised)", "Test and Measurement", "Tools", "Tools & Consumables",
]

# ------------------------------------------------------------------ build


def subs_index():
    idx = {}
    for f in F:
        for s in f["subs"]:
            idx[f"{f['id']}.{s['id']}"] = (f, s)
    return idx


def part_type(p):
    return p.split(":")[0]


def check():
    idx = subs_index()
    bad = [(k, v[0]) for k, v in L.items() if v[0] not in idx]
    assert not bad, bad
    for f in F:
        for s in f["subs"]:
            for p in s["parts"]:
                t = part_type(p)
                assert t in ENGINE or t in DEVICES_MD or t in EXT, (f["id"], s["id"], p)
    return idx


def sub_level(s):
    order = ["exact", "behavioural", "pass-through", "placeholder"]
    levels = ["behavioural" if p in FUNCTIONAL else level(part_type(p)) for p in s["parts"]]
    return min(levels, key=order.index)


# New variants (DEVICES_EXT) of types the engine already has: the variant itself is still "spec".
NEW_VARIANTS = set("""fuse:fast fuse:slow fuse:breaker fuse:thermal fuse:thermostat cap:ceramic cap:polarized cap:tantalum cap:polymer cap:film
cap:supercap cap:trimmer cap:safety_x cap:safety_y diode:tvs_bi diode:switching diode:fast npn:prebias pot:log pot:rlog pot:trimmer
pot:slide pot:rheostat battery:liion battery:lifepo4 battery:nimh battery:alkaline battery:coin battery:leadacid led:laser ind:power
ind:rf ind:adjustable""".split())


def part_in_engine(p):
    return part_type(p) in ENGINE and p not in NEW_VARIANTS


def sub_status(s):
    sts = [status(part_type(p)) for p in s["parts"]]
    if any(part_in_engine(p) for p in s["parts"]):
        return "engine"
    if all(x != "missing" for x in sts):
        return "spec"
    return "missing"


def build_json(idx):
    fams = []
    for f in F:
        fams.append(OrderedDict([
            ("id", f["id"]), ("label", f["label"]), ("summary", f["summary"]),
            ("subcategories", [OrderedDict([
                ("id", s["id"]), ("label", s["label"]),
                ("parts", [OrderedDict([("type", part_type(p))] + ([("variant", p.split(":", 1)[1])] if ":" in p else [])) for p in s["parts"]]),
                ("hotkey", s["hotkey"].lstrip("~") or None), ("hotkey_suggested", s["hotkey"].startswith("~") or None),
                ("models", s["models"]), ("templates", s["templates"]),
                ("lcsc", [k for k, v in L.items() if v[0] == f"{f['id']}.{s['id']}"]),
                ("level", sub_level(s)), ("status", sub_status(s)),
            ] + ([("note", s["note"])] if s["note"] else [])) for s in f["subs"]]),
        ]))
    lcsc = OrderedDict((k, OrderedDict([("category", v[0])] + ([("note", v[1])] if v[1] else []))) for k, v in L.items())
    return OrderedDict([
        ("taxonomy", 1),
        ("generated_by", "parts/templates/ext/_src/build_taxonomy.py"),
        ("doc", "docs/CATEGORIES.md"),
        ("families", fams),
        ("lcsc", lcsc),
    ])


def md_parts(s):
    return ", ".join(f"`{p}`" for p in s["parts"])


def build_categories_md():
    out = ["# Part categories (shared taxonomy)", "",
           "One taxonomy for the library tree, examples, `.bspart` templates, the LCSC mapping and the importers. "
           "Generated with `docs/PART_COVERAGE.md` and `ui/public/catalog/taxonomy.json` by `python parts/templates/ext/_src/build_taxonomy.py`; edit the script, not this file.", "",
           "- **Order** follows what a designer reaches for: passives and sources first, then semiconductors, ICs by function, electromechanical, then board items.",
           "- Every subcategory names the device **type** and **variant** (`type:variant`, see `docs/DEVICES.md` / `docs/DEVICES_EXT.md`) its parts use. The first entry is the subcategory's **draft part**: the one placed by the hotkey or by clicking the subcategory, simulating with Basic-tier defaults.",
           "- **Hotkey**: draft-part keys already in `docs/HOTKEYS.md` are shown plain; *italic* keys are only suggestions.",
           "- **Models** lists the model-catalog kinds (`ui/public/catalog/categories.json`) shown under the subcategory; **Templates** the `parts/templates` wizard templates.",
           "- Families with ids: " + ", ".join(f"`{f['id']}`" for f in F) + ". The `family` field of `EXT_BASE` in `ui/src/editor/symbols/ext-pins.ts` uses these ids.", ""]
    for n, f in enumerate(F, 1):
        out += [f"## {n}. {f['label']} (`{f['id']}`)", "", f"{f['summary'][0].upper() + f['summary'][1:]}.", "",
                "| subcategory | id | parts (draft first) | hotkey | models / templates |", "|---|---|---|---|---|"]
        for s in f["subs"]:
            hk = s["hotkey"]
            hk = f"*{hk[1:]}*" if hk.startswith("~") else (f"`{hk}`" if hk else "")
            mt = ", ".join(s["models"] + [f"tpl:{t}" for t in s["templates"]])
            label = s["label"] + (f" ({s['note']})" if s["note"] else "")
            out.append(f"| {label} | `{f['id']}.{s['id']}` | {md_parts(s)} | {hk} | {mt} |")
        out.append("")
    out += ["## Importer and LCSC mapping", "",
            "Every LCSC category that appears on schematics maps to exactly one subcategory id above; the full list is in `docs/PART_COVERAGE.md` and in `taxonomy.json` (`lcsc` object: LCSC path → category id). "
            "Importers use it to pick a draft type for a part from its LCSC / EasyEDA category, then refine with `docs/PINOUTS.md` (pin-name based detection).", ""]
    return "\n".join(out) + "\n"


def build_coverage_md(idx):
    rows = []
    covered = 0
    levels = {}
    statuses = {}
    for k, (dest, note) in L.items():
        f, s = idx[dest]
        lv, st = sub_level(s), sub_status(s)
        covered += 1
        levels[lv] = levels.get(lv, 0) + 1
        statuses[st] = statuses.get(st, 0) + 1
        rows.append(f"| {k} | `{dest}` | {md_parts(s)} | {st} | {lv} | {note} |")
    total = len(L)
    types = set(part_type(p) for f in F for s in f["subs"] for p in s["parts"])
    eng = sorted(t for t in types if t in ENGINE)
    spec = sorted(t for t in types if t not in ENGINE)
    out = ["# Part coverage: LCSC categories → BetterSPICE types", "",
           "Generated by `python parts/templates/ext/_src/build_taxonomy.py` (with `docs/CATEGORIES.md` and `ui/public/catalog/taxonomy.json`). "
           "Source: the LCSC \"All Categories\" tree (lcsc.com/products, surveyed 2026-10-18, about 60 top-level and 500 second-level categories).", "",
           "## Summary", "",
           f"- Schematic-relevant LCSC categories (plus five schematic-only items): **{total}**.",
           f"- Mapped to a type with a model or an explicit no-physics part: **{covered} / {total} = {100 * covered // total} %**. No category is left without a part.",
           "- By simulation level of the subcategory's best part: " + ", ".join(f"{k} {v}" for k, v in sorted(levels.items())) + ".",
           "- By status: " + ", ".join(f"{k} {v}" for k, v in sorted(statuses.items())) + " (\"engine\" = at least one of the mapped types runs in `crates/bs-engine` today; \"spec\" = contract written in DEVICES.md / DEVICES_EXT.md, engine work by AG9).",
           f"- Device types used by the taxonomy: {len(types)} ({len(eng)} in the engine now, {len(spec)} specified and waiting for the engine).", "",
           "Levels: **exact** = built from ngspice-exact primitives; **behavioural** = engine state / event model; **pass-through** = no physics, pins are plain nets; **placeholder** = supply current + high-impedance pins only until a model is assigned (see DEVICES_EXT.md §0.2).", "",
           "Excluded (not schematic symbols): " + "; ".join(EXCLUDED) + ".", "",
           "## Matrix", "",
           "| LCSC category | our category | types / variants | status | simulation level | notes |", "|---|---|---|---|---|---|"]
    out += rows
    out += ["", "## Types waiting for the engine", "", ", ".join(f"`{t}`" for t in spec), "",
            "## What is still approximate", "",
            "- **Placeholders** (no functional model yet): FPGAs / CPLDs, RAM and other memories (the 24Cxx EEPROM, W25Qxx flash and DS1307 / DS3231 RTC variants are functional), RF transceivers and modules, codecs, Ethernet bridges (the CH340C USB-UART bridge is functional: its USB side is the Console), camera / image sensors, digital (I2C / SPI) sensors, display controllers. They load their supplies and present realistic pins; protocol-level models are future work (an MCU can already drive them through `mcu` code).",
            "- **Approximations**: programmable unijunction (via `scr`), xenon flash lamps (via `lamp:neon`), LVDT (via `xfmr_multi`), RF circulators / couplers / splitters (placeholder), mixers (`mult` as ideal mixer), thumbwheel BCD switches (`sw:dip4`).",
            ""]
    return "\n".join(out) + "\n", covered, total


def main():
    idx = check()
    js = build_json(idx)
    p = os.path.join(ROOT, "ui", "public", "catalog")
    os.makedirs(p, exist_ok=True)
    with open(os.path.join(p, "taxonomy.json"), "w", encoding="utf-8") as fh:
        json.dump(js, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    with open(os.path.join(ROOT, "docs", "CATEGORIES.md"), "w", encoding="utf-8") as fh:
        fh.write(build_categories_md())
    md, c, t = build_coverage_md(idx)
    with open(os.path.join(ROOT, "docs", "PART_COVERAGE.md"), "w", encoding="utf-8") as fh:
        fh.write(md)
    nsub = sum(len(f["subs"]) for f in F)
    print(f"{len(F)} families, {nsub} subcategories, LCSC coverage {c}/{t}")


if __name__ == "__main__":
    main()
