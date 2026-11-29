import { Activity, CarFront, ChevronRight, CircleAlert, HeartPulse, MapPin, RefreshCw, TriangleAlert, WifiOff, Waves, type LucideIcon } from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CITY_BOUNDS, ROAD_ROUTES } from '../engine/routes'
import type {
  BehaviorEvent,
  SimulationSnapshot,
} from '../types/mobility'
import type { VehicleHealthAssessmentRecord } from '../health/vehicleHealthService'

export type MetricCardData = {
  label: string
  value: string
  detail: string
  icon: 'vehicles' | 'moving' | 'events' | 'traffic' | 'offline'
  tone: string
  source: string
}

const metricIcons: Record<MetricCardData['icon'], LucideIcon> = {
  vehicles: CarFront,
  moving: Activity,
  events: TriangleAlert,
  traffic: Waves,
  offline: WifiOff,
}

export function MetricCard({ metric, index }: { metric: MetricCardData; index: number }) {
  const Icon = metricIcons[metric.icon]
  return (
    <article className={`metric-card metric-card--${metric.tone}`} style={{ animationDelay: `${index * 55}ms` }}>
      <div className="metric-top">
        <div className="metric-label">{metric.label}</div>
        <span className="metric-icon"><Icon size={18} strokeWidth={1.8} /></span>
      </div>
      <div className="metric-value">{metric.value}</div>
      <div className="metric-bottom">
        <span className={`metric-change metric-change--${metric.tone}`}>{metric.source}</span>
        <span className="metric-detail">{metric.detail}</span>
      </div>
    </article>
  )
}

function MapPanel({
  snapshot,
  onNavigate,
}: {
  snapshot: SimulationSnapshot
  onNavigate: (page: string) => void
}) {
  const project = (latitude: number, longitude: number) => ({
    x: (longitude - CITY_BOUNDS.west) / (CITY_BOUNDS.east - CITY_BOUNDS.west) * 1000,
    y: (CITY_BOUNDS.north - latitude) / (CITY_BOUNDS.north - CITY_BOUNDS.south) * 560,
  })
  const eventVehicleIds = new Set(snapshot.events
    .filter((event) => snapshot.simulatedAt - event.timestamp <= 60_000)
    .map((event) => event.vehicleId))

  return (
    <section className="panel map-panel">
      <div className="panel-heading">
        <div>
          <div className="panel-title-row"><h3>Demo route map</h3><span className="panel-demo-tag">SIMULATED</span></div>
          <p>Predefined Metro City routes <span className="muted-separator">·</span> {snapshot.tick.toLocaleString()} ticks</p>
        </div>
        <button className="panel-action" onClick={() => onNavigate('Live Mobility Map')} type="button">Open live map <ChevronRight size={14} /></button>
      </div>
      <div className="map-canvas dashboard-map" role="img" aria-label={`${snapshot.vehicles.length} simulated vehicles moving on predefined routes`}>
        <svg className="dashboard-route-svg" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id="dashboardMapGrid" width="38" height="38" patternUnits="userSpaceOnUse">
              <path d="M 38 0 L 0 0 0 38" fill="none" stroke="#424c46" strokeWidth="1" opacity=".45" />
            </pattern>
          </defs>
          <rect width="1000" height="560" fill="url(#dashboardMapGrid)" />
          {ROAD_ROUTES.map((route) => {
            const points = route.waypoints.map((point) => {
              const projected = project(point.latitude, point.longitude)
              return `${projected.x},${projected.y}`
            }).join(' ')
            return <polyline className="dashboard-route-line" key={route.id} points={points} />
          })}
          {snapshot.traffic.segments.filter((segment) => segment.isCongested).map((segment) => {
            const center = project(segment.center.latitude, segment.center.longitude)
            return <circle className={`dashboard-traffic-ring dashboard-traffic-ring--${segment.severity}`} cx={center.x} cy={center.y} key={segment.id} r={30 + Math.min(segment.vehicleCount * 2, 20)} />
          })}
          {snapshot.vehicles.map((vehicle) => {
            const point = project(vehicle.latitude, vehicle.longitude)
            const warning = eventVehicleIds.has(vehicle.id)
            return <g className={warning ? 'dashboard-vehicle dashboard-vehicle--warning' : 'dashboard-vehicle'} key={vehicle.id}>
              <circle cx={point.x} cy={point.y} r="5" />
              <path d={`M ${point.x} ${point.y - 3} l 2.4 -4 l 2.4 4 z`} transform={`rotate(${vehicle.headingDegrees} ${point.x} ${point.y})`} />
            </g>
          })}
        </svg>
        <div className="map-label map-label--top">NORTH DISTRICT</div>
        <div className="map-label map-label--middle">CENTRAL</div>
        <div className="map-label map-label--bottom">WATERFRONT</div>
        <div className="map-legend"><span><i className="legend-vehicle" />Moving vehicles</span><span><i className="legend-zone" />Congestion</span></div>
        <div className="map-preview-note"><MapPin size={12} /> Live map opens with interactive controls</div>
      </div>
      <div className="map-summary">
        <div><span className="map-summary-icon"><CarFront size={16} /></span><span><strong>{snapshot.vehicles.length}</strong><small>demo vehicles</small></span></div>
        <div><span className="map-summary-icon map-summary-icon--orange"><Activity size={16} /></span><span><strong>{snapshot.vehicles.filter((vehicle) => vehicle.status === 'moving').length}</strong><small>simulated moving</small></span></div>
        <div><span className="map-summary-icon map-summary-icon--red"><Waves size={16} /></span><span><strong>{snapshot.traffic.congestedSegmentCount}</strong><small>demo congestion</small></span></div>
      </div>
    </section>
  )
}

function TrafficTrend({ snapshot }: { snapshot: SimulationSnapshot }) {
  const firstTimestamp = snapshot.trafficHistory[0]?.timestamp ?? 0
  const data = snapshot.trafficHistory.map((point, index) => ({
    ...point,
    label: index === 0 ? 'start' : `${Math.round((point.timestamp - firstTimestamp) / 1000)}s`,
  }))
  const current = snapshot.trafficHistory.at(-1)
  const delta = current ? current.averageSpeedKph - current.baselineSpeedKph : 0
  return (
    <section className="panel chart-panel">
      <div className="panel-heading">
        <div>
          <div className="panel-title-row"><h3>Demo traffic trend</h3><span className="chart-indicator"><i /> SIMULATED</span></div>
          <p>Average speed compared with the demo route baseline</p>
        </div>
        <span className={`traffic-status-pill traffic-status-pill--${snapshot.traffic.status}`}>
          {trafficLabel(snapshot.traffic.status)}
        </span>
      </div>
      <div className="chart-key"><span><i className="key-traffic" />Observed average</span><span><i className="key-average" />Route baseline</span></div>
      <div className="chart-wrap">
        {data.length > 1
          ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} margin={{ top: 8, right: 4, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="trafficFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f28a42" stopOpacity={0.19} />
                    <stop offset="95%" stopColor="#f28a42" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#26282d" strokeDasharray="3 5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#70747c', fontSize: 9 }} interval="preserveStartEnd" dy={8} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#70747c', fontSize: 9 }} domain={[0, 90]} ticks={[0, 30, 60, 90]} />
                <Tooltip
                  contentStyle={{ background: '#17191d', border: '1px solid #303238', borderRadius: 8, fontSize: 10 }}
                  labelStyle={{ color: '#b7bac1', marginBottom: 4 }}
                  formatter={(value, name) => [`${value} km/h`, name === 'averageSpeedKph' ? 'Observed average' : 'Route baseline']}
                />
                <Area type="monotone" dataKey="baselineSpeedKph" name="baselineSpeedKph" stroke="#62666e" strokeWidth={1.5} strokeDasharray="4 4" fill="transparent" />
                <Area type="monotone" dataKey="averageSpeedKph" name="averageSpeedKph" stroke="#ee8a45" strokeWidth={2} fill="url(#trafficFill)" activeDot={{ r: 4, fill: '#ee8a45', stroke: '#17191d', strokeWidth: 2 }} />
              </AreaChart>
            </ResponsiveContainer>
          )
          : <div className="chart-empty">Waiting for the first telemetry interval…</div>}
      </div>
      <div className="chart-insight">
        <Activity size={14} />
        <span>Avg. speed <strong>{current?.averageSpeedKph.toFixed(1) ?? '—'} km/h</strong></span>
        <span>Baseline <strong>{current?.baselineSpeedKph.toFixed(1) ?? '—'} km/h</strong></span>
        <span className="insight-disclaimer">{delta < 0 ? `${Math.abs(delta).toFixed(1)} below` : `${delta.toFixed(1)} above`}</span>
      </div>
    </section>
  )
}

function RecentEvents({ snapshot, onNavigate }: { snapshot: SimulationSnapshot; onNavigate: (page: string) => void }) {
  const recentEvents = [...snapshot.events].reverse().slice(0, 4)
  return (
    <section className="panel alerts-panel">
      <div className="panel-heading">
        <div>
          <div className="panel-title-row"><h3>Recent demo alerts</h3><span className="alert-count">{snapshot.events.length}</span></div>
          <p>Threshold events from simulated vehicle activity</p>
        </div>
        <button className="panel-action" onClick={() => onNavigate('Driver Behaviour')} type="button">Event details <ChevronRight size={14} /></button>
      </div>
      {recentEvents.length
        ? (
          <div className="alert-list">
            {recentEvents.map((event) => (
              <article className="alert-item" key={event.id}>
                <span className={`alert-icon alert-icon--${event.severity}`}><EventIcon type={event.type} /></span>
                <div className="alert-copy">
                  <div className="alert-title-row">
                    <strong>{eventLabel(event.type)}</strong>
                    <span className={`severity severity--${event.severity}`}>{event.severity}</span>
                  </div>
                  <span className="alert-area"><CarFront size={11} />{event.vehicleId} <i /> {event.location.latitude.toFixed(4)}, {event.location.longitude.toFixed(4)}</span>
                </div>
                <span className="alert-time">{formatAge(snapshot.simulatedAt - event.timestamp)}</span>
              </article>
            ))}
          </div>
        )
        : <div className="events-empty"><span><CircleAlert size={16} /></span><div><strong>No behaviour events yet</strong><small>Events appear when simulated driving crosses a configured threshold.</small></div></div>}
      <div className="alerts-footer">
        <span><span className="alert-live-dot" /> Demo activity only</span>
        <span>NOT LIVE</span>
      </div>
    </section>
  )
}

export function DashboardPanels({
  snapshot,
  health,
  onNavigate,
  onRetryHealth,
}: {
  snapshot: SimulationSnapshot
  health: {
    status: 'ready' | 'error'
    vehicleCount: number
    assessments: readonly VehicleHealthAssessmentRecord[]
    error: string | null
  } | null
  onNavigate: (page: string) => void
  onRetryHealth: () => void
}) {
  return (
    <div className="dashboard-panels">
      <div className="dashboard-primary-grid">
        <MapPanel snapshot={snapshot} onNavigate={onNavigate} />
        <div className="dashboard-side-stack">
          <FleetHealthSummary health={health} onNavigate={onNavigate} onRetry={onRetryHealth} />
          <RecentEvents snapshot={snapshot} onNavigate={onNavigate} />
        </div>
      </div>
      <TrafficTrend snapshot={snapshot} />
    </div>
  )
}

function FleetHealthSummary({
  health,
  onNavigate,
  onRetry,
}: {
  health: {
    status: 'ready' | 'error'
    vehicleCount: number
    assessments: readonly VehicleHealthAssessmentRecord[]
    error: string | null
  } | null
  onNavigate: (page: string) => void
  onRetry: () => void
}) {
  const scored = health?.assessments.filter((record) => record.assessment.score !== null) ?? []
  const average = scored.length > 0
    ? Math.round(scored.reduce((sum, record) => sum + (record.assessment.score ?? 0), 0) / scored.length)
    : null
  const needsAttention = health?.assessments.filter((record) =>
    record.assessment.score !== null &&
      ['warning', 'critical', 'severe'].includes(record.assessment.status),
  ).length ?? 0
  const hasScoredAssessment = scored.length > 0
  const notRated = health
    ? health.vehicleCount - scored.length
    : 0

  return (
    <section className="panel fleet-health-summary" aria-label="Fleet health summary">
      <div className="panel-heading">
        <div>
          <div className="panel-title-row"><h3>Fleet health</h3><span className="panel-demo-tag">RECORDED DATA</span></div>
          <p>From saved vehicle assessments</p>
        </div>
        <button className="panel-action" onClick={() => onNavigate('Vehicle Health')} type="button">View <ChevronRight size={14} /></button>
      </div>
      {health === null ? (
        <div className="fleet-health-state" role="status">Loading health summary…</div>
      ) : health.status === 'error' ? (
        <div className="fleet-health-state fleet-health-state--error" role="alert">
          <span>{health.error ?? 'Health records could not be loaded.'}</span>
          <button type="button" onClick={onRetry}><RefreshCw size={14} /> Retry</button>
        </div>
      ) : health.vehicleCount === 0 ? (
        <div className="fleet-health-empty">
          <HeartPulse size={19} />
          <div><strong>No registered vehicles yet</strong><span>Add vehicles to start recording condition checks.</span></div>
          <button type="button" onClick={() => onNavigate('Fleet Management')}>Add vehicles</button>
        </div>
      ) : health.assessments.length === 0 ? (
        <div className="fleet-health-empty">
          <HeartPulse size={19} />
          <div><strong>No health checks recorded</strong><span>Missing readings are unknown, not a fault.</span></div>
          <button type="button" onClick={() => onNavigate('Vehicle Health')}>Open health</button>
        </div>
      ) : (
        <div className="fleet-health-summary-content">
          <div className="fleet-health-average">
            <strong>{average ?? '—'}<small>{average === null ? '' : '/100'}</small></strong>
            <span>average recorded score</span>
          </div>
          <div className="fleet-health-summary-counts">
            <div><span>Needs attention</span><strong>{hasScoredAssessment ? needsAttention : '—'}</strong></div>
            <div><span>Not yet rated</span><strong>{Math.max(0, notRated)}</strong></div>
            <small>{health.assessments.length} of {health.vehicleCount} registered vehicles assessed</small>
          </div>
        </div>
      )}
      <div className="fleet-health-footnote">Recorded readings only · not a mechanical diagnosis</div>
    </section>
  )
}

function EventIcon({ type }: { type: BehaviorEvent['type'] }) {
  if (type === 'speeding') return <Activity size={16} />
  if (type === 'harsh-braking') return <CircleAlert size={16} />
  if (type === 'sudden-acceleration') return <CarFront size={16} />
  if (type === 'sharp-turn') return <MapPin size={16} />
  return <TriangleAlert size={16} />
}

function eventLabel(type: BehaviorEvent['type']): string {
  return type.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ')
}

function formatAge(ageMs: number): string {
  if (ageMs < 60_000) return `${Math.max(0, Math.floor(ageMs / 1000))}s`
  return `${Math.floor(ageMs / 60_000)}m`
}

function trafficLabel(status: SimulationSnapshot['traffic']['status']): string {
  if (status === 'insufficient-data') return 'Insufficient data'
  return status === 'clear' ? 'Clear' : status
}
