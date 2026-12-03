'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const Individual=require('../individual-opening'),{rules}=require('../lib/fair-dice-rules');
const source=fs.readFileSync(require.resolve('../game-controller'),'utf8'),clone=x=>JSON.parse(JSON.stringify(x));
const actions=source.slice(source.indexOf('function cubeRollChoiceRequired()'),source.indexOf('function finishOpeningRollAnimation('));
const progress=source.slice(source.indexOf('function ensureAutoProgress('),source.indexOf('async function openingRoll('));
function rig(mode,color){
 const state=Individual.initialize(clone(rules.initialState('long'))),calls=[],scheduled=[],label={},button={querySelector:()=>label};
 state.diceRollMode='manual';
 const c=vm.createContext({cubeBusy:false,state,mode,playerColor:color,window:{NarduIndividualOpening:Individual},practiceMode:false,
  roomDiceRollMode:'manual',roomSettingsPending:false,roomSettingsError:false,botAnalysisRestorePending:false,spectatorMode:false,
  fairDiceError:'',remoteResignation:null,botPlannerError:'',isRolling:false,isAnimating:false,isChainingMove:false,remoteVersion:1,
  individualRollIntent:null,autoRollTimer:null,NarduGame:{opponentOf:x=>x==='white'?'dark':'white'},
  document:{getElementById:()=>button},tr:x=>x,isMyTurn:()=>c.state.turn===color,isRemoteHost:()=>color==='white',
  waitingForLongBotExperience:()=>false,schedule:(fn,ms)=>{scheduled.push({fn,ms});return scheduled.length;},
  render:()=>{},ensureAutoProgressAfterExperience:()=>{},
 });
 vm.runInContext(actions+'\n'+progress,c);
 c.rollIndividualOpeningDie=async actual=>{c.isRolling=true;calls.push(actual);};
 return {c,calls,scheduled,label,button};
}
for(const mode of ['remote','bot'])for(const color of ['white','dark'])test(`${mode} ${color}: the opening button rolls only its owner, once`,()=>{
 const {c,calls,label,button}=rig(mode,color);c.renderRollButton();assert.equal(button.disabled,false);assert.equal(label.textContent,'roll_own_die');
 c.rollFromButton();c.rollFromButton();assert.deepEqual(calls,[color]);
 c.isRolling=false;c.state.individualDice=[{request:{color,id:'own'}}];c.renderRollButton();assert.equal(button.disabled,true);
 c.rollFromButton();assert.deepEqual(calls,[color]);
 c.state.individualDice=[{request:{color:color==='white'?'dark':'white',id:'other'}}];c.renderRollButton();assert.equal(button.disabled,false);
 c.spectatorMode=true;c.renderRollButton();assert.equal(button.hidden,true);c.rollFromButton();assert.deepEqual(calls,[color]);
});
for(const color of ['white','dark'])test(`bot ${color}: automatic progress rolls the bot's die and waits for the human`,async()=>{
 const {c,calls,scheduled}=rig('bot',color),bot=color==='white'?'dark':'white';c.ensureAutoProgress();c.ensureAutoProgress();assert.equal(scheduled.length,1);
 await scheduled[0].fn();assert.deepEqual(calls,[bot]);c.isRolling=false;
 c.state.individualDice=[{request:{color:bot,id:'bot'}}];c.ensureAutoProgress();assert.equal(scheduled.length,1);
 c.rollFromButton();assert.deepEqual(calls,[bot,color]);
});
test('both remote players wait for the shared initial board and neither rolls automatically',()=>{
 for(const color of ['white','dark']){const {c,calls,scheduled,button}=rig('remote',color);c.ensureAutoProgress();assert.equal(scheduled.length,0);
  c.remoteVersion=0;c.renderRollButton();assert.equal(button.disabled,true);c.rollFromButton();assert.equal(calls.length,0);}
});
test('a single opening animation shows one face on its owner side; duplicate server updates do not replay it',async()=>{
 const state=Individual.initialize(clone(rules.initialState('long'))),proof={request:{id:'own',color:'dark'},dice:[5,2]},animations=[],verified=[];
 state.individualDice=[proof];
 const c=vm.createContext({state,window:{NarduIndividualOpening:Individual,NARDU_ENV:{fairDicePublicKey:'pinned'},
  NarduRooms:{fairDicePolicy:async(code,options)=>({gameId:options?.refresh?'epoch':'previous-round'})},NarduFairDice:{verifyProof:async(p,o)=>{assert.equal(o.context.gameId,'epoch','a new-round die cannot use the cached previous epoch');verified.push(o);}}},
  individualAnimatedIds:new Set(),individualAnimationSerial:0,individualAnimationPending:false,individualAnimationPromise:Promise.resolve(),
  botAnalysisStartupGeneration:1,isRolling:false,remoteCode:'TEST-DACE',variant:'long',mode:'remote',
  NarduSound:{dice(){}},NarduBoardEngine:{animateDiceRoll:async o=>animations.push(o)},document:{getElementById:()=>({})},
  render(){},ensureAutoProgress(){},handleFairDiceFailure:e=>{throw e;}});
 vm.runInContext(actions,c);await c.animateIndividualOpeningDie(proof);await c.animateIndividualOpeningDie(proof);
 assert.equal(animations.length,1);assert.deepEqual(clone(animations[0].faces),[5]);assert.equal(animations[0].color,'dark');
 assert.equal(verified[0].publicKey,'pinned');assert.equal(verified[0].context.color,'dark');assert.equal(c.isRolling,false);
 assert.equal(c.newIndividualOpeningDie(state),null);
 const next=clone(state);next.individualDice.push({request:{id:'second',color:'white'},dice:[3,6]});
 assert.equal(c.newIndividualOpeningDie(next).request.id,'second');await c.animateIndividualOpeningDie(next.individualDice[1]);
 assert.equal(c.newIndividualOpeningDie(next),null);assert.equal(animations.length,2);
});
for(const legacy of [false,true])test(`experience readiness re-enables a waiting human opening button (${legacy?'legacy room':'bot die already saved'})`,async()=>{
 const {c,button}=rig('bot','white');
 if(legacy){delete c.state.individualOpening;delete c.state.individualDice;}
 else c.state.individualDice=[{request:{id:'saved-bot-die',color:'dark'},dice:[3,2]}];
 let ready;const loading=new Promise(resolve=>ready=resolve);
 Object.assign(c,{botDifficulty:'hard',variant:'long',botAnalysisStartupGeneration:1,longBotExperienceStartupPending:true,
  LONG_BOT_EXPERIENCE_STARTUP_WAIT_MS:15000,longBotExperienceSessionKey:()=> 'fixed-room',
  recordLongBotExperienceLoad:()=>{},loadLongBotExperienceBeforeStart:()=>loading,setTimeout:()=>0,
  scheduleOpeningRoll:()=>{},render:()=>c.renderRollButton()});
 c.waitingForLongBotExperience=()=>c.longBotExperienceStartupPending;
 c.window.NarduLongBotEngine={experienceSnapshot:()=>({frozen:false}),freezeExperience:()=>({fingerprint:'fixed',size:10})};
 const fn=source.slice(source.indexOf('function ensureAutoProgressAfterExperience('),source.indexOf('async function loadLongBotExperienceBeforeStart('));
 vm.runInContext(fn,c);c.renderRollButton();assert.equal(button.disabled,true);
 c.ensureAutoProgressAfterExperience(0);ready();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(c.longBotExperienceStartupPending,false);
 assert.equal(button.disabled,false,'the DOM control must unlock even when there is no automatic bot roll left to trigger a render');
});
