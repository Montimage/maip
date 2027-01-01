"""Usage: python xai_shap.py <modelId> <numberBackgroundSamples> <numberExplainedSamples> <maxDisplay>"""
import sys

import xai

if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    xai.shap_global(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]))
