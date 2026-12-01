# Motion

The Motion page under Analyze answers, for up to twenty-five animals of a project over a period
of at most a year: how active they were, at what hours and on which days, how their device hung,
and how long they were still. It is the eighth analysis module (phase 51, `docs/MOTION_PLAN.md`,
decisions D434 to D440). In the Dutch interface it is called Activiteit, because Beweging is the
Movement page, which reads positions.

The figures come from the accelerometer sample a device sends with every status message, about
one an hour. A sample is one snapshot: gravity plus whatever happened in that instant. So the
page says what such a snapshot can say, and no more.

## What the device sent comes first

A quiet hour and a missing hour look the same in a chart. The page therefore shows coverage
before motion:

- **Samples**: how many arrived, and where the device has reported its `status_send_interval`,
  about how many were expected.
- **Usual interval**: the median time between two samples.
- **Longest silence**: the largest gap. A silence counts neither as active nor as still.

## The figures

- **Activity** (m/s²): how much the sample changed against the sample before it, as the length of
  the difference of the two vectors. It is the same arithmetic as the Movement line on a device
  page. It says the device changed how it hangs.
- **Active**: the share of samples that count as motion. A sample is active on one change of
  2.0 m/s² or more, or on the second of two changes in a row of 1.4 m/s² or more. A device on a
  post drifts past 1.4 now and then, which is why one moderate change alone does not count.
- **Active hours per day**: the active share times 24. An estimate.
- **Pitch and roll** (degrees): where gravity points in the device's own axes. They show a
  device that turned or fell off. They are not the posture of the animal, since that depends on
  how the device was mounted.
- **Still stretches**: runs of samples in a row without motion, of at least six hours unless the
  form says otherwise, the longest ten per animal with their start and end.

Two samples are compared only when they are close enough in time (four hours by default) and
come from the same device.

## What a run compares

- **Day against night**, split at the horizon by the sun at the animal's mean position in the
  period. Without a position the day is 06:00 to 18:00 on the local clock, and a warning says so.
- **Before and after an event**, when the form names a moment inside the period: a collaring, a
  release, a treatment. The charts over the dates mark it.
- **The period before**, when asked: the same figures for the period of the same length before
  the main one, in brackets on the cards and in a table.

## The charts

- **Activity by date and hour**: one animal at a time, a row per date and a column per hour of
  the day. A stronger colour is a larger change, an empty cell had no sample. Nights, days and a
  change of habit show at a glance.
- **By hour of the day**: the mean activity and the active share per hour.
- **Day against night**: the activity as a box per part of the day, and the active share as bars.
- **Over the dates**: the mean activity, the active share and the pitch and roll per date.

## What this module does not do

- **No normal range and no behaviour.** Grazing, resting and walking are not told apart. One
  sample an hour cannot carry that.
- **No effort.** A steady walk that leaves the device in the same posture at both samples reads
  as still. The sample does not measure how hard the animal worked.
- **No rules.** The "Device not moving" rule template is the alarm; this page is for reading back.

## Beside the raw logs decoder

The raw logs decoder (`SmartParksOrg/raw_logs_decoder`) has an "Accelerometer Motion" section on
the same samples of one decoded log. Protect uses other names for some of its figures, on purpose:

| Raw logs decoder | Protect | Why |
| --- | --- | --- |
| Jerk (change against the previous sample, per second) | Activity (the same change, not divided by the time) | At an hour between samples a rate per second is a very small number that hides the change |
| VeDBA and ODBA (the sample against a rolling mean of five) | not shown | These names stand for body acceleration sampled many times a second. Against a mean of five hourly samples the figure is a change of posture, which Activity already says |
| Pitch and roll | Pitch and roll | The same arithmetic |
| Posture spread | The spread of pitch and roll in the run's summary | The same idea |
| High-motion share (above the 75th percentile of the window) | Active (a fixed rule) | A fixed rule lets two animals and two periods be compared |

## What comes with the firmware's Motion Statistics

The OpenCollar firmware is getting a Motion Statistics report (firmware issue 671): the
accelerometer sampled all the time and summed up every 5 to 15 minutes. When that message is
final, the module reads it as a second source. The page stays as it is and the figures get
better: the active share is then measured and not estimated, a cell of the grid holds several
reports, and VeDBA gets its name. Each animal's card will say which source its figures come from.

## The form

- **Subjects**: entities picked by name, by group (with subgroups) or by entity type, at most
  twenty-five per run.
- **Period**: at most 366 days, with an optional comparison with the period before.
- **Event**, optional: a moment inside the period to compare before and after.
- **Method**, folded away: how many hours a still stretch must last to be listed.

An estimate that finds no accelerometer sample for the chosen subjects in the period refuses the
run before it is queued. An entity page offers "Analyse motion" when the entity's device sent
samples in the last thirty days.

## Warnings

| Code | What it means |
| --- | --- |
| `no_samples` | No accelerometer sample at all in the period |
| `few_pairs` | Fewer than twelve pairs of samples to compare |
| `sparse_samples` | The usual interval is above two hours, so the hours of the day are a rough picture |
| `long_silence` | The longest gap is over a day |
| `never_moved` | No active sample in the whole period: the device may not be on the animal |
| `several_devices` | The animal wore more than one device, so the posture shifts where the device changed |
| `day_night_by_the_clock` | No position to read the sun at |

## Where the data comes from

The `acceleration_x`, `acceleration_y` and `acceleration_z` measurements of the animal's devices,
read through the effective value, so a correction made under Curation is the value the analysis
sees. The module derives the change between samples itself and does not read the stored
`activity`. The status interval comes from the device's settings, and the positions only say
where the sun is.

Export gives the tables as CSV and the document as JSON, and "Make PDF report" renders the run to
A4 with an activity grid per animal. `ANALYSIS_MODULES` carries `motion` by default.
