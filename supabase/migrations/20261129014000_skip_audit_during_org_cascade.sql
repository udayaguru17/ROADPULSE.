create or replace function public.audit_organization_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_email text;
begin
  if tg_op = 'DELETE' then
    if exists (
      select 1
      from public.organizations
      where id = old.organization_id
    ) then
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
    end if;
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
