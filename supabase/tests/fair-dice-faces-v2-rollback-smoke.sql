-- Disposable database after the v37, individual opening and faces v2 migrations.
-- All changes including activation are rolled back. Receipt signatures here are
-- placeholders because the service independently verifies them before SQL.
begin;
do $smoke$
declare
  q private.fair_dice_requests%rowtype;
  derived jsonb; changed jsonb; receipt jsonb; proof jsonb;
  initial jsonb; played jsonb; old_receipt jsonb;
  owner_proof text; guest text; headers jsonb; room_code text; fixture text;
  a integer; b integer; first_epoch uuid;
begin
  -- Same fixture as the v37 smoke. Require byte-for-byte JS agreement on
  -- the new stream and the original position-bound commitment.
  q.id := '22222222-2222-4222-8222-222222222222';
  q.game_id := '11111111-1111-4111-8111-111111111111';
  q.room_code := 'V37A-ABCD'; q.nonce := 1; q.variant := 'long';
  q.label := 'opening'; q.color := 'none'; q.position_hash := repeat('a',64);
  q.created_at := '2026-09-18T00:00:00.123Z'; q.protocol := 'system-csprng-v1';
  q.private_seed := repeat('1',64); q.client_seed := repeat('2',64); q.derivation := 2;
  q.commitment := private.system_fair_dice_commitment(q);
  derived := private.system_fair_dice_derived(q);
  if q.commitment <> '03a06d40fd7d8adb5f0521626416a58980e9e69b9ccd6c02b4c76236d59714d5'
     or private.system_fair_dice_request_hash(q) <> '1af0cb7c12db809c91f93b5804ad88bdda19dc3ab3428c4ec72be3681ba932a0'
     or derived->'dice' <> '[2,4]'::jsonb or derived->'counter' <> '0'::jsonb
     or derived#>>'{blocks,0}' <> '01dbf3d6a1a84c387d8ee1af6ebb5bb870a9849cf5f40e41746e1abfbede037b'
     or derived->>'sha256' <> '46e82c9df39085d6b29bbc3af6860442ec07d0293ba6a4e6582931e7c0170ccd' then
    raise exception 'V2 golden vector mismatch.';
  end if;
  q.position_hash := repeat('b',64);
  begin
    perform private.system_fair_dice_derived(q);
    raise exception 'V2 accepted a wrong board commitment.';
  exception when check_violation then null; end;
  q.nonce := 77; q.label := 'roll'; q.color := 'dark'; q.variant := 'short';
  q.commitment := private.system_fair_dice_commitment(q);
  changed := private.system_fair_dice_derived(q);
  if changed->'dice' <> derived->'dice' or changed->'blocks' <> derived->'blocks'
     or changed->>'sha256' = derived->>'sha256' then
    raise exception 'Changing context should change the receipt but preserve the face stream.';
  end if;
  q.private_seed := lpad('10',64,'0');
  q.commitment := private.system_fair_dice_commitment(q);
  derived := private.system_fair_dice_derived(q);
  q.label := 'opening'; q.color := 'none';
  q.commitment := private.system_fair_dice_commitment(q);
  changed := private.system_fair_dice_derived(q);
  if derived#>'{dice,0}' <> derived#>'{dice,1}' or derived->>'counter' <> '0'
     or changed->'dice' <> '[1,4]'::jsonb or changed->>'counter' <> '1' then
    raise exception 'Only an opening tie should advance the counter.';
  end if;

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform public.configure_fair_dice_policy(true);
  perform public.configure_fair_dice_protocol('system-csprng-v1');
  update private.fair_dice_settings set system_derivation=1 where singleton;
  foreach fixture in array array['legacy','auto','manual'] loop
    room_code := 'DRV2-' || translate(upper(substr(encode(extensions.gen_random_bytes(3), 'hex'), 1, 4)), '01', '23');
    owner_proof := 'gproof:' || encode(extensions.gen_random_bytes(32), 'hex');
    guest := private.guest_identity_from_proof(owner_proof);
    headers := jsonb_build_object('x-guest-id',guest,'x-guest-proof',owner_proof,
      'x-client-info','nardu-fair-dice-v36 nardu-fair-dice-v37');
    initial := jsonb_build_object(
      'variant','short','roomCode',room_code,'mode','bot','startedAt',1789680000000::bigint,
      'points','{"24":{"color":"white","count":2},"13":{"color":"white","count":5},"8":{"color":"white","count":3},"6":{"color":"white","count":5},"1":{"color":"dark","count":2},"12":{"color":"dark","count":5},"17":{"color":"dark","count":3},"19":{"color":"dark","count":5}}'::jsonb,
      'off','{"white":0,"dark":0}'::jsonb,'bar','{"white":0,"dark":0}'::jsonb,
      'score','{"white":0,"dark":0}'::jsonb,'firstMoveDone','{"white":false,"dark":false}'::jsonb,
      'headPlayedThisTurn','{"white":false,"dark":false}'::jsonb,
      'turnMoves','[]'::jsonb,'dice','[]'::jsonb,'rolled','[]'::jsonb,'history','[]'::jsonb,
      'turn',null,'winner',null,'openingRoll',null,'finishedAt',null,'resultType',null,
      'phase','opening','matchScore','{"white":0,"dark":0,"target":5,"recordedWinner":null}'::jsonb
    );
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('request.jwt.claim.role', 'anon', true);
    perform set_config('request.headers', headers::text, true);
    if fixture='legacy' then
      insert into public.rooms(code,variant,status,host_name,host_guest_id,host_registered,game_state,fair_dice_derivation)
        values(room_code,'short','joined','Legacy',guest,false,initial,2);
      old_receipt := public.reserve_fair_dice(room_code,'opening','none');
      update private.fair_dice_settings set system_derivation=2 where singleton;
      if old_receipt ? 'derivation' or public.reserve_fair_dice(room_code,'opening','none') <> old_receipt then
        raise exception 'Activation changed a pending v1 request.';
      end if;
      continue;
    end if;
    begin
      insert into public.rooms(code,variant,status,host_name,host_guest_id,host_registered,game_state)
        values(room_code,'short','joined','Stale',guest,false,initial);
      raise exception 'A stale client could create a v2 room.';
    exception when invalid_parameter_value then null; end;
    perform set_config('request.headers', (headers || '{"x-client-info":"nardu-fair-dice-v37 nardu-dice-faces-v2"}')::text, true);
    if fixture='manual' then
      initial := initial || '{"openingDiceMode":"opening-dice-v1","individualOpening":"individual-v1","individualDice":[]}';
    end if;
    insert into public.rooms(code,variant,status,host_name,host_guest_id,host_registered,game_state,dice_roll_mode,fair_dice_derivation)
      values(room_code,'short','joined','Faces',guest,false,initial,fixture,1);
    begin
      update public.rooms set fair_dice_derivation=1 where code=room_code;
      raise exception 'Room algorithm could be changed.';
    exception when insufficient_privilege then null; end;
    if fixture='manual' then
      receipt := public.reserve_fair_dice(room_code,'roll','white');
    else
      receipt := public.reserve_fair_dice(room_code,'opening','none');
    end if;
    first_epoch := (receipt->>'gameId')::uuid;
    if receipt->'derivation' is distinct from '2'::jsonb or receipt ? 'privateSeed' then
      raise exception 'Incorrect v2 reservation.';
    end if;
    select * into strict q from private.fair_dice_requests where id=(receipt->>'id')::uuid;
    begin
      update private.fair_dice_requests set derivation=1 where id=q.id;
      raise exception 'Reservation algorithm could be changed.';
    exception when insufficient_privilege then null; end;
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    perform set_config('request.jwt.claim.role','service_role',true);
    perform public.accept_system_fair_dice_client_seed(q.id,repeat('2',64),room_code,first_epoch,q.position_hash);
    select * into strict q from private.fair_dice_requests where id=(receipt->>'id')::uuid;
    derived := private.system_fair_dice_derived(q);
    proof := jsonb_build_object('protocol',q.protocol,'request',receipt,
      'requestHash',private.system_fair_dice_request_hash(q),'receiptSignature',repeat('b',128),
      'commitReveal',jsonb_build_object('serverSeed',q.private_seed,'clientSeed',q.client_seed,
        'counter',derived->'counter','blocks',derived->'blocks'),
      'dice',derived->'dice','sha256Input',derived->>'sha256Input','sha256',derived->>'sha256','rerolls',derived->'counter');
    begin
      perform public.commit_fair_dice_proof(q.id,proof #- '{request,derivation}');
      raise exception 'A stripped derivation marker was accepted.';
    exception when check_violation then null; end;
    if public.commit_fair_dice_proof(q.id,proof) <> proof or public.commit_fair_dice_proof(q.id,proof) <> proof then
      raise exception 'Commit retry changed proof.';
    end if;
    if fixture='manual' then
      played := initial || jsonb_build_object('individualDice',jsonb_build_array(proof));
      perform public.commit_individual_opening_die(room_code,played,0,q.id);
    else
      a := (proof#>>'{dice,0}')::integer; b := (proof#>>'{dice,1}')::integer;
      played := initial || jsonb_build_object('phase','opening-result','turn',case when a>b then 'white' else 'dark' end,
        'rolled',proof->'dice','openingRoll',jsonb_build_object('host',jsonb_build_object('die',a),'guest',jsonb_build_object('die',b),
          'winnerColor',case when a>b then 'white' else 'dark' end,'fairDiceProof',proof),
        'history',jsonb_build_array(jsonb_build_object('opening',true,'host',a,'guest',b,
          'sha256',proof->>'sha256','sha256Input',proof->>'sha256Input','fairDiceProof',proof)));
      perform public.commit_fair_dice_state(room_code,played,0,q.id);
      played := played || jsonb_build_object('phase','over','winner','dark','rolled','[]'::jsonb,
        'history',jsonb_build_array(jsonb_build_object('resign',true,'color','white','winnerColor','dark')) || (played->'history'));
      perform public.commit_fair_dice_state(room_code,played,1,null);
      update private.fair_dice_settings set system_derivation=1 where singleton;
      perform public.reset_fair_dice_game(room_code,initial,2);
    end if;
    perform set_config('request.jwt.claims','{"role":"anon"}',true);
    perform set_config('request.jwt.claim.role','anon',true);
    if fixture='manual' then
      receipt := public.reserve_fair_dice(room_code,'roll','dark');
      if receipt->>'nonce' <> '2' then raise exception 'Second die nonce mismatch.'; end if;
    else
      receipt := public.reserve_fair_dice(room_code,'opening','none');
      if (receipt->>'gameId')::uuid = first_epoch then raise exception 'Epoch was reused.'; end if;
      update private.fair_dice_settings set system_derivation=2 where singleton;
    end if;
    if receipt->'derivation' is distinct from '2'::jsonb or public.get_fair_dice_request(q.id)->'proof' <> proof then
      raise exception 'Manual opening or rematch failed to preserve the room version and proof.';
    end if;
  end loop;
end;
$smoke$;
rollback;
