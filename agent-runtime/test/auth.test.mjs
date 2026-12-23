import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer as createHttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {AuthStore,RateLimiter,hashPassword,normalizeEmail,normalizePhone,parseIdentifier,verifyPassword} from '../auth.mjs';

async function freePort(){
  const server=createNetServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  return port;
}

function extractCookie(setCookieHeader){
  assert.ok(setCookieHeader,'Expected Set-Cookie header');
  const first=Array.isArray(setCookieHeader)?setCookieHeader[0]:setCookieHeader;
  return first.split(';',1)[0];
}

test('Identifier normalization and password hashing enforce strict validation',()=>{
  assert.equal(normalizeEmail('  Alice.Test@Example.COM '), 'alice.test@example.com');
  assert.equal(normalizeEmail('not-an-email'), null);
  assert.equal(normalizePhone('138-0013-8000'), '13800138000');
  assert.equal(normalizePhone('+86 138 0013 8000'), '13800138000');
  assert.equal(normalizePhone('+14155552671'), '+14155552671');
  assert.equal(normalizePhone('12345'), null);
  assert.deepEqual(parseIdentifier('User@Demo.IO'), {kind:'email',value:'user@demo.io'});
  assert.deepEqual(parseIdentifier('13912345678'), {kind:'phone',value:'13912345678'});
  assert.equal(parseIdentifier('invalid'), null);

  assert.throws(()=>hashPassword('short7'));
  const hashed=hashPassword('StrongPass123!');
  assert.ok(hashed.startsWith('scrypt$'));
  assert.equal(verifyPassword('StrongPass123!',hashed),true);
  assert.equal(verifyPassword('WrongPass123!',hashed),false);
});

test('AuthStore supports phone/email signup, invite codes, sessions, expiry, and reopen persistence',()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-auth-'));
  const dbPath=join(dir,'auth.sqlite3');
  try{
    const now=Date.parse('2026-12-21T12:00:00.000Z');
    const auth1=new AuthStore(dbPath,{inviteCodes:['INVITE-ALPHA','INVITE-BETA']});
    assert.equal(auth1.inviteRequired,true);

    // Reject missing or invalid invite code
    assert.throws(()=>auth1.register({phone:'13800138000',password:'StrongPass123'},{now}),/邀请码/);
    assert.throws(()=>auth1.register({phone:'13800138000',password:'StrongPass123',invite_code:'WRONG'},{now}),/邀请码/);

    // Register via phone
    const regPhone=auth1.register({phone:'+86 138-0013-8000',password:'StrongPass123',display_name:'小陈',invite_code:'INVITE-ALPHA'},{now});
    assert.equal(regPhone.user.phone,'13800138000');
    assert.equal(regPhone.user.email,null);
    assert.equal(regPhone.user.display_name,'小陈');

    // Duplicate phone rejected
    assert.throws(()=>auth1.register({phone:'13800138000',password:'AnotherPass123',invite_code:'INVITE-ALPHA'},{now}),/已注册/);

    // Register via email
    const regEmail=auth1.register({email:'Test@Example.com',password:'EmailPass123',invite_code:'INVITE-BETA'},{now});
    assert.equal(regEmail.user.email,'test@example.com');
    assert.equal(regEmail.user.phone,null);

    // Duplicate email (case-insensitive) rejected
    assert.throws(()=>auth1.register({email:'test@example.com',password:'AnotherPass123',invite_code:'INVITE-BETA'},{now}),/已注册/);

    // Login succeeds with phone/email and fails on wrong password
    const loggedIn=auth1.login({identifier:'13800138000',password:'StrongPass123'},{now:now+1000});
    assert.equal(loggedIn.user.id,regPhone.user.id);
    assert.throws(()=>auth1.login({identifier:'13800138000',password:'WrongPass999'},{now}),/账号或密码错误/);
    assert.throws(()=>auth1.login({identifier:'nobody@example.com',password:'WrongPass999'},{now}),/账号或密码错误/);

    // Token auth, expiration, and revocation
    assert.equal(auth1.authenticateToken(loggedIn.token,{now:now+2000})?.id,regPhone.user.id);
    assert.equal(auth1.authenticateToken(loggedIn.token,{now:now+40*24*60*60*1000}),null);
    assert.equal(auth1.revokeToken(regEmail.token),true);
    assert.equal(auth1.authenticateToken(regEmail.token,{now:now+2000}),null);
    auth1.close();

    // Persistence across reopen
    const auth2=new AuthStore(dbPath,{inviteCodes:['INVITE-ALPHA']});
    assert.equal(auth2.listUsers().length,2);
    assert.equal(auth2.authenticateToken(regPhone.token,{now:now+5000})?.id,regPhone.user.id);
    auth2.close();
  }finally{
    rmSync(dir,{recursive:true,force:true});
  }
});

test('RateLimiter blocks attempts beyond threshold and recovers after window',()=>{
  const limiter=new RateLimiter({maxAttempts:3,windowMs:10_000});
  assert.equal(limiter.check('ip1',1000),true);
  assert.equal(limiter.check('ip1',2000),true);
  assert.equal(limiter.check('ip1',3000),true);
  assert.equal(limiter.check('ip1',4000),false);
  assert.equal(limiter.check('ip2',4000),true);
  assert.equal(limiter.check('ip1',12000),true);
});

test('HTTP server enforces login redirect, invite code registration, logout, and strict per-user data isolation',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'becoming-auth-web-'));
  const gateway=createHttpServer(async(req,res)=>{
    if(req.url==='/v1/llm/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      res.write('data: '+JSON.stringify({choices:[{delta:{content:'这是账号隔离测试回复。'}}]})+'\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    if(req.url==='/v1/llm/models'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({default_model:'codex/gpt-6-luna',models:[{id:'codex/gpt-6-luna',label:'GPT-6 Luna'}]}));
      return;
    }
    res.writeHead(404);res.end();
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  const gwPort=gateway.address().port,port=await freePort(),base='http://127.0.0.1:'+port;
  const runtimeDir=fileURLToPath(new URL('..',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:runtimeDir,stdio:'ignore',
    env:{
      ...process.env,
      BECOMING_LOCAL_PORT:String(port),
      BECOMING_LOCAL_DB:join(dir,'agent.sqlite3'),
      BECOMING_GATEWAY:'http://127.0.0.1:'+gwPort,
      BECOMING_INVITE_CODES:'SECRET-INVITE-2026',
      BECOMING_ENABLE_LONG_MEMORY:'0',
      BECOMING_ENABLE_PERSONAL_UNDERSTANDING:'0',
      BECOMING_DISABLE_SCHEDULER:'1'
    }
  });
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try{const r=await fetch(base+'/api/auth/me');if(r.ok){ready=true;break;}}catch{}
      await delay(50);
    }
    assert.equal(ready,true,'auth-enabled server did not start');

    // 1. Unauthenticated access redirects / -> /login and blocks /api/* with 401
    const rootRes=await fetch(base+'/',{redirect:'manual'});
    assert.equal(rootRes.status,302);
    assert.equal(rootRes.headers.get('location'),'/login');
    const loginPageRes=await fetch(base+'/login');
    assert.equal(loginPageRes.status,200);
    const loginHtml=await loginPageRes.text();
    assert.match(loginHtml,/id="register-identifier"/);
    assert.match(loginHtml,/手机号或邮箱（自动识别）/);
    assert.match(loginHtml,/data-toggle-pw="register-confirm"/);
    assert.match(loginHtml,/id="register-pw-hint"/);
    assert.doesNotMatch(loginHtml,/手机号注册/);

    const favRes=await fetch(base+'/favicon.ico');
    assert.equal(favRes.status,204);

    const meAnon=await fetch(base+'/api/auth/me').then(r=>r.json());
    assert.equal(meAnon.authenticated,false);
    assert.equal(meAnon.auth_enabled,true);
    assert.equal(meAnon.invite_required,true);

    assert.equal((await fetch(base+'/api/status')).status,401);
    assert.equal((await fetch(base+'/api/goals')).status,401);
    assert.equal((await fetch(base+'/api/scheduled-tasks')).status,401);

    // 2. Register fails without valid invite code
    const badInvite=await fetch(base+'/api/auth/register',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({phone:'13800138001',password:'Password123',invite_code:'WRONG'})
    });
    assert.equal(badInvite.status,400);

    // 3. User A registers via unified identifier (auto-detected phone) + valid invite code
    const regA=await fetch(base+'/api/auth/register',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({identifier:'13800138001',password:'Password123',display_name:'用户甲',invite_code:'SECRET-INVITE-2026'})
    });
    assert.equal(regA.status,201);
    const cookieA=extractCookie(regA.headers.get('set-cookie'));
    const userA=(await regA.json()).user;
    assert.equal(userA.phone,'13800138001');
    assert.equal(userA.email,null);

    // Authenticated GET / serves index.html (200) and /login redirects to /
    assert.equal((await fetch(base+'/',{headers:{Cookie:cookieA},redirect:'manual'})).status,200);
    assert.equal((await fetch(base+'/login',{headers:{Cookie:cookieA},redirect:'manual'})).status,302);

    // User A creates a goal, a scheduled task, and a chat turn
    const goalARes=await fetch(base+'/api/goals',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base,Cookie:cookieA},
      body:JSON.stringify({text:'用户甲的私密目标'})
    });
    assert.equal(goalARes.status,201);
    const goalA=(await goalARes.json()).goal;

    const taskARes=await fetch(base+'/api/scheduled-tasks',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base,Cookie:cookieA},
      body:JSON.stringify({name:'甲的定时任务',prompt:'提醒甲喝水',schedule_kind:'daily',time_of_day:'10:00'})
    });
    assert.equal(taskARes.status,201);
    const taskA=(await taskARes.json()).task;

    const chatARes=await fetch(base+'/api/chat/stream',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base,Cookie:cookieA},
      body:JSON.stringify({text:'这是用户甲的私密消息',request_id:'11111111-1111-4111-8111-111111111111'})
    });
    assert.equal(chatARes.status,200);
    await chatARes.text();

    // 4. User B registers via unified identifier (auto-detected email)
    const regB=await fetch(base+'/api/auth/register',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({identifier:'Bob@Example.com',password:'BobPass1234',display_name:'用户乙',invite_code:'SECRET-INVITE-2026'})
    });
    assert.equal(regB.status,201);
    const cookieB=extractCookie(regB.headers.get('set-cookie'));
    const userB=(await regB.json()).user;
    assert.equal(userB.email,'bob@example.com');
    assert.equal(userB.phone,null);

    // User B sees ZERO data from User A and cannot access User A's IDs
    const goalsB=await fetch(base+'/api/goals',{headers:{Cookie:cookieB}}).then(r=>r.json());
    assert.deepEqual(goalsB.goals,[]);
    assert.equal((await fetch(base+'/api/goals/'+goalA.id,{headers:{Cookie:cookieB}})).status,404);

    const histB=await fetch(base+'/api/history',{headers:{Cookie:cookieB}}).then(r=>r.json());
    assert.deepEqual(histB.turns,[]);

    const tasksB=await fetch(base+'/api/scheduled-tasks',{headers:{Cookie:cookieB}}).then(r=>r.json());
    assert.deepEqual(tasksB.tasks,[]);
    assert.equal((await fetch(base+'/api/scheduled-tasks/'+taskA.id+'/runs',{headers:{Cookie:cookieB}})).status,404);

    // 5. User A logs out -> old cookie rejected with 401
    const logoutA=await fetch(base+'/api/auth/logout',{method:'POST',headers:{Origin:base,Cookie:cookieA}});
    assert.equal(logoutA.status,200);
    assert.equal((await fetch(base+'/api/goals',{headers:{Cookie:cookieA}})).status,401);

    // 6. User A logs back in -> sees their own persisted data intact
    const loginA=await fetch(base+'/api/auth/login',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:base},
      body:JSON.stringify({identifier:'13800138001',password:'Password123'})
    });
    assert.equal(loginA.status,200);
    const cookieA2=extractCookie(loginA.headers.get('set-cookie'));
    const goalsA=await fetch(base+'/api/goals',{headers:{Cookie:cookieA2}}).then(r=>r.json());
    assert.equal(goalsA.goals.length,1);
    assert.equal(goalsA.goals[0].text,'用户甲的私密目标');
    const histA=await fetch(base+'/api/history',{headers:{Cookie:cookieA2}}).then(r=>r.json());
    assert.equal(histA.turns.length,1);
    assert.equal(histA.turns[0].user,'这是用户甲的私密消息');
  }finally{
    child.kill('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,80));
    await new Promise(resolve=>gateway.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});
