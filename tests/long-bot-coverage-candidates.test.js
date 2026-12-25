'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const H=require('../scripts/generate-long-bot-shadow-replay');
const {reviewTurn}=require('../scripts/long-bot-board-model-worker');
const {game,engine}=H.loadRuntime();

// Use native legal moves, deduplication, safety filtering and lesson validation.
// Stub ordered reply scores and engine selection to isolate candidate scheduling.
function fixture(t,{veto={},tail=[],weak=[],unsafe=[],finalVeto=[]}={}){
 const state=game.initialState('long');
 state.points={12:{color:'dark',count:15}};
 for(const p of [7,8,9,10,11])state.points[p]={color:'white',count:3};
 Object.assign(state,{turn:'white',phase:'move',dice:[2,1],rolled:[2,1],firstMoveDone:{white:true,dark:true}});
 const roots=[];
 for(const sequence of game.bestMoveSequences(state,state.turn)){
  const after=H.applyLegalSequence(game,state,sequence);
  if(roots.some(r=>H.afterPositionKey(r.after)===H.afterPositionKey(after)))continue;
  const features={resultSafetyAfter:unsafe.includes(roots.length)?0:1};
  const experience={contextKey:'test',actionKey:H.canonicalMoveKey(sequence)};
  roots.push({sequence,after,features,experience});
 }
 assert.equal(roots.length,15);
 const index=moves=>roots.findIndex(r=>r.experience.actionKey===H.canonicalMoveKey(moves));
 const scores=roots.map((r,i)=>{
  const value=i===0||weak.includes(i)?0:0.8-0.03*i;
  return {distributionComplete:true,rolls:21,distributionWeight:36,expectedEquity:value,
   lowerTailEquity:tail.includes(i)?-0.2:0,upperTailEquity:1,
   expectedSelfEvaluation:value,expectedOpponentEvaluation:-value};
 });
 let saved,lesson;
 const calls=[],checks=[];
 const analysisStore={
  read:key=>structuredClone(saved||{key,scores,applicable:{}}),
  write:(key,v)=>{assert.equal(key,v.key);saved=structuredClone(v);},
 };
 t.mock.method(engine,'describeSequence',(_,moves)=>roots[index(moves)]);
 t.mock.method(engine,'setExperience',items=>{lesson=items[0];});
 t.mock.method(engine,'rank',()=>{
  if(!lesson)return [roots[0]];
  const i=index(lesson.preferredMoves);
  checks.push([i,Boolean(lesson.screening)]);
  const rejection=veto[i]||(lesson.screening&&finalVeto.includes(i)&&'deep-safety');
  if(rejection)return [{...roots[0],features:{boardModelLessonRejection:rejection}}];
  return [{...roots[i],features:{boardModelLessonApplied:1}}];
 });
 const turn={sourceTurnIndex:7,state,executedMoves:roots[0].sequence};
 const source={trainingGameId:'generated',fingerprint:'a'.repeat(64),roomCode:'TEST-ROOM'};
 const id={runtimeDigest:'b'.repeat(64),policyImplementationId:engine.policyImplementationId};
 const run=async screen=>{
  const result=await reviewTurn(turn,source,0,id,{analysisStore,multiPair:true,maxWorkBatches:0,
   screenLesson:({preferredMoves})=>{
    const i=index(preferredMoves);calls.push(i);return screen(i);
   }});
  assert.equal(lesson,undefined);
  return result;
 };
 return {run,calls,checks,checkpoint:()=>saved,move:i=>roots[i].experience.actionKey};
}

function outcome(comparison){
 const accepted=comparison===1;
 return {status:'complete',complete:true,accepted,comparison,
  panel:{schema:'paired-3-v1',comparisons:accepted?[1,0,1]:[comparison],
   trials:accepted?[{comparison:0},{comparison:1}]:[]}};
}

test('diagnostics distinguish weak and unsafe moves from engine vetoes before screening',async t=>{
 const f=fixture(t,{veto:{1:'deep-safety',2:'head-escape'},tail:[3],weak:[4],unsafe:[5]});
 const result=await f.run(()=>outcome(1));
 assert.deepEqual(f.calls,[6]);
 assert.deepEqual(f.checks,[[1,false],[2,false],[6,false],[6,true]]);
 assert.equal(result.status,'model-reviewed');
 const d=result.diagnostics;
 assert.deepEqual([d.total,d.promising,d.eligible,d.screened,d.limited],[15,13,11,1,false]);
 const reason=i=>d.candidates.find(c=>c.move===f.move(i)).reason;
 assert.deepEqual([1,2,3,4,5,6,7].map(reason),['deep-safety','head-escape','tail','score-threshold','safety','accepted','skipped']);
});

test('a third alternative can be admitted after a tie and a loss',async t=>{
 const f=fixture(t);
 const result=await f.run(i=>outcome([null,0,-1,1][i]));
 assert.deepEqual(f.calls,[1,2,3]);
 assert.equal(result.learnedAction,f.move(3));
 assert.deepEqual(result.rejectedScreens.map(x=>x.reason),['screen-tie','screen-loss']);
 assert.deepEqual(result.diagnostics.candidates.slice(0,3).map(x=>x.comparisons),[[0],[-1],[1,0,1]]);
});

test('the six-comparison cap counts screens, excludes vetoes and survives retry',async t=>{
 const f=fixture(t,{veto:{2:'deep-safety'}});
 const first=await f.run(i=>i===7?{status:'capacity',key:'in-progress'}:outcome(0));
 assert.equal(first.status,'capacity');
 assert.equal(first.phase,'terminal-screen');
 assert.deepEqual(f.calls,[1,3,4,5,6,7]);
 const result=await f.run(()=>outcome(-1));
 assert.deepEqual(f.calls,[1,3,4,5,6,7,7]);
 assert.equal(result.status,'no-applicable-improvement');
 assert.equal(result.diagnostics.screened,6);
 assert.equal(result.diagnostics.limited,true);
 assert.equal(result.diagnostics.candidates.filter(x=>x.reason==='limit').length,7);
 assert.equal(result.diagnostics.candidates[1].reason,'deep-safety');
 assert.equal(f.checks.length,7);
});

test('a saved negative panel is not replayed and the unfinished alternative may win',async t=>{
 const f=fixture(t);
 const first=await f.run(i=>i===1?{...outcome(1),accepted:false,reason:'panel-rejected',
  panel:{schema:'paired-3-v1',comparisons:[1,0,0],trials:[{comparison:0},{comparison:0}]}}
  :{status:'capacity',key:'unfinished'});
 assert.equal(first.diagnostics.candidates[1].reason,'screen-pending');
 const result=await f.run(()=>outcome(1));
 assert.deepEqual(f.calls,[1,2,2]);
 assert.equal(result.status,'model-reviewed');
 assert.equal(result.diagnostics.screened,2);
 assert.equal(result.diagnostics.candidates[0].reason,'panel-rejected');
 assert.deepEqual(result.diagnostics.candidates[0].comparisons,[1,0,0]);
 assert.equal(result.learnedAction,f.move(2));
});

test('a cached rejection for another move cannot suppress a comparison',async t=>{
 const f=fixture(t);
 await f.run(i=>i===1?outcome(0):{status:'capacity',key:'unfinished'});
 f.checkpoint().rejected[1].move=f.move(2);
 await assert.rejects(f.run(()=>outcome(1)),/Invalid candidate checkpoint/);
});

test('a primary win cannot be accepted with missing comparisons or missing trials',async t=>{
 const f=fixture(t);
 for(const panel of [undefined,{comparisons:[1,1],trials:[{},{}]},{comparisons:[1,1,1],trials:[{}]}]){
  await assert.rejects(f.run(()=>({...outcome(1),panel})),/Incomplete paired evidence/);
 }
 assert.equal(f.checks.some(([,final])=>final),false);
});

test('a winning screen does not override the live engine final veto',async t=>{
 const f=fixture(t,{finalVeto:[1]});
 const result=await f.run(()=>outcome(1));
 assert.deepEqual(f.calls,[1,2]);
 assert.equal(result.learnedAction,f.move(2));
 assert.equal(result.diagnostics.candidates[0].reason,'deep-safety');
});
