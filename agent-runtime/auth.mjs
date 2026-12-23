import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID,scrypt,scryptSync,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

const scryptAsync=promisify(scrypt);
const EMAIL_RE=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const CN_MOBILE_RE=/^1[3-9]\d{9}$/;
const E164_RE=/^\+[1-9]\d{6,14}$/;
const SESSION_TTL_MS=30*24*60*60*1000;
const SESSION_TOUCH_INTERVAL_MS=5*60*1000;
const SCRYPT_PARAMS={N:16384,r:8,p:1};
const DUMMY_SALT=randomBytes(16).toString('hex');
const DUMMY_HASH=scryptSync('dummy-password-for-timing',DUMMY_SALT,64,SCRYPT_PARAMS);

export function normalizeEmail(raw){
  if(typeof raw!=='string')return null;
  const email=raw.trim().toLowerCase();
  if(!email||email.length>120||!EMAIL_RE.test(email))return null;
  return email;
}

export function normalizePhone(raw){
  if(typeof raw!=='string')return null;
  const compact=raw.trim().replace(/[\s()-]+/g,'');
  if(!compact)return null;
  if(compact.startsWith('+86')){
    const local=compact.slice(3);
    return CN_MOBILE_RE.test(local)?local:null;
  }
  if(compact.startsWith('86')&&compact.length===13&&CN_MOBILE_RE.test(compact.slice(2))){
    return compact.slice(2);
  }
  if(CN_MOBILE_RE.test(compact))return compact;
  if(E164_RE.test(compact))return compact;
  return null;
}

export function parseIdentifier(raw){
  if(typeof raw!=='string')return null;
  const trimmed=raw.trim();
  if(!trimmed)return null;
  if(trimmed.includes('@')){
    const email=normalizeEmail(trimmed);
    return email?{kind:'email',value:email}:null;
  }
  const phone=normalizePhone(trimmed);
  return phone?{kind:'phone',value:phone}:null;
}

export async function hashPasswordAsync(password){
  if(typeof password!=='string'||password.length<8||password.length>128)throw Error('密码长度需为 8 至 128 位');
  const salt=randomBytes(16).toString('hex');
  const derived=(await scryptAsync(password,salt,64,SCRYPT_PARAMS)).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export async function verifyPasswordAsync(password,stored){
  if(typeof password!=='string'||typeof stored!=='string'){
    await scryptAsync('invalid',DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const parts=stored.split('$');
  if(parts.length!==3||parts[0]!=='scrypt'){
    await scryptAsync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const [,salt,hex]=parts;
  const expected=Buffer.from(hex,'hex');
  if(expected.length!==64){
    await scryptAsync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const actual=await scryptAsync(password,salt,64,SCRYPT_PARAMS);
  return timingSafeEqual(actual,expected);
}

export function hashPassword(password){
  if(typeof password!=='string'||password.length<8||password.length>128)throw Error('密码长度需为 8 至 128 位');
  const salt=randomBytes(16).toString('hex');
  const derived=scryptSync(password,salt,64,SCRYPT_PARAMS).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password,stored){
  if(typeof password!=='string'||typeof stored!=='string'){
    scryptSync('invalid',DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const parts=stored.split('$');
  if(parts.length!==3||parts[0]!=='scrypt'){
    scryptSync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const [,salt,hex]=parts;
  const expected=Buffer.from(hex,'hex');
  if(expected.length!==64){
    scryptSync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
    return false;
  }
  const actual=scryptSync(password,salt,64,SCRYPT_PARAMS);
  return timingSafeEqual(actual,expected);
}

function hashToken(token){
  return createHash('sha256').update(token).digest('hex');
}

function constantTimeInSet(candidate,allowedList){
  if(typeof candidate!=='string'||!candidate)return false;
  const candBuf=Buffer.from(candidate,'utf8');
  let matched=false;
  for(const item of allowedList){
    const itemBuf=Buffer.from(item,'utf8');
    if(candBuf.length===itemBuf.length&&timingSafeEqual(candBuf,itemBuf))matched=true;
  }
  return matched;
}

function defaultDisplayName(email,phone){
  if(email)return email.split('@')[0].slice(0,24);
  if(phone)return phone.length>=7?phone.slice(0,3)+'****'+phone.slice(-4):phone;
  return '用户';
}

function publicUser(row){
  if(!row)return null;
  return {
    id:row.id,
    email:row.email??null,
    phone:row.phone??null,
    display_name:row.display_name||defaultDisplayName(row.email,row.phone),
    created_at:row.created_at,
    last_login_at:row.last_login_at??null
  };
}

export function parseCookie(header,name){
  if(typeof header!=='string'||!header)return null;
  for(const part of header.split(';')){
    const idx=part.indexOf('=');
    if(idx===-1)continue;
    const key=part.slice(0,idx).trim();
    if(key===name){
      try{return decodeURIComponent(part.slice(idx+1).trim());}
      catch{return null;}
    }
  }
  return null;
}

export class RateLimiter{
  constructor({maxAttempts=20,windowMs=15*60*1000,maxKeys=5000}={}){
    this.maxAttempts=maxAttempts;
    this.windowMs=windowMs;
    this.maxKeys=maxKeys;
    this.buckets=new Map();
  }
  check(key,now=Date.now()){
    const cutoff=now-this.windowMs;
    const prev=this.buckets.get(key);
    const existing=prev?prev.filter(ts=>ts>cutoff):[];
    // Refresh insertion order for FIFO/LRU eviction.
    if(prev)this.buckets.delete(key);
    if(existing.length>=this.maxAttempts){
      this.buckets.set(key,existing);
      return false;
    }
    existing.push(now);
    this.buckets.set(key,existing);
    while(this.buckets.size>this.maxKeys){
      const oldestKey=this.buckets.keys().next().value;
      if(oldestKey===undefined||oldestKey===key)break;
      this.buckets.delete(oldestKey);
    }
    return true;
  }
}

export class AuthStore{
  constructor(dbPath,{inviteCodes=[]}={}){
    this.db=new DatabaseSync(dbPath);
    this.inviteCodes=[...new Set(inviteCodes.map(c=>String(c||'').trim()).filter(Boolean))];
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS users(
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE,
        phone TEXT UNIQUE,
        display_name TEXT NOT NULL DEFAULT '' CHECK(length(display_name)<=40),
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT,
        CHECK(email IS NOT NULL OR phone IS NOT NULL)
      );
      CREATE TABLE IF NOT EXISTS sessions(
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
    `);
  }

  get inviteRequired(){
    return this.inviteCodes.length>0;
  }

  listUsers(){
    return this.db.prepare('SELECT id,email,phone,display_name,created_at,last_login_at FROM users ORDER BY created_at ASC').all().map(publicUser);
  }

  getUser(id){
    if(typeof id!=='string'||!id)return null;
    return publicUser(this.db.prepare('SELECT id,email,phone,display_name,created_at,last_login_at FROM users WHERE id=?').get(id));
  }

  _validateRegisterInput(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('无效的注册请求');
    const allowed=new Set(['identifier','email','phone','password','display_name','invite_code']);
    if(Object.keys(input).some(k=>!allowed.has(k)))throw Error('包含不支持的字段');

    if(this.inviteRequired){
      const code=typeof input.invite_code==='string'?input.invite_code.trim():'';
      if(!code)throw Error('请填写邀请码');
      if(!constantTimeInSet(code,this.inviteCodes))throw Error('邀请码无效');
    }

    let email=null,phone=null;
    if(input.identifier!==undefined&&input.identifier!==null&&String(input.identifier).trim()!==''){
      const parsed=parseIdentifier(String(input.identifier));
      if(!parsed)throw Error('请输入有效的手机号或邮箱');
      if(parsed.kind==='email')email=parsed.value;
      else phone=parsed.value;
    }else{
      if(input.email!==undefined&&input.email!==null&&String(input.email).trim()!==''){
        email=normalizeEmail(String(input.email));
        if(!email)throw Error('请输入有效的邮箱地址');
      }
      if(input.phone!==undefined&&input.phone!==null&&String(input.phone).trim()!==''){
        phone=normalizePhone(String(input.phone));
        if(!phone)throw Error('请输入有效的手机号');
      }
    }
    if(!email&&!phone)throw Error('请输入手机号或邮箱');
    const rawName=typeof input.display_name==='string'?input.display_name.trim():'';
    if(rawName.length>40)throw Error('昵称不能超过 40 个字符');
    const displayName=rawName||defaultDisplayName(email,phone);
    return {email,phone,displayName};
  }

  _commitRegister({email,phone,displayName,passwordHash,now}){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(email&&this.db.prepare('SELECT 1 FROM users WHERE email=?').get(email))throw Error('该邮箱已注册');
      if(phone&&this.db.prepare('SELECT 1 FROM users WHERE phone=?').get(phone))throw Error('该手机号已注册');
      const id=randomUUID();
      const ts=new Date(now).toISOString();
      this.db.prepare(`INSERT INTO users(id,email,phone,display_name,password_hash,created_at,updated_at,last_login_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(id,email,phone,displayName,passwordHash,ts,ts,ts);
      const session=this.createSession(id,{now});
      const user=this.getUser(id);
      this.db.exec('COMMIT');
      return {user,token:session.token,expires_at:session.expires_at};
    }catch(error){
      try{this.db.exec('ROLLBACK');}catch{}
      if(/UNIQUE constraint failed/i.test(String(error?.message||''))){
        throw Error(email?'该邮箱已注册':'该手机号已注册');
      }
      throw error;
    }
  }

  register(input,{now=Date.now()}={}){
    const {email,phone,displayName}=this._validateRegisterInput(input);
    const passwordHash=hashPassword(input.password);
    return this._commitRegister({email,phone,displayName,passwordHash,now});
  }

  async registerAsync(input,{now=Date.now()}={}){
    const {email,phone,displayName}=this._validateRegisterInput(input);
    const passwordHash=await hashPasswordAsync(input.password);
    return this._commitRegister({email,phone,displayName,passwordHash,now});
  }

  login(input,{now=Date.now()}={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('无效的登录请求');
    const rawIdentifier=input.identifier??input.email??input.phone??'';
    const parsed=parseIdentifier(String(rawIdentifier));
    const password=typeof input.password==='string'?input.password:'';
    if(!parsed||!password){
      // Constant-work dummy scrypt to reduce timing leaks
      scryptSync('invalid',DUMMY_SALT,64,SCRYPT_PARAMS);
      throw Error('账号或密码错误');
    }
    const row=parsed.kind==='email'
      ?this.db.prepare('SELECT * FROM users WHERE email=?').get(parsed.value)
      :this.db.prepare('SELECT * FROM users WHERE phone=?').get(parsed.value);
    if(!row||!verifyPassword(password,row.password_hash)){
      if(!row)scryptSync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
      throw Error('账号或密码错误');
    }
    const ts=new Date(now).toISOString();
    this.db.prepare('UPDATE users SET last_login_at=?,updated_at=? WHERE id=?').run(ts,ts,row.id);
    const session=this.createSession(row.id,{now});
    return {user:this.getUser(row.id),token:session.token,expires_at:session.expires_at};
  }

  async loginAsync(input,{now=Date.now()}={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('无效的登录请求');
    const rawIdentifier=input.identifier??input.email??input.phone??'';
    const parsed=parseIdentifier(String(rawIdentifier));
    const password=typeof input.password==='string'?input.password:'';
    if(!parsed||!password){
      await scryptAsync('invalid',DUMMY_SALT,64,SCRYPT_PARAMS);
      throw Error('账号或密码错误');
    }
    const row=parsed.kind==='email'
      ?this.db.prepare('SELECT * FROM users WHERE email=?').get(parsed.value)
      :this.db.prepare('SELECT * FROM users WHERE phone=?').get(parsed.value);
    if(!row||!(await verifyPasswordAsync(password,row.password_hash))){
      if(!row)await scryptAsync(password,DUMMY_SALT,64,SCRYPT_PARAMS);
      throw Error('账号或密码错误');
    }
    const ts=new Date(now).toISOString();
    this.db.prepare('UPDATE users SET last_login_at=?,updated_at=? WHERE id=?').run(ts,ts,row.id);
    const session=this.createSession(row.id,{now});
    return {user:this.getUser(row.id),token:session.token,expires_at:session.expires_at};
  }

  createSession(userId,{now=Date.now(),ttlMs=SESSION_TTL_MS}={}){
    const token=randomBytes(32).toString('base64url');
    const tokenHash=hashToken(token);
    const createdAt=new Date(now).toISOString();
    const expiresAt=new Date(now+ttlMs).toISOString();
    this.db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(createdAt);
    this.db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?)')
      .run(tokenHash,userId,createdAt,expiresAt,createdAt);
    return {token,expires_at:expiresAt};
  }

  authenticateToken(token,{now=Date.now()}={}){
    if(typeof token!=='string'||token.length<16||token.length>256)return null;
    const tokenHash=hashToken(token);
    const row=this.db.prepare(`SELECT s.expires_at, s.last_seen_at, u.id, u.email, u.phone, u.display_name, u.created_at, u.last_login_at
      FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(tokenHash);
    if(!row)return null;
    if(Date.parse(row.expires_at)<=now){
      this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash);
      return null;
    }
    const lastSeenMs=Date.parse(row.last_seen_at||'');
    if(Number.isNaN(lastSeenMs)||now-lastSeenMs>=SESSION_TOUCH_INTERVAL_MS){
      this.db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=?').run(new Date(now).toISOString(),tokenHash);
    }
    return publicUser(row);
  }

  revokeToken(token){
    if(typeof token!=='string'||!token)return false;
    return this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token)).changes>0;
  }

  close(){
    this.db.close();
  }
}
