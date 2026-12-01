# Motion from the accelerometer

Design for phase 51, asked for by Tim on 2026-12-01: an analysis module under Analyze that reads
what a device's accelerometer says about the animal that wears it. Today that is little, one
sample per status message, and the module is built so the firmware's coming Motion Statistics
report sharpens it without a new page. Decisions D434 to D440.

## 1. What the devices report today

Every OpenCollar status message (port 4) carries one accelerometer sample: x, y and z as one byte
each over ±100 m/s², so a step is 0.784 m/s². The driver stores them as `acceleration_x`,
`acceleration_y` and `acceleration_z` (m/s²), and the decoder stores the change of the vector
against the sample before it as `activity` (decisions D204 and D364).

A sample is a snapshot: gravity plus whatever the animal did in that instant. Read on the dev
server on 2026-12-01, project Grazelands Rewilding, 17 to 30 November: six animals with 21 to 25
samples a day (one an hour), a mean change between samples of 2 to 5 m/s² and peaks of 6 to 19.
Devices bolted to posts in PWN read 0 to 0.7 in the same weeks. One Grazelands device read exactly
0 for eight days and then 1 to 3 from 25 November: it lay somewhere until it went onto an animal.
So the hourly sample tells a worn device from a still one, a busy hour from a quiet one, and it
shows how the device hangs. It does not measure how hard the animal worked.

Flash logs and offload cards bring the same status records, sometimes more often
(`flash_status_interval`). The module reads samples at whatever interval they come.

## 2. What the raw_logs_decoder does with the same data

`SmartParksOrg/raw_logs_decoder` (read at 06e8eee, v1.47, `index.html` "Accelerometer Motion")
takes the port 4 samples of a decoded log and derives per sample: the magnitude, a static part as
the rolling mean of five samples, the dynamic part against it, VeDBA and ODBA from the dynamic
part, jerk as the change against the previous sample per second, and pitch and roll. It shows
eight tiles (samples, mean and peak VeDBA, mean ODBA, peak jerk, dominant axis, posture spread,
share above the 75th percentile), four line charts and a table, under a time slider.

What Protect takes over: the per-sample table idea, pitch and roll with the same arithmetic, the
change against the previous sample, the summary tiles as a block. What it names differently
(decision D435): VeDBA and ODBA are defined on a signal sampled many times a second, with gravity
removed over a window of seconds. With one sample an hour the "static part" is the mean posture of
five hours, and the figure is a change of posture. Protect calls it that. `docs/analytics/motion.md`
says how each figure relates to the app's.

## 3. What the firmware will report

Firmware issue 671 (Motion Statistics), as modelled in `SmartParksOrg/opencollar-acc-calculator`
(read at 93068e7): the LIS2DW12 samples at 25 Hz without stopping, the firmware reduces every 2 s
to one value, and a report every 5, 10 or 15 minutes carries the distribution of those values.
The candidate layout: `motion_mean`, `motion_sd`, `motion_p25`, `motion_p50`, `motion_p75`,
`motion_max`, `vedba_mean` (all mg), `active_fraction`, `transition_count`,
`valid_window_count`, and optionally a mean, lowest and highest temperature.

Not settled there: the message id, the header, who owns the timestamp, the temperature scale, the
width of the transition count. So nothing of it is decoded or seeded in this phase (decision
D439, and the standing rule to build from published documents and never invent).

What it means for the design: the questions stay the same (how active, at what hours, on which
days, how long still) and the answers get better. So the module reads through one source layer.
A source turns stored measurements into the same intermediate: per subject, a series of
`(time, activity value, active share of the interval, seconds covered)` plus what only that source
knows. `snapshots` is the first source. `statistics` comes when the firmware is final: activity
from `vedba_mean` or `motion_mean`, the active share from `active_fraction`, real coverage from
`valid_window_count`. The result document names the source per subject, and the page's sections
do not change.

## 4. Decisions

| # | Decision |
| --- | --- |
| D434 | Motion is the eighth analysis module: key `motion`, "Motion" in English and "Activiteit" in Dutch (Movement is "Beweging" and reads positions). Subjects are entities, up to 25 per run, by selection, group or type |
| D435 | The figures say what a snapshot can say. Activity: the change of the vector between two samples in a row, m/s², the arithmetic of D204. Active: a change of 2.0 or more, or two in a row of 1.4 or more, the rule of the health line. Posture: pitch and roll in degrees. Posture change: the angle between two samples in a row. Deviation from 1 g: motion in the instant of the sample. No VeDBA, ODBA or jerk until a source measures them |
| D436 | Coverage comes first: samples, the usual interval, the share of what `status_send_interval` promised where it is known, the longest silence. Two samples farther apart than the gap parameter, or from two devices, are no pair |
| D437 | A new chart kind `heat` in the result document: a grid of categories against categories with a value per cell. The actogram uses it: local dates down, hours of the day across, the mean activity in the cell, one subject at a time |
| D438 | A run compares four ways: day against night by the sun at the animal's place (D288), before and after an optional event (D289), an optional comparison period, and the still stretches: runs without an active sample of at least a set number of hours, the longest ten per subject |
| D439 | The module reads through a motion source. `snapshots` (the status samples) is the only one now. The firmware's Motion Statistics becomes the second when its message is final; nothing of it is decoded or seeded before |
| D440 | The module judges nothing. No behaviour names, no normal range, no species thresholds. It warns where the figures are thin: few samples, a long interval, a device that never moved in the period, a change of device inside the period |

## 5. The module

### 5.1 Parameters

`MotionParameters(CommonParameters)`: the subjects, the period, the optional comparison period
and `gap_hours` (default 4: two samples farther apart are no pair, and a silence that long ends a
still stretch). Beside them `event_at` (optional, inside the period) and `still_hours` (default 6,
1 to 72).

### 5.2 The read

Per subject and period one streamed read of `acceleration_x`, `_y`, `_z` with the device id,
through the effective time and value and the visibility rule (D80), bounded by
`MAX_ROWS_PER_DEVICE`. `complete_samples` of `shared/domain/movement.py` keeps the times that
carry all three axes. The module derives the change itself from the samples in time order. It
does not read the stored `activity`, so a curated time or a hidden sample counts the same way
everywhere in the run.

### 5.3 Primitives (`shared/analysis/primitives/motion.py`, pure numpy)

- `changes(vectors, times, devices, gap_s)`: per sample the change against the sample before it,
  or none for the first, across a gap or across a change of device.
- `active(changes)`: the D435 rule, with the constants of `shared/domain/movement.py`.
- `posture(vectors)`: pitch `atan2(x, sqrt(y² + z²))` and roll `atan2(y, z)` in degrees.
- `posture_change(vectors, pair)`: the angle between two vectors in a row, in degrees.
- `g_deviation(vectors)`: the distance of the magnitude from 9.81 m/s².
- `still_stretches(times, active, gap_s, min_s)`: runs without an active sample.
- `actogram(days, hours, values)`: the mean per local date and hour as rows of 24.
- The day parts, the hour profile, the daily medians, the spread, the box and the before and
  after come from `primitives/cardiac.py` as they are.

### 5.4 The result

Summary per subject and period:

- coverage: samples, usual interval, expected share, longest silence, devices;
- activity: mean, median, the 90th percentile, the highest, by day and by night;
- active share: of the pairs, by day and by night, and the active hours per day estimated from it;
- posture: median pitch and roll, their spread, mean posture change;
- still: the longest stretch, the count of stretches;
- with an event: activity and active share before and after;
- with a comparison period: the same block for it, and the change.

Charts: the rhythm (activity by hour of the day, a box per hour, a line per subject when there are
several), the daily course (mean activity per date, with the event marked), the active share per
date, day against night as bars, the posture course (median pitch and roll per date, which shows a
device that turned or fell), and the actogram (`heat`).

Tables: the subjects compared (one row each), the still stretches (subject, from, to, hours), and
the samples of one subject as the page asks for them: not in the document, which would not fit,
but the Data explorer's link with the three metrics set.

Warnings: fewer than 12 pairs; a usual interval above 2 hours ("a rhythm by the hour needs a
sample an hour"); no active sample in the whole period ("the device lay still: it may not be on
the animal"); two devices in the period; day and night from the clock because no position is
known.

### 5.5 The page

`analyze/motion`, built like the cardiac page: the form (subjects, period, the event date and
the comparison period folded under "Compare", the still length under the advanced fold), the
runs list, the result with coverage first, then the tiles, the charts, the tables, the
limitations and the report. An entity page offers "Motion" beside its other analyses when the
entity has accelerometer samples. English and Dutch.

## 6. What it does not do

Behaviour classes (grazing, resting, walking), energy, a comparison between species, VeDBA and
ODBA, rules (the "Device not moving" template of D204 stays the alarm), devices as subjects, the
decoder and metrics of Motion Statistics, raw high-rate recordings, anything in Protect Go.

## 7. When the firmware's Motion Statistics is final

A later phase, opened by the final message definition: the driver decodes the report with a
golden fixture from a real device, the metrics are seeded from the final field list, the
`statistics` source reads them, and a subject with both sources takes the statistics where they
exist and the snapshots elsewhere, named per stretch. The method version goes to `motion-2.0.0`.
The actogram's cell then holds 4 to 12 reports instead of one sample, the active share is
measured instead of estimated, and VeDBA gets its name.

## 8. Exit criteria

On dev, in Grazelands Rewilding, a run over the last 30 days for the six animals with samples:
the coverage block says about 24 samples a day at an interval of an hour; the animal whose device
lay still until 25 November shows the still stretch of those days in the table and a flat start of
its daily course; the actogram of one animal shows its days and nights; day and night differ in
the tiles where they differ in the data; an event on 25 November splits the figures before and
after; the report downloads with the actogram in it. The page reads at 1440 and 412 px, in night
mode and in Dutch. A run for an entity without samples ends with the warning, not with an error.
