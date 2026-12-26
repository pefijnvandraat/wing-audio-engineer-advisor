import * as THREE from 'three'

export interface AdditiveMaterialOptions {
  vertexShader: string
  fragmentShader: string
  uniforms: Record<string, THREE.IUniform>
  side?: THREE.Side
}

/** Transparent, additive, depth-write-free shader material for glowing effects. */
export function createAdditiveMaterial(options: AdditiveMaterialOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: options.vertexShader,
    fragmentShader: options.fragmentShader,
    uniforms: options.uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: options.side ?? THREE.FrontSide,
  })
}

export function colorUniform(hex: string): THREE.IUniform<THREE.Color> {
  return { value: new THREE.Color(hex) }
}
