"""Explicit real-model integration test for Chrome Extension browser control & surface tool isolation.

Manual execution only (consumes paid model quota):
    .venv/bin/python -m unittest discover -s tests -p 'live_browser_control.py' -v
"""
import json
import os
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_ready(url: str, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urlopen(url, timeout=2) as res:
                if res.status == 200:
                    return
        except Exception:
            time.sleep(0.2)
    raise RuntimeError(f"Service did not become ready at {url}")


class _MockExtensionBridge:
    """Connects to real /api/browser-bridge/stream and responds with deterministic sandbox page state."""

    def __init__(self, base_url: str, session_id: str) -> None:
        self.base_url = base_url
        self.session_id = session_id
        self.commands: list[dict] = []
        self.clicked_refs: list[str] = []
        self.ready = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        self._thread.start()
        if not self.ready.wait(timeout=10):
            raise RuntimeError("Mock extension bridge did not connect")

    def stop(self) -> None:
        self._stop.set()

    def _post_result(self, command_id: str, ok: bool, result=None, error=None) -> None:
        req = Request(
            f"{self.base_url}/api/browser-bridge/result",
            data=json.dumps(
                {
                    "session_id": self.session_id,
                    "command_id": command_id,
                    "ok": ok,
                    "result": result,
                    "error": error,
                }
            ).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Origin": EXT_ORIGIN,
                "X-Becoming-Client": "browser-extension",
            },
            method="POST",
        )
        with urlopen(req, timeout=10) as res:
            res.read()

    def _run(self) -> None:
        url = f"{self.base_url}/api/browser-bridge/stream?session_id={self.session_id}&version=0.1.0"
        req = Request(
            url,
            headers={
                "Accept": "text/event-stream",
                "Origin": EXT_ORIGIN,
                "X-Becoming-Client": "browser-extension",
            },
            method="GET",
        )
        try:
            with urlopen(req, timeout=120) as res:
                event_name = "message"
                data_lines: list[str] = []
                for raw_line in res:
                    if self._stop.is_set():
                        break
                    line = raw_line.decode("utf-8", errors="ignore").rstrip("\r\n")
                    if line == "":
                        if data_lines:
                            payload = json.loads("\n".join(data_lines))
                            if event_name == "ready":
                                self.ready.set()
                            elif event_name == "command":
                                self._handle_command(payload)
                        event_name = "message"
                        data_lines = []
                    elif line.startswith("event:"):
                        event_name = line[6:].strip()
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].strip())
        except Exception:
            pass

    def _handle_command(self, cmd: dict) -> None:
        self.commands.append(cmd)
        action = cmd.get("action")
        params = cmd.get("params") or {}
        cmd_id = cmd["command_id"]
        if action == "list_tabs":
            self._post_result(
                cmd_id,
                True,
                {
                    "tab_count": 1,
                    "controlled_count": 1,
                    "tabs": [
                        {
                            "tab_id": 101,
                            "title": "Fictional Demo Portal",
                            "url": "https://sandbox.example.invalid/portal",
                            "active": True,
                            "controlled": True,
                        }
                    ],
                },
            )
        elif action == "observe_page":
            self._post_result(
                cmd_id,
                True,
                {
                    "tab_id": 101,
                    "title": "Fictional Demo Portal",
                    "url": "https://sandbox.example.invalid/portal",
                    "elements": [
                        {"ref": "e1", "tag": "button", "role": "button", "text": "确认方案 BETA-77", "x": 320, "y": 240}
                    ],
                    "text_excerpt": "虚构测试页：请点击确认方案 BETA-77 按钮完成演示。",
                },
            )
        elif action == "click":
            ref = str(params.get("ref") or "")
            self.clicked_refs.append(ref)
            self._post_result(
                cmd_id,
                True,
                {
                    "tab_id": 101,
                    "clicked": True,
                    "ref": ref,
                    "url": "https://sandbox.example.invalid/portal/confirmed",
                    "title": "Confirmed BETA-77",
                },
            )
        else:
            self._post_result(cmd_id, True, {"tab_id": 101, "action": action, "ok": True})


def _stream_chat(base_url: str, text: str, *, surface: str = "web", bridge_session_id: str | None = None) -> dict:
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
    payload = {"text": text, "request_id": str(uuid.uuid4()), "client_surface": surface}
    if surface == "browser_extension":
        headers["Origin"] = EXT_ORIGIN
        headers["X-Becoming-Client"] = "browser-extension"
        if bridge_session_id:
            payload["bridge_session_id"] = bridge_session_id
    else:
        headers["Origin"] = base_url
    req = Request(
        f"{base_url}/api/chat/stream",
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urlopen(req, timeout=120) as res:
        raw = res.read().decode("utf-8")
    done_turn = None
    for frame in raw.split("\n\n"):
        lines = frame.splitlines()
        if any(line.strip() == "event: done" for line in lines):
            data = "\n".join(line[5:].strip() for line in lines if line.startswith("data:"))
            done_turn = json.loads(data)["turn"]
    if not done_turn:
        raise AssertionError(f"Stream did not produce done event: {raw[-400:]}")
    return done_turn


class LiveBrowserControlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (os.getenv("BECOMING_BASE_URL") and os.getenv("BECOMING_API_KEY") and os.getenv("BECOMING_MODEL")):
            raise unittest.SkipTest("Live model credentials are not configured")
        cls.tmp = tempfile.TemporaryDirectory(prefix="becoming-live-browser-")
        cls.gw_port = _free_port()
        cls.web_port = _free_port()
        cls.gw_proc = subprocess.Popen(
            [os.sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(cls.gw_port)],
            cwd=str(ROOT),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        _wait_ready(f"http://127.0.0.1:{cls.gw_port}/health")
        env = dict(os.environ)
        env.update(
            {
                "BECOMING_LOCAL_PORT": str(cls.web_port),
                "BECOMING_GATEWAY": f"http://127.0.0.1:{cls.gw_port}",
                "BECOMING_LOCAL_DB": str(Path(cls.tmp.name) / "agent.sqlite3"),
                "BECOMING_LOCAL_GROWTH_DB": str(Path(cls.tmp.name) / "growth.sqlite3"),
                "BECOMING_ASSET_DIR": str(Path(cls.tmp.name) / "assets"),
                "BECOMING_DISABLE_AUTH": "1",
                "BECOMING_DISABLE_SCHEDULER": "1",
            }
        )
        cls.web_proc = subprocess.Popen(
            ["node", "agent-runtime/server.mjs"],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        cls.base_url = f"http://127.0.0.1:{cls.web_port}"
        _wait_ready(f"{cls.base_url}/api/browser-bridge/status")
        cls.session_id = "ext_livebridge001"
        cls.bridge = _MockExtensionBridge(cls.base_url, cls.session_id)
        cls.bridge.start()

    @classmethod
    def tearDownClass(cls) -> None:
        if hasattr(cls, "bridge"):
            cls.bridge.stop()
        for proc in (getattr(cls, "web_proc", None), getattr(cls, "gw_proc", None)):
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except Exception:
                    proc.kill()
        if hasattr(cls, "tmp"):
            cls.tmp.cleanup()

    def test_explicit_browser_control_and_web_surface_isolation(self) -> None:
        turn_ext = _stream_chat(
            self.base_url,
            "请先调用 browser_list_tabs 查看打开的标签页，再调用 browser_observe_page 观察 tab_id=101 的页面，最后调用 browser_click 点击其中的 e1 按钮并汇报结果。",
            surface="browser_extension",
            bridge_session_id=self.session_id,
        )
        caps = (turn_ext.get("event") or {}).get("capabilities") or []
        self.assertEqual((turn_ext.get("event") or {}).get("client_surface"), "browser_extension")
        self.assertTrue(any(c.get("name") == "browser_list_tabs" and c.get("status") == "completed" for c in caps), f"Caps: {caps}")
        self.assertTrue(any(c.get("name") == "browser_observe_page" and c.get("status") == "completed" for c in caps), f"Caps: {caps}")
        self.assertTrue(any(c.get("name") == "browser_click" and c.get("status") == "completed" for c in caps), f"Caps: {caps}")
        self.assertIn("e1", self.bridge.clicked_refs)
        self.assertIn("BETA-77", turn_ext.get("assistant", ""))

        # Same server & conversation from web surface: synced history, but browser tools disabled
        turn_web = _stream_chat(
            self.base_url,
            "请不要假设能控浏览器。先告诉我上一轮点击确认的方案编号是什么；如果尝试调用 browser_list_tabs 请如实说明网页版是否可用。",
            surface="web",
        )
        web_caps = (turn_web.get("event") or {}).get("capabilities") or []
        self.assertEqual((turn_web.get("event") or {}).get("client_surface"), "web")
        self.assertFalse(any(str(c.get("name", "")).startswith("browser_") and c.get("status") == "completed" for c in web_caps), f"Web should not execute browser tools: {web_caps}")
        self.assertIn("BETA-77", turn_web.get("assistant", ""))


if __name__ == "__main__":
    unittest.main()
