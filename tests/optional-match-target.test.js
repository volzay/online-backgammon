'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const Cube=require('../doubling-cube'), Opening=require('../opening-turn');
const {rules,validateTransition,validateNewGame}=require('../lib/fair-dice-rules');
const copy=x=>JSON.parse(JSON.stringify(x));
function initial(variant,target,cube) {
  const state=Object.assign(Opening.initialize(copy(rules.initialState(variant))),{roomCode:'TEST-LIMT',mode:'remote',startedAt:1700000000000});
  state.matchScore.target=target;
  return cube?Cube.initialize(state):state;
}
for(const variant of ['long','short']) for(const cube of [false,true]) for(const target of [-1,1,7,100])
test(`${variant} cube=${cube}: protected initialization honors target ${target}`,()=>{
  const state=initial(variant,target,cube), options={actorColor:'white',allowInitial:true,doublingCube:cube,matchTarget:target===-1?null:target};
  assert.equal(validateTransition(null,state,options),true);
  const forged=copy(state);forged.matchScore.target=target===7?5:7;
  assert.throws(()=>validateTransition(null,forged,options),{code:'fair_match_score_invalid'});
  const points=copy(state);points.matchScore.white=1;
  assert.throws(()=>validateTransition(null,points,options),{code:'fair_initial_invalid'});
});
test('unlimited matches keep lawful cube offers beyond five points and have no Crawford game',()=>{
  const state=initial('short',-1,true);state.matchScore.white=48;state.matchScore.dark=32;
  Cube.initialize(state);state.phase='roll';state.turn='white';state.cube.value=8;state.cube.owner='white';
  assert.equal(state.cube.crawford,false);assert.equal(Cube.canOffer(state,'white'),true);
  const offered=copy(state);Cube.apply(offered,'offer','white');
  assert.equal(validateTransition(state,offered,{actorColor:'white',doublingCube:true,matchTarget:null}),true);
  const forged=copy(offered);forged.matchScore.target=5;
  assert.throws(()=>validateTransition(offered,forged,{actorColor:'white'}),{code:'fair_match_score_invalid'});
});
for(const target of [-1,7]) test(`rematch carries target ${target} and a legitimate winning score`,()=>{
  const before=initial('long',target,true);before.phase='roll';before.turn='white';
  before.matchScore.white=target===-1?12:5;Cube.apply(before,'offer','white');Cube.apply(before,'drop','dark');
  before.matchScore.white+=1;before.matchScore.recordedWinner='white';before.finishedAt=1700000000010;
  const next=initial('long',target,true);next.startedAt=before.startedAt+100;
  next.matchScore={...before.matchScore,recordedWinner:null};Cube.initialize(next,before);
  assert.equal(validateNewGame(before,next,{actorColor:'white'}),true);
  const reset=copy(next);reset.matchScore.white=0;Cube.initialize(reset,before);
  assert.throws(()=>validateNewGame(before,reset,{actorColor:'white',resetMatch:true}),{code:'fair_match_score_invalid'});
  // The actual checker engine must not silently restore the five-point default.
  rules.applyRoll(next,[1,2]);assert.equal(next.matchScore.target,target);
});
test('the score value, caption and target badge disappear only for unlimited games',()=>{
  const source=fs.readFileSync(require.resolve('../game-controller'),'utf8');
  const normalize=source.slice(source.indexOf('function normalizedMatchScore('),source.indexOf('function remainingPips('));
  const paint=source.slice(source.indexOf('function renderPlayerStats('),source.indexOf('function formatElapsed('));
  const parent={},value={parentElement:parent},label={},pill={};
  const card={querySelector:s=>s==='[data-stat="match"]'?value:s==='[data-i18n="stat_match"]'?label:null};
  const c=vm.createContext({state:initial('short',-1,true),practiceMode:false,playerColor:'white',window:{NarduCube:Cube,NarduApp:{formatMatchTarget:target=>'To '+target}},
    document:{querySelector:s=>s==='[data-match-target]'?pill:card},syncTurnClock(){},ensureBotTurnLiveness(){},
    formatElapsed:()=>'',turnClockMs:()=>0,onBoardCount:()=>15,remainingPips:()=>167,tr:(k,p)=>p?`To ${p.target}`:k});
  vm.runInContext(normalize+'\n'+paint,c);c.renderPlayerStats();
  assert.equal(parent.hidden,true);assert.equal(pill.hidden,true);assert.equal(value.textContent,'');
  c.state.matchScore.target=9;c.state.matchScore.white=3;c.renderPlayerStats();
  assert.equal(parent.hidden,false);assert.equal(pill.hidden,false);assert.equal(pill.textContent,'To 9');
  assert.equal(c.formatMatchScore('white'),'3/9');assert.equal(c.normalizedMatchScore({}).target,5);
});
