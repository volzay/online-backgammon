'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {loadRuntime}=require('../scripts/generate-long-bot-shadow-replay');
const modules=Promise.all(['metrics','engine','nardu-game-adapter'].map(n=>import(`../bot-engine/long/${n}.ts`)));
const plain=value=>JSON.parse(JSON.stringify(value));
const semantics=value=>JSON.parse(JSON.stringify(value,(key,v)=>
 key==='at'&&typeof v==='string'&&/^\d{4}-\d\d-\d\dT/.test(v)?'<wall-clock>':v));

function position(){
 const s=loadRuntime().game.initialState('long');
 Object.assign(s,{turn:'dark',phase:'move',dice:[2,1],rolled:[2,1],firstMoveDone:{white:true,dark:true},points:{}});
 for(const [color,points]of Object.entries({dark:{12:8,3:6,15:1},white:{24:9,13:1,6:1,7:1,8:1,9:1,10:1}}))
  for(const [p,count]of Object.entries(points))s.points[p]={color,count};
 return s;
}

test('metric reuse ends with the planning call and is restored after exceptions',async()=>{
 const [M]=await modules,s=position(),points=s.points;let reads=0;
 Object.defineProperty(s,'points',{get(){reads++;return points;}});
 const original=M.pipsFor(s,'dark');reads=0;
 M.withPlanningMetricCache(()=>{
  assert.equal(M.pipsFor(s,'dark'),original);
  assert.equal(M.pipsFor(s,'dark'),original);
  assert.equal(reads,1,'the immutable board is scanned once');
  M.withPlanningMetricCache(()=>assert.equal(M.pipsFor(s,'dark'),original));
  assert.equal(reads,2,'nested planning uses its own scope');
  assert.equal(M.pipsFor(s,'dark'),original);
  assert.equal(reads,2,'the outer scope is restored');
 });
 points[12].count--;points[3].count++;
 assert.equal(M.withPlanningMetricCache(()=>M.pipsFor(s,'dark')),original-9,
  'the same state object may have a different board on the next move');
 assert.throws(()=>M.withPlanningMetricCache(()=>{M.pipsFor(s,'dark');throw Error('planning stopped');}),/planning stopped/);
 reads=0;M.pipsFor(s,'dark');M.pipsFor(s,'dark');
 assert.equal(reads,2,'exceptional exits cannot leave a cache active');
});

test('scoped reuse preserves the complete native ranking and observes subsequent moves',async()=>{
 const [,{createLongBotEngine},{createNarduGameAdapter}]=await modules;
 const adapter=createNarduGameAdapter(loadRuntime().game,{generatedSequenceFastPath:true});
 const cached=createLongBotEngine(adapter,{cachePlanningMetrics:true});
 const reference=createLongBotEngine(adapter);
 const options={strategyProfile:'v26',maxCandidates:16,initialSequenceLimit:16,analysisNodeBudget:84};
 const s=position(),original=plain(s);
 assert.deepEqual(semantics(cached.rank(s,s.turn,options)),semantics(reference.rank(s,s.turn,options)));
 assert.deepEqual(plain(s),original,'planning leaves its input board unchanged');
 s.points[12].count--;s.points[3].count++;
 assert.deepEqual(semantics(cached.rank(s,s.turn,options)),semantics(reference.rank(s,s.turn,options)));
});
