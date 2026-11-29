create or replace function public.create_organization_invitation(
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
  expires_at_value timestamptz;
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
    select 1 from public.organization_invitations as existing_invitation
    where existing_invitation.organization_id = p_organization_id
      and existing_invitation.normalized_email = normalized
      and existing_invitation.status = 'pending'
      and existing_invitation.expires_at > now()
  ) then
    raise exception using errcode = '23505', message = 'An active invitation already exists for this email address.';
  end if;
  update public.organization_invitations
  set status = 'expired', updated_at = now()
  where organization_id = p_organization_id
    and status = 'pending'
    and expires_at <= now();
  token := replace(replace(replace(
    encode(extensions.gen_random_bytes(32), 'base64'),
    '/', '_'), '+', '-'), '=', '');
  token_hash := encode(extensions.digest(convert_to(token, 'UTF8'), 'sha256'), 'hex');
  expires_at_value := now() + interval '7 days';
  insert into public.organization_invitations (
    organization_id, email, role, token_hash, expires_at, invited_by
  ) values (
    p_organization_id, normalized, p_role, token_hash, expires_at_value, auth.uid()
  ) returning id into invitation_id;
  perform public.record_organization_audit(
    p_organization_id, 'invitation_created', null, normalized,
    jsonb_build_object('invitationId', invitation_id, 'role', p_role, 'expiresAt', expires_at_value)
  );
  return jsonb_build_object(
    'invitationId', invitation_id, 'email', normalized, 'role', p_role,
    'expiresAt', expires_at_value, 'token', token, 'emailDelivery', 'not_configured'
  );
end;
$$;

revoke all on function public.create_organization_invitation(uuid, text, text) from public, anon;
grant execute on function public.create_organization_invitation(uuid, text, text) to authenticated;

create or replace function public.resend_organization_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row public.organization_invitations%rowtype;
  token text;
  token_hash text;
  expires_at_value timestamptz;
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
  expires_at_value := now() + interval '7 days';
  update public.organization_invitations
  set token_hash = token_hash,
      status = 'pending',
      expires_at = expires_at_value,
      cancelled_at = null,
      cancelled_by = null,
      updated_at = now()
  where id = p_invitation_id;
  perform public.record_organization_audit(
    invitation_row.organization_id, 'invitation_resend', null,
    invitation_row.normalized_email,
    jsonb_build_object('invitationId', p_invitation_id)
  );
  return jsonb_build_object(
    'invitationId', p_invitation_id, 'email', invitation_row.normalized_email,
    'role', invitation_row.role, 'expiresAt', expires_at_value,
    'token', token, 'emailDelivery', 'not_configured'
  );
end;
$$;

revoke all on function public.resend_organization_invitation(uuid) from public, anon;
grant execute on function public.resend_organization_invitation(uuid) to authenticated;

create or replace function public.accept_organization_invitation(p_token text)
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
      invitation_row.normalized_email, jsonb_build_object('invitationId', invitation_row.id)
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
  insert into public.organization_members (organization_id, user_id, role)
  values (invitation_row.organization_id, auth.uid(), invitation_row.role)
  on conflict (organization_id, user_id) do update set role = excluded.role;
  update public.organization_invitations
  set status = 'accepted',
      accepted_by = auth.uid(),
      accepted_at = now(),
      updated_at = now()
  where id = invitation_row.id;
  perform public.record_organization_audit(
    invitation_row.organization_id, 'invitation_accepted', auth.uid(),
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
