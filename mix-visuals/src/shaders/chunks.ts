/**
 * Reusable GLSL snippets. Noise is a compact hash-based value noise, cheap
 * enough to evaluate per vertex on integrated GPUs.
 */
export const NOISE_GLSL = /* glsl */ `
float mu_hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float mu_noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(mu_hash(i + vec3(0.0, 0.0, 0.0)), mu_hash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(mu_hash(i + vec3(0.0, 1.0, 0.0)), mu_hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(mu_hash(i + vec3(0.0, 0.0, 1.0)), mu_hash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(mu_hash(i + vec3(0.0, 1.0, 1.0)), mu_hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

float mu_fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * mu_noise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}
`

/** Soft round sprite used by every particle system (additive blending). */
export const POINT_SPRITE_FRAG = /* glsl */ `
float mu_sprite(vec2 coord) {
  float d = length(coord - 0.5) * 2.0;
  float core = smoothstep(1.0, 0.0, d);
  return core * core;
}
`
