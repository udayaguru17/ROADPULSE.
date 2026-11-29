# ROADPULSE

ROADPULSE is a mobility-safety intelligence foundation with a deterministic, explicitly simulated vehicle fleet. It does not connect to real vehicles, verify incidents, or use machine learning.

## Run locally

```powershell
npm install
npm run dev
```

Run the TypeScript checks and production build with `npm run build`, ESLint with `npm run lint`, and deterministic engine tests with `npm test`.

## Interactive map

The Live Mobility Map uses MapLibre GL and OpenStreetMap raster tiles by default; no API key or style URL is required. OSM attribution is displayed in the map controls. The public `tile.openstreetmap.org` service is intended for normal interactive map browsing, not bulk downloads, offline use, or unlimited production traffic. Production deployments should select a tile provider with a suitable service agreement.

To use a custom MapLibre style, copy `.env.example` to `.env.local` and set `VITE_MAP_STYLE_URL` to a browser-accessible style JSON URL. Do not put secret tokens in client-side environment variables. When the configured map service genuinely fails, the page reports the problem and offers an approximate route-geometry fallback with a retry control.

Simulation routes use cached road-following geometry retrieved once from the public OSRM demo service against its OpenStreetMap road network. No routing requests are made during telemetry updates. Vehicle positions, speeds, and behavior detections remain simulated; route speeds and legal limits are illustrative, not authoritative. Current hazard and geofence data feeds are not connected, so those map layers are shown as unavailable rather than fabricating incidents or zones.

## Simulation and analysis

- `src/engine/simulation.ts` owns deterministic routes, vehicle state, simulation controls, and telemetry cadence. The default scenario has 64 uniquely identified vehicles and accepts a seed, route scenario, interval, and behavior thresholds.
- The simulator passes generated observations through the in-memory provider-neutral telemetry pipeline before behavior and traffic analysis. See [the telemetry pipeline architecture](./docs/telemetry-pipeline.md) for the canonical contract, validation policy, and future provider extension points. No real GPS or telematics provider is connected.
- Authorized organization operators can submit canonical telemetry through the `telemetry-ingest` Supabase Edge Function or import CSV/JSON files from the Live Map. File imports carry an `imported` quality flag; controlled test replays use simulation provenance and a separate map feed. These inputs are not live vehicle connections. See [telemetry ingestion and provider setup](./docs/telemetry-pipeline.md#universal-ingestion).
- `src/engine/behaviorDetection.ts` implements configurable threshold rules for speeding, braking, acceleration, turns, and sustained idling. These detections are rules, not AI or verified incidents.
- `src/engine/trafficAnalysis.ts` groups observations by predefined road segment, calculates density and average speed, compares against route baselines, and emits congestion transitions only when count, density, and slowdown criteria are met.
- `src/hooks/useMobilitySimulation.ts` provides one shared simulation instance to the dashboard and map.

The route coordinate geometry is stored in `src/engine/routes.ts` and follows the roads returned by OSRM at the time it was retrieved. It is cached reference geometry, not live routing or a guarantee of current road access.

## Predictive mobility intelligence

Phase 4 adds session-local historical aggregation, statistical forecasts, and explainable heuristic risk indicators. Historical observations remain in memory, are bounded by retention/capacity settings, and are cleared when the simulation is reset.

- `src/engine/historicalMobility.ts` validates and aggregates timestamped segment observations and deduplicated behavior/hazard evidence.
- `src/engine/trafficForecast.ts` combines moving averages and exponential smoothing for a configurable forecast horizon. It reports `INSUFFICIENT DATA` until observation and time-bucket requirements are met; low density cannot produce a congestion classification.
- `src/engine/roadRiskForecast.ts` keeps historical scores separate from projected scores and exposes the evidence and limitations used.
- `src/engine/temporalIntelligence.ts` summarizes UTC hourly/daily patterns and withholds weekday/weekend comparisons when distinct-day requirements are not met.
- `src/engine/routeComparison.ts` scores only history-supported alternatives with matching configured endpoints. The built-in road corridors are not comparable trip alternatives, so the interface normally reports insufficient data instead of recommending a route.
- `src/engine/predictiveAlerts.ts` generates evidence-backed heuristic warnings with cooldowns. `src/engine/predictionEvaluation.ts` reports error and false-positive/negative counts only when subsequent same-segment labelled observations are available.

Predictive pages are available in the navigation. All analytics are based on simulated telemetry, are not validated probabilities or live navigation advice, and remain explicitly labelled as simulated. The risk map reuses the real MapLibre/OpenStreetMap map; OSM tile usage limitations above still apply.
