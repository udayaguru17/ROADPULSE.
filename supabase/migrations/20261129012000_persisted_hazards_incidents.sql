create table public.road_hazards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 160),
  category text not null check (category in ('roadwork','obstruction','closure','weather','collision','other')),
  severity text not null check (severity in ('low','medium','high','critical')),
  status text not null default 'active' check (status in ('active','resolved','expired')),
  latitude double precision check (latitude is null or latitude between -90 and 90),
  longitude double precision check (longitude is null or longitude between -180 and 180),
  source_type text not null check (source_type in ('manual','provider','simulation')),
  provider_name text,
  route_id uuid,
  dispatch_job_id uuid,
  details text not null default '',
  observed_at timestamptz not null,
  resolved_at timestamptz,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (route_id, organization_id)
    references public.transport_routes (id, organization_id) on delete set null,
  foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete set null
);

create table public.transport_incidents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 160),
  category text not null check (category in ('collision','breakdown','road_closure','weather','security','other')),
  severity text not null check (severity in ('low','medium','high','critical')),
  status text not null default 'open' check (status in ('open','acknowledged','resolved','cancelled')),
  latitude double precision check (latitude is null or latitude between -90 and 90),
  longitude double precision check (longitude is null or longitude between -180 and 180),
  source_type text not null check (source_type in ('manual','provider','simulation')),
  provider_name text,
  vehicle_id uuid,
  route_id uuid,
  dispatch_job_id uuid,
  details text not null default '',
  occurred_at timestamptz not null,
  resolved_at timestamptz,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (vehicle_id, organization_id)
    references public.vehicles (id, organization_id) on delete set null,
  foreign key (route_id, organization_id)
    references public.transport_routes (id, organization_id) on delete set null,
  foreign key (dispatch_job_id, organization_id)
    references public.dispatch_jobs (id, organization_id) on delete set null
);

create index road_hazards_org_status_idx
  on public.road_hazards (organization_id, status, observed_at desc);
create index transport_incidents_org_status_idx
  on public.transport_incidents (organization_id, status, occurred_at desc);

alter table public.road_hazards enable row level security;
alter table public.transport_incidents enable row level security;

grant select, insert, update on public.road_hazards to authenticated;
grant select, insert, update on public.transport_incidents to authenticated;

create policy road_hazards_select_member
  on public.road_hazards for select to authenticated
  using (public.is_organization_member(organization_id));
create policy road_hazards_manage_operator
  on public.road_hazards for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner','admin','dispatcher'])
  );
create policy road_hazards_update_operator
  on public.road_hazards for update to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));

create policy transport_incidents_select_member
  on public.transport_incidents for select to authenticated
  using (public.is_organization_member(organization_id));
create policy transport_incidents_manage_operator
  on public.transport_incidents for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and public.has_organization_role(organization_id, array['owner','admin','dispatcher'])
  );
create policy transport_incidents_update_operator
  on public.transport_incidents for update to authenticated
  using (public.has_organization_role(organization_id, array['owner','admin','dispatcher']))
  with check (public.has_organization_role(organization_id, array['owner','admin','dispatcher']));
