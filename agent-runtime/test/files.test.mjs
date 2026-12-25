import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deflateRawSync,deflateSync} from 'node:zlib';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Store} from '../store.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';
import {UploadedFileStore,extractUploadedFile,sanitizeFileName} from '../files.mjs';
import {registerFileCapabilities} from '../capabilities/files.mjs';

const __dirname=dirname(fileURLToPath(import.meta.url));
const runtimeDir=resolve(__dirname,'..');

function crc32(buf){
  let crc=0xffffffff;
  for(let i=0;i<buf.length;i++){
    crc^=buf[i];
    for(let j=0;j<8;j++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}

/**
 * Builds a valid ZIP archive buffer in memory (method 8 deflate) for testing DOCX/XLSX/PPTX parsers.
 */
function buildZip(entries){
  const localParts=[];
  const centralParts=[];
  let offset=0;
  for(const [name,content] of Object.entries(entries)){
    const nameBuf=Buffer.from(name,'utf8');
    const rawBuf=Buffer.isBuffer(content)?content:Buffer.from(String(content),'utf8');
    const compBuf=deflateRawSync(rawBuf);
    const crc=crc32(rawBuf);

    const local=Buffer.alloc(30+nameBuf.length);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(0,6);
    local.writeUInt16LE(8,8); // deflate
    local.writeUInt16LE(0,10);
    local.writeUInt16LE(0,12);
    local.writeUInt32LE(crc,14);
    local.writeUInt32LE(compBuf.length,18);
    local.writeUInt32LE(rawBuf.length,22);
    local.writeUInt16LE(nameBuf.length,26);
    local.writeUInt16LE(0,28);
    nameBuf.copy(local,30);
    localParts.push(local,compBuf);

    const central=Buffer.alloc(46+nameBuf.length);
    central.writeUInt32LE(0x02014b50,0);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt16LE(0,8);
    central.writeUInt16LE(8,10);
    central.writeUInt16LE(0,12);
    central.writeUInt16LE(0,14);
    central.writeUInt32LE(crc,16);
    central.writeUInt32LE(compBuf.length,20);
    central.writeUInt32LE(rawBuf.length,24);
    central.writeUInt16LE(nameBuf.length,28);
    central.writeUInt16LE(0,30);
    central.writeUInt16LE(0,32);
    central.writeUInt16LE(0,34);
    central.writeUInt16LE(0,36);
    central.writeUInt32LE(0,38);
    central.writeUInt32LE(offset,42);
    nameBuf.copy(central,46);
    centralParts.push(central);

    offset+=local.length+compBuf.length;
  }
  const cdBuf=Buffer.concat(centralParts);
  const eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);
  eocd.writeUInt16LE(0,4);
  eocd.writeUInt16LE(0,6);
  eocd.writeUInt16LE(centralParts.length,8);
  eocd.writeUInt16LE(centralParts.length,10);
  eocd.writeUInt32LE(cdBuf.length,12);
  eocd.writeUInt32LE(offset,16);
  eocd.writeUInt16LE(0,20);
  return Buffer.concat([...localParts,cdBuf,eocd]);
}

function buildMinimalPng(width=16,height=12){
  const buf=Buffer.alloc(33);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(buf,0);
  buf.writeUInt32BE(13,8);
  buf.write('IHDR',12,'ascii');
  buf.writeUInt32BE(width,16);
  buf.writeUInt32BE(height,20);
  return buf;
}

function buildSimplePdf(streamOps,{compress=true,encrypt=false}={}){
  const raw=Buffer.from(streamOps,'latin1');
  const payload=compress?deflateSync(raw):raw;
  const header=Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${payload.length}${compress?' /Filter /FlateDecode':''}${encrypt?' /Encrypt 9 0 R':''} >>\nstream\n`,'latin1');
  const footer=Buffer.from('\nendstream\nendobj\n%%EOF\n','latin1');
  return Buffer.concat([header,payload,footer]);
}

test('extractUploadedFile parses text, UTF-16, DOCX, XLSX, PPTX, PDF, images, and rejects unsafe/invalid files',()=>{
  // 1. Plain text & filename sanitization
  assert.equal(sanitizeFileName('../../secret/report\n.md'),'.._.._secret_report.md');
  const txt=extractUploadedFile(Buffer.from('# Weekly Plan\n- Ship file upload\n','utf8'),{fileName:'plan.md'});
  assert.equal(txt.kind,'text');
  assert.equal(txt.extraction_status,'extracted');
  assert.match(txt.extracted_text,/Ship file upload/);

  // 2. UTF-16 LE BOM text
  const utf16=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from('Hello 成为更好的自己','utf16le')]);
  const parsedUtf16=extractUploadedFile(utf16,{fileName:'notes.txt'});
  assert.equal(parsedUtf16.extracted_text,'Hello 成为更好的自己');

  // 3. DOCX
  const docxBuf=buildZip({
    'word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:r><w:t>第一季度复盘</w:t></w:r></w:p>
      <w:p><w:r><w:t>完成率 92% &amp; 核心指标达标</w:t></w:r></w:p>
    </w:body></w:document>`
  });
  const docx=extractUploadedFile(docxBuf,{fileName:'q1-review.docx'});
  assert.equal(docx.kind,'docx');
  assert.equal(docx.extraction_status,'extracted');
  assert.match(docx.extracted_text,/第一季度复盘/);
  assert.match(docx.extracted_text,/完成率 92% & 核心指标达标/);

  // 4. XLSX
  const xlsxBuf=buildZip({
    'xl/workbook.xml':`<workbook><sheets><sheet name="预算明细" sheetId="1"/></sheets></workbook>`,
    'xl/sharedStrings.xml':`<sst><si><t>项目</t></si><si><t>预算</t></si><si><t>服务器</t></si></sst>`,
    'xl/worksheets/sheet1.xml':`<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1280</v></c></row>
    </sheetData></worksheet>`
  });
  const xlsx=extractUploadedFile(xlsxBuf,{fileName:'budget.xlsx'});
  assert.equal(xlsx.kind,'xlsx');
  assert.match(xlsx.extracted_text,/预算明细/);
  assert.match(xlsx.extracted_text,/服务器 \| 1280/);

  // 5. PPTX
  const pptxBuf=buildZip({
    'ppt/slides/slide1.xml':`<p:sld><a:p><a:r><a:t>Becoming 产品愿景</a:t></a:r></a:p></p:sld>`,
    'ppt/slides/slide2.xml':`<p:sld><a:p><a:r><a:t>每天进步 1%</a:t></a:r></a:p></p:sld>`
  });
  const pptx=extractUploadedFile(pptxBuf,{fileName:'deck.pptx'});
  assert.equal(pptx.kind,'pptx');
  assert.match(pptx.extracted_text,/第 1 页[\s\S]*Becoming 产品愿景/);
  assert.match(pptx.extracted_text,/第 2 页[\s\S]*每天进步 1%/);

  // 6. PDF (FlateDecode, scanned/empty, encrypted)
  const pdfBuf=buildSimplePdf('BT /F1 12 Tf (Quarterly Revenue: 42000) Tj [(Net ) -10 (Margin: 28%)] TJ ET');
  const pdf=extractUploadedFile(pdfBuf,{fileName:'finance.pdf'});
  assert.equal(pdf.kind,'pdf');
  assert.equal(pdf.extraction_status,'extracted');
  assert.match(pdf.extracted_text,/Quarterly Revenue: 42000/);
  assert.match(pdf.extracted_text,/Net Margin: 28%/);

  const scannedPdf=buildSimplePdf('q 100 0 0 100 0 0 cm /Im0 Do Q');
  const parsedScanned=extractUploadedFile(scannedPdf,{fileName:'scan.pdf'});
  assert.equal(parsedScanned.extraction_status,'empty_or_scanned');
  assert.equal(parsedScanned.extracted_text,'');

  const encPdf=buildSimplePdf('BT (Secret) Tj ET',{encrypt:true});
  const parsedEnc=extractUploadedFile(encPdf,{fileName:'locked.pdf'});
  assert.equal(parsedEnc.extraction_status,'encrypted');

  // 7. Image valid + corrupted rejection
  const png=extractUploadedFile(buildMinimalPng(320,240),{fileName:'shot.png'});
  assert.equal(png.kind,'image');
  assert.equal(png.extraction_status,'image_ready');
  assert.deepEqual(png.meta,{width:320,height:240});
  assert.throws(()=>extractUploadedFile(Buffer.from('not-a-png'),{fileName:'fake.png'}),/图片文件格式无效/);

  // 8. Reject empty, binary NUL in txt, unsupported ext
  assert.throws(()=>extractUploadedFile(Buffer.alloc(0),{fileName:'empty.txt'}),/empty/i);
  assert.throws(()=>extractUploadedFile(Buffer.from([0x00,0x01,0x02,0x03]),{fileName:'bin.txt'}),/暂不支持读取该二进制文件/);
  assert.throws(()=>extractUploadedFile(Buffer.from('MZ90'),{fileName:'app.exe'}),/暂不支持/);
});

test('UploadedFileStore supports line/offset/query reading, conversation isolation, and disk cleanup',()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-files-store-'));
  try{
    const store=new Store(join(tmp,'db.sqlite3'));
    const fileStore=new UploadedFileStore(store,join(tmp,'uploads'));
    const convB=store.createConversation('Second chat');

    const lines=Array.from({length:60},(_,i)=>`Line ${i+1}: ${i===34?'KEY_TOKEN_OMEGA_991':'regular content row'}`);
    const saved=fileStore.save({
      buffer:Buffer.from(lines.join('\n'),'utf8'),
      fileName:'metrics.log',
      conversationId:'default'
    });
    assert.equal(saved.name,'metrics.log');
    assert.equal(saved.line_count,60);

    // Keyword search
    const searchRes=fileStore.readContent({conversationId:'default',fileId:saved.id,query:'OMEGA_991'});
    assert.equal(searchRes.ok,true);
    assert.equal(searchRes.match_count,1);
    assert.equal(searchRes.matches[0].line,35);
    assert.match(searchRes.matches[0].snippet,/KEY_TOKEN_OMEGA_991/);

    // Line range read
    const lineRes=fileStore.readContent({conversationId:'default',fileId:saved.id,startLine:34,endLine:36});
    assert.equal(lineRes.ok,true);
    assert.equal(lineRes.range.start_line,34);
    assert.equal(lineRes.range.end_line,36);
    assert.match(lineRes.content,/35: Line 35: KEY_TOKEN_OMEGA_991/);

    // Conversation isolation
    assert.equal(fileStore.get(saved.id,{conversationId:convB.id}),null);
    const crossRead=fileStore.readContent({conversationId:convB.id,fileId:saved.id});
    assert.equal(crossRead.ok,false);
    assert.equal(crossRead.error,'file_not_found');
    assert.throws(()=>fileStore.getMany([saved.id],convB.id),/not found/i);

    // Raw file exists and deletes cleanly from disk
    const raw=fileStore.readRaw(saved.id,{conversationId:'default'});
    assert.ok(raw&&raw.buffer.length>0);
    const row=fileStore._getRow(saved.id,'default');
    const diskPath=join(fileStore.directory,row.storage_name);
    assert.ok(existsSync(diskPath));
    assert.equal(fileStore.delete(saved.id,{conversationId:'default'}),true);
    assert.equal(existsSync(diskPath),false);
    store.db.close();
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('Agent file capabilities have zero tool overhead without files and execute full read_uploaded_file / list_uploaded_files loop with files',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-files-agent-'));
  try{
    const store=new Store(join(tmp,'db.sqlite3'));
    const fileStore=new UploadedFileStore(store,join(tmp,'uploads'));
    const capabilities=new CapabilityRegistry();
    registerFileCapabilities({registry:capabilities,fileStore});

    const recordedRequests=[];
    const mockModel={
      async streamStructured(messages,{tools=[]}){
        recordedRequests.push({messages,toolNames:tools.map(t=>t.function.name)});
        const last=messages.at(-1);
        // Round 1 with large file -> call read_uploaded_file with query
        if(last.role==='user'&&last.content.includes('read_uploaded_file')&&!messages.some(m=>m.role==='tool')){
          const idMatch=/file_id="([0-9a-f-]{36})"/i.exec(last.content);
          assert.ok(idMatch,'Large file prompt should provide file_id');
          return {
            text:'',
            tool_calls:[{
              id:'call_read_1',
              type:'function',
              function:{
                name:'read_uploaded_file',
                arguments:JSON.stringify({file_id:idMatch[1],query:'FINAL_BUDGET_8842'})
              }
            }],
            finish_reason:'tool_calls'
          };
        }
        // Round 2 after read_uploaded_file tool response
        if(last.role==='tool'&&last.tool_call_id==='call_read_1'){
          const envelope=JSON.parse(last.content);
          assert.equal(envelope.ok,true);
          const parsed=envelope.result;
          assert.equal(parsed.ok,true);
          assert.equal(parsed.match_count,1);
          assert.match(parsed.matches[0].snippet,/FINAL_BUDGET_8842/);
          return {text:'已读取文件，最终预算编号为 FINAL_BUDGET_8842。',tool_calls:[],finish_reason:'stop'};
        }
        // Follow-up turn without new attachments -> calls list_uploaded_files
        if(last.role==='user'&&last.content.includes('刚才上传了哪些文件')&&!messages.some(m=>m.role==='tool')){
          return {
            text:'',
            tool_calls:[{
              id:'call_list_1',
              type:'function',
              function:{name:'list_uploaded_files',arguments:'{}'}
            }],
            finish_reason:'tool_calls'
          };
        }
        if(last.role==='tool'&&last.tool_call_id==='call_list_1'){
          const envelope=JSON.parse(last.content);
          assert.equal(envelope.ok,true);
          const parsed=envelope.result;
          assert.equal(parsed.ok,true);
          assert.equal(parsed.count,2);
          return {text:`本会话共上传了 ${parsed.count} 个文件。`,tool_calls:[],finish_reason:'stop'};
        }
        return {text:'收到，已查看内容。',tool_calls:[],finish_reason:'stop'};
      }
    };

    const agent=new Agent(store,mockModel,{capabilities,fileStore});

    // 1. No files yet -> zero file tool schemas sent to model
    await agent.reply('今天天气怎么样？','default');
    assert.equal(recordedRequests[0].toolNames.includes('read_uploaded_file'),false);
    assert.equal(recordedRequests[0].toolNames.includes('list_uploaded_files'),false);

    // 2. Small file attached -> inline content included, attachments persisted on turn
    const smallFile=fileStore.save({
      buffer:Buffer.from('项目代号: APOLLO-7\n截止日期: 2027-01-15','utf8'),
      fileName:'brief.txt',
      conversationId:'default'
    });
    const turnSmall=await agent.reply('','default',{fileIds:[smallFile.id]});
    assert.equal(turnSmall.user_attachments.length,1);
    assert.equal(turnSmall.user_attachments[0].id,smallFile.id);
    const smallReq=recordedRequests[1];
    assert.ok(smallReq.toolNames.includes('read_uploaded_file'));
    assert.match(smallReq.messages.at(-1).content,/APOLLO-7/);

    // 3. Large file (>4000 chars) attached -> model calls read_uploaded_file(query=...)
    const bigLines=Array.from({length:220},(_,i)=>`Row ${i+1}: padding data segment for large report analysis ${'x'.repeat(24)}`);
    bigLines[180]='Row 181: Approved code FINAL_BUDGET_8842 for Q4';
    const bigFile=fileStore.save({
      buffer:Buffer.from(bigLines.join('\n'),'utf8'),
      fileName:'annual-report.txt',
      conversationId:'default'
    });
    const turnBig=await agent.reply('请帮我找一下预算编号','default',{fileIds:[bigFile.id]});
    assert.match(turnBig.assistant,/FINAL_BUDGET_8842/);
    assert.ok(turnBig.event.capabilities.some(e=>e.name==='read_uploaded_file'&&e.status==='completed'));

    // 4. Follow-up turn without re-attaching -> list_uploaded_files works
    const turnList=await agent.reply('我刚才上传了哪些文件？','default');
    assert.match(turnList.assistant,/2 个文件/);
    assert.ok(turnList.event.capabilities.some(e=>e.name==='list_uploaded_files'&&e.status==='completed'));

    // History persists user_attachments
    const hist=store.history(10,'default');
    const savedBig=hist.find(t=>t.id===turnBig.id);
    assert.equal(savedBig.user_attachments.length,1);
    assert.equal(savedBig.user_attachments[0].name,'annual-report.txt');

    // 5. Image attachment -> sends multimodal image_url data URL to model, and follow-up re-attaches it cleanly
    const imgFile=fileStore.save({
      buffer:buildMinimalPng(64,48),
      fileName:'diagram.png',
      conversationId:'default'
    });
    const prevCount=recordedRequests.length;
    await agent.reply('你看这张图的内容是什么','default',{fileIds:[imgFile.id]});
    const imgReq=recordedRequests[prevCount];
    const imgContent=imgReq.messages.at(-1).content;
    assert.ok(Array.isArray(imgContent),'Image turn must send multimodal content array');
    assert.equal(imgContent[0].type,'text');
    assert.equal(imgContent[1].type,'image_url');
    assert.match(imgContent[1].image_url.url,/^data:image\/png;base64,/);

    await agent.reply('那张图里右上角写的是什么？','default');
    const followImgReq=recordedRequests[prevCount+1];
    assert.ok(Array.isArray(followImgReq.messages.at(-1).content),'Follow-up asking about recent image should re-attach image_url');
    store.db.close();
  }finally{
    rmSync(tmp,{recursive:true,force:true});
  }
});

test('HTTP server /api/files upload, preview, download headers, chat stream with file_ids, CSRF, and delete work end-to-end',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'becoming-files-http-'));
  const stubGw=createServer((req,res)=>{
    if(req.url==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,model_configured:true}));}
    if(req.url==='/v1/llm/models'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({default_model:'demo',models:[{id:'demo',label:'Demo'}]}));}
    const chunks=[];
    req.on('data',c=>chunks.push(c));
    req.on('end',()=>{
      let body={};
      try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
      if(req.url==='/v1/llm/stream'){
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8'});
        const lastUser=[...(body.messages||[])].reverse().find(m=>m.role==='user')?.content||'';
        const reply=lastUser.includes('SECRET_DOCX_LINE_42')
          ?'已读取你上传的 Word 文档，里面写着 SECRET_DOCX_LINE_42。'
          :'未在消息中找到预期内容。';
        res.write(`data: ${JSON.stringify({choices:[{delta:{content:reply},finish_reason:'stop'}]})}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({text:'{"should_suggest":false}',tool_calls:[],finish_reason:'stop'}));
    });
  });

  await new Promise(r=>stubGw.listen(0,'127.0.0.1',r));
  const gwPort=stubGw.address().port;
  const serverPort=39100+Math.floor(Math.random()*500);
  const origin=`http://127.0.0.1:${serverPort}`;

  const child=spawn(process.execPath,[join(runtimeDir,'server.mjs')],{
    cwd:runtimeDir,
    env:{
      ...process.env,
      BECOMING_LOCAL_PORT:String(serverPort),
      BECOMING_GATEWAY:`http://127.0.0.1:${gwPort}`,
      BECOMING_LOCAL_DB:join(tmp,'agent.sqlite3'),
      BECOMING_LOCAL_GROWTH_DB:join(tmp,'growth.sqlite3'),
      BECOMING_ASSET_DIR:join(tmp,'assets'),
      BECOMING_DISABLE_AUTH:'1',
      BECOMING_DISABLE_SCHEDULER:'1',
      BECOMING_ENABLE_LONG_MEMORY:'0',
      BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0'
    },
    stdio:'pipe'
  });

  try{
    // Wait for server ready
    for(let i=0;i<50;i++){
      try{const r=await fetch(`${origin}/api/status`);if(r.ok)break;}catch{}
      await new Promise(r=>setTimeout(r,100));
    }

    // 1. CSRF check on POST /api/files
    const badOrigin=await fetch(`${origin}/api/files`,{
      method:'POST',
      headers:{'Origin':'http://evil.example','X-File-Name':'test.txt','Content-Type':'text/plain'},
      body:'hello'
    });
    assert.equal(badOrigin.status,403);

    // 2. Upload DOCX via raw binary + X-File-Name
    const docxBuf=buildZip({
      'word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>SECRET_DOCX_LINE_42</w:t></w:r></w:p></w:body></w:document>`
    });
    const upRes=await fetch(`${origin}/api/files`,{
      method:'POST',
      headers:{'Origin':origin,'X-File-Name':encodeURIComponent('汇报材料.docx'),'Content-Type':'application/octet-stream'},
      body:docxBuf
    });
    assert.equal(upRes.status,201);
    const upJson=await upRes.json();
    assert.equal(upJson.file.name,'汇报材料.docx');
    assert.equal(upJson.file.kind,'docx');
    assert.match(upJson.file.preview,/SECRET_DOCX_LINE_42/);
    const fileId=upJson.file.id;

    // 3. Preview & safe download headers
    const metaRes=await fetch(`${origin}/api/files/${fileId}`);
    assert.equal(metaRes.status,200);
    const metaJson=await metaRes.json();
    assert.match(metaJson.preview_text,/SECRET_DOCX_LINE_42/);

    const contentRes=await fetch(`${origin}/api/files/${fileId}/content`);
    assert.equal(contentRes.status,200);
    assert.equal(contentRes.headers.get('x-content-type-options'),'nosniff');
    assert.match(contentRes.headers.get('content-disposition')||'',/^attachment;/);

    // 4. Chat stream with file_ids
    const chatRes=await fetch(`${origin}/api/chat/stream`,{
      method:'POST',
      headers:{'Origin':origin,'Content-Type':'application/json'},
      body:JSON.stringify({text:'帮我看看这份文档',request_id:randomUUID(),file_ids:[fileId]})
    });
    assert.equal(chatRes.status,200);
    const sseText=await chatRes.text();
    assert.match(sseText,/SECRET_DOCX_LINE_42/);

    // 5. History retains user_attachments
    const histRes=await fetch(`${origin}/api/history`);
    const histJson=await histRes.json();
    assert.equal(histJson.turns.length,1);
    assert.equal(histJson.turns[0].user_attachments.length,1);
    assert.equal(histJson.turns[0].user_attachments[0].id,fileId);

    // 6. Delete file
    const delRes=await fetch(`${origin}/api/files/${fileId}`,{method:'DELETE',headers:{'Origin':origin}});
    assert.equal(delRes.status,200);
    const afterDel=await fetch(`${origin}/api/files/${fileId}`);
    assert.equal(afterDel.status,404);
  }finally{
    child.kill('SIGTERM');
    await new Promise(r=>stubGw.close(r));
    rmSync(tmp,{recursive:true,force:true});
  }
});
