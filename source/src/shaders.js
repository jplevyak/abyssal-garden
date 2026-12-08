// ============================================================================
// WGSL sources
// ============================================================================

const W_NOISE = /*wgsl*/`
fn ss(a: f32, b: f32, x: f32) -> f32 { let t = clamp((x - a) / (b - a), 0., 1.); return t * t * (3. - 2. * t); }
fn h31(p: vec3f) -> f32 { var q = fract(p * vec3f(.1031, .1030, .0973)); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn h33(p: vec3f) -> vec3f { var q = fract(p * vec3f(.1031, .1030, .0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yxx) * q.zyx); }
fn vn(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3. - 2. * f);
  return mix(mix(mix(h31(i), h31(i + vec3f(1., 0., 0.)), u.x), mix(h31(i + vec3f(0., 1., 0.)), h31(i + vec3f(1., 1., 0.)), u.x), u.y),
             mix(mix(h31(i + vec3f(0., 0., 1.)), h31(i + vec3f(1., 0., 1.)), u.x), mix(h31(i + vec3f(0., 1., 1.)), h31(i + vec3f(1., 1., 1.)), u.x), u.y), u.z);
}
fn fbm(p: vec3f, n: i32) -> f32 {
  var a = .5; var s = 0.; var q = p;
  for (var i = 0; i < n; i++) { s += a * vn(q); q = q * 2.03 + vec3f(17.1, 31.7, 5.3); a *= .5; }
  return s / (1. - 2. * a);
}
fn wor(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); var d = 9.;
  for (var x = -1; x <= 1; x++) { for (var y = -1; y <= 1; y++) { for (var z = -1; z <= 1; z++) {
    let o = vec3f(f32(x), f32(y), f32(z)); let r = o + h33(i + o) - f; d = min(d, dot(r, r));
  } } }
  return sqrt(d);
}
`;

// ---------------------------------------------------------------- terrain density (compute)
const W_DENS = W_NOISE + /*wgsl*/`
struct U { n: vec4u, o: vec4f, c: vec4u, e: vec4u }; // n.w: first z layer of this dispatch, e.x: islands
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> D: array<f32>;
@group(0) @binding(2) var<storage, read> P: array<vec4f>;
fn smax(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.) / k; return max(a, b) + h * h * k * .25; }
fn smin(a: f32, b: f32, k: f32) -> f32 { return -smax(-a, -b, k); }
fn seg2(p: vec2f, a: vec2f, b: vec2f) -> f32 { let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.); return length(pa - ba * h); }
fn seg3(p: vec3f, a: vec3f, b: vec3f) -> f32 { let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.); return length(pa - ba * h); }
fn dens(p: vec3f) -> f32 {
  let w = vec3f(fbm(p * .04 + 11., 3), fbm(p * .04 + 47., 3), fbm(p * .04 + 83., 3)) - .5;
  let q = p + w * vec3f(15., 6., 15.);
  let g0 = -45.5 + 7. * (fbm(vec3f(q.xz * .011, 3.), 4) - .5) + 1.6 * (fbm(vec3f(q.xz * .07, 9.), 3) - .5);
  let tn = 3. * (fbm(vec3f(q.xz * .09, 2.), 3) - .5);
  var dm = -1e3; var de = 1e3;
  var k = 0u;
  for (var i = 0u; i < u.c.x; i++) {
    let a = P[k]; let b = P[k + 1u]; k += 2u;
    let yr = clamp((p.y - g0) / (b.y - g0), 0., 1.3);
    var e = seg2(q.xz, a.xy, a.zw) - b.x;
    e -= b.z * ss(.3, .92, yr) + 3. * (1. - yr) * (1. - yr) - b.w * ss(.0, .5, yr) * (1. - ss(.5, 1., yr));
    dm = smax(dm, smin(-e, b.y + tn - p.y, 3.), 2.5);
    de = min(de, e);
  }
  var clr = 0.;
  let kc = (u.c.x + u.c.y + u.c.z) * 2u;
  for (var i = 0u; i < u.c.w; i++) {
    let a = P[kc + i * 2u]; let b = P[kc + i * 2u + 1u];
    clr = max(clr, 1. - ss(0., b.y, seg2(q.xz, a.xy, a.zw) - b.x));
  }
  let n = fbm(vec3f(q.xz * .0125, 1.7), 4);
  let plat = ss(.5, .565, n) * (1. - clr);
  let th = g0 + plat * (26. + 17. * fbm(vec3f(q.xz * .03, 5.), 2));
  var d = smax(g0 + 4.5 * ss(10., 0., de) - p.y, dm, 3.);
  d = smax(d, (th - p.y) * .7, 3.);
  k = u.c.x * 2u;
  for (var i = 0u; i < u.c.y; i++) {
    let a = P[k]; let b = P[k + 1u]; k += 2u;
    var r = p + w * 3. - a.xyz;
    let cs = cos(a.w); let sn = sin(a.w);
    r = vec3f(cs * r.x + sn * r.z, r.y / b.z, -sn * r.x + cs * r.z);
    d = smax(d, b.y - length(vec2f(length(r.xy) - b.x, r.z)), 1.5);
  }
  let hg = p.y - g0;
  let rk = mix(.25, 1., ss(.5, 5., hg));
  d += rk * ((.5 - wor(p * .17 + w * 2.)) * 3.4 + (.5 - wor(p * .41 + 7.)) * 1.3 + (fbm(p * .3, 3) - .5) * 2.2);
  d += rk * 2.2 * (abs(fract(p.y * .21 + w.y * 2.2) - .5) - .25);
  for (var i = 0u; i < u.c.z; i++) {
    let a = P[k]; let b = P[k + 1u]; k += 2u;
    d = smin(d, seg3(p + w * 2., a.xyz, b.xyz) - a.w, 2.);
  }
  d = min(d, 3. - p.y);
  // sandy islands (isleH in math.js): smooth sand laid over the rock, which only shows where it stands out of it
  let ki = (u.c.x + u.c.y + u.c.z + u.c.w) * 2u;
  var ih = -1e3;
  for (var i = 0u; i < u.e.x; i++) {
    let a = P[ki + i * 2u]; let b = P[ki + i * 2u + 1u];
    let dv = p.xz - a.xy; let r = length(dv); let th = atan2(dv.y, dv.x);
    let Rm = a.z * (1. + .14 * sin(3. * th + b.x) + .08 * sin(5. * th + b.y) + .05 * sin(8. * th + b.z)); let e = r - Rm;
    var y = -.09 * e - .012 * e * e;
    if (e < 0.) {
      let s = r / Rm; let bb = a.w * pow(max(1. - s * s, 0.), 1.4);
      y = bb + (sin(p.x * .21 + b.x * 3.) * sin(p.z * .17 + b.y * 3.) * .5 + sin((p.x * .6 - p.z * .8) * .11 + b.z) * .4) * ss(.3, 2.5, bb);
    }
    ih = max(ih, y);
  }
  // where an island rises off the sea floor the rock stays under its sand
  if (ih > -46.) { d = mix(d, smin(d, ih - .4 - p.y, 2.), ss(-44., -36., ih)); }
  d = smax(d, ih - p.y, 1.5);
  return min(d, ${YTOP - 1.5} - p.y);
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3u(id.x, id.y, id.z + u.n.w);
  if (any(c >= u.n.xyz)) { return; }
  var d = dens(u.o.xyz + vec3f(c) * u.o.w);
  if (c.y == u.n.y - 1u) { d = -1.; }
  D[c.x + u.n.x * (c.y + u.n.y * c.z)] = d;
}
`;

// ---------------------------------------------------------------- fullscreen helpers
const W_FS = /*wgsl*/`
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0., 1.); }
`;

// rock detail texture (tileable): rg = slope, b = height, a = mottling
const W_DETAIL = W_NOISE + W_FS + /*wgsl*/`
fn hp(p: vec2f, per: f32) -> f32 { return h31(vec3f(p - per * floor(p / per), per)); }
fn tn(p: vec2f, per: f32) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3. - 2. * f);
  return mix(mix(hp(i, per), hp(i + vec2f(1., 0.), per), u.x), mix(hp(i + vec2f(0., 1.), per), hp(i + vec2f(1., 1.), per), u.x), u.y);
}
fn tf(uv: vec2f, per: f32, n: i32) -> f32 { var a = .5; var s = 0.; var pr = per; for (var i = 0; i < n; i++) { s += a * tn(uv * pr + f32(i) * 7.3, pr); pr *= 2.; a *= .5; } return s / (1. - 2. * a); }
fn tw(p: vec2f, per: f32) -> vec3f {
  let i = floor(p); let f = fract(p); var d = vec2f(9.); var id = 0.;
  for (var x = -1; x <= 1; x++) { for (var y = -1; y <= 1; y++) {
    let o = vec2f(f32(x), f32(y)); let c = i + o; let cw = c - per * floor(c / per);
    let hh = h33(vec3f(cw, per)); let r = o + hh.xy - f; let l = dot(r, r);
    if (l < d.x) { d.y = d.x; d.x = l; id = hh.z; } else if (l < d.y) { d.y = l; }
  } }
  return vec3f(sqrt(d), id);
}
fn H(uv: vec2f) -> f32 {
  let wq = uv + .11 * (vec2f(tf(uv, 3., 4), tf(uv + .5, 3., 4)) - .5);
  let f = tf(wq, 3., 8);
  let r1 = 1. - abs(tf(wq + 1.7, 5., 6) * 2. - 1.);
  let cr = min(abs(tf(wq + 4.1, 4., 5) * 2. - 1.) * 7., 1.);
  let cr2 = min(abs(tf(wq.yx + 2.3, 9., 4) * 2. - 1.) * 9., 1.);
  let pt = tw(wq * 29., 29.);
  let pit = (1. - ss(.0, .34, pt.x)) * step(.62, pt.z);
  return f * .50 + r1 * r1 * .24 + cr * cr2 * .26 - pit * .07;
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy / 1024.; let e = 1. / 1024.;
  let h = H(uv);
  let gx = H(uv + vec2f(e, 0.)) - H(uv - vec2f(e, 0.)); let gy = H(uv + vec2f(0., e)) - H(uv - vec2f(0., e));
  let s = clamp(vec2f(gx, gy) * 1024. * .5 * .075, vec2f(-1.), vec2f(1.));
  return vec4f(-s * .5 + .5, h, tf(uv + 3.7, 3., 5));
}
`;

// blit / mip / bloom chain
const W_BLIT = W_FS + /*wgsl*/`
@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
fn uvOf(fc: vec4f, k: f32) -> vec2f { return fc.xy * k / vec2f(textureDimensions(t)); }
@fragment fn fsMip(@builtin(position) fc: vec4f) -> @location(0) vec4f { return textureSampleLevel(t, s, uvOf(fc, 2.), 0.); }
fn kar(c: vec3f) -> vec4f { let w = 1. / (1. + max(c.r, max(c.g, c.b))); return vec4f(c * w, w); }
@fragment fn fsDown0(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = uvOf(fc, 2.); let e = 1. / vec2f(textureDimensions(t));
  let a = kar(min(textureSampleLevel(t, s, uv + e * vec2f(-1., -1.), 0.).rgb, vec3f(24.)));
  let b = kar(min(textureSampleLevel(t, s, uv + e * vec2f(1., -1.), 0.).rgb, vec3f(24.)));
  let c = kar(min(textureSampleLevel(t, s, uv + e * vec2f(-1., 1.), 0.).rgb, vec3f(24.)));
  let d = kar(min(textureSampleLevel(t, s, uv + e * vec2f(1., 1.), 0.).rgb, vec3f(24.)));
  let m = a + b + c + d;
  return vec4f(m.rgb / m.a, 1.);
}
@fragment fn fsDown(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = uvOf(fc, 2.); let e = 1. / vec2f(textureDimensions(t));
  return (textureSampleLevel(t, s, uv + e * vec2f(-1., -1.), 0.) + textureSampleLevel(t, s, uv + e * vec2f(1., -1.), 0.)
        + textureSampleLevel(t, s, uv + e * vec2f(-1., 1.), 0.) + textureSampleLevel(t, s, uv + e * vec2f(1., 1.), 0.)) * .25;
}
@fragment fn fsUp(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = uvOf(fc, .5); let e = .75 / vec2f(textureDimensions(t));
  return (textureSampleLevel(t, s, uv + e * vec2f(-1., -1.), 0.) + textureSampleLevel(t, s, uv + e * vec2f(1., -1.), 0.)
        + textureSampleLevel(t, s, uv + e * vec2f(-1., 1.), 0.) + textureSampleLevel(t, s, uv + e * vec2f(1., 1.), 0.)) * .25;
}
`;

// animated water texture: r = caustic, ba = surface slope
const W_WATER = W_FS + /*wgsl*/`
@group(0) @binding(0) var<uniform> tm: vec4f;
fn caus(uv: vec2f, t: f32) -> f32 {
  let p = uv * 6.2831853;
  var i = p; var c = 0.;
  for (var n = 1; n <= 5; n++) {
    let tt = t * (1. - 3.5 / f32(n));
    i = p + vec2f(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    let s = sin(i.x + tt); let k = cos(i.y + tt);
    c += abs(s * k) / (1.25 * sqrt(s * s + k * k) + 1e-4);
  }
  c = 1.17 - pow(c / 5., 1.4);
  return pow(abs(c), 8.);
}
const WK = array<vec3f, 10>(vec3f(1., 2., 1.), vec3f(-2., 1., .9), vec3f(3., 1., .6), vec3f(1., -4., .5), vec3f(4., 3., .4),
  vec3f(-3., 5., .32), vec3f(6., -2., .28), vec3f(5., 7., .2), vec3f(-8., 3., .18), vec3f(2., 11., .14));
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy / ${WATER}.; let t = tm.x;
  let c = caus(uv, t * .45 + 23.);
  let wu = uv + .02 * vec2f(sin(6.2831853 * (uv.y * 2. + .1 * t)), cos(6.2831853 * (uv.x * 3. - .07 * t)));
  var s = vec2f(0.);
  for (var i = 0; i < 10; i++) {
    let k = WK[i];
    s += k.xy * k.z * cos(dot(k.xy, wu) * 6.2831853 + t * (.5 + .35 * sqrt(length(k.xy))) * select(-1., 1., (i & 1) == 0) + f32(i) * 1.7);
  }
  return vec4f(c, c, s * .06);
}
`;

// ---------------------------------------------------------------- shared scene code
const S_G = /*wgsl*/`
struct G { vp: mat4x4f, sm: mat4x4f, cam: vec4f, right: vec4f, up: vec4f, fwd: vec4f, sun: vec4f, res: vec4f, mis: vec4f };
const SIG = vec3f(.058, .0235, .0195);
const KD = vec3f(.056, .0245, .0170);
const WCOL = vec3f(.16, .58, .90);
const KDZ = vec3f(.034, .023, .018);
const PCOL = vec3f(.58, .66, .98);
const SUNC = vec3f(1.7, 1.6, 1.45);
const TAU = 6.2831853;
const LOW = ${LV > 1};
fn sat(x: f32) -> f32 { return clamp(x, 0., 1.); }
fn ss(a: f32, b: f32, x: f32) -> f32 { let t = clamp((x - a) / (b - a), 0., 1.); return t * t * (3. - 2. * t); }
fn ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(.06711056, .00583715)))); }
fn hs(x: f32) -> f32 { return fract(sin(x * 127.1) * 43758.5453); }
fn kd(z: f32) -> vec3f { return mix(KD, KDZ, z); }
fn sg(z: f32) -> vec3f { return mix(SIG, vec3f(.034, .026, .022), z); }
fn fin(c: vec3f) -> vec4f { return vec4f(min(max(c, vec3f(0.)), vec3f(40.)), 1.); }
const KDF = vec3f(.043, .045, .042);
fn fogIn(ro: vec3f, rd: vec3f, d: f32, z: f32, sun: vec3f) -> vec3f {
  let k = mix(KD, KDF, z);
  let a = sg(z) - k * rd.y;
  let I = (1. - exp(-a * d)) / a;
  let mu = max(dot(rd, sun), 0.);
  let m2 = mu * mu;
  return mix(WCOL, PCOL, z) * sg(z) * exp(k * ro.y) * I * (1.22 + .3 * m2 * m2);
}
// ocean swell (see SWELL in math.js): SW = direction, wavenumber, amplitude; SWB = angular speed, phase, wavelength
const SWQ = ${SWELL_Q}.;
const SW = array<vec4f, ${SWELL.length}>(${SWELL.map((w) => `vec4f(${w.slice(0, 4).map((v) => v.toFixed(6)).join(', ')})`).join(', ')});
const SWB = array<vec3f, ${SWELL.length}>(${SWELL.map((w) => `vec3f(${w.slice(4, 7).map((v) => v.toFixed(6)).join(', ')})`).join(', ')});
struct Sw { o: vec3f, n: vec3f }
// the water at rest point p (xz) at time t: o = where it has moved to (relative to p), n = the up-facing normal (not unit).
// Waves too short for the mesh at distance d are faded out.
fn swell(p: vec2f, t: f32, d: f32) -> Sw {
  var o = vec3f(0.); var tx = vec3f(1., 0., 0.); var tz = vec3f(0., 0., 1.);
  for (var i = 0; i < ${SWELL.length}; i++) {
    let a = SW[i]; let b = SWB[i];
    let A = a.w * ss(8. * b.z, 4. * b.z, d); let kA = a.z * A;
    let th = a.z * dot(a.xy, p) - b.x * t + b.y; let c = cos(th); let s = sin(th);
    o += vec3f(SWQ * A * a.x * c, A * s, SWQ * A * a.y * c);
    tx += vec3f(-SWQ * kA * a.x * a.x * s, kA * a.x * c, -SWQ * kA * a.x * a.y * s);
    tz += vec3f(-SWQ * kA * a.x * a.y * s, kA * a.y * c, -SWQ * kA * a.y * a.y * s);
  }
  return Sw(o, cross(tz, tx));
}
`;

const S_B = S_G + /*wgsl*/`
@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var sR: sampler;
@group(0) @binding(2) var sC: sampler;
@group(0) @binding(3) var sS: sampler_comparison;
@group(0) @binding(4) var tSh: texture_depth_2d;
@group(0) @binding(5) var tW: texture_2d<f32>;
@group(0) @binding(6) var tD: texture_2d<f32>;
@group(0) @binding(7) var tV: texture_3d<f32>;
@group(0) @binding(8) var tM: texture_2d<f32>;
@group(0) @binding(9) var sV: sampler;
@group(0) @binding(10) var sM: sampler;
fn shUV(p: vec3f) -> vec3f { let s = g.sm * vec4f(p, 1.); return vec3f(s.x * .5 + .5, .5 - s.y * .5, s.z - .0007); }
fn shadow1(p: vec3f) -> f32 { let s = shUV(p); return textureSampleCompareLevel(tSh, sS, s.xy, s.z); }
fn shadow4(p: vec3f) -> f32 {
  let s = shUV(p); let e = 1.8 / ${SHADOW}.;
  return (textureSampleCompareLevel(tSh, sS, s.xy + vec2f(-e, -e), s.z) + textureSampleCompareLevel(tSh, sS, s.xy + vec2f(e, -e), s.z)
        + textureSampleCompareLevel(tSh, sS, s.xy + vec2f(-e, e), s.z) + textureSampleCompareLevel(tSh, sS, s.xy + vec2f(e, e), s.z)) * .25;
}
fn shadow9(p: vec3f) -> f32 {
  if (LOW) { return shadow1(p); }
  let s = shUV(p); let e = 2.1 / ${SHADOW}.; var a = 0.;
  for (var x = -1; x <= 1; x++) { for (var y = -1; y <= 1; y++) { a += textureSampleCompareLevel(tSh, sS, s.xy + vec2f(f32(x), f32(y)) * e, s.z); } }
  return a / 9.;
}
const HAZE = vec3f(.64, .79, 1.) * 1.25;
const HAZEK = .0009;
const WUP = .55; // the light the water scatters back up, against the light it scatters sideways under water
fn air() -> bool { return g.mis.w > .5; } // the camera is above the water
fn wa(y: f32) -> f32 { return ss(-.3, .3, y); } // 0 under the water, 1 in the air
fn cuv(p: vec3f) -> vec2f { return p.xz - g.sun.xz * (p.y / g.sun.y); }
fn caus(p: vec3f, d: f32) -> vec3f {
  let q = cuv(p);
  let o = vec2f(.004, .0025);
  let a = vec3f(textureSample(tW, sR, q / 3.3 + o).r, textureSample(tW, sR, q / 3.3).r, textureSample(tW, sR, q / 3.3 - o).r);
  let b = textureSample(tW, sR, q.yx / 6.9 + .37).r;
  let c = min(pow(a, vec3f(2.3)) * 5. * (.45 + b * 1.3), vec3f(4.));
  return mix(c, vec3f(.33), max(ss(35., 100., d), ss(-2.5, .2, p.y))); // caustics need a few metres of water to focus
}
fn caus2(p: vec3f, d: f32) -> f32 {
  let q = cuv(p);
  let c = min(pow(textureSample(tW, sR, q / 4.1).r, 1.4) * 2.6 * (.45 + textureSample(tW, sR, q.yx / 6.9 + .37).r * 1.3), 2.6);
  return mix(c, .33, max(ss(35., 100., d), ss(-2.5, .2, p.y)));
}
fn sunE(y: f32, z: f32) -> vec3f { return mix(SUNC * exp(kd(z) * (min(y, 0.) / g.sun.y)) * (.5 + .5 * sat(-y / 30.)), SUNC, wa(y)); }
// the volume and the ground map are windows of ${KS} x ${KS} chunks that wrap around: a chunk's slot is its index modulo ${KS}
fn vol(p: vec3f) -> vec4f { return textureSampleLevel(tV, sV, vec3f(p.x, p.y + ${-OY}., p.z) / vec3f(${KS * CHK}., ${NY * VS}., ${KS * CHK}.), 0.); }
fn amb(p: vec3f, n: vec3f, sky: f32, z: f32) -> vec3f {
  let up = n.y * .5 + .5;
  let w = mix(vec3f(.22, .60, .80), vec3f(.34, .56, .82), z) * exp(kd(z) * min(p.y, 0.) * 1.2) * (.3 + .7 * sky) * (.24 + .76 * up * up) * 1.3 * (.55 + .45 * sat(-p.y / 30.)) + vec3f(.003, .010, .016);
  // in the air: blue sky above, warm light bounced off the sand below
  let a = mix(vec3f(.30, .26, .20) * .45, vec3f(.42, .58, .92) * .75, up) * (.35 + .65 * sky);
  return mix(w, a, wa(p.y));
}
fn zone(p: vec3f) -> f32 { return mix(g.sun.w, textureSampleLevel(tM, sM, p.xz / ${KS * CHK}., 0.).b, .2); }
fn side(p: vec3f, n: vec3f, open: f32, z: f32) -> vec3f { return mix(WCOL, PCOL, z) * exp(kd(z) * min(p.y, 0.)) * open * (1. - abs(n.y)) * .7 * (1. - wa(p.y)); }
// skylight at most 150 m along the ray: past that, terrain and the background behind it (vsB) get the same haze
fn fog(c: vec3f, wp: vec3f, z: f32) -> vec3f {
  let v = wp - g.cam.xyz; let d = length(v); let rd = v / d;
  if (air()) { return fogA(c, wp, z); }
  return c * exp(-sg(z) * d) * ss(200., 160., d) + fogIn(g.cam.xyz, rd, d, z, g.sun.xyz) * (.58 + .42 * vol(g.cam.xyz + rd * min(d, 150.)).g);
}
// ---- above the water (g.mis.w = 1: the camera is in the air)
// the sky: haze at the horizon, deep blue overhead, the sun, and a layer of drifting clouds
fn skyA(rd: vec3f) -> vec3f {
  let y = max(rd.y, 0.);
  var c = mix(HAZE, vec3f(.10, .33, .95) * 1.2, pow(y, .5));
  let uv = rd.xz / max(rd.y, .03) * .045 + g.cam.w * vec2f(.0011, .0004);
  let a = textureSampleLevel(tD, sR, uv, 1.).a; let b = textureSampleLevel(tD, sR, uv * 2.7 + .31, 0.).a;
  let cl = ss(.56, .8, a * .72 + b * .38) * ss(0., .14, rd.y);
  let mu = max(dot(rd, g.sun.xyz), 0.);
  c = mix(c, vec3f(1.85, 1.85, 1.9) * (.72 + .35 * b), cl * .85);
  c += vec3f(1., .85, .6) * (pow(mu, 12.) * .45 + pow(mu, 180.) * 1.8);
  return c + SUNC * 45. * ss(.9996, .99985, mu) * (1. - cl);
}
// deep water seen from the air, along rd (pointing down)
fn deepA(rd: vec3f, z: f32) -> vec3f { return fogIn(vec3f(0.), rd, 1e3, z, g.sun.xyz) * WUP; }
// From the air: a point under the water is seen through the water below the surface (the surface itself is drawn on
// top); past the draw distance the land fades to the sky and the sea floor to deep water; then haze over the whole way.
fn fogA(c: vec3f, wp: vec3f, z: f32) -> vec3f {
  let v = wp - g.cam.xyz; let d = length(v); let rd = v / d;
  var col = c;
  if (wp.y < 0.) {
    let dw = d * min(-wp.y / max(g.cam.y - wp.y, 1e-3), 1.);
    col = c * exp(-sg(z) * dw) + fogIn(wp - rd * dw, rd, dw, z, g.sun.xyz) * WUP;
    col = mix(deepA(rd, z), col, ss(200., 160., d));
  } else { col = mix(skyA(rd), col, ss(200., 160., d)); }
  return mix(HAZE, col, exp(-d * HAZEK));
}
fn qrot(q: vec4f, v: vec3f) -> vec3f { return v + 2. * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
`;

// ---------------------------------------------------------------- solid meshes (terrain, rocks, set pieces, sponges, coral)
const W_SOLID = S_B + /*wgsl*/`
struct VI { @location(0) p: vec3f, @location(1) n: vec4f, @location(2) a: vec4f, @location(3) b: vec4f, @location(4) c: vec4f };
struct VO { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) op: vec3f, @location(3) on: vec3f,
  @location(4) @interpolate(flat) m: vec4f, @location(5) @interpolate(flat) q: vec4f, @location(6) ao: f32 };
@vertex fn vs(i: VI) -> VO {
  var o: VO;
  var sc = i.a.w;
  if (i.c.x < 1.5 && i.c.z > 1.5 && g.res.x > 0.) { sc *= 1. - ss(i.c.z * .7, i.c.z, distance(i.a.xyz, g.cam.xyz) / g.mis.z); }
  var w = i.a.xyz + qrot(i.b, i.p * sc);
  w.y += sin(g.cam.w * .3 + i.c.y * 40.) * i.c.w;
  if (abs(i.c.x - 6.) < .5) { // palm: the trunk bends in the wind, the fronds flutter
    let t = g.cam.w; let ph = i.c.y * 40.; let h = max(i.p.y, 0.) * sc;
    w.x += (sin(t * .7 + ph) * .6 + sin(t * 1.9 + ph * 1.3) * .25) * .0018 * h * h;
    w.z += (cos(t * .55 + ph * .7) * .5 + sin(t * 1.7 + ph) * .2) * .0018 * h * h;
    w.y += max(i.n.w, 0.) * sin(t * 2.6 + ph + i.p.x * 1.3 + i.p.z * 1.1) * .14 * sc;
  }
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = qrot(i.b, i.n.xyz); o.op = i.p * i.a.w + i.c.y * 37.; o.on = i.n.xyz;
  o.m = i.c; o.q = i.b; o.ao = i.n.w;
  return o;
}
struct TP { h: f32, c: f32, n: vec3f };
fn tri(p: vec3f, n: vec3f, s: f32) -> TP {
  var w = pow(abs(n), vec3f(4.)); w /= (w.x + w.y + w.z);
  let x = textureSample(tD, sR, p.zy * s); let y = textureSample(tD, sR, p.xz * s); let z = textureSample(tD, sR, p.xy * s);
  var o: TP;
  o.h = x.b * w.x + y.b * w.y + z.b * w.z;
  o.c = x.a * w.x + y.a * w.y + z.a * w.z;
  let a = x.rg * 2. - 1.; let b = y.rg * 2. - 1.; let c = z.rg * 2. - 1.;
  o.n = vec3f(0., a.y, a.x) * w.x + vec3f(b.x, 0., b.y) * w.y + vec3f(c.x, c.y, 0.) * w.z;
  return o;
}
@fragment fn fs(i: VO, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let mat = i32(i.m.x + .5); let sd = i.m.y; let fl_ = select(-1., 1., ff);
  let on = normalize(i.on) * fl_; let n0 = normalize(i.n) * fl_;
  let dist = length(i.wp - g.cam.xyz);
  let ts = select(1., i.m.z, mat >= 2);
  let A = tri(i.op, on, .1 * ts); let B = tri(i.op, on, .43 * ts); let C = tri(i.op, on, 1.9 * ts); let F = tri(i.op, on, 6.7 * ts); let fk = ss(10., 1.5, dist) * f32(mat <= 1);
  let Wd = textureSample(tD, sR, vec2f(i.op.x * .06, (i.op.y + i.op.z) * .7));
  let big = textureSample(tD, sR, i.op.xz * .013 + i.op.y * .021).a;
  let big2 = textureSample(tD, sR, i.op.zx * .031 + i.op.y * .043 + .37).a;
  var sgro = 0.;
  let sk = textureSample(tD, sR, vec2f((i.op.x + i.op.z) * .33, i.op.y * .035));
  let sk2 = textureSample(tD, sR, vec2f((i.op.x - i.op.z) * 1.1, i.op.y * .11));
  let gm = textureSample(tM, sM, i.wp.xz / ${KS * CHK}.);
  let ca = caus(i.wp, dist);
  let hgt = A.h * .5 + B.h * .35 + C.h * .15;
  var bump = 1.7; var gloss = .1; var alb = vec3f(0.); var emi = vec3f(0.); var vao = 1.; var flu = 0.; var sand = 0.;
  let flt = ss(.72, .93, n0.y);
  if (mat <= 1) {
    // layered rock: grey / olive / brown beds, warm encrustation patches, algae on up-facing parts
    let st = i.op.y * .55 + A.h * 1.6 + big * 5. + big2 * 3.;
    let bed = hs(floor(st)); let sf = fract(st);
    alb = mix(vec3f(.11, .12, .13), vec3f(.33, .30, .25), sat(A.c * 1.5 - .25));
    alb = mix(alb, mix(vec3f(.26, .19, .10), vec3f(.20, .22, .14), bed), ss(.42, .66, big) * .7);
    alb *= mix(.72, 1.15, bed) * (1. - .45 * ss(.12, .0, sf) * (1. - abs(on.y)));
    let enc = ss(.46, .6, big2 * .6 + B.c * .5) * ss(.3, .6, hgt);
    alb = mix(alb, mix(vec3f(.34, .07, .10), vec3f(.40, .25, .07), ss(.45, .6, A.c)) * (.5 + .8 * B.h), enc * .75);
    alb = mix(alb, vec3f(.50, .50, .46) * (.5 + .7 * C.h), ss(.60, .70, B.c * .6 + C.c * .5) * .5);
    let alg = ss(-.1, .6, n0.y) * ss(.3, .52, B.c * .55 + big * .5);
    alb = mix(alb, vec3f(.035, .14, .07), alg * .8);
    alb *= (.22 + 1.3 * hgt) * mix(1., .62 + .76 * F.h, fk);
    sgro = -ss(.14, .0, sf) * (1. - abs(on.y)) * 1.2;
    if (mat == 0) {
      alb = mix(alb, vec3f(.13, .15, .14) * (.55 + .6 * B.h), flt * gm.a * .7);
      let mg = flt * sat(gm.r * 1.5 - .45 + (B.c - .5) * 1.6) * ss(.35, .6, A.h) * ss(-34., -40., i.wp.y);
      alb = mix(alb, vec3f(.20, .02, .12) * (.4 + .9 * B.h), mg * .8);
      flu = mg * .35;
      alb = mix(alb, alb * vec3f(.85, .8, 1.4) + vec3f(.015, .0, .05), gm.b * .8);
      // island sand wherever the terrain is the island's own ground (rock that stands out of it stays rock): pale and dry
      // up the beach, dark and glossy where the swell washes, rippled under the water
      let ih = gm.g * 64. - 48.;
      sand = select(0., ss(1.4, .4, i.wp.y - ih), gm.g > .004);
      let y = i.wp.y; let wet = ss(1.6, .5, y);
      var sc = mix(vec3f(.84, .71, .50), vec3f(.47, .38, .26), wet) * (.82 + .3 * B.h) * (.9 + .2 * C.c);
      sc = mix(sc, vec3f(.105, .095, .075) * (.75 + .45 * B.h), ss(-.3, -4., y)); // the shallows get the caustics' full light
      alb = mix(alb, sc, sand);
      bump = mix(bump, .22, sand); gloss = mix(gloss, .55 * wet * ss(-1., .2, y), sand);
    }
  } else if (mat == 2) {
    // whale fluke: smooth pale stone with dark streaks running along its length
    alb = mix(vec3f(.42, .47, .48), vec3f(.10, .13, .15), ss(.40, .62, sk.a * .6 + sk2.b * .5)) * (.75 + .3 * B.h);
    alb = mix(alb, vec3f(.60, .64, .62), ss(.62, .75, sk2.a) * .5);
    gloss = .9; bump = .3;
  } else if (mat == 3) {
    alb = mix(vec3f(.13, .085, .05), vec3f(.36, .25, .14), Wd.b) * (.6 + .5 * B.h);
    let pk = fract(atan2(i.op.z, 2. - i.op.y) * 7.);
    alb *= .35 + .65 * ss(0., .12, min(pk, 1. - pk));
    alb = mix(alb, vec3f(.08, .22, .16), ss(.5, .7, A.c) * .6);
    gloss = .2; bump = .7;
  } else if (mat == 7) {
    // island rock, four kinds (floor(seed * 4)): speckled grey granite, black basalt, pale pitted limestone, banded red
    // sandstone; dark and glossy where the swell wets it, green with weed under the water
    let kind = i32(sd * 4.); let y = i.wp.y;
    if (kind == 0) { alb = mix(vec3f(.36, .35, .33), vec3f(.62, .60, .56), B.c) * (.75 + .4 * C.h) * (1. - .65 * ss(.6, .7, F.c)); }
    else if (kind == 1) { alb = vec3f(.075, .075, .085) * (.7 + .8 * B.h) * (.85 + .3 * C.c); }
    else if (kind == 2) { alb = vec3f(.74, .70, .60) * (.7 + .4 * B.h) * (1. - .55 * ss(.3, .12, C.h)); }
    else { alb = mix(vec3f(.52, .28, .17), vec3f(.72, .50, .34), ss(.3, .7, fract(i.op.y * 2.3 + B.h * .7 + A.c))) * (.8 + .3 * A.h); }
    let wet = ss(1.3, .2, y);
    alb *= mix(1., .5, wet); gloss = mix(.08, .55, wet * ss(-1., .3, y)); bump = 1.3;
    alb = mix(alb, vec3f(.05, .15, .07) * (.6 + .6 * B.h), ss(.0, -1.2, y) * .7);
  } else if (mat >= 8) {
    // shells (8 scallop, 9 whelk, 10 cowrie, 11 moon snail); lp is the place on the mesh (m.z is 1 / scale)
    let hue = fract(sd * 3.7); let lp = (i.op - sd * 37.) * i.m.z;
    gloss = .5; bump = .15;
    if (mat <= 9) {
      // cream, pink or orange; the scallop with growth rings and radial ribs, the whelk with a dark band wound along its
      // whorls (aux runs out from the hinge / along the spire)
      var sc = mix(vec3f(.86, .79, .67), vec3f(.88, .56, .52), ss(.4, .6, hue));
      sc = mix(sc, vec3f(.86, .52, .26), ss(.75, .9, hue));
      var pat = .72 + .28 * ss(-.3, .3, sin(i.ao * 38. + sd * 9.));
      if (mat == 8) { pat *= .7 + .3 * ss(-.2, .4, cos(atan2(lp.x, lp.z) * 18.)); }
      else { pat = (.8 + .2 * B.h) * (1. - .6 * ss(.5, .62, i.ao) * ss(.86, .74, i.ao)); }
      alb = sc * pat * (.85 + .25 * B.h);
    } else if (mat == 10) {
      // cowrie: porcelain gloss; the crown tan, cream or grey-blue with dark brown spots (fewer and bigger on some), the
      // base white with a toothed slit along it
      let crown = ss(.5, .75, i.ao);
      var bc = mix(vec3f(.62, .45, .26), vec3f(.85, .76, .58), ss(.3, .5, hue));
      bc = mix(bc, vec3f(.48, .52, .55), ss(.7, .85, hue));
      let fq = mix(7., 13., fract(sd * 7.3)); let cp = floor(lp * fq); let fp = fract(lp * fq) - .5;
      let h1 = hs(dot(cp, vec3f(1., 57., 113.)) + sd * 17.);
      let spot = ss(.36, .26, length(fp - (vec3f(h1, fract(h1 * 9.1), fract(h1 * 31.7)) - .5) * .3)) * step(.3, h1);
      bc = mix(bc, vec3f(.16, .08, .04), spot * .85 * crown);
      let slit = ss(.05, .02, abs(lp.x)) * ss(.2, .05, i.ao);
      alb = mix(vec3f(.9, .87, .8), bc, ss(.3, .55, i.ao)) * (1. - .8 * slit * (.6 + .4 * ss(-.4, .4, sin(lp.z * 70.))));
      gloss = 1.; bump = .03;
    } else {
      // moon snail: smooth and glossy, tan or grey shading to cream at the mouth, fine growth lines across the whorl and
      // a darker band round its side
      var mc = mix(vec3f(.62, .5, .38), vec3f(.55, .55, .58), ss(.4, .6, hue));
      mc = mix(mc, vec3f(.88, .82, .72), ss(.5, 1., i.ao) * .7);
      let lines = .9 + .1 * sin(atan2(lp.z, lp.x) * 40. + sd * 5.);
      alb = mc * lines * (1. - .35 * ss(.15, .0, abs(on.y + .1))) * (.85 + .2 * B.h);
      gloss = .85; bump = .05;
    }
  } else if (mat == 6) {
    // palm: a ringed grey-brown trunk; fronds green, yellowing towards the tips, letting light through
    if (i.ao < 0.) {
      let rg = fract(i.op.y * 2.1 + B.h * .4);
      alb = mix(vec3f(.33, .27, .20), vec3f(.15, .12, .09), ss(.7, .95, rg)) * (.7 + .45 * B.h);
      bump = .9; gloss = .05;
    } else {
      alb = mix(vec3f(.07, .22, .04), vec3f(.34, .36, .09), ss(.5, 1., i.ao)) * (.8 + .35 * fract(sd * 13.1)) * (.85 + .3 * C.h);
      gloss = .4; bump = .15; flu = .7;
    }
  } else if (mat == 4) {
    let hue = fract(sd * 7.31);
    alb = mix(vec3f(.60, .17, .08), vec3f(.64, .35, .10), fract(hue * 3.));
    if (hue > .75) { alb = vec3f(.44, .18, .42); }
    alb *= (.45 + .75 * B.h) * (.7 + .3 * C.h);
    vao = i.ao * i.ao; gloss = .2; bump = 1.4; flu = .55;
  } else {
    let hue = fract(sd * 5.73);
    alb = mix(vec3f(.80, .08, .10), vec3f(.90, .22, .40), fract(hue * 4.));
    if (hue > .7) { alb = vec3f(.88, .42, .10); }
    if (hue > .9) { alb = vec3f(.55, .22, .75); }
    alb *= (.4 + .8 * B.h) * (.5 + .9 * i.ao * i.ao);
    alb = mix(alb, vec3f(1., .75, .6), ss(.8, 1., i.ao) * .35);
    emi = alb * .01; flu = .75; gloss = .25; bump = 1.5;
  }
  sgro *= 1. - sand;
  let rip = select(0., flt * max(gm.a, sand * .8) * cos((i.wp.x * .8 + i.wp.z * .35) * 5. + A.c * 9.) * .65, mat == 0);
  let N = normalize(qrot(i.q, normalize(on + (A.n * .85 + B.n * .65 + C.n * .45 * ss(60., 12., dist) + F.n * .5 * fk) * bump + vec3f(.8, sgro, .35) * vec3f(rip, 1., rip))));
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  let v1 = vol(i.wp + n0 * 1.5); let v2 = vol(i.wp + n0 * 4.5);
  let ao = (sat((v1.r - .5) * 8.) * .55 + sat((v2.r - .5) * 2.7) * .45) * vao * mix(ss(.12, .6, hgt), 1., max(sand, f32(mat == 6 || mat >= 8)));
  let z = zone(i.wp);
  let E = sunE(i.wp.y, z) * shadow9(i.wp + n0 * .35);
  let ndl = sat(dot(N, L));
  let am = (amb(i.wp, N, v1.g, z) + side(i.wp, N, sat((v2.r - .5) * 2.7), z)) * ao;
  let dl = E * ndl * (.10 + mix(vec3f(.33), ca, ss(.1, .45, dot(n0, L))) * 2.5);
  var c = alb * (dl + am) + emi + alb * flu * dot(dl + am, vec3f(.1, .5, .5));
  let H = normalize(V + L);
  c += E * (.25 + ca) * pow(sat(dot(N, H)), mix(10., 70., gloss)) * gloss * ndl * 1.8;
  c += (amb(i.wp, reflect(-V, N), v1.g, z) + side(i.wp, reflect(-V, N), sat((v2.r - .5) * 2.7), z)) * ao * (.08 + gloss) * .6 * pow(1. - sat(dot(N, V)), 2.5);
  return fin(fog(c, i.wp, z));
}
`;

// ---------------------------------------------------------------- leaves (kelp, grasses, ground cover)
const W_LEAF = S_B + /*wgsl*/`
override ROWS: f32 = 7.;
override FAR: f32 = 150.;
struct LI { @location(0) a: vec4f, @location(1) b: vec4f, @location(2) c: vec4f };
struct LO { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f,
  @location(3) @interpolate(flat) col: vec3f, @location(4) @interpolate(flat) pr: vec4f,
  @location(5) @interpolate(flat) sd: vec2f, @location(6) @interpolate(flat) spc: vec3f };
fn sway(p: vec2f, h: f32, t: f32) -> vec2f {
  let ph = dot(p, vec2f(.031, .017));
  let a = .024 * pow(max(h, 0.), 1.25);
  return a * (vec2f(sin(t * .5 + ph + h * .09), cos(t * .37 + ph * 1.3 + h * .07)) + .35 * vec2f(sin(t * 1.3 + ph * 3. + h * .3), cos(t * 1.1 + ph * 2. + h * .23)));
}
fn shape2(v: f32) -> f32 { return sin(3.14159 * sat(v)); }
fn pal(h: f32) -> vec3f {
  if (h < .3) { return vec3f(1., .62, .08); }
  if (h < .6) { return vec3f(.12, 1., .22); }
  if (h < .8) { return vec3f(.2, .85, 1.); }
  return vec3f(1., .3, .8);
}
@vertex fn vs(@builtin(vertex_index) vi: u32, i: LI) -> LO {
  var o: LO;
  let u = f32(vi & 1u) * 2. - 1.; let v = sin(f32(vi >> 1u) / (ROWS - 1.) * 1.5708);
  let ty = i32(i.c.x * 255. + .5); let s1 = i.c.y; let s2 = i.c.z;
  let t = g.cam.w;
  let len = i.a.w; let hA = i.b.w;
  let cy = cos(i.b.x); let sy = sin(i.b.x); let ct = cos(i.b.y); let st = sin(i.b.y);
  let d = vec3f(st * cy, ct, st * sy); let pe = vec3f(ct * cy, -st, ct * sy); let sd = vec3f(-sy, 0., cy);
  // per type: x sparkle prob, y translucency, z iridescence, w emissive
  var col = vec3f(0.); var pr = vec4f(0.); var spc = vec3f(0.); var shp = vec2f(.75, .7); var wav = 1.; var fls = 1.;
  let hsel = hs(s1 * 13.7 + s2 * 71.3);
  switch ty {
    case 0 { col = mix(vec3f(.11, .125, .022), vec3f(.04, .10, .04), s1); col = mix(col, vec3f(.25, .17, .025), step(.72, s2)); pr = vec4f(.24, .9, 0., 0.); spc = pal(hsel * .72); shp = vec2f(.5, .32); wav = 1.9; }
    case 1 { col = vec3f(.10, .11, .035); pr = vec4f(0., .2, 0., 0.); shp = vec2f(.05, .1); wav = .3; fls = .3; }
    case 2 { col = mix(vec3f(.05, .20, .16), vec3f(.12, .26, .22), s1); col = mix(col, vec3f(.30, .14, .24), step(.85, s2)); pr = vec4f(.05, 1.0, .25, 0.); spc = vec3f(.6, 1., .9); shp = vec2f(.45, .35); wav = 2.2; }
    case 3 { col = mix(vec3f(.02, .05, .065), vec3f(.05, .03, .08), s1); col = mix(col, vec3f(.09, .03, .09), step(.8, s2)); pr = vec4f(.2, .85, .55, .02); spc = mix(vec3f(.5, .35, 1.), vec3f(.2, 1., .7), step(.6, hsel)); shp = vec2f(.7, .6); wav = 2.4; }
    case 4 { col = mix(vec3f(.30, .15, .02), vec3f(.42, .25, .04), s1); pr = vec4f(.2, 1., .1, 0.); spc = vec3f(1., .85, .5); shp = vec2f(.5, .4); wav = 1.8; }
    case 5 { col = mix(vec3f(.85, .05, .40), vec3f(.60, .10, .80), step(.7, s1)); col = mix(col, vec3f(.95, .25, .55), step(.75, s2)); pr = vec4f(.22, .8, 0., .30); spc = vec3f(1., .35, .8); shp = vec2f(.6, .6); fls = 2.; }
    case 6 { col = mix(vec3f(.80, .16, .16), vec3f(.92, .36, .42), s1); pr = vec4f(.06, 1., 0., .10); spc = vec3f(1., .5, .5); shp = vec2f(.4, .3); wav = 2.; }
    default { col = mix(vec3f(.05, .40, .36), vec3f(.10, .52, .58), s1); pr = vec4f(.1, .9, .2, .04); spc = vec3f(.3, 1., .9); shp = vec2f(.6, .5); }
  }
  pr.x = step(hs(s1 * 91.7 + s2 * 37.1 + i.b.x), pr.x);
  let k = (i.c.w - .3) * 2.0 + sin(t * (.8 + s1) * fls + s2 * 40. + hA * .25) * .10 * fls;
  let wph = v * (3. + 5. * s2) + s1 * 30. + t * 1.1;
  let wv = sin(wph) * .12 * wav;
  let kq = k * 1.7; let ka = select(kq, .06, abs(kq) < .06);
  let sK = sin(ka * v); let cK = cos(ka * v);
  let c = i.a.xyz + len * (d * (sK / ka) + pe * ((1. - cK) / ka + wv * v));
  let sl = sK + wv + cos(wph) * .10 * wav * v * (3. + 5. * s2);
  let N = normalize(pe * cK - d * sl); let T0 = normalize(d * cK + pe * sl);
  let tw = (s1 - .5) * 2.4 * v + sin(t * .9 + s2 * 20.) * .25 * v;
  let S = sd * cos(tw) + N * sin(tw); let N2 = N * cos(tw) - sd * sin(tw);
  let shape = pow(max(sin(3.14159 * pow(v, shp.x)), 0.), shp.y);
  let shp_ = g.res.x == 0.;
  let cd = distance(i.a.xyz, g.cam.xyz); let far = FAR * g.mis.z;
  let nearK = select(1. - ss(26., 40., cd), 0., shp_);
  let farK = select((1. - ss(far * .8, far, cd)) * ss(.6, 2.2, distance(c, g.cam.xyz)) * ss(len * 1.1 + .5, len * 2.2 + 1.2, distance(i.a.xyz + d * (len * .5), g.cam.xyz)), 1., shp_);
  let ruf = sin(v * 10. + s2 * 30. + t * .6) * i.b.z * .36 * u * shape2(v) * nearK;
  var p = c + S * (u * farK * select(i.b.z * .5 * shape, select(max(i.b.z * .5, .09) * shape, 0., ty == 1), shp_));
  p += N2 * ruf;
  let sw = sway(i.a.xz, hA + (p.y - i.a.y), t);
  p.x += sw.x; p.z += sw.y;
  o.cp = g.vp * vec4f(p, 1.); o.wp = p; o.n = normalize(N2 + S * u * .55 - T0 * cos(v * 10. + s2 * 30. + t * .6) * u * .7 * nearK); o.uv = vec2f(u, v);
  o.col = col; o.pr = pr; o.sd = vec2f(s1, s2); o.spc = spc;
  return o;
}
struct GO { @builtin(position) cp: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) col: vec3f };
@vertex fn vsGl(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f) -> GO {
  var o: GO; let q = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2. - 1.; let t = g.cam.w;
  var p = a.xyz; let sw = sway(a.xz, a.w, t); p.x += sw.x; p.z += sw.y;
  p += .1 * vec3f(sin(t * .7 + b.x * 50.), sin(t * .9 + b.x * 70.), cos(t * .8 + b.x * 90.));
  let d = length(p - g.cam.xyz);
  if (d > 120. || dot(p - g.cam.xyz, g.fwd.xyz) < -1.) { o.cp = vec4f(0., 0., 2., 1.); return o; }
  let tw = pow(.5 + .5 * sin(t * (.35 + .9 * hs(b.x)) + b.x * 100.), 4.);
  let sz = min(max(b.z, d * .0026), d * .0045);
  let w = p + (g.right.xyz * q.x + g.up.xyz * q.y) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.uv = q;
  let z = zone(p);
  let lit = .3 + 1.8 * shadow1(p) * sunE(p.y, z).g;
  let e = b.z / sz;
  o.col = pal(b.y) * (.12 + tw * 1.7) * lit * e * e * exp(-SIG.g * d) * ss(.4, 1.5, d) * 17.;
  return o;
}
@fragment fn fsGl(i: GO) -> @location(0) vec4f {
  let r = dot(i.uv, i.uv);
  return vec4f(min(i.col * exp(-r * 7.) * (1. - ss(.7, 1., r)), vec3f(10.)), 0.);
}
@fragment fn fs(i: LO, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let dist = length(i.wp - g.cam.xyz);
  let ca = caus2(i.wp, dist);
  var n = normalize(i.n); if (!ff) { n = -n; }
  let V = normalize(g.cam.xyz - i.wp); let L = g.sun.xyz;
  let z = zone(i.wp);
  let lt = textureSample(tD, sR, vec2f(i.uv.x * .13 + i.sd.x * 3.7, i.uv.y * .8 + i.sd.y * 5.3));
  let vv = vol(i.wp + vec3f(0., .8, 0.));
  let E = sunE(i.wp.y, z) * shadow1(i.wp + L * .3);
  let ndl = dot(n, L);
  var alb = i.col * (.72 + .28 * ss(0., .25, abs(i.uv.x))) * mix(.5, 1.12, i.uv.y) * (1. - .45 * ss(30., 8., dist) * ss(.6, 1., sin(i.uv.y * 40. - abs(i.uv.x) * 7. + i.sd.x * 40.))) * (.58 + .42 * ss(0., .13, abs(i.uv.x))) * (.5 + 1.0 * lt.b) * (.65 + .7 * lt.a);
  let ndv = sat(dot(n, V));
  let ir = .5 + .5 * cos(TAU * (vec3f(0., .33, .67) + ndv * 1.1 + i.sd.x * .22 + i.uv.y * .5 + .55));
  alb = mix(alb, alb * .5 + ir * vec3f(.15, .13, .30), i.pr.z * (1. - ndv) * .8);
  let tr = (max(-ndl, 0.) * .85 + .15) * i.pr.y;
  let trc = alb * mix(vec3f(1.), vec3f(1.5, 1.4, .75), sat(i.pr.y) * (1. - i.pr.z));
  let aov = sat((vv.r - .5) * 6.) * mix(.4, 1., i.uv.y);
  let am = (amb(i.wp, n, vv.g, z) + amb(i.wp, -n, vv.g, z) * i.pr.y * .55 * vec3f(1.1, 1.15, .7) + side(i.wp, n, sat((vv.r - .5) * 4.), z) * .6) * (.3 + .7 * aov);
  var c = E * (.06 + ca * 1.5) * (alb * max(ndl, 0.) + trc * tr) + alb * am;
  let H = normalize(V + L);
  c += E * (pow(sat(dot(n, H)), 40.) * (.45 + ir * i.pr.z * 2.) + pow(sat(dot(n, H)), 9.) * .07) + am * ir * i.pr.z * pow(1. - ndv, 3.) * 1.5;
  c += E * trc * i.pr.y * pow(sat(dot(-V, L)), 3.) * 1.2;
  c += alb * i.pr.w * (.5 + 3. * dot(am + E * .3, vec3f(.1, .5, .5)));
  // sparkle: whole-leaf glints that twinkle slowly
  let tw = pow(.5 + .5 * sin(g.cam.w * (.5 + i.sd.y * 1.4) + i.sd.x * 90.), 5.);
  let m = ss(.2, .0, abs(i.uv.y - (.35 + .45 * i.sd.y))) * (1. - i.uv.x * i.uv.x);
  let lit = .35 + E.g * 1.2;
  c += i.spc * i.pr.x * (.1 + tw) * m * lit * .6;
  return fin(fog(c, i.wp, z));
}
`;

// ---------------------------------------------------------------- fish + mantas
const W_ANIM = S_B + /*wgsl*/`
struct VI { @location(0) p: vec3f, @location(1) n: vec4f, @location(2) a: vec4f, @location(3) b: vec4f };
struct VO { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) op: vec3f, @location(3) @interpolate(flat) sd: f32, @location(4) lt: f32 };
@vertex fn vsFish(i: VI) -> VO {
  var o: VO;
  let s = i.b.x; let h = vec3f(hs(s), hs(s + .37), hs(s + .71));
  let R = i.a.w; let t = g.cam.w;
  let ta = t * i.b.y + i.b.w * 6.3 + (h.x - .5) * (26. / R);
  let ph = i.b.w * 17.;
  let P = i.a.xyz + vec3f(R * cos(ta), 2.2 * sin(3. * ta + ph), R * .6 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 6.6 * cos(3. * ta + ph), R * .6 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = cross(T, S);
  let off = S * ((h.y - .5) * 5. + sin(t * .6 + s * 40.) * .5) + Up * ((h.z - .5) * 3.2 + cos(t * .5 + s * 31.) * .4);
  var l = i.p * i.b.z * (.75 + .5 * h.z);
  l.z += sin(t * 9. + s * 50. + l.x * 5.) * .22 * (.25 * i.b.z - l.x);
  let w = P + off + T * l.x + Up * l.y + S * l.z;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = s;
  o.lt = shadow1(w);
  return o;
}
@fragment fn fsFish(i: VO) -> @location(0) vec4f {
  let n = normalize(i.n); let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  let z = zone(i.wp); let vv = vol(i.wp);
  var alb = mix(vec3f(.50, .68, .80), vec3f(.10, .22, .40), ss(-.05, .2, i.op.y));
  alb = mix(alb, vec3f(.95, .8, .3), step(.86, fract(i.sd * 7.7)) * .6);
  let E = sunE(i.wp.y, z) * i.lt;
  var c = alb * (E * (.25 + .75 * sat(dot(n, L))) + amb(i.wp, n, vv.g, z) * 1.3);
  c += E * pow(sat(dot(n, normalize(V + L))), 24.) * 1.6 + vec3f(.3, .6, .7) * pow(1. - sat(dot(n, V)), 3.) * .25 * vv.g;
  return fin(fog(c, i.wp, z));
}
struct VS { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) op: vec3f, @location(3) @interpolate(flat) sd: f32, @location(4) tip: f32 };
@vertex fn vsShark(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 1.8 * sin(2. * ta + i.b.w * 6.), R * .7 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 3.6 * cos(2. * ta + i.b.w * 6.), R * .7 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = cross(T, S);
  var l = i.p;
  let sw = sin(t * 3.4 * (.8 + .4 * i.b.w) - l.x * 4. + i.b.w * 20.);
  l.z += sw * .09 * ss(.5, -1., l.x) * (.4 + .6 * ss(.2, -.9, l.x));
  let w = P + (T * l.x + Up * l.y + S * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
@fragment fn fsShark(i: VS) -> @location(0) vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  var n = normalize(i.n); if (dot(n, V) < 0.) { n = -n; }
  let z = zone(i.wp); let vv = vol(i.wp);
  let dist = length(i.wp - g.cam.xyz); let ca = caus(i.wp, dist);
  let mot = textureSample(tD, sR, i.op.xz * 2.5 + i.sd).a;
  let up = ss(-.3, .5, n.y);
  var alb = mix(vec3f(.78, .80, .78), vec3f(.20, .22, .22) * (.8 + .5 * mot), up);
  alb = mix(alb, vec3f(.012, .012, .014), max(ss(.45, .85, i.tip), ss(.3, .8, -i.tip)));
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, n, vv.g, z) * 1.2 + side(i.wp, n, 1., z) * .5);
  c += E * pow(sat(dot(n, normalize(V + L))), 40.) * .5 * (.3 + ca);
  return fin(fog(c, i.wp, z));
}
// barracuda: fast, straight-bodied swimmers with a little tail-driven sway
@vertex fn vsBarra(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 1.6 * sin(2. * ta + i.b.w * 6.), R * .7 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 3.2 * cos(2. * ta + i.b.w * 6.), R * .7 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = cross(T, S);
  var l = i.p;
  let sw = sin(t * 5.5 * (.9 + .2 * fract(i.b.w * 7.)) - l.x * 4. + i.b.w * 20.);
  l.z += sw * .08 * ss(.3, -.8, l.x) * (.25 + .75 * ss(0., -.8, l.x));
  let w = P + (T * l.x + Up * l.y + S * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
fn barraShade(i: VS, alb: vec3f, n: vec3f) -> vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  let z = zone(i.wp); let vv = vol(i.wp);
  let dist = length(i.wp - g.cam.xyz); let ca = caus(i.wp, dist);
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, n, vv.g, z) * 1.2 + side(i.wp, n, 1., z) * .5);
  c += E * pow(sat(dot(n, normalize(V + L))), 36.) * .9 * (.3 + ca);
  return fin(fog(c, i.wp, z));
}
@fragment fn fsGreatBarra(i: VS) -> @location(0) vec4f {
  var n = normalize(i.n); if (dot(n, normalize(g.cam.xyz - i.wp)) < 0.) { n = -n; }
  let k = ss(-.1, .5, n.y + i.op.y * 2.);
  var alb = mix(vec3f(.80, .82, .80), vec3f(.28, .33, .33), k);
  let blot = ss(.55, .8, textureSample(tD, sR, i.op.xz * 6. + i.sd).a) * ss(-.04, .0, -i.op.y) * step(i.op.x, .45);   // dark blotches on the flank
  alb = mix(alb, vec3f(.07, .08, .08), blot * .8);
  alb = mix(alb, vec3f(.05), step(i.tip, -.5));
  return barraShade(i, alb, n);
}
@fragment fn fsChevronBarra(i: VS) -> @location(0) vec4f {
  var n = normalize(i.n); if (dot(n, normalize(g.cam.xyz - i.wp)) < 0.) { n = -n; }
  let k = ss(-.1, .5, n.y + i.op.y * 2.);
  var alb = mix(vec3f(.86, .86, .80), vec3f(.30, .38, .34), k);
  // dark chevron bars, pointing forward, along the upper flank
  let ch = abs(fract((i.op.x + abs(i.op.y) * 1.6) * 7.) - .5);
  alb = mix(alb, vec3f(.06, .07, .07), step(ch, .15) * ss(-.03, .0, i.op.y) * step(i.op.x, .5) * step(-.55, i.op.x));
  alb = mix(alb, vec3f(.95, .85, .3), ss(.5, .7, i.tip) * step(.0, i.tip) * step(i.op.x, -.6) * .8);
  alb = mix(alb, vec3f(.05), step(i.tip, -.5));
  return barraShade(i, alb, n);
}
// dolphins (flukes beat up and down, glide with a slow rise and fall) and tuna (fast, stiff, tail-driven sway)
@vertex fn vsDolphin(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 2.5 * sin(2. * ta + i.b.w * 6.), R * .7 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 5. * cos(2. * ta + i.b.w * 6.), R * .7 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = cross(T, S);
  var l = i.p;
  let sw = sin(t * 4.2 * (.9 + .2 * fract(i.b.w * 7.)) - l.x * 3. + i.b.w * 20.);
  l.y += sw * .1 * ss(.3, -1., l.x) * (.3 + .7 * ss(0., -.9, l.x));
  let w = P + (T * l.x + Up * l.y + S * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
@fragment fn fsDolphin(i: VS) -> @location(0) vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  var n = normalize(i.n); if (dot(n, V) < 0.) { n = -n; }
  let z = zone(i.wp); let vv = vol(i.wp);
  let dist = length(i.wp - g.cam.xyz); let ca = caus(i.wp, dist);
  let mot = textureSample(tD, sR, i.op.xz * 3. + i.sd).a;
  let up = ss(-.15, .45, n.y + i.op.y * 1.5);
  var alb = mix(vec3f(.80, .80, .78), vec3f(.30, .35, .40) * (.85 + .3 * mot), up);
  alb = mix(alb, vec3f(.15, .17, .20), ss(.1, .6, abs(i.op.z) * 4.) * step(.0, i.op.x) * .0);
  alb = mix(alb, vec3f(.015), step(i.tip, -.5));
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, n, vv.g, z) * 1.2 + side(i.wp, n, 1., z) * .5);
  c += E * pow(sat(dot(n, normalize(V + L))), 50.) * .7 * (.3 + ca);
  return fin(fog(c, i.wp, z));
}
@vertex fn vsTuna(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 2. * sin(3. * ta + i.b.w * 6.), R * .7 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 6. * cos(3. * ta + i.b.w * 6.), R * .7 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = cross(T, S);
  var l = i.p;
  let sw = sin(t * 9. * (.9 + .2 * fract(i.b.w * 7.)) - l.x * 5. + i.b.w * 20.);
  l.z += sw * .09 * ss(.1, -.7, l.x) * (.2 + .8 * ss(-.1, -.8, l.x));
  let w = P + (T * l.x + Up * l.y + S * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
@fragment fn fsTuna(i: VS) -> @location(0) vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  var n = normalize(i.n); if (dot(n, V) < 0.) { n = -n; }
  let z = zone(i.wp); let vv = vol(i.wp);
  let dist = length(i.wp - g.cam.xyz); let ca = caus(i.wp, dist);
  let k = ss(-.1, .5, n.y + i.op.y * 2.);
  var alb = mix(vec3f(.78, .80, .82), vec3f(.05, .11, .24), k);
  alb = mix(alb, vec3f(.9, .72, .12), step(.0, i.op.y + .01) * ss(.0, .06, .09 - abs(i.op.y)) * .0 + ss(.5, .75, i.tip) * step(.0, i.tip));
  alb = mix(alb, vec3f(.01), step(i.tip, -.5));
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, n, vv.g, z) * 1.2 + side(i.wp, n, 1., z) * .5);
  c += E * pow(sat(dot(n, normalize(V + L))), 30.) * 1.0 * (.3 + ca) * (1. - k * .6);
  return fin(fog(c, i.wp, z));
}
// Moorish idol and butterflyfish (the bodies swim as the schooling fish do, in vsFish)
fn reefLight(alb: vec3f, i: VO) -> vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  var n = normalize(i.n); if (dot(n, V) < 0.) { n = -n; }
  let z = zone(i.wp); let vv = vol(i.wp);
  let E = sunE(i.wp.y, z) * i.lt;
  var c = alb * (E * (.25 + .75 * sat(dot(n, L))) + amb(i.wp, n, vv.g, z) * 1.3);
  c += E * pow(sat(dot(n, normalize(V + L))), 24.) * 1.2 + vec3f(.3, .6, .7) * pow(1. - sat(dot(n, V)), 3.) * .25 * vv.g;
  return fin(fog(c, i.wp, z));
}
@fragment fn fsIdol(i: VO) -> @location(0) vec4f {
  let x = i.op.x; let y = i.op.y;
  var alb = mix(vec3f(.95, .94, .88), vec3f(.98, .8, .15), ss(.06, -.02, x) * ss(-.2, -.1, x));
  alb = mix(alb, vec3f(.97, .5, .1), ss(.34, .42, x) * .85);
  alb = mix(alb, vec3f(.015, .015, .02), max(ss(.14, .17, x) * ss(.31, .28, x), ss(-.15, -.19, x)));
  alb = mix(alb, vec3f(.95, .95, .9), ss(.3, .36, y) * (1. - ss(.2, .0, x) * .0));
  alb = mix(alb, vec3f(.015, .015, .02), ss(.3, .36, y) * ss(.0, .1, x) * .9);
  alb = mix(alb, vec3f(.9, .9, .85), ss(-.5, -.54, x) * .8);
  return reefLight(alb, i);
}
@fragment fn fsButterfly(i: VO) -> @location(0) vec4f {
  let x = i.op.x; let y = i.op.y;
  var alb = mix(vec3f(.98, .85, .12), vec3f(.97, .96, .9), ss(.16, .26, x));
  alb = mix(alb, vec3f(.015, .015, .02), ss(.12, .15, x) * ss(.24, .21, x));
  let d = length(vec2f(x + .16, (y - .12) * 1.2));
  alb = mix(alb, vec3f(.95, .95, .9), ss(.07, .06, d)); alb = mix(alb, vec3f(.01, .01, .015), ss(.045, .035, d));
  alb = mix(alb, vec3f(.1, .08, .03), ss(.2, .26, abs(y)) * .5);
  alb = mix(alb, vec3f(.95, .9, .5), ss(-.3, -.5, x) * .6);
  return reefLight(alb, i);
}
// crabs and lobsters: crawl in small loops, legs lift and swing (vertex aux = how much a vertex moves)
fn crawlVS(i: VI, side: bool) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), .1 * sz, R * .7 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 0., R * .7 * cos(ta))) * sign(i.b.y);
  let S = normalize(cross(vec3f(0., 1., 0.), T)); let Up = vec3f(0., 1., 0.);
  let bx = select(T, S, side); let bz = select(-S, T, side);
  var l = i.p; let wg = sat(i.n.w);
  let ph = i.p.x * 14. + select(0., 3.14, i.p.z > 0.) + i.b.w * 20.;
  let sp = abs(i.b.y) * R * 14. + 2.;
  l.y += max(sin(t * sp + ph), 0.) * .03 * wg;
  if (side) { l.z += cos(t * sp + ph) * .025 * wg; } else { l.x += cos(t * sp + ph) * .025 * wg; l.z += sin(t * 1.1 + i.b.w * 9. + l.x * 3.) * .06 * wg * step(.3, l.x); }
  let w = P + (bx * l.x + Up * l.y + bz * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = bx * i.n.x + Up * i.n.y + bz * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
@vertex fn vsCrab(i: VI) -> VS { return crawlVS(i, true); }
@vertex fn vsLobster(i: VI) -> VS { return crawlVS(i, false); }
@fragment fn fsCrab(i: VS) -> @location(0) vec4f {
  var n = normalize(i.n); if (dot(n, normalize(g.cam.xyz - i.wp)) < 0.) { n = -n; }
  let mot = textureSample(tD, sR, i.op.xz * 4. + i.sd).a;
  var alb = mix(vec3f(.55, .2, .1), vec3f(.8, .38, .15), mot);
  alb = mix(alb, vec3f(.9, .75, .55), ss(.1, -.2, n.y) * .5);
  alb = mix(alb, vec3f(.92, .85, .75), ss(.2, .4, i.tip) * step(.0, i.tip) * ss(.3, .4, i.op.x) * .8);   // pale pincer tips
  alb = mix(alb, vec3f(.01), step(i.tip, -.5));
  return barraShade(i, alb, n);
}
@fragment fn fsLobster(i: VS) -> @location(0) vec4f {
  var n = normalize(i.n); if (dot(n, normalize(g.cam.xyz - i.wp)) < 0.) { n = -n; }
  let mot = textureSample(tD, sR, i.op.xz * 5. + i.sd).a;
  var alb = mix(vec3f(.42, .16, .08), vec3f(.62, .28, .12), mot);
  let band = ss(.4, .5, abs(fract(i.op.x * 9.) - .5)) * step(i.op.x, -.1) * step(-.52, i.op.x);   // pale bands between the abdomen segments
  alb = mix(alb, vec3f(.85, .75, .55), band * .7);
  alb = mix(alb, vec3f(.8, .7, .5), ss(.15, .4, i.tip) * step(.0, i.tip) * ss(.02, .06, abs(i.op.z)) * step(.35, abs(i.op.x)) * .0 + step(.0, i.tip) * step(.03, abs(i.op.z)) * ss(.2, .5, i.tip) * .35);
  alb = mix(alb, vec3f(.01), step(i.tip, -.5));
  return barraShade(i, alb, n);
}
// boxfish: a brown one with pale speckles and a dark blue one with bright blue-white spots
fn boxSpots(i: VO, sc: f32) -> vec3f { let v = vor(i.op.xy * sc + vec2f(i.sd * 9., abs(i.op.z) * 0.) + select(0., 31., i.op.z < 0.)); return v; }
fn boxEye(alb: vec3f, i: VO) -> vec3f {
  let d = length(vec2f(i.op.x - .27, i.op.y - .06));
  var a = mix(alb, vec3f(.9, .85, .6), ss(.05, .04, d)); a = mix(a, vec3f(.01), ss(.03, .025, d)); return a;
}
@fragment fn fsBoxBrown(i: VO) -> @location(0) vec4f {
  let v = boxSpots(i, 14.);
  var alb = mix(vec3f(.62, .42, .12), vec3f(.35, .2, .06), ss(.1, .3, abs(i.op.y)) * .6);
  alb = mix(alb, vec3f(.94, .88, .62), ss(.2, .14, v.x) * .9);
  alb = mix(alb, vec3f(.85, .75, .4), ss(-.15, -.28, i.op.y) * .5);
  alb = mix(alb, vec3f(.7, .5, .15), ss(-.4, -.5, i.op.x) * .7);
  return reefLight(boxEye(alb, i), i);
}
@fragment fn fsBoxBlue(i: VO) -> @location(0) vec4f {
  let v = boxSpots(i, 11.);
  var alb = mix(vec3f(.03, .08, .26), vec3f(.05, .13, .38), ss(-.2, .2, i.op.y));
  alb = mix(alb, vec3f(.62, .85, .98), ss(.2, .13, v.x) * .95);
  alb = mix(alb, vec3f(.9, .82, .2), ss(.3, .4, i.op.x) * .0 + ss(.34, .39, i.op.x) * .7);
  alb = mix(alb, vec3f(.1, .2, .5), ss(-.4, -.5, i.op.x) * .6);
  return reefLight(boxEye(alb, i), i);
}
// sea turtles: glide on slow ovals, the flippers beat (aux of the vertex: 0.5 + half the weight of the beat)
override SP: f32 = 0.;
fn h2(p: vec2f) -> vec2f { return vec2f(hs(dot(p, vec2f(127.1, 311.7))), hs(dot(p, vec2f(269.5, 183.3)))); }
fn vor(p: vec2f) -> vec3f {
  let i = floor(p); let f = fract(p); var a = 9.; var b = 9.; var id = 0.;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec2f(f32(x), f32(y)); let r = o + h2(i + o) - f; let d = dot(r, r);
    if (d < a) { b = a; a = d; id = hs(dot(i + o, vec2f(7.3, 17.9))); } else if (d < b) { b = d; }
  } }
  return vec3f(sqrt(vec2f(a, b)), id);
}
@vertex fn vsTurtle(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 1.5 * sin(2. * ta + i.b.w * 6.), R * .75 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 3. * cos(2. * ta + i.b.w * 6.), R * .75 * cos(ta))) * sign(i.b.y);
  var S = normalize(cross(vec3f(0., 1., 0.), T)); var Up = cross(T, S);
  let bank = -.14 * sign(i.b.y);
  let S2 = S * cos(bank) + Up * sin(bank); Up = Up * cos(bank) - S * sin(bank); S = S2;
  let ph = t * (3.4 - .8 * SP * (2. - SP)) + i.b.w * 20.;
  let w = clamp((i.n.w - .5) * 2., 0., 1.) * step(.25, i.n.w);
  var l = i.p;
  l.y += sin(ph - w * 3.) * .5 * w - .035 * sin(ph);
  l.x -= cos(ph - w * 3.) * .09 * w;
  let wp = P + (T * l.x + Up * l.y + S * l.z) * sz;
  o.cp = g.vp * vec4f(wp, 1.); o.wp = wp; o.n = T * i.n.x + Up * i.n.y + S * i.n.z; o.op = i.p; o.sd = i.b.w; o.tip = i.n.w;
  return o;
}
@fragment fn fsTurtle(i: VS) -> @location(0) vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  var n = normalize(i.n); if (dot(n, V) < 0.) { n = -n; } // the surface normal that faces the viewer, whichever way the mesh winds
  let z = zone(i.wp); let vv = vol(i.wp);
  let dist = length(i.wp - g.cam.xyz); let ca = caus(i.wp, dist);
  let tx = textureSample(tD, sR, i.op.xz * 1.7 + i.sd);
  let tx2 = textureSample(tD, sR, i.op.zy * 3.1 + i.sd * 3.);
  let sk = step(.25, i.tip);
  let eye = ss(.6, .95, -i.tip); let mouth = ss(.2, .5, -i.tip) * (1. - eye);
  let up = ss(-.25, .3, n.y);
  let sc = vor(vec2f(i.op.z, i.op.y + i.op.x) * 30.); let scE = ss(0., .2, sc.y - sc.x);
  var alb = vec3f(0.); var gloss = 30.;
  if (SP < .5) {
    // green: olive-brown shell with dark radial streaks and seams between the scutes, cream belly, olive skin
    let v = vor(i.op.xz * 6.5 + i.sd * 9.); let edge = ss(0., .13, v.y - v.x);
    var shell = mix(vec3f(.62, .5, .2), vec3f(.2, .13, .05), ss(.35, .72, tx.a + .22 * sin(i.op.x * 15. + tx.b * 5.)));
    shell = mix(vec3f(.09, .06, .03), shell * (.7 + .6 * v.z), .4 + .6 * edge);
    let belly = vec3f(.8, .7, .4) * (.75 + .3 * tx.a);
    var skin = mix(vec3f(.5, .5, .34), vec3f(.24, .27, .16), ss(.3, .7, tx2.a));
    skin = mix(skin * .6, skin, scE); skin = mix(skin, vec3f(.78, .72, .42), (1. - up) * .55);
    alb = mix(mix(belly, shell, up), skin, sk);
  } else if (SP < 1.5) {
    // leatherback: black, rubbery, with pale spots and a pink-white belly
    let spots = ss(.74, .8, tx.a * .6 + tx2.a * .5);
    var back = mix(vec3f(.07, .08, .1), vec3f(.75, .75, .8), spots * (.35 + .65 * up));
    back = mix(back, vec3f(.07, .08, .1), ss(.6, 1., abs(i.op.z) / .4) * .5);
    let belly = mix(vec3f(.5, .4, .4), vec3f(.12, .1, .12), ss(.4, .7, tx.a));
    alb = mix(belly, back, up); gloss = 14.;
  } else {
    // hawksbill: amber shell streaked with brown and black, overlapping scutes, dark skin outlined in yellow
    let v = vor(i.op.xz * 8. + i.sd * 9.); let edge = ss(0., .12, v.y - v.x);
    let streak = ss(.42, .62, tx.a + sin(i.op.x * 22. + tx.b * 6.) * .18 + (v.y - v.x) * .35);
    var shell = mix(vec3f(.95, .56, .12), vec3f(.14, .07, .03), streak);
    shell = mix(vec3f(.85, .58, .16), shell * (.75 + .5 * v.z), .5 + .5 * edge);
    let belly = vec3f(.72, .56, .22) * (.8 + .3 * tx.a);
    var skin = mix(vec3f(.8, .6, .2), vec3f(.2, .14, .09), scE);
    alb = mix(mix(belly, shell, up), skin, sk); gloss = 90.;
  }
  alb = mix(alb, vec3f(.012), max(eye, mouth * .8));
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, n, vv.g, z) * 1.15 + side(i.wp, n, 1., z) * .5);
  c += E * pow(sat(dot(n, normalize(V + L))), gloss) * (.25 + .0025 * gloss) * (.3 + ca) + eye * E * pow(sat(dot(n, normalize(V + L))), 120.) * 1.5;
  return fin(fog(c, i.wp, z));
}
@vertex fn vsManta(i: VI) -> VO {
  var o: VO;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z;
  let ta = t * i.b.y + i.b.x;
  let P = i.a.xyz + vec3f(R * cos(ta), 2.5 * sin(2. * ta + i.b.w), R * .75 * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 5. * cos(2. * ta + i.b.w) * 1., R * .75 * cos(ta))) * sign(i.b.y);
  var S = normalize(cross(vec3f(0., 1., 0.), T)); var Up = cross(T, S);
  let bank = -.28 * sign(i.b.y);
  let S2 = S * cos(bank) + Up * sin(bank); Up = Up * cos(bank) - S * sin(bank); S = S2;
  let u = i.n.w; let au = abs(u);
  let fp = t * 1.25 + i.b.w * 5. - au * 1.2;
  let amp = .36 * pow(au, 1.6);
  var l = i.p;
  l.y += amp * sin(fp) - .1 * sin(t * 1.25 + i.b.w * 5.);
  let tail = ss(-.5, -1.9, l.z) * step(au, .001);
  l.x += tail * sin(t * .8 + l.z * 2.) * .12;
  let sl = (.576 * pow(au, .6) * sin(fp) - .43 * pow(au, 1.6) * cos(fp)) * sign(u);
  let ln = normalize(vec3f(i.n.x - sl * i.n.y, i.n.y + sl * i.n.x, i.n.z));
  let w = P + (S * l.x + Up * l.y + T * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = S * ln.x + Up * ln.y + T * ln.z; o.op = i.p; o.sd = i.b.w;
  o.lt = 1.;
  return o;
}
@fragment fn fsManta(i: VO) -> @location(0) vec4f {
  let dist = length(i.wp - g.cam.xyz);
  let ca = caus(i.wp, dist);
  let tx = textureSample(tD, sR, i.op.xz * .9 + i.sd);
  let n = normalize(i.n + (vec3f(tx.r, 0., tx.g) - vec3f(.5, 0., .5)) * .5); let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  let z = zone(i.wp); let vv = vol(i.wp);
  let top = ss(-.2, .25, normalize(i.n).y);
  let au = abs(i.op.x);
  let gill = ss(.25, .0, abs(au - .13) * 8.) * ss(.04, .12, i.op.z) * ss(.34, .26, i.op.z) * ss(.2, .8, sin(i.op.z * 110.));
  var belly = vec3f(.13, .17, .21) * (.6 + .6 * tx.b) * (1. - .7 * gill);
  belly = mix(belly, vec3f(.05, .08, .11), sat(ss(.45, .9, au + tx.a * .35) + ss(-.1, -.4, i.op.z + tx.b * .2) * .7));
  var back = vec3f(.04, .065, .10) + vec3f(.10, .16, .2) * ss(.5, .75, tx.a);
  back = mix(back, vec3f(.36, .46, .52), ss(.25, .0, abs(au - .26) * 3.5 + abs(i.op.z - .12) * 5.) * .8);
  var alb = mix(belly, back, top);
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  let ndv = sat(dot(n, V));
  let ir = .5 + .5 * cos(TAU * (vec3f(0., .33, .67) + ndv * 1.1 + tx.a * 1.5 + .55));
  let fillN = vec3f(n.x, abs(n.y) * .55 + .25, n.z);
  var c = alb * (E * sat(dot(n, L)) * (.3 + ca) + amb(i.wp, fillN, vv.g, z) * 1.1 + side(i.wp, n, 1., z) * .8);
  c += ir * vec3f(.35, .16, .6) * (.07 + .22 * tx.b) * (.4 + E.g * .2 * ca.g) * (1. - top * .3);
  c += E * pow(sat(dot(n, normalize(V + L))), 30.) * .5 * (.3 + ca);
  let sky = amb(i.wp, vec3f(0., 1., 0.), vv.g, z);
  c += alb * sky * ca * .45 * (1. - top) + sky * pow(1. - ndv, 3.) * .35;
  return fin(fog(c, i.wp, z));
}
`;

// ---------------------------------------------------------------- sea birds (SP: 0 gull, 1 pelican, 2 cormorant)
const W_BIRD = /*wgsl*/`
// Each flies an oval at its own speed (b.y, signed), banking into the turn. Gulls flap in bursts and glide with their
// wings raised, pelicans give a few slow beats and glide, cormorants beat fast all the time. A wing turns about its root
// (the tips lag and swing further); the body dips as the wings come up.
@vertex fn vsBird(i: VI) -> VS {
  var o: VS;
  let t = g.cam.w; let R = i.a.w; let sz = i.b.z; let sd = i.b.w;
  let gull = SP < .5; let pel = abs(SP - 1.) < .5;
  let ta = t * i.b.y + i.b.x;
  let k = select(1., .8, gull); let bob = select(.3, 2.2, gull);
  let P = i.a.xyz + vec3f(R * cos(ta), bob * sin(2. * ta + sd * 6.), R * k * sin(ta));
  let T = normalize(vec3f(-R * sin(ta), 2. * bob * cos(2. * ta + sd * 6.), R * k * cos(ta))) * sign(i.b.y);
  var S = normalize(cross(vec3f(0., 1., 0.), T)); var Up = cross(T, S);
  let bank = -select(.18, .38, gull) * sign(i.b.y);
  let S2 = S * cos(bank) + Up * sin(bank); Up = Up * cos(bank) - S * sin(bank); S = S2;
  let f = select(select(4.4, 1.5, pel), 2.6, gull);
  let gate = select(select(1., ss(.35, .75, sin(t * .3 + sd * 20.)), pel), ss(-.3, .4, sin(t * .45 + sd * 20.)), gull);
  let amp = select(select(.7, .55, pel), .75, gull) * gate;
  let glide = select(select(.04, .03, pel), .16, gull) * (1. - gate);
  let u = i.n.w; let au = abs(u); let s = sign(u);
  let fp = TAU * f * t + sd * 30. - au * .9;
  var l = i.p; var n = i.n.xyz;
  if (au > 0.) {
    let th = s * (glide + amp * sin(fp) * (.75 + .5 * au)); let c = cos(th); let sn = sin(th);
    let rx = l.x - s * .07;
    l = vec3f(s * .07 + rx * c - l.y * sn, rx * sn + l.y * c, l.z);
    n = vec3f(n.x * c - n.y * sn, n.x * sn + n.y * c, n.z);
  }
  l.y -= .05 * amp * sin(fp);
  let w = P + (S * l.x + Up * l.y + T * l.z) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.wp = w; o.n = S * n.x + Up * n.y + T * n.z; o.op = i.p; o.sd = sd; o.tip = u;
  return o;
}
@fragment fn fsBird(i: VS) -> @location(0) vec4f {
  let L = g.sun.xyz; let V = normalize(g.cam.xyz - i.wp);
  let n0 = normalize(i.n); var n = n0; if (dot(n, V) < 0.) { n = -n; }
  let z = zone(i.wp); let vv = vol(i.wp);
  let au = abs(i.tip); let p = i.op; let body = f32(au < .03);
  let top = ss(-.25, .35, n0.y);
  let fe = textureSample(tD, sR, p.xz * vec2f(6., 3.) + i.sd).a; // feathering
  var alb: vec3f; var sp = .08;
  if (SP < .5) {
    // herring gull: white with a grey back and wings, black wing tips, yellow bill
    alb = vec3f(.93, .94, .95);
    alb = mix(alb, vec3f(.56, .61, .67), top * max(ss(.05, .14, au), body * ss(-.2, -.05, p.z) * ss(.04, .08, p.y)));
    alb = mix(alb, vec3f(.04), ss(.74, .84, au));
    alb = mix(alb, vec3f(.97, .78, .16), ss(.4, .42, p.z) * body);
  } else if (SP < 1.5) {
    // brown pelican: grey-brown, dark flight feathers, a pale head and neck, a long grey-orange bill
    alb = vec3f(.34, .32, .29) * (.8 + .35 * top) * (.85 + .3 * fe);
    alb = mix(alb, vec3f(.12, .11, .1), ss(.5, .75, au) + ss(-.05, -.18, p.z - (.12 - .36 * au)) * f32(au > .03) * .6);
    alb = mix(alb, vec3f(.92, .88, .74), ss(.17, .24, p.z) * body);
    alb = mix(alb, vec3f(.62, .47, .34), ss(.36, .39, p.z) * body);
  } else {
    // cormorant: glossy black, a yellow-orange patch at the base of the bill
    alb = vec3f(.03, .035, .035) * (.8 + .4 * fe);
    alb = mix(alb, vec3f(.85, .55, .14), ss(.53, .55, p.z) * ss(.6, .58, p.z) * body);
    sp = .35;
  }
  let E = sunE(i.wp.y, z) * shadow4(i.wp + n * .3);
  var c = alb * (E * sat(dot(n, L)) + amb(i.wp, n, vv.g, z) * 1.1);
  c += alb * E * sat(dot(-n, L)) * .3 * (1. - body); // sunlight through the thin wings
  c += E * pow(sat(dot(n, normalize(V + L))), 30.) * sp;
  return fin(fog(c, i.wp, z));
}
`;

// ---------------------------------------------------------------- water surface seen from below
const W_SURF = S_B + /*wgsl*/`
struct VO { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) rp: vec2f };
// a disc of ${SURF_R} rings x ${SURF_S} segments around the camera, rings packed close near it, displaced by the swell
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var o: VO;
  let q = vi / 6u; let c = vi % 6u;
  let ring = f32(q / ${SURF_S}u + select(0u, 1u, c == 2u || c == 3u || c == 5u));
  let seg = f32(q % ${SURF_S}u + select(0u, 1u, c == 1u || c == 4u || c == 5u));
  let u = ring / ${SURF_R}.; let r = 900. * u * u * sqrt(u); let a = seg * (TAU / ${SURF_S}.);
  o.rp = g.cam.xz + r * vec2f(cos(a), sin(a));
  let sw = swell(o.rp, g.cam.w, r);
  o.wp = vec3f(o.rp.x, 0., o.rp.y) + sw.o;
  o.cp = g.vp * vec4f(o.wp, 1.);
  return o;
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let v = i.wp - g.cam.xyz; let d = length(v); let V = v / d;
  let fl = ss(260., 60., d);
  let s = (textureSample(tW, sR, i.wp.xz / 13.).ba + textureSample(tW, sR, i.wp.zx / 4.7 + .2).ba * .7 + textureSample(tW, sR, i.wp.xz / 37. + .6).ba * .8) * fl;
  let sn = swell(i.rp, g.cam.w, length(i.rp - g.cam.xz)).n;
  let n = -normalize(sn / sn.y + vec3f(s.x * .8, 0., s.y * .8));
  let ci = sat(dot(V, -n));
  let k = 1. - 1.769 * (1. - ci * ci);
  let win = ss(0., .22, k);
  let rr = refract(V, n, 1.33);
  let sd = max(dot(rr, g.sun.xyz), 0.);
  let fr = pow(1. - sqrt(max(k, 0.)), 5.);
  let sky = (vec3f(.30, .78, 1.) * 1.3 * clamp(1. + 3.8 * (s.x * .6 - s.y * .8), .25, 3.) + vec3f(1., .95, .85) * (pow(sd, 60.) * 1.3 + pow(sd, 500.) * 12.)) * (1. - fr);
  let z = zone(i.wp);
  let R = reflect(V, n);
  let refl = fogIn(i.wp, R, 300., z, g.sun.xyz) * 1.15;
  let c = mix(refl, sky, win);
  return fin(fog(c, i.wp, z));
}
// seen from above (alpha blended over what lies under it, premultiplied): the sky reflected by the Fresnel share, the
// sun's glitter, and foam where the swell runs up an island's beach
@fragment fn fsA(i: VO) -> @location(0) vec4f {
  let v = i.wp - g.cam.xyz; let d = length(v); let V = v / d;
  let fl = ss(260., 60., d);
  let s = (textureSample(tW, sR, i.wp.xz / 13.).ba + textureSample(tW, sR, i.wp.zx / 4.7 + .2).ba * .7 + textureSample(tW, sR, i.wp.xz / 37. + .6).ba * .8) * fl;
  let sn = swell(i.rp, g.cam.w, length(i.rp - g.cam.xz)).n;
  let n = normalize(sn / sn.y + vec3f(s.x, 0., s.y));
  let ci = sat(dot(-V, n));
  let fr = .02 + .98 * pow(1. - ci, 5.);
  var R = reflect(V, n); R.y = abs(R.y);
  let mu = sat(dot(R, g.sun.xyz));
  var c = skyA(R) * fr + SUNC * (pow(mu, 900.) * 60. + pow(mu, 90.) * 1.2) * fl;
  var a = fr;
  // foam: the island ground (ground map g) within a metre or so under the surface, broken up by the caustic pattern
  let gm = textureSample(tM, sM, i.wp.xz / ${KS * CHK}.);
  let dep = i.wp.y - (gm.g * 64. - 48.);
  let f0 = select(0., ss(.75, .05, dep), gm.g > .004) * ss(-.5, .05, dep);
  let pat = textureSample(tW, sR, i.wp.xz / 4.3 + vec2f(g.cam.w * .02, 0.)).r + textureSample(tW, sR, i.wp.zx / 9.1).r * .6;
  let fo = f0 * ss(.35, .75, pat * .8 + f0 * .45);
  c = mix(c, (SUNC * .9 + vec3f(.35, .45, .6)) * .9, fo); a = mix(a, 1., fo * .9);
  let T = exp(-d * HAZEK);
  return vec4f(min(mix(HAZE * a, c, T), vec3f(40.)), a);
}
// behind everything: where no terrain is drawn (it stops at ~240 m) the water looks as it does at that distance
@vertex fn vsB(@builtin(vertex_index) i: u32) -> VO {
  var o: VO;
  let p = vec2f(f32(i & 1u), f32(i >> 1u)) * 2. - 1.;
  o.wp = g.cam.xyz + g.fwd.xyz + g.right.xyz * (p.x * g.right.w) + g.up.xyz * (p.y * g.up.w);
  o.cp = vec4f(p, 1e-7, 1.);
  return o;
}
@fragment fn fsB(i: VO) -> @location(0) vec4f {
  let rd = normalize(i.wp - g.cam.xyz); let p = g.cam.xyz + rd * 240.;
  if (air()) {
    if (rd.y >= 0.) { return fin(skyA(rd)); }
    // below the horizon the surface is drawn over this: the deep water under it, hazy towards the horizon
    return fin(mix(HAZE, deepA(rd, zone(p)), exp(-240. * HAZEK) * ss(0., -.04, rd.y)));
  }
  return fin(fog(vec3f(0.), p, zone(p)));
}
`;

// ---------------------------------------------------------------- sprites: bubbles (alpha) and drifting particles (additive)
const W_SPR = S_B + /*wgsl*/`
struct VO { @builtin(position) cp: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) pr: vec4f, @location(2) wp: vec3f };
fn quad(i: u32) -> vec2f { return vec2f(f32(i & 1u), f32(i >> 1u)) * 2. - 1.; }
@vertex fn vsBub(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f) -> VO {
  var o: VO; let q = quad(vi); let t = g.cam.w;
  let life = fract(t * b.y / b.z + b.x);
  let h = life * b.z;
  var p = a.xyz + vec3f(0., h, 0.);
  let wob = b.w * (.3 + h * .035);
  p.x += sin(t * 1.7 + b.x * 50. + h * .6) * wob + sin(h * .13 + b.x * 9.) * b.w * 2.;
  p.z += cos(t * 1.3 + b.x * 33. + h * .5) * wob + cos(h * .11 + b.x * 7.) * b.w * 2.;
  let sz = a.w * (.55 + .7 * life) * ss(0., .03, life) * ss(0., -1.2, p.y);
  let w = p + (g.right.xyz * q.x + g.up.xyz * q.y) * sz;
  o.cp = g.vp * vec4f(w, 1.); o.uv = q; o.wp = p;
  o.pr = vec4f(b.x, sz, shadow1(p), 0.);
  return o;
}
@fragment fn fsBub(i: VO) -> @location(0) vec4f {
  let t = g.cam.w;
  let an = atan2(i.uv.y, i.uv.x + 1e-4);
  let big = ss(.04, .22, i.pr.y);
  let r = length(i.uv) / (.9 + big * .05 * sin(an * 3. + t * 5. + i.pr.x * 40.) + big * .02 * sin(an * 5. - t * 7.));
  let aa = fwidth(r) * 1.5;
  let disc = 1. - ss(1. - aa, 1., r);
  let rim = ss(.55, .98, r);
  let hl = ss(.34, .0, length(i.uv - vec2f(-.36, .42))) + .5 * ss(.2, .0, length(i.uv - vec2f(.4, -.42)));
  let z = zone(i.wp);
  let E = sunE(i.wp.y, z) * (.25 + .75 * i.pr.z);
  let hi = fogIn(i.wp, vec3f(0., 1., 0.), 80., z, g.sun.xyz) * 1.5;
  let lo = fogIn(i.wp, vec3f(0., -1., 0.), 80., z, g.sun.xyz);
  var c = mix(lo, hi, ss(-.5, .8, i.uv.y + rim * .4)) * (.5 + 1.2 * rim) + E * hl * 1.6;
  var al = disc * sat(.03 + rim * rim * rim * .9 + hl);
  let v = i.wp - g.cam.xyz; let d = length(v);
  let T = exp(-SIG.g * d) * ss(1.2, 3., d);
  c = c * T + fogIn(g.cam.xyz, v / d, d, z, g.sun.xyz) * (1. - T);
  al *= mix(.35, 1., T);
  return vec4f(min(max(c * al, vec3f(0.)), vec3f(20.)), al);
}
@vertex fn vsSnow(@builtin(vertex_index) vi: u32, @location(0) a: vec4f) -> VO {
  var o: VO; let q = quad(vi); let t = g.cam.w;
  let B = 44.;
  var p = a.xyz * B + vec3f(t * .22, t * .05, t * .13) + .5 * vec3f(sin(t * .3 + a.x * 60.), sin(t * .23 + a.y * 50.), cos(t * .27 + a.z * 70.));
  p = g.cam.xyz + (fract((p - g.cam.xyz) / B + .5) - .5) * B;
  let d = length(p - g.cam.xyz);
  let sz = (.012 + .045 * a.w * a.w * a.w);
  let w = p + (g.right.xyz * q.x + g.up.xyz * q.y) * max(sz, d * .0011);
  o.cp = g.vp * vec4f(w, 1.); o.uv = q; o.wp = p;
  let fade = ss(B * .5, B * .32, d) * ss(.6, 2.5, d) * min(1., sz / (d * .0011)) * ss(-.3, -1.5, p.y);
  let tw = .6 + .4 * sin(t * (1. + a.w * 2.) + a.x * 100.);
  o.pr = vec4f(fade * tw, shadow1(p), a.w, d);
  return o;
}
@fragment fn fsSnow(i: VO) -> @location(0) vec4f {
  let r = length(i.uv);
  let m = ss(1., .2, r);
  let z = zone(i.wp);
  let c = (sunE(i.wp.y, z) * i.pr.y * .8 + amb(i.wp, vec3f(0., 1., 0.), 1., z) * .3) * mix(vec3f(1.), vec3f(.7, 1., .9), i.pr.z);
  return vec4f(min(max(c * m * m * i.pr.x * exp(-SIG.g * i.pr.w), vec3f(0.)), vec3f(8.)), 0.);
}
`;

// ---------------------------------------------------------------- volumetric light shafts (half res)
const W_RAYS = S_G + W_FS + /*wgsl*/`
@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var sR: sampler;
@group(0) @binding(2) var sS: sampler_comparison;
@group(0) @binding(3) var tSh: texture_depth_2d;
@group(0) @binding(4) var tW: texture_2d<f32>;
@group(0) @binding(5) var tDp: texture_depth${AA > 1 ? '_multisampled' : ''}_2d;
@group(0) @binding(6) var tV: texture_3d<f32>;
@group(0) @binding(7) var sC: sampler;
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let dp = textureLoad(tDp, vec2i(fc.xy) * 2, 0);
  let uv = fc.xy * 2. * g.res.zw;
  let nd = vec2f(uv.x * 2. - 1., 1. - uv.y * 2.);
  let rv = g.fwd.xyz + g.right.xyz * (nd.x * g.right.w) + g.up.xyz * (nd.y * g.up.w);
  let rl = length(rv); let rd = rv / rl;
  let zl = g.fwd.w / max(dp, 1e-6);
  var tm = min(zl * rl, 120.);
  if (rd.y > 1e-4) { tm = min(tm, (swell(g.cam.xz, g.cam.w, 0.).o.y - g.cam.y) / rd.y); } // the swell overhead, taken as level
  let ro = g.cam.xyz; let sx = g.sun.xyz; let k = kd(g.sun.w); let sgz = sg(g.sun.w);
  let dt = tm / ${RAYN}.;
  let j = ign(fc.xy);
  var acc = vec3f(0.);
  for (var n = 0; n < ${RAYN}; n++) {
    let t = (f32(n) + j) * dt;
    let p = ro + rd * t;
    let s = g.sm * vec4f(p, 1.);
    let vis = textureSampleCompareLevel(tSh, sS, vec2f(s.x * .5 + .5, .5 - s.y * .5), s.z - .0006);
    let q = p.xz - sx.xz * (p.y / sx.y);
    let pat = ss(.3, .7, textureSampleLevel(tW, sR, q / 27., 2.5).r) * ss(.15, .6, textureSampleLevel(tW, sR, q.yx / 11. + .3, 2.).r);
    let o = textureSampleLevel(tV, sC, vec3f(p.x, p.y + ${-OY}., p.z) / vec3f(${KS * CHK}., ${NY * VS}., ${KS * CHK}.), 0.).r;
    let mist = sat(1. - (o - .5) * 3.4);
    acc += exp(-sgz * t + k * (p.y / sx.y)) * (vis * (.012 + pat * 6.) * (1. + 1.2 * mist * mist));
  }
  let mu = max(dot(rd, sx), 0.);
  let ph = mix(.2 + 2.0 * mu * mu * mu, .8, g.sun.w);
  let wc = mix(WCOL + vec3f(.04, .07, .05), PCOL + vec3f(.28, .16, .12), g.sun.w);
  return vec4f(min(acc * dt * sgz * wc * SUNC * ph * g.mis.y * (1. - .55 * g.sun.w), vec3f(20.)), zl);
}
`;
// depth-aware 3x3 blur of the half-res shafts (hides the sampling dither)
const W_RBLUR = W_FS + /*wgsl*/`
@group(0) @binding(0) var tR: texture_2d<f32>;
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let p = vec2i(fc.xy); let mx = vec2i(textureDimensions(tR)) - 1;
  let c = textureLoad(tR, p, 0);
  var acc = vec3f(0.); var ws = 0.;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let r = textureLoad(tR, clamp(p + vec2i(x, y) , vec2i(0), mx), 0);
    let w = 1. / (.03 + abs(r.a - c.a) / max(c.a, 1e-4)); // a = 0: no shafts drawn (above the water)
    acc += r.rgb * w; ws += w;
  } }
  return vec4f(acc / ws, c.a);
}
`;

// ---------------------------------------------------------------- final composite
const W_POST = S_G + W_FS + /*wgsl*/`
@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var sC: sampler;
@group(0) @binding(2) var tS: texture_2d<f32>;
@group(0) @binding(3) var tR: texture_2d<f32>;
@group(0) @binding(4) var tB: texture_2d<f32>;
@group(0) @binding(5) var tDp: texture_depth${AA > 1 ? '_multisampled' : ''}_2d;
fn tmap(x: vec3f) -> vec3f { return sat3((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14)); }
fn sat3(x: vec3f) -> vec3f { return clamp(x, vec3f(0.), vec3f(1.)); }
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let px = vec2i(fc.xy);
  let uv = fc.xy * g.res.zw;
  let zf = g.fwd.w / max(textureLoad(tDp, px, 0), 1e-6);
  // depth-aware upsample of the half-res shafts
  let h = fc.xy * .5 - .5; let b = floor(h); let f = h - b; let bi = vec2i(b);
  let mx = vec2i(textureDimensions(tR)) - 1;
  var acc = vec3f(0.); var ws = 0.;
  for (var k = 0; k < 4; k++) {
    let o = vec2i(k & 1, k >> 1);
    let r = textureLoad(tR, clamp(bi + o, vec2i(0), mx), 0);
    let bw = mix(1. - f.x, f.x, f32(o.x)) * mix(1. - f.y, f.y, f32(o.y));
    let w = (bw + .02) / (.02 + abs(r.a - zf) / zf);
    acc += r.rgb * w; ws += w;
  }
  var c = textureLoad(tS, px, 0).rgb + acc / ws;
  let bl = textureSampleLevel(tB, sC, uv, 0.).rgb;
  c = mix(c, bl, .06) + bl * .03;
  c *= g.mis.x;
  let q = uv - .5;
  c *= 1. - dot(q, q) * .55;
  c = tmap(c);
  let l0 = dot(c, vec3f(.2126, .7152, .0722));
  let l = mix(l0, l0 * l0 * (3. - 2. * l0), .55);
  c *= l / max(l0, 1e-4);
  c = mix(c, vec3f(l), ss(.55, 1., l) * .1);
  c = mix(vec3f(l), c, .93) + vec3f(.008, .002, 0.);
  c = pow(max(c, vec3f(0.)), vec3f(1. / 2.2));
  let n = ign(fc.xy) + ign(fc.xy + 37.) - 1.;
  return vec4f(c + n / 255., 1.);
}
`;
