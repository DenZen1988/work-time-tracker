export const ENTRY_TYPE_META = {
  work: {
    label: "Work",
    badgeClass: "bg-elevated text-ink border-edge",
  },
  comp_time: {
    label: "Comp Time",
    badgeClass: "bg-accent-soft text-accent-text border-accent-border",
  },
  vacation: {
    label: "Vacation",
    badgeClass: "bg-sky-500/15 text-sky-400 border-sky-500/30",
  },
  sick: {
    label: "Sick Day",
    badgeClass: "bg-rose-500/15 text-rose-400 border-rose-500/30",
  },
  holiday: {
    label: "Holiday",
    badgeClass: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  },
};

export function getEntryTypeMeta(type, dayFraction = 1) {
  const base = ENTRY_TYPE_META[type] || ENTRY_TYPE_META.work;
  if (type && type !== "work" && Number(dayFraction) === 0.5) {
    return {
      ...base,
      label: `${base.label} (0.5d)`,
    };
  }
  return base;
}

export function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = String(Math.floor(safe / 3600)).padStart(2, "0");
  const mins = String(Math.floor((safe % 3600) / 60)).padStart(2, "0");
  const secs = String(Math.floor(safe % 60)).padStart(2, "0");
  return `${hrs}:${mins}:${secs}`;
}

export function formatDayLabel(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const dateObj = new Date(Date.UTC(year, month - 1, day));
  return dateObj.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatMonthLabel(ym) {
  const [year, month] = ym.split("-");
  const dateObj = new Date(Date.UTC(Number(year), Number(month) - 1, 1));
  return dateObj.toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function parseUTCDate(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function getISOWeekInfo(dateStr) {
  const utcDate = parseUTCDate(dateStr);
  const dayNum = utcDate.getUTCDay() || 7;

  const monday = new Date(utcDate);
  monday.setUTCDate(utcDate.getUTCDate() - dayNum + 1);

  const thursday = new Date(utcDate);
  thursday.setUTCDate(utcDate.getUTCDate() + (4 - dayNum));
  const isoYear = thursday.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((thursday - yearStart) / 86400000 + 1) / 7);

  const key = `${isoYear}-W${String(weekNo).padStart(2, "0")}`;
  const mondayLabel = monday.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return { key, label: `W${String(weekNo).padStart(2, "0")} (${mondayLabel})`, monday };
}

export function calculateVacationBalance(logs, settings, yearStr, referenceDateStr) {
  const allowance = Number(settings.annual_vacation_days ?? 30);
  const carryover = Number(settings.vacation_carryover_days ?? 0);
  const expiryMmDd = (settings.vacation_carryover_expiry || "").trim();
  const expiryDate = expiryMmDd ? `${yearStr}-${expiryMmDd}` : null;

  const yearVacations = logs.filter(
    (r) => (r.entry_type || "work") === "vacation" && r.date.startsWith(`${yearStr}-`)
  );

  let usedBeforeExpiry = 0;
  let usedAfterExpiry = 0;

  yearVacations.forEach((r) => {
    const frac = Number(r.day_fraction ?? 1);
    if (expiryDate && r.date > expiryDate) {
      usedAfterExpiry += frac;
    } else {
      usedBeforeExpiry += frac;
    }
  });

  const usedFromCarryover = Math.min(carryover, usedBeforeExpiry);
  const unusedCarryover = Math.max(0, carryover - usedFromCarryover);
  const isExpired = Boolean(expiryDate && referenceDateStr > expiryDate);
  const activeCarryover = isExpired ? 0 : unusedCarryover;
  const expiredCarryover = isExpired ? unusedCarryover : 0;

  const overflowBeforeExpiry = Math.max(0, usedBeforeExpiry - usedFromCarryover);
  const usedFromAnnual = overflowBeforeExpiry + usedAfterExpiry;
  const totalUsed = usedBeforeExpiry + usedAfterExpiry;
  const remaining = allowance - usedFromAnnual + activeCarryover;

  return {
    allowance,
    carryover,
    activeCarryover,
    expiredCarryover,
    totalUsed,
    remaining,
    expiryDate,
  };
}

export function buildContinuousBuckets(logs, mode, serverToday, offset = 0) {
  const totalsByKey = {};
  const shiftsByKey = {};
  const vacationByKey = {};
  const holidayByKey = {};
  let minDateStr = logs[0].date;
  let maxDateStr = logs[0].date > serverToday ? logs[0].date : serverToday;

  logs.forEach((row) => {
    if (row.date < minDateStr) minDateStr = row.date;
    if (row.date > maxDateStr) maxDateStr = row.date;

    let key;
    if (mode === "daily") key = row.date;
    else if (mode === "weekly") key = getISOWeekInfo(row.date).key;
    else if (mode === "monthly") key = row.date.slice(0, 7);
    else key = row.date.slice(0, 4);

    totalsByKey[key] = (totalsByKey[key] || 0) + (Number(row.overtime) || 0);
    shiftsByKey[key] = (shiftsByKey[key] || 0) + 1;

    const entryType = row.entry_type || "work";
    if (entryType === "vacation") {
      vacationByKey[key] = (vacationByKey[key] || 0) + Number(row.day_fraction ?? 1);
    } else if (entryType === "holiday") {
      holidayByKey[key] = (holidayByKey[key] || 0) + Number(row.day_fraction ?? 1);
    }
  });

  const buckets = [];
  let rangeLabel = "";
  let canGoNext = offset < 0;

  if (mode === "daily") {
    const todayUtc = parseUTCDate(serverToday);
    const maxUtc = parseUTCDate(maxDateStr);
    const daysAhead = Math.round((maxUtc - todayUtc) / 86400000);
    const anchorEnd = daysAhead > 0 && daysAhead <= 31 ? maxUtc : todayUtc;

    const WINDOW_DAYS = 31;
    const windowEnd = new Date(anchorEnd);
    windowEnd.setUTCDate(windowEnd.getUTCDate() + offset * WINDOW_DAYS);

    const windowStart = new Date(windowEnd);
    windowStart.setUTCDate(windowStart.getUTCDate() - (WINDOW_DAYS - 1));

    const cursor = new Date(windowStart);
    while (cursor <= windowEnd) {
      const isoStr = cursor.toISOString().slice(0, 10);
      buckets.push({
        key: isoStr,
        label: formatDayLabel(isoStr),
        overtime: Number((totalsByKey[isoStr] || 0).toFixed(2)),
        vacationDays: Number((vacationByKey[isoStr] || 0).toFixed(1)),
        holidayDays: Number((holidayByKey[isoStr] || 0).toFixed(1)),
        shifts: shiftsByKey[isoStr] || 0,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    rangeLabel = `${formatDayLabel(windowStart.toISOString().slice(0, 10))} – ${formatDayLabel(
      windowEnd.toISOString().slice(0, 10)
    )}`;
    canGoNext = windowEnd < maxUtc;
  } else if (mode === "weekly") {
    const todayMonday = getISOWeekInfo(serverToday).monday;
    const maxMonday = getISOWeekInfo(maxDateStr).monday;
    const weeksAhead = Math.round((maxMonday - todayMonday) / (7 * 86400000));
    const anchorMonday = weeksAhead > 0 && weeksAhead <= 5 ? maxMonday : todayMonday;

    const WINDOW_WEEKS = 16;
    const windowEndMonday = new Date(anchorMonday.getTime() + offset * WINDOW_WEEKS * 7 * 86400000);
    const windowStartMonday = new Date(
      windowEndMonday.getTime() - (WINDOW_WEEKS - 1) * 7 * 86400000
    );

    let cursorMonday = new Date(windowStartMonday);
    while (cursorMonday <= windowEndMonday) {
      const isoStr = cursorMonday.toISOString().slice(0, 10);
      const info = getISOWeekInfo(isoStr);
      buckets.push({
        key: info.key,
        label: info.label,
        overtime: Number((totalsByKey[info.key] || 0).toFixed(2)),
        vacationDays: Number((vacationByKey[info.key] || 0).toFixed(1)),
        holidayDays: Number((holidayByKey[info.key] || 0).toFixed(1)),
        shifts: shiftsByKey[info.key] || 0,
      });
      cursorMonday = new Date(cursorMonday.getTime() + 7 * 86400000);
    }

    const startInfo = getISOWeekInfo(windowStartMonday.toISOString().slice(0, 10));
    const endInfo = getISOWeekInfo(windowEndMonday.toISOString().slice(0, 10));
    rangeLabel = `${startInfo.key.slice(5)} – ${endInfo.key.slice(5)}`;
    canGoNext = windowEndMonday < maxMonday;
    } else if (mode === "monthly") {
    const maxYear = Number(maxDateStr.slice(0, 4));
    const anchorYear = Number(serverToday.slice(0, 4));
    const baseYear = anchorYear + offset;

    for (let m = 1; m <= 12; m += 1) {
      const ym = `${baseYear}-${String(m).padStart(2, "0")}`;
      buckets.push({
        key: ym,
        label: formatMonthLabel(ym),
        overtime: Number((totalsByKey[ym] || 0).toFixed(2)),
        vacationDays: Number((vacationByKey[ym] || 0).toFixed(1)),
        holidayDays: Number((holidayByKey[ym] || 0).toFixed(1)),
        shifts: shiftsByKey[ym] || 0,
      });
    }
    rangeLabel = `${formatMonthLabel(`${baseYear}-01`)} – ${formatMonthLabel(`${baseYear}-12`)}`;
    canGoNext = baseYear < maxYear;
    } else {
    const maxYear = Number(maxDateStr.slice(0, 4));
    const anchorYear = Number(serverToday.slice(0, 4));
    const targetYear = anchorYear + offset;
    const yearStr = String(targetYear);

    buckets.push({
      key: yearStr,
      label: yearStr,
      overtime: Number((totalsByKey[yearStr] || 0).toFixed(2)),
      vacationDays: Number((vacationByKey[yearStr] || 0).toFixed(1)),
      holidayDays: Number((holidayByKey[yearStr] || 0).toFixed(1)),
      shifts: shiftsByKey[yearStr] || 0,
    });

    rangeLabel = yearStr;
    canGoNext = targetYear < maxYear;
  }

  return { buckets, rangeLabel, canGoNext };
}
