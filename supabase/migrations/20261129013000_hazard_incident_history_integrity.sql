alter table public.road_hazards
  add constraint road_hazards_coordinate_pair_check
  check ((latitude is null) = (longitude is null));

alter table public.transport_incidents
  add constraint transport_incidents_coordinate_pair_check
  check ((latitude is null) = (longitude is null));

create table public.road_hazard_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  hazard_id uuid not null references public.road_hazards (id) on delete cascade,
  event_type text not null check (event_type in ('created','updated','resolved')),
  previous_status text,
  current_status text not null,
  previous_severity text,
  current_severity text not null,
  performed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.transport_incident_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  incident_id uuid not null references public.transport_incidents (id) on delete cascade,
  event_type text not null check (event_type in ('created','updated','resolved')),
  previous_status text,
  current_status text not null,
  previous_severity text,
  current_severity text not null,
  performed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index road_hazard_events_record_idx
  on public.road_hazard_events (organization_id, hazard_id, created_at, id);
create index transport_incident_events_record_idx
  on public.transport_incident_events (organization_id, incident_id, created_at, id);

alter table public.road_hazard_events enable row level security;
alter table public.transport_incident_events enable row level security;

revoke all on public.road_hazard_events, public.transport_incident_events from anon, authenticated;
grant select on public.road_hazard_events, public.transport_incident_events to authenticated;

create policy road_hazard_events_select_member
  on public.road_hazard_events for select to authenticated
  using (public.is_organization_member(organization_id));

create policy transport_incident_events_select_member
  on public.transport_incident_events for select to authenticated
  using (public.is_organization_member(organization_id));

create function public.record_road_hazard_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  change_type text;
begin
  if tg_op = 'UPDATE' and
    (old.status, old.severity, old.title, old.category, old.latitude, old.longitude,
     old.details, old.source_type, old.provider_name, old.route_id, old.dispatch_job_id,
     old.observed_at, old.resolved_at)
    is not distinct from
    (new.status, new.severity, new.title, new.category, new.latitude, new.longitude,
     new.details, new.source_type, new.provider_name, new.route_id, new.dispatch_job_id,
     new.observed_at, new.resolved_at) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    change_type := 'created';
    insert into public.road_hazard_events (
      organization_id, hazard_id, event_type, current_status, current_severity, performed_by
    ) values (
      new.organization_id, new.id, change_type, new.status, new.severity, (select auth.uid())
    );
    return new;
  end if;

  if new.organization_id <> old.organization_id or new.created_by <> old.created_by then
    raise exception 'Hazard organization and creator are immutable.'
      using errcode = '23514';
  end if;
  change_type := case when new.status = 'resolved' and old.status <> 'resolved'
    then 'resolved' else 'updated' end;
  insert into public.road_hazard_events (
    organization_id, hazard_id, event_type, previous_status, current_status,
    previous_severity, current_severity, performed_by
  ) values (
    new.organization_id, new.id, change_type, old.status, new.status,
    old.severity, new.severity, (select auth.uid())
  );
  return new;
end;
$$;

create function public.record_transport_incident_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  change_type text;
begin
  if tg_op = 'UPDATE' and
    (old.status, old.severity, old.title, old.category, old.latitude, old.longitude,
     old.details, old.source_type, old.provider_name, old.vehicle_id, old.route_id,
     old.dispatch_job_id, old.occurred_at, old.resolved_at)
    is not distinct from
    (new.status, new.severity, new.title, new.category, new.latitude, new.longitude,
     new.details, new.source_type, new.provider_name, new.vehicle_id, new.route_id,
     new.dispatch_job_id, new.occurred_at, new.resolved_at) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    change_type := 'created';
    insert into public.transport_incident_events (
      organization_id, incident_id, event_type, current_status, current_severity, performed_by
    ) values (
      new.organization_id, new.id, change_type, new.status, new.severity, (select auth.uid())
    );
    return new;
  end if;

  if new.organization_id <> old.organization_id or new.created_by <> old.created_by then
    raise exception 'Incident organization and creator are immutable.'
      using errcode = '23514';
  end if;
  change_type := case when new.status = 'resolved' and old.status <> 'resolved'
    then 'resolved' else 'updated' end;
  insert into public.transport_incident_events (
    organization_id, incident_id, event_type, previous_status, current_status,
    previous_severity, current_severity, performed_by
  ) values (
    new.organization_id, new.id, change_type, old.status, new.status,
    old.severity, new.severity, (select auth.uid())
  );
  return new;
end;
$$;

revoke all on function public.record_road_hazard_event() from public, anon, authenticated;
revoke all on function public.record_transport_incident_event() from public, anon, authenticated;

create trigger road_hazards_record_event
  after insert or update on public.road_hazards
  for each row execute function public.record_road_hazard_event();

create trigger transport_incidents_record_event
  after insert or update on public.transport_incidents
  for each row execute function public.record_transport_incident_event();
