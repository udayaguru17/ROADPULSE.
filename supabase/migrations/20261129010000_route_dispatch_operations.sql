create table public.drivers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  external_id text not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  phone text,
  license_status text not null default 'valid'
    check (license_status in ('valid', 'expiring', 'expired', 'unknown')),
  availability text not null default 'available'
    check (availability in ('available', 'assigned', 'unavailable')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, external_id),
  unique (id, organization_id)
);

create table public.transport_routes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  origin_name text not null check (length(btrim(origin_name)) between 1 and 160),
  origin_latitude double precision not null check (origin_latitude between -90 and 90),
  origin_longitude double precision not null check (origin_longitude between -180 and 180),
  destination_name text not null check (length(btrim(destination_name)) between 1 and 160),
  destination_latitude double precision not null check (destination_latitude between -90 and 90),
  destination_longitude double precision not null check (destination_longitude between -180 and 180),
  geometry jsonb not null,
  distance_meters double precision not null check (distance_meters >= 0),
  duration_seconds double precision not null check (duration_seconds >= 0),
  routing_provider text not null,
  alternatives jsonb not null default '[]'::jsonb,
  restricted_zone_ids uuid[] not null default '{}',
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);

create table public.route_stops (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  route_id uuid not null,
  sequence_number integer not null check (sequence_number >= 1),
  name text not null check (length(btrim(name)) between 1 and 160),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  stop_window_start timestamptz,
  stop_window_end timestamptz,
  created_at timestamptz not null default now(),
  foreign key (route_id, organization_id)
    references public.transport_routes (id, organization_id) on delete cascade,
  unique (route_id, sequence_number),
  check (
    stop_window_start is null
    or stop_window_end is null
    or stop_window_start <= stop_window_end
  )
);

create table public.dispatch_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  route_id uuid not null,
  vehicle_id uuid not null,
  driver_id uuid not null,
  title text not null check (length(btrim(title)) between 1 and 160),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'assigned', 'active', 'completed', 'cancelled')),
  scheduled_at timestamptz,
  assigned_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  deviation_detected boolean not null default false,
  exception_note text,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (route_id, organization_id)
    references public.transport_routes (id, organization_id) on delete restrict,
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete restrict,
  foreign key (driver_id, organization_id)
    references public.drivers (id, organization_id) on delete restrict,
  unique (id, organization_id)
);

create table public.dispatch_job_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  dispatch_job_id uuid not null,
  event_type text not null check (
    event_type in (
      'created', 'assigned', 'started', 'progress_updated',
      'deviation_detected', 'completed', 'cancelled', 'exception'
    )
  ),
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete cascade
);

alter table public.drivers enable row level security;
alter table public.transport_routes enable row level security;
alter table public.route_stops enable row level security;
alter table public.dispatch_jobs enable row level security;
alter table public.dispatch_job_events enable row level security;

grant select, insert, update, delete on public.drivers to authenticated;
grant select, insert, update, delete on public.transport_routes to authenticated;
grant select, insert, update, delete on public.route_stops to authenticated;
grant select, insert, update, delete on public.dispatch_jobs to authenticated;
grant select, insert on public.dispatch_job_events to authenticated;

create policy drivers_select_member on public.drivers
  for select to authenticated using (public.is_organization_member(organization_id));
create policy drivers_manage_operator on public.drivers
  for all to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create policy routes_select_member on public.transport_routes
  for select to authenticated using (public.is_organization_member(organization_id));
create policy routes_manage_operator on public.transport_routes
  for all to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher','analyst']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create policy route_stops_select_member on public.route_stops
  for select to authenticated using (public.is_organization_member(organization_id));
create policy route_stops_manage_operator on public.route_stops
  for all to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create policy dispatch_select_member on public.dispatch_jobs
  for select to authenticated using (public.is_organization_member(organization_id));
create policy dispatch_manage_operator on public.dispatch_jobs
  for all to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create policy dispatch_events_select_member on public.dispatch_job_events
  for select to authenticated using (public.is_organization_member(organization_id));
create policy dispatch_events_insert_operator on public.dispatch_job_events
  for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create function public.validate_dispatch_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  vehicle_status text;
  driver_availability text;
  driver_license_status text;
begin
  select operational_status into vehicle_status
  from public.vehicles
  where id = new.vehicle_id and organization_id = new.organization_id;
  if vehicle_status is null or vehicle_status <> 'active' then
    raise exception using errcode = '22023', message = 'Only active vehicles can be assigned to dispatch jobs.';
  end if;
  select availability, license_status into driver_availability, driver_license_status
  from public.drivers
  where id = new.driver_id and organization_id = new.organization_id;
  if driver_availability is null
    or driver_availability <> 'available'
    or driver_license_status in ('expired', 'unknown')
  then
    raise exception using errcode = '22023', message = 'Only available drivers with valid license status can be assigned.';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_dispatch_assignment() from public, anon, authenticated;

create trigger dispatch_jobs_validate_assignment
  before insert or update of vehicle_id, driver_id, status
  on public.dispatch_jobs
  for each row execute function public.validate_dispatch_assignment();

create function public.dispatch_job_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_type text;
  message text;
begin
  if tg_op = 'INSERT' then
    event_type := 'created';
    message := 'Transportation job created.';
  elsif old.status is distinct from new.status then
    event_type := case new.status
      when 'assigned' then 'assigned'
      when 'active' then 'started'
      when 'completed' then 'completed'
      when 'cancelled' then 'cancelled'
      else 'progress_updated'
    end;
    message := 'Dispatch status changed to ' || new.status || '.';
  elsif old.progress_percent is distinct from new.progress_percent then
    event_type := 'progress_updated';
    message := 'Dispatch progress updated to ' || new.progress_percent || '%.';
  elsif old.deviation_detected is distinct from new.deviation_detected and new.deviation_detected then
    event_type := 'deviation_detected';
    message := 'A route deviation was detected from available position data.';
  elsif old.exception_note is distinct from new.exception_note then
    event_type := 'exception';
    message := coalesce(new.exception_note, 'Dispatch exception updated.');
  else
    return new;
  end if;

  insert into public.dispatch_job_events (
    organization_id, dispatch_job_id, event_type, message, created_by
  ) values (
    new.organization_id, new.id, event_type, message, auth.uid()
  );

  if tg_op = 'INSERT' then
    update public.drivers set availability = 'assigned', updated_at = now()
    where id = new.driver_id and organization_id = new.organization_id;
  end if;
  if tg_op = 'UPDATE' and new.status in ('completed', 'cancelled') then
    update public.drivers set availability = 'available', updated_at = now()
    where id = new.driver_id and organization_id = new.organization_id;
  end if;
  return new;
end;
$$;

revoke all on function public.dispatch_job_audit() from public, anon, authenticated;

create trigger dispatch_jobs_audit
  after insert or update on public.dispatch_jobs
  for each row execute function public.dispatch_job_audit();
