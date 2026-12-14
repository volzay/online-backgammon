-- Requires request_guest_identity() and the existing chat RLS policies.
-- To revert in one transaction, drop the three restrictive policies and
-- restore the previous_gate below in place of registered_gate in the RPC.
begin;

-- Restrictive policies narrow existing permissions. FOR ALL applies USING to
-- reads and, when WITH CHECK is omitted, to new and updated rows as well.
-- A stale signed-in session must not grant chat access during guest play.
drop policy if exists "registered sessions only" on public.friend_messages;
create policy "registered sessions only" on public.friend_messages
as restrictive for all to anon, authenticated
using (
  (select auth.uid()) is not null
  and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  and (select public.request_guest_identity()) is null
);

drop policy if exists "registered sessions only" on public.room_messages;
create policy "registered sessions only" on public.room_messages
as restrictive for all to anon, authenticated
using (
  (select auth.uid()) is not null
  and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  and (select public.request_guest_identity()) is null
);

drop policy if exists "registered sessions only" on public.admin_player_messages;
create policy "registered sessions only" on public.admin_player_messages
as restrictive for all to anon, authenticated
using (
  (select auth.uid()) is not null
  and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  and (select public.request_guest_identity()) is null
);

-- This SECURITY DEFINER RPC bypasses table policies, including on retries.
-- Keep the existing function, its owner and ACLs. Abort on an unexpected body.
do $guard$
declare
  definition text := pg_get_functiondef('public.player_reply_to_admin(uuid,text,text)'::regprocedure);
  previous_gate text := $before$if auth.uid() is null then raise exception 'Auth session missing'; end if;$before$;
  registered_gate text := $after$if auth.uid() is null or auth.jwt() ->> 'is_anonymous' = 'true'
     or public.request_guest_identity() is not null then
    raise exception 'Registered account required' using errcode = '42501';
  end if;$after$;
begin
  if strpos(definition, registered_gate) > 0 then return; end if;
  if strpos(definition, previous_gate) = 0 then
    raise exception 'Unexpected player_reply_to_admin definition';
  end if;
  execute replace(definition, previous_gate, registered_gate);
end;
$guard$;

commit;
