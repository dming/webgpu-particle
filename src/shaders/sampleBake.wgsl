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

struct BakeSample {
  pos: vec3f,
  size: f32,
  color: vec4f,
}

struct PlaybackUniforms {
  time: f32,
  frame_rate: f32,
  duration: f32,
  _pad0: f32,
  frame_count: u32,
  particle_count: u32,
  loop_enabled: u32,
  index_offset: u32,
}

@group(0) @binding(0) var<uniform> u: PlaybackUniforms;
@group(0) @binding(1) var<storage, read> bake: array<BakeSample>;
@group(0) @binding(2) var<storage, read_write> particles: array<Particle>;

/** Lerp two bake samples into a renderable particle. */
fn apply_sample(i: u32, a: BakeSample, b: BakeSample, t: f32) {
  var p: Particle;
  p.pos = mix(a.pos, b.pos, t);
  p.size = mix(a.size, b.size, t);
  p.color = mix(a.color, b.color, t);
  let alive = p.size > 0.0001 && p.color.a > 0.001;
  p.life = select(0.0, 1.0, alive);
  p.vel = vec3f(0.0);
  p.max_life = 1.0;
  p.base_size = p.size;
  p._pad0 = 0.0;
  p._pad1 = 0.0;
  particles[i] = p;
}

/** Sample the frame-grid bake at u.time and write the particle buffer. */
@compute @workgroup_size(64)
fn cs_main(@builtin(global_invocation_id) gid: vec3u) {
  let local = gid.x;
  if (local >= u.particle_count) {
    return;
  }
  let i = local + u.index_offset;

  var t = u.time;
  if (u.loop_enabled != 0u) {
    t = t - floor(t / max(u.duration, 0.0001)) * u.duration;
  } else {
    t = clamp(t, 0.0, u.duration);
  }

  let f = t * u.frame_rate;
  let max_frame = max(u.frame_count, 1u) - 1u;
  let f0 = min(u32(floor(f)), max_frame);
  let f1 = min(f0 + 1u, max_frame);
  let frac = clamp(f - f32(f0), 0.0, 1.0);

  let a = bake[f0 * u.particle_count + local];
  let b = bake[f1 * u.particle_count + local];
  apply_sample(i, a, b, frac);
}
