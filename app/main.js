// 桌宠桌面版主进程：全屏透明窗口 + 逐像素点击穿透 + 托盘 + Everything 文件搜索
const { app, BrowserWindow, ipcMain, Tray, Menu, screen, nativeImage, shell, clipboard, globalShortcut, safeStorage, dialog, net } = require('electron');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const http = require('http');
/* 本地 http 的静态文件响应：单 Range（视频 seeking 必需），见 media-response.js */
const { resolveRequestPath, serveFile, mimeFor } = require('./media-response.js');
const { execFile } = require('child_process');
// harness 仓库探测结果的落盘位置（harness-client.js 不认识 Electron，由主进程告知）
process.env.CATWHALE_REPO_CACHE = path.join(app.getPath('userData'), 'repo-cache.json');
const { HarnessClient, detectRepo, isRepoDir, resolveRepo, inspectRepo, supportsHarnessNode } = require('./harness-client.js');
const { checkUpdate, GITHUB_RELEASES_PAGE } = require('./updater.js');
// 启动看门狗：必须在任何 Chromium 开关之前初始化（它会决定本次的兼容等级）
// 详见 boot-guard.js 顶部注释：透明窗口 + 输入法注入会让 Chromium 原生 CHECK 崩，JS 接不住，
// 只能靠"下一次启动降级"兜底。
const bootGuard = require('./boot-guard.js')(app);
/* 主进程模块加载时刻：日志里的 atMs 都相对它，方便把两段日志（不同启动）对齐比时间线 */
const moduleT0 = Date.now();
if (bootGuard.level >= 2) {
  try { app.disableHardwareAcceleration(); } catch (e) { /* 老版本没有也不影响 */ }
  app.commandLine.appendSwitch('disable-gpu-compositing');
}
if (bootGuard.level >= 3) app.commandLine.appendSwitch('disable-gpu');
const sysinfo = require('./sysinfo.js');
/* Agent 看板：收各 AI Agent 的状态推送（本地 HTTP）并按会话日志跟随后台 Agent */
const { createAgentDock } = require('./agent-dock.js');
const llm = require('./llm-client.js');                    // 直连 OpenAI / Anthropic 兼容 API
const CC = require('./character-card.js');                // 酒馆角色卡（V2/V3，JSON/PNG）
const { createPersonaStore } = require('./persona-store.js');   // 详情卡四角标注的实时硬件数据   // 长驻 harness SDK 客户端（流式）
/* 动画片段循环配置：纯 Node 模块（不认 Electron），主进程只负责传 userData 路径 */
const { createStore: createAnimationLoopStore } = require('./animation-loop-config.js');
/* 桌面走动配置：范围/巡游开关落 walk.json（独立于 settings.json，改它不重启 harness） */
const { createStore: createWalkStore, rescaleConfig: walkRescale, sameConfig: walkSameConfig } = require('./walk-config.js');
/* 本地媒体演出：SMTC 元数据 + WASAPI 出声进程 → 「在看视频 / 在听音乐」 */
const { createMediaShow, probeScript, probeCs } = require('./media-show.js');
const { createIsland } = require('./island.js');     // 灵动岛（头顶气泡）
const { createEdgeMode, parseEdgeCliStyle, EDGE_STYLE_LABEL } = require('./edge-mode.js');   // 贴边爬行（原生外置助手）

const SOLID = process.argv.includes('--solid');
const BENCH = process.argv.includes('--bench');
const PAGEMARK = process.argv.includes('--pagemark');   // 透明窗口 + 页面实心红：区分"窗口没合成"还是"页面 alpha 没合成"
const PAGEMARK3 = process.argv.includes('--pagemark3'); // 给 #pet 整块上红底：验证"页面元素"能否合成(不依赖 rect 时机)
const PAGEMARK2 = process.argv.includes('--pagemark2'); // 透明窗口 + 在桌宠位置画一个红色 DOM 方块(非视频)
// --fixed=<状态id>：关掉空闲自动切换并把状态钉死（受控基准测量用，避免不同状态的解码量差异污染对比）
const FIXED = (process.argv.find((a) => a.startsWith('--fixed=')) || '').split('=')[1] || '';
// --winsize=WxH：实验用——把窗口缩到桌宠大小，测"全屏透明窗口"的合成开销到底占多少
const WINSIZE = (process.argv.find((a) => a.startsWith('--winsize=')) || '').split('=')[1] || '';
// --autostart=on|off：命令行设置开机自启（等价于托盘里那个勾）
const AUTOSTART = (process.argv.find((a) => a.startsWith('--autostart=')) || '').split('=')[1] || '';
// --searchtest=<query>：跑一次 Everything 搜索并打印 JSON（后端自检）
const SEARCHTEST = (process.argv.find((a) => a.startsWith('--searchtest=')) || '').split('=')[1];
// --detecttest：打印"环境探测"结果（版本 / harness 仓库 / es.exe / node 来源）后退出，供发布验收用
const DETECTTEST = process.argv.includes('--detecttest');
// --repotest=<目录>：检验"浏览…选完目录后的归一化"逻辑（同上，验收用）
const REPOTEST = (() => {
  const a = process.argv.find((x) => x.startsWith('--repotest='));
  return a === undefined ? undefined : a.slice('--repotest='.length);
})();
// --mirrortest：菜单翻面与"抬手镜像"的验收自检（跑完打印 JSON，另存两张裁剪图供像素级比对）
const MIRRORTEST = process.argv.includes('--mirrortest');
// --envcheck：打印环境自检结果（harness / Everything / 工具链）JSON 后退出（发布验收用）
const ENVCHECK = process.argv.includes('--envcheck');
// --startuptest：跑一遍「开机自检 + 自动适配」同一条代码路径，量主线程最大卡顿（事件循环延迟）后打印 JSON
const STARTUPTEST = process.argv.includes('--startuptest');
// --gamemode=on|off：启动即切手动游戏模式（Frida/CDP 验收用）
const GAMEMODE_ARG = (process.argv.find((a) => a.startsWith('--gamemode=')) || '').split('=')[1] || '';
// --edge-head / --edge-crawl：启动后进入贴边爬行（纯探头 / 领结）
const EDGE_CLI_STYLE = parseEdgeCliStyle(process.argv);
// --envdeploy=<everything|harness>:<目录>：非交互跑一次部署并打印结果 JSON（验收用；--no-mirror 关掉国内镜像）
const ENVDEPLOY = (() => {
  const a = process.argv.find((x) => x.startsWith('--envdeploy='));
  if (a === undefined) return null;
  const v = a.slice('--envdeploy='.length);
  const i = v.indexOf(':');
  return i < 0 ? { id: v, dir: '' } : { id: v.slice(0, i), dir: v.slice(i + 1) };
})();
// 任何自检模式：跳过"启动弹向导"这类打扰用户的行为
const TESTMODE = ['--envcheck', '--envdeploy=', '--detecttest', '--mirrortest', '--searchtest=',
                  '--shot=', '--eattest', '--chattest=', '--settest', '--repotest=', '--panelmirrortest', '--startuptest', '--walktest'].some((p) => process.argv.some((a) => a.startsWith(p)));
const APP_VERSION = (function () { try { return require('./package.json').version || ''; } catch (e) { return ''; } }());
/* ---------- 在线升级（规格：在线升级-共享规格.md）----------
   状态机在 update-engine.js（下载/校验/解包/替换脚本），纯逻辑在 updater.js / apply-cmd.js。
   这里只做三件事：把环境事实喂给它、把 IPC 接上、把进度转发到页面。 */
const { UpdateEngine } = require('./update-engine.js');
let updateEngine = null;
function ensureUpdateEngine() {
  if (updateEngine) return updateEngine;
  updateEngine = new UpdateEngine({
    currentVersion: APP_VERSION,
    installDir: path.dirname(process.execPath),
    exeName: path.basename(process.execPath),
    end: 'electron',
    // 重启时原样带回命令行：--user-data-dir / --remote-debugging-port 丢了，重启后就是另一个实例
    relaunchArgs: process.argv.slice(1),
    quit: () => { quitting = true; app.quit(); },
    onState: (snap) => { try { if (win && !win.isDestroyed()) win.webContents.send('update:progress', snap); } catch (e) {} },
  });
  return updateEngine;
}
// 唤起文件搜索框的全局热键：按顺序试，注册成功即用（Ctrl+Alt+F 常被显卡/远程工具占用）
const SEARCH_HOTKEYS = ['Control+Alt+F', 'Control+Shift+F', 'Alt+Shift+F', 'Control+Alt+Space', 'Control+Alt+P'];
let searchHotkey = '';
const CHAT_HOTKEYS = ['Control+Alt+D', 'Control+Shift+D', 'Alt+Shift+D', 'Control+Alt+C'];
let chatHotkey = '';
const NOGPU = process.argv.includes('--nogpu');         // 关硬件加速
if (NOGPU) app.disableHardwareAcceleration();   // --solid: 用不透明红底测试窗口是否真的在合成
const WEB_ROOT = path.join(__dirname, 'renderer');       // 网页资源（构建时从 ../web 拷进来）
/* ---------- 外置皮肤包（独立「猫鲸皮肤编辑器」写、这里只读）-----------
   %APPDATA%\<app>\skins\<slug>\skin.json + videos\*.webm；active.json 指向当前皮肤。
   视频通过本地 http 的 /skin/ 路由暴露给页面（file:// 下 canvas 会被污染）。 */
const SKIN_ROOT = path.join(app.getPath('userData'), 'skins');
function activeSkinDir(){
  try {
    const j = JSON.parse(fs.readFileSync(path.join(SKIN_ROOT, 'active.json'), 'utf8'));
    if (j && typeof j.slug === 'string' && /^[A-Za-z0-9_.-]+$/.test(j.slug)) return path.join(SKIN_ROOT, j.slug);
  } catch (e) {}
  return null;
}
const STATE_FILE = path.join(app.getPath('userData'), 'pet-state.json');
/* 桌面走动：范围 + 巡游开关。独立文件，不碰 pet-state.json（它每 5 秒被页面整份覆盖写） */
const WALK_FILE = path.join(app.getPath('userData'), 'walk.json');
const walkStore = createWalkStore({ file: WALK_FILE });
const CHAT_FILE = path.join(app.getPath('userData'), 'chat-history.json');   // 默认助手（未选角色）的聊天记录
const personas = createPersonaStore(app.getPath('userData'));                  // 角色卡库；选了角色后聊天记录按角色分文件
const DOCK_FILE = path.join(app.getPath('userData'), 'dock.json');           // Agent 看板配置
const DOCK_DEFAULTS = { enabled: true, port: 8770, keepDoneSec: 60 };
const ICON_FILE = path.join(__dirname, 'assets', 'tray.png');

/* ---------- 作息导演层配置（director.json）-----------
   读取优先级：当前皮肤目录里的 director.json → %APPDATA%\<app>\director.json → 内置默认。
   皮肤自带的作息表优先，是为了让「每个皮肤可以有自己的作息」这件事在编辑器里一站完成。
   文件不存在 = 用 web/director.js 的 DEFAULT_CONFIG（行为对旧皮肤等价）。 */
const DIRECTOR_FILE = path.join(app.getPath('userData'), 'director.json');
function readDirector() {
  const list = [];
  const dir = activeSkinDir();
  if (dir) list.push(path.join(dir, 'director.json'));
  list.push(DIRECTOR_FILE);
  for (const f of list) {
    try {
      if (!fs.existsSync(f)) continue;
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      return { ok: true, file: f, cfg: raw };
    } catch (e) {
      return { ok: false, file: f, error: String((e && e.message) || e), cfg: null };
    }
  }
  return { ok: true, file: null, cfg: null };
}

let win = null, tray = null, server = null, port = 0;
let quitting = false;

/* ---------- 状态持久化（位置/大小/所在屏幕） ---------- */
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { return {}; }
}
function saveState(o) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(o)); } catch (e) {}
}

// 页面使用随机本地端口。由主进程统一保管偏好，托盘和控制面板始终读取同一份。
function pointerPrefs() {
  const state = loadState();
  return { stroke: state.stroke !== false, passThrough: state.passThrough === true };
}
function setPointerPref(key, value) {
  if (!['stroke', 'passThrough'].includes(key) || typeof value !== 'boolean') return;
  saveState({ ...loadState(), [key]: value });
  send('pet:pointer-prefs', pointerPrefs());
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
}
ipcMain.on('pet:pointer-prefs', (event, key, value) => {
  if (!win || event.sender !== win.webContents) return;
  if (key === undefined) send('pet:pointer-prefs', pointerPrefs());
  else setPointerPref(key, value);
});

/* ---------- 多显示器：列出屏幕 / 把桌宠窗口挪到指定屏 ---------- */
function sortedDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().slice()
    .sort((a, b) => (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y))
    .map((d, i) => ({
      id: d.id,
      index: i + 1,
      primary: d.id === primaryId,
      label: `屏幕 ${i + 1}${d.id === primaryId ? '（主屏）' : ''} ${d.workArea.width}×${d.workArea.height}`,
      bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
      workArea: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
    }));
}
function currentDisplayId() {
  if (!win || win.isDestroyed()) return null;
  try { return screen.getDisplayMatching(win.getContentBounds()).id; } catch (e) { return null; }
}
function displayWorkAreaById(id) {
  const list = sortedDisplays();
  let d = list.find((x) => x.id === id);
  if (!d) {
    const p = screen.getPrimaryDisplay();
    d = { id: p.id, workArea: p.workArea, label: '主屏' };
  }
  return d;
}

/* ---------- 透明窗工作区校准 ----------
   窗口必须铺满"选定屏的最新 workArea"：开机时显示器可能还没唤醒，之后分辨率/缩放/
   任务栏/屏的增减都会变。窗口是 resizable:false，建错尺寸后用户也拉不回来
   （桌宠拖到窗口边界外会被 body{overflow:hidden} 裁掉）。以下 pure helper 把
   "选哪块屏 / 目标几何 / 该不该 setBounds" 从 Electron 事件里拆出来，tests 可直接调用。 */
function parseWinSize(spec) {
  if (!spec) return null;
  const m = /^(\d+)x(\d+)$/.exec(String(spec).trim());
  if (!m) return null;
  return { width: Number(m[1]), height: Number(m[2]) };
}
function pickWindowDisplay(displays, displayId) {
  const list = Array.isArray(displays) ? displays : [];
  const wanted = (displayId === undefined || displayId === null)
    ? null
    : list.find((d) => d && d.id === displayId);
  if (wanted) return { display: wanted, fallback: false };
  const primary = list.find((d) => d && d.primary) || list[0] || null;
  return { display: primary, fallback: !!primary && displayId !== undefined && displayId !== null };
}
function windowBoundsForWorkArea(workArea, winSize) {
  if (!workArea) return null;
  if (winSize) {                                    // --winsize：受控测量窗口，保持调试尺寸
    return { x: workArea.x + 200, y: workArea.y + 200, width: winSize.width, height: winSize.height };
  }
  return { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height };
}
function sameWindowBounds(a, b) {
  if (!a || !b) return false;
  return ['x', 'y', 'width', 'height'].every((k) => Math.abs(Number(a[k]) - Number(b[k])) < 1);
}
function planWindowDisplaySync(opts) {
  const o = opts || {};
  const picked = pickWindowDisplay(o.displays, o.displayId);
  const target = windowBoundsForWorkArea(picked.display && picked.display.workArea, o.winSize || null);
  const base = { displayId: picked.display ? picked.display.id : null, fallback: picked.fallback, target };
  if (!target) return Object.assign(base, { action: 'none', reason: 'no-display' });
  if (o.minimized) return Object.assign(base, { action: 'defer', reason: 'minimized' });   // 等 restore 再校准
  if (sameWindowBounds(o.currentBounds, target)) return Object.assign(base, { action: 'none', reason: 'unchanged' });
  return Object.assign(base, { action: 'set', reason: 'display-changed' });
}
/* 真正把计划落到窗口。独立成函数是为了 tests 能用假窗口验证 setBounds 调用次数与参数。
   注意：这里只 setBounds，绝不 show/hide——游戏模式隐藏期间显示拓扑变化不能把桌宠拉出来。 */
function runWindowDisplaySync(winObj, ctx) {
  const o = ctx || {};
  if (!winObj || (typeof winObj.isDestroyed === 'function' && winObj.isDestroyed())) {
    return { ok: false, error: '窗口不可用', changed: false, action: 'none' };
  }
  let current = null;
  try { current = winObj.getBounds(); }
  catch (e) { return { ok: false, error: String((e && e.message) || e), changed: false, action: 'none' }; }
  const plan = planWindowDisplaySync({
    displays: o.displays,
    displayId: o.displayId,
    currentBounds: current,
    winSize: o.winSize || null,
    minimized: typeof winObj.isMinimized === 'function' && winObj.isMinimized(),
  });
  if (plan.action !== 'set') {
    return { ok: true, changed: false, action: plan.action, reason: plan.reason,
             displayId: plan.displayId, fallback: plan.fallback, target: plan.target };
  }
  try { winObj.setBounds(plan.target); }
  catch (e) {
    return { ok: false, error: String((e && e.message) || e), changed: false, action: 'set',
             displayId: plan.displayId, fallback: plan.fallback, target: plan.target };
  }
  return { ok: true, changed: true, action: 'set', reason: plan.reason,
           displayId: plan.displayId, fallback: plan.fallback, target: plan.target };
}

function applyPetBottomRight() {
  if (!win || win.isDestroyed()) return;
  const js = `(()=>{try{
    const w = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pet-w')) || petAPI.getSize();
    petAPI.setPos(innerWidth - w - 60, innerHeight - petAPI.getSize() * 0.9667 - 6);
    if (typeof refreshSaoStatus === 'function') refreshSaoStatus();
    return 'ok';
  }catch(e){return String(e)}})()`;
  win.webContents.executeJavaScript(js).catch(() => {});
}
function moveToDisplay(displayId) {
  if (!win || win.isDestroyed()) return { ok: false, error: '窗口不可用' };
  const d = displayWorkAreaById(displayId);
  const target = windowBoundsForWorkArea(d.workArea, parseWinSize(WINSIZE));
  try {
    win.setBounds(target);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const cur = loadState();
  saveState(Object.assign({}, cur, { displayId: d.id }));
  setTimeout(applyPetBottomRight, 80);
  const list = sortedDisplays();
  const item = list.find((x) => x.id === d.id) || { id: d.id, label: '屏幕' };
  return { ok: true, id: item.id, label: item.label, currentId: item.id };
}
function resolveStartupDisplay() {
  const st = loadState();
  const picked = pickWindowDisplay(sortedDisplays(), st.displayId);
  if (picked.display) return picked.display.workArea;
  return screen.getPrimaryDisplay().workArea;
}

/* 显示拓扑/恢复时的重校准入口：先 debounce 合并同一次系统事件里的多次通知，
   再按"选定屏（保存的 displayId，失效则主屏）的最新 workArea"比较并 setBounds。
   已在目标几何时只返回 unchanged，不重复 resize；最小化时 defer，等 restore 事件再做。 */
let displaySyncTimer = null;
function syncWindowToDisplay(reason) {
  if (!win || win.isDestroyed()) return { ok: false, error: '窗口不可用', changed: false };
  const st = loadState();
  const r = runWindowDisplaySync(win, {
    displays: sortedDisplays(),
    displayId: st.displayId,
    winSize: parseWinSize(WINSIZE),
  });
  const out = Object.assign({ reason: reason || '', at: Date.now() }, r);
  if (out.ok && out.changed) console.log('WINDOW_SYNC ' + JSON.stringify(out));
  return out;
}
function scheduleWindowDisplaySync(reason) {
  if (!win || win.isDestroyed()) return;
  if (displaySyncTimer) clearTimeout(displaySyncTimer);
  displaySyncTimer = setTimeout(() => {
    displaySyncTimer = null;
    try { syncWindowToDisplay(reason); } catch (e) { /* 不能影响主循环 */ }
  }, 120);
}
function cancelWindowDisplaySync() {
  if (displaySyncTimer) { clearTimeout(displaySyncTimer); displaySyncTimer = null; }
}
/* show/restore 事件里先立即校准一次（有的验收会在恢复后马上读几何），
   再排一次 debounce：显示器的 workArea 有时比窗口恢复晚几十毫秒才更新。 */
function syncWindowDisplayNowAndLater(reason) {
  try { syncWindowToDisplay(reason); } catch (e) { /* 不能影响主循环 */ }
  scheduleWindowDisplaySync(reason + '-debounce');
}

/** 给渲染进程发消息（窗口可能已销毁，统一兜一层） */
function send(channel, payload) {
  try { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); } catch (e) {}
}

/** 解析用哪个 node 跑 harness：优先 PATH 里的 node，没有就退回 Electron 自身（当 node 用） */
let nodeResolved = '';                    // envTools() 查到合格的 node 时顺手填上，省掉这里的同步探测
function resolveNode() {
  if (nodeResolved) return nodeResolved;
  try {
    const r = require('node:child_process').spawnSync('node', ['-v'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    nodeResolved = (r && r.status === 0 && supportsHarnessNode((r.stdout || '').trim())) ? 'node' : process.execPath;
  } catch (e) { nodeResolved = process.execPath; }
  return nodeResolved;                    // 结果进程内缓存：harness 闲置回收后重开不再同步起 node -v
}
/* 启动后在后台把 resolveNode() 的缓存填好。它本身是 spawnSync('node', '-v')（上限 8 秒），
   第一次聊天冷启动时会同步卡住主进程；开机后台先探一次，真正用到时直接命中缓存。
   探不到就什么都不做（resolveNode 自己会退回 Electron），不改变任何结论。 */
function prewarmNode() {
  if (nodeResolved) return;
  try {
    execFile('node', ['-v'], { windowsHide: true, encoding: 'utf8', timeout: 8000 }, (err, stdout) => {
      if (nodeResolved) return;          // envTools() 可能已经填了更准确的路径
      nodeResolved = (!err && supportsHarnessNode(String(stdout || '').trim())) ? 'node' : process.execPath;
    });
  } catch (e) { /* 保持未缓存：resolveNode() 走原来的同步兜底 */ }
}

/* ---------- 本地 http 服务 ----------
   必须走 http 而不是 file://：file:// 下 canvas 会被污染，
   页面就读不到视频的 alpha，逐像素命中/穿透判定会退化成矩形。
   静态响应必须补 Content-Length 并支持单 Range：旧响应是 200 + 隐式 chunked
   （无 Content-Length/Accept-Ranges），Chromium 因此把 <video> 标成不可 seek，
   currentTime=0.6 会被拉回 0。Content-Length 是可 seek 的前提，Range/206
   让播放器能按需取任意位置。 */
function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      const r = resolveRequestPath(req.url, { webRoot: WEB_ROOT, getSkinDir: activeSkinDir });
      if (!r.ok) { res.writeHead(r.status); return res.end(String(r.status)); }
      serveFile(req, res, r.file, mimeFor(r.file));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(port); });
  });
}

/* ---------- 主窗口 ---------- */
async function createWindow() {
  bootGuard.phase('window-created');
  const wa = resolveStartupDisplay();                   // 优先恢复上次所在屏幕，否则主屏
  const st = loadState();
  const ws = parseWinSize(WINSIZE);
  const initial = windowBoundsForWorkArea(wa, ws) || { x: 0, y: 0, width: 1280, height: 720 };
  win = new BrowserWindow({
    x: initial.x, y: initial.y, width: initial.width, height: initial.height,
    transparent: !SOLID, frame: false, resizable: false, movable: false,
    hasShadow: false, skipTaskbar: true, alwaysOnTop: true, fullscreenable: false,
    backgroundColor: SOLID ? '#ff0000' : '#00000000', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  win.setAlwaysOnTop(true, bootGuard.level >= 3 ? 'normal' : 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });     // 默认穿透；页面检测到角色才打开交互

  // A new renderer must never inherit a stale full-screen input state.
  win.webContents.on('did-start-loading',()=>{ setMouseInteractive(false, true); setEscGuard(false); walkSelecting = false; });

  // ⚠ did-finish-load 必须在 loadURL 之前注册：await loadURL 返回时它已经触发过了
  win.webContents.once('did-finish-load', () => {
    bootGuard.phase('page-loaded');
    /* 主窗口的缩放必须是 1。灵动岛的胶囊缩放原先与主窗口同源共享（已用独立 partition 隔离），
       但旧版本留下的缩放系数按主机名持久化在配置里 —— 用过旧版的用户一打开角色就小 20%、
       灵动岛落点错位。这里显式归一，顺手把存量配置洗回来。 */
    try { if (Math.abs(win.webContents.getZoomFactor() - 1) > 1e-3) win.webContents.setZoomFactor(1); } catch (e) {}
    /* 胶囊可能比页面先起来（启动顺序不定），加载完再补一次「收起旧浮层」 */
    try { if (island && island.cfg().enabled) send('island:panels-off', true); } catch (e) {}
    if (PAGEMARK3) win.webContents.insertCSS('#pet{background:#ff0000 !important}').catch(()=>{});
    if (PAGEMARK2) win.webContents.executeJavaScript(`(()=>{const r=document.getElementById('pet').getBoundingClientRect();const d=document.createElement('div');d.style.cssText='position:fixed;z-index:9999;background:#ff0000;left:'+r.left+'px;top:'+r.top+'px;width:'+r.width+'px;height:'+r.height+'px';document.body.appendChild(d);return 'ok';})()`).catch(()=>{});
    if (PAGEMARK) win.webContents.insertCSS('html,body{background:#ff0000 !important;}').catch(()=>{});
    if (st.x !== undefined && st.y !== undefined) {
      win.webContents.executeJavaScript(`petAPI.setPos(${st.x}, ${st.y})`).catch(() => {});
    }
    setTimeout(() => { showPetWindow('startup'); }, 250);   // 等首帧出来再显示，避免闪一下；顺带校准工作区
  });

  await startServer();
  const q = new URLSearchParams({ bg: 'none', controls: '0', auto: FIXED ? '0' : '1' });
  if (st.size) q.set('size', String(st.size));
  await win.loadURL(`http://127.0.0.1:${port}/index.html?${q.toString()}`);

  if (FIXED) {                                   // 受控测量：钉死状态并周期性重申（自动行为已关）
    const pin = () => { if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`petAPI.setState(${JSON.stringify(FIXED)})`).catch(() => {}); };
    setTimeout(pin, 1200);
    setInterval(pin, 2000);
  }

  win.on('restore', () => syncWindowDisplayNowAndLater('restore'));
  win.on('show', () => syncWindowDisplayNowAndLater('show'));
  win.on('closed', () => { cancelWindowDisplaySync(); win = null; });

  // --diag：启动后把"页面渲染结果(含alpha)"和窗口几何/页面状态落盘，用于无头验证
  if (BENCH) setTimeout(() => { if (win && !win.isDestroyed()) runBench(win); }, 4000);
  if (process.argv.includes('--diag')) {
    setTimeout(async () => {                       // loadURL 之后页面已就绪，直接延时跑
      if (!win || win.isDestroyed()) return;
      try {
        const st = await win.webContents.executeJavaScript(`JSON.stringify({
          state: cur, pos: petAPI.getPos(), size: petAPI.getSize(),
          inner: [innerWidth, innerHeight], vw: window.petHost ? 'host-ok' : 'no-host',
          videos: [...document.querySelectorAll('#pet video')].map(v => ({
                    f: v.currentSrc.split('/').pop(), src: v.currentSrc, rs: v.readyState, w: v.videoWidth, h: v.videoHeight,
                    tf: v.style.transform })),
          director: (window.petAPI && petAPI.director) ? petAPI.director.info() : null,
          weights: (window.petAPI && petAPI.director) ? petAPI.director.weightsAt({}) : null,
          err: window.__petError || null, initOK: !!window.__petInitOK })`);
        const b = win.getBounds();
        const al = autoLaunchInfo();
        console.log('DIAG_PAGE ' + st);
        console.log('DIAG_AUTOSTART ' + JSON.stringify(al));
        console.log('DIAG_WIN ' + JSON.stringify({ bounds: b, visible: win.isVisible(),
                  alwaysOnTop: win.isAlwaysOnTop(), opacity: win.getOpacity() }));
        require('fs').mkdirSync(path.join(__dirname, 'diag'), { recursive: true });
        require('fs').writeFileSync(path.join(__dirname, 'diag', 'report.json'),
          JSON.stringify({ page: JSON.parse(st), autostart: al, win: { bounds: win.getBounds(), visible: win.isVisible(),
            alwaysOnTop: win.isAlwaysOnTop() }, screen: screen.getPrimaryDisplay().workArea }, null, 2));
        const img = await win.webContents.capturePage();
        const png = img.toPNG();
        require('fs').mkdirSync(path.join(__dirname, 'diag'), { recursive: true });
        const out = path.join(__dirname, 'diag', 'capture.png');
        require('fs').writeFileSync(out, png);
        console.log('DIAG_CAPTURE ' + out + ' ' + img.getSize().width + 'x' + img.getSize().height);
      } catch (e) { console.log('DIAG_ERROR ' + e.message); }
    }, 3500);
  }
  return win;
}

/* ---------- CPU 基准台（--bench）----------
   分阶段测量各进程 CPU%：A 初始 / B 七段视频全解码 / C 只留当前状态 /
   D 再停掉调试FPS循环 / E 窗口隐藏（纯合成开销）。
   目的是把"为什么CPU高"落到具体进程和具体原因上，而不是猜。 ---------- */
async function runBench(win) {
  const fs = require('fs');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => win.webContents.executeJavaScript(code).catch((e) => 'ERR:' + e.message);
  const sample = () => app.getAppMetrics().map((m) => ({
    type: m.type, pid: m.pid, cpu: +((m.cpu && m.cpu.percentCPUUsage) || 0).toFixed(1),
    mem: Math.round((m.memory && m.memory.workingSetSize || 0) / 1024)
  }));
  const pageInfo = () => js(`({
    playing: Array.from(document.querySelectorAll('#pet video')).filter(v=>!v.paused).length,
    total: document.querySelectorAll('#pet video').length,
    active: (document.querySelector('#pet video.active')||{currentSrc:''}).currentSrc.split('/').pop(),
    fpsHook: !!(window.__petDebug && window.__petDebug.fpsRunning && window.__petDebug.fpsRunning()),
    decoded: Array.from(document.querySelectorAll('#pet video')).map(v=>({
      f:(v.currentSrc||'').split('/').pop(), paused:v.paused,
      n: v.webkitDecodedFrameCount || 0, w: v.videoWidth, h: v.videoHeight }))
  })`);
  const phases = [];
  async function phase(name, prep, ms) {
    if (prep) await js(prep);
    await sleep(700);
    sample();                                    // Electron 首次调用返回 0，先丢弃
    const a0 = await pageInfo();
    const t0 = Date.now();
    await sleep(ms || 8000);
    const t1 = Date.now();
    const a1 = await pageInfo();
    // 解码帧数增量 → 每个视频真实解码了几帧/秒（不受系统负载噪声影响）
    const secs = (t1 - t0) / 1000;
    const dec = a1.decoded.map((v, i) => ({
      f: v.f, w: v.w, h: v.h, paused: v.paused,
      fps: +(((v.n - (a0.decoded[i] ? a0.decoded[i].n : v.n)) / secs).toFixed(1))
    })).filter((v) => v.fps > 0.2);
    phases.push({ name, startedAt: t0, endedAt: t1, seconds: +secs.toFixed(1), cpu: sample(), info: a1,
                  decoding: dec, decodeFramesTotal: dec.reduce((s, v) => s + v.fps, 0) });
  }
  try {
    if (process.argv.includes('--benchlite')) {
      await phase('STEADY_稳态（只测当前状态）', null, 12000);
    } else {
    await phase('A_初始（只有待机在解码）', null);
    await phase('B_七段视频同时在解码（长时间使用后的样子）',
      `(()=>{document.querySelectorAll('#pet video').forEach(v=>{v.play().catch(()=>{})}); return 1})()`);
    await phase('C_只让当前状态解码（改后应达到的水平）',
      `(()=>{let n=0;document.querySelectorAll('#pet video').forEach(v=>{if(!v.classList.contains('active')&&!v.paused){v.pause();n++}}); return 'paused:'+n})()`);
    await phase('D_再停掉调试用FPS循环',
      `(()=>{if(window.__petDebug&&window.__petDebug.stopFps){window.__petDebug.stopFps();return 'stopped'} return 'no-hook'})()`);
    win.hide();
    await phase('E_窗口隐藏（只剩解码，无合成）', null, 6000);
    win.show();
    }
  } catch (e) {
    console.log('BENCH_ERROR ' + e.message);
  }
  const dir = path.join(__dirname, 'diag');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bench.json'), JSON.stringify({ when: new Date().toISOString(), phases }, null, 2));
  for (const p of phases) {
    const tot = p.cpu.reduce((a, b) => a + b.cpu, 0);
    console.log(`BENCH | ${p.name} | 播放 ${p.info.playing}/${p.info.total} | 合计 ${tot.toFixed(1)}% | ` +
      p.cpu.map((c) => `${c.type}:${c.cpu}%/${c.mem}MB`).join(' '));
  }
  console.log('BENCH_DONE ' + path.join(dir, 'bench.json'));
}

/* ---------- 开机自启（托盘开关，默认关） ----------
   便携版的 exe 路径会被用户搬到别处；path 必须指向"当前正在运行的 exe"，
   否则自启项会在下次开机指向一个已经不存在/被移走的路径。 */
function autoLaunchInfo() {
  const exe = process.execPath;
  const tempRun = /\\Temp\\|\\7z|\\AppData\\Local\\Temp/i.test(exe);   // 自解压到临时目录运行时不要设自启
  try {
    const s = app.getLoginItemSettings({ path: exe });
    return { exe, on: !!s.openAtLogin, blocked: tempRun };
  } catch (e) {
    return { exe, on: false, blocked: tempRun };
  }
}
function setAutoLaunch(on) {
  const info = autoLaunchInfo();
  if (on && info.blocked) return false;            // 从临时目录跑起来时拒绝写自启
  try {
    app.setLoginItemSettings({ openAtLogin: !!on, path: info.exe, args: [] });
    return true;
  } catch (e) { return false; }
}

/* ---------- Everything 文件搜索 ----------
   用 voidtools 官方命令行 es.exe 走 IPC 查询，**不改用户 Everything 的任何配置**。
   三个必须处理的现实问题：
   1) **输出是 GBK**（实测中文路径按 utf-8 解会炸），必须用 TextDecoder('gbk') 解码；
      Node/Electron 自带 full-icu，原生支持。
   2) **Everything 1.5 便携 alpha 版**的 IPC 窗口类带后缀 `EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)`，
      而 es.exe 默认只找不带后缀的老窗口 → 报 "Error 8: IPC window not found"。
      所以先探测实例名（''=普通安装版 / '1.5a' / '1.5' / '1.4'），探测结果记进状态文件，
      下次启动直接用，不再重复试。
   3) es.exe 失败时**仍然打印到 stdout**（如 "Error 8: ..."）且退出码为 0，必须按内容判错。
*/
const ES_INSTANCES = ['', '1.5a', '1.5', '1.4'];
let esInstance = undefined;                     // undefined=还没探测；''=默认实例

function esPath() {
  const cands = [
    path.join(__dirname, 'assets', 'es.exe'),                       // 随程序附带
    path.join(process.env.LOCALAPPDATA || '', 'Everything', 'es.exe'),
    'C:\\Program Files\\Everything\\es.exe',
    'C:\\Program Files (x86)\\Everything\\es.exe'
  ];
  return cands.find((p) => { try { return p && fs.existsSync(p); } catch (e) { return false; } }) || '';
}

function instanceArgs(name) {
  return name ? ['-instance', name] : [];
}

function runEs(args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const es = esPath();
    if (!es) return resolve({ ok: false, error: 'es.exe 未找到', stdout: '' });
    execFile(es, args, { windowsHide: true, encoding: 'buffer', timeout: timeoutMs,
                         maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const dec = (b) => {
          if (!b) return '';
          try { return new TextDecoder('gbk').decode(b); } catch (e) { return Buffer.from(b).toString('utf8'); }
        };
        // 实测（Everything 未运行时）：es.exe 退出码 8、错误写 **stderr**、stdout 只剩 39 字节的 CSV 表头
        // —— 只按 stdout 判错会把"Everything 没开"误报成"查询成功、没有结果"。所以两边都收。
        const errOut = dec(stderr);
        if (err && !stdout) {
          const msg = err.killed ? '查询超时' : (errOut.trim() || err.message || 'es.exe 执行失败');
          return resolve({ ok: false, error: msg, stdout: '', stderr: errOut });
        }
        resolve({ ok: true, stdout: dec(stdout), stderr: errOut, code: err ? (err.code || 1) : 0 });
      });
  });
}

/* CSV：es.exe 对含空格/逗号的路径会加引号，引号内用 "" 转义（标准 CSV） */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { inQ = false; } }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

async function detectEsInstance(force) {
  if (esInstance !== undefined && !force) return esInstance;
  for (const c of esInstanceCands()) {
    const r = await runEs(instanceArgs(c).concat(['-n', '1', '*']), 6000);
    if (r.ok && r.stdout.trim() && !/^Error\s/i.test(r.stdout.trim())) {
      rememberEsInstance(c);
      return c;
    }
  }
  esInstance = '';
  return '';
}

async function searchEverything(query, limit) {
  const q = String(query == null ? '' : query).replace(/[\r\n\t\0]/g, ' ').trim();
  const n = Math.max(1, Math.min(200, parseInt(limit, 10) || 30));
  if (!q) return { ok: true, results: [], instance: esInstance || '', empty: true };
  if (!esPath()) return { ok: false, error: 'NO_ES', results: [] };
  const inst = await detectEsInstance();
  const args = instanceArgs(inst).concat([
    '-csv', '-full-path-and-name', '-extension', '-size', '-date-modified',
    '-date-format', '1', '-size-format', '0', '-n', String(n), q
  ]);
  const r = await runEs(args, 10000);
  if (!r.ok) return { ok: false, error: r.error, results: [] };
  const lines = r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  // 错误可能出现在 stdout（历史行为）**或** stderr（实测 Everything 未运行时就在 stderr）
  const errLine = lines.find((l) => /^Error\s+\d+/i.test(l))
               || String(r.stderr || '').split('\n').map((s) => s.trim()).find((l) => /^Error\s+\d+/i.test(l))
               || '';
  if (errLine) {
    const friendly = /IPC window not found|not running/i.test(errLine)
      ? '未检测到 Everything（请先启动 Everything 后重试）' : errLine;
    return { ok: false, error: friendly, detail: errLine, instance: inst, results: [] };
  }
  // 有错误退出码但连错误行都没给（stdout 只有表头）→ 同样按"没连上"处理，别谎报"没有结果"
  if (r.code && r.code !== 0 && lines.length <= 1) {
    return { ok: false, error: '未检测到 Everything（请先启动 Everything 后重试）',
             detail: 'exit=' + r.code, instance: inst, results: [] };
  }
  const rows = parseCsv(r.stdout).filter((c) => c.length >= 2);
  const results = rows.slice(1).map((c) => {
    const p = c[0];
    return { path: p, name: p.split(/[\\/]/).pop() || p, ext: c[1] || '',
             size: parseInt(c[2], 10) || 0, mtime: c[3] || '' };
  }).filter((v) => v.path);
  return { ok: true, instance: inst, results, total: results.length };
}

/* ---------- 环境自检 + 一键部署（Everything / DeepSeek Harness）----------
   设计取舍：
     · **启动时只做"快检"**：不联网、不扫盘，Everything 只探一次运行状态（≤2.5 秒预算），
       harness 只查「仓库路径 → 关键文件 → 工具链版本」；慢动作（下载/克隆/装依赖）一律等用户点了才做。
     · 部署任务全在主进程跑，日志与进度用 IPC 推给向导面板，每个任务可取消（Windows 上杀进程树）。
     · 第三方程序只从**官方源**下载，且先校验官方 sha256 再解压；不随包分发第三方二进制。
   ===================================================================== */
const HARNESS_REPO_URL = 'https://github.com/deepseek-ai/deepseek-harness';
const HARNESS_CLONE_URL = process.env.PET_HARNESS_CLONE_URL || HARNESS_REPO_URL;   // 验收时可指向小仓库
const NPM_MIRROR = 'https://registry.npmmirror.com';
const EVERYTHING_PAGE = 'https://www.voidtools.com/zh-cn/downloads/';
const EVERYTHING_FALLBACK_ZIP = 'https://www.voidtools.com/Everything-1.5.0.1423b.x64.zip';

/** PATH 上的同名候选：纯 JS 查文件，不起进程。
    （旧版每次自检起 12 个 where.exe + 若干 `--version`，全是 spawnSync，实测主线程同步卡 ~1.3s，
      且 envCheck 里跑两遍 → 开机桌宠冻住 ~1.25s。）
    顺序与旧版一致：按扩展名 .cmd → .exe → .bat 排，同扩展名内按 PATH 顺序；
    Windows 上无扩展名的 sh 脚本 Node 跑不了，直接不收。 */
function exeCandidates(name) {
  const dirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter)
    .map((s) => s.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat'] : [''];
  const out = [], seen = new Set();
  for (const ext of exts) for (const d of dirs) {
    const p = path.join(d, name + ext);
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    try { if (fs.statSync(p).isFile()) out.push(p); } catch (e) { /* 不在这个目录 */ }
  }
  return out;
}
/** 异步跑一次 `<exe> --version`（不阻塞主线程） */
function tryRun(exe, args) {
  return new Promise((resolve) => {
    const isShell = /\.(cmd|bat)$/i.test(exe);
    try {
      execFile(isShell ? '"' + exe + '"' : exe, args, { encoding: 'utf8', timeout: 8000, windowsHide: true, shell: isShell },
        (err, so, se) => {
          const out = (String(so || '') + String(se || '')).trim().split(/\r?\n/)[0] || '';
          resolve({ ok: !err, out: out.trim() });
        });
    } catch (e) { resolve({ ok: false, out: '' }); }
  });
}
/** 逐个候选真跑一次 --version，取第一个能跑通的（避免选到跑不起来的 shim） */
async function toolVer(name, args) {
  const a = args || ['--version'];
  for (const p of exeCandidates(name)) {
    const r = await tryRun(p, a);
    if (r.ok) return { ok: true, version: r.out, path: p };
  }
  return { ok: false, version: '', path: '' };
}
function semverCmp(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
/* 工具链版本：三个 `--version` 并行、异步，结果缓存 TOOLS_TTL_MS（打开向导/点重新检测不会每次都重起进程）。
   部署前传 force=true 必须现查（用户可能刚装好 pnpm）。 */
const TOOLS_TTL_MS = 5 * 60 * 1000;
let toolsCache = null, toolsCacheAt = 0, toolsInflight = null;
async function envTools(force) {
  if (!force && toolsCache && Date.now() - toolsCacheAt < TOOLS_TTL_MS) return toolsCache;
  if (toolsInflight) return toolsInflight;
  toolsInflight = (async () => {
    const tidy = (v) => String(v || '').replace(/^git version\s*/i, '').replace(/^v(?=\d)/, '');
    const [git, node, pnpm] = await Promise.all([toolVer('git'), toolVer('node'), toolVer('pnpm')]);
    git.version = tidy(git.version);
    const t = { git, node, pnpm };
    // Electron 自带的 node 也能跑 harness（chat 用它兜底），但装依赖需要真正的 node/pnpm
    t.electronNode = { ok: true, version: 'v' + process.versions.node, path: '(Electron 自带)' };
    t.nodeOk = !!t.node.ok && supportsHarnessNode(t.node.version);
    t.pnpmOk = !!t.pnpm.ok;
    if (t.nodeOk) nodeResolved = t.node.path;          // 顺手喂给 resolveNode()，聊天冷启动不用再同步探一次
    toolsCache = t; toolsCacheAt = Date.now();
    return t;
  })();
  try { return await toolsInflight; } finally { toolsInflight = null; }
}
function effectiveHarnessRepo(cfg = loadCfg(), state = loadState()) {
  return inspectRepo(cfg.harness.repo || state.harnessRepo || detectRepo());
}
/** tools 由调用方传入：快检（开机）不需要工具链，传 null 就不起任何子进程 */
function envHarnessStatus(tools) {
  const { loader, ...check } = effectiveHarnessRepo();
  return { id: 'harness', name: 'DeepSeek Harness（聊天用）', ...check,
    tools: tools || null, fix: check.status === 'ok' ? '' : 'harness' };
}
/** 在常见位置找一份已经存在的 Everything.exe（用户自己下载/装过的都算） */
function findExistingEverything() {
  const home = app.getPath('home');
  const direct = [
    (loadCfg().everything || {}).exe,
    path.join(process.env.LOCALAPPDATA || '', 'Everything', 'Everything.exe'),
    'C:\\Program Files\\Everything\\Everything.exe',
    'C:\\Program Files (x86)\\Everything\\Everything.exe',
    path.join(home, 'Everything', 'Everything.exe'),
  ].filter(Boolean);
  for (const p of direct) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  // 再扫一层很常见的"下载/桌面里解压出来的目录"：<家>\Downloads\Everything-1.5.0.1408a.x64\Everything.exe 这种
  for (const dir of ['Downloads', 'Desktop', 'Documents']) {
    let ents = [];
    try { ents = fs.readdirSync(path.join(home, dir), { withFileTypes: true }); } catch (e) { continue; }
    for (const e of ents) {
      if (!e.isDirectory() || !/^everything/i.test(e.name)) continue;
      const hit = findFile(path.join(home, dir, e.name), 'Everything.exe', 2);
      if (hit) return hit;
    }
  }
  return '';
}
async function envEverythingStatus(quick) {
  const cfg = loadCfg();
  const es = esPath();
  const deployed = (cfg.everything && cfg.everything.exe) || '';
  const existing = findExistingEverything();
  const p = quick ? await quickEsInstance() : await probeEsInstance();
  const esMissing = !es;
  return { id: 'everything', name: 'Everything（文件搜索用）', status: esMissing ? 'missing-es' : (p.running ? 'ok' : 'missing'),
           running: p.running,
           detail: esMissing ? '程序自带的 es.exe 不见了（重装或重新解压安装包）'
                 : p.running ? ('Everything 正在运行' + (p.instance ? '（实例 ' + p.instance + '）' : '（默认实例）'))
                             : (existing ? 'Everything 没有在运行，但检测到你机器上已经有一份' : 'Everything 没有在运行（文件搜索会提示未检测到）'),
           esExe: es, esExeOk: !esMissing, instance: p.instance || '',
           deployedExe: deployed, deployedOk: !!deployed && fs.existsSync(deployed),
           foundExe: existing, foundIsDeployed: !!(existing && deployed && existing === deployed),
           autoLaunch: everythingAutoLaunchOn(cfg), autoLaunchExe: autoLaunchExe(cfg),
           fix: (p.running && !esMissing) ? '' : 'everything' };
}
/** 从 Everything.exe 同目录的配置文件名推实例名：便携 1.5 alpha 是 Everything-1.5a.ini → 实例「1.5a」。
    这样不用挨个盲试，第一下就能连上。 */
function instanceFromExe(exe) {
  if (!exe) return null;
  try {
    for (const n of fs.readdirSync(path.dirname(exe))) {
      const m = /^Everything-(.+?)\.ini$/i.exec(n);
      if (m && !/backup/i.test(m[1])) return m[1];
    }
    if (fs.existsSync(path.join(path.dirname(exe), 'Everything.ini'))) return '';
  } catch (e) { /* 目录读不了 */ }
  return null;
}
/** 实例名候选顺序：上次连上的 → 已记住那份 exe 推出来的 → 默认 → 其余常见名 */
function esInstanceCands() {
  const cands = [];
  const push = (c) => { if (typeof c === 'string' && !cands.includes(c)) cands.push(c); };
  push(loadState().esInstance);
  push(instanceFromExe(autoLaunchExe()));
  for (const c of ES_INSTANCES) push(c);
  return cands;
}
/** 快检 Everything：只试两个实例名（已记住的 + 推出来的/默认），预算 ~2.5 秒/次 —— 启动时不要卡住 */
async function quickEsInstance() { return probeEsInstance(2, 2500); }
async function probeEsInstance(maxTries, timeoutMs) {
  const cands = esInstanceCands();
  for (const c of cands.slice(0, maxTries || cands.length)) {
    if (!esPath()) break;
    const r = await runEs(instanceArgs(c).concat(['-n', '1', '*']), timeoutMs || 6000);
    const out = String(r.stdout || '').trim();
    const errLine = String(r.stderr || '').split(/\r?\n/).map((s) => s.trim()).find((l) => /^Error\s+\d+/i.test(l)) || '';
    if (r.ok && out && !errLine && !/^Error\s+\d+/i.test(out)) {
      rememberEsInstance(c);                 // 连上了就记住（旧版只有搜索路径会记，自检连上也不记 → 每次都从头试）
      return { running: true, instance: c };
    }
  }
  return { running: false, instance: '' };
}
function rememberEsInstance(c) {
  esInstance = c;
  const st = loadState();
  if (st.esInstance !== c) saveState(Object.assign(st, { esInstance: c }));
}

/* ---------- 开机自动适配 Everything ----------
   现象（用户实测）：便携版 Everything 不随系统启动，桌宠开机自检发现它没在跑只会弹向导，
   要手点「用检测到的这份启动」；第二天开机又得点一次。
   做法：用户**点过一次启动/部署过**的那份 exe（记在 settings.json 的 everything.exe）视为已授权，
   以后开机发现 Everything 没在跑就用 `-startup`（后台运行、不弹主窗口）自动拉起，再异步轮询直到 IPC 窗口就绪。
   只会启动用户自己点过的那一份，不会去拉起扫描到的陌生 exe；可在自检向导里关掉。 */
function everythingAutoLaunchOn(cfg = loadCfg()) { return cfg.everything.autoLaunch !== false; }
function autoLaunchExe(cfg = loadCfg()) {
  const exe = (cfg.everything && cfg.everything.exe) || '';
  try { return exe && fs.statSync(exe).isFile() ? exe : ''; } catch (e) { return ''; }
}
function launchEverythingExe(exe, background) {
  const args = background ? ['-startup'] : [];
  const child = require('node:child_process').spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: !!background });
  child.on('error', () => {});
  child.unref();
  return child;
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
/** 等 Everything 的 IPC 窗口出现（数据库载入要几秒）；全程异步，每轮 ~1s */
async function waitEverythingReady(maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (maxMs || 20000)) {
    const p = await probeEsInstance(3, 2000);
    if (p.running) return Object.assign({ waitedMs: Date.now() - t0 }, p);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { running: false, instance: '', waitedMs: Date.now() - t0 };
}
async function autoAdaptEverything() {
  const cfg = loadCfg();
  if (!everythingAutoLaunchOn(cfg)) return { tried: false, reason: 'disabled' };
  const exe = autoLaunchExe(cfg);
  if (!exe) return { tried: false, reason: 'no-remembered-exe' };
  if (!esPath()) return { tried: false, reason: 'no-es' };
  let child = null;
  try { child = launchEverythingExe(exe, true); } catch (e) { return { tried: true, ok: false, exe, error: (e && e.message) || String(e) }; }
  let r = await waitEverythingReady(25000);
  let retried = false;
  /* 偶发（实测 1/8）：新进程只建了 EVERYTHING_DUMMY 窗口、IPC 窗口一直不出来，停在 ~40MB 不动。
     只处理**我们自己刚拉起的那个 pid**：还活着却没连上 → 结束它再拉一次。用户自己开的进程不碰。 */
  if (!r.running && child && child.pid && pidAlive(child.pid)) {
    retried = true;
    try { require('node:child_process').execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch (e) {}
    await new Promise((res) => setTimeout(res, 1500));
    try { launchEverythingExe(exe, true); } catch (e) {}
    r = await waitEverythingReady(30000);
  }
  return { tried: true, ok: r.running, exe, instance: r.instance, waitedMs: r.waitedMs, retried };
}
async function envCheck(opts) {
  const quick = !opts || opts.quick !== false;
  // 快检不查工具链（git/node/pnpm 版本只有向导里要显示，开机不需要）；全检时与 Everything 探测并行
  const [tools, ev] = await Promise.all([quick ? null : envTools(!!(opts && opts.forceTools)), envEverythingStatus(quick)]);
  const items = [envHarnessStatus(tools), ev];
  return {
    ok: true, version: APP_VERSION, quick,
    items,
    tools,
    noAsk: !!(loadCfgRaw().envNoAsk),
    allOk: items.every((i) => i.status === 'ok'),
  };
}

/** 开机自检 + 自动适配（全程异步，不碰工具链、不起同步子进程）：
    快检 → Everything 没在跑且用户启动过某一份 → 后台自动拉起并等它就绪 → 仍有缺项才弹向导。
    opts.openWizard(r)：要弹向导时调用（测试里换成记录，不真弹）。 */
async function startupEnvRoutine(opts) {
  const o = opts || {};
  let r = await envCheck({ quick: true });
  const out = { first: r.items.map((i) => [i.id, i.status]) };
  const ev = r.items.find((i) => i.id === 'everything');
  if (ev && ev.status === 'missing') {
    out.autoEverything = await autoAdaptEverything();
    if (out.autoEverything.ok) r = await envCheck({ quick: true });
  }
  out.final = r.items.map((i) => [i.id, i.status]);
  out.allOk = r.allOk;
  out.wizard = !r.allOk && !r.noAsk;
  if (out.wizard && o.openWizard) o.openWizard(r);
  return out;
}

/* ---------- 部署任务（长跑 + 进度 + 可取消）---------- */
const envJobs = { everything: null, harness: null };
function envJobSend(id, kind, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('env:log', Object.assign({ id, kind, at: Date.now() }, payload));
}
function envLog(id, line) {
  const s = String(line == null ? '' : line).replace(/\s+$/, '');
  if (!s) return;
  if (process.argv.some((a) => a.startsWith('--envdeploy='))) console.log('[env] ' + s);   // 非交互部署时把日志打到 stdout
  envJobSend(id, 'log', { line: s.slice(0, 500) });
}
function cancelEnvJob(id) {
  const j = envJobs[id];
  if (!j || !j.child || j.child.exitCode !== null) return { ok: false, error: '没有正在进行的任务' };
  try {
    if (process.platform === 'win32') require('node:child_process').execFile('taskkill', ['/PID', String(j.child.pid), '/T', '/F'], () => {});
    else j.child.kill('SIGKILL');
  } catch (e) {}
  envLog(id, '（已取消）');
  return { ok: true };
}
function spawnJob(id, exe, args, opts) {
  return new Promise((resolve) => {
    const o = Object.assign({ windowsHide: true, env: process.env, shell: /\.(cmd|bat)$/i.test(exe) }, opts || {});
    const child = require('node:child_process').spawn(exe, args, o);
    envJobs[id] = { child, startedAt: Date.now() };
    const onData = (buf) => String(buf).split(/\r?\n/).forEach((l) => envLog(id, l));
    if (child.stdout) child.stdout.on('data', onData);
    if (child.stderr) child.stderr.on('data', onData);
    child.on('error', (e) => { envJobs[id] = null; resolve({ ok: false, code: -1, error: (e && e.message) || String(e) }); });
    child.on('close', (code) => { envJobs[id] = null; resolve({ ok: code === 0, code }); });
  });
}
function netGet(url, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = net.request({ method: 'GET', url, redirect: 'follow' });
      const timer = setTimeout(() => { try { req.abort(); } catch (e) {} fin({ ok: false, error: '超时' }); }, timeoutMs || 20000);
      req.on('response', (res) => {
        if (res.statusCode !== 200) { clearTimeout(timer); fin({ ok: false, error: 'HTTP ' + res.statusCode }); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { clearTimeout(timer); fin({ ok: true, body: Buffer.concat(chunks).toString('utf8') }); });
        res.on('error', (e) => { clearTimeout(timer); fin({ ok: false, error: (e && e.message) || String(e) }); });
      });
      req.on('error', (e) => { clearTimeout(timer); fin({ ok: false, error: (e && e.message) || String(e) }); });
      req.end();
    } catch (e) { fin({ ok: false, error: (e && e.message) || String(e) }); }
  });
}
function netDownload(url, dest, id, phase, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = net.request({ method: 'GET', url, redirect: 'follow' });
      const timer = setTimeout(() => { try { req.abort(); } catch (e) {} fin({ ok: false, error: '下载超时' }); }, timeoutMs || 300000);
      req.on('response', (res) => {
        if (res.statusCode !== 200) { clearTimeout(timer); fin({ ok: false, error: 'HTTP ' + res.statusCode }); return; }
        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let got = 0, lastPct = -1;
        const fh = fs.createWriteStream(dest);
        res.on('data', (c) => {
          got += c.length; fh.write(c);
          const pct = total ? Math.floor(got * 100 / total) : 0;
          if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; envJobSend(id, 'progress', { phase, got, total, pct }); }
        });
        res.on('end', () => fh.end(() => { clearTimeout(timer); fin({ ok: true, bytes: got }); }));
        res.on('error', (e) => { clearTimeout(timer); fin({ ok: false, error: (e && e.message) || String(e) }); });
      });
      req.on('error', (e) => { clearTimeout(timer); fin({ ok: false, error: (e && e.message) || String(e) }); });
      req.end();
    } catch (e) { fin({ ok: false, error: (e && e.message) || String(e) }); }
  });
}
function sha256File(p) {
  return new Promise((resolve) => {
    try {
      const h = crypto.createHash('sha256');
      const s = fs.createReadStream(p);
      s.on('data', (d) => h.update(d));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', () => resolve(''));
    } catch (e) { resolve(''); }
  });
}
/** 从官方下载页解析最新的 x64 便携版 zip 直链（失败退回内置的已知版本） */
async function resolveEverythingZip() {
  const r = await netGet(EVERYTHING_PAGE, 15000);
  if (r.ok) {
    const hits = [];
    const re = /href="\/?(Everything-([0-9][^"\/]*?)\.x64\.zip)"/g;
    let m;
    while ((m = re.exec(r.body))) hits.push({ file: m[1], ver: m[2] });
    if (hits.length) {
      hits.sort((a, b) => {
        const ab = /b$/i.test(a.ver) ? 1 : 0, bb = /b$/i.test(b.ver) ? 1 : 0;   // 1.5 测试版优先（有 alpha 通道支持）
        if (ab !== bb) return bb - ab;
        return semverCmp(b.ver, a.ver);
      });
      return { ok: true, url: 'https://www.voidtools.com/' + hits[0].file, ver: hits[0].ver, from: '官方下载页' };
    }
  }
  return { ok: true, url: EVERYTHING_FALLBACK_ZIP,
           ver: (EVERYTHING_FALLBACK_ZIP.match(/Everything-([0-9.]+[a-z]?)\.x64\.zip$/) || [])[1] || '1.5',
           from: '内置已知版本（下载页解析失败）' };
}
  /* 桌面页启动时拉一次：胶囊开着就把旧的浮动小窗收起来 */
  ipcMain.handle('island:panels-state', () => { try { return !!island.cfg().enabled; } catch (e) { return false; } });
ipcMain.handle('env:check', async (_e, opts) => envCheck(opts));
ipcMain.handle('env:pickDir', async (_e, o) => {
  const home = app.getPath('home');
  const opts = { title: (o && o.title) || '选择目录', properties: ['openDirectory'], buttonLabel: '用这个目录',
                 defaultPath: (o && o.defaultPath) || (o && o.sub ? path.join(home, o.sub) : home) };
  let r = null;
  try { r = (win && !win.isDestroyed()) ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts); }
  catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  if (!r || r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, path: r.filePaths[0] };
});
ipcMain.handle('env:dismiss', (_e, on) => {
  const cur = loadCfgRaw(); cur.envNoAsk = !!on;
  try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, noAsk: !!on };
});
ipcMain.handle('env:cancel', (_e, id) => cancelEnvJob(id));
ipcMain.handle('env:everythingAuto', (_e, on) => {
  const cur = loadCfgRaw();
  cur.everything = Object.assign({}, cur.everything || {}, { autoLaunch: !!on });
  try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, autoLaunch: !!on };
});
ipcMain.handle('env:launchEverything', async (_e, explicitExe) => {
  let exe = typeof explicitExe === 'string' && explicitExe ? explicitExe : ((loadCfg().everything || {}).exe || '');
  if (!exe || !fs.existsSync(exe)) exe = findExistingEverything();
  if (!exe || !fs.existsSync(exe)) return { ok: false, error: '没有可启动的 Everything（先部署一份，或自己下载后告诉我路径）' };
  try { launchEverythingExe(exe, false); }
  catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  const cur = loadCfgRaw();                                   // 记住这份：以后开机自动用它后台拉起（autoAdaptEverything）
  if (!cur.everything || cur.everything.exe !== exe) {
    cur.everything = Object.assign({ dir: path.dirname(exe), ver: '' }, cur.everything || {}, { exe });
    try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) {}
  }
  return { ok: true, exe };
});
ipcMain.handle('env:openUrl', (_e, url) => { try { shell.openExternal(String(url)); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } });

ipcMain.handle('env:deployEverything', (_e, o) => deployEverything((o && o.dir) || ''));
async function deployEverything(dir) {
  const id = 'everything';
  if (envJobs[id]) return { ok: false, error: '已有部署任务在进行' };
  if (!dir) return { ok: false, error: '没有指定部署目录' };
  try {
    fs.mkdirSync(dir, { recursive: true });
    envJobSend(id, 'phase', { phase: 'resolve', text: '查询官方最新便携版…' });
    const pick = await resolveEverythingZip();
    envLog(id, '下载源：' + pick.url + (pick.ver ? '（版本 ' + pick.ver + '）' : '') + ' — ' + pick.from);
    const zipPath = path.join(app.getPath('temp'), 'pet-everything-' + Date.now() + '.zip');
    envJobSend(id, 'phase', { phase: 'download', text: '正在下载（走系统代理）…' });
    const dl = await netDownload(pick.url, zipPath, id, 'download');
    if (!dl.ok) { envLog(id, '下载失败：' + dl.error); return { ok: false, error: '下载失败：' + dl.error + '\n（可到 ' + EVERYTHING_PAGE + ' 手动下载）' }; }
    envLog(id, '下载完成：' + Math.round(dl.bytes / 1024) + ' KB');
    // 官方 sha256 校验（官方校验文件是一份"多文件清单"，要按我们下载的那个 zip 名去取对应行）
    envJobSend(id, 'phase', { phase: 'verify', text: '校验官方 SHA256…' });
    const zipName = pick.url.split('/').pop();
    const shaUrl = pick.url.replace(/\.[^./]*\.zip$/, '.sha256').replace(/\.zip$/, '.sha256');
    const shaRes = await netGet(shaUrl, 15000);
    const actual = await sha256File(zipPath);
    if (shaRes.ok) {
      let want = '';
      for (const line of String(shaRes.body || '').split(/\r?\n/)) {
        const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
        if (m && m[2].trim().toLowerCase() === zipName.toLowerCase()) { want = m[1]; break; }
      }
      if (!want) envLog(id, '官方校验清单里没有 ' + zipName + ' 这一行 → 跳过校验（清单共 ' + String(shaRes.body || '').split(/\r?\n/).filter(Boolean).length + ' 项）');
      else if (want.toLowerCase() !== actual.toLowerCase()) {
        try { fs.unlinkSync(zipPath); } catch (e) {}
        envLog(id, 'SHA256 不匹配：期望 ' + want.slice(0, 16) + '… 实际 ' + actual.slice(0, 16) + '…');
        return { ok: false, error: 'SHA256 校验失败，已删除下载文件（可能存在篡改或下载不完整）' };
      } else envLog(id, 'SHA256 校验通过（对照官方清单 ' + zipName + '）：' + actual.slice(0, 16) + '…');
    } else envLog(id, '取不到官方校验清单（' + shaRes.error + '）→ 跳过校验，仅校验 ZIP 能解开');
    envJobSend(id, 'phase', { phase: 'extract', text: '解压到指定目录…' });
    const ex = await extractZip(id, zipPath, dir);
    if (!ex.ok) { envLog(id, '解压失败（' + ex.via + '）'); return { ok: false, error: '解压失败（' + ex.via + '）' }; }
    envLog(id, '解压完成（' + ex.via + '）');
    const exePath = findFile(dir, 'Everything.exe', 3);
    if (!exePath) { envLog(id, '解压完成但没找到 Everything.exe'); return { ok: false, error: '解压后没找到 Everything.exe' }; }
    const cur = loadCfgRaw();
    cur.everything = Object.assign({}, cur.everything || {}, { dir, exe: exePath, ver: pick.ver, at: new Date().toISOString() });
    try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) {}
    envLog(id, '已部署：' + exePath);
    envJobSend(id, 'phase', { phase: 'launch', text: '启动 Everything…' });
    try { launchEverythingExe(exePath, false); }
    catch (e) { envLog(id, '启动失败：' + (e && e.message)); }
    try { fs.unlinkSync(zipPath); } catch (e) {}
    const st = await envEverythingStatus(false);
    return { ok: true, dir, exe: exePath, ver: pick.ver, status: st };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}
/** 解压 zip：优先 Windows 自带的 bsdtar（System32\tar.exe，能正确处理 C:\ 路径——
    注意 PATH 里的 git-bash /usr/bin/tar 是 MSYS 版，会把 C:\ 当远程主机而失败）；退路是 PowerShell Expand-Archive。*/
async function extractZip(id, zipPath, dir) {
  const sys = process.env.SystemRoot || 'C:\\Windows';
  const tar = path.join(sys, 'System32', 'tar.exe');
  if (fs.existsSync(tar)) {
    const r = await spawnJob(id, tar, ['-xf', zipPath, '-C', dir]);
    if (r.ok) return { ok: true, via: 'System32\\tar.exe' };
    envLog(id, 'tar 退出码 ' + r.code + ' → 改用 PowerShell Expand-Archive');
  }
  const ps = path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const exe = fs.existsSync(ps) ? ps : 'powershell.exe';
  const r2 = await spawnJob(id, exe, ['-NoProfile', '-NonInteractive', '-Command',
    'Expand-Archive -LiteralPath "' + zipPath + '" -DestinationPath "' + dir + '" -Force']);
  return { ok: r2.ok, via: 'Expand-Archive' };
}
function findFile(root, name, maxDepth, depth) {
  depth = depth || 0;
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return ''; }
  for (const e of ents) {
    const p = path.join(root, e.name);
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  if (depth >= maxDepth) return '';
  for (const e of ents) if (e.isDirectory()) { const r = findFile(path.join(root, e.name), name, maxDepth, depth + 1); if (r) return r; }
  return '';
}
ipcMain.handle('env:deployHarness', (_e, o) => deployHarness((o && o.dir) || '', !(o && o.useMirror === false)));
async function deployHarness(dir, useMirror) {
  const id = 'harness';
  if (envJobs[id]) return { ok: false, error: '已有部署任务在进行' };
  if (!dir) return { ok: false, error: '没有指定部署目录' };
  const t = await envTools(true);                  // 部署前必须现查：用户可能刚装好 pnpm/git
  envLog(id, '工具链：git ' + (t.git.version || '缺失') + ' / node ' + (t.node.version || '缺失') + ' / pnpm ' + (t.pnpm.version || '缺失'));
  if (!isRepoDir(dir) && !t.git.ok) return { ok: false, error: '本机没有 git：请先安装 Git（https://git-scm.com/download/win）或用「浏览…」指定已有的 harness 仓库' };
  if (!t.nodeOk || !t.pnpmOk) return { ok: false, error: '安装依赖需要 Node.js 22.19+（22.x）或 24+，以及可用的 pnpm；请安装后重试' };
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const already = isRepoDir(dir);
    if (!already) {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) return { ok: false, error: '目标目录不是空的，也不是 harness 仓库：' + dir + '\n请换一个空目录，或用「浏览…」指定已有的仓库' };
      envJobSend(id, 'phase', { phase: 'clone', text: '克隆仓库（浅克隆，只取最新一版）…' });
      envLog(id, 'git clone ' + HARNESS_CLONE_URL + ' → ' + dir);
      const c = await spawnJob(id, t.git.path || 'git', ['clone', '--depth', '1', HARNESS_CLONE_URL, dir], { cwd: path.dirname(dir) });
      if (!c.ok) { envLog(id, '克隆失败（退出码 ' + c.code + '）。若在国内网络，可能需要代理；也可以手动克隆后点「浏览…」指定。'); return { ok: false, error: '克隆失败（退出码 ' + c.code + '）' }; }
    } else envLog(id, '目录里已经是 harness 仓库，跳过克隆：' + dir);
    envJobSend(id, 'phase', { phase: 'install', text: '安装依赖（pnpm install，约 1.8GB / 数分钟）…' });
    const pnpm = t.pnpm.path || exeCandidates('pnpm')[0] || 'pnpm';
    if (!t.pnpm.ok) envLog(id, '警告：没探测到可用的 pnpm，仍尝试直接调用（多半会失败）');
    const args = ['install'];
    if (useMirror) args.push('--registry', NPM_MIRROR);
    envLog(id, '在 ' + dir + ' 执行：pnpm ' + args.join(' '));
    const ins = await spawnJob(id, pnpm, args, { cwd: dir });
    if (!ins.ok) { envLog(id, '依赖安装失败（退出码 ' + ins.code + '）'); return { ok: false, error: '依赖安装失败（退出码 ' + ins.code + '）；可到该目录手动执行 pnpm install 看完整报错' }; }
    const okBin = fs.existsSync(path.join(dir, 'apps', 'cli', 'src', 'bin.ts'));
    const okTsx = fs.existsSync(path.join(dir, 'node_modules', 'tsx'));
    if (!okBin || !okTsx) { envLog(id, '装完了但校验没过：bin.ts=' + okBin + ' tsx=' + okTsx); return { ok: false, error: '安装完成但校验未通过（缺 bin.ts 或 tsx）' }; }
    const cur = loadCfgRaw();
    cur.harness = Object.assign({}, cur.harness || {}, { repo: dir });
    try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) { return { ok: false, error: '依赖已安装，但保存仓库设置失败：' + e.message }; }
    if (harness) { try { harness.kill(); } catch (e) {} harness = null; }
    envLog(id, '部署完成，已写入设置：harnessRepo = ' + dir);
    return { ok: true, dir, checked: { bin: okBin, tsx: okTsx } };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
}

/* ---------- 设置（DeepSeek API / 网址 / Harness 路径）----------
   - key **只存本机**，默认用 Electron safeStorage（Windows 上是 DPAPI，按当前用户加密）加密后落盘；
     取不到加密能力时退化为明文并在界面上明确提示。
   - 运行时通过**环境变量**拿到 key 与网址（harness 的凭据优先级：继承环境 > $DSH_HOME/.credentials.yaml），
     所以既不需要改用户 harness 配置，也不会把 key 写进任何随包分发的文件。 */
const CFG_FILE = path.join(app.getPath('userData'), 'settings.json');
const CFG_DEFAULTS = {
  deepseek: { baseUrl: 'https://api.deepseek.com', model: '', provider: '' },
  harness: { repo: '', profile: 'headless', cwd: '', maxTokens: 8192 },
  // 对话后端：harness = DeepSeek Harness（能用工具）；api = 直连 OpenAI/Anthropic 兼容接口（纯聊天，适合角色扮演）
  chat: { backend: 'harness', protocol: 'openai', baseUrl: '', model: '', temperature: '', maxTokens: 2048, historyTurns: 12, userName: '', personaMaxChars: 6000 },
  everything: { dir: '', exe: '', ver: '' },
};

function loadCfgRaw() {
  try { return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch (e) { return {}; }
}
function loadCfg() {
  const raw = loadCfgRaw();
  return {
    deepseek: Object.assign({}, CFG_DEFAULTS.deepseek, raw.deepseek || {}),
    harness: Object.assign({}, CFG_DEFAULTS.harness, raw.harness || {}),
    chat: Object.assign({}, CFG_DEFAULTS.chat, raw.chat || {}),
    _chatKeyEnc: (raw.chat && raw.chat.apiKeyEnc) || '',
    _chatKeyPlain: (raw.chat && raw.chat.apiKey) || '',
    everything: Object.assign({}, CFG_DEFAULTS.everything, raw.everything || {}),
    envNoAsk: !!raw.envNoAsk,
    _keyEnc: (raw.deepseek && raw.deepseek.apiKeyEnc) || '',
    _keyPlain: (raw.deepseek && raw.deepseek.apiKey) || '',
  };
}
function apiKeyPlain() {
  const c = loadCfg();
  if (c._keyPlain) return c._keyPlain;                     // 退化模式（明文）
  if (!c._keyEnc) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(c._keyEnc, 'base64'));
  } catch (e) { console.log('KEY_DECRYPT_FAIL ' + e.message); }
  return '';
}
function chatKeyPlain() {
  const c = loadCfg();
  if (c._chatKeyPlain) return c._chatKeyPlain;
  if (!c._chatKeyEnc) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(c._chatKeyEnc, 'base64'));
  } catch (e) { console.log('CHAT_KEY_DECRYPT_FAIL ' + e.message); }
  return '';
}
function encKeyInto(obj, v) {             // 把明文 key 加密写进 obj.apiKeyEnc（系统不支持加密时退化为明文 apiKey）
  delete obj.apiKeyEnc; delete obj.apiKey;
  if (!v) return;
  try {
    if (safeStorage.isEncryptionAvailable()) { obj.apiKeyEnc = safeStorage.encryptString(v).toString('base64'); return; }
  } catch (e) { console.log('KEY_ENCRYPT_FAIL ' + e.message); }
  obj.apiKey = v;
}
function saveCfg(patch) {
  const cur = loadCfgRaw();
  const next = Object.assign({}, cur);
  next.deepseek = Object.assign({}, CFG_DEFAULTS.deepseek, cur.deepseek || {});
  next.harness = Object.assign({}, CFG_DEFAULTS.harness, cur.harness || {});
  next.chat = Object.assign({}, CFG_DEFAULTS.chat, cur.chat || {});
  if (patch && patch.chat) {
    const pc = Object.assign({}, patch.chat); delete pc.apiKeyEnc; delete pc.apiKey;
    if (pc.backend && !['harness', 'api'].includes(pc.backend)) return { ok: false, error: '未知的对话后端：' + pc.backend };
    if (pc.protocol && !llm.PROTOCOLS.includes(pc.protocol)) return { ok: false, error: '未知的接口格式：' + pc.protocol };
    if (typeof pc.baseUrl === 'string' && pc.baseUrl.trim()) {
      try { llm.endpointFor(pc.protocol || next.chat.protocol, pc.baseUrl); } catch (e) { return { ok: false, error: e.message }; }
    }
    for (const k of ['maxTokens', 'historyTurns', 'personaMaxChars']) if (k in pc) pc[k] = Number(pc[k]) || CFG_DEFAULTS.chat[k];
    Object.assign(next.chat, pc);
  }
  if (patch && typeof patch.chatApiKey === 'string') encKeyInto(next.chat, patch.chatApiKey.trim());
  if (patch && patch.deepseek) Object.assign(next.deepseek, patch.deepseek);
  if (patch && patch.harness) Object.assign(next.harness, patch.harness);
  if (patch && patch.harness && Object.prototype.hasOwnProperty.call(patch.harness, 'repo')) {
    if (typeof patch.harness.repo !== 'string') return { ok: false, error: '仓库路径必须是字符串' };
    if (patch.harness.repo.trim()) {
      const check = inspectRepo(patch.harness.repo);
      if (!check.hasBin) return { ok: false, error: check.detail };
      next.harness.repo = check.repo; // 缺依赖仍可保存，界面单独提示安装。
    } else next.harness.repo = '';
  }
  if (patch && typeof patch.apiKey === 'string') {
    const v = patch.apiKey.trim();
    delete next.deepseek.apiKeyEnc; delete next.deepseek.apiKey;
    if (v) {
      let enc = false;
      try {
        if (safeStorage.isEncryptionAvailable()) { next.deepseek.apiKeyEnc = safeStorage.encryptString(v).toString('base64'); enc = true; }
      } catch (e) { console.log('KEY_ENCRYPT_FAIL ' + e.message); }
      if (!enc) next.deepseek.apiKey = v;                  // 退化：明文（界面会提示）
    }
  }
  try { fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2)); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true };
}

ipcMain.handle('config:get', () => {
  const c = loadCfg();
  const key = apiKeyPlain();
  const checked = effectiveHarnessRepo(c);
  return {
    ok: true,
    version: APP_VERSION,
    deepseek: {
      baseUrl: c.deepseek.baseUrl || CFG_DEFAULTS.deepseek.baseUrl,
      model: c.deepseek.model || '', provider: c.deepseek.provider || '',
      keySet: !!key, keyTail: key ? key.slice(-4) : '',
      encrypted: !c._keyPlain && !!c._keyEnc && safeStorage.isEncryptionAvailable(),
    },
    harness: { repo: c.harness.repo ? checked.repo : '', detected: detectRepo(), effectiveRepo: checked.repo,
               status: checked.status, detail: checked.detail, profile: c.harness.profile || 'headless',
               cwd: c.harness.cwd || '', maxTokens: c.harness.maxTokens || 8192 },
    everything: { esExe: fs.existsSync(esPath()), instance: (loadState().esInstance || '') },
    chat: (() => { const ck = chatKeyPlain(); const o = Object.assign({}, c.chat); delete o.apiKeyEnc; delete o.apiKey;
      return Object.assign(o, { keySet: !!ck, keyTail: ck ? ck.slice(-4) : '',
        encrypted: !c._chatKeyPlain && !!c._chatKeyEnc && safeStorage.isEncryptionAvailable() }); })(),
    persona: { activeId: personas.activeId() },
  };
});

/** 用户点"浏览…"选了一个目录 → 归一到真正的仓库根（容错：多一层/少一层/选得太深） */
function resolvePickedRepo(p) { return resolveRepo(p); }
ipcMain.handle('config:browseRepo', async () => {
  const cur = loadCfg().harness.repo || detectRepo() || app.getPath('home');
  const opts = {
    title: '选择 DeepSeek Harness 仓库根目录（含 apps\\cli\\src\\bin.ts 的那一层）',
    defaultPath: cur,
    properties: ['openDirectory'],
    buttonLabel: '用这个目录',
  };
  let r = null;
  try {
    r = (win && !win.isDestroyed()) ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  if (!r || r.canceled || !r.filePaths || !r.filePaths.length) return { ok: false, canceled: true };
  const picked = r.filePaths[0];
  const root = resolvePickedRepo(picked);
  return { ok: true, picked, path: root || picked, valid: !!root };
});
ipcMain.handle('config:detect', () => {
  const p = detectRepo(true);                      // force：重新扫一遍（不吃缓存）
  return { ok: true, path: p, valid: isRepoDir(p) };
});
ipcMain.handle('config:set', (_e, patch) => {
  const r = saveCfg(patch || {});
  if (r.ok && harness) { harness.kill(); harness = null; }   // 设置变了 → 下次发消息按新设置重启运行时
  return Object.assign(r, { restarted: !!r.ok });
});
ipcMain.handle('config:test', async () => {
  if (typeof loadCfg === 'function' && loadCfg().chat.backend === 'api') {
    const r = await apiTurn([{ role: 'user', content: '只回答两个字：正常' }], () => {}).promise;
    const c = loadCfg().chat;
    return { ok: r.ok, text: r.text, error: r.error, ms: r.ms, model: c.model, backend: 'api' };
  }
  try {
    if (harness) { harness.kill(); harness = null; }
    const h = ensureHarness();
    const t0 = Date.now();
    const seen = { text: '', err: '' };
    let done = null;
    let finished = false;
    const waitTurn = new Promise((r2) => { done = r2; });
    h.onEvent = ((orig) => (evt) => {
      try {
        if (evt.kind === 'delta') seen.text += evt.text || '';
        else if (evt.kind === 'message' && evt.text) seen.text = evt.text;
        else if (evt.kind === 'turnEnd') { finished = true; if (evt.reason && evt.reason.kind === 'error') seen.err = (evt.reason.error && evt.reason.error.message) || 'error'; if (done) done(); }
      } catch (e) {}
      return orig(evt);
    })(h.onEvent);
    await h.prompt('只回答两个字：正常');
    let timeout;
    try { await Promise.race([waitTurn, new Promise((r2) => { timeout = setTimeout(r2, 120000); })]); }
    finally { clearTimeout(timeout); }
    if (!finished) { h.kill(); seen.err = '连接测试超时，未收到完整回复'; }
    return { ok: !seen.err, text: seen.text, error: seen.err, ms: Date.now() - t0, model: h.model, sessionId: h.sessionId };
  } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
});

/* ---------- 版本更新检测 ---------- */
ipcMain.handle('update:check', async () => runUpdateCheck(false));
ipcMain.handle('update:download', () => ensureUpdateEngine().download());
ipcMain.handle('update:cancel', () => ensureUpdateEngine().cancel());
ipcMain.handle('update:stage', () => ensureUpdateEngine().stage());
ipcMain.handle('update:apply', () => ensureUpdateEngine().apply());
ipcMain.handle('update:state', () => ensureUpdateEngine().snapshot());
ipcMain.handle('update:openUrl', (_e, url) => {
  try {
    shell.openExternal(url || (latestReleaseInfo && latestReleaseInfo.releaseUrl) || GITHUB_RELEASES_PAGE);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});
ipcMain.handle('update:status', () => ({
  ok: true,
  currentVersion: APP_VERSION,
  latest: latestReleaseInfo,
}));

/* ---------- DeepSeek Harness 聊天（长驻 SDK JSON-RPC 客户端）----------
   见 app/harness-client.js 的注释：harness 自带对外协议（packages/sdk），
   挂上 dsh-sdk-jsonrpc-server 后，桌宠就是一个真正的 harness 客户端：
   流式文本增量、工具调用、会话标题、token 计量、running/idle 状态，全都能拿到。

   与旧做法（每条消息起一个 `dsh --profile headless "<任务>"`）的区别：
     · 运行时只启动一次（冷启动 ~7s），之后每条消息省掉启动开销
     · 能看到过程（流式/工具）而不是只等最终答案
     · 同一进程内是**真正的 harness 会话**，多轮记忆由 harness 自己管
   session id 与进程绑定，所以每次启动用新 id；跨重启的上下文用
   "首次发言内联最近几轮" + harness 自己的持久记忆 兜住。 */

let harness = null;                       // 长驻客户端单例
let harnessBootedAt = 0;
let harnessHistorySeeded = false;         // 本次运行时是否已经内联过历史
let harnessTurnText = '';                 // 本条消息累积的助手文本（流式）
let harnessTurnUser = '';                 // 本条消息的用户原文（落盘用）
let harnessTurnT0 = 0;                    // 本轮开始时间

function harnessLog(line) { console.log(line); }

function ensureHarness() {
  if (harness && harness.alive) return harness;
  const st = loadState();
  const cfg = loadCfg();
  const repo = effectiveHarnessRepo(cfg, st).repo;
  harnessBootedAt = 0; harnessHistorySeeded = false;
  if (harness) void harness.shutdown();
  const patch = path.join(__dirname, 'harness-sdk', 'pet-sdk.patch.yml');   // 随 app 一起打包
  harness = new HarnessClient({
    repo,
    profile: cfg.harness.profile || st.harnessProfile || 'headless',
    patch: st.harnessPatch || patch,
    cwd: cfg.harness.cwd || st.harnessCwd || repo,
    provider: cfg.deepseek.provider || st.harnessProvider || undefined,
    model: cfg.deepseek.model || st.harnessModel || undefined,
    maxTokens: cfg.harness.maxTokens || 8192,
    envExtras: (() => {
      const env = {};
      const k = apiKeyPlain();
      if (k) env.DEEPSEEK_API_KEY = k;                       // 用户自己的 key，只在本机、只走环境变量
      if (cfg.deepseek.baseUrl) env.DEEPSEEK_BASE_URL = cfg.deepseek.baseUrl;
      return env;
    })(),
    nodeExe: resolveNode(),
    log: harnessLog,
    onStatus: (state, info) => {
      if (state === 'idle' && !harnessBootedAt) harnessBootedAt = Date.now();
      try { if (agentDock) agentDock.feedHarness('status', { state, info: info || {} }); } catch (e) { /* 看板没起来不影响聊天 */ }
      send('harness:status', { state, info: info || {}, sessionId: harness && harness.sessionId,
                               provider: harness && harness.provider, model: harness && harness.model,
                               bootMs: harnessBootedAt ? Date.now() - harnessBootedAt : 0 });
    },
    onEvent: (evt) => {
      // 主进程侧也累积一份：turn 结束时把这一轮写进 chat-history.json（流式模式下只有这里知道最终文本）
      try {
        if (evt.kind === 'delta') harnessTurnText += evt.text || '';
        else if (evt.kind === 'message' && evt.text) harnessTurnText = evt.text;
        else if (evt.kind === 'turnEnd') {
          const reason = evt.reason || {};
          if (reason.kind !== 'error' && (harnessTurnText || harnessTurnUser)) {
            appendChat(harnessTurnUser, harnessTurnText, { sessionId: harness && harness.sessionId, ms: Date.now() - (harnessTurnT0 || Date.now()) });
          }
          harnessTurnText = ''; harnessTurnUser = '';
        }
      } catch (e) { console.log('HARNESS_LOG_ERR ' + e.message); }
      try { if (agentDock) agentDock.feedHarness('event', evt); } catch (e) { /* 同上 */ }
      send('harness:event', evt);
    },
  });
  return harness;
}

/** 本次运行时的第一条消息：把最近的对话内联进去，让新会话有个"热身"上下文 */
function seedHistoryIfNeeded(prompt) {
  if (harnessHistorySeeded) return prompt;
  harnessHistorySeeded = true;
  const hist = loadChatHistory();
  const recent = hist.slice(-6).filter((m) => m && m.text);
  // harness 的 system prompt 由它自己的 profile 决定、改不动：选了角色时把人设放进本次运行时的第一条消息
  // （切角色会重启运行时，所以每个 harness 会话只对应一个角色）
  const act = personas.active();
  if (act) {
    const cfg = loadCfg();
    const p = CC.composeSystemPrompt(act.card, { userName: cfg.chat.userName, maxChars: cfg.chat.personaMaxChars, petScene: true });
    const lines = recent.map((m) => (m.role === 'user' ? '用户：' : act.card.name + '：') + String(m.text).slice(0, 500));
    return '【角色设定：接下来请始终以下面这个角色的身份与我对话，除非我明确要求执行任务】\n' + p.system +
      (p.post ? '\n\n【补充要求】\n' + p.post : '') +
      (lines.length ? '\n\n【之前的对话，仅供理解上下文】\n' + lines.join('\n') : '') +
      '\n\n【现在请以角色身份回复这条消息】\n' + prompt;
  }
  if (!recent.length) return prompt;
  const lines = recent.map((m) => (m.role === 'user' ? '用户：' : '助手：') + String(m.text).slice(0, 500));
  return '【以下是之前几轮的对话记录，仅供理解上下文；不要重复执行其中已经完成的请求】\n' +
         lines.join('\n') + '\n\n【现在请回答这条新消息】\n' + prompt;
}

/* ---------- 直连 API 后端（OpenAI / Anthropic 兼容）----------
   事件与 harness 同形（delta / message / usage / turnEnd / route + harness:status），页面一套渲染。 */
let apiJob = null;                        // 当前在跑的一轮 { abort }
function apiTurn(messages, onEvent) {
  const c = loadCfg().chat;
  if (!c.baseUrl) return { promise: Promise.resolve({ ok: false, error: '还没填 API 网址（设置 → 对话后端）' }), abort() {} };
  if (!c.model) return { promise: Promise.resolve({ ok: false, error: '还没填模型名（设置 → 对话后端）' }), abort() {} };
  return llm.streamChat({ protocol: c.protocol, baseUrl: c.baseUrl, model: c.model, apiKey: chatKeyPlain(),
    temperature: c.temperature, maxTokens: c.maxTokens, messages }, onEvent);
}
function apiChat(prompt) {
  if (apiJob) return { ok: false, error: '上一条还在生成' };
  const c = loadCfg().chat;
  const act = personas.active();
  const messages = CC.buildMessages(act ? act.card : null, loadChatHistory(), prompt, {
    userName: c.userName, maxChars: c.personaMaxChars, historyTurns: c.historyTurns,
    defaultSystem: '你是住在用户桌面上的桌宠「猫鲸」，说话简短、口语、友好。' });
  const t0 = Date.now();
  send('harness:status', { state: 'running', info: { provider: c.protocol, model: c.model } });
  try { if (agentDock) agentDock.feedHarness('status', { state: 'running', info: {} }); } catch (e) {}
  const job = apiTurn(messages, (evt) => {
    if (evt.kind === 'turnEnd') return;   // 落盘之后再发 turnEnd，保证页面刷新记录时能读到这一轮
    send('harness:event', evt);
  });
  apiJob = job;
  job.promise.then((r) => {
    apiJob = null;
    if (r.ok) appendChat(prompt, r.text, { ms: Date.now() - t0 });
    send('harness:event', { kind: 'turnEnd', reason: r.ok ? { kind: 'completed' } : { kind: 'error', error: { message: r.error } } });
    send('harness:status', { state: 'idle', info: { provider: c.protocol, model: c.model } });
    try { if (agentDock) agentDock.feedHarness('status', { state: 'idle', info: {} }); } catch (e) {}
    console.log('API_CHAT ' + JSON.stringify({ ok: r.ok, ms: r.ms, chars: (r.text || '').length, error: r.error || '' }));
  });
  return { ok: true, streaming: true, backend: 'api' };
}

ipcMain.handle('harness:chat', async (_e, payload) => {
  const prompt = (payload && payload.prompt) || '';
  const t0 = Date.now();
  if (loadCfg().chat.backend === 'api') return apiChat(prompt);
  try {
    const h = ensureHarness();
    harnessTurnUser = prompt; harnessTurnText = ''; harnessTurnT0 = Date.now();
    const text = seedHistoryIfNeeded(prompt);
    await h.prompt(text);                       // 立即返回回执；回复走事件流
    return { ok: true, streaming: true, ms: Date.now() - t0, sessionId: h.sessionId };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('harness:cancel', () => {
  if (apiJob) { apiJob.abort(); return { ok: true }; }
  if (!harness) return { ok: false, error: '当前没有在跑的 harness' };
  harness.kill();
  return { ok: true };
});

ipcMain.handle('harness:status', () => {
  const st = loadState(), cfg = loadCfg();
  return {
    alive: !!(harness && harness.alive), ready: !!(harness && harness.ready),
    sessionId: harness && harness.sessionId, provider: (harness && harness.provider) || st.harnessProvider,
    model: (harness && harness.model) || st.harnessModel,
    repo: effectiveHarnessRepo(cfg, st).repo,
    profile: cfg.harness.profile || st.harnessProfile || 'headless',
    bootMs: harnessBootedAt ? Date.now() - harnessBootedAt : 0,
    dead: (harness && harness.deadReason) || null,
    backend: cfg.chat.backend, apiModel: cfg.chat.model, apiProtocol: cfg.chat.protocol,
    persona: (() => { const a = personas.active(); return a ? { id: a.id, name: a.card.name } : null; })(),
  };
});

function chatFile() { try { return personas.historyFile(CHAT_FILE); } catch (e) { return CHAT_FILE; } }
function loadChatHistory() {
  try {
    const d = JSON.parse(fs.readFileSync(chatFile(), 'utf8'));
    return Array.isArray(d) ? d.slice(-200) : [];
  } catch (e) { return []; }
}
function saveChatHistory(list) {
  try { const f = chatFile(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify((list || []).slice(-200))); } catch (e) {}
}
function appendChat(userText, assistantText, meta) {
  const list = loadChatHistory();
  list.push({ role: 'user', text: String(userText || ''), at: Date.now() });
  if (assistantText) list.push({ role: 'assistant', text: String(assistantText), at: Date.now(), ms: meta && meta.ms });
  saveChatHistory(list);
  return list;
}

/* ---------- 托盘 ---------- */
let sendToPage = () => {};
let latestReleaseInfo = null;

async function runUpdateCheck(silent = false) {
  const t0 = Date.now();
  let out = null;
  try {
    // 真正的检查（含 §7 的 canAutoUpdate 判定）在 update-engine.js；CATWHALE_UPDATE_API 等调试覆盖也在那里读
    out = await ensureUpdateEngine().check();
    if (out && out.ok && out.hasUpdate) {
      latestReleaseInfo = out;
      if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
      if (win && !win.isDestroyed()) win.webContents.send('app:update-available', out);
      sendToPage(`typeof onNewVersionAvailable==='function' && onNewVersionAvailable(${JSON.stringify(out)})`);
    }
  } catch (e) {
    out = { ok: false, error: (e && e.message) || String(e), currentVersion: APP_VERSION };
  }
  // 一行落日志：验证「更新检查还活着」不需要连网重跑，也能从采到的日志里看出它到底什么时候跑、花了多久
  console.log('UPDATE_CHECK ' + JSON.stringify({ silent: !!silent, atMs: Date.now() - moduleT0, ms: Date.now() - t0,
    ok: !!(out && out.ok), hasUpdate: !!(out && out.hasUpdate), latest: (out && out.latestVersion) || '',
    error: (out && out.ok) ? '' : ((out && out.error) || '') }));
  return out;
}

/* ---------- 启动后的空闲窗口 ----------
   启动头几秒是主进程最忙的时候（建窗、首段视频解码、命中网格首轮扫描、信息中枢各源首次拉取）。
   原来两个后台任务固定压在 4 秒和 5 秒上，实测都会卡一下主线程：
     · prewarmNode（原 4000ms）：execFile 起 `node -v`，同步段 22～37ms（并发负载高时更久）
     · 更新检查（原 5000ms）：fetch/JSON 解析回来的续体 10～17ms
   两者都不是启动必需的：更新检查可以完全晚一点做，聊天运行时的探测在首次聊天时还有同步兜底
   （resolveNode）。所以统一挪到「窗口已显示 + 页面首帧就绪」之后再等 15 秒跑，
   让用户能感觉到的启动阶段（前几秒）不再有这两下停顿。
   功能不变：托盘菜单 / 设置面板的「检查更新」仍走 IPC update:check 手动触发。 */
const STARTUP_IDLE_DELAY_MS = 15000;    // 首帧之后再等这么久；≥15s 是为了避开启动忙时
const STARTUP_IDLE_PAGE_WAIT_MS = 8000; // 页面迟迟没就绪时的兜底上限，到点也照排
let startupIdleTimer = null;
let startupIdleDone = false;

/** 页面是否已经初始化完并真的在出帧（__petInitOK 由页面脚本在启动流程末尾置位） */
function pageFirstPaintReady() {
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  return win.webContents
    .executeJavaScript('!!(window.__petInitOK) && document.visibilityState !== "hidden"')
    .catch(() => false);
}

function runStartupIdleTasks() {
  startupIdleTimer = null;
  if (startupIdleDone) return;
  startupIdleDone = true;
  const t0 = Date.now();
  console.log('STARTUP_IDLE_RUN ' + JSON.stringify({ atMs: t0 - moduleT0 }));
  prewarmNode();                                  // 只填缓存，不改变行为
  runUpdateCheck(true).catch(() => {});
  // 升级目录体积清理（§5）：v* 只留最近 3 天内的；.bak-* 归脚本管，这里只报告不删
  try {
    const c = ensureUpdateEngine().cleanupOld();
    if (c && (c.removed.length || c.baks.length)) console.log('UPDATE_CLEANUP ' + JSON.stringify(c));
  } catch (e) { /* 清理失败不该影响任何事 */ }
}

/* 上次升级的结果回执（脚本写的 last-result.json）→ 一句 toast。
   10 分钟内的才提示，避免每次启动都叨叨；失败时带上日志文件名。 */
function reportUpdateResult() {
  try {
    const r = ensureUpdateEngine().startupReport();
    if (!r) return;
    console.log('UPDATE_REPORT ' + JSON.stringify(r));
    const text = JSON.stringify(r.text);
    setTimeout(() => { sendToPage(`typeof toast==='function' && toast(${text})`); }, 5000);
  } catch (e) { /* 回执读不到就算了 */ }
}

function scheduleStartupIdleTasks() {
  const t0 = Date.now();
  const poll = () => {
    startupIdleTimer = null;
    if (startupIdleDone) return;
    if (!win || win.isDestroyed()) return;        // 窗口没了就不再排（下次启动再说）
    pageFirstPaintReady().then((ready) => {
      if (startupIdleDone) return;
      if (ready || Date.now() - t0 >= STARTUP_IDLE_PAGE_WAIT_MS) {
        console.log('STARTUP_IDLE_ARMED ' + JSON.stringify({ ready: !!ready, waitedMs: Date.now() - t0,
          delayMs: STARTUP_IDLE_DELAY_MS }));
        startupIdleTimer = setTimeout(runStartupIdleTasks, STARTUP_IDLE_DELAY_MS);
      } else {
        startupIdleTimer = setTimeout(poll, 250);
      }
    });
  };
  poll();
}

function cancelStartupIdleTasks() {
  if (startupIdleTimer) { clearTimeout(startupIdleTimer); startupIdleTimer = null; }
  startupIdleDone = true;                          // 退出中：不再补跑
}

/** 把兼容等级清零（下次启动生效）。用在托盘菜单那一条上。 */
function resetCompatMode() {
  try {
    const st = JSON.parse(fs.readFileSync(bootGuard.statePath, 'utf8'));
    st.level = 0; st.fails = 0; st.note = '正常';
    fs.writeFileSync(bootGuard.statePath, JSON.stringify(st, null, 1), 'utf8');
    bootGuard.phase('quit');
  } catch (e) { /* ignore */ }
  try {
    dialog.showMessageBox({
      type: 'info', title: '已恢复默认启动参数',
      message: '下次启动按正常模式加载（不再关输入法支持 / 硬件加速）。\n如果又开始崩，看门狗会自动再降一档。',
      buttons: ['好'],
    });
  } catch (e) { /* ignore */ }
}

/* ---------- 贴边爬行（原生外置助手 edge/CatWhaleEdge.exe） ----------
   协议：CatWhaleEdge.exe <宿主PID> head|bow <userData>；stdout 首行 ready 后才算进入。
   - ready 之前普通桌宠保持可见；失败/超时/提前退出都不隐藏，由 onFail 兜底提示。
   - 进入后把页面切到「类游戏模式」（暂停全部视频解码 / 收面板 / 停光标轮询 / 停媒体探测），
     隐藏主窗与灵动岛；子进程退出或托盘「返回普通桌宠」→ 恢复普通桌宠。
   - 游戏模式优先：游戏模式中不可拉起；进入游戏模式立刻清场且不恢复（恢复交给游戏模式自己）。 */
function refreshEdgeUi(evt) {
  const es = edge.status();
  if (tray && !tray.isDestroyed()) {
    try {
      if (!gameMode.active) {
        tray.setToolTip(es.state === 'running' ? 'DeepSeek-猫鲸（贴边爬行：' + es.label + '）' : 'DeepSeek-猫鲸');
      }
      tray.setContextMenu(buildTrayMenu());
    } catch (e) {}
  }
  try { send('edge:state', Object.assign({}, es, { event: evt || '', at: Date.now() })); } catch (e) {}
}
const edge = createEdgeMode({
  baseDir: __dirname,
  userData: () => app.getPath('userData'),
  pid: () => process.pid,
  isGameMode: () => !!(gameMode.active || gameMode.manual === 'on'),
  readyTimeoutMs: 8000,
  onStarting: () => { refreshEdgeUi('starting'); },
  onEnter: ({ style, pid }) => {
    /* ready 之后才隐藏普通角色：页面先进入类游戏模式（停解码/收面板/停光标轮询），再藏主窗与岛 */
    try { if (walkSelecting) { setWalkSelecting(false); send('pet:walksel-cancel', { reason: 'edge' }); } } catch (e) {}
    setEscGuard(false);
    setMouseInteractive(false, true);
    send('pet:gamemode', { on: true, reason: 'edge' });
    try { mediaShow.suspend('edge'); } catch (e) {}
    try { unregisterHotkeys(); } catch (e) {}
    try { const iw = island.win && island.win(); if (iw && !iw.isDestroyed()) iw.hide(); } catch (e) {}
    if (win && !win.isDestroyed()) { try { win.hide(); } catch (e) {} }
    refreshEdgeUi('enter:' + style);
    console.log('EDGE_ENTER ' + JSON.stringify({ style, pid, visible: !!(win && !win.isDestroyed() && win.isVisible()) }));
  },
  onExit: ({ style, reason, restore }) => {
    if (restore && !quitting && !gameMode.active) {
      send('pet:gamemode', { on: false, reason: 'edge-off' });
      showPetWindowInactive('edge-off');
      setMouseInteractive(false, true);
      try { mediaShow.resume(); } catch (e) {}
      try { registerHotkeys(); } catch (e) {}
      console.log('EDGE_RESTORED ' + JSON.stringify({ style, reason, restore, visible: !!(win && !win.isDestroyed() && win.isVisible()) }));
    }
    if (!quitting) refreshEdgeUi('exit:' + (reason || '') + (restore ? ':restore' : ':keep'));
  },
  onFail: ({ style, error }) => {
    try {
      if (tray && !tray.isDestroyed()) tray.displayBalloon({
        title: '贴边模式未启动',
        content: '请检查应用目录 edge 下的 CatWhaleEdge.exe、head.png、bow.png 是否齐全。（' + (error || '启动失败') + '）',
      });
    } catch (e) {}
    refreshEdgeUi('fail:' + (error || ''));
  },
});

function buildTrayMenu() {
  const al = autoLaunchInfo();
  const edgeStatus = edge.status();
  const hk = searchHotkey ? '  ' + searchHotkey.replace('Control', 'Ctrl').replace('Space', '空格') : '';
  const chatHk = chatHotkey ? '  ' + chatHotkey.replace('Control', 'Ctrl') : '';
  const items = [];

  if (bootGuard.level > 0) {
    items.push({
      label: `🛡 兼容模式 L${bootGuard.level}：${bootGuard.crashedLastTime ? '上次启动未完成' : '手动指定'} — 点这里恢复默认`,
      click: () => resetCompatMode(),
    });
    items.push({ type: 'separator' });
  }

  if (latestReleaseInfo && latestReleaseInfo.hasUpdate) {
    items.push({
      label: `🎉 发现新版本 v${latestReleaseInfo.latestVersion}（点击下载）`,
      click: () => shell.openExternal(latestReleaseInfo.releaseUrl || GITHUB_RELEASES_PAGE),
    });
    items.push({ type: 'separator' });
  }

  items.push(
    { label: '🧗 贴边爬行' + (edgeStatus.state === 'running' ? '（生效中：' + EDGE_STYLE_LABEL[edgeStatus.style] + '）' : (edgeStatus.state === 'starting' ? '（启动中…）' : '')), submenu: [
        { label: '纯探头' + (edgeStatus.state === 'running' && edgeStatus.style === 'head' ? '（贴边中，点一下退出）' : (edgeStatus.state === 'starting' && edgeStatus.style === 'head' ? '（启动中…）' : '')), type: 'radio', checked: edgeStatus.state !== 'idle' && edgeStatus.style === 'head', enabled: !gameMode.active,
          click: () => { edge.start('head'); } },
        { label: '领结' + (edgeStatus.state === 'running' && edgeStatus.style === 'bow' ? '（贴边中，点一下退出）' : (edgeStatus.state === 'starting' && edgeStatus.style === 'bow' ? '（启动中…）' : '')), type: 'radio', checked: edgeStatus.state !== 'idle' && edgeStatus.style === 'bow', enabled: !gameMode.active,
          click: () => { edge.start('bow'); } },
        { type: 'separator' },
        { label: edgeStatus.state === 'starting' ? '正在启动…（点此取消）' : '返回普通桌宠', enabled: edgeStatus.state !== 'idle',
          click: () => { edge.stop({ restore: true, reason: 'tray' }); } },
      ] },
    { label: '👀 显示桌宠 / 恢复窗口', enabled: !gameMode.active,
      click: () => { showPetWindow('tray-restore'); } },
    { type: 'separator' },
    { label: '💬 和 DeepSeek 聊天…' + chatHk, click: () => sendToPage('petAPI.openChat()') },
    { label: '⚙ 设置（DeepSeek API / 网址）…', click: () => sendToPage('petAPI.openSettings()') },
    { label: '🩺 环境自检（harness / Everything）…', click: () => sendToPage('petAPI.openEnv()') },
    { label: '🔍 文件搜索…' + hk, click: () => sendToPage('petAPI.openSearch()') },
    { label: '🧭 情报面板…', click: () => sendToPage('petAPI.openHud()') },
    { label: '🫧 灵动岛', submenu: (function () {
        const c = island.cfg();
        const t = (key, name) => ({
          label: name + (c[key] ? '：开' : '：关'),
          type: 'checkbox', checked: !!c[key],
          click: () => { island.setCfg({ [key]: !c[key] }); if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); },
        });
        return [
          t('enabled', '总开关'),
          { type: 'separator' },
          t('msg', '消息'),
          t('music', '音乐（带波形与歌词）'),
          t('video', '视频'),
          { type: 'separator' },
          { label: '预览一条消息', click: () => { try { island.demo('msg'); } catch (e) {} } },
          { label: '回到桌宠头顶', click: () => { try { island.resetPos(); } catch (e) {} } },
        ];
      })() },
    { label: (infoHub && infoHub.getState().enabled) ? '⏻ 信息中枢：开（点击关闭）' : '⏻ 信息中枢：关（点击开启）',
      click: async () => {
        try {
          await infoHub.setEnabled(!infoHub.getState().enabled);
          if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
        } catch (e) {}
      } },
    { label: '🚀 检查新版本…', click: () => {
        sendToPage('petAPI.openSettings()');
        sendToPage('typeof triggerUpdateCheck==="function" && triggerUpdateCheck()');
      }
    },
    { type: 'separator' },
    { label: '角色鼠标穿透（靠近时淡出）', type: 'checkbox', checked: pointerPrefs().passThrough,
      click: (item) => setPointerPref('passThrough', item.checked) },
    { label: '显示/隐藏控制面板', click: () => sendToPage('petAPI.togglePanel()') },
    { label: '回待机', click: () => sendToPage('petAPI.setState("idle")') },
    { label: '回到底部右侧', click: () => sendToPage('petAPI.setPos(innerWidth - parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pet-w")) - 60, innerHeight - petAPI.getSize() * 0.9667 - 6)') },
    { label: '所在屏幕', submenu: (() => {
        let list = [];
        try { list = sortedDisplays(); } catch (e) { list = []; }
        const curId = currentDisplayId();
        if (!list.length) return [{ label: '（正在读取显示器…）', enabled: false }];
        return list.map((d) => ({
          label: d.label,
          type: 'checkbox',
          checked: d.id === curId,
          click: () => {
            const r = moveToDisplay(d.id);
            if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
            if (r && r.ok) sendToPage(`typeof toast==='function' && toast('已切换到 ${d.label.replace(/'/g, "\\'")}')`);
          }
        }));
      })() },
    { label: '大小', submenu: [
      { label: '小 (240)', click: () => sendToPage('petAPI.setSize(240)') },
      { label: '中 (340)', click: () => sendToPage('petAPI.setSize(340)') },
      { label: '大 (460)', click: () => sendToPage('petAPI.setSize(460)') },
      { label: '超大 (620)', click: () => sendToPage('petAPI.setSize(620)') }
    ] },
    { type: 'separator' },
    { label: '🎮 游戏模式' + (gameMode.active ? '（生效中：' + (gameMode.reason || '手动') + '）' : ''), submenu: [
      { label: '自动（检测到 ACE / EAC / BattlEye / Vanguard 时自动隐藏）', type: 'radio', checked: !gameMode.manual && gameModeCfg().auto,
        click: () => { saveGameModeAuto(true); setGameModeManual(''); } },
      { label: '现在就进入游戏模式', type: 'radio', checked: gameMode.manual === 'on', click: () => setGameModeManual('on') },
      { label: '关闭（不自动检测）', type: 'radio', checked: gameMode.manual === 'off' || (!gameMode.manual && !gameModeCfg().auto),
        click: () => { saveGameModeAuto(false); setGameModeManual(''); } },
    ] },
    { label: '开机自启' + (al.blocked ? '（当前从临时目录运行，不可用）' : ''), type: 'checkbox',
      checked: al.on, enabled: !al.blocked,
      click: (mi) => { if (!setAutoLaunch(mi.checked)) mi.checked = false; } },
    { label: '重新加载界面', click: () => { if (win) win.webContents.reload(); } },
    { label: '退出桌宠', click: () => { quitting = true; app.quit(); } }
  );

  return Menu.buildFromTemplate(items);
}

function buildTray() {
  let img = nativeImage.createFromPath(ICON_FILE);
  if (img.isEmpty()) img = nativeImage.createEmpty();
  tray = new Tray(img.resize({ width: 32, height: 32 }));
  tray.setToolTip('DeepSeek-猫鲸');
  sendToPage = (js) => { if (win && !win.isDestroyed()) win.webContents.executeJavaScript(js).catch(() => {}); };
  tray.setContextMenu(buildTrayMenu());
  tray.on('double-click', () => sendToPage('petAPI.openSearch()'));   // 双击托盘=搜索，比面板更常用
  // 显示器插拔/分辨率变化后：刷新「所在屏幕」子菜单 + 让透明窗重新贴合选定屏的最新 workArea
  const rebuild = () => {
    try { if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu()); } catch (e) {}
    scheduleWindowDisplaySync('display-change');
  };
  try {
    screen.on('display-added', rebuild);
    screen.on('display-removed', rebuild);
    screen.on('display-metrics-changed', rebuild);
  } catch (e) {}
}


/* ---------- 文件搜索相关 IPC ---------- */
/* ===================== Agent 看板（agent-dock.js） =====================
   收：本机程序 POST http://127.0.0.1:<port>/state（Hermes hooks.outbound / 各种 hook 都能推）；
   采：没有 hook 的 Agent 按会话日志（codex / claude-code 的 jsonl）活跃度推断；
   发：快照经 IPC 推给页面（web/dock.js），由页面演动作 + 显示气泡与虚拟按键台。
   服务只绑 127.0.0.1；端口被占/启动失败都不阻塞桌宠本身。 */
function readDockCfg() {
  try {
    const raw = JSON.parse(fs.readFileSync(DOCK_FILE, 'utf8'));
    return Object.assign({}, DOCK_DEFAULTS, {
      enabled: raw.enabled !== false,
      port: Number.isFinite(raw.port) && raw.port >= 1024 && raw.port <= 65535 ? raw.port : DOCK_DEFAULTS.port,
      keepDoneSec: Number.isFinite(raw.keepDoneSec) && raw.keepDoneSec >= 5 && raw.keepDoneSec <= 3600
        ? raw.keepDoneSec : DOCK_DEFAULTS.keepDoneSec,
    });
  } catch (e) { return Object.assign({}, DOCK_DEFAULTS); }
}
function writeDockCfg(patch) {
  const next = Object.assign({}, readDockCfg(), patch || {});
  try { fs.writeFileSync(DOCK_FILE, JSON.stringify(next, null, 2), 'utf8'); } catch (e) { /* 写不进去就用内存里的 */ }
  return next;
}
let agentDock = null, agentDockErr = '';
async function startAgentDock() {
  if (!fs.existsSync(DOCK_FILE)) { try { writeDockCfg({}); } catch (e) { /* 写不了就用默认值 */ } }
  const cfg = readDockCfg();
  if (!cfg.enabled) { agentDockErr = '看板已关闭（dock.json 里 enabled=false）'; return null; }
  if (agentDock) return agentDock;
  try {
    agentDock = createAgentDock({
      port: cfg.port,
      keepDoneMs: cfg.keepDoneSec * 1000,
      harnessRepo: (() => { try { return effectiveHarnessRepo(loadCfg(), loadState()).repo; } catch (e) { return ''; } })(),
      log: (line) => console.log(line),
    });
    agentDock.on('update', (snap) => {
      try { send('dock:update', snap); } catch (e) { /* 窗口还没建好 */ }
      try { island.noteAgent(snap); } catch (e) {}
    });
    await agentDock.start();
    agentDockErr = '';
    console.log('AGENT_DOCK ' + JSON.stringify(agentDock.info()));
  } catch (e) {
    agentDockErr = (e && e.message) || String(e);
    agentDock = null;
    console.log('AGENT_DOCK_FAIL ' + agentDockErr);
  }
  return agentDock;
}
function dockSnapshot() {
  const cfg = readDockCfg();
  if (!agentDock) {
    return { ok: false, error: agentDockErr || '看板未启动', port: cfg.port, host: '127.0.0.1',
             sessions: [], channels: [], state: 'idle', selected: null, pinned: null,
             counters: { received: 0, dropped: 0, parseErrors: 0 }, config: cfg };
  }
  const snap = agentDock.snapshot();
  snap.config = Object.assign({}, snap.config, cfg);
  if (agentDockErr) snap.error = agentDockErr;
  return snap;
}
ipcMain.handle('dock:get', async () => {
  if (!agentDock) await startAgentDock();
  return dockSnapshot();
});
ipcMain.handle('dock:select', (_e, id) => (agentDock ? agentDock.select(id === '' ? null : id) : null));
ipcMain.handle('dock:cycle', (_e, dir) => (agentDock ? agentDock.cycleSession(Number(dir) < 0 ? -1 : 1) : null));
ipcMain.handle('dock:pin', (_e, key) => (agentDock ? agentDock.pin(String(key || '')) : null));
ipcMain.handle('dock:clearEnded', () => (agentDock ? agentDock.clearEnded() : 0));
ipcMain.handle('dock:probe', () => { if (agentDock) agentDock.refreshChannels(true); return dockSnapshot(); });
ipcMain.handle('dock:config', async (_e, patch) => {
  const before = readDockCfg();
  const cfg = writeDockCfg(patch || {});
  const needRestart = !!agentDock && (cfg.port !== before.port || cfg.keepDoneSec !== before.keepDoneSec || !cfg.enabled);
  if (needRestart) { try { await agentDock.stop(); } catch (e) { /* ignore */ } agentDock = null; }
  if (cfg.enabled) await startAgentDock();
  return { ok: true, config: cfg, snapshot: dockSnapshot() };
});

ipcMain.handle('everything:search', (_e, payload) => {
  const { query = '', limit = 30 } = payload || {};
  return searchEverything(query, limit);
});
ipcMain.handle('everything:open', async (_e, p) => {
  if (typeof p !== 'string' || !p) return { ok: false, error: '无效路径' };
  const err = await shell.openPath(p);
  if (err) return { ok: false, error: err };
  console.log('OPEN ' + p);
  return { ok: true };
});
ipcMain.handle('everything:reveal', (_e, p) => {
  if (typeof p !== 'string' || !p) return { ok: false, error: '无效路径' };
  shell.showItemInFolder(p);
  console.log('REVEAL ' + p);
  return { ok: true };
});
ipcMain.handle('everything:copy', (_e, t) => {
  clipboard.writeText(String(t == null ? '' : t));
  return { ok: true };
});
/* ---------- 聊天 IPC（DeepSeek Harness） ---------- */

ipcMain.handle('chat:history', () => loadChatHistory());
ipcMain.handle('chat:clear', () => { saveChatHistory([]); return { ok: true }; });

/* ---------- 角色卡（兼容 SillyTavern V2/V3；卡里只有人设，不含记忆/聊天记录）---------- */
function personaResetRuntime() {          // 切角色：harness 会话里残留旧人设 → 重启运行时；API 后端无状态
  if (harness) { try { harness.kill(); } catch (e) {} harness = null; }
}
function personaInfo() {
  const a = personas.active();
  return { ok: true, list: personas.list(), activeId: a ? a.id : '', active: a ? a.card : null };
}
ipcMain.handle('persona:list', () => personaInfo());
ipcMain.handle('persona:get', (_e, id) => { try { return Object.assign({ ok: true }, personas.get(id)); } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('persona:save', (_e, p) => {
  try { const r = personas.save(p && p.card, p && p.id); if (personas.activeId() === r.id) personaResetRuntime(); return Object.assign(personaInfo(), { saved: r.id }); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('persona:delete', (_e, id) => {
  try { const wasActive = personas.activeId() === id; personas.remove(id); if (wasActive) personaResetRuntime(); return personaInfo(); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('persona:setActive', (_e, id) => {
  try {
    personas.setActive(id || '');
    personaResetRuntime();
    const a = personas.active();
    // 新角色、还没聊过 → 把开场白写进该角色的聊天记录
    if (a && !loadChatHistory().length) {
      const g = CC.composeSystemPrompt(a.card, { userName: loadCfg().chat.userName }).greeting;
      if (g) saveChatHistory([{ role: 'assistant', text: g, at: Date.now(), greeting: true }]);
    }
    console.log('PERSONA_ACTIVE ' + (a ? a.id : '(none)'));
    return personaInfo();
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('persona:importBuffer', (_e, p) => {       // 拖拽导入：页面把文件字节传过来
  try {
    const r = personas.importBuffer(Buffer.from(p && p.data ? p.data : []));
    console.log('PERSONA_IMPORT ' + r.id + ' ' + r.format);
    return Object.assign(personaInfo(), { imported: r.id, format: r.format });
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('persona:importFile', async () => {
  const opts = { title: '导入角色卡（SillyTavern PNG / JSON）', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '角色卡', extensions: ['png', 'json'] }] };
  const r = (win && !win.isDestroyed()) ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (!r || r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const done = [], failed = [];
  for (const f of r.filePaths) {
    try { done.push(personas.importBuffer(fs.readFileSync(f)).id); }
    catch (e) { failed.push(path.basename(f) + '：' + e.message); }
  }
  return Object.assign(personaInfo(), { ok: done.length > 0, imported: done[0] || '', count: done.length, failed, error: failed.join('\n') });
});
ipcMain.handle('persona:export', async (_e, p) => {
  try {
    const id = p && p.id, format = (p && p.format) === 'json' ? 'json' : 'png';
    const { card } = personas.get(id);
    const safe = card.name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'character';
    const opts = { title: '导出角色卡（只含人设，不含记忆与聊天记录）', defaultPath: path.join(app.getPath('desktop'), safe + '.' + format),
      filters: [format === 'json' ? { name: 'JSON 角色卡', extensions: ['json'] } : { name: 'PNG 角色卡（酒馆通用）', extensions: ['png'] }] };
    const r = (p && p.path) ? { canceled: false, filePath: p.path }
      : ((win && !win.isDestroyed()) ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts));
    if (!r || r.canceled || !r.filePath) return { ok: false, canceled: true };
    const fallback = fs.readFileSync(path.join(__dirname, 'assets', 'icon.png'));
    fs.writeFileSync(r.filePath, personas.exportBuffer(id, format, fallback));
    return { ok: true, path: r.filePath };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('persona:reveal', () => { fs.mkdirSync(personas.dir, { recursive: true }); shell.openPath(personas.dir); return { ok: true }; });

/* 详情卡实时硬件数据（菜单打开时开始采样，关闭后缓存一分钟后自动收进程） */
ipcMain.handle('sysinfo:start', () => { console.log('SYSINFO_IPC_START'); sysinfo.start((d) => send('sysinfo', d), (l) => console.log(l)); return { ok: true }; });
/* 导演层常驻的轻量采样：只 CPU/内存，不 spawn PowerShell */
ipcMain.handle('sysinfo:startLight', () => {
  sysinfo.startLight((d) => send('sysinfo', d), (l) => console.log(l));
  return { ok: true };
});
ipcMain.handle('director:get', () => readDirector());
ipcMain.handle('sysinfo:stop', () => { sysinfo.stop(); return { ok: true }; });
ipcMain.handle('sysinfo:get', () => sysinfo.latest() || sysinfo.sample());

/* SAO 菜单需要：当前屏工作区（不含任务栏）/ 退出 / 开机自启查询与设置 */
/* ---------- 外置皮肤包：页面读当前皮肤配置 / 打开皮肤目录 ---------- */
ipcMain.handle('skin:get', () => {
  const dir = activeSkinDir();
  if (!dir) return { ok: false, reason: 'no-active-skin' };
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'skin.json'), 'utf8'));
    return { ok: true, slug: path.basename(dir), name: j.name || path.basename(dir), actions: j.actions || {} };
  } catch (e) {
    return { ok: false, reason: 'read-failed', error: String(e && e.message || e) };
  }
});
ipcMain.handle('skin:openFolder', () => {
  const dir = activeSkinDir() || SKIN_ROOT;
  try { fs.mkdirSync(dir, { recursive: true }); shell.openPath(dir); return { ok: true, dir }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* ---------- 动画片段循环配置（<userData>/animation-loop.json）----------
   与聊天设置（settings.json / config:set）**完全独立**：写这份配置不碰 settings.json，
   也不会重启或终止 harness 进程。页面通过 window.petHost.animationLoop.get()/set() 使用。
   校验与原子落盘都在 animation-loop-config.js 里（有独立单测）；启动时只注册、不写文件。
   片段上界（当前动作视频的真实 duration）由页面处理，主进程不裁剪。 */
const animationLoop = createAnimationLoopStore({
  file: path.join(app.getPath('userData'), 'animation-loop.json'),
});
ipcMain.handle('animation-loop:get', () => animationLoop.get());
ipcMain.handle('animation-loop:set', (_e, cfg) => animationLoop.set(cfg));

/* ---------- 桌面走动配置（<userData>/walk.json）----------
   范围 + 巡游开关。默认「不巡游、范围=整个工作区」，没有文件也能跑。
   读的时候顺手按当前窗口尺寸换算一次：换屏/改分辨率/DPI 变过之后，
   旧坐标系里的范围会整块跑到窗口外，必须先按比例搬回来再交给页面。 */
function walkGet() {
  const got = walkStore.get();
  if (!win || win.isDestroyed()) return got;
  try {
    const b = win.getContentBounds();
    const scaled = walkRescale(got.config, { width: b.width, height: b.height });
    /* 只有**值真的变了**才落盘。walkRescale 每次都返回新对象，按引用比较会让每次读都重写
       walk.json（同值也写），既无谓改文件时间戳，也与「只读不写」的语义不符。 */
    if (!walkSameConfig(got.config, scaled)) {
      const w = walkStore.set(scaled);
      if (w.ok) return Object.assign({}, got, { config: w.config, rescaled: true });
    }
  } catch (e) { /* 取不到窗口尺寸就原样返回，页面侧还有一次夹取 */ }
  return got;
}
ipcMain.handle('walk:get', () => walkGet());
ipcMain.handle('walk:set', (_e, cfg) => {
  const r = walkStore.set(cfg);
  if (r.ok) console.log('WALK_CFG ' + JSON.stringify({ enabled: r.config.enabled, rect: r.config.rect, speed: r.config.speed }));
  return r;
});

/* ---------- 本地媒体演出（听音乐 / 看视频时自动演一段） ----------
   探测进程默认**不启动**：只有用户在设置里打开开关（settings.json 的 media.show.enabled）
   才会起那个常驻 PowerShell。默认关 = 默认零开销、零额外进程。
   推送用 media:state，页面侧逻辑在 web/media-show-page.js。 */
const mediaShow = createMediaShow({});
mediaShow.setEmitter((ch, payload) => send(ch, payload));

function mediaCfgFromDisk() {
  const raw = loadCfgRaw().media || {};
  const show = raw.show || {};
  return {
    enabled: !!show.enabled,
    pollMs: Number(show.pollMs) || 2000,
    startMs: Number(show.startMs) || 1200,
    stopMs: Number(show.stopMs) || 2500,
  };
}
/* 开机按保存的开关恢复；游戏模式生效期间不启动 */
function bootMediaShow() {
  const c = mediaCfgFromDisk();
  mediaShow.apply(c);
  if (c.enabled) console.log('MEDIA_SHOW ' + JSON.stringify(mediaShow.get()));
  return c;
}
ipcMain.handle('media:get', () => ({ ok: true, state: mediaShow.get(), cfg: mediaCfgFromDisk() }));
ipcMain.handle('media:set', (_e, patch) => {
  const cur = loadCfgRaw();
  const next = Object.assign({}, cur);
  const media = Object.assign({}, cur.media || {});
  const show = Object.assign({ enabled: false, pollMs: 2000, startMs: 1200, stopMs: 2500 },
                             media.show || {}, (patch && patch.show) || {});
  show.enabled = !!show.enabled;
  for (const k of ['pollMs', 'startMs', 'stopMs']) {
    const n = Number(show[k]);
    if (!Number.isFinite(n) || n <= 0) return { ok: false, error: '参数必须是正数：' + k };
  }
  if (show.pollMs < 500) return { ok: false, error: '采样间隔不能小于 500ms' };
  media.show = show;
  next.media = media;
  try {
    const tmp = CFG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, CFG_FILE);
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  /* 游戏模式生效时不真的起探测进程，直接把开关记下来，等退出游戏模式再起 */
  const r = gameMode.active ? { ok: true, state: mediaShow.get() } : mediaShow.apply(show);
  return Object.assign({ ok: true, cfg: mediaCfgFromDisk() }, r);
});
/* 设置面板的「现在试试」：跑一次采样，立刻告诉用户系统认到了什么 */
ipcMain.handle('media:probeOnce', () => mediaShow.probeOnce());
ipcMain.handle('media:diag', () => ({
  ok: true, state: mediaShow.get(), cfg: mediaCfgFromDisk(),
  script: probeScript(), exists: fs.existsSync(probeScript()), cs: fs.existsSync(probeCs()),
  selfPid: process.pid,
}));

/* 皮肤文件变更 → 自动重载页面（编辑器点「应用到桌宠」后无需手动重启）。
   只比对 skin.json 的 mtime+size，2.5s 一次，开销可忽略；重载后位置由 pet-state.json 恢复。 */
let skinSig = '';
function skinSignature(){
  const dir = activeSkinDir();
  if (!dir) return '';
  try { const s = fs.statSync(path.join(dir, 'skin.json')); return dir + '|' + s.mtimeMs + '|' + s.size; }
  catch (e) { return dir + '|missing'; }
}
function watchSkin(){
  skinSig = skinSignature();
  setInterval(() => {
    const s = skinSignature();
    if (s === skinSig) return;                 // 含空签名：皮肤被删掉也照样重载一次，回落到内置素材
    skinSig = s;
    if (win && !win.isDestroyed()) { console.log('SKIN_CHANGED ' + (s ? 'reload' : 'removed->builtin')); try { win.webContents.reload(); } catch (e) {} }
  }, 2500);
}

ipcMain.handle('pet:workarea', () => {
  try {
    /* 选窗口所在屏，并把工作区转换为渲染器的窗口内坐标。
       光标所在屏、显示器的全局原点都不能直接用于网页 CSS 定位。 */
    if (!win || win.isDestroyed()) return null;
    const bounds = win.getContentBounds();
    const d = screen.getDisplayMatching(bounds);
    const left = Math.max(bounds.x, d.workArea.x), top = Math.max(bounds.y, d.workArea.y);
    const right = Math.min(bounds.x + bounds.width, d.workArea.x + d.workArea.width);
    const bottom = Math.min(bounds.y + bounds.height, d.workArea.y + d.workArea.height);
    return { x: left - bounds.x, y: top - bounds.y,
      width: Math.max(0, right - left), height: Math.max(0, bottom - top),
      displayId: d.id };
  } catch (e) { return null; }
});
/* 多屏：列出所有显示器 + 切换桌宠所在屏幕 */
ipcMain.handle('pet:displays', () => {
  try {
    return { ok: true, displays: sortedDisplays(), currentId: currentDisplayId() };
  } catch (e) { return { ok: false, displays: [], currentId: null, error: e.message }; }
});
ipcMain.handle('pet:setDisplay', (_e, id) => {
  try { return moveToDisplay(id); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.on('pet:quit', () => { quitting = true; app.quit(); });
ipcMain.handle('pet:autostart', (_e, on) => {
  if (on === null || on === undefined) { const i = autoLaunchInfo(); return { on: i.on, blocked: i.blocked }; }
  const ok = setAutoLaunch(!!on);
  const i = autoLaunchInfo();
  return { on: i.on, blocked: i.blocked, applied: ok };
});

/* 面板（搜索/聊天）打开期间的全局 Esc 兜底：
   窗口是全屏透明+点击穿透，用户点一下桌面就会失焦，页面收不到 keydown → Esc 关不掉面板。
   面板打开时临时注册全局 Escape（关闭即注销），保证"随时可以按 Esc 退出"。 */
let escGuard = false;
function setEscGuard(on) {
  on = !!on;
  if (gameMode.active) on = false;
  if (on === escGuard) return;
  escGuard = on;
  try {
    if (on) globalShortcut.register('Escape', () => { if (win && !win.isDestroyed()) win.webContents.send('pet:esc'); });
    else globalShortcut.unregister('Escape');
  } catch (e) { console.log('ESC_GUARD_ERROR ' + e.message); }
  console.log('ESC_GUARD ' + on);
}
ipcMain.on('pet:panel', (_e, open) => setEscGuard(open));

/* 搜索框需要键盘输入 → 打开时让窗口可交互并抢焦点，关闭时把焦点还回去 */
/* 页面 → 主进程：点击穿透开关。**这是全屏透明窗不吞鼠标的关键**
   （它曾在我改代码时被误删，症状是"打开面板后同屏所有窗口都点不动"）*/
let lastInteractive = null;
function setMouseInteractive(on, force = false){
  if (!win || win.isDestroyed()) return;
  on=!!on;
  if (gameMode.active) on = false;        // 游戏模式：完全穿透，且 forward:false → Electron 卸掉全局低级鼠标钩子
  if(!force && lastInteractive===on)return;
  win.setIgnoreMouseEvents(!on, { forward: !gameMode.active });
  lastInteractive=on;
}
ipcMain.on('pet:interactive', (_e, on) => setMouseInteractive(on));

/* ---------- 走动范围框选（页面拉一个全屏遮罩让用户拖矩形）----------
   框选期间必须**整窗可交互**（否则鼠标落在空白处仍被穿透，拖不出矩形），
   这是继「拖动中」之后第二个允许强制可交互的场景，所以：
     · 结束后一定 setMouseInteractive(false, true) 恢复穿透（页面取消/失焦/Esc 都走这条）
     · 游戏模式统一切断，恢复穿透并通知页面收遮罩
   用全局 Esc 兜底：窗口失焦时页面收不到 keydown，用户按 Esc 就再也退不出框选。 */
let walkSelecting = false;
function setWalkSelecting(on) {
  on = !!on;
  if (gameMode.active) on = false;
  if (walkSelecting === on) return;
  walkSelecting = on;
  setMouseInteractive(on, true);
  setEscGuard(on);
  console.log('WALKSEL ' + on);
}
ipcMain.on('pet:walkselect', (_e, on) => setWalkSelecting(on));

// Cursor sampling is independent of forwarded mouse events. After reload Windows
// may no longer forward moves to the new renderer while the window is click-through.
ipcMain.handle('pet:cursor', () => {
  if(!win || win.isDestroyed())return null;
  const point=screen.getCursorScreenPoint(), bounds=win.getContentBounds();
  const zoom=win.webContents.getZoomFactor()||1;
  return {x:(point.x-bounds.x)/zoom, y:(point.y-bounds.y)/zoom,
    inside:point.x>=bounds.x && point.y>=bounds.y && point.x<bounds.x+bounds.width && point.y<bounds.y+bounds.height};
});

/* 页面 → 主进程：保存位置/大小（**合并**进已有状态，别覆盖掉 harness 配置等字段） */
ipcMain.on('pet:save', (_e, s) => {
  if (!s || typeof s.x !== 'number') return;
  const cur = loadState();
  saveState(Object.assign({}, cur, { x: s.x, y: s.y, size: s.size }));
});

ipcMain.on('pet:focus', (_e, on) => {
  if (!win || win.isDestroyed()) return;
  /* 只抢键盘焦点，**绝不碰鼠标穿透**：原来这里写了 setIgnoreMouseEvents(false)，
     一开面板就把整个全屏窗口变成鼠标黑洞，同屏其它窗口全点不动（用户实测 2026-09-19）。*/
  if (on) win.focus();
  else setTimeout(() => { if (win && !win.isDestroyed()) win.blur(); }, 60);
});

/* ---------- 全局热键（游戏模式时要整体释放，所以收成函数） ---------- */
function registerHotkeys() {
  if (searchHotkey || chatHotkey) return;
  // 唤起文件搜索框的全局热键：按候选顺序试，第一个注册成功的就用（都已占用则只留托盘/菜单入口）
  for (const hk of SEARCH_HOTKEYS) {
    try {
      if (globalShortcut.register(hk, () => {
        if (win && !win.isDestroyed()) win.webContents.send('pet:open-search');
      })) { searchHotkey = hk; break; }
    } catch (e) { /* 试下一个 */ }
  }
  console.log('HOTKEY ' + (searchHotkey || '(无可用，已退化为托盘入口)'));
  for (const hk of CHAT_HOTKEYS) {
    try {
      if (globalShortcut.register(hk, () => { if (win && !win.isDestroyed()) win.webContents.send('pet:open-chat'); })) { chatHotkey = hk; break; }
    } catch (e) { /* 试下一个 */ }
  }
  console.log('CHAT_HOTKEY ' + (chatHotkey || '(无可用)'));
}
function unregisterHotkeys() {
  try { globalShortcut.unregisterAll(); } catch (e) {}
  searchHotkey = ''; chatHotkey = ''; escGuard = false;
}

/* ---------- 游戏模式（反作弊兼容） ----------
   用户反馈：桌宠开着时，腾讯 ACE（三角洲/LOL/无畏契约/鸣潮/终末地…）报「检测到系统环境存在异常」。
   本机用 Frida 实测桌宠运行期做的、反作弊最在意的几件事（交付目录 logs/audit_*.json）：
     ① setIgnoreMouseEvents(true,{forward:true}) 让 Electron 装一个**全局低级鼠标钩子 WH_MOUSE_LL**
        （electron v44 shell/browser/native_window_views_win.cc SetForwardMouseMessages），全系统鼠标移动都先过桌宠；
     ② 4 个全局热键 RegisterHotKey（Ctrl+Alt+F/D 等）；
     ③ 一个盖满全屏、置顶到 screen-saver 级别的透明层叠窗口（"透明覆盖层"正是透视外挂的典型形态）。
   桌宠不注入任何进程、不读别的进程内存、没有驱动。上面三件都能撤：
   检测到反作弊进程 → 卸钩子(forward:false) + 释放全部热键 + 隐藏窗口 + 停采样；它退出后自动恢复。
   这不是"绕过/对抗"反作弊，而是游戏期间桌宠主动退成一个只剩托盘图标的空进程。 */
const GAME_GUARD_PROCS = ['SGuard64.exe', 'SGuardSvc64.exe', 'ACE-Tray.exe',                // 腾讯 ACE
  'EasyAntiCheat.exe', 'EasyAntiCheat_EOS.exe', 'BEService.exe', 'vgc.exe'];               // EAC / BattlEye / Vanguard
const GAMEMODE_POLL_MS = parseInt(process.env.PET_GAMEMODE_POLL_MS || '', 10) || 8000;
const gameMode = { active: false, reason: '', since: 0, manual: '', lastScan: 0, scans: 0, timer: null };

/* 显示桌宠的统一入口：最小化态先 restore 再 show（show 本身不保证解除最小化）。
   游戏模式 active 时保持隐藏——游戏期间桌宠不应因 second-instance / 其它入口弹出来。
   几何校准由 win 的 show/restore 事件负责，这里只负责把窗口恢复到可见态。 */
function showPetWindow(reason) {
  if (edge.status().state !== 'idle') edge.stop({ restore: true, reason: 'show-pet' });
  if (!win || win.isDestroyed() || gameMode.active) return false;
  try {
    if (win.isMinimized()) win.restore();
    win.show();
  } catch (e) { return false; }
  syncWindowDisplayNowAndLater(reason || 'show');
  return true;
}
function showPetWindowInactive(reason) {
  if (!win || win.isDestroyed() || gameMode.active) return false;
  try {
    if (win.isMinimized()) win.restore();
    win.showInactive();
  } catch (e) { return false; }
  syncWindowDisplayNowAndLater(reason || 'show-inactive');
  return true;
}
function gameModeCfg() {
  const raw = loadCfgRaw().gameMode || {};
  return { auto: raw.auto !== false, extra: Array.isArray(raw.extraProcs) ? raw.extraProcs.filter((x) => typeof x === 'string') : [] };
}
/** 异步列进程名（tasklist 一次约 30ms CPU，8 秒一次）；只看名字，不打开别的进程 */
function listProcNames() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 8000 },
      (err, out) => {
        if (err || !out) return resolve(null);
        let txt = '';
        try { txt = new TextDecoder('gbk').decode(out); } catch (e) { txt = String(out); }
        const set = new Set();
        for (const line of txt.split(/\r?\n/)) { const m = /^"([^"]+)"/.exec(line); if (m) set.add(m[1].toLowerCase()); }
        resolve(set);
      });
  });
}
async function scanGameGuard() {
  const cfg = gameModeCfg();
  const names = await listProcNames();
  gameMode.lastScan = Date.now(); gameMode.scans++;
  if (!names) return null;
  return [...GAME_GUARD_PROCS, ...cfg.extra].find((p) => names.has(p.toLowerCase())) || '';
}
function applyGameMode(on, reason) {
  on = !!on;
  if (on === gameMode.active) { if (on) gameMode.reason = reason || gameMode.reason; return; }
  gameMode.active = on; gameMode.reason = on ? (reason || '') : ''; gameMode.since = Date.now();
  console.log('GAMEMODE ' + JSON.stringify({ on, reason: gameMode.reason }));
  if (on) {
    try { edge.stop({ restore: false, reason: 'gamemode' }); } catch (e) {}
    unregisterHotkeys();
    try { sysinfo.stop(); sysinfo.stopLight(); } catch (e) {}
    /* 媒体演出：游戏期间绝不留常驻 PowerShell，也不让页面继续演（反作弊场景要求最少钩子/进程） */
    try { mediaShow.suspend('gamemode'); } catch (e) {}
    /* 走动框选：游戏期间不留整窗可交互的遮罩（必须先撤，否则吞鼠标） */
    if (walkSelecting) { setWalkSelecting(false); send('pet:walksel-cancel', { reason: 'gamemode' }); }
    setMouseInteractive(false, true);                 // forward:false → 卸 WH_MOUSE_LL
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:gamemode', { on: true, reason: gameMode.reason }); } catch (e) {}
      try { win.setAlwaysOnTop(false); win.hide(); } catch (e) {}
    }
  } else {
    if (win && !win.isDestroyed()) {
      try { win.setAlwaysOnTop(true, bootGuard.level >= 3 ? 'normal' : 'screen-saver'); } catch (e) {}
      showPetWindowInactive('gamemode-off');
      try { win.webContents.send('pet:gamemode', { on: false }); } catch (e) {}
    }
    setMouseInteractive(false, true);                 // 回到默认：穿透 + forward（页面按命中再打开交互）
    registerHotkeys();
    /* 退出游戏模式后，按用户开关恢复媒体探测（开关是关的就什么都不做） */
    try { mediaShow.resume(); } catch (e) {}
  }
  if (tray && !tray.isDestroyed()) {
    try { tray.setToolTip(on ? 'DeepSeek-猫鲸（游戏模式：' + (gameMode.reason || '手动') + '）' : 'DeepSeek-猫鲸'); tray.setContextMenu(buildTrayMenu()); } catch (e) {}
  }
}
async function gameModeTick() {
  if (gameMode.manual === 'on') return applyGameMode(true, '手动开启');
  if (gameMode.manual === 'off') return applyGameMode(false);
  if (!gameModeCfg().auto) return applyGameMode(false);
  const hit = await scanGameGuard();
  if (hit === null) return;                          // tasklist 失败：保持现状，别抖
  applyGameMode(!!hit, hit);
}
function startGameModeWatch() {
  if (gameMode.timer) return;
  const tick = () => { gameModeTick().catch((e) => console.log('GAMEMODE_ERR ' + ((e && e.message) || e))); };
  tick();
  gameMode.timer = setInterval(tick, GAMEMODE_POLL_MS);
}
function setGameModeManual(v) {                      // 'on' | 'off' | ''(自动)
  gameMode.manual = v || '';
  return gameModeTick();
}
function saveGameModeAuto(on) {
  const cur = loadCfgRaw();
  cur.gameMode = Object.assign({}, cur.gameMode || {}, { auto: !!on });
  try { fs.writeFileSync(CFG_FILE, JSON.stringify(cur, null, 2)); } catch (e) {}
}
ipcMain.handle('gamemode:get', () => {
  const es = edge.status();
  const edgeOn = es.state === 'running';
  return { active: gameMode.active || edgeOn, reason: gameMode.active ? gameMode.reason : (edgeOn ? 'edge' : ''), manual: gameMode.manual,
    auto: gameModeCfg().auto, scans: gameMode.scans, procs: GAME_GUARD_PROCS.concat(gameModeCfg().extra), edge: es };
});
/* 贴边爬行：控制面板 / 自动化入口（head=纯探头、bow=领结；游戏模式中 start 会拒绝） */
ipcMain.handle('edge:get', () => edge.status());
ipcMain.handle('edge:start', (_e, style) => edge.start(style));
ipcMain.handle('edge:stop', () => edge.stop({ restore: true, reason: 'panel' }));

/* ---------- 信息中枢：剪贴板 / 额度 / 消息 / 天气 / 待办 / 音乐 ----------
   设计要点：
   - 全部 source 可选，缺文件/起不来只影响它自己（infoHub 内部兜住），桌宠照常跑；
   - 弹窗（小卡片）画在主窗里、贴着角色，不另开窗口（主窗本来就铺满工作区）；
   - 面板（大窗）单独开 BrowserWindow，出问题也只死它自己。 */
let infoHub = null, hubWin = null;
/* 灵动岛：独立小窗，挂在桌宠头顶。数据源复用 mediaShow 与 infoHub 的事件，
   自己只负责「什么时候展开、显示什么、摆哪儿」。 */
const island = createIsland({
  getUserData: () => app.getPath('userData'),
  getPort: () => port,
  getPetWin: () => win,
  getMediaState: () => { try { return mediaShow.get(); } catch (e) { return null; } },
  /* 信息中枢已经开了 winnotify 这一源的话，岛就直接吃 infohub:note，不再另起一个探针 */
  hasHubNotify: () => {
    try {
      const st = infoHub && infoHub.getState ? infoHub.getState() : null;
      const s = st && (st.sources || []).find((x) => x.name === 'winnotify');
      return !!(s && s.enabled);
    } catch (e) { return false; }
  },
  /* 信息中枢摘要：待办 / 日程 / 未读邮件 / 天气，喂给胶囊里的「信息卡」态 */
  getInfo: () => {
    try {
      const sn = (infoHub && infoHub.getSnapshots) ? (infoHub.getSnapshots() || {}) : {};
      const todos = (sn.reminders && Array.isArray(sn.reminders.todos)) ? sn.reminders.todos : [];
      const todoOpen = todos.filter((t) => !t.done).length;
      const nextTodo = (todos.find((t) => !t.done) || {}).text || '';
      const today = (sn.calendar && Array.isArray(sn.calendar.today)) ? sn.calendar.today : [];
      const nextCal = today.length ? ((today[0].time ? today[0].time + ' ' : '') + (today[0].title || '')) : '';
      const unread = (sn.mail && typeof sn.mail.unread === 'number') ? sn.mail.unread : 0;
      const w = sn.weather || null;
      return {
        todoOpen: todoOpen, todoTotal: todos.length, nextTodo: nextTodo,
        calCount: today.length, nextCal: nextCal,
        unread: unread,
        weather: w ? { city: w.city || '', temp: w.temp, text: w.text || '' } : null,
      };
    } catch (e) { return null; }
  },
  openHud: () => { try { sendToPage('petAPI.openHud()'); } catch (e) {} },
  log: (m) => console.log(m),
});

/* 灵动岛启动：绑 IPC、按配置决定跑不跑。
   岛的「音乐/视频」两路依赖媒体探测进程，所以打开这两项时会把探测拉起来
   （只改内存里的开关，不动用户设置的 media.show.enabled 文件值）。 */
function startIsland() {
  try {
    island.bindIpc();
    const c = island.cfg();
    if (c.enabled && (c.music || c.video)) {
      try { mediaShow.apply({ enabled: true, pollMs: 600 }); } catch (e) {}
    }
    if (c.enabled) island.start();
    /* Agent 看板 / 信息卡原来各自贴在角色旁边，和胶囊抢同一片屏幕 ——
       胶囊开着的时候让页面把这两个浮层收起来，内容改由胶囊呈现。 */
    try { send('island:panels-off', !!c.enabled); } catch (e) {}
    console.log('ISLAND_READY ' + JSON.stringify(c));
  } catch (e) {
    console.log('ISLAND_INIT_ERR ' + ((e && e.message) || e));
  }
}

function startInfoHub() {
  try {
    const { createHub } = require('./infohub');
    infoHub = createHub({
      dataDir: app.getPath('userData'),
      appDir: __dirname,
      openHub: (tab) => sendToPage('petAPI.openHud(' + JSON.stringify(String(tab || '')) + ')'),
      emitToUi: (ch, payload) => {
        send(ch, payload);
        try { if (ch === 'infohub:note') island.notify(payload); } catch (e) {}
      },
      emitToHub: (ch, payload) => { try { if (hubWin && !hubWin.isDestroyed()) hubWin.webContents.send(ch, payload); } catch (e) {} },
    });
    infoHub.start()
      .then(() => {
        const st = infoHub.getState();
        console.log('INFOHUB_READY ' + JSON.stringify({ enabled: st.enabled, sources: st.sources.map((s) => s.name + ':' + (s.enabled ? (s.ready ? 'ok' : 'idle') : 'off')) }));
        // 页面可能比信息中枢先就绪（createWindow 早于 startInfoHub），此时渲染层拿到的是空兜底状态
        // → 启动完成后主动推一次真实状态，否则菜单/HUD 的总开关会显示成"关"
        try { send('infohub:enabled', { enabled: st.enabled, state: st }); } catch (e) {}
      })
      .catch((e) => console.log('INFOHUB_ERR ' + ((e && e.message) || e)));
  } catch (e) {
    console.log('INFOHUB_INIT_ERR ' + ((e && e.message) || e));
  }
}

/* 面板现在画在主窗里（贴着角色，SAO 风格 HUD），不再单开窗口。
   保留 openHubWindow 仅作调试兜底：环境变量 PET_HUB_WINDOW=1 时仍走独立窗口。 */
function openHubWindow(tab) {
  try {
    if (process.env.PET_HUB_WINDOW !== '1') {
      sendToPage('petAPI.openHud(' + JSON.stringify(String(tab || '')) + ')');
      return;
    }
    if (hubWin && !hubWin.isDestroyed()) {
      hubWin.show(); hubWin.focus();
      if (tab) { try { hubWin.webContents.send('infohub:tab', tab); } catch (e) {} }
      return;
    }
    const wa = screen.getPrimaryDisplay().workArea;
    const w = 470, h = Math.min(660, Math.max(480, wa.height - 80));
    hubWin = new BrowserWindow({
      width: w, height: h,
      x: Math.round(wa.x + (wa.width - w) / 2),
      y: Math.round(wa.y + (wa.height - h) / 2),
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, skipTaskbar: false, alwaysOnTop: true, show: false, title: '信息中枢',
      webPreferences: { preload: path.join(__dirname, 'preload-hub.js'), contextIsolation: true, nodeIntegration: false },
    });
    hubWin.setAlwaysOnTop(true, 'normal');
    hubWin.loadURL(`http://127.0.0.1:${port}/hub.html${tab ? ('?tab=' + encodeURIComponent(tab)) : ''}`);
    hubWin.once('ready-to-show', () => { if (hubWin && !hubWin.isDestroyed()) hubWin.show(); });
    hubWin.on('closed', () => { hubWin = null; });
  } catch (e) {
    console.log('INFOHUB_WIN_ERR ' + ((e && e.message) || e));
  }
}

ipcMain.handle('infohub:state', () => (infoHub ? infoHub.getState() : { enabled: false, sources: [], notes: [], note: {} }));
ipcMain.handle('infohub:setEnabled', (_e, on) => (infoHub ? infoHub.setEnabled(!!on) : { ok: false, error: '信息中枢未启动' }));
ipcMain.handle('infohub:do', (_e, action, arg) => (infoHub ? infoHub.doAction(action, arg) : { ok: false, error: '信息中枢未启动' }));
ipcMain.handle('infohub:noteAction', (_e, id, actionId) => (infoHub ? infoHub.noteAction(id, actionId) : { ok: false, error: '信息中枢未启动' }));
ipcMain.handle('infohub:snapshots', () => (infoHub ? infoHub.getSnapshots() : {}));
ipcMain.handle('infohub:notes', () => (infoHub ? infoHub.getState().notes : []));
ipcMain.handle('infohub:open', (_e, tab) => { openHubWindow(tab); return { ok: true }; });
ipcMain.handle('infohub:closeWindow', () => { try { if (hubWin && !hubWin.isDestroyed()) hubWin.close(); } catch (e) {} return { ok: true }; });

/* ---------- 生命周期 ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    /* 二次启动带 --edge-head / --edge-crawl：把请求交给已在跑的实例处理（避免多开助手进程）。
       同一样式已在启动/生效时直接忽略——重复拉起是保护，不能再触发「同一样式再点=退出」把贴边误关掉；换样式才切换。 */
    const want = parseEdgeCliStyle(argv || []);
    if (want) {
      const cur = edge.status();
      if (cur.state !== 'idle' && cur.style === want) {
        console.log('EDGE_SECOND_INSTANCE ' + JSON.stringify({ style: want, ok: false, error: cur.state === 'running' ? 'already-running' : 'already-starting' }));
        return;
      }
      const r = edge.start(want);
      console.log('EDGE_SECOND_INSTANCE ' + JSON.stringify({ style: want, ok: r.ok, error: r.error || '' }));
      return;
    }
    showPetWindow('second-instance');
  });
  // disable-features 只认最后一次 appendSwitch，必须拼成一份，不能各加各的
  app.commandLine.appendSwitch('disable-features',
    [...new Set(['CalculateNativeWinOcclusion', ...bootGuard.features])].join(','));
  app.whenReady().then(async () => {
    console.log('BOOTGUARD ' + JSON.stringify({ level: bootGuard.level, features: bootGuard.features,
      crashedLastTime: bootGuard.crashedLastTime, lastCrashedPhase: bootGuard.lastCrashedPhase,
      ime: bootGuard.ime, log: bootGuard.logPath }));
    // 按等级延迟建窗：让输入法的注入/初始化先跑完，再建透明窗口（避开注入竞态）
    if (bootGuard.delayMs > 0) await new Promise((r) => setTimeout(r, bootGuard.delayMs));
    await createWindow();
    startAgentDock();                              // Agent 看板：失败只记日志，不影响桌宠启动
    startInfoHub();                                // 信息中枢：同上，任何源起不来都不影响桌宠
    bootMediaShow();                               // 媒体演出：按保存的开关决定要不要起探测进程
    startIsland();                                 // 灵动岛：绑定 IPC + 起聚合循环
    watchSkin();                                   // 皮肤包变更 → 自动重载页面
    bootGuard.phase('ready');
    buildTray();
    reportUpdateResult();                          // 上次升级的回执 → toast（失败也带日志文件名）
    // 启动阶段最忙的几秒里不跑后台任务：等窗口显示 + 首帧就绪后再等 15 秒跑一次更新检查
    // （顺带预热聊天运行时探测）。详见 scheduleStartupIdleTasks() 的注释与实测数据。
    scheduleStartupIdleTasks();
    if (AUTOSTART) {                                   // --autostart=on|off：命令行设置（托盘里也有开关）
      const want = ['on', '1', 'true', 'yes'].includes(AUTOSTART.toLowerCase());
      const applied = setAutoLaunch(want);
      const info = autoLaunchInfo();
      console.log('AUTOSTART_SET ' + JSON.stringify({ requested: AUTOSTART, applied, info }));
    }
    if (GAMEMODE_ARG) gameMode.manual = GAMEMODE_ARG;
    if (GAMEMODE_ARG !== 'on') registerHotkeys();
    if (tray) tray.setContextMenu(buildTrayMenu());     // 菜单里显示实际热键
    startGameModeWatch();                               // 反作弊兼容：检测到 ACE 等就进游戏模式
    // --edge-head / --edge-crawl：窗口与托盘就绪、游戏模式首轮判定之后再拉起（ready 前普通桌宠可见）
    if (EDGE_CLI_STYLE) {
      setTimeout(() => {
        const r = edge.start(EDGE_CLI_STYLE);
        console.log('EDGE_CLI ' + JSON.stringify({ style: EDGE_CLI_STYLE, ok: r.ok, error: r.error || '' }));
      }, 650);
    }
    // --searchtest=<query>：命令行跑一次搜索并打印 JSON（后端自检用）
    if (SEARCHTEST !== undefined) {
      setTimeout(async () => {
        const r = await searchEverything(SEARCHTEST, 5);
        console.log('SEARCHTEST ' + JSON.stringify(r));
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 800);
    }
    // --detecttest：打印环境探测结果（发布验收用：harness 仓库 / es.exe / node 来源）
    if (DETECTTEST) {
      setTimeout(async () => {
        const repo = detectRepo(true);
        const es = esPath();
        const inst = await detectEsInstance(true);
        const nx = resolveNode();
        console.log('DETECTTEST ' + JSON.stringify({
          version: APP_VERSION,
          repo, repoOk: isRepoDir(repo),
          repoFromEnv: !!(process.env.DSH_HARNESS_REPO || process.env.DSH_HARNESS_SRC),
          esExe: es, esExeOk: !!es && fs.existsSync(es), esInstance: inst,
          node: nx, nodeIsElectron: nx === process.execPath,
          nodeVersion: process.versions.node, electron: process.versions.electron,
          userData: app.getPath('userData'),
        }));
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 800);
    }
    // --repotest=<目录>：检验"浏览…"选目录后的归一化（发布验收用）
    if (REPOTEST !== undefined) {
      const root = resolvePickedRepo(REPOTEST);
      console.log('REPOTEST ' + JSON.stringify({ picked: REPOTEST, path: root || REPOTEST, valid: !!root }));
      if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
    }
    // --mirrortest：菜单翻到右侧时，抬手动画应水平镜像（且绕站姿中轴翻、角色不位移、命中不错位）
    if (MIRRORTEST) {
      setTimeout(async () => {
        const checks = [];
        const shots = [];
        const chk = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: detail === undefined ? null : detail }); };
        const wc = win && win.webContents;
        const ev = (expr) => wc.executeJavaScript(expr, true);
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const rectOf = (sel) => ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
          return {x:b.left,y:b.top,w:b.width,h:b.height,right:b.right,bottom:b.bottom};})()`);
        const crop = async (name, rect, pad, petRect) => {
          const x = Math.max(0, Math.round(rect.x - pad)), y = Math.max(0, Math.round(rect.y - pad));
          const width = Math.round(rect.w + pad * 2), height = Math.round(rect.h + pad * 2);
          const img = await wc.capturePage({ x, y, width, height });
          const file = path.join(app.getPath('temp'), name);
          fs.writeFileSync(file, img.toPNG());
          const size = img.getSize();
          shots.push({ name, file, crop: { x, y, width, height }, img: size, pet: petRect || null, pad });
          return size;
        };
        const parseMatrix = (t) => {
          const m = /matrix\(([^)]+)\)/.exec(t || '');
          if (!m) return null;
          const v = m[1].split(',').map((s) => parseFloat(s));
          return { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] };
        };
        try {
          await ev('new Promise(r=>{ if(window.__petInitOK) r(true); else addEventListener("load",()=>setTimeout(()=>r(!!window.__petInitOK),500)); })');
          await ev('petAPI.closeMenu()');
          await sleep(250);

          // ---- A）桌宠贴左边缘 → 左边放不下 → 菜单应翻到右侧、动画应镜像 ----
          await ev('petAPI.setPos(6, 300); petAPI.openMenu(); true');
          await sleep(800);
          const petA = await rectOf('#pet'), menuA = await rectOf('#sao');
          const msA = await ev('petAPI.__mirrorState()');
          chk('A 菜单在桌宠右侧', menuA.x >= petA.right - 1, { menuLeft: Math.round(menuA.x), petRight: Math.round(petA.right) });
          chk('A 动画已镜像', msA.on === true && msA.cls === true, { on: msA.on, cls: msA.cls });
          const mxA = parseMatrix(msA.video && msA.video.computed);
          const originXA = parseFloat((msA.video && msA.video.computedOrigin) || '0');
          const W = msA.video ? msA.video.rect.w : 0;
          chk('A 镜像矩阵：x 轴翻转、绕站姿中轴、无额外平移',
              !!mxA && mxA.a < 0 && Math.abs(mxA.e) <= 0.5 && Math.abs(originXA - msA.axis * W) <= 1.5,
              { a: mxA && mxA.a, e: mxA && mxA.e, originX: originXA, expectOriginX: msA.axis * W, videoW: W,
                petW: msA.petRect && msA.petRect.w, cssW: msA.video && msA.video.cssW, optSize: msA.optSize });
          chk('A 抬手指向右', msA.tip.xNorm > 0.5 && msA.tip.dir === 1, { tipXNorm: +msA.tip.xNorm.toFixed(4), dir: msA.tip.dir });

          // ---- C）命中测试一致性：镜像后 hitTest(px) 必须等于"未镜像画面在 2a-px 处的 alpha" ----
          const hitRes = await ev(`(()=>{
            const N = 26, bad = [], sampled = [];
            let solid = 0, holes = 0;
            for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
              const px = (i + 0.5) / N, py = (j + 0.5) / N;
              const raw = petAPI.__rawAlpha(2 * ${msA.axis} - px, py);
              const raw2 = petAPI.__rawAlpha(px, py);
              if (raw === null) continue;
              const expect = raw > 24, got = petAPI.__hit(px, py);
              if (expect !== got) bad.push({ px: +px.toFixed(3), py: +py.toFixed(3), expect, got });
              if (expect) solid++; else holes++;
              sampled.push(raw2 > 24 ? 1 : 0);
            }
            return { bad, solid, holes, total: sampled.length };
          })()`);
          chk('C 命中与镜像画面一致（像素级）', hitRes.bad.length === 0,
              { mismatches: hitRes.bad.slice(0, 6), count: hitRes.bad.length });
          chk('C 对照样本既含实心也含透明（不是空图假通过）', hitRes.solid > 20 && hitRes.holes > 20,
              { solid: hitRes.solid, holes: hitRes.holes, total: hitRes.total });

          // ---- E）像素级：同一冻结帧，开/关镜像两次截图（交给外部脚本比对翻面等价性）----
          await ev('petAPI.__freezeFrame(1.0)');
          await sleep(400);
          await crop('mirror-on.png', petA, 8, petA);
          await ev('petAPI.__forceMirror(false)');
          await sleep(300);
          await crop('mirror-off.png', petA, 8, petA);
          await ev('petAPI.__forceMirror(true)');
          await sleep(300);
          await crop('mirror-on2.png', petA, 8, petA);          // 复现性：与第一张应几乎一致
          await crop('mirror-off-shift.png', { x: petA.x + 40, y: petA.y, w: petA.w, h: petA.h }, 8, petA);   // 负例对照
          chk('E 已产出比对图（on / off / on2 / 负例）', shots.length >= 4, { files: shots.map((s) => s.name) });

          // ---- B）桌宠贴右边缘 → 菜单翻到左侧、动画不镜像 ----
          await ev('petAPI.closeMenu()'); await sleep(250);
          await ev(`petAPI.setPos(innerWidth - document.getElementById('pet').getBoundingClientRect().width - 6, 300); petAPI.openMenu(); true`);
          await sleep(800);
          const petB = await rectOf('#pet'), menuB = await rectOf('#sao');
          const msB = await ev('petAPI.__mirrorState()');
          chk('B 菜单在桌宠左侧', menuB.right <= petB.x + 1, { menuRight: Math.round(menuB.right), petLeft: Math.round(petB.x) });
          chk('B 动画未镜像', msB.on === false && msB.cls === false, { on: msB.on, cls: msB.cls });
          const mxB = parseMatrix(msB.video && msB.video.computed);
          chk('B 变换回到未镜像（x 轴正）', !!mxB && mxB.a > 0, { a: mxB && mxB.a });
          chk('B 抬手指向左', msB.tip.xNorm < 0.5 && msB.tip.dir === -1, { tipXNorm: +msB.tip.xNorm.toFixed(4), dir: msB.tip.dir });

          // ---- D）关菜单后镜像复位 ----
          await ev('petAPI.closeMenu()'); await sleep(400);
          const msD = await ev('petAPI.__mirrorState()');
          const mxD = parseMatrix(msD.video && msD.video.computed);
          chk('D 关菜单后镜像复位', msD.on === false && msD.cls === false && !!mxD && mxD.a > 0,
              { on: msD.on, cls: msD.cls, a: mxD && mxD.a });

          // ---- P）**面板场景**（文件搜索翻到右侧）：与菜单同一套像素级验收 --------------
          //   用户反馈过：菜单会镜像，但搜索/聊天/设置/自检这些面板翻到右侧时没镜像 —— 这里专门盯这条。
          const pShots = [];
          const cropP = async (name, rect, pad, petRect) => {
            const x = Math.max(0, Math.round(rect.x - pad)), y = Math.max(0, Math.round(rect.y - pad));
            const width = Math.round(rect.w + pad * 2), height = Math.round(rect.h + pad * 2);
            const img = await wc.capturePage({ x, y, width, height });
            const file = path.join(app.getPath('temp'), name);
            fs.writeFileSync(file, img.toPNG());
            pShots.push({ name, file, crop: { x, y, width, height }, img: img.getSize(), pet: petRect || null, pad });
          };
          await ev('petAPI.closeMenu()'); await sleep(250);
          await ev('petAPI.setPos(6, 300); petAPI.openSearch(); true');       // 贴左边缘 → 搜索面板必须翻到右侧
          await sleep(900);
          const petP = await rectOf('#pet'), scrP = await rectOf('#search');
          const msP = await ev('petAPI.__mirrorState()');
          chk('P 搜索面板在桌宠右侧', scrP.x >= petP.right - 1, { panelLeft: Math.round(scrP.x), petRight: Math.round(petP.right) });
          chk('P 面板在右 → 动画已镜像（本次修的 bug）', msP.on === true && msP.cls === true, { on: msP.on, cls: msP.cls });
          const mxP = parseMatrix(msP.video && msP.video.computed);
          const originXP = parseFloat((msP.video && msP.video.computedOrigin) || '0');
          chk('P 镜像矩阵与菜单同一套（绕站姿中轴、无额外平移）',
              !!mxP && mxP.a < 0 && Math.abs(mxP.e) <= 0.5 && Math.abs(originXP - msP.axis * (msP.video ? msP.video.rect.w : 0)) <= 1.5,
              { a: mxP && mxP.a, e: mxP && mxP.e, originX: originXP });
          chk('P 抬手指向右', msP.tip.xNorm > 0.5 && msP.tip.dir === 1, { tipXNorm: +msP.tip.xNorm.toFixed(4), dir: msP.tip.dir });
          await ev('petAPI.__freezeFrame(1.0)'); await sleep(400);
          await cropP('p-mirror-on.png', petP, 8, petP);
          await ev('petAPI.__forceMirror(false)'); await sleep(300);
          await cropP('p-mirror-off.png', petP, 8, petP);
          await ev('petAPI.__forceMirror(true)'); await sleep(300);
          await cropP('p-mirror-on2.png', petP, 8, petP);
          await cropP('p-mirror-off-shift.png', { x: petP.x + 40, y: petP.y, w: petP.w, h: petP.h }, 8, petP);
          chk('P 已产出面板场景比对图（on / off / on2 / 负例）', pShots.length >= 4, { files: pShots.map((s) => s.name) });
          // 角色贴右边缘 → 面板翻到左侧 → 不应镜像
          await ev('petAPI.closeSearch()'); await sleep(200);
          await ev(`petAPI.setPos(innerWidth - document.getElementById('pet').getBoundingClientRect().width - 6, 300); petAPI.openSearch(); true`);
          await sleep(800);
          const petP2 = await rectOf('#pet'), scrP2 = await rectOf('#search');
          const msP2 = await ev('petAPI.__mirrorState()');
          chk('P2 面板在左侧时不镜像', scrP2.right <= petP2.x + 1 && msP2.on === false,
              { panelRight: Math.round(scrP2.right), petLeft: Math.round(petP2.x), on: msP2.on });
          await ev('petAPI.closeSearch()'); await sleep(300);
          const msP3 = await ev('petAPI.__mirrorState()');
          chk('P3 关掉面板后镜像复位', msP3.on === false, { on: msP3.on });
          const pFailed = checks.filter((c) => !c.ok && /^P/.test(c.name));
          console.log('MIRRORTEST_PANEL ' + JSON.stringify({
            ok: pFailed.length === 0, passed: pShots.length && pFailed.length === 0 ? 1 : 0, total: 1,
            checks: checks.filter((c) => /^P/.test(c.name)), shots: pShots, axis: msP.axis,
            verdict: pFailed.length ? 'FAIL' : 'PASS',
          }));

          const failed = checks.filter((c) => !c.ok);
          console.log('MIRRORTEST ' + JSON.stringify({
            ok: failed.length === 0, passed: checks.length - failed.length, total: checks.length,
            checks, shots, axis: msA.axis, verdict: failed.length ? 'FAIL' : 'PASS',
          }));
        } catch (e) {
          console.log('MIRRORTEST ' + JSON.stringify({ ok: false, error: (e && e.message) || String(e) }));
        }
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 1200);
    }
    // --chattest=<消息>：命令行跑一次 harness 聊天（后端自检）
    const chatTest = (process.argv.find((a) => a.startsWith('--chattest=')) || '').split('=')[1];
    if (chatTest !== undefined) {
      setTimeout(async () => {
        const h = ensureHarness();
        const seen = { text: '', tools: [], err: '', reason: null };
        let done = null;
        const waitTurn = new Promise((res2) => { done = res2; });
        h.onEvent = ((orig) => (evt) => {
          try {
            if (evt.kind === 'delta') seen.text += evt.text || '';
            else if (evt.kind === 'message' && evt.text) seen.text = evt.text;
            else if (evt.kind === 'toolCall') seen.tools.push(evt.name + ' ' + String(evt.args || '').slice(0, 80));
            else if (evt.kind === 'turnEnd') { seen.reason = evt.reason; if (done) done(); }
          } catch (e) {}
          return orig(evt);
        })(h.onEvent);
        const t0 = Date.now();
        const r = await h.prompt(chatTest).then(() => ({ ok: true })).catch((e) => ({ ok: false, error: e.message }));
        await Promise.race([waitTurn, new Promise((res2) => setTimeout(res2, 240000))]);
        const r2 = Object.assign({}, r, { text: seen.text, tools: seen.tools,
          err: (seen.reason && seen.reason.kind === 'error') ? ((seen.reason.error && seen.reason.error.message) || 'error') : '',
          reason: seen.reason && seen.reason.kind, sessionId: h.sessionId, ms: Date.now() - t0 });
        console.log('CHATTEST ' + JSON.stringify(r2));
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 800);
    }
    // --settest：设置是否真的通到 harness（故意用错误网址，看请求是否打到它）
    if (process.argv.includes('--settest')) {
      setTimeout(async () => {
        const show = (r) => (r && r.ok) ? ('OK 回复="' + String(r.text || '').slice(0, 30) + '"') : ('FAIL ' + ((r && r.error) || ''));
        // A：填错误网址 + 占位 key → 必须失败，且错误里出现该网址（证明环境变量注入生效）
        saveCfg({ apiKey: 'SELFTEST-NOT-A-REAL-KEY', deepseek: { baseUrl: 'https://selftest.invalid' } });
        if (harness) { harness.kill(); harness = null; }
        const a = await ipcMain._invokeHandlers ? null : null;
        const ra = await (async () => { try { const h = ensureHarness(); let done = null;
          const waitTurn = new Promise((r2) => { done = r2; }); const seen = { t: '', e: '' };
          h.onEvent = ((o) => (ev) => { try { if (ev.kind === 'delta') seen.t += ev.text || '';
            else if (ev.kind === 'turnEnd') { if (ev.reason && ev.reason.kind === 'error') seen.e = (ev.reason.error && ev.reason.error.message) || 'error'; if (done) done(); } } catch (e) {} return o(ev); })(h.onEvent);
          await h.prompt('只回答两个字：正常');
          await Promise.race([waitTurn, new Promise((r2) => setTimeout(r2, 60000))]);
          return { ok: !seen.e, text: seen.t, error: seen.e };
        } catch (e) { return { ok: false, error: e.message }; } })();
        console.log('SETTEST_A ' + JSON.stringify(ra));
        // B：清掉假 key、网址回默认 → 必须成功（证明清除生效、且不干扰用户自有凭据）
        saveCfg({ apiKey: '', deepseek: { baseUrl: 'https://api.deepseek.com' } });
        if (harness) { harness.kill(); harness = null; }
        const rb = await (async () => { try { const h = ensureHarness(); let done = null;
          const waitTurn = new Promise((r2) => { done = r2; }); const seen = { t: '', e: '' };
          h.onEvent = ((o) => (ev) => { try { if (ev.kind === 'delta') seen.t += ev.text || '';
            else if (ev.kind === 'turnEnd') { if (ev.reason && ev.reason.kind === 'error') seen.e = (ev.reason.error && ev.reason.error.message) || 'error'; if (done) done(); } } catch (e) {} return o(ev); })(h.onEvent);
          await h.prompt('只回答两个字：正常');
          await Promise.race([waitTurn, new Promise((r2) => setTimeout(r2, 60000))]);
          return { ok: !seen.e, text: seen.t, error: seen.e };
        } catch (e) { return { ok: false, error: e.message }; } })();
        console.log('SETTEST_B ' + JSON.stringify(rb));
        console.log('SETTEST_CFG ' + JSON.stringify(loadCfg().deepseek));
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 500);
      }, 2500);
    }

    // --envcheck：环境自检（harness / Everything / 工具链）→ 打印 JSON（发布验收用）
    if (ENVCHECK) {
      setTimeout(async () => {
        try { console.log('ENVCHECK ' + JSON.stringify(await envCheck({ quick: false }))); }
        catch (e) { console.log('ENVCHECK_ERR ' + ((e && e.message) || e)); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 400);
      }, 1500);
    }

    // --startuptest：量「启动自检」期间主进程事件循环的最大延迟（>100ms 用户就能感觉到桌宠卡一下）
    if (STARTUPTEST) {
      setTimeout(async () => {
        let maxLag = 0, maxLagAt = 0, last = Date.now(), lags = [];
        const t0 = Date.now();
        const lagTimer = setInterval(() => { const n = Date.now(), d = n - last - 20; if (d > maxLag) { maxLag = d; maxLagAt = n - t0; } if (d > 50) lags.push([n - t0, d]); last = n; }, 20);
        let r = null, err = '';
        try { r = await startupEnvRoutine({ openWizard: (x) => { r && (r.__wouldOpen = true); } }); } catch (e) { err = (e && e.message) || String(e); }
        const elapsedMs = Date.now() - t0;
        // 固定观察窗口 8 秒（不随自检耗时变），不同场景/新旧版本的 maxLag 才可比
        await new Promise((res) => setTimeout(res, Math.max(60, 8000 - elapsedMs)));
        clearInterval(lagTimer);
        console.log('STARTUPTEST ' + JSON.stringify({ maxLagMs: maxLag, maxLagAtMs: maxLagAt, lagsOver50: lags, elapsedMs, err, result: r }));
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 400);
      }, 1500);
    }

    // --envdeploy=<everything|harness>:<目录>：非交互部署，打印结果 JSON（发布验收用）
    if (ENVDEPLOY) {
      setTimeout(async () => {
        try {
          const r = ENVDEPLOY.id === 'everything'
            ? await deployEverything(ENVDEPLOY.dir)
            : await deployHarness(ENVDEPLOY.dir, !process.argv.includes('--no-mirror'));
          console.log('ENVDEPLOY ' + JSON.stringify(r));
        } catch (e) { console.log('ENVDEPLOY_ERR ' + ((e && e.message) || e)); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 400);
      }, 1500);
    }

    // 启动自检（**快检**：不联网、不扫盘、Everything 只探 ≤2 次）：缺东西且用户没勾"不再提示"才弹向导
    if (!TESTMODE) {
      setTimeout(async () => {
        try {
          const r = await startupEnvRoutine({ openWizard: () => sendToPage('petAPI.openEnv && petAPI.openEnv()') });
          console.log('ENVCHECK_STARTUP ' + JSON.stringify(r));
        } catch (e) { console.log('ENVCHECK_STARTUP_ERR ' + ((e && e.message) || e)); }
      }, 4500);
    }

    // --panelmirrortest：面板镜像矩阵（搜索/聊天/设置/自检/SAO 菜单 × 角色在左/在右）
    if (process.argv.includes('--panelmirrortest')) {
      setTimeout(async () => {
        try {
          const r = await win.webContents.executeJavaScript(`(async () => {
            const wait = (ms)=> new Promise((r)=> setTimeout(r, ms));
            const W = innerWidth, H = innerHeight;
            const petW = ()=> pet.getBoundingClientRect().width;
            const setX = (x)=> petAPI.setPos(x, H - petAPI.getSize() * 0.9667 - 6);
            const cases = [
              ['search',   '#search',   'petAPI.openSearch()',   'petAPI.closeSearch()'],
              ['chat',     '#chat',     'petAPI.openChat()',     'petAPI.closeChat()'],
              ['settings', '#settings', 'petAPI.openSettings()', 'petAPI.closeSettings()'],
              ['env',      '#envwiz',   'petAPI.openEnv()',      'petAPI.closeEnv()'],
              ['menu',     '#sao',      'petAPI.openMenu()',     'petAPI.closeMenu()'],
            ];
            const res = [];
            for (const [name, sel, open, close] of cases){
              for (const side of ['left','right']){
                (0, eval)(close); await wait(150);
                setX(side === 'left' ? 16 : W - petW() - 16); await wait(180);
                (0, eval)(open); await wait(name === 'menu' ? 1100 : 550);
                const pr = pet.getBoundingClientRect();
                const el = document.querySelector(sel);
                const b = el.getBoundingClientRect();
                const panelRight = (b.left + b.width/2) > (pr.left + pr.width/2);
                const m = petAPI.__mirrorState();
                res.push({ name, side, panelRight, mirror: !!m.on, pass: panelRight === !!m.on,
                           petX: Math.round(pr.left), panelX: Math.round(b.left) });
                (0, eval)(close); await wait(150);
              }
            }
            return { cases: res, allPass: res.every((x)=> x.pass), afterClose: !!petAPI.__mirrorState().on };
          })()`);
          console.log('PANELMIRRORTEST ' + JSON.stringify(r));
        } catch (e) { console.log('PANELMIRRORTEST_ERR ' + ((e && e.message) || e)); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 500);
      }, 2500);
    }

    // --shot=chat,search,settings,panel,menu：打开指定面板并截图（皮肤视觉自查用）
    const shotArg = (process.argv.find((a) => a.startsWith('--shot=')) || '').split('=')[1];
    if (shotArg) {
      setTimeout(async () => {
        try {
          const want = String(shotArg).split(',').map((x) => x.trim()).filter(Boolean);
          await win.webContents.executeJavaScript(`(() => {
            ${want.includes('panel') ? 'petAPI.togglePanel();' : ''}
            ${want.includes('menu') ? 'petAPI.openMenu();' : ''}
            ${want.includes('chat') ? 'petAPI.openChat();' : ''}
            ${want.includes('search') ? 'petAPI.openSearch();' : ''}
            ${want.includes('settings') ? 'petAPI.openSettings();' : ''}
            ${want.includes('env') ? 'petAPI.openEnv();' : ''}
            return true;
          })()`);
          await new Promise((r) => setTimeout(r, want.includes('chat') || want.includes('settings') || want.includes('env') ? 2200 : (want.includes('menu') ? 7000 : 700)));
          const png = await win.webContents.capturePage();
          const dir = path.join(__dirname, 'diag');
          require('fs').mkdirSync(dir, { recursive: true });
          const out = path.join(dir, 'shot-' + want.join('_') + '.png');
          require('fs').writeFileSync(out, png.toPNG());
          console.log('SHOT ' + out + ' ' + JSON.stringify(png.getSize()));
          // 顺手报出可见面板/角色的实际位置，便于精确裁剪验收
          const rects = await win.webContents.executeJavaScript(
            "Object.fromEntries(['panel','menu','search','chat','settings','envwiz','pet','sao','saoCard','saoCats','saoList','saoSub'].map((id)=>{const e=document.getElementById(id);if(!e)return null;const s=getComputedStyle(e);if(s.display==='none'||e.classList.contains('hidden'))return null;const r=e.getBoundingClientRect();return [id,[r.left|0,r.top|0,r.right|0,r.bottom|0]];}).filter(Boolean))");
          console.log('SHOT_RECTS ' + JSON.stringify(rects));
        } catch (e) { console.log('SHOT_ERR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 600);
      }, 2500);
    }

    // --eattest：新空闲动作"吃米饭"专项自检（状态存在 / 真的 2x / 播完回待机 / 菜单入口在）
    if (process.argv.includes('--eattest')) {
      setTimeout(async () => {
        try {
          const r = await win.webContents.executeJavaScript(`(async () => {
            const wait = (ms)=> new Promise(r=> setTimeout(r, ms));
            const st = states.eat || null;
            const before = cur;
            petAPI.react('eat');                       // 与空闲阶梯同一条一次性动作路径
            await wait(300);
            const vid = [...document.querySelectorAll('#pet video')].find((v)=> v.classList.contains('active'));
            const during = { cur, rate: vid ? vid.playbackRate : null,
                             src: vid ? vid.currentSrc.split('/').pop() : null,
                             duration: st ? st.duration : null, mode: st ? st.mode : null, role: st ? st.role : null };
            await wait(Math.round(((st ? st.duration : 4) * 1000) / (st && st.rate ? st.rate : 1)) + 900);
            const after = cur;
            petAPI.openMenu(); petAPI.saoSelectCat('interact'); await wait(400);
            const rows = [...document.querySelectorAll('#saoSub .row')].map((b)=> b.textContent.trim());
            petAPI.closeMenu();
            const idleActs = Object.keys(states).filter((id)=> states[id] && states[id].role === 'idle_act');
            return { hasEat: !!st, before, during, after, menuRows: rows, idleActs };
          })()`);
          console.log('EATTEST ' + JSON.stringify(r));
        } catch (e) { console.log('EATTEST_ERR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 600);
      }, 2500);
    }

    // --menutest：开 SAO 菜单 → 等实时数据到位 → 打印四角标注与几何（自检）
    if (process.argv.includes('--menutest')) {
      setTimeout(async () => {
        try {
          await win.webContents.executeJavaScript('petAPI.openMenu()');
          await new Promise((r) => setTimeout(r, 6500));
          const r = await win.webContents.executeJavaScript(`(() => {
            const m = petAPI.saoMetrics();
            const box = (id) => { const e = document.getElementById(id); if (!e) return null;
              const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
            const pet = document.getElementById('pet').getBoundingClientRect();
            return { open: SAO.open, cat: SAO.cat, mirror: SAO.mirror,
                     marks: m.marks, metrics: m.metrics,
                     rects: { sao: box('sao'), card: box('saoCard'), cats: box('saoCats'), list: box('saoList'), sub: box('saoSub'),
                              pet: [Math.round(pet.left), Math.round(pet.top), Math.round(pet.width), Math.round(pet.height)] },
                     rows: [...document.querySelectorAll('#saoList .row')].map((b)=> b.textContent.trim() + (b.classList.contains('on')?' ★':'')),
                     subRows: [...document.querySelectorAll('#saoSub .row')].map((b)=> b.textContent.trim()) };
          })()`);
          console.log('MENUTEST ' + JSON.stringify(r));
        } catch (e) { console.log('MENUTEST_ERR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 800);
      }, 2500);
    }

    // --setuitest：在真渲染器里打开设置面板，读回字段与几何（UI 自检）
    if (process.argv.includes('--setuitest')) {
      setTimeout(async () => {
        try {
          const r = await win.webContents.executeJavaScript(`(async () => {
            petAPI.openSettings();
            await new Promise((r2) => setTimeout(r2, 900));
            const el = document.getElementById('settings').getBoundingClientRect();
            const pet = document.getElementById('pet').getBoundingClientRect();
            const g = (id) => document.getElementById(id) ? document.getElementById(id).value : null;
            const t = (id) => document.getElementById(id) ? document.getElementById(id).textContent : null;
            return { visible: document.getElementById('settings').classList.contains('show'),
                     open: SET.open, state: (typeof cur !== 'undefined') ? cur : null,
                     fields: { base: g('setBase'), model: g('setModel'), repo: g('setRepo'), keyType: document.getElementById('setKey').type },
                     hints: { key: t('setKeyHint'), repo: t('setRepoHint'), everything: t('setEverything'), status: t('setStatus') },
                     geom: { panel: [el.left|0, el.top|0, el.right|0, el.bottom|0], pet: [pet.left|0, pet.top|0, pet.right|0, pet.bottom|0],
                             intersects: !(el.right <= pet.left || el.left >= pet.right || el.bottom <= pet.top || el.top >= pet.bottom),
                             side: el.right <= pet.left ? 'left' : (el.left >= pet.right ? 'right' : 'overlap') } };
          })()`);
          console.log('SETUITEST ' + JSON.stringify(r));
        } catch (e) { console.log('SETUITEST_ERR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 400);
      }, 2500);
    }

    // --walktest：桌面走动自检（真实页面 + 真实 preload；包内 exe 上同样可跑）
    //   打印 WALKTEST + JSON，判据在 Node 侧算，外部按这一行取数。
    if (process.argv.includes('--walktest')) {
      setTimeout(async () => {
        try {
          const r = await win.webContents.executeJavaScript(`(async () => {
            const wait = (ms)=> new Promise(r=> setTimeout(r, ms));
            const api = petAPI.walk;
            const out = { ui:{}, rect:null, box:null, right:null, left:null, up:null,
                          cruise:{ before:null, after:null, moved:false }, stop:null, parse:{}, err:null };
            out.ui.cruise = !!document.getElementById('walkCruise');
            out.ui.selectBtn = !!document.getElementById('walkSelectBtn');
            out.ui.clearBtn = !!document.getElementById('walkClearBtn');
            out.ui.stopBtn = !!document.getElementById('walkStopBtn');
            out.ui.defaultOff = (document.getElementById('walkCruise')||{}).checked === false;
            out.ui.rectText = (document.getElementById('walkRectInfo')||{}).textContent || '';
            out.rect = api.setRect({ x: 200, y: 150, width: 500, height: 400 });
            await wait(200);
            out.box = api.info().box;
            const r1 = await api.to(1, 0, 2000); await wait(120);
            out.right = { moved: Math.round(r1.moved), bounded: !!r1.bounded, pet: api.info().pet, facing: api.info().facing };
            const r2 = await api.to(-1, 0, 2000); await wait(120);
            out.left = { moved: Math.round(r2.moved), bounded: !!r2.bounded, pet: api.info().pet, facing: api.info().facing };
            const r3 = await api.to(0, -1, 2000); await wait(120);
            out.up = { moved: Math.round(r3.moved), pet: api.info().pet };
            out.cruise.before = api.info().cfg.enabled;
            api.cruise(true);
            const t0 = api.info().pet; api.cruiseNow(); await wait(700);
            const t1 = api.info().pet;
            out.cruise.after = api.info().cfg.enabled;
            out.cruise.moved = Math.hypot(t1.x - t0.x, t1.y - t0.y) > 3 || api.info().moving;
            out.cruise.inBox = (()=>{ const b = api.info().box, p = api.info().pet; return p.x >= b.minX-1 && p.x <= b.maxX+1 && p.y >= b.minY-1 && p.y <= b.maxY+1; })();
            /* 用「停下」指令收尾：这是用户真实路径，也顺带验证它会暂停巡游 */
            out.stopReply = await api.runCommand('停下');
            await wait(150);
            out.stop = { enabled: api.info().cfg.enabled, moving: api.info().moving };
            /* 真实解码：两个方向都要真放出画面（不只是状态名对上）。
               先把角色挪到反方向边缘，保证待测方向有 400px 余量，再采样两次 currentTime。 */
            const dec = async (dx) => {
              api.setRect({ x: 100, y: 150, width: 1200, height: 400 });
              await api.to(-dx, 0, 1500); await wait(150);
              api.to(dx, 0, 400);
              await wait(700);
              const pick = () => document.querySelector('#pet video.active');
              const snap = (v) => v ? { src: (v.currentSrc || '').split('/').pop(), rs: v.readyState,
                                        t: v.currentTime, vw: v.videoWidth, vh: v.videoHeight,
                                        d: v.duration, paused: v.paused } : null;
              const a = snap(pick());
              await wait(500);
              const b = snap(pick());
              const i = api.info();
              api.stop();
              return { a, b, state: i.state, facing: i.facing, flip: i.flip };
            };
            out.decRight = await dec(1);
            out.decLeft = await dec(-1);

            /* 评审挡发布项：走动中改尺寸必须收敛（不能卡边界 + Promise 吊死） */
            api.stop(); api.setRect({ x: 0, y: 0, width: 600, height: 600 });
            petAPI.setSize(340);
            petAPI.setPos(100, 60);
            await wait(150);
            let mvDone = false, mvRes = null;
            api.to(1, 0, 200).then((r) => { mvDone = true; mvRes = r; });
            await wait(320);
            petAPI.setSize(620);                       // 画布变大 → 包围盒变小
            window.dispatchEvent(new Event('resize'));
            await wait(900);
            out.midResize = { done: mvDone, res: mvRes, pet: api.info().pet, box: api.info().box,
                              moving: api.info().moving, size: petAPI.getSize() };
            petAPI.setSize(340);
            await wait(200);

            /* 评审挡发布项：范围比画布小 → 不走、不巡游、框选值保留 */
            api.setRect({ x: 200, y: 150, width: 120, height: 200 });
            await wait(250);
            const smallMove = await api.to(1, 0, 120);
            const smallCruise = api.cruise(true);
            await wait(200);
            out.small = { fits: api.info().fits, move: smallMove, cruise: smallCruise,
                          enabled: api.info().cfg.enabled, rect: api.info().cfg.rect };

            for (const s of ['向左走', '往右走 200 像素', '停下', '我今天向左走了两万步', '左边那个按钮是什么'])
              out.parse[s] = api.parse(s);
            api.cruise(false);
            api.clearRect();
            return out;
          })()`);
          const b = r.box || {}, pet = (r.right && r.right.pet) || {}, right = r.right || {}, left = r.left || {};
          const adv = (x) => (!x || !x.a || !x.b) ? -1 : (x.b.t - x.a.t + (x.a.d || 1.3333)) % (x.a.d || 1.3333);
          const dr = r.decRight || {}, dl = r.decLeft || {};
          const pass = {
            ui: r.ui.cruise && r.ui.selectBtn && r.ui.clearBtn && r.ui.stopBtn,
            defaultOff: !!r.ui.defaultOff,
            rectSaved: !!(r.rect && r.rect.ok),
            boxOk: Math.abs(b.maxX - (200 + 500 - 204)) < 0.6 && Math.abs(b.maxY - (150 + 400 - 340)) < 0.6,
            rightBounded: !!right.bounded && Math.abs((pet.x || 0) - b.maxX) < 1.2,
            leftBounded: !!left.bounded && Math.abs((left.pet.x || 0) - b.minX) < 1.2,
            facingLeft: left.facing === 'left',
            upBounded: Math.abs(((r.up && r.up.pet.y) || 0) - b.minY) < 1.2,
            cruiseDefaultOff: r.cruise.before === false,
            cruiseWalked: !!r.cruise.moved,
            cruiseInBox: !!r.cruise.inBox,
            stopPausesCruise: r.stop && r.stop.enabled === false && r.stop.moving === false,
            parsePositive: !!(r.parse['向左走'] && r.parse['往右走 200 像素'] && r.parse['停下']),
            parseNoHijack: r.parse['我今天向左走了两万步'] === null && r.parse['左边那个按钮是什么'] === null,
            walkRightVideo: !!(dr.a && dr.a.src === 'walk_right.webm' && dr.a.rs >= 2 && dr.a.paused === false &&
                               dr.state === 'walk_right' && dr.flip === false && dr.a.vw === 576 && dr.a.vh === 960),
            walkRightAdvance: adv(dr) > 0.05,
            walkLeftVideo: !!(dl.a && dl.a.src === 'walk_left.webm' && dl.a.rs >= 2 && dl.a.paused === false &&
                              dl.state === 'walk_left' && dl.flip === false && dl.facing === 'left'),
            walkLeftAdvance: adv(dl) > 0.05,
            /* 走动中改尺寸：Promise 收敛 + 停在新的包围盒内（评审挡发布项 ①） */
            resizeSettles: !!(r.midResize && r.midResize.done === true && r.midResize.moving === false),
            resizeInBox: !!(r.midResize && r.midResize.pet && r.midResize.box &&
                            r.midResize.pet.x <= r.midResize.box.maxX + 1 &&
                            r.midResize.pet.x >= r.midResize.box.minX - 1),
            /* 范围比画布小：不走、不巡游、框选值保留（评审挡发布项 ②） */
            smallRefused: !!(r.small && r.small.move && r.small.move.ok === false &&
                             /比角色画布 \d+×\d+ 还小/.test(String(r.small.move.error || ''))),
            smallNoCruise: !!(r.small && r.small.cruise && r.small.cruise.ok === false &&
                              r.small.enabled === false && r.small.rect &&
                              Math.abs(r.small.rect.width - 120) < 1.01)
          };
          console.log('WALKTEST ' + JSON.stringify({ pass, raw: r }));
        } catch (e) { console.log('WALKTEST_ERR ' + ((e && e.message) || e)); }
        if (process.argv.includes('--exit-after-test')) setTimeout(() => { quitting = true; app.quit(); }, 400);
      }, 2500);
    }

    // --clicktest=<blank|pet|panel>：点击穿透回归（用户实测过"开面板后同屏窗口全点不动"）
    //   开聊天面板 → 把合成鼠标移到指定位置 → 打印该点的命中结果，然后保持运行，
    //   外部再用 GetWindowLongPtr(WS_EX_TRANSPARENT) 独立复核窗口到底吞不吞鼠标。
    const clickTest = (process.argv.find((a) => a.startsWith('--clicktest=')) || '').split('=')[1];
    if (clickTest) {
      setTimeout(async () => {
        const js = `(() => {
          petAPI.openChat();
          return new Promise((res) => setTimeout(() => {
            const pet  = document.getElementById('pet').getBoundingClientRect();
            const panel= document.getElementById('chat').getBoundingClientRect();
            const at = (${JSON.stringify((process.argv.find((a) => a.startsWith('--clickat=')) || '').split('=')[1] || '')});
            const map = {
              blank: { x: 40, y: 40 },
              pet:   { x: pet.left + pet.width / 2, y: pet.top + pet.height * 0.55 },
              panel: { x: panel.left + panel.width / 2, y: panel.top + 30 },
              custom: (() => { const p = String(at).split(','); return { x: parseFloat(p[0]), y: parseFloat(p[1]) }; })()
            };
            const pt = map['${clickTest}'] || map.blank;
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: pt.x, clientY: pt.y, bubbles: true }));
            setTimeout(() => {
              res({ where: '${clickTest}', point: pt, pet: [pet.left|0, pet.top|0, pet.right|0, pet.bottom|0],
                    hit: uiHitAt(pt.x, pt.y), inter: hostBridge && hostBridge.lastInter ? hostBridge.lastInter() : null,
                    chatOpen: C.open, visible: document.visibilityState });
            }, 500);
          }, 500));
        })()`;
        try {
          const r = await win.webContents.executeJavaScript(js);
          console.log('CLICKTEST ' + JSON.stringify(r));
          // 之后每秒汇报一次"页面认为的交互态"，供外部用真光标移动来验收
          setInterval(async () => {
            try {
              const s = await win.webContents.executeJavaScript(
                "({ inter: (hostBridge && hostBridge.lastInter) ? hostBridge.lastInter() : null, pos: (hostBridge && hostBridge.lastPos) ? hostBridge.lastPos() : null, chatOpen: (typeof C!=='undefined') ? C.open : null })");
              console.log('HITSTATE ' + JSON.stringify(s));
            } catch (e) {}
          }, 1000);
        } catch (e) { console.log('CLICKTEST_ERR ' + e.message); }
      }, 2500);
    }

    // --chatui=<消息>：在真实渲染器里走完整聊天链路（开面板→输入→发送→等真回复）
    const chatUi = (process.argv.find((a) => a.startsWith('--chatui=')) || '').split('=')[1];
    if (chatUi !== undefined) {
      const waitMs = parseInt((process.argv.find((a) => a.startsWith('--chatwait=')) || '=45000').split('=')[1], 10) || 45000;
      setTimeout(async () => {
        try {
          const out = await win.webContents.executeJavaScript(`(async ()=>{
            const log = [];
            petAPI.openChat();
            const inp = document.getElementById('cinput');
            inp.value = ${JSON.stringify(chatUi)};
            inp.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true }));
            const t0 = performance.now();
            const wait = (ms)=> new Promise(r=> setTimeout(r, ms));
            const cancelAfter = ${parseInt((process.argv.find((a) => a.startsWith('--chatcancel=')) || '=0').split('=')[1], 10) || 0};
            if (cancelAfter) { await wait(cancelAfter); document.getElementById('cCancel').click(); }
            while (performance.now() - t0 < ${waitMs}) {
              const st = petAPI.chatState();
              if (!st.busy && st.msgs > 0) break;
              await wait(500);
            }
            const rows = [...document.querySelectorAll('#cmsg .cline, #cmsg .thinking')].map((el)=>({
              cls: el.className, text: el.textContent.slice(0, 220) }));
            const pr = document.getElementById('chat').getBoundingClientRect();
            const rr = document.getElementById('pet').getBoundingClientRect();
            return JSON.stringify({
              visible: document.getElementById('chat').classList.contains('show'),
              state: petAPI.getMode(),
              elapsedMs: Math.round(performance.now() - t0),
              rows,
              geom: { intersects: !(pr.right <= rr.left || pr.left >= rr.right || pr.bottom <= rr.top || pr.top >= rr.bottom),
                      side: pr.right <= rr.left ? 'left' : (pr.left >= rr.right ? 'right' : 'x-overlap'),
                      panel: [Math.round(pr.left),Math.round(pr.top),Math.round(pr.right),Math.round(pr.bottom)],
                      pet: [Math.round(rr.left),Math.round(rr.top),Math.round(rr.right),Math.round(rr.bottom)] }
            });
          })()`);
          console.log('CHATUI ' + out);
        } catch (e) { console.log('CHATUI_ERROR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 2500);
    }
    // --searchui=<query>：在真实渲染器里打开搜索面板并灌入查询，读回渲染结果（UI 自检）
    const uiQ = (process.argv.find((a) => a.startsWith('--searchui=')) || '').split('=')[1];
    if (uiQ !== undefined) {
      setTimeout(async () => {
        try {
          const out = await win.webContents.executeJavaScript(`(async ()=>{
            const rectOf = ()=>{ const r = document.getElementById('pet').getBoundingClientRect();
              return [Math.round(r.left),Math.round(r.top),Math.round(r.right),Math.round(r.bottom)]; };
            const trace = { t0_pet: rectOf(), t0_panel: (()=>{const q=document.getElementById('search').getBoundingClientRect(); return [Math.round(q.left),Math.round(q.top)];})() };
            petAPI.openSearch();
            const inp = document.getElementById('sinput');
            inp.value = ${JSON.stringify(uiQ)};
            inp.dispatchEvent(new Event('input', { bubbles:true }));
            await new Promise((r)=> setTimeout(r, 1600));
            trace.t1600_pet = rectOf();
            trace.t1600_panel = (()=>{const q=document.getElementById('search').getBoundingClientRect(); return [Math.round(q.left),Math.round(q.top)];})();
            trace.style = {left: document.getElementById('search').style.left, top: document.getElementById('search').style.top};
            const pr = document.getElementById('search').getBoundingClientRect();
            const rr = document.getElementById('pet').getBoundingClientRect();
            const intersects = !(pr.right <= rr.left || pr.left >= rr.right || pr.bottom <= rr.top || pr.top >= rr.bottom);
            return JSON.stringify({
              panelOpen: document.getElementById('search').classList.contains('show'),
              state: petAPI.getMode(),
              trace,
              geom: {
                panel: [Math.round(pr.left), Math.round(pr.top), Math.round(pr.right), Math.round(pr.bottom)],
                pet: [Math.round(rr.left), Math.round(rr.top), Math.round(rr.right), Math.round(rr.bottom)],
                side: pr.right <= rr.left ? 'left' : (pr.left >= rr.right ? 'right' : 'x-overlap'),
                gaps: { leftOfPet: Math.round(rr.left - pr.right), abovePet: Math.round(rr.top - pr.bottom) },
                intersects: intersects
              },
              rows: petAPI.searchRows().slice(0, 6),
              rowCount: petAPI.searchRows().length,
              highlighted: document.querySelector('#slist .srow.sel') ? document.querySelector('#slist .srow.sel .sname').textContent : null,
              countText: document.getElementById('scount').textContent,
              msg: document.querySelector('#slist .smsg') ? document.querySelector('#slist .smsg').textContent.slice(0,160) : null
            });
          })()`);
          console.log('SEARCHUI ' + out);
          // 顺便把面板渲染结果（带 alpha）落盘，供目视检查排版
          try {
            const img = await win.webContents.capturePage();
            fs.mkdirSync(path.join(__dirname, 'diag'), { recursive: true });
            fs.writeFileSync(path.join(__dirname, 'diag', 'search-ui.png'), img.toPNG());
            console.log('SEARCHUI_CAPTURE ' + path.join(__dirname, 'diag', 'search-ui.png'));
          } catch (e) { console.log('SEARCHUI_CAPTURE_ERROR ' + e.message); }
        } catch (e) { console.log('SEARCHUI_ERROR ' + e.message); }
        if (process.argv.includes('--exit-after-test')) { quitting = true; app.quit(); }
      }, 2500);
    }
  });
  app.on('window-all-closed', () => { if (quitting || process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { quitting = true; try { edge.dispose('quit'); } catch (e) {} try { sysinfo.dispose(); } catch (e) {} try { mediaShow.stopAll(); } catch (e) {} try { island.stop(); } catch (e) {} try { if (infoHub) infoHub.stop(); } catch (e) {} if (harness) { try { harness.shutdown(); } catch (e) {} harness = null; } });
  app.on('will-quit', () => { cancelWindowDisplaySync(); cancelStartupIdleTasks(); try { globalShortcut.unregisterAll(); } catch (e) {} });
}

/* 供 tests 直接 require（electron 用桩替换、requestSingleInstanceLock 返回 false）：
   暴露纯几何 helper，验证"旧尺寸 → 最新 workArea"的校准行为。Electron 运行期无副作用。 */
module.exports = {
  parseWinSize, pickWindowDisplay, windowBoundsForWorkArea, sameWindowBounds,
  planWindowDisplaySync, runWindowDisplaySync,
};
