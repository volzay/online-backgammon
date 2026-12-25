-- Release the coverage queue and three paired comparisons together. No room is
-- closed and no prior source, review or signed round is rewritten.
-- All predecessor code roots, jobs, signatures and model identities remain intact.
-- Run only after installing the immutable closure and allowing the previous
-- library worker to checkpoint/exit. The default is a rollback preflight.
-- Exact Node/V8/source tuple: coverage-runtime-lock.json.
-- psql -v new_runtime_digest=... -v new_library_runtime_digest=... [-v apply=true]
\set ON_ERROR_STOP on
\if :{?apply}
\else
\set apply false
\endif
begin;
set local lock_timeout='5s';
set local statement_timeout='40s';
select set_config('nardu.coverage_runtime', :'new_runtime_digest', true);
select set_config('nardu.coverage_library', :'new_library_runtime_digest', true);
lock table private.long_bot_causal_policy_routes in share row exclusive mode;
lock table private.long_bot_training_library_releases in share row exclusive mode;
lock table private.long_bot_training_source_heads in share mode;
\ir ../../supabase/long-bot-coverage.sql
\ir ../../supabase/long-bot-coverage-admin.sql
do $release$
declare
 old_policy constant text:='70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410';
 new_policy constant text:='5f1e5bf7a25fc5af558f2447db984eeaf3c1aa42db45d0cfcf42941a80477edb';
 old_library constant text:='f3a48e914220951eb9edb83fc2ea0ebb6f3a29b041b5d795a112a6c22905e154';
 native_digest text:=current_setting('nardu.coverage_runtime');
 library_digest text:=current_setting('nardu.coverage_library');
 serving private.long_bot_causal_runtime;
 published_before jsonb;cutover timestamptz;
 archives_before bigint;games_before bigint;jobs_before bigint;evidence_before bigint;
 snapshots_before bigint;links_before bigint;reviews_before bigint;
 key_before text;key_after text;loader_definition text;inserted integer;
begin
 if native_digest!~'^[0-9a-f]{64}$'or library_digest!~'^[0-9a-f]{64}$'
  or native_digest=library_digest then raise exception 'Distinct server-attested identities required';end if;
 if native_digest<>'faa6195a37e383ec4173765b430c3789934153bf42762c597cf1b9a5e6612553'
  or library_digest<>'6e5b6c40ac38817b8a706e09ee196efa6acc9ca05633a91719e845177513d38c'
  then raise exception 'Runtime differs from the reviewed immutable source tuple';end if;
 select * into serving from private.long_bot_causal_serving_runtime();
 if serving.explicitly_approved is distinct from true or serving.policy_implementation_id is distinct from old_policy
  or serving.runtime_digest is distinct from '4c20445b9827e366480dae412bd3c67bbde22632f367a3c95c34e3ff65d44af4'
  or not exists(select 1 from private.long_bot_causal_policy_routes where runtime_digest=serving.runtime_digest
    and enabled and serves_patterns and require_explicit_policy_identity) then
  raise exception 'Serving predecessor differs from the reviewed release';end if;
 if exists(select 1 from private.long_bot_causal_releases where runtime_digest=native_digest)
  or exists(select 1 from private.long_bot_board_model_releases where runtime_digest=library_digest)
  or exists(select 1 from private.long_bot_board_model_source_bindings where playing_policy_implementation_id=new_policy)
  then raise exception 'New identity already registered; inspect rather than reinitialise';end if;
 -- Old rounds have a pinned policy and can continue on their original route.
 -- Do not switch a round still waiting for its initial bot configuration.
 if exists(select 1 from public.rooms where variant='long' and status='joined'
  and game_state->>'mode'='bot' and game_state->>'botDifficulty'='hard' and game_state->>'winner' is null
  and game_state#>>'{analysis,botMemory,experienceLoad,policyImplementationId}' is distinct from old_policy)
 then raise exception 'Unpinned hard long game in progress';end if;
 if not exists(select 1 from private.long_bot_training_library_releases where runtime_digest=old_library and enabled)
  or exists(select 1 from private.long_bot_training_library_releases where enabled and runtime_digest<>old_library)
  or exists(select 1 from private.long_bot_training_library where lease_until>now() and runtime_digest=old_library)
  then raise exception 'Previous library worker must checkpoint and exit';end if;
 loader_definition:=pg_get_functiondef('public.load_signed_long_bot_experience(text,text,bigint)'::regprocedure);
 if position('if sealed.room_id is null then'in loader_definition)=0
  or position('select * into active from private.long_bot_causal_serving_runtime()'in loader_definition)
    <=position('if sealed.room_id is null then'in loader_definition)
  then raise exception 'Issued snapshot restoration transition is required';end if;
 published_before:=public.get_long_bot_experience_patterns(null);
 if jsonb_typeof(published_before)is distinct from 'array'or jsonb_array_length(published_before)=0
  or exists(select 1 from jsonb_array_elements(published_before)p where p->>'creditVersion'is distinct from '10'
    or p->>'evidenceSchema'is distinct from 'long-server-board-model-pattern-v1'
    or p->'terminalOutcomeConfirmed'is distinct from 'false'::jsonb)
  then raise exception 'Expected typed model advice; terminal evidence needs separate policy review';end if;
 select count(*)into archives_before from public.room_game_archives;
 select count(*)into games_before from public.bot_training_games;
 select count(*)into jobs_before from private.long_bot_causal_review_jobs;
 select count(*)into evidence_before from private.long_bot_causal_evidence;
 select count(*)into snapshots_before from private.long_bot_signed_experience_snapshots;
 select count(*)into links_before from private.long_bot_causal_experience_sources;
 select count(*)into reviews_before from private.long_bot_training_turn_reviews;
 select encode(extensions.digest(secret,'sha256'),'hex')into key_before
  from private.long_bot_experience_signing_key where singleton;
 if key_before is null then raise exception 'Existing signing key required';end if;

 cutover:=clock_timestamp();
 insert into private.long_bot_causal_releases(runtime_digest,reviewer_version,policy_implementation_id)
 values(native_digest,serving.reviewer_version,new_policy);
 insert into private.long_bot_causal_warm_review_releases(runtime_digest)values(native_digest);
 insert into private.long_bot_pattern_order_compatibility(policy_implementation_id,runtime_digest,normalization)
 values(new_policy,native_digest,'context-action-first-ordinal-v1');
 insert into private.long_bot_causal_policy_routes(runtime_digest,policy_implementation_id,reviewer_version,
  enabled,serves_patterns,accept_completed_since,accept_completed_before,require_explicit_policy_identity)
 values(native_digest,new_policy,serving.reviewer_version,true,false,cutover,null,true);
 insert into private.long_bot_model_serving_requirements(policy_implementation_id,require_terminal_screen)
 values(new_policy,true);
 insert into private.long_bot_board_model_releases(runtime_digest,policy_implementation_id,max_root_positions,require_terminal_screen)
 values(library_digest,new_policy,256,true);
 insert into private.long_bot_training_library_releases(runtime_digest,enabled)values(library_digest,false);

 -- Model proposals retain original payloads and original source identities.
 -- These exact bridges grant no compatibility to old terminal certificates.
 insert into private.long_bot_board_model_source_bindings
 (playing_policy_implementation_id,source_policy_implementation_id,source_runtime_digest,scope)
 select new_policy,r.policy_implementation_id,r.runtime_digest,'model-advice-only-with-fresh-dice-comparison'
 from private.long_bot_board_model_releases r where (r.policy_implementation_id,r.runtime_digest)in(
 ('2eac358adb59616fd96c7fe84fad43ef252d010906d6f6d7c69ac46c92c207b2','5a0d17b50bcc9b4900ccd1e7c133f5f85fe23676b010e46f985cc799f5369146'),
 ('7a263bcd3a44b7248b1b369e18dd552f1a5053e4f0772561f13c9a95e56abfa7','da5b3fc55b3eb36337bd6d5239a720f30016791e4aa69e157387843db4be7e69'),
 ('db212e88d758f309b3ac3027c857acc55e8a415d1cdf4da3b5d753eea82be10b','3834ce78002a7c31edb9f45bcd371116ef4273153f16aacad17c4917dbd2781c'),
 ('db212e88d758f309b3ac3027c857acc55e8a415d1cdf4da3b5d753eea82be10b','f10fda9564e1a428f24963c71277a0ab4a0b7f72065cfbd4b5ebb09ff028a8a1'),
 ('06611894f7abdfe158a431d564f05bf47772ff05b1a684f26bacb775b711578a','912543d042c3d0adc49dac821baf63a2ad4b9f53afca4e8ae7d19efa54eb7abd'),
 ('1df51161ea08533712a1f392adc76a7116b4f20bf0e566c1ca244a9d46295f0a','7ca306af58dea32ba52a9611b24929411f986c4ce6aab68760e8ecfc2473e497'),
 ('d8cfc3442dd5c9e81a8f13bfe34052a86aa6df4bbf3fe9b7e3aca780161dece9','c75bc649b782b9b98fef2adf621b35cbf3c218666307c0ba992205c8b5e6eb16'),
 ('9417fd02f1f6957e878c0376aa00dbf91d2c6e3065269d27a3b2846b52e3ff13','215e82cbac30847edb0d646532a144fdb6baf2935e96789599ca9e9c23cec078'),
 ('4f657d76f2d0e13d6ed2c09b123a52747140d76227a6703f7cb08cd03d4d8b98','430eed7c035587800d01e42e782f1404e67f8fda7769a515dca7af2cd401a176'),
 ('2cf2a28743ea7c8cbfaa111418fe04bef5604ad98aa419ac2eb6292a36cad888','6c25cc1f22c820ea62c4d24730541dc76f7b0ae7b9c442e767c589e9fa639366'),
 ('1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca','5ccba84fae1b2bba24d19c73e5ef172a954fcac85f6cd21258d019115509adc1'),
 ('1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca','4c99d4450a0c56cd310452653c4c165349fa8f40f5f6ebb62f1e4f7e3f984160'),
 (old_policy,'551cee2f2f3e2c27806045d36570776a7041104ddd03645f2a9a7406f0f064f6'),
 (old_policy,old_library));
 get diagnostics inserted=row_count;
 if inserted<>14 then raise exception 'Exact model source releases are missing';end if;

 -- Plan against the union of all past receipts. The trigger consumes
 -- prior_work as the interrupted input ordinal, then clears it. Partial
 -- positions never enter the teacher and retain their verified offset.
 insert into private.long_bot_training_library(game_id,fingerprint,runtime_digest,
  classification_status,classification,turns,cursor,inherited_cursor,history_checked,deferrals,resume_phase,prior_work,work_done,last_claimed_at)
 select q.game_id,q.fingerprint,library_digest,q.classification_status,
  q.classification||jsonb_build_object('reusedClassificationRuntime',coalesce(q.classification->>'reusedClassificationRuntime',q.runtime_digest)),
  q.turns,case when q.classification_status='partial' then q.cursor else 0 end,
  case when q.classification_status='partial' then q.cursor else 0 end,q.history_checked,q.deferrals,
  q.resume_phase,q.cursor,q.classification_status='partial' and q.cursor+q.history_checked=jsonb_array_length(q.turns),q.last_claimed_at
 from private.long_bot_training_library q join private.long_bot_training_source_heads h
  on h.game_id=q.game_id and h.fingerprint=q.fingerprint where q.runtime_digest=old_library;
 get diagnostics inserted=row_count;
 if inserted=0 or inserted<>(select count(*) from private.long_bot_training_source_heads)
  then raise exception 'Training source mismatch';end if;
 if exists(select from private.long_bot_training_library n join private.long_bot_training_library p using(game_id,fingerprint)
   where n.runtime_digest=library_digest and p.runtime_digest=old_library and n.classification_status='ready'
   and (private.long_bot_training_replay_tape(n.turns) is distinct from private.long_bot_training_replay_tape(p.turns)
    or (p.resume_phase is not null and n.turns->0 is distinct from p.turns->p.cursor)))
 then raise exception 'Replay tape or interrupted turn changed';end if;
 update private.long_bot_training_library_releases set enabled=false where runtime_digest=old_library;
 update private.long_bot_training_library_releases set enabled=true where runtime_digest=library_digest;
 -- Do not expire the old strict route while a pinned past round may resume.
 -- Only the new policy issues experience for new clients.
 update private.long_bot_causal_policy_routes set serves_patterns=false where runtime_digest=serving.runtime_digest;
 update private.long_bot_causal_policy_routes set serves_patterns=true where runtime_digest=native_digest;

 if not exists(select 1 from private.long_bot_causal_serving_runtime()
  where runtime_digest=native_digest and policy_implementation_id=new_policy)
  or public.get_long_bot_experience_patterns(null)is distinct from published_before
  then raise exception 'Serving identity or original model advice changed unexpectedly';end if;
 select encode(extensions.digest(secret,'sha256'),'hex')into key_after
  from private.long_bot_experience_signing_key where singleton;
 if key_after is distinct from key_before
  or(select count(*)from public.room_game_archives)<>archives_before
  or(select count(*)from public.bot_training_games)<>games_before
  or(select count(*)from private.long_bot_causal_review_jobs)<>jobs_before
  or(select count(*)from private.long_bot_causal_evidence)<>evidence_before
  or(select count(*)from private.long_bot_signed_experience_snapshots)<>snapshots_before
  or(select count(*)from private.long_bot_causal_experience_sources)<>links_before
  or(select count(*)from private.long_bot_training_turn_reviews)<>reviews_before
  then raise exception 'Original archives, work, evidence, signatures or reviews changed';end if;
end;
$release$;
select count(*) games,sum(fresh_remaining) fresh,count(*)filter(where resume_phase is not null) carried,
 count(*)filter(where lanes[1]='extended') expanded from private.long_bot_training_library join private.long_bot_training_library_releases using(runtime_digest) where enabled;
\if :apply
notify pgrst,'reload schema';
commit;
\else
rollback;
\endif
