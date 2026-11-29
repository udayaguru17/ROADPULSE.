create index telemetry_observations_latest_test_replay_idx
  on public.telemetry_observations (organization_id, vehicle_id, event_at desc, id desc)
  where source_type = 'simulation'
    and source_id = 'roadpulse-controlled-test-replay'
    and simulation_scenario_id = 'roadpulse-controlled-test-replay';

create view public.latest_test_replay_vehicle_telemetry
with (security_invoker = true)
as
select distinct on (organization_id, vehicle_id)
  id,
  organization_id,
  fleet_id,
  vehicle_id,
  source_id,
  provider_name,
  source_type,
  provider_event_id,
  event_at,
  ingested_at,
  location,
  speed_kph,
  heading_degrees,
  gps_accuracy_meters,
  quality_flags,
  simulation_scenario_id,
  simulation_seed,
  simulation_tick
from public.telemetry_observations
where source_type = 'simulation'
  and source_id = 'roadpulse-controlled-test-replay'
  and simulation_scenario_id = 'roadpulse-controlled-test-replay'
order by organization_id, vehicle_id, event_at desc, id desc;

grant select on public.latest_test_replay_vehicle_telemetry to authenticated;
