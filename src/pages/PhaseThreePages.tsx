import { useState } from 'react'
import { Activity, AlertTriangle, CirclePlus, MapPin, Pencil, Shield, Trash2 } from 'lucide-react'
import { IntelligenceMap } from '../components/IntelligenceMap'
import type {
  Coordinate,
  GeofenceEvent,
  GeofenceZone,
  HazardAnalysis,
  HazardCluster,
  MobilityAlertHistoryItem,
  SimulationSnapshot,
  ZoneCategory,
  ZoneSeverity,
} from '../types/mobility'
import './PhaseThreePages.css'

const ZONE_CATEGORIES: ZoneCategory[] = [
  'dangerous-road',
  'restricted-area',
  'school-zone',
  'emergency-zone',
  'custom',
]
const ZONE_SEVERITIES: ZoneSeverity[] = ['low', 'medium', 'high', 'critical']

type GeofencingPageProps = {
  zones: readonly GeofenceZone[]
  events: readonly GeofenceEvent[]
  hazards: readonly HazardCluster[]
  onCreateZone: (zone: Omit<GeofenceZone, 'id'> & { id?: string }) => GeofenceZone
  onUpdateZone: (zoneId: string, updates: Partial<Omit<GeofenceZone, 'id'>>) => GeofenceZone
  onDeleteZone: (zoneId: string) => boolean
  onSetZoneEnabled: (zoneId: string, enabled: boolean) => GeofenceZone
}

export function SimulatedGeofencingPage({
  zones,
  events,
  hazards,
  onCreateZone,
  onUpdateZone,
  onDeleteZone,
  onSetZoneEnabled,
}: GeofencingPageProps) {
  const [selectedZoneId, setSelectedZoneId] = useState<string>()
  const [editingZoneId, setEditingZoneId] = useState<string>()
  const [name, setName] = useState('')
  const [category, setCategory] = useState<ZoneCategory>('custom')
  const [severity, setSeverity] = useState<ZoneSeverity>('medium')
  const [geometryType, setGeometryType] = useState<'circle' | 'polygon'>('circle')
  const [center, setCenter] = useState<Coordinate>()
  const [radius, setRadius] = useState('150')
  const [speedLimit, setSpeedLimit] = useState('')
  const [vertices, setVertices] = useState<Coordinate[]>([])
  const [drawing, setDrawing] = useState(false)
  const [error, setError] = useState<string>()
  const selectedZone = zones.find((zone) => zone.id === selectedZoneId)
  const selectZoneFromMap = (zoneId: string) => {
    const zone = zones.find((item) => item.id === zoneId)
    if (zone) selectZone(zone)
  }

  const startNewZone = () => {
    setEditingZoneId(undefined)
    setSelectedZoneId(undefined)
    setName('')
    setCategory('custom')
    setSeverity('medium')
    setGeometryType('circle')
    setCenter(undefined)
    setRadius('150')
    setSpeedLimit('')
    setVertices([])
    setError(undefined)
  }

  const selectZone = (zone: GeofenceZone) => {
    setSelectedZoneId(zone.id)
    setEditingZoneId(zone.id)
    setName(zone.name)
    setCategory(zone.category)
    setSeverity(zone.severity)
    setGeometryType(zone.geometry.type)
    setCenter(zone.geometry.type === 'circle' ? zone.geometry.center : undefined)
    setRadius(zone.geometry.type === 'circle' ? String(zone.geometry.radiusMeters) : '150')
    setSpeedLimit(zone.speedLimitKph === undefined ? '' : String(zone.speedLimitKph))
    setVertices(zone.geometry.type === 'polygon' ? [...zone.geometry.coordinates] : [])
    setError(undefined)
  }

  const mapClick = (coordinate: Coordinate) => {
    if (geometryType === 'circle') setCenter(coordinate)
    else setVertices((points) => [...points, coordinate])
  }

  const saveZone = () => {
    setError(undefined)
    try {
      const geometry = geometryType === 'circle'
        ? {
            type: 'circle' as const,
            center: center ?? { latitude: Number.NaN, longitude: Number.NaN },
            radiusMeters: Number(radius),
          }
        : { type: 'polygon' as const, coordinates: vertices }
      const draft = {
        name: name.trim(),
        category,
        geometry,
        severity,
        enabled: selectedZone?.enabled ?? true,
        speedLimitKph: speedLimit.trim() ? Number(speedLimit) : undefined,
      }
      const saved = editingZoneId
        ? onUpdateZone(editingZoneId, draft)
        : onCreateZone(draft)
      setSelectedZoneId(saved.id)
      setEditingZoneId(saved.id)
      setDrawing(false)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save this geofence.')
    }
  }

  const deleteSelectedZone = () => {
    if (!editingZoneId) return
    try {
      onDeleteZone(editingZoneId)
      startNewZone()
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this geofence.')
    }
  }

  const canSave = name.trim().length > 0 &&
    (geometryType === 'circle' ? Boolean(center) && Number(radius) > 0 : vertices.length >= 3)

  return (
    <section className="phase-three-page">
      <PageHeading
        overline="SIMULATED TELEMETRY · SANDBOX ZONE MONITORING"
        title="Smart geofencing"
        subtitle="Define and manage monitored areas. Entry, exit, dwell, restricted-entry, and speed-limit events are evaluated against the shared simulated vehicle stream."
        count={`${zones.length} zones · ${events.length} zone events`}
      />
      <div className="geofence-workspace">
        <div className="geofence-map-column">
          <IntelligenceMap
            zones={zones}
            hazards={hazards}
            clickMode={drawing}
            selectedZoneId={selectedZoneId}
            onMapClick={mapClick}
            onSelectZone={selectZoneFromMap}
          />
          <div className="phase-three-map-note">
            <MapPin size={14} /> {drawing
              ? geometryType === 'circle'
                ? 'Click the map to place the zone center.'
                : `Click the map to add polygon vertices (${vertices.length} placed).`
              : 'Map positions and vehicle interactions use simulated data only.'}
          </div>
          <div className="phase-three-list-heading"><h3>Zone event history</h3><span>Latest 30</span></div>
          <div className="geofence-event-list">
            {events.length
              ? [...events].reverse().slice(0, 30).map((event) => <GeofenceEventRow event={event} key={event.id} />)
              : <EmptyState title="No zone events yet" detail="Create and enable a zone. Events appear when simulated vehicles cross its boundary or rules." />}
          </div>
        </div>
        <aside className="geofence-editor-panel">
          <div className="phase-three-list-heading">
            <h3>Geofence zones</h3>
            <button className="phase-three-button phase-three-button--quiet" onClick={startNewZone} type="button"><CirclePlus size={14} /> New zone</button>
          </div>
          <div className="zone-list">
            {zones.length
              ? zones.map((zone) => (
                <article className={`zone-card${zone.id === selectedZoneId ? ' zone-card--selected' : ''}`} key={zone.id}>
                  <button className="zone-card-main" onClick={() => selectZone(zone)} type="button">
                    <span className="zone-card-icon"><Shield size={15} /></span>
                    <span><strong>{zone.name}</strong><small>{categoryTitle(zone.category)} · {zone.geometry.type}</small></span>
                  </button>
                  <label className="zone-enabled-control">
                    <input
                      aria-label={`${zone.enabled ? 'Disable' : 'Enable'} ${zone.name}`}
                      checked={zone.enabled}
                      onChange={(event) => onSetZoneEnabled(zone.id, event.target.checked)}
                      type="checkbox"
                    />
                    <span>{zone.enabled ? 'Active' : 'Paused'}</span>
                  </label>
                </article>
              ))
              : <EmptyState title="No zones configured" detail="Create your first circle or polygon zone. No locations are pre-seeded." />}
          </div>
          <div className="zone-form">
            <div className="phase-three-list-heading">
              <h3>{editingZoneId ? 'Edit zone' : 'Create zone'}</h3>
              {editingZoneId && <button className="phase-three-icon-button" aria-label="Delete selected zone" onClick={deleteSelectedZone} type="button"><Trash2 size={15} /></button>}
            </div>
            <label>Zone name
              <input maxLength={100} onChange={(event) => setName(event.target.value)} placeholder="e.g. Market Street school zone" value={name} />
            </label>
            <div className="phase-three-form-row">
              <label>Category
                <select onChange={(event) => setCategory(event.target.value as ZoneCategory)} value={category}>
                  {ZONE_CATEGORIES.map((item) => <option key={item} value={item}>{categoryTitle(item)}</option>)}
                </select>
              </label>
              <label>Severity
                <select onChange={(event) => setSeverity(event.target.value as ZoneSeverity)} value={severity}>
                  {ZONE_SEVERITIES.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
            </div>
            <label>Geometry
              <select
                onChange={(event) => {
                  setGeometryType(event.target.value as 'circle' | 'polygon')
                  setCenter(undefined)
                  setVertices([])
                  setDrawing(false)
                }}
                value={geometryType}
              >
                <option value="circle">Circle</option>
                <option value="polygon">Polygon</option>
              </select>
            </label>
            {geometryType === 'circle'
              ? <label>Radius (meters)
                <input min="1" max="100000" onChange={(event) => setRadius(event.target.value)} type="number" value={radius} />
              </label>
              : <div className="polygon-point-count">{vertices.length} polygon vertices <span>{vertices.length < 3 ? '· at least 3 required' : '· ready to save'}</span></div>}
            <label>Zone speed limit (km/h) <span className="optional-label">optional</span>
              <input min="0" max="300" onChange={(event) => setSpeedLimit(event.target.value)} placeholder="No limit" type="number" value={speedLimit} />
            </label>
            {(center || vertices.length > 0) && (
              <p className="phase-three-coordinate-note">
                {geometryType === 'circle' && center
                  ? `Center ${center.latitude.toFixed(5)}, ${center.longitude.toFixed(5)}`
                  : `${vertices.length} coordinates selected`}
              </p>
            )}
            <div className="zone-form-actions">
              <button
                className="phase-three-button phase-three-button--quiet"
                onClick={() => {
                  if (geometryType === 'polygon' && !drawing) setVertices([])
                  setDrawing((value) => !value)
                }}
                type="button"
              >
                <MapPin size={14} /> {drawing ? 'Stop drawing' : geometryType === 'circle' ? 'Place on map' : 'Draw polygon'}
              </button>
              {geometryType === 'polygon' && drawing && (
                <button className="phase-three-button phase-three-button--quiet" onClick={() => setDrawing(false)} type="button">Finish</button>
              )}
              <button className="phase-three-button phase-three-button--primary" disabled={!canSave} onClick={saveZone} type="button">
                <Pencil size={14} /> {editingZoneId ? 'Save changes' : 'Create zone'}
              </button>
            </div>
            {error && <p className="phase-three-error" role="alert">{error}</p>}
          </div>
        </aside>
      </div>
    </section>
  )
}

export function HazardIntelligencePage({ analysis, snapshot }: { analysis: HazardAnalysis; snapshot: SimulationSnapshot }) {
  return (
    <section className="phase-three-page">
      <PageHeading
        overline="EXPLAINABLE MULTI-VEHICLE CORRELATION"
        title="Hazard intelligence"
        subtitle="Clusters are rule-based patterns from simulated observations. Every cluster remains possible or suspected until independently verified; scores are operational heuristics, not probabilities."
        count={`${analysis.clusters.length} active patterns`}
      />
      <div className="hazard-map-and-list">
        <IntelligenceMap zones={[]} hazards={analysis.clusters} />
        <div className="hazard-cluster-list">
          {analysis.clusters.length
            ? analysis.clusters.map((cluster) => <HazardClusterCard cluster={cluster} key={cluster.id} />)
            : <EmptyState title="No correlated hazard patterns" detail={`No qualifying multi-vehicle pattern is present in the current ${snapshot.vehicles.length}-vehicle simulated scenario. Isolated events are not elevated to hazards.`} />}
          <section className="approach-warning-panel">
            <div className="phase-three-list-heading"><h3>Approaching vehicle warnings</h3><span>{analysis.approachWarnings.length} in session</span></div>
            {analysis.approachWarnings.length
              ? [...analysis.approachWarnings].reverse().slice(0, 20).map((warning) => (
                <article className="approach-warning-row" key={warning.id}>
                  <span className={`event-table-severity event-table-severity--${warning.severity === 'critical' ? 'high' : warning.severity}`}>{warning.riskCategory}</span>
                  <span><strong>{warning.vehicleId} · {warning.distanceMeters} m</strong><small>{warning.reason}</small></span>
                  <time>{new Date(warning.timestamp).toLocaleTimeString()}</time>
                </article>
              ))
              : <p>No approaching simulated vehicles meet the distance and heading thresholds.</p>}
          </section>
        </div>
      </div>
    </section>
  )
}

export function RiskMonitoringPage({ analysis }: { analysis: HazardAnalysis }) {
  return (
    <section className="phase-three-page">
      <PageHeading
        overline="TRANSPARENT WEIGHTED SCORING"
        title="Risk monitoring"
        subtitle="Risk scores summarize observed evidence using configurable weighted factors. They are not validated probabilities or forecasts."
        count={`${analysis.clusters.length} scored patterns`}
      />
      <div className="risk-card-list">
        {analysis.clusters.length
          ? analysis.clusters.map((cluster) => (
            <article className="risk-card" key={cluster.id}>
              <div className="risk-card-summary">
                <span className={`risk-score risk-score--${cluster.riskCategory}`}>{cluster.riskScore}<small>/100</small></span>
                <div><span className={`phase-three-status phase-three-status--${cluster.status}`}>{cluster.status}</span><h3>{cluster.riskCategory} heuristic risk</h3><p>{cluster.independentVehicleCount} vehicles · {cluster.evidenceCount} evidence items · {cluster.confidence} confidence</p></div>
              </div>
              <RiskFactorList cluster={cluster} />
              <p className="risk-explanation">{cluster.explanation}</p>
            </article>
          ))
          : <EmptyState title="No risk patterns to score" detail="A score is only produced after multiple independent vehicles and repeated evidence meet the correlation thresholds." />}
      </div>
    </section>
  )
}

export function AlertHistoryPage({ items }: { items: readonly MobilityAlertHistoryItem[] }) {
  const [filter, setFilter] = useState('all')
  const filtered = items.filter((item) => filter === 'all' || item.category === filter)
  return (
    <section className="phase-three-page">
      <PageHeading
        overline="SESSION-LOCAL SIMULATED RECORD"
        title="Alert history"
        subtitle="A deduplicated record of behavior rules, traffic transitions, geofence events, correlated hazard patterns, and approach warnings."
        count={`${filtered.length} of ${items.length} alerts`}
      />
      <div className="alert-history-toolbar">
        <label>Filter by category
          <select onChange={(event) => setFilter(event.target.value)} value={filter}>
            <option value="all">All categories</option>
            <option value="behaviour">Driver behaviour</option>
            <option value="traffic">Traffic</option>
            <option value="geofence">Geofencing</option>
            <option value="hazard">Hazard intelligence</option>
          </select>
        </label>
        <span>SIMULATED DATA · local to this session</span>
      </div>
      <div className="alert-history-list">
        {filtered.length
          ? filtered.map((item) => (
            <article className="alert-history-item" key={item.id}>
              <span className={`alert-history-icon alert-history-icon--${item.severity}`}><AlertTriangle size={15} /></span>
              <div className="alert-history-copy"><strong>{titleCase(item.title)}</strong><small>{item.detail}</small><span>{item.category} {item.vehicleIds.length ? `· ${item.vehicleIds.join(', ')}` : ''}</span></div>
              <time dateTime={new Date(item.timestamp).toISOString()}>{new Date(item.timestamp).toLocaleString()}</time>
            </article>
          ))
          : <EmptyState title="No alerts in this category" detail="New simulated detections and analysis records will appear here as the shared engine runs." />}
      </div>
    </section>
  )
}

function PageHeading({ overline, title, subtitle, count }: { overline: string; title: string; subtitle: string; count: string }) {
  return (
    <div className="phase-three-heading">
      <div><span>{overline}</span><h2>{title}</h2><p>{subtitle}</p></div>
      <strong><Activity size={14} /> {count}</strong>
    </div>
  )
}

function HazardClusterCard({ cluster }: { cluster: HazardCluster }) {
  return (
    <article className="hazard-cluster-card">
      <div className="hazard-card-title">
        <span className={`phase-three-status phase-three-status--${cluster.status}`}>{cluster.status}</span>
        <strong>{cluster.riskCategory} heuristic risk</strong>
        <span className="hazard-card-score">{cluster.riskScore}/100</span>
      </div>
      <p>{cluster.explanation}</p>
      <div className="hazard-card-facts">
        <span>{cluster.independentVehicleCount} vehicles</span><span>{cluster.evidenceCount} observations</span><span>{cluster.confidence} confidence</span>
      </div>
      <small className="hazard-card-location">{cluster.center.latitude.toFixed(5)}, {cluster.center.longitude.toFixed(5)} · {cluster.radiusMeters} m spread</small>
      <div className="hazard-evidence-list">
        {cluster.evidence.map((evidence) => (
          <div className="hazard-evidence-row" key={evidence.id}>
            <span className={`evidence-dot evidence-dot--${evidence.severity}`} />
            <span><strong>{titleCase(evidence.type.replace(/-/g, ' '))}</strong><small>{evidence.vehicleId} · {evidence.source === 'traffic-analysis' ? 'traffic analysis' : 'threshold rule'}</small></span>
            <time>{new Date(evidence.timestamp).toLocaleTimeString()}</time>
          </div>
        ))}
      </div>
    </article>
  )
}

function RiskFactorList({ cluster }: { cluster: HazardCluster }) {
  const labels: [keyof HazardCluster['riskFactors'], string][] = [
    ['independentVehicles', 'Independent vehicles'],
    ['evidenceVolume', 'Evidence volume'],
    ['severity', 'Observed severity'],
    ['evidenceDiversity', 'Evidence diversity'],
    ['geographicConcentration', 'Geographic concentration'],
    ['timeConsistency', 'Time consistency'],
    ['dataQuality', 'Data quality'],
  ]
  return (
    <div className="risk-factor-list">
      {labels.map(([key, label]) => (
        <div className="risk-factor" key={key}>
          <span>{label}</span><div><i style={{ width: `${cluster.riskFactors[key]}%` }} /></div><strong>{cluster.riskFactors[key]}</strong>
        </div>
      ))}
    </div>
  )
}

function GeofenceEventRow({ event }: { event: GeofenceEvent }) {
  return (
    <article className="geofence-event-row">
      <span className={`event-table-severity event-table-severity--${event.severity === 'critical' ? 'high' : event.severity}`}>{event.type.replace(/-/g, ' ')}</span>
      <span><strong>{event.zoneName}</strong><small>{event.vehicleId} · {event.explanation}</small></span>
      <time>{new Date(event.timestamp).toLocaleTimeString()}</time>
    </article>
  )
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="phase-three-empty"><AlertTriangle size={19} /><strong>{title}</strong><span>{detail}</span></div>
}

function categoryTitle(category: ZoneCategory): string {
  return category.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ')
}

function titleCase(value: string): string {
  return value.split(' ').map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' ')
}
