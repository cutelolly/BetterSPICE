//! The sections of the circuit report, one function each. They read the finished analyses in `Ctx` and return HTML with
//! inline vector SVG plots (no scripts, no images except the schematic picture).

use std::collections::BTreeSet;

use bs_engine::measure::{MeasureDef, MeasureResult};
use bs_engine::tolerance::Mode;
use bs_engine::{Circuit, Diag};

use crate::html::esc;
use crate::measure::{margins, Margins};
use crate::plot::{bars, chart, histogram, Axes, Hist, Mark, Trace};
use crate::report::{b64, device_note, model_source, param_text, safe_svg, section_title, Lang, Probe};
use crate::report_html::*;
use crate::report_run::*;

const COLORS: [&str; 6] = ["var(--tr1)", "var(--tr2)", "var(--tr3)", "var(--tr4)", "var(--tr5)", "var(--tr6)"];
const W: f64 = 820.0;

/// A figure the solver cannot resolve (below its own tolerances) is zero: "-1.96e-16 W" is rounding, not a measurement.
fn nz(x: f64, floor: f64) -> f64 {
    if x.abs() < floor {
        0.0
    } else {
        x
    }
}
const V_FLOOR: f64 = 1e-9;
const I_FLOOR: f64 = 1e-12;
const P_FLOOR: f64 = 1e-12;

fn col(i: usize) -> &'static str {
    COLORS[i % COLORS.len()]
}

fn sec(id: &str, title: &str, body: &str) -> String {
    format!("<section class=\"sec\" id=\"{id}\"><h2>{}</h2>{body}</section>\n", esc(title))
}

fn plot(svg: String, caption: &str) -> String {
    format!("<div class=\"plot\">{svg}{}</div>", if caption.is_empty() { String::new() } else { format!("<div class=\"cap\">{}</div>", esc(caption)) })
}

fn legend(items: &[(&str, String, bool)]) -> String {
    let mut s = String::from("<div class=\"lgd\">");
    for (c, l, dashed) in items {
        s.push_str(&format!("<span><i style=\"border-top:2px {} {c}\"></i>{}</span>", if *dashed { "dashed" } else { "solid" }, esc(l)));
    }
    s.push_str("</div>");
    s
}

fn msgs(cx: &Ctx, id: &str) -> String {
    let lang = cx.lang();
    cx.msgs.get(id).map(|v| v.iter().map(|m| if m.failed { failed(&m.what, &m.why, lang) } else { not_run(&m.what, &m.why, lang) }).collect::<String>()).unwrap_or_default()
}

fn all_diags<'b>(cx: &'b Ctx) -> Vec<&'b Diag> {
    let mut seen = BTreeSet::new();
    cx.pre_diags.iter().chain(cx.run_diags.iter()).filter(|d| seen.insert((d.code.clone(), d.message.clone()))).collect()
}

const STRESS: [&str; 4] = ["W_OVER_POWER", "W_OVER_VOLTAGE", "W_OVER_CURRENT", "W_DIODE_ACROSS_SOURCE"];

// ------------------------------------------------------------------------------------------------ summary

pub fn meas_table(rows: &[(&MeasureDef, Option<&MeasureResult>, &str)], with_source: bool, lang: Lang) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let mut t = String::from("<table>");
    let mut cols = vec![lang.t("Measurement", "测量"), lang.t("Kind", "类型"), lang.t(">Value", ">数值"), lang.t("Limits", "限值")];
    if with_source {
        cols.push(lang.t("Read from", "读取自"));
    }
    cols.push(lang.t("Verdict", "结论"));
    t.push_str(&th(&cols));
    for (d, r, on) in rows {
        let unit = r.map(|r| r.unit.as_str()).unwrap_or("");
        let value = r.map(measure_value).unwrap_or_else(|| "\u{2013}".into());
        let pass = r.map(|r| r.pass).unwrap_or_else(|| if d.min.is_some() || d.max.is_some() { Some(false) } else { None });
        let note = r.and_then(|r| r.note.as_deref()).filter(|_| r.is_some_and(|r| r.value.is_none())).map(|n| format!("<div class=\"sub\">{}</div>", esc(n))).unwrap_or_default();
        t.push_str(&format!(
            "<tr><td>{}{note}</td><td>{}</td><td class=\"n\">{}</td><td>{}</td>{}<td>{}</td></tr>",
            esc(&d.name),
            esc(&d.kind),
            value,
            esc(&limits_text(d.min, d.max, unit, lang)),
            if with_source { format!("<td class=\"sub\">{}</td>", esc(on)) } else { String::new() },
            if r.is_none() { format!("<span class=\"na\">{}</span>", lang.t("not run", "未运行")) } else { verdict_cell(pass, lang).to_string() }
        ));
    }
    t.push_str("</table>");
    t
}

fn summary(cx: &Ctx) -> String {
    let lang = cx.lang();
    let (ev, nv) = crate::versions();
    let nv = if nv.starts_with("ngspice not found") {
        lang.t("not installed here, so no live comparison with ngspice", "此处未安装 ngspice，无法进行实时对比").to_string()
    } else {
        nv
    };
    let mut b = String::new();
    b.push_str(&format!("<h1>{}</h1>", esc(&cx.title)));
    if !cx.c.file.description.is_empty() {
        b.push_str(&format!("<p>{}</p>", esc(&cx.c.file.description)));
    }
    let included: Vec<&str> = crate::report::SECTIONS.iter().filter(|(id, _)| cx.o.wants(id)).map(|(id, _)| section_title(id, lang)).collect();
    let n_parts = cx.c.parts.iter().filter(|p| p.kind != "gnd").count();
    let n_nets = cx.c.nets.len().saturating_sub(1);
    let engine = if lang.is_zh() {
        format!("内置，积分方法 {}", cx.method_name())
    } else {
        format!("built-in, integration {}", cx.method_name())
    };
    let count = if lang.is_zh() {
        format!("{} 个元件，{} 个网络", n_parts, n_nets)
    } else {
        format!("{} parts, {} nets", n_parts, n_nets)
    };
    b.push_str(&format!(
        "<div class=\"kv\"><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div><div>{}</div></div>",
        lang.t("circuit file", "电路文件"),
        esc(&cx.file),
        lang.t("generated", "生成时间"),
        now_utc(),
        "BetterSPICE",
        esc(&ev),
        lang.t("engine", "引擎"),
        engine,
        lang.t("ngspice reference", "ngspice 参考"),
        esc(&nv),
        lang.t("parts and nets", "元件与网络"),
        count,
        lang.t("sections", "栏目"),
        esc(&included.join(", "))
    ));
    // verdicts
    let mut v = String::new();
    // 1. measurements
    let n = cx.meas.len();
    let done: Vec<&MeasRow> = cx.meas.iter().filter(|m| m.result.is_some()).collect();
    let fails: Vec<&str> = done.iter().filter(|m| m.result.as_ref().is_some_and(|r| r.pass == Some(false))).map(|m| m.def.name.as_str()).collect();
    let limited = done.iter().filter(|m| m.result.as_ref().is_some_and(|r| r.pass.is_some())).count();
    v.push_str(&if n == 0 {
        verdict_tile(lang.t("Measurements", "测量"), "na", lang.t("No named measurements", "没有命名测量"), lang.t("Define some in the Measure panel to get limits and a verdict here.", "请在“测量”面板中定义测量，才能在此给出限值和结论。"))
    } else if !fails.is_empty() {
        let text = if lang.is_zh() {
            format!("{} / {} 项测量失败", fails.len(), n)
        } else {
            format!("{} of {} measurements fail", fails.len(), n)
        };
        verdict_tile(lang.t("Measurements", "测量"), "fail", &text, &fails.join(", "))
    } else if done.len() < n {
        let text = if lang.is_zh() {
            format!("{} / {} 项测量可读取", done.len(), n)
        } else {
            format!("{} of {} measurements could be read", done.len(), n)
        };
        verdict_tile(lang.t("Measurements", "测量"), "warn", &text, lang.t("The others need an analysis that was not run.", "其余测量需要一项尚未运行的分析。"))
    } else if limited == 0 {
        let text = if lang.is_zh() {
            if n == 1 { "1 项测量，没有限值".to_string() } else { format!("{n} 项测量，均无限值") }
        } else if n == 1 {
            "1 measurement, without limits".to_string()
        } else {
            format!("{n} measurements, none with limits")
        };
        verdict_tile(lang.t("Measurements", "测量"), "na", &text, lang.t("Without a limit a measurement cannot fail.", "没有限值的测量无法判定为失败。"))
    } else {
        let head = if lang.is_zh() {
            if limited == 1 { "带限值的测量通过".to_string() } else { format!("全部 {limited} 项带限值的测量均通过") }
        } else if limited == 1 {
            "The measurement with limits passes".to_string()
        } else {
            format!("All {limited} measurements with limits pass")
        };
        let detail = if lang.is_zh() {
            format!("{limited} / {n} 项设有限值。")
        } else {
            format!("{limited} of {n} {} limits.", if limited == 1 { "has" } else { "have" })
        };
        verdict_tile(lang.t("Measurements", "测量"), "pass", &head, &detail)
    });
    // 2. tolerance
    v.push_str(&match &cx.tol {
        Some(t) => match t.rep.yield_pct {
            Some(y) => {
                let runs = t.rep.runs.len();
                let state = if y >= 100.0 { "pass" } else if y >= 95.0 { "warn" } else { "fail" };
                let detail = if lang.is_zh() {
                    format!(
                        "{} 次{}运行{}{}",
                        runs,
                        if t.rep.mode == Mode::Mc { "蒙特卡洛" } else { "最坏情况" },
                        if t.rep.mode == Mode::Mc { format!("，种子 {}", t.seed) } else { String::new() },
                        if t.rep.failed_runs > 0 { format!("，{} 次运行失败", t.rep.failed_runs) } else { String::new() }
                    )
                } else {
                    format!("{} {} runs{}{}", runs, if t.rep.mode == Mode::Mc { "Monte Carlo" } else { "worst case" }, if t.rep.mode == Mode::Mc { format!(", seed {}", t.seed) } else { String::new() }, if t.rep.failed_runs > 0 { format!(", {} failed to run", t.rep.failed_runs) } else { String::new() })
                };
                verdict_tile(lang.t("Tolerance yield", "容差良率"), state, &format!("{}{}", lang.t("Yield ", "良率 "), pct(y)), &detail)
            }
            None => verdict_tile(lang.t("Tolerance yield", "容差良率"), "na", lang.t("No limits to judge by", "没有可用于判定的限值"), lang.t("The tolerance runs have no measurement with a min or max limit.", "容差运行中没有设置最小或最大限值的测量。")),
        },
        None => verdict_tile(lang.t("Tolerance yield", "容差良率"), "na", lang.t("Tolerance not run", "容差分析未运行"), lang.t("Run a tolerance analysis, or ask for run what is missing, to get a yield.", "请运行容差分析，或勾选“运行缺失项”，以获得良率。")),
    });
    // 3. overstress
    let stress: Vec<&Diag> = all_diags(cx).into_iter().filter(|d| STRESS.contains(&d.code.as_str())).collect();
    let rated = (0..cx.c.parts.len()).filter(|&i| ["prated", "vwork", "iwork", "ifmax", "vrmax", "vmax", "imax", "pmax"].iter().any(|k| bs_engine::stress::rating(cx.c, i, k).is_some())).count();
    v.push_str(&if cx.op.is_none() && cx.tran.is_none() {
        verdict_tile(lang.t("Overstress", "过应力"), "na", lang.t("Not checked", "未检查"), lang.t("No operating point or transient was available.", "没有可用的工作点或瞬态结果。"))
    } else if stress.is_empty() {
        verdict_tile(lang.t("Overstress", "过应力"), "pass", lang.t("No overstress", "无过应力"), &if rated == 0 {
            lang.t("No part has a rating set, so only a diode across a source can warn.", "没有元件设置额定值，因此只有跨接在电源两端的二极管会给出警告。").to_string()
        } else if lang.is_zh() {
            format!("已检查 {rated} 个设有额定值的元件。")
        } else {
            format!("{rated} parts with ratings were checked.")
        })
    } else {
        let mut parts: Vec<String> = stress.iter().flat_map(|d| d.parts.iter().cloned()).collect();
        parts.sort();
        parts.dedup();
        let text = if lang.is_zh() {
            format!("{} 条过应力警告", stress.len())
        } else {
            format!("{} overstress {}", stress.len(), if stress.len() == 1 { "warning" } else { "warnings" })
        };
        verdict_tile(lang.t("Overstress", "过应力"), "fail", &text, &parts.join(", "))
    });
    // 4. convergence
    let aids: Vec<&Diag> = all_diags(cx).into_iter().filter(|d| d.code == "W_CONVERGENCE_AIDS").collect();
    v.push_str(&if aids.is_empty() {
        verdict_tile(lang.t("Convergence", "收敛"), "pass", lang.t("No convergence aids needed", "无需收敛辅助"), lang.t("Every run converged with the settings as saved.", "所有运行都在保存的设置下收敛。"))
    } else {
        let text = if lang.is_zh() {
            format!("使用过收敛辅助（{} 次）", aids.len())
        } else {
            format!("Convergence aids were needed ({})", aids.len())
        };
        verdict_tile(lang.t("Convergence", "收敛"), "warn", &text, lang.t("See Diagnostics and run notes for what was changed.", "改动了什么，见“诊断与运行记录”。"))
    });
    b.push_str(&format!("<h3>{}</h3><div class=\"verdicts\">{v}</div>", lang.t("Verdicts", "结论")));
    // measurement table
    b.push_str(&format!("<h3>{}</h3>", lang.t("Named measurements", "命名测量")));
    if cx.meas.is_empty() {
        b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("This circuit has no saved measurements.", "此电路没有保存的测量。")));
    } else {
        let rows: Vec<(&MeasureDef, Option<&MeasureResult>, &str)> = cx.meas.iter().map(|m| (&m.def, m.result.as_ref(), m.on)).collect();
        b.push_str(&meas_table(&rows, true, lang));
    }
    // what ran
    let mut ran = vec![];
    if cx.op.is_some() {
        ran.push(lang.t("operating point", "工作点").to_string());
    }
    if let Some(t) = &cx.tran {
        ran.push(if lang.is_zh() { format!("瞬态至 {}", q(t.stop, "s")) } else { format!("transient to {}", q(t.stop, "s")) });
    }
    if cx.ac.is_some() {
        ran.push(lang.t("AC sweep", "交流扫描").into());
    }
    if cx.dc.is_some() {
        ran.push(lang.t("DC sweep", "直流扫描").into());
    }
    if cx.step.is_some() {
        ran.push(lang.t("parameter step", "参数步进").into());
    }
    if cx.tol.is_some() {
        ran.push(lang.t("tolerance", "容差").into());
    }
    if cx.fft.is_some() {
        ran.push(lang.t("spectrum", "频谱").into());
    }
    let ran_text = if ran.is_empty() { lang.t("none", "无").to_string() } else { esc(&ran.join(", ")) };
    b.push_str(&format!("<p class=\"sub\">{}{}.</p>", lang.t("Analyses in this report: ", "本报告包含的分析："), ran_text));
    format!("<section class=\"sec\" id=\"summary\">{b}</section>\n")
}

pub fn now_utc() -> String {
    crate::html::now_utc()
}

// ------------------------------------------------------------------------------------------------ schematic and parts

fn primary_value(kind: &str, p: &serde_json::Map<String, serde_json::Value>) -> String {
    let (key, unit) = match kind {
        "res" | "pot" => ("r", "\u{3a9}"),
        "cap" => ("c", "F"),
        "ind" => ("l", "H"),
        "vdc" | "battery" => ("v", "V"),
        "idc" => ("i", "A"),
        _ => return "\u{2013}".into(),
    };
    p.get(key).and_then(|v| v.as_f64()).map(|x| q(x, unit)).unwrap_or_else(|| "\u{2013}".into())
}

fn rating_text(c: &Circuit, i: usize, lang: Lang) -> String {
    let mut v = vec![];
    for (k, unit) in [("prated", "W"), ("pmax", "W"), ("vwork", "V"), ("vmax", "V"), ("vrmax", "V"), ("iwork", "A"), ("ifmax", "A"), ("imax", "A")] {
        if let Some(r) = bs_engine::stress::rating(c, i, k) {
            v.push(format!("{} {}", rating_word(k, lang), q(r, unit)));
        }
    }
    if v.is_empty() {
        "\u{2013}".into()
    } else {
        v.join(", ")
    }
}

fn rating_word(k: &str, lang: Lang) -> &'static str {
    match k {
        "prated" | "pmax" => lang.t("power", "功率"),
        "vwork" => lang.t("working", "工作"),
        "vmax" => lang.t("max", "最大"),
        "vrmax" => lang.t("reverse", "反向"),
        "iwork" => lang.t("rated", "额定"),
        "ifmax" => lang.t("forward", "正向"),
        _ => lang.t("max", "最大"),
    }
}

fn parts(cx: &Ctx) -> String {
    let o = cx.o;
    let lang = cx.lang();
    let mut b = String::new();
    if let Some(svg) = o.schematic_svg.as_ref().and_then(|s| safe_svg(s)) {
        b.push_str(&format!("<h3>{}</h3><div class=\"schsvg\">{svg}</div>", lang.t("Schematic", "原理图")));
    } else if let Some(png) = &o.schematic_png {
        let alt = if lang.is_zh() { format!("{} 的原理图", cx.title) } else { format!("schematic of {}", cx.title) };
        b.push_str(&format!("<h3>{}</h3><img class=\"sch\" alt=\"{}\" src=\"data:image/png;base64,{}\">", lang.t("Schematic", "原理图"), esc(&alt), b64(png)));
    }
    let tols = bs_engine::tolerance::tol_parts(cx.c);
    b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Part list", "元件清单")));
    let cols = vec![lang.t("Part", "元件"), lang.t("Type", "类型"), lang.t(">Value", ">数值"), lang.t("Tolerance", "容差"), lang.t("Model", "模型"), lang.t("Source of the model", "模型来源"), lang.t("Ratings", "额定值"), lang.t("Other parameters", "其他参数")];
    b.push_str(&th(&cols));
    for (i, p) in cx.c.parts.iter().enumerate() {
        if p.kind == "gnd" {
            continue;
        }
        let tol = match tols.iter().find(|t| t.id == p.id) {
            Some(t) => format!("{}{}", tol_text(t), if t.explicit { "" } else { lang.t(" (default)", "（默认）") }),
            None => "\u{2013}".into(),
        };
        let vendor = ["lib", "file", "subckt"].iter().any(|k| matches!(p.p.get(*k), Some(serde_json::Value::String(s)) if !s.is_empty()));
        let model = if vendor { lang.t("Vendor model", "厂商模型") } else { lang.t("Generic", "通用") };
        let other: Vec<String> = p.p.iter().filter(|(k, _)| !matches!(k.as_str(), "r" | "c" | "l" | "v" | "i" | "tol" | "tolDist" | "lib" | "file" | "subckt" | "code")).map(|(k, v)| format!("{k} = {}", param_text(v))).collect();
        b.push_str(&format!(
            "<tr><td>{}</td><td>{}{}</td><td class=\"n\">{}</td><td>{}</td><td>{}</td><td class=\"sub\">{}</td><td class=\"sub\">{}</td><td class=\"sub\">{}</td></tr>",
            esc(&p.id),
            esc(&p.kind),
            p.variant.as_deref().map(|v| format!(" ({})", esc(v))).unwrap_or_default(),
            primary_value(&p.kind, &p.p),
            tol,
            model,
            esc(&model_source(&p.kind, &p.p, lang)),
            esc(&rating_text(cx.c, i, lang)),
            if other.is_empty() { "\u{2013}".into() } else { esc(&other.join(", ")) }
        ));
    }
    // bypassed parts stay on the list, marked: the simulation leaves them out (circuit.rs take_bypassed)
    for by in &cx.c.bypassed {
        let how = if by.mode == bs_engine::circuit::BYPASS_SHORT {
            lang.t("Bypassed (short): a wire between its two pins in the simulation", "已旁路（短接）：仿真中两引脚之间为导线")
        } else {
            lang.t("Bypassed (open): left out of the simulation", "已旁路（断路）：仿真中不包含该元件")
        };
        b.push_str(&format!("<tr><td>{}</td><td>{}</td><td colspan=\"6\">{how}</td></tr>", esc(&by.id), esc(&by.kind)));
    }
    b.push_str("</table>");
    b.push_str(&format!("<p class=\"sub\">{}</p>", esc(&device_note(lang))));
    // operating point against ratings
    b.push_str(&format!("<h3>{}</h3>", lang.t("Operating point against ratings", "工作点与额定值对照")));
    match &cx.op {
        Some(op) => {
            let lines = bs_engine::stress::rating_lines_op(cx.c, op);
            let peaks = cx.tran.as_ref().map(|t| bs_engine::stress::rating_lines_waves(cx.c, &t.w)).unwrap_or_default();
            let with_peaks = cx.tran.is_some();
            if lines.is_empty() {
                b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("No part has a rating set, so there is nothing to compare. Set a rating in the part's properties to get a margin here.", "没有元件设置额定值，因此无从对照。在元件属性中设置额定值即可在此得到裕量。")));
            } else {
                b.push_str("<table>");
                let mut cols = vec![lang.t("Part", "元件"), lang.t("Quantity", "物理量"), lang.t(">At the operating point", ">工作点处"), lang.t(">Rating", ">额定值"), lang.t(">Margin", ">裕量")];
                if with_peaks {
                    cols.extend([lang.t(">Peak in the transient", ">瞬态峰值"), lang.t(">Margin at the peak", ">峰值处裕量")]);
                }
                cols.push(lang.t("Verdict", "结论"));
                b.push_str(&th(&cols));
                let margin = |v: f64, r: f64| (r - v) / r * 100.0;
                for l in &lines {
                    let m_op = margin(l.value, l.rating);
                    let pk = peaks.iter().find(|x| x.part == l.part && x.what == l.what && x.unit == l.unit);
                    let m_pk = pk.map(|x| margin(x.value, x.rating));
                    let worst = m_pk.map(|m| m.min(m_op)).unwrap_or(m_op);
                    let (cls, word) = if worst < 0.0 {
                        ("fail", lang.t("OVER", "超限"))
                    } else if worst < 20.0 {
                        ("warn", lang.t("LOW MARGIN", "裕量偏低"))
                    } else {
                        ("pass", lang.t("OK", "正常"))
                    };
                    let floor = if l.unit == "V" { V_FLOOR } else { I_FLOOR };
                    b.push_str(&format!(
                        "<tr><td>{}</td><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td>",
                        esc(&l.part),
                        l.what,
                        q(nz(l.value, floor), l.unit),
                        q(l.rating, l.unit),
                        pct(m_op)
                    ));
                    if with_peaks {
                        match pk {
                            Some(x) => b.push_str(&format!("<td class=\"n\">{}</td><td class=\"n\">{}</td>", q(nz(x.value, floor), l.unit), pct(margin(x.value, x.rating)))),
                            None => b.push_str("<td class=\"n\">\u{2013}</td><td class=\"n\">\u{2013}</td>"),
                        }
                    }
                    b.push_str(&format!("<td><span class=\"{cls}\">{word}</span></td></tr>"));
                }
                b.push_str(&format!(
                    "</table><p class=\"sub\">{}</p>",
                    lang.t(
                        "Margin is the rating minus the figure, as a percent of the rating. The peak is the largest voltage or current in the transient, and for power the largest average over 1 percent of the run. The verdict follows the smaller margin.",
                        "裕量 =（额定值 − 实际值）/ 额定值，以百分比表示。峰值取瞬态中的最大电压或电流；对功率则取运行时间 1% 窗口内的最大平均值。结论按两者中较小的裕量判定。"
                    )
                ));
            }
            b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Operating point of each part", "各元件工作点")));
            b.push_str(&th(&[lang.t("Part", "元件"), lang.t(">Voltage across", ">两端电压"), lang.t(">Current (into pin 1)", ">电流（流入引脚 1）"), lang.t(">Power absorbed", ">吸收功率")]));
            for (i, p) in cx.c.parts.iter().enumerate() {
                if p.kind == "gnd" || p.nets.len() < 2 {
                    continue;
                }
                let node = |n: usize| if n == 0 { 0.0 } else { op.node_v.get(n).copied().unwrap_or(f64::NAN) };
                let v = node(p.nets[0]) - node(p.nets[p.nets.len() - 1]);
                let i0 = op.pin_i.get(i).and_then(|v| v.first()).copied().unwrap_or(0.0);
                let pw = op.power.get(i).copied().unwrap_or(0.0);
                b.push_str(&format!("<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>", esc(&p.id), q(nz(v, V_FLOOR), "V"), q(nz(i0, I_FLOOR), "A"), q(nz(pw, P_FLOOR), "W")));
            }
            b.push_str("</table>");
        }
        None => b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("No operating point is available. See the diagnostics.", "没有可用的工作点。请参见诊断。"))),
    }
    sec("parts", section_title("parts", lang), &b)
}

// ------------------------------------------------------------------------------------------------ transient

fn wave_plot(title: &str, x: &[f64], y: &[f64], unit: &str, x_unit: &str, color: &str, reference: Option<(&[f64], &[f64], &str)>, lang: Lang) -> String {
    let (dx, dy) = crate::compare::decimate(x, &[y], 700);
    let mut traces = vec![];
    let rd;
    if let Some((rx, ry, _)) = reference {
        rd = crate::compare::decimate(rx, &[ry], 700);
        traces.push(Trace { x: &rd.0, y: &rd.1[0], color: "var(--muted)", dashed: true, width: 1.4, label: lang.t("reference", "参考") });
    }
    traces.push(Trace { x: &dx, y: &dy[0], color, dashed: false, width: 1.8, label: if reference.is_some() { title } else { "" } });
    let svg = chart(&traces, &Axes { x_unit, y_unit: unit, title, width: W, height: 250.0, ..Axes::default() });
    let cap = reference.map(|r| if lang.is_zh() { format!("虚线：保留的参考运行，{}。", r.2) } else { format!("Dashed: the kept reference run, {}.", r.2) }).unwrap_or_default();
    plot(svg, &cap)
}

fn reference_for<'a>(cx: &'a Ctx, kinds: &[&str], names: &[&str]) -> Option<(&'a [f64], &'a [f64], &'a str)> {
    let r = cx.o.reference.as_ref().filter(|r| kinds.contains(&r.kind.as_str()))?;
    r.series.iter().find(|(n, _)| names.iter().any(|x| x.eq_ignore_ascii_case(n))).map(|(_, v)| (r.x.as_slice(), v.as_slice(), r.label.as_str()))
}

fn stats_row(label: &str, unit: &str, m: &crate::measure::Measurements) -> String {
    format!(
        "<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>",
        esc(label),
        q(m.min, unit),
        q(m.max, unit),
        q(nz(m.mean, 1e-6 * m.max.abs().max(m.min.abs())), unit),
        q(m.rms, unit),
        q(m.pp, unit),
        opt(m.freq, "Hz"),
        m.duty.map(|d| pct(100.0 * d)).unwrap_or_else(|| "\u{2013}".into()),
        opt(m.rise, "s"),
        opt(m.fall, "s"),
        q(m.ripple, unit)
    )
}

fn tran(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "tran");
    let Some(t) = &cx.tran else {
        return sec("tran", section_title("tran", lang), &b);
    };
    let summary = if lang.is_zh() {
        format!("0 至 {}，最大步长 {}，积分方法 {}。保留 {} 个数据点。", q(t.stop, "s"), q(t.max_step, "s"), cx.method_name(), t.w.t.len())
    } else {
        format!("0 to {}, maximum step {}, integration {}. {} points kept.", q(t.stop, "s"), q(t.max_step, "s"), cx.method_name(), t.w.t.len())
    };
    b.push_str(&format!("<p class=\"sub\">{summary}</p>"));
    if cx.probes.is_empty() {
        b.push_str(&format!("<div class=\"note notrun\">{}</div>", lang.t("The circuit has no probes. Place probes to get waveforms and statistics here.", "此电路没有探针。放置探针后即可在此获得波形和统计。")));
    }
    let mut rows = String::new();
    let mut plots = String::new();
    for (k, p) in cx.probes.iter().enumerate() {
        let Some(y) = crate::report::probe_values(&t.w, p) else {
            let text = if lang.is_zh() { format!("无波形（结果中没有 {}）", p.plus) } else { format!("no waveform ({} is not in the results)", p.plus) };
            rows.push_str(&format!("<tr><td>{}</td><td colspan=\"10\" class=\"fail\">{}</td></tr>", esc(&p.label), esc(&text)));
            continue;
        };
        let m = crate::measure::measure(&t.w.t, &y);
        rows.push_str(&stats_row(&p.label, p.unit, &m));
        let refr = reference_for(cx, &["tran"], &[&p.label, &p.plus]);
        plots.push_str(&wave_plot(&p.label, &t.w.t, &y, p.unit, "s", col(k), refr, lang));
    }
    if cx.o.reference.as_ref().is_some_and(|r| r.kind == "tran") && !plots.contains("reference") && !(lang.is_zh() && plots.contains(">参考<")) {
        b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("A transient reference was kept, but none of its signals match a probe in this circuit.", "已保留瞬态参考运行，但其信号与本电路的任何探针都不匹配。")));
    }
    b.push_str(&plots);

    if !rows.is_empty() {
        b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Statistics per signal", "各信号统计")));
        b.push_str(&th(&[lang.t("Signal", "信号"), lang.t(">Min", ">最小"), lang.t(">Max", ">最大"), lang.t(">Mean", ">平均值"), lang.t(">RMS", ">有效值"), lang.t(">Peak to peak", ">峰峰值"), lang.t(">Frequency", ">频率"), lang.t(">Duty", ">占空比"), lang.t(">Rise 10-90 %", ">上升 10–90 %"), lang.t(">Fall 90-10 %", ">下降 90–10 %"), lang.t(">Ripple", ">纹波")]));
        b.push_str(&rows);
        b.push_str(&format!(
            "</table><p class=\"sub\">{}</p>",
            lang.t(
                "Mean and RMS are time weighted. Frequency and duty come from mid-level crossings over the last periods. Ripple is the peak to peak value over the last period, or the last 10 % of the run when the signal is not periodic. Rise and fall are the last full edge of the whole swing.",
                "平均值和有效值按时间加权。频率和占空比取自最近若干个周期的中值穿越。纹波为最近一个周期的峰峰值；信号非周期时取运行最后 10% 的峰峰值。上升和下降取整个摆幅的最后一次完整边沿。"
            )
        ));
    }
    let mrows: Vec<(&MeasureDef, Option<&MeasureResult>, &str)> = cx.meas.iter().filter(|m| m.on == "transient" || (lang.is_zh() && m.on == "瞬态")).map(|m| (&m.def, m.result.as_ref(), m.on)).collect();
    if !mrows.is_empty() {
        b.push_str(&format!("<h3>{}</h3>", lang.t("Named measurements", "命名测量")));
        b.push_str(&meas_table(&mrows, false, lang));
    }
    sec("tran", section_title("tran", lang), &b)
}

// ------------------------------------------------------------------------------------------------ AC

fn loop_gain(cx: &Ctx, m: &Margins) -> bool {
    cx.defs.iter().any(|d| matches!(d.kind.as_str(), "phase_margin" | "gain_margin" | "ugf")) || cx.c.file.sim.ac.as_ref().and_then(|a| a.extra.get("loop")).and_then(|v| v.as_bool()).unwrap_or(false) || (m.dc_gain_db > 20.0 && m.f_gain_cross.is_some())
}

fn ac(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "ac");
    let Some(a) = &cx.ac else {
        return sec("ac", section_title("ac", lang), &b);
    };
    let r = &a.r;
    let intro = if lang.is_zh() {
        format!("在 {} 上施加 1 V 小信号激励，{} 至 {}，每十倍频程 {} 个点。", esc(&a.s.source), q(a.s.fstart, "Hz"), q(a.s.fstop, "Hz"), a.s.ppd)
    } else {
        format!("1 V small-signal stimulus on {}, {} to {}, {} points per decade.", esc(&a.s.source), q(a.s.fstart, "Hz"), q(a.s.fstop, "Hz"), a.s.ppd)
    };
    b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    let vprobes: Vec<&Probe> = cx.probes.iter().filter(|p| p.unit == "V" && p.minus.is_none() && p.plus != "0").collect();
    let names: Vec<(String, String)> = if vprobes.is_empty() { r.series.iter().take(3).map(|s| (s.name.clone(), s.name.clone())).collect() } else { vprobes.iter().map(|p| (p.label.clone(), p.plus.clone())).collect() };
    let mut rows = String::new();
    let mut plots = String::new();
    let mut any_loop = false;
    let mut shown: Vec<(String, String, Margins)> = vec![];
    let mut stimulus: Vec<String> = vec![];
    for (k, (label, sname)) in names.iter().enumerate() {
        let Some(s) = r.get(sname) else { continue };
        let mut local = String::new();
        // the stimulus itself reads 0 dB and 0 degrees at every frequency: a row in the table, no plot
        let stim = s.mag_db.iter().all(|v| v.abs() < 1e-6) && s.phase_deg.iter().all(|v| v.abs() < 1e-6);
        let m = margins(&r.f, &s.mag_db, &s.phase_deg);
        let lp = loop_gain(cx, &m);
        any_loop |= lp;
        let mut marks: Vec<Mark> = vec![];
        let lo_l = m.f_low_3db.map(|f| if lang.is_zh() { format!("-3 dB 位于 {}", q(f, "Hz")) } else { format!("-3 dB at {}", q(f, "Hz")) });
        let hi_l = m.f_high_3db.map(|f| if lang.is_zh() { format!("-3 dB 位于 {}", q(f, "Hz")) } else { format!("-3 dB at {}", q(f, "Hz")) });
        let x_l = m.f_gain_cross.map(|f| if lang.is_zh() { format!("0 dB 位于 {}", q(f, "Hz")) } else { format!("0 dB at {}", q(f, "Hz")) });
        let pc_l = m.f_phase_cross.map(|f| if lang.is_zh() { format!("-180\u{b0} 位于 {}", q(f, "Hz")) } else { format!("-180\u{b0} at {}", q(f, "Hz")) });
        if let (Some(f), Some(l)) = (m.f_low_3db, lo_l.as_deref()) {
            marks.push(Mark { vertical: true, value: f, label: l, color: "var(--warn)" });
        }
        if let (Some(f), Some(l)) = (m.f_high_3db, hi_l.as_deref()) {
            marks.push(Mark { vertical: true, value: f, label: l, color: "var(--warn)" });
        }
        marks.push(Mark { vertical: false, value: m.peak_db - 3.0, label: lang.t("peak minus 3 dB", "峰值减 3 dB"), color: "var(--warn)" });
        if lp {
            if let (Some(f), Some(l)) = (m.f_gain_cross, x_l.as_deref()) {
                marks.push(Mark { vertical: true, value: f, label: l, color: "var(--info)" });
            }
        }
        let refr = reference_for(cx, &["ac"], &[label, sname]);
        let mut traces = vec![];
        let rd;
        if let Some((rx, ry, _)) = refr {
            rd = crate::compare::decimate(rx, &[ry], 700);
            traces.push(Trace { x: &rd.0, y: &rd.1[0], color: "var(--muted)", dashed: true, width: 1.4, label: lang.t("reference", "参考") });
        }
        traces.push(Trace { x: &r.f, y: &s.mag_db, color: col(k), dashed: false, width: 1.8, label: if refr.is_some() { label } else { "" } });
        let t_mag = if lang.is_zh() { format!("{label} 增益") } else { format!("{label} gain") };
        let t_ph = if lang.is_zh() { format!("{label} 相位") } else { format!("{label} phase") };
        let cap = refr.map(|r| if lang.is_zh() { format!("虚线：保留的参考运行，{}。", r.2) } else { format!("Dashed: the kept reference run, {}.", r.2) }).unwrap_or_default();
        local.push_str(&plot(chart(&traces, &Axes { log_x: true, x_unit: "Hz", y_unit: "dB", title: &t_mag, width: W, height: 250.0, marks: &marks, ..Axes::default() }), &cap));
        let mut pm: Vec<Mark> = vec![];
        if lp {
            if let (Some(f), Some(l)) = (m.f_gain_cross, x_l.as_deref()) {
                pm.push(Mark { vertical: true, value: f, label: l, color: "var(--info)" });
            }
            if let (Some(f), Some(l)) = (m.f_phase_cross, pc_l.as_deref()) {
                pm.push(Mark { vertical: true, value: f, label: l, color: "var(--warn)" });
            }
            pm.push(Mark { vertical: false, value: -180.0, label: "-180\u{b0}", color: "var(--warn)" });
        }
        local.push_str(&plot(chart(&[Trace { x: &r.f, y: &m.phase_unwrapped, color: "var(--tr4)", dashed: false, width: 1.8, label: "" }], &Axes { log_x: true, x_unit: "Hz", y_unit: "\u{b0}", title: &t_ph, width: W, height: 200.0, marks: &pm, ..Axes::default() }), ""));
        rows.push_str(&(label.clone(), lp, m.dc_gain_db, m.peak_db, m.f_peak, m.f_low_3db, m.f_high_3db, m.f_gain_cross, m.phase_margin, m.f_phase_cross, m.gain_margin).into_row(lang));
        shown.push((label.clone(), sname.clone(), m));
        if stim {
            stimulus.push(label.clone());
        } else {
            plots.push_str(&local);
        }
    }
    b.push_str(&plots);
    if !stimulus.is_empty() {
        let text = if lang.is_zh() {
            format!("{} 是交流激励本身（每个频率上均为 0 dB、0°），因此未绘制。", esc(&stimulus.join(", ")))
        } else {
            format!("{} {} the AC stimulus itself (0 dB and 0 degrees at every frequency) and {} not plotted.", esc(&stimulus.join(", ")), if stimulus.len() == 1 { "is" } else { "are" }, if stimulus.len() == 1 { "is" } else { "are" })
        };
        b.push_str(&format!("<p class=\"sub\">{text}</p>"));
    }
    b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Gain and bandwidth", "增益与带宽")));
    b.push_str(&th(&[
        lang.t("Signal", "信号"),
        lang.t(">Gain at start", ">起始增益"),
        lang.t(">Peak gain", ">峰值增益"),
        lang.t(">-3 dB band", ">-3 dB 带宽"),
        lang.t("Loop gain", "环路增益"),
        lang.t(">0 dB crossing", ">0 dB 穿越"),
        lang.t(">Phase margin", ">相位裕量"),
        lang.t(">-180\u{b0} crossing", ">-180\u{b0} 穿越"),
        lang.t(">Gain margin", ">增益裕量"),
    ]));
    b.push_str(&rows);
    b.push_str("</table>");
    if any_loop {
        b.push_str(&format!(
            "<p class=\"sub\">{}</p>",
            lang.t(
                "Rows marked yes are read as a loop gain: the response has a high gain at the start and crosses 0 dB, or a margin measurement is defined, or the AC setup says loop. Phase margin is 180 degrees plus the phase at the 0 dB crossing. Gain margin is minus the gain where the phase crosses -180 degrees.",
                "标记为“是”的行按环路增益解读：响应起始增益较高并穿越 0 dB，或定义了裕量测量，或交流设置标明了环路。相位裕量 = 180° + 0 dB 穿越处的相位；增益裕量 = 相位穿越 -180° 处增益的相反数。"
            )
        ));
    } else {
        b.push_str(&format!(
            "<p class=\"sub\">{}</p>",
            lang.t(
                "None of these responses is read as a loop gain, so no phase or gain margin is given. To get margins, break the loop at the AC source or define a phase margin measurement.",
                "这些响应均未按环路增益解读，因此不给出相位或增益裕量。要获得裕量，请在交流源处断开环路，或定义一个相位裕量测量。"
            )
        ));
    }
    // gain at named frequencies: the saved AC measurements, then each decade
    let mrows: Vec<(&MeasureDef, Option<&MeasureResult>, &str)> = cx.meas.iter().filter(|m| m.on == "AC" || (lang.is_zh() && m.on == "交流")).map(|m| (&m.def, m.result.as_ref(), m.on)).collect();
    if !mrows.is_empty() {
        b.push_str(&format!("<h3>{}</h3>", lang.t("Named measurements", "命名测量")));
        b.push_str(&meas_table(&mrows, false, lang));
    }
    if !shown.is_empty() {
        let mut fs = vec![];
        let mut f = 10f64.powf(a.s.fstart.max(1e-12).log10().ceil());
        while f <= a.s.fstop * 1.0000001 && fs.len() < 10 {
            fs.push(f);
            f *= 10.0;
        }
        for d in cx.defs.iter().filter(|d| (d.kind == "gain" || d.kind == "phase") && d.at.is_some()) {
            if let Some(f) = d.at {
                if !fs.iter().any(|x| (x / f - 1.0).abs() < 1e-9) && f >= a.s.fstart && f <= a.s.fstop {
                    fs.push(f);
                }
            }
        }
        fs.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
        let sh: Vec<&(String, String, Margins)> = shown.iter().take(3).collect();
        b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Gain at chosen frequencies", "指定频率处的增益")));
        let mut head = vec![lang.t("Frequency", "频率").to_string()];
        for s in &sh {
            head.push(if lang.is_zh() { format!(">{} 增益", s.0) } else { format!(">{} gain", s.0) });
            head.push(if lang.is_zh() { format!(">{} 相位", s.0) } else { format!(">{} phase", s.0) });
        }
        b.push_str(&th(&head.iter().map(|s| s.as_str()).collect::<Vec<_>>()));
        for f in fs {
            b.push_str(&format!("<tr><td>{}</td>", q(f, "Hz")));
            for s in &sh {
                let ev = |kind: &str| {
                    let d = MeasureDef { name: kind.into(), kind: kind.into(), signal: s.1.clone(), at: Some(f), ..Default::default() };
                    bs_engine::measure::eval(&d, &bs_engine::measure::Data::Ac(&a.r)).value
                };
                b.push_str(&format!("<td class=\"n\">{}</td><td class=\"n\">{}</td>", ev("gain").map(|v| plain(v, "dB")).unwrap_or_else(|| "\u{2013}".into()), ev("phase").map(|v| plain(v, "deg")).unwrap_or_else(|| "\u{2013}".into())));
            }
            b.push_str("</tr>");
        }
        b.push_str("</table>");
    }
    sec("ac", section_title("ac", lang), &b)
}

trait IntoRow {
    fn into_row(self, lang: Lang) -> String;
}
type MarginRow = (String, bool, f64, f64, f64, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>);
impl IntoRow for MarginRow {
    fn into_row(self, lang: Lang) -> String {
        let (label, lp, dc, peak, f_peak, lo, hi, cross, pm, pc, gm) = self;
        let band = match (lo, hi) {
            (Some(a), Some(b)) => format!("{} {} {}", q(a, "Hz"), lang.t("to", "至"), q(b, "Hz")),
            (None, Some(b)) => format!("{}{}", lang.t("up to ", "最高 "), q(b, "Hz")),
            (Some(a), None) => format!("{}{}", lang.t("from ", "从 "), q(a, "Hz")),
            _ => "\u{2013}".into(),
        };
        format!(
            "<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{} at {}</td><td class=\"n\">{}</td><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>",
            esc(&label),
            plain(dc, "dB"),
            plain(peak, "dB"),
            q(f_peak, "Hz"),
            band,
            if lp { lang.t("yes", "是") } else { lang.t("no", "否") },
            if lp { opt(cross, "Hz") } else { "\u{2013}".into() },
            if lp { pm.map(|v| plain(v, "deg")).unwrap_or_else(|| "\u{2013}".into()) } else { "\u{2013}".into() },
            if lp { opt(pc, "Hz") } else { "\u{2013}".into() },
            if lp { gm.map(|v| plain(v, "dB")).unwrap_or_else(|| "\u{2013}".into()) } else { "\u{2013}".into() }
        )
    }
}

// ------------------------------------------------------------------------------------------------ DC sweep and operating point

fn dc(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "dc");
    if let Some(op) = &cx.op {
        let solved = if lang.is_zh() {
            format!("使用 {} 方法，经 {} 次牛顿迭代求解。", esc(&op.method), op.iters)
        } else {
            format!("Solved with the {} method in {} Newton {}.", esc(&op.method), op.iters, if op.iters == 1 { "iteration" } else { "iterations" })
        };
        b.push_str(&format!("<h3>{}</h3><p class=\"sub\">{solved}</p>", lang.t("Operating point", "工作点")));
        b.push_str("<div class=\"twocol\"><table class=\"tight\">");
        b.push_str(&th(&[lang.t("Net", "网络"), lang.t(">Voltage", ">电压")]));
        for n in 1..cx.c.nets.len() {
            b.push_str(&format!("<tr><td>{}</td><td class=\"n\">{}</td></tr>", esc(&cx.c.nets[n].name), q(nz(op.node_v.get(n).copied().unwrap_or(f64::NAN), V_FLOOR), "V")));
        }
        b.push_str("</table><table class=\"tight\">");
        b.push_str(&th(&[lang.t("Part", "元件"), lang.t(">Current (into pin 1)", ">电流（流入引脚 1）"), lang.t(">Power absorbed", ">吸收功率")]));
        for (i, p) in cx.c.parts.iter().enumerate() {
            if p.kind == "gnd" {
                continue;
            }
            b.push_str(&format!(
                "<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>",
                esc(&p.id),
                q(nz(op.pin_i.get(i).and_then(|v| v.first()).copied().unwrap_or(0.0), I_FLOOR), "A"),
                q(nz(op.power.get(i).copied().unwrap_or(0.0), P_FLOOR), "W")
            ));
        }
        b.push_str("</table></div>");
    }
    if let Some(d) = &cx.dc {
        let unit = cx.c.parts.iter().find(|p| p.id == d.source).map(|p| if p.kind.starts_with('i') { "A" } else { "V" }).unwrap_or("V");
        let intro = if lang.is_zh() {
            format!("{} 从 {} 到 {}，步长 {}，共 {} 个点。", esc(&d.source), q(d.start, unit), q(d.stop, unit), q(d.step, unit), d.w.t.len())
        } else {
            format!("{} from {} to {} in steps of {}, {} points.", esc(&d.source), q(d.start, unit), q(d.stop, unit), q(d.step, unit), d.w.t.len())
        };
        b.push_str(&format!("<h3>{}</h3><p class=\"sub\">{intro}</p>", lang.t("DC sweep", "直流扫描")));
        let mut cols: Vec<(&Probe, Vec<f64>)> = vec![];
        for (k, p) in cx.probes.iter().enumerate() {
            if let Some(y) = crate::report::probe_values(&d.w, p) {
                let refr = reference_for(cx, &["dc"], &[&p.label, &p.plus]);
                b.push_str(&wave_plot(&p.label, &d.w.t, &y, p.unit, unit, col(k), refr, lang));
                cols.push((p, y));
            }
        }
        if !cols.is_empty() {
            b.push_str("<table class=\"tight\">");
            let mut head = vec![d.source.clone()];
            head.extend(cols.iter().map(|c| format!(">{}", c.0.label)));
            b.push_str(&th(&head.iter().map(|s| s.as_str()).collect::<Vec<_>>()));
            let n = d.w.t.len();
            let rows = n.min(21);
            for r in 0..rows {
                let i = if rows > 1 { r * (n - 1) / (rows - 1) } else { 0 };
                b.push_str(&format!("<tr><td>{}</td>", q(d.w.t[i], unit)));
                for c in &cols {
                    b.push_str(&format!("<td class=\"n\">{}</td>", q(c.1[i], c.0.unit)));
                }
                b.push_str("</tr>");
            }
            b.push_str("</table>");
            if n > rows {
                let text = if lang.is_zh() {
                    format!("共 {} 个点，均匀取 {} 个。", n, rows)
                } else {
                    format!("{rows} of the {n} points, evenly spread.")
                };
                b.push_str(&format!("<p class=\"sub\">{text}</p>"));
            }
        } else {
            b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("The circuit has no probes. Place probes to get curves and a table here.", "此电路没有探针。放置探针后即可在此获得曲线和表格。")));
        }
        let mrows: Vec<(&MeasureDef, Option<&MeasureResult>, &str)> = cx.meas.iter().filter(|m| m.on == "DC sweep" || (lang.is_zh() && m.on == "直流扫描")).map(|m| (&m.def, m.result.as_ref(), m.on)).collect();
        if !mrows.is_empty() {
            b.push_str(&format!("<h3>{}</h3>", lang.t("Named measurements", "命名测量")));
            b.push_str(&meas_table(&mrows, false, lang));
        }
    }
    sec("dc", section_title("dc", lang), &b)
}

// ------------------------------------------------------------------------------------------------ parameter step

fn base_word(base: &str, lang: Lang) -> &'static str {
    match base {
        "ac" => lang.t("AC sweep", "交流扫描"),
        "dc" => lang.t("DC sweep", "直流扫描"),
        "op" => lang.t("operating point", "工作点"),
        _ => lang.t("transient", "瞬态"),
    }
}

fn step(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "step");
    let Some(s) = &cx.step else {
        return sec("step", section_title("step", lang), &b);
    };
    let unit = match s.key.as_str() {
        "r" => "\u{3a9}",
        "c" => "F",
        "l" => "H",
        "v" => "V",
        "i" => "A",
        _ => "",
    };
    let base_word = base_word(&s.base, lang);
    let named = s.mode != "param";
    if s.mode == "temp" {
        let intro = if lang.is_zh() {
            format!("电路温度步进 {} 个取值：{}。每次运行按各自设置重复{}，所有温度相关的模型都在对应温度下计算。", s.runs.len(), esc(&s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join(", ")), base_word)
        } else {
            format!("The circuit temperature stepped over {} values: {}. Each run repeats the {} with its own settings, every part whose model depends on temperature at that temperature.", s.runs.len(), esc(&s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join(", ")), base_word)
        };
        b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    } else if s.mode == "corners" {
        let intro = if lang.is_zh() {
            format!("电源与温度的角点组合，共 {} 次运行：{}。每次运行按各自设置重复{}。", s.runs.len(), esc(&s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join("; ")), base_word)
        } else {
            format!("The corners of supply and temperature, {} runs: {}. Each run repeats the {} with its own settings.", s.runs.len(), esc(&s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join("; ")), base_word)
        };
        b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    } else {
        let intro = if lang.is_zh() {
            format!("{}.{} 步进 {} 个取值：{}。每个取值按各自设置重复{}。", esc(&s.part), esc(&s.key), s.runs.len(), esc(&s.runs.iter().map(|r| q(r.value, unit)).collect::<Vec<_>>().join(", ")), base_word)
        } else {
            format!("{}.{} stepped over {} values: {}. Each value repeats the {} with its own settings.", esc(&s.part), esc(&s.key), s.runs.len(), esc(&s.runs.iter().map(|r| q(r.value, unit)).collect::<Vec<_>>().join(", ")), base_word)
        };
        b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    }
    // one overlay per signal
    let mut labels: Vec<String> = vec![];
    for r in &s.runs {
        for c in &r.curves {
            if !labels.contains(&c.label) {
                labels.push(c.label.clone());
            }
        }
    }
    for l in &labels {
        let curves: Vec<(usize, &Curve, f64)> = s.runs.iter().enumerate().filter_map(|(i, r)| r.curves.iter().find(|c| &c.label == l).map(|c| (i, c, r.value))).collect();
        let names: Vec<String> = curves.iter().map(|(i, _, v)| if named { s.runs[*i].label.clone() } else { format!("{} = {}", s.part, q(*v, unit)) }).collect();
        let traces: Vec<Trace> = curves.iter().enumerate().map(|(k, (_, c, _))| Trace { x: &c.x, y: &c.y, color: col(k), dashed: k >= 6, width: 1.7, label: "" }).collect();
        let yu = curves.first().map(|c| c.1.unit.clone()).unwrap_or_default();
        b.push_str(&plot(chart(&traces, &Axes { log_x: s.x_log, x_unit: s.x_unit, y_unit: &yu, title: l, width: W, height: 250.0, ..Axes::default() }), ""));
        b.push_str(&legend(&names.iter().enumerate().map(|(k, n)| (col(k), n.clone(), k >= 6)).collect::<Vec<_>>()));
    }
    if s.runs.iter().any(|r| r.error.is_some()) {
        for r in s.runs.iter().filter(|r| r.error.is_some()) {
            let which = if lang.is_zh() {
                if named { format!("运行 {}", r.label) } else { format!("运行 {} = {}", s.part, q(r.value, unit)) }
            } else if named {
                format!("The run at {}", r.label)
            } else {
                format!("The run with {} = {}", s.part, q(r.value, unit))
            };
            b.push_str(&failed(&which, r.error.as_deref().unwrap_or(""), lang));
        }
    }
    // per-step measurements
    if !s.defs.is_empty() {
        b.push_str(&format!("<h3>{}</h3>", lang.t("Measurements per step", "各步进的测量")));
        if s.auto_defs {
            b.push_str(&format!("<p class=\"sub\">{}</p>", lang.t("The circuit has no saved measurements for this analysis, so the final value of the first signals is shown.", "此电路没有为该分析保存测量，因此显示前几个信号的终值。")));
        }
        b.push_str("<table class=\"tight\">");
        let mut head = vec![if named { lang.t("Run", "运行").to_string() } else { format!("{}.{}", s.part, s.key) }];
        head.extend(s.defs.iter().map(|d| format!(">{}", d.name)));
        b.push_str(&th(&head.iter().map(|s| s.as_str()).collect::<Vec<_>>()));
        for r in &s.runs {
            b.push_str(&format!("<tr><td>{}</td>", if named { esc(&r.label) } else { q(r.value, unit) }));
            for (i, _) in s.defs.iter().enumerate() {
                match r.measures.get(i) {
                    Some(m) => {
                        let cls = match m.pass {
                            Some(true) => " pass",
                            Some(false) => " fail",
                            None => "",
                        };
                        b.push_str(&format!("<td class=\"n{cls}\">{}</td>", measure_value(m)));
                    }
                    None => b.push_str("<td class=\"n\">\u{2013}</td>"),
                }
            }
            b.push_str("</tr>");
        }
        b.push_str("</table>");
    }
    sec("step", section_title("step", lang), &b)
}

// ------------------------------------------------------------------------------------------------ tolerance

fn tol(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "tol");
    let Some(t) = &cx.tol else {
        return sec("tol", section_title("tol", lang), &b);
    };
    let rep = &t.rep;
    let base_word = base_word(&t.base, lang);
    let method = if rep.mode == Mode::Mc {
        if lang.is_zh() {
            format!("蒙特卡洛，{} 次运行，种子 {}", rep.runs.len(), t.seed)
        } else {
            format!("Monte Carlo, {} runs, seed {}", rep.runs.len(), t.seed)
        }
    } else if lang.is_zh() {
        format!("最坏情况，{} 个角点（{}）", rep.runs.len(), if t.corners == Some("all") { "全部角点" } else { "按灵敏度排序" })
    } else {
        format!("Worst case, {} corners ({})", rep.runs.len(), if t.corners == Some("all") { "every corner" } else { "ordered by sensitivity" })
    };
    let intro = if lang.is_zh() {
        format!("{}，基准为{}。元件参数在容差范围内抽样（{} 个带容差的元件）。相同的种子在应用与命令行中得到相同的运行。", esc(&method), base_word, rep.parts.len())
    } else {
        format!("{} of the {}. Part values are drawn inside their tolerance ({} toleranced parts). The same seed gives the same runs in the app and in the command line.", esc(&method), base_word, rep.parts.len())
    };
    b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    b.push_str("<div class=\"stats\">");
    b.push_str(&stat_tile(lang.t("Yield", "良率"), &rep.yield_pct.map(pct).unwrap_or_else(|| lang.t("no limits", "无限值").into())));
    b.push_str(&stat_tile(lang.t("Runs", "运行次数"), &rep.runs.len().to_string()));
    if rep.mode == Mode::Mc {
        b.push_str(&stat_tile(lang.t("Seed", "种子"), &t.seed.to_string()));
    }
    b.push_str(&stat_tile(lang.t("Failed runs", "失败运行"), &rep.failed_runs.to_string()));
    b.push_str(&stat_tile(lang.t("Toleranced parts", "带容差元件"), &rep.parts.len().to_string()));
    b.push_str("</div>");
    if t.auto_defs {
        b.push_str(&format!("<div class=\"note\">{}</div>", lang.t("The circuit has no saved measurements for this analysis, so the runs are judged by the final value of the first signals. They have no limits, so there is no yield. Define measurements with limits to get one.", "此电路没有为该分析保存测量，因此按前几个信号的终值判定各次运行。它们没有限值，所以没有良率。定义带限值的测量即可得到良率。")));
    }
    // the cloud
    for (i, c) in t.clouds.iter().enumerate().take(3) {
        let span = c.nominal.iter().cloned().filter(|v| v.is_finite()).fold((f64::INFINITY, f64::NEG_INFINITY), |a, v| (a.0.min(v), a.1.max(v)));
        // a signal that does not move (the source itself) has no cloud worth drawing
        if c.runs.is_empty() || !(span.1 - span.0 > 1e-6) {
            continue;
        }
        let mut traces: Vec<Trace> = c.runs.iter().map(|r| Trace { x: &t.x, y: r, color: col(i), dashed: false, width: 1.0, label: "" }).collect();
        let faint = traces.len();
        traces.push(Trace { x: &t.x, y: &c.nominal, color: col(i), dashed: false, width: 2.2, label: "" });
        let title = if lang.is_zh() { format!("{}：{} 次运行与标称值", c.name, faint) } else { format!("{}: {} runs and the nominal", c.name, faint) };
        let cap = if lang.is_zh() { format!("{} 次运行以细线绘制，标称运行加粗。", faint) } else { format!("{} runs drawn thin, the nominal run thick.", faint) };
        b.push_str(&plot(chart(&traces, &Axes { log_x: t.x_log, x_unit: t.x_unit, y_unit: &c.unit, title: &title, width: W, height: 260.0, faint, ..Axes::default() }), &cap));
    }
    // histograms
    let mut hist = String::new();
    for (mi, s) in rep.stats.iter().enumerate().take(6) {
        let vals: Vec<f64> = rep.runs.iter().filter_map(|r| r.measures.get(mi).and_then(|m| m.value)).filter(|v| v.is_finite()).collect();
        if vals.is_empty() {
            continue;
        }
        let bins = (2.0 * (vals.len() as f64).cbrt()).round().clamp(8.0, 40.0) as usize;
        let (mut lo, mut hi) = (vals.iter().cloned().fold(f64::INFINITY, f64::min), vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
        if !(hi > lo) {
            let pad = lo.abs() * 0.01;
            let pad = if pad > 0.0 { pad } else { 1.0 };
            lo -= pad;
            hi += pad;
        }
        // limits that lie just outside the data stay on the picture
        for l in [s.limit_min, s.limit_max].into_iter().flatten() {
            if l < lo && lo - l < (hi - lo) * 0.5 {
                lo = l - (hi - lo) * 0.02;
            }
            if l > hi && l - hi < (hi - lo) * 0.5 {
                hi = l + (hi - lo) * 0.02;
            }
        }
        let width = (hi - lo) / bins as f64;
        let mut counts = vec![0usize; bins];
        for v in &vals {
            if *v >= lo && *v <= hi {
                counts[(((v - lo) / width).floor() as usize).min(bins - 1)] += 1;
            }
        }
        let title = if lang.is_zh() { format!("{} 在 {} 次运行中的分布", s.name, vals.len()) } else { format!("{} over {} runs", s.name, vals.len()) };
        hist.push_str(&plot(histogram(&Hist { counts: &counts, lo, hi, unit: &s.unit, title: &title, limit_min: s.limit_min, limit_max: s.limit_max, nominal: s.nominal, width: 400.0, height: 230.0, lang }), ""));
    }
    if !hist.is_empty() {
        b.push_str(&format!("<h3>{}</h3><div class=\"twocol\">{hist}</div>", lang.t("Distribution", "分布")));
    }
    // statistics
    b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Statistics", "统计")));
    b.push_str(&th(&[lang.t("Measurement", "测量"), lang.t(">Nominal", ">标称值"), lang.t(">Mean", ">平均值"), lang.t(">Sigma", ">标准差"), lang.t(">Min", ">最小"), lang.t(">Max", ">最大"), lang.t("Limits", "限值"), lang.t(">Yield", ">良率")]));
    for s in &rep.stats {
        let u = s.unit.as_str();
        b.push_str(&format!(
            "<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td>{}</td><td class=\"n\">{}</td></tr>",
            esc(&s.name),
            s.nominal.map(|v| qm(v, u)).unwrap_or_else(|| "\u{2013}".into()),
            qm(s.mean, u),
            qm(s.sigma, u),
            qm(s.min, u),
            qm(s.max, u),
            esc(&limits_text(s.limit_min, s.limit_max, u, lang)),
            s.yield_pct.map(pct).unwrap_or_else(|| "\u{2013}".into())
        ));
    }
    b.push_str("</table>");
    // sensitivity
    for (mi, s) in rep.stats.iter().enumerate().take(3) {
        let mut v: Vec<&bs_engine::tolerance::Sens> = rep.sens[mi].iter().collect();
        v.sort_by(|a, b| b.share.partial_cmp(&a.share).unwrap_or(std::cmp::Ordering::Equal));
        let items: Vec<(String, f64, String)> = v
            .iter()
            .take(8)
            .map(|x| {
                let detail = match (x.corr, x.effect) {
                    (Some(c), _) => format!("{} %  r {}", sig4(x.share), sig4(c)),
                    (_, Some(e)) => format!("{} %  {}", sig4(x.share), q(e, &s.unit)),
                    _ => format!("{} %", sig4(x.share)),
                };
                (format!("{}.{}", x.id, x.key), x.share, detail)
            })
            .collect();
        if items.iter().all(|i| i.1 == 0.0) {
            continue;
        }
        let title = if lang.is_zh() { format!("{} 的灵敏度", s.name) } else { format!("Sensitivity of {}", s.name) };
        let cap = if rep.mode == Mode::Mc {
            lang.t("Share of the spread: the squared correlation of each part value with the measurement, r is the correlation.", "散布占比：各元件参数与测量值的相关系数平方，r 为相关系数。")
        } else {
            lang.t("Share of the spread: the effect of each part moving from its low to its high end.", "散布占比：各元件参数从其下限变到上限时的影响。")
        };
        b.push_str(&plot(bars(&title, &items, W), cap));
    }
    // parts
    b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Toleranced parts", "带容差的元件")));
    b.push_str(&th(&[lang.t("Part", "元件"), lang.t("Parameter", "参数"), lang.t(">Nominal", ">标称值"), lang.t(">Tolerance", ">容差"), lang.t("Distribution", "分布")]));
    for p in &rep.parts {
        let unit = match p.key.as_str() {
            "r" => "\u{3a9}",
            "c" => "F",
            "l" => "H",
            "v" => "V",
            _ => "A",
        };
        b.push_str(&format!(
            "<tr><td>{}</td><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}{}</td><td>{}</td></tr>",
            esc(&p.id),
            esc(&p.key),
            q(p.nominal, unit),
            tol_text(p),
            if p.explicit { "" } else { lang.t(" (default)", "（默认）") },
            if p.dist == bs_engine::tolerance::Dist::Gauss { lang.t("Gaussian, tolerance is 3 sigma", "高斯分布，容差为 3σ") } else { lang.t("uniform", "均匀分布") }
        ));
    }
    b.push_str("</table>");
    sec("tol", section_title("tol", lang), &b)
}

// ------------------------------------------------------------------------------------------------ spectrum

fn level_db(rms: f64) -> f64 {
    20.0 * rms.max(1e-15).log10()
}

fn spectrum(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = msgs(cx, "spectrum");
    let Some(f) = &cx.fft else {
        return sec("spectrum", section_title("spectrum", lang), &b);
    };
    if lang.is_zh() {
        b.push_str(&format!("<h3>{} 的 FFT</h3>", esc(&f.signal)));
    } else {
        b.push_str(&format!("<h3>FFT of {}</h3>", esc(&f.signal)));
    }
    let sp = &f.sp;
    let (unit_db, unit_lin) = if f.unit == "A" { ("dBA", "A") } else { ("dBV", "V") };
    let intro = if lang.is_zh() {
        format!(
            "{}，{} 至 {}。{} 窗，{} 个点，频率间隔 {}，分辨率带宽 {}。电平为有效值，0 {} 对应 1 {} 有效值。",
            esc(&f.signal),
            q(f.from, "s"),
            q(f.to, "s"),
            spectrum::window_label(f.window),
            f.points,
            q(sp.df, "Hz"),
            q(sp.df * sp.enbw, "Hz"),
            unit_db,
            unit_lin
        )
    } else {
        format!(
            "{} from {} to {}. {} window, {} points, bin spacing {}, resolution bandwidth {}. Levels are RMS values, 0 {} is 1 {} RMS.",
            esc(&f.signal),
            q(f.from, "s"),
            q(f.to, "s"),
            spectrum::window_label(f.window),
            f.points,
            q(sp.df, "Hz"),
            q(sp.df * sp.enbw, "Hz"),
            unit_db,
            unit_lin
        )
    };
    b.push_str(&format!("<p class=\"sub\">{intro}</p>"));
    // the plot: the largest level in each of ~700 log spaced buckets so no peak is lost
    let half = sp.amp.len() - 1;
    let (l0, l1) = (sp.df.log10(), (sp.df * (half - 1) as f64).log10());
    let nb = 700usize;
    let mut best: Vec<Option<(f64, f64)>> = vec![None; nb];
    for k in 1..half {
        let fq = k as f64 * sp.df;
        let bi = (((fq.log10() - l0) / (l1 - l0).max(1e-9)) * (nb - 1) as f64).round() as usize;
        let y = level_db(sp.amp[k] / std::f64::consts::SQRT_2);
        if best[bi.min(nb - 1)].is_none_or(|b| y > b.1) {
            best[bi.min(nb - 1)] = Some((fq, y));
        }
    }
    let (xs, ys): (Vec<f64>, Vec<f64>) = best.into_iter().flatten().unzip();
    let top = ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let mut marks_txt: Vec<String> = vec![];
    if let Some(d) = &f.dist {
        marks_txt.push(if lang.is_zh() { format!("基波 {}", q(d.f0, "Hz")) } else { format!("fundamental {}", q(d.f0, "Hz")) });
    }
    let marks: Vec<Mark> = match &f.dist {
        Some(d) => vec![Mark { vertical: true, value: d.f0, label: &marks_txt[0], color: "var(--info)" }],
        None => vec![],
    };
    let title = if lang.is_zh() { format!("{} 的频谱", f.signal) } else { format!("Spectrum of {}", f.signal) };
    b.push_str(&plot(
        chart(&[Trace { x: &xs, y: &ys, color: "var(--tr1)", dashed: false, width: 1.3, label: "" }], &Axes { log_x: true, x_unit: "Hz", y_unit: unit_db, title: &title, width: W, height: 280.0, y_range: Some((top - 130.0, top + 8.0)), marks: &marks, ..Axes::default() }),
        lang.t("Each point is the largest level in its slice of the frequency axis, so narrow peaks stay visible.", "每个点取该频段内的最大电平，因此窄峰不会丢失。"),
    ));
    match &f.dist {
        Some(d) => {
            b.push_str("<div class=\"stats\">");
            b.push_str(&stat_tile(lang.t("Fundamental", "基波"), &q(d.f0, "Hz")));
            b.push_str(&stat_tile(lang.t("Level", "电平"), &format!("{} ({})", q(d.rms, &format!("{unit_lin} RMS")), plain(level_db(d.rms), unit_db))));
            b.push_str(&stat_tile(lang.t("THD", "总谐波失真"), &format!("{} ({})", pct_fine(d.thd * 100.0, lang), plain(20.0 * d.thd.max(1e-15).log10(), "dB"))));
            b.push_str(&stat_tile(lang.t("THD+N", "总谐波失真加噪声"), &pct_fine(d.thdn * 100.0, lang)));
            b.push_str(&stat_tile(lang.t("SNR", "信噪比"), &plain(d.snr, "dB")));
            b.push_str(&stat_tile(lang.t("SINAD", "信纳比"), &plain(d.sinad, "dB")));
            b.push_str(&stat_tile(lang.t("SFDR", "无杂散动态范围"), &if d.sfdr.is_finite() { plain(d.sfdr, "dB") } else { lang.t("no spur", "无杂散").into() }));
            b.push_str(&stat_tile(lang.t("ENOB", "有效位数"), &if lang.is_zh() { format!("{} 位", sig4(d.enob)) } else { format!("{} bits", sig4(d.enob)) }));
            b.push_str(&stat_tile(lang.t("Noise floor", "噪声底"), &q(d.noise_rms, &format!("{unit_lin} RMS"))));
            b.push_str("</div>");
            b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Harmonics", "谐波")));
            b.push_str(&th(&[lang.t("Harmonic", "谐波"), lang.t(">Frequency", ">频率"), lang.t(">Level (RMS)", ">电平（有效值）"), lang.t(">Level (dB)", ">电平（dB）"), lang.t(">Relative to the fundamental", ">相对基波")]));
            let first = if lang.is_zh() { "1（基波）" } else { "1 (fundamental)" };
            b.push_str(&format!("<tr><td>{first}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">0 dB</td></tr>", q(d.f0, "Hz"), q(d.rms, &format!("{unit_lin} RMS")), plain(level_db(d.rms), unit_db)));
            for h in &d.harmonics {
                b.push_str(&format!("<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>", h.h, q(h.f, "Hz"), q(h.rms, &format!("{unit_lin} RMS")), plain(level_db(h.rms), unit_db), plain(20.0 * (h.rms / d.rms).max(1e-15).log10(), "dBc")));
            }
            if d.harmonics.is_empty() {
                b.push_str(&format!("<tr><td colspan=\"5\" class=\"sub\">{}</td></tr>", lang.t("No harmonic stands clear of the noise.", "没有谐波明显高于噪声。")));
            }
            if let Some((fs, rs)) = d.spur {
                b.push_str(&format!("<tr><td>{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td><td class=\"n\">{}</td></tr>", lang.t("Largest spur", "最大杂散"), q(fs, "Hz"), q(rs, &format!("{unit_lin} RMS")), plain(level_db(rs), unit_db), plain(20.0 * (rs / d.rms).max(1e-15).log10(), "dBc")));
            }
            b.push_str(&format!(
                "</table><p class=\"sub\">{}</p>",
                lang.t(
                    "THD sums harmonics 2 to 9 that stand out of the noise. SNR and SINAD count all other power in the band as noise. SFDR is the fundamental over the largest other peak.",
                    "THD 统计明显高于噪声的 2 至 9 次谐波。SNR 与 SINAD 把频带内其余功率都计为噪声。SFDR 为基波与最大其他峰的比值。"
                )
            ));
        }
        None => b.push_str(&format!("<div class=\"note notrun\">{}</div>", lang.t("No tone stands clear of the noise floor, so there are no distortion figures. Use a longer capture or a signal with a clear tone.", "没有明显的单音高出噪声底，因此没有失真数据。请使用更长的采集时间，或包含清晰单音的信号。"))),
    }
    sec("spectrum", section_title("spectrum", lang), &b)
}

// ------------------------------------------------------------------------------------------------ diagnostics

fn diagnostics(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = String::new();
    let diags = all_diags(cx);
    if diags.is_empty() && cx.probe_problems.is_empty() {
        b.push_str(&format!("<p class=\"pass\">{}</p>", lang.t("No problems found by the pre-solve checks or by the runs.", "求解前检查与各次运行均未发现问题。")));
    } else {
        b.push_str("<table>");
        b.push_str(&th(&[lang.t("Severity", "级别"), lang.t("Code", "代码"), lang.t("Message", "信息"), lang.t("Fix", "修复建议"), lang.t("Parts", "元件")]));
        for d in &diags {
            b.push_str(&format!(
                "<tr><td class=\"{}\">{}</td><td>{}</td><td>{}</td><td class=\"sub\">{}</td><td>{}</td></tr>",
                if d.is_error() { "fail" } else { "warn" },
                if d.is_error() { lang.t("error", "错误") } else { lang.t("warning", "警告") },
                esc(&d.code),
                esc(&d.message),
                esc(&d.fix),
                esc(&d.parts.join(", "))
            ));
        }
        for p in &cx.probe_problems {
            b.push_str(&format!("<tr><td class=\"warn\">{}</td><td>PROBE</td><td>{}</td><td class=\"sub\">{}</td><td></td></tr>", lang.t("warning", "警告"), esc(p), lang.t("Move the probe onto a wire or pin.", "将探针移到导线或引脚上。")));
        }
        b.push_str("</table>");
    }
    let aids: Vec<&&Diag> = diags.iter().filter(|d| d.code == "W_CONVERGENCE_AIDS").collect();
    b.push_str(&format!("<h3>{}</h3>", lang.t("Convergence doctor", "收敛诊断")));
    if aids.is_empty() {
        b.push_str(&format!("<p>{}</p>", lang.t("No run needed a rescue. Every analysis converged with the settings below.", "没有运行需要补救，所有分析都按下述设置收敛。")));
    } else {
        for d in aids {
            b.push_str(&format!("<div class=\"note\">{}<div class=\"sub\">{}</div></div>", esc(&d.message), esc(&d.fix)));
        }
    }
    // settings used, so the result can be reproduced
    b.push_str(&format!("<h3>{}</h3><table class=\"tight\">", lang.t("Settings used", "使用的设置")));
    b.push_str(&th(&[lang.t("Setting", "设置项"), lang.t("Value", "值")]));
    let mut row = |k: &str, v: String| b.push_str(&format!("<tr><td>{}</td><td>{}</td></tr>", esc(k), esc(&v)));
    row(lang.t("Integration method", "积分方法"), cx.method_name().to_string());
    row(lang.t("Relative tolerance (reltol)", "相对容差（reltol）"), sig4(cx.so.reltol));
    row(lang.t("Absolute current tolerance (abstol)", "绝对电流容差（abstol）"), q(cx.so.abstol, "A"));
    row(lang.t("Absolute voltage tolerance (vntol)", "绝对电压容差（vntol）"), q(cx.so.vntol, "V"));
    row(lang.t("Minimum conductance (gmin)", "最小电导（gmin）"), q(cx.so.gmin, "S"));
    row(lang.t("Newton iteration limits (DC, per step)", "牛顿迭代上限（直流，每步）"), format!("{}, {}", cx.so.itl_dc, cx.so.itl_tran));
    row(lang.t("Smallest time step", "最小时间步长"), q(cx.so.hmin, "s"));
    row(lang.t("Convergence doctor", "收敛诊断"), if cx.so.rescue { lang.t("on, it retries a failed run with other settings", "开启，失败的运行会用其他设置重试") } else { lang.t("off", "关闭") }.to_string());
    if let Some(t) = &cx.tran {
        let v = if lang.is_zh() {
            format!("0 至 {}，最大步长 {}，保留 {} 个点", q(t.stop, "s"), q(t.max_step, "s"), t.w.t.len())
        } else {
            format!("0 to {}, maximum step {}, {} points kept", q(t.stop, "s"), q(t.max_step, "s"), t.w.t.len())
        };
        row(lang.t("Transient", "瞬态"), v);
    }
    if let Some(a) = &cx.ac {
        let v = if lang.is_zh() {
            format!("源 {}，{} 至 {}，每十倍频程 {} 个点", a.s.source, q(a.s.fstart, "Hz"), q(a.s.fstop, "Hz"), a.s.ppd)
        } else {
            format!("source {}, {} to {}, {} points per decade", a.s.source, q(a.s.fstart, "Hz"), q(a.s.fstop, "Hz"), a.s.ppd)
        };
        row(lang.t("AC sweep", "交流扫描"), v);
    }
    if let Some(d) = &cx.dc {
        let v = if lang.is_zh() {
            format!("{} 从 {} 到 {}，步长 {}", d.source, sig4(d.start), sig4(d.stop), sig4(d.step))
        } else {
            format!("{} from {} to {} step {}", d.source, sig4(d.start), sig4(d.stop), sig4(d.step))
        };
        row(lang.t("DC sweep", "直流扫描"), v);
    }
    if let Some(s) = &cx.step {
        if s.mode == "param" {
            let v = if lang.is_zh() {
                format!("{}.{} 取 {}，重复{}", s.part, s.key, s.runs.iter().map(|r| sig4(r.value)).collect::<Vec<_>>().join(", "), base_word(&s.base, lang))
            } else {
                format!("{}.{} over {}, repeating the {}", s.part, s.key, s.runs.iter().map(|r| sig4(r.value)).collect::<Vec<_>>().join(", "), base_word(&s.base, lang))
            };
            row(lang.t("Parameter step", "参数步进"), v);
        } else {
            let v = if lang.is_zh() {
                format!("{}，重复{}", s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join("; "), base_word(&s.base, lang))
            } else {
                format!("{}, repeating the {}", s.runs.iter().map(|r| r.label.as_str()).collect::<Vec<_>>().join("; "), base_word(&s.base, lang))
            };
            row(if s.mode == "temp" { lang.t("Temperature step", "温度步进") } else { lang.t("Corners", "角点") }, v);
        }
    }
    if let Some(t) = &cx.tol {
        let v = if lang.is_zh() {
            format!("{}，基准{}，{} 次运行，种子 {}，最多并行 {} 次", if t.rep.mode == Mode::Mc { "蒙特卡洛" } else { "最坏情况" }, base_word(&t.base, lang), t.rep.runs.len(), t.seed, bs_engine::tolerance::MAX_JOBS)
        } else {
            format!("{} of the {}, {} runs, seed {}, up to {} runs at once", if t.rep.mode == Mode::Mc { "Monte Carlo" } else { "worst case" }, base_word(&t.base, lang), t.rep.runs.len(), t.seed, bs_engine::tolerance::MAX_JOBS)
        };
        row(lang.t("Tolerance", "容差"), v);
    }
    if let Some(f) = &cx.fft {
        let v = if lang.is_zh() {
            format!("{}，{} 窗，{} 个点，数据起点 {}", f.signal, spectrum::window_label(f.window), f.points, q(f.from, "s"))
        } else {
            format!("{}, {} window, {} points, data from {}", f.signal, spectrum::window_label(f.window), f.points, q(f.from, "s"))
        };
        row(lang.t("Spectrum", "频谱"), v);
    }
    b.push_str("</table>");
    sec("diagnostics", section_title("diagnostics", lang), &b)
}

use crate::spectrum;

// ------------------------------------------------------------------------------------------------ appendix

fn appendix(cx: &Ctx) -> String {
    let lang = cx.lang();
    let mut b = String::new();
    let net = bs_engine::export::to_spice(cx.c);
    let lines = net.lines().count();
    let line_note = if lang.is_zh() {
        format!("共 {} 行，由“文件 > 导出 SPICE”导出。", lines)
    } else {
        format!("{lines} lines, as exported by File, Export SPICE.")
    };
    b.push_str(&format!("<h3>{}</h3><p class=\"sub\">{line_note}</p><pre class=\"net\">{}</pre>", lang.t("SPICE netlist", "SPICE 网表"), esc(&net)));
    b.push_str(&format!("<h3>{}</h3>", lang.t("Simulation settings in the circuit file", "电路文件中的仿真设置")));
    let sim = serde_json::to_string_pretty(&cx.c.file.sim).unwrap_or_default();
    b.push_str(&format!("<pre class=\"net\">{}</pre>", esc(&sim)));
    if !cx.defs.is_empty() {
        b.push_str(&format!("<h3>{}</h3><pre class=\"net\">{}</pre>", lang.t("Measurement definitions", "测量定义"), esc(&serde_json::to_string_pretty(&cx.defs).unwrap_or_default())));
    }
    b.push_str(&crate::report::status_table(cx.c, cx.o));
    sec("appendix", section_title("appendix", lang), &b)
}

// ------------------------------------------------------------------------------------------------ the page

pub fn render(cx: &Ctx) -> String {
    let o = cx.o;
    let lang = cx.lang();
    let page_title = if lang.is_zh() { format!("{}：报告", cx.title) } else { format!("{}: report", cx.title) };
    let mut h = head(&page_title, o.theme.as_deref().unwrap_or("auto"), lang);
    h.push_str("<main>");
    if o.wants("summary") {
        h.push_str(&summary(cx));
    } else {
        h.push_str(&format!("<h1>{}</h1>", esc(&cx.title)));
    }
    if o.wants("parts") {
        h.push_str(&parts(cx));
    }
    if o.wants("tran") {
        h.push_str(&tran(cx));
    }
    if o.wants("ac") {
        h.push_str(&ac(cx));
    }
    if o.wants("dc") {
        h.push_str(&dc(cx));
    }
    if o.wants("step") {
        h.push_str(&step(cx));
    }
    if o.wants("tol") {
        h.push_str(&tol(cx));
    }
    if o.wants("spectrum") {
        h.push_str(&spectrum(cx));
    }
    if o.wants("diagnostics") {
        h.push_str(&diagnostics(cx));
    }
    if o.wants("appendix") {
        h.push_str(&appendix(cx));
    }
    h.push_str(&format!("<footer class=\"end\">{}</footer></main></body></html>\n", lang.t("Generated by BetterSPICE. Print this page to PDF from the browser for a paper copy.", "由 BetterSPICE 生成。可在浏览器中把本页打印为 PDF，得到纸质副本。")));
    h
}

/// A part tolerance as text: percent, or for an absolute one (op-amp offset, crystal ppm) the amount and its key.
fn tol_text(t: &bs_engine::tolerance::TolPart) -> String {
    if t.abs {
        format!("\u{b1}{} ({})", q(t.tol, ""), t.key)
    } else {
        pct(t.tol * 100.0)
    }
}
