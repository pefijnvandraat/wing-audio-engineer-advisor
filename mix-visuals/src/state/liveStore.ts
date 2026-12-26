import { create } from 'zustand'
import type { LiveDevice, LiveErrorKind } from '../audio/live/LiveCapture'
import type { LiveMode } from '../audio/live/rigs'
import type { AiReady, BridgeDeviceInfo } from '../audio/live/services'
import { defaultAssignments, PROVISIONAL_CHANNELS, type StudioAssignment } from '../audio/live/studio'

export type { LiveMode }

/**
 * idle: never started. requesting: waiting for the browser's permission, the
 * device or the local service. live: analysing. stopped: the user stopped it
 * or chose a file. disconnected: the device or service went away. error: it
 * could not start.
 */
export type LiveStatus = 'idle' | 'requesting' | 'live' | 'stopped' | 'disconnected' | 'error'

/** Both sources expose only the inputs their driver and capture path deliver. */
export type StudioSource = 'browser' | 'bridge'

export interface ActiveInput {
  mode: LiveMode
  studioSource: StudioSource | null
  deviceId: string
  label: string
  channels: number | null
  sampleRate: number | null
  processing: string[]
}

export interface AiSession {
  phase: 'connecting' | 'preparing' | 'running'
  message: string
  ready: AiReady | null
  /** Seconds the parts currently play behind the input. */
  delaySeconds: number | null
  /** Input the service skipped because separation fell behind. */
  skippedSeconds: number
  /** Results dropped because the page read them too slowly. */
  droppedChunks: number
  /** Results that arrived too late and were cut. */
  lateChunks: number
  forwardSeconds: number | null
  /** Input blocks not sent because the connection was backed up. */
  unsentBlocks: number
}

export type BridgeListState = 'idle' | 'loading' | 'ready' | 'error'

interface LiveState {
  status: LiveStatus
  /** Plain-language reason for 'error' and 'disconnected'. */
  message: string | null
  errorKind: LiveErrorKind | 'service' | 'mapping' | null
  devices: LiveDevice[]
  /** False until the browser shows device names, which it does only after access is allowed. */
  labelled: boolean
  /** '' means the browser's default input. */
  selectedDeviceId: string
  browserChannels: number | null
  active: ActiveInput | null
  /** The system paused the input without ending it. */
  muted: boolean
  dialogOpen: boolean
  /** Mode chosen in the dialog; `active.mode` is the one running. */
  mode: LiveMode
  studioSource: StudioSource
  /** Studio mapping being edited; applied at Start or with "Apply mapping". */
  assignments: StudioAssignment[]
  /** Mapping the running Studio input uses. */
  appliedAssignments: StudioAssignment[] | null
  bridgeDevices: BridgeDeviceInfo[]
  bridgeDeviceId: string
  bridgeList: BridgeListState
  bridgeMessage: string | null
  ai: AiSession | null
  setDialogOpen: (open: boolean) => void
  selectDevice: (id: string) => void
  setDevices: (devices: LiveDevice[], labelled: boolean) => void
  setRequesting: () => void
  setLive: (active: ActiveInput) => void
  setStopped: () => void
  setDisconnected: (message: string) => void
  setError: (kind: LiveState['errorKind'], message: string) => void
  setMuted: (muted: boolean) => void
  setMode: (mode: LiveMode) => void
  setStudioSource: (source: StudioSource) => void
  setAssignments: (list: StudioAssignment[]) => void
  setAppliedAssignments: (list: StudioAssignment[] | null) => void
  setBridgeList: (state: BridgeListState, devices?: BridgeDeviceInfo[], message?: string | null) => void
  selectBridgeDevice: (id: string) => void
  setAi: (ai: AiSession | null) => void
  patchAi: (patch: Partial<AiSession>) => void
}

/** Studio mapping for a fresh choice of input: one part per channel, named by the device when it can. */
function mappingFor(devices: BridgeDeviceInfo[], deviceId: string): StudioAssignment[] {
  const device = devices.find((d) => d.id === deviceId)
  return device ? defaultAssignments(device.channels, device.channelNames) : []
}

function chooseBrowser(s: LiveState, selectedDeviceId: string): Partial<LiveState> {
  if (selectedDeviceId === s.selectedDeviceId) return {}
  const running = s.active?.studioSource === 'browser' && s.active.deviceId === selectedDeviceId
  const browserChannels = running ? (s.active?.channels ?? 1) : null
  const mapping = running && s.appliedAssignments ? s.appliedAssignments : defaultAssignments(PROVISIONAL_CHANNELS)
  return { selectedDeviceId, browserChannels, assignments: s.studioSource === 'browser' ? mapping : s.assignments }
}

export const useLiveStore = create<LiveState>()((set) => ({
  status: 'idle',
  message: null,
  errorKind: null,
  devices: [],
  labelled: false,
  selectedDeviceId: '',
  browserChannels: null,
  active: null,
  muted: false,
  dialogOpen: false,
  mode: 'mix',
  studioSource: 'browser',
  assignments: defaultAssignments(PROVISIONAL_CHANNELS),
  appliedAssignments: null,
  bridgeDevices: [],
  bridgeDeviceId: '',
  bridgeList: 'idle',
  bridgeMessage: null,
  ai: null,
  setDialogOpen: (dialogOpen) => set({ dialogOpen }),
  selectDevice: (id) => set((s) => chooseBrowser(s, id)),
  setDevices: (devices, labelled) =>
    set((s) => ({
      devices,
      labelled,
      // Keep the choice only while that device still exists.
      ...(!devices.some((d) => d.id === s.selectedDeviceId) ? chooseBrowser(s, '') : {}),
    })),
  setRequesting: () => set({ status: 'requesting', message: null, errorKind: null, active: null, ai: null, appliedAssignments: null }),
  setLive: (active) =>
    set((s) => ({
      status: 'live',
      active,
      selectedDeviceId: active.studioSource === 'bridge' ? s.selectedDeviceId : active.deviceId,
      browserChannels: active.studioSource === 'browser' ? (active.channels ?? 1) : s.browserChannels,
      message: null,
      errorKind: null,
      muted: false,
    })),
  setStopped: () => set({ status: 'stopped', active: null, muted: false, ai: null, appliedAssignments: null }),
  setDisconnected: (message) =>
    set({ status: 'disconnected', active: null, muted: false, message, errorKind: null, ai: null, appliedAssignments: null }),
  setError: (errorKind, message) =>
    set({ status: 'error', active: null, muted: false, message, errorKind, ai: null, appliedAssignments: null }),
  setMuted: (muted) => set({ muted }),
  setMode: (mode) => set({ mode }),
  setStudioSource: (studioSource) =>
    set((s) => {
      const id = studioSource === 'browser' ? s.selectedDeviceId : s.bridgeDeviceId
      const running = s.active?.studioSource === studioSource && s.active.deviceId === id
      const assignments = running && s.appliedAssignments
        ? s.appliedAssignments
        : studioSource === 'browser' ? defaultAssignments(s.browserChannels ?? PROVISIONAL_CHANNELS) : mappingFor(s.bridgeDevices, id)
      return { studioSource, assignments }
    }),
  setAssignments: (assignments) => set({ assignments }),
  setAppliedAssignments: (appliedAssignments) => set({ appliedAssignments }),
  setBridgeList: (bridgeList, devices, message = null) =>
    set((s) => {
      if (!devices) return { bridgeList, bridgeMessage: message }
      const keep = devices.some((d) => d.id === s.bridgeDeviceId)
      const bridgeDeviceId = keep ? s.bridgeDeviceId : (devices[0]?.id ?? '')
      const changed = bridgeDeviceId !== s.bridgeDeviceId
      return {
        bridgeList,
        bridgeMessage: message,
        bridgeDevices: devices,
        bridgeDeviceId,
        assignments: changed && s.studioSource === 'bridge' ? mappingFor(devices, bridgeDeviceId) : s.assignments,
      }
    }),
  selectBridgeDevice: (bridgeDeviceId) =>
    set((s) => ({
      bridgeDeviceId,
      assignments: s.studioSource === 'bridge' ? mappingFor(s.bridgeDevices, bridgeDeviceId) : s.assignments,
    })),
  setAi: (ai) => set({ ai }),
  patchAi: (patch) => set((s) => (s.ai ? { ai: { ...s.ai, ...patch } } : {})),
}))
