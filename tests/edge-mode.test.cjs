'use strict';
/* 贴边爬行（Electron 端原生外置助手）单元测试
 *
 * 覆盖：两样式协议参数、ready 前不进入、ready 后进入、托盘返回、子进程退出恢复、
 *       重复启动保护、样式切换、资源缺失 / spawn 异常 / error / 提前退出 / ready 超时、
 *       游戏模式优先（拒绝拉起 / 途中进游戏模式 / 进入游戏模式清场）、退出清场，
 *       以及 main.js / preload.js / web/index.html 的接线静态断言。
 *
 * 只跑纯逻辑与静态断言：不启动 Electron、不拉真实 CatWhaleEdge.exe、不写用户数据。
 * 运行：node --test tests/edge-mode.test.cjs */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const EDGE = require(path.join(ROOT, 'app', 'edge-mode.js'));
const MAIN = fs.readFileSync(path.join(ROOT, 'app', 'main.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'app', 'preload.js'), 'utf8');
const WEB = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');

const BASE = path.join('C:\\', 'Apps', '桌宠', 'resources', 'app');
const USER_DATA = 'C:\\Users\\测试 用户\\AppData\\Roaming\\桌宠';
const PATHS = EDGE.resolveEdgePaths(BASE);

function makeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid || 5001;
  child.exitCode = null;
  child.killed = false;
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.kill = () => {
    child.killed = true;
    if (child.exitCode === null) child.exitCode = 0;
    child.emit('exit', 0, null);
  };
  return child;
}

function makeHarness(overrides = {}) {
  const children = [];
  const spawned = [];
  const events = { starting: [], enter: [], exit: [], fail: [], logs: [], gameModeCalls: 0 };
  let gameMode = overrides.gameMode === true;
  const missing = new Set((overrides.missing || []).map((s) => String(s).toLowerCase()));
  let nextPid = overrides.firstPid || 6100;
  const timers = new Map();
  let timerSeq = 0;
  let now = 1000;
  const clock = {
    get now() { return now; },
    setTimeout(fn, ms) { const id = ++timerSeq; timers.set(id, { at: now + ms, fn }); return { id, unref() {} }; },
    clearTimeout(t) { if (t && t.id) timers.delete(t.id); },
    pending() { return timers.size; },
    tick(ms) {
      const target = now + ms;
      for (;;) {
        let pick = null;
        for (const [id, t] of timers) if (t.at <= target && (!pick || t.at < pick[1].at)) pick = [id, t];
        if (!pick) break;
        timers.delete(pick[0]);
        now = pick[1].at;
        pick[1].fn();
      }
      now = target;
    },
  };
  const mode = EDGE.createEdgeMode({
    baseDir: BASE,
    userData: () => USER_DATA,
    pid: () => 7777,
    existsSync: (p) => !missing.has(String(p).toLowerCase()),
    spawn: (file, args, opts) => {
      const child = overrides.spawn ? overrides.spawn(file, args, opts) : makeChild(nextPid++);
      children.push(child);
      spawned.push({ file, args, opts, child });
      return child;
    },
    isGameMode: () => (events.gameModeCalls++, gameMode),
    now: () => clock.now,
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (t) => clock.clearTimeout(t),
    readyTimeoutMs: overrides.readyTimeoutMs || 8000,
    log: (line) => events.logs.push(String(line)),
    onStarting: (p) => events.starting.push(p),
    onEnter: (p) => events.enter.push(p),
    onExit: (p) => events.exit.push(p),
    onFail: (p) => events.fail.push(p),
  });
  return {
    mode, events, clock, spawned, children, missing,
    heal(p) { missing.delete(String(p).toLowerCase()); },
    setGameMode(v) { gameMode = !!v; },
    ready(i = 0, chunk = 'ready\r\n') { children[i].stdout.emit('data', Buffer.from(chunk)); },
    exit(i = 0, code = 0, signal = null) { const c = children[i]; c.exitCode = code; c.emit('exit', code, signal); },
  };
}

/* ---------------- 纯函数 ---------------- */

test('CLI：--edge-head → head，--edge-crawl → bow；两个都给时先出现者生效（与 R 端一致）；其它参数忽略', () => {
  assert.equal(EDGE.parseEdgeCliStyle(['electron', '.', '--edge-head']), 'head');
  assert.equal(EDGE.parseEdgeCliStyle(['electron', '.', '--edge-crawl']), 'bow');
  assert.equal(EDGE.parseEdgeCliStyle(['--edge-head', '--edge-crawl']), 'head');
  assert.equal(EDGE.parseEdgeCliStyle(['--edge-crawl', '--edge-head']), 'bow');
  assert.equal(EDGE.parseEdgeCliStyle(['--edge-bow']), '');
  assert.equal(EDGE.parseEdgeCliStyle([]), '');
  assert.equal(EDGE.parseEdgeCliStyle(undefined), '');
});

test('样式名只接受 head / bow（大小写与首尾空白容忍，其它一律不认）', () => {
  assert.equal(EDGE.normalizeEdgeStyle('head'), 'head');
  assert.equal(EDGE.normalizeEdgeStyle(' BOW '), 'bow');
  assert.equal(EDGE.normalizeEdgeStyle('Head'), 'head');
  for (const bad of ['', 'crawl', 'edge', null, undefined, 0, 'head.png']) {
    assert.equal(EDGE.normalizeEdgeStyle(bad), '', '不应接受：' + String(bad));
  }
});

test('资源路径：开发态是 app/edge；asar 打包态替换成 app.asar.unpacked（保留后缀）', () => {
  const dev = EDGE.resolveEdgePaths(BASE);
  assert.equal(dev.exe, path.join(BASE, 'edge', 'CatWhaleEdge.exe'));
  assert.equal(dev.headPng, path.join(BASE, 'edge', 'head.png'));
  assert.equal(dev.bowPng, path.join(BASE, 'edge', 'bow.png'));
  assert.deepEqual(dev.required, [dev.exe, dev.headPng, dev.bowPng]);

  const res = path.join('C:\\', 'Apps', '桌宠', 'resources');
  const asarRoot = EDGE.resolveEdgePaths(path.join(res, 'app.asar'));
  assert.equal(asarRoot.dir, path.join(res, 'app.asar.unpacked', 'edge'));
  assert.equal(asarRoot.exe, path.join(res, 'app.asar.unpacked', 'edge', 'CatWhaleEdge.exe'));
  assert.equal(asarRoot.headPng, path.join(res, 'app.asar.unpacked', 'edge', 'head.png'));
  assert.equal(asarRoot.bowPng, path.join(res, 'app.asar.unpacked', 'edge', 'bow.png'));

  const asarSub = EDGE.resolveEdgePaths(path.join(res, 'app.asar', 'app'));
  assert.equal(asarSub.dir, path.join(res, 'app.asar.unpacked', 'app', 'edge'));
  assert.equal(asarSub.exe, path.join(res, 'app.asar.unpacked', 'app', 'edge', 'CatWhaleEdge.exe'));
});

/* ---------------- 启动 / ready ---------------- */

test('head（纯探头）：协议传参正确；ready 前不进入，ready 后才进入', () => {
  const h = makeHarness();
  const r = h.mode.start('head');
  assert.deepEqual(r, { ok: true, state: 'starting', style: 'head' });
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].file, PATHS.exe);
  assert.deepEqual(h.spawned[0].args, ['7777', 'head', USER_DATA]);
  assert.equal(h.spawned[0].opts.stdio[0], 'ignore');
  assert.equal(h.spawned[0].opts.stdio[1], 'pipe');
  assert.equal(h.spawned[0].opts.stdio[2], 'ignore');

  const before = h.mode.status();
  assert.equal(before.state, 'starting');
  assert.equal(before.active, false);
  assert.equal(h.events.enter.length, 0, 'ready 之前不能进入贴边（普通桌宠必须保持可见）');
  assert.equal(h.events.exit.length, 0);
  assert.equal(h.events.fail.length, 0);
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_SPAWN')));

  h.ready(0, 'ready\r\n');
  assert.equal(h.events.enter.length, 1);
  assert.equal(h.events.enter[0].style, 'head');
  assert.equal(h.events.enter[0].pid, 6100);
  const after = h.mode.status();
  assert.equal(after.state, 'running');
  assert.equal(after.active, true);
  assert.equal(after.style, 'head');
  assert.equal(after.label, '纯探头');
  assert.equal(h.clock.pending(), 0, 'ready 后应清掉启动超时定时器');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_RUNNING')));
});

test('bow（领结）：协议传 bow，状态与标签正确', () => {
  const h = makeHarness();
  const r = h.mode.start('bow');
  assert.equal(r.ok, true);
  assert.deepEqual(h.spawned[0].args, ['7777', 'bow', USER_DATA]);
  h.ready(0, 'ready\n');
  assert.equal(h.events.enter.length, 1);
  assert.equal(h.events.enter[0].style, 'bow');
  assert.equal(h.mode.status().style, 'bow');
  assert.equal(h.mode.status().label, '领结');
});

test('stdout：首行 ready（允许跨 chunk 分片），ready 只生效一次', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.ready(0, 're');
  assert.equal(h.events.enter.length, 0, '半个 ready 不算');
  assert.equal(h.events.fail.length, 0);
  h.ready(0, 'ady\r\n');
  assert.equal(h.events.enter.length, 1, '分片拼成 ready 应进入');
  h.ready(0, 'ready\r\nmore\r\n');
  assert.equal(h.events.enter.length, 1, 'ready 只能生效一次');
});

test('stdout：首行不是精确的 ready（readying / 带空格 / 大写 / 空行）→ 直接判失败，不进贴边', () => {
  for (const line of ['readying\r\n', ' ready\r\n', 'ready \r\n', 'Ready\r\n', 'not-ready\r\n', '\r\n']) {
    const h = makeHarness();
    h.mode.start('head');
    h.ready(0, line);
    assert.equal(h.events.enter.length, 0, '不应进入：' + JSON.stringify(line));
    assert.equal(h.events.fail.length, 1, '应判失败：' + JSON.stringify(line));
    assert.equal(h.events.fail[0].error, 'bad-ready-line');
    assert.equal(h.children[0].killed, true);
    assert.equal(h.mode.status().state, 'idle');
  }
});

test('stdout：首行 ready 后跟 EOF（没有换行）也能进入', () => {
  const h = makeHarness();
  h.mode.start('bow');
  h.ready(0, 'ready');
  assert.equal(h.events.enter.length, 1);
  assert.equal(h.mode.status().state, 'running');
});

/* ---------------- 退出 / 返回 ---------------- */

test('子进程退出：运行中退出要恢复普通桌宠（restore=true），之后可重新拉起', () => {
  const h = makeHarness();
  h.mode.start('bow');
  h.ready(0);
  h.exit(0, 3, null);
  assert.equal(h.events.exit.length, 1);
  const ev = h.events.exit[0];
  assert.equal(ev.reason, 'child-exit');
  assert.equal(ev.restore, true);
  assert.equal(ev.wasReady, true);
  assert.equal(ev.style, 'bow');
  assert.equal(h.mode.status().state, 'idle');
  assert.equal(h.mode.status().active, false);
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_EXIT')));

  const r2 = h.mode.start('head');
  assert.equal(r2.ok, true);
  assert.equal(h.spawned.length, 2);
  h.ready(1);
  assert.equal(h.events.enter.length, 2);
  assert.equal(h.events.enter[1].style, 'head');
});

test('托盘返回普通桌宠：stop 杀掉子进程并恢复；迟到的 exit 不重复恢复；空闲 stop 是幂等的', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.ready(0);
  const r = h.mode.stop({ restore: true, reason: 'tray' });
  assert.equal(r.ok, true);
  assert.equal(r.stopped, true);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].reason, 'tray');
  assert.equal(h.events.exit[0].restore, true);
  assert.equal(h.events.exit[0].wasReady, true);
  assert.equal(h.mode.status().state, 'idle');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_STOP')));

  h.exit(0, 0, null);                       // 迟到的子进程退出
  assert.equal(h.events.exit.length, 1, '已经 stop 过的会话不能再触发一次恢复');

  const idle = h.mode.stop({ restore: true, reason: 'tray' });
  assert.equal(idle.ok, true);
  assert.equal(idle.stopped, false);
  assert.equal(h.events.exit.length, 1);
});

/* ---------------- 二次启动 / 样式切换 ---------------- */

test('二次启动保护：启动中重复同一样式忽略；已就绪同一样式 = 退出回普通（与 R 交互一致）；都不 spawn 第二个', () => {
  const h = makeHarness();
  h.mode.start('head');
  const r1 = h.mode.start('head');
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'already-starting');
  assert.equal(h.spawned.length, 1);
  assert.equal(h.children[0].killed, false);

  h.ready(0);
  const r2 = h.mode.start('head');
  assert.equal(r2.ok, true);
  assert.equal(r2.toggled, true);
  assert.equal(r2.stopped, true);
  assert.equal(h.spawned.length, 1, '绝不能 spawn 第二个助手进程');
  assert.equal(h.events.enter.length, 1);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].reason, 'toggle');
  assert.equal(h.events.exit[0].restore, true);
  assert.equal(h.mode.status().state, 'idle');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_DUPLICATE')));
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_TOGGLE')));
});

test('样式切换：运行中换样式先收旧的（恢复普通），再按新样式启动；ready 前保持 starting', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.ready(0);
  const r = h.mode.start('bow');
  assert.equal(r.ok, true);
  assert.equal(r.style, 'bow');
  assert.equal(h.spawned.length, 2);
  assert.deepEqual(h.spawned[1].args, ['7777', 'bow', USER_DATA]);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].reason, 'switch');
  assert.equal(h.events.exit[0].restore, true);
  assert.equal(h.mode.status().state, 'starting');
  assert.equal(h.mode.status().style, 'bow');
  assert.equal(h.events.enter.length, 1, '新样式 ready 之前不能算进入');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_SWITCH')));
  h.ready(1);
  assert.equal(h.events.enter.length, 2);
  assert.equal(h.events.enter[1].style, 'bow');
});

test('样式切换：启动中换样式也会收掉旧子进程再起新的', () => {
  const h = makeHarness();
  h.mode.start('head');
  const r = h.mode.start('bow');
  assert.equal(r.ok, true);
  assert.equal(h.spawned.length, 2);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].restore, false, '旧样式还没 ready，普通桌宠没被隐藏过，不需恢复');
  assert.equal(h.events.enter.length, 0);
  h.ready(1);
  assert.equal(h.events.enter.length, 1);
  assert.equal(h.events.enter[0].style, 'bow');
  h.ready(0, 'ready\r\n');                  // 旧子进程迟到的 ready 不能生效
  assert.equal(h.events.enter.length, 1);
});

test('启动中取消/返回：停掉子进程但不发恢复（普通桌宠本来就没隐藏）；迟到的 ready 不生效', () => {
  const h = makeHarness();
  h.mode.start('bow');
  const r = h.mode.stop({ restore: true, reason: 'tray' });
  assert.equal(r.ok, true);
  assert.equal(r.stopped, true);
  assert.equal(r.wasReady, false);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].restore, false, '未 ready 就取消不该发恢复（避免误发 gamemode off）');
  assert.equal(h.events.exit[0].wasReady, false);
  assert.equal(h.mode.status().state, 'idle');
  h.ready(0);
  assert.equal(h.events.enter.length, 0);
});

/* ---------------- 失败恢复 ---------------- */

test('资源缺失（缺样式图）：不 spawn、不进入、不误发恢复；补齐后能重试成功', () => {
  const h = makeHarness({ missing: [PATHS.bowPng] });
  const r = h.mode.start('bow');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'missing-assets');
  assert.deepEqual(r.missing, [PATHS.bowPng]);
  assert.equal(h.spawned.length, 0);
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.events.exit.length, 0, '没进入过就不该发恢复（避免把普通桌宠状态搅乱）');
  assert.equal(h.events.fail.length, 1);
  assert.equal(h.events.fail[0].error, 'missing-assets');
  assert.equal(h.mode.status().state, 'idle');
  assert.equal(h.mode.status().error, 'missing-assets');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_FAIL')));

  h.heal(PATHS.bowPng);
  const ok = h.mode.start('bow');
  assert.equal(ok.ok, true);
  h.ready(0);
  assert.equal(h.events.enter.length, 1);
});

test('资源缺失（缺 exe / head.png）：同样不启动，错误里列出缺失文件', () => {
  const h1 = makeHarness({ missing: [PATHS.exe] });
  const r1 = h1.mode.start('head');
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'missing-assets');
  assert.ok(r1.missing.includes(PATHS.exe));
  assert.equal(h1.spawned.length, 0);

  const h2 = makeHarness({ missing: [PATHS.headPng] });
  const r2 = h2.mode.start('head');
  assert.equal(r2.error, 'missing-assets');
  assert.deepEqual(r2.missing, [PATHS.headPng]);
  assert.equal(h2.spawned.length, 0);
});

test('spawn 同步抛错：记 spawn-error、不进入贴边，下一次可重试', () => {
  let boom = true;
  const h = makeHarness({
    spawn: (file, args, opts) => {
      if (boom) { boom = false; throw new Error('EACCES'); }
      return makeChild(6234);
    },
  });
  const r = h.mode.start('head');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'spawn-error');
  assert.equal(h.spawned.length, 0);
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.events.exit.length, 0);
  assert.equal(h.events.fail.length, 1);
  assert.equal(h.events.fail[0].error, 'spawn-error');
  assert.match(h.events.fail[0].detail, /EACCES/);
  assert.equal(h.mode.status().state, 'idle');

  const r2 = h.mode.start('head');
  assert.equal(r2.ok, true);
  h.ready(0);
  assert.equal(h.events.enter.length, 1);
});

test('子进程 error 事件（spawn 失败）：记 spawn-error、杀进程、不进入贴边', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.children[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.events.exit.length, 0);
  assert.equal(h.events.fail.length, 1);
  assert.equal(h.events.fail[0].error, 'spawn-error');
  assert.match(h.events.fail[0].detail, /ENOENT/);
  assert.equal(h.mode.status().state, 'idle');
  assert.equal(h.clock.pending(), 0, '失败后应清掉超时定时器');
});

test('ready 前子进程退出：记失败不进入贴边（普通桌宠不消失），也不走恢复回调', () => {
  const h = makeHarness();
  h.mode.start('bow');
  h.exit(0, 1, null);
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.events.exit.length, 0, '未 ready 的失败走 onFail，不走 onExit（不能误发恢复）');
  assert.equal(h.events.fail.length, 1);
  assert.equal(h.events.fail[0].error, 'exited-before-ready');
  assert.equal(h.mode.status().state, 'idle');
  assert.equal(h.clock.pending(), 0);

  h.mode.start('bow');
  h.ready(1);
  assert.equal(h.events.enter.length, 1, '失败后应可重试');
});

test('ready 超时：杀掉子进程、记失败、不进入贴边；迟到的 ready 不再生效，可重试', () => {
  const h = makeHarness({ readyTimeoutMs: 8000 });
  h.mode.start('head');
  h.clock.tick(7999);
  assert.equal(h.events.fail.length, 0);
  h.clock.tick(1);
  assert.equal(h.events.fail.length, 1);
  assert.equal(h.events.fail[0].error, 'ready-timeout');
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.mode.status().state, 'idle');
  h.ready(0);
  assert.equal(h.events.enter.length, 0, '超时后迟到的 ready 不能再进入');

  assert.equal(h.mode.start('bow').ok, true);
  assert.equal(h.spawned.length, 2);
  h.ready(1);
  assert.equal(h.events.enter.length, 1);
});

/* ---------------- 游戏模式优先 ---------------- */

test('游戏模式优先：游戏模式中不可拉起（不 spawn、不进入、不算启动失败）', () => {
  const h = makeHarness({ gameMode: true });
  const r = h.mode.start('head');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'gamemode');
  assert.equal(h.spawned.length, 0);
  assert.equal(h.events.enter.length, 0);
  assert.equal(h.events.fail.length, 0, '游戏模式拒绝不算启动失败（不弹失败提示）');
  assert.equal(h.events.exit.length, 0);
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_REFUSED')));

  h.setGameMode(false);
  assert.equal(h.mode.start('head').ok, true);
  h.ready(0);
  assert.equal(h.events.enter.length, 1);
});

test('游戏模式优先：启动途中进入游戏模式，ready 到达也不进入并清掉子进程', () => {
  const h = makeHarness();
  h.mode.start('bow');
  h.setGameMode(true);
  h.ready(0);
  assert.equal(h.events.enter.length, 0, 'ready 时已是游戏模式，绝不能隐藏/接管');
  assert.equal(h.events.fail.length, 0);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].restore, false);
  assert.equal(h.events.exit[0].reason, 'gamemode');
  assert.equal(h.mode.status().state, 'idle');
  assert.ok(h.events.logs.some((l) => l.startsWith('EDGE_ABORT')));
});

test('游戏模式优先：进入游戏模式清场（restore=false），即使请求恢复也不恢复', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.ready(0);
  h.setGameMode(true);
  const r = h.mode.stop({ restore: true, reason: 'tray' });
  assert.equal(r.stopped, true);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].restore, false);
  assert.equal(h.mode.status().state, 'idle');
});

/* ---------------- 清场 / 非法输入 ---------------- */

test('dispose（退出清场）：杀掉子进程、restore=false，之后拒绝再启动；启动中清场不留定时器', () => {
  const h = makeHarness();
  h.mode.start('head');
  h.ready(0);
  const r = h.mode.dispose('quit');
  assert.equal(r.stopped, true);
  assert.equal(h.children[0].killed, true);
  assert.equal(h.events.exit.length, 1);
  assert.equal(h.events.exit[0].restore, false);
  assert.equal(h.events.exit[0].reason, 'quit');
  const r2 = h.mode.start('head');
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'disposed');
  assert.equal(h.spawned.length, 1);

  const h2 = makeHarness();
  h2.mode.start('head');
  assert.ok(h2.clock.pending() >= 1);
  h2.mode.dispose('quit');
  assert.equal(h2.clock.pending(), 0, 'dispose 要清掉启动超时定时器');
  h2.clock.tick(60000);
  assert.equal(h2.events.fail.length, 0, 'dispose 之后定时器不能再回调');
  h2.ready(0);
  assert.equal(h2.events.enter.length, 0);
  assert.equal(h2.events.exit.length, 1);
});

test('非法样式：返回 bad-style，不 spawn、不产生失败/恢复回调', () => {
  const h = makeHarness();
  const r = h.mode.start('crawl');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad-style');
  assert.equal(h.spawned.length, 0);
  assert.equal(h.events.enter.length + h.events.exit.length + h.events.fail.length, 0);
  assert.equal(h.mode.status().state, 'idle');
});

/* ---------------- 接线静态断言（main.js / preload.js / web/index.html） ---------------- */

function grabFn(src, name) {
  const head = src.indexOf('function ' + name + '(');
  assert.ok(head >= 0, 'main.js 里找不到函数 ' + name);
  let i = src.indexOf('{', head), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(head, i + 1);
  }
  throw new Error('函数 ' + name + ' 花括号不配平');
}

test('main.js：引入 edge-mode，以 __dirname 解析 app/edge 资源；协议 args 由模块统一组装', () => {
  assert.match(MAIN, /require\('\.\/edge-mode\.js'\)/);
  assert.match(MAIN, /createEdgeMode\(\{/);
  assert.match(MAIN, /baseDir:\s*__dirname/);
  assert.match(MAIN, /userData:\s*\(\)\s*=>\s*app\.getPath\('userData'\)/);
  assert.match(MAIN, /pid:\s*\(\)\s*=>\s*process\.pid/);
});

test('main.js：托盘「贴边爬行」子菜单有 纯探头 / 领结 两项 + 返回普通桌宠，游戏模式中样式项禁用', () => {
  const tray = grabFn(MAIN, 'buildTrayMenu');
  const at = tray.indexOf('贴边爬行');
  assert.ok(at > 0, '托盘里没有「贴边爬行」');
  const subEnd = tray.indexOf("{ label: '👀 显示桌宠", at);
  assert.ok(subEnd > at, '「贴边爬行」子菜单后面应接着原来的「显示桌宠」项');
  const sub = tray.slice(at, subEnd);
  assert.ok(sub.includes("label: '纯探头'") && sub.includes("label: '领结'"), '子菜单缺 纯探头 / 领结');
  assert.ok(sub.includes('返回普通桌宠'));
  assert.ok(/edge\.start\('head'\)/.test(sub), '纯探头应调 edge.start(\'head\')');
  assert.ok(/edge\.start\('bow'\)/.test(sub), '领结应调 edge.start(\'bow\')');
  assert.ok(/edge\.stop\(\{ restore: true, reason: 'tray' \}\)/.test(sub), '返回普通桌宠应 stop restore');
  assert.ok(/enabled:\s*!gameMode\.active/.test(sub), '游戏模式中样式入口应禁用');
});

test('main.js：CLI --edge-head / --edge-crawl 由 parseEdgeCliStyle 解析，窗口/托盘就绪后启动', () => {
  assert.match(MAIN, /parseEdgeCliStyle\(process\.argv\)/);
  assert.match(MAIN, /if \(EDGE_CLI_STYLE\)/);
  assert.match(MAIN, /edge\.start\(EDGE_CLI_STYLE\)/);
  assert.match(MAIN, /EDGE_CLI /);
});

test('main.js：ready 前不隐藏（onStarting 只刷新 UI）；onEnter 才隐藏主窗+岛并暂停解码/交互', () => {
  const a = MAIN.indexOf('onStarting:');
  const b = MAIN.indexOf('onEnter:');
  const c = MAIN.indexOf('onExit:');
  const d = MAIN.indexOf('onFail:', c);
  assert.ok(a > 0 && b > a && c > b && d > c);
  const starting = MAIN.slice(a, b);
  const enter = MAIN.slice(b, c);
  const exit = MAIN.slice(c, d);

  assert.ok(!/win\.hide\(|pet:gamemode|setMouseInteractive/.test(starting), 'onStarting 不能隐藏或暂停普通桌宠');
  assert.ok(enter.includes("send('pet:gamemode', { on: true, reason: 'edge' })"), 'onEnter 要通知页面进入类游戏模式（停解码/收面板/停光标轮询）');
  assert.ok(enter.includes('setMouseInteractive(false, true)'), 'onEnter 要切回完全穿透');
  assert.ok(enter.includes('win.hide()'), 'onEnter 要隐藏普通角色');
  assert.ok(enter.includes('island'), 'onEnter 要收掉灵动岛');
  assert.ok(enter.includes("mediaShow.suspend('edge')"), 'onEnter 要暂停媒体探测');
  assert.ok(enter.includes('unregisterHotkeys()'), 'onEnter 要释放全局热键');

  assert.ok(/send\('pet:gamemode', \{ on: false/.test(exit), 'onExit 要通知页面恢复解码/交互');
  assert.ok(exit.includes("showPetWindowInactive('edge-off')"), 'onExit 要恢复普通桌宠窗口');
  assert.ok(exit.includes('mediaShow.resume()'), 'onExit 要恢复媒体探测');
  assert.ok(exit.includes('registerHotkeys()'), 'onExit 要恢复全局热键');
  assert.ok(/restore && !quitting && !gameMode\.active/.test(exit), '退出/游戏模式期间不恢复（游戏模式优先）');
});

test('main.js：游戏模式优先 —— applyGameMode(true) 先清场贴边；gamemode:get 同时反映贴边运行态', () => {
  const gm = grabFn(MAIN, 'applyGameMode');
  const onIdx = gm.indexOf('if (on) {');
  const stopIdx = gm.indexOf("edge.stop({ restore: false, reason: 'gamemode' })");
  const hotIdx = gm.indexOf('unregisterHotkeys()');
  assert.ok(onIdx >= 0 && stopIdx > onIdx, 'applyGameMode(true) 里没有 edge.stop(restore:false)');
  assert.ok(hotIdx > stopIdx, '应先清场贴边再 unregisterHotkeys()');
  assert.ok(gm.includes("try { edge.stop({ restore: false, reason: 'gamemode' }); } catch (e) {}"));

  const ggetAt = MAIN.indexOf("ipcMain.handle('gamemode:get'");
  assert.ok(ggetAt > 0);
  const gget = MAIN.slice(ggetAt, ggetAt + 420);
  assert.match(gget, /edge\.status\(\)/);
  assert.match(gget, /gameMode\.active \|\| edgeOn/);
  assert.match(gget, /edge:\s*es/);
});

test('main.js：显示桌宠/退出/二次实例/控制面板 IPC 接线', () => {
  const show = grabFn(MAIN, 'showPetWindow');
  assert.ok(/edge\.status\(\)\.state !== 'idle'/.test(show), 'showPetWindow 应先停掉贴边');
  assert.ok(show.includes("edge.stop({ restore: true, reason: 'show-pet' })"));
  assert.match(MAIN, /app\.on\('before-quit', \(\) => \{ quitting = true; try \{ edge\.dispose\('quit'\); \}/);

  const si = MAIN.indexOf("app.on('second-instance'");
  assert.ok(si > 0);
  const siEnd = MAIN.indexOf('// disable-features', si);
  const siBlock = MAIN.slice(si, siEnd > si ? siEnd : si + 1100);
  assert.ok(siBlock.includes('parseEdgeCliStyle(argv'), '二次启动应解析 --edge-head / --edge-crawl');
  assert.ok(siBlock.includes('edge.start(want)'), '二次启动应把贴边请求交给已在跑的实例');
  assert.ok(siBlock.includes('already-running'), '二次启动同一样式已在跑时应忽略（不能误触发 toggle 退出）');
  assert.ok(siBlock.includes('cur.style === want'));
  assert.ok(siBlock.includes("showPetWindow('second-instance')"), '不带贴边参数时保持原来的显示桌宠行为');

  assert.ok(MAIN.includes("ipcMain.handle('edge:get'"));
  assert.ok(MAIN.includes("ipcMain.handle('edge:start'"));
  assert.ok(MAIN.includes("ipcMain.handle('edge:stop'"));
  assert.ok(MAIN.includes("send('edge:state'"));
  assert.ok(MAIN.includes('tray.displayBalloon'), '启动失败要弹托盘提示，但不隐藏普通桌宠');
});

test('preload.js：暴露 window.petHost.edge（start/stop/status/onState），频道与主进程对得上', () => {
  assert.match(PRELOAD, /edge:\s*\{/);
  assert.ok(PRELOAD.includes("ipcRenderer.invoke('edge:start'"));
  assert.ok(PRELOAD.includes("ipcRenderer.invoke('edge:stop'"));
  assert.ok(PRELOAD.includes("ipcRenderer.invoke('edge:get'"));
  assert.ok(PRELOAD.includes("ipcRenderer.on('edge:state'"));
  assert.ok(PRELOAD.includes("ipcRenderer.removeListener('edge:state'"));
});

test('web/index.html：控制面板入口 #btnEdgeHead / #btnEdgeBow / #btnEdgeStop，状态回显与游戏模式禁用', () => {
  assert.ok(WEB.includes('id="btnEdgeHead"'));
  assert.ok(WEB.includes('id="btnEdgeBow"'));
  assert.ok(WEB.includes('id="btnEdgeStop"'));
  assert.ok(WEB.includes("data-edge-style=\"head\"") && WEB.includes("data-edge-style=\"bow\""));

  const renderAt = WEB.indexOf('function edgeRender');
  assert.ok(renderAt > 0, '缺少 edgeRender');
  const clickAt = WEB.indexOf('function edgeClick');
  assert.ok(clickAt > renderAt);
  const clickEnd = WEB.indexOf('function bindEdgeUi');
  assert.ok(clickEnd > clickAt);
  const renderBody = WEB.slice(renderAt, clickAt);
  const clickBody = WEB.slice(clickAt, clickEnd);

  assert.ok(renderBody.includes('window.petHost'), '入口要依赖 petHost.edge（浏览器 Demo 隐藏）');
  assert.ok(renderBody.includes('M.gameMode'), '游戏模式中应禁用入口');
  assert.ok(clickBody.includes('api.start(style)'), '点击入口要调 petHost.edge.start(style)');
  assert.ok(clickBody.includes('api.stop()'), '已生效时再点同一样式/返回按钮要调 stop');
  assert.ok(WEB.includes("edgeClick('head')") && WEB.includes("edgeClick('bow')"));
  assert.ok(WEB.includes('api.onState(edgeApply)'), '要订阅 edge:state 回显状态');
  assert.ok(WEB.includes('bindEdgeUi();'), 'bindEvents 里要调用 bindEdgeUi()');
  assert.ok(WEB.includes("api.status()).then(edgeApply)"), '面板打开/初始化时要读一次 edge 状态');

  const gmAt = WEB.indexOf('window.petHost.onGameMode');
  assert.ok(gmAt > 0);
  assert.ok(WEB.slice(gmAt, gmAt + 1800).includes('edgeRender()'), '进入/退出游戏模式要刷新贴边入口禁用态');
});

/* ---------------- 页面入口逻辑（把 index.html 里的真实函数拉进 vm 跑） ---------------- */

const flush = () => new Promise((r) => setImmediate(r));

function makePageEdge(opts = {}) {
  const els = {};
  const mkEl = (id) => ({
    id, hidden: false, disabled: false, textContent: '', attrs: {}, _listeners: [],
    _classes: new Set(),
    classList: {
      toggle(c, on) { if (on) this._el._classes.add(c); else this._el._classes.delete(c); },
      contains: (c) => els[id]._classes.has(c),
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { this._listeners.push({ type, fn }); },
  });
  for (const id of ['btnEdgeHead', 'btnEdgeBow', 'btnEdgeStop']) {
    els[id] = mkEl(id);
    els[id].classList._el = els[id];
  }
  const calls = { start: [], stop: 0, toasts: [], subscribed: 0, unsub: 0, winListeners: [] };
  let stateCb = null;
  const hostEdge = opts.noHost ? undefined : {
    start: async (style) => {
      calls.start.push(style);
      return opts.startResult ? opts.startResult(style) : { ok: true, state: 'starting', style };
    },
    stop: async () => { calls.stop++; return { ok: true }; },
    status: async () => opts.status || { state: 'idle', style: '' },
    onState: (cb) => { calls.subscribed++; stateCb = cb; return () => { calls.unsub++; }; },
  };
  const ctx = {
    console, Promise, Object, String,
    M: { gameMode: !!opts.gameMode },
    document: { getElementById: (id) => els[id] || null },
    toast: (m) => calls.toasts.push(String(m)),
    on: (target, type, fn) => {
      if (target && Array.isArray(target._listeners)) target._listeners.push({ type, fn });
      else calls.winListeners.push({ type, fn });
    },
  };
  ctx.window = ctx;
  ctx.window.petHost = opts.noHost ? {} : { edge: hostEdge };
  vm.createContext(ctx);
  const startAt = WEB.indexOf('/* ===================== 贴边爬行（控制面板入口）');
  const endAt = WEB.indexOf('/* ===================== 事件 =====================', startAt);
  assert.ok(startAt > 0 && endAt > startAt, 'index.html 里找不到贴边入口代码块');
  vm.runInContext(WEB.slice(startAt, endAt) + '\nthis.__api = { edgeRender, edgeApply, edgeClick, bindEdgeUi, EDGE_UI };', ctx);
  return {
    ctx, els, calls, api: ctx.__api,
    emitState: (st) => stateCb && stateCb(st),
    click: (id) => {
      const l = els[id]._listeners.find((x) => x.type === 'click');
      return l && l.fn({ preventDefault() {} });
    },
  };
}

test('页面入口逻辑：点击 纯探头 / 领结 调 edge.start；状态回显；同一样式再点 = stop', async () => {
  const p = makePageEdge();
  p.api.bindEdgeUi();
  await flush();
  assert.equal(p.calls.subscribed, 1, '要订阅 edge:state');
  assert.equal(p.els.btnEdgeHead.hidden, false);
  assert.equal(p.els.btnEdgeBow.hidden, false);
  assert.equal(p.els.btnEdgeStop.hidden, true);
  await p.click('btnEdgeHead');
  assert.deepEqual(p.calls.start, ['head']);
  await p.click('btnEdgeBow');
  assert.deepEqual(p.calls.start, ['head', 'bow'], '运行中换样式要把新样式交给主进程（主进程负责切换）');

  p.emitState({ state: 'running', style: 'bow' });
  assert.equal(p.els.btnEdgeStop.hidden, false, '运行中显示「返回普通桌宠」');
  assert.equal(p.els.btnEdgeBow.classList.contains('on'), true);
  assert.equal(p.els.btnEdgeHead.classList.contains('on'), false);
  assert.equal(p.els.btnEdgeStop.textContent.includes('返回普通桌宠'), true);
  await p.click('btnEdgeBow');            // 已生效的同一样式 → 返回普通桌宠
  assert.equal(p.calls.stop, 1);
  await p.click('btnEdgeStop');
  assert.equal(p.calls.stop, 2);
  assert.equal(p.calls.toasts.length, 0);
  p.emitState({ state: 'idle', style: '' });
  assert.equal(p.els.btnEdgeStop.hidden, true);
  assert.equal(p.els.btnEdgeBow.classList.contains('on'), false);

  // beforeunload 要能退订状态回调
  const unload = p.calls.winListeners.find((x) => x.type === 'beforeunload');
  assert.ok(unload, '缺少 beforeunload 退订');
  unload.fn();
  assert.equal(p.calls.unsub, 1);
});

test('页面入口逻辑：重新加载时从 edge.status() 回显；游戏模式中禁用并提示；缺资源/非桌面版兜底', async () => {
  const p = makePageEdge({ status: { state: 'running', style: 'head' } });
  p.api.bindEdgeUi();
  await flush();
  assert.equal(p.els.btnEdgeHead.classList.contains('on'), true, '重新加载要回显正在生效的样式');
  assert.equal(p.els.btnEdgeStop.hidden, false);

  p.ctx.M.gameMode = true;
  p.api.edgeRender();
  assert.equal(p.els.btnEdgeHead.disabled, true, '游戏模式中禁用');
  assert.equal(p.els.btnEdgeBow.disabled, true);
  assert.equal(p.els.btnEdgeStop.disabled, true);
  await p.click('btnEdgeHead');
  assert.deepEqual(p.calls.start, [], '游戏模式中不能发起 start');
  assert.ok(p.calls.toasts.some((m) => m.includes('游戏模式')), '游戏模式中点击要有提示');

  p.ctx.M.gameMode = false;
  p.api.edgeRender();
  assert.equal(p.els.btnEdgeHead.disabled, false);

  const q = makePageEdge({ startResult: () => ({ ok: false, error: 'missing-assets' }) });
  q.api.bindEdgeUi();
  await flush();
  await q.click('btnEdgeBow');
  assert.ok(q.calls.toasts.some((m) => m.includes('文件不完整')), '缺资源失败要有 toast 提示');

  const r = makePageEdge({ noHost: true });
  r.api.bindEdgeUi();
  await flush();
  assert.equal(r.els.btnEdgeHead.hidden, true, '浏览器 Demo（没有 petHost.edge）应隐藏入口');
  assert.equal(r.els.btnEdgeBow.hidden, true);
  assert.equal(r.els.btnEdgeStop.hidden, true);
});
