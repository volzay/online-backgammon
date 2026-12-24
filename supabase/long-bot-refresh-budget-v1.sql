-- Apply last, after schema.sql or the legacy v34 installer. Keep the existing
-- job ID and its history. Run after draining any previously queued attempts.
begin;
set local lock_timeout = '4s';
do $migration$
declare
  job record;
begin
  select * into strict job from cron.job
    where jobname = 'refresh-long-bot-experience-v34'
      and database = current_database() and username = current_user;
  if position('private.refresh_long_bot_experience_cache(' in job.command) = 0 then
    raise exception 'Unrecognized v34 job, leaving it untouched';
  end if;
  -- Two slots protect global refresh and the oldest personalized cache.
  -- Keep the time budget shorter than the interval even if the server is busy.
  perform cron.alter_job(job.jobid, schedule := '* * * * *',
    command := $job$
      set statement_timeout = '45s';
      set lock_timeout = '2s';
      set max_parallel_workers_per_gather = 0;
      select private.refresh_long_bot_experience_cache(2);
    $job$, active := true);
end
$migration$;
commit;
