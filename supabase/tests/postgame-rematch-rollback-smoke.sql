-- Synthetic players and legal no-roll concessions only; everything rolls back.
begin;
do $rematch_smoke$
#variable_conflict use_variable
declare
  sender uuid:=gen_random_uuid();recipient uuid:=gen_random_uuid();stranger uuid:=gen_random_uuid();
  suffix text:=upper(left(replace(gen_random_uuid()::text,'-',''),4));
  code text;initial jsonb;terminal jsonb;next_state jsonb;reply jsonb;request_id text;
  epoch bigint;board jsonb;version integer;old_game_id uuid;rejected boolean;current_user_id uuid;
  i integer;
begin
  if has_table_privilege('authenticated','private.room_rematch_sessions','SELECT')
    or has_table_privilege('anon','private.room_rematch_sessions','INSERT')
    or has_function_privilege('service_role','public.room_rematch_action(text,bigint,text,text)','EXECUTE') then
    raise exception 'Rematch metadata authority is too broad';
  end if;
  insert into auth.users(id,aud,role,email,raw_user_meta_data,created_at,updated_at) values
    (sender,'authenticated','authenticated','RematchA'||suffix||'@example.invalid',jsonb_build_object('nickname','RematchA'||suffix),now(),now()),
    (recipient,'authenticated','authenticated','RematchB'||suffix||'@example.invalid',jsonb_build_object('nickname','RematchB'||suffix),now(),now()),
    (stranger,'authenticated','authenticated','RematchC'||suffix||'@example.invalid',jsonb_build_object('nickname','RematchC'||suffix),now(),now());
  perform set_config('request.headers','{"x-client-info":"nardu-fair-dice-v36 nardu-fair-dice-v37"}',true);
  for i in 1..5 loop
    code:='RMA'||i||'-'||suffix;epoch:=1789680000000+i*1000;
    perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',sender)::text,true);
    perform set_config('request.jwt.claim.role','authenticated',true);
    perform set_config('request.jwt.claim.sub',sender::text,true);
    initial:=jsonb_build_object('variant','long','roomCode',code,'mode','remote','startedAt',epoch,
      'points','{"24":{"color":"white","count":15},"12":{"color":"dark","count":15}}'::jsonb,
      'off','{"white":0,"dark":0}'::jsonb,'bar','{"white":0,"dark":0}'::jsonb,'score','{"white":0,"dark":0}'::jsonb,
      'firstMoveDone','{"white":false,"dark":false}'::jsonb,'headPlayedThisTurn','{"white":false,"dark":false}'::jsonb,
      'turnMoves','[]'::jsonb,'dice','[]'::jsonb,'rolled','[]'::jsonb,'history','[]'::jsonb,'turn',null,
      'winner',null,'openingRoll',null,'finishedAt',null,'resultType',null,'phase','opening',
      'matchScore','{"white":0,"dark":0,"target":5,"recordedWinner":null}'::jsonb);
    insert into public.rooms(code,variant,status,host_user_id,host_name,host_registered)
      values(code,'long','waiting',sender,'RematchA'||suffix,true);
    perform set_config('request.jwt.claim.sub',recipient::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',recipient)::text,true);
    update public.rooms r set status='joined',guest_user_id=recipient,guest_name='RematchB'||suffix,guest_registered=true
      where r.code=code;
    terminal:=initial||jsonb_build_object('phase','over','winner','dark',
      'finishedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint,
      'history',jsonb_build_array(jsonb_build_object('resign',true,'color','white','winnerColor','dark')),
      'matchScore','{"white":0,"dark":1,"target":5,"recordedWinner":"dark"}'::jsonb);
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    perform set_config('request.jwt.claim.role','service_role',true);
    perform public.commit_fair_dice_state(code,initial,0,null);
    if i=1 then
      -- A winner can be shown locally while its final write is still in flight.
      -- Recording the player's exit must not wait for that final archive.
      perform set_config('request.jwt.claim.role','authenticated',true);
      perform set_config('request.jwt.claim.sub',sender::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',sender)::text,true);
      perform public.room_rematch_action(code,epoch,'leave');
      perform set_config('request.jwt.claim.role','service_role',true);
      perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    end if;
    perform public.commit_fair_dice_state(code,terminal,1,null);
    select r.game_state,r.game_version,r.fair_dice_game_id into board,version,old_game_id from public.rooms r where r.code=code;
    perform set_config('request.jwt.claim.role','authenticated',true);
    if i in (1,2) then
      current_user_id:=case i when 1 then sender else recipient end;
      perform set_config('request.jwt.claim.sub',current_user_id::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',current_user_id)::text,true);
      perform public.room_rematch_action(code,epoch,'leave');
      perform public.room_rematch_action(code,epoch,'leave');
      current_user_id:=case i when 1 then recipient else sender end;
      perform set_config('request.jwt.claim.sub',current_user_id::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',current_user_id)::text,true);
      reply:=public.room_rematch_action(code,epoch,'request');
      if reply->'available'<>'false'::jsonb then raise exception 'A departed player was invited again';end if;
    else
      perform set_config('request.jwt.claim.sub',sender::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',sender)::text,true);
      reply:=public.room_rematch_action(code,epoch,'request');request_id:=reply#>>'{rematch,id}';
      if reply#>>'{rematch,status}'<>'pending' or reply#>>'{rematch,requestedBy}'<>'white' then raise exception 'Invalid request';end if;
      if (public.room_rematch_action(code,epoch,'request'))#>>'{rematch,id}'<>request_id then raise exception 'Request retry duplicated consent';end if;
      rejected:=false;
      begin perform public.room_rematch_action(code,epoch,'accept',request_id);
      exception when sqlstate '55000' then rejected:=true;end;
      if not rejected then raise exception 'Requester accepted their own request';end if;
      perform set_config('request.jwt.claim.sub',stranger::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',stranger)::text,true);
      rejected:=false;
      begin perform public.room_rematch_action(code,epoch,'leave');
      exception when insufficient_privilege then rejected:=true;end;
      if not rejected then raise exception 'An outsider changed participation';end if;
      perform set_config('request.jwt.claim.sub',recipient::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',recipient)::text,true);
      if i>=4 then perform public.room_rematch_action(code,epoch,'accept',request_id);end if;
      if i<5 then
        perform public.room_rematch_action(code,epoch,'leave');
        reply:=public.room_rematch_action(code,epoch,'status');
        if reply->'available'<>'false'::jsonb then raise exception 'Waiting remained valid after departure';end if;
      end if;
    end if;
    if not exists(select 1 from public.rooms r where r.code=code and r.game_state=board and r.game_version=version) then
      raise exception 'Participation changed the final board, result, score, proofs or version';
    end if;
    next_state:=initial||jsonb_build_object('startedAt',epoch+1,'matchScore','{"white":0,"dark":1,"target":5,"recordedWinner":null}'::jsonb);
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    perform set_config('request.jwt.claim.role','service_role',true);
    if i<5 then
      rejected:=false;
      begin perform public.reset_fair_dice_game(code,next_state,version);
      exception when sqlstate '55000' then rejected:=true;end;
      if not rejected then raise exception 'Coordinator reset ignored departure';end if;
    else
      perform public.reset_fair_dice_game(code,next_state,version);
      perform set_config('request.jwt.claim.role','authenticated',true);
      perform set_config('request.jwt.claim.sub',recipient::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',recipient)::text,true);
      reply:=public.room_rematch_action(code,epoch,'leave');
      if reply->'stale'<>'true'::jsonb or not exists(select 1 from public.rooms r where r.code=code
        and r.game_state=next_state and r.game_version=version+1 and r.fair_dice_game_id<>old_game_id) then
        raise exception 'Old exit affected the next game';
      end if;
    end if;
  end loop;
  raise notice 'Postgame rematch: departure in both seats, pending/accepted cancellation, consent, epoch fencing passed';
end $rematch_smoke$;
rollback;
