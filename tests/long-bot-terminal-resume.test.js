'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const H=require('../scripts/generate-long-bot-shadow-replay');
const S=require('../scripts/long-bot-model-terminal-screen');
const prior=require('../ops/timeweb/fence-attack-runtime-lock.json');
const queue=require('../ops/timeweb/training-queue-runtime-lock.json');
const sha=x=>require('node:crypto').createHash('sha256').update(H.stableStringify(x)).digest('hex');

// Recreate the previous fixture format without asking the current executable
// to run under a different playing-policy identity.
function writePrevious(opts,release=prior,imported=false){
 const {store}=opts;
 let saved;
 const result=S.runScreen({...opts,id:{...opts.id,policyImplementationId:H.loadRuntime().engine.policyImplementationId},
  store:{read:()=>null,write:(k,v)=>{saved=structuredClone(v);}}});
 const manifest={...saved.manifest,policyImplementationId:release.policy,runtimeDigest:release.libraryRuntime};
 const key=sha(manifest),first=sha({...manifest,runtimeDigest:prior.libraryRuntime});
 const {game}=H.loadRuntime();
 for(const [name,arm]of Object.entries(saved.arms)){
  const root=H.applyLegalSequence(game,manifest.state,name==='control'?manifest.baselineMoves:manifest.preferredMoves);
  const pos=H.afterPositionKey(root);
  arm.trace=sha([imported?first:key,name,pos]);
  if(imported)arm.trace=sha([key,first,name,arm.trace,1,pos]);
  if(arm.plies===2)arm.trace=sha([arm.trace,'dark',opts.tape[1].dice,H.afterPositionKey(arm.state)]);
 }
 if(saved.result)Object.assign(saved.result,{manifestHash:key,policyImplementationId:release.policy,runtimeDigest:release.libraryRuntime});
 store.write(key,{...saved,manifest,manifestHash:key,...(imported?{resumedFromManifest:first}:{})});
 return {...result,key};
}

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
 const current={...old,id:{policyImplementationId:H.loadRuntime().engine.policyImplementationId,runtimeDigest:'1'.repeat(64)},onResume:e=>events.push(e)};
 return {old,current,events,store,dir};
}

test('only an unfinished identical pair survives a library change with its earlier trace and progress',t=>{
 const {old,current,events,store}=fixture(t);
 const first=writePrevious({...old,maxWorkPlies:1});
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
 const oldDone=writePrevious(old);
 assert.equal(oldDone.complete,true);
 const fresh=S.runScreen({...current,maxWorkPlies:0});
 assert.equal(fresh.completedArms,0);
 assert.ok(!store.read(fresh.key).resumedFromManifest);
 const changed={...old,source:{...old.source,trainingGameId:'changed'}};
 writePrevious({...changed,maxWorkPlies:1});
 const tape=structuredClone(old.tape);
 tape[1].dice=[1,3];
 const different=S.runScreen({...current,source:changed.source,tape,maxWorkPlies:0});
 assert.equal(different.completedArms,0);
 const another={...old.source,trainingGameId:'unrelated'};
 writePrevious({...old,source:another,maxWorkPlies:1},{...prior,libraryRuntime:'5'.repeat(64)});
 assert.equal(S.runScreen({...current,source:another,maxWorkPlies:0}).completedArms,0);
 assert.equal(events.length,0);
});

test('invalid predecessor progress fails before any result is emitted',t=>{
 const {old,current,store}=fixture(t);
 const paused=writePrevious({...old,maxWorkPlies:1}),saved=store.read(paused.key);
 saved.arms.control.next++;
 store.write(paused.key,saved);
 assert.throws(()=>S.runScreen(current),/predecessor progress invalid/);
});

for(const imported of [false,true])test('queue release takes precedence with prior import '+imported,t=>{
 const {old,current,events,store}=fixture(t);
 writePrevious({...old,maxWorkPlies:0});
 const first=writePrevious({...old,maxWorkPlies:1},queue,imported);
 const r=S.runPanel({...current,maxWorkPlies:0});
 assert.equal(r.status,'capacity');
 assert.equal(r.completedArms,1);
 assert.equal(store.read(r.key).resumedFromManifest,first.key);
 assert.deepEqual(events,[{plies:3,imported:true,resumed:true}]);
});

test('a completed recent comparison prevents any stale older import',t=>{
 const {old,current,events}=fixture(t);
 writePrevious({...old,maxWorkPlies:1});
 writePrevious(old,queue);
 const r=S.runPanel({...current,maxWorkPlies:0});
 assert.equal(r.completedArms,0);
 assert.equal(events.length,0);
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
