"""Explicit real-model integration test for desktop local filesystem read/write/edit capabilities.

Manual execution only (consumes paid model quota):
    .venv/bin/python -m unittest discover -s tests -p 'live_local_fs.py' -v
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
            data = "\n".join(line[5:].strip() for line in lines if line.startswith("data:"))
            done_turn = json.loads(data)["turn"]
    if not done_turn:
        raise AssertionError(f"Stream did not produce done event: {raw[-400:]}")
    return done_turn


class LiveLocalFsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (os.getenv("BECOMING_BASE_URL") and os.getenv("BECOMING_API_KEY") and os.getenv("BECOMING_MODEL")):
            raise unittest.SkipTest("Live model credentials are not configured")
        cls.tmp = tempfile.TemporaryDirectory(prefix="becoming-live-localfs-")
        cls.sandbox_dir = Path(cls.tmp.name) / "sandbox"
        cls.sandbox_dir.mkdir(parents=True, exist_ok=True)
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
                "BECOMING_DESKTOP_MODE": "1",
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

    def test_explicit_local_write_read_and_edit_file(self) -> None:
        target = self.sandbox_dir / "daily-note.md"
        turn_write = _stream_chat(
            self.base_url,
            f"请调用 local_write_file 工具在路径 {target} 创建一个文件，内容只写两行：第一行 `# Test Note`，第二行 `Milestone: ALPHA-101`。",
        )
        ev_w = (turn_write.get("event") or {}).get("capabilities") or []
        self.assertTrue(any(e.get("name") == "local_write_file" and e.get("status") == "completed" for e in ev_w), f"Events: {ev_w}")
        self.assertTrue(target.exists())
        self.assertIn("ALPHA-101", target.read_text(encoding="utf-8"))

        turn_edit = _stream_chat(
            self.base_url,
            f"请先调用 local_read_file 读取 {target}，再调用 local_edit_file 把其中的 `ALPHA-101` 改为 `BETA-202`，完成后告诉我结果。",
        )
        ev_e = (turn_edit.get("event") or {}).get("capabilities") or []
        self.assertTrue(any(e.get("name") == "local_read_file" and e.get("status") == "completed" for e in ev_e), f"Events: {ev_e}")
        self.assertTrue(any(e.get("name") == "local_edit_file" and e.get("status") == "completed" for e in ev_e), f"Events: {ev_e}")
        final_text = target.read_text(encoding="utf-8")
        self.assertIn("BETA-202", final_text)
        self.assertNotIn("ALPHA-101", final_text)


if __name__ == "__main__":
    unittest.main()
