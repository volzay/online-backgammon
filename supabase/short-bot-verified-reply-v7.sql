begin;

-- Private per-position counterfactual evidence. Room retention must not erase lessons.
create table if not exists public.short_bot_reply_reviews (
  model_sha256 text not null,
  position_key text not null,
  source_training_id uuid references public.bot_training_games(id) on delete set null,
  source_decision_id text,
  report jsonb not null,
  completed_at timestamptz not null default now(),
  primary key (model_sha256, position_key),
  check (report->>'schema' = 'short-reply-review-v1')
);
create index if not exists short_bot_reply_source_idx
  on public.short_bot_reply_reviews(source_training_id,completed_at desc);
alter table public.short_bot_reply_reviews enable row level security;
revoke all on public.short_bot_reply_reviews from public, anon, authenticated;

create or replace function public.short_bot_reply_position_key(p_position jsonb, p_color text, p_dice jsonb)
returns text language sql immutable strict set search_path = public as $$
  select 'short-reply-v1|' || array_to_string(array(
    select case
      when n=0 then -coalesce((p_position->'bar'->>(case when p_color='white' then 'dark' else 'white' end))::int,0)
      when n=25 then coalesce((p_position->'bar'->>p_color)::int,0)
      else coalesce((p_position->'points'->(case when p_color='white' then n else 25-n end)::text->>'count')::int,0)
        * case when p_position->'points'->(case when p_color='white' then n else 25-n end)::text->>'color'=p_color then 1 else -1 end
      end from generate_series(0,25) n
  ),',') || '|' || least((p_dice->>0)::int,(p_dice->>1)::int)::text || ','
    || greatest((p_dice->>0)::int,(p_dice->>1)::int)::text
$$;
revoke all on function public.short_bot_reply_position_key(jsonb,text,jsonb) from public, anon, authenticated;

create or replace function public.get_short_bot_verified_lessons()
returns jsonb language sql stable security definer set search_path=public as $$
  select coalesce(jsonb_agg(lesson),'[]'::jsonb) from (
    select report->'lesson' as lesson from public.short_bot_reply_reviews
    where model_sha256='0a120dd6657913e9eba41a821419be65e236055bbfa10d70e77d050d46b0bc53'
      and report->'lesson'->>'schema'='short-reply-36-v1'
      and report->'lesson'->>'positionKey'=position_key
      and (report->'lesson'->>'diceOutcomes')::int=21
      and (report->'lesson'->>'diceWeight')::int=36
      and (report->'lesson'->>'chosenReplyEquity')::double precision
        - (report->'lesson'->>'baselineReplyEquity')::double precision >= 0.005
    order by (report->'lesson'->>'sourceSamples')::int desc, completed_at desc limit 512
  ) verified
$$;
revoke all on function public.get_short_bot_verified_lessons() from public;
grant execute on function public.get_short_bot_verified_lessons() to anon, authenticated;
notify pgrst,'reload schema';
commit;
