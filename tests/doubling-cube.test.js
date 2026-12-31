'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../doubling-cube');
const O = require('../opening-turn');
const { rules, validateTransition, validateNewGame, positionHash } = require('../lib/fair-dice-rules');
const copy = s => JSON.parse(JSON.stringify(s));
function initial(variant='long') { return C.initialize(Object.assign(O.initialize(copy(rules.initialState(variant))), {roomCode:'TEST-CUBE',mode:'remote',startedAt:1700000000000})); }
function ready(variant='long') { const s=initial(variant);s.phase='roll';s.turn='white';return s; }
const options={actorColor:'white',doublingCube:true};
test('cube setting is opt-in and requires a centered unit cube at initialization',()=>{
 for(const variant of ['long','short']) {
  const s=initial(variant);assert.equal(validateTransition(null,s,{...options,allowInitial:true}),true);
  assert.throws(()=>validateTransition(null,s,{...options,doublingCube:false,allowInitial:true}),{code:'fair_cube_invalid'});
  s.cube.value=2;s.cube.owner='dark';
  assert.throws(()=>validateTransition(null,s,{...options,allowInitial:true}),{code:'fair_initial_invalid'});
 }
 assert.equal(C.points({...rules.initialState('long'),winner:'white'}),1);
});
test('take transfers sole ownership, preserves the board and resumes the offering player',()=>{
 for(const variant of ['long','short']) {
  const before=ready(variant), offered=copy(before);C.apply(offered,'offer','white');
  assert.equal(validateTransition(before,offered,options),true);
  assert.deepEqual(offered.points,before.points);assert.equal(offered.cube.value,1);
  assert.throws(()=>C.apply(copy(offered),'take','white'));
  const taken=copy(offered);C.apply(taken,'take','dark');
  assert.equal(validateTransition(offered,taken,{...options,actorColor:'dark'}),true);
  assert.equal(taken.cube.value,2);assert.equal(taken.cube.owner,'dark');assert.equal(taken.turn,'white');
  assert.equal(C.canOffer(taken,'white'),false);taken.turn='dark';assert.equal(C.canOffer(taken,'dark'),true);
  C.apply(taken,'offer','dark');C.apply(taken,'take','white');assert.equal(taken.cube.value,4);assert.equal(taken.cube.owner,'white');
 }
});
test('offer is before roll only; pending offers block dice, moves, self-acceptance and forged ownership',()=>{
 const s=ready();s.phase='move';s.dice=[6,1];assert.equal(C.canOffer(s,'white'),false);
 const before=ready(),next=copy(before);C.apply(next,'offer','white');
 assert.throws(()=>validateTransition(before,next,{...options,actorColor:'dark'}),{code:'fair_actor_forbidden'});
 assert.throws(()=>validateTransition(before,next,{...options,pending:true}),{code:'fair_request_pending'});
 const forged=copy(next);forged.cube.owner='white';forged.cube.value=2;
 assert.throws(()=>validateTransition(before,forged,options));
 const dice=copy(next);dice.phase='move';dice.rolled=[2,3];dice.dice=[2,3];
 assert.throws(()=>validateTransition(next,dice,options));
 const self=copy(next);self.cube.pending.to='white';assert.throws(()=>validateTransition(next,self,options));
 const proof=copy(next);proof.history[0].fairDiceProof={};assert.throws(()=>validateTransition(before,proof,options));
 assert.notEqual(positionHash(before),positionHash(next));
});
test('drop awards the old stake once, without fabricating borne-off checkers',()=>{
 const before=ready();before.cube.value=2;before.cube.owner='white';C.apply(before,'offer','white');
 const next=copy(before);C.apply(next,'drop','dark');next.matchScore.white=2;next.matchScore.recordedWinner='white';next.finishedAt=1700000000100;
 assert.equal(validateTransition(before,next,{...options,actorColor:'dark'}),true);
 assert.equal(C.points(next),2);assert.equal(next.winner,'white');assert.equal(next.cube.value,2);assert.equal(next.off.white,0);
 const twice=copy(next);twice.matchScore.white=4;assert.throws(()=>validateTransition(next,twice,options),{code:'fair_match_score_invalid'});
});
test('cube scoring applies normal, mars and koks multipliers, with concessions at current stake',()=>{
 const s=ready('short');s.cube.value=4;s.cube.owner='white';s.winner='white';
 for(const [resultType,expected] of [[null,4],['mars',8],['koks',12]]) {s.resultType=resultType;assert.equal(C.points(s),expected);}
 s.history=[{resign:true}];assert.equal(C.points(s),4);
});
test('Crawford lasts one game and is carried into a legal rematch; dead cubes cannot double',()=>{
 const before=ready();C.apply(before,'offer','white');C.apply(before,'drop','dark');before.phase='over';
 before.matchScore={white:4,dark:0,target:5,recordedWinner:'white'};before.finishedAt=1700000000010;
 const next=initial();next.startedAt=before.startedAt+100;next.matchScore={...before.matchScore,recordedWinner:null};C.initialize(next,before);
 assert.equal(next.cube.crawford,true);assert.equal(validateNewGame(before,next,options),true);
 const forged=copy(next);forged.cube.crawford=false;assert.throws(()=>validateNewGame(before,forged,options));
 next.phase='roll';next.turn='dark';assert.equal(C.canOffer(next,'dark'),false);
 next.phase='over';next.winner='dark';next.finishedAt=next.startedAt+10;next.matchScore.dark=1;next.matchScore.recordedWinner='dark';
 const after=initial();after.startedAt=next.startedAt+100;after.matchScore={...next.matchScore,recordedWinner:null};C.initialize(after,next);
 assert.equal(after.cube.crawford,false);assert.equal(after.cube.crawfordUsed,true);assert.equal(validateNewGame(next,after,options),true);
 after.phase='roll';after.turn='white';assert.equal(C.canOffer(after,'white'),false);after.turn='dark';assert.equal(C.canOffer(after,'dark'),true);
});
test('bot answers the recipient offer without changing its checker policy',()=>{
 const s=ready();C.apply(s,'offer','white');assert.equal(C.botAction(s,'dark',rules),'take');
 s.points={1:{color:'white',count:15},12:{color:'dark',count:15}};
 assert.equal(C.botAction(s,'dark',rules),'drop');
});


test('a bot owner cannot force its opponent to drop a playable cube or forge its automatic offer',()=>{
 const botOptions={...options,botOwner:true};
 const before=ready();before.mode='bot';
 const offered=copy(before);C.apply(offered,'offer','white');
 const dropped=copy(offered);C.apply(dropped,'drop','dark');
 assert.throws(()=>validateTransition(offered,dropped,botOptions),{code:'fair_actor_forbidden'});
 const taken=copy(offered);C.apply(taken,'take','dark');
 assert.equal(validateTransition(offered,taken,botOptions),true);
 const botTurn=copy(before);botTurn.turn='dark';const fakeOffer=copy(botTurn);C.apply(fakeOffer,'offer','dark');
 assert.throws(()=>validateTransition(botTurn,fakeOffer,botOptions),{code:'fair_actor_forbidden'});
 const lost=copy(before);lost.points={1:{color:'white',count:15},12:{color:'dark',count:15}};
 C.apply(lost,'offer','white');assert.equal(C.botAction(lost,'dark',rules),'drop');
 const legalDrop=copy(lost);C.apply(legalDrop,'drop','dark');assert.equal(validateTransition(lost,legalDrop,botOptions),true);
});


test('a human cube offer may follow the bot final moves in the same live checkpoint, without discarding playable dice',()=>{
 for(const variant of ['long','short']) {
  const previous=ready(variant);previous.mode='bot';previous.turn='dark';rules.applyRoll(previous,[3,4]);
  const next=copy(previous),moves=rules.bestMoveSequences(next,'dark')[0];assert(moves.length>=2);
  for(const move of moves)assert(rules.applyMove(next,move.from,move.die,{autoEnd:false}));
  rules.endTurn(next);C.apply(next,'offer','white');
  assert.equal(validateTransition(previous,next,{...options,botOwner:true}),true);
  const illegal=copy(previous);assert(rules.applyMove(illegal,moves[0].from,moves[0].die,{autoEnd:false}));
  assert(rules.hasAnyMoves(illegal));illegal.dice=[];illegal.rolled=[];illegal.turn='white';illegal.phase='roll';C.apply(illegal,'offer','white');
  assert.throws(()=>validateTransition(previous,illegal,{...options,botOwner:true}),{code:'fair_cube_invalid'});
 }
});


test('a cube game records resignation with batched final bot moves, before or after their lawful turn end',()=>{
 for(const ended of [false,true])for(const variant of ['long','short']){
  const previous=ready(variant);previous.mode='bot';previous.turn='dark';previous.cube={...previous.cube,value:2,owner:'dark'};rules.applyRoll(previous,[1,4]);
  const next=copy(previous),moves=rules.bestMoveSequences(next,'dark')[0];for(const m of moves)assert(rules.applyMove(next,m.from,m.die,{autoEnd:false}));
  if(ended)rules.endTurn(next);
  next.history.unshift({resign:true,color:'white',winnerColor:'dark',at:'2026-12-03T07:00:00.000Z'});
  Object.assign(next,{dice:[],rolled:[],phase:'over',winner:'dark',resultType:null,finishedAt:1700000000100});
  next.matchScore.dark=2;next.matchScore.recordedWinner='dark';
  assert.equal(validateTransition(previous,next,{...options,botOwner:true}),true);
  const forged=copy(next);forged.history[0].color='dark';forged.history[0].winnerColor='white';forged.winner='white';forged.matchScore={white:2,dark:0,target:5,recordedWinner:'white'};
  assert.throws(()=>validateTransition(previous,forged,{...options,botOwner:true}));
 }
});

for(const variant of ['long','short']) for(const turn of ['white','dark'])
test(`${variant} ${turn}: an automatic human game can pause a partly played opponent turn for the cube`,()=>{
 const before=ready(variant);before.turn=turn;before.diceRollMode='auto';rules.applyRoll(before,[3,1]);
 const move=rules.bestMoveSequences(before,turn)[0][0];assert(rules.applyMove(before,move.from,move.die,{autoEnd:false}));
 const by=turn==='white'?'dark':'white',offered=copy(before);assert(C.canOffer(offered,by));C.apply(offered,'offer',by);
 assert(validateTransition(before,offered,{actorColor:by,doublingCube:true,diceRollMode:'auto'}));
 const invalid=copy(offered);rules.endTurn(invalid);
 assert.throws(()=>validateTransition(offered,invalid,{actorColor:turn}),{code:'fair_position_mismatch'});
 const taken=copy(offered);C.apply(taken,'take',turn);
 assert(validateTransition(offered,taken,{actorColor:turn,doublingCube:true,diceRollMode:'auto'}));
 for(const field of ['points','bar','off','dice','rolled','turnMoves','turn','phase'])assert.deepEqual(copy(taken[field]),copy(before[field]),field);
 assert.equal(taken.cube.value,2);assert.equal(taken.cube.owner,turn);
 const bot=copy(before);bot.mode='bot';assert.equal(C.canOffer(bot,by),false);
 const manual=copy(before);manual.diceRollMode='manual';assert.equal(C.canOffer(manual,by),false);
});
