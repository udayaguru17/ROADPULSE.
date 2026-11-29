alter table public.geofence_events
  drop constraint geofence_events_geofence_id_organization_id_fkey,
  drop constraint geofence_events_vehicle_id_organization_id_fkey,
  drop constraint geofence_events_fleet_id_organization_id_fkey,
  drop constraint geofence_events_dispatch_job_id_organization_id_fkey,
  drop constraint geofence_events_driver_id_organization_id_fkey,
  drop constraint geofence_events_observation_id_organization_id_vehicle_id_fkey,
  add constraint geofence_events_geofence_id_organization_id_fkey
    foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id) on delete no action,
  add constraint geofence_events_vehicle_id_organization_id_fkey
    foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete no action,
  add constraint geofence_events_fleet_id_organization_id_fkey
    foreign key (fleet_id, organization_id)
    references public.fleets (id, organization_id) on delete no action,
  add constraint geofence_events_dispatch_job_id_organization_id_fkey
    foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete no action,
  add constraint geofence_events_driver_id_organization_id_fkey
    foreign key (driver_id, organization_id)
    references public.drivers (id, organization_id) on delete no action,
  add constraint geofence_events_observation_id_organization_id_vehicle_id_fkey
    foreign key (observation_id, organization_id, vehicle_id)
    references public.telemetry_observations (id, organization_id, vehicle_id) on delete no action;

alter table public.geofence_audit_events
  drop constraint geofence_audit_events_geofence_id_organization_id_fkey,
  add constraint geofence_audit_events_geofence_id_organization_id_fkey
    foreign key (geofence_id, organization_id)
    references public.geofences (id, organization_id) on delete no action;
