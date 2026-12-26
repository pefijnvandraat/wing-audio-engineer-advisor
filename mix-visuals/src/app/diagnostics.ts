/**
 * Small registry of read-only diagnostics, exposed on `window.__MU3D__`.
 * Used by end-to-end tests to measure synchronization, performance and
 * resource usage in a real browser, and handy for troubleshooting.
 */
type Probe = () => unknown

const probes = new Map<string, Probe>()

export function registerProbe(name: string, probe: Probe): () => void {
  probes.set(name, probe)
  return () => {
    if (probes.get(name) === probe) probes.delete(name)
  }
}

export function readProbe(name: string): unknown {
  return probes.get(name)?.()
}

export function probeNames(): string[] {
  return [...probes.keys()]
}
