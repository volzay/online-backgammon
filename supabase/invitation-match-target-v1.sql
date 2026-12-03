begin;
set local lock_timeout='5s';

-- Preserve the reviewed invitation identity, busy-player and retry rules.
do $source_guard$
begin
  if md5((select prosrc from pg_proc where oid='public.send_lobby_game_invitation(text,text,text,boolean,boolean)'::regprocedure))
    not in ('7478b72d4dd554bf22509499a96e709b','586b83232d2eed1bcf25e367a8d93d35')
    or md5((select prosrc from pg_proc where oid='public.list_lobby_game_invitations()'::regprocedure))
    not in ('67113bd165c561081674ed6283967282','06cfad8101f0056b2395f81a339af03d')
    or (to_regprocedure('public.send_lobby_game_invitation(text,text,text,boolean,boolean,integer)') is not null
      and md5((select prosrc from pg_proc where oid=to_regprocedure('public.send_lobby_game_invitation(text,text,text,boolean,boolean,integer)')))
        <> '56fe74c21fcff21be5d336148946e559') then
    raise exception 'Invitation functions changed; review before migration';
  end if;
end $source_guard$;

create or replace function public.send_lobby_game_invitation(p_target text, p_variant text, p_roll_mode text, p_doubling_cube boolean, p_allow_spectators boolean, p_match_target integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor text := private.lobby_invitation_actor();
  sender record;
  recipient record;
  invitation_id uuid;
  room_id uuid;
  room_code text;
  attempt integer;
  position integer;
  player_identity text;
  random_code bytea;
  code_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  constraint_name text;
begin
  if actor is null then
    raise exception 'Player session required.' using errcode = '42501';
  end if;
  if p_match_target is not null and (p_match_target<1 or p_match_target>100) then
    raise exception 'lobby_invite_invalid' using errcode='22023';
  end if;
  if p_roll_mode is null or p_roll_mode not in ('auto', 'manual')
    or p_doubling_cube is null or p_allow_spectators is null
    or p_variant is null or p_variant not in ('long', 'short') or p_target is null or p_target !~ '^[a-f0-9]{64}$' then
    raise exception 'lobby_invite_invalid' using errcode = '22023';
  end if;
  if p_target = private.lobby_invitation_target(actor) then
    raise exception 'lobby_invite_self' using errcode = '22023';
  end if;
  select * into sender from private.lobby_invitation_players() p where p.identity = actor;
  select * into recipient from private.lobby_invitation_players() p where private.lobby_invitation_target(p.identity) = p_target;
  if sender.identity is null or recipient.identity is null then
    raise exception 'lobby_invite_unavailable' using errcode = '22023';
  end if;

  -- Serialize reciprocal sends and native room creation on both identities.
  -- Use the same lock namespace and order as the active room trigger.
  for player_identity in select unnest(array[actor, recipient.identity]) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('rooms:active-player:' || player_identity, 0));
  end loop;
  select i.id, room.code into invitation_id, room_code
  from private.lobby_game_invitations i
  join public.rooms room on room.id = i.room_id
  where i.sender_identity = actor and i.recipient_identity = recipient.identity and i.variant = p_variant
    and i.status = 'pending' and i.expires_at > clock_timestamp() and room.status = 'waiting'
    and room.dice_roll_mode = p_roll_mode and room.doubling_cube = p_doubling_cube
    and room.allow_spectators = p_allow_spectators and room.match_target is not distinct from p_match_target;
  if found then
    return jsonb_build_object('id', invitation_id, 'room_code', room_code);
  end if;
  if private.lobby_invitation_active(actor) or private.lobby_invitation_active(recipient.identity) then
    raise exception 'lobby_invite_player_busy' using errcode = '23505';
  end if;

  for attempt in 1..6 loop
    random_code := extensions.gen_random_bytes(8);
    room_code := '';
    for position in 0..7 loop
      if position = 4 then room_code := room_code || '-'; end if;
      room_code := room_code || substr(code_chars, 1 + (get_byte(random_code, position) % length(code_chars)), 1);
    end loop;
    begin
      insert into public.rooms (code, variant, access, password_hash, status,
        host_user_id, host_guest_id, host_name, host_rating, host_registered, presence,
        dice_roll_mode, doubling_cube, allow_spectators, match_target)
      values (room_code, p_variant, 'closed', encode(extensions.gen_random_bytes(32), 'hex'), 'waiting',
        case when not sender.guest then substring(actor from 6)::uuid end,
        case when sender.guest then actor end,
        sender.nickname, sender.rating, not sender.guest, '{"white":null,"dark":null}'::jsonb,
        p_roll_mode, p_doubling_cube, p_allow_spectators, p_match_target)
      returning id into room_id;
      exit;
    exception when unique_violation then
      get stacked diagnostics constraint_name = CONSTRAINT_NAME;
      if constraint_name <> 'rooms_code_key' then
        raise exception 'lobby_invite_player_busy' using errcode = '23505';
      end if;
    end;
  end loop;
  if room_id is null then
    raise exception 'lobby_invite_unavailable' using errcode = '22023';
  end if;

  insert into private.lobby_game_invitations (room_id, sender_identity, recipient_identity, recipient_name, variant, expires_at)
  values (room_id, actor, recipient.identity, recipient.nickname, p_variant, clock_timestamp() + interval '2 minutes')
  returning id into invitation_id;
  return jsonb_build_object('id', invitation_id, 'room_code', room_code);
end;
$$;

create or replace function public.list_lobby_game_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  actor text := private.lobby_invitation_actor();
begin
  if actor is null then
    raise exception 'Player session required.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'incoming', coalesce((
      select jsonb_agg(entry.value order by entry.created_at desc)
      from (
        select i.created_at, jsonb_build_object('id', i.id, 'nickname', room.host_name, 'variant', i.variant, 'roll_mode', room.dice_roll_mode,
          'doubling_cube', room.doubling_cube, 'allow_spectators', room.allow_spectators, 'match_target', room.match_target) as value
        from private.lobby_game_invitations i
        join public.rooms room on room.id = i.room_id
        where i.recipient_identity = actor and i.status = 'pending' and i.expires_at > now()
          and room.status = 'waiting'
        order by i.created_at desc
        limit 20
      ) entry
    ), '[]'::jsonb),
    'outgoing', coalesce((
      select jsonb_agg(entry.value order by entry.created_at desc)
      from (
        select i.created_at, jsonb_build_object('id', i.id, 'nickname', i.recipient_name,
          'variant', i.variant, 'roll_mode', room.dice_roll_mode,
          'doubling_cube', room.doubling_cube, 'allow_spectators', room.allow_spectators, 'match_target', room.match_target, 'room_code', room.code, 'status', case
            when i.status = 'declined' then 'declined'
            when room.status = 'joined' and i.status = 'accepted' then 'accepted'
            when room.status <> 'waiting' or i.expires_at <= now() then 'expired'
            else i.status
          end) as value
        from private.lobby_game_invitations i
        join public.rooms room on room.id = i.room_id
        where i.sender_identity = actor
          and (room.status = 'waiting' or i.created_at >= now() - interval '10 minutes')
        order by i.created_at desc
        limit 20
      ) entry
    ), '[]'::jsonb)
  );
end;
$$;

-- Earlier clients retain the five-point default. Current clients explicitly
-- send NULL to create an unlimited match, just like the Create game form.
create or replace function public.send_lobby_game_invitation(p_target text, p_variant text, p_roll_mode text, p_doubling_cube boolean, p_allow_spectators boolean)
returns jsonb language sql security invoker set search_path = pg_catalog as $$
  select public.send_lobby_game_invitation(p_target, p_variant, p_roll_mode, p_doubling_cube, p_allow_spectators, 5)
$$;

revoke all on function public.send_lobby_game_invitation(text,text,text,boolean,boolean,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.send_lobby_game_invitation(text,text,text,boolean,boolean,integer)
  to anon, authenticated;

notify pgrst, 'reload schema';
commit;
