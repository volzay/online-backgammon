-- Apply with ops/timeweb/activate-training-queue.sql in the same transaction.
-- One slice is one claimed position, independent of restarts and timer frequency.
alter table private.long_bot_training_library_releases add column queue_step bigint not null default 0;
alter table private.long_bot_training_library
 add column history_checked integer not null default 0 check(history_checked>=0),
 add column resume_phase text check(resume_phase in ('terminal-screen','analysis','root-limit')),
 add column prior_work integer not null default 0,
 add column resume_round integer not null default 0,
 add column work_done boolean not null default false,
 add column last_progress jsonb,
 add column inherited_cursor integer not null default 0;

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
 select queue_step % 8 into slot from private.long_bot_training_library_releases
  where runtime_digest=p_runtime and enabled for update;
 target:=case when slot in(0,1,2,5) then 'terminal-screen' when slot in(3,6) then 'analysis'
              when slot=7 then 'partial' else 'ready' end;
 select l.* into q from private.long_bot_training_library l
 join private.long_bot_training_source_heads h on h.game_id=l.game_id and h.fingerprint=l.fingerprint
 where l.runtime_digest=p_runtime and coalesce(l.lease_until,'-infinity')<now() and l.retry_after<=now()
  and (l.classification_status='pending' or (p_mode='review' and l.classification_status in('ready','partial') and not l.work_done
    and l.resume_phase is distinct from 'root-limit'))
 order by case when l.classification_status='pending' then 0
               when coalesce(l.resume_phase,l.classification_status)=target then 1
               when l.resume_phase='terminal-screen' then 2
               when l.resume_phase='analysis' then 3
               when l.classification_status='ready' then 4 else 5 end,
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
  'turn',q.turns->(q.cursor+q.history_checked),'resumePhase',q.resume_phase,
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
  or octet_length(p_review::text)>20000 then raise exception 'Invalid teaching input';end if;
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
  or octet_length(p_review::text)>20000 then raise exception 'Invalid review receipt';end if;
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
 and not private.long_bot_valid_model_terminal_screen(l) then raise exception 'Unscreened production lesson';end if;
 insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload)
 values(p_game,p_fingerprint,p_runtime,p_previous,p_review->>'status',p_review);
 update private.long_bot_training_library set cursor=cursor+1,
  resume_phase=null,prior_work=0,resume_round=0,last_progress=null,work_done=p_previous+1=jsonb_array_length(q.turns),
  lease_owner=null,lease_until=null,last_error=null,retry_after='-infinity',updated_at=now()
 where game_id=p_game and fingerprint=p_fingerprint and runtime_digest=p_runtime;
 return jsonb_build_object('cursor',p_previous+1);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_long_bot_training_library(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare answer jsonb;
begin
  if not public.is_admin_user() then raise exception 'Admin only' using errcode='42501'; end if;

  with catalogue as materialized (
    select h.game_id, h.fingerprint, h.room_code, h.engine_version, h.completed_at,
      h.bot_color, h.winner, h.result_type, q.runtime_digest, q.classification_status,
      q.classification, q.cursor, q.deferrals, q.last_error, q.resume_phase,
      q.history_checked, q.inherited_cursor, q.last_progress,
      -- While a new classifier is pending, retain the last verified input for
      -- this exact source only. Never fall back after an explicit rejection.
      case when coalesce(q.classification_status,'pending')='pending' then (
        select old.turns from private.long_bot_training_library old
        where old.game_id=h.game_id and old.fingerprint=h.fingerprint
          and old.classification_status <> 'pending'
        order by old.updated_at desc, old.runtime_digest limit 1
      ) else q.turns end as turns
    from private.long_bot_training_source_heads h
    left join private.long_bot_training_library q on q.game_id = h.game_id and q.fingerprint = h.fingerprint
      and q.runtime_digest = (select runtime_digest from private.long_bot_training_library_releases where enabled)
  ), receipts as materialized (
    -- turn_index is the teacher's priority order, which can change between
    -- releases. Match the original turn and the actual board including dice.
    select r.game_id, r.payload->>'sourceTurnIndex' as source_turn,
      r.payload->>'positionHash' as position_hash,
      case when r.status = 'model-reviewed' and private.long_bot_valid_model_terminal_screen(r.payload->'lesson')
        then r.payload->>'learnedAction' end as advice,
      r.runtime_digest = c.runtime_digest as current_pass,
      coalesce(r.payload->>'reason',r.status) as reason,
      coalesce((r.payload#>>'{analysis,resumed}')::int,0)>0 or r.payload#>>'{screenProgress,resumed}'='true' as resumed
    from private.long_bot_training_turn_reviews r
    join catalogue c using (game_id, fingerprint)
  ), decisions as (
    select a.*, older.n is not null as repeated, coalesce(a.advice=any(older.moves),false) as duplicate
    from receipts a left join (
      select game_id, source_turn, position_hash, count(*) as n, array_agg(advice) filter(where advice is not null) as moves
      from receipts where not current_pass group by 1,2,3
    ) older using(game_id,source_turn,position_hash)
    where current_pass
  ), metrics as (
    select count(*) filter(where not repeated) first_reviews,count(*) filter(where repeated) repeat_reviews,
      count(*) filter(where advice is not null and not duplicate) new_lessons,
      count(*) filter(where resumed) resumed_done from decisions
  ), queue as (
    select count(*) filter(where resume_phase='terminal-screen') unfinished_screens,
      count(*) filter(where resume_phase in ('analysis','root-limit')) deferred_analysis,
      count(*) filter(where resume_phase='root-limit') root_limit,
      count(*) filter(where coalesce((last_progress#>>'{analysis,resumed}')::int,0)>0
       or last_progress#>>'{screenProgress,resumed}'='true') resumed_pending,
      coalesce(sum(history_checked),0) history_only from catalogue
  ), reasons as (
    select case when duplicate then 'duplicate' else reason end code,count(*) n
    from decisions where advice is null or duplicate group by 1
  ), reviewed as (
    select game_id, source_turn, position_hash, count(advice) as verified_records,
      count(distinct advice) as lessons,
      count(distinct advice) filter (where current_pass) as current_lessons
    from receipts group by game_id, source_turn, position_hash
  ), progress as (
    select c.game_id, count(*) as total_turns,
      count(*) filter (where t.ord <= c.cursor or r.game_id is not null) as reviewed_positions,
      sum(r.verified_records) as verified_records, sum(r.lessons) as lessons, sum(r.current_lessons) as current_lessons
    from catalogue c
    cross join lateral jsonb_array_elements(c.turns) with ordinality t(turn,ord)
    left join reviewed r on r.game_id = c.game_id
      and r.source_turn = t.turn->>'sourceTurnIndex' and r.position_hash = t.turn->>'positionHash'
    group by c.game_id
  ), sources as (
    select c.room_code, c.engine_version, c.completed_at, c.game_id, c.winner, c.bot_color, c.result_type,
      c.classification_status, c.classification, c.deferrals, c.last_error,
      coalesce(p.total_turns,0) as total_turns, coalesce(p.reviewed_positions,0) as reviewed_positions,
      coalesce(c.cursor-c.inherited_cursor,0) as current_reviewed_positions, p.verified_records, p.lessons, p.current_lessons
    from catalogue c left join progress p using (game_id)
  ), counts as (
    select count(*) as total, count(*) filter (where classification_status='ready') as complete_history,
      count(*) filter (where classification_status='partial') as verified_positions,
      count(*) filter (where classification_status='unusable') as unusable,
      count(*) filter (where coalesce(classification_status,'pending')='pending') as pending,
      count(*) filter (where winner=bot_color) as wins, count(*) filter (where winner<>bot_color) as losses,
      coalesce(sum(total_turns),0) as positions, coalesce(sum(reviewed_positions),0) as reviewed_positions,
      coalesce(sum(current_reviewed_positions),0) as current_reviewed_positions,
      count(*) filter (where total_turns>0 and reviewed_positions=total_turns) as fully_reviewed,
      count(*) filter (where deferrals>0) as deferred_sources from sources
  ), rows as (
    select room_code, engine_version, case when winner=bot_color then 'win' else 'loss' end as outcome,
      result_type, completed_at, classification_status, classification, reviewed_positions, total_turns,
      current_reviewed_positions, deferrals, last_error from sources
    order by completed_at desc, game_id limit greatest(0,least(coalesce(p_limit,50),500)) offset greatest(0,coalesce(p_offset,0))
  ), engines as (select engine_version, count(*) as games from sources group by engine_version),
  advice as (
    select coalesce(sum(verified_records),0) as verified_records,
      coalesce(sum(lessons),0) as lessons, count(*) filter (where lessons>0) as sources,
      coalesce(sum(current_lessons),0) as current_lessons, count(*) filter (where current_lessons>0) as current_sources
    from sources
  )
  select jsonb_build_object('summary',(select to_jsonb(counts) from counts),
    'progress',(select (to_jsonb(metrics)-'resumed_done')||(to_jsonb(queue)-'resumed_pending')
      ||jsonb_build_object('resumed_reviews',resumed_done+resumed_pending,
        'rejections',coalesce((select jsonb_object_agg(code,n) from reasons),'{}'::jsonb)) from metrics,queue),
    'modelAdvice',(select to_jsonb(advice) from advice),
    'engines',(select coalesce(jsonb_agg(to_jsonb(engines)),'[]') from engines),
    'games',(select coalesce(jsonb_agg(to_jsonb(rows)),'[]') from rows),
    'terminalStatisticsSeparate',true) into answer;
  return answer;
end $function$
;
