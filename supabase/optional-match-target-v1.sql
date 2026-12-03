begin;
set local lock_timeout='5s';
-- Preserve five-point matches created by earlier clients. New clients send
-- NULL explicitly for an unlimited match; the legacy client default stays 5.
alter table public.rooms add column if not exists match_target integer default 5
  check (match_target between 1 and 100);

create or replace function public.guard_room_match_target()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and new.match_target is distinct from old.match_target then
    raise exception 'Points limit is fixed when the game is created.' using errcode='22023';
  end if;
  -- -1 is the JSON score sentinel for an unlimited match; unlike zero it is
  -- preserved by the immutable checker engine's legacy normalization.
  if new.game_state is not null and
    (new.game_state#>'{matchScore,target}') is distinct from to_jsonb(coalesce(new.match_target,-1)) then
    raise exception 'Game state must preserve the room points limit.' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_room_match_target() from public;
drop trigger if exists room_match_target_guard on public.rooms;
create trigger room_match_target_guard before insert or update of match_target,game_state on public.rooms
for each row execute function public.guard_room_match_target();

do $migration$
declare src text; anchor text;
begin
  src:=pg_get_functiondef('public.get_fair_dice_room(text)'::regprocedure);
  if position('''matchTarget'', target.match_target' in src)=0 then
    anchor:='''state'', target.game_state, ''version'', target.game_version,';
    if position(anchor in src)=0 then raise exception 'Unknown get_fair_dice_room definition';end if;
    execute replace(src,anchor,'''matchTarget'', target.match_target, '||anchor);
  end if;
end $migration$;
notify pgrst,'reload schema';
commit;
