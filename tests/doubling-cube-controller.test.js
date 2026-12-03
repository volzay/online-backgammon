'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Cube=require('../doubling-cube'),{rules}=require('../lib/fair-dice-rules');
const source=fs.readFileSync(require.resolve('../game-controller'),'utf8');
const actions=source.slice(source.indexOf('function cubeRollChoiceRequired()'),source.indexOf('function finishOpeningRollAnimation('));
const progress=source.slice(source.indexOf('function ensureAutoProgress('),source.indexOf('async function openingRoll('));
function rig(mode='remote',color='white') {
 const state=Cube.initialize(JSON.parse(JSON.stringify(rules.initialState('long')))),calls=[],timers=[],button={querySelector:()=>({})};
 Object.assign(state,{phase:'roll',turn:'white',diceRollMode:'auto'});
 const c=vm.createContext({state,mode,playerColor:color,window:{NarduCube:Cube},NarduGame:rules,cubeBusy:false,cubeBotResponseTimer:null,
  practiceMode:false,roomDiceRollMode:'auto',spectatorMode:false,roomSettingsPending:false,roomSettingsError:false,botAnalysisRestorePending:false,
  fairDiceError:'',remoteResignation:null,botPlannerError:'',isRolling:false,isAnimating:false,isChainingMove:false,botAnalysisStartupGeneration:1,
  autoRollTimer:null,undoStack:[],document:{getElementById:()=>button},tr:x=>x,
  waitingForLongBotExperience:()=>false,practiceGuidePaused:()=>false,isMyTurn:()=>c.state.turn===color,
  render(){},persistRoomSnapshot(){},clearSelection(){},clearTimeout(){},onGameOver:()=>calls.push('over'),
  publishRemoteState:async()=>calls.push('publish'),handleFairDiceFailure:e=>{throw e;},
  schedule:(fn,ms)=>{timers.push({fn,ms});return timers.length;},autoRoll:()=>calls.push('roll')});
 vm.runInContext(actions+'\n'+progress,c);return {c,calls,timers,button};
}
test('cube auto mode waits for a human click; a bot turn keeps its automatic roll',()=>{
 for(const color of ['white','dark']) {
  const r=rig('remote',color);r.c.state.turn=color;r.c.ensureAutoProgress();assert.equal(r.timers.length,0);
  r.c.renderRollButton();assert.equal(r.button.hidden,false);assert.equal(r.button.disabled,false);
  r.c.rollFromButton();assert.deepEqual(r.calls,['roll']);
 }
 const r=rig('bot','white');r.c.state.turn='dark';r.c.ensureAutoProgress();assert.equal(r.timers.length,1);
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
 const render=source.slice(source.indexOf('function renderTurn()'),source.indexOf('function paintPlayerSideLabels('));
 for(const cube of [false,true])for(const manual of [false,true]){
  const span={},banner={style:{},querySelector:()=>span},card={classList:{add(){},remove(){}},querySelector:()=>banner};
  const state={phase:'roll',turn:'white'};if(cube)Object.assign(state,{cubeMode:Cube.MODE});
  const context=vm.createContext({state,window:{NarduCube:Cube},playerColor:'white',isRolling:false,pending:null,
   document:{querySelectorAll:()=>[],querySelector:()=>card},paintPlayerSideLabels(){},paintTurnStatus(){},
   currentTurnStatus:()=>({tone:'active',text:'roll'}),tr:key=>key,manualRollMode:()=>manual});
  vm.runInContext(render,context);context.renderTurn();assert.equal(span.textContent,cube||manual?'turn_your':'turn_auto_roll');
 }
});
