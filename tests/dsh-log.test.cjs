const {test} = require('node:test');
const assert = require('node:assert/strict');
const {zstdCompressSync} = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {roots, scanner} = require('../app/dsh-log');
const {createAgentDock} = require('../app/agent-dock');
const pack = (...types) => zstdCompressSync(types.map(t => JSON.stringify({time:Date.now(),...(typeof t === 'string' ? {type:t} : t)})+'\n').join(''));
const end = kind => ({type:'turn/end',data:{reason:{kind}}});
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'pet-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const env = {APPDATA:path.join(home,'app'),USERPROFILE:home,DSH_HOME:path.join(home,'alt')};
  const dirs = roots(env);
  const file = (i,id='session-secret',suffix='session.v4.jsonl.zstd')=>{
    const dir=path.join(dirs[i],'ws',id); fs.mkdirSync(dir,{recursive:true});return path.join(dir,suffix);
  };
  const read = scanner(dirs);
  return {env,file,scan:(future=0)=>read(Date.now()+future,{work:150000,done:60000,wait:600000}).map(x=>x.state).sort()};
}
test('Desktop: multi-frame + multi-line, split writes, non-status events, TTL', t=>{
  const {file,scan} = setup(t), f=file(0);
  fs.writeFileSync(f,pack('session')); assert.deepEqual(scan(),[]);
  fs.appendFileSync(f,pack('turn/start','step/start')); assert.deepEqual(scan(),['working']);
  fs.appendFileSync(f,pack('approval/asked')); assert.deepEqual(scan(),['waiting_user']);
  assert.deepEqual(scan(600100),[]);
  fs.appendFileSync(f,pack('approval/decided')); assert.deepEqual(scan(),['working']);
  assert.deepEqual(scan(151000),[]);
  const buf=pack('step/end',end('completed'),'session/title');
  fs.appendFileSync(f,buf.subarray(0,8)); assert.deepEqual(scan(),['working']);
  fs.appendFileSync(f,buf.subarray(8)); assert.deepEqual(scan(),['done']);
  assert.deepEqual(scan(60100),[]);
  for(const kind of ['error','interrupted','aborted']) {
    fs.appendFileSync(f,pack('turn/start',end(kind))); assert.deepEqual(scan(),kind==='error'?['error']:[]);
  }
});
test('CLI, DSH_HOME, stale, invalid and native sessions',t=>{
  const {file,scan}=setup(t);
  for(const name of ['pet-xyz','session-pet-xyz']) fs.writeFileSync(file(0,name),pack('turn/start'));
  fs.writeFileSync(file(1,'session-invalid'),Buffer.from('28b52ffd00','hex'));
  const old=file(1,'session-old');fs.writeFileSync(old,pack('turn/start'));fs.utimesSync(old,1,1);
  assert.deepEqual(scan(),[]);
  fs.writeFileSync(file(1,'session-test','session.jsonl.zstd'),pack('turn/start','tool/call'));
  fs.writeFileSync(file(2,'session-test','session.jsonl'),JSON.stringify({...end('error'),time:Date.now()})+'\n');
  assert.deepEqual(scan(),['error','working']);
});
test('an appended title or partial frame cannot revive expired approval or completion',t=>{
  const {file,scan}=setup(t);
  for (const evt of [end('completed'),{type:'approval/asked'}]) {
    const f=file(0);
    fs.writeFileSync(f,pack({...evt,time:Date.now()-700000}));
    fs.appendFileSync(f,pack('session/title'));
    fs.appendFileSync(f,pack('turn/start').subarray(0,8));
    assert.deepEqual(scan(),[]);
  }
});
test('worker: reads new directories, no conversation in /api, clear and disable', async t=>{
  const {file,env}=setup(t); const dock=createAgentDock({env,port:0,pollMs:60});
  await dock.start();
  try {
    const f=file(0);fs.writeFileSync(f,pack({type:'user/message',data:{text:'secret'}},'turn/start'));
    const wait=async state=>{for(let i=0;i<80;i++) {await new Promise(r=>setTimeout(r,40));if(dock.snapshot().state===state)return;}assert.fail(state);};
    await wait('working');
    const res=await fetch(`http://127.0.0.1:${dock.info().port}/api`);const body=await res.json();
    assert.equal(body.sessions.length,1);assert.equal(body.sessions[0].agent,'dsh');assert(!JSON.stringify(body.sessions).includes('secret'));
    fs.appendFileSync(f,pack(end('completed'))); await wait('done');
    dock.clearEnded(); fs.appendFileSync(f,pack('session/title')); await new Promise(r=>setTimeout(r,190));assert.equal(dock.snapshot().sessions.length,0);
    fs.appendFileSync(f,pack('turn/start'));await wait('working');
    dock.setChannelEnabled('dsh',false);await wait('idle');
    dock.feedHarness('event',{kind:'tool',name:'read'});assert.equal(dock.snapshot().dominant,'dsh::live');
  } finally {await dock.stop();}
});
