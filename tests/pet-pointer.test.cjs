'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { videoPoint, createStroke } = require('../web/pet-pointer');

test('以变换后画面为准，镜像只反转横向采样', ()=>{
  const rect = { left:-40, top:110, width:400, height:300 };
  assert.deepEqual(videoPoint(60,260,rect,false), { x:.25, y:.5 });
  assert.deepEqual(videoPoint(60,260,rect,true), { x:.75, y:.5 });
  for (const p of [[-41,120],[360,120],[0,109],[0,410],[NaN,0]])
    assert.equal(videoPoint(...p,rect,true),null);
  assert.equal(videoPoint(0,0,{left:0,top:0,width:0,height:20}),null);
});

function sweep(detector, xs, start=0, step=80, width=200, pose='idle'){
  return xs.map((x,i)=>detector.move(x*width,width,start+i*step,pose));
}
const rub = [.39,.53,.39,.53];
test('小、中、大尺寸均需两次折返，且冷却跨 reset 保留', ()=>{
  for (const w of [72,204,372]){
    const detector = createStroke();
    const input = t=>sweep(detector,rub,t,80,w);
    assert.deepEqual(input(0),[false,false,false,true]);
    detector.reset();
    assert.ok(!input(5000).some(Boolean));
    assert.ok(input(6240).at(-1));
  }
});
test('路过、抖动、过快和过慢的扫动不算摸头', ()=>{
  for (const [xs,step] of [[[.2,.35,.45,.55,.72],80],[[.4,.42,.4,.42,.4],80],[rub,20],[rub,360]]){
    assert.ok(!sweep(createStroke(),xs,0,step).some(Boolean));
  }
});
test('透明区、换姿势、停顿都中断手势', ()=>{
  for (const cause of ['leave','pose','pause']){
    const detector = createStroke();
    sweep(detector,rub.slice(0,3));
    if(cause==='leave') detector.reset();
    assert.equal(detector.move(106,200,cause==='pause'?510:240,cause==='pose'?'tail_open':'idle'),false);
  }
});
