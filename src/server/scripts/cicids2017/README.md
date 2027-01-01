# CIC-IDS2017 normal / malicious pcap slices

Builds small, labelled pcaps from [CIC-IDS2017](https://www.unb.ca/cic/datasets/ids-2017.html)
for training and evaluating MAIP models, without storing the full day captures (8–13 GB each):
every day is streamed once through a filter and only the slices are written.

| Script | What it does |
|---|---|
| `run.sh` | Downloads the labelled flows, builds `spec.json`, streams each day through the splitter, checks its MD5 |
| `make_spec.py` | From the labelled flows: attacker/victim hosts and UTC time window per attack, plus benign windows |
| `split_stream.py` | Reads a day pcap on stdin and writes every slice of that day in one pass |

## Usage

1. Register on the CIC-IDS2017 page and open the browse link you receive. Save the value of the
   `Token` cookie for `cicresearch.ca` (valid 24 h) to `~/.cic-token` with `chmod 600`.
2. `./run.sh` for all days, or `./run.sh Friday Monday`.

Environment: `CIC_DIR` (output, default `~/cicids2017`), `CIC_TOKEN_FILE`, `PYTHON` (needs pandas),
`MAX_BYTES` (cap per slice, default 400 MB). Needs `curl` and `tcpdump` (some days are pcapng;
tcpdump rewrites them as classic pcap).

## Slices

- **Malicious**: IPv4 packets between the attacker (`172.16.0.1`, or `205.174.165.73` for the
  botnet) and the victims listed in the labelled flows, inside the attack's window (0.5th–99.5th
  percentile of its flow timestamps, padded by 1 minute). One pcap per attack type.
- **Normal**: every packet in a 5-minute window with no attack running, except packets touching
  the attacker hosts. Several windows per day, at different hours.
- Skipped: Infiltration (36 flows, mixed with the victim host's own scans).

Label timestamps are local time (UTC−3) on a 12-hour clock without AM/PM; `make_spec.py` converts
them to UTC. `pcaps/<Day>.summary.json` records the packet and byte counts of every slice.
