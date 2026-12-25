'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../scripts/long-bot-model-terminal-screen');
const {game,engine}=require('../scripts/generate-long-bot-shadow-replay').loadRuntime();

function fixture(trainingGameId='probe',darkPoint=13){
 const snapshots=new Map();
 const store={read:k=>structuredClone(snapshots.get(k)),write:(k,v)=>snapshots.set(k,structuredClone(v))};
 const state=game.initialState('long');
 Object.assign(state,{turn:'white',phase:'move',dice:[3,1],rolled:[3,1],off:{white:12,dark:14},
  points:{1:{color:'white',count:1},2:{color:'white',count:1},3:{color:'white',count:1},
   [darkPoint]:{color:'dark',count:1}}, firstMoveDone:{white:true,dark:true}});
 const baselineMoves=[{from:3,to:0,die:3},{from:2,to:1,die:1}];
 const preferredMoves=[{from:3,to:0,die:3},{from:1,to:0,die:1}];
 const tape=[{color:'white',dice:[3,1],moves:baselineMoves},
  {color:'dark',dice:[6,1],moves:[{from:darkPoint,to:0,die:6}]}];
 return {snapshots,state,baselineMoves,preferredMoves,sourceTurnIndex:0,tape,
  source:{trainingGameId,fingerprint:'d'.repeat(64)},store,
  id:{policyImplementationId:engine.policyImplementationId,runtimeDigest:'1'.repeat(64)}};
}

test('one paired archive and two isolated generated continuations keep the archive schema',()=>{
 const f=fixture(),archived=S.runScreen(f);
 const {panel,...result}=S.runPanel(f);
 assert.deepEqual(result,archived);
 assert.equal(panel.schema,'paired-3-v1');
 assert.deepEqual(panel.comparisons,[1,1,1]);
 assert.equal(new Set([result,...panel.trials].map(x=>x.manifestHash)).size,3);
 assert.equal(f.snapshots.size,3);
 for(const trial of panel.trials){
  assert.equal(trial.sameFutureDice,true);
  assert.equal(S.compareValues(trial.recommended.value,trial.control.value),trial.comparison);
  assert.equal(f.snapshots.get(trial.manifestHash).result.pairing,'generated-pair-v1');
 }
});

test('no extra trial follows an archive loss or tie',()=>{
 for(const tie of [true,false]){
  const f=fixture();
  const preferredMoves=tie?[{from:3,to:2,die:1},{from:2,to:0,die:3}]:f.baselineMoves;
  const result=S.runPanel({...f,baselineMoves:tie?f.baselineMoves:f.preferredMoves,preferredMoves});
  assert.equal(result.accepted,false);
  assert.deepEqual(result.panel,{schema:'paired-3-v1',comparisons:[tie?0:-1],trials:[]});
  assert.equal(f.snapshots.size,1);
 }
});

test('the trial seed is independent of candidate moves and archived responses',()=>{
 const f=fixture(),a=S.runPanel(f);
 const different=[{from:3,to:2,die:1},{from:2,to:0,die:3}];
 const tape=[f.tape[0],{...f.tape[1],dice:[1,6]}];
 const b=S.runPanel({...f,baselineMoves:different,tape});
 const seeds=x=>x.panel.trials.map(t=>f.snapshots.get(t.manifestHash).manifest.scenario.seed);
 assert.equal(new Set(seeds(a)).size,2);
 assert.deepEqual(seeds(a),seeds(b));
 assert.equal(f.snapshots.size,6);
});

test('aggregate deadline and ply limit resume shared work with identical final comparisons',t=>{
 const expected=S.runPanel(fixture());
 const f=fixture(),events=[];
 let now=0;
 t.mock.method(Date,'now',()=>now);
 const timed=S.runPanel({...f,maxElapsedMs:10,onResume:e=>{if(e.plies===4)now=11;}});
 assert.equal(timed.status,'capacity');
 assert.deepEqual(timed.panel.comparisons,[1]);
 const next=S.runPanel({...f,maxWorkPlies:3,onResume:e=>events.push(e)});
 assert.equal(next.status,'capacity');
 assert.deepEqual(next.panel.comparisons,[1,1]);
 assert.equal(next.completedArms,1);
 assert.equal(events.at(-1).plies,11);
 assert.ok(events.every(e=>e.resumed));
 assert.deepEqual(S.runPanel({...f,maxWorkPlies:1}),expected);
});

test('strict archive gain still requires an additional gain',()=>{
 const rejected=S.runPanel(fixture('t37',18));
 assert.deepEqual(rejected.panel.comparisons,[1,0,0]);
 assert.equal(rejected.reason,'panel-rejected');
 assert.equal(rejected.accepted,false);
 const accepted=S.runPanel(fixture('t3',18));
 assert.deepEqual(accepted.panel.comparisons,[1,0,1]);
 assert.equal(accepted.accepted,true);
});

test('one victory turned into a loss vetoes two improvements',()=>{
 const f=fixture('flip21');
 Object.assign(f.state,{dice:[2,1],rolled:[2,1],off:{white:13,dark:12},
  points:{5:{color:'white',count:1},6:{color:'white',count:1},13:{color:'dark',count:3}}});
 f.baselineMoves=[{from:5,to:3,die:2},{from:3,to:2,die:1}];
 f.preferredMoves=[{from:6,to:5,die:1},{from:5,to:3,die:2}];
 f.tape=[{color:'white',dice:[2,1],moves:f.baselineMoves},
  {color:'dark',dice:[1,2],moves:[{from:13,to:0,die:1},{from:13,to:0,die:2}]},
  {color:'white',dice:[3,5],moves:[{from:6,to:3,die:3},{from:3,to:0,die:5}]},
  {color:'dark',dice:[1,2],moves:[{from:13,to:0,die:1}]}];
 const result=S.runPanel(f);
 assert.deepEqual(result.panel.comparisons,[1,-1,1]);
 assert.equal(result.panel.trials[0].control.winner,'white');
 assert.equal(result.panel.trials[0].recommended.winner,'dark');
 assert.equal(result.accepted,false);
 assert.equal(result.reason,'panel-rejected');
});
