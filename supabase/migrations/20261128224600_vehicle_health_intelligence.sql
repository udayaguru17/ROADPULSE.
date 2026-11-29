alter table public.telemetry_observations
  add constraint telemetry_observations_id_org_vehicle_key
  unique (id, organization_id, vehicle_id);

create table public.vehicle_health_thresholds (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  engine_temperature_warning_c numeric,
  engine_temperature_critical_c numeric,
  engine_rpm_min numeric,
  engine_rpm_max numeric,
  tyre_pressure_min_kpa numeric,
  tyre_pressure_max_kpa numeric,
  tyre_uneven_delta_kpa numeric,
  fuel_low_percent numeric,
  fuel_drop_percent_per_hour numeric,
  max_speed_kph numeric,
  max_speed_delta_kph_per_minute numeric,
  stale_after_seconds integer not null default 300,
  updated_by uuid not null default auth.uid() references auth.users (id) on delete restrict,
  updated_at timestamptz not null default now(),
  check (
    engine_temperature_warning_c is null
    or engine_temperature_warning_c between -80 and 300
  ),
  check (
    engine_temperature_critical_c is null
    or engine_temperature_critical_c between -80 and 300
  ),
  check (engine_rpm_min is null or engine_rpm_min between 0 and 30000),
  check (engine_rpm_max is null or engine_rpm_max between 0 and 30000),
  check (
    engine_rpm_min is null
    or engine_rpm_max is null
    or engine_rpm_min <= engine_rpm_max
  ),
  check (tyre_pressure_min_kpa is null or tyre_pressure_min_kpa between 0 and 2000),
  check (tyre_pressure_max_kpa is null or tyre_pressure_max_kpa between 0 and 2000),
  check (
    tyre_pressure_min_kpa is null
    or tyre_pressure_max_kpa is null
    or tyre_pressure_min_kpa <= tyre_pressure_max_kpa
  ),
  check (tyre_uneven_delta_kpa is null or tyre_uneven_delta_kpa between 0 and 2000),
  check (fuel_low_percent is null or fuel_low_percent between 0 and 100),
  check (fuel_drop_percent_per_hour is null or fuel_drop_percent_per_hour between 0 and 100),
  check (max_speed_kph is null or max_speed_kph between 0 and 500),
  check (
    max_speed_delta_kph_per_minute is null
    or max_speed_delta_kph_per_minute between 0 and 500
  ),
  check (stale_after_seconds between 30 and 86400),
  check (
    engine_temperature_critical_c is null
    or engine_temperature_warning_c is null
    or engine_temperature_critical_c >= engine_temperature_warning_c
  )
);

create table public.vehicle_health_assessments (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  vehicle_id uuid not null,
  source_observation_id bigint,
  assessed_at timestamptz not null default now(),
  observed_at timestamptz not null,
  health_score smallint check (health_score is null or health_score between 0 and 100),
  health_status text not null check (
    health_status in ('excellent', 'good', 'warning', 'critical', 'severe', 'unknown')
  ),
  confidence text not null check (confidence in ('high', 'medium', 'low', 'unknown')),
  source_type text not null check (source_type in ('manual', 'simulation', 'gps', 'telematics')),
  sensor_readings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(sensor_readings) = 'object'),
  measurement_summary jsonb not null default '{}'::jsonb
    check (jsonb_typeof(measurement_summary) = 'object'),
  detected_issues jsonb not null default '[]'::jsonb
    check (jsonb_typeof(detected_issues) = 'array'),
  sensor_data_quality jsonb not null default '{}'::jsonb
    check (jsonb_typeof(sensor_data_quality) = 'object'),
  recommendations jsonb not null default '[]'::jsonb
    check (jsonb_typeof(recommendations) = 'array'),
  created_by uuid not null default auth.uid() references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete restrict,
  foreign key (source_observation_id, organization_id, vehicle_id)
    references public.telemetry_observations (id, organization_id, vehicle_id) on delete restrict,
  check (
    (source_type = 'manual' and source_observation_id is null)
    or (source_type <> 'manual' and source_observation_id is not null)
  )
);

create unique index vehicle_health_source_observation_uidx
  on public.vehicle_health_assessments (organization_id, source_observation_id)
  where source_observation_id is not null;
create index vehicle_health_org_vehicle_assessed_idx
  on public.vehicle_health_assessments (organization_id, vehicle_id, assessed_at desc, id desc);

create function public.validate_vehicle_health_source_type()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  observation_source_type text;
begin
  if new.source_observation_id is null then
    return new;
  end if;

  select observation.source_type
  into observation_source_type
  from public.telemetry_observations as observation
  where observation.id = new.source_observation_id
    and observation.organization_id = new.organization_id
    and observation.vehicle_id = new.vehicle_id;

  if observation_source_type is null or observation_source_type <> new.source_type then
    raise exception using
      errcode = '23514',
      message = 'Health assessment provenance must match its source telemetry observation.';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_vehicle_health_source_type() from public, anon, authenticated;

create trigger vehicle_health_validate_source_type
  before insert on public.vehicle_health_assessments
  for each row
  execute function public.validate_vehicle_health_source_type();

alter table public.vehicle_health_thresholds enable row level security;
alter table public.vehicle_health_assessments enable row level security;

grant select, insert, update on public.vehicle_health_thresholds to authenticated;
grant select, insert on public.vehicle_health_assessments to authenticated;

create policy vehicle_health_thresholds_select_member
  on public.vehicle_health_thresholds for select to authenticated
  using (public.is_organization_member(organization_id));
create policy vehicle_health_thresholds_insert_operator
  on public.vehicle_health_thresholds for insert to authenticated
  with check (
    updated_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );
create policy vehicle_health_thresholds_update_operator
  on public.vehicle_health_thresholds for update to authenticated
  using (public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher']))
  with check (
    updated_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );

create policy vehicle_health_assessments_select_member
  on public.vehicle_health_assessments for select to authenticated
  using (public.is_organization_member(organization_id));
create policy vehicle_health_assessments_insert_operator
  on public.vehicle_health_assessments for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner', 'admin', 'dispatcher'])
  );

create view public.latest_vehicle_health_assessments
with (security_invoker = true)
as
select distinct on (organization_id, vehicle_id)
  id,
  organization_id,
  vehicle_id,
  source_observation_id,
  assessed_at,
  observed_at,
  health_score,
  health_status,
  confidence,
  source_type,
  sensor_readings,
  measurement_summary,
  detected_issues,
  sensor_data_quality,
  recommendations,
  created_by,
  created_at
from public.vehicle_health_assessments
order by organization_id, vehicle_id, assessed_at desc, id desc;

grant select on public.latest_vehicle_health_assessments to authenticated;
