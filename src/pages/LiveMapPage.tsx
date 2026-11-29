import { useEffect, useRef, useState } from 'react'
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  MapLayerMouseEvent,
  Popup,
} from 'maplibre-gl'
import {
  CarFront,
  ChevronDown,
  CircleAlert,
  Crosshair,
  Layers3,
  MapPin,
  Minus,
  Plus,
  Search,
  ShieldAlert,
  Waves,
  X,
} from 'lucide-react'
import 'maplibre-gl/dist/maplibre-gl.css'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { ROAD_ROUTES, CITY_BOUNDS, routeCoordinates } from '../engine/routes'
import { MAP_CENTER, OSM_RASTER_STYLE } from '../map/mapStyle'
import { SimulationControls } from '../components/SimulationControls'
import { TelemetryIngestionPanel } from '../components/TelemetryIngestionPanel'
import { useLatestVehicleTelemetry } from '../hooks/useLatestVehicleTelemetry'
import { geofenceToFeature, parseGeofenceGeometry } from '../geofencing/geofenceGeometry'
import type { OrganizationRole } from '../organizations/organizationContext'
import type { LiveMapVehicleTelemetry } from '../telemetry/latestVehicleTelemetry.ts'
import type {
  BehaviorEvent,
  CongestionSeverity,
  Coordinate,
  SimulationSnapshot,
  TrafficSegment,
  VehicleTelemetry,
  GeofenceGeometry,
  ZoneCategory,
  ZoneSeverity,
} from '../types/mobility'
import type { TelemetrySourceType } from '../types/telemetry.ts'
import { supabase } from '../lib/supabase'
import './LiveMapPage.css'

const mapStyleUrl = import.meta.env.VITE_MAP_STYLE_URL?.trim() || undefined

type LiveMapMode = 'persisted' | 'test-replay' | 'demo'

type MapVehiclePoint = {
  key: string
  id: string
  latitude: number
  longitude: number
  speedKph?: number
  headingDegrees?: number
  timestampMs?: number
  sourceType: TelemetrySourceType
  providerName?: string
  imported?: boolean
  testReplay?: boolean
  freshness?: 'fresh' | 'stale'
  status?: VehicleTelemetry['status']
  routeId?: string
}

type MapRoadHazard = {
  id: string
  title: string
  category: string
  severity: string
  status: string
  sourceType: string
  details: string
  observedAt: string
  latitude: number
  longitude: number
}

type MapGeofence = {
  id: string
  name: string
  category: ZoneCategory
  severity: ZoneSeverity
  color: string
  restricted: boolean
  speedLimitKph?: number
  geometry: GeofenceGeometry
}

type LiveMapPageProps = {
  organizationId: string
  role: OrganizationRole
  initialMode?: 'persisted' | 'test-replay'
  snapshot: SimulationSnapshot
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onReset: () => void
  onSpeedChange: (value: number) => void
}

export function LiveMapPage({
  organizationId,
  role,
  initialMode = 'persisted',
  snapshot,
  onStart,
  onPause,
  onResume,
  onReset,
  onSpeedChange,
}: LiveMapPageProps) {
  const [mode, setMode] = useState<LiveMapMode>(initialMode)
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>()
  const [filter, setFilter] = useState<'all' | 'moving' | 'events' | 'stale'>('all')
  const [vehicleQuery, setVehicleQuery] = useState('')
  const telemetry = useLatestVehicleTelemetry(
    organizationId,
    mode !== 'demo',
    mode === 'test-replay' ? 'test-replay' : 'real',
  )
  const [dispatchRouteGeometry, setDispatchRouteGeometry] = useState<unknown>()
  const [hazardWorkspaceState, setHazardWorkspaceState] = useState<{
    organizationId: string
    hazards: MapRoadHazard[]
    error?: string
  }>({ organizationId, hazards: [] })
  const [geofenceWorkspaceState, setGeofenceWorkspaceState] = useState<{
    organizationId: string
    geofences: MapGeofence[]
    error?: string
  }>({ organizationId, geofences: [] })
  const persistedHazards = hazardWorkspaceState.organizationId === organizationId
    ? hazardWorkspaceState.hazards
    : []
  const hazardLoadError = hazardWorkspaceState.organizationId === organizationId
    ? hazardWorkspaceState.error
    : undefined
  const persistedGeofences = geofenceWorkspaceState.organizationId === organizationId
    ? geofenceWorkspaceState.geofences
    : []
  const geofenceLoadError = geofenceWorkspaceState.organizationId === organizationId
    ? geofenceWorkspaceState.error
    : undefined
  const [selectedHazardId, setSelectedHazardId] = useState<string>()
  useEffect(() => {
    let active = true
    if (!supabase) {
      void Promise.resolve().then(() => {
        if (active) setHazardWorkspaceState({
          organizationId,
          hazards: [],
          error: 'Supabase is not configured; persisted hazards are unavailable.',
        })
      })
      return () => { active = false }
    }
    void supabase.from('road_hazards')
      .select('id,title,category,severity,status,source_type,details,observed_at,latitude,longitude')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .not('latitude', 'is', null)
      .not('longitude', 'is', null)
      .order('observed_at', { ascending: false })
      .limit(250)
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          setHazardWorkspaceState({ organizationId, hazards: [], error: error.message })
          return
        }
        const validRows = (data ?? []).filter((row) =>
          Number.isFinite(row.latitude) && row.latitude !== null &&
          Number.isFinite(row.longitude) && row.longitude !== null &&
          row.latitude >= -90 && row.latitude <= 90 &&
          row.longitude >= -180 && row.longitude <= 180,
        )
        setHazardWorkspaceState({
          organizationId,
          hazards: validRows.map((row) => ({
            id: row.id,
            title: row.title,
            category: row.category,
            severity: row.severity,
            status: row.status,
            sourceType: row.source_type,
            details: row.details,
            observedAt: row.observed_at,
            latitude: row.latitude as number,
            longitude: row.longitude as number,
          })),
        })
      })
    return () => { active = false }
  }, [organizationId])
  useEffect(() => {
    let active = true
    const client = supabase
    if (!client) {
      void Promise.resolve().then(() => {
        if (active) setGeofenceWorkspaceState({
          organizationId,
          geofences: [],
          error: 'Supabase is not configured; persisted geofences are unavailable.',
        })
      })
      return () => { active = false }
    }
    void client.from('geofences_with_geojson')
      .select('id,name,category,severity,color,is_restricted,speed_limit_kph,radius_meters,shape_geojson')
      .eq('organization_id', organizationId)
      .eq('enabled', true)
      .is('archived_at', null)
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          setGeofenceWorkspaceState({ organizationId, geofences: [], error: error.message })
          return
        }
        const geofences: MapGeofence[] = []
        const unsupported: string[] = []
        for (const row of data ?? []) {
          try {
            geofences.push({
              id: row.id,
              name: row.name,
              category: row.category as ZoneCategory,
              severity: row.severity as ZoneSeverity,
              color: row.color,
              restricted: row.is_restricted,
              ...(row.speed_limit_kph === null ? {} : { speedLimitKph: row.speed_limit_kph }),
              geometry: parseGeofenceGeometry(row.shape_geojson, row.radius_meters),
            })
          } catch {
            unsupported.push(row.name)
          }
        }
        setGeofenceWorkspaceState({
          organizationId,
          geofences,
          ...(unsupported.length
            ? { error: `Some active geofence boundaries could not be rendered: ${unsupported.join(', ')}.` }
            : {}),
        })
      })
    return () => { active = false }
  }, [organizationId])
  useEffect(() => {
    let active = true
    const client = supabase
    if (!client) return
    void client
      .from('dispatch_jobs')
      .select('route_id,status')
      .eq('organization_id', organizationId)
      .in('status', ['scheduled', 'assigned', 'active'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(async ({ data: job, error }) => {
        if (!active || error || !job) return
        const routeResult = await client
          .from('transport_routes')
          .select('geometry')
          .eq('organization_id', organizationId)
          .eq('id', job.route_id)
          .maybeSingle()
        if (active && !routeResult.error) setDispatchRouteGeometry(routeResult.data?.geometry)
      })
    return () => { active = false }
  }, [organizationId])
  const persistedVehicles = telemetry.data?.vehicles ?? []
  const selectedDemoVehicle = mode === 'demo'
    ? snapshot.vehicles.find((vehicle) => vehicle.id === selectedVehicleId)
    : undefined
  const selectedPersistedVehicle = mode !== 'demo'
    ? persistedVehicles.find((vehicle) => vehicle.vehicle.id === selectedVehicleId)
    : undefined
  const visibleDemoVehicles = snapshot.vehicles.filter((vehicle) => {
    if (!vehicle.id.toLowerCase().includes(vehicleQuery.trim().toLowerCase())) return false
    if (filter === 'moving') return vehicle.status === 'moving'
    if (filter === 'events') return snapshot.events.some((event) => event.vehicleId === vehicle.id)
    return true
  })
  const visiblePersistedVehicles = persistedVehicles.filter((vehicle) => {
    const searchText = [
      vehicle.vehicle.externalId,
      vehicle.vehicle.registrationNumber,
      vehicle.vehicle.displayName,
      vehicle.vehicle.make,
      vehicle.vehicle.model,
    ].filter(Boolean).join(' ').toLowerCase()
    if (!searchText.includes(vehicleQuery.trim().toLowerCase())) return false
    return filter !== 'stale' || vehicle.freshness === 'stale'
  })
  const mapVehicles: MapVehiclePoint[] = mode === 'demo'
    ? visibleDemoVehicles.map(toSimulationMapPoint)
    : persistedVehicles.flatMap(({ vehicle, observation, freshness }) => observation
      ? [{
          key: vehicle.id,
          id: vehicle.externalId,
          latitude: observation.latitude,
          longitude: observation.longitude,
          speedKph: observation.speedKph,
          ...(observation.headingDegrees === undefined
            ? {}
            : { headingDegrees: observation.headingDegrees }),
          timestampMs: observation.eventTimestampMs,
          sourceType: observation.provenance.sourceType,
          providerName: observation.provenance.providerName,
          imported: observation.provenance.qualityFlags.includes('imported'),
          testReplay: mode === 'test-replay',
          freshness: freshness === 'stale' ? 'stale' : 'fresh',
        }]
      : [])
  const mapEvents = mode === 'demo' ? snapshot.events : []
  const trafficSegments = mode === 'demo' ? snapshot.traffic.segments : []
  const telemetryPositionsCount = persistedVehicles.filter((vehicle) => vehicle.observation).length
  const mapEmptyMessage = telemetry.status === 'error'
    ? telemetry.data
      ? 'The last update failed. Displaying positions from the last successful retrieval.'
      : `${mode === 'test-replay' ? 'Test replay' : 'Persisted telemetry'} is unavailable. The map will retry automatically.`
    : telemetry.status === 'loading'
    ? 'Loading organization telemetry…'
      : persistedVehicles.length === 0
        ? 'No registered vehicles in this organization.'
        : telemetryPositionsCount === 0
          ? mode === 'test-replay'
            ? 'No controlled test-replay observations yet. Provider telemetry and demo simulation are separate.'
            : 'No persisted GPS or telematics positions yet. Demo and test replay positions are separate.'
          : null

  const changeMode = (nextMode: LiveMapMode) => {
    setMode(nextMode)
    setSelectedVehicleId(undefined)
    setFilter('all')
    setVehicleQuery('')
  }

  return (
    <div className="live-map-page">
      <div className="live-map-heading">
        <div>
          <div className="live-map-title-line">
            <h2>Live mobility map</h2>
            <span className={mode === 'demo' || mode === 'test-replay' ? 'simulated-tag' : 'persisted-tag'}>
              <span /> {mode === 'demo'
                ? 'DEMO SIMULATION'
                : mode === 'test-replay'
                  ? 'CONTROLLED TEST REPLAY'
                  : 'PERSISTED GPS / TELEMATICS'}
            </span>
          </div>
          <p>
            {mode === 'demo'
              ? `Deterministic route simulation · ${snapshot.vehicles.length} vehicles · ${snapshot.tick.toLocaleString()} telemetry cycles`
              : `${mode === 'test-replay' ? 'Test observations only' : 'Organization vehicles'} · polling every 30 seconds${telemetry.lastSuccessfulUpdateAt
                ? ` · Last successful update ${formatTime(telemetry.lastSuccessfulUpdateAt)}`
                : ''}`}
          </p>
        </div>
        <div className="live-map-heading-actions">
          <div className="live-map-mode-switch" role="group" aria-label="Live map data source">
            <button
              aria-pressed={mode === 'persisted'}
              onClick={() => changeMode('persisted')}
              type="button"
            >Persisted telemetry</button>
            <button
              aria-pressed={mode === 'test-replay'}
              onClick={() => changeMode('test-replay')}
              type="button"
            >Test replay</button>
            <button
              aria-pressed={mode === 'demo'}
              onClick={() => changeMode('demo')}
              type="button"
            >Demo simulation</button>
          </div>
          {mode === 'demo' && (
            <SimulationControls
              snapshot={snapshot}
              onStart={onStart}
              onPause={onPause}
              onResume={onResume}
              onReset={onReset}
              onSpeedChange={onSpeedChange}
              compact
            />
          )}
          {mode !== 'demo' && telemetry.status === 'error' && (
            <button className="telemetry-retry-button" onClick={telemetry.retry} type="button">
              Retry telemetry
            </button>
          )}
        </div>
      </div>
      <TelemetryIngestionPanel
        organizationId={organizationId}
        role={role}
        onIngested={(ingestionMode) => {
          const nextMode = ingestionMode === 'test-replay' ? 'test-replay' : 'persisted'
          setMode(nextMode)
          telemetry.retry()
        }}
      />
      <div className="map-workspace">
        <div className="map-canvas-shell">
          <MapLibreCanvas
            dataMode={mode}
            mapStyleUrl={mapStyleUrl}
            hazards={mode === 'persisted' ? persistedHazards : []}
            hazardsAvailable={!hazardLoadError}
            onSelectHazard={setSelectedHazardId}
            geofences={mode === 'demo' ? [] : persistedGeofences}
            geofencesAvailable={!geofenceLoadError}
            vehicles={mapVehicles}
            events={mapEvents}
            trafficSegments={trafficSegments}
            dispatchRouteGeometry={dispatchRouteGeometry}
            selectedVehicleId={selectedVehicleId}
            onSelectVehicle={setSelectedVehicleId}
          />
          <div className="map-overlay-top">
            <span className="map-mode-label">
              <MapPin size={13} /> {mode === 'demo'
                ? 'SAN FRANCISCO'
                : mode === 'test-replay'
                  ? 'TEST DATA LOCATIONS'
                  : 'VEHICLE LOCATIONS'}
              <i /> {mapStyleUrl ? 'CUSTOM MAP STYLE' : 'OPENSTREETMAP'}
            </span>
            {mode === 'demo' && (
              <span className="map-layer-indicator" title="Simulation routes use cached OSRM road geometry; speeds and positions are simulated">
                <Waves size={14} /> OSRM road geometry <span className="map-layer-on" />
              </span>
            )}
          </div>
          <div className="map-legend-overlay">
            {mode === 'demo' ? (
              <>
                <span><i className="legend-dot legend-dot--normal" />Moving</span>
                <span><i className="legend-dot legend-dot--warning" />Behaviour event</span>
                <span><i className="legend-dot legend-dot--critical" />Critical event</span>
                <span><i className="legend-dot legend-dot--traffic" />Congestion</span>
              </>
            ) : mode === 'test-replay' ? (
              <>
                <span><i className="legend-dot legend-dot--normal" />Test replay position</span>
                <span><i className="legend-dot legend-dot--warning" />Stale test observation</span>
              </>
            ) : (
              <>
                <span><i className="legend-dot legend-dot--normal" />Persisted vehicle position</span>
                <span><i className="legend-dot legend-dot--warning" />Stale position</span>
                <span><i className="legend-dot legend-dot--critical" />Active persisted hazard</span>
              </>
            )}
          </div>
          {mode === 'persisted' && hazardLoadError && (
            <div className="map-data-empty map-hazard-load-error" role="alert">
              Active hazards could not be loaded: {hazardLoadError}
            </div>
          )}
          {mode === 'persisted' && selectedHazardId && persistedHazards.some((hazard) => hazard.id === selectedHazardId) && (
            <div className="map-hazard-detail" role="status">
              {(() => {
                const hazard = persistedHazards.find((item) => item.id === selectedHazardId)
                if (!hazard) return null
                return <>
                  <button aria-label="Close hazard details" onClick={() => setSelectedHazardId(undefined)} type="button"><X size={14} /></button>
                  <strong>{hazard.title}</strong>
                  <span>{hazard.severity.toUpperCase()} · {hazard.status.toUpperCase()} · {hazard.category.replaceAll('_', ' ')}</span>
                  <span>{hazard.details || 'No additional details recorded.'}</span>
                  <span>{hazard.latitude.toFixed(5)}, {hazard.longitude.toFixed(5)} · {new Date(hazard.observedAt).toLocaleString()}</span>
                </>
              })()}
            </div>
          )}
          {mapEmptyMessage && mode !== 'demo' && (
            <div className="map-data-empty" role={telemetry.status === 'error' ? 'alert' : 'status'}>
              {mapEmptyMessage}
            </div>
          )}
          <div className="map-attribution-note">
            {mode === 'demo'
              ? 'Simulated positions · Approximate road geometry · Not live telemetry'
              : mode === 'test-replay'
                ? 'Controlled test replay · Simulated provenance · Not vehicle telemetry'
                : 'Persisted GPS / telematics · Polled every 30 seconds'}
          </div>
        </div>

        <aside className="vehicle-inspector">
          <div className="inspector-heading">
            <div>
              <h3>Vehicle monitor</h3>
              <p>
                {mode === 'demo'
                  ? `${visibleDemoVehicles.length} of ${snapshot.vehicles.length} simulated vehicles`
                  : `${visiblePersistedVehicles.length} of ${persistedVehicles.length} registered vehicles`}
              </p>
            </div>
            <span className={`inspector-state ${mode === 'demo'
              ? `inspector-state--${snapshot.status}`
              : `inspector-state--${telemetry.status}`}`}>
              <i /> {mode === 'demo'
                ? snapshot.status
                : telemetry.status === 'error'
                  ? 'update unavailable'
                  : telemetry.status === 'loading'
                    ? 'connecting'
                    : 'polling'}
            </span>
          </div>
          <label className="vehicle-search">
            <Search size={14} />
            <input
              aria-label="Filter vehicles by ID"
              onChange={(event) => setVehicleQuery(event.target.value)}
              placeholder="Find vehicle ID..."
              value={vehicleQuery}
            />
          </label>
          {telemetry.data && telemetry.data.invalidObservationCount > 0 && mode !== 'demo' && (
            <div className="telemetry-quality-warning" role="status">
              {telemetry.data.invalidObservationCount} record(s) were excluded because they were invalid or from another data feed.
            </div>
          )}

          {mode === 'demo'
            ? selectedDemoVehicle
              ? (
                <VehicleDetails
                  vehicle={selectedDemoVehicle}
                  events={snapshot.events.filter((event) => event.vehicleId === selectedDemoVehicle.id)}
                  onClose={() => setSelectedVehicleId(undefined)}
                />
              )
              : (
                <VehicleRoster
                  vehicles={visibleDemoVehicles}
                  events={snapshot.events}
                  filter={filter === 'stale' ? 'all' : filter}
                  onFilter={setFilter}
                  onSelect={setSelectedVehicleId}
                />
              )
            : selectedPersistedVehicle
              ? (
                <PersistedVehicleDetails
                  record={selectedPersistedVehicle}
                  onClose={() => setSelectedVehicleId(undefined)}
                />
              )
              : (
                <PersistedVehicleRoster
                  vehicles={visiblePersistedVehicles}
                  filter={filter === 'stale' ? 'stale' : 'all'}
                  onFilter={setFilter}
                  onSelect={setSelectedVehicleId}
                  lastSuccessfulUpdateAt={telemetry.lastSuccessfulUpdateAt}
                  status={telemetry.status}
                  testReplay={mode === 'test-replay'}
                />
              )}
        </aside>
      </div>
    </div>
  )
}

function toSimulationMapPoint(vehicle: VehicleTelemetry): MapVehiclePoint {
  return {
    key: vehicle.id,
    id: vehicle.id,
    latitude: vehicle.latitude,
    longitude: vehicle.longitude,
    speedKph: vehicle.speedKph,
    headingDegrees: vehicle.headingDegrees,
    timestampMs: vehicle.timestamp,
    sourceType: 'simulation',
    status: vehicle.status,
    routeId: vehicle.routeId,
  }
}

function MapLibreCanvas({
  mapStyleUrl: customStyleUrl,
  dataMode,
  vehicles,
  hazards,
  hazardsAvailable,
  onSelectHazard,
  geofences,
  geofencesAvailable,
  events,
  selectedVehicleId,
  onSelectVehicle,
  trafficSegments,
  dispatchRouteGeometry,
}: {
  mapStyleUrl: string | undefined
  dataMode: LiveMapMode
  vehicles: readonly MapVehiclePoint[]
  hazards: readonly MapRoadHazard[]
  hazardsAvailable: boolean
  onSelectHazard: (hazardId: string) => void
  geofences: readonly MapGeofence[]
  geofencesAvailable: boolean
  events: readonly BehaviorEvent[]
  selectedVehicleId: string | undefined
  onSelectVehicle: (vehicleId: string) => void
  trafficSegments: readonly TrafficSegment[]
  dispatchRouteGeometry?: unknown
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const popupRef = useRef<Popup | undefined>(undefined)
  const mapLoadedRef = useRef(false)
  const vehiclesRef = useRef(vehicles)
  const onSelectVehicleRef = useRef(onSelectVehicle)
  const onSelectHazardRef = useRef(onSelectHazard)
  const dataModeRef = useRef(dataMode)
  const hasAutoFittedPositionsRef = useRef(false)
  const previousDataModeRef = useRef(dataMode)
  const [mapReady, setMapReady] = useState(false)
  const [mapError, setMapError] = useState<string>()
  const [mapWarning, setMapWarning] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [layers, setLayers] = useState({ traffic: true, events: true, route: true, hazards: true, geofences: true })

  useEffect(() => {
    vehiclesRef.current = vehicles
    onSelectVehicleRef.current = onSelectVehicle
    onSelectHazardRef.current = onSelectHazard
    dataModeRef.current = dataMode
  }, [vehicles, onSelectVehicle, onSelectHazard, dataMode])

  useEffect(() => {
    if (previousDataModeRef.current !== dataMode) {
      previousDataModeRef.current = dataMode
      hasAutoFittedPositionsRef.current = false
    }
  }, [dataMode])

  useEffect(() => {
    if (!containerRef.current) return
    let active = true
    let map: MapLibreMap | undefined
    let loadTimeout: number | undefined
    let resizeObserver: ResizeObserver | undefined
    mapLoadedRef.current = false
    const initializeMap = async () => {
      try {
        const maplibre = await import('maplibre-gl')
        if (!active || !containerRef.current) return
        maplibre.setWorkerUrl(maplibreWorkerUrl)
        map = new maplibre.Map({
          container: containerRef.current,
          style: customStyleUrl || OSM_RASTER_STYLE,
          center: MAP_CENTER,
          zoom: 12,
          minZoom: 3,
          maxZoom: 19,
        })
        mapRef.current = map
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => map?.resize())
          resizeObserver.observe(containerRef.current)
        }
        loadTimeout = window.setTimeout(() => {
          if (active && !mapLoadedRef.current) {
            setMapError(customStyleUrl
              ? 'The configured map style did not load. Check its URL and network access.'
              : 'OpenStreetMap tiles did not load. Check your connection to the public tile service.')
          }
        }, 15_000)
        map.once('load', () => {
          if (!active || !map) return
          if (loadTimeout !== undefined) window.clearTimeout(loadTimeout)
          mapLoadedRef.current = true
          map.addSource('roadpulse-vehicles', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('roadpulse-traffic', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('roadpulse-behavior-events', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('roadpulse-selected-route', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('roadpulse-hazards', { type: 'geojson', data: emptyFeatureCollection() })
          map.addSource('roadpulse-geofences', { type: 'geojson', data: emptyFeatureCollection() })
          map.addImage('roadpulse-vehicle-normal', createVehicleIcon('#9cd1a8'), { pixelRatio: 2 })
          map.addImage('roadpulse-vehicle-warning', createVehicleIcon('#f0bb6b'), { pixelRatio: 2 })
          map.addImage('roadpulse-vehicle-critical', createVehicleIcon('#f18b76'), { pixelRatio: 2 })
          map.addLayer({
            id: 'roadpulse-traffic',
            type: 'circle',
            source: 'roadpulse-traffic',
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['get', 'density'], 5, 10, 20, 23],
              'circle-color': ['match', ['get', 'severity'], 'heavy', '#ed735c', 'moderate', '#e7aa5d', '#888888'],
              'circle-opacity': 0.24,
              'circle-stroke-width': 1.5,
              'circle-stroke-color': ['match', ['get', 'severity'], 'heavy', '#ed735c', 'moderate', '#e7aa5d', '#888888'],
            },
          })
          map.addLayer({
            id: 'roadpulse-selected-route',
            type: 'line',
            source: 'roadpulse-selected-route',
            paint: {
              'line-color': '#f29a58',
              'line-width': 4.5,
              'line-opacity': 0.92,
            },
          })
          map.addLayer({
            id: 'roadpulse-behavior-events',
            type: 'circle',
            source: 'roadpulse-behavior-events',
            paint: {
              'circle-radius': ['match', ['get', 'severity'], 'high', 8, 'medium', 6, 4],
              'circle-color': ['match', ['get', 'severity'], 'high', '#f16f5a', 'medium', '#e9b05f', '#69b3bb'],
              'circle-stroke-color': '#17191a',
              'circle-stroke-width': 2,
            },
          })
          map.addLayer({
            id: 'roadpulse-hazards',
            type: 'circle',
            source: 'roadpulse-hazards',
            layout: { visibility: 'none' },
            paint: {
              'circle-radius': ['match', ['get', 'severity'], 'critical', 12, 'high', 10, 'medium', 8, 6],
              'circle-color': ['match', ['get', 'severity'], 'critical', '#e94c47', 'high', '#f0784d', 'medium', '#e5ad50', '#79b58a'],
              'circle-stroke-color': ['match', ['get', 'status'], 'active', '#fff1ed', 'expired', '#9ca4a0', '#75ad83'],
              'circle-stroke-width': 2,
            },
          })
          map.addLayer({
            id: 'roadpulse-geofences-fill',
            type: 'fill',
            source: 'roadpulse-geofences',
            layout: { visibility: 'none' },
            paint: {
              'fill-color': ['coalesce', ['get', 'color'], '#e89a57'],
              'fill-opacity': 0.14,
            },
          })
          map.addLayer({
            id: 'roadpulse-geofences-line',
            type: 'line',
            source: 'roadpulse-geofences',
            layout: { visibility: 'none' },
            paint: {
              'line-color': ['coalesce', ['get', 'color'], '#e89a57'],
              'line-width': 2,
              'line-dasharray': [2, 1.5],
            },
          })
          map.addLayer({
            id: 'roadpulse-vehicle-circles',
            type: 'circle',
            source: 'roadpulse-vehicles',
            paint: {
              'circle-radius': ['case', ['get', 'selected'], 8, 6],
              'circle-color': [
                'match',
                ['get', 'severity'],
                'high', '#e87963',
                'medium', '#e2a94f',
                '#75ad83',
              ],
              'circle-stroke-color': ['case', ['get', 'selected'], '#fff0d9', '#14201a'],
              'circle-stroke-width': ['case', ['get', 'selected'], 2.5, 1.25],
            },
          })
          map.addLayer({
            id: 'roadpulse-vehicle-arrows',
            type: 'symbol',
            source: 'roadpulse-vehicles',
            filter: ['has', 'heading'],
            layout: {
              'icon-image': ['get', 'icon'],
              'icon-size': 0.8,
              'icon-rotate': ['get', 'heading'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          })

          const showPopup = (coordinates: [number, number], title: string, detail: string) => {
            const content = document.createElement('div')
            content.className = 'roadpulse-popup-content'
            const heading = document.createElement('strong')
            heading.textContent = title
            const description = document.createElement('span')
            description.textContent = detail
            content.append(heading, description)
            popupRef.current?.remove()
            popupRef.current = new maplibre.Popup({ closeButton: true, closeOnClick: true, offset: 12 })
              .setLngLat(coordinates)
              .setDOMContent(content)
              .addTo(map!)
          }
          const handleVehicleClick = (event: MapLayerMouseEvent) => {
            const properties = event.features?.[0]?.properties
            if (typeof properties?.vehicleKey !== 'string' || typeof properties.vehicleId !== 'string') return
            const vehicleKey = properties.vehicleKey
            const vehicleId = properties.vehicleId
            onSelectVehicleRef.current(vehicleKey)
            const sourceType = typeof properties.sourceType === 'string' ? properties.sourceType : 'unknown'
            const speed = typeof properties.speedKph === 'number'
              ? `${properties.speedKph.toFixed(1)} km/h`
              : undefined
            const timestamp = typeof properties.timestampMs === 'number' && Number.isFinite(properties.timestampMs)
              ? new Date(properties.timestampMs).toLocaleString()
              : undefined
            const sourceLabel = dataModeRef.current === 'test-replay'
              ? 'CONTROLLED TEST REPLAY'
              : properties.imported === true
                ? 'FILE IMPORT'
                : `${sourceType.toUpperCase()} PERSISTED`
            const detail = [
              sourceLabel,
              typeof properties.providerName === 'string' ? properties.providerName : undefined,
              speed,
              timestamp,
            ].filter(Boolean).join(' · ')
            showPopup(
              [event.lngLat.lng, event.lngLat.lat],
              vehicleId,
              detail,
            )
          }
          const handleEventClick = (event: MapLayerMouseEvent) => {
            const properties = event.features?.[0]?.properties
            if (!properties?.vehicleId) return
            onSelectVehicleRef.current(String(properties.vehicleId))
            showPopup(
              [event.lngLat.lng, event.lngLat.lat],
              `${String(properties.label)} · ${String(properties.severity)}`,
              `${String(properties.vehicleId)} · SIMULATED BEHAVIOUR EVENT`,
            )
          }
          const handleHazardClick = (event: MapLayerMouseEvent) => {
            const properties = event.features?.[0]?.properties
            if (typeof properties?.hazardId !== 'string') return
            const hazardId = properties.hazardId
            onSelectHazardRef.current(hazardId)
            const observedAt = typeof properties.observedAt === 'string'
              ? new Date(properties.observedAt).toLocaleString()
              : 'Unknown observation time'
            const details = [
              `${String(properties.severity).toUpperCase()} · ${String(properties.status).toUpperCase()}`,
              String(properties.category).replaceAll('_', ' '),
              typeof properties.details === 'string' && properties.details ? properties.details : undefined,
              observedAt,
              'Persisted operational record',
            ].filter(Boolean).join(' · ')
            showPopup([event.lngLat.lng, event.lngLat.lat], String(properties.title), details)
          }
          const handleGeofenceClick = (event: MapLayerMouseEvent) => {
            const properties = event.features?.[0]?.properties
            if (typeof properties?.name !== 'string') return
            const details = [
              String(properties.category).replaceAll('-', ' '),
              `${String(properties.severity).toUpperCase()} severity`,
              properties.restricted === true ? 'Route restriction' : undefined,
              typeof properties.speedLimitKph === 'number'
                ? `Speed limit ${properties.speedLimitKph} km/h`
                : undefined,
              'Persisted organization geofence',
            ].filter(Boolean).join(' · ')
            showPopup([event.lngLat.lng, event.lngLat.lat], properties.name, details)
          }
          map.on('click', 'roadpulse-vehicle-circles', handleVehicleClick)
          map.on('click', 'roadpulse-behavior-events', handleEventClick)
          map.on('click', 'roadpulse-hazards', handleHazardClick)
          map.on('click', 'roadpulse-geofences-fill', handleGeofenceClick)
          map.on('click', 'roadpulse-geofences-line', handleGeofenceClick)
          map.on('mouseenter', 'roadpulse-vehicle-circles', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'roadpulse-vehicle-circles', () => { if (map) map.getCanvas().style.cursor = '' })
          map.on('mouseenter', 'roadpulse-behavior-events', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'roadpulse-behavior-events', () => { if (map) map.getCanvas().style.cursor = '' })
          map.on('mouseenter', 'roadpulse-hazards', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'roadpulse-hazards', () => { if (map) map.getCanvas().style.cursor = '' })
          map.on('mouseenter', 'roadpulse-geofences-fill', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'roadpulse-geofences-fill', () => { if (map) map.getCanvas().style.cursor = '' })
          map.on('mouseenter', 'roadpulse-geofences-line', () => { if (map) map.getCanvas().style.cursor = 'pointer' })
          map.on('mouseleave', 'roadpulse-geofences-line', () => { if (map) map.getCanvas().style.cursor = '' })
          setMapReady(true)
        })
        map.on('error', (event) => {
          if (active && event.error && mapLoadedRef.current) {
            setMapWarning('Some map tiles or map resources could not be reached. The map remains available where tiles loaded.')
          }
        })
      } catch {
        if (active) setMapError('MapLibre could not start. Check the browser and retry the geographical map.')
      }
    }
    void initializeMap()
    return () => {
      active = false
      if (loadTimeout !== undefined) window.clearTimeout(loadTimeout)
      resizeObserver?.disconnect()
      popupRef.current?.remove()
      popupRef.current = undefined
      map?.remove()
      mapRef.current = undefined
      mapLoadedRef.current = false
    }
  }, [attempt, customStyleUrl])

  useEffect(() => {
    if (!mapReady || !mapRef.current) return
    const map = mapRef.current
    const vehicleSource = map.getSource('roadpulse-vehicles') as GeoJSONSource | undefined
    vehicleSource?.setData({
      type: 'FeatureCollection',
      features: vehicles.map((vehicle) => {
        const recentEvent = latestRelevantEventForPoint(events, vehicle)
        const markerSeverity = recentEvent?.severity ?? (vehicle.freshness === 'stale' ? 'medium' : 'normal')
        return {
          type: 'Feature' as const,
          properties: {
            vehicleKey: vehicle.key,
            vehicleId: vehicle.id,
            ...(vehicle.speedKph === undefined ? {} : { speedKph: vehicle.speedKph }),
            ...(vehicle.headingDegrees === undefined ? {} : { heading: vehicle.headingDegrees }),
            ...(vehicle.status === undefined ? {} : { status: vehicle.status }),
            sourceType: vehicle.sourceType,
            ...(vehicle.providerName ? { providerName: vehicle.providerName } : {}),
            ...(vehicle.imported === undefined ? {} : { imported: vehicle.imported }),
            ...(vehicle.testReplay === undefined ? {} : { testReplay: vehicle.testReplay }),
            ...(vehicle.freshness === undefined ? {} : { freshness: vehicle.freshness }),
            ...(vehicle.timestampMs === undefined ? {} : { timestampMs: vehicle.timestampMs }),
            severity: markerSeverity,
            selected: vehicle.key === selectedVehicleId,
            icon: markerSeverity === 'high'
              ? 'roadpulse-vehicle-critical'
              : markerSeverity === 'medium'
                ? 'roadpulse-vehicle-warning'
                : 'roadpulse-vehicle-normal',
          },
          geometry: { type: 'Point' as const, coordinates: [vehicle.longitude, vehicle.latitude] },
        }
      }),
    })
    const trafficSource = map.getSource('roadpulse-traffic') as GeoJSONSource | undefined
    trafficSource?.setData({
      type: 'FeatureCollection',
      features: trafficSegments
        .filter((segment) => segment.isCongested)
        .map((segment) => ({
          type: 'Feature' as const,
          properties: { severity: segment.severity, density: segment.densityVehiclesPerKm },
          geometry: { type: 'Point' as const, coordinates: [segment.center.longitude, segment.center.latitude] },
        })),
    })
    const eventSource = map.getSource('roadpulse-behavior-events') as GeoJSONSource | undefined
    eventSource?.setData({
      type: 'FeatureCollection',
      features: events.map((event) => ({
        type: 'Feature' as const,
        properties: {
          vehicleId: event.vehicleId,
          label: eventLabel(event.type),
          severity: event.severity,
          measuredValue: event.measuredValue,
          unit: event.unit,
        },
        geometry: { type: 'Point' as const, coordinates: [event.location.longitude, event.location.latitude] },
      })),
    })
    const hazardSource = map.getSource('roadpulse-hazards') as GeoJSONSource | undefined
    hazardSource?.setData({
      type: 'FeatureCollection',
      features: hazards.map((hazard) => ({
        type: 'Feature' as const,
        properties: {
          hazardId: hazard.id,
          title: hazard.title,
          category: hazard.category,
          severity: hazard.severity,
          status: hazard.status,
          sourceType: hazard.sourceType,
          details: hazard.details,
          observedAt: hazard.observedAt,
        },
        geometry: { type: 'Point' as const, coordinates: [hazard.longitude, hazard.latitude] },
      })),
    })
  }, [mapReady, vehicles, events, trafficSegments, selectedVehicleId, hazards])

  useEffect(() => {
    if (!mapReady || !mapRef.current) return
    const source = mapRef.current.getSource('roadpulse-geofences') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: geofences.map((geofence) => geofenceToFeature(
        geofence.id,
        geofence.geometry,
        {
          name: geofence.name,
          category: geofence.category,
          severity: geofence.severity,
          color: geofence.color,
          restricted: geofence.restricted,
          speedLimitKph: geofence.speedLimitKph ?? null,
        },
      )),
    })
  }, [geofences, mapReady])

  useEffect(() => {
    if (!mapReady || !mapRef.current) return
    const source = mapRef.current.getSource('roadpulse-selected-route') as GeoJSONSource | undefined
    if (dispatchRouteGeometry && typeof dispatchRouteGeometry === 'object' &&
        'type' in dispatchRouteGeometry && dispatchRouteGeometry.type === 'LineString' &&
        'coordinates' in dispatchRouteGeometry && Array.isArray(dispatchRouteGeometry.coordinates)) {
      source?.setData({
        type: 'Feature',
        properties: { source: 'ROADPULSE dispatch route' },
        geometry: dispatchRouteGeometry as {
          type: 'LineString'
          coordinates: [number, number][]
        },
      })
      return
    }
    const selected = vehiclesRef.current.find((vehicle) => vehicle.key === selectedVehicleId)
    const coordinates = selected?.routeId && layers.route ? routeCoordinates(selected.routeId) : []
    source?.setData(coordinates.length > 1
      ? {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: coordinates.map((point) => [point.longitude, point.latitude]) },
        }
      : { type: 'FeatureCollection', features: [] })
    if (selected && dataMode === 'demo') {
      mapRef.current?.easeTo({ center: [selected.longitude, selected.latitude], zoom: 14, duration: 450 })
    }
  }, [dataMode, mapReady, selectedVehicleId, layers.route, dispatchRouteGeometry])

  useEffect(() => {
    if (!mapReady || !mapRef.current || dataMode !== 'persisted') return
    const selected = vehicles.find((vehicle) => vehicle.key === selectedVehicleId)
    if (selected) {
      mapRef.current.easeTo({ center: [selected.longitude, selected.latitude], zoom: 14, duration: 350 })
    }
  }, [dataMode, mapReady, selectedVehicleId, vehicles])

  useEffect(() => {
    if (!mapReady || !mapRef.current) return
    const map = mapRef.current
    map.setLayoutProperty('roadpulse-traffic', 'visibility', layers.traffic ? 'visible' : 'none')
    map.setLayoutProperty('roadpulse-behavior-events', 'visibility', layers.events ? 'visible' : 'none')
    map.setLayoutProperty('roadpulse-selected-route', 'visibility', layers.route ? 'visible' : 'none')
    map.setLayoutProperty('roadpulse-hazards', 'visibility',
      dataMode === 'persisted' && layers.hazards ? 'visible' : 'none')
    map.setLayoutProperty('roadpulse-geofences-fill', 'visibility',
      dataMode !== 'demo' && layers.geofences ? 'visible' : 'none')
    map.setLayoutProperty('roadpulse-geofences-line', 'visibility',
      dataMode !== 'demo' && layers.geofences ? 'visible' : 'none')
  }, [layers, mapReady, dataMode])

  useEffect(() => {
    if (!mapReady || !mapRef.current || hasAutoFittedPositionsRef.current || vehicles.length === 0) return
    fitVehiclesInView(mapRef.current, vehicles)
    hasAutoFittedPositionsRef.current = true
  }, [dataMode, mapReady, vehicles])

  const retryMap = () => {
    setMapError(undefined)
    setMapWarning(undefined)
    setMapReady(false)
    setAttempt((value) => value + 1)
  }

  const fitVehicles = () => {
    if (mapRef.current) fitVehiclesInView(mapRef.current, vehicles)
  }

  const resetMapView = () => {
    if (!mapRef.current) return
    if (dataMode !== 'demo') {
      fitVehicles()
      return
    }
    mapRef.current.fitBounds([
      [CITY_BOUNDS.west, CITY_BOUNDS.south],
      [CITY_BOUNDS.east, CITY_BOUNDS.north],
    ], { padding: 45, duration: 450, maxZoom: 14 })
  }

  return (
    <div className={`maplibre-stage${customStyleUrl ? ' maplibre-stage--custom' : ' maplibre-stage--osm'}`}>
      <div className="maplibre-canvas" ref={containerRef} />
      {mapWarning && !mapError && <div className="map-warning" role="status">{mapWarning}</div>}
      {mapError && (
        <FallbackMap
          dataMode={dataMode}
          vehicles={vehicles}
          events={events}
          trafficSegments={trafficSegments}
          selectedVehicleId={selectedVehicleId}
          hazards={hazards}
          onSelectHazard={onSelectHazard}
          selectedRouteId={vehicles.find((vehicle) => vehicle.key === selectedVehicleId)?.routeId}
          onSelectVehicle={onSelectVehicle}
          setupMessage={dataMode === 'demo'
            ? `${mapError} Showing approximate route geometry as a temporary fallback.`
            : `${mapError} Telemetry remains available in the vehicle monitor; map positions are not shown on the schematic fallback.`}
        />
      )}
      {mapError && <button className="map-retry-button" onClick={retryMap} type="button">Retry geographical map</button>}
      {!mapReady && !mapError && <div className="map-loading"><span className="loading-spinner" /> Loading OpenStreetMap tiles…</div>}
      {!mapError && (
        <MapControls
          onZoomIn={() => mapRef.current?.zoomIn({ duration: 180 })}
          onZoomOut={() => mapRef.current?.zoomOut({ duration: 180 })}
          onFit={() => { void fitVehicles() }}
          onReset={resetMapView}
        />
      )}
      {!mapError && mapReady && (
        <MapLayerControls
          layers={layers}
          dataMode={dataMode}
          hazardCount={hazards.length}
          geofenceCount={geofences.length}
          hazardsAvailable={hazardsAvailable}
          geofencesAvailable={geofencesAvailable}
          onToggle={(layer) => setLayers((current) => ({ ...current, [layer]: !current[layer] }))}
        />
      )}
    </div>
  )
}

function emptyFeatureCollection() {
  return { type: 'FeatureCollection' as const, features: [] }
}

function createVehicleIcon(color: string): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D context is unavailable for vehicle icons.')
  context.beginPath()
  context.moveTo(16, 2)
  context.lineTo(28, 29)
  context.lineTo(16, 23)
  context.lineTo(4, 29)
  context.closePath()
  context.fillStyle = color
  context.strokeStyle = '#122019'
  context.lineWidth = 2
  context.fill()
  context.stroke()
  return context.getImageData(0, 0, 32, 32)
}

function fitVehiclesInView(map: MapLibreMap, vehicles: readonly MapVehiclePoint[]) {
  if (vehicles.length === 0) {
    map.fitBounds([[CITY_BOUNDS.west, CITY_BOUNDS.south], [CITY_BOUNDS.east, CITY_BOUNDS.north]], {
      padding: 45,
      duration: 450,
      maxZoom: 14,
    })
    return
  }
  const longitudes = vehicles.map((vehicle) => vehicle.longitude)
  const latitudes = vehicles.map((vehicle) => vehicle.latitude)
  map.fitBounds([
    [Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)],
  ], { padding: 50, duration: 450, maxZoom: 14 })
}

function MapLayerControls({
  layers,
  dataMode,
  hazardCount,
  geofenceCount,
  hazardsAvailable,
  geofencesAvailable,
  onToggle,
}: {
  layers: { traffic: boolean; events: boolean; route: boolean; hazards: boolean; geofences: boolean }
  dataMode: LiveMapMode
  hazardCount: number
  geofenceCount: number
  hazardsAvailable: boolean
  geofencesAvailable: boolean
  onToggle: (layer: keyof typeof layers) => void
}) {
  return (
    <div className="map-layer-controls" aria-label="Map layers">
      <span><Layers3 size={13} /> LAYERS</span>
      {dataMode === 'demo' ? <>
        <button aria-pressed={layers.traffic} onClick={() => onToggle('traffic')} type="button">Traffic</button>
        <button aria-pressed={layers.events} onClick={() => onToggle('events')} type="button">Behaviour events</button>
        <button aria-pressed={layers.route} onClick={() => onToggle('route')} type="button">Selected route</button>
        <button disabled title="Switch to persisted telemetry or test replay to view organization geofences." type="button">Organization geofences</button>
      </> : (
        <>
          <button aria-pressed={layers.hazards} disabled={!hazardsAvailable}
            onClick={() => onToggle('hazards')} type="button">
            {hazardsAvailable ? `Active hazards · ${hazardCount}` : 'Active hazards unavailable'}
          </button>
          <button aria-pressed={layers.geofences} disabled={!geofencesAvailable}
            onClick={() => onToggle('geofences')} title={geofencesAvailable ? undefined : 'Geofence records could not be loaded.'} type="button">
            {geofencesAvailable ? `Active geofences · ${geofenceCount}` : 'Active geofences unavailable'}
          </button>
        </>
      )}
    </div>
  )
}

function FallbackMap({
  dataMode,
  vehicles,
  events,
  trafficSegments,
  selectedVehicleId,
  hazards,
  onSelectHazard,
  selectedRouteId,
  onSelectVehicle,
  setupMessage,
}: {
  dataMode: LiveMapMode
  vehicles: readonly MapVehiclePoint[]
  events: readonly BehaviorEvent[]
  trafficSegments: readonly TrafficSegment[]
  selectedVehicleId: string | undefined
  hazards: readonly MapRoadHazard[]
  onSelectHazard: (hazardId: string) => void
  selectedRouteId: string | undefined
  onSelectVehicle: (vehicleId: string) => void
  setupMessage: string
}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const dragStart = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined)

  const project = (point: Coordinate) => ({
    x: (point.longitude - CITY_BOUNDS.west) / (CITY_BOUNDS.east - CITY_BOUNDS.west) * 100,
    y: (CITY_BOUNDS.north - point.latitude) / (CITY_BOUNDS.north - CITY_BOUNDS.south) * 100,
  })

  return (
    <div
      className="fallback-map"
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('button')) return
        dragStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!dragStart.current) return
        setPan({
          x: dragStart.current.panX + event.clientX - dragStart.current.x,
          y: dragStart.current.panY + event.clientY - dragStart.current.y,
        })
      }}
      onPointerUp={() => { dragStart.current = undefined }}
    >
      <div className="fallback-map-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        <svg className="fallback-map-roads" viewBox="0 0 1000 650" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id="fallback-grid" width="36" height="36" patternUnits="userSpaceOnUse">
              <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#39423e" strokeWidth="1" opacity=".45" />
            </pattern>
          </defs>
          <rect width="1000" height="650" fill="url(#fallback-grid)" />
          {dataMode === 'demo' && ROAD_ROUTES.map((route) => {
            const points = route.waypoints.map((point) => {
              const projected = project(point)
              return `${projected.x * 10},${projected.y * 6.5}`
            }).join(' ')
            return <polyline className={`fallback-road${route.id === selectedRouteId ? ' fallback-road--selected' : ''}`} key={route.id} points={points} />
          })}
        </svg>
        {dataMode === 'demo' && ROAD_ROUTES.map((route) => (
          <span className="fallback-route-label" key={route.id} style={{
            left: `${project(route.waypoints[0]).x}%`,
            top: `${project(route.waypoints[0]).y}%`,
          }}>{route.name}</span>
        ))}
        {dataMode === 'persisted' && hazards.map((hazard) => {
          const point = project(hazard)
          return (
            <button
              aria-label={`View ${hazard.severity} active hazard ${hazard.title}`}
              className={`fallback-hazard fallback-hazard--${hazard.severity}`}
              key={hazard.id}
              onClick={() => onSelectHazard(hazard.id)}
              style={{ left: `${point.x}%`, top: `${point.y}%` }}
              title={`${hazard.severity.toUpperCase()} · ${hazard.title} · ACTIVE PERSISTED HAZARD`}
              type="button"
            ><span /></button>
          )
        })}
        {dataMode === 'demo' && trafficSegments.filter((segment) => segment.isCongested).map((segment) => {
          const point = project(segment.center)
          return (
            <span
              aria-label={`${segment.severity} congestion on ${segment.routeId}`}
              className={`fallback-congestion fallback-congestion--${segment.severity}`}
              key={segment.id}
              style={{ left: `${point.x}%`, top: `${point.y}%`, borderColor: severityColor(segment.severity) }}
              title={`${segment.vehicleCount} vehicles · ${segment.averageSpeedKph} km/h average`}
            />
          )
        })}
        {dataMode === 'demo' && vehicles.map((vehicle) => {
          const point = project(vehicle)
          const event = latestRelevantEventForPoint(events, vehicle)
          return (
            <button
              aria-label={`Select vehicle ${vehicle.id}`}
              className={`fallback-vehicle${event?.severity === 'high' ? ' fallback-vehicle--critical' : event ? ' fallback-vehicle--warning' : ''}${selectedVehicleId === vehicle.key ? ' fallback-vehicle--selected' : ''}`}
              key={vehicle.key}
              onClick={() => onSelectVehicle(vehicle.key)}
              style={{ left: `${point.x}%`, top: `${point.y}%`, transform: `translate(-50%, -50%) rotate(${vehicle.headingDegrees ?? 0}deg)` }}
              title={`${vehicle.id}${vehicle.speedKph === undefined ? '' : ` · ${vehicle.speedKph} km/h`}`}
              type="button"
            ><span /></button>
          )
        })}
      </div>
      <div className="fallback-setup-message"><ShieldAlert size={14} />{setupMessage}</div>
      <MapControls
        onZoomIn={() => setZoom((value) => Math.min(2.6, value + 0.2))}
        onZoomOut={() => setZoom((value) => Math.max(0.7, value - 0.2))}
        onFit={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}
        onReset={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}
      />
    </div>
  )
}

function MapControls({
  onZoomIn,
  onZoomOut,
  onFit,
  onReset,
}: {
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
  onReset: () => void
}) {
  return (
    <div className="map-controls">
      <button aria-label="Zoom in" onClick={onZoomIn} type="button"><Plus size={16} /></button>
      <button aria-label="Zoom out" onClick={onZoomOut} type="button"><Minus size={16} /></button>
      <button aria-label="Fit all vehicles" onClick={onFit} type="button"><CarFront size={15} /></button>
      <button aria-label="Reset map view" onClick={onReset} type="button"><Crosshair size={15} /></button>
    </div>
  )
}

function VehicleRoster({
  vehicles,
  events,
  filter,
  onFilter,
  onSelect,
}: {
  vehicles: readonly VehicleTelemetry[]
  events: readonly BehaviorEvent[]
  filter: 'all' | 'moving' | 'events'
  onFilter: (filter: 'all' | 'moving' | 'events') => void
  onSelect: (vehicleId: string) => void
}) {
  return (
    <>
      <div className="roster-filters" role="group" aria-label="Filter vehicles">
        {(['all', 'moving', 'events'] as const).map((value) => (
          <button
            aria-pressed={filter === value}
            className={filter === value ? 'roster-filter--selected' : ''}
            key={value}
            onClick={() => onFilter(value)}
            type="button"
          >{value === 'all' ? 'All' : value === 'moving' ? 'Moving' : 'Events'}</button>
        ))}
      </div>
      <div className="vehicle-roster">
        {vehicles.length === 0
          ? <div className="roster-empty"><CircleAlert size={17} />No vehicles match this filter.</div>
          : vehicles.map((vehicle) => {
            const latestEvent = latestRelevantEvent(events, vehicle)
            return (
              <button
                className={`roster-row${latestEvent ? ` roster-row--${latestEvent.severity}` : ''}`}
                key={vehicle.id}
                onClick={() => onSelect(vehicle.id)}
                type="button"
              >
                <span className={`roster-vehicle-icon${latestEvent ? ` roster-vehicle-icon--${latestEvent.severity}` : ''}`}><CarFront size={15} /></span>
                <span className="roster-copy">
                  <strong>{vehicle.id}<small>{vehicle.type}</small></strong>
                  <span>{vehicle.speedKph.toFixed(0)} km/h <i /> {vehicle.status}</span>
                </span>
                {latestEvent
                  ? <span className={`roster-event-dot roster-event-dot--${latestEvent.severity}`} title={latestEvent.type} />
                  : <ChevronDown size={13} className="roster-chevron" />}
              </button>
            )
          })}
      </div>
      <div className="roster-footer">
        <span><span className="footer-status-dot" /> Generated telemetry</span>
        <span>{snapshotTimeLabel(vehicles[0]?.timestamp)}</span>
      </div>
    </>
  )
}

function VehicleDetails({
  vehicle,
  events,
  onClose,
}: {
  vehicle: VehicleTelemetry
  events: readonly BehaviorEvent[]
  onClose: () => void
}) {
  const route = ROAD_ROUTES.find((item) => item.id === vehicle.routeId)
  const latestEvent = events.reduce<BehaviorEvent | undefined>(
    (latest, event) => !latest || event.timestamp > latest.timestamp ? event : latest,
    undefined,
  )
  return (
    <div className="vehicle-details">
      <div className="vehicle-details-title">
        <div className="vehicle-details-avatar"><CarFront size={18} /></div>
        <div><strong>{vehicle.id}</strong><span>{vehicle.type} · {route?.name ?? vehicle.routeId}</span></div>
        <button aria-label="Close vehicle details" onClick={onClose} type="button"><X size={15} /></button>
      </div>
      <div className="vehicle-status-banner">
        <span className={`vehicle-status-dot vehicle-status-dot--${latestEvent?.severity ?? 'normal'}`} />
        {latestEvent ? `${latestEvent.severity} behaviour event` : `Vehicle ${vehicle.status}`}
        <span>SIMULATED</span>
      </div>
      <div className="vehicle-detail-grid">
        <Detail label="Speed" value={`${vehicle.speedKph.toFixed(1)} km/h`} />
        <Detail label="Heading" value={`${vehicle.headingDegrees.toFixed(0)}°`} />
        <Detail label="Latitude" value={vehicle.latitude.toFixed(5)} />
        <Detail label="Longitude" value={vehicle.longitude.toFixed(5)} />
        <Detail label="Route limit" value={`${vehicle.speedLimitKph} km/h`} />
        <Detail label="Vehicle state" value={vehicle.status} />
      </div>
      <div className="vehicle-events-heading">
        <strong>Behaviour events</strong>
        <span>{events.length}</span>
      </div>
      <div className="vehicle-event-list">
        {events.length
          ? [...events].reverse().slice(0, 5).map((event) => <EventRow event={event} key={event.id} />)
          : <p className="no-vehicle-events">No behaviour events detected for this vehicle.</p>}
      </div>
    </div>
  )
}

function PersistedVehicleRoster({
  vehicles,
  filter,
  onFilter,
  onSelect,
  lastSuccessfulUpdateAt,
  status,
  testReplay,
}: {
  vehicles: readonly LiveMapVehicleTelemetry[]
  filter: 'all' | 'stale'
  onFilter: (filter: 'all' | 'stale') => void
  onSelect: (vehicleId: string) => void
  lastSuccessfulUpdateAt: number | null
  status: 'loading' | 'ready' | 'error'
  testReplay: boolean
}) {
  return (
    <>
      <div className="roster-filters" role="group" aria-label="Filter persisted vehicles">
        {(['all', 'stale'] as const).map((value) => (
          <button
            aria-pressed={filter === value}
            className={filter === value ? 'roster-filter--selected' : ''}
            key={value}
            onClick={() => onFilter(value)}
            type="button"
          >{value === 'all' ? 'All' : 'Stale'}</button>
        ))}
      </div>
      <div className="vehicle-roster">
        {vehicles.length === 0
          ? (
            <div className="roster-empty">
              <CircleAlert size={17} />
              {status === 'loading'
                ? 'Loading organization vehicles…'
                : filter === 'stale'
                  ? 'No stale positions.'
                  : 'No registered vehicles are available.'}
            </div>
          )
          : vehicles.map(({ vehicle, observation, freshness }) => (
            <button
              className={`roster-row${freshness === 'stale' ? ' roster-row--stale' : ''}`}
              key={vehicle.id}
              onClick={() => onSelect(vehicle.id)}
              type="button"
            >
              <span className="roster-vehicle-icon"><CarFront size={15} /></span>
              <span className="roster-copy">
                <strong>
                  {vehicle.registrationNumber}
                  <small>{vehicle.displayName || vehicle.externalId}</small>
                </strong>
                <span>
                  {observation
                    ? `${observation.speedKph.toFixed(1)} km/h · ${freshness}${observation.provenance.qualityFlags.includes('imported') ? ' · file import' : ''}`
                    : testReplay ? 'No test replay record' : 'No persisted telemetry'}
                </span>
              </span>
              <span className={`telemetry-source-dot telemetry-source-dot--${freshness}`} title={freshness} />
            </button>
          ))}
      </div>
      <div className="roster-footer">
        <span><span className="footer-status-dot" /> {testReplay ? 'Controlled test replay' : 'GPS / telematics records'}</span>
        <span>{lastSuccessfulUpdateAt ? `Updated ${formatTime(lastSuccessfulUpdateAt)}` : 'No update yet'}</span>
      </div>
    </>
  )
}

function PersistedVehicleDetails({
  record,
  onClose,
}: {
  record: LiveMapVehicleTelemetry
  onClose: () => void
}) {
  const { vehicle, observation, freshness } = record
  const sourceType = observation?.provenance.sourceType
  const qualityFlags = observation?.provenance.qualityFlags ?? []
  const vehicleDescription = [
    vehicle.make,
    vehicle.model,
    vehicle.displayName,
  ].filter(Boolean).join(' · ') || vehicle.vehicleType || vehicle.externalId

  return (
    <div className="vehicle-details">
      <div className="vehicle-details-title">
        <div className="vehicle-details-avatar"><CarFront size={18} /></div>
        <div>
          <strong>{vehicle.registrationNumber}</strong>
          <span>{vehicleDescription} · {vehicle.externalId}</span>
        </div>
        <button aria-label="Close vehicle details" onClick={onClose} type="button"><X size={15} /></button>
      </div>
      <div className={`vehicle-status-banner vehicle-status-banner--${freshness}`}>
        <span className={`vehicle-status-dot${freshness === 'stale' ? ' vehicle-status-dot--medium' : ''}`} />
        {freshness === 'unavailable'
          ? 'No persisted telemetry'
          : record.observation?.provenance.simulation?.scenarioId === 'roadpulse-controlled-test-replay'
            ? `${freshness} test replay`
            : `${freshness} persisted telemetry`}
        {sourceType && <span>{record.observation?.provenance.simulation?.scenarioId === 'roadpulse-controlled-test-replay'
          ? 'TEST DATA'
          : record.observation?.provenance.qualityFlags.includes('imported')
            ? 'FILE IMPORT'
            : sourceType.toUpperCase()}</span>}
      </div>
      {observation ? (
        <>
          <div className="vehicle-detail-grid">
            <Detail label="Speed" value={`${observation.speedKph.toFixed(1)} km/h`} />
            {observation.headingDegrees !== undefined && (
              <Detail label="Heading" value={`${observation.headingDegrees.toFixed(0)}°`} />
            )}
            <Detail label="Latitude" value={observation.latitude.toFixed(6)} />
            <Detail label="Longitude" value={observation.longitude.toFixed(6)} />
            <Detail label="Last telemetry" value={formatDateTime(observation.eventTimestampMs)} />
            {observation.provenance.gpsAccuracyMeters !== undefined && (
              <Detail label="GPS accuracy" value={`${observation.provenance.gpsAccuracyMeters} m`} />
            )}
          </div>
          <div className="telemetry-detail-source">
            <strong>Data source</strong>
            <span>{observation.provenance.providerName} · {observation.provenance.sourceId}</span>
            <strong>Data quality</strong>
            <span>
              {qualityFlags.length
                ? qualityFlags.map(formatQualityFlag).join(', ')
                : 'No quality flags recorded'}
            </span>
            {record.delayMs !== null && record.delayMs > 0 && (
              <>
                <strong>Ingestion delay</strong>
                <span>{formatDuration(record.delayMs)} between event and storage</span>
              </>
            )}
          </div>
        </>
      ) : (
        <div className="persisted-no-telemetry" role="status">
          No valid persisted GPS or telematics observation is available for this registered vehicle.
        </div>
      )}
    </div>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="vehicle-detail"><span>{label}</span><strong>{value}</strong></div>
}

function EventRow({ event }: { event: BehaviorEvent }) {
  return (
    <article className="vehicle-event-row">
      <span className={`event-severity-icon event-severity-icon--${event.severity}`}><CircleAlert size={14} /></span>
      <div><strong>{eventLabel(event.type)}</strong><p>{event.explanation}</p><small>{new Date(event.timestamp).toLocaleTimeString()}</small></div>
      <span className="event-measured">{event.measuredValue} {event.unit}</span>
    </article>
  )
}

function latestRelevantEvent(
  events: readonly BehaviorEvent[],
  vehicle: VehicleTelemetry,
): BehaviorEvent | undefined {
  const relevant = [...events].reverse().find((event) =>
    event.vehicleId === vehicle.id && vehicle.timestamp - event.timestamp <= 60_000,
  )
  return relevant
}

function latestRelevantEventForPoint(
  events: readonly BehaviorEvent[],
  vehicle: MapVehiclePoint,
): BehaviorEvent | undefined {
  const timestampMs = vehicle.timestampMs
  if (vehicle.sourceType !== 'simulation' || timestampMs === undefined) return undefined
  return [...events].reverse().find((event) =>
    event.vehicleId === vehicle.id && timestampMs - event.timestamp <= 60_000,
  )
}

function eventLabel(type: BehaviorEvent['type']): string {
  return type.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ')
}

function formatTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDateTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString()
}

function formatQualityFlag(flag: string): string {
  return flag.replaceAll('-', ' ')
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${durationMs} ms`
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)} s`
  return `${(durationMs / 60_000).toFixed(1)} min`
}

function snapshotTimeLabel(timestamp: number | undefined): string {
  return timestamp ? new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'
}

function severityColor(severity: CongestionSeverity): string {
  return severity === 'heavy' ? '#ef795f' : severity === 'moderate' ? '#e5ad60' : '#87979a'
}
