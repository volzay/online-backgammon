'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Cube=require('../doubling-cube'),{rules}=require('../lib/fair-dice-rules');
const source=fs.readFileSync(require.resolve('../game-controller'),'utf8');
const actions=source.slice(source.indexOf('function cubeRollChoiceRequired()'),source.indexOf('function finishOpeningRollAnimation('));
const progress=source.slice(source.indexOf('function ensureAutoProgress('),source.indexOf('async function openingRoll('));
function rig(mode='remote',color='white',variant='long') {
 const state=Cube.initialize(JSON.parse(JSON.stringify(rules.initialState(variant)))),calls=[],timers=[],button={querySelector:()=>({})};
 Object.assign(state,{phase:'roll',turn:'white',diceRollMode:'auto'});
 const c=vm.createContext({state,mode,playerColor:color,window:{NarduCube:Cube},NarduGame:rules,cubeBusy:false,cubeBotResponseTimer:null,
  remoteCode:'TEST-CUBE',remoteVersion:0,practiceMode:false,roomDiceRollMode:'auto',spectatorMode:false,roomSettingsPending:false,roomSettingsError:false,botAnalysisRestorePending:false,
  fairDiceError:'',remoteResignation:null,botPlannerError:'',isRolling:false,isAnimating:false,isChainingMove:false,botAnalysisStartupGeneration:1,
  autoRollTimer:null,undoStack:[],document:{getElementById:()=>button},tr:x=>x,
  waitingForLongBotExperience:()=>false,practiceGuidePaused:()=>false,isMyTurn:()=>c.state.turn===color,
  render(){},persistRoomSnapshot(){},clearSelection(){},clearTimeout(){},onGameOver:()=>calls.push('over'),
  publishRemoteState:async()=>calls.push('publish'),handleFairDiceFailure:e=>{throw e;},
  schedule:(fn,ms)=>{timers.push({fn,ms});return timers.length;},autoRoll:()=>calls.push('roll')});
 vm.runInContext(actions+'\n'+progress,c);return {c,calls,timers,button};
}
test('automatic remote cube games roll normally; manual remote and bot turns retain their controls',()=>{
 for(const color of ['white','dark']) {
  const r=rig('remote',color);r.c.state.turn=color;r.c.ensureAutoProgress();assert.equal(r.timers.length,1);
  r.c.renderRollButton();assert.equal(r.button.hidden,true);
  r.c.state.diceRollMode='manual';r.c.roomDiceRollMode='manual';r.c.autoRollTimer=null;r.c.ensureAutoProgress();
  assert.equal(r.timers.length,1);r.c.renderRollButton();assert.equal(r.button.hidden,false);assert.equal(r.button.disabled,false);
  r.c.rollFromButton();assert.deepEqual(r.calls,['roll']);
 }
 const r=rig('bot','white');r.c.state.turn='dark';r.c.ensureAutoProgress();assert.equal(r.timers.length,1);
});

const messages=source.slice(source.indexOf('  const UI_TEXT = {'),source.indexOf('  const NAME_KEYS = {'));
function useMessages(c,language) {
 vm.runInContext(messages,c);
 c.tr=vm.runInContext(`(key, values = {}) => {
  let text=UI_TEXT.${language}[key] || key;
  for(const [name,value] of Object.entries(values))text=text.replaceAll('{'+name+'}',String(value));
  return text;
 }`,c);
}
for(const language of ['ru','en'])for(const variant of ['long','short'])for(const color of ['white','dark'])
test(`${language} ${variant} ${color}: an owned cube at 8 explains a match-to-5 limit while rolling stays available`,()=>{
 const r=rig('remote',color,variant),c=r.c;c.state.turn=color;c.state.diceRollMode='manual';c.roomDiceRollMode='manual';c.state.cube.value=8;c.state.cube.owner=color;
 useMessages(c,language);
 const reason=c.cubeDeadReason(color),prompt=c.cubeRollPrompt();
 assert.match(reason,/8/);assert.match(reason,/5/);
 assert.equal(Cube.canOffer(c.state,color),false);
 assert.equal(prompt,reason+' '+c.tr('dice_manual_roll'));
 c.renderRollButton();assert.equal(r.button.hidden,false);assert.equal(r.button.disabled,false);
 const cubeButton={style:{setProperty(){}},dataset:{},setAttribute(name,value){this[name]=value;}};
 const bar={querySelector:()=>cubeButton};const board={classList:{toggle(){}},querySelector:selector=>selector===':scope > .bar'?bar:null};
 c.document.getElementById=id=>id==='board'?board:null;c.sideName=value=>value;
 c.renderCube();assert.equal(cubeButton.disabled,true);assert.equal(cubeButton.title,reason);assert(cubeButton['aria-label'].includes(reason));
 c.rollFromButton();assert.deepEqual(r.calls,['roll']);
});

test('the explanation follows match score and target, and respects ownership and Crawford',()=>{
 const {c}=rig();useMessages(c,'en');c.state.cube.value=8;c.state.cube.owner='white';
 c.state.matchScore.target=15;assert.equal(c.cubeDeadReason('white'),'');assert.equal(c.cubeRollPrompt(),c.tr('cube_before_roll'));
 c.state.matchScore.white=9;assert.match(c.cubeDeadReason('white'),/15/);
 assert.equal(c.cubeDeadReason('dark'),'');assert.equal(c.cubeDeadReason(null),'');
 c.state.cube={value:1,owner:null,pending:null,crawford:true,crawfordUsed:true};
 assert.equal(c.cubeDeadReason('white'),'');assert.equal(c.cubeRollPrompt(),c.tr('cube_crawford')+' '+c.tr('dice_manual_roll'));
});
test('pending cube blocks manual dice and schedules exactly one bot answer',async()=>{
 const r=rig('bot');Cube.apply(r.c.state,'offer','white');
 r.c.renderRollButton();assert.equal(r.button.disabled,true);r.c.rollFromButton();assert.equal(r.calls.length,0);
 r.c.ensureAutoProgress();r.c.ensureAutoProgress();assert.equal(r.timers.length,1);
 await r.timers[0].fn();await new Promise(setImmediate);
 assert.equal(r.c.state.cube.owner,'dark');assert.equal(r.c.state.cube.value,2);assert.equal(r.c.state.cube.pending,null);
 assert.equal(r.calls.includes('publish'),true);
 r.c.ensureAutoProgress();assert.equal(r.c.canManualRoll(),true);
});
test('cube offers are persisted before the recipient bot is scheduled',async()=>{
 const r=rig('bot');let done;const waiting=new Promise(resolve=>done=resolve);r.c.publishRemoteState=()=>waiting;
 const action=r.c.actOnCube('offer');assert.equal(r.c.cubeBusy,true);assert.equal(r.timers.length,0);
 r.c.ensureAutoProgress();assert.equal(r.timers.length,0);done(true);await action;
 assert.equal(r.c.cubeBusy,false);assert.equal(r.timers.length,1);
});


test('the active player badge never promises an automatic roll when cube choice or manual rolling is required',()=>{
 const render=source.slice(source.indexOf('function renderTurnStatus()'),source.indexOf('function paintPlayerSideLabels('));
 for(const cube of [false,true])for(const manual of [false,true]){
  const span={},banner={style:{},querySelector:()=>span},card={classList:{add(){},remove(){}},querySelector:()=>banner};
  const state={phase:'roll',turn:'white'};if(cube)Object.assign(state,{cubeMode:Cube.MODE});
  const context=vm.createContext({state,window:{NarduCube:Cube},playerColor:'white',isRolling:false,pending:null,
   document:{querySelectorAll:()=>[],querySelector:()=>card},paintPlayerSideLabels(){},paintTurnStatus(){},
   currentTurnStatus:()=>({tone:'active',text:'roll'}),tr:key=>key,manualRollMode:()=>manual,cubeRollChoiceRequired:()=>cube&&manual});
  vm.runInContext(render,context);context.renderTurn();assert.equal(span.textContent,manual?'turn_your':'turn_auto_roll');
 }
});

test('an automatic human game can offer during incoming animation, waits for the server board and releases its busy gate',async()=>{
 const r=rig('remote','white'),c=r.c;c.state.mode='remote';c.state.diceRollMode='auto';c.state.turn='dark';c.state.phase='move';rules.applyRoll(c.state,[3,1]);c.isAnimating=true;
 let release,payload;const accepted=new Promise(resolve=>release=resolve),before=JSON.parse(JSON.stringify(c.state));
 c.window.NarduRooms={configured:()=>true,cubeAction:async(code,data)=>{assert.equal(code,'TEST-CUBE');payload=data;return accepted;}};
 c.applyRemoteState=(state,version)=>{c.state=state;c.remoteVersion=version;c.botAnalysisStartupGeneration++;};
 const action=c.actOnCube('offer');assert.equal(c.cubeBusy,true);assert.equal(c.state.cube.pending,null);
 const offered=JSON.parse(JSON.stringify(before));Cube.apply(offered,'offer','white');release({state:offered,version:2});await action;
 assert.equal(payload.action,'offer');assert.equal(payload.by,'white');assert.equal(c.cubeBusy,false);
 assert.equal(c.state.cube.pending.to,'dark');assert.deepEqual(c.state.dice,before.dice);assert.equal(c.remoteVersion,2);
});
test('a checker animation that was interrupted by a cube response cannot apply its delayed move',async()=>{
 const fn=source.slice(source.indexOf('  function animateMove('),source.indexOf('  function moveSoundKind('));
 let finish,moves=0;const state={turn:'white'},c=vm.createContext({state,botAnalysisStartupGeneration:1,isAnimating:false,
  visualAnimationWithDeadline:()=>new Promise(resolve=>finish=resolve),NarduBoardEngine:{},NarduGame:{},CHECKER_VISUAL_TIMEOUT_MS:1000,console});
 vm.runInContext(fn,c);c.animateMove(1,2,()=>moves++);c.botAnalysisStartupGeneration++;
 finish();await new Promise(setImmediate);assert.equal(moves,0);assert.equal(c.state,state);
});

test('a delayed roll acknowledgement cannot move the client version behind an already received cube offer',async()=>{
 const fn=source.slice(source.indexOf('  async function publishRemoteStateNow('),source.indexOf('  async function verifyRestoredFairDiceState('));
 let release;const result=new Promise(resolve=>release=resolve);
 const c=vm.createContext({mode:'remote',remoteCode:'TEST-CUBE',remoteVersion:1,isApplyingRemote:false,
  window:{NarduRooms:{configured:()=>true,putGameState:()=>result}}});
 vm.runInContext(fn,c);const sent=c.publishRemoteStateNow({phase:'move'});
 c.remoteVersion=3;release({version:2});await sent;assert.equal(c.remoteVersion,3);
});
