alter table public.geofences
  drop constraint geofences_category_check,
  add column description text not null default '',
  add column color text not null default '#E89A57',
  add column entry_enabled boolean not null default true,
  add column exit_enabled boolean not null default true,
  add column is_restricted boolean not null default false,
  add column valid_from timestamptz,
  add column valid_until timestamptz,
  add column active_days smallint[],
  add column daily_start_time time,
  add column daily_end_time time,
  add column time_zone text not null default 'UTC',
  add column applies_to_fleet_id uuid,
  add column applies_to_vehicle_id uuid,
  add column archived_at timestamptz,
  add constraint geofences_category_check check (
    category in (
      'dangerous-road', 'restricted-area', 'school-zone', 'emergency-zone',
      'depot', 'customer-location', 'hazard-zone', 'speed-restricted',
      'custom', 'custom-operational-boundary'
    )
  ),
  add constraint geofences_name_length_check check (length(btrim(name)) between 1 and 100),
  add constraint geofences_description_length_check check (length(description) <= 1000),
  add constraint geofences_color_check check (color ~ '^#[0-9A-Fa-f]{6}$'),
  add constraint geofences_validity_check check (
    valid_from is null or valid_until is null or valid_from < valid_until
  ),
  add constraint geofences_weekdays_check check (
    active_days is null
    or (
      cardinality(active_days) between 1 and 7
      and active_days <@ array[1,2,3,4,5,6,7]::smallint[]
    )
  ),
  add constraint geofences_daily_window_check check (
    (daily_start_time is null and daily_end_time is null)
    or (daily_start_time is not null and daily_end_time is not null and daily_start_time < daily_end_time)
  ),
  add constraint geofences_scope_check check (
    not (applies_to_fleet_id is not null and applies_to_vehicle_id is not null)
  ),
  add constraint geofences_applies_fleet_fk
    foreign key (applies_to_fleet_id, organization_id)
    references public.fleets (id, organization_id) on delete no action,
  add constraint geofences_applies_vehicle_fk
    foreign key (applies_to_vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete no action;

create index geofences_active_organization_idx
  on public.geofences (organization_id, enabled)
  where archived_at is null;
create index geofences_scope_fleet_idx
  on public.geofences (organization_id, applies_to_fleet_id)
  where applies_to_fleet_id is not null;
create index geofences_scope_vehicle_idx
  on public.geofences (organization_id, applies_to_vehicle_id)
  where applies_to_vehicle_id is not null;

create table public.geofence_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  geofence_id uuid not null,
  vehicle_id uuid not null,
  fleet_id uuid,
  dispatch_job_id uuid,
  driver_id uuid,
  observation_id bigint not null,
  event_type text not null check (
    event_type in (
      'entered', 'exited', 'unauthorized_presence', 'speed_violation',
      'presence_observed', 'boundary_uncertain'
    )
  ),
  confidence text not null check (confidence in ('confirmed', 'uncertain')),
  event_at timestamptz not null,
  location extensions.geography(Point, 4326) not null,
  speed_kph double precision not null check (speed_kph >= 0 and speed_kph < 'Infinity'::double precision),
  speed_limit_kph double precision,
  source_type text not null check (source_type in ('simulation', 'gps', 'telematics')),
  source_id text not null,
  provider_name text not null,
  quality_flags text[] not null default '{}',
  detail text not null,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, geofence_id, vehicle_id, observation_id, event_type),
  foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id) on delete no action,
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete no action,
  foreign key (fleet_id, organization_id)
    references public.fleets (id, organization_id) on delete no action,
  foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete no action,
  foreign key (driver_id, organization_id)
    references public.drivers (id, organization_id) on delete no action,
  foreign key (observation_id, organization_id, vehicle_id)
    references public.telemetry_observations (id, organization_id, vehicle_id) on delete no action
);

create index geofence_events_org_time_idx
  on public.geofence_events (organization_id, event_at desc);
create index geofence_events_vehicle_time_idx
  on public.geofence_events (organization_id, vehicle_id, event_at desc);
create index geofence_events_zone_time_idx
  on public.geofence_events (organization_id, geofence_id, event_at desc);
create index geofence_events_location_idx
  on public.geofence_events using gist (location);

create table public.geofence_vehicle_state (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  geofence_id uuid not null,
  vehicle_id uuid not null,
  last_observation_id bigint not null,
  last_event_at timestamptz not null,
  inside boolean,
  speed_violation_active boolean not null default false,
  boundary_uncertain_active boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (organization_id, geofence_id, vehicle_id),
  foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id) on delete cascade,
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete cascade,
  foreign key (last_observation_id, organization_id, vehicle_id)
    references public.telemetry_observations (id, organization_id, vehicle_id) on delete cascade
);

create table public.geofence_audit_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  geofence_id uuid not null,
  actor_id uuid references auth.users (id) on delete set null,
  event_type text not null check (
    event_type in ('created', 'updated', 'activated', 'deactivated', 'archived', 'unarchived')
  ),
  previous_values jsonb,
  current_values jsonb not null,
  created_at timestamptz not null default now(),
  foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id) on delete no action
);

create index geofence_audit_events_org_time_idx
  on public.geofence_audit_events (organization_id, created_at desc);
create index geofence_audit_events_geofence_time_idx
  on public.geofence_audit_events (geofence_id, created_at desc);

create table public.geofence_alert_history (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  geofence_event_id uuid not null,
  operational_alert_id uuid not null,
  previous_status text,
  current_status text not null check (current_status in ('open', 'acknowledged', 'resolved')),
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (geofence_event_id, organization_id)
    references public.geofence_events (id, organization_id) on delete cascade,
  foreign key (operational_alert_id)
    references public.operational_alerts (id) on delete cascade
);

create index geofence_alert_history_org_time_idx
  on public.geofence_alert_history (organization_id, created_at desc);

alter table public.operational_alerts
  add column geofence_event_id uuid,
  add column dispatch_job_id uuid,
  add column driver_id uuid,
  add constraint operational_alerts_geofence_event_fk
    foreign key (geofence_event_id, organization_id)
    references public.geofence_events (id, organization_id) on delete cascade,
  add constraint operational_alerts_dispatch_job_fk
    foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete no action,
  add constraint operational_alerts_driver_fk
    foreign key (driver_id, organization_id)
    references public.drivers (id, organization_id) on delete no action;

create unique index operational_alerts_geofence_event_uidx
  on public.operational_alerts (geofence_event_id)
  where geofence_event_id is not null;
create index operational_alerts_dispatch_job_idx
  on public.operational_alerts (organization_id, dispatch_job_id, occurred_at desc)
  where dispatch_job_id is not null;

alter table public.geofence_events enable row level security;
alter table public.geofence_vehicle_state enable row level security;
alter table public.geofence_audit_events enable row level security;
alter table public.geofence_alert_history enable row level security;

grant select on public.geofence_events to authenticated;
grant select on public.geofence_audit_events to authenticated;
grant select on public.geofence_alert_history to authenticated;
revoke all on public.geofence_vehicle_state from public, anon, authenticated;
revoke insert, update, delete on public.geofence_events from public, anon, authenticated;
revoke insert, update, delete on public.geofence_audit_events from public, anon, authenticated;
revoke insert, update, delete on public.geofence_alert_history from public, anon, authenticated;

create policy geofence_events_select_member
  on public.geofence_events for select to authenticated
  using (public.is_organization_member(organization_id));
create policy geofence_audit_select_admin
  on public.geofence_audit_events for select to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin']));
create policy geofence_alert_history_select_member
  on public.geofence_alert_history for select to authenticated
  using (public.is_organization_member(organization_id));

create function public.geofence_area(
  p_shape extensions.geometry,
  p_radius_meters double precision
)
returns extensions.geometry
language sql
immutable
set search_path = ''
as $$
  select case
    when extensions.geometrytype(p_shape) = 'POINT'
      then extensions.st_buffer(p_shape::extensions.geography, p_radius_meters)::extensions.geometry
    else p_shape
  end;
$$;

create function public.validate_geofence_configuration()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from pg_catalog.pg_timezone_names as zone
    where zone.name = new.time_zone
  ) then
    raise exception using errcode = '22023', message = 'Choose a valid IANA time zone.';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

create trigger geofences_validate_configuration
  before insert or update on public.geofences
  for each row execute function public.validate_geofence_configuration();

create function public.record_geofence_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  action text;
begin
  if tg_op = 'INSERT' then
    action := 'created';
  elsif old.archived_at is null and new.archived_at is not null then
    action := 'archived';
  elsif old.archived_at is not null and new.archived_at is null then
    action := 'unarchived';
  elsif old.enabled is distinct from new.enabled then
    action := case when new.enabled then 'activated' else 'deactivated' end;
  else
    action := 'updated';
  end if;

  insert into public.geofence_audit_events (
    organization_id, geofence_id, actor_id, event_type, previous_values, current_values
  )
  values (
    new.organization_id,
    new.id,
    (select auth.uid()),
    action,
    case when tg_op = 'INSERT' then null else to_jsonb(old) end,
    to_jsonb(new)
  );

  if tg_op = 'UPDATE' and (
    extensions.st_asbinary(old.shape) is distinct from extensions.st_asbinary(new.shape)
    or old.radius_meters is distinct from new.radius_meters
    or old.enabled is distinct from new.enabled
    or old.archived_at is distinct from new.archived_at
    or old.applies_to_fleet_id is distinct from new.applies_to_fleet_id
    or old.applies_to_vehicle_id is distinct from new.applies_to_vehicle_id
  ) then
    delete from public.geofence_vehicle_state
    where organization_id = new.organization_id and geofence_id = new.id;
  end if;
  return new;
end;
$$;

create trigger geofences_record_audit
  after insert or update on public.geofences
  for each row execute function public.record_geofence_audit();

create function public.record_geofence_alert_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.geofence_event_id is null or old.status is not distinct from new.status then
    return new;
  end if;
  if old.status = 'resolved' or (old.status = 'acknowledged' and new.status = 'open') then
    raise exception using errcode = '22023', message = 'Resolved geofence alerts cannot be reopened and acknowledged alerts cannot be unacknowledged.';
  end if;
  if new.status = 'acknowledged' then
    new.acknowledged_by := (select auth.uid());
    new.acknowledged_at := coalesce(new.acknowledged_at, pg_catalog.now());
  elsif new.status = 'resolved' then
    new.resolved_at := coalesce(new.resolved_at, pg_catalog.now());
  end if;

  insert into public.geofence_alert_history (
    organization_id, geofence_event_id, operational_alert_id,
    previous_status, current_status, actor_id
  )
  values (
    new.organization_id, new.geofence_event_id, new.id,
    old.status, new.status, (select auth.uid())
  );
  return new;
end;
$$;

create trigger operational_alerts_record_geofence_status
  before update on public.operational_alerts
  for each row execute function public.record_geofence_alert_status();

create function public.write_geofence_event(
  p_organization_id uuid,
  p_geofence_id uuid,
  p_vehicle_id uuid,
  p_fleet_id uuid,
  p_dispatch_job_id uuid,
  p_driver_id uuid,
  p_observation_id bigint,
  p_event_type text,
  p_confidence text,
  p_event_at timestamptz,
  p_location extensions.geography,
  p_speed_kph double precision,
  p_speed_limit_kph double precision,
  p_source_type text,
  p_source_id text,
  p_provider_name text,
  p_quality_flags text[],
  p_detail text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_id uuid;
  zone_name text;
  zone_severity text;
  alert_severity text;
  alert_title text;
begin
  select name, severity into zone_name, zone_severity
  from public.geofences
  where id = p_geofence_id and organization_id = p_organization_id;
  if not found then
    raise exception using errcode = '23503', message = 'The geofence no longer exists in this organization.';
  end if;

  insert into public.geofence_events (
    organization_id, geofence_id, vehicle_id, fleet_id, dispatch_job_id, driver_id,
    observation_id, event_type, confidence, event_at, location, speed_kph,
    speed_limit_kph, source_type, source_id, provider_name, quality_flags, detail
  )
  values (
    p_organization_id, p_geofence_id, p_vehicle_id, p_fleet_id, p_dispatch_job_id, p_driver_id,
    p_observation_id, p_event_type, p_confidence, p_event_at, p_location, p_speed_kph,
    p_speed_limit_kph, p_source_type, p_source_id, p_provider_name, p_quality_flags, p_detail
  )
  on conflict (organization_id, geofence_id, vehicle_id, observation_id, event_type) do nothing
  returning id into event_id;

  if event_id is null or p_event_type = 'boundary_uncertain' then
    return event_id;
  end if;

  alert_severity := case when p_confidence = 'uncertain' then 'low' else zone_severity end;
  alert_title := case p_event_type
    when 'unauthorized_presence' then 'Restricted-area presence'
    when 'speed_violation' then 'Geofence speed limit exceeded'
    when 'presence_observed' then 'Possible restricted-area presence'
    when 'entered' then 'Vehicle entered geofence'
    when 'exited' then 'Vehicle exited geofence'
    else 'Geofence event'
  end;
  insert into public.operational_alerts (
    organization_id, fleet_id, vehicle_id, geofence_id, geofence_event_id,
    dispatch_job_id, driver_id, category, alert_type, title, detail, severity,
    status, occurred_at, location, metadata
  )
  values (
    p_organization_id, p_fleet_id, p_vehicle_id, p_geofence_id, event_id,
    p_dispatch_job_id, p_driver_id, 'geofence', p_event_type, alert_title,
    p_detail, alert_severity, 'open', p_event_at, p_location,
    pg_catalog.jsonb_build_object(
      'confidence', p_confidence,
      'source_type', p_source_type,
      'source_id', p_source_id,
      'provider_name', p_provider_name,
      'geofence_event_id', event_id
    )
  )
  on conflict (geofence_event_id) where geofence_event_id is not null do nothing;

  return event_id;
end;
$$;

create function public.process_geofence_telemetry_observation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  zone record;
  vehicle_fleet_id uuid;
  active_job_id uuid;
  active_driver_id uuid;
  zone_area extensions.geometry;
  zone_boundary extensions.geometry;
  is_inside boolean;
  is_uncertain boolean;
  state_row public.geofence_vehicle_state%rowtype;
  inserted_rows integer;
  event_kind text;
  event_detail text;
begin
  if new.event_at < pg_catalog.now() - interval '10 minutes'
    or new.event_at > pg_catalog.now() + interval '30 seconds'
    or new.quality_flags && array['invalid', 'stale', 'out-of-order']::text[]
  then
    return new;
  end if;

  select fleet_id into vehicle_fleet_id
  from public.vehicles
  where id = new.vehicle_id and organization_id = new.organization_id;

  select id, driver_id into active_job_id, active_driver_id
  from public.dispatch_jobs
  where organization_id = new.organization_id
    and vehicle_id = new.vehicle_id
    and status in ('assigned', 'active')
  order by case when status = 'active' then 0 else 1 end, created_at desc
  limit 1;

  for zone in
    select *
    from public.geofences as candidate
    where candidate.organization_id = new.organization_id
      and candidate.enabled
      and candidate.archived_at is null
      and (candidate.valid_from is null or candidate.valid_from <= new.event_at)
      and (candidate.valid_until is null or candidate.valid_until > new.event_at)
      and (candidate.applies_to_vehicle_id is null or candidate.applies_to_vehicle_id = new.vehicle_id)
      and (candidate.applies_to_fleet_id is null or candidate.applies_to_fleet_id = vehicle_fleet_id)
      and (
        candidate.active_days is null
        or extract(isodow from (new.event_at at time zone candidate.time_zone))::smallint = any(candidate.active_days)
      )
      and (
        candidate.daily_start_time is null
        or (
          (new.event_at at time zone candidate.time_zone)::time >= candidate.daily_start_time
          and (new.event_at at time zone candidate.time_zone)::time < candidate.daily_end_time
        )
      )
  loop
    zone_area := public.geofence_area(zone.shape, zone.radius_meters);
    is_inside := extensions.st_covers(zone_area, new.location::extensions.geometry);
    zone_boundary := extensions.st_boundary(zone_area);
    is_uncertain := new.gps_accuracy_meters is not null
      and new.gps_accuracy_meters > 0
      and extensions.st_dwithin(
        new.location,
        zone_boundary::extensions.geography,
        new.gps_accuracy_meters
      );

    insert into public.geofence_vehicle_state (
      organization_id, geofence_id, vehicle_id, last_observation_id, last_event_at,
      inside, speed_violation_active, boundary_uncertain_active
    )
    values (
      new.organization_id, zone.id, new.vehicle_id, new.id, new.event_at,
      case when is_uncertain then null else is_inside end,
      false, is_uncertain
    )
    on conflict (organization_id, geofence_id, vehicle_id) do nothing;
    get diagnostics inserted_rows = row_count;

    if inserted_rows = 1 then
      if is_uncertain then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'boundary_uncertain', 'uncertain',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'Telemetry accuracy overlaps the geofence boundary; no entry or exit is confirmed.'
        );
      elsif zone.category = 'restricted-area' and is_inside then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'presence_observed', 'uncertain',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'The first accepted observation is inside this restricted area; the boundary crossing was not observed.'
        );
      end if;
      continue;
    end if;

    select * into state_row
    from public.geofence_vehicle_state
    where organization_id = new.organization_id
      and geofence_id = zone.id
      and vehicle_id = new.vehicle_id
    for update;

    if new.event_at <= state_row.last_event_at then
      continue;
    end if;

    if is_uncertain then
      if not state_row.boundary_uncertain_active then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'boundary_uncertain', 'uncertain',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'Telemetry accuracy overlaps the geofence boundary; no entry or exit is confirmed.'
        );
      end if;
      update public.geofence_vehicle_state
      set last_observation_id = new.id,
          last_event_at = new.event_at,
          boundary_uncertain_active = true,
          updated_at = pg_catalog.now()
      where organization_id = new.organization_id
        and geofence_id = zone.id
        and vehicle_id = new.vehicle_id;
      continue;
    end if;

    if state_row.inside is null then
      if zone.category = 'restricted-area' and is_inside then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'presence_observed', 'uncertain',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'The first reliable observation is inside this restricted area; the boundary crossing was not observed.'
        );
      end if;
      update public.geofence_vehicle_state
      set last_observation_id = new.id,
          last_event_at = new.event_at,
          inside = is_inside,
          speed_violation_active = false,
          boundary_uncertain_active = false,
          updated_at = pg_catalog.now()
      where organization_id = new.organization_id
        and geofence_id = zone.id
        and vehicle_id = new.vehicle_id;
      continue;
    end if;

    if state_row.inside is distinct from is_inside then
      if is_inside then
        event_kind := case
          when zone.category = 'restricted-area' then 'unauthorized_presence'
          else 'entered'
        end;
        if zone.entry_enabled then
          event_detail := case
            when event_kind = 'unauthorized_presence'
              then 'Vehicle entered restricted area ' || zone.name || '.'
            else 'Vehicle entered ' || zone.name || '.'
          end;
          perform public.write_geofence_event(
            new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
            active_job_id, active_driver_id, new.id, event_kind, 'confirmed',
            new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
            new.source_type, new.source_id, new.provider_name, new.quality_flags, event_detail
          );
        end if;
      elsif zone.exit_enabled then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'exited', 'confirmed',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'Vehicle exited ' || zone.name || '.'
        );
      end if;
    end if;

    if is_inside and zone.speed_limit_kph is not null and new.speed_kph > zone.speed_limit_kph then
      if not state_row.speed_violation_active then
        perform public.write_geofence_event(
          new.organization_id, zone.id, new.vehicle_id, vehicle_fleet_id,
          active_job_id, active_driver_id, new.id, 'speed_violation', 'confirmed',
          new.event_at, new.location, new.speed_kph, zone.speed_limit_kph,
          new.source_type, new.source_id, new.provider_name, new.quality_flags,
          'Vehicle speed ' || round(new.speed_kph::numeric, 1) || ' km/h exceeds the ' ||
            zone.speed_limit_kph || ' km/h limit in ' || zone.name || '.'
        );
      end if;
    end if;

    update public.geofence_vehicle_state
    set last_observation_id = new.id,
        last_event_at = new.event_at,
        inside = is_inside,
        speed_violation_active = (
          is_inside and zone.speed_limit_kph is not null and new.speed_kph > zone.speed_limit_kph
        ),
        boundary_uncertain_active = false,
        updated_at = pg_catalog.now()
    where organization_id = new.organization_id
      and geofence_id = zone.id
      and vehicle_id = new.vehicle_id;
  end loop;
  return new;
end;
$$;

create trigger telemetry_process_geofence_observation
  after insert on public.telemetry_observations
  for each row execute function public.process_geofence_telemetry_observation();

create function public.save_geofence(
  p_organization_id uuid,
  p_geofence_id uuid,
  p_name text,
  p_description text,
  p_category text,
  p_severity text,
  p_geometry jsonb,
  p_radius_meters double precision,
  p_color text,
  p_speed_limit_kph double precision,
  p_enabled boolean,
  p_entry_enabled boolean,
  p_exit_enabled boolean,
  p_is_restricted boolean,
  p_valid_from timestamptz,
  p_valid_until timestamptz,
  p_active_days smallint[],
  p_daily_start_time time,
  p_daily_end_time time,
  p_time_zone text,
  p_applies_to_fleet_id uuid,
  p_applies_to_vehicle_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  parsed_shape extensions.geometry;
  saved_id uuid;
  geometry_kind text;
begin
  if not public.has_organization_role(p_organization_id, array['owner', 'admin', 'dispatcher']) then
    raise exception using errcode = '42501', message = 'You do not have permission to manage geofences in this organization.';
  end if;
  if p_geometry is null or pg_catalog.jsonb_typeof(p_geometry) <> 'object' then
    raise exception using errcode = '22023', message = 'Provide a GeoJSON Point or Polygon boundary.';
  end if;
  geometry_kind := p_geometry ->> 'type';
  if geometry_kind not in ('Point', 'Polygon') then
    raise exception using errcode = '22023', message = 'Only circle centers and single-ring polygons are supported.';
  end if;
  if pg_catalog.length(coalesce(p_name, '')) not between 1 and 100
    or pg_catalog.length(coalesce(p_description, '')) > 1000
    or p_category not in (
      'dangerous-road', 'restricted-area', 'school-zone', 'emergency-zone',
      'depot', 'customer-location', 'hazard-zone', 'speed-restricted',
      'custom', 'custom-operational-boundary'
    )
    or p_severity not in ('low', 'medium', 'high', 'critical')
    or p_color !~ '^#[0-9A-Fa-f]{6}$'
    or (p_speed_limit_kph is not null and (p_speed_limit_kph < 0 or p_speed_limit_kph > 300))
    or (p_valid_from is not null and p_valid_until is not null and p_valid_from >= p_valid_until)
    or (p_applies_to_fleet_id is not null and p_applies_to_vehicle_id is not null)
  then
    raise exception using errcode = '22023', message = 'Geofence details contain invalid values.';
  end if;
  if p_time_zone is null or not exists (
    select 1 from pg_catalog.pg_timezone_names as zone where zone.name = p_time_zone
  ) then
    raise exception using errcode = '22023', message = 'Choose a valid IANA time zone.';
  end if;
  if p_daily_start_time is not null and (
    p_daily_end_time is null or p_daily_start_time >= p_daily_end_time
  ) then
    raise exception using errcode = '22023', message = 'Daily time restrictions require an end time after the start time.';
  end if;
  if p_daily_start_time is null and p_daily_end_time is not null then
    raise exception using errcode = '22023', message = 'Choose both a start and end time for a daily restriction.';
  end if;
  if p_active_days is not null and (
    pg_catalog.cardinality(p_active_days) < 1
    or pg_catalog.cardinality(p_active_days) > 7
    or not (p_active_days <@ array[1,2,3,4,5,6,7]::smallint[])
    or pg_catalog.cardinality(p_active_days) <>
      pg_catalog.cardinality(array(select distinct day from pg_catalog.unnest(p_active_days) as day))
  ) then
    raise exception using errcode = '22023', message = 'Select one or more valid weekdays without duplicates.';
  end if;

  begin
    parsed_shape := extensions.st_geomfromgeojson(p_geometry::text);
  exception when others then
    raise exception using errcode = '22023', message = 'The supplied geofence geometry is not valid GeoJSON.';
  end;
  parsed_shape := extensions.st_setsrid(parsed_shape, 4326);
  if geometry_kind = 'Point' then
    if p_radius_meters is null or p_radius_meters <= 0 or p_radius_meters > 100000
      or extensions.geometrytype(parsed_shape) <> 'POINT'
    then
      raise exception using errcode = '22023', message = 'Circle boundaries require a valid center and radius from 1 to 100,000 meters.';
    end if;
  elsif p_radius_meters is not null
    or extensions.geometrytype(parsed_shape) <> 'POLYGON'
    or not extensions.st_isvalid(parsed_shape)
    or extensions.st_npoints(parsed_shape) > 501
    or extensions.st_numinteriorrings(parsed_shape) <> 0
  then
    raise exception using errcode = '22023', message = 'Polygon boundaries must be valid, single-ring polygons with at most 500 vertices.';
  end if;
  if extensions.st_isempty(parsed_shape)
    or extensions.st_xmin(parsed_shape) < -180
    or extensions.st_xmax(parsed_shape) > 180
    or extensions.st_ymin(parsed_shape) < -90
    or extensions.st_ymax(parsed_shape) > 90
  then
    raise exception using errcode = '22023', message = 'Geofence coordinates must be within valid longitude and latitude bounds.';
  end if;

  if p_geofence_id is null then
    insert into public.geofences (
      organization_id, name, description, category, severity, shape, radius_meters,
      color, speed_limit_kph, enabled, entry_enabled, exit_enabled, is_restricted,
      valid_from, valid_until, active_days, daily_start_time, daily_end_time, time_zone,
      applies_to_fleet_id, applies_to_vehicle_id
    )
    values (
      p_organization_id, pg_catalog.btrim(p_name), pg_catalog.btrim(p_description), p_category,
      p_severity, parsed_shape, p_radius_meters, p_color, p_speed_limit_kph,
      p_enabled, p_entry_enabled, p_exit_enabled, p_is_restricted, p_valid_from, p_valid_until,
      p_active_days, p_daily_start_time, p_daily_end_time, p_time_zone,
      p_applies_to_fleet_id, p_applies_to_vehicle_id
    )
    returning id into saved_id;
  else
    update public.geofences
    set name = pg_catalog.btrim(p_name),
        description = pg_catalog.btrim(p_description),
        category = p_category,
        severity = p_severity,
        shape = parsed_shape,
        radius_meters = p_radius_meters,
        color = p_color,
        speed_limit_kph = p_speed_limit_kph,
        enabled = p_enabled,
        entry_enabled = p_entry_enabled,
        exit_enabled = p_exit_enabled,
        is_restricted = p_is_restricted,
        valid_from = p_valid_from,
        valid_until = p_valid_until,
        active_days = p_active_days,
        daily_start_time = p_daily_start_time,
        daily_end_time = p_daily_end_time,
        time_zone = p_time_zone,
        applies_to_fleet_id = p_applies_to_fleet_id,
        applies_to_vehicle_id = p_applies_to_vehicle_id
    where id = p_geofence_id and organization_id = p_organization_id
    returning id into saved_id;
    if saved_id is null then
      raise exception using errcode = 'P0002', message = 'The geofence was not found in this organization.';
    end if;
  end if;
  return saved_id;
end;
$$;

create function public.check_geofence_route_intersections(
  p_organization_id uuid,
  p_route_geojson jsonb,
  p_vehicle_id uuid default null,
  p_at timestamptz default now()
)
returns table (
  geofence_id uuid,
  name text,
  category text,
  severity text,
  color text,
  intersection_geometry jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  route_shape extensions.geometry;
  zone record;
  vehicle_fleet_id uuid;
  zone_shape extensions.geometry;
  local_at timestamp;
begin
  if not public.is_organization_member(p_organization_id) then
    raise exception using errcode = '42501', message = 'You cannot inspect routes or restrictions for this organization.';
  end if;
  if p_route_geojson is null
    or pg_catalog.length(p_route_geojson::text) > 1000000
    or p_route_geojson ->> 'type' not in ('LineString', 'MultiLineString')
  then
    raise exception using errcode = '22023', message = 'A valid LineString or MultiLineString route geometry is required.';
  end if;
  begin
    route_shape := extensions.st_setsrid(extensions.st_geomfromgeojson(p_route_geojson::text), 4326);
  exception when others then
    raise exception using errcode = '22023', message = 'The route geometry is invalid GeoJSON.';
  end;
  if extensions.geometrytype(route_shape) not in ('LINESTRING', 'MULTILINESTRING')
    or extensions.st_isempty(route_shape)
    or not extensions.st_isvalid(route_shape)
    or extensions.st_npoints(route_shape) < 2
    or extensions.st_xmin(route_shape) < -180
    or extensions.st_xmax(route_shape) > 180
    or extensions.st_ymin(route_shape) < -90
    or extensions.st_ymax(route_shape) > 90
  then
    raise exception using errcode = '22023', message = 'The route must contain at least two valid coordinates.';
  end if;
  if p_vehicle_id is not null then
    select fleet_id into vehicle_fleet_id
    from public.vehicles
    where id = p_vehicle_id and organization_id = p_organization_id;
    if not found then
      raise exception using errcode = '22023', message = 'Select a vehicle that belongs to this organization.';
    end if;
  end if;

  for zone in
    select candidate.*
    from public.geofences as candidate
    where candidate.organization_id = p_organization_id
      and candidate.enabled
      and candidate.archived_at is null
      and candidate.is_restricted
      and (candidate.valid_from is null or candidate.valid_from <= p_at)
      and (candidate.valid_until is null or candidate.valid_until > p_at)
      and (
        p_vehicle_id is null
        or (candidate.applies_to_vehicle_id is null or candidate.applies_to_vehicle_id = p_vehicle_id)
      )
      and (
        p_vehicle_id is null
        or (candidate.applies_to_fleet_id is null or candidate.applies_to_fleet_id = vehicle_fleet_id)
      )
  loop
    if zone.active_days is not null then
      local_at := p_at at time zone zone.time_zone;
      if extract(isodow from local_at)::smallint <> all(zone.active_days) then
        continue;
      end if;
    end if;
    if zone.daily_start_time is not null then
      local_at := p_at at time zone zone.time_zone;
      if local_at::time < zone.daily_start_time or local_at::time >= zone.daily_end_time then
        continue;
      end if;
    end if;
    zone_shape := public.geofence_area(zone.shape, zone.radius_meters);
    if extensions.st_intersects(zone_shape, route_shape) then
      return query
      select
        zone.id,
        zone.name,
        zone.category,
        zone.severity,
        zone.color,
        extensions.st_asgeojson(extensions.st_intersection(zone_shape, route_shape))::jsonb;
    end if;
  end loop;
end;
$$;

create view public.geofences_with_geojson
with (security_invoker = true)
as
select
  geofence.id,
  geofence.organization_id,
  geofence.name,
  geofence.description,
  geofence.category,
  geofence.severity,
  geofence.color,
  geofence.enabled,
  geofence.entry_enabled,
  geofence.exit_enabled,
  geofence.is_restricted,
  geofence.speed_limit_kph,
  geofence.radius_meters,
  geofence.valid_from,
  geofence.valid_until,
  geofence.active_days,
  geofence.daily_start_time,
  geofence.daily_end_time,
  geofence.time_zone,
  geofence.applies_to_fleet_id,
  geofence.applies_to_vehicle_id,
  geofence.archived_at,
  geofence.created_at,
  geofence.updated_at,
  extensions.st_asgeojson(geofence.shape)::jsonb as shape_geojson
from public.geofences as geofence;

grant select on public.geofences_with_geojson to authenticated;
revoke all on function public.geofence_area(extensions.geometry, double precision) from public, anon, authenticated;
revoke all on function public.validate_geofence_configuration() from public, anon, authenticated;
revoke all on function public.record_geofence_audit() from public, anon, authenticated;
revoke all on function public.record_geofence_alert_status() from public, anon, authenticated;
revoke all on function public.write_geofence_event(uuid, uuid, uuid, uuid, uuid, uuid, bigint, text, text, timestamptz, extensions.geography, double precision, double precision, text, text, text, text[], text) from public, anon, authenticated;
revoke all on function public.process_geofence_telemetry_observation() from public, anon, authenticated;
revoke all on function public.save_geofence(uuid, uuid, text, text, text, text, jsonb, double precision, text, double precision, boolean, boolean, boolean, boolean, timestamptz, timestamptz, smallint[], time, time, text, uuid, uuid) from public, anon;
revoke all on function public.check_geofence_route_intersections(uuid, jsonb, uuid, timestamptz) from public, anon;
grant execute on function public.save_geofence(uuid, uuid, text, text, text, text, jsonb, double precision, text, double precision, boolean, boolean, boolean, boolean, timestamptz, timestamptz, smallint[], time, time, text, uuid, uuid) to authenticated;
grant execute on function public.check_geofence_route_intersections(uuid, jsonb, uuid, timestamptz) to authenticated;

