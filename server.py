"""Zero-install Phone-as-a-Wireless-Mouse server.

Serves the mobile touch-mouse frontend over HTTP/HTTPS tunnel and translates
real-time WebSocket gesture messages into OS-level mouse actions.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import queue
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
from pathlib import Path
from typing import Callable

import qrcode
from aiohttp import WSMsgType, web
from pynput.keyboard import Controller as KeyboardController, Key
from pynput.mouse import Button, Controller

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
HOST = "0.0.0.0"
PORT = int(os.environ.get("MOUSE_PORT", "8080"))
TUNNEL_TIMEOUT_SEC = float(os.environ.get("MOUSE_TUNNEL_TIMEOUT", "25"))

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s: %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("wireless-mouse")

mouse = Controller()
keyboard = KeyboardController()
SESSION_TOKEN = f"{secrets.randbelow(9000) + 1000}"
connected_clients: set[web.WebSocketResponse] = set()

SPECIAL_KEYS: dict[str, Key] = {
    "ENTER": Key.enter,
    "BACKSPACE": Key.backspace,
    "TAB": Key.tab,
    "ESC": Key.esc,
    "ESCAPE": Key.esc,
    "SPACE": Key.space,
    "DELETE": Key.delete,
    "DEL": Key.delete,
    "UP": Key.up,
    "DOWN": Key.down,
    "LEFT": Key.left,
    "RIGHT": Key.right,
    "HOME": Key.home,
    "END": Key.end,
    "VOL_UP": Key.media_volume_up,
    "VOL_DOWN": Key.media_volume_down,
    "MUTE": Key.media_volume_mute,
}

MODIFIER_KEYS: dict[str, Key] = {
    "SHIFT": Key.shift,
    "CTRL": Key.ctrl,
    "CONTROL": Key.ctrl,
    "ALT": Key.alt,
    "WIN": Key.cmd,
    "CMD": Key.cmd,
    "META": Key.cmd,
    "SUPER": Key.cmd,
}


def _resolve_combo_target(key_token: str) -> Key | str | None:
    """Resolve a target key token in a combo to a pynput Key or single character."""
    if not key_token:
        return None
    upper = key_token.strip().upper()
    if upper in SPECIAL_KEYS:
        return SPECIAL_KEYS[upper]
    if upper in MODIFIER_KEYS:
        return MODIFIER_KEYS[upper]
    if len(key_token) == 1:
        # Normalize single ASCII letters to lowercase so Windows sends virtual keycodes
        # instead of Unicode events during modifier combos (e.g. CTRL+SHIFT:T).
        return key_token.lower() if "A" <= key_token <= "Z" else key_token
    return None


def _execute_combo(mods_str: str, key_str: str) -> None:
    """Press modifier keys, tap the target key, and cleanly release modifiers."""
    target = _resolve_combo_target(key_str)
    if target is None:
        return

    mods: list[Key] = []
    for part in mods_str.split("+"):
        mod_key = MODIFIER_KEYS.get(part.strip().upper())
        if mod_key is not None and mod_key not in mods:
            mods.append(mod_key)

    pressed: list[Key] = []
    try:
        for mod in mods:
            keyboard.press(mod)
            pressed.append(mod)
        keyboard.press(target)
        keyboard.release(target)
    finally:
        for mod in reversed(pressed):
            try:
                keyboard.release(mod)
            except Exception:
                pass

_TRYCLOUDFLARE_RE = re.compile(r"https://[a-zA-Z0-9.-]+\.trycloudflare\.com")


def _ip_priority(addr: str) -> tuple[int, str]:
    """Rank non-virtual IPv4 addresses: USB tethering first, then Wi-Fi/LAN."""
    if addr.startswith(("192.168.42.", "192.168.137.")):
        return (0, addr)
    if addr.startswith("192.168.") and not addr.startswith("192.168.56."):
        return (1, addr)
    if addr.startswith("10."):
        return (2, addr)
    if addr.startswith("192.168.56."):
        return (4, addr)
    return (3, addr)


def _is_virtual_or_unusable(ip_obj: ipaddress.IPv4Address) -> bool:
    """Return True for loopback, link-local, or 172.16.0.0/12 virtual adapters."""
    if ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_multicast or ip_obj.is_unspecified:
        return True
    # Ignore 172.16.x.x - 172.31.x.x virtual adapter subnets (WSL, Hyper-V, Docker, etc.)
    if ip_obj in ipaddress.IPv4Network("172.16.0.0/12"):
        return True
    return False


def get_local_ips() -> list[str]:
    """Detect all active non-virtual local IPv4 addresses, prioritized for USB/Wi-Fi."""
    found: set[str] = set()

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(0.5)
            sock.connect(("8.8.8.8", 80))
            candidate = sock.getsockname()[0]
            ip_obj = ipaddress.ip_address(candidate)
            if isinstance(ip_obj, ipaddress.IPv4Address) and not _is_virtual_or_unusable(ip_obj):
                found.add(candidate)
    except OSError:
        pass

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addr = info[4][0]
            ip_obj = ipaddress.ip_address(addr)
            if isinstance(ip_obj, ipaddress.IPv4Address) and not _is_virtual_or_unusable(ip_obj):
                found.add(addr)
    except OSError:
        pass

    if not found:
        return ["127.0.0.1"]

    return sorted(found, key=_ip_priority)


def get_local_ip() -> str:
    """Return the highest-priority active local USB/LAN IPv4 address."""
    return get_local_ips()[0]


def _start_cloudflared_tunnel(port: int) -> tuple[str | None, Callable[[], None]]:
    """Start `cloudflared tunnel --url http://localhost:<port>` and capture https://*.trycloudflare.com."""
    cloudflared_bin = shutil.which("cloudflared")
    if not cloudflared_bin:
        logger.warning("cloudflared not found on PATH; skipping public tunnel.")
        return None, lambda: None

    logger.info("Starting public HTTPS tunnel via cloudflared...")
    try:
        proc = subprocess.Popen(
            [
                cloudflared_bin,
                "tunnel",
                "--url",
                f"http://localhost:{port}",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
    except OSError as exc:
        logger.warning("Failed to start cloudflared tunnel: %s", exc)
        return None, lambda: None

    url_queue: queue.Queue[str | None] = queue.Queue(maxsize=1)

    def _reader() -> None:
        found = False
        assert proc.stdout is not None
        try:
            for line in proc.stdout:
                if not found:
                    match = _TRYCLOUDFLARE_RE.search(line)
                    if match:
                        found = True
                        url_queue.put(match.group(0))
        except Exception:
            pass
        finally:
            if not found:
                try:
                    url_queue.put_nowait(None)
                except queue.Full:
                    pass

    thread = threading.Thread(target=_reader, daemon=True)
    thread.start()

    def _cleanup() -> None:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except Exception:
                pass

    try:
        public_url = url_queue.get(timeout=TUNNEL_TIMEOUT_SEC)
    except queue.Empty:
        public_url = None

    if not public_url:
        _cleanup()
        logger.warning(
            "cloudflared tunnel unavailable (offline or timed out after %.0fs).",
            TUNNEL_TIMEOUT_SEC,
        )
        return None, lambda: None

    return public_url, _cleanup


def start_public_tunnel(port: int) -> tuple[str | None, str, Callable[[], None]]:
    """Start the automatic Cloudflare Quick Tunnel with clean offline fallback.

    Returns (public_https_base_url_or_None, mode_label, cleanup_callback).
    """
    if os.environ.get("MOUSE_DISABLE_TUNNEL", "").lower() in ("1", "true", "yes"):
        return None, "Local Wi-Fi Only (tunnel disabled)", lambda: None

    url, cleanup = _start_cloudflared_tunnel(port)
    if url:
        return url, "Public HTTPS Tunnel (cloudflared) + Local Wi-Fi", cleanup

    return None, "Local Wi-Fi Fallback (offline / tunnel unavailable)", lambda: None


def build_session_url(base_url: str, token: str) -> str:
    """Attach the session PIN query parameter to a base server URL."""
    return f"{base_url.rstrip('/')}/?token={token}"


def print_qr_banner(
    active_url: str,
    public_url: str | None,
    local_urls: list[str],
    token: str,
    tunnel_mode: str,
) -> None:
    """Print Public Tunnel & Local USB/LAN URLs, PIN token, and ASCII QR code."""
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    qr = qrcode.QRCode(
        version=1,
        error_correction=qrcode.constants.ERROR_CORRECT_L,
        box_size=1,
        border=2,
    )
    qr.add_data(active_url)
    qr.make(fit=True)

    print("\n" + "=" * 64)
    print("  Phone-as-a-Wireless-Mouse Server Ready")
    print(f"  Mode              : {tunnel_mode}")
    print(f"  Session PIN       : {token}")
    print(f"  Public Tunnel URL : {public_url or 'Unavailable (offline fallback)'}")
    for idx, lurl in enumerate(local_urls):
        label = "Local Wi-Fi URL   " if idx == 0 else "Alt Local IP URL  "
        print(f"  {label}: {lurl}")
    print(f"  Active QR Target  : {active_url}")
    print("=" * 64 + "\n")
    try:
        qr.print_ascii(invert=True)
    except UnicodeEncodeError:
        matrix = qr.get_matrix()
        for row in matrix:
            print("".join("##" if cell else "  " for cell in row))
    print("\n" + "=" * 64)
    if public_url:
        print("  Scan for Public Tunnel (any Wi-Fi / mobile data) or use")
        print("  the Local Wi-Fi URL when on the same Wi-Fi / USB network.")
    else:
        print("  Public tunnel unavailable; using Local Wi-Fi URL.")
        print("  Connect via same Wi-Fi network or USB Tethering.")
    print("  Press Ctrl+C to stop the server.")
    print("=" * 64 + "\n", flush=True)


async def index_handler(_request: web.Request) -> web.FileResponse:
    """Serve the main mobile touch controller page."""
    return web.FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-store"},
    )


async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    """Handle authenticated real-time mouse control commands over WebSocket."""
    peer = request.remote or "unknown"
    expected_token: str = request.app["session_token"]
    provided_token = request.query.get("token", "")

    if not provided_token or not secrets.compare_digest(provided_token, expected_token):
        logger.warning("Rejected unauthorized WebSocket connection from %s", peer)
        raise web.HTTPUnauthorized(text="Invalid or missing session token")

    ws = web.WebSocketResponse(heartbeat=15.0)
    await ws.prepare(request)
    connected_clients.add(ws)

    logger.info(
        "Authenticated client connected: %s (active clients: %d)",
        peer,
        len(connected_clients),
    )

    sensitivity = 1.5
    rem_x = 0.0
    rem_y = 0.0
    rem_scroll = 0.0
    dragging = False

    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                if msg.type == WSMsgType.ERROR:
                    logger.warning("WebSocket error from %s: %s", peer, ws.exception())
                continue

            raw_data = msg.data
            if not raw_data:
                continue
            data = raw_data.strip()
            if not data:
                continue

            if data.startswith("M:"):
                try:
                    dx_str, dy_str = data[2:].split(",", 1)
                    dx = float(dx_str) * sensitivity + rem_x
                    dy = float(dy_str) * sensitivity + rem_y
                    move_x = int(dx)
                    move_y = int(dy)
                    rem_x = dx - move_x
                    rem_y = dy - move_y
                    if move_x != 0 or move_y != 0:
                        mouse.move(move_x, move_y)
                except ValueError:
                    continue

            elif data == "C:L":
                mouse.click(Button.left, 1)

            elif data == "C:D":
                mouse.click(Button.left, 2)

            elif data == "C:R":
                mouse.click(Button.right, 1)

            elif data == "D:START":
                if not dragging:
                    mouse.press(Button.left)
                    dragging = True

            elif data == "D:END":
                if dragging:
                    mouse.release(Button.left)
                    dragging = False

            elif data.startswith("S:"):
                try:
                    raw_dy = float(data[2:])
                    total_scroll = raw_dy + rem_scroll
                    steps = int(total_scroll)
                    rem_scroll = total_scroll - steps
                    if steps != 0:
                        mouse.scroll(0, steps)
                except ValueError:
                    continue

            elif data.startswith("SENS:"):
                try:
                    val = float(data[5:])
                    sensitivity = max(0.1, min(5.0, val))
                except ValueError:
                    continue

            elif raw_data.startswith("K:CHAR:"):
                ch = raw_data[7:]
                if ch:
                    try:
                        keyboard.type(ch)
                    except Exception as exc:
                        logger.warning("Keyboard char error (%r): %s", ch, exc)

            elif data.startswith("K:SPECIAL:"):
                key_name = data[10:].strip().upper()
                target_key = SPECIAL_KEYS.get(key_name) or MODIFIER_KEYS.get(key_name)
                if target_key is not None:
                    try:
                        keyboard.tap(target_key)
                    except Exception as exc:
                        logger.warning("Keyboard special key error (%s): %s", key_name, exc)

            elif raw_data.startswith("K:COMBO:"):
                payload = raw_data[8:]
                mods_part, sep, key_part = payload.partition(":")
                if sep and key_part:
                    try:
                        _execute_combo(mods_part, key_part)
                    except Exception as exc:
                        logger.warning("Keyboard combo error (%r): %s", payload, exc)

            elif raw_data.startswith("K:TEXT:"):
                text = raw_data[7:]
                if text:
                    try:
                        keyboard.type(text.replace("\r\n", "\n"))
                    except Exception as exc:
                        logger.warning("Keyboard text error: %s", exc)

    finally:
        connected_clients.discard(ws)
        if dragging:
            try:
                mouse.release(Button.left)
            except Exception:
                pass
        logger.info(
            "Client disconnected: %s (active clients: %d)",
            peer,
            len(connected_clients),
        )

    return ws


async def _close_connected_clients(_app: web.Application) -> None:
    """Gracefully close all active WebSocket clients on server shutdown."""
    for client in list(connected_clients):
        if not client.closed:
            try:
                await client.close(message=b"Server shutting down")
            except Exception:
                pass
    connected_clients.clear()


def create_app(session_token: str | None = None) -> web.Application:
    """Construct and configure the aiohttp web application."""
    app = web.Application()
    app["session_token"] = session_token or SESSION_TOKEN
    app["connected_clients"] = connected_clients
    app.router.add_get("/", index_handler)
    app.router.add_get("/ws", ws_handler)
    app.router.add_static("/static/", path=STATIC_DIR, name="static")
    app.on_shutdown.append(_close_connected_clients)
    return app


def main() -> None:
    """Start the HTTP/WebSocket server, public Cloudflare tunnel, and QR banner."""
    if not STATIC_DIR.is_dir():
        raise FileNotFoundError(f"Static directory not found: {STATIC_DIR}")

    local_ips = get_local_ips()
    local_urls = [build_session_url(f"http://{ip}:{PORT}", SESSION_TOKEN) for ip in local_ips]

    tunnel_base, tunnel_mode, cleanup_tunnel = start_public_tunnel(PORT)
    public_url = build_session_url(tunnel_base, SESSION_TOKEN) if tunnel_base else None
    active_url = public_url or local_urls[0]

    print_qr_banner(
        active_url=active_url,
        public_url=public_url,
        local_urls=local_urls,
        token=SESSION_TOKEN,
        tunnel_mode=tunnel_mode,
    )

    app = create_app(SESSION_TOKEN)

    async def _on_cleanup(_app: web.Application) -> None:
        cleanup_tunnel()

    app.on_cleanup.append(_on_cleanup)

    try:
        web.run_app(app, host=HOST, port=PORT, print=None)
    finally:
        cleanup_tunnel()


if __name__ == "__main__":
    main()
