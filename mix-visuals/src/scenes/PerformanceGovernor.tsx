import { addAfterEffect, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import { registerProbe } from '../app/diagnostics'
import { useSettingsStore, type Complexity } from '../state/settingsStore'
import { useUiStore, type QualityLevel } from '../state/uiStore'

const LEVELS: QualityLevel[] = ['low', 'medium', 'high']
const rank = (q: QualityLevel | Complexity) => LEVELS.indexOf(q)

/** Canvas pixel ratio for a quality level. */
export function dprFor(quality: QualityLevel): number {
  const device = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  if (quality === 'high') return Math.min(device, 2)
  if (quality === 'medium') return Math.min(device, 1.25)
  return 0.75
}

/** Steps visual quality down when frames drop and back up when there is headroom. */
export function nextQuality(
  current: QualityLevel,
  cap: Complexity,
  lowSamples: number,
  highSamples: number,
): QualityLevel {
  if (rank(current) > rank(cap)) return cap
  if (lowSamples >= 4 && rank(current) > 0) return LEVELS[rank(current) - 1]
  if (highSamples >= 12 && rank(current) < rank(cap)) return LEVELS[rank(current) + 1]
  return current
}

/**
 * Measures the real frame rate and drives adaptive quality. Measurements are
 * exposed through the `perf` diagnostics probe so tests report actual numbers.
 */
export function PerformanceGovernor() {
  const gl = useThree((s) => s.gl)
  const complexity = useSettingsStore((s) => s.complexity)
  const adaptive = useSettingsStore((s) => s.adaptiveQuality)
  const stats = useRef({
    frames: 0,
    time: 0,
    low: 0,
    high: 0,
    fps: 0,
    history: [] as number[],
    frameTimes: new Float32Array(600),
    frameIndex: 0,
    frameCount: 0,
    qualityChanges: 0,
    lastFrame: { calls: 0, triangles: 0, points: 0, lines: 0 },
    frameStart: 0,
    cpuTimes: new Float32Array(600),
    cpuIndex: 0,
    cpuCount: 0,
  })

  // Main-thread time spent per frame on analysis, animation and issuing draw calls.
  useEffect(
    () =>
      addAfterEffect(() => {
        const s = stats.current
        if (s.frameStart === 0) return
        s.cpuTimes[s.cpuIndex] = performance.now() - s.frameStart
        s.cpuIndex = (s.cpuIndex + 1) % s.cpuTimes.length
        s.cpuCount++
        s.frameStart = 0
      }),
    [],
  )

  // Count draw calls over the whole frame (scene plus every post-processing pass).
  useEffect(() => {
    const previous = gl.info.autoReset
    gl.info.autoReset = false
    return () => {
      gl.info.autoReset = previous
    }
  }, [gl])
  useFrame(() => {
    stats.current.frameStart = performance.now()
    const r = gl.info.render
    stats.current.lastFrame = { calls: r.calls, triangles: r.triangles, points: r.points, lines: r.lines }
    gl.info.reset()
  }, -100)

  useEffect(() => {
    const ui = useUiStore.getState()
    if (!adaptive) ui.setQuality(complexity)
    else if (rank(ui.quality) > rank(complexity)) ui.setQuality(complexity)
    else if (rank(ui.quality) < rank(complexity) && stats.current.history.length === 0) ui.setQuality(complexity)
  }, [adaptive, complexity])

  useEffect(
    () =>
      registerProbe('perf', () => {
        const s = stats.current
        const n = Math.min(s.frameCount, s.frameTimes.length)
        const times = Array.from(s.frameTimes.subarray(0, n)).sort((a, b) => a - b)
        const p95 = n > 0 ? times[Math.floor(n * 0.95)] : 0
        const mean = n > 0 ? times.reduce((a, b) => a + b, 0) / n : 0
        const cn = Math.min(s.cpuCount, s.cpuTimes.length)
        const cpu = Array.from(s.cpuTimes.subarray(0, cn)).sort((a, b) => a - b)
        return {
          fps: s.fps,
          averageFps: mean > 0 ? 1000 / mean : 0,
          p95FrameMs: p95,
          cpuFrameMs: cn > 0 ? cpu[Math.floor(cn * 0.5)] : 0,
          cpuP95FrameMs: cn > 0 ? cpu[Math.floor(cn * 0.95)] : 0,
          samples: n,
          history: [...s.history],
          quality: useUiStore.getState().quality,
          qualityChanges: s.qualityChanges,
          dpr: gl.getPixelRatio(),
          renderer: {
            geometries: gl.info.memory.geometries,
            textures: gl.info.memory.textures,
            programs: gl.info.programs?.length ?? 0,
            calls: s.lastFrame.calls,
            triangles: s.lastFrame.triangles,
            points: s.lastFrame.points,
            lines: s.lastFrame.lines,
          },
          webgl: gl.getContext() instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl1',
        }
      }),
    [gl],
  )

  useFrame((_, dt) => {
    const s = stats.current
    if (dt <= 0 || dt > 1) return
    s.frameTimes[s.frameIndex] = dt * 1000
    s.frameIndex = (s.frameIndex + 1) % s.frameTimes.length
    s.frameCount++
    s.frames++
    s.time += dt
    if (s.time < 0.5) return
    s.fps = s.frames / s.time
    s.frames = 0
    s.time = 0
    s.history.push(Math.round(s.fps * 10) / 10)
    if (s.history.length > 120) s.history.shift()
    const ui = useUiStore.getState()
    ui.setFps(s.fps)
    const settings = useSettingsStore.getState()
    if (!settings.adaptiveQuality) return
    s.low = s.fps < 40 ? s.low + 1 : 0
    s.high = s.fps > 57 ? s.high + 1 : 0
    const next = nextQuality(ui.quality, settings.complexity, s.low, s.high)
    if (next !== ui.quality) {
      s.low = 0
      s.high = 0
      s.qualityChanges++
      ui.setQuality(next)
    }
  })

  return null
}
