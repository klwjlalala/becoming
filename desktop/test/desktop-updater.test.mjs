import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DesktopConfigStore,DesktopUpdater,maskSecret,normalizeCloudUrl,testCloudGatewayConnection} from '../main/updater.mjs';
import {DesktopRuntimeLauncher,findFreePort,resolvePythonBinary} from '../main/runtime-launcher.mjs';

const __dirname=dirname(fileURLToPath(import.meta.url));
const repoRoot=resolve(__dirname,'..','..');

async function waitReady(url,timeoutMs=15000){
  const dl=Date.now()+timeoutMs;
  while(Date.now()<dl){
    try{if((await fetch(url)).ok)return;}catch{}
    await new Promise(r=>setTimeout(r,150));
  }
  throw Error('Timeout waiting for '+url);
}

test('DesktopConfigStore validates HTTPS/loopback URLs, writes 0600 permissions, and masks secrets',()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-cfg-test-'));
  try{
    assert.throws(()=>normalizeCloudUrl('http://remote.example.com'),/HTTPS/);
    assert.equal(normalizeCloudUrl('https://cloud.becoming.app/'), 'https://cloud.becoming.app');
    assert.equal(normalizeCloudUrl('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000');
    assert.equal(maskSecret('super-secret-token-9988'),'••••9988');

    const cfgPath=join(tmp,'desktop-config.json');
    const store=new DesktopConfigStore(cfgPath);
    store.update({remote_gateway_url:'https://cloud.becoming.app',gateway_token:'tok-secret-1234'});
    const pub=store.toPublicView({currentVersion:'0.2.0',usingRemoteGateway:true});
    assert.equal(pub.remote_gateway_url,'https://cloud.becoming.app');
    assert.equal(pub.has_gateway_token,true);
    assert.equal(pub.gateway_token_masked,'••••1234');
    assert.equal(pub.gateway_token,undefined);
    if(process.platform!=='win32'){
      assert.equal(statSync(cfgPath).mode&0o777,0o600);
    }
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('End-to-end cloud Python backend auth, release publish, SHA-256 verified update download, and remote-only DesktopRuntimeLauncher',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-cloud-e2e-'));
  const gwPort=await findFreePort();
  const pythonBin=resolvePythonBinary(repoRoot);
  const gwToken='gw-client-token-xyz987';
  const adminToken='admin-publish-token-abc123';
  const releasesDir=join(tmp,'releases');

  const pyProc=spawn(
    pythonBin,
    ['-m','uvicorn','server.app:app','--host','127.0.0.1','--port',String(gwPort),'--log-level','warning'],
    {
      cwd:repoRoot,
      env:{
        ...process.env,
        BECOMING_BASE_URL:'http://127.0.0.1:9999/v1',
        BECOMING_API_KEY:'fake-upstream-key',
        BECOMING_MODEL:'test-model',
        BECOMING_GATEWAY_TOKEN:gwToken,
        BECOMING_ADMIN_TOKEN:adminToken,
        BECOMING_RELEASES_DIR:releasesDir,
        BECOMING_PUBLIC_BASE_URL:`http://127.0.0.1:${gwPort}`
      },
      stdio:'ignore'
    }
  );
  const cloudUrl=`http://127.0.0.1:${gwPort}`;
  let launcher=null;
  try{
    await waitReady(`${cloudUrl}/health`);

    // 1. Cloud gateway connection test rejects wrong token and accepts valid token
    await assert.rejects(()=>testCloudGatewayConnection(cloudUrl,'wrong-token'),/令牌/);
    const okConn=await testCloudGatewayConnection(cloudUrl,gwToken);
    assert.equal(okConn.ok,true);
    assert.equal(okConn.auth_required,true);

    // 2. Publish a 0.3.0 release directly to the Python server
    const artifactBytes=Buffer.from('Becoming Desktop v0.3.0 binary payload for updater verification');
    const artifactSha=createHash('sha256').update(artifactBytes).digest('hex');
    const pubRes=await fetch(`${cloudUrl}/api/releases/publish`,{
      method:'POST',
      headers:{
        Authorization:'Bearer '+adminToken,
        'Content-Type':'application/octet-stream',
        'X-Release-Version':'0.3.0',
        'X-Release-Platform':process.platform,
        'X-Release-Arch':process.arch,
        'X-Release-Filename':'becoming-desktop-0.3.0-test.tar.gz',
        'X-Release-SHA256':artifactSha,
        'X-Release-Notes-B64':Buffer.from('正式支持云端 Python 后端与自动校验更新','utf8').toString('base64')
      },
      body:artifactBytes
    });
    assert.equal(pubRes.status,200,`Publish failed: ${await pubRes.clone().text()}`);

    // 3. DesktopUpdater detects 0.2.0 -> 0.3.0, downloads, verifies SHA-256, and rejects tampered SHA-256
    const updater=new DesktopUpdater({
      currentVersion:'0.2.0',
      platform:process.platform,
      arch:process.arch,
      getServerUrl:()=>cloudUrl,
      downloadDir:join(tmp,'updates')
    });
    const check=await updater.checkForUpdate();
    assert.equal(check.update_available,true);
    assert.equal(check.latest_version,'0.3.0');
    assert.equal(check.asset.sha256,artifactSha);

    const downloaded=await updater.downloadUpdate(check.asset);
    assert.equal(downloaded.verified,true);
    assert.equal(downloaded.sha256,artifactSha);
    assert.ok(existsSync(downloaded.filePath));
    assert.deepEqual(readFileSync(downloaded.filePath),artifactBytes);
    assert.equal(updater.isSafeDownloadedPath(downloaded.filePath),true);
    assert.equal(updater.isSafeDownloadedPath('/etc/passwd'),false);

    // Tampered SHA-256 must fail and clean up
    await assert.rejects(
      ()=>updater.downloadUpdate({...check.asset,filename:'tampered.tar.gz',sha256:'f'.repeat(64)}),
      /SHA-256/
    );
    assert.equal(existsSync(join(tmp,'updates','tampered.tar.gz')),false);

    // Cross-origin download URL must be blocked
    await assert.rejects(
      ()=>updater.downloadUpdate({...check.asset,download_url:'https://evil.example.com/releases/files/0.3.0/x.tar.gz'}),
      /安全拦截/
    );

    // 4. DesktopRuntimeLauncher runs in remote-cloud mode WITHOUT spawning any local Python process!
    launcher=new DesktopRuntimeLauncher({
      repoRoot,
      dataDir:join(tmp,'desktop-data'),
      gatewayUrl:cloudUrl,
      gatewayToken:gwToken,
      nodeBinary:process.execPath,
      env:{...process.env,BECOMING_DISABLE_SCHEDULER:'1'}
    });
    const {webUrl}=await launcher.start();
    assert.equal(launcher.usingRemoteGateway,true);
    assert.equal(launcher.gatewayProc,null,'Must NOT spawn local Python gateway in remote cloud mode');

    // Local agent-runtime authenticates to remote Python backend using BECOMING_GATEWAY_TOKEN
    const modelsRes=await fetch(`${webUrl}/api/models`);
    assert.equal(modelsRes.status,200);
    const modelsData=await modelsRes.json();
    assert.equal(modelsData.default_model,'test-model');
  }finally{
    if(launcher)await launcher.stop();
    try{pyProc.kill('SIGTERM');}catch{}
    await new Promise(r=>setTimeout(r,200));
    rmSync(tmp,{recursive:true,force:true});
  }
});
