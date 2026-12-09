//! Circuit report (`bspice report f.bsc --html out.html`, Tauri `report`): schematic picture, part
//! list with parameters and model source, operating point, every probe's waveform with measurements,
//! AC Bode with margins, FFT of a probe, diagnostics, versions and the verification status of each
//! device class used. Self-contained HTML that prints cleanly to PDF.

use bs_engine::analysis::SimOptions;
use bs_engine::{Circuit, Waves};
use serde::Deserialize;
use serde_json::Value;

use crate::html::{esc, now_utc};
use crate::plot::si;
use crate::{device_class, fmt};

/// 报表正文的输出语言：英文为基准（现有输出逐字不变），中文用于界面语言为 zh 时。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Lang {
    #[default]
    En,
    Zh,
}

impl Lang {
    /// 是否为中文报表。
    pub fn is_zh(self) -> bool {
        self == Lang::Zh
    }

    /// 取一条静态文案：英文保持原样，中文取译文。
    pub fn t<'a>(self, en: &'a str, zh: &'a str) -> &'a str {
        if self.is_zh() {
            zh
        } else {
            en
        }
    }
}

/// `language` 选项是否为中文：接受 zh、zh-CN、zh_CN，不区分大小写与下划线。
pub fn is_zh_language(value: &str) -> bool {
    let norm = value.trim().to_ascii_lowercase().replace('_', "-");
    norm == "zh" || norm == "zh-cn"
}

#[derive(Clone, Debug, Default)]
pub struct ReportOptions {
    /// Probe label for the FFT (default: the first probe).
    pub fft_probe: Option<String>,
    /// PNG of the schematic (from `bs_cli::render`); omitted when None.
    pub schematic_png: Option<Vec<u8>>,
    /// SVG of the schematic exactly as the editor draws it (ui/src/editor exportSvg); preferred over
    /// the PNG when given.
    pub schematic_svg: Option<String>,
    /// Transient settings override (stop, max step).
    pub tran: Option<(f64, f64)>,
    /// AC settings override.
    pub ac: Option<AcSettings>,
    /// Verification status JSON (`verification/status.json`); found automatically when None.
    pub status_json: Option<String>,
    /// Section ids to include (see [`SECTIONS`]); None: every section.
    pub sections: Option<Vec<String>>,
    /// Run the analyses that have no result yet. Without it, a section whose analysis was not run says so.
    pub run_missing: bool,
    /// The analyses the app has run for this circuit in the session (`tran`, `ac`, `dc`, `step`, `tol`, `fft`).
    /// None (the command line and the agent tool): the analyses the circuit file has a setup for.
    pub ran: Option<Vec<String>>,
    /// The kept reference run, drawn dashed behind the matching plots.
    pub reference: Option<RefRun>,
    /// FFT window: hann, hamming, blackman, blackmanharris, flattop or rect. Default: the circuit's FFT setup, else Hann.
    pub fft_window: Option<String>,
    /// `dark`, `light` or `auto` (the viewer's own colour scheme, the default). Print is always on paper.
    pub theme: Option<String>,
    /// 报表正文语言：`zh`、`zh-CN`、`zh_CN`（不区分大小写）为中文，其它或缺省为英文。
    pub language: Option<String>,
}

/// A kept reference run: x (time, swept value or frequency) and named series (volts or amperes, or gain in dB for AC).
#[derive(Clone, Debug, Default)]
pub struct RefRun {
    /// `tran`, `dc` or `ac`.
    pub kind: String,
    pub label: String,
    pub x: Vec<f64>,
    pub series: Vec<(String, Vec<f64>)>,
}

/// Section ids, in page order, with their titles.
pub const SECTIONS: &[(&str, &str)] = &[
    ("summary", "Summary"),
    ("parts", "Schematic and parts"),
    ("tran", "Transient"),
    ("ac", "AC analysis"),
    ("dc", "DC sweep and operating point"),
    ("step", "Parameter step"),
    ("tol", "Tolerance"),
    ("spectrum", "Spectrum"),
    ("diagnostics", "Diagnostics and run notes"),
    ("appendix", "Appendix"),
];

/// 栏目标题：英文与 [`SECTIONS`] 一致，中文为报表语言为 zh 时的译名。
pub fn section_title(id: &str, lang: Lang) -> &'static str {
    match (id, lang) {
        ("summary", Lang::Zh) => "摘要",
        ("parts", Lang::Zh) => "原理图与元件",
        ("tran", Lang::Zh) => "瞬态",
        ("ac", Lang::Zh) => "交流分析",
        ("dc", Lang::Zh) => "直流扫描与工作点",
        ("step", Lang::Zh) => "参数步进",
        ("tol", Lang::Zh) => "容差",
        ("spectrum", Lang::Zh) => "频谱",
        ("diagnostics", Lang::Zh) => "诊断与运行记录",
        ("appendix", Lang::Zh) => "附录",
        (_, Lang::Zh) => "",
        (id, Lang::En) => SECTIONS.iter().find(|(k, _)| *k == id).map(|(_, t)| *t).unwrap_or(""),
    }
}

impl ReportOptions {
    pub fn wants(&self, id: &str) -> bool {
        self.sections.as_ref().is_none_or(|s| s.iter().any(|x| x == id))
    }

    /// 报表正文的语言；缺省或无法识别的值按英文处理。
    pub fn lang(&self) -> Lang {
        if self.language.as_deref().is_some_and(is_zh_language) {
            Lang::Zh
        } else {
            Lang::En
        }
    }

    /// Options from a JSON object: `sections` (array or comma separated text), `runMissing`, `theme`, `fftProbe`,
    /// `fftWindow`, `ran` (array), `language` and `reference` ({kind, label, x, series: [{name, values}]}). Unknown section names are
    /// refused with the list of valid ones.
    pub fn from_json(v: &Value) -> Result<ReportOptions, String> {
        let mut o = ReportOptions::default();
        let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
        o.fft_probe = text("fftProbe");
        o.fft_window = text("fftWindow");
        o.language = text("language");
        o.run_missing = v.get("runMissing").and_then(|x| x.as_bool()).unwrap_or(false);
        if let Some(t) = text("theme") {
            let t = t.to_ascii_lowercase();
            if !["dark", "light", "auto"].contains(&t.as_str()) {
                return Err(format!("Unknown report theme `{t}`. Use dark, light or auto."));
            }
            o.theme = Some(t);
        }
        let list = |k: &str| -> Option<Vec<String>> {
            match v.get(k)? {
                Value::Array(a) => Some(a.iter().filter_map(|x| x.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()),
                Value::String(s) => Some(s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()),
                _ => None,
            }
        };
        if let Some(sel) = list("sections") {
            if !(sel.len() == 1 && sel[0] == "all") && !sel.is_empty() {
                for id in &sel {
                    if !SECTIONS.iter().any(|(k, _)| k == id) {
                        return Err(format!("Unknown report section `{id}`. Sections: {}.", SECTIONS.iter().map(|(k, _)| *k).collect::<Vec<_>>().join(", ")));
                    }
                }
                o.sections = Some(sel);
            }
        }
        o.ran = list("ran");
        if let Some(r) = v.get("reference").filter(|r| r.is_object()) {
            let nums = |x: Option<&Value>| x.and_then(|a| a.as_array()).map(|a| a.iter().map(|n| n.as_f64().unwrap_or(f64::NAN)).collect::<Vec<f64>>()).unwrap_or_default();
            let series: Vec<(String, Vec<f64>)> = r.get("series").and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|s| Some((s.get("name")?.as_str()?.to_string(), nums(s.get("values"))))).collect()).unwrap_or_default();
            let kind = r.get("kind").and_then(|k| k.as_str()).unwrap_or("tran").to_string();
            if !series.is_empty() && ["tran", "dc", "ac"].contains(&kind.as_str()) {
                o.reference = Some(RefRun { kind, label: r.get("label").and_then(|k| k.as_str()).unwrap_or("kept run").to_string(), x: nums(r.get("x")), series });
            }
        }
        Ok(o)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct AcSettings {
    pub source: String,
    #[serde(default = "f_lo")]
    pub fstart: f64,
    #[serde(default = "f_hi")]
    pub fstop: f64,
    #[serde(default = "ppd")]
    pub ppd: u32,
}
fn f_lo() -> f64 {
    1.0
}
fn f_hi() -> f64 {
    1e6
}
fn ppd() -> u32 {
    20
}

/// Status of one device type from the last verification run.
#[derive(Clone, Debug, Default, Deserialize, serde::Serialize)]
pub struct DeviceStatus {
    pub device: String,
    pub class: String,
    pub circuits: usize,
    pub analyses: usize,
    pub analyses_pass: usize,
    pub worst: String,
    pub date: String,
    /// Approximate class: worst measured error against the reference (percent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approx_pct: Option<f64>,
    /// Approximate class: fixtures measured / total and the reference used.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub approx_note: String,
}

/// Compact per-device status written by `bspice verify --html` next to the report.
pub fn status_json(rs: &[crate::CircuitResult], approx: &[crate::approx::ApproxResult]) -> String {
    let sm = crate::summarize(rs);
    let date = now_utc();
    let v: Vec<DeviceStatus> = sm
        .by_device
        .iter()
        .map(|d| {
            let mut w = vec![];
            if d.op_max_v > 0.0 {
                w.push(format!("op {}", fmt(d.op_max_v, "V")));
            }
            if d.tran_max_frac > 0.0 {
                w.push(format!("tran {:.3} %", 100.0 * d.tran_max_frac));
            }
            if d.ac_max_db > 0.0 {
                w.push(format!("ac {:.1e} dB", d.ac_max_db));
            }
            if d.dc_max_v > 0.0 {
                w.push(format!("dc {}", fmt(d.dc_max_v, "V")));
            }
            DeviceStatus {
                device: d.device.clone(),
                class: d.class.clone(),
                circuits: d.circuits,
                analyses: d.analyses,
                analyses_pass: d.analyses_pass,
                worst: w.join(", "),
                date: date.clone(),
                approx_pct: None,
                approx_note: String::new(),
            }
        })
        .collect();
    let mut v = v;
    for (dev, worst, ok, n) in crate::approx::by_device(approx) {
        let refs: Vec<String> = approx.iter().filter(|r| r.device == dev && r.error.is_none()).map(|r| r.reference.clone()).collect();
        v.push(DeviceStatus {
            device: dev.clone(),
            class: "approximate".into(),
            circuits: n,
            analyses: n,
            analyses_pass: ok,
            worst: format!("approximate ±{} %", crate::approx::pct(worst)),
            date: date.clone(),
            approx_pct: if ok > 0 { Some(worst) } else { None },
            approx_note: format!("{ok} / {n} fixtures measured; references: {}", refs.join("; ")),
        });
    }
    serde_json::to_string_pretty(&v).unwrap_or_default()
}

/// `fresh` (from [`status_json`]) merged into the status file already on disk: a run that measured only some
/// devices (one circuit, a sub-folder) replaces just those entries and keeps the rest. Writing `fresh` as it was
/// replaced the committed `verification/status.json` (59 devices) by the few devices of a one-circuit run.
pub fn merge_status_json(existing: Option<&str>, fresh: &str) -> String {
    let Ok(new) = serde_json::from_str::<Vec<DeviceStatus>>(fresh) else { return fresh.to_string() };
    let mut all: Vec<DeviceStatus> = existing.and_then(|t| serde_json::from_str(t).ok()).unwrap_or_default();
    for n in new {
        match all.iter_mut().find(|d| d.device == n.device) {
            Some(slot) => *slot = n,
            None => all.push(n),
        }
    }
    serde_json::to_string_pretty(&all).unwrap_or_else(|_| fresh.to_string())
}

const BUILTIN_STATUS: &str = include_str!("../../../verification/status.json");

pub fn load_status(o: &ReportOptions) -> Vec<DeviceStatus> {
    if let Some(s) = &o.status_json {
        if let Ok(v) = serde_json::from_str(s) {
            return v;
        }
    }
    let mut dirs = vec![];
    if let Ok(cwd) = std::env::current_dir() {
        dirs.extend(cwd.ancestors().map(|p| p.to_path_buf()));
    }
    if let Ok(exe) = std::env::current_exe() {
        dirs.extend(exe.ancestors().map(|p| p.to_path_buf()));
    }
    for d in dirs {
        let f = d.join("verification").join("status.json");
        if let Ok(t) = std::fs::read_to_string(&f) {
            if let Ok(v) = serde_json::from_str(&t) {
                return v;
            }
        }
    }
    serde_json::from_str(BUILTIN_STATUS).unwrap_or_default()
}

/// Inline an SVG from the editor: only the `<svg>` element, no scripts, event handlers or external
/// references (the report stays self-contained and inert). None when it is not an SVG.
pub fn safe_svg(s: &str) -> Option<String> {
    let start = s.find("<svg")?;
    let end = s.rfind("</svg>")? + 6;
    if end <= start {
        return None; // "</svg>" before "<svg": not one element (the slice below would panic)
    }
    let mut v = s[start..end].to_string();
    while let Some(a) = v.to_ascii_lowercase().find("<script") {
        let b = v.to_ascii_lowercase()[a..].find("</script>").map(|k| a + k + 9).unwrap_or(v.len());
        v.replace_range(a..b, "");
    }
    // drop on*= handlers and javascript: / external hrefs
    let mut out = String::with_capacity(v.len());
    let mut rest = v.as_str();
    while let Some(k) = rest.find(" on") {
        let (head, tail) = rest.split_at(k);
        out.push_str(head);
        let after = &tail[3..];
        let is_handler = after.chars().take_while(|c| c.is_ascii_alphabetic()).count() > 0 && after.trim_start_matches(|c: char| c.is_ascii_alphabetic()).starts_with('=');
        if is_handler {
            let eq = after.find('=').unwrap_or(0);
            let val = &after[eq + 1..];
            let q = val.chars().next().unwrap_or(' ');
            let skip = if q == '"' || q == '\'' { val[1..].find(q).map(|e| e + 2).unwrap_or(val.len()) } else { val.find(' ').unwrap_or(val.len()) };
            rest = &val[skip..];
        } else {
            out.push_str(" on");
            rest = after;
        }
    }
    out.push_str(rest);
    let out = out.replace("javascript:", "");
    Some(out)
}

pub fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len() * 4 / 3 + 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        s.push(T[(n >> 18) as usize & 63] as char);
        s.push(T[(n >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    s
}

/// A probe resolved to engine series names.
#[derive(Clone, Debug)]
pub struct Probe {
    pub label: String,
    pub unit: &'static str,
    /// tran series name(s): (plus, minus) for vd
    pub plus: String,
    pub minus: Option<String>,
}

fn net_series(c: &Circuit, at: Option<[i32; 2]>) -> Option<String> {
    let n = c.net_at(at?)?;
    if n == 0 {
        return Some("0".into());
    }
    Some(format!("V({})", c.nets[n].name))
}

fn resolve_probes(c: &Circuit) -> (Vec<Probe>, Vec<String>) {
    let mut out = vec![];
    let mut problems = vec![];
    for p in &c.file.probes {
        let label = if p.label.is_empty() { "probe".to_string() } else { p.label.clone() };
        match p.kind.as_str() {
            "i" => {
                let Some(id) = &p.part else {
                    problems.push(format!("Probe \"{label}\" is a current probe without a part."));
                    continue;
                };
                let Some(part) = c.part(id) else {
                    // a bypassed part is left out of the simulation (circuit.rs take_bypassed): no current to show
                    match c.bypassed(id) {
                        Some(b) => problems.push(format!("Probe \"{label}\" measures {id}, which is bypassed ({}): the simulation leaves it out, so it has no current.", b.mode)),
                        None => problems.push(format!("Probe \"{label}\" measures part {id}, which is not in the circuit.")),
                    }
                    continue;
                };
                // the probe's `pin` (index in the part's pin order, 0 when left out) on a multi-pin part
                let k = p.extra.get("pin").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if part.pins.len() != 2 && k >= part.pins.len() {
                    problems.push(format!("Probe \"{label}\" reads pin {k} of {id}, which has {} pins.", part.pins.len()));
                    continue;
                }
                let name = if part.pins.len() == 2 { format!("I({id})") } else { format!("I({}.{})", id, bs_engine::params::pin_name_of(part, k)) };
                out.push(Probe { label, unit: "A", plus: name, minus: None });
            }
            "vd" => {
                let r = p.extra.get("ref").and_then(|v| v.as_array()).and_then(|a| Some([a.first()?.as_i64()? as i32, a.get(1)?.as_i64()? as i32]));
                match (net_series(c, p.at), net_series(c, r)) {
                    (Some(a), Some(b)) => out.push(Probe { label, unit: "V", plus: a, minus: Some(b) }),
                    _ => problems.push(format!("Differential probe \"{label}\" has a point that touches no net (at {:?}, ref {:?}).", p.at, r)),
                }
            }
            _ => match net_series(c, p.at) {
                Some(a) => out.push(Probe { label, unit: "V", plus: a, minus: None }),
                None => problems.push(format!("Probe \"{label}\" at {:?} touches no net.", p.at)),
            },
        }
    }
    (out, problems)
}

fn series_values(w: &Waves, name: &str) -> Option<Vec<f64>> {
    if name == "0" {
        return Some(vec![0.0; w.t.len()]);
    }
    w.get(name).map(|s| s.values.clone())
}

pub fn probe_values(w: &Waves, p: &Probe) -> Option<Vec<f64>> {
    let a = series_values(w, &p.plus)?;
    match &p.minus {
        Some(m) => {
            let b = series_values(w, m)?;
            Some(a.iter().zip(b.iter()).map(|(x, y)| x - y).collect())
        }
        None => Some(a),
    }
}


pub fn param_text(v: &Value) -> String {
    match v {
        Value::Number(n) => n.as_f64().map(|x| si(x)).unwrap_or_else(|| n.to_string()),
        Value::String(s) => {
            if s.len() > 60 {
                format!("{}… ({} chars)", &s[..s.char_indices().nth(57).map(|(i, _)| i).unwrap_or(s.len())], s.len())
            } else {
                s.clone()
            }
        }
        Value::Bool(b) => b.to_string(),
        other => {
            let t = other.to_string();
            if t.chars().count() > 60 {
                // an array or object of non-ASCII text (Ω, µ): the cut must not land inside a character
                format!("{}…", &t[..t.char_indices().nth(57).map(|(i, _)| i).unwrap_or(t.len())])
            } else {
                t
            }
        }
    }
}

pub fn model_source(kind: &str, p: &serde_json::Map<String, Value>, lang: Lang) -> String {
    for k in ["lib", "file", "subckt", "model"] {
        if let Some(Value::String(s)) = p.get(k) {
            let suffix = if device_class(kind) == "exact" && k == "model" {
                lang.t(" (parameters as listed; built-in ngspice equations)", "（参数按所列；使用内置 ngspice 方程）")
            } else {
                ""
            };
            return format!("{k}: {s}{suffix}");
        }
    }
    match device_class(kind) {
        "exact" => lang.t("built-in, ngspice model equations and defaults (exact class)", "内置，使用 ngspice 模型方程与默认值（精确类别）").into(),
        "approximate" => lang.t("built-in behavioural model (approximate class)", "内置行为模型（近似类别）").into(),
        _ => "–".into(),
    }
}

/// The note under the part list about what the device classes mean.
pub fn device_note(lang: Lang) -> String {
    lang.t(
        "Exact-class parts use ngspice's own model equations and are compared with ngspice point by point. Approximate-class parts are built-in behavioural models. Vendor models are read from the library file named in the source column.",
        "精确类别元件使用 ngspice 自身的模型方程，并与 ngspice 逐点对比。近似类别元件为内置行为模型。厂商模型从“模型来源”列所指的库文件读取。",
    )
    .into()
}

/// Verification status of the device classes used (a table with its heading).
pub fn status_table(c: &Circuit, o: &ReportOptions) -> String {
    let lang = o.lang();
    let mut h = String::new();
    let status = load_status(o);
    // status key per part: "type:variant" (reg: "reg:<kind>") when the status has one, else the type
    let key = |p: &bs_engine::Part| -> String {
        let sub = if p.kind == "reg" { p.str("kind").map(str::to_string).or_else(|| Some("ldo".into())) } else { p.variant.clone() };
        if let Some(v) = sub {
            let k = format!("{}:{v}", p.kind);
            if status.iter().any(|s| s.device == k) {
                return k;
            }
        }
        p.kind.clone()
    };
    let mut kinds: Vec<String> = c.parts.iter().filter(|p| p.kind != "gnd").map(key).collect();
    kinds.sort();
    kinds.dedup();
    h.push_str(&format!(
        "<h3>{}</h3><table class=\"tight\"><thead><tr><th>{}</th><th>{}</th><th>{}</th><th class=\"n\">{}</th><th>{}</th></tr></thead>",
        lang.t("Verification status of the device models used", "所用器件模型的验证状态"),
        lang.t("Device", "器件"),
        lang.t("Class", "类别"),
        lang.t("Status against ngspice", "相对 ngspice 的状态"),
        lang.t("Worst error in the suite", "套件中的最大误差"),
        lang.t("Suite run", "套件运行时间")
    ));
    for k in &kinds {
        let st = status.iter().find(|s| &s.device == k);
        let (cls, txt, worst, date) = match st {
            Some(s) if s.class == "approximate" => (
                s.class.clone(),
                match s.approx_pct {
                    // 中文报表只给出误差范围：套件生成的说明是数据中的英文句子
                    Some(p) => {
                        if lang.is_zh() {
                            format!("<span class=\"warn\">近似 ±{} %</span>", crate::approx::pct(p))
                        } else {
                            format!("<span class=\"warn\">approximate +/-{} %</span> <span class=\"sub\">{}</span>", crate::approx::pct(p), esc(&s.approx_note))
                        }
                    }
                    None => {
                        if lang.is_zh() {
                            "<span class=\"warn\">未测量</span>".to_string()
                        } else {
                            format!("<span class=\"warn\">not measured</span> <span class=\"sub\">{}</span>", esc(&s.approx_note))
                        }
                    }
                },
                s.worst.clone(),
                s.date.clone(),
            ),
            Some(s) => (
                s.class.clone(),
                if s.analyses_pass == s.analyses {
                    if lang.is_zh() {
                        format!("<span class=\"pass\">已验证</span>（{} 个电路，{} / {} 项分析）", s.circuits, s.analyses_pass, s.analyses)
                    } else {
                        format!("<span class=\"pass\">verified</span> ({} of {} analyses in {} circuits)", s.analyses_pass, s.analyses, s.circuits)
                    }
                } else if lang.is_zh() {
                    format!("<span class=\"warn\">部分验证</span>（{} / {} 项分析通过）", s.analyses_pass, s.analyses)
                } else {
                    format!("<span class=\"warn\">partly verified</span> ({} of {} analyses pass)", s.analyses_pass, s.analyses)
                },
                s.worst.clone(),
                s.date.clone(),
            ),
            None => (
                device_class(k).to_string(),
                if device_class(k) == "exact" {
                    format!("<span class=\"warn\">{}</span>", lang.t("not in the suite", "不在套件中"))
                } else {
                    lang.t("approximate class: not compared with ngspice point by point", "近似类别：未与 ngspice 逐点对比").to_string()
                },
                "\u{2013}".into(),
                "\u{2013}".into(),
            ),
        };
        let cls_show = match cls.as_str() {
            "exact" => lang.t("exact", "精确"),
            "approximate" => lang.t("approximate", "近似"),
            _ => cls.as_str(),
        };
        // 套件把近似类别的误差写成 “approximate ±x %”，中文报表换成 “近似 ±x %”
        let worst_show = if lang.is_zh() {
            worst.strip_prefix("approximate ").map(|r| format!("近似 {r}")).unwrap_or_else(|| worst.clone())
        } else {
            worst.clone()
        };
        h.push_str(&format!("<tr><td>{}</td><td>{}</td><td>{}</td><td class=\"n\">{}</td><td class=\"sub\">{}</td></tr>", esc(k), esc(cls_show), txt, esc(&worst_show), esc(&date)));
    }
    h.push_str(&format!(
        "</table><p class=\"sub\">{}</p>",
        lang.t(
            "Exact-class devices are compared with ngspice by <code>bspice verify</code>. Tolerances are in docs/VERIFICATION.md.",
            "精确类别器件由 <code>bspice verify</code> 与 ngspice 对比。容差见 docs/VERIFICATION.md。"
        )
    ));
    h
}

/// Build the report. `file` names the circuit in messages and the header.
pub fn build(json: &str, file: &str, o: &ReportOptions) -> Result<String, String> {
    let parsed = bs_engine::parse(json).map_err(|d| format!("{file} cannot be parsed: {}", d.iter().map(|x| x.message.clone()).collect::<Vec<_>>().join(" | ")))?;
    build_circuit(parsed, file, o)
}

/// Report of an already netlisted circuit (e.g. from `bs_engine::load_path`, child sheets resolved).
pub fn build_circuit(c: Circuit, file: &str, o: &ReportOptions) -> Result<String, String> {
    use crate::report_run::{run_all, Ctx};
    let diags = bs_engine::validate(&c);
    let has_err = diags.iter().any(|d| d.is_error());
    let title = if c.file.name.is_empty() { file.to_string() } else { c.file.name.clone() };
    let (probes, probe_problems) = resolve_probes(&c);
    // an fft probe that is not in the circuit used to fall back to the first probe without a word
    if let Some(l) = &o.fft_probe {
        if !probes.iter().any(|p| &p.label == l) {
            let have: Vec<&str> = probes.iter().map(|p| p.label.as_str()).collect();
            return Err(if have.is_empty() {
                format!("The FFT probe `{l}` does not exist: the circuit has no probes. Add a probe or drop the FFT option.")
            } else {
                format!("The FFT probe `{l}` is not in the circuit; probes: {}.", have.join(", "))
            });
        }
    }
    let mut pre_diags = diags;
    let defs = match c.file.extra.get("measurements") {
        Some(v) => match serde_json::from_value::<Vec<bs_engine::measure::MeasureDef>>(v.clone()) {
            Ok(d) => d,
            Err(e) => {
                pre_diags.push(bs_engine::Diag::warning("W_MEASURE", format!("The saved measurements cannot be read and are left out: {e}."), "Open the Measure panel and re-enter them."));
                vec![]
            }
        },
        None => vec![],
    };
    // settings from the verification sidecar (x.verify.json) when the circuit has none of its own
    let side: Option<crate::Spec> = std::fs::read_to_string(crate::spec_path(std::path::Path::new(file))).ok().and_then(|t| serde_json::from_str(&t).ok());
    let mut cx = Ctx {
        so: SimOptions::for_circuit(&c),
        c: &c,
        o,
        file: file.to_string(),
        title,
        probes,
        probe_problems,
        defs,
        pre_diags,
        run_diags: vec![],
        has_err,
        op: None,
        tran: None,
        ac: None,
        dc: None,
        step: None,
        tol: None,
        fft: None,
        meas: vec![],
        msgs: Default::default(),
        side,
    };
    run_all(&mut cx);
    if crate::report_progress::stop_now() {
        return Err(crate::report_progress::CANCELLED.into());
    }
    crate::report_progress::stage(crate::report_run::STEP_WRITE);
    Ok(crate::report_sec::render(&cx))
}

#[cfg(test)]
mod tests {
    #[test]
    fn long_values_are_cut_between_characters() {
        let t = super::param_text(&serde_json::json!(["\u{3a9}".repeat(70)]));
        assert!(t.ends_with('\u{2026}') && t.chars().count() == 58, "{t}");
        let t = super::param_text(&serde_json::json!(["\u{3a9}".repeat(40)]));
        assert!(!t.ends_with('\u{2026}'), "it fits: {t}");
        assert!(super::param_text(&serde_json::json!("\u{3a9}".repeat(40))).contains("chars"));
    }

    #[test]
    fn svg_is_sanitised() {
        let s = super::safe_svg(r#"<?xml?><svg onload="x()" width="10"><script>alert(1)</script><rect onclick='y' x="1"/></svg>"#).unwrap();
        assert!(!s.contains("script") && !s.contains("onload") && !s.contains("onclick") && s.contains("<rect"), "{s}");
    }

    #[test]
    fn a_malformed_svg_file_is_refused_not_a_panic() {
        assert!(super::safe_svg("</svg> text <svg").is_none());
        assert!(super::safe_svg("<svg></svg>").is_some());
    }

    #[test]
    fn a_partial_run_keeps_the_other_devices_in_status_json() {
        let old = r#"[{"device":"res","class":"exact","circuits":3,"analyses":4,"analyses_pass":4,"worst":"op 1e-9 V","date":"d1"},
                      {"device":"npn","class":"exact","circuits":2,"analyses":3,"analyses_pass":3,"worst":"tran 0.01 %","date":"d1"}]"#;
        let fresh = r#"[{"device":"res","class":"exact","circuits":1,"analyses":2,"analyses_pass":2,"worst":"op 2e-9 V","date":"d2"},
                        {"device":"cap","class":"exact","circuits":1,"analyses":1,"analyses_pass":1,"worst":"","date":"d2"}]"#;
        let merged: Vec<super::DeviceStatus> = serde_json::from_str(&super::merge_status_json(Some(old), fresh)).unwrap();
        let names: Vec<&str> = merged.iter().map(|d| d.device.as_str()).collect();
        assert_eq!(names, ["res", "npn", "cap"], "kept npn, refreshed res, added cap");
        assert_eq!(merged[0].date, "d2");
        assert_eq!(merged[1].date, "d1");
        // no file yet: the fresh status as it is
        let first: Vec<super::DeviceStatus> = serde_json::from_str(&super::merge_status_json(None, fresh)).unwrap();
        assert_eq!(first.len(), 2);
    }

    use super::*;
    use bs_engine::tolerance::{self, Base, Mode, Spec};

    /// 10 V across two 1 kohm resistors, a probe on the middle, one saved measurement and ratings on R1.
    fn divider(extra_sim: serde_json::Value, r1_extra: serde_json::Value) -> String {
        let mut r1 = serde_json::json!({"id":"R1","type":"res","pins":[[0,0],[10,0]],"p":{"r":1000}});
        for (k, v) in r1_extra.as_object().cloned().unwrap_or_default() {
            r1[k] = v;
        }
        serde_json::json!({"bsc":1,"name":"Divider","description":"Half of ten volts.","sim": extra_sim,"parts":[
            {"id":"V1","type":"vdc","pins":[[0,0],[0,10]],"p":{"v":10}},
            r1,
            {"id":"R2","type":"res","pins":[[10,0],[10,10]],"p":{"r":1000}},
            {"id":"G","type":"gnd","pins":[[0,10]]}],
          "wires":[[10,10,0,10]],"labels":[{"name":"OUT","at":[10,0]}],
          "probes":[{"label":"V out","kind":"v","at":[10,0]}],
          "measurements":[{"name":"Out","kind":"final","signal":"V out","min":4.9,"max":5.1}]})
        .to_string()
    }

    /// The page without its fonts and styles, for assertion messages.
    fn body(h: &str) -> String {
        h.split("</style></head>").nth(1).unwrap_or(h).chars().take(6000).collect()
    }

    fn opts(v: serde_json::Value) -> ReportOptions {
        ReportOptions::from_json(&v).unwrap()
    }

    #[test]
    fn sections_pick_what_is_written() {
        let html = build(&divider(serde_json::json!({}), serde_json::json!({})), "d.bsc", &opts(serde_json::json!({"sections": "summary,diagnostics"}))).unwrap();
        assert!(html.contains("id=\"summary\"") && html.contains("id=\"diagnostics\""));
        for gone in ["parts", "tran", "ac", "dc", "step", "tol", "spectrum", "appendix"] {
            assert!(!html.contains(&format!("id=\"{gone}\"")), "{gone} was not asked for");
        }
        let all = build(&divider(serde_json::json!({}), serde_json::json!({})), "d.bsc", &ReportOptions::default()).unwrap();
        for (id, _) in SECTIONS {
            assert!(all.contains(&format!("id=\"{id}\"")), "{id} missing from the full report");
        }
    }

    #[test]
    fn bad_options_are_refused_with_the_valid_ones() {
        let e = ReportOptions::from_json(&serde_json::json!({"sections": ["tran", "bogus"]})).unwrap_err();
        assert!(e.contains("`bogus`") && e.contains("summary, parts, tran"), "{e}");
        assert!(ReportOptions::from_json(&serde_json::json!({"theme": "pink"})).unwrap_err().contains("dark, light or auto"));
        let o = ReportOptions::from_json(&serde_json::json!({"sections": ["all"], "runMissing": true, "ran": ["tran"], "theme": "Light"})).unwrap();
        assert!(o.sections.is_none() && o.run_missing && o.ran == Some(vec!["tran".to_string()]) && o.theme.as_deref() == Some("light"));
    }

    #[test]
    fn an_analysis_with_no_setup_is_a_note_until_run_missing() {
        // no probes, nothing saved: nothing runs by itself
        let mut v: serde_json::Value = serde_json::from_str(&divider(serde_json::json!({}), serde_json::json!({}))).unwrap();
        v["probes"] = serde_json::json!([]);
        let doc = v.to_string();
        let plain = build(&doc, "d.bsc", &opts(serde_json::json!({"sections": ["tran", "dc", "tol", "spectrum"]}))).unwrap();
        assert!(plain.contains("The transient was not run.") && plain.contains("The tolerance analysis was not run."), "{}", body(&plain));
        let run = build(&doc, "d.bsc", &opts(serde_json::json!({"sections": ["dc", "tol"], "runMissing": true}))).unwrap();
        assert!(run.contains("DC sweep</h3>") && run.contains("Monte Carlo, 200 runs, seed 1"), "the defaults ran");
        assert!(!run.contains("The tolerance analysis was not run."));
    }

    #[test]
    fn the_session_decides_which_analyses_count_as_run() {
        let doc = divider(serde_json::json!({"simulate": {"stop": 0.001, "maxStep": 1e-5}}), serde_json::json!({}));
        let o = |ran: serde_json::Value| opts(serde_json::json!({"sections": ["tran"], "ran": ran}));
        // the circuit has a transient setup, but the session did not run one
        assert!(build(&doc, "d.bsc", &o(serde_json::json!([]))).unwrap().contains("The transient was not run."));
        let t = build(&doc, "d.bsc", &o(serde_json::json!(["tran"]))).unwrap();
        assert!(t.contains("<svg class=\"chart\"") && !t.contains("was not run"));
    }

    #[test]
    fn tolerance_numbers_are_the_engines() {
        let sim = serde_json::json!({"tol": {"base": "op", "mode": "mc", "runs": 60, "seed": 5}});
        let doc = divider(sim, serde_json::json!({"tol": 2}));
        let html = build(&doc, "d.bsc", &opts(serde_json::json!({"sections": ["summary", "tol"]}))).unwrap();
        let c = bs_engine::parse(&doc).unwrap();
        let defs: Vec<bs_engine::measure::MeasureDef> = serde_json::from_value(c.file.extra["measurements"].clone()).unwrap();
        let rep = tolerance::run(&c, &Spec { base: Base::Op, mode: Mode::Mc, n: 60, seed: 5, metric: 0, keep: false }, &defs).unwrap();
        let s = &rep.stats[0];
        let q = crate::report_html::qm;
        assert!(html.contains(&q(s.mean, &s.unit)) && html.contains(&q(s.sigma, &s.unit)) && html.contains(&q(s.min, &s.unit)) && html.contains(&q(s.max, &s.unit)), "statistics row");
        assert!(html.contains(&format!("Yield {}", crate::report_html::pct(rep.yield_pct.unwrap()))), "yield {:?}", rep.yield_pct);
        assert!(html.contains("seed 5") && html.contains("60 Monte Carlo runs"));
    }

    #[test]
    fn the_summary_says_pass_or_fail_in_words() {
        let ok = build(&divider(serde_json::json!({}), serde_json::json!({})), "d.bsc", &opts(serde_json::json!({"sections": ["summary"]}))).unwrap();
        assert!(ok.contains("The measurement with limits passes") && ok.contains("PASS") && ok.contains("Tolerance not run"), "{}", body(&ok));
        let bad = divider(serde_json::json!({}), serde_json::json!({})).replace("\"max\":5.1", "\"max\":4.95");
        let r = build(&bad, "d.bsc", &opts(serde_json::json!({"sections": ["summary"]}))).unwrap();
        assert!(r.contains("1 of 1 measurements fail") && r.contains("FAIL"), "{}", body(&r));
    }

    #[test]
    fn ratings_give_a_margin_and_an_overstress_verdict() {
        // R1 dissipates 25 mW: rated 100 mW leaves 75 percent, rated 10 mW is over
        let good = build(&divider(serde_json::json!({}), serde_json::json!({"prated": 0.1})), "d.bsc", &opts(serde_json::json!({"sections": ["summary", "parts"]}))).unwrap();
        assert!(good.contains("No overstress") && good.contains("75 %") && good.contains(">OK<") && good.contains("Peak in the transient"), "{}", body(&good));
        let bad = build(&divider(serde_json::json!({}), serde_json::json!({"prated": 0.01})), "d.bsc", &opts(serde_json::json!({"sections": ["summary", "parts", "diagnostics"]}))).unwrap();
        assert!(bad.contains("1 overstress warning") && bad.contains(">OVER<") && bad.contains("-150 %") && bad.contains("W_OVER_POWER"), "{}", body(&bad));
    }

    #[test]
    fn a_report_is_one_inert_file() {
        let html = build(&divider(serde_json::json!({"tol": {"base": "op", "runs": 20}}), serde_json::json!({})), "d.bsc", &ReportOptions::default()).unwrap();
        assert!(!html.contains("<script") && !html.contains("src=\"http") && !html.contains("href=\"http") && !html.contains("googleapis"));
        assert!(html.contains("@page") && html.contains("break-before:page") && html.contains("data:font/woff2"));
        let text = html.split("</style></head>").nth(1).unwrap();
        assert!(!text.contains("NaN") && !text.contains("inf ") && !text.contains("Infinity"), "no non-finite numbers in the page");
        assert!(!html.contains("\u{2014}"), "no em dash");
        assert!(html.contains("data-theme=\"auto\""));
        assert!(build(&divider(serde_json::json!({}), serde_json::json!({})), "d.bsc", &opts(serde_json::json!({"theme": "dark"}))).unwrap().contains("data-theme=\"dark\""));
    }

    #[test]
    fn the_reference_run_is_drawn_dashed() {
        let doc = divider(serde_json::json!({"simulate": {"stop": 0.001, "maxStep": 1e-5}}), serde_json::json!({}));
        let o = opts(serde_json::json!({"sections": ["tran"], "reference": {"kind": "tran", "label": "Transient 1 ms", "x": [0, 0.0005, 0.001], "series": [{"name": "V out", "values": [4, 4.5, 4]}]}}));
        let html = build(&doc, "d.bsc", &o).unwrap();
        assert!(html.contains("stroke-dasharray=\"5 4\"") && html.contains("kept reference run, Transient 1 ms"), "{}", body(&html));
    }

    #[test]
    fn the_report_follows_the_interface_language() {
        let doc = divider(serde_json::json!({}), serde_json::json!({}));
        let en = build(&doc, "d.bsc", &opts(serde_json::json!({"sections": ["summary", "parts"]}))).unwrap();
        let zh = build(&doc, "d.bsc", &opts(serde_json::json!({"sections": ["summary", "parts"], "language": "zh-CN"}))).unwrap();
        assert!(en.contains("Schematic and parts") && en.contains("Verdicts") && en.contains("Part list"), "{}", body(&en));
        assert!(zh.contains("原理图与元件") && zh.contains("结论") && zh.contains("元件清单"), "{}", body(&zh));
        assert!(!zh.contains("Schematic and parts") && !zh.contains("Part list") && !zh.contains("Verdicts"), "中文报表不应留下英文栏目名");
        assert!(zh.contains("lang=\"zh\"") && en.contains("lang=\"en\""));
        // 全部栏目一起构建时，中文报表里不应留下英文栏目、标题或提示句
        let full = build(&doc, "d.bsc", &opts(serde_json::json!({"language": "zh"}))).unwrap();
        for gone in [
            "Schematic and parts",
            "Part list",
            "Verdicts",
            "Named measurements",
            "was not run",
            "Settings used",
            "Verification status of the device models used",
            "Generated by BetterSPICE. Print",
            "Operating point against ratings",
            "Toleranced parts",
            "Gain and bandwidth",
            "Measurements per step",
            "Convergence doctor",
            "SPICE netlist",
            "Diagnostics and run notes",
            "Analyses in this report",
            "Tolerance not run",
        ] {
            assert!(!full.contains(gone), "中文报表中仍有英文：{gone}");
        }
        // 动态句子也要有中文版本
        let ran = build(&doc, "d.bsc", &opts(serde_json::json!({"language": "zh", "runMissing": true, "sections": ["tran"]}))).unwrap();
        assert!(ran.contains("0 至") && ran.contains("最大步长") && ran.contains("积分方法"), "{}", body(&ran));
        assert!(!ran.contains("0 to ") && !ran.contains("points kept"), "瞬态说明仍是英文");
        // zh、zh_CN 与任意大小写都按中文处理；缺省或其它值是英文
        assert_eq!(ReportOptions::from_json(&serde_json::json!({"language": "ZH_cn"})).unwrap().lang(), Lang::Zh);
        assert_eq!(ReportOptions::from_json(&serde_json::json!({"language": "zh"})).unwrap().lang(), Lang::Zh);
        assert_eq!(ReportOptions::from_json(&serde_json::json!({"language": "en"})).unwrap().lang(), Lang::En);
        assert_eq!(ReportOptions::default().lang(), Lang::En);
    }

    #[test]
    fn base64() {
        assert_eq!(super::b64(b"Man"), "TWFu");
        assert_eq!(super::b64(b"Ma"), "TWE=");
        assert_eq!(super::b64(b"M"), "TQ==");
    }
}
