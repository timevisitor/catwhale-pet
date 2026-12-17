const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path').win32;
const { UpdateEngine } = require('../app/update-engine');
const opts = {platform:'win32', isDev:false, installDir:'H:\\Apps\\Pet', env:{LOCALAPPDATA:'C:\\Users\\Test\\AppData\\Local'}};
test('跨盘便携安装的更新缓存不占系统盘、也不放在待替换目录里', () => {
  const engine = new UpdateEngine(opts);
  assert.equal(path.dirname(engine.root), 'H:\\Apps');
  assert.notEqual(engine.root, opts.installDir);
});
test('同盘安装、显式沙箱路径沿用原逻辑', () => {
  const engine = new UpdateEngine({...opts,installDir:'C:\\Apps\\Pet'});
  assert.equal(path.win32.normalize(engine.root),path.join(opts.env.LOCALAPPDATA,'catwhale-update'));
  assert.equal(new UpdateEngine({...opts,root:'D:\\sandbox'}).root,'D:\\sandbox');
});
