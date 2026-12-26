import * as THREE from 'three'
import { hzToStageUnit } from '../../audio/analysis/soundstage'
import type { ScreenRect, StagePerspective } from '../../state/uiStore'

/**
 * World layout of the Soundstage: x = stereo position (left to right),
 * y = frequency on a logarithmic scale (20 Hz at the floor, 22 kHz at the top),
 * z = depth estimate (front, towards the listener, to back).
 */
export const STAGE_WIDTH = 16
export const STAGE_HEIGHT = 11
export const STAGE_DEPTH = 10

export function panToX(pan: number): number {
  return (pan * STAGE_WIDTH) / 2
}

export function freqToY(hz: number, topHz: number): number {
  return hzToStageUnit(hz, topHz) * STAGE_HEIGHT
}

/** Depth 0 (front, direct) is nearest to the listener; 1 (back, diffuse) is furthest away. */
export function depthToZ(depth: number): number {
  return (0.5 - depth) * STAGE_DEPTH
}

/** Frequencies with a grid line and label. */
export const FREQ_TICKS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]

export function formatHz(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000
    return `${k >= 10 || Number.isInteger(k) ? Math.round(k) : k.toFixed(1)} kHz`
  }
  return `${Math.round(hz)} Hz`
}

export interface CameraPose {
  position: [number, number, number]
  target: [number, number, number]
}

/** Camera angles: the listener's view, a stage plot from above, and a side view showing depth against frequency. */
export const STAGE_CAMERA_POSES: Record<StagePerspective, CameraPose> = {
  front: { position: [0, 6.2, 21.5], target: [0, 4, 0] },
  top: { position: [0, 24, 2.2], target: [0, 0, 0.4] },
  side: { position: [22, 5.5, 0.4], target: [0, 4, 0] },
}

export const STAGE_PERSPECTIVE_LABELS: Record<StagePerspective, { name: string; description: string }> = {
  front: { name: 'Front', description: 'Listener view: left to right and low to high' },
  top: { name: 'Top', description: 'Stage plot from above: left to right and front to back' },
  side: { name: 'Side', description: 'Side view: front to back and low to high' },
}

/** The canvas and the part of it that panels and the legend leave free (CSS pixels). */
export interface StageView {
  width: number
  height: number
  /** Vertical field of view in degrees. */
  fov: number
  free: ScreenRect | null
  showGrid: boolean
  showDepth: boolean
}

interface KeyPoint {
  p: THREE.Vector3
  /** Pixel offset of a text label's centre from its anchor, and its half size; shapes get a small margin. */
  dx: number
  padX: number
  padY: number
}

function keyPoints(perspective: StagePerspective, showGrid: boolean, showDepth: boolean): KeyPoint[] {
  const w = STAGE_WIDTH / 2
  const d = STAGE_DEPTH / 2
  const pts: KeyPoint[] = []
  const add = (x: number, y: number, z: number, dx = 0, padX = 6, padY = 6) =>
    pts.push({ p: new THREE.Vector3(x, y, z), dx, padX, padY })
  for (const x of [-w, w]) for (const y of [0, STAGE_HEIGHT]) for (const z of [-d, d]) add(x, y, z)
  if (!showGrid) return pts
  if (perspective !== 'top') {
    add(-w - 0.9, 0, -d, -14, 22, 8)
    add(-w - 0.9, STAGE_HEIGHT + 0.75, -d, -42, 62, 10)
  }
  if (perspective !== 'side') for (const x of [-w, 0, w]) add(x, -0.55, d + 0.4, 0, 24, 10)
  if (showDepth) for (const z of [-d, d]) add(w + 0.8, 0, z, 66, 68, 10)
  return pts
}

/**
 * Camera pose that shows the whole stage, with its axis labels, inside the
 * free part of the window: the camera keeps the perspective's viewing
 * direction, moves back until everything fits and then shifts sideways so the
 * stage is centred between the panels and above the legend.
 */
export function fitStagePose(perspective: StagePerspective, view: StageView): CameraPose {
  const base = STAGE_CAMERA_POSES[perspective]
  const dir = new THREE.Vector3(...base.position).sub(new THREE.Vector3(...base.target)).normalize()
  const width = Math.max(1, view.width)
  const height = Math.max(1, view.height)
  const free = view.free ?? { left: 0, top: 0, right: width, bottom: height }
  const margin = 10
  const freeW = Math.max(60, free.right - free.left - 2 * margin)
  const freeH = Math.max(60, free.bottom - free.top - 2 * margin)
  const freeX = (free.left + free.right) / 2
  const freeY = (free.top + free.bottom) / 2

  const cam = new THREE.PerspectiveCamera(view.fov, width / height, 0.1, 1000)
  const pts = keyPoints(perspective, view.showGrid, view.showDepth)
  const target = new THREE.Vector3(0, STAGE_HEIGHT / 2, 0)
  const v = new THREE.Vector3()
  const right = new THREE.Vector3()
  const up = new THREE.Vector3()

  const place = (distance: number) => {
    cam.position.copy(target).addScaledVector(dir, distance)
    cam.lookAt(target)
    cam.updateMatrixWorld()
  }
  const bounds = (distance: number) => {
    place(distance)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const k of pts) {
      v.copy(k.p).applyMatrix4(cam.matrixWorldInverse)
      if (v.z > -0.5) return null
      v.applyMatrix4(cam.projectionMatrix)
      const x = ((v.x + 1) / 2) * width + k.dx
      const y = ((1 - v.y) / 2) * height
      minX = Math.min(minX, x - k.padX)
      maxX = Math.max(maxX, x + k.padX)
      minY = Math.min(minY, y - k.padY)
      maxY = Math.max(maxY, y + k.padY)
    }
    return { w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 }
  }

  let distance = new THREE.Vector3(...base.position).distanceTo(new THREE.Vector3(...base.target))
  for (let pass = 0; pass < 3; pass++) {
    let lo = 4
    let hi = 90
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2
      const b = bounds(mid)
      if (b && b.w <= freeW && b.h <= freeH) hi = mid
      else lo = mid
    }
    distance = hi
    const b = bounds(distance)
    if (!b) break
    const unitsPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) * distance) / height
    right.setFromMatrixColumn(cam.matrixWorld, 0)
    up.setFromMatrixColumn(cam.matrixWorld, 1)
    target.addScaledVector(right, (b.cx - freeX) * unitsPerPx).addScaledVector(up, (freeY - b.cy) * unitsPerPx)
  }
  place(distance)
  return { position: cam.position.toArray() as [number, number, number], target: target.toArray() as [number, number, number] }
}

/** Where each stem's centre currently appears in the Soundstage, for camera focus and diagnostics. */
export const stagePositions = new Map<string, THREE.Vector3>()
