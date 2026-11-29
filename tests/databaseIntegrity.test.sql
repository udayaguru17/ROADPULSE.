begin;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and indexname = 'telemetry_observations_org_event_id_idx'
  ) then
    raise exception 'Expected organization-scoped telemetry ordering index is missing.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and indexname = 'telemetry_observations_latest_real_vehicle_idx'
  ) then
    raise exception 'Expected latest real vehicle telemetry index is missing.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_class
    where oid = 'public.latest_real_vehicle_telemetry'::regclass
      and reloptions @> array['security_invoker=true']
  ) then
    raise exception 'Latest real vehicle telemetry view must use invoker security.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_indexes
    where schemaname = 'public'
      and indexname = 'telemetry_observations_latest_test_replay_idx'
  ) then
    raise exception 'Expected controlled test replay index is missing.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_class
    where oid = 'public.latest_test_replay_vehicle_telemetry'::regclass
      and reloptions @> array['security_invoker=true']
  ) then
    raise exception 'Latest test replay view must use invoker security.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.telemetry_integrations'::regclass
      and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.telemetry_device_mappings'::regclass
      and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.telemetry_integration_events'::regclass
      and relrowsecurity
  ) then
    raise exception 'Integration and device mapping tables must enforce RLS.';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'telemetry_integrations'
      and column_name ~* '(secret|credential|password|token)'
  ) then
    raise exception 'The development integration table must not store provider credentials.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_trigger
    where tgname = 'organization_members_prevent_last_owner_change'
      and not tgisinternal
  ) then
    raise exception 'Expected organization owner integrity trigger is missing.';
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.road_hazards'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.transport_incidents'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.road_hazard_events'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.transport_incident_events'::regclass and relrowsecurity
  ) then
    raise exception 'Hazard, incident, and history tables must enforce RLS.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.geofences'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.geofence_events'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.geofence_audit_events'::regclass and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.geofence_vehicle_state'::regclass and relrowsecurity
  ) then
    raise exception 'Geofences, events, audit and tracking state must enforce RLS.';
  end if;

  if has_table_privilege('authenticated', 'public.geofence_events', 'INSERT')
    or has_table_privilege('authenticated', 'public.geofence_audit_events', 'UPDATE')
    or has_table_privilege('authenticated', 'public.geofence_vehicle_state', 'SELECT') then
    raise exception 'Geofence events, audit history and tracking state must not be directly writable or exposed.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'telemetry_process_geofence_observation'
      and not tgisinternal and tgenabled <> 'D'
  ) or not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'geofences_record_audit'
      and not tgisinternal and tgenabled <> 'D'
  ) or not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'operational_alerts_record_geofence_status'
      and not tgisinternal and tgenabled <> 'D'
  ) then
    raise exception 'Geofence telemetry, audit or alert-history triggers are missing or disabled.';
  end if;

  if has_table_privilege('authenticated', 'public.road_hazard_events', 'INSERT')
    or has_table_privilege('authenticated', 'public.transport_incident_events', 'UPDATE') then
    raise exception 'Operational event history must not be directly writable.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'road_hazards_record_event' and not tgisinternal
  ) or not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'transport_incidents_record_event' and not tgisinternal
  ) then
    raise exception 'Hazard and incident changes must be recorded by database triggers.';
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.organization_invitations'::regclass
      and relrowsecurity
  ) or not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.organization_audit_events'::regclass
      and relrowsecurity
  ) then
    raise exception 'Organization invitation and audit tables must enforce RLS.';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_proc
    where proname = 'organization_permission'
  ) then
    raise exception 'The centralized organization permission matrix is missing.';
  end if;

  if not public.organization_permission('owner', 'team', 'manage')
    or not public.organization_permission('admin', 'integration', 'delete')
    or public.organization_permission('viewer', 'team', 'manage')
    or public.organization_permission('analyst', 'vehicle', 'delete')
  then
    raise exception 'The organization permission matrix is incorrect.';
  end if;
end;
$$;

create temp table roadpulse_integrity_test_ids (
  organization_a uuid not null,
  organization_b uuid not null,
  owner_a uuid not null,
  viewer_b uuid not null,
  analyst_b uuid not null,
  fleet_a uuid not null,
  fleet_b uuid not null,
  vehicle_a uuid not null,
  vehicle_b uuid not null,
  vehicle_a2 uuid not null,
  integration_a uuid not null,
  integration_b uuid not null,
  device_mapping_a uuid not null,
  geofence_a uuid not null,
  geofence_b uuid not null,
  telemetry_a bigint,
  telemetry_b bigint,
  telemetry_replay_a bigint,
  road_hazard_a uuid,
  transport_incident_a uuid
);

insert into roadpulse_integrity_test_ids
select
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  gen_random_uuid(),
  null,
  null,
  null,
  null,
  null;

create temp table roadpulse_invitation_test (
  organization_id uuid,
  invitation_id uuid,
  token text,
  email text
);
grant select, insert on pg_temp.roadpulse_invitation_test to authenticated;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at)
select owner_a, 'authenticated', 'authenticated', owner_a::text || '@roadpulse.test', '', now()
from roadpulse_integrity_test_ids
union all
select viewer_b, 'authenticated', 'authenticated', viewer_b::text || '@roadpulse.test', '', now()
from roadpulse_integrity_test_ids
union all
select analyst_b, 'authenticated', 'authenticated', analyst_b::text || '@roadpulse.test', '', now()
from roadpulse_integrity_test_ids;

insert into public.organizations (id, name, slug, created_by)
select organization_a, 'ROADPULSE integrity test A',
  'roadpulse-test-' || replace(organization_a::text, '-', ''), owner_a
from roadpulse_integrity_test_ids
union all
select organization_b, 'ROADPULSE integrity test B',
  'roadpulse-test-' || replace(organization_b::text, '-', ''), viewer_b
from roadpulse_integrity_test_ids;

insert into public.organization_members (organization_id, user_id, role)
select organization_a, owner_a, 'owner' from roadpulse_integrity_test_ids
union all
select organization_b, viewer_b, 'viewer' from roadpulse_integrity_test_ids
union all
select organization_b, analyst_b, 'analyst' from roadpulse_integrity_test_ids;

insert into public.fleets (id, organization_id, name)
select fleet_a, organization_a, 'Health test fleet A' from roadpulse_integrity_test_ids
union all
select fleet_b, organization_b, 'Health test fleet B' from roadpulse_integrity_test_ids;

insert into public.vehicles (
  id,
  organization_id,
  fleet_id,
  external_id,
  registration_number,
  operational_status
)
select vehicle_a, organization_a, fleet_a, 'health-a', 'HEALTH-A', 'active'
from roadpulse_integrity_test_ids
union all
select vehicle_b, organization_b, fleet_b, 'health-b', 'HEALTH-B', 'active'
from roadpulse_integrity_test_ids;

insert into public.vehicles (
  id, organization_id, fleet_id, external_id, registration_number, operational_status
)
select vehicle_a2, organization_a, fleet_a, 'geofence-a2', 'GEOFENCE-A2', 'active'
from roadpulse_integrity_test_ids;

insert into public.geofences (
  id, organization_id, name, category, severity, shape, radius_meters,
  is_restricted, enabled
)
select
  geofence_b,
  organization_b,
  'Organization B restricted zone',
  'restricted-area',
  'high',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326),
  500,
  true,
  true
from roadpulse_integrity_test_ids;

insert into public.telemetry_integrations (
  id, organization_id, name, adapter_key, created_by
)
select integration_a, organization_a, 'Local test adapter A', 'development-test', owner_a
from roadpulse_integrity_test_ids
union all
select integration_b, organization_b, 'Local test adapter B', 'development-test', viewer_b
from roadpulse_integrity_test_ids;

insert into public.telemetry_device_mappings (
  id, organization_id, integration_id, device_id, vehicle_id, created_by
)
select
  device_mapping_a,
  organization_a,
  integration_a,
  'test-device-a',
  vehicle_a,
  owner_a
from roadpulse_integrity_test_ids;

with inserted as (
  insert into public.telemetry_observations (
    organization_id,
    fleet_id,
    vehicle_id,
    source_id,
    provider_name,
    source_type,
    provider_event_id,
    event_at,
    location,
    speed_kph
  )
  select
    organization_a,
    fleet_a,
    vehicle_a,
    'health-test-source',
    'Local integrity fixture',
    'gps',
    'health-event-a',
    now(),
    extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
    0
  from roadpulse_integrity_test_ids
  union all
  select
    organization_b,
    fleet_b,
    vehicle_b,
    'health-test-source',
    'Local integrity fixture',
    'gps',
    'health-event-b',
    now(),
    extensions.st_setsrid(extensions.st_makepoint(11, 21), 4326)::extensions.geography,
    0
  from roadpulse_integrity_test_ids
  returning id, organization_id
)
update roadpulse_integrity_test_ids as test_ids
set telemetry_a = inserted.id
from inserted
where inserted.organization_id = test_ids.organization_a;

with inserted as (
  select id, organization_id
  from public.telemetry_observations
  where source_id = 'health-test-source'
    and provider_event_id = 'health-event-b'
)
update roadpulse_integrity_test_ids as test_ids
set telemetry_b = inserted.id
from inserted
where inserted.organization_id = test_ids.organization_b;

with inserted as (
  insert into public.telemetry_observations (
    organization_id,
    fleet_id,
    vehicle_id,
    source_id,
    provider_name,
    source_type,
    provider_event_id,
    event_at,
    location,
    speed_kph,
    simulation_scenario_id,
    simulation_seed,
    simulation_tick
  )
  select
    organization_a,
    fleet_a,
    vehicle_a,
    'roadpulse-controlled-test-replay',
    'ROADPULSE controlled test-data replay',
    'simulation',
    'integrity-test-replay-event',
    now() + interval '1 minute',
    extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
    0,
    'roadpulse-controlled-test-replay',
    1,
    1
  from roadpulse_integrity_test_ids
  returning id
)
update roadpulse_integrity_test_ids
set telemetry_replay_a = inserted.id
from inserted;

insert into public.vehicle_health_assessments (
  organization_id,
  vehicle_id,
  source_observation_id,
  observed_at,
  health_score,
  health_status,
  confidence,
  source_type,
  sensor_readings,
  measurement_summary,
  sensor_data_quality,
  created_by
)
select
  organization_a,
  vehicle_a,
  telemetry_a,
  now(),
  90,
  'excellent',
  'medium',
  'gps',
  '{"speed":{"value":0,"unit":"km/h"}}'::jsonb,
  '{"engineTemperatureC":null,"engineRpm":null,"fuelPercent":null,"speedKph":0,"ignition":null,"tyres":[],"coverageGroups":["motion"]}'::jsonb,
  '{"status":"partial","stale":false,"validMetricCount":1,"missingMetrics":[],"qualityFlags":[]}'::jsonb,
  owner_a
from roadpulse_integrity_test_ids
union all
select
  organization_b,
  vehicle_b,
  telemetry_b,
  now(),
  90,
  'excellent',
  'medium',
  'gps',
  '{"speed":{"value":0,"unit":"km/h"}}'::jsonb,
  '{"engineTemperatureC":null,"engineRpm":null,"fuelPercent":null,"speedKph":0,"ignition":null,"tyres":[],"coverageGroups":["motion"]}'::jsonb,
  '{"status":"partial","stale":false,"validMetricCount":1,"missingMetrics":[],"qualityFlags":[]}'::jsonb,
  viewer_b
from roadpulse_integrity_test_ids;

insert into public.vehicle_health_thresholds (organization_id, updated_by)
select organization_b, viewer_b from roadpulse_integrity_test_ids;

grant select, update on roadpulse_integrity_test_ids to authenticated;

select set_config(
  'request.jwt.claim.sub',
  (select owner_a::text from roadpulse_integrity_test_ids),
  true
);
set local role authenticated;

update roadpulse_integrity_test_ids as test_ids
set geofence_a = public.save_geofence(
  test_ids.organization_a,
  null,
  'Integrity restricted zone',
  'Local database test boundary',
  'restricted-area',
  'high',
  '{"type":"Point","coordinates":[10,20]}'::jsonb,
  500,
  '#E89A57',
  25,
  true,
  true,
  true,
  true,
  null,
  null,
  null,
  null,
  null,
  'UTC',
  null,
  null
);

reset role;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-outside',
  now() - interval '30 seconds',
  extensions.st_setsrid(extensions.st_makepoint(10.02, 20), 4326)::extensions.geography,
  0
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-entry',
  now() - interval '20 seconds',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
  40
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-still-inside',
  now() - interval '10 seconds',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
  40
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-exit',
  now() - interval '5 seconds',
  extensions.st_setsrid(extensions.st_makepoint(10.02, 20), 4326)::extensions.geography,
  0
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-stale',
  now() - interval '20 minutes',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
  40
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-out-of-order',
  now() - interval '15 seconds',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
  40
from roadpulse_integrity_test_ids;

insert into public.telemetry_observations (
  organization_id, fleet_id, vehicle_id, source_id, provider_name, source_type,
  provider_event_id, event_at, location, speed_kph
)
select
  organization_a, fleet_a, vehicle_a2, 'geofence-integrity-test',
  'Local database integrity fixture', 'gps', 'zone-first-inside',
  now() - interval '1 second',
  extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
  0
from roadpulse_integrity_test_ids;

set local role authenticated;

do $$
declare
  test_ids record;
  test_result jsonb;
begin
  select * into test_ids from pg_temp.roadpulse_integrity_test_ids;

  if (select count(*) from public.geofences_with_geojson) <> 1
    or not exists (
      select 1 from public.geofences_with_geojson
      where id = test_ids.geofence_a and organization_id = test_ids.organization_a
    ) then
    raise exception 'Geofence GeoJSON view exposed another organization or hid the saved zone.';
  end if;

  if (select count(*) from public.geofence_events) <> 4
    or (select count(*) from public.geofence_events
        where vehicle_id = test_ids.vehicle_a and event_type = 'unauthorized_presence') <> 1
    or (select count(*) from public.geofence_events
        where vehicle_id = test_ids.vehicle_a and event_type = 'speed_violation') <> 1
    or (select count(*) from public.geofence_events
        where vehicle_id = test_ids.vehicle_a and event_type = 'exited') <> 1
    or (select count(*) from public.geofence_events
        where vehicle_id = test_ids.vehicle_a2
          and event_type = 'presence_observed' and confidence = 'uncertain') <> 1 then
    raise exception 'Geofence detection duplicated events, accepted stale/out-of-order telemetry or fabricated a first-point entry.';
  end if;

  if (select count(*) from public.operational_alerts
      where geofence_event_id is not null) <> 4 then
    raise exception 'Geofence events did not create exactly one linked alert each.';
  end if;

  if (select count(*) from public.check_geofence_route_intersections(
      test_ids.organization_a,
      '{"type":"LineString","coordinates":[[9.99,20],[10.01,20]]}'::jsonb,
      test_ids.vehicle_a,
      now()
    )) <> 1 then
    raise exception 'A route crossing an active restricted circle did not report its intersection.';
  end if;

  begin
    perform public.check_geofence_route_intersections(
      test_ids.organization_b,
      '{"type":"LineString","coordinates":[[9.99,20],[10.01,20]]}'::jsonb,
      null,
      now()
    );
    raise exception 'Expected cross-organization route restriction access to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    perform public.save_geofence(
      test_ids.organization_a, null, 'Invalid polygon', '', 'custom', 'low',
      '{"type":"Polygon","coordinates":[[[0,0],[1,1],[1,0],[0,1],[0,0]]]}'::jsonb,
      null, '#E89A57', null, true, true, true, false,
      null, null, null, null, null, 'UTC', null, null
    );
    raise exception 'Expected an invalid self-intersecting polygon to be rejected.';
  exception
    when sqlstate '22023' then null;
  end;

  begin
    perform public.save_geofence(
      test_ids.organization_a, null, 'Cross-organization scope', '', 'custom', 'low',
      '{"type":"Point","coordinates":[10,20]}'::jsonb,
      100, '#E89A57', null, true, true, true, false,
      null, null, null, null, null, 'UTC', null, test_ids.vehicle_b
    );
    raise exception 'Expected a cross-organization vehicle scope to be rejected.';
  exception
    when foreign_key_violation then null;
  end;

  update public.operational_alerts
  set status = 'acknowledged'
  where geofence_event_id = (
    select id from public.geofence_events
    where vehicle_id = test_ids.vehicle_a and event_type = 'unauthorized_presence'
  );

  if (select count(*) from public.geofence_alert_history) <> 1
    or not exists (
      select 1 from public.geofence_alert_history
      where organization_id = test_ids.organization_a
        and current_status = 'acknowledged'
    ) then
    raise exception 'Geofence alert acknowledgement history was not recorded.';
  end if;

  begin
    insert into public.geofence_events (
      organization_id, geofence_id, vehicle_id, observation_id, event_type,
      confidence, event_at, location, speed_kph, source_type, source_id,
      provider_name, detail
    ) values (
      test_ids.organization_a, test_ids.geofence_a, test_ids.vehicle_a,
      test_ids.telemetry_a, 'entered', 'confirmed', now(),
      extensions.st_setsrid(extensions.st_makepoint(10, 20), 4326)::extensions.geography,
      0, 'gps', 'direct-write', 'Integrity test', 'Should be rejected.'
    );
    raise exception 'Expected direct geofence event writes to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  if (select count(*) from public.organizations) <> 1
    or exists (
      select 1 from public.organizations where id = test_ids.organization_b
    ) then
    raise exception 'Organization RLS exposed another organization.';
  end if;

  if (select count(*) from public.vehicle_health_assessments) <> 1
    or exists (
      select 1
      from public.vehicle_health_assessments
      where organization_id = test_ids.organization_b
    ) then
    raise exception 'Health assessment RLS exposed another organization.';
  end if;

  if (select count(*) from public.latest_vehicle_health_assessments) <> 1
    or exists (
      select 1
      from public.latest_vehicle_health_assessments
      where organization_id = test_ids.organization_b
    ) then
    raise exception 'Latest health view did not preserve organization RLS.';
  end if;

  if (select count(*) from public.latest_real_vehicle_telemetry) <> 2
    or not exists (
      select 1
      from public.latest_real_vehicle_telemetry
      where id = test_ids.telemetry_a
        and organization_id = test_ids.organization_a
    )
    or not exists (
      select 1
      from public.latest_real_vehicle_telemetry
      where vehicle_id = test_ids.vehicle_a2
        and organization_id = test_ids.organization_a
    ) then
    raise exception 'Latest real telemetry view included simulation data or violated organization RLS.';
  end if;

  if (select count(*) from public.latest_test_replay_vehicle_telemetry) <> 1
    or not exists (
      select 1
      from public.latest_test_replay_vehicle_telemetry
      where id = test_ids.telemetry_replay_a
        and source_type = 'simulation'
        and organization_id = test_ids.organization_a
    ) then
    raise exception 'Controlled replay view did not isolate the test observation to its organization.';
  end if;

  if (select count(*) from public.vehicle_health_thresholds) <> 0 then
    raise exception 'Health threshold RLS exposed another organization.';
  end if;

  if (select count(*) from public.telemetry_integrations) <> 1
    or not exists (
      select 1 from public.telemetry_integrations
      where id = test_ids.integration_a
        and organization_id = test_ids.organization_a
    ) then
    raise exception 'Integration RLS exposed another organization.';
  end if;

  if (select count(*) from public.telemetry_device_mappings) <> 1
    or not exists (
      select 1 from public.telemetry_device_mappings
      where id = test_ids.device_mapping_a
        and vehicle_id = test_ids.vehicle_a
    ) then
    raise exception 'Device mapping RLS or vehicle association is incorrect.';
  end if;

  test_result := public.test_telemetry_integration(test_ids.integration_a);
  if test_result ->> 'status' <> 'passed'
    or (test_result ->> 'mappedDeviceCount')::integer <> 1 then
    raise exception 'Development adapter setup test did not verify its registered-vehicle mapping.';
  end if;

  update public.telemetry_integrations
  set status = 'active'
  where id = test_ids.integration_a;

  perform public.record_telemetry_integration_receipt(test_ids.integration_a, 1);
  if not exists (
    select 1 from public.telemetry_integrations
    where id = test_ids.integration_a
      and status = 'active'
      and last_test_status = 'passed'
      and last_received_at is not null
      and received_observation_count = 1
  ) then
    raise exception 'Integration activation and received-observation health were not recorded.';
  end if;

  if (select count(*) from public.telemetry_integration_events
      where integration_id = test_ids.integration_a) < 4
    or exists (
      select 1 from public.telemetry_integration_events
      where integration_id = test_ids.integration_b
    ) then
    raise exception 'Integration audit events did not preserve organization isolation.';
  end if;

  begin
    update public.telemetry_integrations
    set last_test_status = 'passed'
    where id = test_ids.integration_a;
    raise exception 'Expected test status to be writable only through the setup-test function.';
  exception
    when insufficient_privilege then null;
  end;

  delete from public.telemetry_device_mappings
  where id = test_ids.device_mapping_a;
  if exists (
    select 1 from public.telemetry_integrations
    where id = test_ids.integration_a
      and (status = 'active' or last_test_status <> 'not_tested')
  ) then
    raise exception 'Changing device mappings must deactivate and invalidate setup status.';
  end if;

  insert into public.fleets (organization_id, name)
  values (test_ids.organization_a, 'Owner write test');

  begin
    insert into public.fleets (organization_id, name)
    values (test_ids.organization_b, 'Cross-organization write test');
    raise exception 'Expected cross-organization fleet insert to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    insert into public.vehicle_health_assessments (
      organization_id,
      vehicle_id,
      source_observation_id,
      observed_at,
      health_score,
      health_status,
      confidence,
      source_type,
      sensor_readings,
      measurement_summary,
      sensor_data_quality,
      created_by
    )
    values (
      test_ids.organization_a,
      test_ids.vehicle_a,
      test_ids.telemetry_a,
      now(),
      80,
      'good',
      'medium',
      'gps',
      '{"speed":{"value":0,"unit":"km/h"}}'::jsonb,
      '{"engineTemperatureC":null,"engineRpm":null,"fuelPercent":null,"speedKph":0,"ignition":null,"tyres":[],"coverageGroups":["motion"]}'::jsonb,
      '{"status":"partial","stale":false,"validMetricCount":1,"missingMetrics":[],"qualityFlags":[]}'::jsonb,
      test_ids.owner_a
    );
    raise exception 'Expected duplicate source assessment to be rejected.';
  exception
    when unique_violation then null;
  end;

  begin
    insert into public.vehicle_health_assessments (
      organization_id,
      vehicle_id,
      source_observation_id,
      observed_at,
      health_status,
      confidence,
      source_type,
      sensor_readings,
      measurement_summary,
      sensor_data_quality,
      created_by
    )
    values (
      test_ids.organization_a,
      test_ids.vehicle_a,
      test_ids.telemetry_b,
      now(),
      'unknown',
      'unknown',
      'gps',
      '{"speed":{"value":0,"unit":"km/h"}}'::jsonb,
      '{"engineTemperatureC":null,"engineRpm":null,"fuelPercent":null,"speedKph":0,"ignition":null,"tyres":[],"coverageGroups":[]}'::jsonb,
      '{"status":"partial","stale":false,"validMetricCount":0,"missingMetrics":[],"qualityFlags":[]}'::jsonb,
      test_ids.owner_a
    );
    raise exception 'Expected a cross-organization telemetry reference to be rejected.';
  exception
    when check_violation then null;
  end;

  insert into public.vehicle_health_thresholds (organization_id, updated_by)
  values (test_ids.organization_a, test_ids.owner_a);

  begin
    update public.organization_members
    set role = 'viewer'
    where organization_id = test_ids.organization_a
      and user_id = test_ids.owner_a;
    raise exception 'Expected last-owner demotion to be denied.';
  exception
    when check_violation then null;
  end;

  begin
    with created as (
      select public.create_organization_invitation(
        test_ids.organization_a,
        ti.viewer_b::text || '@roadpulse.test',
        'analyst'
      ) as result
      from roadpulse_integrity_test_ids ti
    )
    insert into pg_temp.roadpulse_invitation_test (
      organization_id, invitation_id, token, email
    )
    select
      ti.organization_a,
      (created.result ->> 'invitationId')::uuid,
      created.result ->> 'token',
      created.result ->> 'email'
    from created cross join roadpulse_integrity_test_ids ti;
  end;

  begin
    perform public.create_organization_invitation(
      ti.organization_a,
      ti.viewer_b::text || '@roadpulse.test',
      'analyst'
    )
    from roadpulse_integrity_test_ids ti;
    raise exception 'Expected duplicate active invitation to be denied.';
  exception
    when unique_violation then null;
  end;

  begin
    perform public.accept_organization_invitation(
      (select token from pg_temp.roadpulse_invitation_test)
    );
    raise exception 'Expected wrong-email invitation acceptance to be denied.';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;

do $$
declare
  test_ids record;
  route_id_value uuid;
  driver_id uuid;
  dispatch_id_value uuid;
begin
  select * into test_ids from pg_temp.roadpulse_integrity_test_ids;

  insert into public.drivers (
    organization_id, external_id, name, license_status, availability
  ) values (
    test_ids.organization_a, 'driver-a', 'Route Test Driver',
    'valid', 'available'
  )
  returning id into driver_id;

  insert into public.transport_routes (
    organization_id, name, origin_name, origin_latitude, origin_longitude,
    destination_name, destination_latitude, destination_longitude,
    geometry, distance_meters, duration_seconds, routing_provider, created_by
  ) values (
    test_ids.organization_a, 'Integrity route', 'Origin',
    37.77, -122.42, 'Destination', 37.78, -122.41,
    '{"type":"LineString","coordinates":[[-122.42,37.77],[-122.41,37.78]]}'::jsonb,
    1500, 300, 'OSRM public routing API', test_ids.owner_a
  )
  returning id into route_id_value;

  insert into public.dispatch_jobs (
    organization_id, route_id, vehicle_id, driver_id, title,
    status, created_by
  ) values (
    test_ids.organization_a, route_id_value, test_ids.vehicle_a, driver_id,
    'Integrity dispatch', 'scheduled', test_ids.owner_a
  ) returning id into dispatch_id_value;

  insert into public.road_hazards (
    organization_id, title, category, severity, status, latitude, longitude,
    source_type, details, observed_at, route_id, dispatch_job_id, created_by
  ) values (
    test_ids.organization_a, 'Persisted test hazard', 'obstruction', 'medium',
    'active', 37.77, -122.42, 'manual', 'Database integrity fixture', now(),
    route_id_value, dispatch_id_value, test_ids.owner_a
  ) returning id into test_ids.road_hazard_a;
  update roadpulse_integrity_test_ids
  set road_hazard_a = test_ids.road_hazard_a
  where organization_a = test_ids.organization_a;

  update public.road_hazards
  set severity = 'high', status = 'resolved', resolved_at = now()
  where id = test_ids.road_hazard_a;

  if (select count(*) from public.road_hazard_events
      where hazard_id = test_ids.road_hazard_a) <> 2
    or not exists (
      select 1 from public.road_hazard_events
      where hazard_id = test_ids.road_hazard_a
        and event_type = 'resolved'
        and previous_severity = 'medium'
        and current_severity = 'high'
    ) then
    raise exception 'Hazard creation, severity update, or resolution history was not recorded.';
  end if;

  insert into public.transport_incidents (
    organization_id, title, category, severity, status, latitude, longitude,
    source_type, details, occurred_at, vehicle_id, route_id, dispatch_job_id, created_by
  ) values (
    test_ids.organization_a, 'Persisted test incident', 'breakdown', 'medium',
    'open', 37.775, -122.415, 'manual', 'Linked incident fixture', now(),
    test_ids.vehicle_a, route_id_value, dispatch_id_value, test_ids.owner_a
  ) returning id into test_ids.transport_incident_a;
  update roadpulse_integrity_test_ids
  set transport_incident_a = test_ids.transport_incident_a
  where organization_a = test_ids.organization_a;

  update public.transport_incidents
  set status = 'acknowledged'
  where id = test_ids.transport_incident_a;
  update public.transport_incidents
  set status = 'resolved', resolved_at = now()
  where id = test_ids.transport_incident_a;

  if (select count(*) from public.transport_incident_events
      where incident_id = test_ids.transport_incident_a) <> 3
    or not exists (
      select 1 from public.transport_incidents
      where id = test_ids.transport_incident_a
        and vehicle_id = test_ids.vehicle_a
        and route_id = route_id_value
        and dispatch_job_id = dispatch_id_value
    ) then
    raise exception 'Incident lifecycle history or organization-owned associations were not persisted.';
  end if;

  begin
    insert into public.road_hazards (
      organization_id, title, category, severity, latitude, longitude,
      source_type, observed_at, created_by
    ) values (
      test_ids.organization_a, 'Invalid coordinate fixture', 'other', 'low',
      91, -122.42, 'manual', now(), test_ids.owner_a
    );
    raise exception 'Expected latitude outside the valid range to be rejected.';
  exception
    when check_violation then null;
  end;

  begin
    insert into public.transport_incidents (
      organization_id, title, category, severity, latitude, longitude,
      source_type, occurred_at, vehicle_id, created_by
    ) values (
      test_ids.organization_a, 'Cross-organization association fixture', 'other', 'low',
      37.77, -122.42, 'manual', now(), test_ids.vehicle_b, test_ids.owner_a
    );
    raise exception 'Expected a cross-organization incident vehicle association to be rejected.';
  exception
    when foreign_key_violation then null;
  end;

  if not exists (
    select 1
    from public.dispatch_jobs as dispatch
    where dispatch.organization_id = test_ids.organization_a
      and dispatch.route_id = route_id_value
      and dispatch.status = 'scheduled'
  ) then
    raise exception 'Dispatch job was not persisted in the organization.';
  end if;

  update public.dispatch_jobs
  set status = 'active', started_at = now()
  where organization_id = test_ids.organization_a
    and route_id = route_id_value;

  update public.vehicles
  set operational_status = 'inactive'
  where id = test_ids.vehicle_a;

  begin
    insert into public.dispatch_jobs (
      organization_id, route_id, vehicle_id, driver_id, title,
      status, created_by
    )
    select
      test_ids.organization_a, route_id_value, test_ids.vehicle_a, driver_id,
      'Unavailable vehicle dispatch', 'scheduled', test_ids.owner_a;
    raise exception 'Expected an unavailable vehicle assignment to be denied.';
  exception
    when sqlstate '22023' then null;
  end;
end;
$$;

select set_config(
  'request.jwt.claim.sub',
  (select viewer_b::text from roadpulse_integrity_test_ids),
  true
);

do $$
declare
  test_ids record;
begin
  select * into test_ids from pg_temp.roadpulse_integrity_test_ids;

  perform public.accept_organization_invitation(
    (select token from pg_temp.roadpulse_invitation_test)
  );

  if not exists (
    select 1
    from public.organization_members
    where organization_id = test_ids.organization_a
      and user_id = test_ids.viewer_b
      and role = 'analyst'
  ) then
    raise exception 'The invited user did not join the correct organization with the assigned role.';
  end if;

  perform set_config(
    'request.jwt.claim.sub',
    test_ids.owner_a::text,
    true
  );

  if not exists (
    select 1
    from public.organization_audit_events
    where organization_id = test_ids.organization_a
      and action = 'invitation_accepted'
  ) then
    raise exception 'Invitation acceptance was not audited.';
  end if;

  update public.organization_members
  set role = 'dispatcher'
  where organization_id = test_ids.organization_a
    and user_id = test_ids.viewer_b;

  if not exists (
    select 1
    from public.organization_audit_events
    where organization_id = test_ids.organization_a
      and action = 'member_role_changed'
      and target_user_id = test_ids.viewer_b
  ) then
    raise exception 'Member role changes were not audited.';
  end if;

  delete from public.organization_members
  where organization_id = test_ids.organization_a
    and user_id = test_ids.viewer_b;

  if exists (
    select 1
    from public.organization_members
    where organization_id = test_ids.organization_a
      and user_id = test_ids.viewer_b
  ) then
    raise exception 'Member removal did not revoke organization membership.';
  end if;

  if not exists (
    select 1
    from public.organization_audit_events
    where organization_id = test_ids.organization_a
      and action = 'member_removed'
      and target_user_id = test_ids.viewer_b
  ) then
    raise exception 'Member removal was not audited.';
  end if;

  perform set_config(
    'request.jwt.claim.sub',
    test_ids.viewer_b::text,
    true
  );

  if (select count(*) from public.organizations) <> 1
    or not exists (
      select 1 from public.organizations where id = test_ids.organization_b
    ) then
    raise exception 'Viewer organization scope is incorrect.';
  end if;

  if (select count(*) from public.geofences_with_geojson) <> 1
    or not exists (
      select 1 from public.geofences_with_geojson
      where id = test_ids.geofence_b and organization_id = test_ids.organization_b
    )
    or (select count(*) from public.geofence_events) <> 0
    or (select count(*) from public.geofence_audit_events) <> 0 then
    raise exception 'Viewer geofence, event or admin-audit access crossed organization or role boundaries.';
  end if;

  if (select count(*) from public.check_geofence_route_intersections(
      test_ids.organization_b,
      '{"type":"LineString","coordinates":[[9.99,20],[10.01,20]]}'::jsonb,
      test_ids.vehicle_b,
      now()
    )) <> 1 then
    raise exception 'An organization member could not inspect their own route restriction.';
  end if;

  begin
    perform public.check_geofence_route_intersections(
      test_ids.organization_a,
      '{"type":"LineString","coordinates":[[9.99,20],[10.01,20]]}'::jsonb,
      test_ids.vehicle_a,
      now()
    );
    raise exception 'Expected cross-organization route restriction access to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    perform public.save_geofence(
      test_ids.organization_b, null, 'Viewer write attempt', '', 'custom', 'low',
      '{"type":"Point","coordinates":[10,20]}'::jsonb,
      100, '#E89A57', null, true, true, true, false,
      null, null, null, null, null, 'UTC', null, null
    );
    raise exception 'Expected a viewer geofence write to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  if (select count(*) from public.vehicle_health_assessments) <> 1
    or exists (
      select 1
      from public.vehicle_health_assessments
      where organization_id = test_ids.organization_a
    ) then
    raise exception 'Viewer health assessment scope is incorrect.';
  end if;

  if (select count(*) from public.latest_vehicle_health_assessments) <> 1
    or exists (
      select 1
      from public.latest_vehicle_health_assessments
      where organization_id = test_ids.organization_a
    ) then
    raise exception 'Viewer latest health view scope is incorrect.';
  end if;

  if (select count(*) from public.latest_real_vehicle_telemetry) <> 1
    or not exists (
      select 1
      from public.latest_real_vehicle_telemetry
      where id = test_ids.telemetry_b
        and organization_id = test_ids.organization_b
    ) then
    raise exception 'Viewer latest real telemetry view scope is incorrect.';
  end if;

  if (select count(*) from public.latest_test_replay_vehicle_telemetry) <> 0 then
    raise exception 'Viewer could read another organization’s controlled replay data.';
  end if;

  if (select count(*) from public.vehicle_health_thresholds) <> 1
    or exists (
      select 1
      from public.vehicle_health_thresholds
      where organization_id = test_ids.organization_a
    ) then
    raise exception 'Viewer health threshold scope is incorrect.';
  end if;

  if (select count(*) from public.telemetry_integrations) <> 1
    or not exists (
      select 1 from public.telemetry_integrations
      where id = test_ids.integration_b
        and organization_id = test_ids.organization_b
    ) then
    raise exception 'Viewer integration organization scope is incorrect.';
  end if;

  if (select count(*) from public.telemetry_device_mappings) <> 0
    or (select count(*) from public.telemetry_integration_events
        where organization_id = test_ids.organization_a) <> 0 then
    raise exception 'Viewer could read another organization’s mappings or integration events.';
  end if;

  if (select count(*) from public.road_hazards) <> 0
    or (select count(*) from public.transport_incidents) <> 0
    or (select count(*) from public.road_hazard_events) <> 0
    or (select count(*) from public.transport_incident_events) <> 0 then
    raise exception 'Viewer could read another organization’s hazards, incidents, or audit history.';
  end if;

  begin
    perform public.test_telemetry_integration(test_ids.integration_a);
    raise exception 'Expected cross-organization integration access to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    insert into public.fleets (organization_id, name)
    values (test_ids.organization_b, 'Viewer write test');
    raise exception 'Expected viewer fleet insert to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    insert into public.vehicle_health_assessments (
      organization_id,
      vehicle_id,
      observed_at,
      health_status,
      confidence,
      source_type,
      sensor_readings,
      measurement_summary,
      sensor_data_quality,
      created_by
    )
    values (
      test_ids.organization_b,
      test_ids.vehicle_b,
      now(),
      'unknown',
      'unknown',
      'manual',
      '{"fuelLevel":{"value":50,"unit":"%"}}'::jsonb,
      '{"engineTemperatureC":null,"engineRpm":null,"fuelPercent":50,"speedKph":null,"ignition":null,"tyres":[],"coverageGroups":[]}'::jsonb,
      '{"status":"partial","stale":false,"validMetricCount":0,"missingMetrics":[],"qualityFlags":[]}'::jsonb,
      test_ids.viewer_b
    );
    raise exception 'Expected viewer health assessment insert to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    insert into public.vehicle_health_thresholds (organization_id, updated_by)
    values (test_ids.organization_b, test_ids.viewer_b);
    raise exception 'Expected viewer health threshold insert to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  begin
    insert into public.road_hazards (
      organization_id, title, category, severity, latitude, longitude,
      source_type, observed_at, created_by
    ) values (
      test_ids.organization_b, 'Viewer write test', 'other', 'low',
      37.77, -122.42, 'manual', now(), test_ids.viewer_b
    );
    raise exception 'Expected viewer hazard write to be denied.';
  exception
    when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', test_ids.analyst_b::text, true);

  if (select count(*) from public.road_hazards) <> 0
    or (select count(*) from public.transport_incidents) <> 0 then
    raise exception 'Analyst could read another organization’s hazard or incident records.';
  end if;

  begin
    insert into public.transport_incidents (
      organization_id, title, category, severity, latitude, longitude,
      source_type, occurred_at, created_by
    ) values (
      test_ids.organization_b, 'Analyst write test', 'other', 'low',
      37.77, -122.42, 'manual', now(), test_ids.analyst_b
    );
    raise exception 'Expected analyst incident write to be denied.';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;

reset role;

do $$
declare
  test_ids record;
  cascade_organization_id uuid;
begin
  select * into test_ids from pg_temp.roadpulse_integrity_test_ids;

  begin
    delete from public.organization_members
    where organization_id = test_ids.organization_a
      and user_id = test_ids.owner_a;
    raise exception 'Expected last-owner deletion to be denied.';
  exception
    when check_violation then null;
  end;

  cascade_organization_id := gen_random_uuid();
  insert into public.organizations (id, name, slug, created_by)
  values (
    cascade_organization_id,
    'Membership cascade audit test',
    'membership-cascade-' || replace(cascade_organization_id::text, '-', ''),
    test_ids.owner_a
  );
  insert into public.organization_members (organization_id, user_id, role)
  values (cascade_organization_id, test_ids.owner_a, 'owner');

  delete from public.organizations
  where id = cascade_organization_id;

  if exists (
    select 1 from public.organizations
    where id = cascade_organization_id
  ) then
    raise exception 'Organization deletion must cascade through its membership.';
  end if;
end;
$$;

rollback;
