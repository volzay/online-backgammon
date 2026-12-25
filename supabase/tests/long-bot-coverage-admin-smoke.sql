-- Isolated database only, with a synthetic long-game source and no prior
-- receipts. This tests the admin projection, not the worker's admission gate.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
do $test$
declare
  old_id text:=repeat('b',64); active_id text:=repeat('c',64); policy text:=repeat('e',64);
  g uuid; fp text; board_list jsonb; lesson jsonb; report jsonb; details jsonb;
begin
  perform set_config('request.jwt.claims','{"email":"outsider@example.invalid"}',true);
  begin
    perform public.admin_long_bot_training_library();
    raise exception 'Unexpected access for a non-admin';
  exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('email',(public.admin_email_whitelist())[1])::text,true);
  if exists(select from private.long_bot_training_turn_reviews) then raise exception 'Requires empty receipt history';end if;
  select game_id,fingerprint into strict g,fp from private.long_bot_training_source_heads order by game_id limit 1;
  update private.long_bot_training_library_releases set enabled=false where enabled;
  insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
    values(old_id,policy,256,true),(active_id,policy,256,true);
  insert into private.long_bot_training_library_releases(runtime_digest,enabled)
    values(old_id,false),(active_id,true);
  select jsonb_agg(jsonb_build_object('positionHash','fixture-'||i,'sourceTurnIndex',i,
    'actor',case when i<=1 then 'bot' else 'opponent' end) order by i)
    into board_list from generate_series(0,3) i;
  insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,turns)
    values(g,fp,old_id,'ready',board_list);
  lesson:=jsonb_build_object('runtimeDigest',old_id,'sourceFingerprint',fp,'policyImplementationId',policy,
    'screening',jsonb_build_object('schema','long-native-terminal-regression-screen-v1','complete',true,'accepted',true,
      'comparison',1,'sampleCount',1,'terminalOutcomeConfirmed',false,'runtimeDigest',old_id,
      'sourceFingerprint',fp,'policyImplementationId',policy,'pairing','archived-tape-and-fixed-extension-v1',
      'sameFutureDice',true,'manifestHash',repeat('1',64),'tapeHash',repeat('2',64),'color','white',
      'control',jsonb_build_object('winner','dark','resultType','normal','ownOff',14,'opponentOff',15,
        'plies',20,'traceHash',repeat('3',64),'value',array[0,-1,14,-15]),
      'recommended',jsonb_build_object('winner','white','resultType','normal','ownOff',15,'opponentOff',14,
        'plies',20,'traceHash',repeat('4',64),'value',array[1,1,15,-14])));
  insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload) values
    (g,fp,old_id,0,'model-reviewed',(board_list->0)||jsonb_build_object('learnedAction','same','lesson',lesson)),
    (g,fp,old_id,1,'no-applicable-improvement',(board_list->1)||'{"diagnostics":{"limited":true}}'::jsonb),
    (g,fp,old_id,3,'forced-board',board_list->3);
  insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,turns)
    values(g,fp,active_id,'ready',board_list);
  report:=public.admin_long_bot_training_library(0,0);
  if not (report->'progress' @> '{"fresh_remaining":1,"repeat_remaining":3,"extended_remaining":1}')
    or report#>>'{modelAdvice,lessons}' is distinct from '1' then raise exception 'Previous totals or queue changed';end if;
  -- The new ordering is extended 1, fresh 2, then repeats 0 and 3.
  lesson:=jsonb_set(jsonb_set(lesson,'{runtimeDigest}',to_jsonb(active_id)),'{screening,runtimeDigest}',to_jsonb(active_id));
  insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload) values
    (g,fp,active_id,0,'no-applicable-improvement',(board_list->1)||
      '{"reason":"panel-rejected","analysis":{"resumed":4},"diagnostics":{"limited":true,"candidates":[]}}'::jsonb),
    (g,fp,active_id,1,'model-reviewed',(board_list->2)||jsonb_build_object('learnedAction','new','lesson',lesson,'diagnostics','{}'::jsonb)),
    (g,fp,active_id,2,'model-reviewed',(board_list->0)||jsonb_build_object('learnedAction','same','lesson',lesson,'diagnostics','{}'::jsonb));
  update private.long_bot_training_library set cursor=3,fresh_remaining=0,resume_phase='terminal-screen',
    last_progress=(board_list->3)||'{"reason":"terminal-budget","screenProgress":{"resumed":true},
      "diagnostics":{"total":2,"candidates":[{"move":"16>13@3","reason":"screen-pending",
        "comparisons":[1,0],"internal":"never-display"}]}}'::jsonb where runtime_digest=active_id;
  report:=public.admin_long_bot_training_library();
  if not (report @> '{"summary":{"reviewed_positions":4},"modelAdvice":{"lessons":2,"verified_records":3},
    "progress":{"first_reviews":1,"repeat_reviews":2,"resumed_reviews":2,"limited_reviews":1,"new_lessons":1,
      "fresh_remaining":0,"repeat_remaining":1,"extended_remaining":0,
      "actors":{"bot":{"new_lessons":0,"repeat_reviews":2,"resumed_reviews":1},
        "opponent":{"new_lessons":1,"first_reviews":1,"resumed_reviews":1}},
      "rejections":{"duplicate":1,"panel-rejected":1}}}') then raise exception 'Incorrect progress %',report->'progress';end if;
  details:=report->'recentReviews';
  if jsonb_array_length(details) is distinct from 3 or details#>'{0,candidates,0,comparisons}' is distinct from '[1,0]'::jsonb
    or details#>>'{1,reason}' is distinct from 'duplicate' or details::text like '%never-display%'
    or jsonb_array_length(public.admin_long_bot_training_library(0,0)->'recentReviews') is distinct from 0
    then raise exception 'Incorrect detail projection %',details;end if;
end $test$;
rollback;
