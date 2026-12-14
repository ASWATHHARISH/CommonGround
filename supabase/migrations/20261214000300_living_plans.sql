-- A clock can tie during bursts. A sequence local to each conversation
-- preserves send order without revealing activity in other spaces.
alter table public.messages add column position bigint;
with ordered as (
  select id,row_number() over(partition by space_id order by created_at,id) as pos
    from public.messages
)
update public.messages m set position=o.pos from ordered o where m.id=o.id;
alter table public.messages alter column position set not null;
alter table public.messages add unique(space_id,position);

create function cg_private.message_position() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- space_action already holds the space row lock until commit.
  select coalesce(max(position),0)+1 into new.position from public.messages where space_id=new.space_id;
  return new;
end $$;
revoke all on function cg_private.message_position() from public,anon,authenticated;
create trigger cg_message_position before insert on public.messages for each row
execute function cg_private.message_position();

-- The authorized context is a short-lived set of IDs and versions, never a
-- second copy of chat. A browser with a JWT can request a review manually.
-- Its output remains a member's draft. It cannot grant approval or write tasks.
create table cg_private.review_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles,
  space_id uuid not null references public.spaces,
  started_at timestamptz not null default clock_timestamp(),
  message_ids uuid[] not null,
  task_versions jsonb not null,
  accepted integer not null default 0 check (accepted between 0 and 8)
);
create index runs_by_member on cg_private.review_runs(user_id,space_id,started_at);
create index runs_by_time on cg_private.review_runs(started_at);
revoke all on cg_private.review_runs from public,anon,authenticated;

-- Preserve the first fingerprint after a human edits a draft. Re-running the
-- model on the original messages must not regenerate the unedited suggestion.
alter table public.ai_suggestions add column original_fingerprint text;
create index original_proposals on public.ai_suggestions(space_id,original_fingerprint);

create function cg_private.review_context(sid uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare
  chat jsonb;
  ids uuid[];
  work jsonb;
  versions jsonb;
  people jsonb;
begin
  perform cg_private.lock_space(sid);
  delete from cg_private.review_runs where started_at < clock_timestamp() - interval '5 minutes';
  if (select count(*) from cg_private.review_runs where space_id = sid and user_id = auth.uid()
        and started_at > clock_timestamp() - interval '1 minute') >= 3 then
    raise exception 'Review limit reached. Try again in a minute.';
  end if;

  with recent as (
    select id,space_id,sender_id,body,created_at,position from public.messages
      where space_id=sid order by position desc limit 50
  ), sized as (
    select *,sum(length(body)) over (order by position desc) as total from recent
  )
  select coalesce(jsonb_agg(to_jsonb(s) - 'total' - 'position' order by position),'[]'),
         coalesce(array_agg(id),'{}')
    into chat,ids from sized s where total <= 12000;

  with active as (
    select t.id,t.space_id,t.title,t.description,t.due_date,t.assignee_id,t.status,t.version,
      array(select distinct evidence from (
        select h.evidence_message_ids from public.task_history h
          where h.task_id=t.id and cardinality(h.evidence_message_ids)>0
          order by ((h.after_state->>'version')::int=1) desc,
            (h.after_state->>'version')::int desc limit 2
      ) revisions cross join lateral unnest(revisions.evidence_message_ids) evidence)
      as evidence_message_ids
      from public.tasks t where t.space_id=sid and t.status='open' and t.archived_at is null
      order by t.updated_at desc,t.id limit 50
  )
  select coalesce(jsonb_agg(to_jsonb(a)),'[]'),coalesce(jsonb_object_agg(id::text,version),'{}')
    into work,versions from active a;
  select jsonb_agg(jsonb_build_object('id',p.id,'display_name',p.display_name) order by p.id)
    into people from public.space_members m join public.profiles p on p.id=m.user_id where m.space_id=sid;

  insert into cg_private.review_runs(user_id,space_id,message_ids,task_versions)
    values (auth.uid(),sid,ids,versions);
  return jsonb_build_object('messages',chat,'tasks',work,'members',people,
    'timezone',(select timezone from public.settings where id=auth.uid()));
end $$;

-- Normalize the complete proposal, not a diff interpreted later in JavaScript.
-- For a deadline or ownership change, absence means preserve the old value.
create function cg_private.proposal(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  sid uuid := (d->>'space_id')::uuid;
  s public.ai_suggestions;
  old public.ai_suggestions;
  duplicate_row public.ai_suggestions;
  t public.tasks;
  selected_run uuid;
  label text;
  notes text;
  urgency text;
  owner_id uuid;
  deadline date;
  changed text[] := '{}';
  reason text := coalesce(d->>'rationale','');
  unclear text := d->>'ambiguity';
  source text;
begin
  if op = 'edit_draft' then
    select space_id into sid from public.ai_suggestions
      where id=(d->>'id')::uuid and requested_by=me;
    perform cg_private.lock_space(sid);
    select * into old from public.ai_suggestions where id=(d->>'id')::uuid
      and requested_by=me and status='draft' and kind <> 'clarification' for update;
    if not found then raise exception 'Only the requester can edit an open draft.'; end if;
    s := old;
    reason := old.proposed_payload->>'rationale';
    unclear := old.proposed_payload->>'ambiguity';
  else
    perform cg_private.lock_space(sid);
    s.space_id := sid;
    s.requested_by := me;
    s.origin := case when op='propose' then 'manual' else 'message' end;
    s.status := case when op='propose' then 'pending' else 'draft' end;
    s.kind := d->>'kind';
    s.target_task_id := (d->>'target_task_id')::uuid;
    s.base_version := (d->>'base_version')::int;
    s.evidence_message_ids := '{}';
    if s.kind is null or s.kind not in ('new_task','change_task','clarification')
       or (s.kind <> 'change_task' and (s.target_task_id is not null or s.base_version is not null))
       or (s.kind = 'change_task' and (s.target_task_id is null or s.base_version is null)) then
      raise exception 'Invalid proposal target.';
    end if;
    if op='save_draft' then
      if jsonb_typeof(d->'evidence_message_ids') is distinct from 'array'
         or jsonb_array_length(d->'evidence_message_ids') not between 1 and 8 then
        raise exception 'Message evidence is required.';
      end if;
      select array_agg(distinct v::uuid order by v::uuid) into s.evidence_message_ids
        from jsonb_array_elements_text(d->'evidence_message_ids') v;
      select id into selected_run from cg_private.review_runs
        where user_id=me and space_id=sid and accepted<8
          and started_at > clock_timestamp() - interval '5 minutes'
          and s.evidence_message_ids <@ message_ids
          and (s.kind <> 'change_task' or (task_versions->>s.target_task_id::text)::int=s.base_version)
        order by started_at desc limit 1 for update;
      if selected_run is null then
        raise exception 'Review evidence or task version unavailable. Run review again.';
      end if;
      update cg_private.review_runs set accepted=accepted+1 where id=selected_run;
    elsif s.kind='clarification' then
      raise exception 'A manual proposal must be actionable.';
    else
      reason := 'Proposed by a space member.';
      unclear := null;
    end if;
  end if;

  if length(reason)>500 or length(unclear)>500 or
     (s.kind <> 'clarification' and nullif(trim(unclear),'') is not null) then
    raise exception 'Unclear commitment. Ask for clarification first.';
  end if;
  if s.kind='change_task' then
    select * into t from public.tasks where id=s.target_task_id and space_id=sid
      and archived_at is null and status='open' for update;
    if not found or t.version <> s.base_version then
      raise exception 'The original task changed. Review the latest plan.';
    end if;
    label := t.title;
    notes := t.description;
    urgency := t.priority;
    owner_id := t.assignee_id;
    deadline := t.due_date;
    if op='save_draft' then
      if jsonb_typeof(d->'changed_fields') is distinct from 'array'
        or exists(select from jsonb_array_elements_text(d->'changed_fields') f
                  where f is null or f not in ('due_date','assignee_id') or not (d ? f)) then
        raise exception 'Only explicit deadline and assignment changes are supported.';
      end if;
      if (d->'changed_fields') ? 'assignee_id' then owner_id := (d->>'assignee_id')::uuid; end if;
      if (d->'changed_fields') ? 'due_date' then deadline := cg_private.calendar_date(d->>'due_date'); end if;
    else
      if op='edit_draft' then
        owner_id := (old.proposed_payload->>'assignee_id')::uuid;
        deadline := cg_private.calendar_date(old.proposed_payload->>'due_date');
      end if;
      if d ? 'assignee_id' then owner_id := (d->>'assignee_id')::uuid; end if;
      if d ? 'due_date' then deadline := cg_private.calendar_date(d->>'due_date'); end if;
    end if;
    if owner_id is distinct from t.assignee_id then changed := array_append(changed,'assignee_id'); end if;
    if deadline is distinct from t.due_date then changed := array_append(changed,'due_date'); end if;
    if cardinality(changed)=0 then raise exception 'No change to confirm.'; end if;
  else
    label := trim(coalesce(d->>'title',old.proposed_payload->>'title'));
    notes := coalesce(d->>'description',old.proposed_payload->>'description','');
    urgency := case when op='propose' then coalesce(d->>'priority','normal') else 'normal' end;
    if s.kind='new_task' then
      owner_id := coalesce((d->>'assignee_id')::uuid,(old.proposed_payload->>'assignee_id')::uuid);
      deadline := cg_private.calendar_date(case when d ? 'due_date' then d->>'due_date'
                        else old.proposed_payload->>'due_date' end);
    elsif nullif(trim(unclear),'') is null then
      raise exception 'Explain what needs clarification.';
    end if;
  end if;
  if label is null or length(label) not between 1 and 160 or length(notes)>2000
     or urgency not in ('low','normal','high') then raise exception 'Invalid proposal details.'; end if;

  if s.kind = 'clarification' then
    s.required_approvers := '{}';
  else
    if not exists(select from public.space_members where space_id=sid and user_id=owner_id) then
      raise exception 'Choose an active member.';
    end if;
    s.required_approvers := case when t.assignee_id <> owner_id then array[t.assignee_id,owner_id]
                                 else array[owner_id] end;
  end if;
  s.proposed_payload := jsonb_build_object('title',label,'description',notes,'priority',urgency,
    'assignee_id',owner_id,'due_date',deadline,'changed_fields',changed,'rationale',reason,'ambiguity',unclear);

  -- Exclude generated explanations and use sorted unique evidence IDs.
  source := case when s.origin='manual' then me::text else s.evidence_message_ids::text end;
  s.fingerprint := encode(sha256(convert_to(jsonb_build_array(
    s.origin,source,s.kind,s.target_task_id,s.base_version,owner_id,deadline,
    lower(regexp_replace(label,'[[:space:]]+',' ','g')),urgency,
    case when s.origin='manual' then notes end
  )::text,'UTF8')),'hex');
  select * into duplicate_row from public.ai_suggestions
    where space_id=sid and id is distinct from s.id
      and s.fingerprint in (fingerprint,original_fingerprint) limit 1;
  if found then
    if op='edit_draft' then raise exception 'This proposal already exists.'; end if;
    return to_jsonb(duplicate_row) || jsonb_build_object('duplicate',true);
  end if;
  if op='edit_draft' then
    update public.ai_suggestions set proposed_payload=s.proposed_payload,required_approvers=s.required_approvers,
      fingerprint=s.fingerprint,updated_at=now() where id=s.id returning * into s;
  else
    insert into public.ai_suggestions (space_id,requested_by,origin,kind,target_task_id,base_version,
      proposed_payload,evidence_message_ids,required_approvers,fingerprint,original_fingerprint,status)
      values(sid,me,s.origin,s.kind,s.target_task_id,s.base_version,s.proposed_payload,
       s.evidence_message_ids,s.required_approvers,s.fingerprint,s.fingerprint,s.status) returning * into s;
  end if;
  perform cg_private.signal(sid);
  return to_jsonb(s);
end $$;

-- A single approval transaction either records an intermediate vote, or
-- records the final vote, mutates one task, appends history and closes review.
create function cg_private.review_action(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  sid uuid;
  s public.ai_suggestions;
  t public.tasks;
  prior jsonb;
  payload jsonb;
  owner_id uuid;
  existing text;
begin
  select space_id into sid from public.ai_suggestions where id=(d->>'id')::uuid;
  perform cg_private.lock_space(sid);
  select * into s from public.ai_suggestions where id=(d->>'id')::uuid and space_id=sid for update;
  if not found then raise exception 'Proposal not available.'; end if;

  if op in ('submit','dismiss') then
    if s.requested_by <> me then raise exception 'Only the requester can do that.'; end if;
  elsif not (me = any(s.required_approvers)) then
    raise exception 'Only the responsible members can decide.';
  end if;
  -- Idempotent retries for already-recorded actions. Never rewrite decisions.
  if s.status in ('approved','rejected','stale','dismissed') then return to_jsonb(s); end if;
  if op='dismiss' then
    s.status := 'dismissed';
  elsif op='submit' then
    if s.kind='clarification' then raise exception 'Clarify this in chat first.'; end if;
    s.status := 'pending';
  elsif s.status <> 'pending' then
    raise exception 'Request confirmation before accepting a draft.';
  else
    select decision into existing from public.suggestion_approvals
      where suggestion_id=s.id and user_id=me;
    if found then
      if op <> existing then raise exception 'Your decision is already recorded.'; end if;
      return to_jsonb(s);
    end if;
    payload := s.proposed_payload;
    owner_id := (payload->>'assignee_id')::uuid;
    if s.kind='change_task' then
      select * into t from public.tasks where id=s.target_task_id and space_id=sid
        and archived_at is null and status='open' for update;
      if not found or t.version <> s.base_version or not (t.assignee_id = any(s.required_approvers)) then
        s.status := 'stale';
      end if;
    end if;
    if not (owner_id = any(s.required_approvers)) or exists (
      select from unnest(s.required_approvers) uid
      where not exists(select from public.space_members where space_id=sid and user_id=uid)
    ) then s.status := 'stale'; end if;

    if s.status='pending' then
      insert into public.suggestion_approvals(suggestion_id,user_id,decision) values(s.id,me,op);
      if op='reject' then
        s.status := 'rejected';
      elsif cardinality(s.required_approvers) = (select count(*) from public.suggestion_approvals
          where suggestion_id=s.id and decision='approve' and user_id=any(s.required_approvers)) then
        if s.kind='new_task' then
          insert into public.tasks(space_id,created_by,assignee_id,title,description,priority,due_date)
            values(sid,s.requested_by,owner_id,payload->>'title',payload->>'description',
              payload->>'priority',cg_private.calendar_date(payload->>'due_date')) returning * into t;
        elsif s.kind='change_task' then
          prior := cg_private.snapshot(t);
          update public.tasks set assignee_id=owner_id,due_date=cg_private.calendar_date(payload->>'due_date'),
            version=version+1,updated_at=now() where id=t.id and version=s.base_version returning * into t;
          if not found then raise exception 'Task changed during approval.'; end if;
        else
          raise exception 'No task to confirm.';
        end if;
        perform cg_private.audit(t,prior,s.id,s.evidence_message_ids);
        s.status := 'approved';
        s.approved_task_id := t.id;
      end if;
    end if;
  end if;
  update public.ai_suggestions set status=s.status,approved_task_id=s.approved_task_id,
    updated_at=clock_timestamp() where id=s.id returning * into s;
  perform cg_private.signal(sid);
  return to_jsonb(s);
end $$;
revoke all on function cg_private.review_context(uuid),
  cg_private.proposal(text,jsonb), cg_private.review_action(text,jsonb) from public,anon,authenticated;

create or replace function cg_private.dispatch(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  if op in ('profile','create_task','update_task','toggle_task','delete_task') then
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
