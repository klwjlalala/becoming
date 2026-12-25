"""Explicit real-model integration test for file upload & agent file reading capabilities.

Manual execution only (consumes paid model quota):
    .venv/bin/python -m unittest discover -s tests -p 'live_file_upload.py' -v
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
from urllib.parse import quote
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


def _stream_chat(base_url: str, text: str, file_ids: list[str] | None = None) -> dict:
    payload: dict = {"text": text, "request_id": str(uuid.uuid4())}
    if file_ids:
        payload["file_ids"] = file_ids
    req = Request(
        f"{base_url}/api/chat/stream",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "text/event-stream", "Origin": base_url},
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


class LiveFileUploadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (os.getenv("BECOMING_BASE_URL") and os.getenv("BECOMING_API_KEY") and os.getenv("BECOMING_MODEL")):
            raise unittest.SkipTest("Live model credentials are not configured")
        cls.tmp = tempfile.TemporaryDirectory(prefix="becoming-live-files-")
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
        _wait_ready(f"{cls.base_url}/api/status")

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

    def test_explicit_read_uploaded_file_and_list_uploaded_files(self) -> None:
        # Create a fictional large file (>4500 chars) so the agent must call read_uploaded_file.
        lines = [f"第 {i} 行：常规项目进度记录，暂无特殊变更说明。" for i in range(1, 260)]
        lines[210] = "第 211 行：核心验收暗号 = SOLAR-FINCH-7391，预计里程碑交付日期为 2027-03-18。"
        content = "\n".join(lines).encode("utf-8")

        upload_req = Request(
            f"{self.base_url}/api/files",
            data=content,
            headers={
                "Origin": self.base_url,
                "Content-Type": "text/plain; charset=utf-8",
                "X-File-Name": quote("虚构项目周报.txt"),
            },
            method="POST",
        )
        with urlopen(upload_req, timeout=30) as res:
            self.assertEqual(res.status, 201)
            uploaded = json.loads(res.read().decode("utf-8"))["file"]

        file_id = uploaded["id"]
        turn = _stream_chat(
            self.base_url,
            f"请调用 read_uploaded_file 工具检索我刚上传的文件（file_id={file_id}）里的“核心验收暗号”和里程碑交付日期，并原样告诉我。",
            file_ids=[file_id],
        )
        cap_events = (turn.get("event") or {}).get("capabilities") or []
        read_ev = next((e for e in cap_events if e.get("name") == "read_uploaded_file" and e.get("status") == "completed"), None)
        self.assertIsNotNone(read_ev, f"Expected completed read_uploaded_file event, got: {cap_events}")
        self.assertIn("SOLAR-FINCH-7391", turn.get("assistant", ""))
        self.assertEqual(len(turn.get("user_attachments") or []), 1)

        follow = _stream_chat(
            self.base_url,
            "请调用 list_uploaded_files 工具确认当前会话中已上传的文件列表，并报出文件名。",
        )
        follow_events = (follow.get("event") or {}).get("capabilities") or []
        list_ev = next((e for e in follow_events if e.get("name") == "list_uploaded_files" and e.get("status") == "completed"), None)
        self.assertIsNotNone(list_ev, f"Expected completed list_uploaded_files event, got: {follow_events}")
        self.assertIn("虚构项目周报.txt", follow.get("assistant", ""))


if __name__ == "__main__":
    unittest.main()
