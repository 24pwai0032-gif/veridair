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

    edges = np.linspace(1, n - 1, limit - 1).astype(np.intp)
    keep = np.empty(limit, dtype=np.intp)
    keep[0], keep[-1] = 0, n - 1
    last = 0
    for i in range(limit - 2):
        start, end = edges[i], edges[i + 1]
        after = slice(end, edges[i + 2]) if i + 2 < len(edges) else slice(n - 1, n)
        ax, ay = x[last], y[last]
        cx, cy = x[after].mean(), y[after].mean()
        area = np.abs((ax - cx) * (y[start:end] - ay) - (ax - x[start:end]) * (cy - ay))
        last = int(start + area.argmax())
        keep[i + 1] = last
    return keep
