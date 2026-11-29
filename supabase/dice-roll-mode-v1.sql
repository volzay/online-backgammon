begin;
set local lock_timeout='5s';
alter table public.rooms add column if not exists dice_roll_mode text not null default 'auto'
  constraint rooms_dice_roll_mode_check check (dice_roll_mode in ('auto','manual'));

-- The creator chooses once; reconnects and rematches read the same setting.
create or replace function public.guard_room_dice_roll_mode()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if new.dice_roll_mode is distinct from old.dice_roll_mode then
    raise exception 'Dice roll mode is fixed when the room is created.' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function public.guard_room_dice_roll_mode() from public;
drop trigger if exists room_dice_roll_mode_guard on public.rooms;
create trigger room_dice_roll_mode_guard before update of dice_roll_mode on public.rooms
for each row execute function public.guard_room_dice_roll_mode();
notify pgrst,'reload schema';
commit;
