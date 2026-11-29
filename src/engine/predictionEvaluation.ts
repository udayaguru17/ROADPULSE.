import type {
  HistoricalSegmentObservation,
  PredictionEvaluation,
  TrafficForecast,
} from '../types/predictive.ts'

export function evaluateTrafficPredictions(
  forecasts: readonly TrafficForecast[],
  observations: readonly HistoricalSegmentObservation[],
  options: { toleranceMs?: number; minimumMatches?: number } = {},
): PredictionEvaluation {
  const toleranceMs = options.toleranceMs ?? 60_000
  const minimumMatches = options.minimumMatches ?? 3
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0 ||
    !Number.isInteger(minimumMatches) || minimumMatches < 1) {
    throw new RangeError('Prediction evaluation requires a non-negative tolerance and a positive match count.')
  }
  const observationsBySegment = new Map<string, HistoricalSegmentObservation[]>()
  for (const item of observations) {
    if (!Number.isFinite(item.timestamp) || item.timestamp < 0 ||
      typeof item.segmentId !== 'string' || item.segmentId.length === 0 ||
      !Number.isFinite(item.averageSpeedKph) || item.averageSpeedKph < 0 ||
      typeof item.congestionDataAvailable !== 'boolean' ||
      typeof item.isCongested !== 'boolean') continue
    const segmentRows = observationsBySegment.get(item.segmentId) ?? []
    segmentRows.push(item)
    observationsBySegment.set(item.segmentId, segmentRows)
  }
  for (const rows of observationsBySegment.values()) {
    rows.sort((left, right) => left.timestamp - right.timestamp)
  }
  const matched: Array<{ error: number; predictedCongestion: boolean; actualCongestion: boolean }> = []
  for (const forecast of forecasts) {
    if (forecast.status !== 'available' ||
      forecast.expectedSpeedKph === null || !Number.isFinite(forecast.expectedSpeedKph) ||
      !Number.isFinite(forecast.targetAt)) continue
    const segmentRows = observationsBySegment.get(forecast.segmentId) ?? []
    const firstEligibleIndex = lowerBound(segmentRows, forecast.targetAt)
    let observation: HistoricalSegmentObservation | undefined
    for (let index = firstEligibleIndex; index < segmentRows.length; index += 1) {
      const candidate = segmentRows[index]
      if (candidate.timestamp > forecast.targetAt + toleranceMs) break
      if (candidate.congestionDataAvailable) {
        observation = candidate
        break
      }
    }
    if (!observation) continue
    matched.push({
      error: forecast.expectedSpeedKph - observation.averageSpeedKph,
      predictedCongestion: forecast.congestionLikelihood === 'likely',
      actualCongestion: observation.isCongested,
    })
  }
  if (matched.length < minimumMatches) {
    return {
      status: 'insufficient-data',
      matchedPredictionCount: matched.length,
      meanAbsoluteError: null,
      rootMeanSquareError: null,
      falsePositiveCount: null,
      falseNegativeCount: null,
      truePositiveCount: null,
      trueNegativeCount: null,
      limitation: `INSUFFICIENT DATA: ${matched.length} forecasts have subsequent labelled observations; at least ${minimumMatches} matches are required. No accuracy or false-positive claim is made.`,
    }
  }
  const absoluteError = matched.reduce((sum, item) => sum + Math.abs(item.error), 0) / matched.length
  const squaredError = matched.reduce((sum, item) => sum + item.error ** 2, 0) / matched.length
  const confusion = matched.reduce((counts, item) => {
    if (item.predictedCongestion && item.actualCongestion) counts.truePositive += 1
    else if (item.predictedCongestion) counts.falsePositive += 1
    else if (item.actualCongestion) counts.falseNegative += 1
    else counts.trueNegative += 1
    return counts
  }, { truePositive: 0, falsePositive: 0, falseNegative: 0, trueNegative: 0 })
  return {
    status: 'available',
    matchedPredictionCount: matched.length,
    meanAbsoluteError: round(absoluteError, 2),
    rootMeanSquareError: round(Math.sqrt(squaredError), 2),
    falsePositiveCount: confusion.falsePositive,
    falseNegativeCount: confusion.falseNegative,
    truePositiveCount: confusion.truePositive,
    trueNegativeCount: confusion.trueNegative,
    limitation: 'Evaluation uses only forecasts with subsequent same-segment labelled observations. Congestion is classified positive only for the “likely” forecast label; simulation-derived labels are not external ground truth.',
  }
}

function lowerBound(rows: readonly HistoricalSegmentObservation[], timestamp: number): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (rows[middle].timestamp < timestamp) low = middle + 1
    else high = middle
  }
  return low
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
