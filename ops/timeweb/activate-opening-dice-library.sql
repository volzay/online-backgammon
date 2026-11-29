-- The playing policy and all existing signatures, archives and reviews stay
-- in their original namespaces. Only the history-reader library is advanced.
\set ON_ERROR_STOP on
\if :{?apply}
\else
\set apply false
\endif
begin;
set local lock_timeout='5s';
set local statement_timeout='45s';
lock table private.long_bot_training_library_releases in share row exclusive mode;
do $release$
declare
 playing constant text:='1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca';
 native constant text:='5164301665232c09767e63fb5f1405314cd340a2fb00d203b71f8128d73147cc';
 previous constant text:='5ccba84fae1b2bba24d19c73e5ef172a954fcac85f6cd21258d019115509adc1';
 next_library constant text:='4c99d4450a0c56cd310452653c4c165349fa8f40f5f6ebb62f1e4f7e3f984160';
 published jsonb; reviews bigint; snapshots bigint; source public.bot_training_games;
begin
 if not exists(select 1 from private.long_bot_causal_serving_runtime()
   where explicitly_approved and runtime_digest=native and policy_implementation_id=playing)
  then raise exception 'Serving playing policy changed';end if;
 if not exists(select 1 from private.long_bot_training_library_releases where runtime_digest=previous and enabled)
  or exists(select 1 from private.long_bot_training_library_releases where enabled and runtime_digest<>previous)
  or exists(select 1 from private.long_bot_training_library where lease_until>now())
  then raise exception 'Previous library must checkpoint before cutover';end if;
 if exists(select 1 from private.long_bot_board_model_releases where runtime_digest=next_library)
  or exists(select 1 from private.long_bot_training_library_releases where runtime_digest=next_library)
  then raise exception 'Library identity already registered; inspect rather than reinitialize';end if;
 published:=public.get_long_bot_experience_patterns(null);
 select count(*)into reviews from private.long_bot_training_turn_reviews;
 select count(*)into snapshots from private.long_bot_signed_experience_snapshots;

 insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
 values(next_library,playing,256,true);
 insert into private.long_bot_training_library_releases(runtime_digest,enabled)values(next_library,false);
 -- Reuse input classifications only. Teacher results and terminal evidence
 -- are never copied; the new closure produces and signs its own reviews.
 insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,classification_status,classification,turns)
 select q.game_id,q.fingerprint,next_library,q.classification_status,
  q.classification||jsonb_build_object('reusedClassificationRuntime',q.runtime_digest),q.turns
 from private.long_bot_training_library q join private.long_bot_training_source_heads h
  on h.game_id=q.game_id and h.fingerprint=q.fingerprint
 join public.bot_training_games g on g.id=q.game_id
 where q.runtime_digest=previous and q.classification_status<>'pending'
  and coalesce(q.classification->>'reason','')<>'source-result-mismatch'
  and g.final_state->>'openingDiceMode' is distinct from 'opening-dice-v1';
 update private.long_bot_training_library_releases set enabled=false where enabled;
 update private.long_bot_training_library_releases set enabled=true where runtime_digest=next_library;
 for source in select * from public.bot_training_games where difficulty='hard'and final_state->>'variant'='long'
 loop perform private.sync_long_bot_training_library(source);end loop;

 if public.get_long_bot_experience_patterns(null)is distinct from published
  or(select count(*)from private.long_bot_training_turn_reviews)<>reviews
  or(select count(*)from private.long_bot_signed_experience_snapshots)<>snapshots
  or not exists(select 1 from private.long_bot_causal_serving_runtime()
    where runtime_digest=native and policy_implementation_id=playing)
  then raise exception 'Original advice, reviews, signatures or playing identity changed';end if;
end;
$release$;
\if :apply
commit;
\else
rollback;
\endif
