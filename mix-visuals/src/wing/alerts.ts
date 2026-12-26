import { create } from 'zustand'

export interface VisualAlert {
  critical: boolean
  high: boolean
  feedback: boolean
}

interface AlertsState {
  alerts: Record<string, VisualAlert>
  replace: (alerts: Record<string, VisualAlert>) => void
}

export const useAlerts = create<AlertsState>()((set) => ({
  alerts: {},
  replace: (alerts) => set((state) => {
    const next: Record<string, VisualAlert> = {}
    for (const [id, alert] of Object.entries(alerts)) {
      const old = state.alerts[id]
      next[id] = old && old.critical === alert.critical && old.high === alert.high && old.feedback === alert.feedback
        ? old
        : alert
    }
    return { alerts: next }
  }),
}))

export function notifySelection(id: string, contextMenu: boolean, x = 0, y = 0): void {
  window.dispatchEvent(new CustomEvent('wing-visual-selection', { detail: { id, contextMenu, x, y } }))
}
