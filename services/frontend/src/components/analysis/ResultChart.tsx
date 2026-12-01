import { useTranslation } from "react-i18next";
import {
  BarChart,
  BoxplotChart,
  GraphChart,
  HeatmapChart,
  LineChart,
} from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  PolarComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";

import { useTheme } from "@/hooks/useTheme";
import {
  barDays,
  dayLabel,
  farFromZero,
  limitName,
  type ResultChart as ResultChartData,
  type ResultChartSeries,
} from "@/lib/analyses";
import { PALETTE, chartMotion, chartTheme } from "@/lib/chartStyle";
import { useReducedMotion } from "@/lib/motion";

echarts.use([
  LineChart,
  BarChart,
  BoxplotChart,
  GraphChart,
  HeatmapChart,
  VisualMapComponent,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  LegendComponent,
  PolarComponent,
  CanvasRenderer,
]);

/** The colour of a limit line: the destructive red of the tokens, on both themes. */
const LIMIT_COLOR = "#A13D2D";
/** The parts drawn dashed beside their solid partner: the night beside the day, the fastest
 * beside the typical, the roll beside the pitch. The report's `DASHED_PARTS` is the same set. */
const DASHED_PARTS = new Set(["night", "top", "roll"]);

/** The heat grid's ramp, more is stronger: towards the dark green on the light theme and
 * towards the light on the dark one. The report's `HEAT_RAMP` is the light one. */
const HEAT_RAMP = ["#EEF3EF", "#90AE9B", "#52735E", "#2B3F33"];
const HEAT_RAMP_DARK = ["#1F2A25", "#3E5A48", "#6F9480", "#CFE3D6"];

/** A chart of a result document: a line or bar over time, a stacked bar, a rose of directions,
 * a box plot per category, a heat grid, or the contact network; the data comes from the document, the look
 * from the brand palette. */
export function ResultChart({
  chart,
  labels,
  colorOf,
  pointColors,
  className,
}: {
  chart: ResultChartData;
  labels?: Record<string, string>;
  /** The colour of a series, or null for the palette's; a subject keeps its map colour. */
  colorOf?: (series: ResultChartSeries) => string | null;
  /** A colour per category for a chart of one series, where the categories carry the
   * meaning: the speed bands in the colours of the map. */
  pointColors?: readonly string[];
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const { resolved } = useTheme();
  const dark = resolved === "dark";
  const reduced = useReducedMotion();
  const container = useRef<HTMLDivElement | null>(null);
  const instance = useRef<echarts.ECharts | null>(null);
  useEffect(() => {
    if (!container.current) return;
    const chartInstance = echarts.init(container.current, undefined, {
      renderer: "canvas",
    });
    instance.current = chartInstance;
    const observer = new ResizeObserver(() => chartInstance.resize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      chartInstance.dispose();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    const th = chartTheme(dark);
    const shorten = (name: string) =>
      name.length > 28 ? `${name.slice(0, 27)}…` : name;
    const names = chart.series.map((s, i) =>
      shorten(
        s.name
          ? (labels?.[s.name] ?? s.name)
          : ([
              labels?.[s.subject ?? ""] ?? s.subject,
              s.part ? (labels?.[s.part] ?? s.part) : null,
              s.period === "comparison" ? t("before") : null,
              s.fit ? t("fitted") : null,
            ]
              .filter(Boolean)
              .join(" · ") ?? `${i}`),
      ),
    );
    // one legend row above the plot that scrolls when the names do not fit
    const legend = chart.series.length > 1;
    const rose = chart.kind === "rose";
    const colors = chart.series.map(
      (s, i) => colorOf?.(s) ?? PALETTE[i % PALETTE.length],
    );
    if (chart.kind === "network") {
      instance.current?.setOption(
        networkOption(chart, th, dark, reduced, t),
        true,
      );
      return;
    }
    if (chart.kind === "heat") {
      instance.current?.setOption(
        heatOption(chart, th, dark, reduced, language),
        true,
      );
      return;
    }
    if (chart.kind === "box") {
      instance.current?.setOption(
        boxOption(chart, th, names, colors, labels, reduced),
        true,
      );
      return;
    }
    // a moment the chart is read around, on the first series (the event of a cardiac run)
    const markLine = chart.marks?.length
      ? {
          symbol: "none",
          silent: true,
          lineStyle: { type: "dotted" as const, color: th.text, width: 1 },
          label: { color: th.text, fontSize: 10, position: "insideEndTop" },
          data: chart.marks.map((m) => ({
            xAxis: m.at,
            label: { formatter: labels?.[m.label] ?? m.label },
          })),
        }
      : undefined;
    // the values the chart is read against (the speed limits of a vehicle run): a series
    // of its own without data per limit, so a limit is drawn whatever the vehicles' own
    // series hold, and the legend names the vehicles alone
    const limits = chart.limits ?? [];
    const limitSeries = limits.map((limit) => ({
      type: "line" as const,
      data: [],
      silent: true,
      tooltip: { show: false },
      markLine: {
        symbol: "none",
        silent: true,
        lineStyle: { type: "dashed" as const, color: LIMIT_COLOR, width: 1.2 },
        label: {
          color: LIMIT_COLOR,
          fontSize: 10,
          position: "insideEndTop",
          formatter: limitName(limit, labels ?? {}, chart.unit, t),
        },
        data: [{ yAxis: limit.value }],
      },
    }));
    // the axis makes room for a limit nothing reached, or its line would fall off the chart
    const highest = limits.length
      ? Math.max(...limits.map((limit) => limit.value))
      : null;
    const banded = pointColors && chart.series.length === 1;
    // bars of days stand a bar to a day with its date under it
    const days = barDays(chart);
    const option: echarts.EChartsCoreOption = {
      ...chartMotion(reduced),
      color: colors,
      tooltip: {
        trigger: rose ? "item" : "axis",
        backgroundColor: th.tooltipBg,
        textStyle: { color: th.tooltipText, fontSize: 11 },
      },
      legend: legend
        ? {
            type: "scroll",
            top: 0,
            left: 44,
            right: 12,
            // the subjects alone: a limit is named on its line
            data: names,
            textStyle: { color: th.text, fontSize: 11 },
            pageTextStyle: { color: th.text },
          }
        : undefined,
      grid: rose
        ? undefined
        : { left: 44, right: 12, top: legend ? 44 : 24, bottom: 24 },
      ...(rose
        ? {
            polar: { center: ["50%", legend ? "58%" : "52%"], radius: "60%" },
            angleAxis: {
              type: "category",
              data: chart.series[0]?.data?.map((d) => String(d[0])) ?? [],
              axisLabel: { color: th.text, fontSize: 10 },
            },
            radiusAxis: {
              axisLabel: { show: false },
              splitLine: { lineStyle: { color: th.grid } },
            },
          }
        : {
            xAxis: {
              type: days
                ? "category"
                : typeof chart.series[0]?.data?.[0]?.[0] === "number"
                  ? "time"
                  : "category",
              data: days?.map((day) => dayLabel(day, language)),
              axisLabel: {
                color: th.text,
                fontSize: 10,
                hideOverlap: true,
                // a few long category names (areas) all show, shortened
                ...(typeof chart.series[0]?.data?.[0]?.[0] === "string" &&
                (chart.series[0]?.data?.length ?? 0) <= 8
                  ? { interval: 0, width: 90, overflow: "truncate" as const }
                  : {}),
              },
              axisLine: { lineStyle: { color: th.grid } },
              splitLine: { show: false },
            },
            yAxis: {
              type: "value",
              // a line far above zero reads its own range, as on paper
              scale: farFromZero(chart),
              max:
                highest === null
                  ? undefined
                  : (extent: { max: number }) =>
                      extent.max >= highest * 1.05
                        ? undefined
                        : Math.ceil((highest * 1.1) / 10) * 10,
              name: chart.unit ?? undefined,
              nameTextStyle: { color: th.text, fontSize: 10 },
              axisLabel: { color: th.text, fontSize: 10 },
              splitLine: { lineStyle: { color: th.grid } },
            },
          }),
      series: [
        ...chart.series.map((s, i) => ({
          name: names[i],
          type: chart.kind === "line" ? "line" : "bar",
          coordinateSystem: rose ? "polar" : "cartesian2d",
          stack: chart.kind === "stacked" ? "all" : undefined,
          // a bar is never wider than a day of a fortnight, however few the days
          barMaxWidth: days ? 56 : undefined,
          data:
            rose || days
              ? (s.data ?? []).map((d) => d[1])
              : banded
                ? (s.data ?? []).map((d, at) => ({
                    value: d,
                    itemStyle: { color: pointColors[at % pointColors.length] },
                  }))
                : (s.data ?? []),
          showSymbol: false,
          connectNulls: !chart.breaks,
          markLine: i === 0 ? markLine : undefined,
          lineStyle: {
            width: s.fit ? 1.2 : 1.5,
            type: s.fit
              ? "dotted"
              : s.period === "comparison" || DASHED_PARTS.has(s.part ?? "")
                ? "dashed"
                : "solid",
          },
          itemStyle: s.period === "comparison" ? { opacity: 0.55 } : undefined,
          areaStyle:
            chart.kind === "line" && chart.series.length === 1 && !s.fit
              ? { opacity: 0.1 }
              : undefined,
        })),
        ...limitSeries,
      ],
    };
    instance.current?.setOption(option, true);
  }, [chart, labels, colorOf, pointColors, dark, reduced, t, language]);
  return (
    <div
      ref={container}
      className={
        className ?? (chart.kind === "network" ? "h-80 w-full" : "h-56 w-full")
      }
      role="img"
      aria-label={labels?.[chart.key] ?? chart.key}
    />
  );
}

/** A grid of categories against categories with a value per cell (decision D437), the first
 * series: a grid holds one subject. The motion study's actogram, hours across and dates down;
 * a cell without a value stays empty, since no sample is not no motion. */
function heatOption(
  chart: ResultChartData,
  th: ReturnType<typeof chartTheme>,
  dark: boolean,
  reduced: boolean,
  language: string,
): echarts.EChartsCoreOption {
  const grid = chart.series[0];
  const xs = grid?.x ?? [];
  const ys = grid?.y ?? [];
  const data: [number, number, number][] = [];
  let highest = 0;
  (grid?.rows ?? []).forEach((row, y) =>
    row.forEach((value, x) => {
      if (value === null) return;
      data.push([x, y, value]);
      highest = Math.max(highest, value);
    }),
  );
  // a date reads as a date in the reader's language; anything else as it is
  const dates = ys.map((y) => {
    const at = Date.parse(y);
    return Number.isNaN(at) ? y : dayLabel(at, language);
  });
  const unit = chart.unit ? ` ${chart.unit}` : "";
  return {
    ...chartMotion(reduced),
    tooltip: {
      position: "top",
      backgroundColor: th.tooltipBg,
      textStyle: { color: th.tooltipText, fontSize: 11 },
      formatter: (point: { value: [number, number, number] }) =>
        `${dates[point.value[1]]}, ${xs[point.value[0]]}:00<br/>${point.value[2]}${unit}`,
    },
    grid: { left: 64, right: 12, top: 8, bottom: 64 },
    xAxis: {
      type: "category",
      data: xs,
      axisLabel: { color: th.text, fontSize: 10 },
      axisLine: { lineStyle: { color: th.grid } },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    yAxis: {
      type: "category",
      data: dates,
      inverse: true,
      axisLabel: { color: th.text, fontSize: 10, hideOverlap: true },
      axisLine: { lineStyle: { color: th.grid } },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    visualMap: {
      min: 0,
      max: highest || 1,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      itemWidth: 10,
      itemHeight: 140,
      precision: 1,
      text: [`${Math.round(highest * 10) / 10}${unit}`, "0"],
      textStyle: { color: th.text, fontSize: 10 },
      inRange: { color: dark ? HEAT_RAMP_DARK : HEAT_RAMP },
    },
    series: [
      {
        type: "heatmap",
        data,
        progressive: 0,
        emphasis: { itemStyle: { borderColor: th.text, borderWidth: 1 } },
      },
    ],
  };
}

/** A box per category and subject, side by side (the cardiac study's day, night and resting,
 * decision D290): each point carries the five numbers low, q1, median, q3 and high, and the
 * far readings are not drawn because the document does not list them. */
function boxOption(
  chart: ResultChartData,
  th: ReturnType<typeof chartTheme>,
  names: string[],
  colors: string[],
  labels: Record<string, string> | undefined,
  reduced: boolean,
): echarts.EChartsCoreOption {
  const categories = (chart.series[0]?.data ?? []).map((d) => String(d[0]));
  return {
    ...chartMotion(reduced),
    tooltip: {
      trigger: "item",
      backgroundColor: th.tooltipBg,
      textStyle: { color: th.tooltipText, fontSize: 11 },
    },
    legend:
      chart.series.length > 1
        ? {
            type: "scroll",
            top: 0,
            left: 44,
            right: 12,
            textStyle: { color: th.text, fontSize: 11 },
            pageTextStyle: { color: th.text },
          }
        : undefined,
    grid: {
      left: 44,
      right: 12,
      top: chart.series.length > 1 ? 44 : 24,
      bottom: 24,
    },
    xAxis: {
      type: "category",
      data: categories.map((c) => labels?.[c] ?? c),
      axisLabel: { color: th.text, fontSize: 10 },
      axisLine: { lineStyle: { color: th.grid } },
    },
    yAxis: {
      type: "value",
      scale: true,
      name: chart.unit ?? undefined,
      nameTextStyle: { color: th.text, fontSize: 10 },
      axisLabel: { color: th.text, fontSize: 10 },
      splitLine: { lineStyle: { color: th.grid } },
    },
    series: chart.series.map((s, i) => ({
      name: names[i],
      type: "boxplot",
      itemStyle: { color: `${colors[i]}66`, borderColor: colors[i] },
      data: (s.data ?? []).map((d) => (Array.isArray(d[1]) ? d[1] : [])),
    })),
  };
}

/** The contact network: subjects as nodes, pairs that met as edges (design section 4.3).
 *
 * The one picture that makes a contact study legible. A node is sized by how many contacts the
 * subject had, so the animals at the centre of the network are the ones that stand out; an edge
 * is thicker the more the pair met, and dashed when only one kind of evidence saw them, because
 * a pair both kinds found is a different claim from one only the fixes support.
 *
 * A subject that met nobody stays on the picture as a small unattached dot. Leaving it out would
 * answer a different question: "who met" rather than "who met whom", and the animals that met
 * nothing at all are often the finding.
 */
function networkOption(
  chart: ResultChartData,
  th: ReturnType<typeof chartTheme>,
  dark: boolean,
  reduced: boolean,
  t: (key: string, options?: Record<string, unknown>) => string,
): echarts.EChartsCoreOption {
  const series = chart.series[0];
  const nodes = series?.nodes ?? [];
  const edges = series?.edges ?? [];
  const busiest = Math.max(1, ...nodes.map((n) => n.contacts));
  const heaviest = Math.max(1, ...edges.map((e) => e.contacts));
  // A force layout reads well while it fits: it groups the animals that met each other, which
  // is the thing worth seeing. It does not fit for long — nothing bounds it to the box, so a
  // study of forty subjects pushes most of them off the canvas and shows nine. Past a dozen the
  // circle wins, as it does in the PDF: every subject is visible and in the same place each
  // time, and with many subjects the edges carry the structure anyway.
  const crowded = nodes.length > 12;
  return {
    ...chartMotion(reduced),
    tooltip: {
      backgroundColor: th.tooltipBg,
      textStyle: { color: th.tooltipText, fontSize: 11 },
      formatter: (params: {
        dataType?: string;
        data?: Record<string, unknown>;
      }) => {
        const data = params.data ?? {};
        if (params.dataType === "edge") {
          return t("{{contacts}} contacts · {{hours}} h · {{evidence}}", {
            contacts: data.contacts,
            hours: data.hours,
            evidence: data.evidence,
          });
        }
        return t("{{name}}: {{contacts}} contacts", {
          name: data.name,
          contacts: data.contacts,
        });
      },
    },
    series: [
      {
        type: "graph",
        layout: crowded ? "circular" : "force",
        circular: { rotateLabel: false },
        roam: true,
        draggable: !crowded,
        force: { repulsion: 220, edgeLength: [40, 120], gravity: 0.08 },
        label: {
          show: true,
          position: "right",
          color: th.text,
          fontSize: 10,
          formatter: (p: { data?: { name?: string } }) => p.data?.name ?? "",
        },
        emphasis: { focus: "adjacency" },
        data: nodes.map((n) => ({
          id: n.id,
          name: n.name,
          contacts: n.contacts,
          symbolSize: 8 + 22 * Math.sqrt(n.contacts / busiest),
          itemStyle: {
            color: n.contacts ? PALETTE[0] : dark ? "#4b5563" : "#cbd5e1",
            borderColor: dark ? "#0b1220" : "#ffffff",
            borderWidth: 1,
          },
        })),
        links: edges.map((e) => ({
          source: e.source,
          target: e.target,
          contacts: e.contacts,
          hours: e.hours,
          evidence: e.evidence,
          lineStyle: {
            width: 1 + 4 * (e.contacts / heaviest),
            // an edge carries data, so it is drawn darker than a gridline and fades with its
            // own weight rather than with the grid; at the gridline colour a thin dashed line
            // is invisible and the pairs it stands for are the finding
            opacity: 0.45 + 0.45 * (e.contacts / heaviest),
            color: dark ? "#6b7f75" : "#9AA8A0",
            // one kind of evidence is a weaker claim than two, and the line says so
            type: e.evidence.includes("+") ? "solid" : "dashed",
          },
        })),
      },
    ],
  };
}
