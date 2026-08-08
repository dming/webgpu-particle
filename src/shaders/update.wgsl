struct Particle {
  pos: vec3f,
  life: f32,
  vel: vec3f,
  size: f32,
  color: vec4f,
  max_life: f32,
  base_size: f32,
  _pad0: f32,
  _pad1: f32,
}

struct FrameUniforms {
  view_proj: mat4x4f,
  cam_right: vec4f,
  cam_up: vec4f,
  dt: f32,
  time: f32,
  count: u32,
  seed: u32,
  emitter_pos: vec3f,
  gravity: f32,
  speed_min: f32,
  speed_max: f32,
  life_min: f32,
  life_max: f32,
  particle_size: f32,
  cone_angle: f32,
  drag: f32,
  size_grow: f32,
  wind: vec3f,
  noise_amp: f32,
  color_a: vec4f,
  color_b: vec4f,
  effect_mode: u32,
  index_offset: u32,
  _pad_u1: u32,
  _pad_u2: u32,
  burst_period: f32,
  _pad_f0: f32,
  _pad_f1: f32,
  _pad_f2: f32,
}

@group(0) @binding(0) var<uniform> u: FrameUniforms;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

/** PCG hash step used as a cheap GPU RNG. */
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

/** Advance rng state and return a float in [0, 1]. */
fn rand01(p: ptr<function, u32>) -> f32 {
  *p = pcg(*p);
  return f32(*p) * (1.0 / 4294967295.0);
}

/** Tiny value-noise for smoke drift (not tile-perfect; good enough for A3). */
fn hash31(p: vec3f) -> f32 {
  var n = dot(p, vec3f(127.1, 311.7, 74.7));
  n = fract(sin(n) * 43758.5453);
  return n;
}

/** Direction in a cone around +Y (fountain / smoke). */
fn cone_dir(rng: ptr<function, u32>, half_angle: f32) -> vec3f {
  let cos_a = cos(half_angle);
  let z = mix(cos_a, 1.0, rand01(rng));
  let phi = rand01(rng) * 6.2831853;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(phi), z, r * sin(phi));
}

/** Uniform direction on a sphere (fireworks burst). */
fn sphere_dir(rng: ptr<function, u32>) -> vec3f {
  let z = rand01(rng) * 2.0 - 1.0;
  let phi = rand01(rng) * 6.2831853;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(phi), z, r * sin(phi));
}

/** Build a fresh particle for the active effect mode. */
fn spawn(i: u32, rng: ptr<function, u32>) -> Particle {
  var dir: vec3f;
  if (u.effect_mode == 1u) {
    dir = sphere_dir(rng);
  } else {
    dir = cone_dir(rng, u.cone_angle);
  }

  let speed = mix(u.speed_min, u.speed_max, rand01(rng));
  let life = mix(u.life_min, u.life_max, rand01(rng));
  let tcol = rand01(rng);
  let col = mix(u.color_a, u.color_b, tcol);

  var p: Particle;
  p.pos = u.emitter_pos;
  // Fireworks: slight vertical jitter so the burst is not a flat point.
  if (u.effect_mode == 1u) {
    p.pos += vec3f(0.0, rand01(rng) * 0.4, 0.0);
  }
  p.life = life;
  p.max_life = life;
  p.vel = dir * speed;
  p.base_size = u.particle_size * mix(0.75, 1.25, rand01(rng));
  p.size = p.base_size;
  p.color = col;
  p._pad0 = 0.0;
  p._pad1 = 0.0;
  return p;
}

/** True during the short fireworks emission window each burst period. */
fn in_burst_window() -> bool {
  let period = max(u.burst_period, 0.05);
  return fract(u.time / period) < 0.08;
}

/** Integrate one particle; respawn according to effect mode when life expires. */
@compute @workgroup_size(64)
fn cs_main(@builtin(global_invocation_id) gid: vec3u) {
  let local = gid.x;
  if (local >= u.count) {
    return;
  }
  let i = local + u.index_offset;

  var rng = u.seed ^ (i * 747796405u) ^ bitcast<u32>(u.time);
  var p = particles[i];

  if (p.life <= 0.0) {
    // Fireworks only respawn inside the pulse window; others respawn immediately.
    if (u.effect_mode == 1u && !in_burst_window()) {
      particles[i] = p;
      return;
    }
    p = spawn(i, &rng);
  } else {
    var accel = vec3f(0.0, u.gravity, 0.0) + u.wind;

    // Smoke / soft turbulence
    if (u.noise_amp > 0.0) {
      let npos = p.pos * 0.55 + vec3f(0.0, u.time * 0.35, 0.0);
      let nx = hash31(npos + vec3f(0.1, 0.0, 0.0)) * 2.0 - 1.0;
      let ny = hash31(npos + vec3f(0.0, 0.2, 0.0)) * 2.0 - 1.0;
      let nz = hash31(npos + vec3f(0.0, 0.0, 0.3)) * 2.0 - 1.0;
      accel += vec3f(nx, ny, nz) * u.noise_amp;
    }

    p.vel += accel * u.dt;
    p.vel *= max(0.0, 1.0 - u.drag * u.dt);
    p.pos += p.vel * u.dt;
    p.life -= u.dt;

    let life01 = clamp(p.life / max(p.max_life, 0.001), 0.0, 1.0);
    let age01 = 1.0 - life01;
    p.size = p.base_size * (1.0 + u.size_grow * age01);
    p.color.a = life01 * mix(u.color_a.a, u.color_b.a, age01);
  }

  particles[i] = p;
}
