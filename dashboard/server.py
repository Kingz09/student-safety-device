"""
Real-Time Web Dashboard & USB Serial Bridge for the ESP32 Wearable Student Safety Device.

Supports three real-time location sources (zero simulated coordinates):
  1. LAPTOP_BROWSER: Current browser / laptop via navigator.geolocation or Windows Location API
  2. PHONE_MOBILE:   Phone connected over LAN HTTPS (/mobile) streaming phone GPS over WebSocket
  3. ESP32_SERIAL:   Physical ESP32 + NEO-6M over USB Serial (115200 baud)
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
import subprocess
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from pydantic import BaseModel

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

STATIC_DIR = Path(__file__).resolve().parent / "static"

_main_loop: Optional[asyncio.AbstractEventLoop] = None
_ws_clients: Dict[WebSocket, Optional[str]] = {}
_ws_lock = threading.Lock()
_revoked_tokens: Set[str] = set()
_auth_lock = threading.Lock()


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
        raise HTTPException(status_code=401, detail="Admin authentication required or session expired")


def get_lan_ip() -> Optional[str]:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _main_loop
    _main_loop = asyncio.get_running_loop()
    yield
    _main_loop = None


app = FastAPI(
    title="Student Safety Device Dashboard",
    version="1.3.0",
    lifespan=lifespan,
)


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


VALID_SOURCE_MODES = {"AUTO", "LAPTOP_BROWSER", "PHONE_MOBILE", "ESP32_SERIAL"}


class DeviceState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.state = "IDLE"
        self.status_badge = "READY"
        self.buzzer_on = False
        self.state_entered_ts = time.time()

        self.user_profile: Dict[str, str] = {
            "student_name": "Student Wearer",
            "student_id": "STU-001",
            "note": "",
        }

        # Selected location source mode: AUTO, LAPTOP_BROWSER, PHONE_MOBILE, ESP32_SERIAL
        self.preferred_source = "AUTO"
        self.last_known_fix: Optional[Dict[str, Any]] = None
        self.source_fixes: Dict[str, Dict[str, Any]] = {}

        self.admin_alerts: List[Dict[str, Any]] = []
        self._next_alert_id = 1
        self.logs: List[Dict[str, str]] = []
        self._cancel_flag = False
        self._sent_in_current_alert = 0

        self.add_log(
            "[STATUS:READY] Waiting for real-time location (Laptop/Browser, Phone /mobile, or ESP32 USB Serial)."
        )

    def add_log(self, text: str) -> None:
        ts = time.strftime("%H:%M:%S")
        self.logs.append({"time": ts, "text": text})
        if len(self.logs) > 200:
            self.logs = self.logs[-200:]

    def set_preferred_source(self, mode: str) -> None:
        if mode not in VALID_SOURCE_MODES:
            raise HTTPException(status_code=400, detail=f"Invalid location source mode: {mode}")
        with self.lock:
            self.preferred_source = mode
            if mode == "AUTO":
                # Pick newest fix across all sources if any exist
                newest = None
                for f in self.source_fixes.values():
                    if newest is None or f["ts"] > newest["ts"]:
                        newest = f
                self.last_known_fix = dict(newest) if newest else None
            else:
                self.last_known_fix = (
                    dict(self.source_fixes[mode]) if mode in self.source_fixes else None
                )
            self.add_log(f"[GPS] Active location source set to {mode}")

    def update_live_fix(
        self,
        lat: float,
        lon: float,
        source: str,
        source_kind: str = "LAPTOP_BROWSER",
        accuracy_m: Optional[float] = None,
        sats: Optional[int] = None,
    ) -> None:
        with self.lock:
            fix = {
                "lat": float(lat),
                "lon": float(lon),
                "ts": time.time(),
                "source": source,
                "source_kind": source_kind,
                "accuracy_m": round(accuracy_m, 1) if accuracy_m is not None else None,
                "sats": sats,
            }
            first_for_kind = source_kind not in self.source_fixes
            self.source_fixes[source_kind] = fix

            if self.preferred_source in ("AUTO", source_kind):
                self.last_known_fix = dict(fix)

            if first_for_kind:
                self.add_log(
                    f"[GPS] Live location connected via {source}: {lat:.6f}, {lon:.6f}"
                )

    def push_admin_alert(
        self,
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
            "id": self._next_alert_id,
            "time": time.strftime("%H:%M:%S"),
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "type": alert_type,
            "status": "CANCELLED" if alert_type == "CANCELLED" else "ACTIVE",
            "student_name": self.user_profile["student_name"],
            "student_id": self.user_profile["student_id"],
            "note": self.user_profile["note"],
            "lat": round(lat, 6) if lat is not None else None,
            "lon": round(lon, 6) if lon is not None else None,
            "accuracy_m": fix.get("accuracy_m") if fix else None,
            "gps_source": fix.get("source") if fix else "None",
            "maps_url": maps_url,
            "message": message,
            "source": source,
            "acknowledged": False,
        }
        self._next_alert_id += 1
        self.admin_alerts.insert(0, entry)
        if len(self.admin_alerts) > 100:
            self.admin_alerts = self.admin_alerts[:100]

    def press_button(self, duration_ms: int) -> str:
        with self.lock:
            if duration_ms < 1500:
                self.add_log(f"[BUTTON] Short press ({duration_ms} ms) ignored (< 1500 ms threshold)")
                return "SHORT_IGNORED"

            if self.state == "IDLE":
                self._cancel_flag = False
                self._sent_in_current_alert = 0
                self.state = "ACTIVATING"
                self.status_badge = "ACTIVATING"
                self.buzzer_on = True
                self.state_entered_ts = time.time()
                self.add_log("[STATUS:ACTIVATING] Panic long-press detected (1.5 s)")
                self.state = "ACQUIRING_GPS"
                self.status_badge = "GPS_ACQUIRING"
                self.add_log("[STATUS:GPS_ACQUIRING] Checking real-time GPS stream (up to 30 s)...")
                threading.Thread(target=self._run_alert_workflow, daemon=True).start()
                return "ACTIVATED"

            if self.state in ("ACQUIRING_GPS", "SENDING", "ALERTED"):
                self._cancel_flag = True
                self.buzzer_on = False
                self.status_badge = "CANCELLED"
                if self.state == "ACQUIRING_GPS" and self._sent_in_current_alert == 0:
                    self.state = "IDLE"
                    self.status_badge = "READY"
                    self.add_log("[STATUS:CANCELLED] Cancelled before alert dispatch")
                elif self.state == "ALERTED":
                    self.state = "CANCELLED"
                    self.add_log("[STATUS:CANCELLED] Alert cancelled by long press; notifying Admin")
                    threading.Thread(target=self._run_cancel_workflow, daemon=True).start()
                else:
                    self.add_log("[STATUS:CANCELLED] Cancel requested during send")
                return "CANCELLED"

            return "BUSY"

    def _has_fresh_fix_locked(self, now_ts: float) -> bool:
        if self.last_known_fix is None:
            return False
        return (now_ts - self.last_known_fix["ts"]) <= LIVE_FIX_STALE_S

    def _run_alert_workflow(self) -> None:
        deadline = time.time() + GPS_TIMEOUT_S
        fresh_fix = False

        while time.time() < deadline:
            with self.lock:
                if self._cancel_flag:
                    return
                now = time.time()
                if self._has_fresh_fix_locked(now):
                    fresh_fix = True
                    fix = self.last_known_fix
                    self.add_log(
                        f"[STATUS:GPS_FIX_ACQUIRED] Live fix locked ({fix['lat']:.6f}, {fix['lon']:.6f}) via {fix['source']}"
                    )
                    break
            notify_ws_clients()
            time.sleep(0.3)

        with self.lock:
            if self._cancel_flag:
                return
            now = time.time()
            if not fresh_fix:
                self.add_log("[GPS] 30 s timeout reached without a fresh live GPS fix")
            fix_snapshot = dict(self.last_known_fix) if self.last_known_fix else None
            sms_body = build_emergency_sms(fresh_fix, fix_snapshot, now)
            self.state = "SENDING"
            self.status_badge = "SENDING_ALERT"
            self.add_log("[STATUS:SENDING_ALERT] Dispatching alert & live location to Admin...")

        notify_ws_clients()
        time.sleep(0.3)

        with self.lock:
            if self._cancel_flag:
                if self._sent_in_current_alert > 0:
                    self.state = "CANCELLED"
                    threading.Thread(target=self._run_cancel_workflow, daemon=True).start()
                else:
                    self.state = "IDLE"
                    self.status_badge = "READY"
                notify_ws_clients()
                return

            self._sent_in_current_alert = 1
            src = fix_snapshot["source"] if fix_snapshot else "Dashboard (No GPS)"
            self.push_admin_alert("EMERGENCY", sms_body, fix_snapshot if fresh_fix else None, source=src)
            self.state = "ALERTED"
            self.state_entered_ts = time.time()
            self.status_badge = "ALERT_SENT"
            self.add_log("[STATUS:ALERT_SENT] Alert delivered to Admin console")

        notify_ws_clients()

        while True:
            with self.lock:
                if self.state != "ALERTED" or self._cancel_flag:
                    return
                if (time.time() - self.state_entered_ts) >= BUZZER_TIMEOUT_S:
                    self.buzzer_on = False
                    self.state = "IDLE"
                    self.status_badge = "READY"
                    self.add_log("[ALERT] 60 s buzzer timeout elapsed -> IDLE")
                    notify_ws_clients()
                    return
            time.sleep(0.3)

    def _run_cancel_workflow(self) -> None:
        time.sleep(0.25)
        with self.lock:
            cancel_msg = build_cancelled_sms()
            for item in self.admin_alerts:
                if item["status"] == "ACTIVE":
                    item["status"] = "CANCELLED"
            fix_snapshot = dict(self.last_known_fix) if self.last_known_fix else None
            self.push_admin_alert("CANCELLED", cancel_msg, fix_snapshot, source="Dashboard")
            self.state = "IDLE"
            self.status_badge = "READY"
            self.add_log("[STATUS:READY] Cancellation notice delivered to Admin -> IDLE")
        notify_ws_clients()

    def acknowledge_alert(self, alert_id: int) -> bool:
        with self.lock:
            for item in self.admin_alerts:
                if item["id"] == alert_id:
                    item["acknowledged"] = True
                    if item["status"] == "ACTIVE":
                        item["status"] = "ACKNOWLEDGED"
                    self.add_log(f"[ADMIN] Alert #{alert_id} acknowledged")
                    return True
        return False

    def clear_acknowledged(self) -> None:
        with self.lock:
            self.admin_alerts = [
                a for a in self.admin_alerts if a["status"] == "ACTIVE" and not a["acknowledged"]
            ]
            self.add_log("[ADMIN] Cleared resolved/acknowledged alerts")

    def clear_logs(self) -> None:
        with self.lock:
            self.logs.clear()

    def snapshot(self, include_admin_alerts: bool = False, admin_remaining_s: int = 0) -> Dict[str, Any]:
        with self.lock:
            now = time.time()
            remaining_buzzer = 0
            remaining_gps = 0
            if self.state == "ALERTED":
                remaining_buzzer = max(0, int(BUZZER_TIMEOUT_S - (now - self.state_entered_ts)))
            elif self.state == "ACQUIRING_GPS":
                remaining_gps = max(0, int(GPS_TIMEOUT_S - (now - self.state_entered_ts)))

            unacked_count = sum(
                1 for a in self.admin_alerts if a["type"] == "EMERGENCY" and not a["acknowledged"]
            )

            fix = dict(self.last_known_fix) if self.last_known_fix else None
            fix_age = int(now - fix["ts"]) if fix else None
            fix_fresh = (fix_age is not None and fix_age <= LIVE_FIX_STALE_S)

            lan_ip = get_lan_ip()
            phone_url = f"https://{lan_ip}:3443/mobile" if lan_ip else None
            phone_fix = self.source_fixes.get("PHONE_MOBILE")

            return {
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
                    "phone_url": phone_url,
                    "phone_connected": phone_fix is not None and (now - phone_fix["ts"]) <= 30.0,
                    "phone_fix": dict(phone_fix) if phone_fix else None,
                },
                "admin": {
                    "alerts": list(self.admin_alerts) if include_admin_alerts else [],
                    "unread_count": unacked_count,
                    "locked": not include_admin_alerts,
                    "session_remaining_s": admin_remaining_s if include_admin_alerts else 0,
                },
                "logs": self.logs[-80:],
            }


class SerialBridge:
    def __init__(self, device_state: DeviceState) -> None:
        self.device_state = device_state
        self.lock = threading.Lock()
        self.port_name: Optional[str] = None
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

    def connect(self, port: str, baud: int = 115200) -> None:
        if not HAS_PYSERIAL:
            raise HTTPException(status_code=500, detail="pyserial is not installed")
        self.disconnect()
        try:
            ser = serial.Serial(port, baudrate=baud, timeout=0.2)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Cannot open {port}: {exc}") from exc
        with self.lock:
            self.ser = ser
            self.port_name = port
            self.running = True
            self.last_status = "CONNECTED"
            self.logs.append({"time": time.strftime("%H:%M:%S"), "text": f"[SERIAL] Connected to {port} @ {baud}"})
        self.device_state.add_log(f"[SERIAL] Connected to physical ESP32 on {port}")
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
        gps_re = re.compile(r"\[GPS\]\s+FIX\s+lat=([-+]?\d+(?:\.\d+)?)\s+lon=([-+]?\d+(?:\.\d+)?)(?:\s+sats=(\d+))?")
        while True:
            with self.lock:
                if not self.running or self.ser is None:
                    return
                ser = self.ser
                port_label = self.port_name or "USB"
            try:
                raw = ser.readline()
            except Exception as exc:
                with self.lock:
                    self.logs.append({"time": time.strftime("%H:%M:%S"), "text": f"[SERIAL ERROR] {exc}"})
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

                    self.device_state.add_log(f"[{port_label}] {text}")

                    gm = gps_re.search(text)
                    if gm:
                        lat = float(gm.group(1))
                        lon = float(gm.group(2))
                        sats = int(gm.group(3)) if gm.group(3) else None
                        self.device_state.update_live_fix(
                            lat,
                            lon,
                            source=f"ESP32 NEO-6M ({port_label})",
                            source_kind="ESP32_SERIAL",
                            sats=sats,
                        )

                    if "[STATUS:ALERT_SENT]" in text:
                        with self.device_state.lock:
                            lk = dict(self.device_state.last_known_fix) if self.device_state.last_known_fix else None
                            fresh = self.device_state._has_fresh_fix_locked(time.time())
                            msg = build_emergency_sms(fresh, lk, time.time())
                            self.device_state.push_admin_alert("EMERGENCY", msg, lk, source=f"ESP32 ({port_label})")

                    if "[STATUS:CANCELLED]" in text:
                        with self.device_state.lock:
                            lk = dict(self.device_state.last_known_fix) if self.device_state.last_known_fix else None
                            self.device_state.push_admin_alert("CANCELLED", build_cancelled_sms(), lk, source=f"ESP32 ({port_label})")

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


device_state = DeviceState()
serial_bridge = SerialBridge(device_state)


def full_payload(include_admin_alerts: bool = False, admin_remaining_s: int = 0) -> Dict[str, Any]:
    return {
        "device": device_state.snapshot(
            include_admin_alerts=include_admin_alerts,
            admin_remaining_s=admin_remaining_s,
        ),
        "serial": serial_bridge.snapshot(),
    }


def payload_for_token(token: Optional[str] = None) -> Dict[str, Any]:
    rem = admin_token_remaining_s(token)
    return full_payload(include_admin_alerts=(rem > 0), admin_remaining_s=rem)


async def _broadcast_async() -> None:
    public_payload = json.dumps(full_payload(include_admin_alerts=False))
    with _ws_lock:
        clients = list(_ws_clients.items())
    dead: List[WebSocket] = []
    for ws, tok in clients:
        try:
            rem = admin_token_remaining_s(tok)
            if rem > 0:
                await ws.send_text(
                    json.dumps(full_payload(include_admin_alerts=True, admin_remaining_s=rem))
                )
            else:
                await ws.send_text(public_payload)
        except Exception:
            dead.append(ws)
    if dead:
        with _ws_lock:
            for ws in dead:
                _ws_clients.pop(ws, None)


def notify_ws_clients() -> None:
    if _main_loop is not None and _main_loop.is_running():
        asyncio.run_coroutine_threadsafe(_broadcast_async(), _main_loop)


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


@app.get("/api/state")
def get_state(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    return payload_for_token(x_admin_token)


@app.post("/api/admin/login")
def admin_login(req: AdminLoginRequest) -> Dict[str, Any]:
    if not hmac.compare_digest(req.password, ADMIN_PASSWORD):
        raise HTTPException(status_code=401, detail="Invalid admin password")
    token, ttl_s = create_admin_token()
    res = full_payload(include_admin_alerts=True, admin_remaining_s=ttl_s)
    res["token"] = token
    return res


@app.post("/api/admin/logout")
def admin_logout(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if x_admin_token:
        with _auth_lock:
            _revoked_tokens.add(x_admin_token)
    return full_payload(include_admin_alerts=False)


@app.get("/api/admin/alerts")
def get_admin_alerts(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    return payload_for_token(x_admin_token)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    init_token = ws.query_params.get("token")
    with _ws_lock:
        _ws_clients[ws] = init_token
    try:
        rem = admin_token_remaining_s(init_token)
        await ws.send_text(
            json.dumps(full_payload(include_admin_alerts=(rem > 0), admin_remaining_s=rem))
        )
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if msg.get("type") == "admin_auth":
                tok = msg.get("token")
                with _ws_lock:
                    _ws_clients[ws] = tok
                rem = admin_token_remaining_s(tok)
                await ws.send_text(
                    json.dumps(full_payload(include_admin_alerts=(rem > 0), admin_remaining_s=rem))
                )
            elif msg.get("type") == "live_location":
                lat = msg.get("lat")
                lon = msg.get("lon")
                acc = msg.get("accuracy_m")
                src = msg.get("source") or "Laptop / Browser GPS"
                kind = msg.get("source_kind") or "LAPTOP_BROWSER"
                if lat is not None and lon is not None:
                    device_state.update_live_fix(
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
    req: SourceModeRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    device_state.set_preferred_source(req.mode)
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/location/live")
async def post_live_location(
    req: LiveLocationRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    device_state.update_live_fix(
        req.lat,
        req.lon,
        source=req.source,
        source_kind=req.source_kind,
        accuracy_m=req.accuracy_m,
    )
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/location/laptop-os")
async def read_windows_os_location(
    x_admin_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """Read real-time location from Windows Location Services (no synthetic fallback)."""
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
        device_state.update_live_fix(
            lat,
            lon,
            source="Laptop OS Location (Windows)",
            source_kind="LAPTOP_BROWSER",
            accuracy_m=acc,
        )
        await _broadcast_async()
        res = payload_for_token(x_admin_token)
        res["ok"] = True
        res["detail"] = f"Locked {lat:.6f}, {lon:.6f}"
        return res

    status_label = parts[0] if parts and parts[0] else "Unavailable"
    device_state.add_log(
        f"[GPS] Laptop Windows Location returned {status_label} (enable Windows Location Services or use Browser/Phone GPS)"
    )
    await _broadcast_async()
    res = payload_for_token(x_admin_token)
    res["ok"] = False
    res["detail"] = f"Windows Location Services status: {status_label}"
    return res


@app.post("/api/user/button")
async def user_button(
    req: PressRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    outcome = device_state.press_button(req.duration_ms)
    await _broadcast_async()
    res = payload_for_token(x_admin_token)
    res["outcome"] = outcome
    return res


@app.post("/api/user/profile")
async def update_user_profile(
    req: UserProfileRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    with device_state.lock:
        if req.student_name.strip():
            device_state.user_profile["student_name"] = req.student_name.strip()
        if req.student_id.strip():
            device_state.user_profile["student_id"] = req.student_id.strip()
        device_state.user_profile["note"] = req.note.strip()
        device_state.add_log(
            f"[USER] Updated info: {device_state.user_profile['student_name']} ({device_state.user_profile['student_id']})"
        )
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/admin/ack/{alert_id}")
async def admin_ack(
    alert_id: int, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    if not device_state.acknowledge_alert(alert_id):
        raise HTTPException(status_code=404, detail="Alert not found")
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/admin/clear")
async def admin_clear(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    require_admin_token(x_admin_token)
    device_state.clear_acknowledged()
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/logs/clear")
async def clear_device_logs(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    device_state.clear_logs()
    await _broadcast_async()
    return payload_for_token(x_admin_token)


@app.post("/api/serial/connect")
def serial_connect(
    req: SerialConnectRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    serial_bridge.connect(req.port, req.baud)
    return payload_for_token(x_admin_token)


@app.post("/api/serial/disconnect")
def serial_disconnect(x_admin_token: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    serial_bridge.disconnect()
    return payload_for_token(x_admin_token)


@app.post("/api/serial/send")
def serial_send(
    req: CliRequest, x_admin_token: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    serial_bridge.send_line(req.command)
    return payload_for_token(x_admin_token)
