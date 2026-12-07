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
    requests = []

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        try:
            Gateway.requests.append(json.loads(raw))
        except (ValueError, TypeError):
            pass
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
        page.goto(base + ("/?chat=1" if scenario == "history" else ""))
        expect(page.locator("#connection-warning")).to_be_hidden()
        if scenario == "history":
            expect(page.locator(".turn-group")).not_to_have_count(0)
            expect(page.locator("#meaning-first")).to_have_count(0)
        elif scenario == "demo":
            page.locator("#global-chat-button").click()
            expect(page.locator("#meaning-first")).to_be_visible()
            page.locator("#demo-open").click()
            expect(page.locator("#demo-notice")).to_be_visible()
            expect(page.locator("#meaning-first")).to_have_count(0)
        else:
            expect(page.locator(".first-run-intro")).to_be_visible()

        with page.expect_response(lambda res: res.request.method == "POST" and "/api/meaning-explorations" in res.url) as creation:
            if scenario == "welcome":
                page.locator('[data-action="first-run-explore"]').click()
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


def run_product_case(browser, base):
    Gateway.requests.clear()
    ctx = browser.new_context()
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(base)
        expect(page.locator("#connection-warning")).to_be_hidden()
        expect(page.locator(".app-header")).to_be_visible()
        expect(page.locator(".sidebar")).to_have_count(0)
        expect(page.locator(".first-run-intro")).to_be_visible()
        page.locator("#theme-toggle").click()
        expect(page.locator("html")).to_have_attribute("data-theme", "dark")
        page.locator("#theme-toggle").click()
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        page.locator('[data-action="first-run-dismiss"]').click()
        expect(page.locator(".first-run-intro")).to_have_count(0)
        page.locator('[data-nav="future"]').click()
        expect(page.locator(".porch h1")).to_have_text("未来")
        expect(page.locator(".topbar")).to_have_count(0)
        expect(page.locator("#goal-create-form")).to_be_hidden()
        page.locator('[data-action="new-goal"]').click()
        page.locator("#goal-text").fill("取消的草稿")
        page.locator("#goal-text").press("Escape")
        expect(page.locator("#goal-create-form")).to_be_hidden()
        page.locator('[data-action="new-goal"]').click()
        expect(page.locator("#goal-text")).to_have_value("")
        expect(page.locator(".eyebrow,.welcome-kicker,.module-kicker,.section-kicker,.card-eyebrow")).to_have_count(0)
        expect(page.locator('[data-nav="future"]')).to_have_attribute("aria-current", "page")
        expect(page.locator('[data-nav="now"]')).not_to_have_attribute("aria-current", "page")

        page.locator("#goal-text").fill("开发一款自己的游戏")
        with page.expect_response(lambda res: res.request.method == "POST" and res.url.endswith("/api/goals")) as created_goal:
            page.locator("#goal-create-form button[type=submit]").click()
        assert created_goal.value.status == 201
        expect(page.locator(".goal-detail-header h2")).to_contain_text("开发一款自己的游戏")

        page.locator("#goal-motivation").fill("自由创作")
        page.locator("#goal-motivation-form button").click()
        expect(page.locator("#goal-motivation")).to_have_value("自由创作")
        page.locator("#goal-status").select_option("exploring")
        expect(page.locator("#goal-status")).to_have_value("exploring")
        page.locator("#goal-action-form input").fill("完成一个可运行的原型")
        with page.expect_response(lambda res: res.request.method == "POST" and "/actions" in res.url) as created_action:
            page.locator("#goal-action-form button").click()
        assert created_action.value.status == 201
        expect(page.locator(".record-row")).to_contain_text("完成一个可运行的原型")

        page.locator("#goal-reflection-form textarea").fill("第一次原型测试成功")
        with page.expect_response(lambda res: res.request.method == "POST" and "/reflections" in res.url) as created_reflection:
            page.locator("#goal-reflection-form button").click()
        assert created_reflection.value.status == 201
        expect(page.locator(".reflection-row")).to_contain_text("第一次原型测试成功")

        page.locator(".action-check input").check()
        expect(page.locator(".record-row .status-pill")).to_contain_text("已完成")
        page.locator(".record-row [data-action=edit-item]").click()
        page.locator("#record-edit-text").fill("完成一个可运行的原型（修改）")
        page.locator("#record-edit-form button[type=submit]").click()
        expect(page.locator(".record-row")).to_contain_text("原型（修改）")

        with page.expect_response(lambda res: res.request.method == "POST" and "/api/chat/stream" in res.url) as goal_chat:
            page.locator('[data-action="goal-ai"]').click()
        assert goal_chat.value.status == 200
        assert "scene=goal%3A" in goal_chat.value.url
        expect(page.locator(".turn-group .assistant .message-bubble").last).to_contain_text("测试回复")
        expect(page.locator(".message-row.user .message-bubble").last).to_contain_text("我想和你聊聊这个目标：开发一款自己的游戏")
        assert "开发一款自己的游戏" in Gateway.requests[-1]["messages"][0]["content"]
        expect(page.locator(".primary-nav")).to_be_hidden()
        expect(page.locator("#chat-context-label")).to_have_text("开发一款自己的游戏")
        expect(page.locator("#stop-button")).to_be_hidden()
        page.get_by_role("button",name="采纳为下一步").click()
        page.locator("#record-edit-text").fill("收录的一条行动")
        page.locator("#record-edit-form button[type=submit]").click()
        expect(page.locator("#record-edit-dialog")).to_be_hidden()
        page.locator("#chat-return").click()
        expect(page.locator(".goal-detail-header h2")).to_have_text("开发一款自己的游戏")
        expect(page.locator(".record-row").filter(has_text="收录的一条行动")).to_be_visible()
        page.once("dialog",lambda dialog:dialog.accept())
        page.locator(".record-row").filter(has_text="收录的一条行动").locator("[data-action=delete-item]").click()
        expect(page.locator(".record-row").filter(has_text="收录的一条行动")).to_have_count(0)

        page.locator('[data-nav="now"]').click()
        expect(page.locator(".porch h1")).to_have_text("现在")
        assert page.locator("#learning-list").evaluate("(el) => el.getBoundingClientRect().top < window.innerHeight")
        expect(page.locator('[data-nav="now"]')).to_have_attribute("aria-current", "page")
        expect(page.locator('[data-nav="future"]')).not_to_have_attribute("aria-current", "page")
        expect(page.locator("#learning-create-form")).to_be_hidden()
        page.locator('[data-action="new-learning"]').click()
        page.locator("#learning-topic").fill("Python 异步编程")
        before_calls = len(Gateway.requests)
        with page.expect_response(lambda res: res.request.method == "POST" and res.url.endswith("/api/learning")) as created_learning:
            page.locator("#learning-create-form button[type=submit]").click()
        assert created_learning.value.status == 201
        expect(page.locator(".learning-workbench h1")).to_have_text("Python 异步编程")
        assert len(Gateway.requests) == before_calls
        page.locator("input[name='intention']").fill("理解事件循环并完成练习")
        page.locator("textarea[name='notes']").fill("已理解 Promise 与 async/await")
        expect(page.locator("#learning-save-state")).to_have_text("已保存")
        with page.expect_response(lambda res: res.request.method == "POST" and "/api/chat/stream" in res.url) as learning_chat:
            page.locator('[data-action="continue-learning"]').click()
        assert learning_chat.value.status == 200
        assert "scene=learning%3A" in learning_chat.value.url
        expect(page.locator("#chat-stage")).to_be_visible()
        expect(page.locator(".turn-group .assistant .message-bubble").last).to_contain_text("测试回复")
        expect(page.locator(".message-row.user .message-bubble").last).to_have_text("我们继续学习「Python 异步编程」。")
        assert "理解事件循环并完成练习" in Gateway.requests[-1]["messages"][0]["content"]
        assert "已理解 Promise 与 async/await" in Gateway.requests[-1]["messages"][0]["content"]
        assert not any(m.get("content") == "我想和你聊聊这个目标：开发一款自己的游戏" for m in Gateway.requests[-1]["messages"])
        expect(page.locator("#stop-button")).to_be_hidden()
        page.get_by_role("button",name="收进笔记").click()
        page.locator("#record-edit-text").fill("补充的一条说明")
        page.locator("#record-edit-form button[type=submit]").click()
        expect(page.locator("#record-edit-dialog")).to_be_hidden()
        page.locator("#chat-return").click()
        expect(page.locator("textarea[name='notes']")).to_have_value("已理解 Promise 与 async/await\n\n补充的一条说明")
        page.locator('[data-action="learning-back"]').click()
        expect(page.locator("#learning-list")).to_contain_text("Python 异步编程")

        page.evaluate("() => { window.realDateNow = Date.now; let now = Date.now(); Date.now = () => now; window.advanceTestClock = ms => { now += ms; }; }")
        page.locator("#practice-start").click()
        page.locator("#practice-finish").click()
        expect(page.locator("#practice-hint")).to_contain_text("不足 1 秒")
        page.locator("#practice-cancel").click()
        page.locator("#practice-duration").select_option("60")
        page.locator("#practice-start").click()
        page.evaluate("window.advanceTestClock(60000)")
        expect(page.locator("#practice-save")).to_be_visible()
        with page.expect_response(lambda res: res.request.method == "POST" and res.url.endswith("/api/practice")) as saved_practice:
            page.locator("#practice-save").click()
        assert saved_practice.value.status == 201
        page.evaluate("() => { Date.now = window.realDateNow; delete window.realDateNow; delete window.advanceTestClock; }")

        page.locator('[data-nav="past"]').click()
        expect(page.locator("#history-stats")).to_have_count(0)
        expect(page.locator(".porch h1")).to_have_text("过去")
        expect(page.locator("#past-timeline")).to_contain_text("Python 异步编程")
        expect(page.locator("#past-timeline")).to_contain_text("理解事件循环并完成练习")
        expect(page.locator("#past-timeline")).to_contain_text("已理解 Promise 与 async/await")
        expect(page.locator("#past-timeline")).to_contain_text("第一次原型测试成功")
        expect(page.locator("#past-timeline")).to_contain_text("呼吸觉察")
        expect(page.locator("#past-timeline")).to_contain_text("完成一个可运行的原型")
        expect(page.locator(".timeline-entry time").first).to_contain_text(" · ")
        assert "section=past" in page.url
        page.locator('[data-action="history-goal"]').first.click()
        expect(page.locator('[data-action="goal-back"]')).to_have_text("← 返回过去")
        page.locator('[data-action="goal-back"]').click()
        expect(page.locator(".porch h1")).to_have_text("过去")
        page.locator('[data-action="history-learning"]').first.click()
        expect(page.locator('[data-action="learning-back"]')).to_have_text("← 返回过去")
        page.locator('[data-action="learning-back"]').click()
        expect(page.locator(".porch h1")).to_have_text("过去")
        expect(page.locator("details")).to_have_count(0)
        page.locator('[data-filter="学习"]').click()
        expect(page.locator("#past-timeline")).not_to_contain_text("呼吸觉察")
        page.locator('[data-filter="全部"]').click()

        page.locator("#past-analysis-question").fill("分析我最近的学习、修炼和目标推进情况")
        with page.expect_response(lambda res: res.request.method == "POST" and "/api/chat/stream" in res.url) as analysis:
            page.locator("#past-analysis-form button").click()
        assert analysis.value.status == 200
        assert "scene=review%3A" in analysis.value.url
        expect(page.locator(".turn-group .assistant .message-bubble").last).to_contain_text("测试回复")
        expect(page.locator(".message-row.user .message-bubble").last).to_have_text("分析我最近的学习、修炼和目标推进情况")
        assert "本轮参考资料" in Gateway.requests[-1]["messages"][0]["content"]
        assert "已理解 Promise 与 async/await" in Gateway.requests[-1]["messages"][0]["content"]
        expect(page.locator("#stop-button")).to_be_hidden()
        page.locator("#chat-return").click()
        expect(page.locator("#past-analysis-question")).to_have_value("")
        page.set_viewport_size({"width": 390, "height": 844})
        expect(page.locator(".brand")).to_be_visible()
        assert page.locator(".app-header").evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
        page.locator("#quiet-message").click()
        expect(page.locator("#product-stage")).to_be_visible()
        page.locator("#quiet-message").fill("这是一个新想法")
        page.locator("#quiet-message").press("Enter")
        expect(page.locator("#chat-stage")).to_be_visible()
        expect(page.locator("#message")).to_have_value("这是一个新想法")
        expect(page.locator(".message-row.user .message-bubble")).to_have_count(0)
        page.locator("#chat-return").click()
        expect(page.locator(".porch h1")).to_have_text("过去")
        page.reload()
        expect(page.locator(".porch h1")).to_have_text("过去")
        page.locator("#settings-button").click()
        expect(page.locator("#settings-dialog")).to_be_visible()
        expect(page.locator("#settings-model-status")).not_to_have_text("正在读取状态…")
        expect(page.locator("#settings-clear-chat")).to_be_visible()
        page.locator("#settings-close").click()
        assert not errors, errors
        print("PASS: product spaces", flush=True)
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
                        run_product_case(browser, base)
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
