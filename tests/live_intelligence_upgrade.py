"""Manual real-model integration tests for reasoning effort, calculate, and web_search capabilities.

Run explicitly only when authorized and BECOMING_BASE_URL, BECOMING_API_KEY, BECOMING_MODEL are set:
    .venv/bin/python -m unittest discover -s tests -p 'live_intelligence_upgrade.py' -v
"""
import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from urllib.request import Request, urlopen


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_ready(url: str, timeout: float = 12.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urlopen(url, timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f"Service did not become ready: {url}")


def _stream_chat(base_url: str, text: str, request_id: str, reasoning_effort: str = "high") -> dict:
    req = Request(
        base_url + "/api/chat/stream",
        data=json.dumps({
            "text": text,
            "request_id": request_id,
            "reasoning_effort": reasoning_effort,
        }).encode("utf-8"),
        headers={"Content-Type": "application/json", "Origin": base_url},
        method="POST",
    )
    with urlopen(req, timeout=120) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    done_turn = None
    for frame in raw.split("\n\n"):
        if "event: done" in frame:
            for line in frame.splitlines():
                if line.startswith("data:"):
                    done_turn = json.loads(line[5:].strip()).get("turn")
    if not done_turn:
        raise AssertionError(f"No done turn in SSE stream: {raw[:400]}")
    return done_turn


@unittest.skipUnless(
    os.environ.get("BECOMING_BASE_URL") and os.environ.get("BECOMING_API_KEY") and os.environ.get("BECOMING_MODEL"),
    "Real-model credentials not configured",
)
class LiveIntelligenceUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.repo_root = Path(__file__).resolve().parent.parent
        self.tmp = tempfile.TemporaryDirectory(prefix="becoming-live-intel-")
        self.gw_port = _free_port()
        self.web_port = _free_port()
        self.base_url = f"http://127.0.0.1:{self.web_port}"
        env = dict(os.environ)
        self.gw = subprocess.Popen(
            [os.sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(self.gw_port)],
            cwd=str(self.repo_root),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        web_env = {
            **env,
            "BECOMING_LOCAL_PORT": str(self.web_port),
            "BECOMING_LOCAL_DB": str(Path(self.tmp.name) / "agent.sqlite3"),
            "BECOMING_LOCAL_GROWTH_DB": str(Path(self.tmp.name) / "growth.sqlite3"),
            "BECOMING_GATEWAY": f"http://127.0.0.1:{self.gw_port}",
            "BECOMING_ENABLE_LONG_MEMORY": "0",
            "BECOMING_ENABLE_PERSONAL_UNDERSTANDING": "0",
            "BECOMING_DISABLE_SCHEDULER": "1",
            "BECOMING_DISABLE_AUTH": "1",
        }
        self.web = subprocess.Popen(
            ["node", "server.mjs"],
            cwd=str(self.repo_root / "agent-runtime"),
            env=web_env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        _wait_ready(f"http://127.0.0.1:{self.gw_port}/health")
        _wait_ready(f"{self.base_url}/api/status")

    def tearDown(self):
        for proc in (self.web, self.gw):
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
        self.tmp.cleanup()

    def test_explicit_calculate_and_web_search_with_high_reasoning(self):
        calc_turn = _stream_chat(
            self.base_url,
            "请调用 calculate 工具精确计算 compound(100000, 0.05, 10) 并保留 2 位小数。",
            "44444444-4444-4444-8444-444444444444",
            reasoning_effort="high",
        )
        caps = calc_turn.get("event", {}).get("capabilities", [])
        self.assertTrue(any(c.get("name") == "calculate" and c.get("status") == "completed" for c in caps))
        self.assertIn("162", calc_turn.get("assistant", ""))

        search_turn = _stream_chat(
            self.base_url,
            "请调用 web_search 工具搜索 Python 3.13 release notes，并给出至少一条搜索到的标题。",
            "55555555-5555-4555-8555-555555555555",
            reasoning_effort="medium",
        )
        search_caps = search_turn.get("event", {}).get("capabilities", [])
        self.assertTrue(any(c.get("name") == "web_search" and c.get("status") == "completed" for c in search_caps))


if __name__ == "__main__":
    unittest.main()
