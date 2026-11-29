# ROADPULSE Product Audit and Roadmap

Audit date: 2026-11-29

## Executive status

ROADPULSE has a working React/Supabase foundation, organization-scoped fleet and vehicle records, telemetry ingestion and replay, route/dispatch operations, persisted hazard, incident, and geofencing workflows, an existing MapLibre/OpenStreetMap map, vehicle health, historical analytics, and several working intelligence engines. The highest current gaps are verified external data providers and remaining demo-only intelligence modules.

No real GPS device or commercial telematics provider is connected. Demo and replay behavior must remain visibly separated from real provider telemetry.

## Feature matrix

| Feature | Current implementation | Navigation | Backend/database | Security | Testing | Status |
|---|---|---|---|---|---|---|
| Authentication | Supabase sign-in/sign-up and session loading | Login/onboarding | Supabase Auth | Organization membership required | Unit/config and database RLS tests | COMPLETE AND VERIFIED |
| Organization creation | Create organization and owner membership | Onboarding | `organizations`, `organization_members` | RLS and last-owner trigger | Organization tests and DB integrity | COMPLETE AND VERIFIED |
| Organization switching | Multiple memberships can be selected and the choice persists across reloads | Sidebar workspace switcher | Existing membership and organization tables | RLS membership scope | Browser switched between two isolated organizations; hazards/incidents did not leak | COMPLETE AND BROWSER-VERIFIED |
| Team and role management | Settings profile, member list, role change, removal | Settings | Existing membership RLS | Owner/admin controls | Browser and DB verification | COMPLETE AND VERIFIED |
| Member invitations | Secure invitation foundation, acceptance, resend, cancellation, audit and wrong-email rejection | Settings / onboarding | Local additive invitation tables and RPCs | Owner/admin creation; email-match acceptance | DB and browser verification | IMPLEMENTED BUT EMAIL DELIVERY UNCONFIGURED |
| Fleets | Add/edit/delete with reassignment protection | Vehicles | `fleets` RLS | Owner/admin/dispatcher writes | Fleet unit and DB tests | IMPLEMENTED; browser journey partially verified |
| Vehicles | Register/edit/delete with fleet, registration and model fields | Vehicles | `vehicles` RLS | Operator/admin write policies | Fleet unit and DB tests | IMPLEMENTED; browser journey partially verified |
| Drivers | Organization-scoped driver registration and availability status | Operations → Routes & dispatch | `drivers` RLS | Operator writes/member reads | DB and browser journey verified in Phase 4.3 | COMPLETE FOR LOCAL DISPATCH WORKFLOW |
| Trips | Dispatch job status and append-only job event history | Operations → Routes & dispatch | `dispatch_jobs`, `dispatch_job_events` | Dispatcher/operator writes | DB and browser lifecycle verified in Phase 4.3 | COMPLETE FOR LOCAL DISPATCH WORKFLOW |
| Routes | OSRM route calculation, saved geometries, alternatives and multiple stops | Operations → Routes & dispatch / Live Map | `transport_routes`, `route_stops` | Organization RLS and provider provenance | OSRM and browser journey verified in Phase 4.3 | COMPLETE; PUBLIC ROUTER AVAILABILITY DEPENDENT |
| Dispatch/deliveries | Transportation jobs with vehicle/driver assignment and status transitions | Operations → Routes & dispatch | `dispatch_jobs` triggers/RLS | Operator writes; vehicle/driver validation | DB/browser journey verified in Phase 4.3 | COMPLETE FOR LOCAL DISPATCH WORKFLOW |
| Universal JSON/CSV ingestion | CSV/JSON parsing and authenticated Edge Function | Integrations / Live Map | `telemetry_observations` | JWT, role, integration and organization checks | Unit, DB and browser Phase 4.1.3 checks | COMPLETE AND VERIFIED for test adapter |
| Development Test Adapter | Setup, mapping, activation, replay and audit | Settings → Integrations | Integration/mapping tables and Edge Function | RLS and organization-scoped mappings | Unit, DB and browser checks | COMPLETE AND VERIFIED for controlled test data |
| Real provider adapters | Provider-neutral interface exists; no commercial adapter | Integrations catalog only | Adapter model and ingestion service | Secret storage/webhooks not implemented | Unit tests only | BLOCKED BY EXTERNAL DEPENDENCY |
| Live Map persisted feed | Latest real telemetry feed and 30-second polling | Live Map | Latest real telemetry view | Organization RLS | Latest telemetry/polling tests | IMPLEMENTED BUT NOT FULLY VERIFIED |
| Live Map test replay | Separate replay feed and source labels | Live Map | Latest test replay view | Organization RLS | EWKB and browser checks | COMPLETE AND VERIFIED for test replay |
| Demo simulation | Deterministic map vehicles and event generation | Overview / Live Map | No persisted production telemetry by default | Clearly labelled simulated | Engine and pipeline tests | COMPLETE AND VERIFIED as simulation |
| Vehicle health | Recorded manual/observation assessments and thresholds | Vehicles → Vehicle health | Health tables/views and RLS | Operator writes/member reads | Engine/service/DB tests | IMPLEMENTED; browser journey partially verified |
| Historical analytics | Organization-scoped telemetry history, reports and pagination | Reports | Supabase historical retrieval | Organization and vehicle filters | Analytics unit/DB tests | IMPLEMENTED; browser journey partially verified |
| Geofencing and restrictions | Persistent polygon/circle boundaries, audited lifecycle, persisted telemetry events/alerts, route intersections | Live Map → Geofences / Dispatch | `geofences`, `geofence_events`, `geofence_vehicle_state`, audit/history tables and route-intersection RPC | Organization RLS; write RPC permission checks; append-only event/audit history | Browser lifecycle and telemetry-to-alert/dispatch journey; DB integrity/RLS; mobile/desktop layout checks | COMPLETE FOR LOCAL WORKFLOW; Live Map tile/shape rendering only partially visually verified |
| Traffic intelligence | Demo analysis and historical/forecast engines | Reports | Historical telemetry, engine calculations | Organization scope on persisted reads | Unit tests | PARTIALLY IMPLEMENTED |
| Hazard intelligence | Separate demo detections and persisted, editable operational records; active records on Live Map and linked route/dispatch context | Alerts / Live Map / Dispatch | `road_hazards`, lifecycle history, organization-scoped associations | Operator writes/member reads; RLS and trigger history | Browser lifecycle, map, isolation and DB integrity verified in Phase 4.4 | COMPLETE FOR MANUAL LOCAL RECORDS; VERIFIED PROVIDER FEED PENDING |
| Incidents | Persisted incident lifecycle, details/history, and optional vehicle, route and dispatch associations | Alerts | `transport_incidents`, lifecycle history | Operator writes/member reads; RLS and trigger history | Browser lifecycle, association, isolation and DB integrity verified in Phase 4.4 | COMPLETE FOR MANUAL LOCAL RECORDS; AUTOMATIC CORRELATION PENDING |
| Weather | Not implemented | Not available | No provider/schema | Unverified | None | NOT IMPLEMENTED |
| Predictive intelligence | Explainable demo forecasts and evaluations | Reports / Alerts | Historical engine calculations | Organization scoping for persisted data | Engine unit tests | PARTIALLY IMPLEMENTED |
| Alerts | Demo alert inbox remains separate from persisted hazards/incidents; no duplicate promotion | Alerts | `operational_alerts`, `road_hazards`, `transport_incidents` RLS | Organization-scoped reads and role-checked writes | Unit, DB and browser checks | COMPLETE FOR CURRENT MANUAL WORKFLOWS |
| Reports | Historical, traffic and predictive reports | Reports | Mixed persisted/demo sources | Source labels and organization scope | Unit tests | PARTIALLY IMPLEMENTED |
| Audit logs | Integration audit events exist; general audit log UI absent | Integrations / database | Integration event table | RLS | DB coverage | PARTIALLY IMPLEMENTED |
| System health | No dedicated system-health module | Not available | No infrastructure health schema | Unverified | None | NOT IMPLEMENTED |

## Preserved working functionality

- Supabase authentication and organization onboarding.
- Organization-scoped fleet and vehicle management.
- Development Test Adapter and controlled replay.
- MapLibre/OpenStreetMap Live Map and vehicle details.
- Demo simulation and clearly separated demo data.
- Vehicle health engine and persisted assessments.
- Historical telemetry analytics.
- Persisted geofence management, telemetry-driven events, and route/dispatch restriction checks.
- Traffic, hazard, and predictive engines.
- Organization RLS and database integrity tests.

## Architectural weaknesses

1. The app still uses local component state instead of URL routes.
2. Several intelligence pages derive output from session-local demo data rather than persisted organization observations.
3. Navigation exposes many demo intelligence features as peer sections, without role-aware permissions.
4. Weather, traffic, and verified road-closure provider feeds are not connected.
5. Provider credentials, provider webhook verification, rate limits and retry queues are not implemented.
6. General audit-log UI is not implemented; organization and lifecycle audit records are available in their existing workflows.
7. The app has no real-time Supabase subscription; Live Map uses 30-second polling.

## Security observations

- Cross-organization RLS is present across the core organization, vehicle, telemetry, health and integration tables.
- Geofences, geofence events, vehicle state, alert history and administrative history enforce organization-scoped RLS; event/state/audit writes are protected by database workflow controls.
- Integration writes require active status and organization/role checks.
- Browser code uses no service-role key.
- Real, replay and demo source types are separated in feeds.
- Provider secret storage and webhook authentication remain external-dependency work.
- General permission checks are duplicated in frontend role checks; there is no centralized server permission service.

## Development roadmap

1. **Geofencing and restriction intelligence:** implemented for local persisted workflows; intersections are informational and do not claim automatic avoidance.
2. **Provider connectivity:** select and configure verified traffic, closure, hazard and weather sources; preserve provenance and explicit unavailable states.
3. **Unified intelligence:** correlate persisted observations, hazards, incidents, routes and dispatch with explainable operational actions.
4. **Live operations:** add route progress and deviation alerts only when sufficiently fresh, accurate persisted telemetry is available.
5. **Production readiness:** URL routing, general audit-log UI, observability, backups, monitoring and deployment.

## Phase 4.3 checkpoint — Route Intelligence and Dispatch

Status: COMPLETE AND BROWSER-VERIFIED for the achieved local workflow.

Implemented:
- OSRM public routing adapter with genuine distance, duration, geometry and alternatives.
- Organization-scoped drivers, route records, route stops and dispatch jobs.
- Vehicle availability and driver availability/license database validation.
- Append-only dispatch event history.
- Dispatch navigation and route/job management UI.
- Active dispatch route geometry support in the existing Live Map.

Browser-verified:
- Temporary organization, fleet and active vehicle created in local Supabase.
- Valid available driver registered.
- Route with one intermediate stop created and calculated through OSRM.
- Route geometry, distance and duration saved persistently.
- Dispatch job assigned to the route, vehicle and driver.
- Job started and completed; append-only created, started and completed event history displayed.
- Invalid coordinates rejected with an actionable message.
- Blocked OSRM network requests returned an unavailable-provider message.
- Desktop and mobile layouts checked without horizontal overflow.
- Live map opened for an active dispatch and used the existing polling/vehicle feed.

Route deviation:
- No route-deviation detector was fabricated because the isolated workflow had no sufficiently fresh persisted vehicle telemetry.
- Missing/stale/missing-accuracy telemetry must not produce confirmed deviations.
- Next implementation should require consecutive in-corridor observations and sufficient GPS accuracy before detecting meaningful deviations.

Remaining:
- Cross-organization dispatch persistence remains covered by RLS/database tests; browser organization switching and hazard/incident isolation are verified in Phase 4.4.
- Live-vehicle route progress and deviations depend on a real or explicitly replayed telemetry source.
- Verified traffic/road closure feeds remain external-dependency work.

## Phase 4.4 checkpoint — Persisted Hazard and Incident Intelligence

Status: COMPLETE AND LOCALLY BROWSER-VERIFIED for the manual, organization-scoped workflow.

- Additive local migration `20261129013000_hazard_incident_history_integrity.sql` adds coordinate-pair integrity and append-only, trigger-written lifecycle history; it was applied only to local Supabase.
- Local migration `20261129014000_skip_audit_during_org_cascade.sql` preserves membership audit events for member removals while avoiding an invalid audit insert during organization-cascade cleanup. A database integrity case verifies the cascade.
- Existing `road_hazards` and `transport_incidents` tables retain organization RLS, operator-write/member-read permissions, and scoped vehicle/route/dispatch associations.
- Alerts page supports creation, validation, details/history, severity and status updates, and persistence across reloads.
- Active located persisted hazards appear as severity-distinguished Live Map markers and can be inspected; resolved hazards are excluded from active threats.
- Dispatch displays only explicitly linked active hazards and states that automatic rerouting is not applied.
- Demo detections and controlled replay remain separate from persisted operational records.
- Browser verified hazard create → reload → update severity/status → resolve → reload/history; incident create → associate vehicle → lifecycle update/close → reload/history.
- Browser verified route/dispatch hazard context and Live Map popup details/provenance.
- Browser organization switching verified zero hazards/incidents in a second isolated organization and restoration of three hazards/one incident in the original organization.
- Mobile checks at 390×844 verified Alerts, Live Map and Dispatch without horizontal overflow (document/body width 375px).
- Database integrity tests cover cross-organization references/access, invalid coordinate pairs, viewer/analyst write denial, RLS, trigger-written history, and safe organization membership cascades.
- Cleanup removed exactly the two named temporary organizations and their scoped fixtures, plus the named test account. Follow-up queries confirmed zero matching organizations, account, hazards, or incidents; hazard/incident RLS and history triggers remain enabled, and both local migrations are recorded.
- Final validation: `npm test` passed (114 tests); `npm run test:db`, `npm run lint`, and `npm run build` passed. The build retains the existing Vite large-chunk advisory.

Remaining / externally dependent:
- No verified hazard/incident provider ingestion or automatic incident correlation.
- No automatic route avoidance, traffic feed, road-closure feed, or weather feed.
- Public OSRM routing and OpenStreetMap tile availability remain external service dependencies; unavailable provider data is not treated as safe conditions.
- Route deviation alerts still require sufficiently fresh and accurate persisted telemetry.

## Phase 4.4 checkpoint — Persisted Geofencing and Restrictions

Status: PARTIALLY COMPLETE — the local end-to-end telemetry-to-alert workflow is verified; consistent visual confirmation of geofence geometry on Live Map remains pending. No remote migrations or deployments were performed.

Implemented:
- Local additive migrations `20261129015000_persisted_geofencing.sql`, `20261129015100_reconcile_geofence_history_constraints.sql`, and `20261129015200_fix_geofence_geometry_audit_comparison.sql`; all are applied to local Supabase only.
- Organization-scoped circle and polygon geofences, geometry validation, configurable entry/exit behavior, speed restrictions, applicability, validity windows, activation/deactivation/archive, and trigger-written audit history.
- Persisted telemetry processing with first-observation initialization (no fabricated entry), stale/out-of-order rejection, deduplication, entry/exit, restricted-presence, and speed-violation events.
- In-app operational alerts linked to geofence events, vehicle, driver, and dispatch context, with acknowledgement/resolution history.
- Route intersection checks surface active restrictions in route planning and dispatch; the route is not automatically altered or claimed to avoid restrictions.
- Live Map loads organization geofences and exposes an active-geofence layer count; demo, imported, replayed and provider data remain distinct.

Browser-verified with an isolated local account and organization:
- Created and persisted a polygon and circle; edited the polygon; deactivated/reactivated it; archived it; reloaded and confirmed its archived state, audit history, and persisted event history.
- Saved a genuine OSRM multi-stop route; the route restriction check identified the restricted circle without claiming rerouting. Created and started a dispatch with the available test vehicle and driver.
- Inserted controlled imported telemetry in local Supabase. Five persisted events covered polygon entry/exit, restricted presence, speed violation, and circle exit; they linked to the vehicle, driver and dispatch. Repeated observations did not create duplicates. An event alert was acknowledged/resolved and its status persisted.
- Live Map showed the active persisted geofence layer and the vehicle’s telemetry provenance. After the imported positions aged, the vehicle was correctly labelled stale.
- Geofencing, Live Map, and Dispatch were checked at a 390×844 mobile viewport; document/body widths did not exceed the viewport. Desktop checks at 1280×900 likewise showed no horizontal overflow.
- Cleanup removed the exact temporary organization, its fixtures, and its test account. Follow-up queries confirmed no matching rows remain. Geofence RLS is enabled, required database triggers are enabled, and all three local migrations are recorded.
- `npm test`, `npm run test:db`, `npm run lint`, and `npm run build` pass; see final verification for exact results.

Limitations / not fully verified:
- OSM tile requests intermittently failed with `net::ERR_ABORTED`. The Live Map loaded persisted geofence data and displayed the active layer count, but consistent visual confirmation of the geofence outline/popup against the basemap was not achieved.
- No physical GPS device or confirmed live provider is connected. Detection was verified only with controlled imported test telemetry; these records were cleaned up.
- External notification delivery, verified traffic/closure feeds, automatic rerouting, and route-deviation detection remain unimplemented or provider/data dependent.

## Next recommended priority — Verified Provider Connectivity

Select and integrate a verified traffic/road-closure source first, with explicit provenance, freshness, organization-safe secret handling, and clear unavailable states. Do not treat missing provider data as safe conditions. Keep the current geofence intersection workflow informational until any automatic avoidance implementation is separately validated.
