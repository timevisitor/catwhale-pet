'use strict';
// app/node_modules/electron/dist/electron.exe tests/e2e-pointer.cjs
// 隐藏窗口、真实 preload/视频/DOM，宿主 IPC 和指针事件由测试提供。不会安装热键或启动看板。
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { resolveRequestPath, serveFile, mimeFor } = require('../app/media-response');
const root = path.resolve(__dirname, '..');
const webRoot = path.join(root, 'web');
const preload = path.join(root, 'app', 'preload.js');
const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'catwhale-pointer-'));
app.setPath('userData', tmp);
let cursor = null, interactive = false;
ipcMain.on('pet:interactive', (_, value)=>{ interactive = value; });
ipcMain.handle('pet:cursor', ()=>cursor);
for (const key of ['skin:get','director:get','sysinfo:startLight','media:get','animation-loop:get',
  'walk:get','dock:get','infohub:state','infohub:snapshots','island:panels-state','chat:history',
  'pet:displays','pet:workarea','island:anchor-commit','persona:list','infohub:do','gamemode:get']){
  ipcMain.handle(key, ()=>null);
}
const server = http.createServer((req,res)=>{
  const r = resolveRequestPath(req.url, { webRoot, getSkinDir:()=>null });
  if (!r.ok) { res.writeHead(r.status); return res.end(); }
  serveFile(req,res,r.file,mimeFor(r.file));
});
const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const win = new BrowserWindow({ show:false, width:880, height:680, useContentSize:true,
    webPreferences:{ preload, offscreen:true, backgroundThrottling:false, contextIsolation:true } });
  const wc = win.webContents;
  // 只取真实偏好处理器，隔离主程序其他启动逻辑与用户配置。
  const main = fs.readFileSync(path.join(root,'app','main.js'),'utf8');
  const stateFile = path.join(tmp,'pet-state.json');
  fs.writeFileSync(stateFile,JSON.stringify({ displayId:123 }));
  require('node:vm').runInNewContext(main.slice(main.indexOf('function loadState()'),
    main.indexOf('/* ---------- 多显示器')), {
    fs, STATE_FILE:stateFile, ipcMain, win, tray:null, send:(channel,value)=>wc.send(channel,value)
  });
  let lastFrame;
  wc.on('paint', (_event,_dirty,image)=>{ lastFrame = image; });
  const read = js=>wc.executeJavaScript(js);
  const until = async js=>{
    for (let i=0;i<100;i++){
      if (await read(js)) return;
      await wait(50);
    }
    throw new Error(js + ' 超时 ' + await read('window.__petError || petAPI.getState()'));
  };
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html?auto=0&size=460';
  const ready = 'window.__petInitOK && videos.idle.readyState >= 2 && alphaBitmap()?.any';
  await win.loadURL(url);
  await until(ready);
  await read(`window.dispatchEvent(new CustomEvent('dock:state',{detail:{state:'idle'}}));
    window.firePet = (type, u=.46, v=.33, id=1)=>{
      const r = pet.getBoundingClientRect();
      pet.dispatchEvent(new PointerEvent(type, { pointerId:id, pointerType:'mouse', bubbles:true,
        clientX:r.left+r.width*u, clientY:r.top+r.height*v, button:0, buttons:type==='pointerdown'?1:0 }));
    }; true`);
  assert.equal(await read('petAPI.__hit(.04,.03)'), false);
  assert.equal(await read('petAPI.__hit(.46,.33)'), true);
  const pos = await read('walkPos()');
  await until("document.getElementById('dockchip').getBoundingClientRect().left > 300");
  assert.equal(await read(`(()=>{
    const v=videos.idle, original=v.style.transform;
    v.style.transform='translate(35%, 10%) scale(.65)';
    const r=v.getBoundingClientRect();
    const ok=petHitAt(r.left+r.width*.46, r.top+r.height*.33) && !petHitAt(r.left-1,r.top+10);
    v.style.transform=original;
    return ok;
  })()`),true);
  await read("firePet('pointerdown'); firePet('pointermove',.47); firePet('pointerup')");
  assert.deepEqual(await read('walkPos()'), pos);
  assert.ok(await read('M.react'));
  await read("petAPI.setState('idle')");
  for (const type of ['pointercancel','lostpointercapture','blur']){
    await read("firePet('pointerdown'); firePet('pointerup',.46,.33,2)");
    assert.equal(await read('M.dragging'), true);
    await read(type==='blur' ? "window.dispatchEvent(new Event('blur'))" : "firePet('"+type+"')");
    assert.equal(await read("!M.dragging && !M.react && cur==='idle'"), true, type);
  }
  cursor = { x:pos.x+125, y:pos.y+151 };
  await until('hostBridge.lastInter()===true');
  await read("document.getElementById('btnPass').click()");
  await until("pet.classList.contains('near') && !hostBridge.lastInter()");
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile)),{displayId:123,passThrough:true});
  assert.equal(interactive,false);
  assert.equal(await read('uiHitAt(40,40)'),true);
  assert.equal(await read("firePet('pointerdown'); M.dragging"),false);
  cursor = null;
  await until("!pet.classList.contains('near')");
  await read("document.getElementById('btnPass').click()");
  await until('!pointerPrefs.passThrough');
  const rub = async ()=>{
    for (const u of [.39,.53,.39,.53]){
      await read("firePet('pointermove',"+u+")");
      await wait(85);
    }
  };
  await read("document.getElementById('btnStroke').click()");
  await until('!pointerPrefs.stroke');
  await rub();
  assert.equal(await read('M.react'),null);
  await read("document.getElementById('btnStroke').click()");
  await until('pointerPrefs.stroke');
  await read("petAPI.startTask()");
  await rub();
  assert.equal(await read('M.react'),null);
  await read("petAPI.endTask()");
  await until(ready);
  if (process.env.PET_POINTER_SCREENSHOT) await wait(2100);
  await rub();
  assert.ok(['emo_happy','emo_shy','tail_closed'].includes(await read('M.react')));
  if (process.env.PET_POINTER_SCREENSHOT){
    await wait(320);
    fs.writeFileSync(process.env.PET_POINTER_SCREENSHOT, lastFrame.toPNG());
  }
  await wait(1250);
  assert.equal(await read("document.querySelectorAll('.pet-heart').length"),0);
  await read("petAPI.setState('idle'); firePet('pointerdown'); firePet('pointermove',.32); firePet('pointerup',.32)");
  assert.ok(await read("cur==='drop' && !M.dragging"));
  assert.ok((await read('walkPos()')).x < pos.x);
  await until("document.getElementById('dockchip').getBoundingClientRect().left < " + pos.x);
  await read("document.getElementById('btnPass').click()");
  await until('pointerPrefs.passThrough');
  await win.loadURL(url);
  await until('window.__petInitOK && pointerPrefs.passThrough && pet.classList.contains("pass-through")');
  assert.equal(await read('window.__petError || null'),null);
  console.log('PASS pet pointer: alpha, tap, cancel, pass-through, stroke, drag');
}
app.whenReady().then(run).then(()=>app.exit(0),err=>{ console.error(err); app.exit(1); });
