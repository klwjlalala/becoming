import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import net from 'node:net';
import {join,resolve} from 'node:path';

export function parseDotEnv(raw){
  const out={};
  if(typeof raw!=='string')return out;
  for(const line of raw.split(/\r?\n/)){
    const trimmed=line.trim();
    if(!trimmed||trimmed.startsWith('#'))continue;
    const eq=trimmed.indexOf('=');
    if(eq<=0)continue;
    const key=trimmed.slice(0,eq).trim();
    if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))continue;
    let val=trimmed.slice(eq+1).trim();
    if((val.startsWith('"')&&val.endsWith('"'))||(val.startsWith("'")&&val.endsWith("'"))){
      val=val.slice(1,-1);
    }
    out[key]=val;
  }
  return out;
}

export function loadGatewayEnvFromRepo(repoRoot,baseEnv=process.env){
  const merged={};
  for(const filename of ['.env','.env.local']){
    const p=join(repoRoot,filename);
    if(!existsSync(p))continue;
    try{
      Object.assign(merged,parseDotEnv(readFileSync(p,'utf8')));
    }catch{}
  }
  // Explicit parent env vars override file defaults.
  for(const [k,v] of Object.entries(baseEnv||{})){
    if(k.startsWith('BECOMING_')&&typeof v==='string'&&v!=='')merged[k]=v;
  }
  return merged;
}

export function resolvePythonBinary(repoRoot,env=process.env){
  if(env?.BECOMING_PYTHON&&existsSync(env.BECOMING_PYTHON))return env.BECOMING_PYTHON;
  const candidates=[
    join(repoRoot,'.venv','bin','python'),
    join(repoRoot,'.venv','Scripts','python.exe'),
    'python3',
    'python'
  ];
  for(const c of candidates){
    if(c.includes('/')||c.includes('\\')){
      if(existsSync(c))return c;
    }else{
      return c;
    }
  }
  return 'python3';
}

export const DEFAULT_DESKTOP_LOCAL_PORT=4310;

export function findFreePort(){
  return new Promise((resolvePort,reject)=>{
    const srv=net.createServer();
    srv.unref();
    srv.listen(0,'127.0.0.1',()=>{
      const addr=srv.address();
      const port=typeof addr==='object'&&addr?addr.port:0;
      srv.close(err=>err?reject(err):resolvePort(port));
    });
    srv.on('error',reject);
  });
}

export function resolvePreferredPort(preferredPort=DEFAULT_DESKTOP_LOCAL_PORT){
  const desired=Number(preferredPort);
  if(!Number.isInteger(desired)||desired<=0||desired>65535){
    return findFreePort();
  }
  return new Promise((resolvePort,reject)=>{
    const srv=net.createServer();
    srv.unref();
    srv.once('error',()=>{
      findFreePort().then(resolvePort,reject);
    });
    srv.listen(desired,'127.0.0.1',()=>{
      srv.close(err=>err?findFreePort().then(resolvePort,reject):resolvePort(desired));
    });
  });
}

async function waitForHttp(url,{timeoutMs=20000,intervalMs=150,abortError=null}={}){
  const deadline=Date.now()+timeoutMs;
  let lastError=null;
  while(Date.now()<deadline){
    if(abortError?.value)throw abortError.value;
    try{
      const res=await fetch(url,{signal:AbortSignal.timeout(2000)});
      if(res.ok)return true;
      lastError=Error(`HTTP ${res.status}`);
    }catch(err){
      lastError=err;
    }
    if(abortError?.value)throw abortError.value;
    await new Promise(r=>setTimeout(r,intervalMs));
  }
  throw Error(`Timed out waiting for ${url}: ${lastError?.message||'unreachable'}`);
}

function stopChildProcess(child,timeoutMs=4000){
  return new Promise(done=>{
    if(!child||child.exitCode!==null||child.killed){done();return;}
    let finished=false;
    const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);done();};
    child.once('exit',finish);
    try{child.stdin?.end?.();}catch{}
    try{child.kill('SIGTERM');}catch{finish();return;}
    const timer=setTimeout(()=>{
      try{child.kill('SIGKILL');}catch{}
      finish();
    },timeoutMs);
    timer.unref?.();
  });
}

const SECRET_ENV_RE=/(?:API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL)/i;

export class DesktopRuntimeLauncher{
  constructor({repoRoot,dataDir,gatewayUrl=null,gatewayToken=null,preferredPort=undefined,nodeBinary=process.execPath,pythonBinary=null,env=process.env,onLog=null,onChildExit=null}={}){
    if(!repoRoot)throw Error('repoRoot is required');
    if(!dataDir)throw Error('dataDir is required');
    this.repoRoot=resolve(repoRoot);
    this.dataDir=resolve(dataDir);
    this.externalGatewayUrl=gatewayUrl;
    this.gatewayToken=typeof gatewayToken==='string'&&gatewayToken.trim()?gatewayToken.trim():null;
    const envPort=env?.BECOMING_DESKTOP_LOCAL_PORT!==undefined&&env.BECOMING_DESKTOP_LOCAL_PORT!==''
      ?Number(env.BECOMING_DESKTOP_LOCAL_PORT)
      :undefined;
    this.preferredPort=preferredPort!==undefined
      ?preferredPort
      :(Number.isInteger(envPort)&&envPort>=0&&envPort<=65535?envPort:DEFAULT_DESKTOP_LOCAL_PORT);
    this.nodeBinary=nodeBinary;
    this.pythonBinary=pythonBinary||resolvePythonBinary(this.repoRoot,env);
    this.baseEnv=env;
    this.onLog=onLog;
    this.onChildExit=onChildExit;
    this.desktopToken=randomBytes(24).toString('hex');
    this.gatewayProc=null;
    this.webProc=null;
    this.gatewayUrl=null;
    this.webUrl=null;
    this.webPort=null;
    this.usingRemoteGateway=false;
    this.started=false;
    this._stopping=false;
    this._stopPromise=null;
    this._sseController=null;
  }

  _log(source,chunk){
    const text=String(chunk||'').trim();
    if(text)this.onLog?.({source,text});
  }

  async start(){
    if(this.started)return {webUrl:this.webUrl,gatewayUrl:this.gatewayUrl};
    this._stopping=false;
    this._stopPromise=null;
    mkdirSync(this.dataDir,{recursive:true});

    if(this.externalGatewayUrl){
      this.gatewayUrl=this.externalGatewayUrl.replace(/\/$/,'');
      this.usingRemoteGateway=true;
    }else{
      this.usingRemoteGateway=false;
      const gwPort=await findFreePort();
      this.gatewayUrl=`http://127.0.0.1:${gwPort}`;
      const gwSecrets=loadGatewayEnvFromRepo(this.repoRoot,this.baseEnv);
      const gwEnv={...this.baseEnv,...gwSecrets,PYTHONUNBUFFERED:'1'};
      const gwFail={value:null};
      this.gatewayProc=spawn(
        this.pythonBinary,
        ['-m','uvicorn','server.app:app','--host','127.0.0.1','--port',String(gwPort),'--log-level','warning'],
        {cwd:this.repoRoot,env:gwEnv,stdio:['ignore','pipe','pipe']}
      );
      this.gatewayProc.on('error',err=>{
        gwFail.value=Error(`Failed to spawn Python gateway: ${err.message}`);
        this._log('gateway',err.message);
      });
      this.gatewayProc.on('exit',(code,signal)=>{
        if(!this._stopping){
          gwFail.value=gwFail.value||Error(`Python gateway exited unexpectedly (code=${code}, signal=${signal})`);
          this.onChildExit?.({source:'gateway',code,signal});
        }
      });
      this.gatewayProc.stdout?.on('data',d=>this._log('gateway',d));
      this.gatewayProc.stderr?.on('data',d=>this._log('gateway',d));
      try{
        await waitForHttp(`${this.gatewayUrl}/health`,{timeoutMs:20000,abortError:gwFail});
      }catch(err){
        await this.stop();
        throw err;
      }
    }

    const webPort=await resolvePreferredPort(this.preferredPort);
    this.webPort=webPort;
    this.webUrl=`http://127.0.0.1:${webPort}`;

    // Strip provider API keys/tokens/secrets from Node agent-runtime env so keys stay strictly inside Python gateway.
    const safeNodeEnv={};
    for(const [k,v] of Object.entries(this.baseEnv||{})){
      if(k.startsWith('BECOMING_')&&SECRET_ENV_RE.test(k))continue;
      safeNodeEnv[k]=v;
    }
    const webEnv={
      ...safeNodeEnv,
      BECOMING_LOCAL_PORT:String(webPort),
      BECOMING_GATEWAY:this.gatewayUrl,
      ...(this.gatewayToken?{BECOMING_GATEWAY_TOKEN:this.gatewayToken}:{}),
      BECOMING_LOCAL_DB:join(this.dataDir,'agent-local.sqlite3'),
      BECOMING_LOCAL_GROWTH_DB:join(this.dataDir,'growth.sqlite3'),
      BECOMING_ASSET_DIR:join(this.dataDir,'assets'),
      BECOMING_DISABLE_AUTH:'1',
      BECOMING_DESKTOP_MODE:'1',
      BECOMING_DESKTOP_TOKEN:this.desktopToken,
      BECOMING_PARENT_STDIN_WATCHDOG:'1'
    };

    const webFail={value:null};
    this.webProc=spawn(
      this.nodeBinary,
      [join(this.repoRoot,'agent-runtime','server.mjs')],
      {cwd:this.repoRoot,env:webEnv,stdio:['pipe','pipe','pipe']}
    );
    this.webProc.on('error',err=>{
      webFail.value=Error(`Failed to spawn agent-runtime: ${err.message}`);
      this._log('agent',err.message);
    });
    this.webProc.on('exit',(code,signal)=>{
      if(!this._stopping){
        webFail.value=webFail.value||Error(`agent-runtime exited unexpectedly (code=${code}, signal=${signal})`);
        this.onChildExit?.({source:'agent',code,signal});
      }
    });
    this.webProc.stdout?.on('data',d=>this._log('agent',d));
    this.webProc.stderr?.on('data',d=>this._log('agent',d));

    try{
      await waitForHttp(`${this.webUrl}/api/desktop/status`,{timeoutMs:20000,abortError:webFail});
    }catch(err){
      await this.stop();
      throw err;
    }

    this.started=true;
    return {webUrl:this.webUrl,webPort:this.webPort,gatewayUrl:this.gatewayUrl};
  }

  async _desktopApi(path,{method='GET',body=undefined}={}){
    if(!this.webUrl)throw Error('Desktop runtime is not started');
    const headers={
      'X-Becoming-Desktop-Token':this.desktopToken,
      ...(body!==undefined?{'Content-Type':'application/json'}:{})
    };
    const res=await fetch(this.webUrl+path,{
      method,
      headers,
      body:body!==undefined?JSON.stringify(body):undefined,
      signal:AbortSignal.timeout(8000)
    });
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Error(data.error||`HTTP ${res.status}`);
    return data;
  }

  getDesktopStatus(){
    return this._desktopApi('/api/desktop/status');
  }

  getBrowserBridgeStatus(){
    return this._desktopApi('/api/browser-bridge/status');
  }

  setTracking(enabled){
    return this._desktopApi('/api/desktop/settings',{method:'PATCH',body:{tracking_enabled:Boolean(enabled)}});
  }

  postActivitySample(sample){
    return this._desktopApi('/api/desktop/activity/ingest',{method:'POST',body:sample});
  }

  startProactiveEventBridge(onEvent){
    if(!this.webUrl||this._sseController)return;
    const controller=new AbortController();
    this._sseController=controller;
    const loop=async()=>{
      while(!controller.signal.aborted){
        try{
          const res=await fetch(`${this.webUrl}/api/events`,{
            headers:{Accept:'text/event-stream'},
            signal:controller.signal
          });
          if(!res.ok||!res.body){
            await new Promise(r=>setTimeout(r,3000));
            continue;
          }
          const reader=res.body.getReader();
          const decoder=new TextDecoder();
          let buffer='';
          while(!controller.signal.aborted){
            const {value,done}=await reader.read();
            if(done)break;
            buffer+=decoder.decode(value,{stream:true});
            let idx;
            while((idx=buffer.indexOf('\n\n'))!==-1){
              const frame=buffer.slice(0,idx);
              buffer=buffer.slice(idx+2);
              let evName='message';
              const dataLines=[];
              for(const line of frame.split(/\r?\n/)){
                if(line.startsWith('event:'))evName=line.slice(6).trim();
                else if(line.startsWith('data:'))dataLines.push(line.slice(5).trim());
              }
              if(!dataLines.length)continue;
              try{
                const parsed=JSON.parse(dataLines.join('\n'));
                onEvent?.(evName,parsed);
              }catch{}
            }
          }
        }catch{
          if(controller.signal.aborted)break;
          await new Promise(r=>setTimeout(r,4000));
        }
      }
    };
    void loop();
  }

  async restartWithGateway({gatewayUrl=null,gatewayToken=null}={}){
    await this.stop();
    this.externalGatewayUrl=gatewayUrl||null;
    this.gatewayToken=typeof gatewayToken==='string'&&gatewayToken.trim()?gatewayToken.trim():null;
    return this.start();
  }

  stop(){
    if(this._stopPromise)return this._stopPromise;
    this._stopping=true;
    this.started=false;
    if(this._sseController){
      try{this._sseController.abort();}catch{}
      this._sseController=null;
    }
    const w=this.webProc;this.webProc=null;
    const g=this.gatewayProc;this.gatewayProc=null;
    this._stopPromise=Promise.all([stopChildProcess(w),stopChildProcess(g)]).then(()=>{});
    return this._stopPromise;
  }
}
