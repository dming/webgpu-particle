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

struct CompactUniforms {
  count: u32,
  base_index: u32,
  _pad1: u32,
  _pad2: u32,
}

struct DrawIndirectArgs {
  vertex_count: u32,
  instance_count: u32,
  first_vertex: u32,
  first_instance: u32,
}

@group(0) @binding(0) var<uniform> u: CompactUniforms;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> alive_indices: array<u32>;
@group(0) @binding(3) var<storage, read_write> alive_counter: atomic<u32>;
@group(0) @binding(4) var<storage, read_write> indirect: DrawIndirectArgs;

/** Append one alive particle index via atomic compaction. */
@compute @workgroup_size(64)
fn cs_compact(@builtin(global_invocation_id) gid: vec3u) {
  let local = gid.x;
  if (local >= u.count) {
    return;
  }
  let i = local + u.base_index;
  let p = particles[i];
  // Dead particles are life <= 0; size/alpha still discarded in the FS.
  if (p.life > 0.0) {
    let slot = atomicAdd(&alive_counter, 1u);
    alive_indices[slot] = i;
  }
}

/** Copy compacted alive count into drawIndirect.instanceCount. */
@compute @workgroup_size(1)
fn cs_finalize() {
  let alive = atomicLoad(&alive_counter);
  indirect.vertex_count = 6u;
  indirect.instance_count = alive;
  indirect.first_vertex = 0u;
  indirect.first_instance = 0u;
}
