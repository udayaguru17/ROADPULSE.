create index telemetry_observations_latest_real_vehicle_idx
  on public.telemetry_observations (organization_id, vehicle_id, event_at desc, id desc)
  where source_type in ('gps', 'telematics');

create view public.latest_real_vehicle_telemetry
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
  quality_flags
from public.telemetry_observations
where source_type in ('gps', 'telematics')
order by organization_id, vehicle_id, event_at desc, id desc;

grant select on public.latest_real_vehicle_telemetry to authenticated;
