-- Install after fair-dice-v37. Installation keeps the current policy and all
-- reservations. Once the coordinator and browser support both derivations,
-- the database owner can enable v2 for NEW rooms only:
--   update private.fair_dice_settings set system_derivation=2
--   where singleton and enabled and protocol='system-csprng-v1'
--   returning enabled, protocol, system_derivation;
-- Use 1 for the reverse transition. Keep both verifiers for existing games.
begin;
set local lock_timeout='5s';

-- Constant defaults keep old rows on v1 without rewriting the proof ledger.
alter table private.fair_dice_settings add column if not exists system_derivation
  smallint not null default 1 check (system_derivation in (1, 2));
alter table public.rooms add column if not exists fair_dice_derivation smallint not null default 1;
alter table private.fair_dice_requests add column if not exists derivation smallint not null default 1;

-- Alphabetically after a_fair_dice_authoritative_room_guard. Stamp from the
-- server policy, even for direct room INSERTs. A reset changes the game ID
-- but keeps the room's original algorithm. The header only gates stale UIs.
create or replace function private.guard_fair_dice_room_derivation()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare client_info text;
begin
  if tg_op = 'INSERT' then
    new.fair_dice_derivation := 1;
    if new.fair_dice_required and new.fair_dice_protocol = 'system-csprng-v1' then
      select system_derivation into strict new.fair_dice_derivation
        from private.fair_dice_settings where singleton;
    end if;
  elsif new.fair_dice_derivation is distinct from old.fair_dice_derivation then
    raise exception 'The room dice derivation is immutable.' using errcode = '42501';
  elsif old.status <> 'waiting' or new.status <> 'joined' then
    return new;
  end if;
  if new.fair_dice_derivation = 2 then
    client_info := coalesce(nullif(current_setting('request.headers', true), '')::jsonb->>'x-client-info', '');
    if client_info !~ '(^|[[:space:]])nardu-dice-faces-v2([[:space:]]|$)' then
      raise exception 'Обновите страницу для игры с новой версией подтверждённых бросков.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_fair_dice_room_derivation() from public, anon, authenticated, service_role;
drop trigger if exists b_fair_dice_derivation on public.rooms;
create trigger b_fair_dice_derivation before insert or update of fair_dice_derivation, status on public.rooms
for each row execute function private.guard_fair_dice_room_derivation();

-- reserve_fair_dice already locks the room. Carry its version into the
-- permanent receipt before returning it, including individual opening dice.
-- This also preserves verification when a room is later deleted (FK SET NULL).
create or replace function private.guard_fair_dice_request_derivation()
returns trigger language plpgsql set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    new.derivation := 1;
    if new.protocol = 'system-csprng-v1' then
      select fair_dice_derivation into strict new.derivation
        from public.rooms where id = new.room_id and fair_dice_game_id = new.game_id;
    end if;
  elsif new.derivation is distinct from old.derivation then
    raise exception 'The reservation dice derivation is immutable.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_fair_dice_request_derivation() from public, anon, authenticated, service_role;
drop trigger if exists fair_dice_request_derivation on private.fair_dice_requests;
create trigger fair_dice_request_derivation before insert or update of derivation on private.fair_dice_requests
for each row execute function private.guard_fair_dice_request_derivation();

-- Preserve the exact old JSON shape and signature inputs. V2 signs the
-- derivation number together with the position and the original commitment.
create or replace function private.fair_dice_request_json(p_request private.fair_dice_requests)
returns jsonb language sql stable set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'id', (p_request).id, 'roomCode', (p_request).room_code,
    'gameId', (p_request).game_id, 'nonce', (p_request).nonce,
    'label', (p_request).label, 'color', (p_request).color,
    'variant', (p_request).variant,
    'createdAt', to_char((p_request).created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'positionHash', (p_request).position_hash
  ) || case when (p_request).protocol = 'system-csprng-v1'
    then jsonb_build_object('commitment', (p_request).commitment)
      || case when (p_request).derivation = 2 then '{"derivation":2}'::jsonb else '{}'::jsonb end
    else jsonb_build_object('round', (p_request).round) end
$$;
revoke all on function private.fair_dice_request_json(private.fair_dice_requests)
from public, anon, authenticated, service_role;

-- Independently bind the service-signed request hash to the actual DB receipt.
create or replace function private.system_fair_dice_request_hash(p_request private.fair_dice_requests)
returns text language sql stable strict set search_path = pg_catalog, extensions
as $$
  select encode(extensions.digest(convert_to(
    '[' || to_json(case when (p_request).derivation = 2
      then 'nardu/system-csprng/v2' else 'nardu/system-csprng/v1' end)::text
    || ',' || to_json((p_request).id::text)::text
    || ',' || to_json((p_request).room_code)::text
    || ',' || to_json((p_request).game_id::text)::text
    || ',' || (p_request).nonce::text
    || ',' || to_json((p_request).label)::text
    || ',' || to_json((p_request).color)::text
    || ',' || to_json((p_request).variant)::text
    || ',' || to_json((p_request).commitment)::text
    || ',' || to_json(to_char((p_request).created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text
    || ',' || to_json((p_request).position_hash)::text
    || case when (p_request).derivation = 2 then ',2]' else ']' end, 'UTF8'), 'sha256'), 'hex')
$$;
revoke all on function private.system_fair_dice_request_hash(private.fair_dice_requests)
from public, anon, authenticated, service_role;

-- SQL reproduces HMAC/rejection sampling from counter zero. No supplied dice,
-- counter, blocks, strategy, timestamps, or bot inputs can choose the result.
create or replace function private.system_fair_dice_derived(p_request private.fair_dice_requests)
returns jsonb language plpgsql stable strict set search_path = pg_catalog, extensions
as $$
declare
  context_text text;
  hash text := private.system_fair_dice_request_hash(p_request);
  counter_value integer; block_value integer; byte_index integer; byte_value integer;
  blocks text[]; physical_dice integer[]; block_bytes bytea; message text; result_input text;
begin
  if p_request.protocol <> 'system-csprng-v1' or p_request.client_seed is null
     or private.system_fair_dice_commitment(p_request) is distinct from p_request.commitment then
    raise exception 'A matching immutable commit/reveal reservation is required.' using errcode = '23514';
  end if;
  if coalesce(p_request.derivation, 1) = 1 then
    context_text := private.system_fair_dice_context(p_request);
  elsif p_request.derivation <> 2 then
    raise exception 'Unknown dice derivation.' using errcode = '23514';
  end if;
  for counter_value in 0..1024 loop
    blocks := array[]::text[];
    physical_dice := array[]::integer[];
    for block_value in 0..15 loop
      -- The v2 face stream uses only the two seeds and deterministic
      -- stream indices. Position, player, score and clock stay out of it.
      if p_request.derivation = 2 then
        message := '["nardu/system-dice-hmac/v2",' || to_json(p_request.client_seed)::text
          || ',' || counter_value::text || ',' || block_value::text || ']';
      else
        message := '["nardu/system-dice-hmac/v1",' || to_json(context_text)::text
          || ',' || to_json(p_request.client_seed)::text
          || ',' || counter_value::text || ',' || block_value::text || ']';
      end if;
      block_bytes := extensions.hmac(convert_to(message, 'UTF8'), decode(p_request.private_seed, 'hex'), 'sha256');
      blocks := array_append(blocks, encode(block_bytes, 'hex'));
      for byte_index in 0..31 loop
        byte_value := get_byte(block_bytes, byte_index);
        if byte_value < 252 then physical_dice := array_append(physical_dice, (byte_value % 6) + 1); end if;
        exit when cardinality(physical_dice) = 2;
      end loop;
      exit when cardinality(physical_dice) = 2;
    end loop;
    if cardinality(physical_dice) <> 2 then
      raise exception 'Deterministic dice stream exhausted.' using errcode = '23514';
    end if;
    if p_request.label = 'opening' and physical_dice[1] = physical_dice[2] then continue; end if;
    result_input := '[' || to_json(case when p_request.derivation = 2
      then 'nardu/system-csprng-result/v2' else 'nardu/system-csprng-result/v1' end)::text
      || ',' || to_json(hash)::text || ',' || to_json(p_request.private_seed)::text
      || ',' || to_json(p_request.client_seed)::text || ',' || counter_value::text
      || ',' || array_to_json(blocks)::text || ',' || array_to_json(physical_dice)::text || ']';
    return jsonb_build_object('counter', counter_value, 'blocks', to_jsonb(blocks),
      'dice', to_jsonb(physical_dice), 'sha256Input', result_input,
      'sha256', encode(extensions.digest(convert_to(result_input, 'UTF8'), 'sha256'), 'hex'));
  end loop;
  raise exception 'Deterministic opening counter exhausted.' using errcode = '23514';
end;
$$;
revoke all on function private.system_fair_dice_derived(private.fair_dice_requests)
from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
