-- Test database only. Exercise the real version locks, epoch reset and
-- pending roll cancellation, without waiting two minutes or touching users.
begin;
do $smoke$
#variable_conflict use_variable
declare
  host uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid();
  suffix text:=upper(left(replace(host::text,'-',''),4));
  code text:='CLKA-'||suffix;
  sample record;
  initial jsonb; timed jsonb; terminal jsonb; snapshot jsonb;
  receipt jsonb; prior_epoch uuid; epoch bigint:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  host_claims text:=jsonb_build_object('role','authenticated','sub',host)::text;
  guest_claims text:=jsonb_build_object('role','authenticated','sub',guest)::text;
begin
  update private.fair_dice_settings set enabled=true,protocol='system-csprng-v1';
  insert into auth.users(id,aud,role,email,raw_user_meta_data,created_at,updated_at) values
    (host,'authenticated','authenticated','ClockA'||suffix||'@example.invalid',jsonb_build_object('nickname','ClockA'||suffix),now(),now()),
    (guest,'authenticated','authenticated','ClockB'||suffix||'@example.invalid',jsonb_build_object('nickname','ClockB'||suffix),now(),now());
  perform set_config('request.headers','{"x-client-info":"nardu-fair-dice-v36 nardu-fair-dice-v37"}',true);
  perform set_config('request.jwt.claims',host_claims,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',host::text,true);
  for sample in select * from (values
    ('long',null,0,true), ('short',100,0,true),
    ('long',3,120,true), ('long',3,180,true), ('short',3,120,true), ('short',3,180,true),
    ('long',5,300,true), ('long',5,600,true), ('short',5,300,true),
    ('long',7,840,true), ('short',7,840,true), ('short',9,1080,true),
    ('long',null,120,false), ('short',5,600,false), ('long',9,1080,false),
    ('short',7,-1,false), ('short',3,8,false)
  ) cases(variant,target,seconds,allowed) loop
    begin
      insert into public.rooms(code,variant,status,host_user_id,host_name,host_registered,match_target,match_clock_seconds)
        values(code,sample.variant,'waiting',host,'ClockA'||suffix,true,sample.target,sample.seconds);
      if not sample.allowed then raise exception 'Unexpectedly accepted %',sample; end if;
      raise exception using errcode='ZX001'; -- roll back each successful insert
    exception when sqlstate 'ZX001' then null;
      when check_violation then if sample.allowed then raise;end if;
    end;
  end loop;

  initial:=jsonb_build_object('variant','long','roomCode',code,'mode','remote','startedAt',epoch,
    'points','{"24":{"color":"white","count":15},"12":{"color":"dark","count":15}}'::jsonb,
    'off','{"white":0,"dark":0}'::jsonb,'bar','{"white":0,"dark":0}'::jsonb,'score','{"white":0,"dark":0}'::jsonb,
    'firstMoveDone','{"white":false,"dark":false}'::jsonb,'headPlayedThisTurn','{"white":false,"dark":false}'::jsonb,
    'turnMoves','[]'::jsonb,'dice','[]'::jsonb,'rolled','[]'::jsonb,'history','[]'::jsonb,'turn',null,
    'winner',null,'openingRoll',null,'finishedAt',null,'resultType',null,'phase','opening',
    'matchClock',jsonb_build_object('seconds',120,'at',epoch,'white',120000,'dark',120000,'active',null,'delayMs',0),
    'matchScore','{"white":0,"dark":0,"target":3,"recordedWinner":null}'::jsonb);

  -- Bot hosts insert an initial snapshot directly. Require untouched banks
  -- and ensure that even a supplied timestamp is replaced by the server.
  timed:=jsonb_set(initial,'{matchClock,at}','1'::jsonb)
    ||'{"mode":"bot","analysis":{"mode":"bot","playerColor":"white"}}'::jsonb;
  begin
    insert into public.rooms(code,variant,status,host_user_id,host_name,host_registered,guest_name,match_target,match_clock_seconds,game_state)
    values(code,'long','joined',host,'ClockA'||suffix,true,'Bot',3,120,jsonb_set(timed,'{matchClock,dark}','5000'::jsonb));
    raise exception 'Bot host chose an arbitrary initial bank';
  exception when check_violation then null;end;
  begin
    insert into public.rooms(code,variant,status,host_user_id,host_name,host_registered,guest_name,match_target,match_clock_seconds,game_state)
    values(code,'long','joined',host,'ClockA'||suffix,true,'Bot',3,120,timed);
    snapshot:=public.touch_fair_dice_presence(code);
    if snapshot->'matchClockSeconds' is distinct from '120'::jsonb
      or not exists(select 1 from public.rooms r where r.code=code and
        (r.game_state#>>'{matchClock,at}')::bigint=floor(extract(epoch from r.created_at)*1000)::bigint) then
      raise exception 'Missing bot clock or server timestamp';
    end if;
    raise exception using errcode='ZX001';
  exception when sqlstate 'ZX001' then null;end;

  insert into public.rooms(code,variant,status,host_user_id,host_name,host_registered,match_target,match_clock_seconds)
    values(code,'long','waiting',host,'ClockA'||suffix,true,3,120);
  begin
    update public.rooms r set match_clock_seconds=180 where r.code=code;
    raise exception 'Changed the time control';
  exception when sqlstate '22023' then null;end;
  perform set_config('request.jwt.claim.sub',guest::text,true);
  perform set_config('request.jwt.claims',guest_claims,true);
  update public.rooms r set status='joined',guest_user_id=guest,guest_name='ClockB'||suffix,guest_registered=true where r.code=code;
  snapshot:=public.touch_fair_dice_presence(code);
  if snapshot->'matchClockSeconds' is distinct from '120'::jsonb or snapshot->'serverNowMs' is null then
    raise exception 'Coordinator missing the trusted control or current time';
  end if;
  prior_epoch:=(snapshot->>'gameId')::uuid;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform set_config('request.jwt.claim.role','service_role',true);
  begin
    perform public.commit_fair_dice_state(code,initial-'matchClock',0,null);
    raise exception 'Timed room accepted no clock';
  exception when check_violation then null;end;
  perform public.commit_fair_dice_state(code,initial,0,null);
  terminal:=initial||jsonb_build_object('phase','over','winner','dark','finishedAt',epoch+1,
    'history','[{"resign":true,"color":"white","winnerColor":"dark"}]'::jsonb,
    'matchClock',jsonb_build_object('seconds',120,'at',epoch,'white',100000,'dark',99000,'active',null,'delayMs',0),
    'matchScore','{"white":0,"dark":2,"target":3,"recordedWinner":"dark"}'::jsonb);
  perform public.commit_fair_dice_state(code,terminal,1,null);
  initial:=initial||jsonb_build_object('startedAt',epoch+2,'matchClock',terminal->'matchClock',
    'matchScore','{"white":0,"dark":2,"target":3,"recordedWinner":null}'::jsonb);
  perform public.reset_fair_dice_game(code,initial,2);
  if not exists(select 1 from public.rooms r where r.code=code and r.status='joined' and r.game_version=3
      and r.archived_at is null and r.game_state=initial and r.fair_dice_game_id<>prior_epoch) then
    raise exception 'Continuation did not preserve the match or rotate the game epoch';
  end if;

  timed:=initial||jsonb_build_object('turn','white','phase','roll',
    'matchClock',jsonb_build_object('seconds',120,'at',epoch,'white',100000,'dark',99000,'active','white','delayMs',8000));
  perform public.commit_fair_dice_state(code,timed,3,null);
  terminal:=timed||jsonb_build_object('phase','over','winner','dark','finishedAt',epoch+3,
    'history','[{"timeout":true,"matchTimeout":true,"color":"white","winnerColor":"dark"}]'::jsonb,
    'matchClock',jsonb_build_object('seconds',120,'at',epoch,'white',0,'dark',99000,'active',null,'delayMs',0),
    'matchScore','{"white":0,"dark":3,"target":3,"recordedWinner":"dark"}'::jsonb);
  begin
    perform public.commit_fair_dice_state(code,terminal,4,null);
    raise exception 'Premature timeout accepted';
  exception when check_violation then null;end;
  -- Move the synthetic server snapshot into the past. Both players are
  -- connected, and a pending roll will still exist when the clock expires.
  timed:=jsonb_set(timed,'{matchClock,at}',to_jsonb(epoch-109000));
  perform public.commit_fair_dice_state(code,timed,4,null);
  perform set_config('request.jwt.claims',host_claims,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',host::text,true);
  receipt:=public.reserve_fair_dice(code,'roll','white');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform set_config('request.jwt.claim.role','service_role',true);
  begin
    perform public.commit_fair_dice_state(code,jsonb_set(terminal,'{matchScore,dark}','2'::jsonb),5,null);
    raise exception 'Partial award accepted after timeout';
  exception when check_violation then null;end;
  perform public.commit_fair_dice_state(code,terminal,5,null);
  if not exists(select 1 from private.fair_dice_requests q where q.id=(receipt->>'id')::uuid
      and q.cancelled_at is not null and q.consumed_at is null)
    or not exists(select 1 from public.rooms r where r.code=code and r.status='over' and r.game_version=6
      and r.game_state=terminal) then raise exception 'Lost receipt or terminal match state';end if;
end $smoke$;
rollback;
