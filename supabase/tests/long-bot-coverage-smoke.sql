-- Isolated, empty test database only, after long-bot-coverage.sql and -admin.sql.
-- All games, positions and terminal outcomes below are synthetic.
\set ON_ERROR_STOP on
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
do $test$
declare
  runtime text:=repeat('d',64); historical text:=repeat('c',64); policy text:=repeat('e',64);
  worker uuid:=gen_random_uuid(); ids uuid[]; i int; j int; g uuid; fp text; board jsonb; tape jsonb;
  -- Exercise the whole twelve-slot cycle without changing the queue clock.
  -- Claim 13 must return the old, previously reviewed turn in game 1.
  games int[]:=array[1,2,3,1,4,3,1,6,3,1,4,5,1];
  phases text[]:=array['fresh','extended','terminal-screen','fresh','analysis','terminal-screen',
                       'fresh','repeat','terminal-screen','fresh','analysis','partial','repeat'];
  source_turns int[]:=array[1,0,0,2,0,0,3,0,0,4,0,0,0];
  claim jsonb; receipt jsonb; report jsonb; answer jsonb; n int; src int;
  control jsonb; better jsonb; pair jsonb; tied jsonb; lesson jsonb; bad jsonb;
begin
  if exists(select from public.bot_training_games) or exists(select from private.long_bot_training_source_heads)
    then raise exception 'Requires an empty synthetic database'; end if;
  if has_function_privilege('anon','public.admin_long_bot_training_library(integer,integer)','execute')
    or not has_function_privilege('authenticated','public.admin_long_bot_training_library(integer,integer)','execute')
    or has_function_privilege('authenticated','public.claim_long_bot_training_library(text,text,uuid,text)','execute')
    or has_function_privilege('authenticated','public.checkpoint_long_bot_training_library(uuid,text,text,uuid,integer,jsonb)','execute')
    then raise exception 'Unexpected training permissions'; end if;
  perform set_config('request.jwt.claims','{"email":"outsider@example.invalid"}',true);
  begin
    perform public.admin_long_bot_training_library();
    raise exception 'Non-admin read was allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('email',(public.admin_email_whitelist())[1])::text,true);
  update private.long_bot_training_library_releases set enabled=false where enabled;
  insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
    values(historical,policy,256,true),(runtime,policy,256,true);
  insert into private.long_bot_training_library_releases(runtime_digest,enabled) values(historical,false),(runtime,true);

  for i in 1..6 loop
    g:=gen_random_uuid(); ids:=array_append(ids,g);
    insert into public.bot_training_games(id,room_code,player_name,bot_name,engine_version,bot_color,winner,final_state)
      values(g,'TEST-000'||i,'Test player','Test bot','synthetic','white','dark','{"variant":"long"}');
    -- The archive trigger creates a pending source. Classification must not consume a review slot.
    claim:=public.claim_long_bot_training_library(runtime,policy,worker,'classify');
    if (claim->>'gameId')::uuid is distinct from g or claim->>'classificationStatus' is distinct from 'pending'
      then raise exception 'Source not captured: %',claim; end if;
    fp:=claim->>'fingerprint';
    tape:='[]';
    for j in 0..(case when i=1 then 4 else 0 end) loop
      board:=jsonb_build_object('sourceTurnIndex',j,'positionHash','p'||j,'positionKey','key'||j,
        'actor',case when j%2=0 then 'opponent' else 'bot' end,'executedMoves','[]'::jsonb,
        'state',jsonb_build_object('turn',case when j%2=0 then 'dark' else 'white' end,'dice',jsonb_build_array(1,j+1)));
      tape:=tape||board;
    end loop;
    if i in (1,2,6) then
      insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,classification,turns)
        values(g,fp,historical,'ready','{"historyVerified":true}',tape);
      insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload)
        values(g,fp,historical,0,'no-applicable-improvement',jsonb_build_object(
          'actor','opponent','positionHash','p0','sourceTurnIndex',0,'diagnostics',jsonb_build_object('limited',i=2)));
    end if;
    if i in (3,4) then
      update private.long_bot_training_library set resume_phase=case i when 3 then 'terminal-screen' else 'analysis' end
        where game_id=g and runtime_digest=runtime;
    end if;
    perform public.classify_long_bot_training_library(g,fp,runtime,worker,jsonb_build_object(
      'classificationStatus',case when i=5 then 'partial' else 'ready' end,
      'classification',jsonb_build_object('historyVerified',i<>5,'totalTurns',jsonb_array_length(tape)),'turns',tape));
  end loop;
  report:=public.admin_long_bot_training_library();
  if (report @> '{"summary":{"total":6,"positions":10,"reviewed_positions":3,"current_reviewed_positions":0},
      "progress":{"fresh_remaining":6,"repeat_remaining":3,"extended_remaining":1,"unfinished_screens":1,"deferred_analysis":1}}') is not true
    then raise exception 'Invalid initial totals %',report; end if;

  for i in 1..cardinality(games) loop
    g:=ids[games[i]];
    claim:=public.claim_long_bot_training_library(runtime,policy,worker);
    fp:=claim->>'fingerprint'; n:=(claim->>'cursor')::int; src:=(claim#>>'{turn,sourceTurnIndex}')::int;
    if (claim->>'gameId')::uuid is distinct from g or src is distinct from source_turns[i]
      or coalesce(claim->>'resumePhase',claim->>'lane',claim->>'classificationStatus') is distinct from phases[i]
      then raise exception 'Wrong queue or original turn at claim %: %',i,claim; end if;
    if i=1 and (n is distinct from 0 or claim#>>'{turn,positionHash}' is distinct from 'p1'
      or claim#>'{replayTape,0,dice}' is distinct from '[1,1]'::jsonb
      or claim#>'{replayTape,1,dice}' is distinct from '[1,2]'::jsonb)
      then raise exception 'Repeat blocked unseen turn or changed chronological replay: %',claim; end if;
    receipt:=jsonb_build_object('turnIndex',n,'positionHash',claim#>'{turn,positionHash}',
      'sourceTurnIndex',src,'actor',claim#>'{turn,actor}');
    if i=1 then
      begin
        perform public.checkpoint_long_bot_training_library(g,fp,runtime,worker,n,
          receipt||'{"sourceTurnIndex":0,"status":"forced-board"}'::jsonb);
        raise exception 'Changed source index was allowed';
      exception when raise_exception then if sqlerrm<>'Invalid teaching input' then raise; end if; end;
      control:=jsonb_build_object('winner','dark','resultType','normal','ownOff',14,'opponentOff',15,
        'plies',2,'traceHash',repeat('a',64),'value','[0,-1,14,-15]'::jsonb);
      better:=jsonb_build_object('winner','white','resultType','normal','ownOff',15,'opponentOff',14,
        'plies',1,'traceHash',repeat('b',64),'value','[1,1,15,-14]'::jsonb);
      pair:=jsonb_build_object('sameFutureDice',true,'manifestHash',repeat('b',64),'comparison',1,'control',control,'recommended',better);
      tied:=pair||jsonb_build_object('manifestHash',repeat('c',64),'comparison',0,'control',better);
      lesson:=jsonb_build_object('creditVersion',10,'evidenceSchema','long-server-board-model-pattern-v1',
        'trustDomain','nardu/server-long-bot-board-model/v1','reviewerVersion','long-board-model-review-v1',
        'sourceKind','bot-training-game','sourceTrainingGameId',g,'sourceFingerprint',fp,'runtimeDigest',runtime,
        'policyImplementationId',policy,'positionKey','key1','aggregateId',repeat('e',64),
        'terminalOutcomeConfirmed',false,'outcomeUsed',false,'samples',1,'wins',0,'losses',0,
        'diceOutcomes',21,'diceWeight',36,'rootPositions',3,'equityGain',0.04,'utilityGain',0.04,
        'screening',jsonb_build_object('schema','long-native-terminal-regression-screen-v1','complete',true,'accepted',true,
          'comparison',1,'sampleCount',1,'terminalOutcomeConfirmed',false,'policyImplementationId',policy,
          'runtimeDigest',runtime,'sourceFingerprint',fp,'color','white','sourceTurnIndex',src,
          'pairing','archived-tape-and-fixed-extension-v1','sameFutureDice',true,'manifestHash',repeat('a',64),
          'tapeHash',repeat('d',64),'control',control,'recommended',better,
          'panel',jsonb_build_object('schema','paired-3-v1','comparisons','[1,1,0]'::jsonb,'trials',jsonb_build_array(pair,tied))));
      receipt:=receipt||'{"status":"model-reviewed","coldAction":"12-11","learnedAction":"9-8",
        "diagnostics":{"total":3,"promising":2,"eligible":2,"screened":2,"limited":false,"candidates":[
          {"move":"8-7","reason":"screen-tie","comparisons":[0]},
          {"move":"9-8","reason":"accepted","comparisons":[1,1,0]}]}}'::jsonb;
      -- Test through the same persistence boundary as an approved worker.
      foreach bad in array array[
        lesson#-'{screening,panel}',
        jsonb_set(lesson,'{screening,sourceTurnIndex}','0'),
        jsonb_set(lesson,'{screening,panel,trials,0,sameFutureDice}','false'),
        jsonb_set(lesson,'{screening,panel,trials,1,manifestHash}',pair->'manifestHash'),
        jsonb_set(lesson,'{screening,panel,comparisons}','[1,1,1]'),
        jsonb_set(jsonb_set(lesson,'{screening,panel,trials,0}',tied||jsonb_build_object('manifestHash',repeat('b',64))),
          '{screening,panel,comparisons}','[1,0,0]'),
        jsonb_set(jsonb_set(lesson,'{screening,panel,trials,1}',tied||jsonb_build_object('comparison',-1,'recommended',control)),
          '{screening,panel,comparisons}','[1,1,-1]')
      ] loop
        begin
          perform public.checkpoint_long_bot_training_library(g,fp,runtime,worker,n,receipt||jsonb_build_object('lesson',bad));
          raise exception 'Invalid paired panel was accepted: %',bad;
        exception when raise_exception then if sqlerrm<>'Unscreened production lesson' then raise; end if; end;
      end loop;
      receipt:=receipt||jsonb_build_object('lesson',lesson);
    elsif i=2 then
      receipt:=receipt||'{"status":"no-applicable-improvement","reason":"screen-tie",
        "diagnostics":{"limited":true,"candidates":[{"move":"8-7","reason":"screen-tie","comparisons":[0]}]}}'::jsonb;
    elsif i in (3,6) then
      receipt:=receipt||'{"status":"capacity","phase":"terminal-screen","reason":"terminal-budget","screenProgress":{"resumed":true}}'::jsonb;
    elsif i=5 then
      receipt:=receipt||'{"status":"capacity","phase":"analysis","reason":"analysis-budget","analysis":{"total":12,"completed":8,"resumed":4}}'::jsonb;
    elsif i=9 then
      receipt:=receipt||'{"status":"no-applicable-improvement","reason":"panel-rejected","screenProgress":{"resumed":true},
        "diagnostics":{"candidates":[{"move":"8-7","reason":"panel-rejected","comparisons":[1,1,-1]}]}}'::jsonb;
    elsif i=11 then
      receipt:=receipt||'{"status":"no-applicable-improvement","reason":"not-applied","analysis":{"resumed":8},
        "diagnostics":{"candidates":[{"move":"8-7","reason":"deep-safety"}]}}'::jsonb;
    elsif i=12 then
      receipt:=receipt||'{"status":"history-only"}'::jsonb;
      begin
        perform public.checkpoint_long_bot_training_library(g,fp,runtime,worker,n,receipt||jsonb_build_object('lesson',lesson));
        raise exception 'An isolated turn was allowed to teach';
      exception when raise_exception then if sqlerrm<>'Isolated positions cannot teach' then raise; end if; end;
    else
      receipt:=receipt||'{"status":"forced-board"}'::jsonb;
    end if;
    answer:=public.checkpoint_long_bot_training_library(g,fp,runtime,worker,n,receipt);
    if i in (3,5,6) then
      if answer is distinct from '{"cursor":0,"deferred":true}'::jsonb or not exists(
        select from private.long_bot_training_library where game_id=g and runtime_digest=runtime and cursor=0
          and last_progress=receipt and resume_round=case when i=6 then 2 else 1 end and lease_owner is null)
        then raise exception 'Interrupted progress was lost at %',i; end if;
    elsif i=12 then
      if answer is distinct from '{"historyOnly":true}'::jsonb then raise exception 'Missing isolated receipt'; end if;
    elsif answer is distinct from jsonb_build_object('cursor',n+1) then raise exception 'Cursor did not advance at %',i;
    end if;
    if i=6 then
      report:=public.admin_long_bot_training_library();
      if (report @> '{"summary":{"reviewed_positions":5,"current_reviewed_positions":3},
        "progress":{"first_reviews":2,"repeat_reviews":1,"new_lessons":1,"resumed_reviews":2,
          "unfinished_screens":1,"deferred_analysis":1,"fresh_remaining":4,"repeat_remaining":2,"extended_remaining":0},
        "recentReviews":[{"reason":"accepted","actor":"bot","candidates":[{"move":"9-8","reason":"accepted","comparisons":[1,1,0]}]},
          {"reason":"analysis-budget","in_progress":true,"completed":8,"total":12},
          {"reason":"terminal-budget","in_progress":true}]}') is not true
        then raise exception 'Incorrect in-flight totals or candidate details: %',report; end if;
    end if;
  end loop;
  if public.claim_long_bot_training_library(runtime,policy,worker) is not null or exists(
    select from private.long_bot_training_library where runtime_digest=runtime
      and (not work_done or last_progress is not null or lease_owner is not null))
    then raise exception 'Completed work was requeued'; end if;
  report:=public.admin_long_bot_training_library();
  if (report @> '{"summary":{"positions":10,"reviewed_positions":9,"current_reviewed_positions":9,"fully_reviewed":5},
      "progress":{"first_reviews":6,"repeat_reviews":3,"new_lessons":1,"limited_reviews":1,"resumed_reviews":2,
        "unfinished_screens":0,"deferred_analysis":0,"history_only":1,"fresh_remaining":0,"repeat_remaining":0,
        "actors":{"bot":{"first_reviews":2,"repeat_reviews":0,"new_lessons":1},
                  "opponent":{"first_reviews":4,"repeat_reviews":3,"new_lessons":0,"resumed_reviews":2}},
        "rejections":{"screen-tie":1,"panel-rejected":1,"not-applied":1,"forced-board":5}},
      "modelAdvice":{"lessons":1,"sources":1,"verified_records":1,"current_lessons":1},
      "recentReviews":[{"reason":"panel-rejected","candidates":[{"comparisons":[1,1,-1]}]},
                       {"reason":"not-applied","candidates":[{"reason":"deep-safety"}]}],
      "terminalStatisticsSeparate":true}') is not true then raise exception 'Incorrect final aggregates %',report; end if;

  -- The same advice in a prior release has a different queue index. It must
  -- retain two verified records but count as one historical lesson, not a new one.
  insert into private.long_bot_training_turn_reviews(game_id,fingerprint,runtime_digest,turn_index,status,payload)
    select game_id,fingerprint,historical,1,status,
      jsonb_set(jsonb_set(jsonb_set(payload,'{turnIndex}','1'),'{lesson,runtimeDigest}',to_jsonb(historical)),
        '{lesson,screening,runtimeDigest}',to_jsonb(historical))
    from private.long_bot_training_turn_reviews where runtime_digest=runtime and game_id=ids[1] and turn_index=0;
  report:=public.admin_long_bot_training_library();
  if (report @> '{"summary":{"reviewed_positions":9},"progress":{"first_reviews":5,"repeat_reviews":4,
      "new_lessons":0,"rejections":{"duplicate":1},"actors":{"bot":{"new_lessons":0,"repeat_reviews":1}}},
      "modelAdvice":{"lessons":1,"sources":1,"verified_records":2}}') is not true
    then raise exception 'Cross-release advice counted twice: %',report; end if;
end $test$;
rollback;
