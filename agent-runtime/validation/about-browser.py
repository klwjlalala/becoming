"""Browser smoke for About Me, no real model calls."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[2]

def main():
    with tempfile.TemporaryDirectory() as directory:
        db=str(Path(directory)/"agent.sqlite3")
        seed="""import {Store} from './agent-runtime/store.mjs'; import {PersonalUnderstanding} from './agent-runtime/understanding.mjs'; const s=new Store(process.argv[1]);const e=s.createMeaningExploration(); const t=s.append('我的兴趣是阅读','这是探索成果',[],e.id);s.db.prepare('INSERT INTO long_memories(key,category,quote,source_turn_id,active) VALUES(?,?,?,?,?)').run('reading','subjective',t.user,t.id,1); const u=new PersonalUnderstanding(s,{complete:async()=>JSON.stringify({evidence:[{ref:'e1',turn_index:0,quote:t.user,kind:'direct_statement',event_time:null}],operations:[{operation:'CREATE',claim_ref:'c1',claim_id:null,expected_version:null,content:'可能喜欢阅读',dimension:'values',basis:'ai_inference',scope:{},temporal_scope:'unknown',evidence:[{ref:'e1',relation:'support'}],prior_evidence:[],reason:'来自用户原话'}],confirmation:null})}); await u.processTurn(t.id);console.log(JSON.stringify({id:e.id,turn:t.id}));s.close();"""
        sample=json.loads(subprocess.check_output(["node","--input-type=module","-e",seed,db],cwd=ROOT,text=True))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
        base=f"http://127.0.0.1:{port}"
        env={**os.environ,"BECOMING_LOCAL_PORT":str(port),"BECOMING_LOCAL_DB":db,"BECOMING_LOCAL_GROWTH_DB":str(Path(directory)/"growth.sqlite3"),"BECOMING_ENABLE_LONG_MEMORY":"1","BECOMING_ENABLE_PERSONAL_UNDERSTANDING":"1"}
        process=subprocess.Popen(["node","agent-runtime/server.mjs"],cwd=ROOT,env=env)
        try:
            for _ in range(100):
                try:
                    with urllib.request.urlopen(base+"/api/status",timeout=1):break
                except OSError:time.sleep(.1)
            else:raise RuntimeError("server not ready")
            with sync_playwright() as p:
                browser=p.chromium.launch()
                page=browser.new_page()
                errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
                page.goto(base+"/?exploration="+sample["id"])
                page.get_by_role("button",name="收藏到关于我").click()
                expect(page.get_by_role("button",name="已收藏")).to_be_visible()
                page.locator('[data-nav="about"]').click()
                expect(page.get_by_text("这是探索成果",exact=True)).to_be_visible()
                page.get_by_role("link",name="阅读原文").click()
                expect(page.locator(".turn-group.highlighted")).to_be_visible()
                page.locator('[data-nav="about"]').click()
                page.get_by_role("button",name="取消收藏").click()
                expect(page.get_by_text("还没有收藏的成果。",exact=False)).to_be_visible()
                page.get_by_role("button",name="我的表达").click()
                expect(page.get_by_text("我的兴趣是阅读",exact=True)).to_be_visible()
                page.get_by_role("button",name="AI 对我的理解").click()
                expect(page.get_by_text("可能喜欢阅读",exact=True)).to_be_visible()
                page.get_by_role("button",name="查看依据与历史").click()
                expect(page.get_by_text("我的兴趣是阅读",exact=True)).to_be_visible()
                page.locator("#about-close").click()
                page.get_by_role("button",name="去聊天中纠正").click()
                expect(page.locator("#message")).to_have_value("请更新你对我的理解。关于「可能喜欢阅读」，我想纠正的是：")
                assert not errors,errors
                browser.close()
                print("PASS: about, source, bookmark, correction")
        finally:
            process.terminate();process.wait(timeout=10)

if __name__=="__main__":main()
