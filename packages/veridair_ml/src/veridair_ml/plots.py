"""Static figures for the notebooks and the report (light background, print-safe)."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from functools import wraps
from typing import Any, Final

import matplotlib.pyplot as plt
import pandas as pd
from matplotlib import font_manager
from matplotlib.axes import Axes
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.dates import DateFormatter
from matplotlib.figure import Figure

from .evaluate import ClassificationReport

INK, INK_2, GRID, AXIS = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
BLUE, ORANGE, GRAY = "#257de0", "#f47230", "#9c9c9c"
ORDINAL: Final = ["#84b9f3", "#257de0", "#0f4a96"]  # low -> high, one hue
SEQUENTIAL = LinearSegmentedColormap.from_list("blues", ["#f5f9fe", "#84b9f3", "#1b64be"])

_INSTALLED = {font.name for font in font_manager.fontManager.ttflist}
FONTS: Final = [f for f in ("Inter", "Segoe UI") if f in _INSTALLED] + ["DejaVu Sans"]

STYLE: Final[dict[str, Any]] = {
    "figure.facecolor": "#ffffff",
    "figure.dpi": 110,
    "font.family": FONTS,
    "font.size": 10,
    "text.color": INK,
    "axes.edgecolor": AXIS,
    "axes.labelcolor": INK_2,
    "axes.titlesize": 11,
    "axes.titleweight": "bold",
    "axes.titlelocation": "left",
    "axes.titlepad": 12,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.axisbelow": True,
    "axes.grid": True,
    "axes.grid.axis": "y",
    "grid.color": GRID,
    "grid.linewidth": 0.8,
    "xtick.color": INK_2,
    "ytick.color": INK_2,
    "xtick.major.size": 0,
    "ytick.major.size": 0,
    "lines.linewidth": 2,
    "lines.solid_capstyle": "round",
    "legend.frameon": False,
}


def _styled[**P](draw: Callable[P, Figure]) -> Callable[P, Figure]:
    """Apply STYLE while the whole figure is drawn, not only while its axes are created."""

    @wraps(draw)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> Figure:
        with plt.rc_context(STYLE):  # type: ignore[arg-type]
            return draw(*args, **kwargs)

    return wrapper


def _figure(n: int = 1, width: float = 7.0, height: float = 3.6) -> tuple[Figure, list[Axes]]:
    figure, axes = plt.subplots(1, n, figsize=(width, height), layout="constrained")
    return figure, [axes] if n == 1 else list(axes)


@_styled
def class_mix(shares: dict[str, pd.DataFrame]) -> Figure:
    """Share of each class by period, one panel per band definition."""
    figure, axes = _figure(len(shares), width=9.5)
    for ax, (title, frame) in zip(axes, shares.items(), strict=True):
        left = pd.Series(0.0, index=frame.index)
        for color, label in zip(ORDINAL, frame.columns, strict=True):
            width = frame[label]
            ax.barh(
                frame.index,
                width,
                left=left,
                height=0.5,
                color=color,
                label=label.title(),
                edgecolor="#ffffff",
                linewidth=2,
            )
            for row, value in enumerate(width):
                if value >= 0.08:
                    ink = INK if color == ORDINAL[0] else "#ffffff"
                    ax.text(
                        left.iloc[row] + value / 2,
                        row,
                        f"{value:.0%}",
                        ha="center",
                        va="center",
                        color=ink,
                        fontsize=9,
                    )
                elif label == frame.columns[-1]:
                    ax.text(1.01, row, f"{value:.0%}", va="center", color=INK, fontsize=9)
            left = left + width
        ax.set_title(title)
        ax.invert_yaxis()
        ax.grid(False)
        ax.set_xlim(0, 1.06)
        ax.set_xticks([])
        ax.spines[["bottom", "left"]].set_visible(False)
    handles, labels = axes[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", ncols=3, frameon=False)
    return figure


@_styled
def k_curve(tunings: dict[str, pd.DataFrame]) -> Figure:
    """Best validation macro-F1 at each k, with and without scaling."""
    figure, axes = _figure(len(tunings), width=9.5)
    for ax, (title, tuning) in zip(axes, tunings.items(), strict=True):
        best = tuning.groupby(["scaled", "k"])["macro_f1"].max().unstack("scaled")
        for scaled, color, name in ((True, BLUE, "Scaled"), (False, ORANGE, "Unscaled")):
            line = best[scaled]
            top, peak = max(zip(line.index, line, strict=True), key=lambda point: point[1])
            ax.plot(line.index, line, color=color, label=name)
            ax.plot(top, peak, "o", ms=8, color=color, mec="#ffffff", mew=2)
            ax.annotate(
                f"k = {top}",
                (top, peak),
                xytext=(0, 9),
                color=INK,
                textcoords="offset points",
                ha="center",
                fontsize=9,
            )
        ax.set_title(title)
        ax.set_xlabel("k (neighbours)")
        ax.margins(y=0.15)
    axes[0].set_ylabel("Validation macro-F1")
    handles, labels = axes[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", ncols=2, frameon=False)
    return figure


@_styled
def confusion(reports: dict[str, ClassificationReport]) -> Figure:
    """Row-normalised confusion matrices with the counts underneath."""
    figure, axes = _figure(len(reports), width=4.2 * len(reports), height=3.9)
    for ax, (title, report) in zip(axes, reports.items(), strict=True):
        share = report.confusion_frame(normalize=True).to_numpy(dtype=float)
        count = report.confusion
        ax.imshow(share, cmap=SEQUENTIAL, vmin=0, vmax=1)
        for i in range(len(share)):
            for j in range(len(share)):
                value = share[i, j]
                ax.text(
                    j,
                    i,
                    f"{value:.0%}\n{count[i][j]:,}",
                    ha="center",
                    va="center",
                    color="#ffffff" if value > 0.6 else INK,
                    fontsize=9.5,
                )
        names = [label.title() for label in report.labels]
        ax.set_xticks(range(len(names)), names)
        ax.set_yticks(range(len(names)), names)
        ax.set_title(f"{title}  (macro-F1 {report.macro_f1:.2f})")
        ax.set_xlabel("Predicted")
        ax.grid(False)
        ax.spines[:].set_visible(False)
    axes[0].set_ylabel("Actual")
    return figure


@_styled
def monthly_lines(
    tables: dict[str, pd.DataFrame], columns: Sequence[tuple[str, str]], ylabel: str
) -> Figure:
    """Two approaches month by month; ``columns`` is (column, name), the first one in blue."""
    figure, axes = _figure(len(tables), width=9.5)
    for ax, (title, table) in zip(axes, tables.items(), strict=True):
        months = pd.PeriodIndex(table["month"], freq="M").strftime("%b")
        for (column, name), color in zip(columns, (BLUE, ORANGE), strict=False):
            ax.plot(range(len(table)), table[column], color=color, label=name, marker="o", ms=5)
        ax.set_xticks(range(len(table)), months)
        ax.set_title(title)
        ax.set_ylim(bottom=0)
    axes[0].set_ylabel(ylabel)
    handles, labels = axes[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", ncols=len(columns), frameon=False)
    return figure


@_styled
def before_after(test: pd.DataFrame, unit: str) -> Figure:
    """Reference against the one-signal fit and against the calibrated value."""
    figure, axes = _figure(2, width=8.4, height=4.2)
    top = float(test[["reference", "value", "baseline"]].max().max()) * 1.03
    for ax, (column, title) in zip(
        axes,
        (("baseline", "One-signal linear fit"), ("value", "Veridair calibration")),
        strict=True,
    ):
        error = float(((test[column] - test["reference"]) ** 2).mean() ** 0.5)
        ax.plot([0, top], [0, top], color=AXIS, lw=1.2, zorder=1)
        ax.scatter(test["reference"], test[column], s=9, color=BLUE, alpha=0.25, lw=0, zorder=2)
        ax.set_title(f"{title}  (RMSE {error:.3g})")
        ax.set_xlabel(f"Reference, {unit}")
        ax.set(xlim=(0, top), ylim=(0, top), aspect="equal")
    axes[0].set_ylabel(f"Estimate, {unit}")
    return figure


@_styled
def importance(panels: dict[str, pd.Series], xlabel: str) -> Figure:
    figure, axes = _figure(len(panels), width=4.6 * len(panels), height=3.4)
    for ax, (title, values) in zip(axes, panels.items(), strict=True):
        ordered = values.sort_values()
        ax.barh(list(ordered.index), ordered.to_numpy(dtype=float), height=0.55, color=BLUE)
        ax.set_title(title)
        ax.set_xlabel(xlabel)
        ax.grid(visible=True, axis="x")
        ax.grid(visible=False, axis="y")
    return figure


@_styled
def lines_with_limit(
    panels: dict[str, tuple[pd.DataFrame, float]], limit_name: str, ylabel: str = ""
) -> Figure:
    """Monthly lines, one colour per column, with a horizontal limit in each panel."""
    figure, axes = _figure(len(panels), width=9.5)
    for ax, (title, (table, limit)) in zip(axes, panels.items(), strict=True):
        positions = range(len(table))
        for column, color in zip(table.columns, (BLUE, ORANGE), strict=False):
            ax.plot(positions, table[column], color=color, label=column, marker="o", ms=5)
        ax.axhline(limit, color=INK_2, lw=1.2, label=limit_name)
        ax.set_xticks(positions, pd.PeriodIndex(table.index, freq="M").strftime("%b"))
        ax.set_title(title)
        ax.set_ylim(bottom=0)
    axes[0].set_ylabel(ylabel)
    handles, labels = axes[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="outside lower center", ncols=3, frameon=False)
    return figure


@_styled
def interval_band(frame: pd.DataFrame, unit: str, title: str) -> Figure:
    """Calibrated value with its interval, and the reference as points. Gaps stay empty."""
    frame = frame.asfreq("h")
    figure, (ax,) = _figure(1, width=9.5, height=3.4)
    ax.fill_between(
        frame.index, frame["lo"], frame["hi"], color=BLUE, alpha=0.16, lw=0, label="90% interval"
    )
    ax.plot(frame.index, frame["value"], color=BLUE, label="Calibrated")
    ax.plot(frame.index, frame["reference"], "o", ms=3.5, color=INK, label="Reference")
    ax.set_title(title)
    ax.set_ylabel(unit)
    ax.xaxis.set_major_formatter(DateFormatter("%d %b"))  # type: ignore[no-untyped-call]
    ax.legend(loc="upper left", ncols=3)
    return figure
