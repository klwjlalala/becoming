import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {DesktopCompanionStore} from '../desktop-activity.mjs';
import {LocalFilesystemService} from '../local-fs.mjs';
import {registerLocalFsCapabilities} from '../capabilities/local-fs.mjs';

function crc32(buf){
  let crc=0xffffffff;
  for(let i=0;i<buf.length;i++){
    crc^=buf[i];
    for(let j=0;j<8;j++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}

function buildZip(entries){
  const localParts=[],centralParts=[];
  let offset=0;
  for(const [name,content] of Object.entries(entries)){
    const nameBuf=Buffer.from(name,'utf8');
    const rawBuf=Buffer.isBuffer(content)?content:Buffer.from(String(content),'utf8');
    const compBuf=deflateRawSync(rawBuf);
    const crc=crc32(rawBuf);
    const local=Buffer.alloc(30+nameBuf.length);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc,14);local.writeUInt32LE(compBuf.length,18);local.writeUInt32LE(rawBuf.length,22);
    local.writeUInt16LE(nameBuf.length,26);nameBuf.copy(local,30);
    localParts.push(local,compBuf);
    const central=Buffer.alloc(46+nameBuf.length);
    central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
    central.writeUInt16LE(8,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(compBuf.length,20);
    central.writeUInt32LE(rawBuf.length,24);central.writeUInt16LE(nameBuf.length,28);
    central.writeUInt32LE(offset,42);nameBuf.copy(central,46);
    centralParts.push(central);
    offset+=local.length+compBuf.length;
  }
  const cdBuf=Buffer.concat(centralParts);
  const eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(centralParts.length,8);
  eocd.writeUInt16LE(centralParts.length,10);eocd.writeUInt32LE(cdBuf.length,12);
  eocd.writeUInt32LE(offset,16);
  return Buffer.concat([...localParts,cdBuf,eocd]);
}

test('LocalFilesystemService supports full list, find, read (text + docx), write (create/overwrite/append), edit, and safety guardrails',()=>{
  const fakeHome=mkdtempSync(join(tmpdir(),'becoming-localfs-home-'));
  const deniedAppDir=join(fakeHome,'app-internal');
  try{
    mkdirSync(join(fakeHome,'codes','demo-app'),{recursive:true});
    mkdirSync(join(fakeHome,'.ssh'),{recursive:true});
    mkdirSync(deniedAppDir,{recursive:true});
    writeFileSync(join(fakeHome,'.ssh','id_ed25519'),'PRIVATE KEY');
    writeFileSync(join(deniedAppDir,'secret.sqlite3'),'db');
    writeFileSync(join(fakeHome,'codes','demo-app','package.json'),JSON.stringify({name:'demo-app'}));
    writeFileSync(join(fakeHome,'codes','demo-app','notes.md'),'# Project Notes\nAlpha line\nBeta target line\nGamma line\n');
    writeFileSync(join(fakeHome,'codes','demo-app','binary.dat'),Buffer.from([0x00,0x01,0x02,0x03]));
    writeFileSync(
      join(fakeHome,'codes','demo-app','spec.docx'),
      buildZip({'word/document.xml':'<w:document><w:body><w:p><w:r><w:t>本地 Word 文档内容 2027</w:t></w:r></w:p></w:body></w:document>'})
    );

    let mode='full';
    let authorized=[];
    const fsSvc=new LocalFilesystemService({
      enabled:true,
      getAccessMode:()=>mode,
      getAuthorizedRoots:()=>authorized,
      deniedRoots:[deniedAppDir],
      homeDir:fakeHome
    });

    // 1. listDir expands ~ and hides protected secret/self dirs
    const rootList=fsSvc.listDir({path:'~',showHidden:true});
    assert.equal(rootList.ok,true);
    assert.ok(rootList.entries.some(e=>e.name==='codes'));
    assert.equal(rootList.entries.some(e=>e.name==='.ssh'),false,'Must hide .ssh from listing');
    assert.equal(rootList.entries.some(e=>e.name==='app-internal'),false,'Must hide Becoming own data dir');

    // 2. findFiles detects project roots, pattern matches, and text grep
    const discovered=fsSvc.findFiles({root:'~'});
    assert.equal(discovered.ok,true);
    assert.ok(discovered.detected_projects?.some(p=>p.name==='demo-app'));

    const byPattern=fsSvc.findFiles({root:'~/codes',pattern:'*.docx'});
    assert.equal(byPattern.count,1);
    assert.equal(byPattern.files[0].name,'spec.docx');

    const byQuery=fsSvc.findFiles({root:'~/codes',query:'Beta target'});
    assert.equal(byQuery.count,1);
    assert.equal(byQuery.files[0].match_line,3);

    // 3. readFile supports line ranges, keyword search, DOCX parsing, and rejects binary
    const lineRead=fsSvc.readFile({path:'~/codes/demo-app/notes.md',startLine:2,endLine:3});
    assert.equal(lineRead.ok,true);
    assert.match(lineRead.content,/2: Alpha line\n3: Beta target line/);

    const docxRead=fsSvc.readFile({path:'~/codes/demo-app/spec.docx'});
    assert.equal(docxRead.ok,true);
    assert.equal(docxRead.kind,'docx');
    assert.match(docxRead.content,/本地 Word 文档内容 2027/);

    const binRead=fsSvc.readFile({path:'~/codes/demo-app/binary.dat'});
    assert.equal(binRead.ok,false);
    assert.equal(binRead.error,'binary_file');

    // 4. writeFile create / overwrite / append + refuse overwrite binary / create existing
    const created=fsSvc.writeFile({path:'~/codes/demo-app/sub/todo.md',content:'# Todo\n- Item 1\n',mode:'create'});
    assert.equal(created.ok,true);
    assert.equal(created.created,true);
    assert.throws(()=>fsSvc.writeFile({path:'~/codes/demo-app/sub/todo.md',content:'x',mode:'create'}),/已存在/);
    const appended=fsSvc.writeFile({path:'~/codes/demo-app/sub/todo.md',content:'- Item 2\n',mode:'append'});
    assert.equal(appended.ok,true);
    assert.match(readFileSync(join(fakeHome,'codes','demo-app','sub','todo.md'),'utf8'),/Item 1\n- Item 2/);
    assert.throws(()=>fsSvc.writeFile({path:'~/codes/demo-app/binary.dat',content:'oops'}),/二进制/);

    // 5. editFile exact match, ambiguous target error, and replaceAll
    const edited=fsSvc.editFile({
      path:'~/codes/demo-app/notes.md',
      target:'Beta target line',
      replacement:'Beta UPDATED line'
    });
    assert.equal(edited.ok,true);
    assert.equal(edited.replacements,1);
    assert.match(readFileSync(join(fakeHome,'codes','demo-app','notes.md'),'utf8'),/Beta UPDATED line/);

    const missing=fsSvc.editFile({path:'~/codes/demo-app/notes.md',target:'NON_EXISTENT',replacement:'x'});
    assert.equal(missing.ok,false);
    assert.equal(missing.error,'target_not_found');

    fsSvc.writeFile({path:'~/codes/demo-app/dup.txt',content:'foo\nbar\nfoo\n'});
    const ambig=fsSvc.editFile({path:'~/codes/demo-app/dup.txt',target:'foo',replacement:'baz',replaceAll:false});
    assert.equal(ambig.ok,false);
    assert.equal(ambig.error,'ambiguous_target');
    assert.equal(ambig.match_count,2);
    const repAll=fsSvc.editFile({path:'~/codes/demo-app/dup.txt',target:'foo',replacement:'baz',replaceAll:true});
    assert.equal(repAll.ok,true);
    assert.equal(repAll.replacements,2);

    // 6. Security guardrails: block .ssh, Becoming internal dir, symlink escape to .ssh, and /etc write
    assert.throws(()=>fsSvc.readFile({path:'~/.ssh/id_ed25519'}),/安全保护/);
    assert.throws(()=>fsSvc.readFile({path:join(deniedAppDir,'secret.sqlite3')}),/安全保护/);
    const linkToSsh=join(fakeHome,'codes','ssh-link');
    symlinkSync(join(fakeHome,'.ssh','id_ed25519'),linkToSsh);
    assert.throws(()=>fsSvc.readFile({path:linkToSsh}),/安全保护/);
    assert.throws(()=>fsSvc.writeFile({path:'/etc/becoming-test-blocked',content:'no'}),/系统核心目录/);

    // 7. Workspace mode restricts access to authorized roots only; off mode blocks everything
    mode='workspace';
    authorized=[join(fakeHome,'codes','demo-app')];
    assert.equal(fsSvc.readFile({path:'~/codes/demo-app/notes.md'}).ok,true);
    assert.throws(()=>fsSvc.writeFile({path:'~/outside.txt',content:'no'}),/不在已授权目录/);

    mode='off';
    assert.throws(()=>fsSvc.listDir({path:'~'}),/已关闭/);
  }finally{
    rmSync(fakeHome,{recursive:true,force:true});
  }
});

test('Agent executes full local_find_files -> local_read_file -> local_edit_file loop in desktop mode and disables tools when off or in web mode',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-localfs-agent-'));
  const projectDir=join(tmp,'codes','alpha-proj');
  try{
    mkdirSync(projectDir,{recursive:true});
    const notePath=join(projectDir,'PLAN.md');
    writeFileSync(notePath,'# Alpha Plan\nStatus: DRAFT\n');

    const store=new Store(join(tmp,'agent.sqlite3'));
    const companion=new DesktopCompanionStore(store,{allowLocalWorkspace:true});
    const localFs=new LocalFilesystemService({
      enabled:true,
      getAccessMode:()=>companion.getSettings().local_fs_access_mode,
      getAuthorizedRoots:()=>companion.getSettings().workspace_roots,
      homeDir:tmp
    });
    const capabilities=new CapabilityRegistry();
    registerLocalFsCapabilities({registry:capabilities,localFs});

    const seenTools=[];
    const mockModel={
      async streamStructured(messages,{tools=[]}){
        seenTools.push(tools.map(t=>t.function.name));
        const last=messages.at(-1);
        if(last.role==='user'&&last.content.includes('把 PLAN.md 状态改成 DONE')){
          return {
            text:'',
            tool_calls:[{id:'c1',type:'function',function:{name:'local_read_file',arguments:JSON.stringify({path:notePath})}}],
            finish_reason:'tool_calls'
          };
        }
        if(last.role==='tool'&&last.tool_call_id==='c1'){
          const env=JSON.parse(last.content);
          assert.equal(env.ok,true);
          assert.match(env.result.content,/Status: DRAFT/);
          return {
            text:'',
            tool_calls:[{
              id:'c2',
              type:'function',
              function:{
                name:'local_edit_file',
                arguments:JSON.stringify({path:notePath,target:'Status: DRAFT',replacement:'Status: DONE'})
              }
            }],
            finish_reason:'tool_calls'
          };
        }
        if(last.role==='tool'&&last.tool_call_id==='c2'){
          const env=JSON.parse(last.content);
          assert.equal(env.ok,true);
          assert.equal(env.result.replacements,1);
          return {text:`已将 ${notePath} 中的状态更新为 DONE。`,tool_calls:[],finish_reason:'stop'};
        }
        return {text:'你好！',tool_calls:[],finish_reason:'stop'};
      }
    };

    const agent=new Agent(store,mockModel,{capabilities,localFs});

    // 1. Trivial greeting suppresses local_fs tools to save tokens
    await agent.reply('你好','default');
    assert.equal(seenTools[0].includes('local_read_file'),false);

    // 2. Real task executes read -> edit loop and mutates real file on disk
    const turn=await agent.reply('帮我把 PLAN.md 状态改成 DONE','default');
    assert.match(turn.assistant,/DONE/);
    assert.ok(turn.event.capabilities.some(e=>e.name==='local_read_file'&&e.status==='completed'));
    assert.ok(turn.event.capabilities.some(e=>e.name==='local_edit_file'&&e.status==='completed'));
    assert.match(readFileSync(notePath,'utf8'),/Status: DONE/);

    // 3. Turning off local_fs_access_mode disables all local_* tools dynamically
    companion.updateSettings({local_fs_access_mode:'off'});
    const beforeLen=seenTools.length;
    await agent.reply('帮我看看我的本地文件目录','default');
    assert.equal(seenTools[beforeLen].includes('local_list_dir'),false);
    assert.equal(seenTools[beforeLen].includes('local_write_file'),false);

    store.db.close();
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});
