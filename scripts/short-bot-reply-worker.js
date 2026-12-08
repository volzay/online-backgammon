#!/usr/bin/env node
'use strict';
const {execFileSync} = require('node:child_process');
const {loadReviewer, reviewPosition, MODEL, digest} = require('./short-bot-reply-review');
const quote = value => "'" + String(value).replace(/'/g,"''") + "'";
function sql(query) {
  return execFileSync('docker',['exec','-i','supabase-db','psql','-X','-A','-t','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],
    {input:query,encoding:'utf8',maxBuffer:12*1024*1024});
}
function saveReview(report) {
  if (!report.lesson && Array.isArray(report.candidates)) report = {...report,
    candidates:report.candidates.map(({responses,...candidate})=>({...candidate,
      diceWeight:36,diceOutcomes:21,evidenceHash:digest(responses)}))};
  const id = report.sourceTrainingId;
  if (id && !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid source training ID');
  sql(`begin; set local statement_timeout='10s';
    insert into public.short_bot_reply_reviews(model_sha256,position_key,source_training_id,source_decision_id,report)
    values(${quote(MODEL)},${quote(report.positionKey)},${id?quote(id):'null'},${quote(report.sourceDecisionId||'')},${quote(JSON.stringify(report))}::jsonb)
    on conflict(model_sha256,position_key) do update set report=excluded.report,source_training_id=excluded.source_training_id,source_decision_id=excluded.source_decision_id,completed_at=now(); commit;`);
}
function pendingRows(limit) {
  const output = sql(`begin read only; set local statement_timeout='20s';
    with positions as (
      select g.id as "trainingId",d->>'id' as "decisionId",d->>'color' as color,
        d->'position' as position,d->'dice' as dice,g.completed_at,
        public.short_bot_reply_position_key(d->'position',d->>'color',d->'dice') as key
      from public.bot_training_games g cross join lateral jsonb_array_elements(g.decisions) d
      where g.difficulty='hard' and g.engine_version like 'short-%'
        and g.completed_at>=now()-interval '180 days'
        and jsonb_typeof(d->'position'->'points')='object' and d->>'color'=g.bot_color
        and coalesce(d->>'actor','bot')='bot' and jsonb_array_length(d->'dice')>=2
    ), pending as (
      select distinct on (key) * from positions p where not exists (
        select 1 from public.short_bot_reply_reviews r where r.model_sha256=${quote(MODEL)} and r.position_key=p.key
      ) order by key,completed_at desc
    ) select coalesce(jsonb_agg(x),'[]'::jsonb) from (
      select p."trainingId",p."decisionId",p.color,p.position,p.dice,p.key as "positionKey",1 as "sourceSamples" from pending p
      left join (select source_training_id,max(completed_at) as last_reviewed
        from public.short_bot_reply_reviews group by source_training_id) visits
        on visits.source_training_id=p."trainingId"
      order by visits.last_reviewed asc nulls first,p.completed_at desc limit ${limit}
    ) x; rollback;`);
  return JSON.parse(output.split('\n').find(line=>line.startsWith('[')));
}
function main() {
  const limit = Number(process.argv[2]||1);
  if (!Number.isInteger(limit)||limit<1||limit>8) throw Error('Batch size must be 1..8');
  const runtime = loadReviewer();
  for (const row of pendingRows(limit)) {
    try {
      const report = reviewPosition(runtime,row); saveReview(report);
      console.log(JSON.stringify({positionKey:report.positionKey,lesson:Boolean(report.lesson),gain:report.gain}));
    } catch (error) {
      // Invalid historical input must remain auditable without blocking every later game.
      saveReview({schema:'short-reply-review-v1',positionKey:row.positionKey,
        sourceTrainingId:row.trainingId,sourceDecisionId:row.decisionId,status:'invalid',error:error.message});
      console.error(JSON.stringify({positionKey:row.positionKey,status:'invalid',error:error.message}));
      process.exitCode=1;
    }
  }
}
if (require.main===module) main();
module.exports={saveReview,pendingRows};
