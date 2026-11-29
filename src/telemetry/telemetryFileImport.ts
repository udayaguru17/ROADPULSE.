export const MAX_TELEMETRY_IMPORT_FILE_BYTES = 2 * 1024 * 1024
export const MAX_TELEMETRY_IMPORT_RECORDS = 1_000

const REQUIRED_CSV_HEADERS = [
  'eventTimestamp',
  'latitude',
  'longitude',
  'speedKph',
  'providerEventId',
] as const
const REQUIRED_PROVIDER_HEADERS = ['sourceId', 'providerName', 'sourceType'] as const

export type TelemetryFileIdentityField = 'vehicleId' | 'deviceId'

export function parseTelemetryFileContents(
  contents: string,
  fileName: string,
  identityField: TelemetryFileIdentityField = 'vehicleId',
): readonly unknown[] {
  const extension = fileName.toLowerCase().split('.').pop()
  if (extension === 'json') return parseJsonRecords(contents)
  if (extension === 'csv') return parseCsvRecords(contents, identityField)
  throw new TypeError('Choose a .csv or .json telemetry file.')
}

function parseJsonRecords(contents: string): readonly unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch {
    throw new TypeError('The selected JSON file is not valid JSON.')
  }

  const records = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.records)
      ? parsed.records
      : isRecord(parsed) && Array.isArray(parsed.observations)
        ? parsed.observations
        : isRecord(parsed)
          ? [parsed]
          : undefined
  if (!records || records.length === 0) {
    throw new TypeError('The JSON file must contain one record or a non-empty records/observations array.')
  }
  if (records.length > MAX_TELEMETRY_IMPORT_RECORDS) {
    throw new RangeError(`A file may contain at most ${MAX_TELEMETRY_IMPORT_RECORDS} records.`)
  }
  return records
}

function parseCsvRecords(
  contents: string,
  identityField: TelemetryFileIdentityField,
): readonly unknown[] {
  const rows = parseCsvRows(contents.replace(/^\uFEFF/, ''))
  while (rows.length && rows[rows.length - 1].every((cell) => cell.trim() === '')) rows.pop()
  if (rows.length < 2) throw new TypeError('The CSV file must contain a header and at least one telemetry record.')

  const headers = rows[0].map((header) => header.trim())
  if (headers.some((header) => !header)) throw new TypeError('CSV column names cannot be empty.')
  if (new Set(headers).size !== headers.length) throw new TypeError('CSV column names must be unique.')
  const requiredHeaders = identityField === 'vehicleId'
    ? [identityField, ...REQUIRED_CSV_HEADERS, ...REQUIRED_PROVIDER_HEADERS]
    : [identityField, ...REQUIRED_CSV_HEADERS]
  const missingHeaders = requiredHeaders
    .filter((header) => !headers.includes(header))
  if (missingHeaders.length) {
    throw new TypeError(`The CSV file is missing required columns: ${missingHeaders.join(', ')}.`)
  }

  const dataRows = rows.slice(1).filter((row) => row.some((cell) => cell.trim() !== ''))
  if (dataRows.length > MAX_TELEMETRY_IMPORT_RECORDS) {
    throw new RangeError(`A file may contain at most ${MAX_TELEMETRY_IMPORT_RECORDS} records.`)
  }
  return dataRows.map((row, index) => {
    if (row.length !== headers.length) {
      throw new TypeError(`CSV record ${index + 2} has ${row.length} values; expected ${headers.length}.`)
    }
    return Object.fromEntries(headers.map((header, columnIndex) => [
      header,
      parseCsvValue(header, row[columnIndex]),
    ]))
  })
}

function parseCsvValue(header: string, rawValue: string): unknown {
  const value = rawValue.trim()
  if (!value) return undefined
  if (header === 'latitude' || header === 'longitude' || header === 'speedKph' ||
      header === 'headingDegrees' || header === 'gpsAccuracyMeters') {
    return Number(value)
  }
  if (header === 'eventTimestamp' && /^\d+(?:\.\d+)?$/.test(value)) {
    return Number(value)
  }
  return value
}

function parseCsvRows(contents: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let index = 0; index < contents.length; index += 1) {
    const character = contents[index]
    if (quoted) {
      if (character === '"') {
        if (contents[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += character
      }
      continue
    }

    if (character === '"' && field.length === 0) {
      quoted = true
    } else if (character === ',') {
      row.push(field)
      field = ''
    } else if (character === '\n') {
      row.push(field.replace(/\r$/, ''))
      rows.push(row)
      row = []
      field = ''
    } else {
      field += character
    }
  }

  if (quoted) throw new TypeError('The CSV file contains an unterminated quoted field.')
  if (field.length || row.length) {
    row.push(field.replace(/\r$/, ''))
    rows.push(row)
  }
  return rows
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
