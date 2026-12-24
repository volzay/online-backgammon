-- Run via psql after the previous training timer has drained. Test by default.
-- Optional temporary table from training-queue-hints.py contains only scheduling hints.
\set ON_ERROR_STOP on
\if :{?apply}
\else
\set apply false
\endif
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
select set_config('nardu.review_digest', :'library_digest', true);
create temporary table if not exists queue_hints(k text primary key, plies int, finished_arms int) on commit drop;
lock table private.long_bot_training_library_releases in share row exclusive mode;
lock table private.long_bot_training_source_heads in share mode;
\ir ../../supabase/long-bot-training-queue-v2.sql
do $switch$
declare
 old_id constant text:='551cee2f2f3e2c27806045d36570776a7041104ddd03645f2a9a7406f0f064f6';
 policy constant text:='70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410';
 new_id text:=current_setting('nardu.review_digest');
 moved int;
begin
 if new_id<>'f3a48e914220951eb9edb83fc2ea0ebb6f3a29b041b5d795a112a6c22905e154' or not exists(
  select 1 from private.long_bot_training_library_releases join private.long_bot_board_model_releases using(runtime_digest)
  where runtime_digest=old_id and enabled and policy_implementation_id=policy and require_terminal_screen
 ) then raise exception 'Unexpected training release';end if;
 if exists(select from private.long_bot_training_library where runtime_digest=old_id and lease_until>now())
 then raise exception 'Worker has not drained';end if;
 insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
 values(new_id,policy,256,true);
 insert into private.long_bot_training_library_releases(runtime_digest,enabled) values(new_id,false);
 -- Teach from the first unprocessed turn. Prior receipts and human games stay immutable.
 insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,classification,turns,
  cursor,inherited_cursor,deferrals,last_error,resume_phase,work_done,last_claimed_at,prior_work)
 select q.game_id,q.fingerprint,new_id,q.classification_status,
  q.classification||jsonb_build_object('reusedClassificationRuntime',coalesce(q.classification->>'reusedClassificationRuntime',old_id)),
  q.turns,q.cursor,q.cursor,q.deferrals,case when q.classification_status='ready' then q.last_error end,
  case when q.classification_status='ready' and q.last_error='teacher-capacity' then
    case when v.k is not null or q.retry_after-q.updated_at=interval '1 minute' then 'terminal-screen' else 'analysis' end end,
  q.classification_status<>'pending' and q.cursor=jsonb_array_length(q.turns),
  q.last_claimed_at,coalesce(v.plies+1100*v.finished_arms,0)
 from private.long_bot_training_library q join private.long_bot_training_source_heads h using(game_id,fingerprint)
 left join pg_temp.queue_hints v on q.last_error='teacher-capacity'
  and v.k=left(encode(extensions.digest(convert_to(q.game_id::text||':'||q.fingerprint||':'||
       (q.turns->q.cursor->>'sourceTurnIndex'),'UTF8'),'sha256'),'hex'),24)
 where q.runtime_digest=old_id;
 get diagnostics moved=row_count;
 if moved=0 or moved<>(select count(*) from private.long_bot_training_source_heads)
 then raise exception 'Incomplete training catalogue';end if;
 update private.long_bot_training_library_releases set enabled=false where runtime_digest=old_id;
 update private.long_bot_training_library_releases set enabled=true where runtime_digest=new_id;
 raise notice 'Sources transferred %',moved;
end $switch$;
select classification_status, resume_phase, count(*),sum(inherited_cursor)
from private.long_bot_training_library join private.long_bot_training_library_releases using(runtime_digest)
where enabled group by 1,2;
\if :apply
notify pgrst,'reload schema';
commit;
\else
rollback;
\endif
