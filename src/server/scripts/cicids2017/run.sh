#!/bin/bash
# Build normal/malicious pcap slices from CIC-IDS2017 without storing the full day captures.
#
#   1. Register at https://www.unb.ca/cic/datasets/ids-2017.html, open the browse link you get,
#      and save the value of the cicresearch.ca "Token" cookie (valid 24 h) to ~/.cic-token
#      (chmod 600), or point CIC_TOKEN_FILE at it.
#   2. ./run.sh              # all days, or e.g. ./run.sh Friday Monday
#
# Output in $CIC_DIR (default ~/cicids2017): labels/, spec.json, pcaps/<slice>.pcap,
# pcaps/<Day>.summary.json, logs/. Each day is streamed (curl | tcpdump | split_stream.py) and its
# MD5 is checked against the published one. Needs: curl, tcpdump, python3 with pandas.
set -o pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
export CIC_DIR=${CIC_DIR:-$HOME/cicids2017}
PYTHON=${PYTHON:-python3}
TOKEN=$(cat "${CIC_TOKEN_FILE:-$HOME/.cic-token}") || { echo "No token file"; exit 1; }
BASE="https://cicresearch.ca/CICDataset/CIC-IDS-2017/download.php?file=CIC-IDS-2017%2F"
get() { curl -s --fail -A "Mozilla/5.0" -b "Token=$TOKEN" "$BASE$1"; }
mkdir -p "$CIC_DIR"/{labels,pcaps,logs}

# Labelled flows (per-flow labels with IPs and timestamps) -> slicing spec
if [ ! -f "$CIC_DIR/labels/GeneratedLabelledFlows.zip" ]; then
  get "CSVs%2FGeneratedLabelledFlows.zip" > "$CIC_DIR/labels/GeneratedLabelledFlows.zip" || { echo "Label download failed (token expired?)"; exit 1; }
  want=$(get "CSVs%2FGeneratedLabelledFlows.md5" | cut -d' ' -f1)
  have=$(md5sum "$CIC_DIR/labels/GeneratedLabelledFlows.zip" | cut -d' ' -f1)
  [ "$want" = "$have" ] || { echo "Label archive MD5 mismatch"; exit 1; }
fi
[ -f "$CIC_DIR/spec.json" ] || $PYTHON "$HERE/make_spec.py" || exit 1

declare -A FILE=([Monday]=Monday-WorkingHours [Tuesday]=Tuesday-WorkingHours [Wednesday]=Wednesday-workingHours
                 [Thursday]=Thursday-WorkingHours [Friday]=Friday-WorkingHours)
DAYS=("$@"); [ ${#DAYS[@]} -eq 0 ] && DAYS=(Monday Tuesday Wednesday Thursday Friday)
status=0
for DAY in "${DAYS[@]}"; do
  F=${FILE[$DAY]}; [ -n "$F" ] || { echo "Unknown day $DAY"; exit 1; }
  LOG=$CIC_DIR/logs
  want=$(get "PCAPs%2F$F.md5" | cut -d' ' -f1)
  # Some days are pcapng: tcpdump rewrites the stream as classic pcap for the splitter
  get "PCAPs%2F$F.pcap" \
    | tee >(md5sum | cut -d' ' -f1 > "$LOG/$DAY.actual.md5") \
    | tcpdump -r - -w - 2>>"$LOG/$DAY.tcpdump.log" \
    | $PYTHON "$HERE/split_stream.py" "$DAY" "$CIC_DIR/pcaps"
  rc=$?; sleep 2
  have=$(cat "$LOG/$DAY.actual.md5")
  if [ $rc -eq 0 ] && [ "$want" = "$have" ]; then echo "$DAY OK (md5 $have)"; else echo "$DAY FAILED rc=$rc md5 want=$want have=$have"; status=1; fi
done
exit $status
