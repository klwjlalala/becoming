import {createHash} from 'node:crypto';
import {createWriteStream,existsSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';

const FILENAME_RE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const SHA256_RE=/^[0-9a-f]{64}$/i;

export function normalizeCloudUrl(raw){
  if(raw===null||raw===undefined)return '';
  const trimmed=String(raw).trim().replace(/\/+$/,'');
  if(!trimmed)return '';
  const u=new URL(trimmed);
  const loopback=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&loopback))){
    throw Error('云端后端地址必须使用 HTTPS（本地调试允许 127.0.0.1/localhost HTTP）');
  }
  return u.origin+(u.pathname==='/'?'':u.pathname.replace(/\/+$/,''));
}

export function maskSecret(token){
  if(typeof token!=='string'||!token.trim())return '';
  const t=token.trim();
  if(t.length<=6)return '••••••';
  return '••••'+t.slice(-4);
}

export class DesktopConfigStore{
  constructor(configPath){
    if(!configPath)throw Error('configPath is required');
    this.configPath=resolve(configPath);
  }

  read(){
    const fallback={remote_gateway_url:'',gateway_token:'',update_server_url:'',auto_check_updates:true};
    if(!existsSync(this.configPath))return fallback;
    try{
      const data=JSON.parse(readFileSync(this.configPath,'utf8'));
      if(!data||typeof data!=='object'||Array.isArray(data))return fallback;
      return {
        remote_gateway_url:typeof data.remote_gateway_url==='string'?data.remote_gateway_url:'',
        gateway_token:typeof data.gateway_token==='string'?data.gateway_token:'',
        update_server_url:typeof data.update_server_url==='string'?data.update_server_url:'',
        auto_check_updates:data.auto_check_updates!==false
      };
    }catch{
      return fallback;
    }
  }

  update(patch={}){
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid desktop config patch');
    const cur=this.read();
    const remote_gateway_url=Object.hasOwn(patch,'remote_gateway_url')
      ?normalizeCloudUrl(patch.remote_gateway_url)
      :cur.remote_gateway_url;
    const update_server_url=Object.hasOwn(patch,'update_server_url')
      ?normalizeCloudUrl(patch.update_server_url)
      :cur.update_server_url;

    let gateway_token=cur.gateway_token;
    if(patch.clear_token===true){
      gateway_token='';
    }else if(Object.hasOwn(patch,'gateway_token')&&typeof patch.gateway_token==='string'&&patch.gateway_token.trim()){
      const clean=patch.gateway_token.trim();
      if(clean.length>512)throw Error('Access token too long');
      gateway_token=clean;
    }

    const auto_check_updates=Object.hasOwn(patch,'auto_check_updates')
      ?Boolean(patch.auto_check_updates)
      :cur.auto_check_updates;

    const next={remote_gateway_url,gateway_token,update_server_url,auto_check_updates};
    mkdirSync(dirname(this.configPath),{recursive:true});
    const tmp=this.configPath+'.tmp';
    writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});
    renameSync(tmp,this.configPath);
    return next;
  }

  toPublicView({currentVersion,usingRemoteGateway=false}={}){
    const cfg=this.read();
    return {
      current_version:currentVersion||'0.0.0',
      remote_gateway_url:cfg.remote_gateway_url,
      update_server_url:cfg.update_server_url||cfg.remote_gateway_url,
      has_gateway_token:Boolean(cfg.gateway_token),
      gateway_token_masked:maskSecret(cfg.gateway_token),
      auto_check_updates:cfg.auto_check_updates,
      using_remote_gateway:Boolean(usingRemoteGateway)
    };
  }
}

export async function testCloudGatewayConnection(serverUrl,token=null){
  const cleanUrl=normalizeCloudUrl(serverUrl);
  if(!cleanUrl)throw Error('云端后端地址不能为空');
  const healthRes=await fetch(`${cleanUrl}/health`,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!healthRes.ok)throw Error(`云端健康检查失败 (HTTP ${healthRes.status})`);
  const health=await healthRes.json().catch(()=>({}));
  if(health?.ok!==true)throw Error('目标服务不是有效的 Becoming Python 后端');

  const headers=token?{Authorization:'Bearer '+token}:{};
  const modelsRes=await fetch(`${cleanUrl}/v1/llm/models`,{headers,redirect:'error',signal:AbortSignal.timeout(8000)});
  if(modelsRes.status===401)throw Error('云端访问令牌（BECOMING_GATEWAY_TOKEN）无效或未填写');
  if(!modelsRes.ok)throw Error(`模型接口校验失败 (HTTP ${modelsRes.status})`);
  const models=await modelsRes.json().catch(()=>({}));
  return {
    ok:true,
    server_url:cleanUrl,
    model_configured:Boolean(health.model_configured),
    auth_required:Boolean(health.auth_required),
    latest_release:health.latest_release||null,
    default_model:models.default_model||null
  };
}

export class DesktopUpdater{
  constructor({currentVersion,platform=process.platform,arch=process.arch,getServerUrl,downloadDir}){
    if(!currentVersion)throw Error('currentVersion is required');
    if(!downloadDir)throw Error('downloadDir is required');
    this.currentVersion=String(currentVersion).trim();
    this.platform=platform;
    this.arch=arch;
    this.getServerUrl=getServerUrl;
    this.downloadDir=resolve(downloadDir);
    this.lastCheck=null;
  }

  _resolveServerUrl(){
    const raw=typeof this.getServerUrl==='function'?this.getServerUrl():this.getServerUrl;
    return normalizeCloudUrl(raw||'');
  }

  async checkForUpdate(){
    const serverUrl=this._resolveServerUrl();
    if(!serverUrl){
      return {
        configured:false,
        update_available:false,
        current_version:this.currentVersion,
        latest_version:null,
        message:'尚未配置线上云端服务地址，暂无法检查版本更新。'
      };
    }
    const qs=new URLSearchParams({
      version:this.currentVersion,
      platform:this.platform,
      arch:this.arch
    });
    const res=await fetch(`${serverUrl}/api/releases/check?${qs.toString()}`,{
      redirect:'error',
      signal:AbortSignal.timeout(10_000)
    });
    if(!res.ok)throw Error(`检查更新失败 (HTTP ${res.status})`);
    const data=await res.json();
    this.lastCheck={
      configured:true,
      server_url:serverUrl,
      checked_at:new Date().toISOString(),
      ...data
    };
    return this.lastCheck;
  }

  async downloadUpdate(asset,{onProgress=null}={}){
    const serverUrl=this._resolveServerUrl();
    if(!serverUrl)throw Error('未配置更新服务器地址');
    if(!asset||typeof asset!=='object')throw Error('无效的更新包信息');
    const filename=String(asset.filename||'').trim();
    if(!FILENAME_RE.test(filename))throw Error('非法的安装包文件名');
    const expectedSha=String(asset.sha256||'').trim().toLowerCase();
    if(!SHA256_RE.test(expectedSha))throw Error('更新包缺少有效的 SHA-256 校验值');

    const dlUrl=String(asset.download_url||'').trim();
    const expectedPrefix=`${serverUrl}/releases/files/`;
    if(!dlUrl.startsWith(expectedPrefix)){
      throw Error('安全拦截：下载地址与已配置的云端服务器不匹配');
    }

    mkdirSync(this.downloadDir,{recursive:true});
    const targetPath=resolve(join(this.downloadDir,filename));
    if(!targetPath.startsWith(this.downloadDir+sep))throw Error('非法下载目标路径');
    const tmpPath=targetPath+'.downloading';

    const res=await fetch(dlUrl,{redirect:'error',signal:AbortSignal.timeout(300_000)});
    if(!res.ok||!res.body)throw Error(`下载更新包失败 (HTTP ${res.status})`);

    const totalBytes=Number(res.headers.get('content-length')||asset.size_bytes||0);
    const hasher=createHash('sha256');
    let downloadedBytes=0;
    const reader=res.body.getReader();
    const outStream=createWriteStream(tmpPath);

    try{
      while(true){
        const {value,done}=await reader.read();
        if(done)break;
        const buf=Buffer.from(value);
        hasher.update(buf);
        downloadedBytes+=buf.length;
        if(!outStream.write(buf)){
          await new Promise(r=>outStream.once('drain',r));
        }
        onProgress?.({downloaded_bytes:downloadedBytes,total_bytes:totalBytes});
      }
      await new Promise((resEnd,rejEnd)=>{
        outStream.end(err=>err?rejEnd(err):resEnd());
      });
      const actualSha=hasher.digest('hex');
      if(actualSha!==expectedSha){
        try{unlinkSync(tmpPath);}catch{}
        throw Error('更新包 SHA-256 完整性校验失败，已自动丢弃');
      }
      renameSync(tmpPath,targetPath);
      return {
        filePath:targetPath,
        filename,
        size_bytes:downloadedBytes,
        sha256:actualSha,
        verified:true
      };
    }catch(err){
      try{outStream.destroy();}catch{}
      try{unlinkSync(tmpPath);}catch{}
      throw err;
    }finally{
      try{reader.releaseLock();}catch{}
    }
  }

  isSafeDownloadedPath(filePath){
    if(typeof filePath!=='string'||!filePath.trim())return false;
    const resolved=resolve(filePath);
    return resolved.startsWith(this.downloadDir+sep)&&existsSync(resolved);
  }
}
