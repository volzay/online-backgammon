-- Run after registered-chat-only-v1.sql. Uses only synthetic data and rolls back.
begin;

do $chat_access$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  room uuid := gen_random_uuid();
  suffix text := left(replace(room::text, '-', ''), 10);
  proof text := 'gproof:' || encode(extensions.gen_random_bytes(32), 'hex');
  guest_id text := private.guest_identity_from_proof(proof);
  headers jsonb := jsonb_build_object('x-guest-id', guest_id, 'x-guest-proof', proof);
  claims jsonb := jsonb_build_object('sub', a, 'role', 'authenticated');
  admin_email text := (public.admin_email_whitelist())[1];
  admin_claims jsonb := jsonb_build_object('sub', b, 'role', 'authenticated', 'email', admin_email);
  admin_message uuid;
  reply uuid;
  scenario text;
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data, created_at, updated_at)
  values
    (a, 'authenticated', 'authenticated', 'a' || suffix || '@example.invalid', jsonb_build_object('nickname', 'ChatA' || suffix), now(), now()),
    (b, 'authenticated', 'authenticated', 'b' || suffix || '@example.invalid', jsonb_build_object('nickname', 'ChatB' || suffix), now(), now());
  -- The simulated admin remains a synthetic account. Do not modify the whitelist.
  update public.profiles set email = admin_email where id = b;
  insert into public.rooms (id, code, host_user_id, host_name, host_registered)
  values (room, 'CHAT-' || suffix, a, 'ChatA' || suffix, true);
  insert into public.friend_messages (thread_id, from_user_id, to_user_id, text)
  values (suffix, b, a, 'unread');

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', b::text, true);
  perform set_config('request.jwt.claims', admin_claims::text, true);
  perform set_config('request.headers', '{}', true);
  admin_message := public.admin_send_player_message(a, 'welcome');
  perform set_config('request.jwt.claim.sub', a::text, true);
  perform set_config('request.jwt.claims', claims::text, true);
  perform set_config('request.headers', '{}', true);
  insert into public.room_messages (room_id, sender_user_id, sender_name, color, kind, text, audio_data)
  values (room, a, 'ChatA' || suffix, 'white', 'voice', 'voice', 'data:audio/webm;base64,AAAA');
  insert into public.friend_messages (thread_id, from_user_id, to_user_id, text)
  values (suffix, a, b, 'hello');

  foreach scenario in array array['guest_headers', 'anonymous_jwt', 'anon'] loop
    perform set_config('request.headers', case when scenario = 'anonymous_jwt' then '{}' else headers::text end, true);
    if scenario = 'anonymous_jwt' then
      perform set_config('request.jwt.claims', (claims || '{"is_anonymous":true}'::jsonb)::text, true);
    elsif scenario = 'anon' then
      execute 'set local role anon';
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    end if;
    if scenario <> 'anonymous_jwt' and public.request_guest_identity() is distinct from guest_id then
      raise exception 'Missing guest headers';
    end if;

    if has_table_privilege('public.room_messages', 'SELECT') then
      if exists (select from public.room_messages where room_id = room) then
        raise exception 'Room conversation exposed to %', scenario;
      end if;
    end if;
    if has_table_privilege('public.friend_messages', 'SELECT') then
      if exists (select from public.friend_messages where thread_id = suffix) then
        raise exception 'Account conversation exposed to %', scenario;
      end if;
    end if;
    if has_table_privilege('public.admin_player_messages', 'SELECT') then
      if exists (select from public.admin_player_messages where id = admin_message) then
        raise exception 'Administration conversation exposed to %', scenario;
      end if;
    end if;
    begin
      update public.admin_player_messages set read_at = now() where id = admin_message;
      if found then raise exception 'Administration read receipt accepted from %', scenario; end if;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.player_reply_to_admin(b, 'forbidden', suffix);
      raise exception 'Administration reply accepted from %', scenario;
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.room_messages (room_id, sender_user_id, sender_name, color, text)
      values (room, a, 'ChatA' || suffix, 'white', 'forbidden');
      raise exception 'Room message accepted from %', scenario;
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.friend_messages (thread_id, from_user_id, to_user_id, kind, text, audio_data)
      values (suffix, a, b, 'voice', 'forbidden', 'data:audio/webm;base64,AAAA');
      raise exception 'Account voice message accepted from %', scenario;
    exception when insufficient_privilege then null;
    end;
    begin
      update public.friend_messages set read_at = now() where thread_id = suffix and to_user_id = a;
      if found then raise exception 'Read receipt accepted from %', scenario; end if;
    exception when insufficient_privilege then null;
    end;
  end loop;

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', a::text, true);
  perform set_config('request.jwt.claims', claims::text, true);
  perform set_config('request.headers', '{}', true);
  if (select count(*) from public.room_messages where room_id = room) <> 1
     or (select count(*) from public.friend_messages where thread_id = suffix) <> 2 then
    raise exception 'Registered conversation unavailable or modified';
  end if;
  update public.friend_messages set read_at = now() where thread_id = suffix and to_user_id = a;
  if not found then raise exception 'Registered read receipt rejected'; end if;
  update public.admin_player_messages set read_at = now() where id = admin_message and read_at is null;
  if not found then raise exception 'Registered administration read receipt rejected'; end if;
  reply := public.player_reply_to_admin(b, 'reply', suffix);
  if reply is null or public.player_reply_to_admin(b, 'reply', suffix) is distinct from reply then
    raise exception 'Registered administration reply failed or duplicated';
  end if;
  perform set_config('request.jwt.claim.sub', b::text, true);
  perform set_config('request.jwt.claims', admin_claims::text, true);
  update public.admin_player_messages set read_at = now() where id = reply and direction = 'player';
  if not found then raise exception 'Administrator could not read player reply'; end if;
  if not exists (select from public.room_messages where room_id = room) then
    raise exception 'Administrator could not monitor room chat';
  end if;
end;
$chat_access$;

rollback;
