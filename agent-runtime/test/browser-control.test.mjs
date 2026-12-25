import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {registerDefaultCapabilities} from '../capabilities/defaults.mjs';
import {registerRichVisualCapabilities} from '../capabilities/visual-widgets.mjs';
import {LocalFilesystemService} from '../local-fs.mjs';
import {registerLocalFsCapabilities} from '../capabilities/local-fs.mjs';
import {
  BrowserBridgeService,
  BROWSER_CONTROL_TOOL_NAMES,
  EXPECTED_EXTENSION_VERSION,
  EXTENSION_DISABLED_TOOL_NAMES,
  validateBrowserNavigationUrl
} from '../browser-bridge.mjs';
import {registerBrowserControlCapabilities} from '../capabilities/browser-control.mjs';

const REPO_ROOT=resolve(new URL('../..',import.meta.url).pathname);

function freePort(){
  return new Promise((res,rej)=>{
    const srv=createServer();
    srv.listen(0,'127.0.0.1',()=>{
      const port=srv.address().port;
      srv.close(err=>err?rej(err):res(port));
    });
    srv.on('error',rej);
  });
}

async function waitReady(url,timeoutMs=10000){
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    try{
      const r=await fetch(url);
      if(r.status<500)return;
    }catch{}
    await new Promise(r=>setTimeout(r,100));
  }
  throw Error(`Timed out waiting for ${url}`);
}

async function readSseDone(response){
  const text=await response.text();
  let doneTurn=null;
  const events=[];
  for(const frame of text.split(/\r?\n\r?\n/)){
    let name='message';
    const data=[];
    for(const line of frame.split(/\r?\n/)){
      if(line.startsWith('event:'))name=line.slice(6).trim();
      else if(line.startsWith('data:'))data.push(line.slice(5).trim());
    }
    if(!data.length)continue;
    const parsed=JSON.parse(data.join('\n'));
    events.push({name,data:parsed});
    if(name==='done')doneTurn=parsed.turn;
  }
  return {doneTurn,events};
}

test('BrowserBridgeService handles session lifecycle, structured execution evidence, takeover guard, disconnect, and URL validation',async()=>{
  assert.equal(validateBrowserNavigationUrl('https://example.com/docs?q=1'),'https://example.com/docs?q=1');
  assert.throws(()=>validateBrowserNavigationUrl('javascript:alert(1)'),/Blocked URL scheme/);
  assert.throws(()=>validateBrowserNavigationUrl('chrome://settings'),/Blocked URL scheme/);
  assert.throws(()=>validateBrowserNavigationUrl('file:///etc/passwd'),/Blocked URL scheme/);
  assert.throws(()=>validateBrowserNavigationUrl('https://user:pass@example.com'),/credentials/);

  const bridge=new BrowserBridgeService({commandTimeoutMs:2000});
  await assert.rejects(()=>bridge.execute('list_tabs',{}),/extension_not_connected/);

  const dispatched=[];
  const reg=bridge.registerSession({
    sessionId:'ext_testsession001',
    extensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    version:'0.1.0',
    send:(eventName,payload)=>dispatched.push({eventName,payload})
  });
  assert.equal(reg.session_id,'ext_testsession001');
  assert.equal(bridge.isConnected(),true);

  const pending=bridge.execute('observe_page',{tab_id:10},{sessionId:'ext_testsession001'});
  assert.equal(dispatched.length,1);
  assert.equal(dispatched[0].eventName,'command');
  const cmdId=dispatched[0].payload.command_id;

  const receipt=bridge.submitResult({
    sessionId:'ext_testsession001',
    commandId:cmdId,
    ok:true,
    result:{tab_id:10,title:'Demo Page',url:'https://example.com',elements:[{ref:'e1',text:'Search'}]}
  });
  assert.equal(receipt.accepted,true);
  const outcome=await pending;
  assert.equal(outcome.tab_id,10);
  assert.equal(outcome.bridge_session_id,'ext_testsession001');
  assert.equal(outcome.command_id,cmdId);
  assert.equal(outcome.action,'observe_page');
  assert.equal(typeof outcome.duration_ms,'number');

  // Human takeover blocks mutating actions but still permits read-only observation
  bridge.setTakeover('ext_testsession001',true,{reason:'overlay_button'});
  await assert.rejects(()=>bridge.execute('click',{ref:'e1'}),/human_takeover_active/);

  const obsDuringTakeover=bridge.execute('list_tabs',{});
  const listCmdId=dispatched.at(-1).payload.command_id;
  bridge.submitResult({sessionId:'ext_testsession001',commandId:listCmdId,ok:true,result:{tabs:[]}});
  const listOut=await obsDuringTakeover;
  assert.deepEqual(listOut.tabs,[]);

  // Resume allows mutating actions again; repeated updateState with unchanged humanTakeover must NOT spam recent_events
  bridge.setTakeover('ext_testsession001',false);
  const eventsBeforeNoop=bridge.status().recent_events.length;
  bridge.updateState('ext_testsession001',{humanTakeover:false});
  bridge.updateState('ext_testsession001',{humanTakeover:false});
  assert.equal(bridge.status().recent_events.length,eventsBeforeNoop,'Unchanged humanTakeover should not spam agent_resumed events');
  const clickPromise=bridge.execute('click',{ref:'e1'});
  const clickCmdId=dispatched.at(-1).payload.command_id;
  // Disconnect rejects in-flight command immediately
  bridge.unregisterSession('ext_testsession001',{reason:'disconnected'});
  await assert.rejects(()=>clickPromise,/extension_disconnected/);
  assert.equal(bridge.submitResult({sessionId:'ext_testsession001',commandId:clickCmdId,ok:true,result:{}}).accepted,false);
  bridge.close();
});

test('Agent enforces different tool sets for browser_extension vs web while syncing shared conversation data',async()=>{
  const store=new Store(':memory:');
  const registry=new CapabilityRegistry();
  registerDefaultCapabilities({registry,enableImage:false});
  registerRichVisualCapabilities(registry);
  const localFs=new LocalFilesystemService({enabled:true,getAccessMode:()=>'full'});
  registerLocalFsCapabilities({registry,localFs});

  const bridge=new BrowserBridgeService({commandTimeoutMs:3000});
  registerBrowserControlCapabilities({registry,browserBridge:bridge});

  const bridgeCommands=[];
  const lifecycleEvents=[];
  bridge.registerSession({
    sessionId:'ext_agentloop0001',
    extensionId:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    version:'0.1.0',
    send:(eventName,payload)=>{
      if(eventName==='control'){lifecycleEvents.push(payload.type);return;}
      if(eventName==='command'){
        bridgeCommands.push(payload);
        queueMicrotask(()=>{
          if(payload.action==='observe_page'){
            bridge.submitResult({
              sessionId:'ext_agentloop0001',
              commandId:payload.command_id,
              ok:true,
              result:{
                tab_id:42,
                title:'Becoming Docs',
                url:'https://docs.example.com/start',
                elements:[{ref:'e1',tag:'button',text:'立即开始',x:200,y:120}],
                text_excerpt:'欢迎来到 Becoming 文档首页',
                screenshot_data_url:'data:image/jpeg;base64,'+'A'.repeat(2000)
              }
            });
          }else if(payload.action==='click'){
            bridge.submitResult({
              sessionId:'ext_agentloop0001',
              commandId:payload.command_id,
              ok:true,
              result:{tab_id:42,clicked:true,ref:payload.params.ref,url:'https://docs.example.com/guide',title:'Quickstart'}
            });
          }
        });
      }
    }
  });

  const seenToolNamesByCall=[];
  const seenToolPayloadContents=[];
  let extTurnRound=0;
  const mockModel={
    async completeStructured(messages,{tools}){
      seenToolNamesByCall.push(tools.map(t=>t.function.name));
      for(const m of messages){
        if(m.role==='tool')seenToolPayloadContents.push(m.content);
      }
      const lastUser=[...messages].reverse().find(m=>m.role==='user'&&typeof m.content==='string')?.content||'';
      if(lastUser.includes('帮我看看当前页面并点立即开始')){
        extTurnRound++;
        if(extTurnRound===1){
          return {
            text:'',
            tool_calls:[{id:'call_obs',type:'function',function:{name:'browser_observe_page',arguments:JSON.stringify({include_screenshot:true})}}]
          };
        }
        if(extTurnRound===2){
          return {
            text:'',
            tool_calls:[{id:'call_clk',type:'function',function:{name:'browser_click',arguments:JSON.stringify({tab_id:42,ref:'e1'})}}]
          };
        }
        return {text:'我已经查看了 Becoming Docs 并点击了「立即开始」，目前跳转到 Quickstart 页面。',tool_calls:[]};
      }
      if(lastUser.includes('网页版同步验证')){
        // Verify history from the extension turn is visible in web turn!
        const hasSyncedHistory=messages.some(m=>m.role==='assistant'&&String(m.content).includes('Quickstart'));
        assert.equal(hasSyncedHistory,true,'Web surface must see synced conversation history from browser_extension');
        return {text:'网页版已同步看到你刚才在浏览器里打开 Quickstart 的记录。',tool_calls:[]};
      }
      return {text:'OK',tool_calls:[]};
    }
  };

  const agent=new Agent(store,mockModel,{capabilities:registry,localFs,browserBridge:bridge});

  // 1. Run on browser_extension surface
  const extTurn=await agent.reply('帮我看看当前页面并点立即开始','default',{
    clientSurface:'browser_extension',
    bridgeSessionId:'ext_agentloop0001'
  });
  assert.equal(extTurn.event.client_surface,'browser_extension');
  assert.deepEqual(extTurn.event.capabilities.map(c=>c.name),['browser_observe_page','browser_click']);
  assert.equal(extTurn.event.capabilities.every(c=>c.status==='completed'),true);
  assert.equal(bridgeCommands.length,2);
  assert.equal(bridgeCommands[0].action,'observe_page');
  assert.equal(bridgeCommands[1].action,'click');
  assert.equal(bridgeCommands[1].params.ref,'e1');
  assert.ok(lifecycleEvents.includes('task_started'));
  assert.ok(lifecycleEvents.includes('task_ended'));

  // Ensure browser_extension surface loaded browser tools AND excluded local_fs + heavy web visual tools
  const extTools=new Set(seenToolNamesByCall[0]);
  for(const bTool of BROWSER_CONTROL_TOOL_NAMES)assert.equal(extTools.has(bTool),true,`Missing ${bTool} on browser_extension`);
  for(const disTool of EXTENSION_DISABLED_TOOL_NAMES)assert.equal(extTools.has(disTool),false,`Unexpected ${disTool} on browser_extension`);
  // Ensure huge screenshot_data_url was stripped before returning tool result to LLM context
  assert.equal(seenToolPayloadContents.some(c=>c.includes('AAAA')),false,'screenshot_data_url must be stripped from LLM tool context');

  // 2. Run on web surface on the exact same conversation/store
  const webTurn=await agent.reply('网页版同步验证：刚刚我们打开了哪个页面？','default',{
    clientSurface:'web'
  });
  assert.equal(webTurn.event.client_surface,'web');
  assert.match(webTurn.assistant,/Quickstart/);

  const webTools=new Set(seenToolNamesByCall.at(-1));
  for(const bTool of BROWSER_CONTROL_TOOL_NAMES)assert.equal(webTools.has(bTool),false,`Web surface must NOT load ${bTool}`);
  assert.equal(webTools.has('concept_diagram_create'),true,'Web surface keeps its rich visual tools');
  assert.equal(webTools.has('local_read_file'),true,'Desktop/localFs still works outside browser_extension');

  // 3. Desktop surface: loads local_fs + browser_* ONLY when extension bridge is connected, while web still excludes browser_*
  const desktopConnectedTurn=await agent.reply('桌面端测试（插件在线）','default',{clientSurface:'desktop'});
  assert.equal(desktopConnectedTurn.event.client_surface,'desktop');
  const desktopConnectedTools=new Set(seenToolNamesByCall.at(-1));
  assert.equal(desktopConnectedTools.has('local_read_file'),true,'Desktop surface keeps local_fs');
  assert.equal(desktopConnectedTools.has('browser_observe_page'),true,'Desktop surface enables browser_* when bridge connected');

  // Disconnect bridge -> desktop surface automatically hides browser_* while keeping local_fs
  bridge.unregisterSession('ext_agentloop0001',{reason:'disconnected'});
  const desktopDisconnectedTurn=await agent.reply('桌面端测试（插件离线）','default',{clientSurface:'desktop'});
  assert.equal(desktopDisconnectedTurn.event.client_surface,'desktop');
  const desktopDisconnectedTools=new Set(seenToolNamesByCall.at(-1));
  assert.equal(desktopDisconnectedTools.has('local_read_file'),true,'Desktop surface keeps local_fs when bridge offline');
  assert.equal(desktopDisconnectedTools.has('browser_observe_page'),false,'Desktop surface hides browser_* when bridge offline');

  // Discovery from web surface must also never reveal browser_* tools
  const webDiscovery=registry.discover('browser click open tab 浏览器 点击',{disabled:new Set(BROWSER_CONTROL_TOOL_NAMES)});
  assert.equal(webDiscovery.activate.some(n=>n.startsWith('browser_')),false);

  // Argument boundary checks
  const badRef=await registry.execute('browser_click',{ref:'invalid-ref'},{bridgeSessionId:'ext_agentloop0001'});
  assert.equal(badRef.ok,false);
  const missingTarget=await registry.execute('browser_click',{}, {bridgeSessionId:'ext_agentloop0001'});
  assert.equal(missingTarget.ok,false);
  const badKey=await registry.execute('browser_press_key',{key:'Enter; rm -rf'},{bridgeSessionId:'ext_agentloop0001'});
  assert.equal(badKey.ok,false);

  bridge.close();
  store.db.close();
});

test('HTTP server bridges Chrome extension over SSE + CORS + Bearer auth, isolates surface tools, and syncs web history',async()=>{
  const tmpDir=mkdtempSync(join(tmpdir(),'becoming-ext-e2e-'));
  const gwPort=await freePort();
  const webPort=await freePort();
  const extOrigin='chrome-extension://abcdefghijklmnopabcdefghijklmnop';

  // Mock Python LLM gateway supporting /v1/llm/stream with structured tool calls
  let gwCalls=0;
  const gwServer=createServer(async(req,res)=>{
    if(req.url==='/health'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({ok:true,model_configured:true}));
      return;
    }
    if(req.url==='/v1/llm/stream'&&req.method==='POST'){
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);
      const toolNames=(body.tools||[]).map(t=>t.function.name);
      const lastMsg=body.messages.at(-1);
      res.writeHead(200,{'Content-Type':'text/event-stream'});

      if(lastMsg?.role==='user'&&String(lastMsg.content).includes('列出浏览器标签')){
        assert.ok(toolNames.includes('browser_list_tabs'),'browser_extension request must expose browser_list_tabs');
        assert.equal(toolNames.includes('concept_diagram_create'),false,'browser_extension must hide web visual widgets');
        gwCalls++;
        const chunk={choices:[{delta:{tool_calls:[{index:0,id:'tc_list_1',type:'function',function:{name:'browser_list_tabs',arguments:'{}'}}]},finish_reason:'tool_calls'}]};
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if(lastMsg?.role==='tool'){
        const parsed=JSON.parse(lastMsg.content);
        const title=parsed?.result?.tabs?.[0]?.title||'unknown';
        const chunk={choices:[{delta:{content:`当前浏览器打开了「${title}」标签页。`},finish_reason:'stop'}]};
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if(lastMsg?.role==='user'&&String(lastMsg.content).includes('网页端确认同步')){
        assert.equal(toolNames.includes('browser_list_tabs'),false,'web request must NOT expose browser_list_tabs');
        assert.ok(toolNames.includes('concept_diagram_create'),'web request must keep web visual tools');
        const sawExtTurn=body.messages.some(m=>m.role==='assistant'&&String(m.content).includes('Becoming Sandbox Tab'));
        assert.equal(sawExtTurn,true,'web request must see history created from extension');
        const chunk={choices:[{delta:{content:'网页端已同步看到「Becoming Sandbox Tab」的记录。'},finish_reason:'stop'}]};
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);res.end();
  });

  await new Promise(r=>gwServer.listen(gwPort,'127.0.0.1',r));

  const srvProc=spawn(process.execPath,['agent-runtime/server.mjs'],{
    cwd:REPO_ROOT,
    env:{
      ...process.env,
      BECOMING_LOCAL_PORT:String(webPort),
      BECOMING_GATEWAY:`http://127.0.0.1:${gwPort}`,
      BECOMING_LOCAL_DB:join(tmpDir,'agent.sqlite3'),
      BECOMING_AUTH_DB:join(tmpDir,'auth.sqlite3'),
      BECOMING_USERS_DIR:join(tmpDir,'users'),
      BECOMING_DISABLE_AUTH:'0',
      BECOMING_DISABLE_SCHEDULER:'1',
      BECOMING_ENABLE_LONG_MEMORY:'0',
      BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0'
    },
    stdio:'pipe'
  });

  const baseUrl=`http://127.0.0.1:${webPort}`;
  let bridgeController=null;
  try{
    await waitReady(`${baseUrl}/api/auth/me`);

    // 1. CORS preflight accepts valid chrome-extension:// and rejects evil web origin
    const goodPre=await fetch(`${baseUrl}/api/browser-bridge/status`,{method:'OPTIONS',headers:{Origin:extOrigin}});
    assert.equal(goodPre.status,204);
    assert.equal(goodPre.headers.get('access-control-allow-origin'),extOrigin);
    const badPre=await fetch(`${baseUrl}/api/browser-bridge/status`,{method:'OPTIONS',headers:{Origin:'https://evil.example'}});
    assert.equal(badPre.status,403);

    // 2. Register user via web (should NOT leak token in JSON body)
    const regRes=await fetch(`${baseUrl}/api/auth/register`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:baseUrl},
      body:JSON.stringify({identifier:'ext-user@example.com',password:'StrongPass123!',display_name:'测试用户'})
    });
    assert.equal(regRes.status,201);
    const regCookie=regRes.headers.get('set-cookie').split(';')[0];
    const regBody=await regRes.json();
    assert.equal(regBody.token,undefined,'Web register must never expose raw session token in JSON');

    // 3. Login from Chrome Extension -> receives Bearer token for same account
    const extLoginRes=await fetch(`${baseUrl}/api/auth/login`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:extOrigin,'X-Becoming-Client':'browser-extension'},
      body:JSON.stringify({identifier:'ext-user@example.com',password:'StrongPass123!'})
    });
    assert.equal(extLoginRes.status,200);
    const extLoginBody=await extLoginRes.json();
    assert.equal(typeof extLoginBody.token,'string');
    const bearer=extLoginBody.token;

    // 4. Connect simulated extension bridge SSE stream
    bridgeController=new AbortController();
    const sessionId='ext_httpbridge001';
    const bridgeRes=await fetch(`${baseUrl}/api/browser-bridge/stream?session_id=${sessionId}&version=0.1.0`,{
      headers:{Origin:extOrigin,'X-Becoming-Client':'browser-extension',Authorization:`Bearer ${bearer}`,Accept:'text/event-stream'},
      signal:bridgeController.signal
    });
    assert.equal(bridgeRes.status,200);

    // Background loop reading SSE bridge commands and posting results
    const receivedCmds=[];
    const reader=bridgeRes.body.getReader();
    const decoder=new TextDecoder();
    let readyResolve;
    const bridgeReady=new Promise(r=>{readyResolve=r;});
    (async()=>{
      let buf='';
      try{
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          buf+=decoder.decode(value,{stream:true});
          let m;
          while((m=/\r?\n\r?\n/.exec(buf))){
            const frame=buf.slice(0,m.index);
            buf=buf.slice(m.index+m[0].length);
            let ev='message';const lines=[];
            for(const l of frame.split(/\r?\n/)){
              if(l.startsWith('event:'))ev=l.slice(6).trim();
              else if(l.startsWith('data:'))lines.push(l.slice(5).trim());
            }
            if(!lines.length)continue;
            const payload=JSON.parse(lines.join('\n'));
            if(ev==='ready')readyResolve();
            if(ev==='command'){
              receivedCmds.push(payload);
              await fetch(`${baseUrl}/api/browser-bridge/result`,{
                method:'POST',
                headers:{'Content-Type':'application/json',Origin:extOrigin,'X-Becoming-Client':'browser-extension',Authorization:`Bearer ${bearer}`},
                body:JSON.stringify({
                  session_id:sessionId,
                  command_id:payload.command_id,
                  ok:true,
                  result:{tab_count:1,tabs:[{tab_id:7,title:'Becoming Sandbox Tab',url:'https://example.org',active:true,controlled:true}]}
                })
              });
            }
          }
        }
      }catch{}
    })();
    await bridgeReady;

    // 5. Inspect /api/browser-bridge/status surface tool profiles
    const stRes=await fetch(`${baseUrl}/api/browser-bridge/status`,{headers:{Cookie:regCookie}});
    assert.equal(stRes.status,200);
    const stBody=await stRes.json();
    assert.equal(stBody.connected,true);
    assert.equal(stBody.surfaces.web.browser_tools_enabled,false);
    assert.equal(stBody.surfaces.browser_extension.browser_tools_enabled,true);
    assert.ok(stBody.surfaces.browser_extension.tools.includes('browser_observe_page'));
    assert.equal(stBody.surfaces.web.tools.includes('browser_observe_page'),false);

    // 6. Send chat from browser_extension -> invokes browser_list_tabs via live bridge!
    const extChatRes=await fetch(`${baseUrl}/api/chat/stream`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Accept:'text/event-stream',Origin:extOrigin,'X-Becoming-Client':'browser-extension',Authorization:`Bearer ${bearer}`},
      body:JSON.stringify({text:'帮我列出浏览器标签',request_id:randomUUID(),client_surface:'browser_extension',bridge_session_id:sessionId})
    });
    assert.equal(extChatRes.status,200);
    const {doneTurn:extDone}=await readSseDone(extChatRes);
    assert.ok(extDone);
    assert.equal(extDone.event.client_surface,'browser_extension');
    assert.equal(receivedCmds.length,1);
    assert.equal(receivedCmds[0].action,'list_tabs');
    assert.match(extDone.assistant,/Becoming Sandbox Tab/);

    // 7. Web client reads synced history & chats with web tool profile (no browser_* tools)
    const histRes=await fetch(`${baseUrl}/api/history`,{headers:{Cookie:regCookie}});
    assert.equal(histRes.status,200);
    const histBody=await histRes.json();
    assert.equal(histBody.turns.length,1);
    assert.match(histBody.turns[0].assistant,/Becoming Sandbox Tab/);

    const webChatRes=await fetch(`${baseUrl}/api/chat/stream`,{
      method:'POST',
      headers:{'Content-Type':'application/json',Accept:'text/event-stream',Origin:baseUrl,Cookie:regCookie},
      body:JSON.stringify({text:'网页端确认同步',request_id:randomUUID()})
    });
    assert.equal(webChatRes.status,200);
    const {doneTurn:webDone}=await readSseDone(webChatRes);
    assert.equal(webDone.event.client_surface,'web');
    assert.match(webDone.assistant,/Becoming Sandbox Tab/);
    assert.equal(gwCalls,1);
  }finally{
    try{bridgeController?.abort();}catch{}
    try{srvProc.kill('SIGTERM');}catch{}
    await new Promise(r=>gwServer.close(r));
    rmSync(tmpDir,{recursive:true,force:true});
  }
});

test('Browser tasks promote reasoningEffort to high, support >10 multi-step rounds, repeatable scroll, and query observation',async()=>{
  const store=new Store(':memory:');
  const registry=new CapabilityRegistry();
  const bridge=new BrowserBridgeService({commandTimeoutMs:3000});
  registerBrowserControlCapabilities({registry,browserBridge:bridge});

  const received=[];
  bridge.registerSession({
    sessionId:'ext_multistep0001',
    extensionId:'cccccccccccccccccccccccccccccccc',
    version:'0.1.0',
    send:(ev,payload)=>{
      if(ev!=='command')return;
      received.push(payload);
      queueMicrotask(()=>{
        bridge.submitResult({
          sessionId:'ext_multistep0001',
          commandId:payload.command_id,
          ok:true,
          result:{tab_id:10,step:received.length,url:'https://example.com/benefits',title:'Benefits'}
        });
      });
    }
  });

  const efforts=[];
  let step=0;
  const mockModel={
    async completeStructured(_messages,{reasoningEffort}){
      efforts.push(reasoningEffort);
      step++;
      // Execute 12 rounds (> old 10-round cap), including 4 identical browser_scroll calls + query observe
      if(step===1){
        return {text:'',tool_calls:[{id:`c_${step}`,type:'function',function:{name:'browser_observe_page',arguments:JSON.stringify({query:'我的权益',include_offscreen:true})}}]};
      }
      if(step>=2&&step<=5){
        return {text:'',tool_calls:[{id:`c_${step}`,type:'function',function:{name:'browser_scroll',arguments:JSON.stringify({direction:'down',amount:600})}}]};
      }
      if(step>=6&&step<=12){
        return {text:'',tool_calls:[{id:`c_${step}`,type:'function',function:{name:'browser_click',arguments:JSON.stringify({ref:`e${step}`})}}]};
      }
      return {text:'已完成 12 步深度探索并验证结果。',tool_calls:[]};
    }
  };

  const agent=new Agent(store,mockModel,{capabilities:registry,browserBridge:bridge});
  const turn=await agent.reply('帮我查一下权益并完成兑换','default',{
    clientSurface:'browser_extension',
    bridgeSessionId:'ext_multistep0001'
  });

  assert.equal(turn.reasoning_effort,'high','Browser tasks should auto-promote adaptive reasoning to high');
  assert.ok(efforts.every(e=>e==='high'));
  assert.equal(received.length,12,'Should complete 12 rounds without hitting the old 10-round cap');
  assert.equal(received[0].params.query,'我的权益');
  assert.equal(received[0].params.include_offscreen,true);
  assert.equal(turn.event.capabilities.filter(c=>c.name==='browser_scroll'&&c.status==='completed').length,4,'Repeatable scroll should allow 4 consecutive identical calls');
  assert.match(turn.assistant,/12 步深度探索/);

  bridge.close();
  store.db.close();
});

test('Browser capability loop prunes stale DOM dumps, caps transient screenshots to 1, falls back on vision rejection, and retries transient stream drops',async()=>{
  const store=new Store(':memory:');
  const registry=new CapabilityRegistry();
  const bridge=new BrowserBridgeService({commandTimeoutMs:3000});
  registerBrowserControlCapabilities({registry,browserBridge:bridge});

  const bigExcerpt='X'.repeat(2200);
  const fakeJpeg='data:image/jpeg;base64,'+'B'.repeat(240);
  const actions=[];
  bridge.registerSession({
    sessionId:'ext_visionprune01',
    extensionId:'dddddddddddddddddddddddddddddddd',
    version:'0.2.0',
    send:(ev,payload)=>{
      if(ev!=='command')return;
      actions.push(payload);
      queueMicrotask(()=>{
        bridge.submitResult({
          sessionId:'ext_visionprune01',
          commandId:payload.command_id,
          ok:true,
          result:{
            tab_id:99,
            url:`https://example.com/step-${actions.length}`,
            title:`Step ${actions.length}`,
            effect:payload.action==='click'?'dom_mutated':undefined,
            page:{
              url:`https://example.com/step-${actions.length}`,
              title:`Step ${actions.length}`,
              viewport:{width:1280,height:800},
              elements:[{ref:'e1',tag:'button',text:`Btn ${actions.length}`,x:100,y:100}],
              text_excerpt:bigExcerpt
            },
            screenshot_data_url:fakeJpeg
          }
        });
      });
    }
  });

  const observedSnapshots=[];
  let callNum=0;
  let injectedTransientFail=false;
  let injectedVisionReject=false;
  const mockModel={
    async streamStructured(messages){
      callNum++;
      const imgMsgs=messages.filter(m=>m.role==='user'&&Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));
      const toolMsgs=messages.filter(m=>m.role==='tool');
      observedSnapshots.push({
        callNum,
        imgCount:imgMsgs.length,
        toolLens:toolMsgs.map(m=>m.content.length),
        compactedCount:toolMsgs.filter(m=>m.content.includes('旧页面快照已折叠')).length
      });

      // Round 3: inject a transient stream drop -> must retry cleanly without failing the turn
      if(callNum===3&&!injectedTransientFail){
        injectedTransientFail=true;
        throw Error('Upstream stream ended before completion');
      }
      // Round 6: inject HTTP 400 vision rejection -> must strip screenshot and retry text-only
      if(imgMsgs.length>0&&toolMsgs.length>=4&&!injectedVisionReject){
        injectedVisionReject=true;
        throw Error('Gateway structured stream HTTP 400: image_url not supported');
      }

      if(toolMsgs.length===0){
        return {text:'',tool_calls:[{id:'v1',type:'function',function:{name:'browser_observe_page',arguments:'{}'}}]};
      }
      if(toolMsgs.length===1){
        return {text:'',tool_calls:[{id:'v2',type:'function',function:{name:'browser_click',arguments:JSON.stringify({ref:'e1',hover:true})}}]};
      }
      if(toolMsgs.length===2){
        return {text:'',tool_calls:[{id:'v3',type:'function',function:{name:'browser_switch_tab',arguments:JSON.stringify({tab_id:99})}}]};
      }
      if(toolMsgs.length===3){
        return {text:'',tool_calls:[{id:'v4',type:'function',function:{name:'browser_go_back',arguments:JSON.stringify({direction:'back'})}}]};
      }
      return {text:'已通过视觉快照、悬停、切标签与容错重试完成全部步骤。',tool_calls:[]};
    }
  };

  const agent=new Agent(store,mockModel,{capabilities:registry,browserBridge:bridge});
  const turn=await agent.reply('测试视觉、裁剪、重试与新工具','default',{
    clientSurface:'browser_extension',
    bridgeSessionId:'ext_visionprune01'
  });

  assert.match(turn.assistant,/容错重试完成全部步骤/);
  assert.equal(injectedTransientFail,true);
  assert.equal(injectedVisionReject,true);
  // Every single LLM call must have at most 1 transient screenshot image
  assert.ok(observedSnapshots.every(s=>s.imgCount<=1),'Must never accumulate >1 transient browser screenshot');
  assert.ok(observedSnapshots.some(s=>s.imgCount===1),'Must attach transient browser screenshot when vision is enabled');
  // By the 4th tool result, older 2 tool payloads must have been folded to concise receipts
  const lastSnap=observedSnapshots.at(-1);
  assert.equal(lastSnap.imgCount,0,'After vision rejection fallback, screenshot must be stripped');
  assert.ok(lastSnap.compactedCount>=2,`Expected >=2 folded stale snapshots, got ${JSON.stringify(lastSnap)}`);
  assert.equal(actions[1].params.hover,true);
  assert.equal(actions[2].action,'switch_tab');
  assert.equal(actions[3].action,'go_back');

  bridge.close();
  store.db.close();
});

test('Large real-sized browser screenshots (>65KB) are never truncated by compactEnvelope and preserve full DOM elements + active_dialogs',async()=>{
  const store=new Store(':memory:');
  const registry=new CapabilityRegistry();
  const bridge=new BrowserBridgeService({commandTimeoutMs:3000});
  registerBrowserControlCapabilities({registry,browserBridge:bridge});

  // 72KB base64 JPEG (larger than compactEnvelope's 44KB text budget)
  const realSizedShot='data:image/jpeg;base64,'+'A'.repeat(72000);
  const fortyElements=Array.from({length:40},(_,i)=>({
    ref:`e${i+1}`,
    tag:'button',
    text:i===39?'立即兑换':`操作按钮 ${i+1}`,
    x:200,
    y:100+i*20
  }));

  bridge.registerSession({
    sessionId:'ext_bigshot0001',
    extensionId:'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    version:'0.1.0',
    send:(ev,payload)=>{
      if(ev!=='command')return;
      queueMicrotask(()=>{
        bridge.submitResult({
          sessionId:'ext_bigshot0001',
          commandId:payload.command_id,
          ok:true,
          result:{
            tab_id:12,
            url:'https://rewards.example.com/redeem',
            title:'积分兑换专页',
            viewport:{width:1280,height:800},
            open_dialog_count:1,
            active_dialogs:[{text:'查看兑换码\nCF-1234-5678-90AB',values:['CF-1234-5678-90AB']}],
            viewport_text:'立即兑换\n兑换历史\n查看兑换码',
            element_count:fortyElements.length,
            elements:fortyElements,
            text_excerpt:'顶部说明文字…\n立即兑换\n兑换历史',
            screenshot_data_url:realSizedShot
          }
        });
      });
    }
  });

  // Outdated version flag should be surfaced accurately
  const st=bridge.status();
  assert.equal(st.expected_extension_version,EXPECTED_EXTENSION_VERSION);
  assert.equal(st.has_outdated_session,true);
  assert.equal(st.sessions[0].outdated,true);

  let receivedImageUrl=null;
  let receivedImageDetail=null;
  let receivedToolPayload=null;
  const mockModel={
    async streamStructured(messages){
      const toolMsgs=messages.filter(m=>m.role==='tool');
      if(toolMsgs.length===0){
        return {text:'',tool_calls:[{id:'big_1',type:'function',function:{name:'browser_observe_page',arguments:'{}'}}]};
      }
      receivedToolPayload=JSON.parse(toolMsgs[0].content);
      const shotMsg=messages.find(m=>m.role==='user'&&Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));
      const imgPart=shotMsg?.content?.find(p=>p.type==='image_url');
      receivedImageUrl=imgPart?.image_url?.url||null;
      receivedImageDetail=imgPart?.image_url?.detail||null;
      return {text:'已高清识别弹窗中的兑换码 CF-1234-5678-90AB。',tool_calls:[]};
    }
  };

  const agent=new Agent(store,mockModel,{capabilities:registry,browserBridge:bridge});
  const turn=await agent.reply('查看页面里的兑换码并点击立即兑换','default',{
    clientSurface:'browser_extension',
    bridgeSessionId:'ext_bigshot0001'
  });

  assert.equal(receivedImageUrl,realSizedShot,'Full >65KB screenshot must reach the model intact without truncation');
  assert.equal(receivedImageDetail,'high','Transient browser screenshot must use high detail for crisp Chinese/code OCR');
  assert.equal(receivedToolPayload.truncated,undefined,'DOM payload must NOT be spuriously truncated due to screenshot size');
  assert.equal(receivedToolPayload.result.elements.length,40,'All 40 interactive elements must be preserved');
  assert.equal(receivedToolPayload.result.elements[39].text,'立即兑换');
  assert.equal(receivedToolPayload.result.active_dialogs[0].values[0],'CF-1234-5678-90AB');
  assert.equal(receivedToolPayload.result.screenshot_data_url,undefined,'Raw screenshot base64 must be stripped from role:tool JSON');
  assert.equal(turn.event.capabilities[0].result.screenshot_data_url,undefined,'Raw screenshot base64 must be stripped from capability event logs');

  bridge.close();
  store.db.close();
});

test('Chrome MV3 extension manifest and assets are valid and self-consistent',()=>{
  const extDir=join(REPO_ROOT,'browser-extension');
  const manifest=JSON.parse(readFileSync(join(extDir,'manifest.json'),'utf8'));
  assert.equal(manifest.manifest_version,3);
  assert.equal(manifest.version,EXPECTED_EXTENSION_VERSION);
  assert.ok(manifest.permissions.includes('debugger'));
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.ok(manifest.permissions.includes('tabGroups'));
  assert.equal(existsSync(join(extDir,manifest.background.service_worker)),true);
  assert.equal(existsSync(join(extDir,manifest.side_panel.default_path)),true);
  assert.equal(existsSync(join(extDir,'overlay.js')),true);
  assert.equal(existsSync(join(extDir,'panel','panel.js')),true);
  assert.equal(existsSync(join(extDir,'panel','panel.css')),true);
  for(const iconPath of Object.values(manifest.icons)){
    assert.equal(existsSync(join(extDir,iconPath)),true,`Missing icon: ${iconPath}`);
  }
});
