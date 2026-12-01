import { buildContinuousBuckets } from "./utils.js?v=26";

let chartInstance = null;

const TITLES = {
  daily: "Daily Overtime Trend",
  weekly: "Weekly Overtime Trend",
  monthly: "Monthly Overtime Trend",
  yearly: "Yearly Overtime Trend",
};

export function updateChartHeader(mode) {
  const titleEl = document.getElementById("chartTitle");
  if (titleEl) titleEl.textContent = TITLES[mode] || TITLES.daily;

  ["daily", "weekly", "monthly", "yearly"].forEach((m) => {
    const btn = document.getElementById(`btnView${m.charAt(0).toUpperCase() + m.slice(1)}`);
    if (!btn) return;
    if (m === mode) {
      btn.className = "px-3 py-1 text-xs font-semibold rounded-md bg-accent text-accent-ink transition";
    } else {
      btn.className = "px-3 py-1 text-xs font-semibold rounded-md text-muted hover:text-ink transition";
    }
  });
}

export function renderOvertimeChart(state, onSelectBucket) {
  const canvas = document.getElementById("overtimeChart");
  if (!canvas || typeof Chart === "undefined") return;

  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }

  const rangeControls = document.getElementById("chartRangeControls");
  if (!state.logs || state.logs.length === 0) {
    rangeControls?.classList.add("hidden");
    return;
  }

  const { buckets, rangeLabel, canGoNext } = buildContinuousBuckets(
    state.logs,
    state.granularity,
    state.serverToday,
    state.chartOffset || 0
  );

  if (rangeControls) {
    rangeControls.classList.remove("hidden");
    const labelEl = document.getElementById("chartRangeLabel");
    const nextBtn = document.getElementById("btnChartNext");
    if (labelEl) labelEl.textContent = rangeLabel;
    if (nextBtn) nextBtn.disabled = !canGoNext;
  }

  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const tickColor = isLight ? "#64748b" : "#94a3b8";
  const gridColor = isLight ? "rgba(148, 163, 184, 0.2)" : "rgba(148, 163, 184, 0.12)";

  const labels = buckets.map((b) => b.label);
  const overtimeValues = buckets.map((b) => b.overtime);
  const vacationValues = buckets.map((b) => b.vacationDays);
  const holidayValues = buckets.map((b) => b.holidayDays);
  const hasAnyVacation = vacationValues.some((v) => v > 0);
  const hasAnyHoliday = holidayValues.some((v) => v > 0);
  const hasAnyDaysOff = hasAnyVacation || hasAnyHoliday;
  const isSparse = buckets.length <= 2;

  const overtimeColors = buckets.map((b) => {
    const isSelected =
      state.activeFilter &&
      state.activeFilter.mode === state.granularity &&
      state.activeFilter.key === b.key;

    if (b.overtime >= 0) {
      return isSelected ? "rgba(16, 185, 129, 1)" : "rgba(16, 185, 129, 0.78)";
    }
    return isSelected ? "rgba(244, 63, 94, 1)" : "rgba(244, 63, 94, 0.78)";
  });

  const vacationColors = buckets.map((b) => {
    const isSelected =
      state.activeFilter &&
      state.activeFilter.mode === state.granularity &&
      state.activeFilter.key === b.key;
    return isSelected ? "rgba(56, 189, 248, 1)" : "rgba(56, 189, 248, 0.78)";
  });

  const holidayColors = buckets.map((b) => {
    const isSelected =
      state.activeFilter &&
      state.activeFilter.mode === state.granularity &&
      state.activeFilter.key === b.key;
    return isSelected ? "rgba(192, 132, 252, 1)" : "rgba(192, 132, 252, 0.78)";
  });

  const datasets = [
    {
      label: "Overtime (h)",
      data: overtimeValues,
      backgroundColor: overtimeColors,
      borderRadius: 5,
      maxBarThickness: isSparse ? 48 : 32,
      categoryPercentage: isSparse ? 0.35 : 0.8,
      barPercentage: 0.85,
      yAxisID: "y",
    },
  ];

  if (hasAnyVacation) {
    datasets.push({
      label: "Vacation (days)",
      data: vacationValues,
      backgroundColor: vacationColors,
      borderColor: "#38bdf8",
      borderWidth: 1,
      borderRadius: 5,
      maxBarThickness: isSparse ? 48 : 28,
      categoryPercentage: isSparse ? 0.35 : 0.8,
      barPercentage: 0.85,
      yAxisID: "y1",
    });
  }

  if (hasAnyHoliday) {
    datasets.push({
      label: "Holiday (days)",
      data: holidayValues,
      backgroundColor: holidayColors,
      borderColor: "#c084fc",
      borderWidth: 1,
      borderRadius: 5,
      maxBarThickness: isSparse ? 48 : 28,
      categoryPercentage: isSparse ? 0.35 : 0.8,
      barPercentage: 0.85,
      yAxisID: "y1",
    });
  }


  if (hasAnyVacation) {
    datasets.push({
      label: "Vacation (days)",
      data: vacationValues,
      backgroundColor: vacationColors,
      borderColor: "#38bdf8",
      borderWidth: 1,
      borderRadius: 5,
      maxBarThickness: 28,
      yAxisID: "y1",
    });
  }

  if (hasAnyHoliday) {
    datasets.push({
      label: "Holiday (days)",
      data: holidayValues,
      backgroundColor: holidayColors,
      borderColor: "#c084fc",
      borderWidth: 1,
      borderRadius: 5,
      maxBarThickness: 28,
      yAxisID: "y1",
    });
  }

  chartInstance = new Chart(canvas.getContext("2d"), {
    type: "bar",
    data: {
      labels,
      datasets,
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "index",
        intersect: false,
      },
      onHover: (event, elements) => {
        if (event?.native?.target) {
          event.native.target.style.cursor = elements.length ? "pointer" : "default";
        }
      },
      onClick: (_event, elements) => {
        if (!elements.length || typeof onSelectBucket !== "function") return;
        const bucket = buckets[elements[0].index];
        if (bucket) onSelectBucket(bucket.key, bucket.label);
      },
      plugins: {
        legend: {
          display: false,
        },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              if (ctx.dataset.yAxisID === "y1") {
                const days = Number(ctx.raw) || 0;
                if (days === 0) return null;
                const formatted = Number.isInteger(days) ? `${days}d` : `${days.toFixed(1)}d`;
                const prefix = ctx.dataset.label.startsWith("Holiday") ? "Holiday" : "Vacation";
                return `${prefix}: ${formatted}`;
              }
              const val = Number(ctx.raw) || 0;
              const sign = val > 0 ? "+" : "";
              return `Overtime: ${sign}${val.toFixed(2)} h`;
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: tickColor,
            maxRotation: 45,
            autoSkip: true,
          },
        },
        y: {
          position: "left",
          grid: { color: gridColor },
          ticks: {
            color: tickColor,
            callback: (value) => `${value}h`,
          },
        },
        y1: {
          display: hasAnyDaysOff,
          position: "right",
          beginAtZero: true,
          suggestedMax: state.granularity === "daily" ? 1 : undefined,
          grid: { drawOnChartArea: false },
          ticks: {
            color: "#38bdf8",
            stepSize: state.granularity === "daily" ? 0.5 : undefined,
            callback: (value) => `${value}d`,
          },
        },
      },
    },
  });
}
