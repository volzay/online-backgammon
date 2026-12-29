begin;
set local lock_timeout = '4s';
-- Enable review only for results inserted after activation. Existing rows
-- keep the missing-value default 0, including on repeated deployments.
alter table public.rating_events
  add column if not exists review_version smallint not null default 0;
alter table public.rating_events
  alter column review_version set default 1;

-- A restored room can submit an old result for the first time. Keep the
-- first activation instant as a trigger argument across schema replays.
create or replace function public.guard_review_start()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if new.created_at < tg_argv[0]::timestamptz then
    new.review_version := 0;
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgrelid = 'public.rating_events'::regclass
      and tgname = 'guard_review_start'
  ) then
    execute format(
      'create trigger guard_review_start before insert on public.rating_events
       for each row execute function public.guard_review_start(%L)', clock_timestamp()
    );
  end if;
end;
$$;
notify pgrst, 'reload schema';
commit;
