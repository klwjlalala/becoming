"""Explicit real-model integration tests for Desktop Companion capabilities.

Manual execution only (consumes paid model quota):
    .venv/bin/python -m unittest discover -s tests -p 'live_desktop_companion.py' -v
"""
import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent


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


def _json_req(url: str, method: str = "GET", body: dict | None = None, headers: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    req = Request(url, data=data, headers=req_headers, method=method)
    with urlopen(req, timeout=90) as res:
        return res.status, json.loads(res.read().decode("utf-8"))


def _stream_chat(base_url: str, text: str) -> dict:
    req = Request(
        f"{base_url}/api/chat/stream",
        data=json.dumps({"text": text, "request_id": str(uuid.uuid4())}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "text/event-stream", "Origin": base_url},
        method="POST",
    )
    with urlopen(req, timeout=120) as res:
        raw = res.read().decode("utf-8")
    done_turn = None
    for frame in raw.split("\n\n"):
        lines = frame.splitlines()
        if any(line.strip() == "event: done" for line in lines):
            payload = "\n".join(line[5:].strip() for line in lines if line.startswith("data:"))
            done_turn = json.loads(payload)["turn"]
    if not done_turn:
        raise AssertionError(f"Stream did not produce done event: {raw[-400:]}")
    return done_turn


class LiveDesktopCompanionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (os.getenv("BECOMING_BASE_URL") and os.getenv("BECOMING_API_KEY") and os.getenv("BECOMING_MODEL")):
            raise unittest.SkipTest("Live model credentials are not configured")
        cls.tmp = tempfile.TemporaryDirectory(prefix="becoming-live-desktop-")
        cls.gw_port = _free_port()
        cls.web_port = _free_port()
        cls.desktop_token = "live-desktop-token-" + uuid.uuid4().hex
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
                "BECOMING_DISABLE_AUTH": "1",
                "BECOMING_DISABLE_SCHEDULER": "1",
                "BECOMING_DESKTOP_MODE": "1",
                "BECOMING_DESKTOP_TOKEN": cls.desktop_token,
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
        _wait_ready(f"{cls.base_url}/api/desktop/status")

    @classmethod
    def tearDownClass(cls) -> None:
        for proc in (getattr(cls, "web_proc", None), getattr(cls, "gw_proc", None)):
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except Exception:
                    proc.kill()
        if hasattr(cls, "tmp"):
            cls.tmp.cleanup()

    def test_explicit_today_summary_checkin_and_goal_plan(self) -> None:
        token_headers = {"X-Becoming-Desktop-Token": self.desktop_token}
        status, _ = _json_req(
            f"{self.base_url}/api/desktop/activity/ingest",
            method="POST",
            body={"app_name": "VS Code", "window_title": "demo-project", "category": "coding", "duration_seconds": 2400},
            headers=token_headers,
        )
        self.assertEqual(status, 201)

        # 1. Explicit today_activity_summary
        t1 = _stream_chat(self.base_url, "请明确调用 today_activity_summary 工具，告诉我今天在电脑上主要做了什么、投入了多少分钟。")
        cap_names_1 = [c["name"] for c in t1["event"].get("capabilities", []) if c.get("status") == "completed"]
        self.assertIn("today_activity_summary", cap_names_1)
        self.assertIn("VS Code", t1["assistant"])

        # 2. Explicit log_activity_checkin
        t2 = _stream_chat(self.base_url, "请明确调用 log_activity_checkin 工具，帮我补记一条今天的活动：标题为「午后散步」，类别 life，时长 25 分钟。")
        cap_names_2 = [c["name"] for c in t2["event"].get("capabilities", []) if c.get("status") == "completed"]
        self.assertIn("log_activity_checkin", cap_names_2)
        _, summary_after = _json_req(f"{self.base_url}/api/desktop/activity/summary")
        self.assertTrue(any("散步" in item["title"] for item in summary_after["summary"]["manual_checkins"]))

        # 3. Explicit goal_execution_plan
        t3 = _stream_chat(
            self.base_url,
            "请明确调用 goal_execution_plan 工具，为目标「6 周通过英语六级口语」生成 3 个阶段的推进路线，每天 40 分钟，并给出今天的第一步和 2 分钟保底版。",
        )
        cap_names_3 = [c["name"] for c in t3["event"].get("capabilities", []) if c.get("status") == "completed"]
        self.assertIn("goal_execution_plan", cap_names_3)
        plan_blocks = [b for b in t3.get("content_blocks", []) if b.get("type") == "goal_plan"]
        self.assertTrue(plan_blocks, "Expected goal_plan block to be persisted")
        self.assertGreaterEqual(len(plan_blocks[0]["milestones"]), 2)
        self.assertTrue(plan_blocks[0]["today_first_step"]["fallback_2min"])


if __name__ == "__main__":
    unittest.main()
