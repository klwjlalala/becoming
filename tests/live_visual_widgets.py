"""Explicit real-model integration test for rich editorial visual widgets.

Manual execution only (consumes live model quota):
    python -m unittest discover -s tests -p 'live_visual_widgets.py' -v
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


class LiveVisualWidgetsTests(unittest.TestCase):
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
            "BECOMING_LOCAL_DB": str(Path(self.tmp.name) / "live-visual.sqlite3"),
            "BECOMING_LOCAL_GROWTH_DB": str(Path(self.tmp.name) / "live-visual.growth.sqlite3"),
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
        with urlopen(req, timeout=90) as resp:
            raw = resp.read().decode("utf-8")
        turn = None
        for frame in raw.split("\n\n"):
            if "event: done" in frame:
                for line in frame.splitlines():
                    if line.startswith("data:"):
                        turn = json.loads(line[5:].strip()).get("turn")
        self.assertIsNotNone(turn, f"No done frame returned: {raw[:400]}")
        return turn

    def test_explicit_concept_diagram_card_grid_and_action_card(self):
        turn = self._chat(
            "请分别调用 concept_diagram_create（diagram_type='concentric'，展示最近发展区三层同心圆）、"
            "card_grid_create（展示认知科学与复杂系统 2 张知识卡片）和 action_card_create（展示一个可点击的认知探索行动卡），"
            "并把返回的 embed_marker 嵌入到对应的章节正文里。"
        )
        events = turn.get("event", {}).get("capabilities", [])
        for name in ("concept_diagram_create", "card_grid_create", "action_card_create"):
            self.assertTrue(
                any(e.get("name") == name and e.get("status") == "completed" for e in events),
                f"Missing completed {name}: {events}",
            )
        block_types = {b.get("type") for b in turn.get("content_blocks", [])}
        self.assertTrue({"concept_diagram", "card_grid", "action_card"}.issubset(block_types), block_types)


if __name__ == "__main__":
    unittest.main()
