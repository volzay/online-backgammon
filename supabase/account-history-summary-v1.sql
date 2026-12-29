-- Run without an enclosing transaction so index builds can stay online.
create index concurrently if not exists rating_events_user_recent_idx
  on public.rating_events (user_id, created_at desc, result_key desc);
create index concurrently if not exists rating_events_user_review_recent_idx
  on public.rating_events (user_id, created_at desc, result_key desc) where review_version = 1;

begin;
-- Compact read-only projection for the account table. The authenticated
-- caller still selects rating_events under its existing per-player RLS policy.
create or replace function public.history_summary(public.rating_events)
returns jsonb language plpgsql immutable strict parallel safe security invoker
set search_path = pg_catalog as $$
declare
  events jsonb := ($1).history;
  terminal jsonb;
  action jsonb;
  opening boolean;
begin
  if jsonb_typeof(events) is distinct from 'array' then events := '[]'::jsonb; end if;
  terminal := events -> 0;
  action := jsonb_path_query_first(events, '$[*] ? (@.cubeAction == "take" || @.cubeAction == "drop")');
  opening := events @> '[{"opening":true}]'::jsonb;
  return jsonb_build_object(
    'count', jsonb_array_length(events),
    'opening', opening,
    'has_rolls', opening or jsonb_path_exists(events,
      '$[*] ? ((exists(@.roll) && @.roll != null && @.roll != "") || (exists(@.fairDiceProof) && @.fairDiceProof != null))'),
    'terminal', case when terminal is not null then jsonb_strip_nulls(jsonb_build_object(
      'color', terminal->'color', 'winnerColor', terminal->'winnerColor',
      'cubeAction', terminal->'cubeAction', 'value', terminal->'value',
      'resign', terminal->'resign', 'networkLoss', terminal->'networkLoss',
      'timeout', terminal->'timeout', 'leave', terminal->'leave', 'to', terminal->'to'
    )) end,
    'action', case when action is not null then jsonb_build_object(
      'cubeAction', action->'cubeAction', 'value', action->'value'
    ) end
  );
end;
$$;
revoke all on function public.history_summary(public.rating_events) from public, anon;
grant execute on function public.history_summary(public.rating_events) to authenticated;
notify pgrst, 'reload schema';
commit;
