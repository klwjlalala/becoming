#!/usr/bin/env node
/**
 * Build a clean, portable distributable archive of Becoming Desktop + agent-runtime + web
 * (ready to upload via deploy/publish-release.mjs).
 */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync,createReadStream,mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname=dirname(fileURLToPath(import.meta.url));
const desktopDir=resolve(__dirname,'..');
const repoRoot=resolve(desktopDir,'..');
const pkg=JSON.parse(readFileSync(join(desktopDir,'package.json'),'utf8'));
const version=pkg.version||'0.2.0';
const platform=process.platform;
const arch=process.arch;

const distDir=join(desktopDir,'dist');
const stageName=`becoming-desktop-${version}-${platform}-${arch}`;
const stageDir=join(distDir,stageName);
const archiveName=`${stageName}.tar.gz`;
const archivePath=join(distDir,archiveName);

rmSync(stageDir,{recursive:true,force:true});
mkdirSync(stageDir,{recursive:true});

const skipNames=new Set(['node_modules','dist','data','artifacts','test','validation','.git','__pycache__']);
const filterCopy=src=>{
  const base=src.split(/[/\\]/).pop()||'';
  if(skipNames.has(base))return false;
  if(/\.sqlite3?(-wal|-shm)?$|\.db$|\.env(\..+)?$/i.test(base))return false;
  return true;
};

cpSync(join(desktopDir,'main'),join(stageDir,'desktop','main'),{recursive:true,filter:filterCopy});
cpSync(join(desktopDir,'preload'),join(stageDir,'desktop','preload'),{recursive:true,filter:filterCopy});
cpSync(join(desktopDir,'scripts'),join(stageDir,'desktop','scripts'),{recursive:true,filter:filterCopy});
cpSync(join(desktopDir,'package.json'),join(stageDir,'desktop','package.json'));
cpSync(join(repoRoot,'agent-runtime'),join(stageDir,'agent-runtime'),{recursive:true,filter:filterCopy});
cpSync(join(repoRoot,'web'),join(stageDir,'web'),{recursive:true,filter:filterCopy});
cpSync(join(repoRoot,'browser-extension'),join(stageDir,'browser-extension'),{recursive:true,filter:filterCopy});

writeFileSync(join(stageDir,'README.txt'),`Becoming Desktop Companion v${version} (${platform}-${arch})
=======================================================
1. Install Electron dependency once (Node.js 22+ required):
   npm --prefix desktop install --omit=optional
2. Launch Becoming Desktop Companion:
   npm --prefix desktop start
3. Open "今日动态 -> 云端 Python 后端与版本更新" to connect your online Python backend URL & token.
`);

execFileSync('tar',['-czf',archivePath,'-C',distDir,stageName],{stdio:'inherit'});
rmSync(stageDir,{recursive:true,force:true});

const hash=createHash('sha256');
for await(const chunk of createReadStream(archivePath))hash.update(chunk);
const sha256=hash.digest('hex');
const size=statSync(archivePath).size;

console.log(JSON.stringify({
  version,
  platform,
  arch,
  archive:archivePath,
  filename:archiveName,
  size_bytes:size,
  sha256
},null,2));
