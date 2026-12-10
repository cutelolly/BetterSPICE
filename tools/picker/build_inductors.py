"""Library picker data: power inductors -> ui/public/catalog/picker/inductors.json (0.8.1).

One row per part, keyed by the catalog id (format in .claude/agent-reports/calc-081-build-brief.md). Sources:
  Vishay (IHLP, IHTH, IHDM, IHSR, IHDC, IHDV, IHXL): from the model, every field: L0 and a of
         `flux=L0*a*2*tanh(x/2/a)` (a = the datasheet Isat; L(i) = L0 sech^2(i/2a)), Rser = DCR typ, Rpar, Cpar, Ipk = heat rating
  Wuerth (WE-*): from the model (Rp, Cp, Rs, L1: L, DCR, Cp, Rp). Isat, IR / IRP, DCR max, tolerance, SRF come from the datasheet
         (parse_wurth.py, src 'd', after the checks named there) where one was fetched, else null. The LTspice and PSpice twins are one part, `dupOf` lists the dropped copy
  Murata: from the header comment (size, L, Imax, Rdc); the model is Cadence-encrypted (PSpice only)
  TDK EPCOS (Micro-Cap B824xx): from the model parameters (ls11, rs11, cp11, rp11) and the description (size, tolerance, shielding)
Power inductors only (two terminals, a family of inductors for power conversion). Ratings are never invented: a rating the
source does not hold is null, a rating whose basis is not stated has drop null.

usage: python build_inductors.py [--catalog DIR] [--models DIR] [--out FILE]
"""
import argparse, glob, json, math, os, re, sys, time, collections

HERE = os.path.dirname(os.path.abspath(__file__))
CAT = os.path.join(HERE, '..', '..', 'ui', 'public', 'catalog')
MODELS = os.environ.get('BSPICE_MODELS', 'D:/BetterSPICETest/models')
ROOTS = {'raw': MODELS + '/library/raw/', 'rawfix': MODELS + '/library/raw-fix/', 'kicad': MODELS + '/sources/models/KiCad-Spice-Library/Models/',
         'ltspice': os.path.join(os.environ.get('LOCALAPPDATA', ''), 'LTspice', 'lib').replace(chr(92), '/') + '/'}

SI = {'f': 1e-15, 'p': 1e-12, 'n': 1e-9, 'u': 1e-6, 'µ': 1e-6, 'm': 1e-3, 'k': 1e3, 'meg': 1e6, 'g': 1e9}
WE_POWER = ('PD PD2 PD2A PD3 PD4 PDA PDF PD_HV PD2_HV PD2SA PD2SR TPC LQS LQSA LQSH LQFS LQ LHMI LHCA MAPI MAIA XHMI XHMA TI TIS TI_HV HCI HCIA '
            'HCC HCF HCFA HCFAT HCFT HCM PMI PMFI PMCI MXGI MXGA SPC SI FAMI CHSA CHSA_P ASI HIDA SD SFIA RCIS RCIT HEPA HEPC').split()
# family facts (datasheet family descriptions). Only what is safe: unknown stays null
WE_SHIELDED = set('PD PD2 PD2A PD3 PD4 PDA PDF PD_HV PD2_HV PD2SA PD2SR XHMI XHMA MAPI MAIA LHMI LHCA HCI HCIA HCC HCF HCFA HCFAT HCFT HCM MXGI MXGA PMI PMFI PMCI CHSA CHSA_P HEPA HEPC'.split())
WE_CORE = {'XHMI': 'composite', 'XHMA': 'composite', 'MAPI': 'composite', 'MAIA': 'composite', 'LHMI': 'composite', 'LHCA': 'composite', 'MXGI': 'composite', 'MXGA': 'composite',
           'HCI': 'composite', 'HCIA': 'composite', 'PD': 'ferrite', 'PD2': 'ferrite', 'PD2A': 'ferrite', 'PD3': 'ferrite', 'PD4': 'ferrite', 'PDA': 'ferrite', 'HCC': 'ferrite',
           'TPC': 'ferrite', 'LQS': 'ferrite', 'LQSA': 'ferrite', 'LQSH': 'ferrite', 'LQ': 'ferrite', 'TI': 'ferrite', 'TIS': 'ferrite'}
TOL = {'J': 5, 'K': 10, 'L': 15, 'M': 20, 'N': 30}


def num(s):
    """a SPICE number: 4.7u, 1k, 2.2e-3, 0.5m"""
    s = s.strip().lower().replace('µ', 'u')
    m = re.match(r'^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*(meg|[fpnumkg])?', s)
    if not m:
        return None
    return float(m.group(1)) * SI.get(m.group(2) or '', 1.0)


def sig(x, n=5):
    if x is None:
        return None
    if x == 0:
        return 0
    return float(f'{x:.{n}g}')


def load_shards(sub, kind_prefix):
    out = {}
    for f in sorted(glob.glob(os.path.join(CAT, sub, kind_prefix + '*.json'))):
        d = json.load(open(f, encoding='utf-8'))
        out.update(d['models'])
    return out


class Files:
    """model files, read once"""
    def __init__(self):
        self.c = {}

    def lines(self, e):
        k = (e.get('source', 'raw'), e['file'])
        if k not in self.c:
            try:
                self.c[k] = open(ROOTS[k[0]] + e['file'], encoding='latin-1').read().splitlines()
            except OSError:
                self.c[k] = None
        return self.c[k]

    def block(self, e):
        """the text of the subcircuit at e['line'] (continuation lines joined), or None"""
        L = self.lines(e)
        if not L:
            return None
        out = []
        for ln in L[e['line'] - 1:]:
            out.append(ln)
            if re.match(r'\s*\.ends', ln, re.I):
                break
            if len(out) > 400:
                break
        txt = '\n'.join(out)
        return re.sub(r'\n\s*[+\t]\s*', ' ', txt)

    def header(self, e, n=16):
        L = self.lines(e)
        return '\n'.join(L[:n]) if L else ''


def live_of(equiv, sat):
    """exact | approx | none: the live view's stand-in. A saturating part is exact only when the stand-in saturates"""
    if not equiv:
        return 'none'
    if sat and 'lisat' not in (equiv.get('equiv', {}).get('p') or {}) and 'isat' not in (equiv.get('equiv', {}).get('p') or {}):
        return 'approx'
    return 'exact' if equiv.get('err', 1) <= 0.01 else 'approx'


def sim_of(st):
    if not st:
        return 'broken'
    if st.get('sim') == 'pspice' or st.get('engine') == 'pspice':
        return 'pspice'
    return {'works': 'runs', 'converted': 'converted'}.get(st.get('s'), 'broken')


def srf_of(l, cp):
    return sig(1 / (2 * math.pi * math.sqrt(l * cp)), 4) if l and cp else None


def base_row(e, vendor, fam, st, eq):
    return {'id': e['id'], 'mpn': e['mpn'], 'vendor': vendor, 'fam': fam, 'model': e['mpn'], 'lib': e['file'], 'L': None, 'tol': None, 'Lm': None,
            'dcr': {'typ': None, 'max': None, 'src': None}, 'rp': None, 'cp': None, 'srf': None, 'isat': [], 'irms': None, 'size': None, 'sizeSrc': None,
            'shielded': None, 'core': None, 'curve': None, 'sim': sim_of(st), 'live': 'none'}


# ---------------------------------------------------------------- Vishay
VFLUX = re.compile(r'flux\s*=\s*([-+0-9.eE]+[a-zA-Zµ]*)\s*\*\s*([-+0-9.eE]+)\s*\*\s*2\s*\*\s*tanh\(\s*x\s*/\s*2\s*/\s*([-+0-9.eE]+)\s*\)')


def tanh_drop(frac):
    """current / a at which L = L0 sech^2(i / 2a) has fallen by `frac`: sech^2(u) = 1 - frac, i = 2 a u"""
    return 2 * math.acosh(1 / math.sqrt(1 - frac))


def vishay(e, F, st, eq):
    txt = F.block(e)
    if not txt:
        return None
    r = base_row(e, 'Vishay', None, st, eq)
    name = e['mpn']
    m = re.match(r'^(IH[A-Z]{2})[-]?(\d{4})([A-Z0-9]*)(?:-[A-Z0-9]+)*_?([\d.]+)\s*(u|m|n)H$', name, re.I) or re.match(r'^(IH[A-Z]{2})[-]?(\d{4})([A-Z0-9]*).*?_([\d.]+)\s*(u|m|n)H$', name, re.I)
    r['fam'] = m.group(1).upper() if m else name[:4]
    nom = None
    if m:
        nom = float(m.group(4)) * {'u': 1e-6, 'm': 1e-3, 'n': 1e-9}[m.group(5).lower()]
        c = m.group(2)
        # IHLP only: the case code is in hundredths of an inch (2525 = 0.25 x 0.25 in; datasheets: IHLP-2525 6.47 x 6.86 mm, IHLP-4040 10.2 x 10.2,
        # IHLP-5050 12.9 x 13.5, so the code is within 6 %); the height code has no stated size in the file. The codes of IHDM, IHDC, IHXL,
        # IHSR, IHTH, IHDV and SGIH are not hundredths of an inch (IHXL-2000 is 50 mm): size null
        if m.group(1).upper() == 'IHLP':
            r['size'] = [sig(int(c[:2]) * 0.254, 3), sig(int(c[2:]) * 0.254, 3), None]
            r['sizeSrc'] = 'code'
    fl = VFLUX.search(txt)
    rs = re.search(r'Rser\s*=\s*([-+0-9.eE]+[a-zA-Z]*)', txt, re.I)
    rp = re.search(r'Rpar\s*=\s*([-+0-9.eE]+[a-zA-Z]*)', txt, re.I)
    cp = re.search(r'Cpar\s*=\s*([-+0-9.eE]+[a-zA-Z]*)', txt, re.I)
    ip = re.search(r'Ipk\s*=\s*([-+0-9.eE]+[a-zA-Z]*)', txt, re.I)
    if fl:
        l0, a = num(fl.group(1)), float(fl.group(2))
        if abs(a - float(fl.group(3))) > 1e-9 * a:
            return None
        r['L'] = sig(nom or l0)
        r['Lm'] = sig(l0)
        drops = [(10, 0.1), (20, 0.2), (30, 0.3)]
        r['isat'] = [{'drop': d, 'a': sig(a * tanh_drop(f), 4), 'src': 'm'} for d, f in drops]
        ipk = num(ip.group(1)) if ip else None
        r['curve'] = {'kind': 'tanh', 'a': sig(a, 4), 'ipk': sig(ipk, 4)}
    else:
        # a linear model: L1 1 2 <value>
        m2 = re.search(r'\bL1\s+\S+\s+\S+\s+([-+0-9.eE]+[a-zA-Zµ]*)', txt)
        if not m2:
            return None
        r['L'] = sig(nom or num(m2.group(1)))
        r['Lm'] = sig(num(m2.group(1)))
        ipk = num(ip.group(1)) if ip else None
    d = num(rs.group(1)) if rs else None
    r['dcr'] = {'typ': sig(d), 'max': None, 'src': 'm'}
    r['rp'] = sig(num(rp.group(1))) if rp else None
    r['cp'] = sig(num(cp.group(1))) if cp else None
    r['srf'] = srf_of(r['Lm'], r['cp'])
    r['irms'] = {'a': sig(ipk, 4), 'dt': 40, 'src': 'm'} if ipk else None
    r['tol'] = 20
    r['tolSrc'] = 'assumed'
    r['shielded'] = True
    r['core'] = 'powder'
    r['live'] = live_of(eq, bool(r['curve']))
    return r


# ---------------------------------------------------------------- Wuerth
def we_family(path):
    b = os.path.basename(path)[:-4]
    return b.replace('WE-', '').replace(' ', '_')


def parse_wurth_inductance(tok):
    """nominal L from the name token: 4.7u (LTspice) or 4u7 / 0u22 / 1u (PSpice)"""
    lowered_token = tok.lower()
    name_match = re.match(r'^(\d+)([unm])(\d+)$', lowered_token)
    if name_match:
        return float(f'{name_match.group(1)}.{name_match.group(3)}') * {'u': 1e-6, 'n': 1e-9, 'm': 1e-3}[name_match.group(2)]
    return num(lowered_token)


def wurth_parse(e, F):
    fam = we_family(e['file'])
    if fam not in WE_POWER:
        return None
    toks = e['mpn'].split('_')
    ltok = toks[-1]
    L = parse_wurth_inductance(ltok)
    order = next((t for t in reversed(toks[:-1]) if re.match(r'^\d{6,}[A-Z]*$', t)), None)
    if order is None or not L:
        return None
    txt = F.block(e)
    if not txt:
        return None
    g = {k: re.search(r'^\s*' + k + r'\s+\S+\s+\S+\s+(\S+)', txt, re.I | re.M) for k in ('Rp', 'Cp', 'Rs', 'L1')}
    v = {k: (num(x.group(1)) if x else None) for k, x in g.items()}
    if v['L1'] is None:
        return None
    size = toks[0] if re.match(r'^\d{4}', toks[0]) else None
    return fam, order, L, v, size


def wurth(rows_in, F, S, E):
    parsed = {}
    for e in rows_in:
        if len(e['pins']) != 2:
            continue
        p = wurth_parse(e, F)
        if not p:
            continue
        fam, order, L, v, size = p
        k = (fam, order, round(L * 1e9))
        parsed.setdefault(k, []).append((e, p))
    out = []
    for k, lst in parsed.items():
        # the LTspice copy is the part, the PSpice twin its dupOf (PSpice is the part when it is the only one)
        lst.sort(key=lambda t: (t[0]['dialect'] != 'ltspice', t[0]['id']))
        e, (fam, order, L, v, size) = lst[0]
        r = base_row(e, 'Würth Elektronik', 'WE-' + fam.replace('_', ' '), S.get(e['id']), E.get(e['id']))
        r['mpn'] = order
        r['model'] = e['mpn']
        r['L'] = sig(L)
        r['Lm'] = sig(v['L1'])
        r['dcr'] = {'typ': sig(v['Rs']), 'max': None, 'src': 'm'}
        r['rp'] = sig(v['Rp'])
        r['cp'] = sig(v['Cp'])
        r['srf'] = srf_of(v['L1'], v['Cp'])
        r['tol'] = 20
        r['tolSrc'] = 'assumed'
        r['shielded'] = True if fam in WE_SHIELDED else None
        r['core'] = WE_CORE.get(fam)
        r['live'] = live_of(E.get(e['id']), False)
        if len(lst) > 1:
            r['dupOf'] = [t[0]['id'] for t in lst[1:]]
        out.append(r)
    return out


# ---------------------------------------------------------------- Murata
def murata(e, F, st, eq):
    h = F.header(e)
    m = re.search(r'Description\s*:\s*Size\s*([\d.]+)\s*\*\s*([\d.]+)\s*\*\s*([\d.]+)\s*mm\s*/\s*L\s*=\s*([\d.]+)\s*(\wH)\s*/\s*Imax\s*=\s*([\d.]+)\s*A\s*/\s*Rdc\s*=\s*([\d.]+)\s*ohm', h)
    if not m:
        return None
    r = base_row(e, 'Murata', re.match(r'^(?:DD)?([A-Z]*\d*[A-Z]*?)\d', e['mpn']).group(1) if re.match(r'^(?:DD)?([A-Z]*\d*[A-Z]*?)\d', e['mpn']) else e['mpn'][:4], st, eq)
    unit = {'uH': 1e-6, 'nH': 1e-9, 'mH': 1e-3}.get(m.group(5), 1e-6)
    r['L'] = sig(float(m.group(4)) * unit)
    imax = float(m.group(6))
    # one rating, its basis not stated: the saturation and the heat rating are both unknown separately
    r['isat'] = [{'drop': None, 'a': imax, 'src': 'h'}]
    r['irms'] = {'a': imax, 'dt': None, 'src': 'h'}
    r['dcr'] = {'typ': float(m.group(7)), 'max': None, 'src': 'h'}
    r['size'] = [float(m.group(1)), float(m.group(2)), float(m.group(3))]
    r['sizeSrc'] = 'header'
    tm = re.findall(r'\d([JKLMN])(?=[A-Z0-9]{0,3}$)', e['mpn'])
    if tm:
        r['tol'] = TOL[tm[-1]]
        r['tolSrc'] = 'name'
    if re.match(r'^(DD)?(12\d\d(AS|AY|EY)|DFE|FCUL|MDH)', e['mpn']):
        r['core'] = 'composite'
    r['sim'] = 'pspice'
    r['live'] = 'none'
    r['_key'] = (r['L'], imax, r['dcr']['typ'], tuple(r['size']))
    return r


# ---------------------------------------------------------------- TDK
def tdk(e, F, st, eq):
    d = e.get('description') or ''
    if 'Power Induk' not in d and 'Power Inductor' not in d:
        return None
    if len(e['pins']) != 2:
        return None
    txt = F.block(e)
    if not txt:
        return None
    g = {k: re.search(k + r'\s*=\s*([-+0-9.eE]+[a-zA-Z]*)', txt, re.I) for k in ('ls11', 'rs11', 'cp11', 'rp11')}
    v = {k: (num(x.group(1)) if x else None) for k, x in g.items()}
    if not v['ls11']:
        return None
    r = base_row(e, 'TDK EPCOS', e['mpn'][:6], st, eq)
    m = re.search(r'([\d.]+)\s*x\s*([\d.]+)\s*x\s*([\d.]+)\s*\(mm\)', d)
    if m:
        r['size'] = [float(m.group(1)), float(m.group(2)), float(m.group(3))]
        r['sizeSrc'] = 'description'
    m = re.search(r'\(([\d.]+)\s*([unm]H)\s*\+-\s*(\d+)\s*%\)', d, re.I)
    if m:
        r['L'] = sig(float(m.group(1)) * {'u': 1e-6, 'n': 1e-9, 'm': 1e-3}[m.group(2)[0].lower()])
        r['tol'] = int(m.group(3))
        r['tolSrc'] = 'description'
    else:
        r['L'] = sig(v['ls11'])
    r['Lm'] = sig(v['ls11'])
    r['dcr'] = {'typ': sig(v['rs11']), 'max': None, 'src': 'm'}
    r['cp'] = sig(v['cp11'])
    r['rp'] = sig(v['rp11'])
    r['srf'] = srf_of(v['ls11'], v['cp11'])
    r['shielded'] = True if 'magnetically shielded' in d else (False if 'unshielded' in d.lower() else None)
    r['core'] = 'ferrite'
    r['live'] = live_of(eq, False)
    return r


# ---------------------------------------------------------------- scraped datasheet figures (agent W)
def apply_scraped(rows, scraped):
    """datasheet figures from parse_wurth.py / parse_tdk.py (checked there against the vendor model, the document's order code and revision).
    A figure with src 'd' fills a null only: a model-measured figure (dcr typ, Lm, curve ...) is never replaced; the assumed tolerance is."""
    stat = collections.Counter()
    for fn, vendor in (('parsed-wurth.json', 'W'), ('parsed-tdk.json', 'TDK')):
        p = os.path.join(scraped, fn)
        if not os.path.exists(p):
            continue
        data = json.load(open(p, encoding='utf-8'))
        for r in rows:
            if not r['vendor'].startswith(vendor):
                continue
            d = data.get(r['mpn'])
            if not d:
                continue
            if d['status'] != 'ok':
                r.setdefault('flags', []).append('ds-' + d['status'].replace('mismatch:', '').replace(':', ' ')[:60])
                stat[vendor + ' mismatch'] += 1
                continue
            stat[vendor + ' ok'] += 1
            if vendor == 'W':
                if not r['isat']:
                    r['isat'] = [{'drop': e['drop'], 'a': e['a'], 'src': 'd'} for e in sorted(d['isat'], key=lambda e: e['drop'])]
                if d['ir'] and not r['irms']:
                    r['irms'] = {'a': d['ir']['a'], 'dt': d['ir']['dt'], 'src': 'd', 'kind': 'IR'}
                if d['irp']:
                    r['irp'] = {'a': d['irp']['a'], 'dt': d['irp']['dt'], 'src': 'd'}
                    if not r['irms']:
                        r['irms'] = {'a': d['irp']['a'], 'dt': d['irp']['dt'], 'src': 'd', 'kind': 'IRP'}
                if d['rdc_max'] and r['dcr'].get('max') is None:
                    r['dcr']['max'] = sig(d['rdc_max'])
                    r['dcr']['maxSrc'] = 'd'
                if d['tol'] is not None:
                    r['tol'] = d['tol']
                    r['tolSrc'] = 'd'
                if d['srf']:
                    r['srfDs'] = {'a': d['srf'], 'src': 'd'}
                if d['doc'].get('sizeCode'):
                    r['sizeCode'] = d['doc']['sizeCode']
                r['dsSrc'] = {'rev': d['doc']['rev'], 'date': d['doc']['date'], 'url': d['src']['url'], 'chk': 'order code, L, RDC vs the vendor model Rs'}
            else:
                tr, doc = d['row'], d['doc']
                isat = tr.get('Isat') if tr.get('Isat') is not None else tr.get('Isat,typ')
                if isat is not None and not r['isat']:
                    r['isat'] = [{'drop': doc['isat_drop'], 'a': isat, 'src': 'd'}]
                    if tr.get('Isat,min') is not None:
                        r['isat'].append({'drop': doc['isat_drop'], 'a': tr['Isat,min'], 'src': 'd', 'kind': 'min'})
                ir = tr.get('IR') if tr.get('IR') is not None else tr.get('Itemp,typ')
                if ir is not None and not r['irms']:
                    r['irms'] = {'a': ir, 'dt': doc['dt'], 'src': 'd'}
                if tr.get('Rmax') is not None and r['dcr'].get('max') is None:
                    r['dcr']['max'] = tr['Rmax']
                    r['dcr']['maxSrc'] = 'd'
                r['dsSrc'] = {'rev': doc.get('date'), 'date': doc.get('date'), 'url': d['src']['url'], 'chk': 'series, L, Rtyp / Rmax vs the model rs11'}
    return stat


def main():
    global CAT, MODELS
    ap = argparse.ArgumentParser()
    ap.add_argument('--catalog', default=CAT)
    ap.add_argument('--out')
    ap.add_argument('--scraped', default='D:/BetterSPICE-temp/agents/W/cache', help='parsed-wurth.json / parsed-tdk.json of parse_wurth.py / parse_tdk.py')
    a = ap.parse_args()
    CAT = a.catalog
    out_path = a.out or os.path.join(CAT, 'picker', 'inductors.json')
    t0 = time.time()
    ents = []
    for f in sorted(glob.glob(os.path.join(CAT, 'models-other-*.json'))):
        ents += json.load(open(f, encoding='utf-8'))
    S = load_shards('model-status', 'other')
    E = load_shards('model-equiv', 'other')
    F = Files()
    rows, miss = [], collections.Counter()
    we_in = []
    mu = {}
    for e in ents:
        p = e['file']
        if p.startswith('vishay/34715'):
            r = vishay(e, F, S.get(e['id']), E.get(e['id']))
            miss['vishay_' + ('ok' if r else 'skip')] += 1
            if r:
                rows.append(r)
        elif p.startswith('wurth-ltspice/sub/WE-') or p.startswith('wurth-pspice/library/WE-'):
            we_in.append(e)
        elif p.startswith('murata-lib/pspice-d-ind'):
            r = murata(e, F, S.get(e['id']), E.get(e['id']))
            miss['murata_' + ('ok' if r else 'skip')] += 1
            if r:
                k = r.pop('_key')
                if k in mu and mu[k]['mpn'].startswith('DD') is False and r['mpn'].startswith('DD'):
                    mu[k].setdefault('dupOf', []).append(r['id'])
                elif k in mu:
                    r.setdefault('dupOf', []).append(mu[k]['id'])
                    rows.remove(mu[k])
                    mu[k] = r
                    rows.append(r)
                else:
                    mu[k] = r
                    rows.append(r)
        elif re.search(r'microcap-12/B824|community-reg/.*B82472|ltspice-yahoo-group/.*', p) and ('B82' in e['mpn']):
            r = tdk(e, F, S.get(e['id']), E.get(e['id']))
            miss['tdk_' + ('ok' if r else 'skip')] += 1
            if r:
                rows.append(r)
    w = wurth(we_in, F, S, E)
    miss['wurth_rows'] = len(w)
    rows += w
    rows.sort(key=lambda r: (r['vendor'], r['fam'] or '', r['L'] or 0, r['mpn']))
    print('scraped', dict(apply_scraped(rows, a.scraped)))
    doc = {'generated': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'about': 'Power inductors of the model library for the calculators (tools/picker/build_inductors.py). One row per part by catalog id. '
           'Isat entries: drop in percent (null: the basis is not stated), a in A, src m (model) d (datasheet) h (header). A figure the source does not hold is null.',
           'count': len(rows), 'rows': rows}
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    json.dump(doc, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(rows), 'rows', dict(miss), f'{time.time() - t0:.0f}s', os.path.getsize(out_path), 'bytes')
    c = collections.Counter((r['vendor'], r['sim'], r['live']) for r in rows)
    for k, n in sorted(c.items()):
        print(' ', k, n)


if __name__ == '__main__':
    main()
