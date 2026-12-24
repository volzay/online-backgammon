-- Apply after the dice, individual opening and manual recovery migrations.
-- A stale expected version cannot be resolved by replaying the same SQL.
-- PostgREST must return the conflict to the coordinator for a fresh read.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '20s';
set local search_path = pg_catalog;
do $migration$
declare
  target record;
  original text;
  patched text;
  conflict_pattern constant text := $pattern$errcode[[:space:]]*=[[:space:]]*'(40001|PT409)'$pattern$;
begin
  for target in select * from (values
    ('public.commit_fair_dice_state(text,jsonb,integer,uuid)'::regprocedure, 2),
    ('public.commit_individual_opening_die(text,jsonb,integer,uuid)'::regprocedure, 1),
    ('public.reset_fair_dice_game(text,jsonb,integer)'::regprocedure, 1),
    ('public.resume_manual_opening(text,integer)'::regprocedure, 1)
  ) as targets(fn, expected)
  loop
    original := pg_get_functiondef(target.fn);
    if regexp_count(original, conflict_pattern, 1, 'i') <> target.expected then
      raise exception 'Unexpected conflict guards in %', target.fn;
    end if;
    patched := regexp_replace(original,
      $pattern$(errcode[[:space:]]*=[[:space:]]*)'40001'$pattern$,
      $replacement$\1'PT409'$replacement$, 'gi');
    if patched <> original then
      execute patched;
    end if;
    if pg_get_functiondef(target.fn) <> patched or position('40001' in patched) > 0 then
      raise exception 'Conflict conversion incomplete in %', target.fn;
    end if;
  end loop;
end
$migration$;
commit;
