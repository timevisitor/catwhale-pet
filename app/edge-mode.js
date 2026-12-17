'use strict';
/**
 * 贴边爬行模式控制器（Electron 主进程用；纯 Node，不 require electron，方便单测）
 *
 * 原生外置助手协议（主会话编译，放在应用目录 edge/ 下）：
 *   edge/CatWhaleEdge.exe <宿主PID> head|bow <userData 目录>
 *     - head = 纯探头，bow = 领结
 *     - stdout 首行必须精确为 "ready"（只容许行尾 CR/LF，首次成功合成后输出）；其它内容判失败
 *     - 进程退出（用户右键退出 / 宿主 PID 消失 / 被杀）即结束贴边模式
 *   edge/ 下三个文件必须齐全：CatWhaleEdge.exe、head.png、bow.png
 *   asar 打包态：__dirname 在 app.asar 里，真实文件在 app.asar.unpacked（asarUnpack），
 *   这里统一把路径里的 app.asar 换成 app.asar.unpacked。
 *
 * 状态机：
 *   idle ──start()──▶ starting ──stdout "ready"──▶ running
 *                       │                            │
 *                       ├─ 失败/超时/提前退出 ─▶ idle（onFail：普通桌宠不隐藏）
 *                       └─ stop()/error/exit ───▶ idle（onExit）
 *   running ──stop() / 子进程退出 / 游戏模式清场──▶ idle（onExit：restore 决定是否恢复普通桌宠）
 *
 * 约定：
 *   - ready 之前绝不调用 onEnter（普通桌宠保持可见）
 *   - 同一样式：启动中重复请求忽略（already-starting，不 spawn 第二个）；
 *     已就绪时再请求一次 = 退出贴边回普通（与 R 端托盘/入口交互一致）
 *   - 运行/启动中换样式：先收旧会话（已 ready 则恢复普通桌宠）再按新样式拉起；新样式 ready 前保持普通
 *   - 游戏模式优先：isGameMode() 为真时 start 直接拒绝；ready 时若已进游戏模式则清掉子进程、
 *     不进入、不弹失败；stop 在游戏模式中一律 restore=false
 *   - dispose 之后拒绝再启动
 */

const path = require('path');

const EDGE_STYLES = ['head', 'bow'];
const EDGE_STYLE_LABEL = { head: '纯探头', bow: '领结' };
const EDGE_READY_TIMEOUT_MS = 8000;
const EDGE_EXE = 'CatWhaleEdge.exe';

function normalizeEdgeStyle(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return (s === 'head' || s === 'bow') ? s : '';
}

/** CLI：--edge-head → head（纯探头），--edge-crawl → bow（领结）；两个都给时先出现者生效（与 R 端一致） */
function parseEdgeCliStyle(argv) {
  const list = Array.isArray(argv) ? argv : [];
  for (const a of list) {
    if (a === '--edge-head') return 'head';
    if (a === '--edge-crawl') return 'bow';
  }
  return '';
}

/** 把 asar 路径映射到 unpacked（只替换路径段里的 app.asar，保留后面的子路径） */
function unpackedAppDir(p) {
  return String(p || '').replace(/[\\/]app\.asar(?=$|[\\/])/, (m) => m.replace('app.asar', 'app.asar.unpacked'));
}

/**
 * 解析 edge/ 资源路径。
 * @param {string} baseDir 主进程 __dirname（开发态=app 目录；打包态=.../resources/app.asar[.unpacked]）
 */
function resolveEdgePaths(baseDir) {
  const dir = path.join(unpackedAppDir(baseDir), 'edge');
  const exe = path.join(dir, EDGE_EXE);
  const headPng = path.join(dir, 'head.png');
  const bowPng = path.join(dir, 'bow.png');
  return { dir, exe, headPng, bowPng, required: [exe, headPng, bowPng] };
}

/**
 * @param {object} opts
 *   baseDir, userData(): string, pid(): number, isGameMode(): boolean,
 *   spawn(file,args,opts), existsSync(p), setTimeout, clearTimeout, now,
 *   readyTimeoutMs, log(line),
 *   paths?（默认 resolveEdgePaths(baseDir)）
 *   onStarting({style}), onEnter({style,pid,ms}), onExit({style,reason,wasReady,restore,code?,signal?}),
 *   onFail({style,error,detail,missing?})
 */
function createEdgeMode(opts) {
  const o = opts || {};
  const spawnFn = o.spawn || require('child_process').spawn;
  const existsFn = o.existsSync || require('fs').existsSync;
  const nowFn = o.now || (() => Date.now());
  const setTimer = o.setTimeout || setTimeout;
  const clearTimer = o.clearTimeout || clearTimeout;
  const readyTimeoutMs = Number.isFinite(o.readyTimeoutMs) ? o.readyTimeoutMs : EDGE_READY_TIMEOUT_MS;
  const isGameMode = typeof o.isGameMode === 'function' ? o.isGameMode : () => false;
  const paths = o.paths || resolveEdgePaths(o.baseDir || __dirname);
  const userData = typeof o.userData === 'function' ? o.userData : () => '';
  const hostPid = typeof o.pid === 'function' ? o.pid : () => process.pid;
  const log = (line) => { try { (o.log || console.log)(line); } catch (e) {} };
  const hook = (name, payload) => {
    try { if (typeof o[name] === 'function') o[name](payload); }
    catch (e) { log('EDGE_HOOK_ERR ' + JSON.stringify({ hook: name, error: String((e && e.message) || e) })); }
  };

  let session = null;        // { id, style, proc, ready, settled, timer, startedAt, buf }
  let seq = 0;
  let disposed = false;
  let lastFailure = null;

  function status() {
    const running = !!(session && session.ready);
    const state = session ? (session.ready ? 'running' : 'starting') : 'idle';
    return {
      state,
      active: running,
      style: session ? session.style : '',
      label: session ? EDGE_STYLE_LABEL[session.style] : '',
      pid: running && session.proc ? (session.proc.pid || 0) : 0,
      error: session ? '' : (lastFailure ? lastFailure.error : ''),
    };
  }

  function clearSessionTimer(s) {
    if (s && s.timer) {
      try { clearTimer(s.timer); } catch (e) {}
      s.timer = null;
    }
  }

  function killProc(proc) {
    if (!proc) return;
    try {
      if (proc.exitCode === null && !proc.killed) proc.kill();
    } catch (e) {}
  }

  /** 启动失败（未进入过贴边）：清会话、杀进程、不触发 onExit，只发 onFail */
  function fail(s, style, error, detail, extra) {
    if (s) {
      if (s.settled) return;
      s.settled = true;
      clearSessionTimer(s);
      if (session === s) session = null;
      killProc(s.proc);
    }
    const payload = Object.assign({ style: style || '', error, detail: detail || '', reason: error }, extra || {});
    lastFailure = { style: payload.style, error, detail: payload.detail };
    log('EDGE_FAIL ' + JSON.stringify(payload));
    hook('onFail', payload);
  }

  /** 已启动但被外部原因中止（例如启动途中进了游戏模式）：不弹失败、不恢复 */
  function abort(s, reason) {
    if (!s || s.settled) return;
    s.settled = true;
    clearSessionTimer(s);
    if (session === s) session = null;
    killProc(s.proc);
    log('EDGE_ABORT ' + JSON.stringify({ style: s.style, reason }));
    hook('onExit', { style: s.style, reason, wasReady: !!s.ready, restore: false });
  }

  function markReady(s) {
    if (!s || s.settled || session !== s || s.ready) return;
    if (isGameMode()) { abort(s, 'gamemode'); return; }   // 游戏模式优先：绝不接管/隐藏
    s.ready = true;
    clearSessionTimer(s);
    const ms = nowFn() - s.startedAt;
    log('EDGE_RUNNING ' + JSON.stringify({ style: s.style, pid: (s.proc && s.proc.pid) || 0, ms }));
    hook('onEnter', { style: s.style, state: 'running', pid: (s.proc && s.proc.pid) || 0, ms });
  }

  function start(styleArg) {
    if (disposed) return { ok: false, error: 'disposed', state: 'idle' };
    const style = normalizeEdgeStyle(styleArg);
    if (!style) return { ok: false, error: 'bad-style', state: status().state };
    if (isGameMode()) {
      log('EDGE_REFUSED ' + JSON.stringify({ style, reason: 'gamemode' }));
      return { ok: false, error: 'gamemode', state: status().state };
    }
    if (session) {
      if (session.style === style) {
        if (!session.ready) {
          // 启动中重复请求（连点/重复 CLI）：忽略，避免重复拉起
          log('EDGE_DUPLICATE ' + JSON.stringify({ style, state: 'starting' }));
          return { ok: false, error: 'already-starting', state: 'starting', style };
        }
        // 已就绪时同一入口再点一下 = 退出贴边回普通（与 R 端一致）
        log('EDGE_TOGGLE ' + JSON.stringify({ style }));
        stop({ restore: true, reason: 'toggle' });
        return { ok: true, toggled: true, stopped: true, state: 'idle', style };
      }
      // 感知模式切换：收掉旧样式（恢复普通桌宠），再按新样式重新拉起；新样式 ready 前保持可见
      log('EDGE_SWITCH ' + JSON.stringify({ from: session.style, to: style }));
      stop({ restore: true, reason: 'switch' });
    }

    const required = Array.isArray(paths.required) ? paths.required : [paths.exe, paths.headPng, paths.bowPng];
    const missing = required.filter((f) => {
      try { return !existsFn(f); } catch (e) { return true; }
    });
    if (missing.length) {
      lastFailure = { style, error: 'missing-assets', detail: missing.join('; ') };
      const payload = { style, error: 'missing-assets', detail: missing.join('; '), reason: 'missing-assets', missing };
      log('EDGE_FAIL ' + JSON.stringify(Object.assign({}, payload, { missing })));
      hook('onFail', payload);
      return { ok: false, error: 'missing-assets', missing, state: 'idle' };
    }

    lastFailure = null;
    const id = ++seq;
    const args = [String(hostPid()), style, String(userData() || '')];
    let proc;
    try {
      proc = spawnFn(paths.exe, args, { windowsHide: false, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      const detail = String((e && e.message) || e);
      fail(null, style, 'spawn-error', detail);
      return { ok: false, error: 'spawn-error', detail, state: 'idle' };
    }
    if (!proc) {
      fail(null, style, 'spawn-error', 'spawn returned no process');
      return { ok: false, error: 'spawn-error', detail: 'spawn returned no process', state: 'idle' };
    }

    const s = { id, style, proc, ready: false, settled: false, timer: null, startedAt: nowFn(), buf: '' };
    session = s;
    log('EDGE_SPAWN ' + JSON.stringify({ style, pid: proc.pid || 0, args: [args[0], args[1]] }));
    hook('onStarting', { style, state: 'starting' });

    try {
      if (proc.stdout && typeof proc.stdout.on === 'function') {
        proc.stdout.on('data', (chunk) => {
          if (s.settled || s.ready || session !== s) return;
          s.buf += String(chunk == null ? '' : chunk);
          const m = /\r?\n/.exec(s.buf);
          if (m) {
            const line = s.buf.slice(0, m.index);
            s.buf = s.buf.slice(m.index + m[0].length);
            // 协议：stdout 首行必须精确是 ready（只容许行尾 CR/LF），其它任何内容都不算成功
            if (line === 'ready') markReady(s);
            else fail(s, s.style, 'bad-ready-line', JSON.stringify(line.slice(0, 120)));
            return;
          }
          // 还没等到换行：协议行本身可能不带换行（"ready" 后直接 EOF），恰好是 ready 就认
          if (s.buf === 'ready') { s.buf = ''; markReady(s); }
        });
        proc.stdout.on('error', () => { /* 管道读错误不单独处理，等 exit/error 兜底 */ });
      }
      proc.once('error', (err) => {
        if (s.settled || session !== s) return;
        fail(s, s.style, 'spawn-error', String((err && err.message) || err || ''));
      });
      proc.once('exit', (code, signal) => {
        if (s.settled || session !== s) return;
        if (!s.ready) {
          fail(s, s.style, 'exited-before-ready', 'exit code ' + code + (signal ? ' signal ' + signal : ''));
          return;
        }
        s.settled = true;
        clearSessionTimer(s);
        session = null;
        const restore = !isGameMode();
        log('EDGE_EXIT ' + JSON.stringify({ style: s.style, code, signal: signal || '', restore }));
        hook('onExit', { style: s.style, reason: 'child-exit', wasReady: true, restore, code, signal: signal || '' });
      });
    } catch (e) {
      fail(s, s.style, 'attach-error', String((e && e.message) || e));
      return { ok: false, error: 'attach-error', detail: String((e && e.message) || e), state: 'idle' };
    }

    s.timer = setTimer(() => {
      if (s.settled || session !== s || s.ready) return;
      s.timer = null;
      fail(s, s.style, 'ready-timeout', '超过 ' + readyTimeoutMs + 'ms 未收到 ready');
    }, readyTimeoutMs);
    if (s.timer && typeof s.timer.unref === 'function') s.timer.unref();

    return { ok: true, state: 'starting', style };
  }

  function stop(opts2) {
    const eo = opts2 || {};
    const restoreWanted = eo.restore !== false;
    const reason = eo.reason || 'stop';
    const s = session;
    if (!s) return { ok: true, stopped: false, state: 'idle' };
    const wasReady = !!s.ready;
    s.settled = true;
    clearSessionTimer(s);
    session = null;
    killProc(s.proc);
    // 只有真正进入过贴边（ready）才需要恢复；启动中/失败时普通桌宠本来就没隐藏
    const restore = restoreWanted && wasReady && !isGameMode();
    log('EDGE_STOP ' + JSON.stringify({ style: s.style, reason, wasReady, restore }));
    hook('onExit', { style: s.style, reason, wasReady, restore });
    return { ok: true, stopped: true, state: 'idle', style: s.style, wasReady };
  }

  function dispose(reason) {
    disposed = true;
    return stop({ restore: false, reason: reason || 'dispose' });
  }

  return { start, stop, dispose, status };
}

module.exports = {
  EDGE_STYLES,
  EDGE_STYLE_LABEL,
  EDGE_READY_TIMEOUT_MS,
  normalizeEdgeStyle,
  parseEdgeCliStyle,
  resolveEdgePaths,
  createEdgeMode,
};
