"""Usage: python xai_lime.py <modelId> <sampleId: row of Test_samples.csv> <numberFeatures>"""
import sys

import xai

if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    xai.lime_sample(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
