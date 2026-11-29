create extension if not exists pgcrypto;

create table public.organization_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (
    length(btrim(email)) between 3 and 254
    and email ~* '^[A-Z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$'
  ),
  normalized_email text not null generated always as (lower(btrim(email))) stored,
  role text not null check (role in ('admin', 'dispatcher', 'analyst', 'viewer')),
  token_hash text not null unique check (length(token_hash) = 64),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'cancelled', 'expired')),
  expires_at timestamptz not null,
  invited_by uuid not null references auth.users (id) on delete restrict,
  accepted_by uuid references auth.users (id) on delete set null,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, normalized_email)
);

create index organization_invitations_org_status_idx
  on public.organization_invitations (organization_id, status, expires_at desc);

create table public.organization_audit_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  action text not null check (
    action in (
      'organization_profile_updated',
      'invitation_created',
      'invitation_accepted',
      'invitation_cancelled',
      'invitation_resend',
      'invitation_expired',
      'member_role_changed',
      'member_removed',
      'permission_denied'
    )
  ),
  target_user_id uuid references auth.users (id) on delete set null,
  target_email text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index organization_audit_events_org_created_idx
  on public.organization_audit_events (organization_id, created_at desc, id desc);

alter table public.organization_invitations enable row level security;
alter table public.organization_audit_events enable row level security;

grant select on public.organization_invitations to authenticated;
grant select on public.organization_audit_events to authenticated;

create policy organization_invitations_select_admin
  on public.organization_invitations for select to authenticated
  using (
    public.has_organization_role(organization_id, array['owner', 'admin'])
  );

create policy organization_audit_events_select_admin
  on public.organization_audit_events for select to authenticated
  using (
    public.has_organization_role(organization_id, array['owner', 'admin'])
  );

create function public.organization_permission(
  p_role text,
  p_resource text,
  p_action text
)
returns boolean
language sql
immutable
strict
set search_path = ''
as $$
  select
    case
      when p_resource = 'organization_settings' or p_resource = 'team'
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action in ('manage','delete','invite','change_role','remove_member')
          and p_role in ('owner','admin')

      when p_resource = 'fleet' or p_resource = 'vehicle'
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action = 'manage'
          and p_role in ('owner','admin','dispatcher')
          or p_action = 'delete'
          and p_role in ('owner','admin')

      when p_resource = 'telemetry' or p_resource = 'integration'
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action in ('manage','ingest','activate','map_device')
          and p_role in ('owner','admin','dispatcher')
          or p_action = 'delete'
          and p_role in ('owner','admin')

      when p_resource = 'geofence'
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action in ('manage','delete')
          and p_role in ('owner','admin','dispatcher')

      when p_resource in ('hazard','incident','route','dispatch')
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action in ('manage','dispatch','coordinate','resolve')
          and p_role in ('owner','admin','dispatcher')

      when p_resource in ('analytics','report','audit')
        then p_action = 'view'
          and p_role in ('owner','admin','dispatcher','analyst','viewer')
          or p_action in ('manage','export')
          and p_role in ('owner','admin','dispatcher','analyst')

      else false
    end;
$$;

revoke all on function public.organization_permission(text, text, text) from public, anon;
grant execute on function public.organization_permission(text, text, text) to authenticated;

create function public.record_organization_audit(
  p_organization_id uuid,
  p_action text,
  p_target_user_id uuid default null,
  p_target_email text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_id bigint;
begin
  insert into public.organization_audit_events (
    organization_id, actor_user_id, action, target_user_id, target_email, metadata
  ) values (
    p_organization_id, auth.uid(), p_action, p_target_user_id, p_target_email, p_metadata
  )
  returning id into event_id;
  return event_id;
end;
$$;

revoke all on function public.record_organization_audit(uuid, text, uuid, text, jsonb) from public, anon, authenticated;

create function public.create_organization_invitation(
  p_organization_id uuid,
  p_email text,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized text;
  token text;
  token_hash text;
  invitation_id uuid;
  expires_at timestamptz;
begin
  if auth.uid() is null
    or not public.has_organization_role(p_organization_id, array['owner','admin'])
  then
    raise exception using errcode = '42501', message = 'Only organization owners and administrators can invite members.';
  end if;

  normalized := lower(btrim(coalesce(p_email, '')));
  if normalized !~* '^[A-Z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$'
  then
    raise exception using errcode = '22023', message = 'Enter a valid email address.';
  end if;

  if p_role not in ('admin','dispatcher','analyst','viewer')
  then
    raise exception using errcode = '22023', message = 'Choose an assignable member role.';
  end if;

  if p_role = 'admin' and not public.has_organization_role(p_organization_id, array['owner'])
  then
    raise exception using errcode = '42501', message = 'Only organization owners can invite other administrators.';
  end if;

  if exists (
    select 1
    from public.organization_invitations as existing_invitation
    where existing_invitation.organization_id = p_organization_id
      and existing_invitation.normalized_email = normalized
      and existing_invitation.status = 'pending'
      and existing_invitation.expires_at > now()
  ) then
    raise exception using errcode = '23505', message = 'An active invitation already exists for this email address.';
  end if;

  update public.organization_invitations
  set status = 'expired',
      updated_at = now()
  where organization_id = p_organization_id
    and status = 'pending'
    and expires_at <= now();

  token := replace(replace(replace(
    encode(extensions.gen_random_bytes(32), 'base64'),
    '/', '_'), '+', '-'), '=', '');
  token_hash := encode(extensions.digest(convert_to(token, 'UTF8'), 'sha256'), 'hex');
  expires_at := now() + interval '7 days';

  insert into public.organization_invitations (
    organization_id, email, role, token_hash, expires_at, invited_by
  ) values (
    p_organization_id, normalized, p_role, token_hash, expires_at, auth.uid()
  )
  returning id into invitation_id;

  perform public.record_organization_audit(
    p_organization_id,
    'invitation_created',
    null,
    normalized,
    jsonb_build_object('invitationId', invitation_id, 'role', p_role, 'expiresAt', expires_at)
  );

  return jsonb_build_object(
    'invitationId', invitation_id,
    'email', normalized,
    'role', p_role,
    'expiresAt', expires_at,
    'token', token,
    'emailDelivery', 'not_configured'
  );
end;
$$;

revoke all on function public.create_organization_invitation(uuid, text, text) from public, anon;
grant execute on function public.create_organization_invitation(uuid, text, text) to authenticated;

create function public.cancel_organization_invitation(p_invitation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row public.organization_invitations%rowtype;
begin
  select * into invitation_row
  from public.organization_invitations
  where id = p_invitation_id;

  if not found
    or not public.has_organization_role(invitation_row.organization_id, array['owner','admin'])
  then
    raise exception using errcode = '42501', message = 'Only organization owners and administrators can cancel invitations.';
  end if;

  if invitation_row.status <> 'pending' then
    return false;
  end if;

  update public.organization_invitations
  set status = 'cancelled',
      cancelled_at = now(),
      cancelled_by = auth.uid(),
      updated_at = now()
  where id = p_invitation_id;

  perform public.record_organization_audit(
    invitation_row.organization_id,
    'invitation_cancelled',
    null,
    invitation_row.normalized_email,
    jsonb_build_object('invitationId', p_invitation_id)
  );
  return true;
end;
$$;

revoke all on function public.cancel_organization_invitation(uuid) from public, anon;
grant execute on function public.cancel_organization_invitation(uuid) to authenticated;

create function public.resend_organization_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row public.organization_invitations%rowtype;
  token text;
  token_hash text;
  expires_at timestamptz;
begin
  select * into invitation_row
  from public.organization_invitations
  where id = p_invitation_id;

  if not found
    or not public.has_organization_role(invitation_row.organization_id, array['owner','admin'])
  then
    raise exception using errcode = '42501', message = 'Only organization owners and administrators can resend invitations.';
  end if;

  if invitation_row.status = 'accepted' then
    raise exception using errcode = '22023', message = 'Accepted invitations cannot be resent.';
  end if;

  token := replace(replace(replace(
    encode(extensions.gen_random_bytes(32), 'base64'),
    '/', '_'), '+', '-'), '=', '');
  token_hash := encode(extensions.digest(convert_to(token, 'UTF8'), 'sha256'), 'hex');
  expires_at := now() + interval '7 days';

  update public.organization_invitations
  set token_hash = token_hash,
      status = 'pending',
      expires_at = expires_at,
      cancelled_at = null,
      cancelled_by = null,
      updated_at = now()
  where id = p_invitation_id;

  perform public.record_organization_audit(
    invitation_row.organization_id,
    'invitation_resend',
    null,
    invitation_row.normalized_email,
    jsonb_build_object('invitationId', p_invitation_id)
  );

  return jsonb_build_object(
    'invitationId', p_invitation_id,
    'email', invitation_row.normalized_email,
    'role', invitation_row.role,
    'expiresAt', expires_at,
    'token', token,
    'emailDelivery', 'not_configured'
  );
end;
$$;

revoke all on function public.resend_organization_invitation(uuid) from public, anon;
grant execute on function public.resend_organization_invitation(uuid) to authenticated;

create function public.accept_organization_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row public.organization_invitations%rowtype;
  token_hash text;
  user_email text;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Sign in before accepting an invitation.';
  end if;

  if length(coalesce(p_token, '')) < 20 then
    raise exception using errcode = '22023', message = 'The invitation token is missing or invalid.';
  end if;

  token_hash := encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex');
  select * into invitation_row
  from public.organization_invitations
  where token_hash = token_hash;

  if not found then
    raise exception using errcode = '22023', message = 'This invitation token is invalid or has already been used.';
  end if;

  if invitation_row.status = 'expired'
    or (invitation_row.status = 'pending' and invitation_row.expires_at <= now())
  then
    update public.organization_invitations
    set status = 'expired', updated_at = now()
    where id = invitation_row.id;
    perform public.record_organization_audit(
      invitation_row.organization_id, 'invitation_expired', auth.uid(),
      invitation_row.normalized_email,
      jsonb_build_object('invitationId', invitation_row.id)
    );
    raise exception using errcode = '22023', message = 'This invitation has expired.';
  end if;

  if invitation_row.status <> 'pending' then
    raise exception using errcode = '22023', message = 'This invitation is no longer active.';
  end if;

  select lower(btrim(email))
  into user_email
  from auth.users
  where id = auth.uid();

  if user_email is null or user_email <> invitation_row.normalized_email then
    raise exception using errcode = '42501', message = 'This invitation was issued to a different email address.';
  end if;

  insert into public.organization_members (
    organization_id, user_id, role
  ) values (
    invitation_row.organization_id, auth.uid(), invitation_row.role
  )
  on conflict (organization_id, user_id) do update
  set role = excluded.role;

  update public.organization_invitations
  set status = 'accepted',
      accepted_by = auth.uid(),
      accepted_at = now(),
      updated_at = now()
  where id = invitation_row.id;

  perform public.record_organization_audit(
    invitation_row.organization_id,
    'invitation_accepted',
    auth.uid(),
    invitation_row.normalized_email,
    jsonb_build_object('invitationId', invitation_row.id, 'role', invitation_row.role)
  );

  return jsonb_build_object(
    'organizationId', invitation_row.organization_id,
    'role', invitation_row.role
  );
end;
$$;

revoke all on function public.accept_organization_invitation(text) from public, anon;
grant execute on function public.accept_organization_invitation(text) to authenticated;

create function public.audit_organization_profile_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (
    old.name is distinct from new.name
    or old.slug is distinct from new.slug
  ) then
    perform public.record_organization_audit(
      new.id,
      'organization_profile_updated',
      auth.uid(),
      null,
      jsonb_build_object('previousName', old.name, 'name', new.name, 'previousSlug', old.slug, 'slug', new.slug)
    );
  end if;
  return new;
end;
$$;

revoke all on function public.audit_organization_profile_change() from public, anon, authenticated;

create trigger organizations_audit_profile_change
  after update on public.organizations
  for each row execute function public.audit_organization_profile_change();

create function public.audit_organization_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_email text;
begin
  if tg_op = 'DELETE' then
    select lower(btrim(email))
    into target_email
    from auth.users
    where id = old.user_id;

    perform public.record_organization_audit(
      old.organization_id,
      'member_removed',
      old.user_id,
      target_email,
      jsonb_build_object('role', old.role)
    );
    return old;
  end if;

  select lower(btrim(email))
  into target_email
  from auth.users
  where id = new.user_id;

  if old.role is distinct from new.role then
    perform public.record_organization_audit(
      new.organization_id,
      'member_role_changed',
      new.user_id,
      target_email,
      jsonb_build_object('previousRole', old.role, 'role', new.role)
    );
  end if;
  return new;
end;
$$;

revoke all on function public.audit_organization_membership_change() from public, anon, authenticated;

create trigger organization_members_audit_change
  after update or delete on public.organization_members
  for each row execute function public.audit_organization_membership_change();

create function public.expire_organization_invitations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row record;
  expired_count integer := 0;
begin
  for invitation_row in
    select id, organization_id, normalized_email
    from public.organization_invitations
    where status = 'pending'
      and expires_at <= now()
  loop
    update public.organization_invitations
    set status = 'expired', updated_at = now()
    where id = invitation_row.id;

    perform public.record_organization_audit(
      invitation_row.organization_id,
      'invitation_expired',
      null,
      invitation_row.normalized_email,
      jsonb_build_object('invitationId', invitation_row.id)
    );
    expired_count := expired_count + 1;
  end loop;
  return expired_count;
end;
$$;

revoke all on function public.expire_organization_invitations() from public, anon;
grant execute on function public.expire_organization_invitations() to authenticated;
