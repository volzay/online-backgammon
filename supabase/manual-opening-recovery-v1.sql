-- Resume an old manual room only before ANY reservation in its game epoch.
-- No board, match score, timestamp, epoch, receipt or random value is replaced.
begin;
set local lock_timeout='5s';
create or replace function public.resume_manual_opening(p_room_code text,p_expected_version integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,private,auth as $$
declare target public.rooms%rowtype;next_state jsonb;
begin
 if coalesce(auth.role(),'')<>'service_role' then
  raise exception 'Service-role authentication required.'using errcode='42501';end if;
 select * into target from public.rooms where code=upper(trim(p_room_code))for update;
 if not found then raise exception 'Room not found.'using errcode='P0002';end if;
 if target.game_version is distinct from p_expected_version then
  raise exception 'Game version changed.'using errcode='40001';end if;
 if target.status<>'joined' or not target.fair_dice_required
  or target.fair_dice_protocol<>'system-csprng-v1' or target.dice_roll_mode<>'manual'
  or target.game_state->>'openingDiceMode'is distinct from'opening-dice-v1'
  or target.game_state->>'phase'is distinct from'opening'
  or target.game_state?'individualOpening' or target.game_state?'individualDice'
  or not coalesce(private.fair_dice_clean_initial_state(target.game_state,target.variant),false)
  or target.game_state is null
  or exists(select 1 from private.fair_dice_requests where room_id=target.id and game_id=target.fair_dice_game_id)
 then return jsonb_build_object('ok',true,'upgraded',false,'version',target.game_version,'state',target.game_state);end if;
 next_state:=target.game_state||'{"individualOpening":"individual-v1","individualDice":[]}'::jsonb;
 perform set_config('nardu.fair_dice_commit_room',target.id::text,true);
 update public.rooms set game_state=next_state,game_version=game_version+1 where id=target.id;
 perform set_config('nardu.fair_dice_commit_room','',true);
 return jsonb_build_object('ok',true,'upgraded',true,'version',target.game_version+1,'state',next_state);
end $$;
revoke all on function public.resume_manual_opening(text,integer)from public,anon,authenticated,service_role;
grant execute on function public.resume_manual_opening(text,integer)to service_role;
notify pgrst,'reload schema';
commit;
