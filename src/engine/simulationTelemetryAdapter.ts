import type { VehicleTelemetry } from '../types/mobility.ts'
import type { NormalizedTelemetryObservation } from '../types/telemetry.ts'
import type { ProviderAdapterContext, TelemetryProviderAdapter } from './telemetryPipeline.ts'

export type SimulationTelemetryAdapterConfig = {
  sourceId: string
  scenarioId: string
  seed: number
}

export class SimulationTelemetryAdapter implements TelemetryProviderAdapter<VehicleTelemetry> {
  readonly providerName = 'ROADPULSE deterministic simulator'
  readonly sourceType = 'simulation' as const
  readonly sourceId: string
  private readonly scenarioId: string
  private readonly seed: number

  constructor(config: SimulationTelemetryAdapterConfig) {
    if (!config.sourceId.trim() || !config.scenarioId.trim() || !Number.isInteger(config.seed)) {
      throw new RangeError('Simulation telemetry adapter requires a source, scenario, and integer seed.')
    }
    this.sourceId = config.sourceId
    this.scenarioId = config.scenarioId
    this.seed = config.seed
  }

  normalize(
    vehicle: VehicleTelemetry,
    context: ProviderAdapterContext,
  ): NormalizedTelemetryObservation {
    const simulationTick = context.simulationTick
    if (typeof simulationTick !== 'number' || !Number.isInteger(simulationTick) || simulationTick < 0) {
      throw new RangeError('Simulation telemetry normalization requires a non-negative simulation tick.')
    }
    return {
      vehicleId: vehicle.id,
      eventTimestampMs: vehicle.timestamp,
      latitude: vehicle.latitude,
      longitude: vehicle.longitude,
      speedKph: vehicle.speedKph,
      headingDegrees: vehicle.headingDegrees,
      provenance: {
        sourceId: this.sourceId,
        providerName: this.providerName,
        sourceType: this.sourceType,
        providerEventId: `${vehicle.id}:${vehicle.timestamp}`,
        ingestionTimestampMs: context.ingestionTimestampMs,
        qualityFlags: [],
        simulation: {
          scenarioId: this.scenarioId,
          seed: this.seed,
          tick: simulationTick,
        },
      },
      enrichment: {
        status: vehicle.status,
        type: vehicle.type,
        idleDurationMs: vehicle.idleDurationMs,
        roadSegment: {
          routeId: vehicle.routeId,
          segmentId: vehicle.segmentId,
          segmentLengthKm: vehicle.segmentLengthKm,
          segmentCenter: { latitude: vehicle.segmentCenter.latitude, longitude: vehicle.segmentCenter.longitude },
          baselineSpeedKph: vehicle.baselineSpeedKph,
          speedLimitKph: vehicle.speedLimitKph,
        },
      },
    }
  }
}
