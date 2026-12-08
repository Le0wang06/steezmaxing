# Numpy helpers shared by garments.py and folds.py: smooth steps and the
# smoothing of radial profiles.

import math

import numpy as np

TAU = 2 * math.pi


def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def band(x, a0, a1, b0, b1):
    """1 between a1 and b0, smooth ramps a0->a1 and b0->b1, 0 outside."""
    return sstep(a0, a1, x) * (1 - sstep(b0, b1, x))


def smooth_theta(a, iters):
    for _ in range(iters):
        a = 0.25 * np.roll(a, 1, axis=-1) + 0.5 * a + 0.25 * np.roll(a, -1, axis=-1)
    return a


def smooth_rows(a, iters):
    for _ in range(iters):
        b = a.copy()
        b[1:-1] = 0.25 * a[:-2] + 0.5 * a[1:-1] + 0.25 * a[2:]
        a = b
    return a
