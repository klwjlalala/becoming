"""Real browser regression for issue #17, using a temporary DB and fake gateway."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from urllib.parse import urlparse, parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]

class Gateway(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if self.path == "/v1/llm/complete":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"text": "测试回复", "tool_calls": [], "finish_reason": "stop"}).encode())
        elif self.path == "/v1/llm/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            data = {"choices": [{"delta": {"content": "测试回复"}}]}
            self.wfile.write(("data: " + json.dumps(data) + "\n\ndata: [DONE]\n\n").encode())
        else:
            self.send_error(404)

    def log_message(self, *_):
        pass

def run_case(browser, base, scenario):
    ctx = browser.new_context()
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(base)
        expect(page.locator("#connection-indicator")).to_have_class("online-indicator connected")
        if scenario == "history":
            expect(page.locator(".turn-group")).not_to_have_count(0)
            expect(page.locator("#meaning-first")).to_have_count(0)
        elif scenario == "demo":
            expect(page.locator("#meaning-first")).to_be_visible()
            page.locator("#demo-open").click()
            expect(page.locator("#demo-notice")).to_be_visible()
            expect(page.locator("#meaning-first")).to_have_count(0)
        else:
            expect(page.locator("#meaning-first")).to_be_visible()

        with page.expect_response(lambda res: res.request.method == "POST" and "/api/meaning-explorations" in res.url) as creation:
            if scenario == "welcome":
                page.locator("#meaning-first").click()
            else:
                page.locator("#exploration-open").click()
                expect(page.locator("#exploration-dialog")).to_be_visible()
                page.locator("#exploration-new").click()
        assert creation.value.status == 201
        # Navigation may destroy the network response body; read the ID from the destination URL.
        page.wait_for_url("**/?exploration=*")
        exploration = parse_qs(urlparse(page.url).query)["exploration"][0]
        with urllib.request.urlopen(base + "/api/meaning-explorations") as response:
            assert any(item["id"] == exploration for item in json.load(response)["explorations"])
        expect(page.locator(".turn-group .assistant .message-bubble").last).to_contain_text("测试回复")
        # Confirm the opening turn is committed rather than just streaming.
        for _ in range(50):
            with urllib.request.urlopen(base + "/api/history?exploration=" + exploration) as response:
                history = json.load(response)
            if len(history["turns"]) == 1:
                break
            time.sleep(.1)
        assert len(history["turns"]) == 1, history
        assert history["turns"][0]["user"] == "开始人生意义探索"
        assert not errors, errors
        print("PASS:", scenario, flush=True)
    finally:
        ctx.close()

def main():
    gateway = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
    thread = threading.Thread(target=gateway.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            try:
                for scenario in ("welcome", "history", "demo"):
                    with tempfile.TemporaryDirectory() as directory:
                        with socket.socket() as sock:
                            sock.bind(("127.0.0.1", 0))
                            port = sock.getsockname()[1]
                        base = f"http://127.0.0.1:{port}"
                        env = {**os.environ, "BECOMING_LOCAL_PORT": str(port),
                               "BECOMING_LOCAL_DB": str(Path(directory) / "agent.sqlite3"),
                               "BECOMING_LOCAL_GROWTH_DB": str(Path(directory) / "growth.sqlite3"),
                               "BECOMING_GATEWAY": f"http://127.0.0.1:{gateway.server_port}",
                               "BECOMING_ENABLE_LONG_MEMORY": "0",
                               "BECOMING_ENABLE_PERSONAL_UNDERSTANDING": "0"}
                        process = subprocess.Popen(["node", "agent-runtime/server.mjs"], cwd=ROOT, env=env)
                        try:
                            for _ in range(100):
                                try:
                                    with urllib.request.urlopen(base + "/api/status", timeout=1):
                                        break
                                except OSError:
                                    time.sleep(.1)
                            else:
                                raise RuntimeError("Node server did not start")
                            if scenario == "history":
                                req = urllib.request.Request(base + "/api/chat/stream",
                                    data=json.dumps({"text":"已有聊天", "request_id":"bcb56b1e-57f8-4f58-9c55-0123456789ab"}).encode(),
                                    headers={"Content-Type":"application/json", "Origin":base})
                                with urllib.request.urlopen(req) as response:
                                    assert b"event: done" in response.read()
                            run_case(browser, base, scenario)
                        finally:
                            process.terminate()
                            process.wait(timeout=10)
            finally:
                browser.close()
    finally:
        gateway.shutdown()
        gateway.server_close()

if __name__ == "__main__":
    main()
