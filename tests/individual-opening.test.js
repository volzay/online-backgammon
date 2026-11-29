'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Readable}=require('node:stream'),{createHash,webcrypto}=require('node:crypto'),fs=require('node:fs'),vm=require('node:vm');
const Fair=require('../fair-dice'),I=require('../individual-opening'),Opening=require('../opening-turn');
const {rules,validateTransition}=require('../lib/fair-dice-rules'),{createFairDiceService}=require('../lib/fair-dice-service');
const clone=x=>JSON.parse(JSON.stringify(x)),KEY='01'.repeat(32),PUB=Fair.receiptPublicKey(KEY),CODE='TEST-DACE',GAME='00000000-0000-4000-8000-000000000001';
const sha=x=>createHash('sha256').update(x).digest('hex'),fault=(code,status=409)=>Object.assign(Error(code),{code,status});
class Store{
 constructor(variant,bot=false,owner='white'){
  this.state=I.initialize(Opening.initialize(Object.assign(clone(rules.initialState(variant)),{mode:bot?'bot':'remote',roomCode:CODE,diceRollMode:'manual',...(bot?{analysis:{playerColor:owner}}:{})})));
  this.bot=bot;this.owner=owner;this.version=1;this.records=new Map();this.validated=new WeakSet();this.pending=null;this.loseAck=false;
 }
 async getRoom(code,h){
  const color=h.authorization==='Bearer white.test'?'white':h.authorization==='Bearer dark.test'?'dark':null;
  if(code!==CODE||!color||(this.bot&&color!==this.owner))throw fault('42501',403);this.validated.add(h);
  return {roomCode:CODE,gameId:GAME,variant:this.state.variant,version:this.version,state:clone(this.state),status:'joined',fairDiceRequired:true,
   fairDiceProtocol:Fair.SYSTEM_PROTOCOL,diceRollMode:'manual',serverPositionHash:sha(JSON.stringify(this.state)),serverNowMs:Date.now(),
   actor:{actorColor:color,ownsHost:this.bot?color===this.owner:color==='white',bot:this.bot},pending:this.pending&&!this.pending.consumed?clone(this.pending):null};
 }
 async reserve(code,intent,h){
  assert(this.validated.has(h));const color=h.authorization.includes('white')?'white':'dark';if(!this.bot&&intent.color!==color)throw fault('42501',403);
  if(this.state.phase==='opening'&&!I.canRoll(this.state,intent.color))throw fault('22023');
  if(this.pending&&!this.pending.consumed){if(this.pending.request.color!==intent.color)throw fault('40001');return clone(this.pending.request);}
  const nonce=this.records.size+1,seed=sha('fixture-server-'+nonce),request={id:'00000000-0000-4000-8001-'+String(nonce).padStart(12,'0'),roomCode:CODE,gameId:GAME,nonce,label:intent.label,color:intent.color,variant:this.state.variant,
   createdAt:'2026-11-29T00:00:00.000Z',positionHash:intent.positionHash,commitment:'0'.repeat(64)};request.commitment=Fair.systemCommitment(request,seed);
  this.pending={request,protocol:Fair.SYSTEM_PROTOCOL,privateSeed:seed,proof:null,clientSeed:null,consumed:false,cancelled:false};this.records.set(request.id,this.pending);return clone(request);
 }
 async getRequest(id){return clone(this.records.get(id));}
 async acceptClientSeed(id,seed,h){assert(this.validated.has(h));const r=this.records.get(id);if(r.clientSeed&&r.clientSeed!==seed)throw fault('23505');r.clientSeed=seed;return clone(r);}
 async commitProof(id,p){const r=this.records.get(id);if(r.proof)assert.deepEqual(r.proof,p);else r.proof=clone(p);}
 async commitIndividualOpeningDie(code,next,version,id,h){
  assert(this.validated.has(h));if(version!==this.version)throw fault('40001');const raw=this.records.get(id);
  validateTransition(this.state,next,{actorColor:h.authorization.includes('white')?'white':'dark',botOwner:this.bot,diceRollMode:'manual',individualDie:true,issuedProof:raw.proof,fairDiceProtocol:Fair.SYSTEM_PROTOCOL});
  this.state=clone(next);this.version++;raw.consumed=true;this.pending=null;
  if(this.loseAck){this.loseAck=false;throw fault('ACK_LOST',503);}return {ok:true,version:this.version,state:clone(next)};
 }
 async commitState(code,next,version,h){assert(this.validated.has(h));assert.equal(version,this.version);this.state=clone(next);this.version++;
  if(this.pending){this.pending.consumed=true;this.pending=null;}return {ok:true,version:this.version};}
 async resetFairGame(){throw Error('unused');}async listPending(){return [];}
 async resumeManualOpening(code,version,h){
  assert(this.validated.has(h));assert.equal(version,this.version);
  if(this.records.size)return {ok:true,upgraded:false,state:clone(this.state),version:this.version};
  I.initialize(this.state);this.version++;
  return {ok:true,upgraded:true,state:clone(this.state),version:this.version};
 }
}
function setup(t,variant='long',bot=false,owner='white'){
 const store=new Store(variant,bot,owner),service=createFairDiceService({store,signingKey:KEY,fetchImpl:()=>{throw Error('Beacon not permitted');}});
 t.after(()=>service.close());
 async function call(route,body,actor='white'){
  const req=Readable.from([Buffer.from(JSON.stringify(body))]);Object.assign(req,{url:'/fair-dice/v1/'+route,method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+actor+'.test'},socket:{remoteAddress:'127.0.0.1'}});
  const res={setHeader(){},end(value){this.data=JSON.parse(value);this.writableEnded=true;}};await service.handler(req,res);return {status:res.statusCode,data:res.data};
 }
 async function reserve(color,actor=color){const r=await call('reserve',{code:CODE,label:'roll',color},actor);assert.equal(r.status,202,JSON.stringify(r.data));return r.data.receipt;}
 function body(receipt,wanted){let seed;for(let n=0;n<1000;n++){seed=sha('client-fixture-'+n);const raw=store.records.get(receipt.request.id);if(wanted===undefined||Fair.deriveSystemDice(receipt.request,raw.privateSeed,seed).dice[0]===wanted)break;}
  return {code:CODE,requestId:receipt.request.id,requestHash:receipt.requestHash,clientSeed:seed};}
 async function roll(color,wanted,actor=color){const receipt=await reserve(color,actor),input=body(receipt,wanted),r=await call('challenge',input,actor);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.proof.dice[0],wanted);return {proof:r.data.proof,input};}
 return {store,call,reserve,body,roll};
}
for(const variant of ['long','short'])for(const first of ['white','dark'])test(`${variant}: ${first} may roll first; each click changes only that player's die`,async t=>{
 const h=setup(t,variant),other=first==='white'?'dark':'white',a=await h.roll(first,6);
 assert.equal(h.store.state.phase,'opening');assert.equal(h.store.state.turn,null);assert.equal(h.store.state.history.length,0);assert.equal(h.store.state.individualDice.length,1);
 assert.equal(I.canRoll(h.store.state,first),false);assert.equal(I.canRoll(h.store.state,other),true);
 assert.equal((await h.call('reserve',{code:CODE,label:'roll',color:first},first)).status,409);assert.equal(h.store.records.size,1);
 assert.equal((await h.call('challenge',a.input,first)).status,200,'lost replies return the same consumed die');
 const b=await h.roll(other,2),state=h.store.state;assert.equal(state.phase,'opening-result');assert.equal(state.turn,first);
 assert.deepEqual(state.rolled,first==='white'?[6,2]:[2,6]);assert.equal(state.history.length,1);assert.equal(state.history[0].fairDiceProof.kind,I.KIND);
 const proof=state.openingRoll.fairDiceProof;assert.equal(proof.request.nonce,2);assert.equal(proof.sourceRolls.length,2);
 const verified=await Fair.verifyProof(proof,{publicKey:PUB,context:{roomCode:CODE,gameId:GAME,variant,label:'opening',color:'none'}});assert(verified.commitmentVerified&&verified.reservationVerified);
 assert.equal((await Fair.verifyProof(proof)).reservationVerified,false,'an aggregate cannot invent receipt trust without a pinned key');
 const ready=clone(state);Opening.start(ready,rules);assert.deepEqual(ready.dice,state.rolled);
 assert(validateTransition(state,ready,{actorColor:'white'}));const moved=clone(ready),moves=rules.bestMoveSequences(moved,moved.turn)[0];
 rules.applyMove(moved,moves[0].from,moves[0].die,{autoEnd:false});assert(validateTransition(moved,ready,{actorColor:first}),'undo recognizes the aggregate opening proof');
 const wrong=clone(proof);wrong.dice[0]=(wrong.dice[0]%6)+1;await assert.rejects(Fair.verifyProof(wrong,{publicKey:PUB}));
 assert.equal(b.proof.request.nonce,2);
});
test('a tie preserves both signed dice and requires both players to roll again',async t=>{
 const h=setup(t);await h.roll('white',4);await h.roll('dark',4);
 assert.equal(h.store.state.phase,'opening');assert.equal(h.store.state.history.length,0);assert(I.canRoll(h.store.state,'white')&&I.canRoll(h.store.state,'dark'));
 await h.roll('dark',1);assert(!I.canRoll(h.store.state,'dark'));await h.roll('white',5);
 const p=h.store.state.openingRoll.fairDiceProof;assert.equal(p.rerolls,1);assert.equal(p.request.nonce,4);assert.deepEqual(p.dice,[5,1]);assert.equal(p.sourceRolls.length,4);
 assert((await Fair.verifyProof(p,{publicKey:PUB})).commitmentVerified);
 const v=vm.createContext({window:{NarduFairDice:Fair,NARDU_ENV:{fairDicePublicKey:PUB}},crypto:webcrypto,TextEncoder});vm.runInContext(fs.readFileSync(require.resolve('../game-verifier'),'utf8'),v);
 const result=await v.window.NarduVerify.verifyGameRolls(h.store.state);assert.equal(result.status,'verified','whole-game nonce checks include all opening attempts');
});
for(const owner of ['white','dark'])test(`bot owner ${owner} can request the bot's automatic die without rolling the human's die`,async t=>{
 const h=setup(t,'long',true,owner),bot=owner==='white'?'dark':'white';await h.roll(bot,3,owner);
 assert.equal(h.store.state.individualDice.length,1);assert(I.canRoll(h.store.state,owner));await h.roll(owner,5,owner);assert.equal(h.store.state.turn,owner);
});
test('another player cannot challenge the reserved die or overwrite a committed die through metadata',async t=>{
 const h=setup(t),receipt=await h.reserve('dark'),input=h.body(receipt,2);
 assert.equal((await h.call('challenge',input,'white')).status,403);assert.equal(h.store.records.get(receipt.request.id).clientSeed,null);
 assert.equal((await h.call('challenge',input,'dark')).status,200);
 const forged=clone(h.store.state);forged.individualDice=[];
 assert.equal((await h.call('state',{code:CODE,state:forged,version:h.store.version},'dark')).status,422);
 const changed={...input,clientSeed:'ff'.repeat(32)};assert.equal((await h.call('challenge',changed,'dark')).status,409);
 assert.equal(h.store.records.size,1);
});
test('simultaneous clicks serialize without allocating replacement entropy',async t=>{
 const h=setup(t),first=await h.reserve('white');assert.equal((await h.call('reserve',{code:CODE,label:'roll',color:'dark'},'dark')).status,409);
 assert.equal(h.store.records.size,1);const a=h.body(first,6);assert.equal((await h.call('challenge',a,'white')).status,200);
 await h.roll('dark',2);assert.equal(h.store.records.size,2);
});
test('a lost individual state ACK recovers the already committed face without a second reservation',async t=>{
 const h=setup(t),receipt=await h.reserve('white'),input=h.body(receipt,3);h.store.loseAck=true;
 assert.equal((await h.call('challenge',input,'white')).status,503);assert.equal(h.store.state.individualDice.length,1);
 const recovered=await h.call('challenge',input,'white');assert.equal(recovered.status,200);assert.equal(recovered.data.proof.dice[0],3);assert.equal(h.store.records.size,1);
});

test('normal turn rolls after the opening retain their normal commit flow and consecutive nonces',async t=>{
 const h=setup(t);await h.roll('white',6);await h.roll('dark',2);const s=clone(h.store.state);Opening.start(s,rules);
 for(const m of rules.bestMoveSequences(s,s.turn)[0])assert(rules.applyMove(s,m.from,m.die,{autoEnd:false}));rules.endTurn(s);
 h.store.state=s;h.store.version++;const receipt=await h.reserve(s.turn),answer=await h.call('challenge',h.body(receipt,4),s.turn);
 assert.equal(answer.status,200);assert.equal(h.store.state.phase,'roll');assert.equal(answer.data.proof.request.nonce,3);
 const raw=answer.data.proof,next=clone(h.store.state),[a,b]=raw.dice;rules.applyRoll(next,a===b?[a,a,a,a]:[a,b]);
 next.history.unshift({color:next.turn,roll:raw.dice.join(':'),sha256:raw.sha256,sha256Input:raw.sha256Input,fairDiceProof:raw});
 assert.equal((await h.call('state',{code:CODE,state:next,version:h.store.version},next.turn)).status,200);
 assert.equal(h.store.state.individualDice.length,2);
 const v=vm.createContext({window:{NarduFairDice:Fair,NARDU_ENV:{fairDicePublicKey:PUB}},crypto:webcrypto,TextEncoder});vm.runInContext(fs.readFileSync(require.resolve('../game-verifier'),'utf8'),v);
 assert.equal((await v.window.NarduVerify.verifyGameRolls(h.store.state)).status,'verified');
});

test('a complete game with individual opening dice remains a classified source of every training turn',async t=>{
 const h=setup(t);await h.roll('dark',1);await h.roll('white',6);
 const runtime=require('../scripts/generate-long-bot-shadow-replay').loadRuntime(),game=runtime.game,state=clone(h.store.state);
 Opening.start(state,game);let turns=0;const pairs=[[6,5],[3,4],[1,2],[2,5],[6,1]];
 while(!state.winner&&turns<300){
  if(state.phase==='roll'){const pair=pairs[turns%pairs.length];game.applyRoll(state,pair);state.history.unshift({color:state.turn,roll:pair.join(':')});}
  for(const move of game.bestMoveSequences(state,state.turn)[0]||[])assert(game.applyMove(state,move.from,move.die,{autoEnd:false}));
  turns++;if(!state.winner)game.endTurn(state);
 }
 assert(state.winner);const before=clone(state),bot=state.winner==='white'?'dark':'white';
 const replay=require('../scripts/long-bot-board-model-worker').replayFinishedHistory(state,bot,runtime,{allowWins:true,includeOpponent:true});
 assert.equal(replay.length,turns);assert.deepEqual(clone(replay[0].state.dice),[6,1]);
 assert.equal(state.history.filter(e=>e.opening).length,1);assert.equal(state.individualDice.length,2);
 const classified=require('../scripts/long-bot-training-library').classify({difficulty:'hard',bot_color:bot,winner:state.winner,final_state:state,decisions:[]});
 assert.equal(classified.classificationStatus,'ready');assert.equal(classified.turns.length,turns);assert.deepEqual(clone(state),before);
});

test('multiple ties can be parsed and cryptographically checked without truncating the individual receipts',async t=>{
 const h=setup(t);for(let i=0;i<10;i++){await h.roll('white',4);await h.roll('dark',4);}await h.roll('dark',2);await h.roll('white',6);
 const proof=h.store.state.openingRoll.fairDiceProof,json=JSON.stringify(proof);assert(json.length>16384);
 const v=require('../game-verifier');assert.deepEqual(v.parseFairProof(json),proof);
 assert((await Fair.verifyProof(v.parseFairProof(json),{publicKey:PUB})).commitmentVerified);
 assert.equal(proof.request.nonce,22);assert.equal(proof.rerolls,10);
});

for(const variant of ['long','short'])for(const owner of ['white','dark'])test(`${variant} ${owner}: an unstarted old manual bot room resumes without generating either die`,async t=>{
 const h=setup(t,variant,true,owner);delete h.store.state.individualOpening;delete h.store.state.individualDice;
 const before=clone(h.store.state),version=h.store.version,r=await h.call('opening-mode',{code:CODE},owner);
 assert.equal(r.status,200);assert.equal(r.data.upgraded,true);assert.equal(h.store.records.size,0);
 const expected=clone(before);I.initialize(expected);assert.deepEqual(h.store.state,expected);assert.equal(h.store.version,version+1);
 assert.equal((await h.call('opening-mode',{code:CODE},owner)).data.upgraded,false);assert.equal(h.store.version,version+1);
 const bot=owner==='white'?'dark':'white';await h.roll(bot,2,owner);assert(I.canRoll(h.store.state,owner));
 await h.roll(owner,5,owner);assert.equal(h.store.state.turn,owner);assert.deepEqual(h.store.state.rolled,owner==='white'?[5,2]:[2,5]);
});
test('resuming cannot discard an existing reservation, partial opening, finished game or guest-owned seat',async t=>{
 const h=setup(t);delete h.store.state.individualOpening;delete h.store.state.individualDice;
 const old=clone(h.store.state),version=h.store.version;
 const guest=await h.call('opening-mode',{code:CODE},'dark');assert.equal(guest.data.upgraded,false);assert.deepEqual(h.store.state,old);
 h.store.pending={request:{color:'white'},consumed:false};
 assert.equal((await h.call('opening-mode',{code:CODE})).data.upgraded,false);assert.equal(h.store.version,version);h.store.pending=null;
 h.store.records.set('previous-cancelled-receipt',{cancelled:true});
 assert.equal((await h.call('opening-mode',{code:CODE})).data.upgraded,false);assert.deepEqual(h.store.state,old);
 h.store.state.phase='over';h.store.state.winner='white';
 assert.equal((await h.call('opening-mode',{code:CODE})).data.upgraded,false);assert.equal(h.store.version,version);
 const partial=setup(t);await partial.roll('dark',4);const saved=clone(partial.store.state);
 assert.equal((await partial.call('opening-mode',{code:CODE})).data.upgraded,false);assert.deepEqual(partial.store.state,saved);assert.equal(partial.store.records.size,1);
});
