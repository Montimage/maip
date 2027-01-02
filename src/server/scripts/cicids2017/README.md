# CIC-IDS2017 normal / malicious pcap slices

Builds small, labelled pcaps from [CIC-IDS2017](https://www.unb.ca/cic/datasets/ids-2017.html)
for training and evaluating MAIP models, without storing the full day captures (8–13 GB each):
every day is streamed once through a filter and only the slices are written.

| Script | What it does |
|---|---|
| `run.sh` | Downloads the labelled flows, builds `spec.json`, streams each day through the splitter, checks its MD5 |
| `make_spec.py` | From the labelled flows: attacker/victim hosts and UTC time window per attack, plus benign windows |
| `split_stream.py` | Reads a day pcap on stdin and writes every slice of that day in one pass |
| `build_dataset.py` | Slices → 5-min windows → mmt-probe reports → per-flow features (`features.py`) → train/val/test split |
| `experiments.json` | Which windows go to train / val / test / generalization, per experiment |
| `evaluate.py` | Trains several models and seeds on a split, thresholds for a false-positive budget, writes a report |

## Usage

1. Register on the CIC-IDS2017 page and open the browse link you receive. Save the value of the
   `Token` cookie for `cicresearch.ca` (valid 24 h) to `~/.cic-token` with `chmod 600`.
2. `./run.sh` for all days, or `./run.sh Friday Monday`.

Environment: `CIC_DIR` (output, default `~/cicids2017`), `CIC_TOKEN_FILE`, `PYTHON` (needs pandas),
`MAX_BYTES` (cap per slice, default 400 MB; the full Friday DDoS is 1.2 GB, so use
`MAX_BYTES=1600000000 ./run.sh Friday`). Needs `curl` and `tcpdump` (some days are pcapng;
tcpdump rewrites them as classic pcap).

3. Build the features and a split (needs `mmt-probe` and the server's Python environment):
   ```
   build_dataset.py all --prune            # keeps only features/*.csv; reports are ~10x the pcaps
   build_dataset.py split --experiment ddos
   ```
   `--only '^friday-'` restricts a run to some slices; `--force` rebuilds them.
4. Compare models, e.g. on the DoS-family split:
   ```
   evaluate.py --experiment dos --features context --models rf,et,hgb,mlp,dnn --seeds 5
   evaluate.py --experiment dos --features context --models sae_dense,sae_pre,sae_cnn --seeds 3
   ```
   Runs of models not listed are kept. Report: `$CIC_DIR/results/<experiment>/<features>/report.md`.
   - `--features base`: the 53 per-flow features. `context` (default): plus 17 features computed over
     the whole capture (flows per source/destination, distinct peers and ports, concurrent flows,
     share of tiny / reset / idle flows per pair). Attack windows are mixed with a normal window of
     the same part first, so context is computed on realistic captures (`--no-mix` to disable).
   - Models: `rf`, `et`, `hgb` (trees), `mlp`, `dnn`, `sae_cnn` (the app's architecture), `sae_dense`
     (its autoencoder branches + dense head), `sae_pre` (autoencoders pre-trained on normal and attack
     traffic, classifier on their codes and reconstruction errors).
   - Besides flow-level metrics, each test window gets an alert if one pair of hosts has more flagged
     flows than twice the most seen for any pair in a normal validation window (at least 5).

5. Install the app's pretrained model (needs the 1-minute PortScan build and the `all` split):
   `pretrained_model.py` trains SAE-dense on the `all` experiment with the app's training code and
   "context" features, and writes `models/sae-dense-cicids2017.h5` and `trainings/sae-dense-cicids2017/`
   (small Train/Test samples for the pages; metrics on the whole test part in
   `results/evaluation_full_test.json`).
   One model per attack family, so users can compare them with the all-attacks model:
   ```
   for e in dos portscan bruteforce web bot; do
     python pretrained_model.py --experiment $e --model-id sae-dense-cicids2017-$e
   done
   ```

## Slices

- **Malicious**: IPv4 packets between the attacker (`172.16.0.1`, or `205.174.165.73` for the
  botnet) and the victims listed in the labelled flows, inside the attack's window (0.5th–99.5th
  percentile of its flow timestamps, padded by 1 minute). One pcap per attack type.
- **Normal**: every packet in a 5-minute window with no attack running, except packets touching
  the attacker hosts. Several windows per day, at different hours.
- Skipped: Infiltration (36 flows, mixed with the victim host's own scans).

Label timestamps are local time (UTC−3) on a 12-hour clock without AM/PM; `make_spec.py` converts
them to UTC. `pcaps/<Day>.summary.json` records the packet and byte counts of every slice.
