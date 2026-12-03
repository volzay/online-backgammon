'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Opening=require('../opening-turn'),{rules,validateTransition}=require('../lib/fair-dice-rules');
const source=fs.readFileSync(require.resolve('../game-controller'),'utf8'),clone=x=>JSON.parse(JSON.stringify(x));
const actions=source.slice(source.indexOf('function cubeRollChoiceRequired()'),source.indexOf('function finishOpeningRollAnimation('));
const progress=source.slice(source.indexOf('function ensureAutoProgress('),source.indexOf('async function openingRoll('));
function rig({mode='bot',variant='long',rollMode='manual',turn='white'}={}){
 const calls=[],scheduled=[],label={},button={querySelector:()=>label};
 const state=clone(rules.initialState(variant));state.diceRollMode=rollMode;state.phase='roll';state.turn=turn;
 const c=vm.createContext({cubeBusy:false,state,mode,window:{},practiceMode:false,roomDiceRollMode:rollMode,playerColor:'white',
  roomSettingsPending:false,roomSettingsError:false,botAnalysisRestorePending:false,spectatorMode:false,
  fairDiceError:'',remoteResignation:null,botPlannerError:'',isRolling:false,isAnimating:false,isChainingMove:false,
  autoRollTimer:null,OPENING_RESULT_PAUSE_MS:200,document:{getElementById:()=>button},tr:x=>x,
  isMyTurn:()=>c.state.turn==='white'||c.mode==='hotseat',isRemoteHost:()=>true,waitingForLongBotExperience:()=>false,
  practiceGuidePaused:()=>false,schedule:(fn,ms)=>{scheduled.push({fn,ms});return scheduled.length;},
  openingRoll:()=>{c.isRolling=true;calls.push('opening');},autoRoll:()=>{c.isRolling=true;calls.push('roll');},
  startOpeningTurnRoll:()=>calls.push('transfer'),scheduleBotTurn:()=>calls.push('bot-move'),maybeScheduleAutoEndTurn:()=>{},
  loadRoomRollMode:()=>calls.push('retry'),
 });vm.runInContext(actions+'\n'+progress,c);return {c,calls,scheduled,button,label};
}
for(const variant of ['long','short'])for(const mode of ['bot','remote','hotseat']){
 test(`${variant} ${mode}: manual human roll waits for one click while auto retains scheduling`,()=>{
  const r=rig({variant,mode}),{c,scheduled,calls,button}=r;
  c.ensureAutoProgress();assert.equal(scheduled.length,0);c.renderRollButton();assert.equal(button.hidden,false);assert.equal(button.disabled,false);
  c.rollFromButton();c.rollFromButton();assert.deepEqual(calls,['roll'],'rapid repeated clicks cannot issue another intent');
  c.isRolling=false;c.state.phase='move';c.state.dice=[3,2];c.rollFromButton();assert.equal(calls.length,1,'known dice cannot be rerolled');
  c.state.phase='roll';c.state.diceRollMode='auto';c.roomDiceRollMode='auto';c.ensureAutoProgress();assert.equal(scheduled.length,1);
  c.renderRollButton();assert.equal(button.hidden,true);
 });
 test(`${variant} ${mode}: opening is manually initiated once, original pair transfers automatically`,()=>{
  const r=rig({variant,mode}),{c,scheduled,calls}=r;c.state.phase='opening';c.state.turn=null;
  c.ensureAutoProgress();assert.equal(scheduled.length,0);c.rollFromButton();c.rollFromButton();assert.deepEqual(calls,['opening']);
  c.isRolling=false;c.state.phase='opening-result';c.ensureAutoProgress();assert.equal(scheduled.length,1);
  scheduled[0].fn();assert.deepEqual(calls,['opening','transfer']);
 });
}
test('manual mode still rolls for a bot and prevents opponent and spectator clicks',()=>{
 const r=rig({turn:'dark'});r.c.ensureAutoProgress();assert.equal(r.scheduled.length,1);r.c.rollFromButton();assert.equal(r.calls.length,0);
 r.c.mode='remote';r.c.autoRollTimer=null;r.c.ensureAutoProgress();assert.equal(r.scheduled.length,1);
 r.c.state.turn='white';r.c.spectatorMode=true;r.c.renderRollButton();assert.equal(r.button.hidden,true);r.c.rollFromButton();assert.equal(r.calls.length,0);
});
test('animation, restore, proof, settings and experience gates prevent manual dice requests',()=>{
 for(const flag of ['isRolling','isAnimating','isChainingMove','botAnalysisRestorePending','roomSettingsPending','remoteResignation','fairDiceError','botPlannerError']){
  const r=rig();r.c[flag]=true;r.c.rollFromButton();r.c.ensureAutoProgress();assert.equal(r.calls.length,0,flag);assert.equal(r.scheduled.length,0,flag);
 }
 const r=rig();r.c.waitingForLongBotExperience=()=>true;r.c.rollFromButton();assert.equal(r.calls.length,0);
 r.c.roomSettingsPending=r.c.roomSettingsError=true;r.c.renderRollButton();assert.equal(r.button.disabled,false);r.c.rollFromButton();assert.deepEqual(r.calls,['retry']);
});
test('a remote guest cannot initiate the shared opening roll',()=>{
 const r=rig({mode:'remote'});r.c.state.phase='opening';r.c.isRemoteHost=()=>false;r.c.rollFromButton();assert.equal(r.calls.length,0);
});
test('authoritative room settings arrive before progress and a stale room response cannot change a new room',async()=>{
 const fn=source.slice(source.indexOf('async function loadRoomRollMode('),source.indexOf('function retryBotAnalysisStartup('));
 let resolve;const waiting=new Promise(r=>resolve=r),calls=[];
 const c=vm.createContext({remoteCode:'TEST-MODE',botAnalysisStartupGeneration:1,state:{diceRollMode:'auto'},roomSettingsPending:true,roomSettingsError:false,roomDiceRollMode:'auto',
  window:{NarduRooms:{getRoom:()=>waiting}},render:()=>{},ensureAutoProgressAfterExperience:()=>calls.push('progress')});
 vm.runInContext(fn,c);const done=c.loadRoomRollMode();assert.equal(c.roomSettingsPending,true);assert.equal(calls.length,0);
 resolve({room:{rollMode:'manual'}});await done;assert.equal(c.state.diceRollMode,'manual');assert.equal(c.roomSettingsPending,false);assert.deepEqual(calls,['progress']);
 c.window.NarduRooms.getRoom=()=>Promise.reject(Error('offline'));await c.loadRoomRollMode();assert.equal(c.roomSettingsPending,true);assert.equal(c.roomSettingsError,true);
 c.window.NarduRooms.getRoom=()=>Promise.resolve({room:{rollMode:'auto'}});c.remoteCode='OTHER';await c.loadRoomRollMode(0);assert.equal(c.state.diceRollMode,'manual');
});
for(const variant of ['long','short'])test(`${variant}: selected timing preserves the canonical opening proof and undo`,()=>{
 const initial=Opening.initialize(Object.assign(clone(rules.initialState(variant)),{mode:'bot',roomCode:'TEST-MODE',analysis:{playerColor:'white'},diceRollMode:'manual'}));
 const opening=clone(initial);rules.decideOpeningRoll(opening,{color:'white',die:5},{color:'dark',die:2});opening.history[0].openingMove=true;
 const proof={protocol:'system-csprng-v1',dice:[5,2],rerolls:0,sha256:'a'.repeat(64),sha256Input:'fixed-opening-proof',
  request:{id:'opening-proof-1',nonce:1,label:'opening',color:'none',variant,roomCode:initial.roomCode,gameId:'fixed-game',positionHash:'b'.repeat(64)}};
 Object.assign(opening.openingRoll,{fairDiceProof:clone(proof),sha256:proof.sha256,sha256Input:proof.sha256Input,rerolls:0});
 Object.assign(opening.history[0],{fairDiceProof:clone(proof),sha256:proof.sha256,sha256Input:proof.sha256Input,rerolls:0});
 const ready=clone(opening);Opening.start(ready,rules);assert.equal(validateTransition(opening,ready,{actorColor:'white',botOwner:true}),true);
 assert.deepEqual(ready.dice,[5,2]);const moved=clone(ready),move=rules.bestMoveSequences(moved,'white')[0][0];rules.applyMove(moved,move.from,move.die,{autoEnd:false});
 assert.equal(validateTransition(moved,ready,{actorColor:'white',botOwner:true}),true);assert.deepEqual(clone(ready.history),clone(opening.history));
});
