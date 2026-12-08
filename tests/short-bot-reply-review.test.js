const test=require('node:test');const assert=require('node:assert/strict');
const {reviewPosition}=require('../scripts/short-bot-reply-review');

test('reply reviewer checks all weighted dice for both alternatives and credits decision quality independently of game result',()=>{
  const a=Array(26).fill(0),b=[...a],c=[...a];a[24]=15;b[23]=15;c[22]=15;
  let calls=0;
  const runtime={game:{initialState:()=>({})},engine:{positionKey:()=> 'key',validVerifiedLesson:()=>true},wildbgAnalyzer:{
    evaluate:()=>({equity:0,probabilities:{win:.5}}),
    analyze(board,d1,d2){calls++;
      if(board[24]===15)return{moves:[{position:b,equity:.1},{position:c,equity:.09}]};
      const target=board[3]===-15;
      return {moves:[{equity:target?-.2:0,play:[],probabilities:{win:.5}}]};
    },
  }};
  const row={board:a,dice:[6,4],sourceSamples:1};
  const review=reviewPosition(runtime,row);
  assert.equal(calls,43);assert.equal(review.candidates.length,2);
  for(const candidate of review.candidates){
    assert.equal(candidate.responses.length,21);
    assert.equal(candidate.responses.reduce((n,r)=>n+r.weight,0),36);
  }
  assert.ok(review.lesson.chosenReplyEquity>review.lesson.baselineReplyEquity);
  assert.equal(review.lesson.diceWeight,36);
  assert.equal(review.lesson.sourceSamples,1);
});

test('reply reviewer refuses incomplete or non-finite opponent evaluations',()=>{
  const a=Array(26).fill(0);a[24]=15;let calls=0;
  const runtime={game:{initialState:()=>({})},engine:{positionKey:()=> 'key'},wildbgAnalyzer:{
    evaluate:()=>({equity:0,probabilities:{win:.5}}),
    analyze(){return ++calls===1?{moves:[{position:a,equity:0}]}:{moves:[{equity:NaN}]};},
  }};
  assert.throws(()=>reviewPosition(runtime,{board:a,dice:[1,2]}),/Incomplete opponent response/);
});
