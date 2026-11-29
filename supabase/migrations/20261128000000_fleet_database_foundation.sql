create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'dispatcher', 'analyst', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create index organization_members_user_id_idx
  on public.organization_members (user_id, organization_id);

create table public.fleets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);

create index fleets_organization_id_idx on public.fleets (organization_id);

create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  fleet_id uuid not null,
  external_id text not null check (length(btrim(external_id)) > 0),
  display_name text,
  vehicle_type text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, external_id),
  unique (id, organization_id),
  unique (id, fleet_id, organization_id),
  foreign key (fleet_id, organization_id)
    references public.fleets (id, organization_id) on delete cascade
);

create index vehicles_organization_fleet_idx
  on public.vehicles (organization_id, fleet_id);

create table public.telemetry_observations (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  fleet_id uuid,
  vehicle_id uuid not null,
  source_id text not null check (length(btrim(source_id)) > 0),
  provider_name text not null check (length(btrim(provider_name)) > 0),
  source_type text not null check (source_type in ('simulation', 'gps', 'telematics')),
  provider_event_id text not null check (length(btrim(provider_event_id)) > 0),
  event_at timestamptz not null,
  ingested_at timestamptz not null default now(),
  location extensions.geography(Point, 4326) not null,
  speed_kph double precision not null check (speed_kph >= 0 and speed_kph < 'Infinity'::double precision),
  heading_degrees double precision check (
    heading_degrees is null or (heading_degrees >= 0 and heading_degrees < 360)
  ),
  gps_accuracy_meters double precision check (
    gps_accuracy_meters is null or (
      gps_accuracy_meters >= 0 and gps_accuracy_meters < 'Infinity'::double precision
    )
  ),
  quality_flags text[] not null default '{}',
  simulation_scenario_id text,
  simulation_seed bigint,
  simulation_tick bigint,
  created_at timestamptz not null default now(),
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id),
  foreign key (vehicle_id, fleet_id, organization_id)
    references public.vehicles (id, fleet_id, organization_id),
  foreign key (fleet_id, organization_id)
    references public.fleets (id, organization_id),
  check (extensions.st_y(location::extensions.geometry) between -90 and 90),
  check (extensions.st_x(location::extensions.geometry) between -180 and 180),
  check (
    (
      source_type = 'simulation'
      and simulation_scenario_id is not null
      and simulation_seed is not null
      and simulation_tick is not null
      and simulation_tick >= 0
    )
    or (
      source_type in ('gps', 'telematics')
      and simulation_scenario_id is null
      and simulation_seed is null
      and simulation_tick is null
    )
  )
);

create unique index telemetry_provider_event_with_fleet_uidx
  on public.telemetry_observations (
    organization_id,
    fleet_id,
    source_id,
    vehicle_id,
    provider_event_id
  )
  where fleet_id is not null;
create unique index telemetry_provider_event_without_fleet_uidx
  on public.telemetry_observations (
    organization_id,
    source_id,
    vehicle_id,
    provider_event_id
  )
  where fleet_id is null;
create index telemetry_observations_org_event_idx
  on public.telemetry_observations (organization_id, event_at desc);
create index telemetry_observations_vehicle_event_idx
  on public.telemetry_observations (vehicle_id, event_at desc);
create index telemetry_observations_location_idx
  on public.telemetry_observations using gist (location);

create table public.geofences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  category text not null check (
    category in ('dangerous-road', 'restricted-area', 'school-zone', 'emergency-zone', 'custom')
  ),
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  shape extensions.geometry(Geometry, 4326) not null,
  radius_meters double precision,
  speed_limit_kph double precision check (
    speed_limit_kph is null or (speed_limit_kph >= 0 and speed_limit_kph < 'Infinity'::double precision)
  ),
  enabled boolean not null default true,
  dwell_threshold_ms bigint check (dwell_threshold_ms is null or dwell_threshold_ms >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  check (
    (
      extensions.geometrytype(shape) = 'POINT'
      and radius_meters is not null
      and radius_meters > 0
      and radius_meters < 'Infinity'::double precision
    )
    or (
      extensions.geometrytype(shape) = 'POLYGON'
      and radius_meters is null
      and extensions.st_isvalid(shape)
    )
  ),
  check (extensions.st_srid(shape) = 4326),
  check (not extensions.st_isempty(shape)),
  check (
    extensions.st_xmin(shape) >= -180
    and extensions.st_xmax(shape) <= 180
    and extensions.st_ymin(shape) >= -90
    and extensions.st_ymax(shape) <= 90
  )
);

create index geofences_organization_id_idx on public.geofences (organization_id);
create index geofences_shape_idx on public.geofences using gist (shape);

create table public.operational_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  fleet_id uuid,
  vehicle_id uuid,
  geofence_id uuid,
  category text not null check (
    category in ('behaviour', 'traffic', 'geofence', 'hazard', 'predictive', 'system')
  ),
  alert_type text not null check (length(btrim(alert_type)) > 0),
  title text not null check (length(btrim(title)) > 0),
  detail text not null default '',
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  occurred_at timestamptz not null,
  location extensions.geography(Point, 4326),
  evidence jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  acknowledged_by uuid references auth.users (id) on delete set null,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (fleet_id, organization_id)
    references public.fleets (id, organization_id),
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id),
  foreign key (vehicle_id, fleet_id, organization_id)
    references public.vehicles (id, fleet_id, organization_id),
  foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id)
);

create index operational_alerts_org_status_time_idx
  on public.operational_alerts (organization_id, status, occurred_at desc);
create index operational_alerts_vehicle_time_idx
  on public.operational_alerts (vehicle_id, occurred_at desc)
  where vehicle_id is not null;
create index operational_alerts_location_idx
  on public.operational_alerts using gist (location)
  where location is not null;

create function public.is_organization_member(target_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members as member
    where member.organization_id = target_organization_id
      and member.user_id = (select auth.uid())
  );
$$;

create function public.has_organization_role(
  target_organization_id uuid,
  allowed_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members as member
    where member.organization_id = target_organization_id
      and member.user_id = (select auth.uid())
      and member.role = any (allowed_roles)
  );
$$;

create function public.is_organization_creator(target_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organizations as organization
    where organization.id = target_organization_id
      and organization.created_by = (select auth.uid())
  );
$$;

revoke all on function public.is_organization_member(uuid) from public;
revoke all on function public.has_organization_role(uuid, text[]) from public;
revoke all on function public.is_organization_creator(uuid) from public;
grant execute on function public.is_organization_member(uuid) to authenticated;
grant execute on function public.has_organization_role(uuid, text[]) to authenticated;
grant execute on function public.is_organization_creator(uuid) to authenticated;

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.fleets enable row level security;
alter table public.vehicles enable row level security;
alter table public.telemetry_observations enable row level security;
alter table public.geofences enable row level security;
alter table public.operational_alerts enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.organizations to authenticated;
grant select, insert, update, delete on public.organization_members to authenticated;
grant select, insert, update, delete on public.fleets to authenticated;
grant select, insert, update, delete on public.vehicles to authenticated;
grant select, insert on public.telemetry_observations to authenticated;
grant select, insert, update, delete on public.geofences to authenticated;
grant select, insert, update on public.operational_alerts to authenticated;

create policy organizations_select_member
  on public.organizations for select to authenticated
  using (public.is_organization_member(id));
create policy organizations_select_creator
  on public.organizations for select to authenticated
  using (created_by = (select auth.uid()));
create policy organizations_insert_creator
  on public.organizations for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy organizations_update_admin
  on public.organizations for update to authenticated
  using (public.has_organization_role(id, array['owner', 'admin']))
  with check (public.has_organization_role(id, array['owner', 'admin']));
create policy organizations_delete_owner
  on public.organizations for delete to authenticated
  using (public.has_organization_role(id, array['owner']));

create policy organization_members_select_member
  on public.organization_members for select to authenticated
  using (public.is_organization_member(organization_id));
create policy organization_members_insert_authorized
  on public.organization_members for insert to authenticated
  with check (
    (
      user_id = (select auth.uid())
      and role = 'owner'
      and public.is_organization_creator(organization_id)
    )
    or (
      public.has_organization_role(organization_id, array['owner'])
    )
    or (
      role <> 'owner'
      and public.has_organization_role(organization_id, array['admin'])
    )
  );
create policy organization_members_update_authorized
  on public.organization_members for update to authenticated
  using (
    public.has_organization_role(organization_id, array['owner'])
    or (
      role <> 'owner'
      and public.has_organization_role(organization_id, array['admin'])
    )
  )
  with check (
    public.has_organization_role(organization_id, array['owner'])
    or (
      role <> 'owner'
      and public.has_organization_role(organization_id, array['admin'])
    )
  );
create policy organization_members_delete_authorized
  on public.organization_members for delete to authenticated
  using (
    (role <> 'owner' and public.has_organization_role(organization_id, array['admin']))
    or (
      user_id <> (select auth.uid())
      and public.has_organization_role(organization_id, array['owner'])
    )
  );

create policy fleets_select_member
  on public.fleets for select to authenticated
  using (public.is_organization_member(organization_id));
create policy fleets_insert_operator
  on public.fleets for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy fleets_update_operator
  on public.fleets for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy fleets_delete_admin
  on public.fleets for delete to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin']));

create policy vehicles_select_member
  on public.vehicles for select to authenticated
  using (public.is_organization_member(organization_id));
create policy vehicles_insert_operator
  on public.vehicles for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy vehicles_update_operator
  on public.vehicles for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy vehicles_delete_admin
  on public.vehicles for delete to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin']));

create policy telemetry_select_member
  on public.telemetry_observations for select to authenticated
  using (public.is_organization_member(organization_id));
create policy telemetry_insert_operator
  on public.telemetry_observations for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));

create policy geofences_select_member
  on public.geofences for select to authenticated
  using (public.is_organization_member(organization_id));
create policy geofences_insert_operator
  on public.geofences for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy geofences_update_operator
  on public.geofences for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy geofences_delete_admin
  on public.geofences for delete to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin']));

create policy operational_alerts_select_member
  on public.operational_alerts for select to authenticated
  using (public.is_organization_member(organization_id));
create policy operational_alerts_insert_operator
  on public.operational_alerts for insert to authenticated
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
create policy operational_alerts_update_operator
  on public.operational_alerts for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']));
