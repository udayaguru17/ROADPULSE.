create or replace function public.accept_organization_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation_row public.organization_invitations%rowtype;
  token_hash_value text;
  user_email text;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Sign in before accepting an invitation.';
  end if;
  if length(coalesce(p_token, '')) < 20 then
    raise exception using errcode = '22023', message = 'The invitation token is missing or invalid.';
  end if;
  token_hash_value := encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex');
  select invitation.*
  into invitation_row
  from public.organization_invitations as invitation
  where invitation.token_hash = token_hash_value;
  if not found then
    raise exception using errcode = '22023', message = 'This invitation token is invalid or has already been used.';
  end if;
  if invitation_row.status = 'expired'
    or (invitation_row.status = 'pending' and invitation_row.expires_at <= now())
  then
    update public.organization_invitations
    set status = 'expired', updated_at = now()
    where id = invitation_row.id;
    insert into public.organization_audit_events (
      organization_id, actor_user_id, action, target_user_id, target_email, metadata
    ) values (
      invitation_row.organization_id, auth.uid(), 'invitation_expired', auth.uid(),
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
  insert into public.organization_members (organization_id, user_id, role)
  values (invitation_row.organization_id, auth.uid(), invitation_row.role)
  on conflict (organization_id, user_id) do update set role = excluded.role;
  update public.organization_invitations
  set status = 'accepted',
      accepted_by = auth.uid(),
      accepted_at = now(),
      updated_at = now()
  where id = invitation_row.id;
  insert into public.organization_audit_events (
    organization_id, actor_user_id, action, target_user_id, target_email, metadata
  ) values (
    invitation_row.organization_id, auth.uid(), 'invitation_accepted', auth.uid(),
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
