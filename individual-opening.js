(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./lib/fair-dice-crypto-entry.mjs'));
  else root.NarduIndividualOpening=factory(root.NarduFairDiceCrypto);
})(typeof globalThis!=='undefined'?globalThis:this,function(crypto){
  'use strict';
  const MODE='individual-v1',KIND='individual-opening-v1',MAX_SOURCES=128;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  const check=(v,m)=>{if(!v)throw Object.assign(new Error(m),{code:'FAIR_INDIVIDUAL_OPENING_INVALID'});};
  const uses=s=>s?.individualOpening===MODE;
  const sources=s=>Array.isArray(s?.individualDice)?s.individualDice:[];
  function initialize(s){check(s?.phase==='opening'&&!s.history?.length&&!s.openingRoll,'Fresh opening required');s.individualOpening=MODE;s.individualDice=[];return s;}
  function canRoll(s,color){
    if(!uses(s)||s.phase!=='opening'||s.winner||!['white','dark'].includes(color))return false;
    const p=sources(s);return p.length<MAX_SOURCES&&(!(p.length%2)||p.at(-1).request.color!==color);
  }
  function assertSources(list,{complete=false}={}){
    check(Array.isArray(list)&&list.length<=MAX_SOURCES&&(!complete||(list.length>=2&&list.length%2===0)),'Invalid opening sources');
    const first=list[0]?.request,ids=new Set();
    list.forEach((p,i)=>{
      const r=p?.request;
      check(p?.protocol==='system-csprng-v1'&&!p.kind&&r?.label==='roll'&&['white','dark'].includes(r.color)
        &&r.nonce===i+1&&!ids.has(r.id)&&Array.isArray(p.dice)&&p.dice.length===2
        &&p.dice.every(x=>Number.isInteger(x)&&x>=1&&x<=6),'Invalid individual die source');
      ids.add(r.id);
      for(const key of ['gameId','roomCode','variant'])check(r[key]===first[key],'Mixed opening source context');
      if(i%2){
        check(r.color!==list[i-1].request.color,'Each player rolls once per attempt');
        const tie=list[i-1].dice[0]===p.dice[0];
        check(i===list.length-1?(!complete||!tie):tie,'Only a tie permits another attempt');
      }
    });return list;
  }
  function aggregate(list){
    assertSources(list,{complete:true});
    const last=list.at(-1).request,pair=list.slice(-2);
    const dice=['white','dark'].map(color=>pair.find(p=>p.request.color===color).dice[0]);
    const input=JSON.stringify(['nardu/individual-opening/v1',...list.map(p=>[p.request.id,p.request.color,p.sha256])]);
    check(crypto?.hash,'Hash verifier unavailable');
    return {kind:KIND,protocol:'system-csprng-v1',request:{id:last.id,roomCode:last.roomCode,gameId:last.gameId,nonce:last.nonce,
      label:'opening',color:'none',variant:last.variant,positionHash:list[0].request.positionHash,createdAt:last.createdAt},
      dice,sha256:crypto.hash(input),sha256Input:input,rerolls:list.length/2-1,sourceRolls:clone(list)};
  }
  function append(state,proof,game){
    check(canRoll(state,proof?.request?.color),'This player has already rolled');
    const next=clone(state),list=[...sources(next),clone(proof)];assertSources(list);
    check(proof.request.roomCode===next.roomCode&&proof.request.variant===next.variant,'Opening belongs to another game');
    next.individualDice=list;
    if(list.length%2===0&&list.at(-1).dice[0]!==list.at(-2).dice[0]){
      const combined=aggregate(list);
      game.decideOpeningRoll(next,{color:'white',die:combined.dice[0]},{color:'dark',die:combined.dice[1]});
      Object.assign(next.openingRoll,{fairDiceProof:combined,sha256:combined.sha256,sha256Input:combined.sha256Input,rerolls:combined.rerolls});
      Object.assign(next.history[0],{openingMove:true,fairDiceProof:combined,sha256:combined.sha256,sha256Input:combined.sha256Input,rerolls:combined.rerolls});
    }
    return next;
  }
  function sameAggregate(proof){
    const expected=aggregate(proof?.sourceRolls);
    check(Object.keys(proof).length===Object.keys(expected).length,'Unknown aggregate fields');
    for(const k of Object.keys(expected))check(stable(proof[k])===stable(expected[k]),'Opening aggregate mismatch');
    return expected;
  }
  return Object.freeze({MODE,KIND,MAX_SOURCES,uses,sources,initialize,canRoll,assertSources,aggregate,append,sameAggregate});
});
