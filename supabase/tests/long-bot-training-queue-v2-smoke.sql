-- Isolated test database only. Requires four training source heads and the v2 migration.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
do $test$
declare
  runtime text:=repeat('d',64); policy text:=repeat('e',64); worker uuid:=gen_random_uuid();
  ids uuid[]; slots integer[]:=array[1,1,1,2,3,1,2,4]; i integer; s integer; g uuid;
  claim jsonb; receipt jsonb; report jsonb; start_count bigint; fp text;
begin
  if has_function_privilege('anon','public.admin_long_bot_training_library(integer,integer)','execute')
    or has_function_privilege('authenticated','public.claim_long_bot_training_library(text,text,uuid,text)','execute')
    or not has_function_privilege('authenticated','public.admin_long_bot_training_library(integer,integer)','execute')
  then raise exception 'Unexpected permissions'; end if;
  perform set_config('request.jwt.claims','{"email":"outsider@example.invalid"}',true);
  begin
    perform public.admin_long_bot_training_library();
    raise exception 'Non-admin read was allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('email',(public.admin_email_whitelist())[1])::text,true);
  select array_agg(game_id order by game_id) into ids
    from (select game_id from private.long_bot_training_source_heads order by game_id limit 4) h;
  if cardinality(ids) is distinct from 4 then raise exception 'Need four test source heads'; end if;
  update private.long_bot_training_library_releases set enabled=false where enabled;
  insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
    values(runtime,policy,256,true),(repeat('c',64),policy,256,true);
  insert into private.long_bot_training_library_releases(runtime_digest,enabled)
    values(runtime,true),(repeat('c',64),false);
  insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,classification,turns,resume_phase)
    select game_id,fingerprint,runtime,case when game_id=ids[4] then 'partial' else 'ready' end,
      jsonb_build_object('historyVerified',game_id<>ids[4]),
      '[{"positionHash":"fixture","sourceTurnIndex":0}]'::jsonb,
      case when game_id=ids[1] then 'terminal-screen' when game_id=ids[2] then 'analysis' end
    from private.long_bot_training_source_heads where game_id=any(ids);
  insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,turns)
    select game_id,fingerprint,repeat('c',64),'ready',turns from private.long_bot_training_library
    where game_id=ids[1] and runtime_digest=runtime;
  insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload)
    select game_id,fingerprint,repeat('c',64),0,'forced-board','{"positionHash":"fixture","sourceTurnIndex":0}'::jsonb
    from private.long_bot_training_source_heads where game_id=ids[1];
  report:=public.admin_long_bot_training_library(0,0);
  start_count:=(report#>>'{summary,reviewed_positions}')::bigint;
  if report#>>'{progress,unfinished_screens}' is distinct from '1' or report#>>'{progress,deferred_analysis}' is distinct from '1'
    then raise exception 'Missing queue counts'; end if;
  for i in 1..8 loop
    s:=slots[i];g:=ids[s];
    claim:=public.claim_long_bot_training_library(runtime,policy,worker);
    if claim->>'gameId' is distinct from g::text or claim->>'cursor' is distinct from '0'
      then raise exception 'Wrong work item for slot %',i;end if;
    fp:=claim->>'fingerprint';
    receipt:='{"turnIndex":0,"sourceTurnIndex":0,"positionHash":"fixture"}'::jsonb;
    if i in (1,2,3,4) then
      receipt:=receipt||jsonb_build_object('status','capacity','reason',case when s=1 then 'terminal-budget' else 'analysis-budget' end,
        'phase',case when s=1 then 'terminal-screen' else 'analysis' end,'analysis',jsonb_build_object('resumed',i-1));
    elsif s=4 then
      begin
        perform public.checkpoint_long_bot_training_library(g,fp,runtime,worker,0,receipt||'{"status":"forced-board"}'::jsonb);
        raise exception 'Partial receipt was allowed';
      exception when raise_exception then if sqlerrm<>'Isolated positions cannot teach' then raise;end if;end;
      receipt:=receipt||'{"status":"history-only"}'::jsonb;
    else
      receipt:=receipt||jsonb_build_object('status','no-applicable-improvement','reason','score-threshold',
        'analysis',jsonb_build_object('resumed',case when s=3 then 0 else 1 end));
    end if;
    perform public.checkpoint_long_bot_training_library(g,fp,runtime,worker,0,receipt);
    if i<=4 and not exists(select 1 from private.long_bot_training_library
      where game_id=g and runtime_digest=runtime and last_progress=receipt and cursor=0 and lease_owner is null)
      then raise exception 'Progress not saved for slot %',i;end if;
  end loop;
  if public.claim_long_bot_training_library(runtime,policy,worker) is not null then raise exception 'Finished sources leased again';end if;
  report:=public.admin_long_bot_training_library(2,0);
  if (report#>>'{summary,reviewed_positions}')::bigint is distinct from start_count+2
    or jsonb_array_length(report->'games') is distinct from 2 or report#>'{modelAdvice,lessons}' is null
    or not (report->'progress' @> '{"first_reviews":2,"repeat_reviews":1,"resumed_reviews":2,"unfinished_screens":0,
      "deferred_analysis":0,"history_only":1,"new_lessons":0,"rejections":{"score-threshold":3}}'::jsonb)
    then raise exception 'Invalid progress %',report->'progress';end if;
end $test$;
rollback;
