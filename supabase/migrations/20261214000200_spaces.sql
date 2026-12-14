-- Serializing operations on one space closes membership-check/write gaps.
-- Clients cannot choose a role, sender, timestamp or creator.
create function cg_private.space_action(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  sid uuid := (d->>'space_id')::uuid;
  removed uuid;
  secret text;
  expires timestamptz;
  invite_row public.space_invites;
  msg public.messages;
  result jsonb;
  content text;
  link text;
  host text;
  port text;
begin
  if op = 'create_space' then
    insert into public.spaces as s (name,description,created_by)
      values (trim(d->>'name'),coalesce(d->>'description',''),me)
      returning to_jsonb(s),s.id into result,sid;
    insert into public.space_members(space_id,user_id,role) values(sid,me,'owner');
  elsif op = 'join' then
    -- Lookup first, then recheck under the space lock. Two simultaneous
    -- redeemers can see the same token but only one can consume it.
    select * into invite_row from public.space_invites
      where token_hash = sha256(convert_to(d->>'token','UTF8'));
    if not found then raise exception 'This invitation is no longer valid.'; end if;
    sid := invite_row.space_id;
    perform from public.spaces where id = sid for update;
    if cg_private.member(sid) then raise exception 'You already belong to this space.'; end if;
    update public.space_invites set consumed_at = clock_timestamp()
      where id = invite_row.id and revoked_at is null
        and consumed_at is null and expires_at > clock_timestamp();
    if not found then raise exception 'This invitation is no longer valid.'; end if;
    insert into public.space_members(space_id,user_id,role) values (sid,me,'member');
    result := jsonb_build_object('space_id',sid);
  else
    perform cg_private.lock_space(sid,op in ('invite','remove_member'));
    if op = 'invite' then
      -- Two independent random UUIDs supply 244 random bits. Only the digest
      -- persists, and no role in the app even has SELECT on this table.
      secret := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
      insert into public.space_invites(space_id,created_by,token_hash)
        values (sid,me,sha256(convert_to(secret,'UTF8'))) returning expires_at into expires;
      return jsonb_build_object('token',secret,'expires_at',expires);
    elsif op = 'remove_member' then
      removed := (d->>'user_id')::uuid;
      if not exists(select from public.space_members
        where space_id = sid and user_id = removed and role = 'member') then
        raise exception 'Only an active non-owner can be removed.';
      end if;
      if exists(select from public.tasks where space_id = sid
        and assignee_id = removed and archived_at is null and status = 'open') then
        raise exception 'Reassign, complete or archive their open tasks first.';
      end if;
      -- Freeze completed work as history. No editable task keeps an inactive
      -- assignee. Historical labels remain subject to profile visibility.
      declare
        finished public.tasks;
        prior jsonb;
      begin
        for finished in select * from public.tasks where space_id = sid
          and assignee_id = removed and archived_at is null for update loop
          prior := cg_private.snapshot(finished);
          update public.tasks set archived_at = now(), updated_at = now(), version = version+1
            where id = finished.id returning * into finished;
          perform cg_private.audit(finished,prior);
        end loop;
      end;
      update public.ai_suggestions set status = 'stale', updated_at = now()
        where space_id = sid and status in ('draft','pending')
          and (removed = any(required_approvers) or requested_by = removed);
      -- Otherwise a removed member could return using a still-live old invite.
      update public.space_invites set revoked_at = now()
        where space_id = sid and consumed_at is null and revoked_at is null;
      delete from public.space_members where space_id = sid and user_id = removed;
      result := jsonb_build_object('space_id',sid,'user_id',removed);
    elsif op = 'send' then
      content := btrim(d->>'body', E' \t\n\r');
      insert into public.messages(space_id,sender_id,body,client_message_id)
        values (sid,me,content,(d->>'client_message_id')::uuid)
        on conflict (sender_id,client_message_id) do nothing returning * into msg;
      if not found then
        select * into msg from public.messages
          where sender_id = me and client_message_id = (d->>'client_message_id')::uuid
            and space_id = sid and body = content;
        if not found then raise exception 'This message ID was already used.'; end if;
      end if;
      result := to_jsonb(msg);
    elsif op = 'resource' then
      link := trim(d->>'url');
      host := substring(link from '(?i)^https?://([a-z0-9.-]+)');
      port := substring(link from '(?i)^https?://[a-z0-9.-]+:([0-9]{1,5})');
      if host is null or length(host)>253 or exists(
        select from unnest(string_to_array(host,'.')) label where length(label) not between 1 and 63
          or left(label,1) = '-' or right(label,1) = '-'
      ) or port::int not between 1 and 65535 or position(chr(92) in link) > 0 then
        raise exception 'Use a valid HTTP or HTTPS link.';
      end if;
      insert into public.resources as r (space_id,created_by,title,url)
        values(sid,me,trim(d->>'title'),link) returning to_jsonb(r) into result;
    else
      raise exception 'Unsupported action.';
    end if;
  end if;
  perform cg_private.signal(sid,removed);
  return result;
end $$;
revoke all on function cg_private.space_action(text,jsonb) from public,anon,authenticated;

create or replace function cg_private.dispatch(op text,d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
begin
  if op in ('profile','create_task','update_task','toggle_task','delete_task') then
    return cg_private.account_action(op,d);
  end if;
  return cg_private.space_action(op,d);
end $$;
