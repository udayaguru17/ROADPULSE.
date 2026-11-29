# ROADPULSE telemetry pipeline

## Canonical observation

`NormalizedTelemetryObservation` is the provider-neutral event contract. It carries optional tenant/fleet IDs, vehicle ID, event time in epoch milliseconds, coordinates, speed, optional heading, and provenance. Provenance identifies the source connection, provider, source type, provider event ID, ingestion time, optional GPS accuracy, quality flags, and optional simulation scenario/seed/tick. Optional road-segment and vehicle-state enrichment is kept separate from required GPS observations.

The existing `VehicleTelemetry` remains the compatible engine shape. `toEngineVehicleTelemetry` projects a normalized observation into that shape only when heading, status/type, idle duration, and complete route/segment enrichment are available. Basic GPS observations can therefore be accepted without pretending to have map matching or route baselines.

## Adapter responsibilities

Implement `TelemetryProviderAdapter<TRaw>` for each vehicle-data provider. An adapter converts provider-specific fields and timestamp formats into the canonical contract, resolves the provider device to a ROADPULSE vehicle ID, and retains the provider event ID. The adapter must not fabricate unavailable accuracy or road enrichment.

`SimulationTelemetryAdapter` is the only connected adapter. It translates the existing deterministic simulator output; it does not create a second simulation. The generic provider-adapter shape can also be specialized for traffic observations, which require a separate traffic data contract rather than a vehicle telemetry record.

## Ingestion policy

`TelemetryPipeline` validates identity, coordinates, speed, timestamps, optional heading/accuracy, quality flags, and simulation provenance. Its default policies are:

- Reject invalid required fields and future event times more than 30 seconds beyond ingestion time.
- Reject observations older than five minutes.
- Detect repeated provider event IDs, scoped by tenant, fleet, source, and vehicle.
- Accept out-of-order observations up to two minutes behind the latest accepted event as delayed, flagged and excluded from real-time engine updates. Reject older out-of-order observations.
- Bound event-deduplication and latest-vehicle state to 50,000 entries and retain keys for up to 24 hours.
- Return per-record decisions and issues; duplicates, stale/future records, and invalid input are not silent drops.

Delayed accepted observations are retained in history with `delayed` and `out-of-order` quality flags, but are not considered the latest live position. The database unique provider-event indexes remain the durable duplicate guard across requests.

## Event time, ingestion time, and simulation provenance

Event time is when the provider says the observation occurred. Ingestion time is when ROADPULSE receives/normalizes it. Provider adapters must convert their timestamp formats to epoch milliseconds. The simulator uses its deterministic scenario clock for both times so fixed-seed tests are reproducible; every simulated observation carries scenario ID, seed, tick, and `sourceType: simulation`.

## Universal ingestion

ROADPULSE accepts the same provider-neutral JSON record format for all future provider adapters. Provider-specific parsing belongs in an adapter that maps vendor fields, device identifiers, timestamps, and units into this contract:

```json
{
  "vehicleId": "FLEET-023",
  "eventTimestamp": "2026-11-28T10:15:00Z",
  "latitude": 37.7749,
  "longitude": -122.4194,
  "speedKph": 32.5,
  "headingDegrees": 90,
  "sourceId": "provider-connection-1",
  "providerName": "Example provider",
  "sourceType": "gps",
  "providerEventId": "event-000123"
}
```

`eventTimestamp` may be an ISO timestamp or epoch milliseconds. Coordinates are WGS84 and speed is km/h. ROADPULSE does not guess alternate units or timestamp formats. Optional fields are `headingDegrees` and `gpsAccuracyMeters`.

The authenticated JSON endpoint is `POST {SUPABASE_URL}/functions/v1/telemetry-ingest`, with the signed-in user's `Authorization: Bearer <access-token>` and public `apikey` headers. The body is:

```json
{
  "organizationId": "<authorized organization UUID>",
  "mode": "provider",
  "records": [
    {
      "vehicleId": "FLEET-023",
      "eventTimestamp": "2026-11-28T10:15:00Z",
      "latitude": 37.7749,
      "longitude": -122.4194,
      "speedKph": 32.5,
      "sourceId": "provider-connection-1",
      "providerName": "Example provider",
      "sourceType": "gps",
      "providerEventId": "event-000123"
    }
  ]
}
```

The endpoint verifies the user's Supabase session and organization role, accepts only owner/admin/dispatcher roles, resolves the vehicle by external ID inside that organization, seeds ordering checks from the latest stored event, runs the shared `TelemetryPipeline`, and writes through the existing append-only telemetry persistence adapter. Database writes use the caller's JWT and existing RLS; no service-role key is used by the browser or function.

The Live Map import panel accepts `.csv` and `.json` files using the same field names. CSV headers must include `vehicleId,eventTimestamp,latitude,longitude,speedKph,sourceId,providerName,sourceType,providerEventId`; `headingDegrees` and `gpsAccuracyMeters` are optional. Files are limited to 2 MB and 1,000 records, submitted in batches of 20, and imported rows are marked with the `imported` quality flag.

Controlled test replay is a separate operator-started mode, limited to 100 supplied records with a selectable interval. The server assigns a fixed test source and simulation provenance, stores those records as `source_type=simulation`, and exposes them only through `latest_test_replay_vehicle_telemetry`. They never enter the real GPS/telematics view or the demo simulator feed. A replay can be stopped; accepted records remain append-only.

For local development, apply additive migrations with `supabase migration up`, then run `supabase functions serve telemetry-ingest` alongside the Vite app. Deploy the function and reviewed migrations to a hosted Supabase project before using the hosted endpoint. This repository does not contain provider credentials or a direct provider-authentication mechanism.

## Adding a GPS or telematics provider later

Add a provider-specific adapter, validate device-to-vehicle mapping, normalize event and ingestion times, and preserve provider event IDs and accuracy. Provider credentials must be stored and verified server-side and mapped to an organization; the current endpoint intentionally accepts authenticated ROADPULSE operator sessions, not unauthenticated device credentials. Add a map-matching/enrichment service if road-segment analytics are required. Pass normalized observations through the shared pipeline; only real-time engine-eligible observations should be projected into the existing engines. Do not mix multiple providers for the same vehicle until source precedence and cross-provider deduplication rules are defined.

## Limitations

No real GPS device or telematics provider is connected, and ROADPULSE does not currently receive live vehicle signals. JSON/API and CSV/JSON file ingestion require an authenticated ROADPULSE operator; test replay is explicitly simulated. Supabase provides authenticated, organization-scoped storage for registered vehicles, with separate simulation provenance. Database row-level security remains the tenant boundary; frontend organization filters are not a substitute for it. Organization memberships also enforce that each organization retains at least one owner.

The current intelligence engines require route/segment enrichment, so accepted base observations without it are not sent to those engines. Confidence and risk outputs remain unvalidated simulation/statistical heuristics. The database integrity checks can be run against a running local Supabase stack with `npm run test:db`; the SQL test rolls back all fixture records.
