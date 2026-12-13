/* 角色交互几何与手势。坐标使用 CSS 像素，和视频的实际显示矩形一致。 */
(function (root) {
  'use strict';

  function videoPoint(x, y, rect, flip) {
    if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
    const u = (x - rect.left) / rect.width, v = (y - rect.top) / rect.height;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    return { x: flip ? 1 - u : u, y: v };
  }

  // 必须走出三段足够长的水平行程（至少两次折返）。只看极值，过滤触控板抖动。
  function createStroke() {
    let start = null, last, edge, direction, segments, pose, readyAt = 0;
    function reset() { start = null; }
    function move(x, width, time, state) {
      if (time < readyAt) return false;
      if (start === null || state !== pose || time - last > 300 || time - start > 1600) {
        start = last = time;
        edge = x;
        direction = segments = 0;
        pose = state;
        return false;
      }
      last = time;
      const dx = x - edge;
      if (dx * direction > 0) edge = x;
      else if (Math.abs(dx) >= Math.max(6, width * 0.09)) {
        direction = Math.sign(dx);
        edge = x;
        segments++;
      }
      if (segments < 3 || time - start < 180) return false;
      readyAt = time + 6000;
      reset();
      return true;
    }
    return { move, reset };
  }

  const api = { videoPoint, createStroke };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CatwhalePointer = api;
})(typeof window === 'object' ? window : globalThis);
