import { formatMonthLabel, getEntryTypeMeta, calculateVacationBalance } from "./utils.js?v=22";

function formatDays(val) {
  return Number.isInteger(val) ? `${val}d` : `${val.toFixed(1)}d`;
}

export function openMonthlySummaryModal(state) {
  const select = document.getElementById("summaryMonthSelect");
  const monthSet = new Set([state.serverToday.slice(0, 7)]);
  state.logs.forEach((row) => monthSet.add(row.date.slice(0, 7)));

  const sortedMonths = Array.from(monthSet).sort().reverse();
  select.innerHTML = sortedMonths
    .map((ym) => `<option value="${ym}">${formatMonthLabel(ym)}</option>`)
    .join("");

  if (state.activeFilter && state.activeFilter.mode === "monthly" && monthSet.has(state.activeFilter.key)) {
    select.value = state.activeFilter.key;
  } else if (state.logs.length > 0) {
    select.value = state.logs[0].date.slice(0, 7);
  }

  renderMonthlySummaryTable(state.logs, state.settings, state.serverToday);
  document.getElementById("monthlySummaryModal").classList.remove("hidden");
}

export function closeMonthlySummaryModal() {
  document.getElementById("monthlySummaryModal")?.classList.add("hidden");
}

export function renderMonthlySummaryTable(logs, settings = {}, serverToday = null) {
  const selectedYm = document.getElementById("summaryMonthSelect").value;
  const selectedYear = selectedYm.slice(0, 4);
  const refDate = serverToday || new Date().toISOString().slice(0, 10);

  const monthEntries = logs
    .filter((row) => row.date.slice(0, 7) === selectedYm)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.starttime || "").localeCompare(b.starttime || ""));

  const workEntries = monthEntries.filter((r) => (r.entry_type || "work") === "work");
  const absenceEntries = monthEntries.filter((r) => (r.entry_type || "work") !== "work");

  const daysOffTotal = absenceEntries.reduce((acc, r) => acc + Number(r.day_fraction ?? 1), 0);
  const totalBreakMinutes = workEntries.reduce((acc, r) => acc + (Number(r.break_minutes) || 0), 0);
  const netOvertime = monthEntries.reduce((acc, r) => acc + (Number(r.overtime) || 0), 0);

  document.getElementById("summaryShiftCount").textContent = workEntries.length;
  document.getElementById("summaryDaysOffCount").textContent = formatDays(daysOffTotal);
  document.getElementById("summaryBreakTotal").textContent = `${totalBreakMinutes}m`;

  const vac = calculateVacationBalance(logs, settings, selectedYear, refDate);
  const totalBudget = vac.allowance + vac.activeCarryover;

  const yearEl = document.getElementById("summaryVacationYear");
  const usedEl = document.getElementById("summaryVacationUsed");
  const allowEl = document.getElementById("summaryVacationAllowance");
  const remEl = document.getElementById("summaryVacationRemaining");
  const carryNoteEl = document.getElementById("summaryCarryoverNote");

  if (yearEl && usedEl && allowEl && remEl) {
    yearEl.textContent = selectedYear;
    usedEl.textContent = formatDays(vac.totalUsed);
    allowEl.textContent = formatDays(totalBudget);
    remEl.textContent = formatDays(vac.remaining);
    remEl.className = `font-mono ${
      vac.remaining < 0
        ? "text-rose-500"
        : vac.remaining <= 3
        ? "text-accent-text"
        : "text-sky-400"
    }`;
  }

  if (carryNoteEl) {
    if (vac.carryover > 0) {
      carryNoteEl.classList.remove("hidden");
      carryNoteEl.textContent =
        vac.expiredCarryover > 0
          ? `(${formatDays(vac.carryover)} carryover, ${formatDays(vac.expiredCarryover)} expired)`
          : `(incl. ${formatDays(vac.activeCarryover)} carryover)`;
    } else {
      carryNoteEl.classList.add("hidden");
    }
  }

  const breakdownEl = document.getElementById("summaryAbsenceBreakdown");
  if (breakdownEl) {
    if (absenceEntries.length === 0) {
      breakdownEl.classList.add("hidden");
      breakdownEl.innerHTML = "";
    } else {
      const totals = {};
      absenceEntries.forEach((r) => {
        const t = r.entry_type || "work";
        totals[t] = (totals[t] || 0) + Number(r.day_fraction ?? 1);
      });
      breakdownEl.classList.remove("hidden");
      breakdownEl.innerHTML = Object.entries(totals)
        .map(([type, days]) => {
          const meta = getEntryTypeMeta(type);
          return `<span class="px-2 py-0.5 rounded border ${meta.badgeClass} font-medium">${meta.label}: ${formatDays(days)}</span>`;
        })
        .join("");
    }
  }

  const netEl = document.getElementById("summaryNetOvertime");
  const netSign = netOvertime > 0 ? "+" : "";
  netEl.textContent = `${netSign}${netOvertime.toFixed(2)} h`;
  netEl.className = `text-base font-bold ${
    netOvertime > 0 ? "text-emerald-500" : netOvertime < 0 ? "text-rose-500" : "text-ink"
  }`;

  const tbody = document.getElementById("summaryTableBody");
  if (monthEntries.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="px-4 py-8 text-center text-muted">
          No entries logged for ${formatMonthLabel(selectedYm)}.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = monthEntries
    .map((row) => {
      const entryType = row.entry_type || "work";
      const isWork = entryType === "work";
      const meta = getEntryTypeMeta(entryType, row.day_fraction);
      const otSign = row.overtime > 0 ? "+" : "";
      const otColor =
        row.overtime > 0 ? "text-emerald-500" : row.overtime < 0 ? "text-rose-500" : "text-muted";

      const noteDisplay =
        entryType === "holiday" && row.breaks && row.breaks !== "none" ? row.breaks : "—";

      return `
        <tr class="hover:bg-hover/50">
          <td class="px-4 py-2.5 font-medium text-ink">${row.date}</td>
          <td class="px-4 py-2.5">
            <span class="px-2 py-0.5 text-[11px] font-semibold rounded-md border ${meta.badgeClass}">${meta.label}</span>
          </td>
          <td class="px-4 py-2.5 font-mono text-muted">${isWork && row.starttime ? row.starttime : "—"}</td>
          <td class="px-4 py-2.5 font-mono text-muted">${isWork && row.endtime ? row.endtime : "—"}</td>
          <td class="px-4 py-2.5 text-muted">${isWork ? `${row.breaks} (${row.break_minutes}m)` : noteDisplay}</td>
          <td class="px-4 py-2.5 text-right font-mono font-semibold ${otColor}">${otSign}${row.overtime.toFixed(2)} h</td>
        </tr>`;
    })
    .join("");
}
