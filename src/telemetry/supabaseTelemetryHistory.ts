import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import {
  HistoricalTelemetryRepository,
  type HistoricalTelemetryStore,
  type HistoricalTelemetryStoreQuery,
  type HistoricalTelemetryVehicle,
} from './telemetryHistory'

const TELEMETRY_COLUMNS = [
  'id',
  'organization_id',
  'fleet_id',
  'vehicle_id',
  'source_id',
  'provider_name',
  'source_type',
  'provider_event_id',
  'event_at',
  'ingested_at',
  'location',
  'speed_kph',
  'heading_degrees',
  'gps_accuracy_meters',
  'quality_flags',
  'simulation_scenario_id',
  'simulation_seed',
  'simulation_tick',
].join(',')

class SupabaseTelemetryHistoryStore implements HistoricalTelemetryStore {
  private readonly client: SupabaseClient | null

  constructor(client: SupabaseClient | null) {
    this.client = client
  }

  async findVehiclesByExternalIds(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]> {
    return this.findVehicles(organizationId, 'external_id', externalIds)
  }

  async findVehiclesByDatabaseIds(
    organizationId: string,
    databaseIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]> {
    return this.findVehicles(organizationId, 'id', databaseIds)
  }

  async fetchObservations(query: HistoricalTelemetryStoreQuery) {
    const client = this.requireClient()
    let request = client
      .from('telemetry_observations')
      .select(TELEMETRY_COLUMNS, { count: 'exact' })
      .eq('organization_id', query.organizationId)
      .gte('event_at', query.from)
      .lte('event_at', query.to)
      .order('event_at', { ascending: true })
      .order('id', { ascending: true })

    if (query.vehicleDatabaseIds !== undefined) {
      request = request.in('vehicle_id', [...query.vehicleDatabaseIds])
    }

    const { data, count, error } = await request.range(
      query.offset,
      query.offset + query.limit - 1,
    )
    if (error) throw error
    if (count === null) throw new Error('Historical telemetry query did not return a total count.')
    return {
      records: toUnknownArray(data),
      totalCount: count,
    }
  }

  private async findVehicles(
    organizationId: string,
    column: 'id' | 'external_id',
    values: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]> {
    const { data, error } = await this.requireClient()
      .from('vehicles')
      .select('id, organization_id, external_id')
      .eq('organization_id', organizationId)
      .in(column, [...values])

    if (error) throw error
    return toVehicleArray(data)
  }

  private requireClient(): SupabaseClient {
    if (!this.client) throw new Error('Supabase is not configured.')
    return this.client
  }
}

export class SupabaseTelemetryHistoryRepository extends HistoricalTelemetryRepository {
  constructor(client: SupabaseClient | null = supabase) {
    super(new SupabaseTelemetryHistoryStore(client))
  }
}

function toUnknownArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) {
    if (value === null) return []
    throw new Error('Historical telemetry storage returned an invalid record collection.')
  }
  return value
}

function toVehicleArray(value: unknown): readonly HistoricalTelemetryVehicle[] {
  return toUnknownArray(value).map((row) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new Error('Vehicle lookup returned an invalid database row.')
    }
    const fields = row as Record<string, unknown>
    if (
      typeof fields.id !== 'string' ||
      typeof fields.organization_id !== 'string' ||
      typeof fields.external_id !== 'string'
    ) {
      throw new Error('Vehicle lookup returned a row with missing identity fields.')
    }
    return {
      id: fields.id,
      organizationId: fields.organization_id,
      externalId: fields.external_id,
    }
  })
}
