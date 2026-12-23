from __future__ import annotations

import numpy as np
from numpy.typing import NDArray


def lttb(x: NDArray[np.float64], y: NDArray[np.float64], limit: int) -> NDArray[np.intp]:
    """Largest-Triangle-Three-Buckets: the positions to keep so the line keeps its shape.

    Missing values sit on a straight line for the purpose of choosing points, then come back as
    gaps, because the caller indexes the original arrays.
    """
    n = len(x)
    if limit < 3:
        raise ValueError("limit must be at least 3")
    if n <= limit:
        return np.arange(n)
    finite = np.isfinite(y)
    if not finite.any():
        return np.linspace(0, n - 1, limit).astype(np.intp)
    y = np.interp(x, x[finite], y[finite])
    x = x - x[0]  # small numbers, so that areas keep their precision

    # Each bucket is compared with the middle of the next one. The last point is its own bucket.
    edges = np.linspace(1, n - 1, limit - 1).astype(np.intp)
    sizes = np.diff(edges)
    next_x = [*(np.add.reduceat(x[:-1], edges[:-1]) / sizes)[1:].tolist(), float(x[-1])]
    next_y = [*(np.add.reduceat(y[:-1], edges[:-1]) / sizes)[1:].tolist(), float(y[-1])]
    # Buckets are small, and on a few numbers plain Python is over ten times faster than NumPy.
    xs, ys, bounds = x.tolist(), y.tolist(), edges.tolist()
    keep, last = [0], 0
    for i in range(limit - 2):
        ax, ay = xs[last], ys[last]
        across, up = ax - next_x[i], next_y[i] - ay
        largest = -1.0
        for j in range(bounds[i], bounds[i + 1]):
            area = abs(across * (ys[j] - ay) - (ax - xs[j]) * up)
            if area > largest:
                largest, last = area, j
        keep.append(last)
    keep.append(n - 1)
    return np.array(keep, dtype=np.intp)
