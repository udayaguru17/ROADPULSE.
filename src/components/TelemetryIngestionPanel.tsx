import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  MAX_TELEMETRY_IMPORT_FILE_BYTES,
  MAX_TELEMETRY_IMPORT_RECORDS,
  parseTelemetryFileContents,
} from '../telemetry/telemetryFileImport.ts'
import {
  MAX_UNIVERSAL_TELEMETRY_RECORDS,
  type TelemetryIngestionMode,
  type UniversalTelemetryIngestionResult,
} from '../telemetry/universalTelemetryIngestion.ts'
import type { OrganizationRole } from '../organizations/organizationContext'
import './TelemetryIngestionPanel.css'

const TEST_REPLAY_LIMIT = 100
const ingestionRoles = new Set<OrganizationRole>(['owner', 'admin', 'dispatcher'])

type ImportMode = Extract<TelemetryIngestionMode, 'file-import' | 'test-replay'>
type IngestionSummary = {
  received: number
  accepted: number
  persisted: number
  duplicates: number
  rejected: number
  failed: number
  unregistered: number
}

const emptySummary = (): IngestionSummary => ({
  received: 0,
  accepted: 0,
  persisted: 0,
  duplicates: 0,
  rejected: 0,
  failed: 0,
  unregistered: 0,
})

export function TelemetryIngestionPanel({
  organizationId,
  role,
  onIngested,
}: {
  organizationId: string
  role: OrganizationRole
  onIngested: (mode: ImportMode) => void
}) {
  const [mode, setMode] = useState<ImportMode>('file-import')
  const [file, setFile] = useState<File | null>(null)
  const [replayIntervalMs, setReplayIntervalMs] = useState(1_000)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [summary, setSummary] = useState<IngestionSummary | null>(null)
  const [error, setError] = useState<string>()
  const replayController = useRef<AbortController | null>(null)

  useEffect(() => () => replayController.current?.abort(), [])

  const canIngest = ingestionRoles.has(role)

  const cancelReplay = () => replayController.current?.abort()

  const runImport = async () => {
    if (!file) {
      setError('Choose a CSV or JSON file first.')
      return
    }
    if (!canIngest) {
      setError('Your organization role does not allow telemetry ingestion.')
      return
    }
    if (file.size > MAX_TELEMETRY_IMPORT_FILE_BYTES) {
      setError(`Files must be no larger than ${MAX_TELEMETRY_IMPORT_FILE_BYTES / 1024 / 1024} MB.`)
      return
    }

    setError(undefined)
    setSummary(null)
    setProgress(0)
    setBusy(true)
    const controller = new AbortController()
    replayController.current = controller
    const currentSummary = emptySummary()

    try {
      const records = parseTelemetryFileContents(await file.text(), file.name)
      const maximumRecords = mode === 'test-replay'
        ? TEST_REPLAY_LIMIT
        : MAX_TELEMETRY_IMPORT_RECORDS
      if (records.length > maximumRecords) {
        throw new RangeError(`This ${mode === 'test-replay' ? 'controlled replay' : 'import'} supports at most ${maximumRecords} records.`)
      }

      const replayId = mode === 'test-replay' ? crypto.randomUUID() : undefined
      const chunkSize = mode === 'test-replay' ? 1 : MAX_UNIVERSAL_TELEMETRY_RECORDS
      for (let offset = 0; offset < records.length; offset += chunkSize) {
        if (controller.signal.aborted) break
        if (mode === 'test-replay' && offset > 0) {
          await waitForReplayInterval(replayIntervalMs, controller.signal)
          if (controller.signal.aborted) break
        }

        const batch = records.slice(offset, offset + chunkSize)
        const result = await ingestBatch(organizationId, mode, batch, replayId)
        accumulateSummary(currentSummary, result)
        setSummary({ ...currentSummary })
        setProgress(Math.min(offset + batch.length, records.length))
        onIngested(mode)
      }

      if (!controller.signal.aborted && mode === 'file-import') {
        setProgress(records.length)
      }
      if (controller.signal.aborted) setError('Test replay stopped. Records already accepted remain in history.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Telemetry import failed.')
    } finally {
      if (replayController.current === controller) replayController.current = null
      setBusy(false)
    }
  }

  return (
    <details className="telemetry-ingestion-panel">
      <summary>Import or replay telemetry</summary>
      <div className="telemetry-ingestion-content">
        <p>
          Append validated records for registered vehicles. Imports are marked as file data;
          test replays stay separate from provider telemetry and the demo simulator.
        </p>
        {!canIngest ? (
          <div className="telemetry-ingestion-locked" role="status">
            Telemetry ingestion is available to organization owners, admins, and dispatchers.
          </div>
        ) : (
          <>
            <div className="telemetry-ingestion-options">
              <label>
                Input mode
                <select
                  disabled={busy}
                  onChange={(event) => {
                    setMode(event.target.value === 'test-replay' ? 'test-replay' : 'file-import')
                    setSummary(null)
                    setError(undefined)
                  }}
                  value={mode}
                >
                  <option value="file-import">Import provider data</option>
                  <option value="test-replay">Controlled test replay</option>
                </select>
              </label>
              {mode === 'test-replay' && (
                <label>
                  Replay interval
                  <select
                    disabled={busy}
                    onChange={(event) => setReplayIntervalMs(Number(event.target.value))}
                    value={replayIntervalMs}
                  >
                    <option value={250}>250 ms</option>
                    <option value={1_000}>1 second</option>
                    <option value={2_000}>2 seconds</option>
                  </select>
                </label>
              )}
            </div>
            <label className="telemetry-ingestion-file">
              CSV or JSON file
              <input
                accept=".csv,.json,application/json,text/csv"
                disabled={busy}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null)
                  setSummary(null)
                  setProgress(0)
                  setError(undefined)
                }}
                type="file"
              />
            </label>
            <p className="telemetry-ingestion-format">
              Canonical fields: vehicleId, eventTimestamp, latitude, longitude, speedKph,
              headingDegrees, sourceId, providerName, sourceType, providerEventId.
              JSON timestamps may be ISO strings or epoch milliseconds.
            </p>
            <div className="telemetry-ingestion-actions">
              <button disabled={busy || !file} onClick={() => void runImport()} type="button">
                {busy
                  ? mode === 'test-replay'
                    ? `Replaying ${progress}…`
                    : `Importing ${progress}…`
                  : mode === 'test-replay'
                    ? 'Start test replay'
                    : 'Import file'}
              </button>
              {busy && mode === 'test-replay' && (
                <button className="telemetry-ingestion-cancel" onClick={cancelReplay} type="button">
                  Stop replay
                </button>
              )}
            </div>
            {summary && (
              <div className="telemetry-ingestion-result" role="status">
                {summary.persisted} of {summary.received} records saved
                {' · '}{summary.duplicates} duplicates
                {' · '}{summary.rejected} rejected
                {summary.unregistered > 0 && ` · ${summary.unregistered} unregistered vehicles`}
                {summary.failed > 0 && ` · ${summary.failed} storage errors`}
              </div>
            )}
            {summary && summary.unregistered > 0 && (
              <p className="telemetry-ingestion-recovery" role="note">
                Register the vehicle in this organization with the same vehicle ID as your file, then retry.
              </p>
            )}
            {error && <div className="telemetry-ingestion-error" role="alert">{error}</div>}
          </>
        )}
      </div>
    </details>
  )
}

async function ingestBatch(
  organizationId: string,
  mode: ImportMode,
  records: readonly unknown[],
  replayId?: string,
): Promise<UniversalTelemetryIngestionResult> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data, error } = await supabase.functions.invoke<UniversalTelemetryIngestionResult>(
    'telemetry-ingest',
    {
      body: {
        organizationId,
        mode,
        records,
        ...(replayId ? { replayId } : {}),
      },
    },
  )
  if (error) throw new Error(error.message || 'The telemetry ingestion endpoint returned an error.')
  if (!data) throw new Error('The telemetry ingestion endpoint returned no result.')
  return data
}

function accumulateSummary(
  summary: IngestionSummary,
  result: UniversalTelemetryIngestionResult,
): void {
  summary.received += result.ingestion.receivedCount
  summary.persisted += result.persistence.persistedCount
  summary.duplicates += result.persistence.duplicateCount
  summary.rejected += result.persistence.rejectedCount + result.persistence.unregisteredCount
  summary.failed += result.persistence.failedCount
  summary.unregistered += result.persistence.unregisteredCount
}

function waitForReplayInterval(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, delayMs)
    const cancel = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}
