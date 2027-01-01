"""Usage: python xai_lime_instance.py <modelId> <instance.json: {feature: value}> <numberFeatures>"""
import sys

import xai

if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    xai.lime_instance(sys.argv[1], xai.read_instance(sys.argv[2]), int(sys.argv[3]))
