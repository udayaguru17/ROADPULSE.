# Vehicle health intelligence

## Data boundary

The current `telemetry_observations` schema stores position, speed, timestamps, provenance, GPS accuracy, and quality flags. It does not contain engine temperature, RPM, tyre pressure, fuel level, or ignition state. ROADPULSE therefore does not derive those values from GPS or simulation data.

The Vehicle Health page records operator-observed readings in the authenticated organization. Temperature and tyre pressure require an explicit reported unit; fuel is recorded as percent, engine speed as RPM, and vehicle speed as km/h. Unreported values remain unknown. Simulated and suspicious data are not used to produce confirmed scores.

Organization thresholds are unset by default, except for the configurable reading-freshness window. Operators should confirm threshold values against the vehicle manufacturer’s specifications or fleet policy before enabling them. Health status remains unknown until at least two supported subsystem groups have valid configured measurements. A partial numeric score is not a full-vehicle rating.

## Persistence and access

`vehicle_health_thresholds` stores one organization-scoped threshold set. `vehicle_health_assessments` is append-only from the authenticated client and records the readings, normalized values, score/status, quality, explanations, recommendations, and optional source telemetry reference. Authenticated members can read their organization’s records; owners, admins, and dispatchers can configure thresholds and record assessments. The source observation foreign key and unique index prevent cross-organization references and duplicate telemetry-derived assessments.

## Limitations

- Sensor readings are operator-entered; no engine, tyre-pressure, fuel, or ignition provider is connected.
- Thresholds are not OEM-calibrated. An unset threshold produces no warning.
- Recommendations identify possible follow-up actions, not diagnosed faults.
- Fuel-drop and speed-change checks require at least two timestamped observations.
- Telemetry-derived assessments are supported by the schema and service, but current persisted GPS records lack the mechanical sensor values needed to calculate them.

Run `npm test`, `npm run test:db`, `npm run lint`, and `npm run build`. The database test uses the local Supabase Docker container and rolls back its fixture data.
