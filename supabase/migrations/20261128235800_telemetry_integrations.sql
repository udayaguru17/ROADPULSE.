create table public.telemetry_integrations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  adapter_key text not null check (adapter_key = 'development-test'),
  status text not null default 'inactive'
    check (status in ('inactive', 'active', 'needs_attention')),
  last_tested_at timestamptz,
  last_test_status text not null default 'not_tested'
    check (last_test_status in ('not_tested', 'passed', 'needs_mapping', 'failed')),
  last_received_at timestamptz,
  received_observation_count bigint not null default 0
    check (received_observation_count >= 0),
  created_by uuid not null default auth.uid() references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, name)
);

create index telemetry_integrations_org_status_idx
  on public.telemetry_integrations (organization_id, status, updated_at desc);

create table public.telemetry_device_mappings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  integration_id uuid not null,
  device_id text not null check (length(btrim(device_id)) between 1 and 200),
  vehicle_id uuid not null,
  created_by uuid not null default auth.uid() references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (integration_id, organization_id)
    references public.telemetry_integrations (id, organization_id) on delete cascade,
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete cascade,
  unique (integration_id, device_id),
  unique (integration_id, vehicle_id)
);

create index telemetry_device_mappings_org_vehicle_idx
  on public.telemetry_device_mappings (organization_id, vehicle_id);

create table public.telemetry_integration_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  integration_id uuid,
  actor_user_id uuid references auth.users (id) on delete set null,
  event_type text not null check (
    event_type in (
      'integration_created',
      'integration_updated',
      'integration_activated',
      'integration_deactivated',
      'integration_removed',
      'setup_tested',
      'device_mapping_added',
      'device_mapping_updated',
      'device_mapping_removed',
      'test_telemetry_received'
    )
  ),
  message text not null check (length(btrim(message)) between 1 and 300),
  created_at timestamptz not null default now()
);

create index telemetry_integration_events_org_created_idx
  on public.telemetry_integration_events (organization_id, created_at desc, id desc);
create index telemetry_integration_events_integration_created_idx
  on public.telemetry_integration_events (integration_id, created_at desc, id desc);

alter table public.telemetry_integrations enable row level security;
alter table public.telemetry_device_mappings enable row level security;
alter table public.telemetry_integration_events enable row level security;

revoke insert, update, delete on public.telemetry_integrations from authenticated;
grant select on public.telemetry_integrations to authenticated;
grant insert (organization_id, name, adapter_key) on public.telemetry_integrations to authenticated;
grant update (name, status) on public.telemetry_integrations to authenticated;
grant delete on public.telemetry_integrations to authenticated;

revoke insert, update, delete on public.telemetry_device_mappings from authenticated;
grant select on public.telemetry_device_mappings to authenticated;
grant insert (organization_id, integration_id, device_id, vehicle_id)
  on public.telemetry_device_mappings to authenticated;
grant update (device_id, vehicle_id) on public.telemetry_device_mappings to authenticated;
grant delete on public.telemetry_device_mappings to authenticated;

grant select on public.telemetry_integration_events to authenticated;

create policy telemetry_integrations_select_member
  on public.telemetry_integrations for select to authenticated
  using (public.is_organization_member(organization_id));
create policy telemetry_integrations_insert_operator
  on public.telemetry_integrations for insert to authenticated
  with check (
    adapter_key = 'development-test'
    and created_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );
create policy telemetry_integrations_update_operator
  on public.telemetry_integrations for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (
    adapter_key = 'development-test'
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );
create policy telemetry_integrations_delete_admin
  on public.telemetry_integrations for delete to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin']));

create policy telemetry_device_mappings_select_member
  on public.telemetry_device_mappings for select to authenticated
  using (public.is_organization_member(organization_id));
create policy telemetry_device_mappings_insert_operator
  on public.telemetry_device_mappings for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );
create policy telemetry_device_mappings_update_operator
  on public.telemetry_device_mappings for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy telemetry_device_mappings_delete_operator
  on public.telemetry_device_mappings for delete to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));

create policy telemetry_integration_events_select_member
  on public.telemetry_integration_events for select to authenticated
  using (public.is_organization_member(organization_id));

create function public.set_telemetry_integration_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger telemetry_integrations_set_updated_at
  before update on public.telemetry_integrations
  for each row execute function public.set_telemetry_integration_updated_at();

create trigger telemetry_device_mappings_set_updated_at
  before update on public.telemetry_device_mappings
  for each row execute function public.set_telemetry_integration_updated_at();

create function public.log_telemetry_integration_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_organization_id uuid;
  event_integration_id uuid;
  event_name text;
  event_kind text;
  event_message text;
begin
  if tg_op = 'DELETE' then
    event_organization_id := old.organization_id;
    event_integration_id := old.id;
    event_name := old.name;
    event_kind := 'integration_removed';
    event_message := 'Integration configuration removed. Existing telemetry history was retained.';
  elsif tg_op = 'INSERT' then
    event_organization_id := new.organization_id;
    event_integration_id := new.id;
    event_name := new.name;
    event_kind := 'integration_created';
    event_message := 'Development test adapter created. No external provider was contacted.';
  else
    event_organization_id := new.organization_id;
    event_integration_id := new.id;
    event_name := new.name;
    if old.status is distinct from new.status then
      event_kind := case when new.status = 'active'
        then 'integration_activated' else 'integration_deactivated' end;
      event_message := case when new.status = 'active'
        then 'Development test adapter activated.'
        else 'Integration deactivated.' end;
    elsif old.last_tested_at is distinct from new.last_tested_at then
      event_kind := 'setup_tested';
      event_message := case when new.last_test_status = 'passed'
        then 'Development adapter setup test passed; no external provider was contacted.'
        else 'Setup test needs a device-to-vehicle mapping.' end;
    elsif old.last_received_at is distinct from new.last_received_at then
      event_kind := 'test_telemetry_received';
      event_message := 'Controlled test observations were accepted and stored.';
    else
      event_kind := 'integration_updated';
      event_message := 'Integration settings updated.';
    end if;
  end if;

  insert into public.telemetry_integration_events (
    organization_id, integration_id, actor_user_id, event_type, message
  ) values (
    event_organization_id, event_integration_id, auth.uid(), event_kind,
    left(event_message || ' (' || event_name || ')', 300)
  );

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.log_telemetry_integration_change() from public, anon, authenticated;

create trigger telemetry_integrations_audit
  after insert or update or delete on public.telemetry_integrations
  for each row execute function public.log_telemetry_integration_change();

create function public.log_telemetry_device_mapping_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  mapping_row record;
  event_kind text;
begin
  if tg_op = 'DELETE' then
    mapping_row := old;
    event_kind := 'device_mapping_removed';
  elsif tg_op = 'UPDATE' then
    mapping_row := new;
    event_kind := 'device_mapping_updated';
  else
    mapping_row := new;
    event_kind := 'device_mapping_added';
  end if;

  insert into public.telemetry_integration_events (
    organization_id, integration_id, actor_user_id, event_type, message
  ) values (
    mapping_row.organization_id, mapping_row.integration_id, auth.uid(), event_kind,
    case event_kind
      when 'device_mapping_added' then 'A device was mapped to a registered vehicle.'
      when 'device_mapping_updated' then 'A device-to-vehicle mapping was updated.'
      else 'A device-to-vehicle mapping was removed.' end
  );

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.log_telemetry_device_mapping_change() from public, anon, authenticated;

create trigger telemetry_device_mappings_audit
  after insert or update or delete on public.telemetry_device_mappings
  for each row execute function public.log_telemetry_device_mapping_change();

create function public.reset_telemetry_integration_after_mapping_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_organization_id uuid;
  target_integration_id uuid;
begin
  if tg_op = 'DELETE' then
    target_organization_id := old.organization_id;
    target_integration_id := old.integration_id;
  else
    target_organization_id := new.organization_id;
    target_integration_id := new.integration_id;
  end if;

  update public.telemetry_integrations
  set status = case when status = 'active' then 'inactive' else status end,
      last_test_status = 'not_tested',
      last_tested_at = null
  where id = target_integration_id
    and organization_id = target_organization_id;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.reset_telemetry_integration_after_mapping_change() from public, anon, authenticated;

create trigger telemetry_device_mappings_reset_integration
  after insert or update or delete on public.telemetry_device_mappings
  for each row execute function public.reset_telemetry_integration_after_mapping_change();

create function public.validate_telemetry_integration_activation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'active' and old.status is distinct from 'active' then
    if new.last_test_status <> 'passed' or not exists (
      select 1
      from public.telemetry_device_mappings as mapping
      where mapping.integration_id = new.id
        and mapping.organization_id = new.organization_id
    ) then
      raise exception using
        errcode = '23514',
        message = 'Test the integration and map at least one device before activation.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.validate_telemetry_integration_activation() from public, anon, authenticated;

create trigger telemetry_integrations_validate_activation
  before update of status on public.telemetry_integrations
  for each row execute function public.validate_telemetry_integration_activation();

create function public.test_telemetry_integration(p_integration_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  integration_row public.telemetry_integrations%rowtype;
  mapped_device_count integer;
  test_status text;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'An authenticated user is required.';
  end if;

  select * into integration_row
  from public.telemetry_integrations
  where id = p_integration_id;

  if not found or not public.has_organization_role(
    integration_row.organization_id, array['owner', 'admin', 'dispatcher']
  ) then
    raise exception using errcode = '42501', message = 'Integration access is not authorized.';
  end if;
  if integration_row.adapter_key <> 'development-test' then
    raise exception using errcode = '22023', message = 'This adapter is not available in this environment.';
  end if;

  select count(*) into mapped_device_count
  from public.telemetry_device_mappings
  where organization_id = integration_row.organization_id
    and integration_id = integration_row.id;

  test_status := case when mapped_device_count > 0 then 'passed' else 'needs_mapping' end;
  update public.telemetry_integrations
  set last_tested_at = now(),
      last_test_status = test_status
  where id = integration_row.id
    and organization_id = integration_row.organization_id;

  return jsonb_build_object(
    'status', test_status,
    'mappedDeviceCount', mapped_device_count,
    'message', case when test_status = 'passed'
      then 'Setup check passed. No external provider was contacted.'
      else 'Map at least one device to a registered vehicle, then test again.' end
  );
end;
$$;

create function public.record_telemetry_integration_receipt(
  p_integration_id uuid,
  p_observation_count integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  integration_row public.telemetry_integrations%rowtype;
begin
  if auth.uid() is null or p_observation_count < 1 or p_observation_count > 20 then
    raise exception using errcode = '22023', message = 'The integration receipt is invalid.';
  end if;

  select * into integration_row
  from public.telemetry_integrations
  where id = p_integration_id;

  if not found or integration_row.status <> 'active'
    or not public.has_organization_role(
      integration_row.organization_id, array['owner', 'admin', 'dispatcher']
    ) then
    raise exception using errcode = '42501', message = 'Active integration access is not authorized.';
  end if;

  update public.telemetry_integrations
  set last_received_at = now(),
      received_observation_count = received_observation_count + p_observation_count
  where id = integration_row.id
    and organization_id = integration_row.organization_id;
end;
$$;

revoke all on function public.test_telemetry_integration(uuid) from public, anon;
revoke all on function public.record_telemetry_integration_receipt(uuid, integer) from public, anon;
grant execute on function public.test_telemetry_integration(uuid) to authenticated;
grant execute on function public.record_telemetry_integration_receipt(uuid, integer) to authenticated;
