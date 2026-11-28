begin;

create table public.v5_student_settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  display_name text not null default '' check (length(display_name) <= 100),
  bio text not null default '' check (length(bio) <= 1000),
  exam_date date,
  engagement_opt_in boolean not null default false
);
create table public.v5_demographics (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  region text not null default '' check (length(region) <= 80),
  training_stage text not null default '' check (training_stage in ('','Prospective student','Student','Graduate','Working technologist'))
);
create table public.v5_competencies (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  skill text not null check (skill in ('Chest','Abdomen','Upper extremity','Lower extremity','Spine','Patient transfer')),
  stage text not null check (stage in ('Observed','Practiced','Submitted for review')),
  primary key (user_id, skill)
);

alter table public.v5_student_settings enable row level security;
alter table public.v5_demographics enable row level security;
alter table public.v5_competencies enable row level security;
revoke all on public.v5_student_settings, public.v5_demographics, public.v5_competencies from anon, authenticated;
grant select, insert, update, delete on public.v5_student_settings, public.v5_demographics, public.v5_competencies to authenticated;
create policy v5_own_settings on public.v5_student_settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy v5_own_demographics on public.v5_demographics for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy v5_own_competencies on public.v5_competencies for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('v5-student-avatars', 'v5-student-avatars', false, 2097152, array['image/png','image/jpeg','image/webp']);
create policy v5_own_avatar on storage.objects for all to authenticated
  using (bucket_id = 'v5-student-avatars' and name = (select auth.uid())::text || '/avatar')
  with check (bucket_id = 'v5-student-avatars' and name = (select auth.uid())::text || '/avatar');

create function public.v5_instructor_students(p_offset integer default 0)
returns table (
  user_id uuid, display_name text, bio text, last_sign_in_at timestamptz,
  attempts integer, correct integer, latest_snapshot numeric, membership text,
  active_until timestamptz, competencies_submitted bigint
)
language plpgsql security definer set search_path = '' stable as $$
begin
  if auth.uid() is null or not exists (select 1 from public.instructors i where i.user_id = auth.uid()) then
    raise exception 'Instructor access required' using errcode = '42501';
  end if;
  return query
    select u.id, coalesce(nullif(s.display_name,''), p.full_name, 'Student'), coalesce(s.bio,''),
      u.last_sign_in_at, case when l.progress->>'attempts' ~ '^[0-9]{1,8}$' then (l.progress->>'attempts')::integer else 0 end,
      case when l.progress->>'correct' ~ '^[0-9]{1,8}$' then (l.progress->>'correct')::integer else 0 end,
      (select a.score from public.student_progress a where a.user_id = u.id order by a.completed_at desc nulls last, a.id desc limit 1),
      coalesce(m.plan,'free'), m.active_until,
      (select count(*) from public.v5_competencies c where c.user_id = u.id and c.stage = 'Submitted for review')
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.v5_student_settings s on s.user_id = u.id
    left join public.launch_progress l on l.user_id = u.id
    left join public.memberships m on m.user_id = u.id
    where not u.is_anonymous and not exists (select 1 from public.instructors i where i.user_id = u.id)
    order by u.created_at desc, u.id
    limit 50 offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.v5_instructor_students(integer) from public, anon;
grant execute on function public.v5_instructor_students(integer) to authenticated;

create table public.v5_billing_customers (
  user_id uuid primary key references auth.users on delete cascade,
  customer_id text not null unique
);
create table public.v5_test_entitlements (
  user_id uuid primary key references auth.users on delete cascade,
  plan text check (plan in ('starter','registry','vip')),
  active_until timestamptz
);
alter table public.v5_billing_customers enable row level security;
alter table public.v5_test_entitlements enable row level security;
revoke all on public.v5_billing_customers, public.v5_test_entitlements from anon, authenticated;
grant select, insert, update on public.v5_billing_customers, public.v5_test_entitlements to service_role;
grant select on public.v5_test_entitlements to authenticated;
create policy v5_read_test_entitlement on public.v5_test_entitlements for select to authenticated
  using ((select auth.uid()) = user_id);

create table public.v5_member_resources (
  id bigint generated always as identity primary key,
  title text not null,
  content text not null,
  minimum_plan text not null check (minimum_plan in ('starter','registry','vip'))
);
alter table public.v5_member_resources enable row level security;
revoke all on public.v5_member_resources from anon, authenticated;
grant select on public.v5_member_resources to authenticated;
create policy v5_read_member_resources on public.v5_member_resources for select to authenticated using (
  exists (
    select 1 from public.v5_test_entitlements e
    where e.user_id = (select auth.uid()) and e.active_until > now()
    and array_position(array['starter','registry','vip'],e.plan) >=
        array_position(array['starter','registry','vip'],minimum_plan)
  )
);

commit;
