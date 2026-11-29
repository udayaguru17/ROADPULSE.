create or replace function public.prevent_last_organization_owner_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  organization_to_check uuid;
begin
  if tg_op = 'UPDATE' then
    if old.role <> 'owner' then
      return new;
    end if;
    if new.organization_id = old.organization_id
      and new.user_id = old.user_id
      and new.role = 'owner' then
      return new;
    end if;
    organization_to_check := old.organization_id;
  else
    if old.role <> 'owner' then
      return old;
    end if;
    organization_to_check := old.organization_id;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(organization_to_check::text, 0)
  );

  if exists (
    select 1
    from public.organizations
    where id = organization_to_check
  ) and not exists (
    select 1
    from public.organization_members as member
    where member.organization_id = organization_to_check
      and member.role = 'owner'
      and member.user_id <> old.user_id
  ) then
    raise exception using
      errcode = '23514',
      message = 'An organization must retain at least one owner.';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_last_organization_owner_change() from public, anon, authenticated;

create trigger organization_members_prevent_last_owner_change
  before update or delete on public.organization_members
  for each row
  execute function public.prevent_last_organization_owner_change();

create index telemetry_observations_org_event_id_idx
  on public.telemetry_observations (organization_id, event_at, id);
