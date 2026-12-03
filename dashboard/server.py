"""
Multi-Student Real-Time Web Dashboard & USB Serial Bridge for the
ESP32 Wearable Student Safety Device.

Supports many concurrent students across phones, laptops, and ESP32 units:
  - Each student device/browser identifies via X-Client-Id (or ?client_id= on /ws)
    and maintains an isolated profile, GPS stream, panic button state machine, and buzzer.
  - A central Admin Console (password-protected, 30-min HMAC session) receives ALL
    students' emergency alerts, live GPS locations, connected student roster, and logs.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import sqlite3
import subprocess
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from pydantic import BaseModel

try:
    import psycopg
    from psycopg.rows import dict_row

    HAS_PSYCOPG = True
except ImportError:
    psycopg = None  # type: ignore[assignment]
    dict_row = None  # type: ignore[assignment]
    HAS_PSYCOPG = False

try:
    import serial
    import serial.tools.list_ports

    HAS_PYSERIAL = True
except ImportError:
    HAS_PYSERIAL = False

GPS_TIMEOUT_S = 30.0
BUZZER_TIMEOUT_S = 60.0
LIVE_FIX_STALE_S = 15.0
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "1234")
ADMIN_SESSION_TTL_S = 1800.0  # 30 minutes
ADMIN_TOKEN_SECRET = (
    os.environ.get("ADMIN_TOKEN_SECRET")
    or hashlib.sha256(f"student-safety-admin:{ADMIN_PASSWORD}".encode("utf-8")).hexdigest()
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
LEGACY_JSON_FILE = DATA_DIR / "school_state.json"
DB_PATH = Path(os.environ.get("DATABASE_PATH", str(DATA_DIR / "school_safety.db")))
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

VALID_SOURCE_MODES = {"AUTO", "LAPTOP_BROWSER", "PHONE_MOBILE", "ESP32_SERIAL"}

_main_loop: Optional[asyncio.AbstractEventLoop] = None
_ws_clients: Dict[WebSocket, Dict[str, Optional[str]]] = {}
_ws_lock = threading.Lock()
_revoked_tokens: set[str] = set()
_auth_lock = threading.Lock()


def get_lan_ip() -> Optional[str]:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


def create_admin_token() -> tuple[str, int]:
    exp = int(time.time() + ADMIN_SESSION_TTL_S)
    nonce = secrets.token_hex(12)
    payload = f"{exp}.{nonce}"
    sig = hmac.new(
        ADMIN_TOKEN_SECRET.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{payload}.{sig}", int(ADMIN_SESSION_TTL_S)


def admin_token_remaining_s(token: Optional[str]) -> int:
    if not token:
        return 0
    with _auth_lock:
        if token in _revoked_tokens:
            return 0
    parts = token.split(".")
    if len(parts) != 3:
        return 0
    exp_str, nonce, sig = parts
    try:
        exp = int(exp_str)
    except ValueError:
        return 0
    expected_sig = hmac.new(
        ADMIN_TOKEN_SECRET.encode("utf-8"),
        f"{exp_str}.{nonce}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return 0
    rem = exp - int(time.time())
    return rem if rem > 0 else 0


def verify_admin_token(token: Optional[str]) -> bool:
    return admin_token_remaining_s(token) > 0


def require_admin_token(x_admin_token: Optional[str]) -> None:
    if not verify_admin_token(x_admin_token):
        raise HTTPException(
            status_code=401, detail="Admin authentication required or session expired"
        )


def sanitize_client_id(raw: Optional[str]) -> str:
    if not raw:
        return "default-student"
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", raw.strip())[:48]
    return cleaned or "default-student"


def format_elapsed(seconds: float) -> str:
    total = max(0, int(seconds))
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    if h > 0:
        return f"{h}h {m:02d}m {s:02d}s"
    if m > 0:
        return f"{m}m {s:02d}s"
    return f"{s}s"


def build_emergency_sms(
    has_fresh_fix: bool,
    last_fix: Optional[Dict[str, Any]],
    now_ts: float,
) -> str:
    if has_fresh_fix and last_fix is not None:
        lat = f"{last_fix['lat']:.6f}"
        lon = f"{last_fix['lon']:.6f}"
        return (
            "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
            f"Latitude: {lat}\n"
            f"Longitude: {lon}\n"
            f"Location: https://maps.google.com/?q={lat},{lon}\n"
            "Please respond immediately."
        )
    if last_fix is not None:
        age = format_elapsed(now_ts - last_fix["ts"])
        lat = f"{last_fix['lat']:.6f}"
        lon = f"{last_fix['lon']:.6f}"
        return (
            "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
            "Location: unavailable (no GPS fix)\n"
            f"Time since last fix: {age} (last known: {lat}, {lon})\n"
            "Please respond immediately."
        )
    return (
        "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
        "Location: unavailable (no GPS fix)\n"
        "Please respond immediately."
    )


def build_cancelled_sms() -> str:
    return "Alert cancelled: The student has cancelled the previous panic alert."


class StudentSession:
    def __init__(self, client_id: str) -> None:
        self.client_id = client_id
        self.state = "IDLE"
        self.status_badge = "READY"
        self.buzzer_on = False
        self.state_entered_ts = time.time()
        self.last_seen_ts = time.time()

        short_tag = client_id[-4:].upper() if len(client_id) >= 4 else client_id.upper()
        self.user_profile: Dict[str, str] = {
            "student_name": f"Student {short_tag}",
            "student_id": f"STU-{short_tag}",
            "note": "",
        }

        self.preferred_source = "AUTO"
        self.last_known_fix: Optional[Dict[str, Any]] = None
        self.source_fixes: Dict[str, Dict[str, Any]] = {}

        self.cancel_flag = False
        self.sent_in_current_alert = 0

    def has_fresh_fix(self, now_ts: float) -> bool:
        if self.last_known_fix is None:
            return False
        return (now_ts - self.last_known_fix["ts"]) <= LIVE_FIX_STALE_S

    def to_persisted(self) -> Dict[str, Any]:
        return {
            "client_id": self.client_id,
            "user_profile": dict(self.user_profile),
            "preferred_source": self.preferred_source,
            "last_known_fix": dict(self.last_known_fix) if self.last_known_fix else None,
            "last_seen_ts": self.last_seen_ts,
        }

    @classmethod
    def from_persisted(cls, data: Dict[str, Any]) -> "StudentSession":
        cid = sanitize_client_id(data.get("client_id"))
        s = cls(cid)
        prof = data.get("user_profile") or {}
        if prof.get("student_name"):
            s.user_profile["student_name"] = str(prof["student_name"])
        if prof.get("student_id"):
            s.user_profile["student_id"] = str(prof["student_id"])
        s.user_profile["note"] = str(prof.get("note", ""))
        pref = data.get("preferred_source")
        if pref in VALID_SOURCE_MODES:
            s.preferred_source = pref
        if isinstance(data.get("last_known_fix"), dict):
            s.last_known_fix = dict(data["last_known_fix"])
        if isinstance(data.get("last_seen_ts"), (int, float)):
            s.last_seen_ts = float(data["last_seen_ts"])
        return s

    def to_public_device_dict(self, now_ts: float) -> Dict[str, Any]:
        remaining_buzzer = 0
        remaining_gps = 0
        if self.state == "ALERTED":
            remaining_buzzer = max(0, int(BUZZER_TIMEOUT_S - (now_ts - self.state_entered_ts)))
        elif self.state == "ACQUIRING_GPS":
            remaining_gps = max(0, int(GPS_TIMEOUT_S - (now_ts - self.state_entered_ts)))

        fix = dict(self.last_known_fix) if self.last_known_fix else None
        fix_age = int(now_ts - fix["ts"]) if fix else None
        fix_fresh = fix_age is not None and fix_age <= LIVE_FIX_STALE_S

        return {
            "client_id": self.client_id,
            "state": self.state,
            "status_badge": self.status_badge,
            "buzzer_on": self.buzzer_on,
            "remaining_buzzer_s": remaining_buzzer,
            "remaining_gps_s": remaining_gps,
            "user_profile": dict(self.user_profile),
            "gps": {
                "preferred_source": self.preferred_source,
                "has_fix": fix is not None,
                "is_fresh": fix_fresh,
                "last_known": fix,
                "last_fix_age_s": fix_age,
            },
        }


class _DbAdapter:
    """Unified persistence adapter: PostgreSQL when DATABASE_URL is set, else SQLite."""

    def __init__(self) -> None:
        self.is_postgres = bool(DATABASE_URL)
        self._conn: Any = None
        self._connect()
        self._init_schema()

    def _connect(self) -> None:
        if self.is_postgres:
            if not HAS_PSYCOPG:
                raise RuntimeError(
                    "DATABASE_URL is set but psycopg is not installed. Run: pip install psycopg[binary]"
                )
            self._conn = psycopg.connect(
                DATABASE_URL, row_factory=dict_row, autocommit=True
            )
        else:
            DB_PATH.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
            conn.row_factory = sqlite3.Row
            # Flush writes straight into the main .db file so restarts never lose WAL state
            conn.execute("PRAGMA journal_mode=DELETE;")
            conn.execute("PRAGMA synchronous=FULL;")
            self._conn = conn

    def _sql(self, query: str) -> str:
        return query.replace("?", "%s") if self.is_postgres else query

    def _init_schema(self) -> None:
        id_col = "SERIAL PRIMARY KEY" if self.is_postgres else "INTEGER PRIMARY KEY AUTOINCREMENT"
        stmts = [
            """
            CREATE TABLE IF NOT EXISTS students (
                client_id TEXT PRIMARY KEY,
                student_name TEXT NOT NULL,
                student_id TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                preferred_source TEXT NOT NULL DEFAULT 'AUTO',
                last_known_fix_json TEXT,
                last_seen_ts DOUBLE PRECISION NOT NULL
            )
            """,
            f"""
            CREATE TABLE IF NOT EXISTS admin_alerts (
                id {id_col},
                client_id TEXT NOT NULL,
                time TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                type TEXT NOT NULL,
                status TEXT NOT NULL,
                student_name TEXT NOT NULL,
                student_id TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                lat DOUBLE PRECISION,
                lon DOUBLE PRECISION,
                accuracy_m DOUBLE PRECISION,
                gps_source TEXT,
                maps_url TEXT,
                message TEXT NOT NULL,
                source TEXT NOT NULL,
                acknowledged INTEGER NOT NULL DEFAULT 0
            )
            """,
            f"""
            CREATE TABLE IF NOT EXISTS device_logs (
                id {id_col},
                time TEXT NOT NULL,
                text TEXT NOT NULL
            )
            """,
        ]
        for s in stmts:
            self._conn.execute(s)
        if not self.is_postgres:
            self._conn.commit()

    def fetch_all(self, query: str, params: tuple = ()) -> List[Dict[str, Any]]:
        q = self._sql(query)
        try:
            rows = self._conn.execute(q, params).fetchall()
        except Exception:
            if self.is_postgres:
                self._connect()
                rows = self._conn.execute(q, params).fetchall()
            else:
                raise
        return [dict(r) for r in rows]

    def execute(self, query: str, params: tuple = ()) -> None:
        q = self._sql(query)
        try:
            self._conn.execute(q, params)
            if not self.is_postgres:
                self._conn.commit()
        except Exception:
            if self.is_postgres:
                self._connect()
                self._conn.execute(q, params)
            else:
                raise

    def insert_returning_id(self, query: str, params: tuple = ()) -> int:
        if self.is_postgres:
            q = self._sql(query.rstrip().rstrip(";")) + " RETURNING id"
            try:
                row = self._conn.execute(q, params).fetchone()
            except Exception:
                self._connect()
                row = self._conn.execute(q, params).fetchone()
            return int(row["id"])
        cur = self._conn.execute(query, params)
        self._conn.commit()
        return int(cur.lastrowid)

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
            self._conn = None


class SchoolHub:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.students: Dict[str, StudentSession] = {}
        self.admin_alerts: List[Dict[str, Any]] = []
        self.logs: List[Dict[str, str]] = []
        self._db = _DbAdapter()
        self._load_persisted()
        if not self.logs:
            backend_name = "PostgreSQL" if self._db.is_postgres else "SQLite"
            self.add_log(
                f"[SYSTEM] Multi-student safety hub ready ({backend_name} backed)."
            )

    def _load_persisted(self) -> None:
        stu_rows = self._db.fetch_all("SELECT * FROM students")
        for r in stu_rows:
            last_fix = json.loads(r["last_known_fix_json"]) if r["last_known_fix_json"] else None
            s = StudentSession.from_persisted(
                {
                    "client_id": r["client_id"],
                    "user_profile": {
                        "student_name": r["student_name"],
                        "student_id": r["student_id"],
                        "note": r["note"],
                    },
                    "preferred_source": r["preferred_source"],
                    "last_known_fix": last_fix,
                    "last_seen_ts": r["last_seen_ts"],
                }
            )
            self.students[s.client_id] = s

        alert_rows = self._db.fetch_all(
            "SELECT * FROM admin_alerts ORDER BY id DESC LIMIT 100"
        )
        for r in alert_rows:
            r["acknowledged"] = bool(r["acknowledged"])
            self.admin_alerts.append(r)

        log_rows = self._db.fetch_all(
            "SELECT time, text FROM device_logs ORDER BY id DESC LIMIT 300"
        )
        self.logs = [{"time": r["time"], "text": r["text"]} for r in reversed(log_rows)]

        # One-time migration from legacy JSON state if DB is empty
        if not self.students and not self.admin_alerts and LEGACY_JSON_FILE.exists():
            try:
                raw = json.loads(LEGACY_JSON_FILE.read_text(encoding="utf-8"))
                for item in raw.get("students", []):
                    s = StudentSession.from_persisted(item)
                    self.students[s.client_id] = s
                    self._db_upsert_student_locked(s)
                for a in reversed(raw.get("admin_alerts", [])[:100]):
                    self._db_insert_alert_locked(a, preserve_list=False)
                self.admin_alerts.clear()
                for r in self._db.fetch_all("SELECT * FROM admin_alerts ORDER BY id DESC LIMIT 100"):
                    r["acknowledged"] = bool(r["acknowledged"])
                    self.admin_alerts.append(r)
            except Exception:
                pass

    def _db_upsert_student_locked(self, s: StudentSession) -> None:
        fix_json = json.dumps(s.last_known_fix) if s.last_known_fix else None
        self._db.execute(
            """
            INSERT INTO students (
                client_id, student_name, student_id, note,
                preferred_source, last_known_fix_json, last_seen_ts
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(client_id) DO UPDATE SET
                student_name=excluded.student_name,
                student_id=excluded.student_id,
                note=excluded.note,
                preferred_source=excluded.preferred_source,
                last_known_fix_json=excluded.last_known_fix_json,
                last_seen_ts=excluded.last_seen_ts
            """,
            (
                s.client_id,
                s.user_profile["student_name"],
                s.user_profile["student_id"],
                s.user_profile["note"],
                s.preferred_source,
                fix_json,
                s.last_seen_ts,
            ),
        )

    def _db_delete_student_locked(self, cid: str) -> None:
        self._db.execute("DELETE FROM students WHERE client_id = ?", (cid,))

    def _db_insert_alert_locked(
        self, entry: Dict[str, Any], preserve_list: bool = True
    ) -> int:
        new_id = self._db.insert_returning_id(
            """
            INSERT INTO admin_alerts (
                client_id, time, timestamp, type, status,
                student_name, student_id, note, lat, lon,
                accuracy_m, gps_source, maps_url, message, source, acknowledged
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry["client_id"],
                entry["time"],
                entry["timestamp"],
                entry["type"],
                entry["status"],
                entry["student_name"],
                entry["student_id"],
                entry.get("note", ""),
                entry.get("lat"),
                entry.get("lon"),
                entry.get("accuracy_m"),
                entry.get("gps_source"),
                entry.get("maps_url"),
                entry["message"],
                entry["source"],
                1 if entry.get("acknowledged") else 0,
            ),
        )
        if preserve_list:
            entry["id"] = new_id
            self.admin_alerts.insert(0, entry)
            if len(self.admin_alerts) > 100:
                self.admin_alerts = self.admin_alerts[:100]
        return new_id

    def _get_or_create_locked(self, client_id: str) -> StudentSession:
        cid = sanitize_client_id(client_id)
        is_new = cid not in self.students
        if is_new:
            self.students[cid] = StudentSession(cid)
        s = self.students[cid]
        s.last_seen_ts = time.time()
        if is_new:
            self._db_upsert_student_locked(s)
        return s

    def ensure_student(self, client_id: str) -> None:
        with self.lock:
            is_new = sanitize_client_id(client_id) not in self.students
            s = self._get_or_create_locked(client_id)
            if is_new:
                self.add_log(
                    f"[{s.user_profile['student_id']}] Device connected ({s.client_id})"
                )
            self._db_upsert_student_locked(s)

    def add_log(self, text: str) -> None:
        ts = time.strftime("%H:%M:%S")
        self.logs.append({"time": ts, "text": text})
        if len(self.logs) > 300:
            self.logs = self.logs[-300:]
        self._db.execute(
            "INSERT INTO device_logs (time, text) VALUES (?, ?)", (ts, text)
        )
        self._db.execute(
            "DELETE FROM device_logs WHERE id NOT IN (SELECT id FROM device_logs ORDER BY id DESC LIMIT 300)"
        )

    def set_preferred_source(self, client_id: str, mode: str) -> None:
        if mode not in VALID_SOURCE_MODES:
            raise HTTPException(status_code=400, detail=f"Invalid location source mode: {mode}")
        with self.lock:
            s = self._get_or_create_locked(client_id)
            s.preferred_source = mode
            if mode == "AUTO":
                newest = None
                for f in s.source_fixes.values():
                    if newest is None or f["ts"] > newest["ts"]:
                        newest = f
                s.last_known_fix = dict(newest) if newest else s.last_known_fix
            else:
                s.last_known_fix = dict(s.source_fixes[mode]) if mode in s.source_fixes else None
            self.add_log(f"[{s.user_profile['student_id']}] Location source -> {mode}")
            self._db_upsert_student_locked(s)

    def update_profile(
        self, client_id: str, student_name: str, student_id: str, note: str
    ) -> None:
        with self.lock:
            s = self._get_or_create_locked(client_id)
            if student_name.strip():
                s.user_profile["student_name"] = student_name.strip()
            if student_id.strip():
                s.user_profile["student_id"] = student_id.strip()
            s.user_profile["note"] = note.strip()
            self.add_log(
                f"[{s.user_profile['student_id']}] Updated profile: {s.user_profile['student_name']}"
            )
            self._db_upsert_student_locked(s)

    def update_live_fix(
        self,
        client_id: str,
        lat: float,
        lon: float,
        source: str,
        source_kind: str = "LAPTOP_BROWSER",
        accuracy_m: Optional[float] = None,
        sats: Optional[int] = None,
    ) -> None:
        with self.lock:
            s = self._get_or_create_locked(client_id)
            fix = {
                "lat": float(lat),
                "lon": float(lon),
                "ts": time.time(),
                "source": source,
                "source_kind": source_kind,
                "accuracy_m": round(accuracy_m, 1) if accuracy_m is not None else None,
                "sats": sats,
            }
            first_for_kind = source_kind not in s.source_fixes
            s.source_fixes[source_kind] = fix

            if s.preferred_source in ("AUTO", source_kind):
                s.last_known_fix = dict(fix)

            if first_for_kind:
                self.add_log(
                    f"[{s.user_profile['student_id']} / {s.user_profile['student_name']}] Live GPS via {source}: {lat:.6f}, {lon:.6f}"
                )
            self._db_upsert_student_locked(s)

    def push_admin_alert_locked(
        self,
        student: StudentSession,
        alert_type: str,
        message: str,
        fix: Optional[Dict[str, Any]],
        source: str,
    ) -> None:
        lat = fix["lat"] if fix is not None else None
        lon = fix["lon"] if fix is not None else None
        maps_url = (
            f"https://maps.google.com/?q={lat:.6f},{lon:.6f}"
            if lat is not None and lon is not None
            else None
        )
        entry = {
            "id": 0,
            "client_id": student.client_id,
            "time": time.strftime("%H:%M:%S"),
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "type": alert_type,
            "status": "CANCELLED" if alert_type == "CANCELLED" else "ACTIVE",
            "student_name": student.user_profile["student_name"],
            "student_id": student.user_profile["student_id"],
            "note": student.user_profile["note"],
            "lat": round(lat, 6) if lat is not None else None,
            "lon": round(lon, 6) if lon is not None else None,
            "accuracy_m": fix.get("accuracy_m") if fix else None,
            "gps_source": fix.get("source") if fix else "None",
            "maps_url": maps_url,
            "message": message,
            "source": source,
            "acknowledged": False,
        }
        self._db_insert_alert_locked(entry)

    def press_button(self, client_id: str, duration_ms: int) -> str:
        with self.lock:
            s = self._get_or_create_locked(client_id)
            tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"

            if duration_ms < 1500:
                self.add_log(f"[{tag}] Short press ({duration_ms} ms) ignored (< 1500 ms)")
                return "SHORT_IGNORED"

            if s.state == "IDLE":
                s.cancel_flag = False
                s.sent_in_current_alert = 0
                s.state = "ACTIVATING"
                s.status_badge = "ACTIVATING"
                s.buzzer_on = True
                s.state_entered_ts = time.time()
                self.add_log(f"[{tag}] [STATUS:ACTIVATING] Panic long-press detected (1.5 s)")
                s.state = "ACQUIRING_GPS"
                s.status_badge = "GPS_ACQUIRING"
                self.add_log(f"[{tag}] [STATUS:GPS_ACQUIRING] Checking real-time GPS stream (up to 30 s)...")
                threading.Thread(
                    target=self._run_alert_workflow, args=(s.client_id,), daemon=True
                ).start()
                return "ACTIVATED"

            if s.state in ("ACQUIRING_GPS", "SENDING", "ALERTED"):
                s.cancel_flag = True
                s.buzzer_on = False
                s.status_badge = "CANCELLED"
                if s.state == "ACQUIRING_GPS" and s.sent_in_current_alert == 0:
                    s.state = "IDLE"
                    s.status_badge = "READY"
                    self.add_log(f"[{tag}] [STATUS:CANCELLED] Cancelled before alert dispatch")
                elif s.state == "ALERTED":
                    s.state = "CANCELLED"
                    self.add_log(f"[{tag}] [STATUS:CANCELLED] Cancelled by long press; notifying Admin")
                    threading.Thread(
                        target=self._run_cancel_workflow, args=(s.client_id,), daemon=True
                    ).start()
                else:
                    self.add_log(f"[{tag}] [STATUS:CANCELLED] Cancel requested during send")
                return "CANCELLED"

            return "BUSY"

    def _run_alert_workflow(self, client_id: str) -> None:
        deadline = time.time() + GPS_TIMEOUT_S
        fresh_fix = False

        while time.time() < deadline:
            with self.lock:
                s = self._get_or_create_locked(client_id)
                if s.cancel_flag:
                    return
                now = time.time()
                if s.has_fresh_fix(now):
                    fresh_fix = True
                    fix = s.last_known_fix
                    tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"
                    self.add_log(
                        f"[{tag}] [STATUS:GPS_FIX_ACQUIRED] Live fix ({fix['lat']:.6f}, {fix['lon']:.6f}) via {fix['source']}"
                    )
                    break
            notify_ws_clients()
            time.sleep(0.3)

        with self.lock:
            s = self._get_or_create_locked(client_id)
            if s.cancel_flag:
                return
            now = time.time()
            tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"
            if not fresh_fix:
                self.add_log(f"[{tag}] [GPS] 30 s timeout reached without a fresh live GPS fix")
            fix_snapshot = dict(s.last_known_fix) if s.last_known_fix else None
            sms_body = build_emergency_sms(fresh_fix, fix_snapshot, now)
            s.state = "SENDING"
            s.status_badge = "SENDING_ALERT"
            self.add_log(f"[{tag}] [STATUS:SENDING_ALERT] Dispatching alert & location to Admin...")

        notify_ws_clients()
        time.sleep(0.3)

        with self.lock:
            s = self._get_or_create_locked(client_id)
            tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"
            if s.cancel_flag:
                if s.sent_in_current_alert > 0:
                    s.state = "CANCELLED"
                    threading.Thread(
                        target=self._run_cancel_workflow, args=(s.client_id,), daemon=True
                    ).start()
                else:
                    s.state = "IDLE"
                    s.status_badge = "READY"
                notify_ws_clients()
                return

            s.sent_in_current_alert = 1
            src = fix_snapshot["source"] if fix_snapshot else "Device (No GPS)"
            self.push_admin_alert_locked(
                s, "EMERGENCY", sms_body, fix_snapshot if fresh_fix else None, source=src
            )
            s.state = "ALERTED"
            s.state_entered_ts = time.time()
            s.status_badge = "ALERT_SENT"
            self.add_log(f"[{tag}] [STATUS:ALERT_SENT] Alert delivered to Admin console")

        notify_ws_clients()

        while True:
            with self.lock:
                s = self._get_or_create_locked(client_id)
                if s.state != "ALERTED" or s.cancel_flag:
                    return
                if (time.time() - s.state_entered_ts) >= BUZZER_TIMEOUT_S:
                    s.buzzer_on = False
                    s.state = "IDLE"
                    s.status_badge = "READY"
                    tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"
                    self.add_log(f"[{tag}] [ALERT] 60 s buzzer timeout elapsed -> IDLE")
                    notify_ws_clients()
                    return
            time.sleep(0.3)

    def _run_cancel_workflow(self, client_id: str) -> None:
        time.sleep(0.25)
        with self.lock:
            s = self._get_or_create_locked(client_id)
            cancel_msg = build_cancelled_sms()
            for item in self.admin_alerts:
                if item.get("client_id") == s.client_id and item["status"] == "ACTIVE":
                    item["status"] = "CANCELLED"
            self._db.execute(
                "UPDATE admin_alerts SET status = 'CANCELLED' WHERE client_id = ? AND status = 'ACTIVE'",
                (s.client_id,),
            )
            fix_snapshot = dict(s.last_known_fix) if s.last_known_fix else None
            self.push_admin_alert_locked(s, "CANCELLED", cancel_msg, fix_snapshot, source="Device")
            s.state = "IDLE"
            s.status_badge = "READY"
            tag = f"{s.user_profile['student_id']} / {s.user_profile['student_name']}"
            self.add_log(f"[{tag}] [STATUS:READY] Cancellation notice delivered to Admin -> IDLE")
        notify_ws_clients()

    def acknowledge_alert(self, alert_id: int) -> bool:
        with self.lock:
            for item in self.admin_alerts:
                if item["id"] == alert_id:
                    item["acknowledged"] = True
                    if item["status"] == "ACTIVE":
                        item["status"] = "ACKNOWLEDGED"
                    self._db.execute(
                        "UPDATE admin_alerts SET acknowledged = 1, status = ? WHERE id = ?",
                        (item["status"], alert_id),
                    )
                    self.add_log(
                        f"[ADMIN] Alert #{alert_id} ({item.get('student_id', '')}) acknowledged"
                    )
                    return True
        return False

    def clear_acknowledged(self) -> None:
        with self.lock:
            self.admin_alerts = [
                a for a in self.admin_alerts if a["status"] == "ACTIVE" and not a["acknowledged"]
            ]
            self._db.execute(
                "DELETE FROM admin_alerts WHERE NOT (status = 'ACTIVE' AND acknowledged = 0)"
            )
            self.add_log("[ADMIN] Cleared resolved/acknowledged alerts")

    def clear_logs(self) -> None:
        with self.lock:
            self.logs.clear()
            self._db.execute("DELETE FROM device_logs")

    def create_student(self, student_name: str, student_id: str, note: str = "") -> str:
        with self.lock:
            cid = sanitize_client_id(f"stu-{secrets.token_hex(3)}")
            while cid in self.students:
                cid = sanitize_client_id(f"stu-{secrets.token_hex(3)}")
            s = StudentSession(cid)
            if student_name.strip():
                s.user_profile["student_name"] = student_name.strip()
            if student_id.strip():
                s.user_profile["student_id"] = student_id.strip()
            s.user_profile["note"] = note.strip()
            self.students[cid] = s
            self._db_upsert_student_locked(s)
            self.add_log(
                f"[ADMIN] Added student {s.user_profile['student_name']} ({s.user_profile['student_id']}) [{cid}]"
            )
            return cid

    def remove_student(self, target_client_id: str) -> bool:
        cid = sanitize_client_id(target_client_id)
        with self.lock:
            s = self.students.pop(cid, None)
            if s is None:
                return False
            s.cancel_flag = True
            s.buzzer_on = False
            self._db_delete_student_locked(cid)
            self.add_log(
                f"[ADMIN] Removed student {s.user_profile['student_name']} ({s.user_profile['student_id']}) [{cid}]"
            )
            return True

    def snapshot(
        self,
        client_id: str,
        include_admin_alerts: bool = False,
        admin_remaining_s: int = 0,
    ) -> Dict[str, Any]:
        with self.lock:
            now = time.time()
            s = self._get_or_create_locked(client_id)
            dev_dict = s.to_public_device_dict(now)

            unacked_count = sum(
                1 for a in self.admin_alerts if a["type"] == "EMERGENCY" and not a["acknowledged"]
            )

            students_roster = []
            if include_admin_alerts:
                ordered = sorted(
                    self.students.values(),
                    key=lambda st: (st.state == "IDLE", -st.last_seen_ts),
                )
                for st in ordered:
                    d = st.to_public_device_dict(now)
                    d["last_seen_age_s"] = max(0, int(now - st.last_seen_ts))
                    students_roster.append(d)

            dev_dict["admin"] = {
                "alerts": list(self.admin_alerts) if include_admin_alerts else [],
                "students": students_roster,
                "student_count": len(self.students),
                "unread_count": unacked_count,
                "locked": not include_admin_alerts,
                "session_remaining_s": admin_remaining_s if include_admin_alerts else 0,
            }
            dev_dict["logs"] = self.logs[-100:] if include_admin_alerts else []
            return dev_dict


class SerialBridge:
    def __init__(self, hub: SchoolHub) -> None:
        self.hub = hub
        self.lock = threading.Lock()
        self.port_name: Optional[str] = None
        self.target_client_id: str = "esp32-usb"
        self.ser: Any = None
        self.running = False
        self.logs: List[Dict[str, str]] = []
        self.last_status = "DISCONNECTED"

    def list_ports(self) -> List[Dict[str, str]]:
        if not HAS_PYSERIAL:
            return []
        return [
            {"device": p.device, "description": p.description}
            for p in serial.tools.list_ports.comports()
        ]

    def connect(self, port: str, baud: int = 115200, client_id: Optional[str] = None) -> None:
        if not HAS_PYSERIAL:
            raise HTTPException(status_code=500, detail="pyserial is not installed")
        self.disconnect()
        try:
            ser = serial.Serial(port, baudrate=baud, timeout=0.2)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Cannot open {port}: {exc}") from exc
        cid = sanitize_client_id(client_id) if client_id else sanitize_client_id(f"esp32-{port}")
        with self.lock:
            self.ser = ser
            self.port_name = port
            self.target_client_id = cid
            self.running = True
            self.last_status = "CONNECTED"
            self.logs.append(
                {"time": time.strftime("%H:%M:%S"), "text": f"[SERIAL] Connected to {port} @ {baud}"}
            )
        self.hub.ensure_student(cid)
        self.hub.add_log(f"[SERIAL] Connected physical ESP32 ({port}) for {cid}")
        threading.Thread(target=self._reader_loop, daemon=True).start()
        notify_ws_clients()

    def disconnect(self) -> None:
        with self.lock:
            self.running = False
            if self.ser is not None:
                try:
                    self.ser.close()
                except Exception:
                    pass
                self.ser = None
            self.port_name = None
            self.last_status = "DISCONNECTED"
        notify_ws_clients()

    def send_line(self, line: str) -> None:
        with self.lock:
            if not self.ser or not self.running:
                raise HTTPException(status_code=400, detail="No active ESP32 serial connection")
            self.ser.write((line.strip() + "\n").encode("utf-8"))
            self.logs.append({"time": time.strftime("%H:%M:%S"), "text": f"> {line.strip()}"})
        notify_ws_clients()

    def _reader_loop(self) -> None:
        gps_re = re.compile(
            r"\[GPS\]\s+FIX\s+lat=([-+]?\d+(?:\.\d+)?)\s+lon=([-+]?\d+(?:\.\d+)?)(?:\s+sats=(\d+))?"
        )
        while True:
            with self.lock:
                if not self.running or self.ser is None:
                    return
                ser = self.ser
                port_label = self.port_name or "USB"
                cid = self.target_client_id
            try:
                raw = ser.readline()
            except Exception as exc:
                with self.lock:
                    self.logs.append(
                        {"time": time.strftime("%H:%M:%S"), "text": f"[SERIAL ERROR] {exc}"}
                    )
                    self.running = False
                    self.last_status = "DISCONNECTED"
                notify_ws_clients()
                return
            if raw:
                text = raw.decode("utf-8", errors="replace").strip()
                if text:
                    with self.lock:
                        self.logs.append({"time": time.strftime("%H:%M:%S"), "text": text})
                        if len(self.logs) > 200:
                            self.logs = self.logs[-200:]
                        m = re.search(r"\[STATUS:([A-Z_]+)\]", text)
                        if m:
                            self.last_status = m.group(1)

                    self.hub.add_log(f"[{port_label}] {text}")

                    gm = gps_re.search(text)
                    if gm:
                        lat = float(gm.group(1))
                        lon = float(gm.group(2))
                        sats = int(gm.group(3)) if gm.group(3) else None
                        self.hub.update_live_fix(
                            cid,
                            lat,
                            lon,
                            source=f"ESP32 NEO-6M ({port_label})",
                            source_kind="ESP32_SERIAL",
                            sats=sats,
                        )

                    if "[STATUS:ALERT_SENT]" in text:
                        with self.hub.lock:
                            s = self.hub._get_or_create_locked(cid)
                            lk = dict(s.last_known_fix) if s.last_known_fix else None
                            fresh = s.has_fresh_fix(time.time())
                            msg = build_emergency_sms(fresh, lk, time.time())
                            self.hub.push_admin_alert_locked(
                                s, "EMERGENCY", msg, lk, source=f"ESP32 ({port_label})"
                            )

                    if "[STATUS:CANCELLED]" in text:
                        with self.hub.lock:
                            s = self.hub._get_or_create_locked(cid)
                            lk = dict(s.last_known_fix) if s.last_known_fix else None
                            self.hub.push_admin_alert_locked(
                                s,
                                "CANCELLED",
                                build_cancelled_sms(),
                                lk,
                                source=f"ESP32 ({port_label})",
                            )

                    notify_ws_clients()

    def snapshot(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "connected": self.running,
                "port": self.port_name,
                "last_status": self.last_status,
                "logs": self.logs[-80:],
                "available_ports": self.list_ports(),
            }


hub = SchoolHub()
serial_bridge = SerialBridge(hub)


def payload_for_request(
    client_id: Optional[str] = None, token: Optional[str] = None
) -> Dict[str, Any]:
    rem = admin_token_remaining_s(token)
    return {
        "device": hub.snapshot(
            client_id=sanitize_client_id(client_id),
            include_admin_alerts=(rem > 0),
            admin_remaining_s=rem,
        ),
        "serial": serial_bridge.snapshot(),
    }


async def _broadcast_async() -> None:
    with _ws_lock:
        clients = list(_ws_clients.items())
    dead: List[WebSocket] = []
    for ws, meta in clients:
        try:
            cid = meta.get("client_id") or "default-student"
            tok = meta.get("token")
            await ws.send_text(json.dumps(payload_for_request(cid, tok)))
        except Exception:
            dead.append(ws)
    if dead:
        with _ws_lock:
            for ws in dead:
                _ws_clients.pop(ws, None)


def notify_ws_clients() -> None:
    if _main_loop is not None and _main_loop.is_running():
        asyncio.run_coroutine_threadsafe(_broadcast_async(), _main_loop)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _main_loop
    _main_loop = asyncio.get_running_loop()
    yield
    _main_loop = None


app = FastAPI(
    title="Student Safety Device Dashboard",
    version="2.0.0",
    lifespan=lifespan,
)


class PressRequest(BaseModel):
    duration_ms: int


class UserProfileRequest(BaseModel):
    student_name: str
    student_id: str
    note: str = ""


class LiveLocationRequest(BaseModel):
    lat: float
    lon: float
    accuracy_m: Optional[float] = None
    source: str = "Laptop / Browser GPS"
    source_kind: str = "LAPTOP_BROWSER"


class SourceModeRequest(BaseModel):
    mode: str


class AdminLoginRequest(BaseModel):
    password: str


class CliRequest(BaseModel):
    command: str


class SerialConnectRequest(BaseModel):
    port: str
    baud: int = 115200


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/mobile")
def serve_mobile() -> FileResponse:
    return FileResponse(STATIC_DIR / "mobile.html")


@app.get("/favicon.svg")
@app.get("/favicon.ico")
def serve_favicon() -> FileResponse:
    return FileResponse(STATIC_DIR / "favicon.svg", media_type="image/svg+xml")


@app.get("/api/health")
def get_health() -> Dict[str, Any]:
    with hub.lock:
        return {
            "status": "ok",
            "storage": "postgres" if hub._db.is_postgres else "sqlite",
            "db_path": None if hub._db.is_postgres else str(DB_PATH),
            "students_count": len(hub.students),
            "alerts_count": len(hub.admin_alerts),
        }


@app.get("/api/state")
def get_state(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/admin/login")
def admin_login(
    req: AdminLoginRequest,
    x_client_id: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    if not hmac.compare_digest(req.password, ADMIN_PASSWORD):
        raise HTTPException(status_code=401, detail="Invalid admin password")
    token, _ttl = create_admin_token()
    res = payload_for_request(x_client_id, token)
    res["token"] = token
    return res


@app.post("/api/admin/logout")
def admin_logout(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    if x_admin_token:
        with _auth_lock:
            _revoked_tokens.add(x_admin_token)
    return payload_for_request(x_client_id, None)


@app.get("/api/admin/alerts")
def get_admin_alerts(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    return payload_for_request(x_client_id, x_admin_token)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    init_token = ws.query_params.get("token")
    init_cid = sanitize_client_id(ws.query_params.get("client_id"))
    hub.ensure_student(init_cid)
    with _ws_lock:
        _ws_clients[ws] = {"client_id": init_cid, "token": init_token}
    try:
        await ws.send_text(json.dumps(payload_for_request(init_cid, init_token)))
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if msg.get("type") == "admin_auth":
                tok = msg.get("token")
                with _ws_lock:
                    _ws_clients[ws]["token"] = tok
                    cid = _ws_clients[ws]["client_id"]
                await ws.send_text(json.dumps(payload_for_request(cid, tok)))
            elif msg.get("type") == "register_client":
                new_cid = sanitize_client_id(msg.get("client_id"))
                hub.ensure_student(new_cid)
                with _ws_lock:
                    _ws_clients[ws]["client_id"] = new_cid
                    tok = _ws_clients[ws]["token"]
                await ws.send_text(json.dumps(payload_for_request(new_cid, tok)))
            elif msg.get("type") == "live_location":
                lat = msg.get("lat")
                lon = msg.get("lon")
                acc = msg.get("accuracy_m")
                src = msg.get("source") or "Laptop / Browser GPS"
                kind = msg.get("source_kind") or "LAPTOP_BROWSER"
                cid = sanitize_client_id(msg.get("client_id") or init_cid)
                if lat is not None and lon is not None:
                    hub.update_live_fix(
                        cid,
                        float(lat),
                        float(lon),
                        source=str(src),
                        source_kind=str(kind),
                        accuracy_m=float(acc) if acc is not None else None,
                    )
                    await _broadcast_async()
    except WebSocketDisconnect:
        pass
    finally:
        with _ws_lock:
            _ws_clients.pop(ws, None)


@app.post("/api/location/source")
async def set_location_source(
    req: SourceModeRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    cid = sanitize_client_id(x_client_id)
    hub.set_preferred_source(cid, req.mode)
    await _broadcast_async()
    return payload_for_request(cid, x_admin_token)


@app.post("/api/location/live")
async def post_live_location(
    req: LiveLocationRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    cid = sanitize_client_id(x_client_id)
    hub.update_live_fix(
        cid,
        req.lat,
        req.lon,
        source=req.source,
        source_kind=req.source_kind,
        accuracy_m=req.accuracy_m,
    )
    await _broadcast_async()
    return payload_for_request(cid, x_admin_token)


@app.post("/api/location/laptop-os")
async def read_windows_os_location(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """Read real-time location from Windows Location Services (no synthetic fallback)."""
    cid = sanitize_client_id(x_client_id)
    ps = (
        "Add-Type -AssemblyName System.Device; "
        "$w = New-Object System.Device.Location.GeoCoordinateWatcher; "
        "$w.TryStart($false, [TimeSpan]::FromMilliseconds(3500)) | Out-Null; "
        "$loc = $w.Position.Location; "
        "Write-Output ($w.Status.ToString() + '|' + $loc.Latitude + '|' + $loc.Longitude + '|' + $loc.HorizontalAccuracy)"
    )
    proc = await asyncio.to_thread(
        subprocess.run,
        ["powershell", "-NoProfile", "-Command", ps],
        capture_output=True,
        text=True,
        timeout=8,
    )
    line = (proc.stdout or "").strip().splitlines()[-1] if proc.stdout else ""
    parts = line.split("|")
    if len(parts) == 4 and parts[1] not in ("NaN", "") and parts[2] not in ("NaN", ""):
        lat = float(parts[1])
        lon = float(parts[2])
        acc = None if parts[3] in ("NaN", "") else float(parts[3])
        hub.update_live_fix(
            cid,
            lat,
            lon,
            source="Laptop OS Location (Windows)",
            source_kind="LAPTOP_BROWSER",
            accuracy_m=acc,
        )
        await _broadcast_async()
        res = payload_for_request(cid, x_admin_token)
        res["ok"] = True
        res["detail"] = f"Locked {lat:.6f}, {lon:.6f}"
        return res

    status_label = parts[0] if parts and parts[0] else "Unavailable"
    hub.add_log(
        f"[{cid}] Laptop Windows Location returned {status_label} (enable Windows Location Services or use Browser/Phone GPS)"
    )
    await _broadcast_async()
    res = payload_for_request(cid, x_admin_token)
    res["ok"] = False
    res["detail"] = f"Windows Location Services status: {status_label}"
    return res


@app.post("/api/user/button")
async def user_button(
    req: PressRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    cid = sanitize_client_id(x_client_id)
    outcome = hub.press_button(cid, req.duration_ms)
    await _broadcast_async()
    res = payload_for_request(cid, x_admin_token)
    res["outcome"] = outcome
    return res


@app.post("/api/user/profile")
async def update_user_profile(
    req: UserProfileRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    cid = sanitize_client_id(x_client_id)
    hub.update_profile(cid, req.student_name, req.student_id, req.note)
    await _broadcast_async()
    return payload_for_request(cid, x_admin_token)


@app.post("/api/admin/ack/{alert_id}")
async def admin_ack(
    alert_id: int,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    if not hub.acknowledge_alert(alert_id):
        raise HTTPException(status_code=404, detail="Alert not found")
    await _broadcast_async()
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/admin/clear")
async def admin_clear(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    hub.clear_acknowledged()
    await _broadcast_async()
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/admin/students")
async def admin_create_student(
    req: UserProfileRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    created_id = hub.create_student(req.student_name, req.student_id, req.note)
    await _broadcast_async()
    res = payload_for_request(x_client_id, x_admin_token)
    res["created_client_id"] = created_id
    return res


@app.delete("/api/admin/students/{target_client_id}")
async def admin_remove_student(
    target_client_id: str,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    if not hub.remove_student(target_client_id):
        raise HTTPException(status_code=404, detail="Student not found")
    if sanitize_client_id(x_client_id) == sanitize_client_id(target_client_id):
        # Avoid immediately recreating the deleted student when returning the Admin response
        next_cid = sanitize_client_id(f"stu-{secrets.token_hex(3)}")
        await _broadcast_async()
        res = payload_for_request(next_cid, x_admin_token)
        res["replacement_client_id"] = next_cid
        return res
    await _broadcast_async()
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/logs/clear")
async def clear_device_logs(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    hub.clear_logs()
    await _broadcast_async()
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/serial/connect")
def serial_connect(
    req: SerialConnectRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    serial_bridge.connect(req.port, req.baud, client_id=x_client_id)
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/serial/disconnect")
def serial_disconnect(
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    serial_bridge.disconnect()
    return payload_for_request(x_client_id, x_admin_token)


@app.post("/api/serial/send")
def serial_send(
    req: CliRequest,
    x_client_id: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    serial_bridge.send_line(req.command)
    return payload_for_request(x_client_id, x_admin_token)
