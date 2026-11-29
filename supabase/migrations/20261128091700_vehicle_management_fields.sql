alter table public.vehicles
  add column registration_number text,
  add column make text,
  add column model text,
  add column operational_status text not null default 'active';

update public.vehicles
set registration_number = external_id
where registration_number is null;

alter table public.vehicles
  alter column registration_number set not null,
  add constraint vehicles_registration_number_nonempty_check
    check (length(btrim(registration_number)) > 0),
  add constraint vehicles_operational_status_check
    check (operational_status in ('active', 'maintenance', 'inactive')),
  add constraint vehicles_organization_registration_number_key
    unique (organization_id, registration_number);
