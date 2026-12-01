import { useTranslation } from "react-i18next";

/** What the movement method cannot say (plan, section 8.10), folded under the results and
 * unfolded on paper. */
export function MovementLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "Distance from fixes underestimates the path between them; a coarser sampling means a shorter apparent distance. The sampling interval stands next to the distance for that reason.",
          )}
        </li>
        <li>
          {t("Speed is the mean over a step, not an instantaneous speed.")}
        </li>
        <li>
          {t(
            "The KDE is an estimate of space use that depends on the bandwidth and the grid; its isopleths are unions of cells, not smooth contours.",
          )}
        </li>
        <li>{t("The MCP includes ground never visited between far fixes.")}</li>
        <li>
          {t(
            "The corrected KDE is our own approximation, not the AKDE of the reference implementation: a variogram of the fixes gives the time their position takes to decorrelate, the effective number of independent fixes follows, and the bandwidth widens with it. It needs the period to show the whole range; when the fixes are still spreading it reports that instead of an area.",
          )}
        </li>
        <li>
          {t(
            "The movement strategy is the best of four curves fitted to the net squared displacement; a margin under two AICc units reads unclear, and a period under sixty days gets no class. The migratory curve keeps one pace for the way out and the way back.",
          )}
        </li>
        <li>
          {t(
            "Residence time on a regular grid depends on the cell size and is biased by irregular sampling.",
          )}
        </li>
        <li>
          {t(
            "Day and night follow the sun's elevation, not the animal's own rhythm or the cloud cover.",
          )}
        </li>
        <li>
          {t("The results describe the collared animals, not the population.")}
        </li>
      </ul>
    </details>
  );
}

/** What the vehicle figures cannot say (phase 39), folded under the results. */
export function VehicleLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "A trip is what the fixes show of it: the distance is the sum of the steps between fixes and misses the bends between them; the sampling interval stands beside it.",
          )}
        </li>
        <li>
          {t(
            "A reported speed is the receiver's reading at the moment of the fix, in whole metres per second (a resolution of 3.6 km/h); a speed without one is the mean over a step and says nothing about a moment. Speeding is judged on reported speeds alone.",
          )}
        </li>
        <li>
          {t(
            "Fixes within the stop radius of where a stop began are one place, so a parked vehicle's GNSS drift is neither distance nor a trip; a real move shorter than the radius is lost.",
          )}
        </li>
        <li>
          {t(
            "A trip ends after the stop time; a shorter halt is a pause inside it. A trip cut by a silence in the record may be two.",
          )}
        </li>
        <li>
          {t(
            "Where a trip started and ended is the nearest site within the site radius, else the coordinates; a site the project has not drawn cannot be named.",
          )}
        </li>
        <li>
          {t("The figures describe the tracked vehicles, not the fleet.")}
        </li>
      </ul>
    </details>
  );
}

/** What the grazing figures cannot say (plan, section 9.6), folded under the results. */
export function GrazingLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "Time in an area is a proxy for potential grazing pressure, not measured feeding; the tables say use, not grazing.",
          )}
        </li>
        <li>
          {t(
            "Only collared animals count; the herd is not extrapolated unless a weighting is chosen, and then the document names it.",
          )}
        </li>
        <li>
          {t(
            "Fix sampling and gaps bias the hours; the missing fix share and the gaps are in the warnings next to the totals.",
          )}
        </li>
        <li>
          {t(
            "Overlapping areas double-count by design; the overlap is listed.",
          )}
        </li>
        <li>
          {t(
            "Areas are fixed polygons without validity in time; an area that changed during the period must be two features.",
          )}
        </li>
      </ul>
    </details>
  );
}

/** What the device performance figures cannot say (plan, section 10). */
export function DevicePerformanceLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "A missed report is inferred from the device's settings and its messages; a device whose interval changed in the period, or whose settings Protect never read, shows a share to weigh, with the interval it assumed beside it.",
          )}
        </li>
        <li>
          {t(
            "Lost uplinks come from the frame counter; a data source that does not deliver it shows no figure, not zero.",
          )}
        </li>
        <li>
          {t(
            "The battery trend is a straight line through the daily medians, reported only when it stands clear of the noise over at least five days; a lithium cell sits on a plateau for most of its life, so a steady week predicts little and the days to critical are an indication, not a forecast.",
          )}
        </li>
        <li>
          {t(
            "Missed fixes are split by the frame counter: the uplinks the network lost, scaled over the fixes that came, estimate the fixes that left the device; the rest is the device's own shortfall. Without a frame counter the device carries the whole share.",
          )}
        </li>
        <li>
          {t(
            "Signal figures are the best gateway's per uplink; a moving device changes gateways, so they describe the network as the device met it.",
          )}
        </li>
        <li>
          {t(
            "Levels come from the driver's thresholds and named defaults; they are not a verdict on the device, and a rank says only where a device stands among the chosen ones.",
          )}
        </li>
        <li>
          {t(
            "Fix success counts the attempts the device reported; a device that never reports a failed attempt shows every attempt as a fix.",
          )}
        </li>
        <li>
          {t(
            "Messages and the network figures count by the time a message reached Protect; a raw log uploaded later counts on the day of the upload, and its records on their own days.",
          )}
        </li>
      </ul>
    </details>
  );
}

/** What a contact study can and cannot say. The module writes its own limitations into the
 * result (design 4.4); these are the ones that hold whatever the run found, and the first is
 * the one somebody will otherwise assume the opposite of. */
export function CardiacLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "There is no normal range here. What a healthy heart rate is depends on the species, the age, the season and what the animal was doing a minute ago, and none of those are in this data.",
          )}
        </li>
        <li>
          {t(
            "The tag is heard on the collar's schedule, not the heart's. Every figure is a sample of a fast signal by a slow observer, and nothing is interpolated between readings.",
          )}
        </li>
        <li>
          {t(
            "A sighting without a cardiac reading is normal: the tag was heard and the heart was not. Read the share with a reading before reading the heart rate.",
          )}
        </li>
        <li>
          {t(
            "The tag's activity, impedance and mode sum are stored as the numbers the tag sent. Their meaning is not published by the manufacturer, so nothing here interprets them.",
          )}
        </li>
      </ul>
    </details>
  );
}

/** What a motion run can and cannot say: the page's short list; the report prints the long
 * one (`MOTION_LIMITATIONS`). */
export function MotionLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "A sample is one snapshot of the accelerometer, sent with a status message, about one an hour. Activity is the change between two samples in a row: it says the device changed how it hangs, not how hard the animal worked.",
          )}
        </li>
        <li>
          {t(
            "A steady walk that leaves the device in the same posture at both samples reads as still. Active hours per day is an estimate from about 24 samples.",
          )}
        </li>
        <li>
          {t(
            "A silence counts neither as active nor as still. Read what the device sent before reading the figures.",
          )}
        </li>
        <li>
          {t(
            "Pitch and roll are the device's own, by how it was mounted. They show a device that turned or fell, not the posture of the animal.",
          )}
        </li>
        <li>
          {t(
            "There is no normal range here and no behaviour is named. One sample an hour cannot carry that.",
          )}
        </li>
      </ul>
    </details>
  );
}

export function ContactTracingLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "A contact is evidence that two subjects were near each other. It is not evidence that anything passed between them; nothing here infers transmission.",
          )}
        </li>
        <li>
          {t(
            "A signal is banded — near, middling, far — and never converted to metres: that needs a calibration per device and per what stands between them, which nobody has.",
          )}
        </li>
        <li>
          {t(
            "A proximity is an inference from two sets of fixes that do not line up. What it means depends on how often each subject reports, which is what the warnings above are about.",
          )}
        </li>
        <li>
          {t(
            "Only subjects chosen for the run are counted. An animal that met something outside the selection shows nothing here.",
          )}
        </li>
      </ul>
    </details>
  );
}

/** What a resource selection function cannot say (phase 41, decision D317): the three
 * cautions hrHSA's authors state, and the ones of this module's reading. */
export function HabitatLimitations() {
  const { t } = useTranslation();
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("What these figures can and cannot say")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          {t(
            "Use is not habitat quality: animals are where they are for many reasons, and a place used much may be a poor one that is all there is.",
          )}
        </li>
        <li>
          {t(
            "A coefficient says how the animals redistributed relative to what was available to them, and the available area decides every contrast: a different area gives different coefficients.",
          )}
        </li>
        <li>
          {t(
            "The selection surface is relative: a higher value means a stronger selection under the fitted relationship, never a probability of finding an animal there.",
          )}
        </li>
        <li>
          {t(
            "The coefficients are on the standardised scale: one unit is one spread of the layer over the available points, which the summary gives per layer.",
          )}
        </li>
        <li>
          {t(
            "The Boyce index of an animal says how well a model fitted on the other animals ranks its fixes; under 0.5 the animal chooses differently from the rest, or the layers do not carry what it chose.",
          )}
        </li>
        <li>
          {t(
            "A layer fetched for the period is its mean over the period; a selection that changes within the period is averaged out.",
          )}
        </li>
        <li>
          {t(
            "The engine is hrHSA (Paul Kasko and Ralph Kühn, BSD 3-Clause); Protect assembles its inputs and reads its answer.",
          )}
        </li>
      </ul>
    </details>
  );
}
