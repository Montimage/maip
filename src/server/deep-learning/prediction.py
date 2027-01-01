"""Classify the flows of an mmt-probe report with a trained model.

Writes to <result_path>/: predictions.csv (every flow), attacks.csv, normals.csv, each with the flow
keys, `ip` ([src, dst]), the model's features, `malware_prob` (calibrated: 0.5 is the model's alert
threshold) and `malware` (0/1); and stats.csv (header 0,1,2; one row normal,malicious,total).

Usage: python prediction.py <report.csv> <model path or id> <result_path>
"""
import os
import sys

import numpy as np
import pandas as pd

import features as fv
import models

KEYS = fv.KEYS


def predict(csv_path, model_path, result_path, detector=None):
    detector = detector or models.load(model_path)
    ips, feats = fv.extract_set(csv_path, detector.meta['feature_set'])
    os.makedirs(result_path, exist_ok=True)
    if len(feats) == 0:
        print('There is no IP traffic to predict')
        flows = pd.DataFrame(columns=KEYS + ['ip'] + detector.features + ['malware_prob', 'malware'])
    else:
        scores = detector.scores(detector.matrix(feats))
        flows = pd.concat([ips[KEYS + ['ip']], feats[detector.features]], axis=1)
        flows['malware_prob'] = np.round(scores, 6)
        flows['malware'] = (scores >= 0.5).astype(int)
    flows.to_csv(os.path.join(result_path, 'predictions.csv'), index=False)
    attacks, normals = flows[flows['malware'] == 1], flows[flows['malware'] == 0]
    attacks.to_csv(os.path.join(result_path, 'attacks.csv'), index=False)
    normals.to_csv(os.path.join(result_path, 'normals.csv'), index=False)
    pd.DataFrame([[len(normals), len(attacks), len(flows)]]).to_csv(os.path.join(result_path, 'stats.csv'), index=False)
    print(f'Total flows: {len(flows)}, attacks: {len(attacks)}, normal: {len(normals)}')
    return flows


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit('Usage: python prediction.py <report.csv> <model path or id> <result_path>')
    predict(*sys.argv[1:4])
