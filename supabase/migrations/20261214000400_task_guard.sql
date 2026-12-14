-- The account handler reads the space before locking the task. A reassignment
-- could make a first failed ownership lookup succeed on the second read.
-- Fail closed before entering that handler, and acquire the immutable task's
-- space lock first. The handler rechecks ownership after this lock is held.
create or replace function cg_private.dispatch(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  sid uuid;
begin
  if op in ('update_task','toggle_task','delete_task') then
    select space_id into sid from public.tasks where id=(d->>'id')::uuid
      and assignee_id=auth.uid() and archived_at is null;
    if not found then raise exception 'Task not available.'; end if;
    if sid is not null then perform cg_private.lock_space(sid); end if;
    return cg_private.account_action(op,d);
  elsif op in ('profile','create_task') then
    return cg_private.account_action(op,d);
  elsif op in ('create_space','invite','join','remove_member','send','resource') then
    return cg_private.space_action(op,d);
  elsif op='begin_review' then
    return cg_private.review_context((d->>'space_id')::uuid);
  elsif op in ('propose','save_draft','edit_draft') then
    return cg_private.proposal(op,d);
  elsif op in ('submit','dismiss','approve','reject') then
    return cg_private.review_action(op,d);
  end if;
  raise exception 'Unsupported action.';
end $$;

-- Guard all task mutation paths, including future privileged handlers.
create function cg_private.enforce_task() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op='DELETE' then
    if old.space_id is not null then raise exception 'Archive shared tasks instead.'; end if;
    return old;
  end if;
  if tg_op='UPDATE' and (new.version<>old.version+1 or new.created_by<>old.created_by
      or new.space_id is distinct from old.space_id or old.archived_at is not null) then
    raise exception 'Invalid task revision.';
  end if;
  if new.space_id is not null and new.archived_at is null then
    perform from public.space_members
      where space_id=new.space_id and user_id=new.assignee_id for key share;
    if not found then raise exception 'Choose an active member.'; end if;
  end if;
  return new;
end $$;
revoke all on function cg_private.enforce_task() from public,anon,authenticated;
create trigger cg_enforce_task before insert or update or delete on public.tasks
  for each row execute function cg_private.enforce_task();
