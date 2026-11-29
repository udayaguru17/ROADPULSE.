create or replace function public.record_geofence_audit()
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
