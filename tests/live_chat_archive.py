"""Explicit real-model integration test for chat outcome archive tools.

Manual execution only (consumes live model quota):
    python -m unittest discover -s tests -p 'live_chat_archive.py' -v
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


class LiveChatArchiveTests(unittest.TestCase):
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
            "BECOMING_LOCAL_DB": str(Path(self.tmp.name) / "live-archive.sqlite3"),
            "BECOMING_LOCAL_GROWTH_DB": str(Path(self.tmp.name) / "live-archive.growth.sqlite3"),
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

    def _api_json(self, path: str, method: str = "GET", payload: dict | None = None) -> dict:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Origin": self.origin}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = Request(f"{self.origin}{path}", data=data, headers=headers, method=method)
        with urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def test_explicit_archive_propose_create_and_update(self):
        # 1. Explicitly instruct real Agent to propose a create archive card
        create_turn = self._chat(
            "请明确调用 propose_archive_card 工具（mode='create'，category='plan'），"
            "把以下虚构方案整理成一张归档建议卡片：title='虚构晨间阅读计划'，"
            "summary='每天早餐前阅读 20 分钟并写一句笔记'，"
            "content='1. 固定 07:30 开始\n2. 阅读 20 分钟\n3. 写一句收获'。"
        )
        cap_events = create_turn.get("event", {}).get("capabilities", [])
        self.assertTrue(
            any(e.get("name") == "propose_archive_card" and e.get("status") == "completed" for e in cap_events),
            f"Expected completed propose_archive_card event, got: {cap_events}",
        )
        suggestions = [b for b in create_turn.get("content_blocks", []) if b.get("type") == "archive_suggestion"]
        self.assertTrue(suggestions, f"Expected archive_suggestion block, got: {create_turn.get('content_blocks')}")
        first = suggestions[0]
        self.assertEqual(first.get("mode"), "create")

        # Must NOT be persisted before user clicks
        self.assertEqual(len(self._api_json("/api/chat-archives")["archives"]), 0)

        # Simulate user clicking the suggestion card
        created = self._api_json(
            "/api/chat-archives",
            method="POST",
            payload={
                "title": first["title"],
                "summary": first["summary"],
                "content": first["content"],
                "category": first["category"],
                "source_turn_id": create_turn["id"],
                "suggestion_id": first["suggestion_id"],
            },
        )["archive"]
        self.assertEqual(created["version"], 1)

        # 2. Explicitly instruct real Agent to read & propose updating that archived card
        update_turn = self._chat(
            f"请先调用 get_archive_card 读取 archive_id='{created['id']}' 的完整内容，"
            f"然后调用 propose_archive_card（mode='update'，target_id='{created['id']}'，category='plan'），"
            "在原内容基础上补充第 4 条：'周末整理本周 5 句读书笔记'。"
        )
        update_events = update_turn.get("event", {}).get("capabilities", [])
        self.assertTrue(
            any(e.get("name") == "get_archive_card" and e.get("status") == "completed" for e in update_events),
            f"Expected completed get_archive_card event, got: {update_events}",
        )
        self.assertTrue(
            any(e.get("name") == "propose_archive_card" and e.get("status") == "completed" for e in update_events),
            f"Expected completed propose_archive_card update event, got: {update_events}",
        )
        update_blocks = [b for b in update_turn.get("content_blocks", []) if b.get("type") == "archive_suggestion"]
        self.assertTrue(update_blocks, f"Expected update archive_suggestion block, got: {update_turn.get('content_blocks')}")
        second = update_blocks[0]
        self.assertEqual(second.get("mode"), "update")
        self.assertEqual(second.get("target_id"), created["id"])

        # Apply update as user click
        updated = self._api_json(
            f"/api/chat-archives/{created['id']}",
            method="PATCH",
            payload={
                "title": second["title"],
                "summary": second["summary"],
                "content": second["content"],
                "category": second["category"],
                "source_turn_id": update_turn["id"],
                "suggestion_id": second["suggestion_id"],
            },
        )["archive"]
        self.assertEqual(updated["version"], 2)

    def test_proactive_archive_suggestion_without_explicit_save_request(self):
        # User explores a substantive product direction WITHOUT asking to save/archive.
        # Either the main loop or the post-reply ChatArchiveAdvisor should attach an archive_suggestion chip.
        turn = self._chat(
            "我在做个人成长应用 Becoming 的「未来」模块，除了安排计划之外，"
            "如果能帮用户先推演并提前看见自己向往的未来生活瞬间，你觉得这个产品方向核心价值是什么、怎么设计体验闭环？"
        )
        blocks = [b for b in turn.get("content_blocks", []) if b.get("type") == "archive_suggestion"]
        self.assertTrue(
            blocks,
            f"Expected proactive archive_suggestion block without explicit save request; "
            f"event={turn.get('event')}, blocks={turn.get('content_blocks')}",
        )
        suggestion = blocks[0]
        self.assertIn(suggestion.get("category"), {"idea", "plan", "insight", "decision", "note"})
        self.assertTrue(suggestion.get("title") and suggestion.get("summary") and suggestion.get("content"))
        # Must still wait for user click before persisting into chat_archives
        listed = self._api_json("/api/chat-archives")
        self.assertEqual(listed.get("archives"), [])


if __name__ == "__main__":
    unittest.main()
