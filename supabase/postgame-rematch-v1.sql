begin;
set local lock_timeout='5s';

-- Ephemeral participation/consent belongs to one completed board, not the
-- checker history. Deleting a retained room also removes this small record.
create table if not exists private.room_rematch_sessions (
  room_id uuid not null references public.rooms(id) on delete cascade,
  started_at bigint not null check(started_at>0),
  white_left boolean not null default false,
  dark_left boolean not null default false,
  request jsonb,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(room_id,started_at)
);
alter table private.room_rematch_sessions enable row level security;
revoke all on private.room_rematch_sessions from public,anon,authenticated,service_role;

create or replace function public.room_rematch_action(
  p_room_code text,p_started_at bigint,p_action text,p_request_id text default null
)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  target public.rooms%rowtype;
  actor jsonb;
  seat text;
  session private.room_rematch_sessions%rowtype;
  current_request jsonb;
  white_left boolean;
  dark_left boolean;
begin
  if p_started_at is null or p_started_at<=0 or p_action is null
    or p_action not in ('status','request','accept','decline','leave') then
    raise exception 'Invalid rematch action' using errcode='22023';
  end if;
  select * into target from public.rooms where code=upper(trim(p_room_code)) for update;
  if not found then raise exception 'Room not found' using errcode='P0002';end if;
  actor:=private.fair_dice_actor(target);
  if (actor->>'bot')::boolean then raise exception 'Human room required' using errcode='42501';end if;
  seat:=actor->>'seatColor';
  -- A delayed leave/answer for the previous board must not affect a new game.
  if target.game_state->>'startedAt' is distinct from p_started_at::text
    or (p_action<>'leave' and (target.game_state->>'phase' is distinct from 'over'
      or coalesce(target.game_state->>'winner','') not in ('white','dark'))) then
    return jsonb_build_object('startedAt',p_started_at,'stale',true,'available',false);
  end if;
  select * into session from private.room_rematch_sessions
    where room_id=target.id and started_at=p_started_at;
  if not found then
    session.white_left:=false;session.dark_left:=false;
    session.request:=target.game_state->'rematch';
  end if;
  white_left:=session.white_left or coalesce(target.left_players->'white'='true'::jsonb,false);
  dark_left:=session.dark_left or coalesce(target.left_players->'dark'='true'::jsonb,false);
  current_request:=session.request;
  if p_action='leave' then
    if seat='white' then white_left:=true;else dark_left:=true;end if;
  elsif not white_left and not dark_left then
    if p_action='request' and coalesce(current_request->>'status','') not in ('pending','accepted') then
      current_request:=jsonb_build_object('id',gen_random_uuid()::text,'status','pending',
        'requestedBy',seat,'requestedAt',clock_timestamp());
    elsif p_action in ('accept','decline') then
      if current_request->>'status' is distinct from 'pending'
        or current_request->>'requestedBy' is not distinct from seat
        or current_request->>'id' is distinct from p_request_id then
        raise exception 'Rematch request is no longer current' using errcode='55000';
      end if;
      current_request:=current_request||jsonb_build_object('status',case p_action when 'accept' then 'accepted' else 'declined' end,
        case p_action when 'accept' then 'acceptedBy' else 'declinedBy' end,seat);
    end if;
  end if;
  if p_action<>'status' then
    insert into private.room_rematch_sessions(room_id,started_at,white_left,dark_left,request)
      values(target.id,p_started_at,white_left,dark_left,current_request)
    on conflict(room_id,started_at)do update set white_left=excluded.white_left,dark_left=excluded.dark_left,
      request=excluded.request,updated_at=clock_timestamp();
  end if;
  return jsonb_build_object('startedAt',p_started_at,'available',
    not white_left and not dark_left and target.status<>'closed',
    'leftPlayers',jsonb_build_object('white',white_left,'dark',dark_left),'rematch',current_request);
end $$;
revoke all on function public.room_rematch_action(text,bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.room_rematch_action(text,bigint,text,text) to anon,authenticated;

-- The coordinator's existing epoch reset locks this same room row. Therefore
-- a leave racing acceptance/reset is checked atomically without granting any
-- new ability to change game state, dice proofs, results or the score.
create or replace function private.guard_rematch_departure()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare session private.room_rematch_sessions%rowtype;
begin
  if old.fair_dice_required and new.fair_dice_game_id is distinct from old.fair_dice_game_id
    and old.game_state->>'mode'='remote' then
    select * into session from private.room_rematch_sessions
      where room_id=old.id and started_at=(old.game_state->>'startedAt')::bigint;
    if coalesce(old.left_players->'white'='true'::jsonb,false)
      or coalesce(old.left_players->'dark'='true'::jsonb,false)
      or (found and (session.white_left or session.dark_left
        or session.request->>'status' is distinct from 'accepted')) then
      raise exception 'REMATCH_UNAVAILABLE' using errcode='55000';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_rematch_departure() from public,anon,authenticated,service_role;
drop trigger if exists room_rematch_departure_guard on public.rooms;
create trigger room_rematch_departure_guard before update of fair_dice_game_id on public.rooms
for each row execute function private.guard_rematch_departure();
notify pgrst,'reload schema';
commit;
