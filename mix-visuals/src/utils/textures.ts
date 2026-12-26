import * as THREE from 'three'

let glowTexture: THREE.Texture | null = null
let raysTexture: THREE.Texture | null = null

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) draw(ctx, size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** Shared radial glow sprite (created once, reused by every visual). */
export function getGlowTexture(): THREE.Texture {
  if (!glowTexture) {
    glowTexture = canvasTexture(128, (ctx, s) => {
      const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
      g.addColorStop(0, 'rgba(255,255,255,1)')
      g.addColorStop(0.2, 'rgba(255,255,255,0.55)')
      g.addColorStop(0.5, 'rgba(255,255,255,0.12)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, s, s)
    })
  }
  return glowTexture
}

/** Radial light-shaft sprite that imitates volumetric rays around the core. */
export function getRaysTexture(): THREE.Texture {
  if (!raysTexture) {
    raysTexture = canvasTexture(512, (ctx, s) => {
      const c = s / 2
      ctx.translate(c, c)
      let seed = 7
      const rand = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
      }
      for (let i = 0; i < 70; i++) {
        const angle = rand() * Math.PI * 2
        const width = 0.01 + rand() * 0.05
        const length = c * (0.55 + rand() * 0.45)
        const alpha = 0.05 + rand() * 0.16
        const g = ctx.createLinearGradient(0, 0, Math.cos(angle) * length, Math.sin(angle) * length)
        g.addColorStop(0, `rgba(255,255,255,${alpha})`)
        g.addColorStop(1, 'rgba(255,255,255,0)')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.arc(0, 0, length, angle - width, angle + width)
        ctx.closePath()
        ctx.fill()
      }
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, c)
      core.addColorStop(0, 'rgba(255,255,255,0.35)')
      core.addColorStop(0.3, 'rgba(255,255,255,0.05)')
      core.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = core
      ctx.fillRect(-c, -c, s, s)
    })
  }
  return raysTexture
}
