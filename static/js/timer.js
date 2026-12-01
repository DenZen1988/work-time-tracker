import { formatDuration } from "./utils.js?v=22";

const BASE_TITLE = "Work Hours & Overtime";
let activeSession = null;
let timerSettings = {
  max_daily_hours: 10.0,
  break_nudges_enabled: true,
};
let tickerInterval = null;

function updateTargetProgress(netWorkSec) {
  const bar = document.getElementById("liveTargetBar");
  const pctLabel = document.getElementById("liveTargetPct");
  if (!bar || !pctLabel) return;

  const targetHours = parseFloat(document.getElementById("targetHours")?.value) || 8.0;
  const targetSec = targetHours * 3600;
  const rawPct = targetSec > 0 ? Math.round((netWorkSec / targetSec) * 100) : 0;
  const clampedPct = Math.min(100, Math.max(0, rawPct));

  bar.style.width = `${clampedPct}%`;
  bar.className = `h-full rounded-full transition-all duration-500 ${
    rawPct >= 100 ? "bg-emerald-500" : "bg-accent"
  }`;
  pctLabel.textContent = `${rawPct}%`;
}

function updateLiveNudges(netWorkSec, totalBreakSec) {
  const banner = document.getElementById("liveNudgeBanner");
  if (!banner) return;

  if (!activeSession || activeSession.paused_at) {
    banner.classList.add("hidden");
    return;
  }

  const maxHours = Number(timerSettings.max_daily_hours ?? 10);
  const maxSec = maxHours * 3600;
  const nudgesEnabled = timerSettings.break_nudges_enabled !== false;

  let message = null;
  let severity = "warn"; // "warn" | "danger"

  if (maxSec > 0 && netWorkSec >= maxSec) {
    message = `Daily limit reached (${maxHours}h). Consider stopping your shift.`;
    severity = "danger";
  } else if (maxSec > 1800 && netWorkSec >= maxSec - 1800) {
    const minsLeft = Math.max(1, Math.ceil((maxSec - netWorkSec) / 60));
    message = `Approaching ${maxHours}h daily limit (${minsLeft}m remaining).`;
    severity = "warn";
  } else if (nudgesEnabled && netWorkSec >= 9 * 3600 && totalBreakSec < 45 * 60) {
    const needed = Math.ceil(45 - totalBreakSec / 60);
    message = `9h+ worked: ${needed}m more break recommended (45m total).`;
    severity = "warn";
  } else if (nudgesEnabled && netWorkSec >= 6 * 3600 && totalBreakSec < 30 * 60) {
    const needed = Math.ceil(30 - totalBreakSec / 60);
    message = `6h+ worked: ${needed}m more break recommended (30m total).`;
    severity = "warn";
  }

  if (!message) {
    banner.classList.add("hidden");
    return;
  }

  banner.classList.remove("hidden");
  if (severity === "danger") {
    banner.className =
      "px-3 py-2 rounded-lg text-xs font-medium border flex items-center gap-2 bg-rose-500/15 text-rose-400 border-rose-500/30";
  } else {
    banner.className =
      "px-3 py-2 rounded-lg text-xs font-medium border flex items-center gap-2 bg-accent-soft text-accent-text border-accent-border";
  }
  banner.textContent = `⚠ ${message}`;
}

function updateTicker() {
  const liveClock = document.getElementById("liveClock");
  const liveBreakClock = document.getElementById("liveBreakClock");

  if (!activeSession) {
    liveClock.textContent = "00:00:00";
    liveBreakClock.textContent = "00:00:00";
    updateTargetProgress(0);
    updateLiveNudges(0, 0);
    document.title = BASE_TITLE;
    return;
  }

  const start = new Date(`${activeSession.date}T${activeSession.starttime}`);
  const now = new Date();
  const completedBreakSec = activeSession.break_seconds || activeSession.break_minutes * 60 || 0;

  if (activeSession.paused_at) {
    const pausedAt = new Date(activeSession.paused_at);
    const currentPauseSec = Math.max(0, (now - pausedAt) / 1000);
    const frozenWorkSec = Math.max(0, (pausedAt - start) / 1000 - completedBreakSec);
    const formattedWork = formatDuration(frozenWorkSec);

    liveClock.textContent = formattedWork;
    liveBreakClock.textContent = formatDuration(completedBreakSec + currentPauseSec);
    updateTargetProgress(frozenWorkSec);
    updateLiveNudges(frozenWorkSec, completedBreakSec + currentPauseSec);
    document.title = `${formattedWork} (Break) • ${BASE_TITLE}`;
  } else {
    const netWorkSec = Math.max(0, (now - start) / 1000 - completedBreakSec);
    const formattedWork = formatDuration(netWorkSec);

    liveClock.textContent = formattedWork;
    liveBreakClock.textContent = formatDuration(completedBreakSec);
    updateTargetProgress(netWorkSec);
    updateLiveNudges(netWorkSec, completedBreakSec);
    document.title = `${formattedWork} • ${BASE_TITLE}`;
  }
}

export function renderTimer(session, settings = null) {
  activeSession = session;
  if (settings) timerSettings = { ...timerSettings, ...settings };

  const btnStart = document.getElementById("btnStart");
  const btnPauseLunch = document.getElementById("btnPauseLunch");
  const btnPauseOther = document.getElementById("btnPauseOther");
  const btnResume = document.getElementById("btnResume");
  const btnStop = document.getElementById("btnStop");
  const liveMeta = document.getElementById("liveMeta");
  const statusBadge = document.getElementById("statusBadge");
  const breakClockWrapper = document.getElementById("breakClockWrapper");
  const liveClock = document.getElementById("liveClock");

  if (!activeSession) {
    btnStart.classList.remove("hidden");
    btnPauseLunch.classList.add("hidden");
    btnPauseOther.classList.add("hidden");
    btnResume.classList.add("hidden");
    btnStop.disabled = true;

    statusBadge.classList.add("hidden");
    breakClockWrapper.classList.add("hidden");
    liveClock.className = "text-4xl font-mono font-bold text-ink";
    liveMeta.textContent = "Not currently tracking";
    updateTargetProgress(0);
    updateLiveNudges(0, 0);
    document.title = BASE_TITLE;

    if (tickerInterval) {
      clearInterval(tickerInterval);
      tickerInterval = null;
    }
    liveClock.textContent = "00:00:00";
    return;
  }

  btnStart.classList.add("hidden");
  btnStop.disabled = false;

  const completedBreakSec = activeSession.break_seconds || activeSession.break_minutes * 60 || 0;
  breakClockWrapper.classList.toggle("hidden", !(completedBreakSec > 0 || activeSession.paused_at));

  if (activeSession.paused_at) {
    btnPauseLunch.classList.add("hidden");
    btnPauseOther.classList.add("hidden");
    btnResume.classList.remove("hidden");

    statusBadge.classList.remove("hidden");
    statusBadge.textContent = `On Break (${activeSession.pause_type})`;
    statusBadge.className =
      "px-2.5 py-0.5 text-xs font-semibold rounded-full bg-accent-soft text-accent-text border border-accent-border";
    liveClock.className = "text-4xl font-mono font-bold text-muted";
    liveMeta.textContent = `Started ${activeSession.starttime.slice(0, 5)} • Breaks: ${activeSession.break_minutes}m`;
  } else {
    btnPauseLunch.classList.remove("hidden");
    btnPauseOther.classList.remove("hidden");
    btnResume.classList.add("hidden");

    statusBadge.classList.remove("hidden");
    statusBadge.textContent = "Working";
    statusBadge.className =
      "px-2.5 py-0.5 text-xs font-semibold rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30";
    liveClock.className = "text-4xl font-mono font-bold text-ink";
    liveMeta.textContent = `Started ${activeSession.starttime.slice(0, 5)} • Breaks: ${activeSession.break_minutes}m`;
  }

  updateTicker();
  if (!tickerInterval) tickerInterval = setInterval(updateTicker, 1000);
}
