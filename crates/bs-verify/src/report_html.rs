//! Page, number formatting and section renderers of the circuit report. The data comes from `report::Ctx` (the analyses
//! that were run); every function here only turns it into HTML or SVG, so the builders are testable without an engine run.

use bs_engine::measure::MeasureResult;

use crate::html::esc;
use crate::report::Lang;

/// Barlow, embedded so the report is one file and looks the same offline (SIL Open Font License, ui/public/fonts).
const FONT_400: &[u8] = include_bytes!("../../../ui/public/fonts/barlow-latin-400-normal.woff2");
const FONT_500: &[u8] = include_bytes!("../../../ui/public/fonts/barlow-latin-500-normal.woff2");
const FONT_600: &[u8] = include_bytes!("../../../ui/public/fonts/barlow-latin-600-normal.woff2");

use crate::report::b64;

/// Report-only styles over the shared verification page style (`html::CSS`): paper theme, page breaks, verdict tiles.
const EXTRA_CSS: &str = r#"
html[data-theme=light]{--ground:#FFFFFF;--surface:#F6F6F4;--raised:#FAFAFA;--rule:#D8D8D8;--text:#1A1A1A;--muted:#555555;--faint:#888888;
--accent-text:#BA4E00;--scope-bg:#FFFFFF;--tr2:#B08900;--ng:#1A1A1A;--ok:#15803D;--danger:#C62828;--warn:#B45309}
@media (prefers-color-scheme: light){html[data-theme=auto]{--ground:#FFFFFF;--surface:#F6F6F4;--raised:#FAFAFA;--rule:#D8D8D8;--text:#1A1A1A;--muted:#555555;--faint:#888888;
--accent-text:#BA4E00;--scope-bg:#FFFFFF;--tr2:#B08900;--ng:#1A1A1A;--ok:#15803D;--danger:#C62828;--warn:#B45309}}
main{max-width:980px}
th{text-transform:none;letter-spacing:0;font-size:12px}
section.sec{margin:0 0 8px}
section.sec>h2:first-child{margin-top:44px}
h1{border-bottom:2px solid var(--accent);padding-bottom:6px}
svg.chart{width:100%;height:auto;display:block}
svg.chart .mk{font-size:10px;font-weight:600;paint-order:stroke;stroke:var(--scope-bg);stroke-width:3px;stroke-linejoin:round}
.plot{margin:0 0 12px;padding:6px 8px}
.plot .cap{font-size:12px;color:var(--muted);margin:4px 0 0}
.verdicts{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:10px 0 16px}
.v{border:1px solid var(--rule);border-left:4px solid var(--faint);padding:8px 12px;background:var(--surface)}
.v b{display:block;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:500}
.v span{font-size:15px;font-weight:600}
.v.pass{border-left-color:var(--ok)}.v.warn{border-left-color:var(--warn)}.v.fail{border-left-color:var(--danger)}
.v.pass span{color:var(--ok)}.v.warn span{color:var(--warn)}.v.fail span{color:var(--danger)}
.v small{display:block;color:var(--muted);font-size:12px;margin-top:2px;font-weight:400}
.na{color:var(--muted)}
.note{border:1px solid var(--rule);border-left:4px solid var(--accent);padding:8px 12px;margin:10px 0;background:var(--surface)}
.note.notrun{border-left-color:var(--faint);color:var(--muted)}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}
.stats div{border:1px solid var(--rule);padding:6px 12px;min-width:112px;background:var(--surface)}
.stats b{display:block;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.stats span{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.lgd{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12px;margin:-4px 0 12px}.lgd span{display:inline-flex;align-items:center;gap:6px}.lgd i{display:inline-block;width:22px;height:0}
.twocol{display:grid;grid-template-columns:1fr 1fr;gap:12px}
table.tight td,table.tight th{padding:3px 8px 3px 0;font-size:13px}
pre.net{font-size:11px;line-height:1.35;white-space:pre-wrap;word-break:break-all}
footer.end{margin-top:40px;color:var(--muted);font-size:12px;border-top:1px solid var(--rule);padding-top:8px}
@page{size:A4;margin:14mm 12mm}
@media print{
html{font-size:12.5px}
section.sec{break-before:page}
section.sec:first-of-type{break-before:auto}
section.sec>h2:first-child{margin-top:0;border-top:none;padding-top:0}
tr,.v,.note,.stats div{break-inside:avoid}
thead{display:table-header-group}
svg.chart{break-inside:avoid}
h3,h4{break-after:avoid}
.plot{break-inside:avoid}
pre.net{font-size:9px}
}
"#;

/// The page head: embedded fonts, styles, `theme` is "dark", "light" or "auto" (the viewer's own colour scheme).
pub fn head(title: &str, theme: &str, lang: Lang) -> String {
    let theme = match theme {
        "light" | "dark" => theme,
        _ => "auto",
    };
    let face = |w: u32, d: &[u8]| format!("@font-face{{font-family:Barlow;font-weight:{w};font-style:normal;font-display:swap;src:url(data:font/woff2;base64,{}) format('woff2')}}", b64(d));
    format!(
        "<!doctype html>\n<html lang=\"{}\" data-theme=\"{theme}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"color-scheme\" content=\"light dark\">\n<title>{}</title>\n<style>{}{}{}{}{}</style></head><body>\n",
        if lang.is_zh() { "zh" } else { "en" },
        esc(title),
        face(400, FONT_400),
        face(500, FONT_500),
        face(600, FONT_600),
        crate::html::CSS,
        EXTRA_CSS
    )
}

// ------------------------------------------------------------------------------------------------ numbers

const PREFIX: &[(f64, &str)] = &[(1e12, "T"), (1e9, "G"), (1e6, "M"), (1e3, "k"), (1.0, ""), (1e-3, "m"), (1e-6, "\u{b5}"), (1e-9, "n"), (1e-12, "p"), (1e-15, "f")];

fn trim_zeros(mut t: String) -> String {
    if t.contains('.') {
        while t.ends_with('0') {
            t.pop();
        }
        if t.ends_with('.') {
            t.pop();
        }
    }
    if t == "-0" {
        t = "0".into();
    }
    t
}

/// Scientific notation with the zeros of the mantissa trimmed ("9e69", "1.2e-30").
fn exp_fmt(x: f64, digits: usize) -> String {
    let t = format!("{x:.digits$e}");
    match t.split_once('e') {
        Some((m, e)) => format!("{}e{e}", trim_zeros(m.to_string())),
        None => t,
    }
}

/// Four significant digits, no trailing zeros ("4.7", "10.05", "1.2e-30").
pub fn sig4(v: f64) -> String {
    if !v.is_finite() {
        return "\u{2013}".into();
    }
    let a = v.abs();
    if a == 0.0 {
        return "0".into();
    }
    if !(1e-4..1e7).contains(&a) {
        return exp_fmt(v, 3);
    }
    let dec = if a >= 1000.0 {
        0
    } else if a >= 100.0 {
        1
    } else if a >= 10.0 {
        2
    } else if a >= 1.0 {
        3
    } else {
        // 0.0123 -> 4 significant digits
        (3.0 - a.log10().floor()) as usize
    };
    trim_zeros(format!("{v:.dec$}"))
}

/// A number with an SI prefix and unit: "4.7 k\u{3a9}", "-12.5 mV", "0 A". Values beyond the prefixes print as an exponent.
pub fn q(x: f64, unit: &str) -> String {
    if !x.is_finite() {
        return "\u{2013}".into();
    }
    let join = |n: String, p: &str| {
        let u = format!("{p}{unit}");
        if u.is_empty() {
            n
        } else {
            format!("{n} {u}")
        }
    };
    if x == 0.0 {
        return join("0".into(), "");
    }
    let a = x.abs();
    if a >= 1e15 || a < 1e-15 {
        return join(exp_fmt(x, 2), "");
    }
    let mut k = PREFIX.iter().position(|(s, _)| a >= s * 0.99995).unwrap_or(PREFIX.len() - 1);
    loop {
        let (s, p) = PREFIX[k];
        let n = sig4(x / s);
        // 999.97 m rounds to 1000 m: move to the next prefix up
        if n.trim_start_matches('-').parse::<f64>().is_ok_and(|v| v >= 1000.0) && k > 0 {
            k -= 1;
            continue;
        }
        return join(n, p);
    }
}

/// A figure with a fixed unit that takes no prefix ("%", "dB", degrees).
pub fn plain(x: f64, unit: &str) -> String {
    if !x.is_finite() {
        return "\u{2013}".into();
    }
    let u = if unit == "deg" { "\u{b0}" } else { unit };
    let n = sig4(x);
    if u == "\u{b0}" {
        format!("{n}{u}")
    } else if u.is_empty() {
        n
    } else {
        format!("{n} {u}")
    }
}

/// A value in its measurement unit: percent, dB and degrees stay as they are, other units take a prefix.
pub fn qm(x: f64, unit: &str) -> String {
    match unit {
        "%" | "dB" | "deg" | "\u{b0}" => plain(x, unit),
        _ => q(x, unit),
    }
}

/// A small ratio as a percent without an exponent ("0.000003 %").
pub fn pct_fine(x: f64, lang: Lang) -> String {
    if !x.is_finite() {
        return "\u{2013}".into();
    }
    if x.abs() >= 1.0 {
        return format!("{} %", sig4(x));
    }
    if x.abs() < 1e-6 {
        return if x == 0.0 { "0 %".into() } else { lang.t("less than 0.0000001 %", "小于 0.0000001 %").into() };
    }
    let dec = (3.0 - x.abs().log10().floor()).clamp(3.0, 8.0) as usize;
    format!("{} %", trim_zeros(format!("{x:.dec$}")))
}

pub fn pct(x: f64) -> String {
    if !x.is_finite() {
        return "\u{2013}".into();
    }
    format!("{} %", trim_zeros(format!("{x:.1}")))
}

pub fn opt(v: Option<f64>, unit: &str) -> String {
    v.map(|x| q(x, unit)).unwrap_or_else(|| "\u{2013}".into())
}

pub fn limits_text(min: Option<f64>, max: Option<f64>, unit: &str, lang: Lang) -> String {
    match (min, max) {
        (None, None) => "\u{2013}".into(),
        (Some(a), None) => format!("{} {}", lang.t("min", "最小"), qm(a, unit)),
        (None, Some(b)) => format!("{} {}", lang.t("max", "最大"), qm(b, unit)),
        (Some(a), Some(b)) => format!("{} {} {}", qm(a, unit), lang.t("to", "至"), qm(b, unit)),
    }
}

pub fn verdict_cell(pass: Option<bool>, lang: Lang) -> &'static str {
    if lang.is_zh() {
        match pass {
            Some(true) => "<span class=\"pass\">通过</span>",
            Some(false) => "<span class=\"fail\">失败</span>",
            None => "<span class=\"na\">无限值</span>",
        }
    } else {
        match pass {
            Some(true) => "<span class=\"pass\">PASS</span>",
            Some(false) => "<span class=\"fail\">FAIL</span>",
            None => "<span class=\"na\">no limit</span>",
        }
    }
}

/// Plain-text label for a measurement result (value or the reason it has none).
pub fn measure_value(m: &MeasureResult) -> String {
    match m.value {
        Some(v) => qm(v, &m.unit),
        None => "\u{2013}".into(),
    }
}

pub fn th(cols: &[&str]) -> String {
    let mut s = String::from("<thead><tr>");
    for c in cols {
        if let Some(r) = c.strip_prefix('>') {
            s.push_str(&format!("<th class=\"n\">{}</th>", esc(r)));
        } else {
            s.push_str(&format!("<th>{}</th>", esc(c)));
        }
    }
    s.push_str("</tr></thead>");
    s
}

pub fn stat_tile(label: &str, value: &str) -> String {
    format!("<div><b>{}</b><span>{}</span></div>", esc(value), esc(label))
}

/// One verdict tile: `state` is pass, warn, fail or na.
pub fn verdict_tile(title: &str, state: &str, text: &str, detail: &str) -> String {
    format!("<div class=\"v {state}\"><b>{}</b><span>{}</span>{}</div>", esc(title), esc(text), if detail.is_empty() { String::new() } else { format!("<small>{}</small>", esc(detail)) })
}

pub fn not_run(what: &str, why: &str, lang: Lang) -> String {
    if lang.is_zh() {
        format!("<div class=\"note notrun\"><b>{what}未运行。</b> {}</div>", esc(why))
    } else {
        format!("<div class=\"note notrun\"><b>{} was not run.</b> {}</div>", esc(what), esc(why))
    }
}

pub fn failed(what: &str, why: &str, lang: Lang) -> String {
    if lang.is_zh() {
        format!("<div class=\"note\"><b class=\"fail\">{what}失败。</b> {}</div>", esc(why))
    } else {
        format!("<div class=\"note\"><b class=\"fail\">{} failed.</b> {}</div>", esc(what), esc(why))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_have_four_significant_digits_and_no_noise() {
        assert_eq!(q(4700.0, "\u{3a9}"), "4.7 k\u{3a9}");
        assert_eq!(q(0.0125, "V"), "12.5 mV");
        assert_eq!(q(3.3000000000000003, "V"), "3.3 V");
        assert_eq!(q(0.9999996, "V"), "1 V");
        assert_eq!(q(999.97e-3, "V"), "1 V");
        assert_eq!(q(0.0, "A"), "0 A");
        assert_eq!(q(-2.2e-6, "F"), "-2.2 \u{b5}F");
        assert_eq!(q(f64::NAN, "V"), "\u{2013}");
        assert_eq!(q(9.0e69, "A"), "9e69 A");
        assert_eq!(q(5.0, ""), "5");
        assert_eq!(sig4(123456.0), "123456");
        assert_eq!(sig4(0.001234567), "0.001235");
        assert_eq!(plain(-3.0103, "dB"), "-3.01 dB");
        assert_eq!(plain(61.8, "deg"), "61.8\u{b0}");
        assert_eq!(pct(97.5), "97.5 %");
        assert_eq!(pct(100.0), "100 %");
        assert_eq!(pct_fine(0.0000031, Lang::En), "0.0000031 %");
        assert_eq!(pct_fine(0.0123, Lang::En), "0.0123 %");
        assert_eq!(pct_fine(12.34, Lang::En), "12.34 %");
        assert_eq!(pct_fine(1e-9, Lang::En), "less than 0.0000001 %");
    }

    #[test]
    fn the_head_is_one_file_with_fonts_and_a_theme() {
        let h = head("a <b>", "light", Lang::En);
        assert!(h.contains("data-theme=\"light\"") && h.contains("data:font/woff2;base64,") && h.contains("a &lt;b&gt;"));
        assert!(!h.contains("googleapis"), "no external request");
        assert!(head("x", "weird", Lang::En).contains("data-theme=\"auto\""));
    }

    #[test]
    fn limits_read_in_words() {
        assert_eq!(limits_text(None, None, "V", Lang::En), "\u{2013}");
        assert_eq!(limits_text(Some(4.5), Some(5.5), "V", Lang::En), "4.5 V to 5.5 V");
        assert_eq!(limits_text(None, Some(2.0), "%", Lang::En), "max 2 %");
        assert_eq!(limits_text(Some(4.5), Some(5.5), "V", Lang::Zh), "4.5 V 至 5.5 V");
    }
}
