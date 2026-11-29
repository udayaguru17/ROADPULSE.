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
  expires_at_value := now() + interval '7 days';

  insert into public.organization_invitations (
    organization_id, email, role, token_hash, expires_at, invited_by
  ) values (
    p_organization_id, normalized, p_role, token_hash, expires_at_value, auth.uid()
  )
  returning id into invitation_id;

  perform public.record_organization_audit(
    p_organization_id,
    'invitation_created',
    null,
    normalized,
    jsonb_build_object('invitationId', invitation_id, 'role', p_role, 'expiresAt', expires_at_value)
  );

  return jsonb_build_object(
    'invitationId', invitation_id,
    'email', normalized,
    'role', p_role,
    'expiresAt', expires_at_value,
    'token', token,
    'emailDelivery', 'not_configured'
  );
end;
$$;

revoke all on function public.create_organization_invitation(uuid, text, text) from public, anon;
grant execute on function public.create_organization_invitation(uuid, text, text) to authenticated;
