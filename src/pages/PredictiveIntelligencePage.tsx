import { useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Clock3,
  Gauge,
  Route,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { IntelligenceMap } from '../components/IntelligenceMap'
import type {
  HazardCluster,
  GeofenceZone,
  SimulationSnapshot,
} from '../types/mobility'
import type {
  PredictiveMobilitySnapshot,
  RouteRiskAssessment,
  TrafficForecast,
} from '../types/predictive'
import './PredictiveIntelligencePage.css'

type Props = {
  page: string
  snapshot: SimulationSnapshot
  predictive: PredictiveMobilitySnapshot
  zones: readonly GeofenceZone[]
  hazards: readonly HazardCluster[]
}

type AlertRange = '1h' | '6h' | 'all'
type ConfidenceFilter = 'all' | 'medium-high' | 'low'

export function PredictiveIntelligencePage({ page, snapshot, predictive, zones, hazards }: Props) {
  const [alertRange, setAlertRange] = useState<AlertRange>('all')
  const [confidenceFilter, setConfidenceFilter] = useState<ConfidenceFilter>('all')
  const availableForecasts = predictive.trafficForecasts.filter((forecast) =>
    forecast.status === 'available' &&
    (confidenceFilter === 'all' ||
      (confidenceFilter === 'low' ? forecast.confidence === 'low' : forecast.confidence !== 'low')),
  )
  const availableRisks = predictive.roadRiskForecasts.filter((risk) =>
    risk.status === 'available' &&
    (confidenceFilter === 'all' ||
      (confidenceFilter === 'low' ? risk.confidence === 'low' : risk.confidence !== 'low')),
  )
  const filteredAlerts = useMemo(() => {
    const windowMs = alertRange === '1h' ? 60 * 60_000 : alertRange === '6h' ? 6 * 60 * 60_000 : Infinity
    return predictive.alerts.filter((alert) => snapshot.simulatedAt - alert.timestamp <= windowMs)
  }, [alertRange, predictive.alerts, snapshot.simulatedAt])
  const supportsConfidenceFilter = ['Predictive Overview', 'Traffic Forecast', 'Road Risk Forecast'].includes(page)

  const heading = pageHeading(page)
  return (
    <section className="predictive-page">
      <header className="predictive-heading">
        <div>
          <span className="engine-overline">PHASE 4 · EXPLAINABLE MOBILITY ANALYTICS · SIMULATED DATA</span>
          <h2>{heading.title}</h2>
          <p>{heading.description}</p>
        </div>
        <div className="predictive-heading-meta">
          <span className="predictive-sim-badge"><span /> SIMULATED</span>
          <span>Updated {new Date(predictive.analyzedAt).toLocaleTimeString()}</span>
        </div>
      </header>

      <div className="predictive-toolbar">
        {supportsConfidenceFilter && (
          <label>
            <span>Forecast confidence</span>
            <select value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value as ConfidenceFilter)}>
              <option value="all">All confidence levels</option>
              <option value="medium-high">Medium and high</option>
              <option value="low">Low confidence</option>
            </select>
          </label>
        )}
        <span className="predictive-toolbar-note">
          {predictive.historical.quality.acceptedObservations.toLocaleString()} retained segment observations · UTC history
        </span>
      </div>

      {page === 'Predictive Overview' && (
        <Overview
          predictive={predictive}
          snapshot={snapshot}
          zones={zones}
          hazards={hazards}
          forecasts={availableForecasts}
          risks={availableRisks}
        />
      )}
      {page === 'Traffic Forecast' && (
        <TrafficForecastView forecasts={availableForecasts} total={predictive.trafficForecasts.length} />
      )}
      {page === 'Road Risk Forecast' && (
        <RoadRiskView zones={zones} hazards={hazards} risks={availableRisks} />
      )}
      {page === 'Temporal Analytics' && <TemporalView predictive={predictive} />}
      {page === 'Route Risk Comparison' && <RouteComparisonView predictive={predictive} />}
      {page === 'Predictive Alert Center' && (
        <AlertCenter
          alerts={filteredAlerts}
          range={alertRange}
          onRangeChange={setAlertRange}
          total={predictive.alerts.length}
        />
      )}
    </section>
  )
}

function Overview({
  predictive,
  snapshot,
  zones,
  hazards,
  forecasts,
  risks,
}: {
  predictive: PredictiveMobilitySnapshot
  snapshot: SimulationSnapshot
  zones: readonly GeofenceZone[]
  hazards: readonly HazardCluster[]
  forecasts: readonly TrafficForecast[]
  risks: PredictiveMobilitySnapshot['roadRiskForecasts']
}) {
  const likely = forecasts.filter((forecast) => forecast.congestionLikelihood === 'likely').length
  const riskSegments = risks.length
  return (
    <>
      <div className="predictive-stat-grid">
        <Stat icon={<Activity size={16} />} label="Historical observations" value={predictive.historical.quality.acceptedObservations.toLocaleString()} detail="Retained simulated segment samples" />
        <Stat icon={<TrendingUp size={16} />} label="Likely congestion signals" value={String(likely)} detail={`${forecasts.length} segments with usable forecasts`} />
        <Stat icon={<Gauge size={16} />} label="Risk assessments" value={String(riskSegments)} detail="Historical and projected scores kept separate" />
        <Stat icon={<ShieldAlert size={16} />} label="Predictive alerts" value={String(predictive.alerts.length)} detail="Cooldown-protected in this simulation session" />
      </div>
      <div className="predictive-overview-grid">
        <section className="predictive-panel predictive-map-panel">
          <PanelHeading title="Predicted road risk map" detail="Risk points are heuristic projections · not verified incidents" />
          <IntelligenceMap zones={zones} hazards={hazards} riskForecasts={risks} />
        </section>
        <section className="predictive-panel">
          <PanelHeading title="Traffic speed forecast" detail="Statistical projection vs. route-profile baseline" />
          <ForecastChart forecasts={forecasts} />
        </section>
        <section className="predictive-panel predictive-span-two">
          <PanelHeading title="Latest predictive warnings" detail={`${snapshot.vehicles.length} simulated vehicles · ${predictive.alerts.length} retained alerts`} />
          <AlertList alerts={[...predictive.alerts].reverse().slice(0, 4)} />
        </section>
        <section className="predictive-panel">
          <PanelHeading title="Data quality & evaluation" detail="Ground-truth evaluation is only shown when subsequent labels exist" />
          <div className="predictive-evaluation">
            <span className={`predictive-data-status${predictive.evaluation.status === 'available' ? ' predictive-data-status--available' : ''}`}>
              {predictive.evaluation.status === 'available' ? 'EVALUATED' : 'INSUFFICIENT DATA'}
            </span>
            <strong>{predictive.evaluation.matchedPredictionCount} matched forecasts</strong>
            <p>{predictive.evaluation.limitation}</p>
            <p>{predictive.historical.quality.rejectedObservations} invalid records rejected · {predictive.historical.quality.missingSegments} observations lacked traffic segments.</p>
          </div>
        </section>
        <section className="predictive-panel">
          <PanelHeading title="Current history sufficiency" detail="Forecasts remain absent until sample and time-bucket requirements pass" />
          <div className="predictive-sufficiency">
            <span><b>{predictive.historical.summaries.filter((summary) => summary.sufficient).length}</b> segments with sufficient history</span>
            <span><b>{predictive.historical.summaries.length}</b> segments observed</span>
            <p>{predictive.temporal.explanation}</p>
          </div>
        </section>
      </div>
    </>
  )
}

function TrafficForecastView({ forecasts, total }: { forecasts: readonly TrafficForecast[]; total: number }) {
  return (
    <>
      <section className="predictive-panel">
        <PanelHeading title="Expected speed vs baseline" detail={`${forecasts.length} available of ${total} observed segments · forecast horizon +15 min`} />
        <ForecastChart forecasts={forecasts} large />
      </section>
      <section className="predictive-panel">
        <PanelHeading title="Forecast evidence by road segment" detail="Method: moving average blended with exponential smoothing" />
        {forecasts.length ? (
          <div className="predictive-table-wrap">
            <table className="predictive-table">
              <thead><tr><th>ROAD SEGMENT</th><th>EXPECTED / BASELINE</th><th>DENSITY</th><th>CONGESTION SIGNAL</th><th>CONFIDENCE</th></tr></thead>
              <tbody>{forecasts.slice(0, 24).map((forecast) => (
                <tr key={forecast.segmentId}>
                  <td><strong>{forecast.routeId}</strong><small>{forecast.segmentId}</small></td>
                  <td>{forecast.expectedSpeedKph?.toFixed(1)} / {forecast.baselineSpeedKph?.toFixed(1)} km/h</td>
                  <td>{forecast.expectedDensityVehiclesPerKm?.toFixed(1)} veh/km</td>
                  <td><SignalBadge value={forecast.congestionLikelihood} /></td>
                  <td>{forecast.confidence} · {forecast.supportingObservations} samples</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <EmptyState title="INSUFFICIENT DATA" detail="No segment has the required retained observations and time buckets yet. Continue the simulation to build a labelled simulated baseline." />}
      </section>
      {forecasts.length > 0 && <div className="predictive-explanation-list">{forecasts.slice(0, 3).map((forecast) => <p key={forecast.segmentId}><strong>{forecast.segmentId}:</strong> {forecast.explanation} {forecast.limitations}</p>)}</div>}
    </>
  )
}

function RoadRiskView({
  zones,
  hazards,
  risks,
}: {
  zones: readonly GeofenceZone[]
  hazards: readonly HazardCluster[]
  risks: PredictiveMobilitySnapshot['roadRiskForecasts']
}) {
  const chartData = risks.slice(0, 12).map((risk) => ({
    id: risk.segmentId,
    segment: risk.segmentId.split(':').at(-1) ?? risk.segmentId,
    historical: risk.historicalRiskScore,
    projected: risk.predictedRiskScore,
  }))
  return (
    <>
      <section className="predictive-panel">
        <PanelHeading title="Geographic risk indicators" detail="Orange/red markers show heuristic projected road-risk scores" />
        <IntelligenceMap zones={zones} hazards={hazards} riskForecasts={risks} />
      </section>
      <section className="predictive-panel">
        <PanelHeading title="Historical vs projected risk" detail="Transparent rule-based score · not a probability" />
        {chartData.length ? (
          <div className="predictive-chart predictive-chart--tall">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 10, right: 12, bottom: 5, left: -20 }}>
                <CartesianGrid stroke="#303136" strokeDasharray="3 4" vertical={false} />
                <XAxis dataKey="segment" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
                <YAxis domain={[0, 100]} stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar dataKey="historical" name="Historical risk" fill="#758a87" radius={[3, 3, 0, 0]} />
                <Bar dataKey="projected" name="Projected risk" fill="#e89259" radius={[3, 3, 0, 0]}>
                  {chartData.map((item) => <Cell key={item.id} fill={riskColor(item.projected ?? 0)} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : <EmptyState title="INSUFFICIENT DATA" detail="Road-risk scores appear only after a segment has enough history and congestion-quality observations." />}
      </section>
      <section className="predictive-risk-list">
        {risks.slice(0, 16).map((risk) => (
          <article className="predictive-risk-card" key={risk.segmentId}>
            <div className="predictive-risk-card-heading">
              <div><strong>{risk.routeId}</strong><small>{risk.segmentId} · {risk.supportingObservations} observations</small></div>
              <span className="predictive-score">{risk.predictedRiskScore}<small>/100</small></span>
            </div>
            <div className="predictive-score-track"><span style={{ width: `${risk.predictedRiskScore ?? 0}%`, background: riskColor(risk.predictedRiskScore ?? 0) }} /></div>
            <p>{risk.explanation}</p>
            <ul>{risk.evidence.slice(0, 4).map((evidence) => <li key={evidence}>{evidence}</li>)}</ul>
            <span className="predictive-card-meta">Historical: {risk.historicalRiskScore}/100 · {risk.confidence} confidence · {risk.riskCategory}</span>
          </article>
        ))}
        {!risks.length && <EmptyState title="INSUFFICIENT DATA" detail="No road segment currently meets the minimum historical observation threshold. Historical risk and heuristic projections are intentionally withheld." />}
      </section>
    </>
  )
}

function TemporalView({ predictive }: { predictive: PredictiveMobilitySnapshot }) {
  const hourlyData = predictive.temporal.hourlyPatterns.map((bucket) => ({
    hour: bucket.label.slice(0, 2),
    speed: bucket.sufficient ? bucket.averageSpeedKph : null,
    density: bucket.sufficient ? bucket.averageDensityVehiclesPerKm : null,
    congestion: bucket.sufficient && bucket.congestionFrequency !== null ? bucket.congestionFrequency * 100 : null,
    samples: bucket.sampleCount,
  }))
  const dailyData = predictive.temporal.dailyPatterns.map((bucket) => ({
    day: bucket.label.slice(0, 3),
    speed: bucket.sufficient ? bucket.averageSpeedKph : null,
    density: bucket.sufficient ? bucket.averageDensityVehiclesPerKm : null,
  }))
  return (
    <>
      <section className="predictive-panel">
        <PanelHeading title="Hourly mobility pattern (UTC)" detail={`${predictive.temporal.observedDays} distinct days observed · sparse bins remain empty`} />
        {predictive.temporal.status === 'available' ? (
          <div className="predictive-chart predictive-chart--tall">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={hourlyData} margin={{ top: 10, right: 12, bottom: 5, left: -20 }}>
                <CartesianGrid stroke="#303136" strokeDasharray="3 4" vertical={false} />
                <XAxis dataKey="hour" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
                <YAxis yAxisId="speed" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
                <YAxis yAxisId="density" orientation="right" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
                <Tooltip contentStyle={tooltipStyle} />
                <Line yAxisId="speed" dataKey="speed" name="Average speed km/h" stroke="#e9955d" strokeWidth={2} dot={false} connectNulls={false} />
                <Line yAxisId="density" dataKey="density" name="Density veh/km" stroke="#86a8b7" strokeWidth={1.5} dot={false} connectNulls={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : <EmptyState title="INSUFFICIENT DATA" detail="Hourly patterns are withheld until the history has enough observations." />}
      </section>
      <section className="predictive-panel">
        <PanelHeading title="Daily patterns" detail="Descriptive comparison only; not a seasonal forecast" />
        <div className="predictive-chart">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={dailyData} margin={{ top: 8, right: 12, bottom: 2, left: -20 }}>
              <CartesianGrid stroke="#303136" strokeDasharray="3 4" vertical={false} />
              <XAxis dataKey="day" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
              <YAxis stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
              <Tooltip contentStyle={tooltipStyle} />
              <Line dataKey="speed" name="Average speed km/h" stroke="#e9955d" strokeWidth={2} dot={false} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="predictive-temporal-summary">
          <span><Clock3 size={14} /> Peak density hours: {predictive.temporal.peakHours.length ? predictive.temporal.peakHours.map((hour) => `${String(hour).padStart(2, '0')}:00`).join(', ') : 'insufficient data'}</span>
          <span>Repeated hazard hours: {predictive.temporal.repeatedHazardHours.length ? predictive.temporal.repeatedHazardHours.map((hour) => `${String(hour).padStart(2, '0')}:00`).join(', ') : 'none observed'}</span>
          <p>{predictive.temporal.weekdayVsWeekend.status === 'available'
            ? `Weekday mean speed ${predictive.temporal.weekdayVsWeekend.weekdayAverageSpeedKph?.toFixed(1)} km/h vs weekend ${predictive.temporal.weekdayVsWeekend.weekendAverageSpeedKph?.toFixed(1)} km/h.`
            : 'Weekday/weekend comparison: INSUFFICIENT DATA. At least two distinct days of each type are required.'}</p>
        </div>
      </section>
    </>
  )
}

function RouteComparisonView({ predictive }: { predictive: PredictiveMobilitySnapshot }) {
  const comparison = predictive.routeComparison
  return (
    <>
      <section className="predictive-panel">
        <PanelHeading title="Road-following route candidates" detail="Cached route geometry only · travel-time values are estimates, not navigation" />
        <div className="predictive-route-summary">
          <Route size={16} />
          <p>{comparison.explanation}</p>
          <span className={`predictive-data-status${comparison.status === 'available' ? ' predictive-data-status--available' : ''}`}>
            {comparison.status === 'available' ? 'COMPARABLE' : 'INSUFFICIENT DATA'}
          </span>
        </div>
        <div className="predictive-route-list">
          {comparison.routes.map((route) => <RouteCard key={route.routeId} route={route} recommended={route.routeId === comparison.recommendedRouteId} />)}
        </div>
      </section>
      <div className="predictive-method-note"><AlertTriangle size={14} /><span>No recommendation is produced unless at least two history-supported route geometries have matching configured origin and destination keys. The included corridors currently do not form comparable trip alternatives.</span></div>
    </>
  )
}

function AlertCenter({
  alerts,
  total,
  range,
  onRangeChange,
}: {
  alerts: PredictiveMobilitySnapshot['alerts']
  total: number
  range: AlertRange
  onRangeChange: (range: AlertRange) => void
}) {
  return (
    <section className="predictive-panel">
      <PanelHeading title="Cooldown-protected predictive warnings" detail={`${alerts.length} of ${total} retained session alerts`} />
      <label className="predictive-alert-range">
        <span>Simulated-time window</span>
        <select value={range} onChange={(event) => onRangeChange(event.target.value as AlertRange)}>
          <option value="1h">Last simulated hour</option>
          <option value="6h">Last simulated 6 hours</option>
          <option value="all">All retained alerts</option>
        </select>
      </label>
      <AlertList alerts={alerts} />
      <p className="predictive-alert-footnote">All warnings are heuristic, simulation-derived, and unverified. A predicted pattern is not an accident or a confirmed road incident.</p>
    </section>
  )
}

function RouteCard({ route, recommended }: { route: RouteRiskAssessment; recommended: boolean }) {
  return (
    <article className={`predictive-route-card${recommended ? ' predictive-route-card--recommended' : ''}`}>
      <div className="predictive-route-card-top">
        <div><strong>{route.routeName}</strong><small>{route.lengthKm.toFixed(1)} km · {route.travelTimeSource.replace(/-/g, ' ')} estimate</small></div>
        {recommended && <span className="predictive-recommended"><ArrowUpRight size={12} /> Recommended</span>}
      </div>
      <div className="predictive-route-metrics">
        <span><small>Travel time</small><b>{route.estimatedTravelTimeMinutes.toFixed(1)} min</b></span>
        <span><small>Route score</small><b>{route.routeScore ?? '—'}</b></span>
        <span><small>Historical risk</small><b>{route.historicalRiskScore === null ? '—' : `${route.historicalRiskScore}/100`}</b></span>
        <span><small>Congestion exposure</small><b>{route.congestionExposure === null ? '—' : `${Math.round(route.congestionExposure * 100)}%`}</b></span>
      </div>
      <p>{route.explanation}</p>
      <small className="predictive-limitations">{route.limitations}</small>
    </article>
  )
}

function ForecastChart({ forecasts, large = false }: { forecasts: readonly TrafficForecast[]; large?: boolean }) {
  const data = forecasts
    .filter((forecast) => forecast.expectedSpeedKph !== null && forecast.baselineSpeedKph !== null)
    .slice(0, large ? 24 : 12)
    .map((forecast) => ({
      segment: forecast.segmentId.split(':').at(-1) ?? forecast.segmentId,
      expected: forecast.expectedSpeedKph,
      baseline: forecast.baselineSpeedKph,
    }))
  if (!data.length) return <EmptyState title="INSUFFICIENT DATA" detail="No historical segment forecast meets the required observation and time-bucket thresholds yet." />
  return (
    <div className={`predictive-chart${large ? ' predictive-chart--tall' : ''}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 12, bottom: 4, left: -20 }}>
          <CartesianGrid stroke="#303136" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="segment" stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
          <YAxis stroke="#85868c" tickLine={false} axisLine={false} fontSize={9} />
          <Tooltip contentStyle={tooltipStyle} />
          <Line dataKey="expected" name="Expected speed km/h" stroke="#e9955d" strokeWidth={2} dot={false} />
          <Line dataKey="baseline" name="Baseline km/h" stroke="#7f9eaa" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function AlertList({ alerts }: { alerts: PredictiveMobilitySnapshot['alerts'] }) {
  if (!alerts.length) return <EmptyState title="No predictive warnings" detail="Alerts require sufficient historical evidence and a configured threshold. No verified real-world incidents are inferred." />
  return (
    <div className="predictive-alert-list">
      {alerts.map((alert) => (
        <article className="predictive-alert-row" key={alert.id}>
          <span className={`predictive-alert-icon predictive-alert-icon--${alert.severity}`}><AlertTriangle size={15} /></span>
          <div className="predictive-alert-copy">
            <div><strong>{alertTitle(alert.type)}</strong><SignalBadge value={`${alert.riskScore}/100 · ${alert.confidence}`} /></div>
            <p>{alert.explanation}</p>
            <small>{alert.segmentId}{alert.vehicleId ? ` · ${alert.vehicleId}` : ''} · +{alert.horizonMinutes} min · {new Date(alert.timestamp).toLocaleTimeString()}</small>
            <ul>{alert.evidence.map((evidence) => <li key={evidence}>{evidence}</li>)}</ul>
          </div>
        </article>
      ))}
    </div>
  )
}

function Stat({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return (
    <article className="predictive-stat">
      <span className="predictive-stat-icon">{icon}</span><small>{label}</small>
      <strong>{value}</strong><span>{detail}</span>
    </article>
  )
}

function PanelHeading({ title, detail }: { title: string; detail: string }) {
  return <div className="predictive-panel-heading"><div><h3>{title}</h3><p>{detail}</p></div><span className="predictive-panel-tag">SIMULATED</span></div>
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="predictive-empty"><AlertTriangle size={18} /><strong>{title}</strong><span>{detail}</span></div>
}

function SignalBadge({ value }: { value: string }) {
  return <span className={`predictive-signal predictive-signal--${value.split(/[\s-]/)[0].toLowerCase()}`}>{value}</span>
}

function pageHeading(page: string): { title: string; description: string } {
  const descriptions: Record<string, string> = {
    'Predictive Overview': 'A single view of retained history, explainable forecasts, road-risk indicators, and data sufficiency.',
    'Traffic Forecast': 'Statistical speed and density projections compared with simulated route baselines; no external traffic feed is connected.',
    'Road Risk Forecast': 'Historical road risk is separated from a heuristic projection informed by behaviour, congestion, hazards, and forecast signals.',
    'Temporal Analytics': 'Hourly and daily patterns are descriptive summaries of the simulated history retained in this session.',
    'Route Risk Comparison': 'Route comparisons require real road-following geometry and matching endpoints; estimated travel time is not live navigation.',
    'Predictive Alert Center': 'Review thresholded, cooldown-protected simulated warnings with their evidence and prediction horizon.',
  }
  return { title: page, description: descriptions[page] ?? '' }
}

function alertTitle(type: PredictiveMobilitySnapshot['alerts'][number]['type']): string {
  return type.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ')
}

function riskColor(score: number): string {
  if (score >= 75) return '#e56e5f'
  if (score >= 50) return '#e79654'
  if (score >= 25) return '#d9b36d'
  return '#8eb69b'
}

const tooltipStyle = {
  backgroundColor: '#1b1c1f',
  border: '1px solid #3a3b40',
  borderRadius: 6,
  color: '#e9e6e1',
  fontSize: 10,
}
