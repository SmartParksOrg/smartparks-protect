"""The charts of a result document drawn for paper: the same kinds the interface draws (a
line or bar over time or categories, a stacked bar, a rose of directions, a box plot per
category), in the brand palette, as SVG so they stay crisp at any size."""

from __future__ import annotations

import io
from datetime import UTC, datetime
from typing import Any

import matplotlib

matplotlib.use("Agg")

import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.figure import Figure

#: The frontend's `PALETTE` in `lib/chartStyle.ts`; the first entry is the brand green.
PALETTE = [
    "#52735E",
    "#D9825F",
    "#5C7FA3",
    "#B39A4A",
    "#8A6BA3",
    "#B86B5C",
    "#3E8E7E",
    "#8A7A4F",
    "#3E5A48",
    "#C48A9E",
]
TEXT = "#3F4A44"
GRID = "#DCE3DE"
#: A speed limit across a chart (vehicle use, decision D307).
LIMIT = "#A13D2D"
#: The parts of a day or of a figure drawn dashed beside their solid partner: the night
#: beside the day, the fastest beside the typical, the roll beside the pitch.
DASHED_PARTS = frozenset({"night", "top", "roll"})
#: The bars of the time per speed band in the colours of the map (`mapimage.SPEED_RAMP`).
BAND_COLORS = ["#3C8D5A", "#B7D968", "#FBE251", "#F39A2B", "#CE3B25", "#55113A"]
BAND_CHART = "speed_bands"
#: An edge of the contact network carries data, so it is drawn darker than a gridline: on paper
#: a pale dashed line at this width disappears, and the pairs it stands for are the finding.
EDGE = "#9AA8A0"

plt.rcParams.update(
    {
        "font.family": "DejaVu Sans",
        "font.size": 7.5,
        "axes.edgecolor": GRID,
        "axes.labelcolor": TEXT,
        "xtick.color": TEXT,
        "ytick.color": TEXT,
        "text.color": TEXT,
        "axes.grid": True,
        "grid.color": GRID,
        "grid.linewidth": 0.5,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "svg.fonttype": "none",
    }
)


def _x_values(xs: list[Any]) -> tuple[list[Any], str]:
    """Numbers above 10^11 are epoch milliseconds, above 10^8 epoch seconds (a time axis);
    anything else is a category."""
    if xs and all(isinstance(x, int | float) for x in xs):
        first = float(xs[0])
        if first > 1e11:
            return [datetime.fromtimestamp(float(x) / 1000, tz=UTC) for x in xs], "time"
        if first > 1e8:
            return [datetime.fromtimestamp(float(x), tz=UTC) for x in xs], "time"
    return [str(x) for x in xs], "category"


def series_name(series: dict[str, Any], labels: dict[str, str]) -> str:
    if series.get("name"):
        return labels.get(series["name"], str(series["name"]))
    parts = [labels.get(series.get("subject", ""), series.get("subject"))]
    if series.get("herd"):
        parts.append(f"herd {series['herd']}")
    if series.get("part"):
        parts.append(labels.get(series["part"], series["part"]))
    if series.get("period") == "comparison":
        parts.append("before")
    if series.get("fit"):
        parts.append("fitted")
    name = " · ".join(str(p) for p in parts if p)
    return name[:40] + "…" if len(name) > 41 else name


def chart_svg(
    chart: dict[str, Any],
    labels: dict[str, str],
    colors: dict[str, str],
    *,
    width_in: float = 3.4,
    height_in: float = 2.2,
) -> str:
    """One chart of the document as an SVG string; the caller sets the heading."""
    kind = chart.get("kind", "line")
    series: list[dict[str, Any]] = chart.get("series", [])
    fig = Figure(figsize=(width_in, height_in), dpi=100)
    if kind == "rose":
        _rose(fig, series, labels, colors)
    elif kind == "network":
        _network(fig, series, labels)
    elif kind == "box":
        _box(fig, series, chart.get("unit"), labels, colors)
    elif kind == "heat":
        _heat(fig, series, chart.get("unit"))
    else:
        marks = chart.get("marks") or []
        _cartesian(
            fig,
            kind,
            series,
            chart.get("unit"),
            labels,
            colors,
            marks,
            limits=chart.get("limits") or [],
            breaks=bool(chart.get("breaks")),
            banded=chart.get("key") == BAND_CHART,
        )
    buffer = io.StringIO()
    fig.savefig(buffer, format="svg", bbox_inches="tight", pad_inches=0.05)
    plt.close(fig)
    return buffer.getvalue()


def _color(series: dict[str, Any], index: int, colors: dict[str, str]) -> str:
    subject = series.get("subject")
    if subject and subject in colors:
        return colors[subject]
    return PALETTE[index % len(PALETTE)]


def _cartesian(
    fig: Figure,
    kind: str,
    series: list[dict[str, Any]],
    unit: str | None,
    labels: dict[str, str],
    colors: dict[str, str],
    marks: list[dict[str, Any]] | None = None,
    *,
    limits: list[dict[str, Any]] | None = None,
    breaks: bool = False,
    banded: bool = False,
) -> None:
    ax = fig.add_subplot(111)
    ax.grid(axis="x", visible=False)
    if not series:
        ax.text(0.5, 0.5, "no data", ha="center", va="center", transform=ax.transAxes)
        ax.set_axis_off()
        return
    xs_raw = [d[0] for d in series[0].get("data", [])]
    xs, axis = _x_values(xs_raw)
    legend = len(series) > 1
    if kind == "line":
        for i, s in enumerate(series):
            data = s.get("data", [])
            x, _ = _x_values([d[0] for d in data])
            y = np.array([np.nan if d[1] is None else float(d[1]) for d in data])
            comparison = s.get("period") == "comparison"
            fit = bool(s.get("fit"))
            # a night series beside its day is dashed, as a comparison is
            dashed = comparison or s.get("part") in DASHED_PARTS
            ax.plot(
                x,
                y,
                color=_color(s, i, colors),
                linewidth=1.0 if fit else 1.2,
                linestyle=":" if fit else "--" if dashed else "-",
                alpha=0.55 if comparison else 1.0,
                label=series_name(s, labels),
            )
            if len(series) == 1:
                # where the line breaks the fill stops too: a silence is not a zero
                ax.fill_between(
                    x,
                    0,
                    y if breaks else np.nan_to_num(y),
                    color=_color(s, i, colors),
                    alpha=0.1,
                )
    else:
        n = len(series)
        positions = np.arange(len(xs))
        width = 0.8 / (1 if kind == "stacked" else n)
        bottom = np.zeros(len(xs))
        for i, s in enumerate(series):
            y = np.array(
                [0.0 if d[1] is None else float(d[1]) for d in s.get("data", [])],
                dtype=float,
            )
            if len(y) != len(xs):
                y = np.resize(y, len(xs))
            if kind == "stacked":
                ax.bar(
                    positions,
                    y,
                    width,
                    bottom=bottom,
                    color=_color(s, i, colors),
                    label=series_name(s, labels),
                )
                bottom += y
            else:
                # one vehicle's time per speed band wears the colours of the map's bands
                in_bands = banded and n == 1 and len(y) == len(BAND_COLORS)
                ax.bar(
                    positions - 0.4 + width * (i + 0.5),
                    y,
                    width,
                    color=BAND_COLORS if in_bands else _color(s, i, colors),
                    edgecolor=GRID if in_bands else None,
                    linewidth=0.4 if in_bands else 0,
                    alpha=0.55 if s.get("period") == "comparison" else 1.0,
                    label=series_name(s, labels),
                )
        ax.set_xticks(positions)
        if axis == "time":
            ax.set_xticklabels([x.strftime("%d %b") for x in xs], rotation=0)
        else:
            # a category may be a subject's id: its name then
            ax.set_xticklabels([labels.get(x, x) for x in xs])
        if len(xs) > 12:
            for i, tick in enumerate(ax.get_xticklabels()):
                tick.set_visible(i % max(1, len(xs) // 8) == 0)
        else:
            # a week of dates is wider than a week of bars: they lean further to stay apart
            lean = 40 if axis == "time" and len(xs) > 5 else 20
            for tick in ax.get_xticklabels():
                tick.set_rotation(lean)
                tick.set_horizontalalignment("right")
    if kind == "line" and axis == "time":
        locator = mdates.AutoDateLocator(minticks=3, maxticks=7)  # type: ignore[no-untyped-call]
        ax.xaxis.set_major_locator(locator)
        ax.xaxis.set_major_formatter(mdates.ConciseDateFormatter(locator))  # type: ignore[no-untyped-call]
        for mark in marks or []:
            at = mdates.date2num(datetime.fromtimestamp(float(mark["at"]) / 1000, tz=UTC))  # type: ignore[no-untyped-call]
            ax.axvline(at, color=TEXT, linestyle=":", linewidth=0.8)
            ax.annotate(
                labels.get(str(mark.get("label")), str(mark.get("label", ""))),
                (at, 1.0),
                xycoords=("data", "axes fraction"),
                fontsize=6.5,
                ha="left",
                va="top",
            )
    if kind == "line" and axis == "category" and len(xs) > 12:
        for i, tick in enumerate(ax.get_xticklabels()):
            tick.set_visible(i % 3 == 0)
    for limit in limits or []:
        value = limit.get("value")
        if not isinstance(value, int | float):
            continue
        ax.axhline(float(value), color=LIMIT, linestyle="--", linewidth=0.8)
        ax.annotate(
            limit_name(limit, labels),
            (1.0, float(value)),
            xycoords=("axes fraction", "data"),
            fontsize=6,
            color=LIMIT,
            ha="right",
            va="bottom",
        )
    if unit:
        ax.set_ylabel(unit)
    if not (kind == "line" and far_from_zero(series)):
        ax.set_ylim(bottom=min(0.0, ax.get_ylim()[0]))
    if legend:
        # below the plot, so the lines stay clear
        ax.legend(
            loc="upper center",
            bbox_to_anchor=(0.5, -0.22 if axis == "category" else -0.18),
            fontsize=6.5,
            frameon=False,
            ncol=2,
        )


def limit_name(limit: dict[str, Any], labels: dict[str, str]) -> str:
    """What a limit line says: its speed, the rule or the run it comes from, and that it
    holds inside an area when it does. The interface's `limitName` says the same."""
    value = float(limit.get("value", 0))
    label = str(limit.get("label", ""))
    name = labels.get(label, label)
    name = name[:36] + "…" if len(name) > 37 else name
    where = ", inside its area" if limit.get("zone") else ""
    return f"{value:g} km/h · {name}{where}" if name else f"{value:g} km/h"


def far_from_zero(series: list[dict[str, Any]]) -> bool:
    """Whether every value of a line sits so far above zero that an axis from zero would flatten
    it: a body temperature, a heart rate that barely moves. The interface's `farFromZero` in
    `lib/analyses.ts` is the same rule, so a chart reads the same on paper and on the page."""
    values = [
        float(d[1]) for s in series for d in s.get("data", []) if isinstance(d[1], int | float)
    ]
    if not values:
        return False
    low, high = min(values), max(values)
    return low > 0 and (high - low) < 0.25 * high


def _box(
    fig: Figure,
    series: list[dict[str, Any]],
    unit: str | None,
    labels: dict[str, str],
    colors: dict[str, str],
) -> None:
    """A box per category and subject, side by side: the five numbers each point carries (low,
    q1, median, q3, high), without the far readings, which the document does not list."""
    ax = fig.add_subplot(111)
    ax.grid(axis="x", visible=False)
    categories = [str(d[0]) for d in (series[0].get("data", []) if series else [])]
    if not categories:
        ax.text(0.5, 0.5, "no data", ha="center", va="center", transform=ax.transAxes)
        ax.set_axis_off()
        return
    width = 0.8 / len(series)
    for i, s in enumerate(series):
        stats = []
        positions = []
        for index, point in enumerate(s.get("data", [])):
            if not point[1]:
                continue
            low, q1, median, q3, high = (float(v) for v in point[1])
            stats.append(
                {"whislo": low, "q1": q1, "med": median, "q3": q3, "whishi": high, "fliers": []}
            )
            positions.append(index - 0.4 + width * (i + 0.5))
        if not stats:
            continue
        color = _color(s, i, colors)
        drawn = ax.bxp(
            stats,
            positions=positions,
            widths=width * 0.8,
            patch_artist=True,
            showfliers=False,
            medianprops={"color": TEXT, "linewidth": 1.0},
            whiskerprops={"color": color},
            capprops={"color": color},
        )
        for patch in drawn["boxes"]:
            patch.set_facecolor(color)
            patch.set_alpha(0.7)
            patch.set_edgecolor(color)
        drawn["boxes"][0].set_label(series_name(s, labels))
    ax.set_xticks(range(len(categories)))
    ax.set_xticklabels([labels.get(c, c) for c in categories])
    if unit:
        ax.set_ylabel(unit)
    if len(series) > 1:
        ax.legend(
            loc="upper center", bbox_to_anchor=(0.5, -0.14), fontsize=6.5, frameon=False, ncol=2
        )


#: The heat grid's ramp, from the paper to the darkest brand green: more is darker.
HEAT_RAMP = ["#EEF3EF", "#90AE9B", "#52735E", "#2B3F33"]


def _heat(fig: Figure, series: list[dict[str, Any]], unit: str | None) -> None:
    """A grid of categories against categories with a value per cell (decision D437): the
    first series, since a grid holds one subject. A cell without a value stays blank."""
    ax = fig.add_subplot(111)
    ax.grid(visible=False)
    grid = series[0] if series else {}
    rows = grid.get("rows") or []
    if not rows:
        ax.text(0.5, 0.5, "no data", ha="center", va="center", transform=ax.transAxes)
        ax.set_axis_off()
        return
    values = np.array([[np.nan if v is None else float(v) for v in row] for row in rows])
    ramp = LinearSegmentedColormap.from_list("protect_heat", HEAT_RAMP)
    image = ax.imshow(values, aspect="auto", cmap=ramp, interpolation="nearest", vmin=0)
    xs, ys = grid.get("x") or [], grid.get("y") or []
    x_step = max(1, len(xs) // 8)
    ax.set_xticks(range(0, len(xs), x_step))
    ax.set_xticklabels([str(x) for x in xs[::x_step]])
    y_step = max(1, len(ys) // 6)
    ax.set_yticks(range(0, len(ys), y_step))
    ax.set_yticklabels([str(y) for y in ys[::y_step]])
    bar = fig.colorbar(image, ax=ax, fraction=0.04, pad=0.02)
    bar.outline.set_visible(False)
    if unit:
        bar.set_label(unit)


def _rose(
    fig: Figure,
    series: list[dict[str, Any]],
    labels: dict[str, str],
    colors: dict[str, str],
) -> None:
    ax: Any = fig.add_subplot(111, projection="polar")
    ax.set_theta_zero_location("N")
    ax.set_theta_direction(-1)
    ax.grid(color=GRID, linewidth=0.5)
    ax.set_yticklabels([])
    if not series:
        return
    categories = [str(d[0]) for d in series[0].get("data", [])]
    n = len(categories)
    if n == 0:
        return
    theta = np.linspace(0, 2 * np.pi, n, endpoint=False)
    width = 2 * np.pi / n
    for i, s in enumerate(series):
        values = np.array([0.0 if d[1] is None else float(d[1]) for d in s.get("data", [])])
        if len(values) != n:
            values = np.resize(values, n)
        ax.bar(
            theta,
            values,
            width=width * 0.9,
            bottom=0,
            color=_color(s, i, colors),
            alpha=0.5 if s.get("period") == "comparison" else 0.85,
            label=series_name(s, labels),
        )
    ax.set_xticks(theta)
    ax.set_xticklabels(categories, fontsize=6)
    if len(series) > 1:
        ax.legend(loc="upper right", bbox_to_anchor=(1.3, 1.1), fontsize=6.5, frameon=False)


def _network(fig: Figure, series: list[dict[str, Any]], labels: dict[str, str]) -> None:
    """The contact network on the printed page (design section 4.3).

    Laid out on a circle rather than by a force simulation. A force layout is prettier on screen
    and it settles somewhere different every time it runs, which is exactly wrong for a document
    somebody prints, files and compares against the one from last month. A circle in the subjects'
    own order puts the same animal in the same place every run, and what a reader is looking for
    here is which lines are thick and who has none, not the shape of the cloud.
    """
    ax: Any = fig.add_subplot(111)
    ax.set_axis_off()
    if not series:
        return
    nodes: list[dict[str, Any]] = series[0].get("nodes", [])
    edges: list[dict[str, Any]] = series[0].get("edges", [])
    n = len(nodes)
    if n == 0:
        return
    angles = np.linspace(np.pi / 2, np.pi / 2 - 2 * np.pi, n, endpoint=False)
    at = {
        str(node["id"]): (float(np.cos(a)), float(np.sin(a)))
        for node, a in zip(nodes, angles, strict=True)
    }
    heaviest = max((int(e.get("contacts", 0)) for e in edges), default=1) or 1
    for edge in edges:
        start, end = at.get(str(edge.get("source"))), at.get(str(edge.get("target")))
        if start is None or end is None:
            continue
        weight = int(edge.get("contacts", 0)) / heaviest
        ax.plot(
            [start[0], end[0]],
            [start[1], end[1]],
            color=EDGE,
            alpha=0.5 + 0.5 * weight,
            linewidth=0.5 + 2.0 * weight,
            # one kind of evidence is a weaker claim than two, and the line says so
            linestyle="-" if "+" in str(edge.get("evidence", "")) else (0, (3, 2)),
            solid_capstyle="round",
            zorder=1,
        )
    busiest = max((int(node.get("contacts", 0)) for node in nodes), default=1) or 1
    for node, angle in zip(nodes, angles, strict=True):
        x, y = at[str(node["id"])]
        contacts = int(node.get("contacts", 0))
        ax.scatter(
            [x],
            [y],
            s=20 + 140 * float(np.sqrt(contacts / busiest)),
            color=PALETTE[0] if contacts else EDGE,
            edgecolors="white",
            linewidths=0.6,
            zorder=2,
        )
        # the label leans outwards, so the names never cross the lines they belong to
        outward = 1.18
        ax.text(
            x * outward,
            y * outward,
            labels.get(str(node["id"]), str(node.get("name", ""))),
            fontsize=5.5,
            ha="left" if np.cos(angle) >= 0 else "right",
            va="center",
        )
    ax.set_xlim(-1.75, 1.75)
    ax.set_ylim(-1.35, 1.35)
    ax.set_aspect("equal")
