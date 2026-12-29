begin;
set local lock_timeout = '4s';
-- Enable review only for results inserted after activation. Existing rows
-- keep the missing-value default 0, including on repeated deployments.
alter table public.rating_events
  add column if not exists review_version smallint not null default 0;
alter table public.rating_events
  alter column review_version set default 1;
notify pgrst, 'reload schema';
commit;
