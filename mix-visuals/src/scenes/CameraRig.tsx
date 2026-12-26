import { OrbitControls } from '@react-three/drei'
import { invalidate, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef, type ComponentRef } from 'react'
import * as THREE from 'three'
import { registerProbe } from '../app/diagnostics'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { fovForAspect } from './orbitLayout'
import { slotPositions } from './slotRegistry'
import { fitStagePose, stagePositions, type StageView } from './soundstage/stageLayout'

export const DEFAULT_CAMERA_POSITION: [number, number, number] = [0, 17, 24.5]
const DEFAULT_POS = new THREE.Vector3(...DEFAULT_CAMERA_POSITION)
const ORIGIN = new THREE.Vector3()

interface CanvasSize {
  width: number
  height: number
  left: number
  top: number
}

function stageView(size: CanvasSize, fov: number): StageView {
  const vp = useUiStore.getState().stageViewport
  const s = useSettingsStore.getState()
  return {
    width: size.width,
    height: size.height,
    fov,
    free: vp && {
      left: vp.left - size.left,
      right: vp.right - size.left,
      top: vp.top - size.top,
      bottom: vp.bottom - size.top,
    },
    showGrid: s.stageShowGrid,
    showDepth: s.stageShowDepth,
  }
}

/** Changes whenever the Soundstage home pose would change, so a running camera move can follow the layout. */
function homeKey(size: CanvasSize, fov: number): string {
  const ui = useUiStore.getState()
  if (ui.sceneView !== 'soundstage') return 'universe'
  return JSON.stringify([ui.stagePerspective, stageView(size, fov)])
}

/**
 * Where the camera rests for the current view: the universe overview, or the
 * chosen Soundstage angle, framed to fit between the panels.
 */
function homePose(size: CanvasSize, fov: number): { position: THREE.Vector3; target: THREE.Vector3 } {
  const ui = useUiStore.getState()
  if (ui.sceneView === 'soundstage') {
    const pose = fitStagePose(ui.stagePerspective, stageView(size, fov))
    return { position: new THREE.Vector3(...pose.position), target: new THREE.Vector3(...pose.target) }
  }
  const scale = useStemsStore.getState().stems.length > 32 ? 1.3 : 1
  return { position: DEFAULT_POS.clone().multiplyScalar(scale), target: ORIGIN.clone() }
}

/** Positions of the shapes the camera can focus on in the current view. */
function focusPositions(): Map<string, THREE.Vector3> {
  return useUiStore.getState().sceneView === 'soundstage' ? stagePositions : slotPositions
}

/** Mouse orbit (left drag), zoom (wheel), pan (right drag), auto-orbit, reset and focus. */
export function CameraRig() {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const camera = useThree((s) => s.camera)
  const gl = useThree((s) => s.gl)
  const size = useThree((s) => s.size)
  const cameraSpeed = useSettingsStore((s) => s.cameraSpeed)
  const autoOrbit = useSettingsStore((s) => s.autoOrbit)
  const resetToken = useUiStore((s) => s.cameraResetToken)
  const focusToken = useUiStore((s) => s.focusToken)
  const viewMode = useUiStore((s) => s.sceneView)
  const perspectiveToken = useUiStore((s) => s.stagePerspectiveToken)
  const anim = useRef({ active: false, home: false, homeKey: '', toPos: new THREE.Vector3(), toTarget: new THREE.Vector3() })
  const firstView = useRef(true)
  const savedViews = useRef(new Map<string, { position: THREE.Vector3; target: THREE.Vector3; atHome: boolean }>())
  /** The camera rests at the home pose: not moved by the user or a focus since. */
  const atHome = useRef(false)

  const fov = () => (camera instanceof THREE.PerspectiveCamera ? camera.fov : 50)

  const goHome = () => {
    const a = anim.current
    const home = homePose(size, fov())
    a.active = true
    a.home = true
    a.homeKey = homeKey(size, fov())
    a.toPos.copy(home.position)
    a.toTarget.copy(home.target)
  }
  const goHomeRef = useRef(goHome)
  goHomeRef.current = goHome

  // Hiding or showing the controls or a side panel changes the free area: a Soundstage camera at home moves to the new fit.
  // The free area is measured a moment later, so follow its changes for a second after the layout change.
  useEffect(() => {
    let followUntil = 0
    return useUiStore.subscribe((s, prev) => {
      const a = anim.current
      if (s.viewMode !== 'soundstage' || !(a.active ? a.home : atHome.current)) return
      const layout = s.controlsHidden !== prev.controlsHidden || s.leftPanelOpen !== prev.leftPanelOpen || s.rightPanelOpen !== prev.rightPanelOpen
      if (layout) followUntil = performance.now() + 1000
      if (layout || (s.stageViewport !== prev.stageViewport && performance.now() < followUntil)) goHomeRef.current()
    })
  }, [])

  useEffect(() => {
    if (resetToken === 0 || useUiStore.getState().viewMode === 'spectrum') return
    goHome()
  }, [resetToken])

  useEffect(() => {
    if (firstView.current) {
      firstView.current = false
    } else {
      const saved = savedViews.current.get(viewMode)
      const c = controls.current
      if (saved && !saved.atHome && c) {
        anim.current.active = false
        atHome.current = false
        camera.position.copy(saved.position)
        c.target.copy(saved.target)
        c.update()
        invalidate()
      } else {
        goHome()
      }
    }
    return () => {
      const c = controls.current
      if (c) savedViews.current.set(viewMode, {
        position: camera.position.clone(), target: c.target.clone(), atHome: atHome.current
      })
    }
  }, [viewMode])

  useEffect(() => {
    if (perspectiveToken === 0) return
    goHome()
  }, [perspectiveToken])

  useEffect(() => {
    if (focusToken === 0 || useUiStore.getState().viewMode === 'spectrum') return
    const id = useStemsStore.getState().selectedId
    const c = controls.current
    const p = id ? focusPositions().get(id) : undefined
    if (!p || !c) return
    atHome.current = false
    const dir = camera.position.clone().sub(c.target).normalize()
    anim.current.active = true
    anim.current.home = false
    anim.current.toTarget.copy(p)
    anim.current.toPos.copy(p).addScaledVector(dir, 10).add(new THREE.Vector3(0, 1.5, 0))
  }, [focusToken, camera])

  useEffect(() => {
    const c = controls.current
    if (!c) return
    const stop = () => {
      anim.current.active = false
      atHome.current = false
    }
    c.addEventListener('start', stop)
    return () => c.removeEventListener('start', stop)
  }, [])

  useEffect(() => {
    const canvas = gl.domElement
    canvas.tabIndex = 0
    const keydown = (event: KeyboardEvent) => {
      const c = controls.current
      if (!c || useUiStore.getState().viewMode === 'spectrum') return
      if (event.key === 'Home') {
        event.preventDefault()
        useUiStore.getState().requestCameraReset()
        invalidate()
        return
      }
      const spherical = new THREE.Spherical().setFromVector3(camera.position.clone().sub(c.target))
      if (event.key === 'ArrowLeft') spherical.theta += 0.12
      else if (event.key === 'ArrowRight') spherical.theta -= 0.12
      else if (event.key === 'ArrowUp') spherical.phi = Math.max(0.1, spherical.phi - 0.1)
      else if (event.key === 'ArrowDown') spherical.phi = Math.min(Math.PI - 0.1, spherical.phi + 0.1)
      else if (event.key === '+' || event.key === '=') spherical.radius = Math.max(5, spherical.radius / 1.15)
      else if (event.key === '-') spherical.radius = Math.min(120, spherical.radius * 1.15)
      else return
      event.preventDefault()
      anim.current.active = false
      atHome.current = false
      camera.position.copy(new THREE.Vector3().setFromSpherical(spherical).add(c.target))
      c.update()
      invalidate()
    }
    canvas.addEventListener('keydown', keydown)
    return () => canvas.removeEventListener('keydown', keydown)
  }, [camera, gl])

  useEffect(
    () =>
      registerProbe('camera', () => {
        const c = controls.current
        return {
          position: camera.position.toArray(),
          target: c ? c.target.toArray() : [0, 0, 0],
          distance: c ? camera.position.distanceTo(c.target) : 0,
          autoRotate: c?.autoRotate ?? false,
          animating: anim.current.active,
        }
      }),
    [camera],
  )

  // Narrow or portrait windows get a wider view, so the whole ring stays visible.
  useEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return
    camera.fov = fovForAspect(size.width / Math.max(1, size.height))
    camera.updateProjectionMatrix()
  }, [camera, size])
  // Where each instrument currently appears on screen (CSS pixels), for tests and diagnostics.
  useEffect(
    () =>
      registerProbe('slots', () => {
        const out: Record<string, { x: number; y: number; visible: boolean }> = {}
        const v = new THREE.Vector3()
        for (const [id, p] of focusPositions()) {
          v.copy(p).project(camera)
          out[id] = {
            x: size.left + ((v.x + 1) / 2) * size.width,
            y: size.top + ((1 - v.y) / 2) * size.height,
            visible: v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1,
          }
        }
        return out
      }),
    [camera, size],
  )

  useFrame((_, dt) => {
    const a = anim.current
    const c = controls.current
    if (!a.active || !c) return
    if (a.home) {
      // Panels and the legend can still be settling right after a view change: keep aiming at the current fit.
      const key = homeKey(size, fov())
      if (key !== a.homeKey) {
        const home = homePose(size, fov())
        a.homeKey = key
        a.toPos.copy(home.position)
        a.toTarget.copy(home.target)
      }
    }
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 4)
    camera.position.lerp(a.toPos, k)
    c.target.lerp(a.toTarget, k)
    c.update()
    if (camera.position.distanceTo(a.toPos) < 0.02 && c.target.distanceTo(a.toTarget) < 0.02) {
      a.active = false
      atHome.current = a.home
    } else invalidate()
  })

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      rotateSpeed={0.55 * Math.max(0.1, cameraSpeed)}
      zoomSpeed={0.8}
      panSpeed={0.7 * Math.max(0.3, cameraSpeed)}
      autoRotate={autoOrbit && viewMode === 'universe'}
      autoRotateSpeed={0.45 * cameraSpeed}
      minDistance={4}
      maxDistance={90}
      enablePan
      screenSpacePanning
    />
  )
}
