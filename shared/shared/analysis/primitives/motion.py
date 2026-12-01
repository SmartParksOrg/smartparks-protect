"""What a run can say about a device's accelerometer samples (phase 51, decision D435).

Pure numpy over the arrays a module loads. A sample is one snapshot of gravity plus whatever the
animal did in that instant, and today a device sends about one an hour, with its status message.
So nothing here claims to measure how hard an animal worked: the figures are the change of the
vector between two samples in a row, whether that change counts as motion by the rule the health
line uses, how the device hung, and how long nothing changed.

Two samples are a pair only when they follow each other closely enough and come from the same
device (decision D436). A change read across a day of silence, or across a new device that
hangs differently, says nothing about the hours in between.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from shared.domain.movement import MOVEMENT_ALONE_MPS2, MOVEMENT_THRESHOLD_MPS2

#: What the accelerometer reads on a device at rest.
STANDARD_GRAVITY_MPS2 = 9.81
#: Below this many pairs a distribution says more about luck than about the animal.
MIN_PAIRS = 12
#: A usual interval above this cannot carry a rhythm by the hour.
SPARSE_INTERVAL_S = 2 * 3600.0
#: How many still stretches a subject keeps, the longest first.
MAX_STRETCHES = 10


def changes(
    vectors: NDArray[np.float64],
    times_s: NDArray[np.float64],
    devices: NDArray[np.int_],
    gap_s: float,
) -> NDArray[np.float64]:
    """Per sample the length of the change of the vector against the sample before it, in m/s²;
    NaN for the first sample, across a silence longer than `gap_s` and across a change of
    device. The samples are in time order."""
    out = np.full(times_s.shape, np.nan, dtype=np.float64)
    if times_s.size < 2:
        return out
    step = np.diff(times_s)
    pair = (step > 0) & (step <= gap_s) & (devices[1:] == devices[:-1])
    length = np.sqrt(np.sum(np.diff(vectors, axis=0) ** 2, axis=1))
    out[1:] = np.where(pair, length, np.nan)
    return out


def active(change: NDArray[np.float64]) -> NDArray[np.bool_]:
    """Which samples count as motion: one clear change, or the second of two moderate ones in a
    row. The rule of `shared.domain.movement.movement_times`, so the page and the health line
    agree; a single moderate change is what a device on a post shows as its sensor drifts."""
    finite = np.nan_to_num(change, nan=0.0)
    before = np.concatenate(([0.0], finite[:-1]))
    alone = finite >= MOVEMENT_ALONE_MPS2
    sustained = (finite >= MOVEMENT_THRESHOLD_MPS2) & (before >= MOVEMENT_THRESHOLD_MPS2)
    result: NDArray[np.bool_] = alone | sustained
    return result


def posture(vectors: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """Pitch and roll of each sample in degrees, from where gravity points in the device's own
    axes. They say how the device hangs, not how the animal holds its head: that depends on how
    the device was mounted."""
    x, y, z = vectors[:, 0], vectors[:, 1], vectors[:, 2]
    pitch = np.degrees(np.arctan2(x, np.sqrt(y * y + z * z)))
    roll = np.degrees(np.arctan2(y, z))
    return pitch, roll


def posture_change(
    vectors: NDArray[np.float64], change: NDArray[np.float64]
) -> NDArray[np.float64]:
    """The angle in degrees between each sample and the one before it, for the pairs `change`
    names; NaN elsewhere and where a vector has no length."""
    out = np.full(change.shape, np.nan, dtype=np.float64)
    if change.size < 2:
        return out
    a, b = vectors[:-1], vectors[1:]
    norms = np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        cosine = np.clip(np.sum(a * b, axis=1) / norms, -1.0, 1.0)
    angle = np.degrees(np.arccos(cosine))
    out[1:] = np.where(np.isfinite(change[1:]) & (norms > 0), angle, np.nan)
    return out


def g_deviation(vectors: NDArray[np.float64]) -> NDArray[np.float64]:
    """How far the length of each sample sits from gravity alone, in m/s²: what the device
    felt beyond its own weight in the instant of the sample."""
    deviation: NDArray[np.float64] = np.abs(np.linalg.norm(vectors, axis=1) - STANDARD_GRAVITY_MPS2)
    return deviation


@dataclass(frozen=True, slots=True)
class Stretch:
    """A run of samples in a row without motion, from the sample before the first quiet one to
    the last quiet one."""

    start_s: float
    end_s: float
    samples: int

    @property
    def hours(self) -> float:
        return (self.end_s - self.start_s) / 3600


def still_stretches(
    times_s: NDArray[np.float64],
    change: NDArray[np.float64],
    is_active: NDArray[np.bool_],
    min_s: float,
) -> list[Stretch]:
    """The stretches without motion of at least `min_s`, the longest first. A sample without a
    pair (a silence, a new device) ends a stretch, as an active one does: what happened in a
    silence is not known to be stillness."""
    out: list[Stretch] = []
    start: int | None = None
    for i in range(times_s.size):
        quiet = bool(np.isfinite(change[i])) and not bool(is_active[i])
        if quiet and start is None:
            start = i - 1
        if not quiet and start is not None:
            out.append(Stretch(float(times_s[start]), float(times_s[i - 1]), i - 1 - start))
            start = None
    if start is not None:
        out.append(Stretch(float(times_s[start]), float(times_s[-1]), times_s.size - 1 - start))
    kept = [s for s in out if s.end_s - s.start_s >= min_s]
    return sorted(kept, key=lambda s: s.start_s - s.end_s)


def actogram(
    days: NDArray[np.int_], hours: NDArray[np.int_], values: NDArray[np.float64]
) -> tuple[int, list[list[float | None]]] | None:
    """The mean value per local date and hour of the day, as the first date (days since 1970)
    and one row of 24 per date up to the last; None for a cell without a value. None when
    there is nothing to draw."""
    keep = np.isfinite(values)
    if not np.any(keep):
        return None
    days, hours, values = days[keep], hours[keep], values[keep]
    first, last = int(days.min()), int(days.max())
    total = np.zeros((last - first + 1, 24), dtype=np.float64)
    count = np.zeros_like(total)
    np.add.at(total, (days - first, hours), values)
    np.add.at(count, (days - first, hours), 1)
    rows: list[list[float | None]] = [
        [round(float(t / c), 2) if c else None for t, c in zip(total_row, count_row, strict=True)]
        for total_row, count_row in zip(total, count, strict=True)
    ]
    return first, rows


def share(mask: NDArray[np.bool_], of: NDArray[np.bool_]) -> float | None:
    """The share of the samples in `of` that `mask` holds, or None when `of` is empty."""
    total = int(np.count_nonzero(of))
    return None if total == 0 else float(np.count_nonzero(mask & of)) / total
