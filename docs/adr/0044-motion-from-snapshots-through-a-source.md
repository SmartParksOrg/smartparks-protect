# 0044. Motion is read from accelerometer snapshots, through a source, under honest names

Date: 2026-12-01

Status: accepted

## Context

Every OpenCollar status message carries one accelerometer sample, about one an hour. Since
decision D204 the decoder stores the change between two samples as `activity` and one health line
reads it. Nothing read the samples over a period. Tim asked for an analysis module on motion and
pointed at two things: the raw logs decoder, which already has an "Accelerometer Motion" section
on the same samples, and a firmware feature in the making (issue 671, Motion Statistics) that
will report the distribution of motion every 5 to 15 minutes from continuous sampling.

Two questions followed.

**What may the figures be called?** The raw logs decoder computes VeDBA and ODBA against a
rolling mean of five samples. Those names stand for dynamic body acceleration: a signal sampled
many times a second with gravity removed over seconds. At one sample an hour the "static part" is
the mean posture of five hours, and the result is a change of posture. A page that prints VeDBA
would be read as effort by anyone who knows the word.

**How does the module meet the firmware's report?** Its message id, header, timestamp and
temperature scale are open. Decoding a candidate layout would be inventing a protocol. But a
module built around the snapshot alone would need a second page when the report lands.

## Decision

**The figures are named for what a snapshot can say** (D435): activity is the change of the
vector between two samples in a row, active is the rule the health line already uses, posture is
pitch and roll of the device, and a still stretch is a run without an active sample. No VeDBA,
no ODBA, no jerk, no behaviour, no normal range (D440). The user page has a table that maps the
raw logs decoder's figures to Protect's.

**The module reads through a motion source** (D439). A source owns its measurement keys and
turns them into one series: a value per interval, whether the interval is active, and what only
that source knows. `snapshots` is the only source now. The firmware's report becomes the second
when its message is final, decoded from a real frame; nothing of it is decoded or seeded before.
The result document names the source per subject.

**Coverage comes first** (D436), as in the cardiac module, and two samples are a pair only
within the gap and on one device.

**The actogram needs a chart kind** (D437): `heat`, categories against categories with a value
per cell, sent as rows so a year of hours stays small.

## Consequences

- A run on today's data is honest and modest. "Active hours per day" is an estimate from about
  24 samples, and the page says so.
- The two tools show different names for related figures. The user page explains the relation.
- The second source is a contained change: a decoder, seeded metrics, a class beside
  `SnapshotSource`, and method version `motion-2.0.0`.
- The module derives the change itself rather than reading the stored `activity`, so a curated
  time or a hidden sample counts the same in every figure. The two can differ where a pair
  spans more than the gap.
