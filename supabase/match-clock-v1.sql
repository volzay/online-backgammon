-- Apply after fair-dice-v37, room-state-conflicts-v1, doubling-cube-v1 and
-- optional-match-target-v1. Deploy the coordinator before the new client.
begin;
set local lock_timeout='5s';

-- Existing games, invitations and older clients default to untimed play.
alter table public.rooms add column if not exists match_clock_seconds integer not null default 0
  constraint rooms_match_clock_seconds_check check (
    match_clock_seconds=0 or (match_target is not null and (
      (match_target=3 and match_clock_seconds in (120,180))
      or (match_target=5 and (match_clock_seconds=300 or (variant='long' and match_clock_seconds=600)))
      or (match_target=7 and match_clock_seconds=840)
      or (variant='short' and match_target=9 and match_clock_seconds=1080)
    ))
  );

-- Runs after a_fair_dice_authoritative_room_guard. All subsequent snapshots
-- are written exclusively through the existing protected coordinator RPCs.
create or replace function public.guard_room_match_clock()
returns trigger language plpgsql set search_path=pg_catalog as $guard$
declare
  bank bigint := new.match_clock_seconds::bigint*1000;
  clock_state jsonb := new.game_state->'matchClock';
begin
  if tg_op='UPDATE' and new.match_clock_seconds is distinct from old.match_clock_seconds then
    raise exception 'Match time control is fixed at creation.' using errcode='22023';
  end if;
  if bank=0 then
    if clock_state is not null and clock_state<>'null'::jsonb then
      raise exception 'An untimed room cannot acquire a clock.' using errcode='23514';
    end if;
    return new;
  end if;
  if not new.fair_dice_required then
    raise exception 'Timed matches require the authoritative coordinator.' using errcode='23514';
  end if;
  if new.game_state is null then return new; end if;
  if clock_state->'seconds' is distinct from to_jsonb(new.match_clock_seconds)
    or not coalesce((clock_state->>'white')::bigint between 0 and bank,false)
    or not coalesce((clock_state->>'dark')::bigint between 0 and bank,false)
    or not coalesce((clock_state->>'delayMs')::bigint between 0 and 8000,false) then
    raise exception 'Invalid match clock.' using errcode='23514';
  end if;
  -- A direct bot INSERT is the only client-supplied initial snapshot. It
  -- cannot start either clock, debit a player or choose the server time.
  if tg_op='INSERT' then
    if clock_state->'white' is distinct from to_jsonb(bank)
      or clock_state->'dark' is distinct from to_jsonb(bank)
      or clock_state->'delayMs' is distinct from '0'::jsonb
      or clock_state->'active' is distinct from 'null'::jsonb then
      raise exception 'A new timed match needs both full banks.' using errcode='23514';
    end if;
    new.game_state := jsonb_set(new.game_state,'{matchClock,at}',
      to_jsonb(floor(extract(epoch from new.created_at)*1000)::bigint));
  end if;
  return new;
end $guard$;
revoke all on function public.guard_room_match_clock() from public,anon,authenticated,service_role;
drop trigger if exists room_match_clock_guard on public.rooms;
create trigger room_match_clock_guard before insert or update of match_clock_seconds,game_state on public.rooms
for each row execute function public.guard_room_match_clock();

-- Preserve the installed dice protocol, proof locks and conflict SQLSTATEs.
-- touch_fair_dice_presence already returns get_fair_dice_room.
do $migration$
declare src text; anchor text;
begin
  src:=pg_get_functiondef('public.get_fair_dice_room(text)'::regprocedure);
  if position('''matchClockSeconds'', target.match_clock_seconds' in src)=0 then
    anchor:='''matchTarget'', target.match_target,';
    if position(anchor in src)=0 then raise exception 'Install optional-match-target-v1 first';end if;
    execute replace(src,anchor,anchor||' ''matchClockSeconds'', target.match_clock_seconds,');
  end if;

  src:=pg_get_functiondef('public.commit_fair_dice_state(text,jsonb,integer,uuid)'::regprocedure);
  if position('-- match-clock-v1' in src)=0 then
    anchor:=$old$  if target.status = 'joined' and p_next_state->>'phase' = 'over'
     and (terminal_event->'networkLoss' = 'true'::jsonb or terminal_event->'timeout' = 'true'::jsonb) then$old$;
    if position(anchor in src)=0 then raise exception 'Unknown commit_fair_dice_state definition';end if;
    execute replace(src,anchor,$clock$  -- match-clock-v1: verify expiration against the locked, previous
  -- snapshot. A connected player can lose on time, even on a pending roll.
  if target.status='joined' and p_next_state->>'phase'='over'
     and terminal_event->'matchTimeout'='true'::jsonb then
    expired_color:=target.game_state#>>'{matchClock,active}';
    now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
    expiry_base:=(target.game_state#>>'{matchClock,at}')::bigint
      +(target.game_state#>>'{matchClock,delayMs}')::bigint
      +(target.game_state#>>array['matchClock',expired_color])::bigint;
    if target.match_clock_seconds<=0 or p_request_id is not null
      or expired_color is null or expired_color not in ('white','dark')
      or expiry_base is null or now_ms<expiry_base
      or terminal_event->'timeout' is distinct from 'true'::jsonb
      or terminal_event->'networkLoss'='true'::jsonb
      or terminal_event->>'color' is distinct from expired_color
      or terminal_event->>'winnerColor' is distinct from p_next_state->>'winner'
      or p_next_state->>'winner' is distinct from (case expired_color when 'white' then 'dark' else 'white' end)
      or p_next_state#>array['matchClock',expired_color] is distinct from '0'::jsonb
      or p_next_state#>'{matchClock,active}' is distinct from 'null'::jsonb
      or p_next_state#>array['matchScore',p_next_state->>'winner'] is distinct from to_jsonb(target.match_target)
      or p_next_state#>array['matchScore',expired_color] is distinct from target.game_state#>array['matchScore',expired_color]
      or p_next_state->'points' is distinct from target.game_state->'points'
      or p_next_state->'off' is distinct from target.game_state->'off'
      or p_next_state->'bar' is distinct from target.game_state->'bar'
      or (p_next_state->'history')-0 is distinct from target.game_state->'history' then
      raise exception 'Match clock expiry is not valid.' using errcode='23514';
    end if;
  elsif target.status = 'joined' and p_next_state->>'phase' = 'over'
     and (terminal_event->'networkLoss' = 'true'::jsonb or terminal_event->'timeout' = 'true'::jsonb) then$clock$);
  end if;
end $migration$;
notify pgrst,'reload schema';
commit;
