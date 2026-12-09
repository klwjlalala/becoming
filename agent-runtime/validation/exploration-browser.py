"""Real browser regression for issue #17, using a temporary DB and fake gateway."""
import json
import os
import re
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
        expect(page.locator("#goal-action-list .record-row").first).to_contain_text("收录的一条行动")
        expect(page.locator("#goal-action-list .record-row").last).to_have_class("record-row action-settled")
        page.once("dialog",lambda dialog:dialog.accept())
        page.locator(".record-row").filter(has_text="收录的一条行动").locator("[data-action=delete-item]").click()
        expect(page.locator(".record-row").filter(has_text="收录的一条行动")).to_have_count(0)
        page.locator("#goal-status").select_option("abandoned")
        expect(page.locator("#goal-conclusion")).to_be_visible()
        page.locator('[data-action="skip-conclusion"]').click()
        expect(page.locator("#goal-conclusion-form")).to_be_hidden()
        page.locator('[data-action="show-conclusion"]').click()
        page.locator("#goal-conclusion-text").fill("放下也是一种选择")
        page.locator("#goal-conclusion-form button[type=submit]").click()
        expect(page.locator("#goal-conclusion-form")).to_be_hidden()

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
        notes = "已理解 Promise 与 async/await\n\n补充的一条说明\n\n## 学习要点\n- **事件循环**\n> 自己的理解\n<script>alert(1)</script>\n[不安全链接](javascript:alert)"
        page.locator("textarea[name='notes']").fill(notes)
        page.locator('[data-action="notes-read"]').click()
        expect(page.locator("#learning-preview h2")).to_have_text("学习要点")
        expect(page.locator("#learning-preview li strong")).to_have_text("事件循环")
        expect(page.locator("#learning-preview blockquote")).to_have_text("自己的理解")
        expect(page.locator("#learning-preview script,#learning-preview a[href^='javascript:']")).to_have_count(0)
        expect(page.locator("#learning-save-state")).to_have_text("已保存")
        page.locator('[data-action="notes-edit"]').click()
        expect(page.locator("textarea[name='notes']")).to_have_value(notes)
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

        expect(page.locator("#practice-start")).to_be_visible()
        page.locator('[data-nav="past"]').click()
        expect(page.locator("#history-stats")).to_have_count(0)
        expect(page.locator(".porch h1")).to_have_text("过去")
        expect(page.locator("#past-timeline")).to_contain_text("Python 异步编程")
        expect(page.locator("#past-timeline")).to_contain_text("理解事件循环并完成练习")
        expect(page.locator("#past-timeline")).to_contain_text("已理解 Promise 与 async/await")
        expect(page.locator("#past-timeline")).to_contain_text("第一次原型测试成功")
        expect(page.locator("#past-timeline")).to_contain_text("放下也是一种选择")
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
        page.get_by_role("button",name="留存这次回顾").click()
        expect(page.locator("#fragment-heading")).to_have_text("留存这次回顾")
        page.locator("#fragment-text").fill("## 本阶段观察\n\n值得保留的变化")
        page.locator("#fragment-form button[type=submit]").click()
        expect(page.locator("#fragment-dialog")).to_be_hidden()
        page.locator("#chat-return").click()
        expect(page.locator("#past-analysis-question")).to_have_value("")
        page.locator('[data-filter="回顾"]').click()
        expect(page.locator(".review-preview h2")).to_have_text("本阶段观察")
        expect(page.locator(".review-preview")).to_contain_text("值得保留的变化")
        page.locator('[data-filter="全部"]').click()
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
        page.locator('[data-filter="回顾"]').click()
        expect(page.locator(".review-preview h2")).to_have_text("本阶段观察")
        page.locator("#settings-button").click()
        expect(page.locator("#settings-dialog")).to_be_visible()
        expect(page.locator("#settings-model-status")).not_to_have_text("正在读取状态…")
        expect(page.locator("#settings-clear-chat")).to_be_visible()
        page.locator("#settings-close").click()
        assert not errors, errors
        print("PASS: product spaces", flush=True)
    finally:
        ctx.close()

def wait_for_dom_condition(page, selector, predicate, description, timeout_ms=5000):
    locator = page.locator(selector)
    deadline = time.monotonic() + timeout_ms / 1000
    while time.monotonic() < deadline:
        if locator.evaluate(predicate):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"Timed out waiting for {description}")


def run_long_history_case(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 875})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # Hold the first history response until the user has entered chat. This
    # exercises the hidden-stage/loadHistory race with a genuinely tall history.
    held_history = []
    held_images = []
    page.route("**/api/history", lambda route: held_history.append(route))
    page.route("**/api/assets/*", lambda route: held_images.append(route))
    at_bottom = """(h) => h.clientHeight > 0 && h.scrollHeight - h.clientHeight > 6000 &&
        Math.abs(h.scrollHeight - h.clientHeight - h.scrollTop) <= 3"""
    try:
        page.goto(base + "/?section=future", wait_until="domcontentloaded")
        expect(page.locator("#product-stage")).to_be_visible()
        page.locator("#global-chat-button").click()
        expect(page.locator("#chat-stage")).to_be_visible()
        for _ in range(50):
            if held_history:
                break
            page.wait_for_timeout(50)
        assert held_history, "initial history request did not arrive"
        held_history.pop(0).continue_()
        page.unroute("**/api/history")
        expect(page.locator(".turn-group")).to_have_count(80)
        wait_for_dom_condition(page, '#history', at_bottom, 'history to reach the bottom')
        for _ in range(50):
            if held_images:
                break
            page.wait_for_timeout(50)
        assert held_images, "latest image was not requested"
        # The image's intrinsic size is unknown until it loads; its height
        # changes the scroll range after the first successful bottom position.
        held_images.pop(0).fulfill(status=200, content_type="image/svg+xml",
            body='<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480"><rect width="720" height="480" fill="#dbeafe"/></svg>')
        expect(page.locator(".agent-image-card img")).to_be_visible()
        wait_for_dom_condition(page, '.agent-image-card img', '(img) => img.complete && img.naturalHeight === 480', 'generated image dimensions')
        wait_for_dom_condition(page, '#history', at_bottom, 'history to reach the bottom')
        # Explicit reading must not be overridden by a subsequent viewport
        # resize, and entering chat again must intentionally reset to latest.
        page.locator("#history").evaluate("(el) => el.scrollTop = 0")
        wait_for_dom_condition(page, '#history', '(el) => el.scrollTop === 0', 'history to return to the top')
        page.set_viewport_size({"width": 1280, "height": 820})
        page.wait_for_timeout(150)
        assert page.locator("#history").evaluate("(el) => el.scrollTop") < 5
        page.locator("#chat-return").click()
        page.locator('[data-nav="now"]').click()
        page.locator("#global-chat-button").click()
        wait_for_dom_condition(page, '#history', at_bottom, 'history to reach the bottom')

        # Loading earlier pages must keep the existing reading position,
        # rather than pushing the reader back to the newest response.
        page.locator("#history").evaluate("(el) => el.scrollTop = 120")
        page.wait_for_timeout(100)
        page.locator("#load-older").click()
        expect(page.locator(".turn-group")).to_have_count(95)
        assert page.locator("#history").evaluate("(el) => el.scrollHeight - el.clientHeight - el.scrollTop") > 6000

        # On a normal reload (without the held request), chat should also
        # land at the latest message. Fulfill the cached test image again
        # if Chromium requests it for the new document.
        page.unroute("**/api/assets/scroll-test-image")
        page.route("**/api/assets/scroll-test-image", lambda route: route.fulfill(
            status=200, content_type="image/svg+xml",
            body='<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480"/>'))
        page.reload(wait_until="domcontentloaded")
        expect(page.locator("#product-stage")).to_be_visible()
        page.locator("#global-chat-button").click()
        expect(page.locator(".turn-group")).to_have_count(80)
        wait_for_dom_condition(page, '#history', at_bottom, 'history to reach the bottom')
        page.set_viewport_size({"width": 390, "height": 844})
        wait_for_dom_condition(page, '#history', at_bottom, 'history to reach the bottom')
        assert not errors, errors
        print("PASS: long history scroll and late layout", flush=True)
    finally:
        ctx.close()


def run_timeline_spacing_case(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 875})
    page = ctx.new_page()
    try:
        records = [{"id": f"test-{i}", "title": f"练习记录 {i}",
            "duration_seconds": 60, "completed_seconds": 60,
            "created_at": "2026-12-01T10:00:00Z"} for i in range(70)]
        # Use the real timeline renderer with enough records to overflow.
        page.route("**/api/past", lambda route: route.fulfill(json={
            "practice_records": records, "goals": [], "learning_records": []}))
        page.goto(base + "/?section=past")
        expect(page.locator(".timeline-entry")).to_have_count(70)
        for viewport in ({"width": 1280, "height": 875}, {"width": 390, "height": 844}):
            page.set_viewport_size(viewport)
            page.locator(".porch-grid").evaluate("(el) => el.scrollTop = el.scrollHeight")
            assert page.locator(".porch-grid").evaluate("(el) => el.scrollHeight > el.clientHeight")
            grid = page.locator(".porch-grid").bounding_box()
            composer = page.locator("#quiet-form").bounding_box()
            last = page.locator(".timeline-entry").last.bounding_box()
            assert composer["y"] - (grid["y"] + grid["height"]) >= 19, (grid, composer)
            assert composer["y"] + composer["height"] <= viewport["height"], composer
            assert composer["y"] - (last["y"] + last["height"]) >= 19, (last, composer)
        print("PASS: timeline composer spacing desktop/mobile", flush=True)
    finally:
        ctx.close()


def run_personal_fragments_case(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 875})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        before_calls = len(Gateway.requests)
        page.goto(base + "/?section=past")
        page.locator('[data-action="new-fragment"]').click()
        expect(page.locator("#fragment-heading")).to_have_text("随手一念")
        page.locator("#fragment-text").fill("今天的一点真实想法")
        page.locator("#fragment-form button[type=submit]").click()
        page.locator('[data-filter="片段"]').click()
        expect(page.locator(".personal-fragment")).to_have_count(1)
        expect(page.locator(".personal-fragment")).to_contain_text("今天的一点真实想法")
        page.locator('[data-action="edit-fragment"]').click()
        page.locator("#fragment-text").fill("整理后的随手一念")
        page.locator("#fragment-form button[type=submit]").click()
        expect(page.locator(".personal-fragment")).to_contain_text("整理后的随手一念")
        page.locator("#global-chat-button").click()
        expect(page.locator(".turn-group")).to_have_count(80)
        user = page.locator(".turn-group .message-row.user").last
        assistant = page.locator(".turn-group .message-row.assistant").last
        user.get_by_role("button", name="留存为片段").click()
        expect(page.locator("#fragment-source")).to_contain_text("你的表达")
        page.locator("#fragment-text").fill("我主动留下的表达")
        page.locator("#fragment-form button[type=submit]").click()
        expect(page.locator("#fragment-dialog")).to_be_hidden()
        assistant.get_by_role("button", name="留存为片段").click()
        expect(page.locator("#fragment-source")).to_contain_text("回应")
        page.locator("#fragment-close").click()
        with urllib.request.urlopen(base + "/api/fragments") as response:
            records = json.load(response)["records"]
            assert len([record for record in records if record["record_kind"] == "fragment"]) == 2
        assistant.get_by_role("button", name="留存为片段").click()
        page.locator("#fragment-text").fill("从回应整理出的启发")
        page.locator("#fragment-form button[type=submit]").click()
        expect(page.locator("#fragment-dialog")).to_be_hidden()
        page.locator("#chat-return").click()
        expect(page.locator(".personal-fragment")).to_have_count(3)
        expect(page.locator("#past-timeline")).to_contain_text("来自回应")
        expect(page.locator("#past-timeline")).to_contain_text("我的表达")
        assert len(Gateway.requests) == before_calls
        page.reload()
        page.locator('[data-filter="片段"]').click()
        expect(page.locator(".personal-fragment")).to_have_count(3)
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator(".personal-fragment").filter(has_text="整理后的随手一念").locator('[data-action="delete-fragment"]').click()
        expect(page.locator(".personal-fragment")).to_have_count(2)
        assert not errors, errors
        print("PASS: user-curated fragments, offline notes and timeline", flush=True)
    finally:
        ctx.close()


def run_practice_audio_case(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 875})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # Instrument the actual Web Audio oscillator starts, not external audio
    # requests or a mocked product implementation.
    page.add_init_script("""(() => {
        window.practiceTones = [];
        const create = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function() {
            const osc = create.call(this), start = osc.start.bind(osc);
            osc.start = (...args) => {
                window.practiceTones.push(osc.frequency.value);
                return start(...args);
            };
            return osc;
        };
    })()""")
    def expect_tone(predicate):
        # Poll actual oscillator starts without Playwright's in-page eval
        # predicate, which may be blocked by the application's strict CSP.
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            tones = page.evaluate("() => window.practiceTones")
            if predicate(tones):
                return
            page.wait_for_timeout(50)
        raise AssertionError(f"Expected practice audio cue, got {tones}")

    try:
        page.goto(base + "/?section=now")
        page.evaluate("() => { let now = Date.now(); Date.now = () => now; window.advanceTestClock = ms => { now += ms; }; }")
        before_calls = len(Gateway.requests)
        expect(page.locator("#practice-sound")).to_be_checked()
        expect(page.locator("#practice-rhythm")).not_to_be_checked()
        page.locator("#practice-rhythm").check()
        page.locator("#practice-duration").select_option("60")
        page.locator("#practice-start").click()
        expect_tone(lambda tones: len(tones) == 3)
        expect(page.locator("#practice-space")).to_have_class(re.compile(r"\bimmersive\b"))
        page.locator('[data-action="practice-minimize"]').click()
        page.locator('[data-nav="future"]').click()
        page.evaluate("window.advanceTestClock(5000)")
        expect_tone(lambda tones: 330 in tones)
        page.evaluate("window.advanceTestClock(55000)")
        expect_tone(lambda tones: 392 in tones)
        page.locator('[data-nav="now"]').click()
        expect(page.locator("#practice-save")).to_be_visible()
        page.locator("#practice-cancel").click()
        page.locator('[data-mode="reset"]').click()
        expect(page.locator("#practice-duration")).to_have_value("120")
        expect(page.locator("#practice-guide")).to_be_visible()
        page.locator("#practice-sound").uncheck()
        count = page.evaluate("window.practiceTones.length")
        page.locator("#practice-start").click()
        page.evaluate("window.advanceTestClock(120000)")
        expect(page.locator("#practice-save")).to_be_visible()
        assert page.evaluate("window.practiceTones.length") == count
        page.locator("#practice-cancel").click()
        page.reload()
        expect(page.locator("#practice-sound")).not_to_be_checked()
        assert len(Gateway.requests) == before_calls
        assert not errors, errors
        print("PASS: offline practice audio cues, mute and reset preset", flush=True)
    finally:
        ctx.close()


def run_compass_case(browser, base):
    ctx = browser.new_context(viewport={"width": 1280, "height": 875}, reduced_motion="reduce")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        before_calls = len(Gateway.requests)
        page.goto(base + "/?section=future")
        expect(page.locator(".compass-vertex")).to_have_count(5)
        expect(page.locator(".compass-dot")).to_have_count(0)
        page.locator(".compass-vertex[data-id='1'] circle").click()
        expect(page.locator("#compass-editor")).to_be_visible()
        page.locator("#compass-name").fill("自由创造")
        page.locator("#compass-aspiration").select_option("重心")
        page.locator("#compass-current").select_option("适中")
        page.locator("#compass-note").fill("这是我自己填写的感悟")
        expect(page.locator(".compass-dot")).to_have_count(2)
        with page.expect_response(lambda res: res.request.method == "PUT" and res.url.endswith("/api/life-compass")) as saved:
            page.locator("#compass-form button[type=submit]").click()
        assert saved.value.status == 200
        expect(page.locator("#compass-name")).to_have_value("自由创造")
        page.locator(".goal-open").first.click()
        expect(page.locator("#goal-dimension")).to_be_enabled()
        with page.expect_response(lambda res: res.request.method == "PUT" and res.url.endswith("/dimension")) as linked:
            page.locator("#goal-dimension").select_option("1")
        assert linked.value.status == 200
        expect(page.locator("#goal-dimension")).to_be_enabled()
        page.locator('[data-action="goal-back"]').click()
        expect(page.locator(".goal-dimension-tag").first).to_have_text("自由创造")
        page.locator(".goal-open").first.hover()
        expect(page.locator(".compass-vertex[data-id='1']")).to_have_class(re.compile("goal-highlight"))
        page.reload()
        expect(page.locator(".goal-dimension-tag").first).to_have_text("自由创造")
        page.locator(".compass-vertex[data-id='1'] circle").click()
        expect(page.locator("#compass-note")).to_have_value("这是我自己填写的感悟")
        expect(page.locator("#compass-current")).to_have_value("适中")
        assert len(Gateway.requests) == before_calls
        assert not errors, errors
        print("PASS: life compass edits, goal linking and offline persistence", flush=True)
    finally:
        ctx.close()


def run_immersive_case(browser, base):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""(() => {
        window.noiseStarts=0;window.noiseStops=0;
        const create=AudioContext.prototype.createBufferSource;
        AudioContext.prototype.createBufferSource=function(){
            const node=create.call(this),start=node.start.bind(node),stop=node.stop.bind(node);
            node.start=(...args)=>{window.noiseStarts++;return start(...args)};
            node.stop=(...args)=>{window.noiseStops++;return stop(...args)};
            return node;
        };
    })()""")
    try:
        before_calls = len(Gateway.requests)
        page.goto(base + "/?section=now")
        page.evaluate("() => { let now = Date.now(); Date.now = () => now; window.advanceTestClock = ms => { now += ms; }; }")
        page.locator("#practice-pattern").select_option("box")
        page.locator("#practice-ambience").select_option("rain")
        page.locator("#practice-start").click()
        expect(page.locator("#practice-space")).to_have_attribute("aria-modal","true")
        rect = page.locator("#practice-space").bounding_box()
        assert abs(rect["x"]) < 2 and abs(rect["y"]) < 2 and abs(rect["width"]-390) < 2 and abs(rect["height"]-844) < 2, rect
        expect(page.locator("#breath-phase")).to_have_text("吸气")
        page.evaluate("window.advanceTestClock(4000)")
        expect(page.locator("#breath-phase")).to_have_text("停顿")
        page.evaluate("window.advanceTestClock(4000)")
        expect(page.locator("#breath-phase")).to_have_text("呼气")
        deadline = time.monotonic()+5
        while page.evaluate("window.noiseStarts") < 1 and time.monotonic() < deadline:
            page.wait_for_timeout(50)
        assert page.evaluate("window.noiseStarts") == 1
        page.locator("#practice-sound").uncheck()
        assert page.evaluate("window.noiseStops") == 1
        page.locator("#practice-finish").click()
        page.locator("#practice-note").fill("此刻觉得平静")
        with page.expect_response(lambda res: res.request.method=="POST" and res.url.endswith("/api/practice")) as saved:
            page.locator("#practice-save").click()
        assert saved.value.status == 201
        expect(page.locator("#practice-start")).to_be_visible()
        page.locator('[data-mode="grounding"]').click()
        page.locator("#practice-start").click()
        page.evaluate("window.advanceTestClock(30000)")
        expect(page.locator("#practice-guide")).to_contain_text("5 样")
        page.locator("#practice-finish").click()
        page.locator("#practice-cancel").click()
        page.locator('[data-mode="reset"]').click()
        page.locator("#practice-start").click()
        page.evaluate("window.advanceTestClock(120000)")
        expect(page.locator("#practice-next")).to_be_visible()
        page.locator("#practice-next").click()
        expect(page.locator("#practice-clock")).to_have_text("15:00")
        expect(page.locator("#practice-space")).to_have_attribute("data-mode","focus")
        page.locator("#practice-finish").click()
        page.locator("#practice-cancel").click()
        page.locator('[data-nav="past"]').click()
        expect(page.locator("#past-timeline")).to_contain_text("此刻觉得平静")
        page.locator('[data-nav="now"]').click()
        page.locator('[data-action="emotion-paper"]').click()
        page.locator('#emotion-paper-form textarea[name="fact"]').fill("一件让我不舒服的事")
        page.locator('#emotion-paper-form textarea[name="feeling"]').fill("有点委屈")
        page.locator('#emotion-paper-form textarea[name="need"]').fill("需要一点时间")
        page.locator('[data-action="emotion-chat"]').click()
        expect(page.locator("#message")).to_have_value(re.compile("有点委屈"))
        assert len(Gateway.requests)==before_calls
        page.locator("#chat-return").click()
        page.locator('[data-action="emotion-save"]').click()
        expect(page.locator("#fragment-text")).to_have_value(re.compile("需要一点时间"))
        page.locator("#fragment-form button[type=submit]").click()
        expect(page.locator("#fragment-dialog")).to_be_hidden()
        page.locator('[data-action="emotion-release"]').click()
        page.locator('[data-nav="past"]').click()
        expect(page.locator("#past-timeline")).to_contain_text("需要一点时间")
        assert len(Gateway.requests)==before_calls
        assert not errors, errors
        print("PASS: immersive mobile practice, breath phases, rain lifecycle and optional note", flush=True)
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
                        # Seed real persisted turns via the Store, not synthetic
                        # DOM elements, to cover the normal API pagination path.
                        subprocess.run(["node", "--input-type=module", "-e", """
                            import {randomUUID} from 'node:crypto';
                            import {Store} from './agent-runtime/store.mjs';
                            import {AssetStore} from './agent-runtime/assets.mjs';
                            const store=new Store(process.argv[1]);
                            const assets=new AssetStore(store,process.argv[1]+'.assets');
                            const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xj8AAAAASUVORK5CYII=','base64');
                            for(let i=0;i<95;i++){
                                if(i===94){
                                    const batchId=randomUUID(),asset=assets.save(png,'image/png',{batchId});
                                    const blocks=[{type:'image',asset_id:asset.id,alt:'延迟加载图片'}];
                                    store.append('长会话消息 '+i,('这是一条用于长会话滚动测试的回复。'.repeat(20)+'\\n\\n').repeat(3),[],'default',null,null,blocks,batchId);
                                }else store.append('长会话消息 '+i,('这是一条用于长会话滚动测试的回复。'.repeat(20)+'\\n\\n').repeat(3),[]);
                            }
                            store.close();
                        """, env["BECOMING_LOCAL_DB"]], cwd=ROOT, check=True)
                        run_long_history_case(browser, base)
                        run_timeline_spacing_case(browser, base)
                        run_personal_fragments_case(browser, base)
                        run_practice_audio_case(browser, base)
                        run_compass_case(browser, base)
                        run_immersive_case(browser, base)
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
