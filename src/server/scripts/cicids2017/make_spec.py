"""Build the slicing spec from CIC-IDS2017's labelled flows: for each attack, the attacker/victim
hosts and a UTC time window (0.5th-99.5th percentile of its flows, padded 1 min); plus benign
windows with no attack, excluding attacker hosts. Output: spec.json."""
import json, os, zipfile, pandas as pd
CIC_DIR = os.path.expanduser(os.environ.get('CIC_DIR', '~/cicids2017'))
z = zipfile.ZipFile(os.path.join(CIC_DIR, 'labels', 'GeneratedLabelledFlows.zip'))
LOCAL_TO_UTC = pd.Timedelta(hours=3)          # Canada/Atlantic daylight time
PAD = pd.Timedelta(minutes=1)
DAY_FILE = {'Monday': 'Monday-WorkingHours.pcap', 'Tuesday': 'Tuesday-WorkingHours.pcap',
            'Wednesday': 'Wednesday-workingHours.pcap', 'Thursday': 'Thursday-WorkingHours.pcap',
            'Friday': 'Friday-WorkingHours.pcap'}
DATE = {'Monday': '2017-07-03', 'Tuesday': '2017-07-04', 'Wednesday': '2017-07-05', 'Thursday': '2017-07-06', 'Friday': '2017-07-07'}
ATTACKERS = ['172.16.0.1', '205.174.165.73']
SKIP = {'BENIGN', 'Infiltration'}   # infiltration: 36 flows, mixed with the victim's own scans
# Benign windows (local time, 5 minutes each), chosen outside all attack windows
BENIGN = {'Monday': ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '16:30'],
          'Tuesday': ['09:00', '12:00', '16:00'], 'Wednesday': ['09:10', '12:30', '16:00'],
          'Thursday': ['09:05', '11:30', '16:30'], 'Friday': ['09:10', '12:00', '16:30']}
slug = lambda s: ''.join(c.lower() if c.isalnum() else '-' for c in s).strip('-').replace('--', '-').replace('--', '-')

spec = {d: {'file': f, 'slices': []} for d, f in DAY_FILE.items()}
for n in sorted(x for x in z.namelist() if x.endswith('.csv')):
    day = n.split('/')[-1].split('-')[0]
    df = pd.read_csv(z.open(n), encoding='latin-1', skipinitialspace=True, low_memory=False,
                     usecols=lambda c: c.strip() in ('Source IP', 'Destination IP', 'Timestamp', 'Label'))
    df.columns = [c.strip() for c in df.columns]
    df = df.dropna(subset=['Label'])
    ts = pd.to_datetime(df['Timestamp'], dayfirst=True, errors='coerce')
    df['ts'] = ts.where(ts.dt.hour >= 8, ts + pd.Timedelta(hours=12)) + LOCAL_TO_UTC
    for lab, g in df.groupby('Label'):
        if lab in SKIP:
            continue
        lo, hi = g.ts.quantile(0.005) - PAD, g.ts.quantile(0.995) + PAD
        hosts = pd.unique(pd.concat([g['Source IP'], g['Destination IP']]))
        ext = [h for h in hosts if h in ATTACKERS]
        victims = sorted(h for h in hosts if h not in ATTACKERS)
        spec[day]['slices'].append({
            'name': f'{day.lower()}-{slug(lab)}', 'label': 'malicious', 'attack': lab, 'flows': int(len(g)),
            'start': lo.timestamp(), 'end': hi.timestamp(),
            'start_utc': f'{lo:%Y-%m-%d %H:%M}', 'end_utc': f'{hi:%Y-%m-%d %H:%M}',
            # packets between an attacker host and one of the victims
            'pairs': [[a, v] for a in ext for v in victims], 'exclude': []})
for day, times in BENIGN.items():
    for t in times:
        lo = pd.Timestamp(f'{DATE[day]} {t}') + LOCAL_TO_UTC
        hi = lo + pd.Timedelta(minutes=5)
        spec[day]['slices'].append({
            'name': f'{day.lower()}-benign-{t.replace(":", "")}', 'label': 'normal', 'attack': None,
            'start': lo.timestamp(), 'end': hi.timestamp(), 'start_utc': f'{lo:%Y-%m-%d %H:%M}', 'end_utc': f'{hi:%Y-%m-%d %H:%M}',
            'pairs': [], 'exclude': ATTACKERS})
json.dump(spec, open(os.path.join(CIC_DIR, 'spec.json'), 'w'), indent=1)
for d, s in spec.items():
    for x in s['slices']:
        print(f"{x['name']:38} {x['label']:9} {x['start_utc'][11:]}–{x['end_utc'][11:]} UTC  pairs={len(x['pairs'])} flows={x.get('flows', '-')}")
