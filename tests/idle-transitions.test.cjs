const test = require('node:test');
const assert = require('node:assert/strict');
const { create, route } = require('../web/idle-transitions.js');

function scene(start='tail_open'){
  let cur = start, time = 0;
  const events = [];
  const videos = { [cur]: { loop:true, duration:4, currentTime:3.8, playbackRate:1 } };
  const ctrl = create({
    getVideo:id => videos[id],
    prepare:id => { videos[id] = {currentTime:0}; },
    play:id => { cur=id; events.push(id); },
    onArrive:()=>{}, now:()=>time
  });
  return {ctrl, videos, events, tick:(to='sit_chair', ambient=true, ms=100)=>{
    time+=ms; ctrl.update(cur,to,ambient);
  }, end:()=>{ videos[cur].ended=true; } };
}
test('两段过渡经站姿直接连接，重复 tick 不会重播',()=>{
  const s=scene();
  s.tick(); s.tick();
  assert.equal(s.videos.tail_open.loop,false);
  assert.deepEqual(s.events,[]);
  s.end(); s.tick(); s.tick();
  assert.equal(s.videos.tail_open.loop,true);
  s.end(); s.tick(); s.tick();
  s.end(); s.tick(); s.tick();
  assert.deepEqual(s.events,['@out_tail_open','@in_sit_chair','sit_chair']);
  assert.equal(s.ctrl.busy(),false);
});
test('拖动和固定片段打断，取消待播队列并还原 loop',()=>{
  for (const to of ['grabbed','stand_arms','tail_open']){
    const s=scene(); s.tick(); s.tick(to,false);
    assert.equal(s.videos.tail_open.loop,true);
    assert.equal(s.ctrl.busy(),false);
    assert.deepEqual(s.events,to==='tail_open'?[]:[to]);
  }
  const s=scene('idle'); s.tick(); s.tick('grabbed',false);
  assert.deepEqual(s.events,['@in_sit_chair','grabbed']);
  assert.equal(s.ctrl.busy(),false);
});
test('旧皮肤、初次加载、无素材动作和缺失文件可直达目标',()=>{
  assert.deepEqual(route(null,'doze'),[]);
  assert.deepEqual(route('idle','run'),[]);
  const a=scene(); a.tick('doze',false);
  assert.deepEqual(a.events,['doze']);
  const b=scene('idle'); b.tick(); b.ctrl.fail('@in_sit_chair'); b.tick();
  assert.deepEqual(b.events,['@in_sit_chair','sit_chair']);
});
test('解码卡住时超时退出，正常播放不会被时长截断',()=>{
  const s=scene('idle'); s.tick();
  for(let i=1;i<=5;i++){
    s.videos['@in_sit_chair'].currentTime=i*.2;
    s.tick('sit_chair',true,1000);
  }
  assert.equal(s.ctrl.busy(),true);
  s.tick('sit_chair',true,3600);
  assert.equal(s.events.at(-1),'sit_chair');
});
