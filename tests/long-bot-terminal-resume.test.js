'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const H=require('../scripts/generate-long-bot-shadow-replay');
const S=require('../scripts/long-bot-model-terminal-screen');
const prior=require('../ops/timeweb/fence-attack-runtime-lock.json');

function fixture(t){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'long-pair-resume-')));
 fs.chmodSync(dir,0o700);
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const state=H.loadRuntime().game.initialState('long');
 Object.assign(state,{turn:'white',phase:'move',dice:[3,1],rolled:[3,1],off:{white:12,dark:14},
  points:{1:{color:'white',count:1},2:{color:'white',count:1},3:{color:'white',count:1},13:{color:'dark',count:1}},
  firstMoveDone:{white:true,dark:true}});
 const baselineMoves=[{from:3,to:0,die:3},{from:2,to:1,die:1}];
 const preferredMoves=[{from:3,to:0,die:3},{from:1,to:0,die:1}];
 const tape=[{color:'white',dice:[3,1],moves:baselineMoves},{color:'dark',dice:[1,2],moves:[{from:13,to:0,die:1}]}];
 const store=S.privateStore(dir),source={trainingGameId:'test-game',fingerprint:'d'.repeat(64)};
 const old={state,baselineMoves,preferredMoves,sourceTurnIndex:0,tape,source,store,
  id:{policyImplementationId:prior.policy,runtimeDigest:prior.libraryRuntime}};
 const events=[];
 const current={...old,id:{...old.id,runtimeDigest:'1'.repeat(64)},onResume:e=>events.push(e)};
 return {old,current,events,store,dir};
}

test('only an unfinished identical pair survives a library change with its earlier trace and progress',t=>{
 const {old,current,events,store}=fixture(t);
 const first=S.runScreen({...old,maxWorkPlies:1});
 assert.equal(first.status,'capacity');
 assert.equal(first.completedArms,1);
 const before=store.read(first.key);
 const paused=S.runScreen({...current,maxWorkPlies:0});
 assert.notEqual(paused.key,first.key);
 assert.equal(paused.completedArms,1);
 assert.equal(store.read(paused.key).resumedFromManifest,first.key);
 assert.notEqual(store.read(paused.key).arms.control.trace,before.arms.control.trace);
 assert.deepEqual(events,[{plies:3,imported:true,resumed:true}]);
 const finished=S.runScreen({...current,maxWorkPlies:1});
 assert.equal(finished.complete,true);
 assert.equal(finished.manifestHash,paused.key);
 assert.equal(finished.runtimeDigest,current.id.runtimeDigest);
 assert.equal(finished.comparison,1);
 assert.deepEqual(events.map(x=>x.plies),[3,3,4]);
 assert.equal('resumed' in finished,false);
 assert.deepEqual(store.read(first.key),before);
});

test('finished comparisons, different tapes and unrelated releases start fresh',t=>{
 const {old,current,store,events}=fixture(t);
 const oldDone=S.runScreen(old);
 assert.equal(oldDone.complete,true);
 const fresh=S.runScreen({...current,maxWorkPlies:0});
 assert.equal(fresh.completedArms,0);
 assert.ok(!store.read(fresh.key).resumedFromManifest);
 const changed={...old,source:{...old.source,trainingGameId:'changed'}};
 S.runScreen({...changed,maxWorkPlies:1});
 const tape=structuredClone(old.tape);
 tape[1].dice=[1,3];
 const different=S.runScreen({...current,source:changed.source,tape,maxWorkPlies:0});
 assert.equal(different.completedArms,0);
 const another={...old.source,trainingGameId:'unrelated'};
 S.runScreen({...old,source:another,id:{...old.id,runtimeDigest:'5'.repeat(64)},maxWorkPlies:1});
 assert.equal(S.runScreen({...current,source:another,maxWorkPlies:0}).completedArms,0);
 assert.equal(events.length,0);
});

test('invalid predecessor progress fails before any result is emitted',t=>{
 const {old,current,store}=fixture(t);
 const paused=S.runScreen({...old,maxWorkPlies:1}),saved=store.read(paused.key);
 saved.arms.control.next++;
 store.write(paused.key,saved);
 assert.throws(()=>S.runScreen(current),/predecessor progress invalid/);
});

test('cleanup is idempotent and restricted to private hash-named checkpoints',t=>{
 const {dir,store}=fixture(t);
 const key='e'.repeat(64),link='a'.repeat(64);
 store.write(key,{n:1});
 for(const bad of ['../'+key,'',key.toUpperCase(),key+'.json',null])assert.throws(()=>store.remove(bad),/key invalid/);
 fs.symlinkSync(key+'.json',path.join(dir,link+'.json'));
 assert.throws(()=>store.remove(link),/checkpoint invalid/);
 assert.deepEqual(store.read(key),{n:1});
 assert.equal(store.remove(key),true);
 assert.equal(store.remove(key),false);
 assert.equal(store.read(key),null);
});
