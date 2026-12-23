"""Explicit real-model integration test for chat scheduled task tools.

Manual execution only (consumes live model quota):
    python -m unittest discover -s tests -p 'live_scheduler.py' -v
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

ROOT = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_ready(url: str, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            with urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception as exc:
            last_err = exc
            time.sleep(0.25)
    raise RuntimeError(f"Service not ready at {url}: {last_err}")


class LiveSchedulerTests(unittest.TestCase):
    def setUp(self):
        if not (os.environ.get("BECOMING_BASE_URL") and os.environ.get("BECOMING_API_KEY") and os.environ.get("BECOMING_MODEL")):
            self.skipTest("Requires BECOMING_BASE_URL, BECOMING_API_KEY, and BECOMING_MODEL")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.gw_port = _free_port()
        self.web_port = _free_port()
        self.origin = f"http://127.0.0.1:{self.web_port}"

        gw_env = os.environ.copy()
        self.gw = subprocess.Popen(
            [os.sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(self.gw_port)],
            cwd=str(ROOT),
            env=gw_env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self._stop_proc, self.gw)
        _wait_ready(f"http://127.0.0.1:{self.gw_port}/health")

        web_env = os.environ.copy()
        web_env.update({
            "BECOMING_LOCAL_PORT": str(self.web_port),
            "BECOMING_LOCAL_DB": str(Path(self.tmp.name) / "live-sched.sqlite3"),
            "BECOMING_LOCAL_GROWTH_DB": str(Path(self.tmp.name) / "live-sched.growth.sqlite3"),
            "BECOMING_GATEWAY": f"http://127.0.0.1:{self.gw_port}",
            "BECOMING_ENABLE_LONG_MEMORY": "0",
            "BECOMING_ENABLE_PERSONAL_UNDERSTANDING": "0",
            "BECOMING_DISABLE_SCHEDULER": "1",
            "BECOMING_DISABLE_AUTH": "1",
        })
        self.web = subprocess.Popen(
            ["node", "server.mjs"],
            cwd=str(ROOT / "agent-runtime"),
            env=web_env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self._stop_proc, self.web)
        _wait_ready(f"{self.origin}/api/status")

    @staticmethod
    def _stop_proc(proc: subprocess.Popen) -> None:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    def _chat(self, text: str) -> dict:
        import uuid
        body = json.dumps({"text": text, "request_id": str(uuid.uuid4())}).encode("utf-8")
        req = Request(
            f"{self.origin}/api/chat/stream",
            data=body,
            headers={"Content-Type": "application/json", "Origin": self.origin},
            method="POST",
        )
        with urlopen(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8")
        turn = None
        for frame in raw.split("\n\n"):
            if "event: done" in frame:
                for line in frame.splitlines():
                    if line.startswith("data:"):
                        turn = json.loads(line[5:].strip()).get("turn")
        self.assertIsNotNone(turn, f"No done frame returned: {raw[:400]}")
        return turn

    def _list_tasks(self) -> list[dict]:
        with urlopen(f"{self.origin}/api/scheduled-tasks", timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))["tasks"]

    def test_explicit_schedule_create_update_and_delete(self):
        # 1. Explicitly create a scheduled task through the real Agent loop
        self._chat(
            "请先调用 discover_capabilities 搜索定时任务工具，然后明确调用 schedule_create 工具，"
            "创建一个每天 21:30 执行的定时任务：name='虚构晚间复盘测试'，prompt='帮我做今晚复盘'，schedule_kind='daily'，time_of_day='21:30'。"
        )
        tasks = self._list_tasks()
        created = next((t for t in tasks if t["name"] == "虚构晚间复盘测试"), None)
        self.assertIsNotNone(created, f"Expected task in DB, got: {tasks}")
        self.assertEqual(created["schedule_kind"], "daily")
        self.assertEqual(created["time_of_day"], "21:30")
        self.assertTrue(created["enabled"])

        # 2. Explicitly pause via schedule_update
        self._chat(f"请明确调用 schedule_update 工具，将 id='{created['id']}' 的定时任务设置 enabled=false 暂停。")
        tasks = self._list_tasks()
        paused = next((t for t in tasks if t["id"] == created["id"]), None)
        self.assertIsNotNone(paused)
        self.assertFalse(paused["enabled"])

        # 3. Explicitly delete via schedule_delete
        self._chat(f"请明确调用 schedule_delete 工具，删除 id='{created['id']}' 的定时任务。")
        tasks = self._list_tasks()
        self.assertFalse(any(t["id"] == created["id"] for t in tasks))
