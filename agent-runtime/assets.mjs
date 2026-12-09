import {mkdirSync,writeFileSync,readFileSync,unlinkSync,existsSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

const TYPES={
  'image/png':{extension:'png',valid:b=>b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))},
  'image/jpeg':{extension:'jpg',valid:b=>b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255},
  'image/webp':{extension:'webp',valid:b=>b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'}
};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AssetStore{
  constructor(store,directory){
    this.store=store;this.directory=resolve(directory);this.untrackedFiles=new Set();mkdirSync(this.directory,{recursive:true,mode:0o700});
    const columns=new Set(this.store.db.prepare('PRAGMA table_info(assets)').all().map(column=>column.name));
    for(const name of ['id','file_name','mime_type','size_bytes','created_at','turn_id','batch_id','pending_delete'])if(!columns.has(name))throw Error('Asset database schema is not initialized: '+name);
    this.store.db.prepare('UPDATE assets SET pending_delete=1,batch_id=NULL WHERE turn_id IS NULL AND pending_delete=0').run();
    this.cleanupPendingDeletes();
    this.cleanupUntrackedFiles();
  }
  save(buffer,mimeType,{batchId}={}){
    if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>15000000)throw Error('Invalid asset bytes');
    if(typeof batchId!=='string'||!UUID.test(batchId))throw Error('A valid asset batch ID is required');
    const type=TYPES[mimeType];if(!type||!type.valid(buffer))throw Error('Unsupported or invalid image format');
    const id=randomUUID(),fileName=id+'.'+type.extension,path=join(this.directory,fileName),createdAt=new Date().toISOString();
    writeFileSync(path,buffer,{flag:'wx',mode:0o600});this.untrackedFiles.add(fileName);
    try{
      this.store.db.prepare('INSERT INTO assets(id,file_name,mime_type,size_bytes,created_at,batch_id) VALUES(?,?,?,?,?,?)').run(id,fileName,mimeType,buffer.length,createdAt,batchId);
      this.untrackedFiles.delete(fileName);
      return {id,mime_type:mimeType,size_bytes:buffer.length,created_at:createdAt};
    }catch(error){
      try{unlinkSync(path);this.untrackedFiles.delete(fileName);}catch(cleanupError){if(cleanupError.code==='ENOENT')this.untrackedFiles.delete(fileName);else throw new AggregateError([error,cleanupError],'Asset metadata creation and file cleanup both failed');}
      throw error;
    }
  }
  get(id){
    if(typeof id!=='string'||!UUID.test(id))return null;
    const row=this.store.db.prepare('SELECT id,file_name,mime_type,size_bytes,created_at FROM assets WHERE id=? AND turn_id IS NOT NULL AND pending_delete=0').get(id);
    if(!row||row.file_name!==row.id+'.'+TYPES[row.mime_type]?.extension)return null;
    const path=join(this.directory,row.file_name);
    if(!existsSync(path))return null;
    return {...row,path};
  }
  read(id){
    const asset=this.get(id);if(!asset)return null;
    const buffer=readFileSync(asset.path);
    if(buffer.length!==asset.size_bytes||!TYPES[asset.mime_type]?.valid(buffer))return null;
    return {asset,buffer};
  }
  discardBatch(batchId){
    if(typeof batchId!=='string'||!UUID.test(batchId))throw Error('Invalid asset batch ID');
    this.store.db.prepare('UPDATE assets SET pending_delete=1,batch_id=NULL WHERE batch_id=? AND turn_id IS NULL AND pending_delete=0').run(batchId);
    const removed=this.cleanupPendingDeletes();
    this.cleanupKnownUntrackedFiles();
    return removed;
  }
  cleanupKnownUntrackedFiles(){
    for(const fileName of this.untrackedFiles){
      if(this.store.db.prepare('SELECT 1 FROM assets WHERE file_name=?').get(fileName)){this.untrackedFiles.delete(fileName);continue;}
      try{unlinkSync(join(this.directory,fileName));}catch(error){if(error.code!=='ENOENT')throw error;}
      this.untrackedFiles.delete(fileName);
    }
  }
  cleanupPendingDeletes(){
    const rows=this.store.db.prepare('SELECT id,file_name,mime_type FROM assets WHERE pending_delete=1 ORDER BY id').all();
    for(const row of rows){
      const extension=TYPES[row.mime_type]?.extension;
      if(!extension||row.file_name!==row.id+'.'+extension)throw Error('Invalid asset file metadata: '+row.id);
      try{unlinkSync(join(this.directory,row.file_name));}catch(error){if(error.code!=='ENOENT')throw error;}
      this.store.db.prepare('DELETE FROM assets WHERE id=? AND pending_delete=1').run(row.id);
    }
    return rows.length;
  }
  cleanupUntrackedFiles(){
    const tracked=new Set(this.store.db.prepare('SELECT file_name FROM assets').all().map(row=>row.file_name));
    const pattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp)$/i;
    for(const fileName of readdirSync(this.directory))if(pattern.test(fileName)&&!tracked.has(fileName)){
      try{unlinkSync(join(this.directory,fileName));}catch(error){if(error.code!=='ENOENT')throw error;}
    }
  }
}
