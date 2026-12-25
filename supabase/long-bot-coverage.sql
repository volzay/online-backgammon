-- Install in the same transaction as the release. Source indices and the
-- chronological dice tape never change when the work list is reordered.
alter table private.long_bot_training_library
 add column lanes text[] not null default '{}',
 add column fresh_remaining integer not null default 0 check(fresh_remaining between 0 and 600);

create function private.long_bot_plan_coverage() returns trigger
language plpgsql set search_path='' as $fn$
declare ordered jsonb; classes text[]; fresh integer;
begin
 if new.classification_status <> 'ready' then return new; end if;
 if tg_op='UPDATE' and old.classification_status='ready' then return new; end if;
 -- Preserve the one interrupted position at the front. Bringing forward
 -- formerly truncated searches is independent of the winner or dice.
 with past as materialized (
  select r.payload->>'positionHash' ph,r.payload->>'sourceTurnIndex' src,
   bool_or(r.payload#>>'{diagnostics,limited}'='true' or
     (r.runtime_digest='f3a48e914220951eb9edb83fc2ea0ebb6f3a29b041b5d795a112a6c22905e154'
       and jsonb_array_length(r.payload->'rejectedScreens')>=2)) capped
  from private.long_bot_training_turn_reviews r
  where r.game_id=new.game_id and r.fingerprint=new.fingerprint and r.runtime_digest<>new.runtime_digest
  group by 1,2
 ), tagged as (
  select j.t,j.i,case when p.src is null then 'fresh' when p.capped then 'extended' else 'repeat' end lane,
   case when new.resume_phase is not null and j.i=new.prior_work+1 then 0
    when p.capped then 1 when p.src is null then 2 else 3 end priority
  from jsonb_array_elements(new.turns) with ordinality j(t,i)
  left join past p on p.src=j.t->>'sourceTurnIndex' and p.ph=j.t->>'positionHash'
 )
 select jsonb_agg(t order by priority,i),array_agg(lane order by priority,i),count(*) filter(where lane='fresh')
 into ordered,classes,fresh from tagged;
 if jsonb_array_length(ordered) is distinct from jsonb_array_length(new.turns)
   or new.cursor<>0 or private.long_bot_training_replay_tape(ordered) is null then
  raise exception 'Coverage requires a complete indexed tape'; end if;
 new.turns:=ordered;new.lanes:=classes;new.fresh_remaining:=fresh;new.prior_work:=0;
 return new;
end $fn$;
revoke all on function private.long_bot_plan_coverage() from public,anon,authenticated,service_role;
create trigger long_bot_coverage_order before insert or update of classification_status on private.long_bot_training_library
 for each row when (new.classification_status='ready') execute function private.long_bot_plan_coverage();

-- Confirm all three paired comparisons independently at the storage boundary.
-- Existing releases keep the previous primary-pair contract.
create function private.long_bot_valid_panel(lesson jsonb) returns boolean
language plpgsql immutable set search_path='' as $fn$
declare s jsonb:=lesson->'screening';panel jsonb:=s->'panel';trial jsonb;arm jsonb;
 c text:=s->>'color';a integer[];b integer[];v integer[];cmp integer;
 hashes text[]:=array[s->>'manifestHash']; comparisons jsonb:='[1]'::jsonb;wins integer:=1;
begin
 if not private.long_bot_valid_model_terminal_screen(lesson)
   or panel->>'schema' is distinct from 'paired-3-v1' or jsonb_array_length(panel->'trials') is distinct from 2
   then return false;end if;
 for trial in select value from jsonb_array_elements(panel->'trials') loop
  if trial->'sameFutureDice' is distinct from 'true'::jsonb
    or coalesce(trial->>'manifestHash','')!~'^[0-9a-f]{64}$' or trial->>'manifestHash'=any(hashes) then return false;end if;
  hashes:=array_append(hashes,trial->>'manifestHash');
  a:=null;
  foreach arm in array array[trial->'control',trial->'recommended'] loop
   if coalesce(arm->>'winner','') not in ('white','dark') or coalesce(arm->>'resultType','') not in ('normal','mars','koks')
    or coalesce((arm->>'ownOff')::int,-1) not between 0 and 15 or coalesce((arm->>'opponentOff')::int,-1) not between 0 and 15
    or (case when arm->>'winner'=c then arm->>'ownOff' else arm->>'opponentOff' end) is distinct from '15'
    or coalesce((arm->>'plies')::int,0) not between 1 and 512 or coalesce(arm->>'traceHash','')!~'^[0-9a-f]{64}$'
    then return false;end if;
   v:=array[case when arm->>'winner'=c then 1 else 0 end,
    (case arm->>'resultType' when 'koks' then 3 when 'mars' then 2 else 1 end)*(case when arm->>'winner'=c then 1 else -1 end),
    (arm->>'ownOff')::int,-(arm->>'opponentOff')::int];
   if arm->'value' is distinct from to_jsonb(v) then return false;end if;
   if a is null then a:=v;else b:=v;end if;
  end loop;
  if b[1]<a[1] or b[2]<a[2] then return false;end if;
  cmp:=case when b>a then 1 when b<a then -1 else 0 end;
  if trial->'comparison' is distinct from to_jsonb(cmp) then return false;end if;
  comparisons:=comparisons||to_jsonb(cmp);
  if cmp=1 then wins:=wins+1;end if;
 end loop;
 return wins>=2 and panel->'comparisons' is not distinct from comparisons;
exception when others then return false;
end $fn$;
revoke all on function private.long_bot_valid_panel(jsonb) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.claim_long_bot_training_library(p_runtime text, p_policy text, p_owner uuid, p_mode text DEFAULT 'review'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q private.long_bot_training_library;g public.bot_training_games;a public.room_game_archives;
 slot integer;target text;
begin
 if p_owner is null or p_mode not in('classify','review') or not exists(
  select 1 from private.long_bot_training_library_releases l join private.long_bot_board_model_releases r using(runtime_digest)
  where l.runtime_digest=p_runtime and r.policy_implementation_id=p_policy and l.enabled)
 then raise exception 'Unapproved library worker' using errcode='42501';end if;
 -- Reserve slots for both kinds of resumptions, new positions and inexpensive
 -- isolated history checks. No timers or worker-local counters reset this cycle.
 select queue_step % 12 into slot from private.long_bot_training_library_releases
  where runtime_digest=p_runtime and enabled for update;
 -- Four dedicated fresh slices. Keep partial checks and old-policy
 -- re-evaluation separate; neither can earn credit for unseen work.
 target:=(array['fresh','extended','terminal-screen','fresh','analysis','terminal-screen',
                'fresh','repeat','terminal-screen','fresh','analysis','partial'])[slot+1];
 select l.* into q from private.long_bot_training_library l
 join private.long_bot_training_source_heads h on h.game_id=l.game_id and h.fingerprint=l.fingerprint
 where l.runtime_digest=p_runtime and coalesce(l.lease_until,'-infinity')<now() and l.retry_after<=now()
  and (l.classification_status='pending' or (p_mode='review' and l.classification_status in('ready','partial') and not l.work_done
    and l.resume_phase is distinct from 'root-limit'))
 order by case when l.classification_status='pending' then 0
               when coalesce(l.resume_phase,l.lanes[l.cursor+1],l.classification_status)=target then 1
               when l.resume_phase is null and l.lanes[l.cursor+1]='fresh' then 2
               when l.resume_phase='terminal-screen' then 3
               when l.resume_phase='analysis' then 4
               when l.classification_status='ready' then 5 else 6 end,
   -- Finish a short burst, then rotate even when one continuation takes many slices.
   case when l.resume_round%5>0 then 0 else 1 end,
   case when l.resume_round=0 then l.prior_work else 0 end desc,
   l.last_claimed_at nulls first,l.game_id
 for update of l skip locked limit 1;
 if q.game_id is null then return null;end if;
 if q.classification_status<>'pending' then
  update private.long_bot_training_library_releases set queue_step=queue_step+1 where runtime_digest=p_runtime;
 end if;
 update private.long_bot_training_library set lease_owner=p_owner,lease_until=now()+interval '10 minutes',last_claimed_at=now()
 where game_id=q.game_id and fingerprint=q.fingerprint and runtime_digest=p_runtime;
 select * into g from public.bot_training_games where id=q.game_id;
 if q.classification_status='pending' then
  select * into a from public.room_game_archives where room_id=g.room_id and room_code=g.room_code
   and final_state->>'startedAt'=g.final_state->>'startedAt' order by completed_at desc limit 1;
  return jsonb_build_object('gameId',g.id,'fingerprint',q.fingerprint,'classificationStatus','pending',
   'game',jsonb_build_object('room_code',g.room_code,'difficulty',g.difficulty,'bot_color',g.bot_color,'winner',g.winner,
    'decisions',g.decisions,'final_state',g.final_state),'archive',case when a.id is not null then
    jsonb_build_object('id',a.id,'room_code',a.room_code,'winner',a.winner,'final_state',a.final_state) else null end);
 end if;
 return jsonb_build_object('gameId',g.id,'roomCode',g.room_code,'fingerprint',q.fingerprint,'classificationStatus',q.classification_status,
  'classification',q.classification,'cursor',q.cursor+q.history_checked,
  'turn',q.turns->(q.cursor+q.history_checked),'resumePhase',q.resume_phase,'lane',q.lanes[q.cursor+1],
  'replayTape',case when q.classification->>'historyVerified'='true' then private.long_bot_training_replay_tape(q.turns) else null end,
  'sourcePolicyImplementationId',g.final_state#>>'{analysis,botMemory,experienceLoad,policyImplementationId}');
end $function$
;
CREATE OR REPLACE FUNCTION public.checkpoint_long_bot_training_library(p_game uuid, p_fingerprint text, p_runtime text, p_owner uuid, p_previous integer, p_review jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q private.long_bot_training_library;l jsonb;policy text;begin
 select t.* into q from private.long_bot_training_library t join private.long_bot_training_source_heads h
  on h.game_id=t.game_id and h.fingerprint=t.fingerprint
 where t.game_id=p_game and t.fingerprint=p_fingerprint and t.runtime_digest=p_runtime
  and t.lease_owner=p_owner and t.lease_until>now() and t.cursor+t.history_checked=p_previous
  and t.classification_status in('ready','partial') and p_previous<jsonb_array_length(t.turns) for update of t;
 select r.policy_implementation_id into policy from private.long_bot_training_library_releases a
 join private.long_bot_board_model_releases r using(runtime_digest) where a.runtime_digest=p_runtime and a.enabled;
 if q.game_id is null or policy is null or (p_review->>'turnIndex')::integer is distinct from p_previous
  or p_review->>'positionHash' is distinct from q.turns->p_previous->>'positionHash'
 then raise exception 'Stale or mismatched library review';end if;
 if q.classification_status='partial' then
  if p_review->>'status' is distinct from 'history-only' or p_review ? 'lesson' then
   raise exception 'Isolated positions cannot teach';end if;
  update private.long_bot_training_library set history_checked=history_checked+1,lease_owner=null,lease_until=null,
   work_done=p_previous+1=jsonb_array_length(q.turns),updated_at=now()
   where game_id=p_game and fingerprint=p_fingerprint and runtime_digest=p_runtime;
  return jsonb_build_object('historyOnly',true);
 end if;
 if q.classification->>'historyVerified' is distinct from 'true'
  or p_review->>'sourceTurnIndex' is distinct from q.turns->p_previous->>'sourceTurnIndex'
  or p_review->>'actor' is distinct from q.turns->p_previous->>'actor'
  or octet_length(p_review::text)>65536
  or jsonb_array_length(p_review#>'{diagnostics,candidates}')>255 then raise exception 'Invalid teaching input';end if;
 if p_review->>'status'='capacity' then
  if p_review ? 'lesson' or coalesce(p_review->>'reason','') not in('analysis-budget','terminal-budget','root-limit')
    then raise exception 'Invalid deferral';end if;
  update private.long_bot_training_library set deferrals=deferrals+1,last_error=p_review->>'reason',
   resume_phase=case when p_review->>'reason'='root-limit' then 'root-limit'
    when q.resume_phase='terminal-screen' or p_review->>'phase'='terminal-screen' then 'terminal-screen' else 'analysis' end,
   last_progress=p_review,resume_round=resume_round+1,retry_after=now(),
   lease_owner=null,lease_until=null,updated_at=now()
   where game_id=p_game and fingerprint=p_fingerprint and runtime_digest=p_runtime;
  return jsonb_build_object('cursor',p_previous,'deferred',true);
 end if;
 if coalesce(p_review->>'status','') not in('forced-pass','forced-board','no-applicable-improvement','model-reviewed')
  or octet_length(p_review::text)>65536 then raise exception 'Invalid review receipt';end if;
 l:=p_review->'lesson';
 if p_review->>'status'='model-reviewed' then
  if l is null or jsonb_typeof(l)<>'object'
   or l->>'creditVersion' is distinct from '10' or l->>'evidenceSchema' is distinct from 'long-server-board-model-pattern-v1'
   or l->>'trustDomain' is distinct from 'nardu/server-long-bot-board-model/v1'
   or l->>'reviewerVersion' is distinct from 'long-board-model-review-v1'
   or l->>'sourceKind' is distinct from 'bot-training-game' or l->>'sourceTrainingGameId' is distinct from p_game::text
   or l->>'sourceFingerprint' is distinct from p_fingerprint or l->>'runtimeDigest' is distinct from p_runtime
   or l->>'policyImplementationId' is distinct from policy
   or l->>'positionKey' is distinct from q.turns->p_previous->>'positionKey'
   or l->>'aggregateId' !~ '^[0-9a-f]{64}$' or l->>'aggregateId' is null
   or l->>'terminalOutcomeConfirmed' is distinct from 'false' or l->>'outcomeUsed' is distinct from 'false'
   or coalesce((l->>'samples')::integer,-1)<>1 or coalesce((l->>'wins')::integer,-1)<>0 or coalesce((l->>'losses')::integer,-1)<>0
   or coalesce((l->>'diceOutcomes')::integer,0)<>21 or coalesce((l->>'diceWeight')::integer,0)<>36
   or coalesce((l->>'rootPositions')::integer,0) not between 2 and 256
   or coalesce((l->>'equityGain')::numeric,-1)<0.025 or coalesce((l->>'utilityGain')::numeric,-1)<0.025
   or p_review->>'coldAction' is null or p_review->>'learnedAction' is null or p_review->>'coldAction'=p_review->>'learnedAction'
  then raise exception 'Invalid model-only library lesson';end if;
 elsif l is not null then raise exception 'Unexpected lesson';end if;
 if l is not null and exists(select 1 from private.long_bot_board_model_releases where runtime_digest=p_runtime and require_terminal_screen)
 and (not private.long_bot_valid_panel(l) or l#>>'{screening,sourceTurnIndex}' is distinct from p_review->>'sourceTurnIndex'
   or l#>>'{screening,color}' is distinct from q.turns->p_previous#>>'{state,turn}') then raise exception 'Unscreened production lesson';end if;
 insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload)
 values(p_game,p_fingerprint,p_runtime,p_previous,p_review->>'status',p_review);
 update private.long_bot_training_library set cursor=cursor+1,
  fresh_remaining=fresh_remaining-case when lanes[p_previous+1]='fresh' then 1 else 0 end,
  resume_phase=null,prior_work=0,resume_round=0,last_progress=null,work_done=p_previous+1=jsonb_array_length(q.turns),
  lease_owner=null,lease_until=null,last_error=null,retry_after='-infinity',updated_at=now()
 where game_id=p_game and fingerprint=p_fingerprint and runtime_digest=p_runtime;
 return jsonb_build_object('cursor',p_previous+1);
end $function$
;
