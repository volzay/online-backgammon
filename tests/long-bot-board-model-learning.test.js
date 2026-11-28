'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {reviewTurn,replayFinishedHistory,liveOptions}=require('../scripts/long-bot-board-model-worker');
const {loadRuntime,canonicalMoveKey,applyLegalSequence}=require('../scripts/generate-long-bot-shadow-replay');
const fixture=require('./fixtures/long-bot-board-learning-rooms.json');
const {engine,game}=loadRuntime();
const source={archiveId:'00000000-0000-0000-0000-000000000001',fingerprint:'1'.repeat(64)};
// RPC-admission stub for this teacher/client integration test. Complete native
// outcome computation and server acceptance are exercised in separate suites.
const screenAdmission=async({id,source})=>({status:'complete',schema:'long-native-terminal-regression-screen-v1',complete:true,accepted:true,comparison:1,sampleCount:1,terminalOutcomeConfirmed:false,policyImplementationId:id.policyImplementationId,runtimeDigest:id.runtimeDigest,sourceFingerprint:source.fingerprint});
test('LEM5 history reproduces all 42 bot turns and rejects illegal, truncated and reordered records',()=>{
 assert.equal(replayFinishedHistory(fixture.lemFinal,'dark').length,42);
 const illegal=structuredClone(fixture.lemFinal);illegal.history.find(e=>e.from).from=24;
 assert.throws(()=>replayFinishedHistory(illegal,'dark'));
 const truncated=structuredClone(fixture.lemFinal);truncated.history.pop();
 assert.throws(()=>replayFinishedHistory(truncated,'dark'));
 const wrong=structuredClone(fixture.lemFinal);wrong.off.dark++;
 assert.throws(()=>replayFinishedHistory(wrong,'dark'),/mismatch/);
});
test('LEM5 teacher does not reissue obsolete advice without a fresh improvement',async()=>{
 const p=fixture.positions.find(p=>p.room==='LEM5-RES8');
 engine.beginExperienceSession('lem-native-route');engine.setExperience([],'server');
 const cold=engine.rank(p.state,liveOptions(p.state))[0];
 assert.equal(cold.features.headGain,1);
 assert.equal(cold.features.homeEntryMoves,0);
 assert.equal(cold.tactical.distributionComplete,true);
 const r=await reviewTurn({state:p.state,executedMoves:p.executedMoves},{...source,roomCode:p.room},p.turnIndex,undefined,{screenLesson:screenAdmission});
 assert.equal(r.status,'no-applicable-improvement');assert.equal(r.lesson,undefined);
 assert.equal(canonicalMoveKey(engine.rank(p.state,liveOptions(p.state))[0].sequence),canonicalMoveKey(cold.sequence));
});

test('CTNM teacher rejects its former short-horizon recommendation after the deep safety check',async()=>{
 const p=fixture.positions.find(p=>p.room==='CTNM-E43Z');
 const r=await reviewTurn({state:p.state,executedMoves:p.executedMoves},
  {...source,roomCode:p.room},p.turnIndex,undefined,{screenLesson:screenAdmission});
 assert.equal(r.status,'no-applicable-improvement');
 assert.equal(r.lesson,undefined);
});

test('8JPN teacher refuses the old advice that traded its bridge for an unsupported home entry',async()=>{
 const {contactDefenseProfile}=await import('../bot-engine/long/metrics.ts');
 const {preservesContactDefense}=await import('../bot-engine/long/engine.ts');
 const p=fixture.positions.find(p=>p.room==='8JPN-KUD8');
 engine.beginExperienceSession('8jpn-defensive-review');engine.setExperience([],'server');
 const cold=engine.rank(p.state,liveOptions(p.state))[0];
 const formerlyPreferred=[{from:12,to:9,die:3},{from:10,to:7,die:3},{from:9,to:6,die:3},{from:20,to:17,die:3}];
 const after=applyLegalSequence(game,p.state,formerlyPreferred);assert.ok(after);
 assert.ok(contactDefenseProfile(after,p.state.turn).unsupportedHomeDebt
  >contactDefenseProfile(cold.after,p.state.turn).unsupportedHomeDebt);
 assert.equal(preservesContactDefense(p.state,p.state.turn,{after},cold),false);
 const r=await reviewTurn({state:p.state,executedMoves:p.executedMoves},{...source,roomCode:p.room},p.turnIndex);
 assert.equal(r.status,'no-applicable-improvement');assert.equal(r.lesson,undefined);
});
