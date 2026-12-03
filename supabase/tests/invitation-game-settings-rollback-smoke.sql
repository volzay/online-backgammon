-- Synthetic players only. Every settings combination and this entire test
-- roll back, including accepted invitations and generated room epochs.
begin;
do $settings_smoke$
#variable_conflict use_variable
declare
  sender_id uuid := gen_random_uuid();
  recipient_id uuid := gen_random_uuid();
  suffix text := left(replace(gen_random_uuid()::text,'-',''),8);
  target_key text;
  variant text;
  roll_mode text;
  cube boolean;
  spectators boolean;
  reply jsonb;
  inbox jsonb;
  invitation_id uuid;
  invitation_code text;
  rejected boolean;
  combinations integer := 0;
begin
  insert into auth.users(id,aud,role,email,raw_user_meta_data,created_at,updated_at) values
    (sender_id,'authenticated','authenticated','InviteSettingsA'||suffix||'@example.invalid',jsonb_build_object('nickname','InviteSettingsA'||suffix),now(),now()),
    (recipient_id,'authenticated','authenticated','InviteSettingsB'||suffix||'@example.invalid',jsonb_build_object('nickname','InviteSettingsB'||suffix),now(),now());
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.headers','{"x-client-info":"nardu-fair-dice-v36 nardu-fair-dice-v37"}',true);
  foreach variant in array array['long','short'] loop
  foreach roll_mode in array array['auto','manual'] loop
  foreach cube in array array[false,true] loop
  foreach spectators in array array[false,true] loop
    begin
      perform set_config('request.jwt.claim.sub',sender_id::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',sender_id)::text,true);
      select row->>'invite_target' into target_key from jsonb_array_elements(public.list_lobby_invite_targets()) row
        where row->>'nickname'='InviteSettingsB'||suffix;
      if target_key is null then raise exception 'Synthetic recipient unavailable';end if;
      reply := public.send_lobby_game_invitation(target_key,variant,roll_mode,cube,spectators);
      invitation_id := (reply->>'id')::uuid; invitation_code := reply->>'room_code';
      if public.send_lobby_game_invitation(target_key,variant,roll_mode,cube,spectators) is distinct from reply then
        raise exception 'An exact retry did not reuse its invitation';
      end if;
      if not cube and not spectators and roll_mode='auto' and
        public.send_lobby_game_invitation(target_key,variant) is distinct from reply then
        raise exception 'The legacy RPC did not preserve its original defaults';
      end if;
      rejected := false;
      begin
        perform public.send_lobby_game_invitation(target_key,variant,roll_mode,not cube,spectators);
      exception when unique_violation then rejected := true;end;
      if not rejected then raise exception 'Changed settings reused a different pending invitation';end if;
      if not exists(select 1 from public.rooms r where r.code=invitation_code and r.variant=variant
        and r.dice_roll_mode=roll_mode and r.doubling_cube=cube and r.allow_spectators=spectators
        and r.status='waiting' and r.access='closed' and r.game_state is null) then
        raise exception 'Created room settings differ from the selected options';
      end if;
      perform set_config('request.jwt.claim.sub',recipient_id::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',recipient_id)::text,true);
      inbox := public.list_lobby_game_invitations();
      if not inbox->'incoming' @> jsonb_build_array(jsonb_build_object('id',invitation_id,'variant',variant,
        'roll_mode',roll_mode,'doubling_cube',cube,'allow_spectators',spectators)) then
        raise exception 'Recipient did not receive the selected settings';
      end if;
      perform public.answer_lobby_game_invitation(invitation_id,true);
      if not exists(select 1 from public.rooms r where r.code=invitation_code and r.status='joined'
        and r.guest_user_id=recipient_id and r.variant=variant and r.dice_roll_mode=roll_mode
        and r.doubling_cube=cube and r.allow_spectators=spectators) then
        raise exception 'Accepting changed the selected room settings';
      end if;
      combinations := combinations+1;
      raise sqlstate 'P9999' using message='rollback tested combination';
    exception when sqlstate 'P9999' then null;
    end;
  end loop;end loop;end loop;end loop;
  perform set_config('request.jwt.claim.sub',sender_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',sender_id)::text,true);
  rejected := false;
  begin perform public.send_lobby_game_invitation(target_key,'long','unknown',false,false);
  exception when invalid_parameter_value then rejected := true;end;
  if not rejected then raise exception 'Invalid dice mode was accepted';end if;
  rejected := false;
  begin perform public.send_lobby_game_invitation(target_key,'long','auto',null,false);
  exception when invalid_parameter_value then rejected := true;end;
  if not rejected then raise exception 'Missing cube choice was accepted';end if;
  rejected := false;
  begin perform public.send_lobby_game_invitation(target_key,'long','auto',false,null);
  exception when invalid_parameter_value then rejected := true;end;
  if not rejected then raise exception 'Missing spectator choice was accepted';end if;
  if combinations<>16 then raise exception 'Incomplete settings coverage';end if;
  raise notice 'Invitation settings: all 16 combinations passed';
end $settings_smoke$;
rollback;
