-- Only table reads and the tightly scoped cg_action entry point are public APIs.
-- All names in privileged code are schema-qualified. Helpers live outside PostgREST.
create schema cg_private;
revoke all on schema cg_private from public, anon, authenticated;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null check (length(trim(display_name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create table public.settings (
  id uuid primary key references public.profiles on delete cascade,
  timezone text not null check (length(timezone) between 1 and 100)
);
-- No row contents from a shared space are broadcast. Receive an invalidation,
-- then refetch under current RLS. This also works after a membership is removed.
create table public.sync_events (
  id uuid primary key references public.profiles on delete cascade,
  changed_at timestamptz not null default now()
);
create table public.spaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  description text not null default '' check (length(description) <= 2000),
  created_by uuid not null references public.profiles,
  created_at timestamptz not null default now()
);
create table public.space_members (
  space_id uuid not null references public.spaces,
  user_id uuid not null references public.profiles,
  role text not null check (role in ('member','owner')),
  joined_at timestamptz not null default now(),
  primary key (space_id,user_id)
);
create index members_by_user on public.space_members(user_id,space_id);
create table public.space_invites (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces,
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles,
  expires_at timestamptz not null default now() + interval '24 hours',
  consumed_at timestamptz,
  revoked_at timestamptz
);
create index invites_by_space on public.space_invites(space_id,expires_at);
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces,
  sender_id uuid not null references public.profiles,
  body text not null check (length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default clock_timestamp(),
  client_message_id uuid not null,
  unique (sender_id,client_message_id)
);
create index messages_by_space on public.messages(space_id,created_at desc,id desc);
create table public.resources (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces,
  created_by uuid not null references public.profiles,
  title text not null check (length(trim(title)) between 1 and 160),
  url text not null check (
    length(url) <= 2048 and url !~ '[[:space:][:cntrl:]]'
    and url ~* '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?([/?#].*)?$'
  ),
  created_at timestamptz not null default now()
);
create index resources_by_space on public.resources(space_id,created_at);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  space_id uuid references public.spaces,
  created_by uuid not null references public.profiles,
  assignee_id uuid not null references public.profiles,
  title text not null check (length(trim(title)) between 1 and 160),
  description text not null default '' check (length(description) <= 2000),
  priority text not null default 'normal' check (priority in ('low','normal','high')),
  status text not null default 'open' check (status in ('open','completed')),
  due_date date check (due_date between date '0001-01-01' and date '9999-12-31'),
  completed_at timestamptz,
  archived_at timestamptz,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (space_id is not null or (created_by = assignee_id and archived_at is null)),
  check ((status = 'completed') = (completed_at is not null))
);
create index tasks_by_user on public.tasks(assignee_id,due_date);
create index tasks_by_space on public.tasks(space_id,status,updated_at desc);
create table public.subtasks (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks on delete cascade,
  title text not null check (length(trim(title)) between 1 and 160),
  completed boolean not null default false,
  position integer not null check (position between 0 and 49),
  unique (task_id,position)
);
create table public.ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces,
  requested_by uuid not null references public.profiles,
  origin text not null check (origin in ('manual','message')),
  kind text not null check (kind in ('new_task','change_task','clarification')),
  target_task_id uuid references public.tasks,
  base_version integer check (base_version > 0),
  proposed_payload jsonb not null check (jsonb_typeof(proposed_payload) = 'object'),
  evidence_message_ids uuid[] not null default '{}',
  required_approvers uuid[] not null default '{}',
  fingerprint text not null,
  status text not null check (status in ('draft','pending','approved','dismissed','rejected','stale')),
  approved_task_id uuid references public.tasks,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'change_task') = (target_task_id is not null and base_version is not null)),
  check ((status = 'approved') = (approved_task_id is not null)),
  check (origin = 'manual' or cardinality(evidence_message_ids) between 1 and 8),
  unique (space_id,fingerprint)
);
create index suggestions_by_target on public.ai_suggestions(target_task_id,status);
create index suggestions_by_space on public.ai_suggestions(space_id,status);
create table public.suggestion_approvals (
  suggestion_id uuid not null references public.ai_suggestions,
  user_id uuid not null references public.profiles,
  decision text not null check (decision in ('approve','reject')),
  decided_at timestamptz not null default now(),
  primary key (suggestion_id,user_id)
);
create table public.task_history (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks on delete cascade,
  actor_id uuid not null references public.profiles,
  suggestion_id uuid unique references public.ai_suggestions,
  before_state jsonb,
  after_state jsonb not null,
  evidence_message_ids uuid[] not null default '{}',
  changed_at timestamptz not null default clock_timestamp()
);
create index history_by_task on public.task_history(task_id,changed_at);

-- Policy helpers consult membership without recursively evaluating its policy.
-- These predicates can only disclose the caller's own visibility.
create function cg_private.member(sid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from public.space_members where space_id = sid and user_id = auth.uid())
$$;
create function cg_private.visible_profile(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select uid = auth.uid() or exists (
    select from public.space_members me join public.space_members other using (space_id)
    where me.user_id = auth.uid() and other.user_id = uid
  )
$$;

do $$
declare tbl text;
begin
  foreach tbl in array array['profiles','settings','spaces','space_members','space_invites',
     'messages','tasks','subtasks','resources','ai_suggestions','suggestion_approvals',
     'task_history','sync_events'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from public, anon, authenticated', tbl);
    if tbl <> 'space_invites' then
      execute format('grant select on public.%I to authenticated', tbl);
    end if;
  end loop;
  if exists (select from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.sync_events;
  end if;
end $$;

create policy read_profile on public.profiles for select to authenticated using (cg_private.visible_profile(id));
create policy read_settings on public.settings for select to authenticated using (id = (select auth.uid()));
create policy read_sync on public.sync_events for select to authenticated using (id = (select auth.uid()));
create policy read_space on public.spaces for select to authenticated using (cg_private.member(id));
create policy read_member on public.space_members for select to authenticated using (cg_private.member(space_id));
create policy read_message on public.messages for select to authenticated using (cg_private.member(space_id));
create policy read_resource on public.resources for select to authenticated using (cg_private.member(space_id));
create policy read_task on public.tasks for select to authenticated using (
  (space_id is null and assignee_id = (select auth.uid())) or cg_private.member(space_id)
);
create policy read_step on public.subtasks for select to authenticated using (
  exists(select from public.tasks t where t.id = task_id)
);
create policy read_history on public.task_history for select to authenticated using (
  exists(select from public.tasks t where t.id = task_id)
);
create policy read_suggestion on public.ai_suggestions for select to authenticated using (cg_private.member(space_id));
create policy read_approval on public.suggestion_approvals for select to authenticated using (
  exists(select from public.ai_suggestions s where s.id = suggestion_id)
);

create function cg_private.signup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  name_in text := left(trim(new.raw_user_meta_data->>'display_name'),60);
  tz text := new.raw_user_meta_data->>'timezone';
begin
  if not exists(select from pg_timezone_names where name = tz) then tz := 'UTC'; end if;
  insert into public.profiles (id,display_name) values (new.id,coalesce(nullif(name_in,''),'Member'));
  insert into public.settings (id,timezone) values (new.id,tz);
  insert into public.sync_events (id) values (new.id);
  return new;
end $$;
create trigger cg_initialize_profile after insert on auth.users
for each row execute function cg_private.signup();

-- Invalidate each affected account in a consistent order to avoid lock inversions.
create function cg_private.signal(sid uuid default null, removed uuid default null, profile_edit boolean default false)
returns void language sql set search_path = '' as $$
  update public.sync_events set changed_at = clock_timestamp() where id in (
    select id from public.sync_events
    where id = auth.uid() or id = removed or id in (
      select user_id from public.space_members
      where space_id = sid or (profile_edit and cg_private.member(space_id))
    ) order by id for update
  )
$$;
create function cg_private.lock_space(sid uuid, owner_only boolean default false)
returns void language plpgsql set search_path = '' as $$
begin
  perform from public.spaces where id = sid and cg_private.member(sid) for update;
  if not found or not exists(
    select from public.space_members where space_id = sid and user_id = auth.uid()
      and (not owner_only or role = 'owner')
  ) then raise exception 'You do not have access to this action.'; end if;
end $$;

create function cg_private.calendar_date(v text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if v is not null and v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Enter a valid calendar date.';
  end if;
  return v::date;
end $$;
create function cg_private.snapshot(t public.tasks) returns jsonb
language sql stable set search_path = '' as $$
  select to_jsonb(t) || jsonb_build_object('subtasks',coalesce(
    (select jsonb_agg(to_jsonb(s) order by s.position) from public.subtasks s where s.task_id = t.id),
    '[]'::jsonb))
$$;
create function cg_private.audit(t public.tasks, prior jsonb, proposal uuid default null, evidence uuid[] default '{}')
returns void language plpgsql set search_path = '' as $$
begin
  insert into public.task_history (task_id,actor_id,before_state,after_state,suggestion_id,evidence_message_ids)
    values (t.id,auth.uid(),prior,cg_private.snapshot(t),proposal,evidence);
  update public.ai_suggestions set status = 'stale', updated_at = now()
    where target_task_id = t.id and status in ('draft','pending')
      and base_version <> t.version and id is distinct from proposal;
end $$;

create function cg_private.account_action(op text, d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  sid uuid;
  t public.tasks;
  prior jsonb;
  complete boolean;
  steps jsonb := d->'subtasks';
begin
  if op = 'profile' then
    if not exists(select from pg_timezone_names where name = d->>'timezone') then
      raise exception 'Unknown time zone.';
    end if;
    update public.profiles set display_name = trim(d->>'display_name') where id = me;
    update public.settings set timezone = d->>'timezone' where id = me;
    perform cg_private.signal(null,null,true);
    return (select to_jsonb(p) from public.profiles p where id = me);
  elsif op = 'create_task' then
    sid := (d->>'space_id')::uuid;
    if sid is not null then perform cg_private.lock_space(sid); end if;
    if coalesce((d->>'assignee_id')::uuid,me) <> me then
      raise exception 'Ask the assignee to confirm first.';
    end if;
    insert into public.tasks (created_by,assignee_id,space_id,title,description,priority,due_date)
      values (me,me,sid,trim(d->>'title'),coalesce(d->>'description',''),
        coalesce(d->>'priority','normal'),cg_private.calendar_date(d->>'due_date'))
      returning * into t;
  else
    select space_id into sid from public.tasks
      where id = (d->>'id')::uuid and assignee_id = me and archived_at is null;
    if sid is not null then perform cg_private.lock_space(sid); end if;
    select * into t from public.tasks
      where id = (d->>'id')::uuid and assignee_id = me and archived_at is null for update;
    if not found then raise exception 'Task not available.'; end if;
    if t.version is distinct from (d->>'version')::int then
      raise exception 'This task changed. Reopen it before saving.';
    end if;
    if (d ? 'space_id' and (d->>'space_id')::uuid is distinct from t.space_id)
      or (d ? 'assignee_id' and (d->>'assignee_id')::uuid is distinct from me) then
      raise exception 'You cannot move or reassign a task here.';
    end if;
    prior := cg_private.snapshot(t);
    if op = 'delete_task' and sid is null then
      delete from public.tasks where id = t.id;
      perform cg_private.signal();
      return jsonb_build_object('id',t.id);
    elsif op = 'delete_task' then
      t.archived_at := now();
    elsif op = 'toggle_task' then
      if jsonb_typeof(d->'completed') is distinct from 'boolean' then raise exception 'Expected completion status.'; end if;
      complete := (d->>'completed')::boolean;
      t.status := case when complete then 'completed' else 'open' end;
      t.completed_at := case when complete then coalesce(t.completed_at,now()) end;
    elsif op = 'update_task' then
      t.title := trim(coalesce(d->>'title',t.title));
      t.description := coalesce(d->>'description',t.description);
      t.priority := coalesce(d->>'priority',t.priority);
      if d ? 'due_date' then t.due_date := cg_private.calendar_date(d->>'due_date'); end if;
    else
      raise exception 'Unsupported action.';
    end if;
    update public.tasks set title=t.title,description=t.description,priority=t.priority,
      due_date=t.due_date,status=t.status,completed_at=t.completed_at,archived_at=t.archived_at,
      version=t.version+1,updated_at=now() where id=t.id returning * into t;
  end if;
  if op in ('create_task','update_task') and steps is not null then
    if jsonb_typeof(steps) <> 'array' or jsonb_array_length(steps) > 50 then
      raise exception 'Use at most 50 subtasks.';
    end if;
    delete from public.subtasks where task_id = t.id;
    insert into public.subtasks(task_id, title, completed, position)
      select t.id,trim(step->>'title'),coalesce((step->>'completed')::boolean,false), n-1
      from jsonb_array_elements(steps) with ordinality as items(step,n);
  end if;
  perform cg_private.audit(t,prior);
  perform cg_private.signal(sid);
  return to_jsonb(t);
end $$;

-- Later migrations extend this dispatcher, keeping the authentication guard
-- and the public function grant independent of individual feature handlers.
create function cg_private.dispatch(op text,d jsonb) returns jsonb
language sql set search_path = '' as $$
  select cg_private.account_action(op,d)
$$;
create function public.cg_action(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists(select from public.profiles where id=auth.uid()) then
    raise exception 'Sign in to continue.';
  end if;
  if action is null or jsonb_typeof(data) is distinct from 'object' or length(data::text) > 65536 then
    raise exception 'Invalid action input.';
  end if;
  return cg_private.dispatch(action,data);
end $$;
revoke all on all functions in schema cg_private from public, anon, authenticated;
grant execute on function cg_private.member(uuid), cg_private.visible_profile(uuid) to authenticated;
revoke all on function public.cg_action(text,jsonb) from public,anon,authenticated;
grant execute on function public.cg_action(text,jsonb) to authenticated;
