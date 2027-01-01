"""Build a model from the Build page's configuration (see training.build).

Usage: python deep_learning.py <buildId> <path/to/build-config.json>
"""
import sys

import training

if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('Usage: python deep_learning.py <buildId> <path/to/build-config.json>')
    training.build(sys.argv[1], sys.argv[2])
