"""Explicit real-model integration test for proactive push & on_change dedup scheduling.

Manual execution only (consumes live model quota):
    python -m unittest discover -s tests -p 'live_proactive_push.py' -v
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


class LiveProactivePushTests(unittest.TestCase):
    def setUp(self):
        if not (os.environ.get("BECOMING_BASE_URL") and os.environ.get("BECOMING_API_KEY") and os.environ.get("BECOMING_MODEL")):
            self.skipTest("Requires BECOMING_BASE_URL, BECOMING_API_KEY, and BECOMING_MODEL")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.gw_port = _free_port()
        self.web_port = _free_port()
        self.origin = f"http://127.0.0.1:{self.web_port}"

        self.gw = subprocess.Popen(
            [os.sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(self.gw_port)],
            cwd=str(ROOT),
            env=os.environ.copy(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self._stop_proc, self.gw)
        _wait_ready(f"http://127.0.0.1:{self.gw_port}/health")

        web_env = os.environ.copy()
        web_env.update({
            "BECOMING_LOCAL_PORT": str(self.web_port),
            "BECOMING_LOCAL_DB": str(Path(self.tmp.name) / "live-push.sqlite3"),
            "BECOMING_LOCAL_GROWTH_DB": str(Path(self.tmp.name) / "live-push.growth.sqlite3"),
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

    def _api_json(self, path: str) -> dict:
        with urlopen(f"{self.origin}{path}", timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_explicit_on_change_monitor_creation_and_push_status_query(self):
        turn = self._chat(
            "请先调用 discover_capabilities 发现定时任务和推送渠道工具，"
            "然后调用 schedule_create 创建一个每天 09:00 执行的监听任务（name='AI 行业新动态监听'，"
            "schedule_kind='daily'，time_of_day='09:00'，notify_mode='on_change'，"
            "prompt='检索过去 24 小时 AI Agent 重要新动态并过滤已知新闻'），"
            "并调用 push_channels_status 查看当前推送与防重配置。"
        )
        events = turn.get("event", {}).get("capabilities", [])
        self.assertTrue(any(e.get("name") == "schedule_create" and e.get("status") == "completed" for e in events), events)
        self.assertTrue(any(e.get("name") == "push_channels_status" and e.get("status") == "completed" for e in events), events)
        tasks = self._api_json("/api/scheduled-tasks").get("tasks", [])
        self.assertEqual(len(tasks), 1)
        self.assertEqual(tasks[0].get("notify_mode"), "on_change")


if __name__ == "__main__":
    unittest.main()
