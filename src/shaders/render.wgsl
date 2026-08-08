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
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var particle_tex: texture_2d<f32>;
@group(0) @binding(3) var particle_smp: sampler;
@group(0) @binding(4) var<storage, read> alive_indices: array<u32>;

struct VsOut {
  @builtin(position) clip_pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
}

/** Expand one compacted alive particle into a camera-facing quad corner. */
@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var corner_id = array<u32, 6>(0u, 1u, 2u, 0u, 2u, 3u);
  let cid = corner_id[vid];
  var corners = array<vec2f, 4>(
    vec2f(-1.0, -1.0),
    vec2f( 1.0, -1.0),
    vec2f( 1.0,  1.0),
    vec2f(-1.0,  1.0),
  );
  let corner = corners[cid];

  let particle_id = alive_indices[iid];
  let p = particles[particle_id];
  var out: VsOut;
  out.uv = corner * 0.5 + vec2f(0.5);
  out.color = p.color;

  let right = u.cam_right.xyz;
  let upv = u.cam_up.xyz;
  let world = p.pos + (right * corner.x + upv * corner.y) * p.size;
  out.clip_pos = u.view_proj * vec4f(world, 1.0);
  return out;
}

/** Sample soft-disc texture; output premultiplied rgb for additive or premul blend. */
@fragment
fn fs_main(in: VsOut) -> @location(0) vec4f {
  let tex = textureSample(particle_tex, particle_smp, in.uv);
  let a = in.color.a * tex.a;
  if (a < 0.004) {
    discard;
  }
  return vec4f(in.color.rgb * a, a);
}
