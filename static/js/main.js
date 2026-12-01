import { api } from "./api.js?v=23";
import { getEntryTypeMeta, calculateVacationBalance } from "./utils.js?v=23";
import { renderTimer } from "./timer.js?v=23";
import {
  renderLogsTable,
  openEditModal,
  closeEditModal,
  syncEditEntryFields,
  getFilteredLogs,
  getPageLogs,
} from "./table.js?v=28";
import { renderOvertimeChart, updateChartHeader } from "./chart.js?v=26";
import {
  openMonthlySummaryModal,
  closeMonthlySummaryModal,
  renderMonthlySummaryTable,
} from "./summary.js?v=23";

const REGION_OPTIONS = {
  DE: [
    ["BW", "Baden-Württemberg"],
    ["BY", "Bayern"],
    ["BE", "Berlin"],
    ["BB", "Brandenburg"],
    ["HB", "Bremen"],
    ["HH", "Hamburg"],
    ["HE", "Hessen"],
    ["MV", "Mecklenburg-Vorpommern"],
    ["NI", "Niedersachsen"],
    ["NW", "Nordrhein-Westfalen"],
    ["RP", "Rheinland-Pfalz"],
    ["SL", "Saarland"],
    ["SN", "Sachsen"],
    ["ST", "Sachsen-Anhalt"],
    ["SH", "Schleswig-Holstein"],
    ["TH", "Thüringen"],
  ],
  US: [
    ["FED", "Federal Holidays Only"],
    ["CA", "California"],
    ["FL", "Florida"],
    ["MA", "Massachusetts"],
    ["NY", "New York"],
    ["TX", "Texas"],
    ["WA", "Washington"],
  ],
};

const state = {
  logs: [],
  activeSession: null,
  serverToday: new Date().toISOString().slice(0, 10),
  granularity: "daily",
  chartOffset: 0,
  activeFilter: null,
  typeFilter: "all",
  showVacations: false,
  showHolidays: false,
  selectedIds: new Set(),
  lastCheckedId: null,
  currentPage: 1,
  pageSize: 5,
  settings: {
    daily_target_hours: 8.0,
    default_lunch_minutes: 30,
    default_other_minutes: 15,
    annual_vacation_days: 30,
    vacation_carryover_days: 0,
    vacation_carryover_expiry: "03-31",
    holiday_country: "",
    holiday_region: "BW",
    max_daily_hours: 10.0,
    break_nudges_enabled: true,
    snapshots_enabled: true,
    snapshot_retention_count: 7,
    auto_log_enabled: false,
    auto_log_start_time: "09:00",
  },
};

let confirmTimeout = null;

function getTargetHours() {
  const val = parseFloat(document.getElementById("targetHours")?.value);
  return Number.isFinite(val) ? val : state.settings.daily_target_hours;
}

function syncManualBreakDefault() {
  const type = document.getElementById("manualBreakType")?.value;
  const minInput = document.getElementById("manualBreakMinutes");
  if (!minInput) return;
  if (type === "lunch") minInput.value = state.settings.default_lunch_minutes;
  else if (type === "other") minInput.value = state.settings.default_other_minutes;
  else minInput.value = 0;
}

function populateHolidayRegions(country, selectedRegion = "") {
  const regionSelect = document.getElementById("settingHolidayRegion");
  if (!regionSelect) return;

  const list = REGION_OPTIONS[country] || [];
  if (list.length === 0) {
    regionSelect.innerHTML = `<option value="">—</option>`;
    regionSelect.disabled = true;
    return;
  }

  regionSelect.disabled = false;
  regionSelect.innerHTML = list
    .map(([code, name]) => `<option value="${code}">${name}</option>`)
    .join("");

  if (selectedRegion && list.some(([code]) => code === selectedRegion)) {
    regionSelect.value = selectedRegion;
  }
}

function countVacationRangeDays(startStr, endStr) {
  if (!startStr) return 1;
  const effectiveEnd = !endStr || endStr < startStr ? startStr : endStr;
  if (startStr === effectiveEnd) return 1;

  const [sy, sm, sd] = startStr.split("-").map(Number);
  const [ey, em, ed] = effectiveEnd.split("-").map(Number);
  const cursor = new Date(Date.UTC(sy, sm - 1, sd));
  const end = new Date(Date.UTC(ey, em - 1, ed));

  let weekdays = 0;
  while (cursor <= end) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) weekdays += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return weekdays;
}

function syncManualEntryFields() {
  const entryType = document.getElementById("manualEntryType")?.value || "work";
  const isWork = entryType === "work";
  const isVacation = entryType === "vacation";
  const dayFraction = parseFloat(document.getElementById("manualDayFraction")?.value) || 1.0;
  const isHalfDay = dayFraction === 0.5;

  const wrapper = document.getElementById("manualWorkFields");
  const hint = document.getElementById("manualEntryHint");
  const dateLabel = document.getElementById("manualDateLabel");
  const startWrapper = document.getElementById("manualStartDateWrapper");
  const endWrapper = document.getElementById("manualEndDateWrapper");
  const typeWrapper = document.getElementById("manualEntryTypeWrapper");
  const fractionWrapper = document.getElementById("manualDayFractionWrapper");
  const startInput = document.getElementById("manualDate");
  const endInput = document.getElementById("manualEndDate");

  if (startWrapper && endWrapper && typeWrapper && fractionWrapper && dateLabel) {
    if (isWork) {
      dateLabel.textContent = "Date";
      startWrapper.className = "sm:col-span-3";
      endWrapper.classList.add("hidden");
      typeWrapper.className = "sm:col-span-3";
      fractionWrapper.classList.add("hidden");
    } else if (isVacation && !isHalfDay) {
      dateLabel.textContent = "Start Date";
      startWrapper.className = "sm:col-span-2";
      endWrapper.classList.remove("hidden");
      typeWrapper.className = "sm:col-span-2";
      fractionWrapper.className = "sm:col-span-2";
      fractionWrapper.classList.remove("hidden");
      if (startInput && endInput) {
        endInput.min = startInput.value;
        if (!endInput.value || endInput.value < startInput.value) {
          endInput.value = startInput.value;
        }
      }
    } else {
      dateLabel.textContent = "Date";
      startWrapper.className = "sm:col-span-2";
      endWrapper.classList.add("hidden");
      typeWrapper.className = "sm:col-span-2";
      fractionWrapper.className = "sm:col-span-2";
      fractionWrapper.classList.remove("hidden");
    }
  }

  if (wrapper) {
    wrapper.classList.toggle("opacity-40", !isWork);
    wrapper.classList.toggle("pointer-events-none", !isWork);
  }

  ["manualStart", "manualEnd", "manualBreakType", "manualBreakMinutes"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.disabled = !isWork;
    if (id === "manualStart" || id === "manualEnd" || id === "manualBreakMinutes") {
      el.required = isWork;
    }
  });

  if (hint) {
    const target = getTargetHours();
    if (isWork) {
      hint.classList.add("hidden");
      hint.textContent = "";
    } else if (entryType === "comp_time") {
      const deduction = (target * dayFraction).toFixed(2);
      hint.classList.remove("hidden");
      hint.textContent = `Deducts -${deduction} h from overtime`;
    } else if (isVacation) {
      if (isHalfDay) {
        hint.classList.remove("hidden");
        hint.textContent = `0.5d vacation (reduces day target to ${(target * 0.5).toFixed(2)} h)`;
      } else {
        const days = countVacationRangeDays(startInput?.value, endInput?.value);
        const dayLabel = days === 1 ? "1 vacation day" : `${days} vacation days`;
        hint.classList.remove("hidden");
        hint.textContent = `${dayLabel} (0.00 h overtime impact)`;
      }
    } else if (isHalfDay) {
      hint.classList.remove("hidden");
      hint.textContent = `Half day (reduces day target to ${(target * 0.5).toFixed(2)} h)`;
    } else {
      hint.classList.remove("hidden");
      hint.textContent = "Full day (0.00 h overtime impact)";
    }
  }
}

function showSaveConfirmation(message) {
  const badge = document.getElementById("saveConfirmBadge");
  const text = document.getElementById("saveConfirmText");
  if (!badge || !text) return;

  text.textContent = message;
  badge.classList.remove("hidden");

  if (confirmTimeout) clearTimeout(confirmTimeout);
  confirmTimeout = setTimeout(() => {
    badge.classList.add("hidden");
  }, 5000);
}

function renderDailySummary() {
  const statsEl = document.getElementById("todaySummaryStats");
  const listEl = document.getElementById("todayEntriesList");
  if (!statsEl || !listEl) return;

  const todayLogs = state.logs.filter((row) => row.date === state.serverToday);

  if (todayLogs.length === 0) {
    statsEl.innerHTML = `No entries logged for <span class="font-medium text-ink">${state.serverToday}</span>`;
    listEl.classList.add("hidden");
    listEl.innerHTML = "";
    return;
  }

  const todayOvertime = todayLogs.reduce((sum, r) => sum + (Number(r.overtime) || 0), 0);
  const otSign = todayOvertime > 0 ? "+" : "";
  const otColor =
    todayOvertime > 0 ? "text-emerald-500" : todayOvertime < 0 ? "text-rose-500" : "text-ink";
  const entryWord = todayLogs.length === 1 ? "entry" : "entries";

  statsEl.innerHTML = `
    <span>${todayLogs.length} ${entryWord} (${state.serverToday})</span>
    <span class="mx-1.5">•</span>
    <span class="font-mono font-semibold ${otColor}">${otSign}${todayOvertime.toFixed(2)} h</span>
  `;

  listEl.classList.remove("hidden");
  listEl.innerHTML = todayLogs
    .map((row) => {
      const entryType = row.entry_type || "work";
      const isWork = entryType === "work";
      const meta = getEntryTypeMeta(entryType, row.day_fraction);
      const sign = row.overtime > 0 ? "+" : "";
      const color =
        row.overtime > 0 ? "text-emerald-500" : row.overtime < 0 ? "text-rose-500" : "text-muted";

      const detailHtml = isWork
        ? `<span class="font-mono text-ink font-medium">${row.starttime.slice(0, 5)}–${row.endtime.slice(0, 5)}</span>
           <span class="text-muted">(${row.breaks}: ${row.break_minutes}m)</span>`
        : `<span class="px-1.5 py-0.5 text-[11px] font-semibold rounded border ${meta.badgeClass}">${meta.label}</span>`;

      return `
        <div class="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-elevated border border-edge text-xs">
          ${detailHtml}
          <span class="font-mono font-semibold ${color}">${sign}${row.overtime.toFixed(2)}h</span>
        </div>`;
    })
    .join("");
}

function updateHeaderVacation() {
  const vacEl = document.getElementById("headerRemainingVacation");
  if (!vacEl) return;

  const currentYear = state.serverToday.slice(0, 4);
  const { remaining } = calculateVacationBalance(
    state.logs,
    state.settings,
    currentYear,
    state.serverToday
  );

  vacEl.textContent = Number.isInteger(remaining) ? `${remaining}d` : `${remaining.toFixed(1)}d`;
  vacEl.className = `text-xl font-bold ${
    remaining < 0
      ? "text-rose-500"
      : remaining <= 3
      ? "text-accent-text"
      : "text-sky-400"
  }`;
}

function openSettingsModal() {
  const modal = document.getElementById("settingsModal");
  if (!modal) return;
  document.getElementById("settingTargetHours").value = state.settings.daily_target_hours;
  document.getElementById("settingLunchMinutes").value = state.settings.default_lunch_minutes;
  document.getElementById("settingOtherMinutes").value = state.settings.default_other_minutes;
  document.getElementById("settingVacationDays").value = state.settings.annual_vacation_days ?? 30;
  document.getElementById("settingCarryoverDays").value = state.settings.vacation_carryover_days ?? 0;
  document.getElementById("settingCarryoverExpiry").value = state.settings.vacation_carryover_expiry ?? "";

  const country = state.settings.holiday_country || "";
  document.getElementById("settingHolidayCountry").value = country;
  populateHolidayRegions(country, state.settings.holiday_region || "BW");

  document.getElementById("settingMaxDailyHours").value = state.settings.max_daily_hours ?? 10.0;
  document.getElementById("settingBreakNudges").checked = Boolean(state.settings.break_nudges_enabled);
  document.getElementById("settingAutoLogEnabled").checked = Boolean(state.settings.auto_log_enabled);
  document.getElementById("settingAutoLogStart").value = state.settings.auto_log_start_time || "09:00";
  document.getElementById("settingSnapshotsEnabled").checked = Boolean(state.settings.snapshots_enabled);
  document.getElementById("settingSnapshotRetention").value = state.settings.snapshot_retention_count ?? 7;

  modal.classList.remove("hidden");
}

function closeSettingsModal() {
  document.getElementById("settingsModal")?.classList.add("hidden");
}

function renderSnapshotsList(snapshots) {
  const listEl = document.getElementById("snapshotsList");
  if (!listEl) return;

  if (!snapshots || snapshots.length === 0) {
    listEl.innerHTML = `<div class="px-3 py-4 text-center text-muted">No local snapshots saved yet.</div>`;
    return;
  }

  listEl.innerHTML = snapshots
    .map(
      (s) => `
      <div class="px-3 py-2 flex items-center justify-between gap-2 hover:bg-hover/50">
        <div class="min-w-0">
          <div class="font-mono font-medium text-ink truncate">${s.filename}</div>
          <div class="text-[11px] text-muted">${s.created_at} • ${s.size_kb} KB</div>
        </div>
        <button type="button" data-restore-snapshot="${s.filename}"
                class="px-2.5 py-1 rounded bg-elevated hover:bg-hover border border-edge text-accent-text font-semibold shrink-0 transition">
          Restore
        </button>
      </div>`
    )
    .join("");
}

async function openRestoreModal() {
  const modal = document.getElementById("restoreModal");
  if (!modal) return;
  document.getElementById("restoreForm")?.reset();
  const errEl = document.getElementById("restoreError");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  modal.classList.remove("hidden");

  const res = await api.listSnapshots();
  if (res && res.snapshots) {
    renderSnapshotsList(res.snapshots);
  }
}

function closeRestoreModal() {
  document.getElementById("restoreModal")?.classList.add("hidden");
}

function syncThemeIcons() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  document.getElementById("iconSun")?.classList.toggle("hidden", isLight);
  document.getElementById("iconMoon")?.classList.toggle("hidden", !isLight);
  const label = document.getElementById("themeToggleLabel");
  if (label) label.textContent = isLight ? "Dark Mode" : "Light Mode";
}

function toggleTheme() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  if (isLight) {
    document.documentElement.removeAttribute("data-theme");
    localStorage.setItem("theme", "dark");
  } else {
    document.documentElement.setAttribute("data-theme", "light");
    localStorage.setItem("theme", "light");
  }
  syncThemeIcons();
  renderAll();
}

function closeHeaderMenu() {
  document.getElementById("headerDropdown")?.classList.add("hidden");
  document.getElementById("btnMenuToggle")?.setAttribute("aria-expanded", "false");
}

function handleApiResponse(res) {
  if (res && res.error) {
    if (res.error === "Unauthorized") {
      window.location.href = "/login";
      return false;
    }
    alert(res.error);
    return false;
  }
  return true;
}

function renderAll() {
  renderTimer(state.activeSession, state.settings);
  renderDailySummary();
  renderLogsTable(state);
  renderOvertimeChart(state, (key, label) => {
    const isSame =
      state.activeFilter &&
      state.activeFilter.mode === state.granularity &&
      state.activeFilter.key === key;

    state.activeFilter = isSame ? null : { mode: state.granularity, key, label };
    state.currentPage = 1;
    renderAll();
  });
}

async function refreshState() {
  const data = await api.getState();
  if (!handleApiResponse(data)) return;

  state.logs = data.logs || [];
  state.activeSession = data.active || null;
  state.serverToday = data.server_today || state.serverToday;

  if (data.settings) {
    state.settings = { ...state.settings, ...data.settings };
    const targetInput = document.getElementById("targetHours");
    if (targetInput) targetInput.value = state.settings.daily_target_hours;
    syncManualBreakDefault();
  }

  const dateInput = document.getElementById("manualDate");
  if (dateInput && !dateInput.value) dateInput.value = state.serverToday;

  const endDateInput = document.getElementById("manualEndDate");
  if (endDateInput && !endDateInput.value) {
    endDateInput.value = dateInput?.value || state.serverToday;
  }

  syncManualEntryFields();

  const totalEl = document.getElementById("totalOvertime");
  if (totalEl) {
    const total = Number(data.total_overtime) || 0;
    const sign = total > 0 ? "+" : "";
    totalEl.textContent = `${sign}${total.toFixed(2)} h`;
    totalEl.className = `text-xl font-bold ${total >= 0 ? "text-emerald-500" : "text-rose-500"}`;
  }

  updateHeaderVacation();
  renderAll();
}

function bindEvents() {
  document.getElementById("targetHours")?.addEventListener("change", async (e) => {
    const newTarget = parseFloat(e.target.value);
    if (!Number.isFinite(newTarget) || newTarget < 0) return;
    state.settings.daily_target_hours = newTarget;
    syncManualEntryFields();
    if (typeof api.saveSettings === "function") {
      await api.saveSettings(state.settings);
    }
  });

  // Header Burger Dropdown Menu
  const btnMenuToggle = document.getElementById("btnMenuToggle");
  const headerDropdown = document.getElementById("headerDropdown");
  const headerMenuWrapper = document.getElementById("headerMenuWrapper");

  btnMenuToggle?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = headerDropdown?.classList.toggle("hidden");
    btnMenuToggle.setAttribute("aria-expanded", String(!isHidden));
  });

  document.addEventListener("click", (e) => {
    if (headerMenuWrapper && !headerMenuWrapper.contains(e.target)) {
      closeHeaderMenu();
    }
  });

  document.getElementById("btnThemeToggle")?.addEventListener("click", () => {
    toggleTheme();
    closeHeaderMenu();
  });

  document.getElementById("btnOpenSettings")?.addEventListener("click", () => {
    closeHeaderMenu();
    openSettingsModal();
  });

  document.getElementById("btnDownloadBackup")?.addEventListener("click", () => {
    closeHeaderMenu();
  });

  document.getElementById("btnOpenRestore")?.addEventListener("click", () => {
    closeHeaderMenu();
    openRestoreModal();
  });

  // Settings Modal Controls
  document.getElementById("settingHolidayCountry")?.addEventListener("change", (e) => {
    populateHolidayRegions(e.target.value, state.settings.holiday_region);
  });

  document.getElementById("btnCalcCarryover")?.addEventListener("click", () => {
    const lastYear = String(Number(state.serverToday.slice(0, 4)) - 1);
    const allowance = parseFloat(document.getElementById("settingVacationDays").value) || 30;
    const usedLastYear = state.logs
      .filter((r) => (r.entry_type || "work") === "vacation" && r.date.startsWith(`${lastYear}-`))
      .reduce((acc, r) => acc + Number(r.day_fraction ?? 1), 0);
    const unused = Math.max(0, allowance - usedLastYear);
    document.getElementById("settingCarryoverDays").value = unused;
  });

  document.getElementById("btnSyncHolidaysNow")?.addEventListener("click", async () => {
    const country = document.getElementById("settingHolidayCountry").value;
    const region = document.getElementById("settingHolidayRegion").value;
    if (!country) {
      alert("Please select Germany or United States first.");
      return;
    }
    const res = await api.syncHolidays({ holiday_country: country, holiday_region: region });
    if (!handleApiResponse(res)) return;
    await refreshState();
    showSaveConfirmation(`Synced ${res.holidays_added} public holidays`);
  });

  document.getElementById("settingsForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await api.saveSettings({
      daily_target_hours: parseFloat(document.getElementById("settingTargetHours").value) || 0,
      default_lunch_minutes: parseInt(document.getElementById("settingLunchMinutes").value, 10) || 0,
      default_other_minutes: parseInt(document.getElementById("settingOtherMinutes").value, 10) || 0,
      annual_vacation_days: parseFloat(document.getElementById("settingVacationDays").value) || 0,
      vacation_carryover_days: parseFloat(document.getElementById("settingCarryoverDays").value) || 0,
      vacation_carryover_expiry: document.getElementById("settingCarryoverExpiry").value.trim(),
      holiday_country: document.getElementById("settingHolidayCountry").value,
      holiday_region: document.getElementById("settingHolidayRegion").value,
      max_daily_hours: parseFloat(document.getElementById("settingMaxDailyHours").value) || 10.0,
      break_nudges_enabled: document.getElementById("settingBreakNudges").checked,
      snapshots_enabled: document.getElementById("settingSnapshotsEnabled").checked,
      snapshot_retention_count: parseInt(document.getElementById("settingSnapshotRetention").value, 10) || 7,
      auto_log_enabled: document.getElementById("settingAutoLogEnabled").checked,
      auto_log_start_time: document.getElementById("settingAutoLogStart").value || "09:00",
    });
    if (!handleApiResponse(res)) return;
    closeSettingsModal();
    await refreshState();
    const extra = res.holidays_added > 0 ? ` (+${res.holidays_added} holidays)` : "";
    showSaveConfirmation(`Settings saved${extra}`);
  });
  document.querySelectorAll("[data-close-settings]").forEach((btn) => {
    btn.addEventListener("click", closeSettingsModal);
  });
  document.getElementById("settingsModal")?.addEventListener("click", (e) => {
    if (e.target.id === "settingsModal") closeSettingsModal();
  });

  // Restore & Rolling Snapshots Modal
  document.getElementById("btnCreateSnapshotNow")?.addEventListener("click", async () => {
    const res = await api.createSnapshot();
    if (!handleApiResponse(res)) return;
    renderSnapshotsList(res.snapshots);
    showSaveConfirmation("Snapshot saved");
  });

  document.getElementById("snapshotsList")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-restore-snapshot]");
    if (!btn) return;
    const filename = btn.dataset.restoreSnapshot;
    if (!confirm(`Restore database from ${filename}?`)) return;

    const res = await api.restoreSnapshot(filename);
    if (!handleApiResponse(res)) return;

    closeRestoreModal();
    state.activeFilter = null;
    state.currentPage = 1;
    await refreshState();
    showSaveConfirmation("Restored from snapshot");
  });

  document.getElementById("restoreForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fileInput = document.getElementById("restoreFileInput");
    const errEl = document.getElementById("restoreError");
    const submitBtn = document.getElementById("btnSubmitRestore");

    if (!fileInput?.files?.length) return;

    const formData = new FormData();
    formData.append("file", fileInput.files[0]);

    submitBtn.disabled = true;
    submitBtn.textContent = "Restoring...";
    errEl?.classList.add("hidden");

    try {
      const res = await api.restoreDatabase(formData);
      if (res && res.error) {
        if (res.error === "Unauthorized") {
          window.location.href = "/login";
          return;
        }
        if (errEl) {
          errEl.textContent = res.error;
          errEl.classList.remove("hidden");
        }
        return;
      }

      closeRestoreModal();
      state.activeFilter = null;
      state.currentPage = 1;
      await refreshState();
      showSaveConfirmation("Database restored");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Upload & Restore";
    }
  });
  document.querySelectorAll("[data-close-restore]").forEach((btn) => {
    btn.addEventListener("click", closeRestoreModal);
  });
  document.getElementById("restoreModal")?.addEventListener("click", (e) => {
    if (e.target.id === "restoreModal") closeRestoreModal();
  });

  // Live Timer Controls
  document.getElementById("btnStart")?.addEventListener("click", async () => {
    const res = await api.startTimer();
    if (!handleApiResponse(res)) return;
    await refreshState();
  });
  document.getElementById("btnPauseLunch")?.addEventListener("click", async () => {
    const res = await api.pauseTimer("lunch");
    if (!handleApiResponse(res)) return;
    await refreshState();
  });
  document.getElementById("btnPauseOther")?.addEventListener("click", async () => {
    const res = await api.pauseTimer("other");
    if (!handleApiResponse(res)) return;
    await refreshState();
  });
  document.getElementById("btnResume")?.addEventListener("click", async () => {
    const res = await api.resumeTimer();
    if (!handleApiResponse(res)) return;
    await refreshState();
  });
  document.getElementById("btnStop")?.addEventListener("click", async () => {
    const res = await api.stopTimer(getTargetHours());
    if (!handleApiResponse(res)) return;
    state.currentPage = 1;
    await refreshState();
    if (typeof res.overtime === "number") {
      const sign = res.overtime > 0 ? "+" : "";
      showSaveConfirmation(`Shift saved (${sign}${res.overtime.toFixed(2)} h)`);
    }
  });

  // Manual Entry Form
  document.getElementById("manualDate")?.addEventListener("change", (e) => {
    const endInput = document.getElementById("manualEndDate");
    if (endInput) {
      endInput.min = e.target.value;
      if (!endInput.value || endInput.value < e.target.value) {
        endInput.value = e.target.value;
      }
    }
    syncManualEntryFields();
  });
  document.getElementById("manualEndDate")?.addEventListener("change", syncManualEntryFields);
  document.getElementById("manualEntryType")?.addEventListener("change", syncManualEntryFields);
  document.getElementById("manualDayFraction")?.addEventListener("change", syncManualEntryFields);
  document.getElementById("manualBreakType")?.addEventListener("change", syncManualBreakDefault);

  document.getElementById("manualEntryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const entryType = document.getElementById("manualEntryType")?.value || "work";
    const dayFraction =
      entryType === "work"
        ? 1.0
        : parseFloat(document.getElementById("manualDayFraction")?.value) || 1.0;
    const startDate = document.getElementById("manualDate").value;
    const endDate =
      entryType === "vacation" && dayFraction === 1.0
        ? document.getElementById("manualEndDate")?.value || startDate
        : startDate;

    const res = await api.createLog({
      date: startDate,
      end_date: endDate,
      entry_type: entryType,
      day_fraction: dayFraction,
      starttime: document.getElementById("manualStart").value,
      endtime: document.getElementById("manualEnd").value,
      breaks: document.getElementById("manualBreakType").value,
      break_minutes: parseInt(document.getElementById("manualBreakMinutes").value, 10) || 0,
      target_hours: getTargetHours(),
    });
    if (!handleApiResponse(res)) return;
    state.currentPage = 1;
    await refreshState();

    if (entryType === "vacation" && res.days_logged > 1) {
      showSaveConfirmation(`Vacation saved (${res.days_logged} days)`);
    } else if (typeof res.overtime === "number") {
      const sign = res.overtime > 0 ? "+" : "";
      const label = getEntryTypeMeta(entryType, dayFraction).label;
      showSaveConfirmation(`${label} saved (${sign}${res.overtime.toFixed(2)} h)`);
    }
  });

  // Entry Type Filter & Show Vacations Toggle
  document.getElementById("filterEntryType")?.addEventListener("change", (e) => {
    state.typeFilter = e.target.value;
    state.currentPage = 1;
    state.lastCheckedId = null;
    renderLogsTable(state);
  });

  const vacationCheckbox = document.getElementById("toggleShowVacations");
  if (vacationCheckbox) {
    vacationCheckbox.checked = state.showVacations;
    vacationCheckbox.addEventListener("change", (e) => {
      state.showVacations = e.target.checked;
      state.currentPage = 1;
      state.lastCheckedId = null;
      renderLogsTable(state);
    });
  }

  const holidayCheckbox = document.getElementById("toggleShowHolidays");
  if (holidayCheckbox) {
    holidayCheckbox.checked = state.showHolidays;
    holidayCheckbox.addEventListener("change", (e) => {
      state.showHolidays = e.target.checked;
      state.currentPage = 1;
      state.lastCheckedId = null;
      renderLogsTable(state);
    });
  }


  // Select All on Current Page
  document.getElementById("selectAllLogs")?.addEventListener("change", (e) => {
    const pageLogs = getPageLogs(state);
    if (e.target.checked) {
      pageLogs.forEach((row) => state.selectedIds.add(row.id));
    } else {
      pageLogs.forEach((row) => state.selectedIds.delete(row.id));
    }
    renderLogsTable(state);
  });

  // Bulk Delete Selected Entries
  document.getElementById("btnBulkDelete")?.addEventListener("click", async () => {
    const ids = Array.from(state.selectedIds);
    if (ids.length === 0) return;

    const label = ids.length === 1 ? "1 selected entry" : `${ids.length} selected entries`;
    if (!confirm(`Delete ${label}? This cannot be undone.`)) return;

    const res = await api.bulkDeleteLogs(ids);
    if (!handleApiResponse(res)) return;

    state.selectedIds.clear();
    state.lastCheckedId = null;
    await refreshState();
  });

  document.getElementById("btnClearSelection")?.addEventListener("click", () => {
    state.selectedIds.clear();
    state.lastCheckedId = null;
    renderLogsTable(state);
  });

  // Logs Table Row Selection & Edit/Delete Actions
  document.getElementById("logsBody")?.addEventListener("click", async (e) => {
    const checkbox = e.target.closest("input[data-select-id]");
    if (checkbox) {
      const id = Number(checkbox.dataset.selectId);
      const visibleLogs = getFilteredLogs(state);

      if (e.shiftKey && state.lastCheckedId !== null) {
        const startIdx = visibleLogs.findIndex((r) => r.id === state.lastCheckedId);
        const endIdx = visibleLogs.findIndex((r) => r.id === id);
        if (startIdx !== -1 && endIdx !== -1) {
          const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          for (let i = from; i <= to; i += 1) {
            if (checkbox.checked) state.selectedIds.add(visibleLogs[i].id);
            else state.selectedIds.delete(visibleLogs[i].id);
          }
        }
      } else if (checkbox.checked) {
        state.selectedIds.add(id);
      } else {
        state.selectedIds.delete(id);
      }

      state.lastCheckedId = id;
      renderLogsTable(state);
      return;
    }

    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const id = Number(btn.dataset.id);

    if (btn.dataset.action === "edit") {
      openEditModal(state.logs.find((item) => item.id === id));
    } else if (btn.dataset.action === "delete") {
      const res = await api.deleteLog(id);
      if (!handleApiResponse(res)) return;
      state.selectedIds.delete(id);
      await refreshState();
    }
  });

  // Pagination & Filter Controls
  document.getElementById("pageSizeSelect")?.addEventListener("change", (e) => {
    state.pageSize = parseInt(e.target.value, 10) || 5;
    state.currentPage = 1;
    renderLogsTable(state);
  });
  document.getElementById("btnPrevPage")?.addEventListener("click", () => {
    state.currentPage -= 1;
    renderLogsTable(state);
  });
  document.getElementById("btnNextPage")?.addEventListener("click", () => {
    state.currentPage += 1;
    renderLogsTable(state);
  });
  document.getElementById("btnClearFilter")?.addEventListener("click", () => {
    state.activeFilter = null;
    state.currentPage = 1;
    renderAll();
  });

  // Chart Window Step Controls & Granularity Toggle
  document.getElementById("btnChartPrev")?.addEventListener("click", () => {
    state.chartOffset -= 1;
    renderAll();
  });
  document.getElementById("btnChartNext")?.addEventListener("click", () => {
    state.chartOffset += 1;
    renderAll();
  });

  ["daily", "weekly", "monthly", "yearly"].forEach((mode) => {
    const btnId = `btnView${mode.charAt(0).toUpperCase() + mode.slice(1)}`;
    document.getElementById(btnId)?.addEventListener("click", () => {
      state.granularity = mode;
      state.chartOffset = 0;
      state.activeFilter = null;
      state.currentPage = 1;
      updateChartHeader(mode);
      renderAll();
    });
  });

  // Monthly Summary Modal
  document.getElementById("btnOpenSummary")?.addEventListener("click", () => {
    openMonthlySummaryModal(state);
  });
  document.getElementById("summaryMonthSelect")?.addEventListener("change", () => {
    renderMonthlySummaryTable(state.logs, state.settings, state.serverToday);
  });
  document.querySelectorAll("[data-close-summary]").forEach((btn) => {
    btn.addEventListener("click", closeMonthlySummaryModal);
  });
  document.getElementById("monthlySummaryModal")?.addEventListener("click", (e) => {
    if (e.target.id === "monthlySummaryModal") closeMonthlySummaryModal();
  });

  // Edit Modal
  document.getElementById("editEntryType")?.addEventListener("change", syncEditEntryFields);
  document.getElementById("editEntryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("editId").value;
    const entryType = document.getElementById("editEntryType")?.value || "work";
    const dayFraction =
      entryType === "work"
        ? 1.0
        : parseFloat(document.getElementById("editDayFraction")?.value) || 1.0;

    const res = await api.updateLog(id, {
      date: document.getElementById("editDate").value,
      entry_type: entryType,
      day_fraction: dayFraction,
      starttime: document.getElementById("editStart").value,
      endtime: document.getElementById("editEnd").value,
      breaks: document.getElementById("editBreaks").value.trim() || "none",
      break_minutes: parseInt(document.getElementById("editBreakMinutes").value, 10) || 0,
      target_hours: getTargetHours(),
    });
    if (!handleApiResponse(res)) return;
    closeEditModal();
    await refreshState();
  });
  document.querySelectorAll("[data-close-edit]").forEach((btn) => {
    btn.addEventListener("click", closeEditModal);
  });
  document.getElementById("editModal")?.addEventListener("click", (e) => {
    if (e.target.id === "editModal") closeEditModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeHeaderMenu();
      closeSettingsModal();
      closeRestoreModal();
      closeMonthlySummaryModal();
      closeEditModal();
    }
  });
}

syncThemeIcons();
syncManualEntryFields();
bindEvents();
refreshState();
