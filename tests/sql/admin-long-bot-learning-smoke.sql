\set ON_ERROR_STOP on
-- Run only against an empty, disposable PostgreSQL instance.
create role anon;
create role authenticated;
create table public.bot_training_games(
  id uuid primary key default gen_random_uuid(), difficulty text, bot_color text,
  final_state jsonb, decisions jsonb, completed_at timestamptz default now()
);
create function public.is_admin_user() returns boolean language sql stable as $$
  select current_setting('codex.test_admin', true) = 'yes'
$$;
\ir ../../supabase/admin-long-bot-learning-effects-v1.sql

begin;
do $$
declare
  base jsonb := '{"source":"engine","color":"dark","experienceFrozen":true,"experienceSize":23,
    "execution":{"complete":true,"fallback":false,"substituted":false,"selectedMatchesExecuted":true}}';
  changed jsonb := base || '{"selected":{"features":{"experienceChangedDecision":1,"boardModelLessonApplied":1}}}';
begin
  if has_function_privilege('anon','public.admin_long_bot_learning_effects()','execute') then
    raise exception 'Anonymous access allowed';
  end if;
  begin
    perform public.admin_long_bot_learning_effects();
    raise exception 'Missing administrator check';
  exception when insufficient_privilege then null;
  end;
  insert into public.bot_training_games(difficulty,bot_color,final_state,decisions)
    values ('hard','dark','{"variant":"long"}',jsonb_build_array(
      changed, base, base || '{"selected":{"features":{"experienceChangedDecision":0}}}',
      base || '{"experienceSize":0}', changed || '{"color":"white"}',
      changed || '{"source":"fallback"}', jsonb_set(changed,'{execution,substituted}','true'),
      jsonb_set(changed,'{execution,selectedMatchesExecuted}','false'),
      jsonb_set(changed,'{selected,features,experienceChangedDecision}','"1"'))),
      ('hard','white','{"variant":"long"}',jsonb_build_array(changed || '{"color":"white"}')),
      ('easy','dark','{"variant":"long"}',jsonb_build_array(changed)),
      ('hard','dark','{"variant":"short"}',jsonb_build_array(changed));
end $$;
set local role authenticated;
set local codex.test_admin='yes';
do $$
declare r jsonb := public.admin_long_bot_learning_effects();
begin
  if r <> '{"games":2,"decisions":9,"available":5,"applied":3,"compared":3,"changed":2,"withoutExperience":1}'::jsonb then
    raise exception 'Wrong counters: %', r;
  end if;
end $$;
reset role;
insert into public.bot_training_games(difficulty,bot_color,final_state,decisions,completed_at)
  select 'hard','dark','{"variant":"long"}','[]',now()+interval '1 minute' from generate_series(1,20);
do $$
declare r jsonb := public.admin_long_bot_learning_effects();
begin
  if r->>'games' <> '20' or r->>'decisions' <> '0' then raise exception 'Window not bounded'; end if;
end $$;
rollback;
