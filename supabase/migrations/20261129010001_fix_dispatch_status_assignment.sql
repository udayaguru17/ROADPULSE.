create or replace function public.validate_dispatch_assignment()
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

  if tg_op = 'UPDATE'
    and old.vehicle_id = new.vehicle_id
    and old.driver_id = new.driver_id
  then
    return new;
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
