"""Flow features, version 2: from an mmt-probe report (ipv4/ipv6/tcp/tls events) to one row per
flow, where a flow is one direction of one session (ip.session_id, meta.direction), as in v1.

Differences from v1 (event_to_feature.py, kept for models trained with it):
  - inter-arrival times are computed within each flow (v1: across the whole capture)
  - rates use bytes for byte_rate, and a floor on duration (no inf for one-packet flows)
  - packet-size and timing histograms are fractions of the flow's packets, zero included
  - ports only as ranges (well-known / registered / dynamic); no raw port numbers, IPs or ids
  - reverse-direction counterparts of the main volume features (same session, other direction)
  - one vectorised pass per event type (v1 used ~20 separate group-bys and per-group lambdas)

extract(csv_path) -> (ips, features): `ips` has the flow keys and IPs (for display), `features`
has the flow keys followed by FEATURES in this exact order. Train and predict must both use it.
"""
import io
import numpy as np
import pandas as pd

FEATURE_VERSION = 2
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
        return pd.DataFrame(columns=KEYS + ['ip']), pd.DataFrame(columns=KEYS + FEATURES)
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
    if not tcp.empty:
        tcp = tcp.apply(pd.to_numeric, errors='coerce').dropna(subset=KEYS)
        tcp[KEYS] = tcp[KEYS].astype(int)
        for fl in FLAGS:
            tcp[f'flag_{fl}_n'] = (tcp[fl] == 1).astype(int)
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

    ips = ip.groupby(KEYS)[['ip.src', 'ip.dst']].first().reset_index()
    ips['ip'] = ips[['ip.src', 'ip.dst']].values.tolist()
    return ips[KEYS + ['ip']], features


def clean(df):
    """The cleaning applied to a feature table before scaling, in training and prediction alike."""
    return df.reindex(columns=FEATURES).replace([np.inf, -np.inf], np.nan).fillna(0).astype(float)
