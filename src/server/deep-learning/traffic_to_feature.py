"""Flow features of one mmt-probe report, saved as a pickled DataFrame (Features page).

Usage: python traffic_to_feature.py <report.csv> <out.pkl> <is_malware: true|false> [feature_set]
The frame has the flow keys, the features of the set (default: features.DEFAULT_FEATURE_SET) and a
`malware` label column.
"""
import os
import sys

import features as fv


def traffic_to_features(in_csv, out_pkl, is_malware=False, feature_set=fv.DEFAULT_FEATURE_SET):
    if os.path.isfile(out_pkl):
        return
    _, df = fv.extract_set(in_csv, feature_set)
    df['malware'] = 1 if is_malware else 0
    df.to_pickle(out_pkl)
    print(f'Extracted {len(df)} flows from {in_csv}')


if __name__ == '__main__':
    if len(sys.argv) not in (4, 5):
        sys.exit('Usage: python traffic_to_feature.py <report.csv> <out.pkl> <true|false> [feature_set]')
    traffic_to_features(sys.argv[1], sys.argv[2], sys.argv[3].lower() == 'true',
                        *(sys.argv[4:5] or [fv.DEFAULT_FEATURE_SET]))
