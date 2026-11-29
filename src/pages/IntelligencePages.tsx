import { Activity, CircleAlert, TrafficCone, TriangleAlert, Waves } from 'lucide-react'
import type { BehaviorEvent, SimulationSnapshot, TrafficEvent, TrafficSegment } from '../types/mobility'
import './IntelligencePages.css'

export function BehaviorEventsPage({ snapshot }: { snapshot: SimulationSnapshot }) {
  const events = [...snapshot.events].reverse()
  const eventTypes = new Set(events.map((event) => event.type)).size
  return (
    <section className="engine-page">
      <div className="engine-page-heading">
        <div>
          <span className="engine-overline">SIMULATED RULE-BASED DETECTION</span>
          <h2>{events.length ? 'Driver behaviour events' : 'Waiting for behaviour events'}</h2>
          <p>Threshold checks on generated telemetry only. These rules are not machine learning and do not verify real-world incidents.</p>
        </div>
        <div className="engine-summary-pills">
          <span><Activity size={14} /> {events.length} detections</span>
          <span><CircleAlert size={14} /> {eventTypes} event types</span>
        </div>
      </div>
      <div className="event-table">
        <div className="event-table-head">
          <span>EVENT / EXPLANATION</span><span>VEHICLE</span><span>MEASURED / THRESHOLD</span><span>SEVERITY</span><span>SIMULATED TIME</span>
        </div>
        {events.length
          ? events.map((event) => <BehaviourEventRow event={event} key={event.id} />)
          : <div className="engine-empty-state"><TriangleAlert size={22} /><strong>No behaviour events detected yet</strong><span>When the simulation crosses a configured threshold, detections will appear here.</span></div>}
      </div>
    </section>
  )
}

export function TrafficIntelligencePage({ snapshot }: { snapshot: SimulationSnapshot }) {
  const segments = snapshot.traffic.segments
  return (
    <section className="engine-page">
      <div className="engine-page-heading">
        <div>
          <span className="engine-overline">ROAD-SEGMENT SPEED AND DENSITY</span>
          <h2>Traffic intelligence</h2>
          <p>Slowdowns require a minimum vehicle count and road-segment density before congestion is assigned.</p>
        </div>
        <div className={`traffic-summary-chip traffic-summary-chip--${snapshot.traffic.status}`}>
          <Waves size={15} /> {trafficTitle(snapshot.traffic.status)}
          <span>{snapshot.traffic.congestedSegmentCount} congested</span>
        </div>
      </div>
      <div className="traffic-segment-list">
        {segments.length
          ? segments.map((segment) => <TrafficSegmentRow key={segment.id} segment={segment} />)
          : <div className="engine-empty-state"><TrafficCone size={22} /><strong>Waiting for segment observations</strong><span>Traffic analysis will appear after telemetry is available.</span></div>}
      </div>
      {snapshot.trafficEvents.length > 0 && (
        <section className="traffic-transition-panel">
          <div className="traffic-transition-heading">
            <h3>Congestion transitions</h3>
            <span>Generated from consecutive traffic analyses</span>
          </div>
          {[...snapshot.trafficEvents].reverse().slice(0, 8).map((event) => (
            <TrafficTransitionRow event={event} key={event.id} />
          ))}
        </section>
      )}
      <div className="traffic-method-note">
        <CircleAlert size={14} />
        <span>Simulated baseline is derived from each predefined route. Density is vehicles per kilometre of road segment; sparse segments are marked insufficient instead of congested.</span>
      </div>
    </section>
  )
}

function BehaviourEventRow({ event }: { event: BehaviorEvent }) {
  return (
    <article className="event-table-row">
      <div className="event-table-event">
        <span className={`event-table-icon event-table-icon--${event.severity}`}><EventIcon type={event.type} /></span>
        <span><strong>{eventTitle(event.type)}</strong><small>{event.explanation}</small></span>
      </div>
      <strong className="event-table-vehicle">{event.vehicleId}</strong>
      <span className="event-table-measure">{event.measuredValue} {event.unit}<small>Threshold: {event.threshold} {event.unit}</small></span>
      <span className={`event-table-severity event-table-severity--${event.severity}`}>{event.severity}</span>
      <time dateTime={new Date(event.timestamp).toISOString()}>{new Date(event.timestamp).toLocaleTimeString()}</time>
    </article>
  )
}

function TrafficSegmentRow({ segment }: { segment: TrafficSegment }) {
  return (
    <article className="traffic-segment-row">
      <span className={`traffic-segment-status traffic-segment-status--${segment.severity}`}><Waves size={16} /></span>
      <div className="traffic-segment-name"><strong>{segment.routeId}</strong><small>Road segment {segment.id.split(':').at(-1)}</small></div>
      <div className="traffic-segment-stat"><small>Average speed</small><strong>{segment.averageSpeedKph} km/h</strong></div>
      <div className="traffic-segment-stat"><small>Baseline</small><strong>{segment.baselineSpeedKph} km/h</strong></div>
      <div className="traffic-segment-stat"><small>Density</small><strong>{segment.densityVehiclesPerKm} veh/km</strong></div>
      <div className="traffic-segment-stat"><small>Vehicles</small><strong>{segment.vehicleCount}</strong></div>
      <span className={`event-table-severity event-table-severity--${segment.severity === 'heavy' ? 'high' : segment.severity === 'moderate' ? 'medium' : 'low'}`}>
        {segment.isCongested ? `${segment.severity} congestion` : segment.severity === 'insufficient-data' ? 'insufficient data' : 'clear'}
      </span>
    </article>
  )
}

function TrafficTransitionRow({ event }: { event: TrafficEvent }) {
  const developing = event.type === 'congestion-developing'
  return (
    <article className="traffic-transition-row">
      <span className={`traffic-transition-icon${developing ? ' traffic-transition-icon--developing' : ''}`}>
        <Waves size={15} />
      </span>
      <div>
        <strong>{developing ? 'Congestion developing' : 'Congestion dissipating'}</strong>
        <small>{event.segmentId} · {event.vehicleCount} vehicles · {event.averageSpeedKph} km/h vs {event.baselineSpeedKph} km/h baseline</small>
      </div>
      <time dateTime={new Date(event.timestamp).toISOString()}>{new Date(event.timestamp).toLocaleTimeString()}</time>
    </article>
  )
}

function EventIcon({ type }: { type: BehaviorEvent['type'] }) {
  if (type === 'speeding') return <Activity size={15} />
  if (type === 'harsh-braking') return <CircleAlert size={15} />
  if (type === 'sudden-acceleration') return <Activity size={15} />
  if (type === 'sharp-turn') return <Waves size={15} />
  return <TriangleAlert size={15} />
}

function eventTitle(type: BehaviorEvent['type']): string {
  return type.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ')
}

function trafficTitle(status: SimulationSnapshot['traffic']['status']): string {
  if (status === 'insufficient-data') return 'Insufficient data'
  return status === 'clear' ? 'Clear traffic' : `${status[0].toUpperCase()}${status.slice(1)} congestion`
}
