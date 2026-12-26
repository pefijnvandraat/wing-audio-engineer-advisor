/**
 * Shared audio domain types.
 *
 * A "stem" is one separated component of a song (vocals, drums, ...). The
 * special kind `mix` is used when no separation is available and the whole
 * song is visualized as a single entity.
 */
export type StemKind =
  | 'vocals'
  | 'drums'
  | 'bass'
  | 'piano'
  | 'guitar'
  | 'strings'
  | 'other'
  | 'mix'

/** `live` is a microphone, audio interface or mixing desk input, analysed as one whole mix. */
export type TrackSource = 'separated' | 'mix' | 'demo' | 'live'

export interface StemDescriptor {
  /** Unique id within the loaded track (usually equal to the kind). */
  id: string
  kind: StemKind
  label: string
}

export interface LoadedStem extends StemDescriptor {
  buffer: AudioBuffer
}

/**
 * Normalized, smoothed audio features for one stem. Values are 0..1 unless
 * noted otherwise. Instances are mutated in place once per animation frame so
 * the render loop never allocates.
 */
export interface AudioFeatures {
  /** Smoothed loudness mapped from dBFS onto 0..1 (sensitivity applied). */
  level: number
  /** Raw linear RMS amplitude of the latest analysis window. */
  rms: number
  /** Raw linear peak amplitude of the latest analysis window. */
  peak: number
  /** Smoothed band energies (20-250 Hz, 250-2000 Hz, 2-16 kHz). */
  low: number
  mid: number
  high: number
  /** Spectral flux normalized against its recent maximum. */
  flux: number
  /** True only on the frame where an onset/transient was detected. */
  onset: boolean
  /** Strength of the most recent onset (0..1). */
  onsetStrength: number
  /** Seconds since the last onset. */
  timeSinceOnset: number
  /** Total onsets detected since the track was loaded (diagnostics). */
  onsetCount: number
  /** Onset-triggered envelope: jumps on transients, decays smoothly. */
  pulse: number
  /** Estimated fundamental frequency (Hz) when the estimate is reliable. */
  pitchHz: number | null
  /** Confidence of the pitch estimate (0..1). */
  pitchConfidence: number
  /** Log-scaled pitch position (0..1), held when the estimate is unreliable. */
  pitchNorm: number
  /** Slow "is this instrument playing" measure used for prominence. */
  activity: number
  /** Normalized log-spaced spectrum (SPECTRUM_BANDS values). */
  spectrum: Float32Array
}

export interface GlobalFeatures {
  /** Overall musical intensity across all stems (0..1). */
  intensity: number
  /** Long-term intensity (several seconds). */
  longIntensity: number
  /** Rising-intensity measure over the last seconds (0..1). */
  crescendo: number
  /** 1 while the music is quiet, fading to 0 when it is loud. */
  quiet: number
  /** True only on the frame where a crescendo climax is detected. */
  climax: boolean
  /** Decaying envelope triggered by climax events. */
  climaxPulse: number
}

export const SPECTRUM_BANDS = 32

export function createAudioFeatures(): AudioFeatures {
  return {
    level: 0,
    rms: 0,
    peak: 0,
    low: 0,
    mid: 0,
    high: 0,
    flux: 0,
    onset: false,
    onsetStrength: 0,
    timeSinceOnset: 999,
    onsetCount: 0,
    pulse: 0,
    pitchHz: null,
    pitchConfidence: 0,
    pitchNorm: 0.5,
    activity: 0,
    spectrum: new Float32Array(SPECTRUM_BANDS),
  }
}

export function createGlobalFeatures(): GlobalFeatures {
  return {
    intensity: 0,
    longIntensity: 0,
    crescendo: 0,
    quiet: 1,
    climax: false,
    climaxPulse: 0,
  }
}

/** Stems whose sound usually has a single dominant pitch worth estimating. */
export const PITCHED_KINDS: ReadonlySet<StemKind> = new Set<StemKind>([
  'vocals',
  'bass',
  'piano',
  'guitar',
  'strings',
])

export const STEM_LABELS: Record<StemKind, string> = {
  vocals: 'Vocals',
  drums: 'Drums',
  bass: 'Bass',
  piano: 'Piano',
  guitar: 'Guitar',
  strings: 'Strings',
  other: 'Other instruments',
  mix: 'Full mix',
}

export const KNOWN_KINDS: readonly StemKind[] = [
  'vocals',
  'drums',
  'bass',
  'piano',
  'guitar',
  'strings',
  'other',
  'mix',
]

export function toStemKind(value: string): StemKind {
  return (KNOWN_KINDS as readonly string[]).includes(value) ? (value as StemKind) : 'other'
}
