'use strict';
// 只读外部 DSH。扫描和解压在 worker 内完成；只回传匿名编号、状态与更新时间。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { zstdDecompressSync, constants } = require('node:zlib');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const TAIL = 512 * 1024;
const canonical = p => process.platform === 'win32' ? p.toLowerCase() : p;
function roots(env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const bases = [path.join(roaming, 'dsh-desktop', 'harness'), path.join(home, '.dsh'), env.DSH_HOME];
  return [...new Set(bases.filter(p => p && path.isAbsolute(p) && !/^[\\/]{2}/.test(p))
    .map(p => canonical(path.resolve(p, 'sessions'))))];
}
function directory(p) {
  try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}
function eventState(evt) {
  switch (evt?.type) {
    case 'turn/end': {
      const reason = evt.data?.reason;
      switch (reason?.kind || reason) {
        case 'completed': return 'done';
        case 'error': case 'failed': return 'error';
        default: return 'idle'; // 取消、中断或未知原因不是成功
      }
    }
    case 'approval/asked': return 'waiting_user';
    case 'approval/decided': case 'turn/start': case 'step/start': case 'tool/call':
    case 'tool/result': case 'assistant/chunk': case 'assistant/message': return 'working';
    default: return null;
  }
}
function newest(buf) {
  // DSH 一帧可含多条事件。跳过未写完的尾行和标题等非执行事件。
  let end = buf.lastIndexOf(10);
  for (let i = 0; end > 0 && i < 512; i++) {
    const start = buf.lastIndexOf(10, end - 1) + 1;
    try {
      const evt = JSON.parse(buf.toString('utf8', start, end));
      const state = eventState(evt);
      // DSH 的 time 是事件写入时的 Unix 毫秒。标题、半帧和文件复制都不能为旧状态续命。
      if (state) return Number.isSafeInteger(evt.time) ? {state, time: evt.time} : null;
    } catch { /* 截断或损坏 */ }
    end = start - 1;
  }
  return null;
}
function readState(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const tail = Buffer.alloc(Math.min(size, TAIL));
    const raw = tail.subarray(0, fs.readSync(fd, tail, 0, tail.length, size - tail.length));
    if (file.endsWith('.jsonl')) return newest(raw);
    // Node 单次只能读第一帧；从文件尾反向逐帧验证。半帧留待下次写入。
    let end = raw.length, budget = 4 * 1024 * 1024;
    for (let n = 0; end && n < 32 && budget > 0; n++) {
      const start = raw.lastIndexOf(MAGIC, end - 1);
      if (start < 0) break;
      try {
        const bytes = zstdDecompressSync(raw.subarray(start, end), {
          maxOutputLength: Math.min(budget, 2 * 1024 * 1024), params: { [constants.ZSTD_d_windowLogMax]: 23 }
        });
        budget -= bytes.length;
        const state = newest(bytes);
        if (state) return state;
      } catch { /* 帧损坏、未完成或超过上限 */ }
      end = start;
    }
    return null;
  } finally { fs.closeSync(fd); }
}
function entries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function scanner(dirs) {
  let cache = new Map();
  return function scan(now, cfg) {
    const next = new Map(), candidates = [];
    for (const root of dirs) {
      if (!directory(root)) continue;
      let remaining = 4096;
      for (const ws of entries(root).slice(0, 512)) {
        if (!ws.isDirectory() || ws.isSymbolicLink()) continue;
        const workspace = path.join(root, ws.name);
        for (const s of entries(workspace)) {
          if (!s.isDirectory() || s.isSymbolicLink() || /^(?:session-)?pet-/i.test(s.name)) continue;
          if (--remaining < 0) break;
          const dir = path.join(workspace, s.name);
          for (const f of entries(dir)) {
            if (!f.isFile() || f.isSymbolicLink() || !/^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(f.name)) continue;
            const file = path.join(dir, f.name);
            try {
              const {size, mtimeMs: at} = fs.lstatSync(file);
              if (size && at <= now + 5000 && now - at <= Math.max(cfg.wait, cfg.work, cfg.done)) candidates.push({dir, file, size, at});
            } catch { /* 会话已删除 */ }
          }
        }
        if (remaining < 0) break;
      }
    }
    const rows = [], seen = new Set();
    for (const {dir, file, size, at} of candidates.sort((a,b) => b.at - a.at).slice(0, 16)) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      let value = cache.get(file);
      if (!value || value.at !== at || value.size !== size) {
        let event;
        try { event = readState(file, size); } catch { continue; }
        const id = createHash('sha256').update(canonical(dir)).digest('hex').slice(0, 16);
        value = {id, event, at, size};
      }
      next.set(file, value);
      if (!value.event) continue;
      const {state, time} = value.event;
      if (time > now + 5000) continue;
      const ttl = state === 'waiting_user' ? cfg.wait : state === 'working' ? cfg.work : cfg.done;
      if (state !== 'idle' && now - time <= ttl) rows.push({id: value.id, state, at: time});
    }
    cache = next;
    return rows;
  };
}
function watch(env, cfg, onRows, onError) {
  const worker = new Worker(__filename, {workerData: {dsh: true, dirs: roots(env),
    limits: {work: cfg.staleWorkingMs, wait: cfg.staleWaitingMs, done: cfg.keepDoneMs}}});
  let busy = false;
  worker.on('message', rows => { busy = false; onRows(rows); });
  worker.on('error', onError);
  worker.unref();
  return {
    poll() { if (!busy) { busy = true; worker.postMessage(Date.now()); } },
    stop() { worker.removeAllListeners('message'); return worker.terminate(); }
  };
}
if (parentPort && workerData?.dsh) {
  const scan = scanner(workerData.dirs);
  parentPort.on('message', now => parentPort.postMessage(scan(now, workerData.limits)));
}
module.exports = {roots, directory, scanner, watch};
