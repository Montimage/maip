"""Read one CIC-IDS2017 day pcap from stdin (streamed, never stored) and write the slices from
spec.json for that day: malicious = IPv4 packets between listed attacker/victim pairs inside the
attack window; normal = all packets inside the window except those touching attacker hosts.
Each slice is capped at MAX_BYTES. Usage: split_stream.py <Day> <outdir>"""
import json, struct, sys, os, socket
day, outdir = sys.argv[1], sys.argv[2]
MAX_BYTES = int(os.environ.get('MAX_BYTES', 400 * 1024 * 1024))
CIC_DIR = os.path.expanduser(os.environ.get('CIC_DIR', '~/cicids2017'))
spec = json.load(open(os.path.join(CIC_DIR, 'spec.json')))[day]
os.makedirs(outdir, exist_ok=True)
inp = open(sys.stdin.fileno(), 'rb', buffering=8 * 1024 * 1024)

ghdr = inp.read(24)
magic = ghdr[:4]
if magic in (b'\xd4\xc3\xb2\xa1', b'\x4d\x3c\xb2\xa1'): endian = '<'
elif magic in (b'\xa1\xb2\xc3\xd4', b'\xa1\xb2\x3c\x4d'): endian = '>'
else: sys.exit(f'not a classic pcap (magic {magic.hex()})')
nano = magic in (b'\x4d\x3c\xb2\xa1', b'\xa1\xb2\x3c\x4d')
linktype = struct.unpack(endian + 'I', ghdr[20:24])[0]
if linktype != 1: sys.exit(f'unsupported link type {linktype}')
rec = struct.Struct(endian + 'IIII')

ip = lambda s: socket.inet_aton(s)
slices = []
for s in spec['slices']:
    slices.append({**s, 'pairset': {frozenset((ip(a), ip(b))) for a, b in s['pairs']},
                   'excl': {ip(h) for h in s['exclude']},
                   'fh': open(os.path.join(outdir, s['name'] + '.pcap'), 'wb'), 'bytes': 24, 'pkts': 0, 'full': False})
    slices[-1]['fh'].write(ghdr)

def ipv4(frame):
    off, et = 14, frame[12:14]
    while et in (b'\x81\x00', b'\x88\xa8') and len(frame) >= off + 4:   # VLAN tags
        et, off = frame[off + 2:off + 4], off + 4
    if et != b'\x08\x00' or len(frame) < off + 20: return None, None
    return frame[off + 12:off + 16], frame[off + 16:off + 20]

total = 0
first = last = None
while True:
    h = inp.read(16)
    if len(h) < 16: break
    sec, frac, incl, orig = rec.unpack(h)
    data = inp.read(incl)
    if len(data) < incl: break
    total += 1
    t = sec + frac / (1e9 if nano else 1e6)
    first = first if first is not None else t
    last = t
    src = dst = None
    for s in slices:
        if s['full'] or t < s['start'] or t >= s['end']: continue
        if src is None and dst is None: src, dst = ipv4(data)
        if s['pairset']:
            if src is None or frozenset((src, dst)) not in s['pairset']: continue
        elif s['excl'] and (src in s['excl'] or dst in s['excl']): continue
        s['fh'].write(h); s['fh'].write(data)
        s['bytes'] += 16 + incl; s['pkts'] += 1
        if s['bytes'] >= MAX_BYTES: s['full'] = True

summary = {'day': day, 'source': spec['file'], 'packets_read': total, 'first_ts': first, 'last_ts': last, 'slices': []}
for s in slices:
    s['fh'].close()
    summary['slices'].append({k: s[k] for k in ('name', 'label', 'attack', 'start_utc', 'end_utc', 'pairs', 'exclude', 'pkts', 'bytes', 'full')})
json.dump(summary, open(os.path.join(outdir, f'{day}.summary.json'), 'w'), indent=1)
print(json.dumps({'day': day, 'packets_read': total, 'slices': [(s['name'], s['pkts'], round(s['bytes'] / 1e6, 1), s['full']) for s in slices]}))
