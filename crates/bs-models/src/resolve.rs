//! Dependency resolver for [`crate::deck::closure_full`]: when a definition uses a model or subcircuit that its own
//! file and includes do not define (an eSim subcircuit that expects `Q2N2907A` from a sibling `PNP.lib`, a KiCad library
//! whose subcircuits use models of a neighbouring file, a tube library without its base triode), the resolver looks for
//! it, in this order:
//!
//! 1. `.include` cards inside the subcircuit bodies (eSim puts them there; the parser only follows top-level ones);
//! 2. the files of the definition's own folder, then of each parent folder up to the root of the library collection
//!    (`library/raw/<collection>`, the KiCad `Models` folder, the LTspice `lib` folder);
//! 3. the collection's standard model libraries ([`STANDARD_LIBS`], e.g. eSim's `deviceModelLibrary`);
//! 4. BetterSPICE's curated generic models (`data/generic.lib`: 1N4148, Q2N2222, Dbreak, ...; each card names the
//!    file it was copied from).
//!
//! Only top-level definitions of the right card (`.subckt` for `X`, a `.model` of a matching type for `D`/`Q`/`M`/`J`)
//! count. The file that supplied a name is recorded in [`Library::dep_binds`] and the deck's `resolved` list, so the
//! validation benches, `bspice models check` and Simulate (`accurate.rs`) all use the same resolution.

use crate::parse::Library;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// Collection standard libraries: (collection folder name, folders under it searched recursively).
pub const STANDARD_LIBS: &[(&str, &[&str])] = &[
    ("gh-FOSSEE-eSim", &["library/deviceModelLibrary", "library/SubcircuitLibrary"]),
];

/// The curated generic models (step 4).
pub const GENERIC_LIB: &str = include_str!("../data/generic.lib");
pub const GENERIC_PATH: &str = "<bspice>/generic.lib";

/// One dependency the resolver supplied.
#[derive(Clone, Debug, PartialEq)]
pub struct Resolved {
    pub name: String,
    /// File index in the library.
    pub file: usize,
    /// `include`, `folder`, `collection`, `standard` or `generic`.
    pub how: String,
}

/// Top-level definitions of one file found by a quick text scan: (lower-case name, is subckt, model type).
type FileDefs = Vec<(String, bool, String)>;

#[derive(Default)]
struct Cache {
    files: HashMap<PathBuf, Arc<FileDefs>>,
    dirs: HashMap<(PathBuf, bool), Arc<Vec<PathBuf>>>,
    names: HashMap<(PathBuf, bool), Arc<HashMap<String, Vec<usize>>>>,
}

fn cache() -> &'static Mutex<Cache> {
    static C: OnceLock<Mutex<Cache>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(Cache::default()))
}

/// Extensions of model files (tools/model-index/index.py SPICE_EXT); extension-less files are read too.
const SPICE_EXT: &[&str] = &[
    "lib", "mod", "sub", "spi", "cir", "txt", "fam", "model", "ckt", "inc", "sp", "dio", "bjt", "mos", "jft", "lb", "mdl", "pspice", "spice", "ltspice", "net", "subckt", "l", "m",
    "s", "bead", "cap", "ind", "res", "sbckt", "models", "plb", "olb_spice", "prm", "cmp", "spx", "lib1", "dat", "pkg", "ngspice",
];
const MAX_FILE: u64 = 20 * 1024 * 1024;
const MAX_DIR_FILES: usize = 4000;

/// Files of a folder (recursive: the whole tree), sorted, without obvious non-model files.
fn dir_files(dir: &Path, recursive: bool) -> Arc<Vec<PathBuf>> {
    let key = (dir.to_path_buf(), recursive);
    if let Some(v) = cache().lock().unwrap().dirs.get(&key) {
        return v.clone();
    }
    let mut out = vec![];
    let max_files = MAX_DIR_FILES * if recursive { 8 } else { 1 };
    let mut stack = vec![dir.to_path_buf()];
    'walk: while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        let mut ents: Vec<_> = rd.flatten().collect();
        ents.sort_by_key(|e| e.file_name());
        for e in ents {
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if recursive && !e.file_name().to_string_lossy().starts_with('.') {
                    stack.push(p);
                }
                continue;
            }
            let ext = p.extension().map(|x| x.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
            if !ext.is_empty() && !SPICE_EXT.contains(&ext.as_str()) {
                continue;
            }
            out.push(p);
            if out.len() >= max_files {
                // The limit is global to this recursive walk; breaking only the inner loop would continue with siblings.
                break 'walk;
            }
        }
    }
    let v = Arc::new(out);
    cache().lock().unwrap().dirs.insert(key, v.clone());
    v
}

/// Quick scan of a file's top-level `.model` / `.subckt` names (no parsing; continuation lines do not matter).
fn file_defs(path: &Path) -> Arc<FileDefs> {
    if let Some(v) = cache().lock().unwrap().files.get(path) {
        return v.clone();
    }
    let mut defs = vec![];
    let ok = std::fs::metadata(path).map(|m| m.len() > 0 && m.len() <= MAX_FILE).unwrap_or(false);
    if ok {
        if let Ok(raw) = std::fs::read(path) {
            let (text, _) = crate::text::decode(&raw);
            if crate::text::binary_ratio(text.as_bytes()) < 0.05 {
                let head: String = text.chars().take(4000).collect::<String>().to_ascii_lowercase();
                if !head.contains("ltspice encrypted file") {
                    let mut depth = 0usize;
                    let mut in_param = false;
                    for line in text.lines() {
                        let t = line.trim_start();
                        // top-level `.param a=1 b=2` and its `+` continuations (PDK parameter files)
                        let param_body = if depth == 0 && t.as_bytes().len() >= 6 && t.as_bytes()[..6].eq_ignore_ascii_case(b".param") {
                            in_param = true;
                            Some(&t[6..])
                        } else if in_param && t.starts_with('+') {
                            Some(&t[1..])
                        } else {
                            if !t.starts_with('*') && !t.is_empty() {
                                in_param = false;
                            }
                            None
                        };
                        if let Some(b) = param_body {
                            for n in param_names(b) {
                                defs.push((n, false, "PARAM".into()));
                            }
                            continue;
                        }
                        if !t.starts_with('.') {
                            continue;
                        }
                        let mut it = t.split_whitespace();
                        let w = it.next().unwrap_or("").to_ascii_lowercase();
                        let w = w.split(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '_')).next().unwrap_or("");
                        match w {
                            ".subckt" | ".subcircuit" => {
                                if depth == 0 {
                                    if let Some(n) = it.next() {
                                        defs.push((n.to_ascii_lowercase(), true, String::new()));
                                    }
                                }
                                depth += 1;
                            }
                            ".ends" | ".endsubckt" | ".eom" => depth = depth.saturating_sub(1),
                            ".model" if depth == 0 => {
                                if let Some(n) = it.next() {
                                    let n = n.split('(').next().unwrap_or(n);
                                    let rest: String = it.collect::<Vec<_>>().join(" ");
                                    let ty = rest.trim_start_matches('(').trim_start().split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == ':')).next().unwrap_or("").to_ascii_uppercase();
                                    defs.push((n.to_ascii_lowercase(), false, ty));
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }
    let v = Arc::new(defs);
    cache().lock().unwrap().files.insert(path.to_path_buf(), v.clone());
    v
}

/// Names assigned in the text of a `.param` card after the keyword (`a=1 b = {2*a}`), lower case.
fn param_names(body: &str) -> Vec<String> {
    let norm = body.replace(" =", "=").replace("= ", "=").replace("\t=", "=");
    norm.split_whitespace()
        .filter_map(|tok| tok.split_once('=').map(|(a, _)| a.trim().to_ascii_lowercase()))
        .filter(|a| !a.is_empty() && a.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .collect()
}

/// Does a `.model` of type `ty` fit an instance line starting with `prefix` (`d`, `q`, `m`, `j`, `z`; `a` = AKO base;
/// `p` = a global `.param`)?
pub fn model_fits(prefix: char, ty: &str) -> bool {
    let t = ty.to_ascii_uppercase();
    if (prefix == 'p') != (t == "PARAM") {
        return false;
    }
    match prefix {
        'p' => true,
        'd' => t == "D",
        'q' => matches!(t.as_str(), "NPN" | "PNP" | "LPNP"),
        'm' => matches!(t.as_str(), "NMOS" | "PMOS" | "VDMOS"),
        'j' => matches!(t.as_str(), "NJF" | "PJF"),
        'z' => matches!(t.as_str(), "NMF" | "PMF"),
        _ => !t.is_empty(),
    }
}

/// The library collection a file belongs to: its root folder, and the collection's name.
pub fn collection_root(path: &Path) -> Option<(PathBuf, String)> {
    let comps: Vec<_> = path.components().collect();
    for i in 0..comps.len() {
        let c = comps[i].as_os_str().to_string_lossy().to_ascii_lowercase();
        let next = comps.get(i + 1).map(|n| n.as_os_str().to_string_lossy().to_string());
        let prev = if i > 0 { comps[i - 1].as_os_str().to_string_lossy().to_ascii_lowercase() } else { String::new() };
        // library/raw/<collection>
        if c == "raw" && prev == "library" && i + 2 < comps.len() {
            let n = next.unwrap();
            return Some((comps[..i + 2].iter().collect(), n));
        }
        // library/raw-fix/<agent>/<vendor>: replacement downloads (tools/model-index/fetch_vendor.py)
        if c == "raw-fix" && prev == "library" && i + 3 < comps.len() {
            let n = comps[i + 2].as_os_str().to_string_lossy().to_string();
            return Some((comps[..i + 3].iter().collect(), n));
        }
        // sources/models/KiCad-Spice-Library/Models, <LOCALAPPDATA>/LTspice/lib
        if (c == "models" && prev == "kicad-spice-library") || (c == "lib" && prev == "ltspice") {
            if i + 1 < comps.len() {
                return Some((comps[..i + 1].iter().collect(), prev));
            }
        }
    }
    None
}

/// What the closure could not find: (name, true = subckt / false = model, instance prefix for models).
pub struct Want {
    pub name: String,
    pub subckt: bool,
    pub prefix: char,
}

fn key(w: &Want) -> String {
    format!("{}:{}", if w.subckt { "s" } else if w.prefix == 'p' { "p" } else { "m" }, w.name.to_ascii_lowercase())
}

/// `def` is `want` itself or one of its binned models (`want.0`, `want.1`, ...).
fn name_matches(def: &str, want: &str) -> bool {
    def.eq_ignore_ascii_case(want)
        || (def.len() > want.len() + 1
            && def.as_bytes()[..want.len()].eq_ignore_ascii_case(want.as_bytes())
            && def.as_bytes()[want.len()] == b'.'
            && def.as_bytes()[want.len() + 1..].iter().all(|c| c.is_ascii_digit()))
}

fn defines(defs: &FileDefs, w: &Want) -> bool {
    defs.iter().any(|(dn, sub, ty)| *sub == w.subckt && if w.subckt { dn.eq_ignore_ascii_case(&w.name) } else { name_matches(dn, &w.name) && model_fits(w.prefix, ty) })
}

/// Load `path` as a dependency file (with its includes) and bind the name. Returns false when, once parsed, the file
/// does not define it after all.
fn load_dep(lib: &mut Library, path: &Path, w: &Want, how: &str) -> Option<usize> {
    let before = lib.files.len();
    let fid = match lib.file_index(path) {
        Some(f) => f,
        None => lib.load_file(path)?,
    };
    for f in before..lib.files.len() {
        lib.dep_files.insert(f, how.to_string());
    }
    bind_if_defined(lib, fid, w)
}

fn bind_if_defined(lib: &mut Library, fid: usize, w: &Want) -> Option<usize> {
    let n = w.name.to_ascii_lowercase();
    let ok = if w.subckt {
        lib.subckts.iter().any(|s| s.file == fid && s.parent.is_none() && s.name.eq_ignore_ascii_case(&n))
    } else if w.prefix == 'p' {
        lib.globals.iter().any(|g| g.file == fid && g.text.trim_start().get(..6).map(|k| k.eq_ignore_ascii_case(".param")).unwrap_or(false) && crate::deck::defined_names(&g.text).contains(&n))
    } else {
        lib.models.iter().any(|m| m.file == fid && m.parent.is_none() && name_matches(&m.name, &n) && model_fits(w.prefix, &m.mtype))
    };
    if ok {
        lib.dep_binds.insert(key(w), fid);
        Some(fid)
    } else {
        None
    }
}

/// Find and load a definition of `w` for a deck whose root definition lives in `root_path`. Returns (file, how).
pub fn resolve(lib: &mut Library, root_path: &Path, w: &Want) -> Option<(usize, String)> {
    let k = key(w);
    // not a SPICE name (scrambled HSPICE bodies, a node picked as a model): nothing to search for
    if w.name.is_empty() || w.name.chars().any(|c| "$%\\<>[]^`~'\"#{}();=".contains(c)) {
        return None;
    }
    if let Some(&f) = lib.dep_binds.get(&k) {
        return Some((f, lib.dep_files.get(&f).cloned().unwrap_or_default()));
    }
    if lib.dep_failed.contains(&k) {
        return None;
    }
    let t0 = std::time::Instant::now();
    let found = search(lib, root_path, w);
    if std::env::var_os("BSPICE_RESOLVE_TRACE").is_some() {
        eprintln!("resolve {} {} from {}: {:?} in {} ms", k, w.prefix, root_path.display(), found.as_ref().map(|f| lib.display(f.0).to_string()), t0.elapsed().as_millis());
    }
    if found.is_none() {
        lib.dep_failed.insert(k);
    }
    found
}

/// First file of `files` (after the one named like the wanted definition) that defines it; loads and binds it.
/// Name index of a folder's files (lower-case name, and the base name of binned models `x.0` -> `x`) -> file indices.
fn dir_names(dir: &Path, recursive: bool) -> (Arc<Vec<PathBuf>>, Arc<HashMap<String, Vec<usize>>>) {
    let files = dir_files(dir, recursive);
    let key = (dir.to_path_buf(), recursive);
    if let Some(v) = cache().lock().unwrap().names.get(&key) {
        return (files, v.clone());
    }
    let mut m: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, p) in files.iter().enumerate() {
        for (n, _, _) in file_defs(p).iter() {
            let mut push = |k: &str| {
                let v = m.entry(k.to_string()).or_default();
                if v.last() != Some(&i) {
                    v.push(i);
                }
            };
            push(n);
            if let Some((b, k)) = n.rsplit_once('.') {
                if !b.is_empty() && !k.is_empty() && k.bytes().all(|c| c.is_ascii_digit()) {
                    push(b);
                }
            }
        }
    }
    let v = Arc::new(m);
    cache().lock().unwrap().names.insert(key, v.clone());
    (files, v)
}

fn first_defining(lib: &mut Library, dir: &Path, recursive: bool, root_path: &Path, w: &Want, how: &str) -> Option<(usize, String)> {
    let lname = w.name.to_ascii_lowercase();
    // outside the definition's own folder, a part-local placeholder name (`DX`, `DMOD`, `D1`) means a different part's
    // model: never borrowed from there
    let own_dir = root_path.parent();
    let (all, names) = dir_names(dir, recursive);
    let Some(hits) = names.get(&lname) else { return None };
    let mut files: Vec<&PathBuf> = hits.iter().map(|&i| &all[i]).filter(|p| p.as_path() != root_path).collect();
    files.sort_by_key(|p| p.file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase() != lname).unwrap_or(true));
    if w.prefix == 'p' {
        // PDK parameters exist once per process corner: the typical corner first (`tt`, `typical`, `invariant`, `nom`)
        files.sort_by_cached_key(|p| {
            let s = p.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
            !["/tt", "_tt", "tt.", "typical", "invariant", "nom"].iter().any(|k| s.contains(k))
        });
    }
    for p in files {
        if !w.subckt && placeholder(&w.name) && p.parent() != own_dir {
            continue;
        }
        // a PDK's corner library (`sky130.lib.spice`) includes the whole PDK from its `.lib` sections
        if w.prefix == 'p' && p.to_string_lossy().to_ascii_lowercase().ends_with(".lib.spice") {
            continue;
        }
        let defs = file_defs(p);
        // a file that defines the name more than once at top level holds several parts' local models: ambiguous
        if !w.subckt && w.prefix != 'p' && defs.iter().filter(|(n, sub, ty)| !sub && *n == lname && ty != "PARAM").count() > 1 {
            continue;
        }
        if defines(&defs, w) {
            if let Some(f) = load_dep(lib, p, w, how) {
                return Some((f, how.to_string()));
            }
        }
    }
    None
}

/// A generic, part-local model name (`DX`, `D1`, `DMOD`, `DZ`, `QN`, `NMOS`, `DIODE`, `MOSMOD`, `dsub`): vendors reuse
/// such names with different parameters in every part.
pub fn placeholder(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let core = n.trim_end_matches(|c: char| c.is_ascii_digit() || c == '_');
    if core.len() <= 2 {
        return true;
    }
    const WORDS: &[&str] = &[
        "diode", "dmod", "dmodel", "dmodl", "dsub", "dbody", "dzen", "dzener", "zener", "qmod", "qmodel", "qn", "qp", "npn", "pnp", "nmos", "pmos", "mmod", "mosmod", "nmod", "pmod",
        "jmod", "njf", "pjf", "nfet", "pfet", "nch", "pch", "mn", "mp", "mosn", "mosp", "dlim", "dclamp", "dideal", "ideal", "dbreak", "dbrk", "dvdc", "dsw", "dx", "dy", "dz", "dl",
        "dr", "df", "dd", "ds", "dc", "dg", "dbd", "dgd", "dgs", "dds", "dbk", "dpl", "desd", "dmos", "nbjt", "pbjt", "bjt", "tran", "nfet", "nmosfet", "pmosfet", "dclmp", "dlimit",
    ];
    WORDS.contains(&core)
}

/// Collections small enough (files) to be searched as a whole: one author's library, where a subcircuit of one folder
/// uses the gates or models of another (`CMOS/2x4_decoder/2x4.lib` uses `not` from `CMOS/NOT/not.lib`).
const SMALL_COLLECTION: usize = 3000;

/// Catalog-wide index of generic dependencies (`data/global-deps.tsv`: name, m|s, catalog source, file): parts that
/// vendor files use without shipping (TI regulator benches use `MBR340`), each mapped to the catalog entry that
/// validates. Generated by `tools/model-index/global_deps.py` and reviewed.
pub const GLOBAL_DEPS: &str = include_str!("../data/global-deps.tsv");

/// The definition lives in a Texas Instruments download (`raw/ti-pspice`, `raw/ti-regulators`, `raw/ti`, `raw-fix/.../ti`).
fn in_ti_collection(path: &Path) -> bool {
    path.components().any(|c| {
        let c = c.as_os_str().to_string_lossy();
        c.eq_ignore_ascii_case("ti-pspice") || c.eq_ignore_ascii_case("ti-regulators") || c.eq_ignore_ascii_case("ti")
    })
}

fn catalog_roots() -> &'static BTreeMap<String, PathBuf> {
    static R: OnceLock<BTreeMap<String, PathBuf>> = OnceLock::new();
    R.get_or_init(|| crate::catalog::Catalog::find_default().and_then(|d| crate::catalog::Catalog::open(&d).ok()).map(|c| c.roots).unwrap_or_default())
}

/// `data/generic.lib` (loaded once per library).
fn generic(lib: &mut Library, w: &Want) -> Option<(usize, String)> {
    let gid = match lib.dep_files.iter().find(|(_, h)| h.as_str() == "generic").map(|(f, _)| *f) {
        Some(f) => f,
        None => {
            let f = lib.load_text(Path::new(GENERIC_PATH), GENERIC_LIB);
            lib.dep_files.insert(f, "generic".into());
            f
        }
    };
    bind_if_defined(lib, gid, w).map(|f| (f, "generic".to_string()))
}

fn search(lib: &mut Library, root_path: &Path, w: &Want) -> Option<(usize, String)> {
    let root_path = root_path.to_path_buf();
    // the Monte Carlo switches live in the PDK's corner library (sky130.lib.spice), whose .lib sections include the whole
    // PDK: generic.lib has their nominal value
    let mc_switch = w.prefix == 'p' && w.name.to_ascii_lowercase().starts_with("mc_") && w.name.to_ascii_lowercase().ends_with("_switch");
    let coll = if mc_switch { None } else { collection_root(&root_path) };
    if mc_switch {
        return generic(lib, w);
    }
    // 2. own folder, then parents up to the collection root
    let mut dir = root_path.parent().map(|p| p.to_path_buf());
    while let Some(d) = dir {
        if let Some(r) = first_defining(lib, &d, false, &root_path, w, "folder") {
            return Some(r);
        }
        let at_root = match &coll {
            Some((r, _)) => d == *r || !d.starts_with(r),
            None => true, // outside a known collection (a project folder): only the own folder
        };
        if at_root {
            break;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    if let Some((r, name)) = &coll {
        // 2b. the whole collection, when it is one author's small library
        let all = dir_files(r, true);
        if all.len() <= SMALL_COLLECTION {
            if let Some(x) = first_defining(lib, r, true, &root_path, w, "collection") {
                return Some(x);
            }
        }
        // 3. the collection's standard libraries
        for (c, dirs) in STANDARD_LIBS {
            if c.eq_ignore_ascii_case(name) {
                for sub in dirs.iter() {
                    if let Some(x) = first_defining(lib, &r.join(sub), true, &root_path, w, "standard") {
                        return Some(x);
                    }
                }
            }
        }
    }
    // 3b. LTspice's own subcircuit library (`lib/sub`: `level.2`, the UniversalOpamp levels, ...), which LTspice finds by
    // name; only for subcircuits (its .model cards come from lib/cmp, loaded as the implicit standard libraries)
    if w.subckt {
        for d in crate::catalog::default_search_dirs() {
            if d.file_name().map(|n| n.eq_ignore_ascii_case("sub")).unwrap_or(false) {
                if let Some(x) = first_defining(lib, &d, false, &root_path, w, "ltspice-lib") {
                    return Some(x);
                }
            }
        }
    }
    // 4. curated generic models
    if let Some(x) = generic(lib, w) {
        return Some(x);
    }
    // 4b. the catalog-wide index of generic parts
    let n = w.name.to_ascii_lowercase();
    for line in GLOBAL_DEPS.lines() {
        let mut it = line.split('\t');
        let (Some(name), Some(k), Some(src), Some(file)) = (it.next(), it.next(), it.next(), it.next()) else { continue };
        if name.to_ascii_lowercase() != n || (k == "s") != w.subckt {
            continue;
        }
        // optional 7th column `ti`: a vendor helper block (TI `delay`, `osc`, `srlatchrhp_basic_gen`, ...) that is only
        // borrowed by TI files; other vendors' files use these names with other pins
        if it.nth(2) == Some("ti") && !in_ti_collection(&root_path) {
            continue;
        }
        let root = catalog_roots().get(src);
        if std::env::var_os("BSPICE_RESOLVE_TRACE").is_some() {
            let p = root.map(|r| r.join(file));
            eprintln!("  global row {name} {src} {file}: root {:?} file {:?} defines {:?}", root.is_some(), p.as_ref().map(|p| p.is_file()), p.as_ref().map(|p| defines(&file_defs(p), w)));
        }
        if let Some(root) = root {
            let p = root.join(file);
            if p.is_file() && defines(&file_defs(&p), w) {
                if let Some(f) = load_dep(lib, &p, w, "global") {
                    return Some((f, "global".into()));
                }
            }
        }
    }
    None
}

/// Body-level `.include` targets of the given subcircuits that are not loaded yet; loads them (as ordinary includes,
/// they are part of the vendor's own model) and returns how many were loaded.
pub fn load_body_includes(lib: &mut Library, subckts: &[usize]) -> usize {
    // (file, the subcircuit's own `.lib` section, target, the section a `.lib <file> <section>` card selects)
    let mut todo: Vec<(usize, Option<String>, String, Option<String>)> = vec![];
    for &i in subckts {
        for c in &lib.subckts[i].body {
            let t = c.text.trim_start();
            let w = t.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
            if matches!(w.as_str(), ".include" | ".inc" | ".lib") {
                if let Some(target) = crate::parse::split_tokens(t).get(1) {
                    todo.push((c.file, lib.subckts[i].section.clone(), target.trim_matches(|ch| ch == '"' || ch == '\'').to_string(), crate::parse::lib_section(t)));
                }
            }
        }
    }
    let mut n = 0;
    for (fid, within, target, sec) in todo {
        if let Some(p) = lib.find_include(fid, &target) {
            let t = match lib.file_index(&p) {
                Some(t) => Some(t),
                None => {
                    let t = lib.load_file(&p);
                    n += t.is_some() as usize;
                    t
                }
            };
            // the section the card reads (HP3); a new selection counts as a change, so the closure is made again
            if let (Some(t), Some(sec)) = (t, sec) {
                let before = lib.lib_selects.len();
                lib.select_section(fid, within, t, &sec);
                n += (lib.lib_selects.len() > before) as usize;
            }
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collection_roots() {
        let p = Path::new("C:/x/BetterSPICE/library/raw/gh-FOSSEE-eSim/library/SubcircuitLibrary/TL331_sub/TL331.sub");
        let (r, n) = collection_root(p).unwrap();
        assert_eq!(n, "gh-FOSSEE-eSim");
        assert!(r.ends_with("library/raw/gh-FOSSEE-eSim"));
        let p = Path::new("C:/x/sources/models/KiCad-Spice-Library/Models/Diode/zener.lib");
        assert!(collection_root(p).unwrap().0.ends_with("KiCad-Spice-Library/Models"));
        assert!(collection_root(Path::new("C:/proj/my.lib")).is_none());
    }

    #[test]
    fn ti_helper_rows_are_scoped_to_ti_files() {
        assert!(in_ti_collection(Path::new("C:/x/BetterSPICE/library/raw/ti-pspice/SLVM331/TPS62113_PSPICE_TRANS/TPS62113.lib")));
        assert!(in_ti_collection(Path::new("C:/x/BetterSPICE/library/raw-fix/cat/ti/SNVM856/LM2841Y_trans.lib")));
        assert!(!in_ti_collection(Path::new("C:/x/BetterSPICE/library/raw/microcap-12/On_Semi.lib")));
        // every `ti` row names a subcircuit file of the TI downloads
        let mut n = 0;
        for line in GLOBAL_DEPS.lines().filter(|l| !l.starts_with('#')) {
            let c: Vec<&str> = line.split('\t').collect();
            if c.get(6) == Some(&"ti") {
                n += 1;
                assert!(c[3].starts_with("ti-pspice/") && c[1] == "s", "{line}");
            }
        }
        assert!(n >= 10, "{n}");
    }

    #[test]
    fn generic_library_parses_cleanly() {
        let mut lib = Library::new();
        lib.load_text(Path::new(GENERIC_PATH), GENERIC_LIB);
        assert!(lib.diags.iter().all(|d| d.severity != crate::Severity::Error), "{:?}", lib.diags);
        for n in ["1N4148", "Q2N2222", "Q2N2907A", "Dbreak"] {
            assert!(lib.find_model(n, None).is_some(), "{n}");
        }
    }
}
