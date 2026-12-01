import { getISOWeekInfo, getEntryTypeMeta } from "./utils.js?v=23";

const PEN_ICON = `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="w-4 h-4">
    <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
  </svg>`;

const TRASH_ICON = `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="w-4 h-4">
    <path fill-rule="evenodd" d="M8.75 1A2.75 2.75 0 006 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 10.23 1.482l.149-.022.841 10.518A2.75 2.75 0 007.596 19h4.807a2.75 2.75 0 002.742-2.53l.841-10.52.149.023a.75.75 0 00.23-1.482A41.03 41.03 0 0014 4.193V3.75A2.75 2.75 0 0011.25 1h-2.5zM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4zM8.58 7.72a.75.75 0 00-1.5.06l.3 7.5a.75.75 0 101.5-.06l-.3-7.5zm4.34.06a.75.75 0 10-1.5-.06l-.3 7.5a.75.75 0 101.5.06l.3-7.5z" clip-rule="evenodd" />
  </svg>`;

export function getFilteredLogs(state) {
  let visibleLogs = [...state.logs];
  const typeFilter = state.typeFilter || "all";
  const currentYear = (state.serverToday || new Date().toISOString().slice(0, 10)).slice(0, 4);

  if (state.activeFilter) {
    visibleLogs = visibleLogs.filter((row) => {
      if (state.activeFilter.mode === "daily") return row.date === state.activeFilter.key;
      if (state.activeFilter.mode === "weekly") return getISOWeekInfo(row.date).key === state.activeFilter.key;
      if (state.activeFilter.mode === "monthly") return row.date.slice(0, 7) === state.activeFilter.key;
      return row.date.slice(0, 4) === state.activeFilter.key;
    });
  } else {
    visibleLogs = visibleLogs.filter((row) => row.date.startsWith(`${currentYear}-`));
  }

  if (typeFilter !== "all") {
    visibleLogs = visibleLogs.filter((row) => (row.entry_type || "work") === typeFilter);
  } else {
    visibleLogs = visibleLogs.filter((row) => {
      const t = row.entry_type || "work";
      if (t === "vacation" && !state.showVacations) return false;
      if (t === "holiday" && !state.showHolidays) return false;
      return true;
    });
  }

  visibleLogs.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.starttime || "").localeCompare(a.starttime || "") ||
      b.id - a.id
  );

  return visibleLogs;
}

export function getPageLogs(state) {
  const visibleLogs = getFilteredLogs(state);
  const totalPages = Math.max(1, Math.ceil(visibleLogs.length / state.pageSize));
  state.currentPage = Math.min(Math.max(1, state.currentPage), totalPages);
  const startIdx = (state.currentPage - 1) * state.pageSize;
  return visibleLogs.slice(startIdx, startIdx + state.pageSize);
}

export function updateBulkActionUI(state, pageLogs = []) {
  const bulkBar = document.getElementById("bulkActionBar");
  const countEl = document.getElementById("bulkSelectedCount");
  const selectAllEl = document.getElementById("selectAllLogs");

  const validIds = new Set(state.logs.map((r) => r.id));
  for (const id of Array.from(state.selectedIds)) {
    if (!validIds.has(id)) state.selectedIds.delete(id);
  }

  const selectedCount = state.selectedIds.size;
  if (bulkBar && countEl) {
    if (selectedCount > 0) {
      bulkBar.classList.remove("hidden");
      countEl.textContent = `${selectedCount} selected`;
    } else {
      bulkBar.classList.add("hidden");
    }
  }

  if (selectAllEl) {
    if (pageLogs.length === 0) {
      selectAllEl.checked = false;
      selectAllEl.indeterminate = false;
      selectAllEl.disabled = true;
    } else {
      selectAllEl.disabled = false;
      const checkedOnPage = pageLogs.filter((r) => state.selectedIds.has(r.id)).length;
      selectAllEl.checked = checkedOnPage === pageLogs.length;
      selectAllEl.indeterminate = checkedOnPage > 0 && checkedOnPage < pageLogs.length;
    }
  }
}

export function renderLogsTable(state) {
  const tbody = document.getElementById("logsBody");
  if (!tbody) return;

  const filterBar = document.getElementById("tableFilterBar");
  const filterLabel = document.getElementById("tableFilterLabel");
  const paginationBar = document.getElementById("paginationBar");
  const togglesWrapper = document.getElementById("defaultVisibilityToggles");

  const typeFilter = state.typeFilter || "all";
  if (togglesWrapper) {
    togglesWrapper.classList.toggle("hidden", typeFilter !== "all");
  }

  if (state.activeFilter) {
    filterBar.classList.remove("hidden");
    filterLabel.textContent = state.activeFilter.label;
  } else {
    filterBar.classList.add("hidden");
  }

  const visibleLogs = getFilteredLogs(state);

  if (visibleLogs.length === 0) {
    paginationBar.classList.add("hidden");
    updateBulkActionUI(state, []);

    const hasHiddenVacations =
      typeFilter === "all" &&
      !state.showVacations &&
      state.logs.some((row) => (row.entry_type || "work") === "vacation");

    const hasHiddenHolidays =
      typeFilter === "all" &&
      !state.showHolidays &&
      state.logs.some((row) => (row.entry_type || "work") === "holiday");

    let msg = "No entries yet. Start the timer or add a shift above.";
    if (state.activeFilter || typeFilter !== "all") {
      msg = "No entries match the current filter.";
    } else if (hasHiddenVacations || hasHiddenHolidays) {
      msg = 'Vacations and holidays are hidden by default. Use "Show Vacations" / "Show Holidays" or the Type filter.';
    }

    tbody.innerHTML = `<tr><td colspan="7" class="px-6 py-8 text-center text-muted">${msg}</td></tr>`;
    return;
  }

  const totalEntries = visibleLogs.length;
  const totalPages = Math.max(1, Math.ceil(totalEntries / state.pageSize));
  state.currentPage = Math.min(Math.max(1, state.currentPage), totalPages);

  const startIdx = (state.currentPage - 1) * state.pageSize;
  const endIdx = Math.min(startIdx + state.pageSize, totalEntries);
  const pageLogs = visibleLogs.slice(startIdx, endIdx);

  paginationBar.classList.remove("hidden");
  document.getElementById("paginationSummary").textContent = `Showing ${startIdx + 1}–${endIdx} of ${totalEntries}`;
  document.getElementById("pageIndicator").textContent = `Page ${state.currentPage} of ${totalPages}`;
  document.getElementById("btnPrevPage").disabled = state.currentPage <= 1;
  document.getElementById("btnNextPage").disabled = state.currentPage >= totalPages;

  tbody.innerHTML = pageLogs
    .map((row) => {
      const entryType = row.entry_type || "work";
      const isWork = entryType === "work";
      const typeMeta = getEntryTypeMeta(entryType, row.day_fraction);
      const isChecked = state.selectedIds.has(row.id);

      const badgeHtml = !isWork
        ? `<span class="ml-2 px-2 py-0.5 text-[11px] font-semibold rounded-md border ${typeMeta.badgeClass}">${typeMeta.label}</span>`
        : "";

      const otSign = row.overtime > 0 ? "+" : "";
      const otColor =
        row.overtime > 0 ? "text-emerald-500" : row.overtime < 0 ? "text-rose-500" : "text-muted";

      const startDisplay = isWork && row.starttime ? row.starttime : "—";
      const endDisplay = isWork && row.endtime ? row.endtime : "—";
      const noteDisplay =
        entryType === "holiday" && row.breaks && row.breaks !== "none" ? row.breaks : "—";
      const breaksDisplay = isWork ? `${row.breaks} (${row.break_minutes}m)` : noteDisplay;
      const rowHighlight = isChecked ? "bg-accent-soft/50" : "hover:bg-hover/50";

      return `
        <tr class="${rowHighlight} transition-colors">
          <td class="pl-6 pr-2 py-3">
            <input type="checkbox" data-select-id="${row.id}" ${isChecked ? "checked" : ""}
                   aria-label="Select entry ${row.date}"
                   class="w-4 h-4 accent-yellow-400 rounded cursor-pointer align-middle" />
          </td>
          <td class="px-4 py-3 font-medium text-ink">
            <span>${row.date}</span>${badgeHtml}
          </td>
          <td class="px-4 py-3 font-mono text-muted">${startDisplay}</td>
          <td class="px-4 py-3 font-mono text-muted">${endDisplay}</td>
          <td class="px-4 py-3 text-muted">${breaksDisplay}</td>
          <td class="px-4 py-3 text-right font-mono font-semibold ${otColor}">${otSign}${row.overtime.toFixed(2)} h</td>
          <td class="px-6 py-3 text-right">
            <div class="inline-flex items-center justify-end gap-3">
              <button type="button" data-action="edit" data-id="${row.id}" title="Edit entry" aria-label="Edit entry"
                      class="text-accent-text hover:opacity-75 transition">${PEN_ICON}</button>
              <button type="button" data-action="delete" data-id="${row.id}" title="Delete entry" aria-label="Delete entry"
                      class="text-rose-600 hover:text-rose-500 transition">${TRASH_ICON}</button>
            </div>
          </td>
        </tr>`;
    })
    .join("");

  updateBulkActionUI(state, pageLogs);
}

export function syncEditEntryFields() {
  const type = document.getElementById("editEntryType")?.value || "work";
  const isWork = type === "work";
  const wrapper = document.getElementById("editWorkFields");
  const fractionWrapper = document.getElementById("editDayFractionWrapper");

  if (fractionWrapper) {
    fractionWrapper.classList.toggle("hidden", isWork);
  }

  if (wrapper) {
    wrapper.classList.toggle("opacity-40", !isWork);
    wrapper.classList.toggle("pointer-events-none", !isWork);
  }

  ["editStart", "editEnd", "editBreaks", "editBreakMinutes"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.disabled = !isWork;
    el.required = isWork;
  });
}

export function openEditModal(entry) {
  if (!entry) return;
  const entryType = entry.entry_type || "work";
  document.getElementById("editId").value = entry.id;
  document.getElementById("editDate").value = entry.date;
  document.getElementById("editEntryType").value = entryType;
  const fractionEl = document.getElementById("editDayFraction");
  if (fractionEl) {
    fractionEl.value = Number(entry.day_fraction) === 0.5 ? "0.5" : "1";
  }
  document.getElementById("editStart").value = entry.starttime || "09:00";
  document.getElementById("editEnd").value = entry.endtime || "17:30";
  document.getElementById("editBreaks").value = entry.breaks || "lunch";
  document.getElementById("editBreakMinutes").value = entry.break_minutes ?? 30;
  syncEditEntryFields();
  document.getElementById("editModal").classList.remove("hidden");
}

export function closeEditModal() {
  document.getElementById("editModal")?.classList.add("hidden");
}
