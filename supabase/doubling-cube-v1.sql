begin;
set local lock_timeout='5s';
alter table public.rooms add column if not exists doubling_cube boolean not null default false;

create or replace function public.guard_room_doubling_cube()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and new.doubling_cube is distinct from old.doubling_cube then
    raise exception 'Doubling cube is fixed when the game is created.' using errcode='22023';
  end if;
  if new.game_state is not null and (
    coalesce(new.game_state->>'cubeMode'='doubling-cube-v1',false) is distinct from new.doubling_cube
    or (not new.doubling_cube and new.game_state ? 'cube')
  ) then raise exception 'Game state must preserve the room cube setting.' using errcode='23514';end if;
  return new;
end $$;
revoke all on function public.guard_room_doubling_cube() from public;
drop trigger if exists room_doubling_cube_guard on public.rooms;
create trigger room_doubling_cube_guard before insert or update of doubling_cube,game_state on public.rooms
for each row execute function public.guard_room_doubling_cube();

-- Extend installed functions in place. Fail atomically if their reviewed
-- anchors changed; preserve individual opening dice and all existing locks.
do $migration$
declare src text; anchor text;
begin
  src:=pg_get_functiondef('public.get_fair_dice_room(text)'::regprocedure);
  if position('''doublingCube'', target.doubling_cube' in src)=0 then
    anchor:='''state'', target.game_state, ''version'', target.game_version,';
    if position(anchor in src)=0 then raise exception 'Unknown get_fair_dice_room definition';end if;
    execute replace(src,anchor,'''doublingCube'', target.doubling_cube, '||anchor);
  end if;
  src:=pg_get_functiondef('public.reserve_fair_dice(text,text,text,text)'::regprocedure);
  if position('-- doubling-cube-v1' in src)=0 then
    anchor:='  actor := private.fair_dice_actor(target);';
    if position(anchor in src)=0 then raise exception 'Unknown reserve_fair_dice definition';end if;
    execute replace(src,anchor,anchor||E'\n  -- doubling-cube-v1\n  if target.game_state#>''{cube,pending}'' is not null and target.game_state#>''{cube,pending}'' <> ''null''::jsonb then\n    raise exception ''Answer the doubling offer before rolling.'' using errcode=''55000'';\n  end if;');
  end if;
  src:=pg_get_functiondef('public.validate_room_game_state()'::regprocedure);
  if position('-- doubling-cube-drop-v1' in src)=0 then
    anchor:='    if winner_off <> 15 and not conceded then';
    if position(anchor in src)=0 then raise exception 'Unknown validate_room_game_state definition';end if;
    execute replace(src,anchor,$cube$
    -- doubling-cube-drop-v1: only a protected offer's actual recipient can
    -- concede its current stake, preserving every checker and prior event.
    if not conceded and new.fair_dice_required and new.doubling_cube
      and gs->>'cubeMode'='doubling-cube-v1' and gs->>'phase'='over'
      and gs#>>'{history,0,cubeAction}'='drop'
      and gs#>>'{history,0,winnerColor}'=winner
      and gs#>>'{history,0,color}'=(case winner when 'white' then 'dark' else 'white' end)
      and gs#>'{history,0,value}'=gs#>'{cube,value}'
      and gs#>'{cube,pending}'='null'::jsonb
      and gs->'points'=old.game_state->'points' and gs->'off'=old.game_state->'off'
      and gs->'bar'=old.game_state->'bar'
      and ((gs->'cube')-'pending')=((old.game_state->'cube')-'pending')
      and (
        (old.game_state#>>'{cube,pending,by}'=winner
          and old.game_state#>>'{cube,pending,to}'=gs#>>'{history,0,color}'
          and (gs->'history')-0=old.game_state->'history')
        or (old.game_state->>'phase'='over' and old.game_state->>'winner'=winner
          and gs->'history'=old.game_state->'history')
      ) then conceded:=true;
    end if;
$cube$||anchor);
  end if;
end $migration$;
notify pgrst,'reload schema';
commit;
