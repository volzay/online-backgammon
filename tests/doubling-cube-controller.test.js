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
 const r=rig('remote',color,variant),c=r.c;c.state.turn=color;c.state.cube.value=8;c.state.cube.owner=color;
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
