import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,existsSync,readdirSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../store.mjs';
import {AssetStore} from '../assets.mjs';
import {Agent} from '../agent.mjs';
import {CapabilityRegistry} from '../capabilities/registry.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xj8AAAAASUVORK5CYII=','base64');

test('AssetStore persists and validates local image assets',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-assets-')),store=new Store(':memory:');
  try{
    const assets=new AssetStore(store,dir),batchId='11111111-1111-4111-8111-111111111111',saved=assets.save(png,'image/png',{batchId});
    assert.match(saved.id,/^[0-9a-f-]{36}$/i);
    assert.equal(assets.read(saved.id),null,'Uncommitted assets must not be publicly readable');
    const blocks=[{type:'image',asset_id:saved.id,alt:'test'}];
    store.append('draw','done',[],'default',null,null,blocks,batchId);
    const loaded=assets.read(saved.id);
    assert.equal(loaded.asset.mime_type,'image/png');
    assert.deepEqual(loaded.buffer,png);
    assert.equal(assets.get('../escape'),null);
    assert.equal(assets.read('00000000-0000-0000-0000-000000000000'),null);
    assert.throws(()=>assets.save(Buffer.from('not an image'),'image/png',{batchId}));
    assert.throws(()=>assets.save(png,'image/svg+xml',{batchId}));
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('message visual blocks and image assets survive a SQLite process restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-restart-'));
  const dbPath=join(dir,'agent.sqlite3'),assetDir=join(dir,'assets');
  let store=new Store(dbPath);
  try{
    const assets=new AssetStore(store,assetDir),batchId='22222222-2222-4222-8222-222222222222',saved=assets.save(png,'image/png',{batchId});
    const blocks=[{type:'image',asset_id:saved.id,alt:'山顶远望城市',caption:'辅助理解场景'}];
    const turn=store.append('请画出这个场景','已经生成图片。',[],'default',null,null,blocks,batchId);
    store.close();
    store=new Store(dbPath);
    const reopenedAssets=new AssetStore(store,assetDir);
    const restored=store.turn(turn.id);
    assert.deepEqual(restored.content_blocks,blocks,'Structured visual blocks must survive reopening SQLite');
    const restoredAsset=reopenedAssets.read(saved.id);
    assert.ok(restoredAsset,'Asset metadata and file must remain available after restart');
    assert.equal(restoredAsset.asset.mime_type,'image/png');
    assert.deepEqual(restoredAsset.buffer,png,'Image bytes must survive restart unchanged');
  }finally{
    try{store.close();}catch{}
    rmSync(dir,{recursive:true,force:true});
  }
});


test('conversation deletion survives restart and durably removes owned image files',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-asset-delete-')),dbPath=join(dir,'agent.sqlite3'),assetDir=join(dir,'assets');
  let store=new Store(dbPath);
  try{
    const assets=new AssetStore(store,assetDir),batchId='33333333-3333-4333-8333-333333333333';
    const saved=assets.save(png,'image/png',{batchId});
    const blocks=[{type:'image',asset_id:saved.id,alt:'delete me'}];
    store.append('draw','done',[],'default',null,null,blocks,batchId);
    const file=join(assetDir,saved.id+'.png');assert.equal(existsSync(file),true);
    store.deleteConversation('default');
    assert.equal(assets.read(saved.id),null,'Deleted conversation assets must immediately become inaccessible');
    assert.equal(store.db.prepare('SELECT pending_delete FROM assets WHERE id=?').get(saved.id).pending_delete,1);
    store.close();
    store=new Store(dbPath);
    const restoredAssets=new AssetStore(store,assetDir);
    assert.equal(restoredAssets.read(saved.id),null);
    assert.equal(existsSync(file),false,'Pending file deletion must complete on startup recovery');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM assets').get().count,0);
  }finally{try{store.close();}catch{}rmSync(dir,{recursive:true,force:true});}
});

test('failed agent turns discard staged image assets',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-asset-abort-')),store=new Store(':memory:');
  try{
    const assets=new AssetStore(store,dir),registry=new CapabilityRegistry();
    registry.register({name:'image_generate',description:'Generate a test image',category:'visualization',alwaysAvailable:true,parameters:{type:'object',properties:{prompt:{type:'string'}},required:['prompt'],additionalProperties:false},handler:async(args,{assetBatchId})=>{
      const saved=assets.save(png,'image/png',{batchId:assetBatchId});
      return {asset_id:saved.id,blocks:[{type:'image',asset_id:saved.id,alt:'generated'}]};
    }});
    let calls=0;
    const model={completeStructured:async()=>{
      calls++;
      if(calls===1)return {text:'正在生成图片。',tool_calls:[{id:'call-1',type:'function',function:{name:'image_generate',arguments:'{"prompt":"a test image"}'}}]};
      throw Error('upstream failed after image generation');
    }};
    const agent=new Agent(store,model,{capabilities:registry,assetStore:assets});
    await assert.rejects(agent.reply('请生成一张图片'),/upstream failed after image generation/);
    assert.equal(store.history().length,0);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM assets').get().count,0);
    assert.deepEqual(readdirSync(dir),[]);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});


test('legacy image asset rows are backfilled to their owning turns',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-asset-migration-')),dbPath=join(dir,'agent.sqlite3'),assetDir=join(dir,'assets');
  const assetId='55555555-5555-4555-8555-555555555555',fileName=assetId+'.png',turnId='legacy-turn';
  try{
    const legacy=new DatabaseSync(dbPath);
    legacy.exec("CREATE TABLE conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL); INSERT INTO conversations VALUES('default','长期会话',CURRENT_TIMESTAMP);");
    legacy.exec("CREATE TABLE turns(id TEXT PRIMARY KEY,user TEXT NOT NULL,assistant TEXT NOT NULL,assistant_blocks TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,conversation_id TEXT NOT NULL DEFAULT 'default' REFERENCES conversations(id) ON DELETE CASCADE);");
    legacy.exec("CREATE TABLE assets(id TEXT PRIMARY KEY,file_name TEXT NOT NULL UNIQUE,mime_type TEXT NOT NULL,size_bytes INTEGER NOT NULL,created_at TEXT NOT NULL);");
    legacy.prepare('INSERT INTO turns(id,user,assistant,assistant_blocks,created_at,conversation_id) VALUES(?,?,?,?,?,?)').run(turnId,'draw','done',JSON.stringify([{type:'image',asset_id:assetId,alt:'legacy'}]),new Date().toISOString(),'default');
    legacy.prepare('INSERT INTO assets(id,file_name,mime_type,size_bytes,created_at) VALUES(?,?,?,?,?)').run(assetId,fileName,'image/png',png.length,new Date().toISOString());
    legacy.close();
    mkdirSync(assetDir,{recursive:true});writeFileSync(join(assetDir,fileName),png);
    const store=new Store(dbPath);
    try{
      const assets=new AssetStore(store,assetDir);
      assert.deepEqual(assets.read(assetId).buffer,png,'Legacy image metadata must be associated before orphan cleanup');
      assert.equal(store.db.prepare('SELECT turn_id FROM assets WHERE id=?').get(assetId).turn_id,turnId);
    }finally{store.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('corrupt persisted content blocks fail loudly instead of becoming an empty block list',()=>{
  const store=new Store(':memory:');
  try{
    const turn=store.append('hello','world');
    store.db.prepare('UPDATE turns SET assistant_blocks=? WHERE id=?').run('{invalid-json',turn.id);
    assert.throws(()=>store.turn(turn.id),SyntaxError);
  }finally{store.close();}
});
