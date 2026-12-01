import os
import re
import sqlite3
import tempfile
import threading
import time
from datetime import datetime, date, timedelta
from flask import (
    Flask,
    render_template,
    request,
    jsonify,
    session,
    redirect,
    url_for,
    send_from_directory,
    send_file,
    after_this_request,
)
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("FLASK_SECRET_KEY", "change-me-to-a-random-secret")

DATA_DIR = os.environ.get("DATA_DIR", "/app/data")
BACKUP_DIR = os.path.join(DATA_DIR, "backups")
DB_PATH = os.path.join(DATA_DIR, "work_hours.db")
DEFAULT_TARGET_HOURS = float(os.environ.get("DAILY_TARGET_HOURS", 8.0))
DEFAULT_USERNAME = os.environ.get("DEFAULT_USERNAME", "admin")
DEFAULT_PASSWORD = os.environ.get("DEFAULT_PASSWORD", "admin")

VALID_ENTRY_TYPES = {"work", "comp_time", "vacation", "sick", "holiday"}

_auto_log_lock = threading.Lock()
_snapshot_lock = threading.Lock()


def get_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


# ---------------------------------------------------------------------------
# Public Holiday Engine (Germany & United States)
# ---------------------------------------------------------------------------

def _easter_sunday(year: int) -> date:
    """Anonymous Gregorian algorithm for Easter Sunday."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = ((h + l - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _nth_weekday_of_month(year: int, month: int, weekday: int, n: int) -> date:
    """weekday: Monday=0 .. Sunday=6, n: 1-based."""
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + (n - 1) * 7)


def _last_weekday_of_month(year: int, month: int, weekday: int) -> date:
    if month == 12:
        next_first = date(year + 1, 1, 1)
    else:
        next_first = date(year, month + 1, 1)
    last_day = next_first - timedelta(days=1)
    offset = (last_day.weekday() - weekday) % 7
    return last_day - timedelta(days=offset)


def _us_observed(dt: date) -> date:
    if dt.weekday() == 5:  # Saturday -> Friday
        return dt - timedelta(days=1)
    if dt.weekday() == 6:  # Sunday -> Monday
        return dt + timedelta(days=1)
    return dt


def get_public_holidays_for_year(country: str, region: str, year: int) -> list[tuple[str, str]]:
    """Returns sorted list of (YYYY-MM-DD, holiday_name) for DE or US."""
    country = (country or "").upper()
    region = (region or "").upper()
    results: dict[str, str] = {}

    if country == "DE":
        easter = _easter_sunday(year)
        # Nationwide German holidays
        results[date(year, 1, 1).isoformat()] = "Neujahr"
        results[(easter - timedelta(days=2)).isoformat()] = "Karfreitag"
        results[(easter + timedelta(days=1)).isoformat()] = "Ostermontag"
        results[date(year, 5, 1).isoformat()] = "Tag der Arbeit"
        results[(easter + timedelta(days=39)).isoformat()] = "Christi Himmelfahrt"
        results[(easter + timedelta(days=50)).isoformat()] = "Pfingstmontag"
        results[date(year, 10, 3).isoformat()] = "Tag der Deutschen Einheit"
        results[date(year, 12, 25).isoformat()] = "1. Weihnachtstag"
        results[date(year, 12, 26).isoformat()] = "2. Weihnachtstag"

        if region in {"BW", "BY", "ST"}:
            results[date(year, 1, 6).isoformat()] = "Heilige Drei Könige"
        if region in {"BE", "MV"}:
            results[date(year, 3, 8).isoformat()] = "Internationaler Frauentag"
        if region in {"BW", "BY", "HE", "NW", "RP", "SL"}:
            results[(easter + timedelta(days=60)).isoformat()] = "Fronleichnam"
        if region == "SL":
            results[date(year, 8, 15).isoformat()] = "Mariä Himmelfahrt"
        if region == "TH":
            results[date(year, 9, 20).isoformat()] = "Weltkindertag"
        if region in {"BB", "HB", "HH", "MV", "NI", "SN", "ST", "SH", "TH"}:
            results[date(year, 10, 31).isoformat()] = "Reformationstag"
        if region in {"BW", "BY", "NW", "RP", "SL"}:
            results[date(year, 11, 1).isoformat()] = "Allerheiligen"
        if region == "SN":
            # Wednesday before Nov 23
            nov23 = date(year, 11, 23)
            days_back = (nov23.weekday() - 2) % 7
            if days_back == 0:
                days_back = 7
            results[(nov23 - timedelta(days=days_back)).isoformat()] = "Buß- und Bettag"

    elif country == "US":
        # US Federal Holidays
        results[_us_observed(date(year, 1, 1)).isoformat()] = "New Year's Day"
        results[_nth_weekday_of_month(year, 1, 0, 3).isoformat()] = "Martin Luther King Jr. Day"
        results[_nth_weekday_of_month(year, 2, 0, 3).isoformat()] = "Presidents' Day"
        results[_last_weekday_of_month(year, 5, 0).isoformat()] = "Memorial Day"
        results[_us_observed(date(year, 6, 19)).isoformat()] = "Juneteenth"
        results[_us_observed(date(year, 7, 4)).isoformat()] = "Independence Day"
        results[_nth_weekday_of_month(year, 9, 0, 1).isoformat()] = "Labor Day"
        if region not in {"CA", "TX", "FL"}:
            results[_nth_weekday_of_month(year, 10, 0, 2).isoformat()] = "Columbus Day"
        results[_us_observed(date(year, 11, 11)).isoformat()] = "Veterans Day"
        thanksgiving = _nth_weekday_of_month(year, 11, 3, 4)
        results[thanksgiving.isoformat()] = "Thanksgiving Day"
        results[_us_observed(date(year, 12, 25)).isoformat()] = "Christmas Day"

        # Popular state holidays
        if region in {"CA", "TX", "FL", "WA", "MI", "MN"}:
            results[(thanksgiving + timedelta(days=1)).isoformat()] = "Day After Thanksgiving"
        if region == "CA":
            results[_us_observed(date(year, 3, 31)).isoformat()] = "César Chávez Day"
        if region in {"MA", "ME"}:
            results[_nth_weekday_of_month(year, 4, 0, 3).isoformat()] = "Patriots' Day"
        if region == "NY":
            nov1 = date(year, 11, 1)
            first_mon = nov1 + timedelta(days=(0 - nov1.weekday()) % 7)
            results[(first_mon + timedelta(days=1)).isoformat()] = "Election Day"
        if region == "TX":
            results[date(year, 3, 2).isoformat()] = "Texas Independence Day"

    return sorted(results.items())


def sync_public_holidays(conn: sqlite3.Connection, country: str, region: str, target_hours: float) -> int:
    """Inserts missing public holidays for the current year; returns count added."""
    country = (country or "").upper()
    if country not in {"DE", "US"}:
        return 0

    today = date.today()
    year_end = f"{today.year}-12-31"
    conn.execute(
        "DELETE FROM work_logs WHERE entry_type = 'holiday' AND date > ?",
        (year_end,),
    )

    added = 0
    for day_str, name in get_public_holidays_for_year(country, region, today.year):
        exists = conn.execute(
            "SELECT 1 FROM work_logs WHERE date = ? AND entry_type = 'holiday'",
            (day_str,),
        ).fetchone()
        if exists:
            continue

        conn.execute(
            """INSERT INTO work_logs
               (date, entry_type, day_fraction, starttime, endtime, breaks, break_minutes, overtime)
               VALUES (?, 'holiday', 1.0, '', '', ?, 0, 0.0)""",
            (day_str, name),
        )
        recalculate_date_work_logs(conn, day_str, target_hours)
        added += 1

    return added

# ---------------------------------------------------------------------------
# Overtime & Half-Day Recalculation
# ---------------------------------------------------------------------------

def calculate_overtime_hours(start_str: str, end_str: str, break_minutes: int, target_hours: float) -> float:
    fmt = "%H:%M:%S" if len(start_str.split(":")) == 3 else "%H:%M"
    fmt_end = "%H:%M:%S" if len(end_str.split(":")) == 3 else "%H:%M"
    t1 = datetime.strptime(start_str, fmt)
    t2 = datetime.strptime(end_str, fmt_end)

    worked_seconds = (t2 - t1).total_seconds()
    if worked_seconds < 0:
        worked_seconds += 24 * 3600

    net_hours = (worked_seconds / 3600.0) - (break_minutes / 60.0)
    return round(net_hours - target_hours, 2)


def recalculate_date_work_logs(conn: sqlite3.Connection, log_date: str, target_hours: float) -> None:
    """Adjusts work shift overtime on log_date if a half-day neutral absence is present."""
    absence_row = conn.execute(
        """SELECT COALESCE(SUM(day_fraction), 0.0) AS total_absence
           FROM work_logs
           WHERE date = ? AND entry_type IN ('vacation', 'sick', 'holiday')""",
        (log_date,),
    ).fetchone()
    absence_fraction = min(1.0, float(absence_row["total_absence"] or 0.0))

    work_rows = conn.execute(
        """SELECT id, starttime, endtime, break_minutes
           FROM work_logs
           WHERE date = ? AND entry_type = 'work'
           ORDER BY starttime ASC, id ASC""",
        (log_date,),
    ).fetchall()

    if not work_rows:
        return

    if absence_fraction > 0:
        effective_target = round(target_hours * (1.0 - absence_fraction), 4)
        for idx, row in enumerate(work_rows):
            row_target = effective_target if idx == 0 else 0.0
            new_ot = calculate_overtime_hours(
                row["starttime"], row["endtime"], int(row["break_minutes"] or 0), row_target
            )
            conn.execute("UPDATE work_logs SET overtime = ? WHERE id = ?", (new_ot, row["id"]))
    else:
        for row in work_rows:
            new_ot = calculate_overtime_hours(
                row["starttime"], row["endtime"], int(row["break_minutes"] or 0), target_hours
            )
            conn.execute("UPDATE work_logs SET overtime = ? WHERE id = ?", (new_ot, row["id"]))


# ---------------------------------------------------------------------------
# Rolling Local Snapshots
# ---------------------------------------------------------------------------

def create_snapshot_file(prefix: str = "auto", retention_count: int = 7) -> str | None:
    if not os.path.exists(DB_PATH):
        return None

    with _snapshot_lock:
        os.makedirs(BACKUP_DIR, exist_ok=True)
        now = datetime.now()
        if prefix == "auto":
            filename = f"auto_{now.strftime('%Y-%m-%d')}.db"
        else:
            filename = f"{prefix}_{now.strftime('%Y-%m-%d_%H%M%S')}.db"

        dest_path = os.path.join(BACKUP_DIR, filename)
        with sqlite3.connect(DB_PATH) as src, sqlite3.connect(dest_path) as dst:
            src.backup(dst)

        # Prune oldest snapshots beyond retention_count
        keep = max(1, int(retention_count or 7))
        all_files = sorted(
            [
                f
                for f in os.listdir(BACKUP_DIR)
                if f.endswith(".db") and os.path.isfile(os.path.join(BACKUP_DIR, f))
            ],
            key=lambda fn: os.path.getmtime(os.path.join(BACKUP_DIR, fn)),
            reverse=True,
        )
        for old_fn in all_files[keep:]:
            try:
                os.remove(os.path.join(BACKUP_DIR, old_fn))
            except OSError:
                pass

        return filename


def run_daily_snapshot_check():
    try:
        with get_db() as conn:
            settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
        if not settings or not settings["snapshots_enabled"]:
            return

        today_auto = os.path.join(BACKUP_DIR, f"auto_{date.today().isoformat()}.db")
        if not os.path.exists(today_auto):
            create_snapshot_file("auto", int(settings["snapshot_retention_count"] or 7))
    except Exception:
        pass


def list_snapshots() -> list[dict]:
    if not os.path.exists(BACKUP_DIR):
        return []
    items = []
    for fn in os.listdir(BACKUP_DIR):
        if not fn.endswith(".db"):
            continue
        full = os.path.join(BACKUP_DIR, fn)
        if not os.path.isfile(full):
            continue
        stat = os.stat(full)
        items.append({
            "filename": fn,
            "size_kb": round(stat.st_size / 1024, 1),
            "created_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M"),
        })
    items.sort(key=lambda x: x["created_at"], reverse=True)
    return items


# ---------------------------------------------------------------------------
# Database Initialization & Migrations
# ---------------------------------------------------------------------------

def init_db():
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS auth_user (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                username TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                must_change_credentials INTEGER NOT NULL DEFAULT 1
            )
        """)
        existing_user = conn.execute("SELECT id FROM auth_user WHERE id = 1").fetchone()
        if not existing_user:
            conn.execute(
                """INSERT INTO auth_user (id, username, password_hash, must_change_credentials)
                   VALUES (1, ?, ?, 1)""",
                (DEFAULT_USERNAME, generate_password_hash(DEFAULT_PASSWORD)),
            )

        conn.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                daily_target_hours REAL NOT NULL,
                default_lunch_minutes INTEGER NOT NULL,
                default_other_minutes INTEGER NOT NULL,
                annual_vacation_days REAL NOT NULL DEFAULT 30.0,
                vacation_carryover_days REAL NOT NULL DEFAULT 0.0,
                vacation_carryover_expiry TEXT NOT NULL DEFAULT '03-31',
                holiday_country TEXT NOT NULL DEFAULT '',
                holiday_region TEXT NOT NULL DEFAULT 'BW',
                max_daily_hours REAL NOT NULL DEFAULT 10.0,
                break_nudges_enabled INTEGER NOT NULL DEFAULT 1,
                snapshots_enabled INTEGER NOT NULL DEFAULT 1,
                snapshot_retention_count INTEGER NOT NULL DEFAULT 7,
                auto_log_enabled INTEGER NOT NULL DEFAULT 0,
                auto_log_start_time TEXT NOT NULL DEFAULT '09:00',
                auto_log_start_date TEXT
            )
        """)
        existing_settings = conn.execute("SELECT id FROM app_settings WHERE id = 1").fetchone()
        if not existing_settings:
            conn.execute(
                """INSERT INTO app_settings
                   (id, daily_target_hours, default_lunch_minutes, default_other_minutes,
                    annual_vacation_days, vacation_carryover_days, vacation_carryover_expiry,
                    holiday_country, holiday_region, max_daily_hours, break_nudges_enabled,
                    snapshots_enabled, snapshot_retention_count,
                    auto_log_enabled, auto_log_start_time, auto_log_start_date)
                   VALUES (1, ?, 30, 15, 30.0, 0.0, '03-31', '', 'BW', 10.0, 1, 1, 7, 0, '09:00', NULL)""",
                (DEFAULT_TARGET_HOURS,),
            )
        else:
            s_cols = {row["name"] for row in conn.execute("PRAGMA table_info(app_settings)").fetchall()}
            migrations = [
                ("annual_vacation_days", "REAL NOT NULL DEFAULT 30.0"),
                ("vacation_carryover_days", "REAL NOT NULL DEFAULT 0.0"),
                ("vacation_carryover_expiry", "TEXT NOT NULL DEFAULT '03-31'"),
                ("holiday_country", "TEXT NOT NULL DEFAULT ''"),
                ("holiday_region", "TEXT NOT NULL DEFAULT 'BW'"),
                ("max_daily_hours", "REAL NOT NULL DEFAULT 10.0"),
                ("break_nudges_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("snapshots_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("snapshot_retention_count", "INTEGER NOT NULL DEFAULT 7"),
                ("auto_log_enabled", "INTEGER NOT NULL DEFAULT 0"),
                ("auto_log_start_time", "TEXT NOT NULL DEFAULT '09:00'"),
                ("auto_log_start_date", "TEXT"),
            ]
            for col_name, col_def in migrations:
                if col_name not in s_cols:
                    conn.execute(f"ALTER TABLE app_settings ADD COLUMN {col_name} {col_def}")

        conn.execute("""
            CREATE TABLE IF NOT EXISTS auto_log_history (
                date TEXT PRIMARY KEY
            )
        """)

        conn.execute("""
            CREATE TABLE IF NOT EXISTS work_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                entry_type TEXT NOT NULL DEFAULT 'work',
                day_fraction REAL NOT NULL DEFAULT 1.0,
                starttime TEXT NOT NULL,
                endtime TEXT NOT NULL,
                breaks TEXT NOT NULL,
                break_minutes INTEGER NOT NULL DEFAULT 0,
                overtime REAL NOT NULL
            )
        """)
        log_cols = {row["name"] for row in conn.execute("PRAGMA table_info(work_logs)").fetchall()}
        if "entry_type" not in log_cols:
            conn.execute("ALTER TABLE work_logs ADD COLUMN entry_type TEXT NOT NULL DEFAULT 'work'")
        if "day_fraction" not in log_cols:
            conn.execute("ALTER TABLE work_logs ADD COLUMN day_fraction REAL NOT NULL DEFAULT 1.0")

        affected_dates = [
            row["date"]
            for row in conn.execute(
                """SELECT DISTINCT date FROM work_logs
                   WHERE entry_type IN ('vacation', 'sick', 'holiday')
                     AND day_fraction = 0.5
                     AND overtime != 0"""
            ).fetchall()
        ]
        if affected_dates:
            conn.execute(
                """UPDATE work_logs SET overtime = 0.0
                   WHERE entry_type IN ('vacation', 'sick', 'holiday')
                     AND day_fraction = 0.5"""
            )
            s_row = conn.execute("SELECT daily_target_hours FROM app_settings WHERE id = 1").fetchone()
            base_target = float(s_row["daily_target_hours"]) if s_row else DEFAULT_TARGET_HOURS
            for d_str in affected_dates:
                recalculate_date_work_logs(conn, d_str, base_target)

        conn.execute("""
            CREATE TABLE IF NOT EXISTS active_timer (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                date TEXT NOT NULL,
                starttime TEXT NOT NULL,
                breaks TEXT NOT NULL DEFAULT 'none',
                break_minutes INTEGER NOT NULL DEFAULT 0,
                break_seconds INTEGER NOT NULL DEFAULT 0,
                paused_at TEXT,
                pause_type TEXT
            )
        """)
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(active_timer)").fetchall()}
        if "break_seconds" not in cols:
            conn.execute("ALTER TABLE active_timer ADD COLUMN break_seconds INTEGER NOT NULL DEFAULT 0")
        if "paused_at" not in cols:
            conn.execute("ALTER TABLE active_timer ADD COLUMN paused_at TEXT")
        if "pause_type" not in cols:
            conn.execute("ALTER TABLE active_timer ADD COLUMN pause_type TEXT")

        conn.execute(
            "DELETE FROM work_logs WHERE entry_type = 'holiday' AND date > ?",
            (f"{date.today().year}-12-31",),
        )

def normalize_log_payload(data: dict) -> tuple[dict | None, str | None]:
    entry_type = (data.get("entry_type") or "work").strip()
    if entry_type not in VALID_ENTRY_TYPES:
        return None, "Invalid entry type"

    log_date = (data.get("date") or date.today().isoformat()).strip()
    raw_target = data.get("target_hours")
    target_hours = float(raw_target) if raw_target is not None else DEFAULT_TARGET_HOURS

    try:
        raw_fraction = data.get("day_fraction")
        day_fraction = float(raw_fraction) if raw_fraction is not None else 1.0
    except (TypeError, ValueError):
        return None, "Invalid day duration"

    if day_fraction not in (0.5, 1.0):
        return None, "Duration must be Full Day (1.0) or Half Day (0.5)"

    if entry_type == "work":
        day_fraction = 1.0
        starttime = (data.get("starttime") or "").strip()
        endtime = (data.get("endtime") or "").strip()
        if not starttime or not endtime:
            return None, "Start time and end time are required for work shifts"
        breaks = (data.get("breaks") or "none").strip() or "none"
        break_minutes = int(data.get("break_minutes") or 0)
        overtime = calculate_overtime_hours(starttime, endtime, break_minutes, target_hours)
    elif entry_type == "comp_time":
        starttime = ""
        endtime = ""
        breaks = "none"
        break_minutes = 0
        overtime = round(-target_hours * day_fraction, 2)
    else:
        starttime = ""
        endtime = ""
        breaks = (data.get("breaks") or "none").strip() or "none"
        break_minutes = 0
        overtime = 0.0

    return {
        "date": log_date,
        "entry_type": entry_type,
        "day_fraction": day_fraction,
        "starttime": starttime,
        "endtime": endtime,
        "breaks": breaks,
        "break_minutes": break_minutes,
        "overtime": overtime,
        "target_hours": target_hours,
    }, None


def run_auto_log_check():
    """Auto-logs unlogged weekdays once the shift end time has passed."""
    with _auto_log_lock:
        try:
            with get_db() as conn:
                settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
                if not settings or not settings["auto_log_enabled"]:
                    return

                now = datetime.now()
                today = now.date()

                start_date_str = settings["auto_log_start_date"] or today.isoformat()
                try:
                    cursor_date = date.fromisoformat(start_date_str)
                except ValueError:
                    cursor_date = today

                earliest_allowed = today - timedelta(days=31)
                if cursor_date < earliest_allowed:
                    cursor_date = earliest_allowed

                start_time_str = settings["auto_log_start_time"] or "09:00"
                target_hours = float(settings["daily_target_hours"])
                lunch_minutes = int(settings["default_lunch_minutes"])
                total_shift_minutes = int(round(target_hours * 60)) + lunch_minutes

                active = conn.execute("SELECT date FROM active_timer WHERE id = 1").fetchone()
                active_date = active["date"] if active else None

                while cursor_date <= today:
                    if cursor_date.weekday() < 5:
                        day_str = cursor_date.isoformat()
                        start_dt = datetime.strptime(f"{day_str} {start_time_str}", "%Y-%m-%d %H:%M")
                        end_dt = start_dt + timedelta(minutes=total_shift_minutes)

                        if end_dt.date() > start_dt.date():
                            end_dt = start_dt.replace(hour=23, minute=59)

                        if now >= end_dt:
                            already_processed = conn.execute(
                                "SELECT 1 FROM auto_log_history WHERE date = ?", (day_str,)
                            ).fetchone()
                            has_existing_log = conn.execute(
                                "SELECT 1 FROM work_logs WHERE date = ?", (day_str,)
                            ).fetchone()

                            if not already_processed and not has_existing_log and active_date != day_str:
                                end_time_str = end_dt.strftime("%H:%M")
                                break_kind = "lunch" if lunch_minutes > 0 else "none"
                                breaks_label = f"(auto-logged) {break_kind}"
                                overtime = calculate_overtime_hours(
                                    start_time_str, end_time_str, lunch_minutes, target_hours
                                )
                                conn.execute(
                                    """INSERT INTO work_logs
                                       (date, entry_type, day_fraction, starttime, endtime, breaks, break_minutes, overtime)
                                       VALUES (?, 'work', 1.0, ?, ?, ?, ?, ?)""",
                                    (day_str, start_time_str, end_time_str, breaks_label, lunch_minutes, overtime),
                                )
                                conn.execute(
                                    "INSERT OR IGNORE INTO auto_log_history (date) VALUES (?)",
                                    (day_str,),
                                )

                    cursor_date += timedelta(days=1)
        except Exception:
            pass


def _background_worker():
    while True:
        time.sleep(60)
        run_auto_log_check()
        run_daily_snapshot_check()


@app.before_request
def enforce_auth():
    if request.endpoint in {"login", "static", "manifest", "service_worker"}:
        return None

    if not session.get("authenticated"):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Unauthorized"}), 401
        return redirect(url_for("login"))

    if session.get("must_change") and request.endpoint not in {"change_credentials", "logout"}:
        if request.path.startswith("/api/"):
            return jsonify({"error": "Credential change required"}), 403
        return redirect(url_for("change_credentials"))

    return None


@app.route("/manifest.json")
def manifest():
    return send_from_directory("static", "manifest.json", mimetype="application/manifest+json")


@app.route("/sw.js")
def service_worker():
    return send_from_directory("static", "sw.js", mimetype="application/javascript")


@app.route("/login", methods=["GET", "POST"])
def login():
    if session.get("authenticated"):
        if session.get("must_change"):
            return redirect(url_for("change_credentials"))
        return redirect(url_for("index"))

    error = None
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")

        with get_db() as conn:
            user = conn.execute("SELECT * FROM auth_user WHERE id = 1").fetchone()

        if user and username == user["username"] and check_password_hash(user["password_hash"], password):
            session["authenticated"] = True
            session["must_change"] = bool(user["must_change_credentials"])
            session.permanent = True

            if session["must_change"]:
                return redirect(url_for("change_credentials"))
            return redirect(url_for("index"))

        error = "Invalid username or password."

    return render_template("login.html", error=error)


@app.route("/change-credentials", methods=["GET", "POST"])
def change_credentials():
    if not session.get("authenticated"):
        return redirect(url_for("login"))

    with get_db() as conn:
        user = conn.execute("SELECT * FROM auth_user WHERE id = 1").fetchone()

    forced = bool(session.get("must_change"))
    error = None

    if request.method == "POST":
        current_password = request.form.get("current_password", "")
        new_username = request.form.get("username", "").strip()
        new_password = request.form.get("password", "")
        confirm_password = request.form.get("confirm_password", "")

        if not forced and not check_password_hash(user["password_hash"], current_password):
            error = "Current password is incorrect."
        elif len(new_username) < 3:
            error = "Username must be at least 3 characters long."
        elif len(new_password) < 6:
            error = "New password must be at least 6 characters long."
        elif new_password != confirm_password:
            error = "New passwords do not match."
        elif new_password == DEFAULT_PASSWORD:
            error = "New password cannot be the default password."
        else:
            with get_db() as conn:
                conn.execute(
                    """UPDATE auth_user
                       SET username = ?, password_hash = ?, must_change_credentials = 0
                       WHERE id = 1""",
                    (new_username, generate_password_hash(new_password)),
                )
            session["must_change"] = False
            return redirect(url_for("index"))

    return render_template(
        "change_credentials.html",
        current_username=user["username"],
        forced=forced,
        error=error,
    )


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


def append_break_label(current_breaks: str, new_type: str) -> str:
    if not current_breaks or current_breaks == "none":
        return new_type
    existing = [b.strip() for b in current_breaks.split(",")]
    if new_type not in existing:
        existing.append(new_type)
    return ", ".join(existing)


def finalize_ongoing_pause(active_row: sqlite3.Row, now: datetime) -> tuple[str, int, int]:
    breaks = active_row["breaks"]
    break_seconds = active_row["break_seconds"] or (active_row["break_minutes"] * 60)

    if active_row["paused_at"]:
        paused_dt = datetime.fromisoformat(active_row["paused_at"])
        elapsed_pause = max(0, int((now - paused_dt).total_seconds()))
        break_seconds += elapsed_pause
        pause_type = active_row["pause_type"] or "other"
        breaks = append_break_label(breaks, pause_type)

    break_minutes = round(break_seconds / 60)
    return breaks, break_seconds, break_minutes


@app.route("/")
def index():
    with get_db() as conn:
        settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
    target = settings["daily_target_hours"] if settings else DEFAULT_TARGET_HOURS
    return render_template("index.html", default_target=target, view_mode="daily")


@app.route("/overview")
def overview():
    with get_db() as conn:
        settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
    target = settings["daily_target_hours"] if settings else DEFAULT_TARGET_HOURS
    return render_template("index.html", default_target=target, view_mode="full")


@app.route("/api/state", methods=["GET"])
def get_state():
    run_auto_log_check()
    run_daily_snapshot_check()
    with get_db() as conn:
        active = conn.execute("SELECT * FROM active_timer WHERE id = 1").fetchone()
        logs = conn.execute(
            "SELECT * FROM work_logs ORDER BY date DESC, starttime DESC, id DESC"
        ).fetchall()
        settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()

    logs_list = [dict(row) for row in logs]
    total_overtime = round(sum(row["overtime"] for row in logs_list), 2)

    settings_dict = (
        {
            "daily_target_hours": settings["daily_target_hours"],
            "default_lunch_minutes": settings["default_lunch_minutes"],
            "default_other_minutes": settings["default_other_minutes"],
            "annual_vacation_days": settings["annual_vacation_days"],
            "vacation_carryover_days": settings["vacation_carryover_days"],
            "vacation_carryover_expiry": settings["vacation_carryover_expiry"] or "",
            "holiday_country": settings["holiday_country"] or "",
            "holiday_region": settings["holiday_region"] or "BW",
            "max_daily_hours": settings["max_daily_hours"],
            "break_nudges_enabled": bool(settings["break_nudges_enabled"]),
            "snapshots_enabled": bool(settings["snapshots_enabled"]),
            "snapshot_retention_count": settings["snapshot_retention_count"],
            "auto_log_enabled": bool(settings["auto_log_enabled"]),
            "auto_log_start_time": settings["auto_log_start_time"] or "09:00",
        }
        if settings
        else {
            "daily_target_hours": DEFAULT_TARGET_HOURS,
            "default_lunch_minutes": 30,
            "default_other_minutes": 15,
            "annual_vacation_days": 30.0,
            "vacation_carryover_days": 0.0,
            "vacation_carryover_expiry": "03-31",
            "holiday_country": "",
            "holiday_region": "BW",
            "max_daily_hours": 10.0,
            "break_nudges_enabled": True,
            "snapshots_enabled": True,
            "snapshot_retention_count": 7,
            "auto_log_enabled": False,
            "auto_log_start_time": "09:00",
        }
    )

    return jsonify({
        "active": dict(active) if active else None,
        "logs": logs_list,
        "total_overtime": total_overtime,
        "server_today": date.today().isoformat(),
        "settings": settings_dict,
    })


@app.route("/api/settings", methods=["PUT"])
def update_settings():
    data = request.json or {}
    try:
        daily_target = float(data.get("daily_target_hours", DEFAULT_TARGET_HOURS))
        lunch_minutes = int(data.get("default_lunch_minutes", 30))
        other_minutes = int(data.get("default_other_minutes", 15))
        vacation_days = float(data.get("annual_vacation_days", 30.0))
        carryover_days = float(data.get("vacation_carryover_days", 0.0))
        max_daily_hours = float(data.get("max_daily_hours", 10.0))
        retention_count = int(data.get("snapshot_retention_count", 7))
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid numeric values"}), 400

    if (
        daily_target < 0
        or lunch_minutes < 0
        or other_minutes < 0
        or vacation_days < 0
        or carryover_days < 0
        or max_daily_hours <= 0
        or retention_count < 1
    ):
        return jsonify({"error": "Numeric settings must be valid non-negative numbers"}), 400

    carryover_expiry = str(data.get("vacation_carryover_expiry") or "").strip()
    if carryover_expiry:
        if not re.match(r"^\d{2}-\d{2}$", carryover_expiry):
            return jsonify({"error": "Carryover expiry must be MM-DD (e.g. 03-31) or blank"}), 400
        try:
            date.fromisoformat(f"2026-{carryover_expiry}")
        except ValueError:
            return jsonify({"error": "Invalid carryover expiry month/day"}), 400

    holiday_country = str(data.get("holiday_country") or "").strip().upper()
    if holiday_country not in {"", "DE", "US"}:
        return jsonify({"error": "Unsupported holiday country"}), 400
    holiday_region = str(data.get("holiday_region") or "").strip().upper()

    break_nudges_enabled = bool(data.get("break_nudges_enabled", True))
    snapshots_enabled = bool(data.get("snapshots_enabled", True))
    auto_log_enabled = bool(data.get("auto_log_enabled", False))
    auto_log_start_time = str(data.get("auto_log_start_time") or "09:00").strip()
    try:
        datetime.strptime(auto_log_start_time, "%H:%M")
    except ValueError:
        return jsonify({"error": "Invalid auto-log start time (expected HH:MM)"}), 400

    holidays_added = 0
    with get_db() as conn:
        current = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
        was_enabled = bool(current["auto_log_enabled"]) if current else False
        start_date = current["auto_log_start_date"] if current else None

        if auto_log_enabled and (not was_enabled or not start_date):
            start_date = date.today().isoformat()
        elif not auto_log_enabled:
            start_date = None

        conn.execute(
            """UPDATE app_settings
               SET daily_target_hours = ?,
                   default_lunch_minutes = ?,
                   default_other_minutes = ?,
                   annual_vacation_days = ?,
                   vacation_carryover_days = ?,
                   vacation_carryover_expiry = ?,
                   holiday_country = ?,
                   holiday_region = ?,
                   max_daily_hours = ?,
                   break_nudges_enabled = ?,
                   snapshots_enabled = ?,
                   snapshot_retention_count = ?,
                   auto_log_enabled = ?,
                   auto_log_start_time = ?,
                   auto_log_start_date = ?
               WHERE id = 1""",
            (
                daily_target,
                lunch_minutes,
                other_minutes,
                vacation_days,
                carryover_days,
                carryover_expiry,
                holiday_country,
                holiday_region,
                max_daily_hours,
                1 if break_nudges_enabled else 0,
                1 if snapshots_enabled else 0,
                retention_count,
                1 if auto_log_enabled else 0,
                auto_log_start_time,
                start_date,
            ),
        )

        if holiday_country:
            holidays_added = sync_public_holidays(conn, holiday_country, holiday_region, daily_target)

    if auto_log_enabled:
        run_auto_log_check()
    if snapshots_enabled:
        run_daily_snapshot_check()

    return jsonify({
        "status": "updated",
        "holidays_added": holidays_added,
    })


@app.route("/api/holidays/sync", methods=["POST"])
def trigger_holiday_sync():
    data = request.json or {}
    with get_db() as conn:
        settings = conn.execute("SELECT * FROM app_settings WHERE id = 1").fetchone()
        country = (data.get("holiday_country") or (settings["holiday_country"] if settings else "")).strip().upper()
        region = (data.get("holiday_region") or (settings["holiday_region"] if settings else "")).strip().upper()
        target_hours = float(settings["daily_target_hours"]) if settings else DEFAULT_TARGET_HOURS

        if country not in {"DE", "US"}:
            return jsonify({"error": "Select Germany or United States first"}), 400

        added = sync_public_holidays(conn, country, region, target_hours)

    return jsonify({"status": "synced", "holidays_added": added})


@app.route("/api/snapshots", methods=["GET"])
def api_list_snapshots():
    return jsonify({"snapshots": list_snapshots()})


@app.route("/api/snapshots", methods=["POST"])
def api_create_snapshot():
    with get_db() as conn:
        settings = conn.execute("SELECT snapshot_retention_count FROM app_settings WHERE id = 1").fetchone()
    retention = int(settings["snapshot_retention_count"]) if settings else 7
    fn = create_snapshot_file("manual", retention)
    if not fn:
        return jsonify({"error": "Database file not found"}), 404
    return jsonify({"status": "created", "filename": fn, "snapshots": list_snapshots()})


@app.route("/api/snapshots/restore", methods=["POST"])
def api_restore_snapshot():
    data = request.json or {}
    filename = os.path.basename(str(data.get("filename") or "").strip())
    if not filename or not filename.endswith(".db"):
        return jsonify({"error": "Invalid snapshot filename"}), 400

    snap_path = os.path.join(BACKUP_DIR, filename)
    if not os.path.isfile(snap_path):
        return jsonify({"error": "Snapshot file not found"}), 404

    with get_db() as conn:
        settings = conn.execute("SELECT snapshot_retention_count FROM app_settings WHERE id = 1").fetchone()
    retention = int(settings["snapshot_retention_count"]) if settings else 7
    create_snapshot_file("pre_restore", retention)

    os.makedirs(DATA_DIR, exist_ok=True)
    tmp_fd, tmp_path = tempfile.mkstemp(dir=DATA_DIR, suffix=".db")
    os.close(tmp_fd)
    try:
        with sqlite3.connect(snap_path) as src, sqlite3.connect(tmp_path) as dst:
            src.backup(dst)
        os.replace(tmp_path, DB_PATH)
        init_db()
    except sqlite3.DatabaseError:
        return jsonify({"error": "Snapshot is corrupted"}), 400
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass

    return jsonify({"status": "restored"})


@app.route("/api/backup", methods=["GET"])
def download_backup():
    if not os.path.exists(DB_PATH):
        return jsonify({"error": "Database file not found"}), 404

    tmp_fd, tmp_path = tempfile.mkstemp(suffix=".db")
    os.close(tmp_fd)

    with sqlite3.connect(DB_PATH) as src, sqlite3.connect(tmp_path) as dst:
        src.backup(dst)

    @after_this_request
    def cleanup_temp(response):
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        return response

    filename = f"work_hours_backup_{date.today().isoformat()}.db"
    return send_file(
        tmp_path,
        as_attachment=True,
        download_name=filename,
        mimetype="application/x-sqlite3",
    )


@app.route("/api/restore", methods=["POST"])
def restore_backup():
    uploaded = request.files.get("file")
    if not uploaded or not uploaded.filename:
        return jsonify({"error": "Please select a .db backup file"}), 400

    create_snapshot_file("pre_restore", 7)

    os.makedirs(DATA_DIR, exist_ok=True)
    tmp_fd, tmp_path = tempfile.mkstemp(dir=DATA_DIR, suffix=".db")
    os.close(tmp_fd)

    try:
        uploaded.save(tmp_path)

        with open(tmp_path, "rb") as f:
            header = f.read(16)
        if header != b"SQLite format 3\x00":
            return jsonify({"error": "Invalid file: not a valid SQLite 3 database"}), 400

        with sqlite3.connect(tmp_path) as check_conn:
            tables = {
                row[0]
                for row in check_conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
        if "work_logs" not in tables:
            return jsonify({"error": "Invalid backup: missing work_logs table"}), 400

        os.replace(tmp_path, DB_PATH)
        init_db()
    except sqlite3.DatabaseError:
        return jsonify({"error": "Corrupted or unreadable SQLite database"}), 400
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass

    return jsonify({"status": "restored"})


@app.route("/api/timer/start", methods=["POST"])
def start_timer():
    now = datetime.now()
    today_str = now.strftime("%Y-%m-%d")
    time_str = now.strftime("%H:%M:%S")

    with get_db() as conn:
        existing = conn.execute("SELECT id FROM active_timer WHERE id = 1").fetchone()
        if existing:
            return jsonify({"error": "Timer is already running"}), 400
        conn.execute(
            """INSERT INTO active_timer
               (id, date, starttime, breaks, break_minutes, break_seconds, paused_at, pause_type)
               VALUES (1, ?, ?, 'none', 0, 0, NULL, NULL)""",
            (today_str, time_str),
        )
    return jsonify({"status": "started", "date": today_str, "starttime": time_str})


@app.route("/api/timer/pause", methods=["POST"])
def pause_timer():
    data = request.json or {}
    pause_type = data.get("pause_type", "lunch")
    now_iso = datetime.now().isoformat(timespec="seconds")

    with get_db() as conn:
        active = conn.execute("SELECT * FROM active_timer WHERE id = 1").fetchone()
        if not active:
            return jsonify({"error": "No active timer"}), 400
        if active["paused_at"]:
            return jsonify({"error": "Timer is already paused"}), 400

        conn.execute(
            "UPDATE active_timer SET paused_at = ?, pause_type = ? WHERE id = 1",
            (now_iso, pause_type),
        )
    return jsonify({"status": "paused", "paused_at": now_iso, "pause_type": pause_type})


@app.route("/api/timer/resume", methods=["POST"])
def resume_timer():
    now = datetime.now()

    with get_db() as conn:
        active = conn.execute("SELECT * FROM active_timer WHERE id = 1").fetchone()
        if not active:
            return jsonify({"error": "No active timer"}), 400
        if not active["paused_at"]:
            return jsonify({"error": "Timer is not paused"}), 400

        breaks, break_seconds, break_minutes = finalize_ongoing_pause(active, now)
        conn.execute(
            """UPDATE active_timer
               SET breaks = ?, break_seconds = ?, break_minutes = ?, paused_at = NULL, pause_type = NULL
               WHERE id = 1""",
            (breaks, break_seconds, break_minutes),
        )
    return jsonify({"status": "resumed", "breaks": breaks, "break_minutes": break_minutes})


@app.route("/api/timer/stop", methods=["POST"])
def stop_timer():
    data = request.json or {}
    target_hours = float(data.get("target_hours", DEFAULT_TARGET_HOURS))
    now = datetime.now()
    end_str = now.strftime("%H:%M:%S")

    with get_db() as conn:
        active = conn.execute("SELECT * FROM active_timer WHERE id = 1").fetchone()
        if not active:
            return jsonify({"error": "No active timer"}), 400

        breaks, _, break_minutes = finalize_ongoing_pause(active, now)
        overtime = calculate_overtime_hours(
            active["starttime"], end_str, break_minutes, target_hours
        )
        cursor = conn.execute(
            """INSERT INTO work_logs (date, entry_type, day_fraction, starttime, endtime, breaks, break_minutes, overtime)
               VALUES (?, 'work', 1.0, ?, ?, ?, ?, ?)""",
            (active["date"], active["starttime"], end_str, breaks, break_minutes, overtime),
        )
        new_id = cursor.lastrowid
        conn.execute("DELETE FROM active_timer WHERE id = 1")
        recalculate_date_work_logs(conn, active["date"], target_hours)
        updated_row = conn.execute("SELECT overtime FROM work_logs WHERE id = ?", (new_id,)).fetchone()
        final_ot = updated_row["overtime"] if updated_row else overtime

    return jsonify({"status": "stopped", "overtime": final_ot})


@app.route("/api/logs", methods=["POST"])
def add_manual_log():
    data = request.json or {}
    normalized, error = normalize_log_payload(data)
    if error:
        return jsonify({"error": error}), 400

    entry_type = normalized["entry_type"]
    day_fraction = normalized["day_fraction"]
    target_hours = normalized["target_hours"]
    start_str = normalized["date"]
    end_str = (data.get("end_date") or start_str).strip() if day_fraction == 1.0 else start_str

    if entry_type == "vacation":
        try:
            start_dt = date.fromisoformat(start_str)
            end_dt = date.fromisoformat(end_str)
        except ValueError:
            return jsonify({"error": "Invalid start or end date"}), 400

        if end_dt < start_dt:
            return jsonify({"error": "End date cannot be before start date"}), 400
        if (end_dt - start_dt).days > 366:
            return jsonify({"error": "Date range cannot exceed 366 days"}), 400

        is_single_day = start_dt == end_dt
        target_dates = []
        cursor = start_dt
        while cursor <= end_dt:
            if is_single_day or cursor.weekday() < 5:
                target_dates.append(cursor.isoformat())
            cursor += timedelta(days=1)

        if not target_dates:
            return jsonify({"error": "Selected range contains no weekdays"}), 400

        inserted = 0
        with get_db() as conn:
            for day_str in target_dates:
                already_vacation = conn.execute(
                    "SELECT 1 FROM work_logs WHERE date = ? AND entry_type = 'vacation'",
                    (day_str,),
                ).fetchone()
                if already_vacation:
                    continue

                conn.execute(
                    """INSERT INTO work_logs
                       (date, entry_type, day_fraction, starttime, endtime, breaks, break_minutes, overtime)
                       VALUES (?, 'vacation', ?, '', '', 'none', 0, 0.0)""",
                    (day_str, day_fraction),
                )
                recalculate_date_work_logs(conn, day_str, target_hours)
                inserted += 1

        if inserted == 0:
            return jsonify({"error": "Vacation is already logged for those dates"}), 400

        return jsonify({
            "status": "created",
            "overtime": 0.0,
            "days_logged": round(inserted * day_fraction, 1),
        })

    with get_db() as conn:
        cursor = conn.execute(
            """INSERT INTO work_logs
               (date, entry_type, day_fraction, starttime, endtime, breaks, break_minutes, overtime)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                normalized["date"],
                normalized["entry_type"],
                day_fraction,
                normalized["starttime"],
                normalized["endtime"],
                normalized["breaks"],
                normalized["break_minutes"],
                normalized["overtime"],
            ),
        )
        new_id = cursor.lastrowid
        recalculate_date_work_logs(conn, normalized["date"], target_hours)
        updated_row = conn.execute("SELECT overtime FROM work_logs WHERE id = ?", (new_id,)).fetchone()
        final_ot = updated_row["overtime"] if updated_row else normalized["overtime"]

    return jsonify({
        "status": "created",
        "overtime": final_ot,
        "days_logged": day_fraction,
    })


@app.route("/api/logs/<int:log_id>", methods=["PUT"])
def update_log(log_id):
    normalized, error = normalize_log_payload(request.json or {})
    if error:
        return jsonify({"error": error}), 400

    with get_db() as conn:
        existing = conn.execute("SELECT date FROM work_logs WHERE id = ?", (log_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Entry not found"}), 404

        old_date = existing["date"]
        conn.execute(
            """UPDATE work_logs
               SET date = ?, entry_type = ?, day_fraction = ?, starttime = ?, endtime = ?,
                   breaks = ?, break_minutes = ?, overtime = ?
               WHERE id = ?""",
            (
                normalized["date"],
                normalized["entry_type"],
                normalized["day_fraction"],
                normalized["starttime"],
                normalized["endtime"],
                normalized["breaks"],
                normalized["break_minutes"],
                normalized["overtime"],
                log_id,
            ),
        )
        recalculate_date_work_logs(conn, old_date, normalized["target_hours"])
        if normalized["date"] != old_date:
            recalculate_date_work_logs(conn, normalized["date"], normalized["target_hours"])

        updated_row = conn.execute("SELECT overtime FROM work_logs WHERE id = ?", (log_id,)).fetchone()
        final_ot = updated_row["overtime"] if updated_row else normalized["overtime"]

    return jsonify({"status": "updated", "overtime": final_ot})


@app.route("/api/logs/<int:log_id>", methods=["DELETE"])
def delete_log(log_id):
    with get_db() as conn:
        existing = conn.execute("SELECT date FROM work_logs WHERE id = ?", (log_id,)).fetchone()
        conn.execute("DELETE FROM work_logs WHERE id = ?", (log_id,))
        if existing:
            s_row = conn.execute("SELECT daily_target_hours FROM app_settings WHERE id = 1").fetchone()
            base_target = float(s_row["daily_target_hours"]) if s_row else DEFAULT_TARGET_HOURS
            recalculate_date_work_logs(conn, existing["date"], base_target)
    return jsonify({"status": "deleted"})


@app.route("/api/logs/bulk-delete", methods=["POST"])
def bulk_delete_logs():
    data = request.json or {}
    raw_ids = data.get("ids")
    if not isinstance(raw_ids, list) or not raw_ids:
        return jsonify({"error": "No entries selected"}), 400

    try:
        ids = [int(i) for i in raw_ids]
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid entry IDs"}), 400

    placeholders = ",".join("?" for _ in ids)
    with get_db() as conn:
        affected_dates = {
            row["date"]
            for row in conn.execute(
                f"SELECT DISTINCT date FROM work_logs WHERE id IN ({placeholders})", ids
            ).fetchall()
        }
        cursor = conn.execute(f"DELETE FROM work_logs WHERE id IN ({placeholders})", ids)
        if affected_dates:
            s_row = conn.execute("SELECT daily_target_hours FROM app_settings WHERE id = 1").fetchone()
            base_target = float(s_row["daily_target_hours"]) if s_row else DEFAULT_TARGET_HOURS
            for d_str in affected_dates:
                recalculate_date_work_logs(conn, d_str, base_target)

    return jsonify({"status": "deleted", "deleted_count": cursor.rowcount})


init_db()
run_auto_log_check()
run_daily_snapshot_check()
threading.Thread(target=_background_worker, daemon=True).start()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)
