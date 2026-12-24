#!/usr/bin/env node
/**
 * Publish a built Becoming Desktop artifact to the online Python release server.
 *
 * Usage:
 *   node deploy/publish-release.mjs \
 *     --file desktop/dist/becoming-desktop-0.2.0-linux-x64.tar.gz \
 *     --version 0.2.0 \
 *     --platform linux \
 *     --arch x64 \
 *     --notes "支持云端 Python 后端连接与自动校验更新" \
 *     --server https://becoming.example.com \
 *     --token "$BECOMING_ADMIN_TOKEN"
 */
import {createHash} from 'node:crypto';
import {createReadStream,existsSync,readFileSync,statSync} from 'node:fs';
import {basename,resolve} from 'node:path';

function parseArgs(argv){
  const out={};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(!a.startsWith('--'))continue;
    const key=a.slice(2);
    const next=argv[i+1];
    if(!next||next.startsWith('--')){out[key]=true;}
    else{out[key]=next;i++;}
  }
  return out;
}

const args=parseArgs(process.argv.slice(2));
const filePath=args.file?resolve(args.file):'';
const serverUrl=(args.server||process.env.BECOMING_UPDATE_SERVER_URL||process.env.BECOMING_PUBLIC_BASE_URL||'').trim().replace(/\/+$/,'');
const token=(args.token||process.env.BECOMING_ADMIN_TOKEN||process.env.BECOMING_GATEWAY_TOKEN||'').trim();
const version=(args.version||'').trim();
const platform=(args.platform||process.platform).trim();
const arch=(args.arch||process.arch).trim();
const filename=(args.filename||(filePath?basename(filePath):'')).trim();
const notes=args['notes-file']
  ?readFileSync(resolve(args['notes-file']),'utf8').trim()
  :String(args.notes||'').trim();
const mandatory=args.mandatory===true||args.mandatory==='true'||args.mandatory==='1';

if(!filePath||!existsSync(filePath)||!serverUrl||!token||!version){
  console.error('Usage: node deploy/publish-release.mjs --file <artifact> --version <semver> --platform <linux|win32|darwin> [--arch x64|arm64] [--notes "..."] --server <https://...> --token <admin-token>');
  process.exit(1);
}

async function computeSha256(path){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest('hex');
}

const sizeBytes=statSync(filePath).size;
const sha256=await computeSha256(filePath);
console.log(`Uploading ${filename} (${(sizeBytes/1024/1024).toFixed(2)} MB, sha256=${sha256.slice(0,16)}…) -> ${serverUrl}`);

const headers={
  'Authorization':'Bearer '+token,
  'Content-Type':'application/octet-stream',
  'X-Release-Version':version,
  'X-Release-Platform':platform,
  'X-Release-Arch':arch,
  'X-Release-Filename':filename,
  'X-Release-SHA256':sha256,
  ...(notes?{'X-Release-Notes-B64':Buffer.from(notes,'utf8').toString('base64')}:{}),
  ...(mandatory?{'X-Release-Mandatory':'1'}:{})
};

const res=await fetch(`${serverUrl}/api/releases/publish`,{
  method:'POST',
  headers,
  body:createReadStream(filePath),
  duplex:'half',
  signal:AbortSignal.timeout(300_000)
});

const text=await res.text();
if(!res.ok){
  console.error(`Publish failed (HTTP ${res.status}): ${text}`);
  process.exit(1);
}
const result=JSON.parse(text);
console.log('Published successfully:',JSON.stringify({
  version:result.release?.version,
  download_url:result.asset?.download_url,
  sha256:result.asset?.sha256,
  size_bytes:result.asset?.size_bytes
},null,2));
