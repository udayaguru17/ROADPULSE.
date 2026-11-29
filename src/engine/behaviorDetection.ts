import type {
  BehaviorEvent,
  BehaviorThresholds,
  VehicleTelemetry,
} from '../types/mobility.ts'
import { isValidTelemetry } from './telemetry.ts'

export const DEFAULT_BEHAVIOR_THRESHOLDS: BehaviorThresholds = {
  speedingKph: 70,
  harshBrakingMps2: -4.5,
  suddenAccelerationMps2: 3.2,
  sharpTurnDegreesPerSecond: 45,
  sharpTurnMinimumSpeedKph: 18,
  excessiveIdleMs: 180_000,
  cooldownMs: 45_000,
}

export function detectBehaviorEvents(
  previous: VehicleTelemetry | undefined,
  current: VehicleTelemetry,
  thresholds: BehaviorThresholds = DEFAULT_BEHAVIOR_THRESHOLDS,
): BehaviorEvent[] {
  if (!isValidTelemetry(current) || (previous && !isValidTelemetry(previous))) return []

  const detected: BehaviorEvent[] = []
  const addEvent = (
    type: BehaviorEvent['type'],
    measuredValue: number,
    unit: BehaviorEvent['unit'],
    threshold: number,
    severity: BehaviorEvent['severity'],
    explanation: string,
  ) => {
    detected.push({
      id: `${current.id}:${type}:${current.timestamp}`,
      vehicleId: current.id,
      type,
      timestamp: current.timestamp,
      location: { latitude: current.latitude, longitude: current.longitude },
      measuredValue: round(measuredValue, 2),
      unit,
      threshold,
      severity,
      explanation,
    })
  }

  if (current.speedKph > Math.min(thresholds.speedingKph, current.speedLimitKph)) {
    addEvent(
      'speeding',
      current.speedKph,
      'km/h',
      Math.min(thresholds.speedingKph, current.speedLimitKph),
      current.speedKph > current.speedLimitKph + 15 ? 'high' : 'medium',
      `Speed is ${round(current.speedKph - current.speedLimitKph, 1)} km/h above this route's ${current.speedLimitKph} km/h limit.`,
    )
  }

  if (previous) {
    const elapsedSeconds = (current.timestamp - previous.timestamp) / 1000
    if (elapsedSeconds > 0 && elapsedSeconds <= 30) {
      const accelerationMps2 = ((current.speedKph - previous.speedKph) / 3.6) / elapsedSeconds
      if (accelerationMps2 <= thresholds.harshBrakingMps2) {
        addEvent(
          'harsh-braking',
          accelerationMps2,
          'm/s²',
          thresholds.harshBrakingMps2,
          accelerationMps2 < thresholds.harshBrakingMps2 * 1.5 ? 'high' : 'medium',
          `Speed dropped at ${Math.abs(round(accelerationMps2, 1))} m/s², beyond the harsh-braking threshold.`,
        )
      }
      if (accelerationMps2 >= thresholds.suddenAccelerationMps2) {
        addEvent(
          'sudden-acceleration',
          accelerationMps2,
          'm/s²',
          thresholds.suddenAccelerationMps2,
          accelerationMps2 > thresholds.suddenAccelerationMps2 * 1.6 ? 'high' : 'medium',
          `Speed increased at ${round(accelerationMps2, 1)} m/s², beyond the acceleration threshold.`,
        )
      }

      const headingDelta = Math.abs(((current.headingDegrees - previous.headingDegrees + 540) % 360) - 180)
      const turnRate = headingDelta / elapsedSeconds
      if (
        turnRate >= thresholds.sharpTurnDegreesPerSecond &&
        current.speedKph >= thresholds.sharpTurnMinimumSpeedKph
      ) {
        addEvent(
          'sharp-turn',
          turnRate,
          'degrees/s',
          thresholds.sharpTurnDegreesPerSecond,
          turnRate > thresholds.sharpTurnDegreesPerSecond * 1.8 ? 'high' : 'medium',
          `Heading changed ${round(headingDelta, 1)}° in ${round(elapsedSeconds, 1)} seconds while moving at ${round(current.speedKph, 1)} km/h.`,
        )
      }
    }
  }

  if (current.status === 'idle' && current.idleDurationMs >= thresholds.excessiveIdleMs) {
    const idleSeconds = current.idleDurationMs / 1000
    addEvent(
      'excessive-idling',
      idleSeconds,
      'seconds',
      thresholds.excessiveIdleMs / 1000,
      idleSeconds > thresholds.excessiveIdleMs / 1000 * 2 ? 'high' : 'low',
      `Vehicle has remained stationary for ${Math.round(idleSeconds)} seconds.`,
    )
  }

  return detected
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
