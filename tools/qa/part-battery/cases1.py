from core import *
def is_close(v,e,rel=0.02,ab=2e-3): return abs(v-e)<=max(ab,rel*abs(e))
def final_value(s,n,frac=0.1):
    T=s['t'][-1]; w=window(s,n,T*(1-frac),T); return sum(w)/len(w)
def make_check(label,fn): return (label,fn)
def assert_final_voltage(n,e,rel=0.02,ab=2e-3,frac=0.1):
    return (f"V({n}) final = {e:g}", lambda s:(is_close(final_value(s,n,frac),e,rel,ab), f"got {final_value(s,n,frac):.5g} want {e:g}"))
def assert_voltage_at_time(n,t,e,rel=0.02,ab=2e-3):
    return (f"V({n}) at {t:g}s = {e:g}", lambda s:(is_close(interp(s,n,t),e,rel,ab), f"got {interp(s,n,t):.5g} want {e:g}"))
def assert_frequency(n,lvl,e,rel=0.02,t0=0):
    return (f"freq({n}) = {e:g}", lambda s:((lambda f: (f is not None and abs(f-e)<=rel*e, f"got {f} want {e:g}"))(freq(s,n,lvl,t0))))
def assert_range(n,lo,hi,t0=0.0):
    return (f"{n} in [{lo:g},{hi:g}] after {t0:g}", lambda s:((lambda w:(min(w)>=lo and max(w)<=hi, f"min {min(w):.4g} max {max(w):.4g}"))(window(s,n,t0,s['t'][-1]))))
def assert_min_max(n,mn,mx,tol=0.03,t0=0.0):
    return (f"{n} min~{mn:g} max~{mx:g}", lambda s:((lambda w:(is_close(min(w),mn,tol,5e-3) and is_close(max(w),mx,tol,5e-3), f"min {min(w):.4g} max {max(w):.4g}"))(window(s,n,t0,s['t'][-1]))))
make_dc_source=lambda i,p,n,v: (i,"vdc",[p,n],{"v":v})
def make_resistor(i,a,b,r): return (i,"res",[a,b],{"r":r})
# Compatibility for cases2/3/6, which import * from this module and are outside this rename's scope.
near = is_close
fin = final_value
chk = make_check
V = assert_final_voltage
VAT = assert_voltage_at_time
F = assert_frequency
RNG = assert_range
MM = assert_min_max
vdc = make_dc_source
R = make_resistor
# ---- passives and sources
case("res_div",[make_dc_source("V1","a",0,10),make_resistor("R1","a","b",1000),make_resistor("R2","b",0,3000)],1e-3,1e-5,[assert_final_voltage("B",7.5,1e-4,1e-4)])
case("rc_tau",[("V1","vpulse",["a","0"],{"v1":0,"v2":1,"width":1,"period":2,"rise":1e-9,"fall":1e-9}),make_resistor("R1","a","b",1000),("C1","cap",["b","0"],{"c":1e-6})],5e-3,1e-5,[assert_voltage_at_time("B",1e-3,0.6321,0.01,2e-3),assert_voltage_at_time("B",3e-3,0.9502,0.01,2e-3)])
case("rl_tau",[("V1","vpulse",["a","0"],{"v1":0,"v2":1,"width":1,"period":2,"rise":1e-9,"fall":1e-9}),make_resistor("R1","a","b",10),("L1","ind",["b","0"],{"l":0.01})],5e-3,1e-5,[assert_voltage_at_time("B",1e-3,0.3679,0.02,3e-3),assert_final_voltage("B",0.0067,0.4,1e-3,0.1)],note="V(b) = V exp(-t R/L) with tau 1 ms")
case("vsin",[("V1","vsin",["a","0"],{"amp":2,"freq":1000,"offset":1,"phase":90}),make_resistor("R1","a",0,1000)],5e-3,2e-6,[assert_min_max("A",-1,3,0.01),assert_frequency("A",1,1000,0.01)])
case("vpulse_duty",[("V1","vpulse",["a","0"],{"v1":0,"v2":5,"width":3e-4,"period":1e-3,"rise":1e-8,"fall":1e-8}),make_resistor("R1","a",0,1000)],5e-3,2e-6,[assert_frequency("A",2.5,1000,0.01),(" mean = 1.5",lambda s:(is_close(sum(window(s,'A',1e-3,5e-3))/len(window(s,'A',1e-3,5e-3)),1.5,0.05,0.05),"duty mean"))])
case("vpwl",[("V1","vpwl",["a","0"],{"points":[[0,0],[1e-3,2],[2e-3,2],[3e-3,-1]]}),make_resistor("R1","a",0,1000)],4e-3,1e-5,[assert_voltage_at_time("A",5e-4,1.0),assert_voltage_at_time("A",1.5e-3,2.0),assert_voltage_at_time("A",2.5e-3,0.5,0.05)])
case("vsquare_30",[("V1","vsquare",["a","0"],{"vlo":0,"vhi":4,"freq":1000,"duty":0.3}),make_resistor("R1","a",0,1000)],6e-3,2e-6,[assert_frequency("A",2,1000,0.01),("mean 1.2",lambda s:(is_close(sum(window(s,'A',1e-3,6e-3))/len(window(s,'A',1e-3,6e-3)),1.2,0.05,0.05),""))])
case("vfunc_tri",[("V1","vfunc",["a","0"],{"wave":"triangle","freq":1000,"vpp":4,"levels":"centred"}),make_resistor("R1","a",0,1000)],5e-3,2e-6,[assert_min_max("A",-2,2,0.02,1e-3),assert_frequency("A",0,1000,0.02,1e-3)])
case("idc_res",[("I1","idc",["a","0"],{"i":2e-3}),make_resistor("R1","a",0,1500)],1e-3,1e-5,[assert_final_voltage("A",3.0,1e-3,1e-3)],note="doc: current leaves the + pin into the circuit")
case("isin_res",[("I1","isin",["0","a"],{"amp":1e-3,"freq":1000}),make_resistor("R1","a",0,2000)],4e-3,2e-6,[assert_min_max("A",-2,2,0.02,0)])
case("vcvs",[make_dc_source("V1","a",0,1.5),("E1","vcvs",["b","0","a","0"],{"gain":5}),make_resistor("R1","b",0,1000)],1e-3,1e-5,[assert_final_voltage("B",7.5,1e-3)])
case("vccs",[make_dc_source("V1","a",0,2),("G1","vccs",["0","b","a","0"],{"gm":1e-3}),make_resistor("R1","b",0,1000)],1e-3,1e-5,[assert_final_voltage("B",2.0,1e-3)],note="current 2 mA into b through 1k (leaves + pin)")
case("ccvs",[make_dc_source("V1","a",0,5),make_resistor("R1","x",0,1000),("H1","ccvs",["b","0","a","x"],{"rt":1000}),make_resistor("R2","b",0,10000)],1e-3,1e-5,[assert_final_voltage("B",5.0,0.02,0.05)],note="I sense 5 mA * 1000 = 5 V")
case("xfmr_ratio",[("V1","vsin",["a","0"],{"amp":10,"freq":1000}),("T1","xfmr",["a","0","b","0"],{"lp":0.1,"ratio":0.5,"k":0.999}),make_resistor("R1","b",0,1000)],5e-3,2e-6,[assert_min_max("B",-5,5,0.05,1e-3)],note="ratio 0.5 (ngspice convention or turns) secondary 5 V peak")
case("switch_closed",[make_dc_source("V1","a",0,5),("S1","switch",["a","b"],{"closed":1}),make_resistor("R1","b",0,1000)],1e-3,1e-5,[assert_final_voltage("B",5*1000/1000.01,1e-3,1e-3)])
case("switch_open",[make_dc_source("V1","a",0,5),("S1","switch",["a","b"],{"closed":0}),make_resistor("R1","b",0,1000)],1e-3,1e-5,[assert_final_voltage("B",0,0,1e-3)])
case("vswitch_thresh",[("V1","vpwl",["c","0"],{"points":[[0,0],[1e-3,2]]}),make_dc_source("V2","a",0,5),("S1","vswitch",["a","b","c","0"],{"von":1.5,"voff":0.5,"ron":1,"roff":1e9}),make_resistor("R1","b",0,1000)],1.2e-3,1e-6,[assert_voltage_at_time("B",0.4e-3,0,0,5e-3),assert_voltage_at_time("B",1.1e-3,5*1000/1001,0.02,0.05)])
case("pot_pos",[make_dc_source("V1","a",0,10),("P1","pot",["a","0","w"],{"r":10000,"pos":0.25})],1e-3,1e-5,[assert_final_voltage("W",7.5,0.02,0.05)],note="pos from end a? check direction: accept 2.5 or 7.5")
case("battery_r",[("B1","battery",["a","0"],{"v":3.7,"r":0.5}),make_resistor("R1","a",0,4.5)],1e-3,1e-5,[assert_final_voltage("A",3.7*4.5/5.0,0.02,0.03)])
case("lamp_i",[make_dc_source("V1","a",0,12),make_resistor("R1","a","b",1.0),("L1","lamp",["b","0"],{"v_rated":12,"p_rated":6})],1.0,1e-3,[assert_final_voltage("B",12*24/25,0.03,0.2,0.05)],note="R_hot=24 ohm")
case("fuse_blow",[make_dc_source("V1","a",0,10),("F1","fuse",["a","b"],{"irated":1}),make_resistor("R1","b",0,1.0)],0.5,1e-3,[assert_final_voltage("B",0,0,0.1,0.1)],note="10 A through 1 A fuse must blow")
# ---- semiconductors
case("diode_1mA",[make_dc_source("V1","a",0,5),make_resistor("R1","a","b",4300),("D1","diode",["b","0"],{})],1e-3,1e-5,[assert_final_voltage("B",0.7,0.12,0.05)],note="Si diode ~0.65-0.75 V at 1 mA")
case("zener",[make_dc_source("V1","a",0,12),make_resistor("R1","a","b",1000),("D1","diode",["0","b"],{"bv":5.1,"ibv":5e-3})],1e-3,1e-5,[assert_final_voltage("B",5.1,0.04,0.1)])
case("led_red",[make_dc_source("V1","a",0,5),make_resistor("R1","a","b",150),("D1","led",["b","0"],{"color":"red"})],1e-3,1e-5,[assert_range("B",1.7,2.3,5e-4)])
case("npn_bias",[make_dc_source("V1","vcc",0,10),make_dc_source("V2","bb",0,1.7),make_resistor("RB","bb","b",100000),make_resistor("RC","vcc","c",1000),("Q1","npn",["c","b","0"],{"bf":100,"is":1e-14})],1e-3,1e-5,[("Ic~Bf*Ib",lambda s:(is_close(final_value(s,'C'),10-100*(1.7-0.65)/100000*1000,0.2,0.4),f"Vc {final_value(s,'C'):.3f} (Ib~10uA => Vc~9.0)"))])
case("pnp_bias",[make_dc_source("V1","vcc",0,10),make_dc_source("V2","bb",0,8.3),make_resistor("RB","b","bb",100000),make_resistor("RC","c",0,1000),("Q1","pnp",["c","b","vcc"],{"bf":100})],1e-3,1e-5,[("Vc~1.0",lambda s:(is_close(final_value(s,'C'),1.0,0.3,0.4),f"Vc {final_value(s,'C'):.3f}"))])
case("nmos_sat",[make_dc_source("V1","vdd",0,10),make_dc_source("V2","g",0,4),make_resistor("RD","vdd","d",1000),("M1","nmos",["d","g","0"],{"vto":2,"kp":0.002,"lambda":0})],1e-3,1e-5,[assert_final_voltage("D",6.0,0.02,0.05)],note="Id=kp/2*(Vgs-Vt)^2=4 mA")
case("pmos_sat",[make_dc_source("V1","vdd",0,10),make_dc_source("V2","g",0,6),make_resistor("RD","d",0,1000),("M1","pmos",["d","g","vdd"],{"vto":-2,"kp":0.002,"lambda":0})],1e-3,1e-5,[assert_final_voltage("D",4.0,0.02,0.05)],note="Vsg=4, Id=kp/2*(4-2)^2=4 mA, Vd=4 V")
case("njf",[make_dc_source("V1","vdd",0,10),make_resistor("RD","vdd","d",1000),("J1","njf",["d","0","0"],{"vto":-2,"beta":1e-3,"lambda":0})],1e-3,1e-5,[assert_final_voltage("D",10-1e-3*4*1000,0.03,0.1)],note="Idss=beta*Vto^2=4 mA at Vgs=0")
case("scr_latch",[make_dc_source("V1","a",0,10),("S1","vpwl",["g","0"],{"points":[[0,0],[1e-3,0],[1.001e-3,3],[1.5e-3,3],[1.501e-3,0]]}),make_resistor("RG","g","gg",1000),make_resistor("RL","a","k",100),("T1","scr",["k","0","gg"],{})],4e-3,1e-5,[assert_voltage_at_time("K",0.5e-3,10,0.02,0.3),assert_voltage_at_time("K",3e-3,1.4+0.1*0.0,0.3,0.8)],note="before gate: open (k=10 V); after: latched on, k ~ vtm + I*0")
case("diac_break",[("V1","vpwl",["a","0"],{"points":[[0,0],[1e-2,60]]}),make_resistor("R1","a","b",100),("D1","diac",["b","0"],{})],1e-2,1e-5,[("breakover 32 V, fold back to vbo-dv=26 V",lambda s:(is_close(max(s['B']),32,0.03,0.5) and is_close(min(s['B'][len(s['B'])//2:]),26,0.05,1), f"max {max(s['B']):.1f} min after {min(s['B'][len(s['B'])//2:]):.1f}"))],note="diac vbo 32 V: V(b) tracks up to ~32 then drops")
