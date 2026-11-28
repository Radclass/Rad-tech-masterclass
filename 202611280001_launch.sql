begin;

create table public.launch_progress (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  progress jsonb not null check (jsonb_typeof(progress) = 'object' and octet_length(progress::text) <= 200000),
  revision integer not null default 0 check (revision >= 0)
);
alter table public.launch_progress enable row level security;
revoke all on public.launch_progress from public, anon, authenticated;
grant select, insert (user_id, progress), update (progress, revision) on public.launch_progress to authenticated;
create policy launch_progress_read on public.launch_progress for select to authenticated
  using ((select auth.uid()) = user_id);
create policy launch_progress_insert on public.launch_progress for insert to authenticated
  with check ((select auth.uid()) = user_id and revision = 0);
create policy launch_progress_update on public.launch_progress for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create table public.launch_entitlements (
  user_id uuid references auth.users(id) on delete cascade,
  tier text not null check (tier in ('crash-course', 'mentorship')),
  checkout_id text not null unique,
  primary key (user_id, tier)
);
alter table public.launch_entitlements enable row level security;
revoke all on public.launch_entitlements from public, anon, authenticated;
grant select (user_id, tier) on public.launch_entitlements to authenticated;
grant select, insert on public.launch_entitlements to service_role;
create policy launch_entitlement_read on public.launch_entitlements for select to authenticated
  using ((select auth.uid()) = user_id);

commit;
