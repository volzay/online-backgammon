-- Replace the v2 administrative projection after adding fresh_remaining.
-- Keep the RPC signature, ACLs and archive-wide totals across policy releases.
CREATE OR REPLACE FUNCTION public.admin_long_bot_training_library(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare answer jsonb;
begin
  if public.is_admin_user() is not true then raise exception 'Admin only' using errcode='42501'; end if;

  with catalogue as materialized (
    select h.game_id, h.fingerprint, h.room_code, h.engine_version, h.completed_at,
      h.bot_color, h.winner, h.result_type, q.runtime_digest, q.classification_status,
      q.classification, q.cursor, q.deferrals, q.last_error, q.resume_phase,
      q.history_checked, q.inherited_cursor, q.last_progress, q.fresh_remaining, q.lanes, q.updated_at,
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
    select r.game_id, r.turn_index, r.created_at, r.payload->>'sourceTurnIndex' as source_turn,
      r.payload->>'positionHash' as position_hash,
      case when r.payload->>'actor' in ('bot','opponent') then r.payload->>'actor' else 'unknown' end as actor,
      r.payload ? 'diagnostics' as has_details,
      r.payload#>>'{diagnostics,limited}'='true' as limited,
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
    select actor, count(*) filter(where not repeated) first_reviews,count(*) filter(where repeated) repeat_reviews,
      count(*) filter(where advice is not null and not duplicate) new_lessons,
      count(*) filter(where limited) limited_reviews,
      count(*) filter(where resumed) resumed_done from decisions group by grouping sets ((actor),())
  ), pending as (
    select c.game_id,c.cursor,c.updated_at,
      case when c.last_progress->>'actor' in ('bot','opponent') then c.last_progress->>'actor' else 'unknown' end actor,
      c.last_progress->>'sourceTurnIndex' as source_turn,c.last_progress->>'reason' as reason,
      coalesce((c.last_progress#>>'{analysis,resumed}')::int,0)>0
        or c.last_progress#>>'{screenProgress,resumed}'='true' as resumed
    from catalogue c where c.last_progress is not null and c.resume_phase is not null
  ), by_actor as (
    select a.actor,coalesce(m.first_reviews,0) first_reviews,coalesce(m.repeat_reviews,0) repeat_reviews,
      coalesce(m.new_lessons,0) new_lessons,coalesce(m.resumed_done,0)+p.n resumed_reviews
    from (values ('bot'),('opponent'),('unknown')) a(actor)
    left join metrics m using(actor)
    cross join lateral (select count(*) n from pending where actor=a.actor and resumed) p
  ), queue as (
    select count(*) filter(where resume_phase='terminal-screen') unfinished_screens,
      count(*) filter(where resume_phase in ('analysis','root-limit')) deferred_analysis,
      count(*) filter(where resume_phase='root-limit') root_limit,
      -- Ready counts refer to positions. A resumed item still occupies one
      -- place in the remaining work, regardless of how often it was paused.
      coalesce(sum(fresh_remaining) filter(where classification_status='ready'),0) fresh_remaining,
      coalesce(sum(jsonb_array_length(turns)-cursor-fresh_remaining)
        filter(where classification_status='ready'),0) repeat_remaining,
      (select count(*) from catalogue c cross join lateral unnest(c.lanes[c.cursor+1:]) u(lane)
        where c.classification_status='ready' and u.lane='extended') extended_remaining,
      (select count(*) from pending where resumed) resumed_pending,
      coalesce(sum(history_checked),0) history_only from catalogue
  ), reasons as (
    select case when duplicate then 'duplicate' else reason end code,count(*) n
    from decisions where advice is null or duplicate group by 1
  ), events as (
    -- Keep large diagnostic arrays out of the all-history grouping and sort.
    select game_id,turn_index,created_at,actor,source_turn,
      case when duplicate then 'duplicate' when advice is not null then 'accepted' else reason end as reason,
      false as in_progress
    from decisions where has_details
    union all
    select game_id,cursor,updated_at,actor,source_turn,reason,true
    from pending
  ), recent as (
    select * from (
      select *, row_number() over(partition by game_id order by created_at desc,turn_index desc) game_rank
      from events
    ) ranked where game_rank<=3
    order by created_at desc,game_id,turn_index desc limit greatest(0,least(20,coalesce(p_limit,20)))
  ), details as (
    select recent.*, c.room_code,
      case when recent.in_progress then c.last_progress->'analysis' end as work,
      (case when recent.in_progress then c.last_progress else t.payload end)->'diagnostics' as d
    from recent join catalogue c using(game_id)
    left join private.long_bot_training_turn_reviews t on not recent.in_progress
      and t.game_id=c.game_id and t.fingerprint=c.fingerprint and t.runtime_digest=c.runtime_digest
      and t.turn_index=recent.turn_index
  ), summaries as (
    select d.game_id,d.turn_index,d.created_at,jsonb_build_object(
      'room_code',d.room_code,'created_at',d.created_at,'source_turn',d.source_turn,'actor',d.actor,
      'reason',d.reason,'in_progress',d.in_progress,
      'total',coalesce(d.d->'total',d.work->'total'),'completed',d.work->'completed',
      'promising',d.d->'promising','eligible',d.d->'eligible',
      'screened',d.d->'screened','limited',d.d->'limited',
      'candidates',coalesce((
        select jsonb_agg(jsonb_build_object('move',left(x->>'move',96),'reason',left(x->>'reason',64),
          'comparisons',(select jsonb_agg(v order by n) from jsonb_array_elements(
            case when jsonb_typeof(x->'comparisons')='array' then x->'comparisons' else '[]' end
          ) with ordinality p(v,n) where n<=3 and v in ('1'::jsonb,'0'::jsonb,'-1'::jsonb))) order by ord)
        from jsonb_array_elements(case when jsonb_typeof(d.d->'candidates')='array' then d.d->'candidates' else '[]' end)
          with ordinality a(x,ord) where ord<=256
      ),'[]'::jsonb)) as item
    from details d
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
    'progress',(select (to_jsonb(metrics)-'resumed_done'-'actor')||(to_jsonb(queue)-'resumed_pending')
      ||jsonb_build_object('resumed_reviews',resumed_done+resumed_pending,
        'actors',(select jsonb_object_agg(actor,to_jsonb(a)-'actor') from by_actor a),
        'rejections',coalesce((select jsonb_object_agg(code,n) from reasons),'{}'::jsonb)) from metrics,queue
      where metrics.actor is null),
    'recentReviews',(select coalesce(jsonb_agg(item order by created_at desc,game_id,turn_index desc),'[]'::jsonb) from summaries),
    'modelAdvice',(select to_jsonb(advice) from advice),
    'engines',(select coalesce(jsonb_agg(to_jsonb(engines)),'[]') from engines),
    'games',(select coalesce(jsonb_agg(to_jsonb(rows)),'[]') from rows),
    'terminalStatisticsSeparate',true) into answer;
  return answer;
end $function$
;
