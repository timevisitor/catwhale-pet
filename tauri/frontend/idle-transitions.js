/* 仅内置空闲动作使用。过渡不进入皮肤动作表、随机池或片段选择器。 */
(function (root) {
  'use strict';
  const poses = new Set(['sit_chair', 'tail_open', 'tail_closed', 'doze', 'read']);
  function route(from, to) {
    if (!from || from === to) return [];
    const clips = [];
    if (poses.has(from)) clips.push('out_' + from);
    if (poses.has(to)) clips.push('in_' + to);
    return clips;
  }

  // 调度器的目标状态始终由外层 resolveState 决定。用户操作立即取消尚未完成的队列。
  function create({ getVideo, prepare, play, now, onArrive }) {
    let job = null;
    const missing = new Set();
    function cancel() {
      if (job && job.waiting) job.waiting.loop = true;
      job = null;
    }
    function advance() {
      const j = job;
      if (j.waiting) j.waiting.loop = true;
      j.waiting = null;
      j.clip = j.queue.shift();
      if (!j.clip) {
        job = null;
        onArrive(j.to, now() - j.start);
        play(j.to);
        return;
      }
      j.deadline = now() + 3500;
      play(j.clip);
    }
    function update(from, to, allowed) {
      if (job && (!allowed || to !== job.to || from !== (job.clip || job.from))) cancel();
      if (job) {
        const v = getVideo(from);
        if (job.waiting) {
          if (v.ended || now() >= job.deadline) advance();
        } else if (v.ended || v.error || missing.has(from)) {
          advance();
        } else if (!v.paused && v.currentTime > job.lastTime) {
          job.lastTime = v.currentTime;
          job.deadline = now() + 3500;
        } else if (now() >= job.deadline) {
          advance();
        }
        return;
      }
      if (from === to) return;
      const queue = allowed ? route(from, to).map(k => '@' + k).filter(k => !missing.has(k)) : [];
      if (!queue.length) return play(to);
      for (const id of queue) prepare(id);
      const prev = getVideo(from);
      const wait = poses.has(from) && prev && prev.loop && !prev.paused && Number.isFinite(prev.duration);
      const start = now();
      job = { from, to, start, queue, clip:null, waiting:null, lastTime:0 };
      if (wait) {
        // 退出片的首帧取自循环接缝，先让本轮视频自然收尾。
        job.waiting = prev;
        job.deadline = start + 1000 + (prev.duration - prev.currentTime) * 1000 / Math.max(.1, prev.playbackRate);
        prev.loop = false;
      } else advance();
    }
    return { update, cancel, busy: () => !!job, fail: id => missing.add(id) };
  }
  const api = { route, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CatwhaleIdleTransitions = api;
})(globalThis);
