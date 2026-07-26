struct Uniforms {
  time: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
}

@vertex
fn vs_main(@builtin(vertex_index) vi: u32) -> VsOut {
  // Equilateral-ish triangle in clip space, spinning around Z.
  var positions = array<vec2f, 3>(
    vec2f(0.0, 0.55),
    vec2f(-0.5, -0.45),
    vec2f(0.5, -0.45),
  );
  var colors = array<vec3f, 3>(
    vec3f(1.0, 0.35, 0.25),
    vec3f(0.2, 0.85, 0.55),
    vec3f(0.25, 0.45, 1.0),
  );

  let c = cos(u.time);
  let s = sin(u.time);
  let p = positions[vi];
  let rotated = vec2f(p.x * c - p.y * s, p.x * s + p.y * c);

  var out: VsOut;
  out.position = vec4f(rotated, 0.0, 1.0);
  out.color = colors[vi];
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4f {
  return vec4f(in.color, 1.0);
}
