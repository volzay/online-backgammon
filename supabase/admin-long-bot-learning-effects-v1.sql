begin;

-- Keep this bounded. The archive can contain many gigabytes of detailed
-- positions and opponent decisions, none of which should cross the API.
create or replace function public.admin_long_bot_learning_effects()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare answer jsonb;
begin
  if public.is_admin_user() is not true then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  with recent as materialized (
    select g.bot_color, g.decisions
    from public.bot_training_games g
    where g.difficulty = 'hard' and g.final_state->>'variant' = 'long'
    order by g.completed_at desc, g.id desc limit 20
  ), observations as (
    select
      d->>'source' = 'engine' and d->'experienceFrozen' = 'true'::jsonb
        and d->'execution' @> '{"complete":true,"selectedMatchesExecuted":true,"fallback":false,"substituted":false}'::jsonb as executed,
      jsonb_typeof(d->'experienceSize') = 'number' and d->>'experienceSize' ~ '^[1-9][0-9]*$' as available,
      d->'experienceSize' = '0'::jsonb as empty,
      d#>'{selected,features,boardModelLessonApplied}' = '1'::jsonb as applied,
      d#>'{selected,features,experienceChangedDecision}' as changed
    from recent r
    cross join lateral jsonb_array_elements(case when jsonb_typeof(r.decisions) = 'array'
      then r.decisions else '[]'::jsonb end) d
    where d->>'color' = r.bot_color
  )
  select jsonb_build_object(
    'games', (select count(*) from recent),
    'decisions', count(*),
    'available', count(*) filter (where executed and available),
    'applied', count(*) filter (where executed and available and applied),
    'compared', count(*) filter (where executed and available and changed in ('0'::jsonb, '1'::jsonb)),
    'changed', count(*) filter (where executed and available and changed = '1'::jsonb),
    'withoutExperience', count(*) filter (where executed and empty)
  ) into answer from observations;
  return answer;
end $$;

revoke all on function public.admin_long_bot_learning_effects() from public, anon;
grant execute on function public.admin_long_bot_learning_effects() to authenticated;
notify pgrst,'reload schema';
commit;
