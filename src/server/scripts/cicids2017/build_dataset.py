"""Turn the CIC-IDS2017 pcap slices (see run.sh) into MAIP feature datasets, the same way the app
does for an uploaded pcap: mmt-probe report -> per-flow features.

Stages (each skips work already done; run them in order or all at once):
  windows   cut every slice into WINDOW_SEC windows, so malicious and normal captures share the
            same time limits (flow durations are cut at the capture edges; without this, a 20-min
            attack vs 5-min normal captures would leak through duration-based features)
  reports   mmt-probe on every window, with the app's config (mmt/mmt-probe.conf)
  features  per-flow features (deep-learning/features_v2.py; FEATURE_VERSION=1 for the old
            extractor) + label columns, one CSV per window (re-run after feature changes with --force)
  split     assign windows to train / val / test for an experiment in experiments.json

Usage: build_dataset.py [windows|reports|features|split|all] [--experiment ddos] [--force] [--only REGEX]
       build_dataset.py all --prune [--only REGEX]   one slice at a time, deleting windows and reports
                                                     once features are written (needs ~10x the largest
                                                     window in free disk instead of ~10x all pcaps)
Output under $CIC_DIR (default ~/cicids2017): windows/, reports/, features/, splits/<experiment>.json
"""
import argparse, glob, json, os, re, struct, subprocess, sys
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.abspath(os.path.join(HERE, '..', '..'))
CIC_DIR = os.path.expanduser(os.environ.get('CIC_DIR', '~/cicids2017'))
WINDOW_SEC = int(os.environ.get('WINDOW_SEC', 300))
MIN_WINDOW_SEC = WINDOW_SEC / 2          # drop shorter tail windows
MMT_CONF = os.path.join(SERVER, 'mmt', 'mmt-probe.conf')
JOBS = int(os.environ.get('JOBS', 2))
FEATURE_VERSION = int(os.environ.get('FEATURE_VERSION', 2))
DIRS = {k: os.path.join(CIC_DIR, k) for k in ('pcaps', 'windows', 'reports', 'features', 'splits')}


ONLY = None                              # --only REGEX: restrict every stage to matching slice names


def slice_meta():
    """name -> {label, attack, day} from the per-day summaries written by split_stream.py."""
    meta = {}
    for f in glob.glob(os.path.join(DIRS['pcaps'], '*.summary.json')):
        s = json.load(open(f))
        for x in s['slices']:
            if ONLY is None or re.search(ONLY, x['name']):
                meta[x['name']] = {'label': x['label'], 'attack': x['attack'], 'day': s['day']}
    return meta


def base_name(window):
    return re.sub(r'-w\d+$', '', window)


# ---------------------------------------------------------------- windows
def read_pcap(path):
    with open(path, 'rb') as f:
        ghdr = f.read(24)
        endian = '<' if ghdr[:4] in (b'\xd4\xc3\xb2\xa1', b'\x4d\x3c\xb2\xa1') else '>'
        nano = ghdr[:4] in (b'\x4d\x3c\xb2\xa1', b'\xa1\xb2\x3c\x4d')
        rec = struct.Struct(endian + 'IIII')
        yield ghdr
        while True:
            h = f.read(16)
            if len(h) < 16:
                return
            sec, frac, incl, _ = rec.unpack(h)
            data = f.read(incl)
            if len(data) < incl:
                return
            yield sec + frac / (1e9 if nano else 1e6), h, data


def cut_windows(name):
    src = os.path.join(DIRS['pcaps'], name + '.pcap')
    it = read_pcap(src)
    ghdr = next(it)
    out, start, idx, spans = None, None, -1, []
    for t, h, data in it:
        if start is None:
            start = t
        w = int((t - start) // WINDOW_SEC)
        if w != idx:
            if out:
                out.close()
            idx = w
            path = os.path.join(DIRS['windows'], f'{name}-w{w:02d}.pcap')
            out = open(path, 'wb')
            out.write(ghdr)
            spans.append([path, t, t])
        out.write(h)
        out.write(data)
        spans[-1][2] = t
    if out:
        out.close()
    kept = 0
    for path, t0, t1 in spans:
        if t1 - t0 < MIN_WINDOW_SEC and len(spans) > 1:
            os.remove(path)          # short tail: different duration limits than the others
        else:
            kept += 1
    return name, kept


def stage_windows(force):
    os.makedirs(DIRS['windows'], exist_ok=True)
    todo = [n for n in slice_meta() if force or not glob.glob(os.path.join(DIRS['windows'], f'{n}-w*.pcap'))]
    for n in todo:                   # stale windows of a re-cut slice would otherwise survive
        for f in glob.glob(os.path.join(DIRS['windows'], f'{n}-w*.pcap')):
            os.remove(f)
    with ProcessPoolExecutor(JOBS) as ex:
        for name, kept in ex.map(cut_windows, todo):
            print(f'[windows] {name}: {kept} window(s)')


# ---------------------------------------------------------------- reports
def run_mmt(pcap):
    name = os.path.basename(pcap)[:-5]
    outdir = os.path.join(DIRS['reports'], name)
    if glob.glob(os.path.join(outdir, '*.csv')):
        return name, 'cached'
    subprocess.run(['rm', '-rf', outdir])
    os.makedirs(outdir, exist_ok=True)
    r = subprocess.run(['mmt-probe', '-c', MMT_CONF, '-t', pcap, '-X', f'file-output.output-dir={outdir}/',
                        '-X', f'file-output.output-file={name}.csv'], capture_output=True, text=True)
    if r.returncode != 0 or not glob.glob(os.path.join(outdir, '*.csv')):
        return name, f'FAILED rc={r.returncode} {r.stderr[-300:]}'
    return name, 'ok'


def stage_reports(force):
    os.makedirs(DIRS['reports'], exist_ok=True)
    meta = slice_meta()
    pcaps = sorted(p for p in glob.glob(os.path.join(DIRS['windows'], '*.pcap'))
                   if base_name(os.path.basename(p)[:-5]) in meta)
    if force:
        for p in pcaps:
            subprocess.run(['rm', '-rf', os.path.join(DIRS['reports'], os.path.basename(p)[:-5])])
    with ProcessPoolExecutor(JOBS) as ex:
        for name, status in ex.map(run_mmt, pcaps):
            if status != 'cached':
                print(f'[reports] {name}: {status}')


# ---------------------------------------------------------------- features
def report_csv(name):
    """The main mmt-probe CSV of a window (not the security report)."""
    files = [f for f in glob.glob(os.path.join(DIRS['reports'], name, '*.csv')) if 'security' not in os.path.basename(f)]
    return max(files, key=os.path.getsize) if files else None


def extract(args):
    name, meta = args
    sys.path.insert(0, os.path.join(SERVER, 'deep-learning'))
    csv = report_csv(name)
    if not csv:
        return name, 'no report'
    if FEATURE_VERSION == 1:           # the old extractor, for comparisons only
        from event_to_feature import eventsToFeatures
        _, df = eventsToFeatures(csv)
    else:
        import features_v2
        _, df = features_v2.extract(csv)
    if not hasattr(df, 'shape') or df.shape[0] == 0:
        return name, 'no flows'
    df['malware'] = 1 if meta['label'] == 'malicious' else 0
    df['attack'] = meta['attack'] or 'BENIGN'
    df['source'] = name
    df.to_csv(os.path.join(DIRS['features'], name + '.csv'), index=False)
    return name, f'{df.shape[0]} flows'


def stage_features(force):
    os.makedirs(DIRS['features'], exist_ok=True)
    meta = slice_meta()
    todo = []
    for d in sorted(os.listdir(DIRS['reports'])):
        base = base_name(d)
        if base in meta and (force or not os.path.exists(os.path.join(DIRS['features'], d + '.csv'))):
            todo.append((d, meta[base]))
    with ProcessPoolExecutor(JOBS) as ex:
        for name, status in ex.map(extract, todo):
            print(f'[features] {name}: {status}')


# ---------------------------------------------------------------- pruned pipeline
def process_window(args):
    """mmt-probe + features for one window, then delete its pcap and report (reports are ~10x the pcap)."""
    pcap, meta = args
    name = os.path.basename(pcap)[:-5]
    _, status = run_mmt(pcap)
    if status.startswith('FAILED'):
        return name, status
    _, status = extract((name, meta))
    subprocess.run(['rm', '-rf', os.path.join(DIRS['reports'], name)])
    os.remove(pcap)
    return name, status


def stage_pruned(force):
    """windows -> reports -> features one slice at a time, keeping only the features on disk."""
    for d in ('windows', 'reports', 'features'):
        os.makedirs(DIRS[d], exist_ok=True)
    for name, meta in sorted(slice_meta().items()):
        done = glob.glob(os.path.join(DIRS['features'], f'{name}-w*.csv'))
        if done and not force:
            continue
        for f in done:
            os.remove(f)
        _, kept = cut_windows(name)
        print(f'[windows] {name}: {kept} window(s)')
        pcaps = sorted(glob.glob(os.path.join(DIRS['windows'], f'{name}-w*.pcap')))
        with ProcessPoolExecutor(JOBS) as ex:
            for w, status in ex.map(process_window, [(p, meta) for p in pcaps]):
                print(f'[features] {w}: {status}', flush=True)


# ---------------------------------------------------------------- split
def stage_split(experiment):
    exp = json.load(open(os.path.join(HERE, 'experiments.json')))[experiment]
    have = {os.path.basename(f)[:-4] for f in glob.glob(os.path.join(DIRS['features'], '*.csv'))}
    split = {}
    for part, patterns in exp['splits'].items():
        split[part] = sorted(n for n in have if any(re.fullmatch(p, n) for p in patterns))
    used = [n for v in split.values() for n in v]
    dup = {n for n in used if used.count(n) > 1}
    if dup:
        sys.exit(f'[split] windows in more than one part: {sorted(dup)}')
    os.makedirs(DIRS['splits'], exist_ok=True)
    out = os.path.join(DIRS['splits'], experiment + '.json')
    json.dump({'experiment': experiment, 'description': exp.get('description'), 'features_dir': DIRS['features'], **split},
              open(out, 'w'), indent=1)
    for part, names in split.items():
        print(f'[split] {experiment}/{part}: {len(names)} window(s)')
    print(f'[split] wrote {out}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('stage', nargs='?', default='all', choices=['windows', 'reports', 'features', 'split', 'all'])
    ap.add_argument('--experiment', default='ddos')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--only', help='regex on slice names, e.g. "^friday-"')
    ap.add_argument('--prune', action='store_true',
                    help='with "all": process one slice at a time and keep only the features (saves disk)')
    a = ap.parse_args()
    ONLY = a.only
    if a.stage == 'all' and a.prune:
        stage_pruned(a.force)
    else:
        if a.stage in ('windows', 'all'):
            stage_windows(a.force)
        if a.stage in ('reports', 'all'):
            stage_reports(a.force)
        if a.stage in ('features', 'all'):
            stage_features(a.force)
    if a.stage in ('split', 'all'):
        stage_split(a.experiment)
