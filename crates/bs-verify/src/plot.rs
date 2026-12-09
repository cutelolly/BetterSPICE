//! Inline SVG line charts for the HTML reports (no scripts, no external assets).
//! Colours come from CSS custom properties defined by the page (`--tr1`, `--rule`, ...), so the
//! print stylesheet can switch the whole report to a light ground.

use crate::report::Lang;

pub struct Trace<'a> {
    pub x: &'a [f64],
    pub y: &'a [f64],
    /// CSS colour, usually `var(--tr1)`.
    pub color: &'a str,
    pub dashed: bool,
    pub width: f64,
    pub label: &'a str,
}

pub struct Axes<'a> {
    pub log_x: bool,
    pub x_unit: &'a str,
    pub y_unit: &'a str,
    pub width: f64,
    pub height: f64,
    /// Optional fixed y range.
    pub y_range: Option<(f64, f64)>,
    pub title: &'a str,
    /// Reference lines drawn over the traces (limits, -3 dB points, crossings).
    pub marks: &'a [Mark<'a>],
    /// The first `faint` traces are drawn thin and see-through (a cloud of runs behind the nominal curve).
    pub faint: usize,
}

/// A labelled reference line: vertical at an x value, or horizontal at a y value.
pub struct Mark<'a> {
    pub vertical: bool,
    pub value: f64,
    pub label: &'a str,
    /// CSS colour, for example `var(--warn)`.
    pub color: &'a str,
}

impl Default for Axes<'_> {
    fn default() -> Self {
        Axes { log_x: false, x_unit: "s", y_unit: "V", width: 640.0, height: 220.0, y_range: None, title: "", marks: &[], faint: 0 }
    }
}

/// SI-prefixed number for tick labels ("2.5m", "10k").
pub fn si(x: f64) -> String {
    if x == 0.0 || !x.is_finite() {
        return if x == 0.0 { "0".into() } else { format!("{x}") };
    }
    let a = x.abs();
    let pre = [(1e12, "T"), (1e9, "G"), (1e6, "M"), (1e3, "k"), (1.0, ""), (1e-3, "m"), (1e-6, "u"), (1e-9, "n"), (1e-12, "p"), (1e-15, "f")];
    for (s, p) in pre {
        if a >= s * 0.9999999 {
            let v = x / s;
            let t = format!("{:.3}", v);
            let t = t.trim_end_matches('0').trim_end_matches('.').to_string();
            return format!("{t}{p}");
        }
    }
    format!("{x:.2e}")
}

fn nice_step(span: f64, n: f64) -> f64 {
    let raw = span / n;
    let mag = 10f64.powf(raw.log10().floor());
    let f = raw / mag;
    let nf = if f < 1.5 {
        1.0
    } else if f < 3.0 {
        2.0
    } else if f < 7.0 {
        5.0
    } else {
        10.0
    };
    nf * mag
}

fn ticks(lo: f64, hi: f64, n: f64) -> Vec<f64> {
    if !(hi > lo) {
        return vec![lo];
    }
    let st = nice_step(hi - lo, n);
    let mut v = vec![];
    let mut t = (lo / st).ceil() * st;
    while t <= hi + st * 1e-9 {
        v.push(if t.abs() < st * 1e-9 { 0.0 } else { t });
        t += st;
    }
    v
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A tick label: SI prefix for volts, seconds ..., plain numbers for dB, degrees and percent ("-19mdB" reads wrong).
fn tick_text(t: f64, unit: &str) -> String {
    if matches!(unit, "dB" | "\u{b0}" | "%" | "dBV" | "dBA" | "dBc") {
        let a = t.abs();
        let dec = if a >= 100.0 || a == 0.0 { 0 } else if a >= 10.0 { 1 } else if a >= 1.0 { 2 } else { 4 };
        let mut n = format!("{t:.dec$}");
        if n.contains('.') {
            n = n.trim_end_matches('0').trim_end_matches('.').to_string();
        }
        format!("{n}{}", esc(unit))
    } else {
        format!("{}{}", si(t), esc(unit))
    }
}

/// Render traces into an SVG string.
pub fn chart(traces: &[Trace], ax: &Axes) -> String {
    let (w, h) = (ax.width, ax.height);
    let (ml, mr, mt, mb) = (58.0, 26.0, if ax.title.is_empty() { 10.0 } else { 24.0 }, 28.0);
    let (pw, ph) = (w - ml - mr, h - mt - mb);
    let tx = |x: f64| if ax.log_x { x.max(1e-300).log10() } else { x };
    let (mut xlo, mut xhi, mut ylo, mut yhi) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for t in traces {
        for (&x, &y) in t.x.iter().zip(t.y.iter()) {
            if !x.is_finite() || !y.is_finite() || (ax.log_x && x <= 0.0) {
                continue;
            }
            xlo = xlo.min(tx(x));
            xhi = xhi.max(tx(x));
            ylo = ylo.min(y);
            yhi = yhi.max(y);
        }
    }
    if let Some((a, b)) = ax.y_range {
        ylo = a;
        yhi = b;
    }
    if !xlo.is_finite() {
        xlo = 0.0;
        xhi = 1.0;
    }
    if !ylo.is_finite() {
        ylo = -1.0;
        yhi = 1.0;
    }
    if xhi <= xlo {
        xhi = xlo + 1.0;
    }
    let scale = yhi.abs().max(ylo.abs());
    if yhi - ylo <= 1e-9 * scale + 1e-12 {
        // a flat trace (or one that only differs by rounding noise): a range around it, not noise-sized tick labels
        let m = if scale > 1e-9 { scale * 0.05 } else { 1.0 };
        let mid = 0.5 * (yhi + ylo);
        ylo = mid - m;
        yhi = mid + m;
    }
    let pad = (yhi - ylo) * 0.06;
    ylo -= pad;
    yhi += pad;
    let px = |x: f64| ml + (tx(x) - xlo) / (xhi - xlo) * pw;
    let py = |y: f64| mt + (yhi - y) / (yhi - ylo) * ph;
    let mut s = format!(
        "<svg class=\"chart\" viewBox=\"0 0 {w} {h}\" width=\"{w}\" height=\"{h}\" xmlns=\"http://www.w3.org/2000/svg\" role=\"img\"><title>{}</title>",
        esc(ax.title)
    );
    s.push_str(&format!("<rect x=\"{ml}\" y=\"{mt}\" width=\"{pw}\" height=\"{ph}\" fill=\"var(--scope-bg)\" stroke=\"var(--rule)\" stroke-width=\"1\"/>"));
    if !ax.title.is_empty() {
        s.push_str(&format!("<text x=\"{ml}\" y=\"15\" class=\"ct\">{}</text>", esc(ax.title)));
    }
    // y grid
    for t in ticks(ylo, yhi, 5.0) {
        let y = py(t);
        s.push_str(&format!("<line x1=\"{ml}\" x2=\"{}\" y1=\"{y:.1}\" y2=\"{y:.1}\" stroke=\"var(--rule)\" stroke-width=\"1\"/>", ml + pw));
        s.push_str(&format!("<text x=\"{}\" y=\"{:.1}\" class=\"tk\" text-anchor=\"end\">{}</text>", ml - 5.0, y + 3.5, tick_text(t, ax.y_unit)));
    }
    // x grid
    if ax.log_x {
        let (d0, d1) = (xlo.floor() as i32, xhi.ceil() as i32);
        let every = ((d1 - d0) as f64 / 8.0).ceil().max(1.0) as i32;
        for d in d0..=d1 {
            let lx = d as f64;
            if lx < xlo - 1e-9 || lx > xhi + 1e-9 {
                continue;
            }
            let x = ml + (lx - xlo) / (xhi - xlo) * pw;
            s.push_str(&format!("<line x1=\"{x:.1}\" x2=\"{x:.1}\" y1=\"{mt}\" y2=\"{}\" stroke=\"var(--rule)\" stroke-width=\"1\"/>", mt + ph));
            if (d - d0) % every == 0 {
                s.push_str(&format!("<text x=\"{x:.1}\" y=\"{}\" class=\"tk\" text-anchor=\"middle\">{}{}</text>", mt + ph + 16.0, si(10f64.powi(d)), esc(ax.x_unit)));
            }
        }
    } else {
        for t in ticks(xlo, xhi, 6.0) {
            let x = ml + (t - xlo) / (xhi - xlo) * pw;
            s.push_str(&format!("<line x1=\"{x:.1}\" x2=\"{x:.1}\" y1=\"{mt}\" y2=\"{}\" stroke=\"var(--rule)\" stroke-width=\"1\"/>", mt + ph));
            s.push_str(&format!("<text x=\"{x:.1}\" y=\"{}\" class=\"tk\" text-anchor=\"middle\">{}{}</text>", mt + ph + 16.0, si(t), esc(ax.x_unit)));
        }
    }
    for (ti, t) in traces.iter().enumerate() {
        let mut d = String::new();
        let mut pen = false;
        for (&x, &y) in t.x.iter().zip(t.y.iter()) {
            if !x.is_finite() || !y.is_finite() || (ax.log_x && x <= 0.0) {
                pen = false;
                continue;
            }
            let yy = py(y).clamp(mt - 2.0, mt + ph + 2.0);
            d.push_str(&format!("{}{:.1},{:.1}", if pen { "L" } else { "M" }, px(x), yy));
            pen = true;
        }
        let dash = if t.dashed { " stroke-dasharray=\"5 4\"" } else { "" };
        if ti < ax.faint {
            s.push_str(&format!("<path d=\"{d}\" fill=\"none\" stroke=\"{}\" stroke-width=\"0.9\" stroke-opacity=\"0.22\" stroke-linejoin=\"round\"/>", t.color));
            continue;
        }
        s.push_str(&format!(
            "<path d=\"{d}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{}\"{dash} stroke-linejoin=\"round\"><title>{}</title></path>",
            t.color,
            t.width,
            esc(t.label)
        ));
    }
    // reference lines
    for (mi, m) in ax.marks.iter().enumerate() {
        if !m.value.is_finite() || (ax.log_x && m.vertical && m.value <= 0.0) {
            continue;
        }
        if m.vertical {
            let lxv = tx(m.value);
            if lxv < xlo || lxv > xhi {
                continue;
            }
            let x = px(m.value);
            s.push_str(&format!("<line x1=\"{x:.1}\" x2=\"{x:.1}\" y1=\"{mt}\" y2=\"{}\" stroke=\"{}\" stroke-width=\"1.2\" stroke-dasharray=\"4 3\"/>", mt + ph, m.color));
            let anchor = if x > ml + pw * 0.8 { "end" } else { "start" };
            let dx = if anchor == "end" { -3.0 } else { 3.0 };
            s.push_str(&format!("<text x=\"{:.1}\" y=\"{:.1}\" class=\"mk\" text-anchor=\"{anchor}\" style=\"fill:{}\">{}</text>", x + dx, mt + ph - 4.0 - 11.0 * (mi % 3) as f64, m.color, esc(m.label)));
        } else {
            if m.value < ylo || m.value > yhi {
                continue;
            }
            let y = py(m.value);
            s.push_str(&format!("<line x1=\"{ml}\" x2=\"{}\" y1=\"{y:.1}\" y2=\"{y:.1}\" stroke=\"{}\" stroke-width=\"1.2\" stroke-dasharray=\"4 3\"/>", ml + pw, m.color));
            s.push_str(&format!("<text x=\"{}\" y=\"{:.1}\" class=\"mk\" text-anchor=\"end\" style=\"fill:{}\">{}</text>", ml + pw - 3.0, y - 3.0, m.color, esc(m.label)));
        }
    }
    // legend
    let mut lx = ml + 8.0;
    for t in traces.iter().filter(|t| !t.label.is_empty()) {
        let dash = if t.dashed { " stroke-dasharray=\"5 4\"" } else { "" };
        s.push_str(&format!("<line x1=\"{lx}\" x2=\"{}\" y1=\"{}\" y2=\"{}\" stroke=\"{}\" stroke-width=\"2\"{dash}/>", lx + 18.0, mt + 10.0, mt + 10.0, t.color));
        s.push_str(&format!("<text x=\"{}\" y=\"{}\" class=\"lg\">{}</text>", lx + 22.0, mt + 13.5, esc(t.label)));
        lx += 30.0 + 6.5 * t.label.chars().count() as f64;
    }
    s.push_str("</svg>");
    s
}

/// A histogram: `counts` over [lo, hi], with optional limit lines and the nominal value.
pub struct Hist<'a> {
    pub counts: &'a [usize],
    pub lo: f64,
    pub hi: f64,
    pub unit: &'a str,
    pub title: &'a str,
    pub limit_min: Option<f64>,
    pub limit_max: Option<f64>,
    pub nominal: Option<f64>,
    pub width: f64,
    pub height: f64,
    /// 图内文字（限值、标称值、柱状提示）的语言。
    pub lang: Lang,
}

/// Histogram as vector SVG. Bars inside the limits are drawn in the accent, bars outside in the fail colour.
pub fn histogram(h: &Hist) -> String {
    let (w, ht) = (h.width, h.height);
    let (ml, mr, mt, mb) = (48.0, 26.0, 24.0, 30.0);
    let (pw, ph) = (w - ml - mr, ht - mt - mb);
    let n = h.counts.len().max(1);
    let cmax = h.counts.iter().copied().max().unwrap_or(1).max(1) as f64;
    let span = if h.hi > h.lo { h.hi - h.lo } else { 1.0 };
    let px = |x: f64| ml + (x - h.lo) / span * pw;
    let mut s = format!("<svg class=\"chart\" viewBox=\"0 0 {w} {ht}\" width=\"{w}\" height=\"{ht}\" xmlns=\"http://www.w3.org/2000/svg\" role=\"img\"><title>{}</title>", esc(h.title));
    s.push_str(&format!("<rect x=\"{ml}\" y=\"{mt}\" width=\"{pw}\" height=\"{ph}\" fill=\"var(--scope-bg)\" stroke=\"var(--rule)\"/>"));
    s.push_str(&format!("<text x=\"{ml}\" y=\"15\" class=\"ct\">{}</text>", esc(h.title)));
    for t in ticks(0.0, cmax, 4.0) {
        let y = mt + ph - t / cmax * ph;
        s.push_str(&format!("<line x1=\"{ml}\" x2=\"{}\" y1=\"{y:.1}\" y2=\"{y:.1}\" stroke=\"var(--rule)\"/><text x=\"{}\" y=\"{:.1}\" class=\"tk\" text-anchor=\"end\">{}</text>", ml + pw, ml - 5.0, y + 3.5, si(t)));
    }
    let bw = pw / n as f64;
    for (i, &c) in h.counts.iter().enumerate() {
        if c == 0 {
            continue;
        }
        let mid = h.lo + (i as f64 + 0.5) / n as f64 * span;
        let bad = h.limit_min.is_some_and(|m| mid < m) || h.limit_max.is_some_and(|m| mid > m);
        let bh = c as f64 / cmax * ph;
        s.push_str(&format!(
            "<rect x=\"{:.1}\" y=\"{:.1}\" width=\"{:.1}\" height=\"{:.1}\" fill=\"{}\" fill-opacity=\"0.85\" stroke=\"var(--scope-bg)\" stroke-width=\"0.6\"><title>{} {}</title></rect>",
            ml + i as f64 * bw,
            mt + ph - bh,
            bw,
            bh,
            if bad { "var(--danger)" } else { "var(--tr1)" },
            c,
            h.lang.t("runs", "次运行")
        ));
    }
    for t in ticks(h.lo, h.hi, 5.0) {
        let x = px(t);
        s.push_str(&format!("<text x=\"{x:.1}\" y=\"{}\" class=\"tk\" text-anchor=\"middle\">{}</text>", mt + ph + 16.0, tick_text(t, h.unit)));
    }
    let mut line = |v: f64, label: &str, color: &str, row: usize| {
        if v.is_finite() && v >= h.lo && v <= h.hi {
            let x = px(v);
            let anchor = if x > ml + pw * 0.75 { "end" } else { "start" };
            s.push_str(&format!(
                "<line x1=\"{x:.1}\" x2=\"{x:.1}\" y1=\"{mt}\" y2=\"{}\" stroke=\"{color}\" stroke-width=\"1.4\" stroke-dasharray=\"4 3\"/><text x=\"{:.1}\" y=\"{:.1}\" class=\"mk\" text-anchor=\"{anchor}\" style=\"fill:{color}\">{}</text>",
                mt + ph,
                x + if anchor == "end" { -3.0 } else { 3.0 },
                mt + 11.0 + 11.0 * row as f64,
                esc(label)
            ));
        }
    };
    if let Some(v) = h.limit_min {
        line(v, h.lang.t("min limit", "最小限值"), "var(--warn)", 0);
    }
    if let Some(v) = h.limit_max {
        line(v, h.lang.t("max limit", "最大限值"), "var(--warn)", 1);
    }
    if let Some(v) = h.nominal {
        line(v, h.lang.t("nominal", "标称值"), "var(--info)", 2);
    }
    s.push_str("</svg>");
    s
}

/// Horizontal bars (label, value 0..=100 percent, text), in the order given.
pub fn bars(title: &str, items: &[(String, f64, String)], width: f64) -> String {
    let row = 22.0;
    let (lw, rw, mt) = (96.0, 110.0, 24.0);
    let h = mt + row * items.len() as f64 + 8.0;
    let pw = width - lw - rw;
    let mut s = format!("<svg class=\"chart\" viewBox=\"0 0 {width} {h}\" width=\"{width}\" height=\"{h}\" xmlns=\"http://www.w3.org/2000/svg\" role=\"img\"><title>{}</title><text x=\"4\" y=\"15\" class=\"ct\">{}</text>", esc(title), esc(title));
    for (i, (label, v, text)) in items.iter().enumerate() {
        let y = mt + i as f64 * row;
        let bw = (v.clamp(0.0, 100.0) / 100.0 * pw).max(if *v > 0.0 { 1.0 } else { 0.0 });
        s.push_str(&format!(
            "<text x=\"{}\" y=\"{:.1}\" class=\"tk\" text-anchor=\"end\">{}</text><rect x=\"{lw}\" y=\"{:.1}\" width=\"{pw}\" height=\"12\" fill=\"var(--scope-bg)\" stroke=\"var(--rule)\"/><rect x=\"{lw}\" y=\"{:.1}\" width=\"{bw:.1}\" height=\"12\" fill=\"var(--tr1)\"/><text x=\"{}\" y=\"{:.1}\" class=\"tk\">{}</text>",
            lw - 6.0,
            y + 10.0,
            esc(label),
            y,
            y,
            lw + pw + 6.0,
            y + 10.0,
            esc(text)
        ));
    }
    s.push_str("</svg>");
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn si_labels() {
        assert_eq!(si(0.0025), "2.5m");
        assert_eq!(si(10000.0), "10k");
        assert_eq!(si(-1.0), "-1");
    }
    #[test]
    fn marks_and_histogram_are_vector_and_finite() {
        let x = [1.0, 10.0, 100.0, 1000.0];
        let y = [0.0, -1.0, -3.0, -20.0];
        let marks = [Mark { vertical: true, value: 100.0, label: "-3 dB 100Hz", color: "var(--warn)" }, Mark { vertical: false, value: -3.0, label: "-3 dB", color: "var(--warn)" }, Mark { vertical: true, value: f64::NAN, label: "x", color: "red" }];
        let s = chart(&[Trace { x: &x, y: &y, color: "var(--tr1)", dashed: false, width: 1.5, label: "" }], &Axes { log_x: true, x_unit: "Hz", y_unit: "dB", marks: &marks, ..Axes::default() });
        assert!(s.contains("-3 dB 100Hz") && !s.contains("NaN") && !s.contains("inf") && !s.contains("<image"));
        let h = histogram(&Hist { counts: &[1, 4, 9, 4, 1], lo: 0.0, hi: 5.0, unit: "V", title: "t", limit_min: Some(1.0), limit_max: Some(4.0), nominal: Some(2.5), width: 600.0, height: 200.0, lang: Lang::En });
        assert!(h.contains("min limit") && h.contains("var(--danger)") && h.matches("<rect").count() >= 6, "{h}");
        let b = bars("sens", &[("R1".into(), 70.0, "70 %".into()), ("R2".into(), 0.0, "0 %".into())], 500.0);
        assert!(b.contains("70 %") && b.starts_with("<svg") && b.ends_with("</svg>"));
    }

    #[test]
    fn chart_renders() {
        let x = [0.0, 1e-3, 2e-3];
        let y = [0.0, 1.0, 0.5];
        let s = chart(&[Trace { x: &x, y: &y, color: "var(--tr1)", dashed: false, width: 1.5, label: "ours" }], &Axes::default());
        assert!(s.starts_with("<svg") && s.ends_with("</svg>"));
        assert!(s.contains("1m"));
    }
}
