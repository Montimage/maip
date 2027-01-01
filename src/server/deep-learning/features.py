"""Flow features from an mmt-probe report (ipv4/ipv6/tcp/tls events): one row per flow, where a flow
is one direction of one session (ip.session_id, meta.direction).

- Volume, rates (duration floored, so one-packet flows stay finite), packet sizes, inter-arrival
  times within the flow and their histogram, TCP payload sizes and flags, port ranges (no raw
  ports, IPs or ids, which a model would memorise), TLS share, and the reverse direction's volume.
- Context features (add_context): what the rest of the capture says about a flow's endpoints, e.g.
  how many flows its destination receives, from how many sources, on how many ports, how many are
  open at once and how many are tiny or half-open. Single-flow statistics can't see a flood, a scan
  or a slow attack spread over many connections; these can. They are computed over one capture.

extract(csv) -> (ips, features): `ips` has the flow keys, IPs (for display) and META (endpoints and
times, not features); `features` has the keys followed by FEATURES.
extract_set(csv, feature_set) -> (ips, features) for one of FEATURE_SETS, as used by the models.
"""
import io
import numpy as np
import pandas as pd

FEATURE_VERSION = 2                 # version 1 was the old event_to_feature.py extractor
KEYS = ['ip.session_id', 'meta.direction']

IAT_BINS_MS = [0, 1, 10, 50, 100, 250, 500, 1000, 5000]           # last bin: >= 5 s
LEN_BINS = [0, 1, 64, 150, 300, 600, 1000, 1400]                  # payload bytes; last bin: >= 1400
MIN_DURATION = 1e-3                                              # seconds, floor for rates

_iat_names = [f'iat_frac_{a}_{b}ms' for a, b in zip(IAT_BINS_MS[:-1], IAT_BINS_MS[1:])] + [f'iat_frac_ge_{IAT_BINS_MS[-1]}ms']
_len_names = ['payload_frac_0'] + [f'payload_frac_{a}_{b}' for a, b in zip(LEN_BINS[1:-1], LEN_BINS[2:])] + [f'payload_frac_ge_{LEN_BINS[-1]}']
FLAGS = ['fin', 'syn', 'rst', 'psh', 'ack', 'urg']

FEATURES = (
    ['pkts', 'bytes', 'payload_bytes', 'duration', 'pkts_rate', 'byte_rate',
     'pkt_len_mean', 'pkt_len_std', 'pkt_len_min', 'pkt_len_max',
     'iat_mean_ms', 'iat_std_ms', 'iat_min_ms', 'iat_max_ms'] + _iat_names
    + ['tcp_pkts_frac', 'tcp_payload_mean', 'tcp_payload_std', 'tcp_payload_max'] + _len_names
    + [f'flag_{f}_frac' for f in FLAGS]
    + ['sport_wellknown', 'sport_registered', 'sport_dynamic', 'dport_wellknown', 'dport_registered', 'dport_dynamic']
    + ['tls_pkts_frac']
    + ['rev_pkts', 'rev_bytes', 'rev_payload_bytes', 'pkts_ratio', 'bytes_ratio']
)

# Columns of each mmt-probe event (see mmt/mmt-probe.conf), after the 5 common columns
# (report id, probe id, source, timestamp, event name)
_COMMON = ['rid', 'pid', 'src_file', 'time', 'event']
_EVENT_COLS = {
    'ipv4-event': ['version', 'ip.session_id', 'meta.direction', 'first', 'last', 'header_len', 'tot_len', 'ip.src', 'ip.dst'],
    'ipv6-event': ['version', 'ip.session_id', 'meta.direction', 'first', 'last', 'ip.src', 'ip.dst'],
    'tcp-event': ['sport', 'dport', 'payload_len', 'fin', 'syn', 'rst', 'psh', 'ack', 'urg', 'up_len', 'down_len',
                  'ip.session_id', 'meta.direction'],
    'tls-event': ['tls_version', 'tls_content_type', 'tls_length', 'handshake_type', 'ip.session_id', 'meta.direction'],
}


def read_events(csv_path):
    """Split an mmt-probe report into one DataFrame per event type (one read of the file)."""
    lines = {e: [] for e in _EVENT_COLS}
    tags = {e: f',"{e}",' for e in _EVENT_COLS}
    with open(csv_path, 'r', errors='replace') as f:
        for line in f:
            if not line.startswith('1000,'):
                continue                      # security reports and other records
            for e, tag in tags.items():
                if tag in line:
                    lines[e].append(line)
                    break
    frames = {}
    for e, rows in lines.items():
        cols = _COMMON + _EVENT_COLS[e]
        if rows:
            df = pd.read_csv(io.StringIO(''.join(rows)), header=None, names=cols, usecols=range(len(cols)))
            frames[e] = df.drop(columns=['rid', 'pid', 'src_file', 'event'])
        else:
            frames[e] = pd.DataFrame(columns=[c for c in cols if c not in ('rid', 'pid', 'src_file', 'event')])
    return frames


def _bin_fractions(values, keys, edges, names, closed_zero=False):
    """Per-flow fraction of values falling in each bin. With closed_zero, bin 0 is exactly 0."""
    if closed_zero:
        idx = np.where(values <= 0, 0, np.searchsorted(edges[1:], values, side='right'))
    else:
        idx = np.searchsorted(edges, values, side='right') - 1
    idx = np.clip(idx, 0, len(names) - 1)
    counts = pd.crosstab([keys[0], keys[1]], idx).reindex(columns=range(len(names)), fill_value=0)
    fr = counts.div(counts.sum(axis=1), axis=0)
    fr.columns = names
    fr.index.names = KEYS
    return fr


def _port_range(p):
    return np.select([p < 1024, p < 49152], [0, 1], 2)


def extract(csv_path):
    ev = read_events(csv_path)
    ip = pd.concat([ev['ipv4-event'], ev['ipv6-event']], ignore_index=True, sort=False)
    if ip.empty:
        return pd.DataFrame(columns=KEYS + ['ip'] + META), pd.DataFrame(columns=KEYS + FEATURES)
    for c in ('time', 'header_len', 'tot_len'):
        ip[c] = pd.to_numeric(ip.get(c), errors='coerce')
    ip[KEYS] = ip[KEYS].astype(int)
    ip['header_len'] = ip['header_len'].fillna(0)
    ip['tot_len'] = ip['tot_len'].fillna(0)
    ip['payload'] = (ip['tot_len'] - ip['header_len']).clip(lower=0)
    ip = ip.sort_values(KEYS + ['time'], kind='mergesort')

    g = ip.groupby(KEYS, sort=True)
    f = g.agg(pkts=('time', 'size'), bytes=('tot_len', 'sum'), payload_bytes=('payload', 'sum'),
              t0=('time', 'min'), t1=('time', 'max'),
              pkt_len_mean=('tot_len', 'mean'), pkt_len_std=('tot_len', 'std'),
              pkt_len_min=('tot_len', 'min'), pkt_len_max=('tot_len', 'max'))
    f['duration'] = f['t1'] - f['t0']
    dur = f['duration'].clip(lower=MIN_DURATION)
    f['pkts_rate'] = f['pkts'] / dur
    f['byte_rate'] = f['bytes'] / dur

    # Inter-arrival times within each flow (first packet of a flow has none)
    iat = ip.groupby(KEYS, sort=False)['time'].diff() * 1000.0
    has = iat.notna()
    ia = pd.DataFrame({'s': ip.loc[has, 'ip.session_id'].values, 'd': ip.loc[has, 'meta.direction'].values, 'iat': iat[has].values})
    if not ia.empty:
        st = ia.groupby(['s', 'd'])['iat'].agg(['mean', 'std', 'min', 'max'])
        st.index.names = KEYS
        st.columns = ['iat_mean_ms', 'iat_std_ms', 'iat_min_ms', 'iat_max_ms']
        f = f.join(st)
        f = f.join(_bin_fractions(ia['iat'].values, (ia['s'].values, ia['d'].values), IAT_BINS_MS, _iat_names))

    tcp = ev['tcp-event']
    ports = None
    if not tcp.empty:
        tcp = tcp.apply(pd.to_numeric, errors='coerce').dropna(subset=KEYS)
        tcp[KEYS] = tcp[KEYS].astype(int)
        for fl in FLAGS:
            tcp[f'flag_{fl}_n'] = (tcp[fl] == 1).astype(int)
        ports = tcp.groupby(KEYS)[['sport', 'dport']].first()
        t = tcp.groupby(KEYS).agg(tcp_pkts=('payload_len', 'size'), tcp_payload_mean=('payload_len', 'mean'),
                                  tcp_payload_std=('payload_len', 'std'), tcp_payload_max=('payload_len', 'max'),
                                  sport=('sport', 'first'), dport=('dport', 'first'),
                                  **{f'flag_{fl}_n': (f'flag_{fl}_n', 'sum') for fl in FLAGS})
        for fl in FLAGS:
            t[f'flag_{fl}_frac'] = t.pop(f'flag_{fl}_n') / t['tcp_pkts']
        for side in ('sport', 'dport'):
            r = _port_range(t[side].values)
            for i, name in enumerate(('wellknown', 'registered', 'dynamic')):
                t[f'{side}_{name}'] = (r == i).astype(int)
        t = t.drop(columns=['sport', 'dport'])
        t = t.join(_bin_fractions(tcp['payload_len'].values, (tcp['ip.session_id'].values, tcp['meta.direction'].values),
                                  LEN_BINS, _len_names, closed_zero=True))
        f = f.join(t)
        f['tcp_pkts_frac'] = f['tcp_pkts'] / f['pkts']

    tls = ev['tls-event']
    if not tls.empty:
        tls = tls.apply(pd.to_numeric, errors='coerce').dropna(subset=KEYS)
        tls[KEYS] = tls[KEYS].astype(int)
        f = f.join(tls.groupby(KEYS).size().rename('tls_pkts'))
        f['tls_pkts_frac'] = f['tls_pkts'] / f['pkts']

    # The same session's other direction
    rev = f[['pkts', 'bytes', 'payload_bytes']].copy()
    rev.index = pd.MultiIndex.from_arrays([rev.index.get_level_values(0), 1 - rev.index.get_level_values(1)], names=KEYS)
    rev.columns = ['rev_pkts', 'rev_bytes', 'rev_payload_bytes']
    f = f.join(rev)
    f[['rev_pkts', 'rev_bytes', 'rev_payload_bytes']] = f[['rev_pkts', 'rev_bytes', 'rev_payload_bytes']].fillna(0)
    f['pkts_ratio'] = f['pkts'] / (f['pkts'] + f['rev_pkts'])
    f['bytes_ratio'] = f['bytes'] / (f['bytes'] + f['rev_bytes']).replace(0, np.nan)

    f = f.reindex(columns=FEATURES).replace([np.inf, -np.inf], np.nan).fillna(0).astype(float)
    features = f.reset_index()

    ips = ip.groupby(KEYS).agg(src=('ip.src', 'first'), dst=('ip.dst', 'first'),
                               t0=('time', 'min'), t1=('time', 'max'))
    if not tcp.empty:
        ips = ips.join(ports)
    ips = ips.reindex(columns=['src', 'dst', 'sport', 'dport', 't0', 't1']).reset_index()
    ips['ip'] = ips[['src', 'dst']].values.tolist()
    return ips[KEYS + ['ip'] + META], features


META = ['src', 'dst', 'sport', 'dport', 't0', 't1']
CONTEXT_FEATURES = [
    'ctx_src_flows', 'ctx_src_dsts', 'ctx_src_dports', 'ctx_src_flow_rate',
    'ctx_dst_flows', 'ctx_dst_srcs', 'ctx_dst_flow_rate', 'ctx_dst_dport_flows', 'ctx_dst_concurrent',
    'ctx_dst_dports', 'ctx_dst_small_frac', 'ctx_dst_syn_nodata_frac',
    'ctx_pair_flows', 'ctx_pair_dports', 'ctx_pair_small_frac', 'ctx_pair_rst_frac', 'ctx_pair_syn_nodata_frac',
    'ctx_pair_slow_frac', 'ctx_pair_payload_mean', 'ctx_pair_duration_mean',
]
ALL_FEATURES = FEATURES + CONTEXT_FEATURES
DST_CONTEXT_FEATURES = [c for c in CONTEXT_FEATURES if c.startswith('ctx_dst_')]
# The feature sets a model can be trained on. 'context' keeps only destination-side context: per-source
# and per-pair counts are easy shortcuts when an attack comes from one address (as in most datasets),
# but a distributed attack hides them, while the victim's side still shows it.
FEATURE_SETS = {'flow': FEATURES, 'context': FEATURES + DST_CONTEXT_FEATURES}
DEFAULT_FEATURE_SET = 'context'
SMALL_FLOW_PKTS = 3                 # "tiny" flow: at most this many packets
SLOW_MIN_DURATION = 10.0            # "idle" flow: open at least this long (s) ...
SLOW_MAX_BYTE_RATE = 50.0           # ... carrying less payload than this (bytes/s)


def _concurrent(group, t0, t1):
    """Per flow: flows of the same group active at the flow's midpoint (itself included)."""
    codes, _ = pd.factorize(group)
    span = float(max(np.nanmax(t1) - np.nanmin(t0), 1.0)) + 1.0
    base = codes * span * 4
    start = np.sort(base + (t0 - np.nanmin(t0)))
    end = np.sort(base + (t1 - np.nanmin(t0)))
    mid = base + ((t0 + t1) / 2 - np.nanmin(t0))
    lo = base - 1.0
    started = np.searchsorted(start, mid, side='right') - np.searchsorted(start, lo, side='left')
    ended = np.searchsorted(end, mid, side='left') - np.searchsorted(end, lo, side='left')
    return started - ended


def add_context(df):
    """Add CONTEXT_FEATURES to a table of one capture's flows (META + FEATURES columns)."""
    d = df.copy()
    if d.empty:
        return d.assign(**{c: pd.Series(dtype=float) for c in CONTEXT_FEATURES})
    d['dport'] = d['dport'].fillna(-1)
    span = max(float(d['t1'].max() - d['t0'].min()), 1.0)
    pair = d['src'].astype(str) + '>' + d['dst'].astype(str)
    small = (d['pkts'] <= SMALL_FLOW_PKTS).astype(float)
    rst = (d['flag_rst_frac'] > 0).astype(float)
    syn_nodata = ((d['flag_syn_frac'] > 0) & (d['payload_bytes'] == 0)).astype(float)
    slow = ((d['duration'] >= SLOW_MIN_DURATION) &
            (d['payload_bytes'] / d['duration'].clip(lower=MIN_DURATION) < SLOW_MAX_BYTE_RATE)).astype(float)
    by_src, by_dst, by_pair = d.groupby('src'), d.groupby('dst'), d.groupby(pair)
    d['ctx_src_flows'] = by_src['pkts'].transform('size')
    d['ctx_src_dsts'] = by_src['dst'].transform('nunique')
    d['ctx_src_dports'] = by_src['dport'].transform('nunique')
    d['ctx_src_flow_rate'] = d['ctx_src_flows'] / span
    d['ctx_dst_flows'] = by_dst['pkts'].transform('size')
    d['ctx_dst_srcs'] = by_dst['src'].transform('nunique')
    d['ctx_dst_flow_rate'] = d['ctx_dst_flows'] / span
    d['ctx_dst_dport_flows'] = d.groupby(['dst', 'dport'])['pkts'].transform('size')
    d['ctx_dst_dports'] = by_dst['dport'].transform('nunique')          # ports probed on this host (scans)
    d['ctx_dst_small_frac'] = small.groupby(d['dst']).transform('mean')
    d['ctx_dst_syn_nodata_frac'] = syn_nodata.groupby(d['dst']).transform('mean')
    d['ctx_dst_concurrent'] = _concurrent(d['dst'].astype(str).values, d['t0'].values.astype(float),
                                          d['t1'].values.astype(float))
    d['ctx_pair_flows'] = by_pair['pkts'].transform('size')
    d['ctx_pair_dports'] = by_pair['dport'].transform('nunique')
    d['ctx_pair_small_frac'] = small.groupby(pair).transform('mean')
    d['ctx_pair_rst_frac'] = rst.groupby(pair).transform('mean')
    d['ctx_pair_syn_nodata_frac'] = syn_nodata.groupby(pair).transform('mean')
    d['ctx_pair_slow_frac'] = slow.groupby(pair).transform('mean')
    d['ctx_pair_payload_mean'] = by_pair['payload_bytes'].transform('mean')
    d['ctx_pair_duration_mean'] = by_pair['duration'].transform('mean')
    return d


def extract_with_context(csv_path):
    """extract() plus CONTEXT_FEATURES over the whole capture: (ips, features)."""
    ips, features = extract(csv_path)
    flows = add_context(ips.merge(features, on=KEYS, how='inner'))
    return ips, flows[KEYS + ALL_FEATURES]


def extract_set(csv_path, feature_set=DEFAULT_FEATURE_SET):
    """Flows of one report with the columns of FEATURE_SETS[feature_set]: (ips, features).
    `ips` keeps META, so callers can split by time (t0) or show endpoints."""
    if feature_set not in FEATURE_SETS:
        raise ValueError(f'unknown feature set {feature_set!r}, expected one of {sorted(FEATURE_SETS)}')
    ips, features = extract(csv_path) if feature_set == 'flow' else extract_with_context(csv_path)
    flows = ips.merge(features, on=KEYS, how='inner')          # same rows, same order in both outputs
    return flows[KEYS + ['ip'] + META], flows[KEYS + FEATURE_SETS[feature_set]]


def clean(df, columns=None):
    """The cleaning applied to a feature table before scaling, in training and prediction alike."""
    cols = FEATURES if columns is None else columns
    return df.reindex(columns=cols).replace([np.inf, -np.inf], np.nan).fillna(0).astype(float)
