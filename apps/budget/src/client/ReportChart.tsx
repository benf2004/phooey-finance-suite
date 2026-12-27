import { useEffect, useRef } from "react";
import {
  Chart,
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Filler,
} from "chart.js";
import { money } from "./format";
import { currencyDigits } from "../currency";

// Finance's CashFlowChart conventions, with household dates and incomplete
// balance histories. Keep gaps in the line when a balance isn't known.
Chart.register(
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Filler,
);
export type Series = {
  name: string;
  points: (number | null)[];
  token:
    "--blue" | "--positive" | "--ink" | "--muted" | "--red" | "--cash-line";
  dash?: number[];
  area?: boolean;
};

export function ReportChart({
  label,
  labels,
  currency,
  series,
  bar,
  percent,
  onSelect,
}: {
  label: string;
  labels: string[];
  currency: string;
  series: Series[];
  bar?: boolean;
  percent?: boolean;
  onSelect?: (index: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const tokens = getComputedStyle(canvas);
    const color = (key: string) =>
      tokens.getPropertyValue(key).trim() ||
      tokens.getPropertyValue("--ink").trim();
    const compact = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      notation: "compact",
      maximumFractionDigits: 1,
    });
    const font = { family: tokens.fontFamily, size: 12 };
    const area = (token: string) => {
      const ctx = canvas.getContext("2d")!;
      const gradient = ctx.createLinearGradient(
        0,
        0,
        0,
        canvas.parentElement!.clientHeight,
      );
      gradient.addColorStop(0, color(token) + "52");
      gradient.addColorStop(1, color(token) + "00");
      return gradient;
    };
    const chart = new Chart(canvas, {
      type: bar ? "bar" : "line",
      data: {
        labels,
        datasets: series.map((s) => ({
          label: s.name,
          data: s.points,
          backgroundColor: s.area ? area(s.token) : color(s.token),
          fill: s.area ? "start" : false,
          cubicInterpolationMode: s.area ? "monotone" : "default",
          borderColor: color(s.token),
          borderDash: s.dash,
          pointBackgroundColor: color("--paper"),
          pointRadius: s.area
            ? s.points.map((v, i) =>
                v !== null && i === labels.length - 1 ? 3.5 : 0,
              )
            : labels.length > 12
              ? 0
              : 3,
          pointHoverRadius: 4,
          borderWidth: bar ? 0 : 2.25,
          maxBarThickness: 34,
          spanGaps: false,
        })),
      },
      options: {
        onClick: (_event, points) => {
          if (points.length) onSelect?.(points[0].index);
        },
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          tooltip: {
            backgroundColor: color("--ink"),
            bodyColor: color("--paper"),
            titleColor: color("--paper"),
            callbacks: {
              label: (c) =>
                c.dataset.label +
                "  " +
                (percent
                  ? Number(c.raw).toFixed(1) + "%"
                  : money(Number(c.raw), currency)),
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              font,
              color: color("--muted"),
              maxRotation: 0,
              maxTicksLimit: 6,
              autoSkip: true,
            },
          },
          y: {
            beginAtZero: !!bar,
            grid: { color: color("--line") },
            border: { display: false },
            ticks: {
              font,
              color: color("--muted"),
              maxTicksLimit: 6,
              callback: (n) =>
                percent
                  ? Number(n).toFixed(1) + "%"
                  : compact.format(Number(n) / 10 ** currencyDigits(currency)),
            },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [bar, labels, series, currency, percent, onSelect]);
  if (!series.some((s) => s.points.some((n) => n !== null)))
    return <p className="rp-note">No values are available for these dates.</p>;
  return (
    <div className="rp-chart">
      <canvas ref={ref} role="img" aria-label={label} />
    </div>
  );
}
