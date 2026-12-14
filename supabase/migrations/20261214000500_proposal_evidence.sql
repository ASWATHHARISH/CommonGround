-- Keep the first validated message proposal separate from subsequent edits.
-- Clients can only SELECT these columns. The restricted proposal function below
-- derives them from the accepted payload, authenticated identity and message log.
alter table public.ai_suggestions
  add column original_payload jsonb check (jsonb_typeof(original_payload) = 'object'),
  add column edited_by uuid references public.profiles,
  add column after_dismissal boolean not null default false,
  add column dismissed_through bigint,
  add constraint proposal_editor check (edited_by is null or
    (origin = 'message' and edited_by = requested_by));

-- Earlier rows did not retain pre-edit fields. Do not reconstruct them from a
-- hash or description. Different fingerprints prove an edit, but matching
-- fingerprints cannot rule one out (e.g. a description-only edit). Leave the
-- original fields null and the existing data intact for the legacy UI warning.
update public.ai_suggestions set edited_by = requested_by
  where origin = 'message' and original_fingerprint <> fingerprint;

-- Sends and dismissals share the space lock. Record the last message position
-- at dismissal, because adjacent operations can have the same timestamp.
-- Treat exact clock ties in earlier data conservatively as already seen.
update public.ai_suggestions s set dismissed_through = (
  select coalesce(max(position),0) from public.messages
    where space_id=s.space_id and created_at<=s.updated_at
) where origin='message' and status='dismissed';

create function cg_private.record_dismissal() returns trigger
language plpgsql set search_path = '' as $$
begin
  select coalesce(max(position),0) into new.dismissed_through
    from public.messages where space_id=new.space_id;
  return new;
end $$;
revoke all on function cg_private.record_dismissal() from public,anon,authenticated;
create trigger cg_record_dismissal before update of status on public.ai_suggestions
  for each row when (new.origin='message' and new.status='dismissed' and old.status<>'dismissed')
  execute function cg_private.record_dismissal();

create index dismissed_evidence on public.ai_suggestions using gin (evidence_message_ids)
  where origin = 'message' and status = 'dismissed';

-- Preserve the validation, review limits, space lock, approval derivation and
-- exact-match fingerprints from migration 003. Check for prior dismissal only
-- after establishing membership and validating the cited review and task.
create or replace function cg_private.proposal(op text,d jsonb) returns jsonb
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

  if op='save_draft' then
    s.original_payload := s.proposed_payload;
    -- A dismissal belongs to its sources, independent of a model's wording,
    -- citation order, requester, proposed owner or inferred deadline. A subset
    -- of the sources or padding with more pre-existing messages cannot revive it.
    select prior.* into duplicate_row from public.ai_suggestions prior
      where prior.space_id=sid and prior.origin='message' and prior.status='dismissed'
        and prior.evidence_message_ids && s.evidence_message_ids
      order by prior.dismissed_through desc, prior.updated_at desc, prior.id limit 1;
    if found then
      -- Only a newly cited, later message from a relevant participant can
      -- support a fresh actionable draft. The analyzer checks its meaning.
      if not exists (
        select from public.messages m
          where m.space_id=sid and m.id=any(s.evidence_message_ids)
            and not (m.id=any(duplicate_row.evidence_message_ids))
            and m.position > duplicate_row.dismissed_through
            and (s.kind='clarification' or m.sender_id=any(s.required_approvers))
      ) then
        return to_jsonb(duplicate_row) || jsonb_build_object('duplicate',true);
      end if;
      s.after_dismissal := true;
    else
      -- A follow-up can stand on its own. Link it to the history only for the
      -- same task ID, or for the same named commitment by the same person.
      -- Never suppress a distinct set of messages on title similarity alone.
      s.after_dismissal := exists (
        select from public.ai_suggestions prior
          where prior.space_id=sid and prior.origin='message' and prior.status='dismissed'
            and prior.kind=s.kind and (
              prior.target_task_id=s.target_task_id or (
                s.kind='new_task'
                and coalesce(prior.original_payload,prior.proposed_payload)->>'assignee_id'=owner_id::text
                and lower(coalesce(prior.original_payload,prior.proposed_payload)->>'title')=lower(label)
              )
            ) and exists (
              select from public.messages m where m.space_id=sid and m.id=any(s.evidence_message_ids)
                and m.position>prior.dismissed_through and m.sender_id=any(s.required_approvers)
            )
      );
    end if;
  elsif op='edit_draft' then
    -- A save with no actual change is not a human rewrite. Preserve attribution
    -- across successive edits (including a later return to the initial values).
    if s.proposed_payload is distinct from old.proposed_payload then
      s.edited_by := me;
      s.proposed_payload := s.proposed_payload || jsonb_build_object(
        'rationale','Edited by the requester. Compare the proposed details with the original message.');
    end if;
  else
    s.after_dismissal := false;
  end if;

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
    update public.ai_suggestions set proposed_payload=s.proposed_payload,edited_by=s.edited_by,
      required_approvers=s.required_approvers,
      fingerprint=s.fingerprint,updated_at=now() where id=s.id returning * into s;
  else
    insert into public.ai_suggestions (space_id,requested_by,origin,kind,target_task_id,base_version,
      proposed_payload,original_payload,after_dismissal,evidence_message_ids,
      required_approvers,fingerprint,original_fingerprint,status)
      values(sid,me,s.origin,s.kind,s.target_task_id,s.base_version,s.proposed_payload,
       s.original_payload,s.after_dismissal,s.evidence_message_ids,s.required_approvers,
       s.fingerprint,s.fingerprint,s.status) returning * into s;
  end if;
  perform cg_private.signal(sid);
  return to_jsonb(s);
end $$;
revoke all on function cg_private.proposal(text,jsonb) from public,anon,authenticated;

