async function parseResponse(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { error: `Server error (${res.status}). Check container logs for details.` };
  }
}

async function sendJson(url, method, body = {}) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseResponse(res);
}

export const api = {
  getState: () => fetch("/api/state").then(parseResponse),
  startTimer: () => sendJson("/api/timer/start", "POST"),
  pauseTimer: (pause_type) => sendJson("/api/timer/pause", "POST", { pause_type }),
  resumeTimer: () => sendJson("/api/timer/resume", "POST"),
  stopTimer: (target_hours) => sendJson("/api/timer/stop", "POST", { target_hours }),
  createLog: (payload) => sendJson("/api/logs", "POST", payload),
  updateLog: (id, payload) => sendJson(`/api/logs/${id}`, "PUT", payload),
  deleteLog: (id) => fetch(`/api/logs/${id}`, { method: "DELETE" }).then(parseResponse),
  bulkDeleteLogs: (ids) => sendJson("/api/logs/bulk-delete", "POST", { ids }),
  saveSettings: (payload) => sendJson("/api/settings", "PUT", payload),
  syncHolidays: (payload) => sendJson("/api/holidays/sync", "POST", payload),
  listSnapshots: () => fetch("/api/snapshots").then(parseResponse),
  createSnapshot: () => sendJson("/api/snapshots", "POST"),
  restoreSnapshot: (filename) => sendJson("/api/snapshots/restore", "POST", { filename }),
  restoreDatabase: (formData) =>
    fetch("/api/restore", { method: "POST", body: formData }).then(parseResponse),
};
