-- Each click creates an independent signed source; its first face is the
-- player's one opening die. Normal turn entropy and old rounds are unchanged.
begin;
set local lock_timeout='5s';
create or replace function private.is_individual_opening(r public.rooms)
returns boolean language sql stable set search_path=pg_catalog as $$
 select r.dice_roll_mode='manual' and r.fair_dice_protocol='system-csprng-v1'
   and r.game_state->>'individualOpening'='individual-v1'
   and r.game_state->>'openingDiceMode'='opening-dice-v1'
   and r.game_state->>'phase'='opening'
   and jsonb_typeof(r.game_state->'individualDice')='array'
   and jsonb_array_length(r.game_state->'individualDice')<128
$$;
revoke all on function private.is_individual_opening(public.rooms) from public,anon,authenticated,service_role;
do $opening_conflict_upgrade$ declare original text;modified text;begin
 original:=pg_get_functiondef('public.reserve_fair_dice(text,text,text,text)'::regprocedure);
 modified:=replace(original,$previous$raise exception 'The other opening die is being committed.' using errcode='40001';$previous$,
  $current$raise exception 'The other opening die is being committed.' using errcode='23505';$current$);
 if modified<>original then execute modified;end if;
end $opening_conflict_upgrade$;
do $patch_0$ declare original text; modified text;begin
 original:=pg_get_functiondef('public.get_fair_dice_room(text)'::regprocedure);
 if position($new_0$'diceRollMode', target.dice_roll_mode, 'state', target.game_state, 'version', target.game_version,$new_0$ in original)>0 then return;end if;
 if (length(original)-length(replace(original,$old_0$'state', target.game_state, 'version', target.game_version,$old_0$,'')))/length($old_0$'state', target.game_state, 'version', target.game_version,$old_0$)<>1 then
   raise exception 'Unexpected installed function: public.get_fair_dice_room(text)';end if;
 modified:=replace(original,$old_0$'state', target.game_state, 'version', target.game_version,$old_0$,$new_0$'diceRollMode', target.dice_roll_mode, 'state', target.game_state, 'version', target.game_version,$new_0$);
 execute modified;
end $patch_0$;
do $patch_1$ declare original text; modified text;begin
 original:=pg_get_functiondef('public.reserve_fair_dice(text,text,text,text)'::regprocedure);
 if position($new_1$  -- individual-opening-dice-v1
  if private.is_individual_opening(target) then
    expected_label := 'roll'; expected_color := p_color;
    if p_color not in ('white','dark') or p_color is null
      or (jsonb_array_length(target.game_state->'individualDice') % 2 = 1
        and target.game_state#>>array['individualDice',(jsonb_array_length(target.game_state->'individualDice')-1)::text,'request','color'] = p_color)
    then raise exception 'Each player may roll one die per opening attempt.' using errcode='22023';end if;
  else
    expected_label := case target.game_state->>'phase' when 'opening' then 'opening' when 'roll' then 'roll' else null end;
    expected_color := case when expected_label = 'opening' then 'none' else target.game_state->>'turn' end;
  end if;$new_1$ in original)>0 then return;end if;
 if (length(original)-length(replace(original,$old_1$  expected_label := case target.game_state->>'phase' when 'opening' then 'opening' when 'roll' then 'roll' else null end;
  expected_color := case when expected_label = 'opening' then 'none' else target.game_state->>'turn' end;$old_1$,'')))/length($old_1$  expected_label := case target.game_state->>'phase' when 'opening' then 'opening' when 'roll' then 'roll' else null end;
  expected_color := case when expected_label = 'opening' then 'none' else target.game_state->>'turn' end;$old_1$)<>1 then
   raise exception 'Unexpected installed function: public.reserve_fair_dice(text,text,text,text)';end if;
 modified:=replace(original,$old_1$  expected_label := case target.game_state->>'phase' when 'opening' then 'opening' when 'roll' then 'roll' else null end;
  expected_color := case when expected_label = 'opening' then 'none' else target.game_state->>'turn' end;$old_1$,$new_1$  -- individual-opening-dice-v1
  if private.is_individual_opening(target) then
    expected_label := 'roll'; expected_color := p_color;
    if p_color not in ('white','dark') or p_color is null
      or (jsonb_array_length(target.game_state->'individualDice') % 2 = 1
        and target.game_state#>>array['individualDice',(jsonb_array_length(target.game_state->'individualDice')-1)::text,'request','color'] = p_color)
    then raise exception 'Each player may roll one die per opening attempt.' using errcode='22023';end if;
  else
    expected_label := case target.game_state->>'phase' when 'opening' then 'opening' when 'roll' then 'roll' else null end;
    expected_color := case when expected_label = 'opening' then 'none' else target.game_state->>'turn' end;
  end if;$new_1$);
 execute modified;
end $patch_1$;
do $patch_2$ declare original text; modified text;begin
 original:=pg_get_functiondef('public.reserve_fair_dice(text,text,text,text)'::regprocedure);
 if position($new_2$      if private.is_individual_opening(target) then
        raise exception 'The other opening die is being committed.' using errcode='23505';
      end if;
      raise exception 'An outstanding roll locks this position.' using errcode = '55000';$new_2$ in original)>0 then return;end if;
 if (length(original)-length(replace(original,$old_2$      raise exception 'An outstanding roll locks this position.' using errcode = '55000';$old_2$,'')))/length($old_2$      raise exception 'An outstanding roll locks this position.' using errcode = '55000';$old_2$)<>1 then
   raise exception 'Unexpected installed function: public.reserve_fair_dice(text,text,text,text)';end if;
 modified:=replace(original,$old_2$      raise exception 'An outstanding roll locks this position.' using errcode = '55000';$old_2$,$new_2$      if private.is_individual_opening(target) then
        raise exception 'The other opening die is being committed.' using errcode='23505';
      end if;
      raise exception 'An outstanding roll locks this position.' using errcode = '55000';$new_2$);
 execute modified;
end $patch_2$;
do $patch_3$ declare original text; modified text;begin
 original:=pg_get_functiondef('public.accept_system_fair_dice_client_seed(uuid,text,text,uuid,text)'::regprocedure);
 if position($new_3$     or (target.label = 'roll' and not private.is_individual_opening(room)
         and (room.game_state->>'phase' is distinct from 'roll'
         or room.game_state->>'turn' is distinct from target.color)) then$new_3$ in original)>0 then return;end if;
 if (length(original)-length(replace(original,$old_3$     or (target.label = 'roll' and (room.game_state->>'phase' is distinct from 'roll'
         or room.game_state->>'turn' is distinct from target.color)) then$old_3$,'')))/length($old_3$     or (target.label = 'roll' and (room.game_state->>'phase' is distinct from 'roll'
         or room.game_state->>'turn' is distinct from target.color)) then$old_3$)<>1 then
   raise exception 'Unexpected installed function: public.accept_system_fair_dice_client_seed(uuid,text,text,uuid,text)';end if;
 modified:=replace(original,$old_3$     or (target.label = 'roll' and (room.game_state->>'phase' is distinct from 'roll'
         or room.game_state->>'turn' is distinct from target.color)) then$old_3$,$new_3$     or (target.label = 'roll' and not private.is_individual_opening(room)
         and (room.game_state->>'phase' is distinct from 'roll'
         or room.game_state->>'turn' is distinct from target.color)) then$new_3$);
 execute modified;
end $patch_3$;
create or replace function public.commit_individual_opening_die(
 p_room_code text,p_next_state jsonb,p_expected_version integer,p_request_id uuid
)returns jsonb language plpgsql security definer set search_path=pg_catalog,private,auth as $$
declare
 target public.rooms%rowtype;q private.fair_dice_requests%rowtype;
 before_sources jsonb;after_sources jsonb;prefix jsonb;last_source jsonb;previous_source jsonb;
 n integer;k text;ready boolean;white_die integer;dark_die integer;win text;aggregate jsonb;event jsonb;inputs jsonb;
begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service-role authentication required.'using errcode='42501';end if;
 select * into target from public.rooms where code=upper(trim(p_room_code))for update;
 if not found or not coalesce(private.is_individual_opening(target),false)or target.status<>'joined'
 then raise exception 'No individual opening is active.'using errcode='55000';end if;
 if target.game_version is distinct from p_expected_version then raise exception 'Game version changed.'using errcode='40001';end if;
 select * into q from private.fair_dice_requests where id=p_request_id and room_id=target.id
  and game_id=target.fair_dice_game_id and consumed_at is null and cancelled_at is null for update;
 if not found or q.proof is null or q.label<>'roll' or q.color not in('white','dark')
   or q.position_hash is distinct from private.fair_dice_position_hash(target.game_state)
 then raise exception 'Opening die is not the outstanding issued proof.'using errcode='23514';end if;
 before_sources:=target.game_state->'individualDice';after_sources:=p_next_state->'individualDice';
 if jsonb_typeof(after_sources)is distinct from'array'then raise exception 'Opening receipts required.'using errcode='23514';end if;
 n:=jsonb_array_length(after_sources);
 select coalesce(jsonb_agg(value order by ord),'[]'::jsonb)into prefix
  from jsonb_array_elements(after_sources)with ordinality t(value,ord)where ord<n;
 last_source:=after_sources->(n-1);previous_source:=after_sources->(n-2);
 if n<>jsonb_array_length(before_sources)+1 or n>128 or prefix is distinct from before_sources
   or last_source is distinct from q.proof or q.nonce<>n
   or(n%2=0 and previous_source#>>'{request,color}'=q.color)
 then raise exception 'Opening receipts must append one die from the other player.'using errcode='23514';end if;
 foreach k in array array['points','bar','off','score','turnMoves','firstMoveDone','headPlayedThisTurn','matchScore',
 'startedAt','finishedAt','winner','resultType','variant','mode','roomCode','openingDiceMode','individualOpening']loop
   if p_next_state->k is distinct from target.game_state->k then
     raise exception 'An opening die cannot alter the board or game identity.'using errcode='23514';end if;
 end loop;
 if p_next_state#>'{analysis,playerColor}'is distinct from target.game_state#>'{analysis,playerColor}'
  or target.game_state->'history'<>'[]'::jsonb then raise exception 'Opening identity changed.'using errcode='23514';end if;
 ready:=n%2=0 and previous_source#>'{dice,0}'<>last_source#>'{dice,0}';
 if not ready then
   if p_next_state->>'phase'is distinct from'opening'or p_next_state->'turn'is distinct from'null'::jsonb
    or p_next_state->'history'is distinct from'[]'::jsonb or p_next_state->'rolled'is distinct from'[]'::jsonb
    or p_next_state->'dice'is distinct from'[]'::jsonb or coalesce(p_next_state->'openingRoll','null'::jsonb)<>'null'::jsonb
   then raise exception 'A missing die or tie cannot select the first player.'using errcode='23514';end if;
 else
   white_die:=case when q.color='white'then(last_source#>>'{dice,0}')::integer else(previous_source#>>'{dice,0}')::integer end;
   dark_die:=case when q.color='dark'then(last_source#>>'{dice,0}')::integer else(previous_source#>>'{dice,0}')::integer end;
   win:=case when white_die>dark_die then'white'else'dark'end;
   event:=p_next_state#>'{history,0}';aggregate:=event->'fairDiceProof';
   select jsonb_build_array('nardu/individual-opening/v1')||jsonb_agg(jsonb_build_array(value#>>'{request,id}',value#>>'{request,color}',value->>'sha256')order by ord)
    into inputs from jsonb_array_elements(after_sources)with ordinality t(value,ord);
   if jsonb_array_length(p_next_state->'history')<>1 or event->'opening'is distinct from'true'::jsonb
    or event->'openingMove'is distinct from'true'::jsonb
    or event->'host'is distinct from to_jsonb(white_die)or event->'guest'is distinct from to_jsonb(dark_die)
    or event->>'winnerColor'is distinct from win or (event->>'rerolls')::integer<>n/2-1
    or aggregate->>'kind'is distinct from'individual-opening-v1'or aggregate->>'protocol'is distinct from'system-csprng-v1'
    or aggregate->'sourceRolls'is distinct from after_sources or aggregate->'dice'is distinct from jsonb_build_array(white_die,dark_die)
    or aggregate#>>'{request,id}'is distinct from q.id::text or(aggregate#>>'{request,nonce}')::integer<>n
    or aggregate#>>'{request,gameId}'is distinct from q.game_id::text or aggregate#>>'{request,roomCode}'is distinct from target.code
    or aggregate#>>'{request,label}'is distinct from'opening'or aggregate#>>'{request,color}'is distinct from'none'
    or(aggregate->>'sha256Input')::jsonb is distinct from inputs
    or aggregate->>'sha256'is distinct from encode(extensions.digest(convert_to(aggregate->>'sha256Input','UTF8'),'sha256'),'hex')
    or event->>'sha256'is distinct from aggregate->>'sha256'or event->>'sha256Input'is distinct from aggregate->>'sha256Input'
    or p_next_state->>'phase'is distinct from'opening-result'or p_next_state->>'turn'is distinct from win
    or p_next_state->'rolled'is distinct from jsonb_build_array(white_die,dark_die)or p_next_state->'dice'is distinct from'[]'::jsonb
    or p_next_state#>'{openingRoll,fairDiceProof}'is distinct from aggregate
    or p_next_state#>>'{openingRoll,host,color}'is distinct from'white'or p_next_state#>>'{openingRoll,guest,color}'is distinct from'dark'
    or(p_next_state#>>'{openingRoll,host,die}')::integer<>white_die or(p_next_state#>>'{openingRoll,guest,die}')::integer<>dark_die
    or p_next_state#>>'{openingRoll,winnerColor}'is distinct from win
   then raise exception 'Opening result does not match both individually issued dice.'using errcode='23514';end if;
 end if;
 perform set_config('nardu.fair_dice_commit_room',target.id::text,true);
 update public.rooms set game_state=p_next_state,game_version=game_version+1 where id=target.id;
 perform set_config('nardu.fair_dice_commit_room','',true);
 update private.fair_dice_requests set consumed_at=clock_timestamp()where id=q.id;
 return jsonb_build_object('ok',true,'version',target.game_version+1,'state',p_next_state);
end $$;
revoke all on function public.commit_individual_opening_die(text,jsonb,integer,uuid)from public,anon,authenticated,service_role;
grant execute on function public.commit_individual_opening_die(text,jsonb,integer,uuid)to service_role;

notify pgrst,'reload schema';
commit;
