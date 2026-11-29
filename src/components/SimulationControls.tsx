import { Pause, Play, RotateCcw, Zap } from 'lucide-react'
import type { SimulationSnapshot } from '../types/mobility'

type SimulationControlsProps = {
  snapshot: SimulationSnapshot
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onReset: () => void
  onSpeedChange: (value: number) => void
  compact?: boolean
}

export function SimulationControls({
  snapshot,
  onStart,
  onPause,
  onResume,
  onReset,
  onSpeedChange,
  compact = false,
}: SimulationControlsProps) {
  const running = snapshot.status === 'running'
  const playbackAction = running
    ? { label: 'Pause simulation', text: 'Pause', icon: Pause, action: onPause }
    : snapshot.tick === 0
      ? { label: 'Start simulation', text: 'Start', icon: Play, action: onStart }
      : { label: 'Resume simulation', text: 'Resume', icon: Play, action: onResume }
  const PlaybackIcon = playbackAction.icon

  return (
    <div className={`simulation-controls${compact ? ' simulation-controls--compact' : ''}`}>
      <div className={`simulation-state simulation-state--${snapshot.status}`}>
        <span className="simulation-state-dot" />
        <span>{running ? 'SIMULATION RUNNING' : 'SIMULATION PAUSED'}</span>
      </div>
      <div className="simulation-actions">
        <button
          aria-label={playbackAction.label}
          className="simulation-play-button"
          onClick={playbackAction.action}
          type="button"
        >
          <PlaybackIcon size={14} fill={running ? 'none' : 'currentColor'} />
          <span>{playbackAction.text}</span>
        </button>
        <label className="simulation-speed">
          <Zap size={13} aria-hidden="true" />
          <span className="visually-hidden">Simulation speed</span>
          <select
            aria-label="Simulation speed"
            onChange={(event) => onSpeedChange(Number(event.target.value))}
            value={snapshot.speedMultiplier}
          >
            {[0.5, 1, 2, 4].map((speed) => (
              <option key={speed} value={speed}>{speed}×</option>
            ))}
          </select>
        </label>
        <button aria-label="Reset simulation" className="simulation-reset-button" onClick={onReset} type="button">
          <RotateCcw size={14} />
          <span>Reset</span>
        </button>
      </div>
    </div>
  )
}
