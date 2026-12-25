import {spawn} from 'node:child_process';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {delimiter,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname=dirname(fileURLToPath(import.meta.url));
const desktopDir=resolve(__dirname,'..');
const electronCli=join(desktopDir,'node_modules','electron','cli.js');
const electronBin=join(desktopDir,'node_modules','.bin',process.platform==='win32'?'electron.cmd':'electron');
const useNodeCli=existsSync(electronCli);
if(!useNodeCli&&!existsSync(electronBin)){
  console.error('Electron binary not found. Run: npm --prefix desktop install');
  process.exit(1);
}

function readSysctl(path){
  try{return readFileSync(path,'utf8').trim();}catch{return null;}
}

const args=[];
if(process.platform==='linux'){
  const sandboxHelper=join(desktopDir,'node_modules','electron','dist','chrome-sandbox');
  let hasSetuidRoot=false;
  try{
    const st=statSync(sandboxHelper);
    hasSetuidRoot=st.uid===0&&(st.mode&0o4755)===0o4755;
  }catch{}
  const usernsDisabled=readSysctl('/proc/sys/kernel/unprivileged_userns_clone')==='0';
  const apparmorRestrict=readSysctl('/proc/sys/kernel/apparmor_restrict_unprivileged_userns')==='1';
  const forceNoSandbox=process.env.BECOMING_ELECTRON_NO_SANDBOX==='1';
  if(!hasSetuidRoot&&(usernsDisabled||apparmorRestrict||forceNoSandbox)&&!process.argv.includes('--no-sandbox')){
    console.warn('[Becoming Desktop] Linux Chromium setuid/userns sandbox unavailable; falling back to --no-sandbox.');
    args.push('--no-sandbox');
  }
}
args.push('.',...process.argv.slice(2));

// Ensure child processes (and any #!/usr/bin/env node wrappers) always find the active Node binary even when launched from GUI .desktop entries without nvm/fnm in PATH.
const nodeDir=dirname(process.execPath);
const existingPath=process.env.PATH||'';
const pathEntries=existingPath.split(delimiter).filter(Boolean);
const childPath=pathEntries.includes(nodeDir)?existingPath:[nodeDir,...pathEntries].join(delimiter);

const spawnCmd=useNodeCli?process.execPath:electronBin;
const spawnArgs=useNodeCli?[electronCli,...args]:args;
const child=spawn(spawnCmd,spawnArgs,{
  cwd:desktopDir,
  stdio:'inherit',
  env:{...process.env,PATH:childPath,BECOMING_NODE_BIN:process.execPath}
});
for(const sig of ['SIGINT','SIGTERM']){
  process.on(sig,()=>{
    try{child.kill(sig);}catch{}
  });
}
child.on('exit',(code,signal)=>{
  if(signal)process.kill(process.pid,signal);
  process.exit(code??0);
});
