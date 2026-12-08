//! LTspice schematics (`.asc`) into the neutral [`Ir`].
//!
//! An `.asc` holds wires, net flags (`FLAG x y name`, `0` = ground; flags with the same name are one net everywhere),
//! placed symbols (`SYMBOL name x y R0..R270 / M0..M270` with `SYMATTR` lines) and text (`TEXT ... !directive` or
//! `;comment`). Pin positions come from the symbol files (`.asy`): next to the schematic first, then the installed
//! LTspice library (`%LOCALAPPDATA%/LTspice/lib/sym`, the older `Documents/LTspiceXVII/lib/sym`, macOS
//! `~/Library/Application Support/LTspice/lib/sym`) or `BSPICE_LTSPICE_LIB`.
//!
//! Every part gets KiCad-style simulation fields so the matcher maps it exactly: `Sim.Device` from the symbol's SPICE
//! prefix (R C L D Q M J V I E G X ...), the model name, and `Sim.Library` with the file LTspice itself would read
//! (`cmp/standard.dio`, `sub/LTC.lib`, an `.include` next to the schematic). Simulate looks those up in the installed
//! LTspice library and the BetterSPICE model library. `.model` cards written on the schematic travel in the part
//! (`p.modelText`), so the circuit runs on another computer as well. Coordinates: LTspice units, 16 per grid step.

use crate::diag::{codes, Diag};
use crate::ir::{Graphic, Ir, Label, LabelKind, LibPin, SheetInst, Sym, SymPin, Wire};
use crate::Files;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

/// Decode an LTspice text file: UTF-16LE (LTspice 17+ may write it, with or without a BOM), UTF-8, else Latin-1 (µ as 0xB5).
pub fn decode(bytes: &[u8]) -> String {
    // UTF-16 big endian (a BOM FE FF, or text whose high bytes come first): some editors and tools write it
    let be = bytes.starts_with(&[0xFE, 0xFF]) || (bytes.len() >= 4 && bytes[0] == 0 && bytes[2] == 0 && bytes[1] != 0 && bytes[3] != 0);
    if be {
        let b = if bytes.starts_with(&[0xFE, 0xFF]) { &bytes[2..] } else { bytes };
        let u: Vec<u16> = b.chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&u);
    }
    let utf16 = bytes.starts_with(&[0xFF, 0xFE]) || (bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 && bytes[0] != 0);
    if utf16 {
        let b = if bytes.starts_with(&[0xFF, 0xFE]) { &bytes[2..] } else { bytes };
        let u: Vec<u16> = b.chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&u);
    }
    let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => b.iter().map(|&c| c as char).collect(),
    }
}

/// A symbol file (`.asy`): its pins and attributes.
#[derive(Clone, Debug, Default)]
pub struct Asy {
    pub pins: Vec<(i64, i64, String, String)>, // x, y, name, spice order
    pub attrs: BTreeMap<String, String>,
    pub block: bool,
    pub lines: Vec<(i64, i64, i64, i64)>,
    /// drawing: (kind, numbers, text) with kind LINE / RECTANGLE / CIRCLE / ARC / TEXT, in LTspice units
    pub shapes: Vec<(String, Vec<i64>, String)>,
}

pub fn parse_asy(text: &str) -> Asy {
    let mut a = Asy::default();
    for raw in text.lines() {
        let l = raw.trim_end();
        let t: Vec<&str> = l.split_whitespace().collect();
        match t.first().copied() {
            Some("SymbolType") => a.block = t.get(1).is_some_and(|x| x.eq_ignore_ascii_case("BLOCK")),
            Some("PIN") if t.len() >= 3 => {
                let (x, y) = (t[1].parse().unwrap_or(0), t[2].parse().unwrap_or(0));
                a.pins.push((x, y, String::new(), String::new()));
            }
            Some("PINATTR") if t.len() >= 2 => {
                let val = l.splitn(3, ' ').nth(2).unwrap_or("").trim().to_string();
                if let Some(p) = a.pins.last_mut() {
                    if t[1].eq_ignore_ascii_case("PinName") {
                        p.2 = val;
                    } else if t[1].eq_ignore_ascii_case("SpiceOrder") {
                        p.3 = val;
                    }
                }
            }
            Some("SYMATTR") if t.len() >= 2 => {
                let val = l.splitn(3, ' ').nth(2).unwrap_or("").trim().to_string();
                a.attrs.insert(t[1].to_string(), val);
            }
            Some("LINE") if t.len() >= 6 => {
                let n: Vec<i64> = t[2..6].iter().filter_map(|x| x.parse().ok()).collect();
                if n.len() == 4 {
                    a.lines.push((n[0], n[1], n[2], n[3]));
                    a.shapes.push(("LINE".into(), n, String::new()));
                }
            }
            Some(k @ ("RECTANGLE" | "CIRCLE")) if t.len() >= 6 => {
                let n: Vec<i64> = t[2..6].iter().filter_map(|x| x.parse().ok()).collect();
                if n.len() == 4 {
                    a.shapes.push((k.to_string(), n, String::new()));
                }
            }
            Some("ARC") if t.len() >= 10 => {
                let n: Vec<i64> = t[2..10].iter().filter_map(|x| x.parse().ok()).collect();
                if n.len() == 8 {
                    a.shapes.push(("ARC".into(), n, String::new()));
                }
            }
            Some("TEXT") if t.len() >= 6 => {
                let n: Vec<i64> = t[1..3].iter().filter_map(|x| x.parse().ok()).collect();
                let txt = l.splitn(6, ' ').nth(5).unwrap_or("").trim().to_string();
                if n.len() == 2 && !txt.is_empty() {
                    a.shapes.push(("TEXT".into(), n, txt));
                }
            }
            _ => {}
        }
    }
    a
}

/// The LTspice drawing of a symbol as a BetterSPICE symbol (docs/SYMBOL_FORMAT.md, grid = 16 LTspice units), with its
/// pins exactly where LTspice has them, so an imported part keeps the source wiring point for point. Pin numbers are
/// the SPICE order. None when a pin is off the 16-unit grid or the pins cannot all sit outside one body box.
pub fn asy_symbol(a: &Asy, id: &str, name: &str) -> Option<serde_json::Value> {
    use serde_json::json;
    let q = |v: i64| (v as f64 / 16.0 * 100.0).round() / 100.0;
    let mut gs: Vec<serde_json::Value> = Vec::new();
    let mut bb = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    let mut add = |x: f64, y: f64| {
        bb = (bb.0.min(x), bb.1.min(y), bb.2.max(x), bb.3.max(y));
    };
    for (k, n, txt) in &a.shapes {
        match k.as_str() {
            "LINE" => {
                add(q(n[0]), q(n[1]));
                add(q(n[2]), q(n[3]));
                gs.push(json!({"kind": "line", "at": [q(n[0]), q(n[1])], "to": [q(n[2]), q(n[3])]}));
            }
            "RECTANGLE" => {
                add(q(n[0]), q(n[1]));
                add(q(n[2]), q(n[3]));
                gs.push(json!({"kind": "rect", "at": [q(n[0]), q(n[1])], "to": [q(n[2]), q(n[3])]}));
            }
            "CIRCLE" | "ARC" => {
                let (cx, cy) = ((q(n[0]) + q(n[2])) / 2.0, (q(n[1]) + q(n[3])) / 2.0);
                let r = (((q(n[2]) - q(n[0])).abs() + (q(n[3]) - q(n[1])).abs()) / 4.0).max(0.05);
                let r = (r * 100.0).round() / 100.0;
                add(cx - r, cy - r);
                add(cx + r, cy + r);
                if k == "CIRCLE" {
                    gs.push(json!({"kind": "circle", "at": [cx, cy], "r": r}));
                } else {
                    // bounding box, then start and end points; LTspice sweeps counter-clockwise on screen from start
                    // to end, the symbol format clockwise: so it starts at LTspice's end point
                    let ang = |x: f64, y: f64| {
                        let d = (y - cy).atan2(x - cx).to_degrees();
                        ((d * 10.0).round() / 10.0 + 360.0) % 360.0
                    };
                    gs.push(json!({"kind": "arc", "at": [cx, cy], "r": r, "start": ang(q(n[6]), q(n[7])), "end": ang(q(n[4]), q(n[5]))}));
                }
            }
            "TEXT" => gs.push(json!({"kind": "text", "at": [q(n[0]), q(n[1])], "text": txt, "size": 0.6})),
            _ => {}
        }
    }
    let mut pins: Vec<(i64, i64, String, String, char)> = Vec::new();
    for (k, p) in a.pins.iter().enumerate() {
        if p.0 % 16 != 0 || p.1 % 16 != 0 {
            return None;
        }
        pins.push((p.0 / 16, p.1 / 16, p.2.clone(), if p.3.is_empty() { (k + 1).to_string() } else { p.3.clone() }, 'l'));
    }
    if pins.is_empty() {
        return None;
    }
    let (mut x0, mut y0, mut x1, mut y1) = bb;
    if x0 > x1 {
        let xs: Vec<f64> = pins.iter().map(|p| p.0 as f64).collect();
        let ys: Vec<f64> = pins.iter().map(|p| p.1 as f64).collect();
        x0 = xs.iter().cloned().fold(f64::MAX, f64::min) + 0.5;
        x1 = xs.iter().cloned().fold(f64::MIN, f64::max) - 0.5;
        y0 = ys.iter().cloned().fold(f64::MAX, f64::min) + 0.5;
        y1 = ys.iter().cloned().fold(f64::MIN, f64::max) - 0.5;
    }
    // each pin on the side of the body box nearest to it; the box edge is pulled back to the pin (the drawn leads stay)
    for p in pins.iter_mut() {
        let (x, y) = (p.0 as f64, p.1 as f64);
        let d = [('l', (x - x0).abs()), ('r', (x1 - x).abs()), ('t', (y - y0).abs()), ('b', (y1 - y).abs())];
        p.4 = d.iter().min_by(|a, b| a.1.partial_cmp(&b.1).unwrap()).unwrap().0;
    }
    let fits = |p: &(i64, i64, String, String, char), b: (f64, f64, f64, f64)| {
        let (x, y) = (p.0 as f64, p.1 as f64);
        match p.4 {
            'l' => x <= b.0 && y >= b.1 && y <= b.3,
            'r' => x >= b.2 && y >= b.1 && y <= b.3,
            't' => y <= b.1 && x >= b.0 && x <= b.2,
            _ => y >= b.3 && x >= b.0 && x <= b.2,
        }
    };
    for _ in 0..8 {
        if pins.iter().all(|p| fits(p, (x0, y0, x1, y1))) {
            break;
        }
        for p in pins.iter() {
            let (x, y) = (p.0 as f64, p.1 as f64);
            match p.4 {
                'l' => {
                    x0 = x0.max(x);
                    y0 = y0.min(y);
                    y1 = y1.max(y);
                }
                'r' => {
                    x1 = x1.min(x);
                    y0 = y0.min(y);
                    y1 = y1.max(y);
                }
                't' => {
                    y0 = y0.max(y);
                    x0 = x0.min(x);
                    x1 = x1.max(x);
                }
                _ => {
                    y1 = y1.min(y);
                    x0 = x0.min(x);
                    x1 = x1.max(x);
                }
            }
        }
        if x1 <= x0 {
            x1 = x0 + 0.25;
        }
        if y1 <= y0 {
            y1 = y0 + 0.25;
        }
    }
    if !pins.iter().all(|p| fits(p, (x0, y0, x1, y1))) {
        return None;
    }
    let r2 = |v: f64| (v * 100.0).round() / 100.0;
    Some(json!({
        "bssym": 1, "id": id, "name": name, "description": format!("LTspice symbol {name}"),
        "body": [r2(x0), r2(y0), r2(x1), r2(y1)], "title": null, "pinNames": "hidden", "pinNumbers": "hidden",
        "pins": pins.iter().map(|p| json!({"name": p.2, "number": p.3, "at": [p.0, p.1], "side": p.4.to_string(), "length": 0})).collect::<Vec<_>>(),
        "graphics": gs,
    }))
}


/// Folders holding LTspice symbol files on this computer.
pub fn ltspice_sym_dirs() -> Vec<PathBuf> {
    // BSPICE_LTSPICE_LIB=none: no installed library is read (only the schematic's own folder and the standard table)
    if std::env::var("BSPICE_LTSPICE_LIB").is_ok_and(|v| v.eq_ignore_ascii_case("none")) {
        return Vec::new();
    }
    let mut v = Vec::new();
    if let Some(d) = std::env::var_os("BSPICE_LTSPICE_LIB") {
        let p = PathBuf::from(d);
        v.push(if p.join("sym").is_dir() { p.join("sym") } else { p });
    }
    if let Some(la) = std::env::var_os("LOCALAPPDATA") {
        v.push(PathBuf::from(la).join("LTspice").join("lib").join("sym"));
    }
    if let Some(h) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let h = PathBuf::from(h);
        v.push(h.join("Documents").join("LTspiceXVII").join("lib").join("sym"));
        v.push(h.join("Library").join("Application Support").join("LTspice").join("lib").join("sym"));
        v.push(h.join(".wine").join("drive_c").join("users").join(std::env::var("USER").unwrap_or_default()).join("AppData").join("Local").join("LTspice").join("lib").join("sym"));
    }
    v.into_iter().filter(|p| p.is_dir()).collect()
}

/// Find `<name>.asy` (name may hold a sub-folder, `OpAmps\LT1001`): next to the schematic, then the LTspice libraries
/// (exact path, else any sub-folder with that file name).
fn find_asy(name: &str, files: &dyn Files, index: &mut Option<HashMap<String, PathBuf>>) -> Option<String> {
    let rel = name.replace('\\', "/");
    let base = rel.rsplit('/').next().unwrap_or(&rel).to_string();
    for cand in [format!("{rel}.asy"), format!("{base}.asy")] {
        if let Some(b) = files.read(&cand) {
            return Some(decode(&b));
        }
    }
    let dirs = ltspice_sym_dirs();
    for d in &dirs {
        let p = d.join(format!("{rel}.asy"));
        if let Ok(b) = std::fs::read(&p) {
            return Some(decode(&b));
        }
    }
    let idx = index.get_or_insert_with(|| {
        let mut m = HashMap::new();
        fn walk(d: &std::path::Path, m: &mut HashMap<String, PathBuf>, depth: usize) {
            let Ok(rd) = std::fs::read_dir(d) else { return };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() && depth < 6 {
                    walk(&p, m, depth + 1);
                } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("asy")) {
                    if let Some(s) = p.file_stem().and_then(|s| s.to_str()) {
                        m.entry(s.to_ascii_lowercase()).or_insert(p);
                    }
                }
            }
        }
        for d in &dirs {
            walk(d, &mut m, 0);
        }
        m
    });
    idx.get(&base.to_ascii_lowercase()).and_then(|p| std::fs::read(p).ok()).map(|b| decode(&b))
}

/// LTspice orientation: R0/R90/R180/R270 rotate clockwise on screen; M* rotate the same way, then mirror left-right
/// (checked against LTspice's own netlists: a capacitor at M90 has its pins at (y, x)).
fn orient(x: i64, y: i64, o: &str) -> (i64, i64) {
    let (m, r) = (o.starts_with('M'), o.get(1..).and_then(|t| t.parse::<i32>().ok()).unwrap_or(0));
    let (x, y) = match r.rem_euclid(360) {
        90 => (-y, x),
        180 => (-x, -y),
        270 => (y, -x),
        _ => (x, y),
    };
    if m { (-x, y) } else { (x, y) }
}

/// "10k", "4.7µ", "1e-3", "2.2meg": a value, not a model name ("2N3904", "1N4148", "BAT54" are names).
fn is_plain_number(s: &str) -> bool {
    let t = s.trim();
    let num_end = t.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+' || c == 'e' || c == 'E')).unwrap_or(t.len());
    if num_end == 0 || t[..num_end].parse::<f64>().is_err() {
        return false;
    }
    t[num_end..].chars().all(|c| c.is_alphabetic() || c == 'µ' || c == 'Ω')
}

/// The Value of a D / Q / M / J / S / Z part: "model", or "model area" ("N  10"). The model is always a name, even
/// when it looks like a number ("6.3V"). The area is the second word when it is a plain number.
fn split_model_area(value: &str) -> (String, Option<f64>) {
    let mut w = value.split_whitespace();
    let model = w.next().unwrap_or("").to_string();
    let area = w.next().filter(|a| is_plain_number(a)).and_then(|a| crate::values::parse(a, crate::values::Kind::Other));
    (model, area)
}

/// Why a model file cannot be run outside LTspice, from its text: encrypted, or LTspice-only devices.
fn file_problem(text: &str) -> Option<&'static str> {
    let low = text.to_ascii_lowercase();
    if low.contains("encrypted file") || low.contains("<binary file>") || low.contains("$cdnencstart") || low.contains(".protect") {
        return Some("is encrypted, so ngspice cannot run it");
    }
    None
}

/// The text of a model library as LTspice would read it: next to the schematic, else in an LTspice library folder.
fn library_text(rel: &str, files: &dyn Files) -> Option<String> {
    if let Some(b) = files.read(rel) {
        return Some(decode(&b));
    }
    for d in ltspice_sym_dirs() {
        let Some(lib) = d.parent() else { continue };
        for cand in [lib.join(rel), lib.join("sub").join(rel)] {
            if let Ok(b) = std::fs::read(&cand) {
                return Some(decode(&b));
            }
        }
    }
    None
}

/// Model library LTspice reads for a primitive's `.model` (relative to its `lib` folder).
fn standard_lib(prefix: char) -> Option<&'static str> {
    match prefix {
        'D' => Some("cmp/standard.dio"),
        'Q' => Some("cmp/standard.bjt"),
        'M' => Some("cmp/standard.mos"),
        'J' => Some("cmp/standard.jft"),
        _ => None,
    }
}

/// `.model` / `.subckt` definitions in a SPICE text: upper-cased name -> the definition text (with `+` lines).
pub fn definitions(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let lines: Vec<&str> = text.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let t = lines[i].trim();
        let low = t.to_ascii_lowercase();
        if low.starts_with(".model") {
            let name = t.split_whitespace().nth(1).unwrap_or("").to_ascii_uppercase();
            let mut s = vec![lines[i].to_string()];
            while i + 1 < lines.len() && lines[i + 1].trim_start().starts_with('+') {
                i += 1;
                s.push(lines[i].to_string());
            }
            if !name.is_empty() {
                out.insert(name, s.join("\n"));
            }
        } else if low.starts_with(".subckt") {
            let name = t.split_whitespace().nth(1).unwrap_or("").to_ascii_uppercase();
            let mut s = vec![lines[i].to_string()];
            while i + 1 < lines.len() {
                i += 1;
                s.push(lines[i].to_string());
                if lines[i].trim().to_ascii_lowercase().starts_with(".ends") {
                    break;
                }
            }
            if !name.is_empty() {
                out.insert(name, s.join("\n"));
            }
        }
        i += 1;
    }
    out
}

/// Numeric parameters of a `.model` card (`.model 2N3904 NPN(IS=1E-14 VAF=100 ...)`), lower-case keys. LTspice's
/// rating and label entries (Vceo, Icrating, mfg, ...) are left out: they are not model physics.
pub fn card_params(card: &str) -> BTreeMap<String, f64> {
    const SKIP: &[&str] = &["vceo", "icrating", "mfg", "vpk", "ipk", "iave", "vds", "rds", "qg", "ron", "vbr"];
    let mut out = BTreeMap::new();
    let flat: String = card.lines().map(|l| l.trim_start().trim_start_matches('+')).collect::<Vec<_>>().join(" ");
    let body = flat.split_once('(').map(|x| x.1).unwrap_or_else(|| flat.splitn(4, char::is_whitespace).nth(3).unwrap_or(""));
    let body = body.replace(['(', ')', ','], " ");
    let mut it = body.split_whitespace().peekable();
    while let Some(tok) = it.next() {
        // "k=v", "k = v", "k= v", "k =v"
        let (k, v) = if let Some((k, v)) = tok.split_once('=') {
            if v.is_empty() { (k.to_string(), it.next().unwrap_or("").to_string()) } else { (k.to_string(), v.to_string()) }
        } else if it.peek().is_some_and(|n| n.starts_with('=')) {
            let n = it.next().unwrap();
            let v = if n.len() > 1 { n[1..].to_string() } else { it.next().unwrap_or("").to_string() };
            (tok.to_string(), v)
        } else {
            continue;
        };
        let k = k.to_ascii_lowercase();
        if SKIP.contains(&k.as_str()) {
            continue;
        }
        if let Some(x) = crate::values::parse(&v, crate::values::Kind::Other).filter(|x| x.is_finite()) {
            out.insert(k, x);
        }
    }
    out
}

/// The `.model` card named `name` in one of LTspice's standard libraries on this computer (`cmp/standard.bjt` ...).
fn standard_card(rel: &str, name: &str) -> Option<String> {
    for d in ltspice_sym_dirs() {
        let Some(lib) = d.parent() else { continue };
        if let Ok(b) = std::fs::read(lib.join(rel)) {
            if let Some(c) = definitions(&decode(&b)).remove(&name.to_ascii_uppercase()) {
                return Some(c);
            }
        }
    }
    None
}

/// Read an `.asc` schematic.
pub fn read(name: &str, bytes: &[u8], files: &dyn Files) -> Result<Ir, Vec<Diag>> {
    let text = decode(bytes);
    if !text.trim_start().starts_with("Version") {
        return Err(vec![Diag::error(codes::E_IMPORT_FORMAT, format!("{name} does not start like an LTspice schematic (Version 4 ...)."), "Save the schematic again in LTspice and import the .asc file.")]);
    }
    let stem = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let mut ir = Ir {
        format: "ltspice".into(),
        file: name.to_string(),
        title: stem.rsplit_once('.').map(|x| x.0).unwrap_or(stem).to_string(),
        iu_per_mm: 16.0 / 2.54,
        iu_per_grid: 16,
        sheets: vec![SheetInst { path: "/".into(), file: name.to_string(), name: "root".into(), parent: None, bbox: None }],
        ..Default::default()
    };
    let mut directives: Vec<String> = Vec::new();
    let mut gnd_k = 0;
    // symbols: (name, x, y, orientation, attrs)
    let mut placed: Vec<(String, i64, i64, String, BTreeMap<String, String>)> = Vec::new();
    for raw in text.lines() {
        let l = raw.trim_end();
        let t: Vec<&str> = l.split_whitespace().collect();
        let num = |k: usize| t.get(k).and_then(|x| x.parse::<i64>().ok()).unwrap_or(0);
        match t.first().copied() {
            Some("WIRE") if t.len() >= 5 => ir.wires.push(Wire { sheet: 0, a: (num(1), num(2)), b: (num(3), num(4)), net: None }),
            Some("FLAG") if t.len() >= 4 => {
                let n = l.splitn(4, ' ').nth(3).unwrap_or("").trim().to_string();
                if n == "0" {
                    // LTspice's ground flag: a ground symbol at the same spot (as a KiCad power symbol)
                    gnd_k += 1;
                    let at = (num(1), num(2));
                    let pin = SymPin { number: "1".into(), name: "0".into(), etype: "power_in".into(), at, hidden: false, side: 't' };
                    ir.syms.push(Sym {
                        sheet: 0, reference: format!("#FLG{gnd_k}"), unit: 1, unit_count: 1, lib_id: "LTspice:ground".into(), value: "0".into(),
                        at, pins: vec![pin.clone()], lib_pins: vec![LibPin { number: "1".into(), name: "0".into(), unit: 1, etype: "power_in".into() }],
                        power: Some(crate::ir::PowerKind::Global), in_sim: true, src_id: format!("FLAG {} {}", at.0, at.1), ..Default::default()
                    });
                } else {
                    ir.labels.push(Label { sheet: 0, name: n, kind: LabelKind::Global, at: (num(1), num(2)) });
                }
            }
            Some("SYMBOL") if t.len() >= 5 => placed.push((t[1].to_string(), num(2), num(3), t[4].to_string(), BTreeMap::new())),
            Some("SYMATTR") if t.len() >= 2 => {
                if let Some(p) = placed.last_mut() {
                    p.4.insert(t[1].to_string(), l.splitn(3, ' ').nth(2).unwrap_or("").trim().to_string());
                }
            }
            Some("TEXT") if t.len() >= 6 => {
                // TEXT x y align size !directive | ;comment  (multi-line text uses a literal "\n")
                let body = l.splitn(6, ' ').nth(5).unwrap_or("").to_string();
                let body = body.replace("\\n", "\n");
                if let Some(d) = body.strip_prefix('!') {
                    directives.push(d.to_string());
                } else {
                    let txt = body.strip_prefix(';').unwrap_or(&body).to_string();
                    ir.graphics.push((0, Graphic { kind: "text".into(), pts: vec![(num(1) as f64, num(2) as f64)], text: txt, size: 16.0 }));
                }
            }
            Some("LINE") if t.len() >= 6 => {
                let n: Vec<f64> = t[2..6].iter().filter_map(|x| x.parse().ok()).collect();
                if n.len() == 4 {
                    ir.graphics.push((0, Graphic { kind: "line".into(), pts: vec![(n[0], n[1]), (n[2], n[3])], text: String::new(), size: 0.0 }));
                }
            }
            Some("RECTANGLE") if t.len() >= 6 => {
                let n: Vec<f64> = t[2..6].iter().filter_map(|x| x.parse().ok()).collect();
                if n.len() == 4 {
                    ir.graphics.push((0, Graphic { kind: "rect".into(), pts: vec![(n[0], n[1]), (n[2], n[3])], text: String::new(), size: 0.0 }));
                }
            }
            _ => {}
        }
    }
    // models written on the schematic, and the definitions in files it includes (next to it)
    let dir_text = directives.join("\n");
    let mut local_defs = definitions(&dir_text);
    let mut include_of: BTreeMap<String, String> = BTreeMap::new(); // model name -> include file as written
    for d in &directives {
        for line in d.lines() {
            let t: Vec<&str> = line.split_whitespace().collect();
            let Some(k) = t.first().map(|x| x.to_ascii_lowercase()) else { continue };
            if (k == ".include" || k == ".inc" || k == ".lib") && t.len() >= 2 {
                let f = line.split_whitespace().skip(1).collect::<Vec<_>>().join(" ").trim_matches('"').to_string();
                if crate::escapes_folder(&f) {
                    ir.notes.push(Diag::warning(codes::W_MODEL, format!("{name}: the schematic includes '{f}', which is outside its folder. It was not read."), "Put the file next to the schematic (or import the folder as a .zip)."));
                    continue;
                }
                if let Some(b) = files.read(&f) {
                    for n in definitions(&decode(&b)).keys() {
                        include_of.entry(n.clone()).or_insert(f.clone());
                    }
                } else {
                    ir.notes.push(Diag::warning(codes::W_MODEL, format!("{name}: the schematic includes '{f}', which is not next to it. Parts using its models fall back to the LTspice library."), "Put the file next to the schematic (or import the folder as a .zip)."));
                }
            }
        }
    }
    local_defs.retain(|_, v| !v.trim().is_empty());
    ir.meta.insert("spice_directives".into(), dir_text.clone());

    let mut index: Option<HashMap<String, PathBuf>> = None;
    let mut cache: HashMap<String, Option<Asy>> = HashMap::new();
    let mut auto = 0;
    for (sname, x, y, o, attrs) in placed {
        // next to the schematic, else an installed LTspice library, else our own table of LTspice's standard symbols (the
        // web app and a desktop without LTspice: an ordinary .asc imports anywhere)
        let asy = cache.entry(sname.to_ascii_lowercase()).or_insert_with(|| find_asy(&sname, files, &mut index).map(|t| parse_asy(&t)).or_else(|| crate::ltspice_std::builtin(&sname))).clone();
        let reference = attrs.get("InstName").cloned().unwrap_or_else(|| {
            auto += 1;
            format!("U?{auto}")
        });
        let Some(asy) = asy else {
            ir.notes.push(Diag::error(codes::E_IMPORT_MISSING, format!("{reference}: LTspice symbol '{sname}.asy' is not one of LTspice's standard symbols and was not found next to the schematic or in an LTspice library on this computer. The part is left out."), "Put the .asy file next to the schematic (or import the folder as a .zip).").part(&reference));
            continue;
        };
        if asy.block {
            ir.notes.push(Diag::warning(codes::W_UNMATCHED, format!("{reference}: '{sname}' is a hierarchical block. Its sheet is not imported yet, so it is placed as a box."), "Import the block's own .asc and connect it, or rebuild it as a module.").part(&reference));
        }
        // a wire jumper (Misc\jumper) is no device: it joins its two pins, so one net can carry two names
        let lowname = sname.to_ascii_lowercase().replace('\\', "/");
        if lowname.rsplit('/').next() == Some("jumper") && asy.pins.len() == 2 {
            let ends: Vec<(i64, i64)> = asy.pins.iter().map(|p| { let (dx, dy) = orient(p.0, p.1, &o); (x + dx, y + dy) }).collect();
            ir.wires.push(Wire { sheet: 0, a: ends[0], b: ends[1], net: None });
            continue;
        }
        let get = |k: &str| attrs.get(k).or_else(|| asy.attrs.get(k)).cloned().unwrap_or_default();
        let prefix_s = get("Prefix");
        let prefix = prefix_s.chars().next().unwrap_or('X').to_ascii_uppercase();
        let value = get("Value");
        // D Q M J S Z: the Value is "model [area]", the model is a name even when it looks like a number ("6.3V")
        let (value_model, value_area) = match prefix {
            'D' | 'Q' | 'M' | 'J' | 'S' | 'Z' => split_model_area(&value),
            _ => (value.clone(), None),
        };
        let value2 = get("Value2");
        let spice_model = get("SpiceModel");
        let model_file = get("ModelFile");
        let low = sname.to_ascii_lowercase();
        let base = low.rsplit(['/', '\\']).next().unwrap_or(&low).to_string();
        let mut fields: BTreeMap<String, String> = BTreeMap::new();
        fields.insert("LTspice.Symbol".into(), sname.clone());
        fields.insert("LTspice.Prefix".into(), prefix_s.clone());
        for (k, v) in &attrs {
            fields.insert(format!("LTspice.{k}"), v.clone());
        }
        // the device and its model
        let is_file = |s: &str| { let s = s.to_ascii_lowercase(); s.ends_with(".lib") || s.ends_with(".sub") || s.ends_with(".mod") || s.ends_with(".cir") || s.ends_with(".txt") };
        // only the model-less symbols (opamp, opamp2) are the built-in op-amp; UniversalOpAmp names a subcircuit (level1 .. level5)
        let generic_opamp = prefix == 'X' && base.starts_with("opamp");
        let mut model: Option<String> = None;
        let mut lib: Option<String> = None;
        let mut card: Option<String> = None;
        match prefix {
            'R' | 'C' | 'L' => {
                fields.insert("Sim.Device".into(), prefix.to_string());
                // SPICE has no EIA codes: "200" is 200 ohm, not the 20 ohm the three-digit code would give
                let v = value.trim();
                if v.len() == 3 && v.chars().all(|c| c.is_ascii_digit()) {
                    fields.insert("Sim.Params".into(), format!("{}={v}.0", prefix.to_ascii_lowercase()));
                }
            }
            'V' | 'I' => {
                fields.insert("Spice_Primitive".into(), prefix.to_string());
                fields.insert("Spice_Model".into(), value.clone());
            }
            'D' => {
                fields.insert("Sim.Device".into(), "D".into());
                model = Some(value_model.clone());
            }
            'Q' => {
                let p = prefix_s.to_ascii_uppercase().ends_with('P') || base.starts_with("pnp");
                fields.insert("Sim.Device".into(), if p { "PNP" } else { "NPN" }.into());
                model = Some(value_model.clone());
            }
            'M' => {
                let p = prefix_s.to_ascii_uppercase().ends_with('P') || base.starts_with("pmos");
                fields.insert("Sim.Device".into(), if p { "PMOS" } else { "NMOS" }.into());
                model = Some(value_model.clone());
            }
            'J' => {
                let p = prefix_s.to_ascii_uppercase().ends_with('P') || base.starts_with("pjf");
                fields.insert("Sim.Device".into(), if p { "PJFET" } else { "NJFET" }.into());
                model = Some(value_model.clone());
            }
            'E' | 'G' => {
                fields.insert("Sim.Device".into(), prefix.to_string());
                fields.insert("Sim.Params".into(), format!("value={value}"));
            }
            'S' => { fields.insert("Sim.Device".into(), "SW".into()); model = Some(value_model.clone()); }
            // LTspice's built-in IGBT: a subcircuit part that keeps the model name and card, flagged below
            'Z' => { fields.insert("Sim.Device".into(), "SUBCKT".into()); model = Some(value_model.clone()); }
            'X' if !generic_opamp => {
                fields.insert("Sim.Device".into(), "SUBCKT".into());
                // the subcircuit is Value2 or Value; the file is ModelFile, or SpiceModel when it names a file
                let sub = if !value2.is_empty() && is_file(&spice_model) { value2.clone() } else if !spice_model.is_empty() && !is_file(&spice_model) { spice_model.clone() } else { value.clone() };
                model = Some(sub);
                let file = if !model_file.is_empty() { model_file.clone() } else if is_file(&spice_model) { spice_model.clone() } else { String::new() };
                if !file.is_empty() {
                    lib = Some(if file.contains('/') || file.contains('\\') { file.replace('\\', "/") } else { format!("sub/{file}") });
                }
            }
            _ => {}
        }
        // a model name that is a plain value, the bare default ("D", "NPN") or empty: no model card, the part runs on its defaults
        if let Some(m) = model.clone() {
            let up = m.trim().to_ascii_uppercase();
            // a number-like name ("6.3V") is a model when the schematic or an include defines it; undefined, it is a value
            let defined = local_defs.contains_key(&up) || include_of.contains_key(&up);
            let bare = up.is_empty() || ["D", "NPN", "PNP", "NMOS", "PMOS", "NJF", "PJF", "SW"].contains(&up.as_str()) || (is_plain_number(&m) && !defined);
            if bare && prefix != 'X' {
                model = None;
            } else if let Some(def) = local_defs.get(&up) {
                fields.insert("Sim.ModelText".into(), def.clone());
                card = Some(def.clone());
            } else if let Some(f) = include_of.get(&up) {
                lib = Some(f.clone());
                card = files.read(f).and_then(|b| definitions(&decode(&b)).remove(&up));
            } else if lib.is_none() {
                lib = standard_lib(prefix).map(|s| s.to_string());
                card = lib.as_deref().and_then(|l| standard_card(l, &up));
            }
        }
        // the card's numbers go into the part too: the live view runs on them (Simulate reads the card itself)
        if prefix != 'X' && prefix != 'Z' {
            let mut ps = card.as_deref().map(card_params).unwrap_or_default();
            // SPICE (and LTspice) saturation current of a transistor is 1e-16 A; the live engine's own default is 1e-14 A
            if prefix == 'Q' {
                ps.entry("is".to_string()).or_insert(1e-16);
            }
            if !ps.is_empty() {
                fields.insert("Sim.CardParams".into(), serde_json::to_string(&ps).unwrap_or_default());
            }
        }
        if let Some(m) = &model {
            if !m.is_empty() {
                fields.insert("Sim.Name".into(), m.clone());
            }
        }
        if let Some(l) = &lib {
            fields.insert("Sim.Library".into(), l.clone());
        }
        if let Some(a) = value_area {
            fields.insert("Sim.Area".into(), a.to_string());
        }
        // what the report must say about the model of this part
        if matches!(prefix, 'X' | 'Z') && !generic_opamp {
            let nm = model.clone().unwrap_or_default();
            if prefix == 'Z' {
                ir.notes.push(Diag::warning(codes::W_MODEL, format!("{reference}: '{nm}' is LTspice's built-in IGBT (Z device). ngspice has no such device, so this part cannot be simulated outside LTspice. The model name and card are kept in the part."), "Replace it with an IGBT subcircuit model, or simulate this circuit in LTspice.").part(&reference));
            } else if let Some(l) = &lib {
                match library_text(l, files) {
                    None => ir.notes.push(Diag::warning(codes::W_MODEL, format!("{reference}: the model file '{l}' of '{nm}' was not found on this computer. The part keeps the name and the file, but Simulate cannot run it until LTspice's library is installed."), "Install LTspice, or put the model file next to the schematic.").part(&reference)),
                    Some(t) => {
                        if let Some(why) = file_problem(&t) {
                            ir.notes.push(Diag::warning(codes::W_MODEL, format!("{reference}: the model file '{l}' of '{nm}' {why}. The part keeps the name and the file."), "Pick an unencrypted model of the same part.").part(&reference));
                        } else if let Some(def) = definitions(&t).get(&nm.to_ascii_uppercase()) {
                            // LTspice's OTA A-device has no ngspice twin: Simulate runs a converted, approximate form
                            let ota = def.lines().any(|l| l.trim_start().to_ascii_uppercase().starts_with('A') && l.to_ascii_uppercase().split_whitespace().any(|w| w == "OTA"));
                            if ota {
                                ir.notes.push(Diag::warning(codes::W_MODEL, format!("{reference}: '{nm}' uses LTspice's OTA device, which ngspice does not have. Simulate converts it to a behavioural source, so results are close to LTspice but approximate."), "Nothing to do. Compare with LTspice when the exact figures matter.").part(&reference));
                            }
                        } else {
                            ir.notes.push(Diag::warning(codes::W_MODEL, format!("{reference}: '{nm}' is not defined in '{l}'. Simulate will search the model libraries for it."), "Check the model name.").part(&reference));
                        }
                    }
                }
            }
        }
        // pins, in SPICE order (pin numbers are the SPICE order, so Sim.Pins "k=k" holds for subcircuits)
        let mut pins: Vec<SymPin> = Vec::new();
        let (mut cx, mut cy) = (0.0, 0.0);
        let pts: Vec<(i64, i64)> = asy.pins.iter().map(|p| { let (dx, dy) = orient(p.0, p.1, &o); (x + dx, y + dy) }).collect();
        for p in &pts {
            cx += p.0 as f64 / pts.len().max(1) as f64;
            cy += p.1 as f64 / pts.len().max(1) as f64;
        }
        // body centre from the drawing (pins alone sit on the outline)
        if !asy.lines.is_empty() {
            let (mut sx, mut sy, mut n) = (0.0, 0.0, 0.0);
            for &(a, b, c, d) in &asy.lines {
                for (u, v) in [(a, b), (c, d)] {
                    let (dx, dy) = orient(u, v, &o);
                    sx += (x + dx) as f64;
                    sy += (y + dy) as f64;
                    n += 1.0;
                }
            }
            cx = sx / n;
            cy = sy / n;
        }
        for (k, p) in asy.pins.iter().enumerate() {
            let at = pts[k];
            let (dx, dy) = (at.0 as f64 - cx, at.1 as f64 - cy);
            let side = if dx.abs() >= dy.abs() { if dx < 0.0 { 'l' } else { 'r' } } else if dy < 0.0 { 't' } else { 'b' };
            let number = if p.3.is_empty() { (k + 1).to_string() } else { p.3.clone() };
            let pname = if generic_opamp { p.2.to_ascii_lowercase() } else { p.2.clone() };
            pins.push(SymPin { number, name: pname, etype: "passive".into(), at, hidden: false, side });
        }
        if (prefix == 'X' && !generic_opamp) || prefix == 'Z' {
            let map: Vec<String> = pins.iter().map(|p| format!("{0}={0}", p.number)).collect();
            fields.insert("Sim.Pins".into(), map.join(" "));
        }
        // primitives: which terminal each pin is, by its SPICE order (LTspice numbers C B E, D G S, A K in that order;
        // without this the matcher would fall back to KiCad's own pin numbers and swap terminals)
        let terms: &[&str] = match prefix {
            'R' | 'C' | 'L' | 'V' | 'I' => &["+", "-"],
            'D' => &["A", "K"],
            'Q' => &["C", "B", "E", "S"],
            'M' | 'J' => &["D", "G", "S", "B"],
            'E' | 'G' => &["+", "-", "C+", "C-"],
            'S' => &["no+", "no-", "ctrl+", "ctrl-"],
            _ => &[],
        };
        if !terms.is_empty() {
            let map: Vec<String> = pins.iter().filter_map(|p| p.number.parse::<usize>().ok().and_then(|k| terms.get(k.wrapping_sub(1))).map(|t| format!("{}={t}", p.number))).collect();
            if !map.is_empty() {
                fields.insert("Sim.Pins".into(), map.join(" "));
            }
        }
        // the LTspice drawing as the part's own symbol: its pins land on the source wires exactly
        let sym_id = format!("lt-{}", base.replace(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-'), "-"));
        if let Some(sd) = asy_symbol(&asy, &sym_id, &sname) {
            fields.insert("BS.SymbolDoc".into(), sd.to_string());
        }
        let lib_pins = pins.iter().map(|p| LibPin { number: p.number.clone(), name: p.name.clone(), unit: 1, etype: p.etype.clone() }).collect();
        let description = get("Description");
        ir.syms.push(Sym {
            sheet: 0,
            reference: reference.clone(),
            unit: 1,
            unit_count: 1,
            lib_id: format!("LTspice:{sname}"),
            value: if generic_opamp { "opamp".into() } else { value.clone() },
            footprint: String::new(),
            description,
            keywords: base.clone(),
            fields,
            at: (x, y),
            rot: 0,
            mirror_x: false,
            mirror_y: false,
            pins,
            lib_pins,
            power: None,
            in_sim: true,
            dnp: false,
            src_id: reference,
        });
    }
    Ok(ir)
}
