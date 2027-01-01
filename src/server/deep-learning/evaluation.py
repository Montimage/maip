"""Evaluation helpers shared by experiments and model building: threshold chosen on validation data
for a false-positive budget, and metrics that stay meaningful when attacks are rare."""
import numpy as np
from sklearn.metrics import average_precision_score, roc_auc_score


def threshold_at_fpr(y_true, scores, max_fpr=0.01):
    """Alert threshold for a false-positive budget on validation data.

    Starts from the lowest threshold whose false-positive rate stays within max_fpr (the most
    recall the budget allows), then raises it as long as no more attacks are lost: halfway between
    the lowest attack score still caught and the highest normal score below it. When attacks and
    normal traffic are well separated this spends far less than the budget, with a safety margin.
    """
    y = np.asarray(y_true)
    s = np.asarray(scores, dtype=float)
    neg = np.sort(s[y == 0])
    if len(neg) == 0:
        return 0.5
    k = int(np.floor(max_fpr * len(neg)))          # negatives allowed above the threshold
    thr = neg[len(neg) - k - 1] if k < len(neg) else neg[0]
    thr = float(np.nextafter(thr, np.inf))         # strictly above that negative
    caught = s[(y == 1) & (s >= thr)]
    if len(caught) == 0:
        return thr
    lowest_caught = caught.min()
    below = neg[neg < lowest_caught]
    highest_neg = below.max() if len(below) else -np.inf
    if highest_neg < thr:                          # nothing to gain: the budget already binds
        return thr
    return float(max(thr, (lowest_caught + highest_neg) / 2 if np.isfinite(highest_neg) else lowest_caught))


def binary_metrics(y_true, scores, threshold, base_rate=0.01):
    """Flow-level metrics at a threshold. precision_at_base_rate: the precision expected if
    `base_rate` of real traffic were malicious (test sets are far more balanced than reality)."""
    y = np.asarray(y_true).astype(int)
    s = np.asarray(scores, dtype=float)
    pred = s >= threshold
    tp, fp = int((pred & (y == 1)).sum()), int((pred & (y == 0)).sum())
    fn, tn = int((~pred & (y == 1)).sum()), int((~pred & (y == 0)).sum())
    recall = tp / (tp + fn) if tp + fn else None
    fpr = fp / (fp + tn) if fp + tn else None
    out = {'threshold': threshold, 'n': int(len(y)), 'positives': int(y.sum()),
           'tp': tp, 'fp': fp, 'fn': fn, 'tn': tn, 'recall': recall, 'fpr': fpr,
           'precision': tp / (tp + fp) if tp + fp else None}
    if recall is not None and fpr is not None:
        denom = recall * base_rate + fpr * (1 - base_rate)
        out['precision_at_base_rate'] = recall * base_rate / denom if denom else None
        out['base_rate'] = base_rate
    if 0 < y.sum() < len(y):
        out['roc_auc'] = float(roc_auc_score(y, s))
        out['pr_auc'] = float(average_precision_score(y, s))
    return out


def per_source(sources, y_true, scores, threshold):
    """Share of flows flagged in each capture window (what an operator sees per capture)."""
    src = np.asarray(sources)
    s = np.asarray(scores, dtype=float)
    y = np.asarray(y_true).astype(int)
    rows = []
    for name in sorted(set(src)):
        m = src == name
        rows.append({'source': name, 'label': int(y[m].max()), 'flows': int(m.sum()),
                     'flagged_frac': float((s[m] >= threshold).mean())})
    return rows
