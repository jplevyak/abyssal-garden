// ============================================================================
// renderer, camera and input
// ============================================================================
const $ = (id) => document.getElementById(id);
const canvas = $('c'), info = $('i'), body = document.body;
// a phone held upright gets the page turned on its side (see template.html)
const rot = matchMedia('(orientation:portrait) and (pointer:coarse)');
// loading bar: each stage glides it to `to` (the share done) over ~`ms` on the compositor, so it moves while this
// thread is busy
let loaded = 0, dead; // dead: the graphics device was lost
const say = (m, to, ms) => {
  if (!dead) $('s').textContent = m;
  const a = $('b').animate({ transform: [`scaleX(${loaded})`, `scaleX(${to})`] }, { duration: ms, fill: 'forwards', easing: 'cubic-bezier(.3,.5,.5,1)' });
  loaded = to;
  // go on once the animation runs: one not started before the thread gets busy stays stuck (timer: hidden tabs)
  return new Promise((r) => { a.ready.then(() => setTimeout(r)); setTimeout(r, document.hidden ? 0 : 1e3); });
};
const fail = (m) => { throw new Error(m, { cause: 1 }); }; // cause marks a message that is shown as it is
if (!navigator.gpu) fail('This scene needs WebGPU. Try a current Chrome or Edge.');
const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
if (!adapter) fail('No WebGPU adapter found.');
$('w').hidden = !!navigator.userAgentData; // only Chromium-based browsers have it
const hasTS = adapter.features.has('timestamp-query');
const device = await adapter.requestDevice({ requiredFeatures: hasTS ? ['timestamp-query'] : [] });
device.addEventListener('uncapturederror', (e) => console.error('GPU: ' + e.error.message));
// out of memory or a GPU timeout: reload a level lower, or on Low say what happened
device.lost.then((l) => {
  if (l.reason === 'destroyed') return; // the page is closing
  if (LV < 2) { keep('abyssal', LV + 1); location.reload(); }
  dead = body.className = 'l e'; $('s').textContent = 'The graphics device was lost. Reload the page to try again.';
});
const ctx = canvas.getContext('webgpu'), FMT = navigator.gpu.getPreferredCanvasFormat();
const Q = device.queue, HDR = 'rgba16float', DEPTH = 'depth32float';
const TU = GPUTextureUsage, BU = GPUBufferUsage, SS = GPUShaderStage;

const mod = (code) => device.createShaderModule({ code });
const buf = (data, usage) => { const b = device.createBuffer({ size: (data.byteLength + 3) & ~3, usage: usage | BU.COPY_DST }); Q.writeBuffer(b, 0, data.buffer || data, data.byteOffset || 0, data.byteLength); return b; };
const tex = (w, h, format, usage, o = {}) => device.createTexture({ size: [w, h, o.d || 1], format, usage, mipLevelCount: o.mips || 1, sampleCount: o.samples || 1, dimension: o.d ? '3d' : '2d' });

// ---------------------------------------------------------------- static resources
const sRep = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: LV > 1 ? 1 : 8 });
const sClamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
const sCmp = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
const sVol = device.createSampler({ addressModeU: 'repeat', addressModeW: 'repeat', magFilter: 'linear', minFilter: 'linear' });
const sMap = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear' });
const tShadow = [0, 1].map(() => tex(SHADOW, SHADOW, DEPTH, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING)); // the one in use, and the one being rebuilt
const tDummy = tex(1, 1, DEPTH, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING);
const tWater = tex(WATER, WATER, HDR, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING, { mips: 5 });
const tDetail = tex(1024, 1024, 'rgba8unorm', TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING, { mips: 11 });
// the volume and the ground map hold KS x KS chunks, each in the slot given by its index modulo KS (the shaders wrap around)
const tVol = tex(KS * CVX / 2, NY / 2, 'rg8unorm', TU.TEXTURE_BINDING | TU.COPY_DST, { d: KS * CVX / 2 });
const tMap = tex(KS * 128, KS * 128, 'rgba8unorm', TU.TEXTURE_BINDING | TU.COPY_DST);

const UB = new Float32Array(60), UBS = [new Float32Array(60), new Float32Array(60)];
const ubo = device.createBuffer({ size: 240, usage: BU.UNIFORM | BU.COPY_DST }), uboS = [0, 1].map(() => device.createBuffer({ size: 240, usage: BU.UNIFORM | BU.COPY_DST }));
const WT = new Float32Array(4), uboW = device.createBuffer({ size: 16, usage: BU.UNIFORM | BU.COPY_DST });

const VF = SS.VERTEX | SS.FRAGMENT;
const bgl0 = device.createBindGroupLayout({ entries: [
  { binding: 0, visibility: VF, buffer: {} },
  { binding: 1, visibility: VF, sampler: {} }, { binding: 2, visibility: VF, sampler: {} }, { binding: 3, visibility: VF, sampler: { type: 'comparison' } },
  { binding: 4, visibility: VF, texture: { sampleType: 'depth' } },
  { binding: 5, visibility: VF, texture: {} }, { binding: 6, visibility: VF, texture: {} },
  { binding: 7, visibility: VF, texture: { viewDimension: '3d' } }, { binding: 8, visibility: VF, texture: {} },
  { binding: 9, visibility: VF, sampler: {} }, { binding: 10, visibility: VF, sampler: {} }] });
const mkBG0 = (u, sh) => device.createBindGroup({ layout: bgl0, entries: [
  { binding: 0, resource: { buffer: u } }, { binding: 1, resource: sRep }, { binding: 2, resource: sClamp }, { binding: 3, resource: sCmp },
  { binding: 4, resource: sh.createView() }, { binding: 5, resource: tWater.createView() }, { binding: 6, resource: tDetail.createView() },
  { binding: 7, resource: tVol.createView() }, { binding: 8, resource: tMap.createView() }, { binding: 9, resource: sVol }, { binding: 10, resource: sMap }] });
const bg0 = [0, 1].map((k) => mkBG0(ubo, tShadow[k])), bg0s = [0, 1].map((k) => mkBG0(uboS[k], tDummy));
const pl0 = device.createPipelineLayout({ bindGroupLayouts: [bgl0] });

const bglBlit = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, texture: {} }, { binding: 1, visibility: SS.FRAGMENT, sampler: {} }] });
const plBlit = device.createPipelineLayout({ bindGroupLayouts: [bglBlit] });
const mBlit = mod(W_BLIT);
const blitPipe = (entry, format, add) => device.createRenderPipeline({ layout: plBlit, vertex: { module: mBlit, entryPoint: 'vs' },
  fragment: { module: mBlit, entryPoint: entry, targets: [{ format, blend: add ? { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } : undefined }] } });
const pMip8 = blitPipe('fsMip', 'rgba8unorm'), pMip16 = blitPipe('fsMip', HDR), pDown0 = blitPipe('fsDown0', HDR), pDown = blitPipe('fsDown', HDR), pUp = blitPipe('fsUp', HDR, true);
const blitBG = (view) => device.createBindGroup({ layout: bglBlit, entries: [{ binding: 0, resource: view }, { binding: 1, resource: sClamp }] });
const colorAtt = (view, clear) => ({ view, loadOp: clear ? 'clear' : 'load', storeOp: 'store', clearValue: [0, 0, 0, 0] });

// vertex layouts
const A = (shaderLocation, offset, format) => ({ shaderLocation, offset, format });
const vbSolid = { arrayStride: 16, attributes: [A(0, 0, 'float32x3'), A(1, 12, 'snorm8x4')] };
const ibSolid = { arrayStride: 48, stepMode: 'instance', attributes: [A(2, 0, 'float32x4'), A(3, 16, 'float32x4'), A(4, 32, 'float32x4')] };
const ibLeaf = { arrayStride: 36, stepMode: 'instance', attributes: [A(0, 0, 'float32x4'), A(1, 16, 'float32x4'), A(2, 32, 'unorm8x4')] };
const ibAnim = { arrayStride: 32, stepMode: 'instance', attributes: [A(2, 0, 'float32x4'), A(3, 16, 'float32x4')] };
const ibBub = { arrayStride: 32, stepMode: 'instance', attributes: [A(0, 0, 'float32x4'), A(1, 16, 'float32x4')] };
const ibSnow = { arrayStride: 16, stepMode: 'instance', attributes: [A(0, 0, 'float32x4')] };

const scenePipe = (m, vsE, fsE, buffers, o = {}) => device.createRenderPipeline({ layout: pl0,
  vertex: { module: m, entryPoint: vsE, buffers, constants: o.constants },
  fragment: { module: m, entryPoint: fsE, constants: o.fc, targets: [{ format: HDR, blend: o.blend }] },
  primitive: { topology: o.strip ? 'triangle-strip' : 'triangle-list', cullMode: o.cull || 'none' },
  depthStencil: { format: DEPTH, depthWriteEnabled: !o.blend, depthCompare: 'greater' }, multisample: { count: AA } });
const shadowPipe = (m, vsE, buffers, o = {}) => device.createRenderPipeline({ layout: pl0,
  vertex: { module: m, entryPoint: vsE, buffers, constants: o.constants },
  primitive: { topology: o.strip ? 'triangle-strip' : 'triangle-list', cullMode: o.cull || 'none' },
  depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.5 } });

await say('Compiling shaders…', 0.05, 300);
const mSolid = mod(W_SOLID), mLeaf = mod(W_LEAF), mAnim = mod(W_ANIM + W_BIRD), mSurf = mod(W_SURF), mSpr = mod(W_SPR);
const pTerrain = scenePipe(mSolid, 'vs', 'fs', [vbSolid, ibSolid], { cull: 'back' });
const pSolid = scenePipe(mSolid, 'vs', 'fs', [vbSolid, ibSolid]);
const pLeaf = scenePipe(mLeaf, 'vs', 'fs', [ibLeaf], { strip: true, constants: { ROWS: 9 } });
const pLeaf5 = scenePipe(mLeaf, 'vs', 'fs', [ibLeaf], { strip: true, constants: { ROWS: 5 } });
const pLeafS = scenePipe(mLeaf, 'vs', 'fs', [ibLeaf], { strip: true, constants: { ROWS: 3, FAR: 70 } });
const pLeafF = scenePipe(mLeaf, 'vs', 'fs', [ibLeaf], { strip: true, constants: { ROWS: 3 } });
const pFish = scenePipe(mAnim, 'vsFish', 'fsFish', [vbSolid, ibAnim]);
const pManta = scenePipe(mAnim, 'vsManta', 'fsManta', [vbSolid, ibAnim]), pShark = scenePipe(mAnim, 'vsShark', 'fsShark', [vbSolid, ibAnim]);
const pBarra = [scenePipe(mAnim, 'vsBarra', 'fsGreatBarra', [vbSolid, ibAnim]), scenePipe(mAnim, 'vsBarra', 'fsChevronBarra', [vbSolid, ibAnim])];
const pCrawl = [scenePipe(mAnim, 'vsCrab', 'fsCrab', [vbSolid, ibAnim]), scenePipe(mAnim, 'vsLobster', 'fsLobster', [vbSolid, ibAnim])];
const pDolphin = scenePipe(mAnim, 'vsDolphin', 'fsDolphin', [vbSolid, ibAnim]), pTuna = scenePipe(mAnim, 'vsTuna', 'fsTuna', [vbSolid, ibAnim]);
const pReef = [scenePipe(mAnim, 'vsFish', 'fsIdol', [vbSolid, ibAnim]), scenePipe(mAnim, 'vsFish', 'fsButterfly', [vbSolid, ibAnim]), scenePipe(mAnim, 'vsFish', 'fsBoxBrown', [vbSolid, ibAnim]), scenePipe(mAnim, 'vsFish', 'fsBoxBlue', [vbSolid, ibAnim])];
const pTurtle = [0, 1, 2].map((sp) => scenePipe(mAnim, 'vsTurtle', 'fsTurtle', [vbSolid, ibAnim], { fc: { SP: sp } }));
const pBird = [0, 1, 2].map((sp) => scenePipe(mAnim, 'vsBird', 'fsBird', [vbSolid, ibAnim], { constants: { SP: sp }, fc: { SP: sp } }));
const pSurf = scenePipe(mSurf, 'vs', 'fs', []), pBack = scenePipe(mSurf, 'vsB', 'fsB', [], { strip: true });
const PRE = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
const pBub = scenePipe(mSpr, 'vsBub', 'fsBub', [ibBub], { strip: true, blend: PRE });
const pSurfA = scenePipe(mSurf, 'vs', 'fsA', [], { blend: PRE }); // the surface seen from above
const ADD = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
const pSnow = scenePipe(mSpr, 'vsSnow', 'fsSnow', [ibSnow], { strip: true, blend: ADD });
const pGl = scenePipe(mLeaf, 'vsGl', 'fsGl', [ibBub], { strip: true, blend: ADD, constants: { ROWS: 7 } });
const pSolidSh = shadowPipe(mSolid, 'vs', [vbSolid, ibSolid]), pTerrSh = shadowPipe(mSolid, 'vs', [vbSolid, ibSolid], { cull: 'front' });
const pLeafSh = shadowPipe(mLeaf, 'vs', [ibLeaf], { strip: true, constants: { ROWS: 3 } });

const mWater = mod(W_WATER);
const pWater = device.createRenderPipeline({ layout: 'auto', vertex: { module: mWater, entryPoint: 'vs' }, fragment: { module: mWater, entryPoint: 'fs', targets: [{ format: HDR }] } });
const bgWater = device.createBindGroup({ layout: pWater.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uboW } }] });
const waterViews = [0, 1, 2, 3, 4].map((m) => tWater.createView({ baseMipLevel: m, mipLevelCount: 1 }));
const waterBG = waterViews.map((v) => blitBG(v));
const waterPass = waterViews.map((v) => ({ colorAttachments: [colorAtt(v, true)] }));

const mRays = mod(W_RAYS), mPost = mod(W_POST), mRB = mod(W_RBLUR);
const pRB = device.createRenderPipeline({ layout: 'auto', vertex: { module: mRB, entryPoint: 'vs' }, fragment: { module: mRB, entryPoint: 'fs', targets: [{ format: HDR }] } });
const pRays = device.createRenderPipeline({ layout: 'auto', vertex: { module: mRays, entryPoint: 'vs' }, fragment: { module: mRays, entryPoint: 'fs', targets: [{ format: HDR }] } });
const pPost = device.createRenderPipeline({ layout: 'auto', vertex: { module: mPost, entryPoint: 'vs' }, fragment: { module: mPost, entryPoint: 'fs', targets: [{ format: FMT }] } });

// ---------------------------------------------------------------- sun + shadow matrix
const SUN = (() => { const v = [0.27, 1, -0.24], l = hypot(...v); return v.map((c) => c / l); })();
// The shadow map is an orthographic view down the sun's direction, 450 m across, centred on (cx, cz). It is rebuilt
// around the camera as it moves (see the shadow section below), so the matrix is made for a centre.
const SLR = (() => { const L = SUN, lr = [L[1], -L[0], 0], ll = hypot(...lr); return [lr[0] / ll, lr[1] / ll, 0]; })();
const SLU = (() => { const L = SUN, l = SLR; return [L[1] * l[2] - L[2] * l[1], L[2] * l[0] - L[0] * l[2], L[0] * l[1] - L[1] * l[0]]; })();
function shadowMat(k, cx, cz) {
  const L = SUN, lr = SLR, lu = SLU, R = 225, d0 = -175, d1 = 125, m = UBS[k];
  m[16] = lr[0] / R; m[20] = lr[1] / R; m[24] = lr[2] / R; m[28] = -(lr[0] * cx + lr[2] * cz) / R;
  m[17] = lu[0] / R; m[21] = lu[1] / R; m[25] = lu[2] / R; m[29] = -(lu[0] * cx + lu[2] * cz) / R;
  m[18] = -L[0] / (d1 - d0); m[22] = -L[1] / (d1 - d0); m[26] = -L[2] / (d1 - d0); m[30] = (L[0] * cx + L[2] * cz + d1) / (d1 - d0);
  m[19] = 0; m[23] = 0; m[27] = 0; m[31] = 1;
  Q.writeBuffer(uboS[k], 0, m);
}
for (const k of [0, 1]) { for (let i = 0; i < 3; i++) UBS[k][48 + i] = SUN[i]; UBS[k][32] = 0; UBS[k][33] = -20; UBS[k][34] = 0; UBS[k][35] = 0; UBS[k][58] = 1; }
for (let i = 0; i < 3; i++) UB[48 + i] = SUN[i];

// ---------------------------------------------------------------- world generation: chunks, on demand
// marks a load in progress (quality.js); leaving the page before it ends is not a crash
keep('abyssalLoad', 1);
addEventListener('pagehide', () => keep('abyssalLoad', ''));
// Chunk building is cut into short pieces that run between frames: `deadline` is the time the current frame has set aside
// for it, and a piece that runs past it waits for the next frame. While the first chunks load there is no frame loop, so
// nothing waits.
let deadline = 1e9, blocking = true;
const waiters = [];
const nextFrame = () => blocking ? Promise.resolve() : new Promise((r) => waiters.push(r));
async function drive(g) { let r; while (!(r = g.next()).done) if (performance.now() > deadline) await nextFrame(); return r.value; }

// density of the rock: the compute pass writes a grid of nx*ny*nz samples starting at (ox, oy, oz), in slabs of `slab`
// z layers (one per frame, so that a long pass does not stall drawing), and the grid is read back
const pDens = device.createComputePipeline({ layout: 'auto', compute: { module: mod(W_DENS), entryPoint: 'main' } });
const bdD = device.createBuffer({ size: GN * NY * GN * 4, usage: BU.STORAGE | BU.COPY_SRC }), brD = device.createBuffer({ size: GN * NY * GN * 4, usage: BU.MAP_READ | BU.COPY_DST });
async function density(nx, ny, nz, ox, oy, oz, pr, slab) {
  const size = nx * ny * nz * 4, bp = buf(pr.data, BU.STORAGE);
  for (let z = 0; z < nz; z += slab) {
    const u = new ArrayBuffer(64), uu = new Uint32Array(u), uf = new Float32Array(u);
    uu[0] = nx; uu[1] = ny; uu[2] = nz; uu[3] = z; uf[4] = ox; uf[5] = oy; uf[6] = oz; uf[7] = VS;
    uu[8] = pr.n[0]; uu[9] = pr.n[1]; uu[10] = pr.n[2]; uu[11] = pr.n[3]; uu[12] = pr.n[4];
    const bu = buf(new Uint8Array(u), BU.UNIFORM);
    const bg = device.createBindGroup({ layout: pDens.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: bu } }, { binding: 1, resource: { buffer: bdD } }, { binding: 2, resource: { buffer: bp } }] });
    const e = device.createCommandEncoder(), c = e.beginComputePass();
    c.setPipeline(pDens); c.setBindGroup(0, bg); c.dispatchWorkgroups(ceil(nx / 4), ceil(ny / 4), ceil(min(slab, nz - z) / 4)); c.end();
    const last = z + slab >= nz;
    if (last) e.copyBufferToBuffer(bdD, 0, brD, 0, size);
    Q.submit([e.finish()]); bu.destroy();
    if (!last) await nextFrame();
  }
  await brD.mapAsync(GPUMapMode.READ, 0, size);
  const D = new Float32Array(brD.getMappedRange(0, size).slice(0));
  brD.unmap(); bp.destroy();
  return D;
}
// height of the sea floor at (x, z)
async function groundY(x, z) {
  const D = await density(1, NY, 1, x, OY, z, chunkPrims(floor(x / CHK), floor(z / CHK)), NY);
  let y = -45;
  for (let g = NY - 2; g >= 0; g--) if (D[g + 1] <= 0 && D[g] > 0) y = OY + (g + D[g] / (D[g] - D[g + 1])) * VS;
  return y;
}
// Rock connected to the seabed: each column's unbroken run up from the bottom is, and the rock above a gap (overhangs,
// specks) is when it touches rock that is. What never connects is a speck of noise floating in the water (surface nets
// would make it a small box), so it becomes water. Rock touching the edge of the grid is kept: its link to the seabed may
// lie in the next chunk.
function* clean(D) {
  const S = GN * NY, R = new Uint8Array(D.length), O = [1, -1, GN, -GN, S, -S], b = new Uint8Array(GN), L = [];
  for (let i = 0, z = 0; i < D.length; z++) {
    yield; b.fill(1);
    for (let y = 0; y < NY; y++) for (let x = 0; x < GN; x++, i++) if (D[i] <= 0) b[x] = 0; else if (b[x] || x === 0 || x === GN - 1 || z === 0 || z === GN - 1) R[i] = 1; else L.push(i);
  }
  for (let k = 1; k; L.reverse()) { yield; k = 0; for (const i of L) if (!R[i] && O.some((o) => R[i + o])) R[i] = k = 1; }
  for (const i of L) if (!R[i]) D[i] = -D[i];
}

// preset viewpoints (position, look-at), keys 1-7; the world generator dresses the scene around them. The heights are
// above the ground there. 7 stands on the beach of the island east of the start, at eye height, looking out to sea.
const POSES = [
  [10, 1.3, 7, -9, -31, -10],
  [50, 1.3, 34, 58, -23, 8],
  [-26, 2.2, -100, 0, -9, -108],
  [-55, 1.5, -18, -60, -30, 8],
  [10, 1.2, -62, 6, -22, -90],
  [3, 1.6, 62, 1, -28, 100],
  [236, 1.7, -16, 320, -2, 10],
];
// jump to viewpoint i: standing on the beach (7) walks, the others swim
const goPose = (i) => { lookAt(...POSES[i]); F[VX] = F[VY] = F[VZ] = 0; F[WALK] = +(i === 6); F[GND] = POSES[i][1] - 1.7; };
// 60 s camera path (position + look-at, Catmull-Rom): the world generator keeps it clear, dev.js flies along it
const FLY = new Float32Array([
  10, -42.2, 7, -9, -31, -10,
  7.5, -41.8, 5.5, -10, -31, -12,
  9, -40.5, 18, 17, -37, 42,
  22, -39.2, 40, 48, -36, 45,
  38, -39.2, 46, 57, -27, 18,
  50, -40.4, 35, 58, -24, 8,
  55, -39, 20, 60, -18, -10,
  58, -34, -12, 40, -26, -60,
  50, -30, -44, 10, -26, -80,
  30, -30, -70, 4, -28, -90,
  12, -38.5, -62, 6, -27, -90,
  -4, -36.5, -70, 0, -14, -100,
  -16, -37, -84, 0, -22, -108,
  -29, -38, -90, -44, -34, -60,
  -41, -38, -70, -56, -34, -40,
  -53, -38, -50, -60, -34, -20,
  -58, -38, -28, -60, -32, 0,
  -57, -38, -10, -60, -30, 16,
  -60, -38, 10, -50, -36, 40,
  -52, -37, 36, -20, -35, 44,
  -22, -38, 43, 4, -38, 52,
  -6, -39.2, 44.5, 4, -37, 70,
  3, -40.6, 53, 3, -35, 84,
  3, -41.5, 62, 1, -30, 100,
  4, -39, 76, 3, -22, 100,
]);
const FLYN = FLY.length / 6, FLYT = 60, LUTN = 1024, flyLUT = new Float32Array(LUTN + 1);
const flyPts = [];
// per-frame float state lives in one preallocated array, so the frame loop allocates no heap numbers
const F = new Float64Array(32), P6 = new Float64Array(6);
const CX = 0, CY = 1, CZ = 2, YAW = 3, PIT = 4, FX = 5, FY = 6, FZ = 7, RX = 8, RZ = 9, UX = 10, UY = 11, UZ = 12, VX = 13, VY = 14, VZ = 15, TIME = 16, FLT = 17, LAST = 18, GPU = 19, HUDT = 20, SPL = 21, MX = 22, MY = 23, MZ = 24, WALK = 25, GND = 26;
// aim the camera from P6 = position + look-at point
function aim() {
  const dx = P6[3] - P6[0], dy = P6[4] - P6[1], dz = P6[5] - P6[2];
  F[CX] = P6[0]; F[CY] = P6[1]; F[CZ] = P6[2];
  F[YAW] = atan2(dx, -dz); F[PIT] = atan2(dy, sqrt(dx * dx + dz * dz));
}
const lookAt = (x, y, z, tx, ty, tz) => { P6[0] = x; P6[1] = y; P6[2] = z; P6[3] = tx; P6[4] = ty; P6[5] = tz; aim(); };
// camera spline (Catmull-Rom over position + look-at) at parameter F[SPL]
function flyRaw() {
  const s = F[SPL]; let i = floor(s) | 0; if (i > FLYN - 2) i = FLYN - 2;
  const u = s - i, i0 = (i > 0 ? i - 1 : 0) * 6, i1 = i * 6, i2 = (i + 1) * 6, i3 = (i + 2 < FLYN ? i + 2 : FLYN - 1) * 6;
  for (let o = 0; o < 6; o++) {
    const a = FLY[i0 + o], b = FLY[i1 + o], c = FLY[i2 + o], d = FLY[i3 + o];
    P6[o] = 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);
  }
  aim();
}
{ // arc-length table: flyLUT[k] = spline parameter at fraction k/LUTN of the total path length
  const M = 4096, len = new Float32Array(M + 1); let px = 0, py = 0, pz = 0;
  for (let k = 0; k <= M; k++) { F[SPL] = k / M * (FLYN - 1); flyRaw(); if (k) len[k] = len[k - 1] + hypot(F[CX] - px, F[CY] - py, F[CZ] - pz); px = F[CX]; py = F[CY]; pz = F[CZ]; }
  for (let k = 0, j = 0; k <= LUTN; k++) { const d = k / LUTN * len[M]; while (j < M - 1 && len[j + 1] < d) j++; flyLUT[k] = (j + (d - len[j]) / max(len[j + 1] - len[j], 1e-6)) / M * (FLYN - 1); }
}
// camera on the scripted path at time F[FLT]
function flyAt() {
  let s = F[FLT] / FLYT; s = s < 0 ? 0 : s > 1 ? 1 : s; s = s * s * (3 - 2 * s) * 0.25 + s * 0.75;
  s *= LUTN; let k = floor(s) | 0; if (k > LUTN - 1) k = LUTN - 1;
  F[SPL] = flyLUT[k] + (flyLUT[k + 1] - flyLUT[k]) * (s - k); flyRaw();
}
for (let t = 0; t <= FLYT; t += 0.1) { F[FLT] = t; flyAt(); flyPts.push([F[CX], F[CY], F[CZ]]); }
for (const p of POSES) flyPts.push([p[0], -40, p[2]]);

await say('Building set pieces…', 0.12, 1200);
// mesh ids: 0-3 boulders, 4-6 sponges, 7-8 coral, 9 tube sponge, 10 whale fluke, 11 ship, 12 manta, 13 fish,
// 14-20 rock chunks + pebbles, 21-22 coral LOD, 23-25 far LOD of the large rock chunks
const meshes = [meshChunk(1, 3), meshChunk(7, 3), meshChunk(13, 3), meshChunk(22, 3),
  meshLathe([[0, 0, 0.5], [0.34, 0, 0.6], [0.5, 0.2, 0.85], [0.6, 0.6, 1], [0.55, 0.95, 1], [0.47, 1.08, 1], [0.38, 1.1, 0.9], [0.3, 1.0, 0.45], [0.26, 0.6, 0.15], [0, 0.35, 0.05]], 18, 0.3, 9),
  meshLathe([[0, 0, 0.5], [0.2, 0, 0.6], [0.26, 0.5, 0.85], [0.4, 1.25, 1], [0.4, 1.42, 1], [0.33, 1.48, 0.9], [0.26, 1.38, 0.4], [0.18, 0.8, 0.12], [0, 0.5, 0.05]], 16, 0.35, 8),
  meshLathe([[0, 0, 0.5], [0.5, 0, 0.7], [0.72, 0.18, 1], [0.74, 0.38, 1], [0.62, 0.5, 0.9], [0.48, 0.42, 0.45], [0.4, 0.2, 0.15], [0, 0.14, 0.06]], 18, 0.25, 10),
  meshCoral(0), meshCoral(1), meshTubes()].map((m) => m.build());
meshes.push(meshFluke(), meshShip().build(), meshManta().build(), meshFish().build(),
  meshChunk(3).build(), meshChunk(11).build(), meshChunk(29).build(), meshChunk(5, 3).build(), meshChunk(17, 3).build(), meshChunk(41, 3).build(), meshChunk(9, 1).build(), meshCoral(0, 1).build(), meshCoral(1, 1).build(), meshChunk(5, 2, 1).build(), meshChunk(17, 2, 1).build(), meshChunk(41, 2, 1).build(), meshBarracuda(0).build(), meshBarracuda(1).build(), meshDolphin().build(), meshTuna().build(), meshShark().build(), meshTurtle(0).build(), meshTurtle(1).build(), meshTurtle(2).build(), meshReef(0).build(), meshReef(1).build(), meshBoxfish().build(), meshCrawler(0).build(), meshCrawler(1).build(), meshPalm().build(), meshBird(0).build(), meshBird(1).build(), meshBird(2).build(), meshShell(0).build(), meshShell(1).build(), meshShell(2).build(), meshShell(3).build());
let nV = 0, nI = 0;
for (const m of meshes) { m.v0 = nV; m.i0 = nI; nV += m.nv; nI += m.ib.length; }
const allV = new Uint8Array(nV * 16), allI = new Uint32Array(nI);
for (const m of meshes) { allV.set(new Uint8Array(m.vb), m.v0 * 16); allI.set(m.ib, m.i0); }
const vbMesh = buf(allV, BU.VERTEX), ibMesh = buf(allI, BU.INDEX);
const SHELL = meshes.slice(-4), BIRD = meshes.slice(-7, -4), PALM = meshes[meshes.length - 8], M0 = meshes.slice(0, -8); // M0: the meshes before the palm, counted from their end
const MANTA = M0[12], FISH = M0[13], BARRA = M0.slice(-13, -11), DOLPHIN = M0[M0.length - 11], TUNA = M0[M0.length - 10], SHARK = M0[M0.length - 9], TURTLE = M0.slice(-8, -5), REEF = [...M0.slice(-5, -3), M0[M0.length - 3], M0[M0.length - 3]], CRAWL = M0.slice(-2);
// drifting particles: a box of them that moves with the camera (see vsSnow)
rseed(15);
const ibSnowB = buf(Float32Array.from({ length: 9000 * 4 }, rnd), BU.VERTEX), nSnow = 9000;

// ---------------------------------------------------------------- one-time bake: rock detail texture
{
  const m = mod(W_DETAIL), p = device.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } });
  const e = device.createCommandEncoder();
  let r = e.beginRenderPass({ colorAttachments: [colorAtt(tDetail.createView({ baseMipLevel: 0, mipLevelCount: 1 }), true)] });
  r.setPipeline(p); r.draw(3); r.end();
  for (let i = 1; i < 11; i++) {
    r = e.beginRenderPass({ colorAttachments: [colorAtt(tDetail.createView({ baseMipLevel: i, mipLevelCount: 1 }), true)] });
    r.setPipeline(pMip8); r.setBindGroup(0, blitBG(tDetail.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }))); r.draw(3); r.end();
  }
  Q.submit([e.finish()]);
}

// ---------------------------------------------------------------- chunks
// A chunk is CHK metres square. Those within RAD of the camera's chunk are kept built (RAD + 1 before one is let go, so
// that walking back and forth over a border does not rebuild anything); the nearest missing one is built next.
const chunks = new Map(), ckey = (i, j) => (i + 32768) * 65536 + (j + 32768);
const slot = (i) => ((i % KS) + KS) % KS;
let building = false, chunkVer = 0; // chunkVer changes whenever a chunk comes or goes
async function buildChunk(ci, cj) {
  const D = await density(GN, NY, GN, ci * CHK - MG * VS, OY, cj * CHK - MG * VS, chunkPrims(ci, cj), 36);
  await drive(clean(D));
  const col = await drive(buildCollide(D));
  const T = await drive(buildTerrain(D, ci, cj));
  const Wd = await drive(makeChunk(D, T, ci, cj));
  await nextFrame();
  return uploadChunk(ci, cj, col, T, Wd);
}
function uploadChunk(ci, cj, col, T, Wd) {
  const c = { ci, cj, key: ckey(ci, cj), col, bufs: [], nv: T.nv, nIdx: T.ib.length, T: { start: T.start, lo: T.lo, hi: T.hi }, dist: 0 };
  const mk = (data, usage) => { const b = buf(data, usage); c.bufs.push(b); return b; };
  if (T.nv) { c.vbT = mk(new Uint8Array(T.vb), BU.VERTEX); c.ibT = mk(T.ib, BU.INDEX); }
  const nSolid = Wd.solids.data.length / 12;
  const solidData = new Float32Array((nSolid + 1) * 12); solidData.set(Wd.solids.data); solidData.set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0], nSolid * 12);
  c.ibS = mk(solidData, BU.VERTEX); c.nSolid = nSolid; c.solids = Wd.solids.ranges;
  const inst = (o, data) => ({ n: o.n, start: o.start, lo: o.lo, hi: o.hi, buf: o.n ? mk(data, BU.VERTEX) : null });
  c.shells = Wd.shells.map((o) => inst(o, o.data));
  c.rk = Wd.chunks.map((o) => inst(o, o.data)); c.pr = Wd.props.map((o) => inst(o, o.data));
  c.big = inst(Wd.big, new Uint8Array(Wd.big.buf)); c.bigF = inst(Wd.bigF, new Uint8Array(Wd.bigF.buf)); c.small = inst(Wd.small, new Uint8Array(Wd.small.buf));
  const list = (data, w) => ({ n: data.length / w, buf: data.length ? mk(data, BU.VERTEX) : null });
  c.fish = list(Wd.fish, 8); c.mantas = list(Wd.mantas, 8); c.sharks = list(Wd.sharks, 8); c.dolphins = list(Wd.dolphins, 8); c.tunas = list(Wd.tunas, 8); c.crawl = Wd.crawl.map((b) => list(b, 8)); c.barras = Wd.barras.map((b) => list(b, 8)); c.turtles = Wd.turtles.map((t) => list(t, 8)); c.reef = Wd.reef.map((t) => list(t, 8)); c.bubbles = list(Wd.bubbles, 8); c.palms = list(Wd.palms, 12); c.birds = Wd.birds.map((b) => list(b, 8)); c.glints = list(Wd.glints, 8);
  Q.writeTexture({ texture: tVol, origin: [slot(ci) * CVX / 2, 0, slot(cj) * CVX / 2] }, Wd.volD, { bytesPerRow: CVX, rowsPerImage: NY / 2 }, [CVX / 2, NY / 2, CVX / 2]);
  Q.writeTexture({ texture: tMap, origin: [slot(ci) * 128, slot(cj) * 128] }, Wd.gm, { bytesPerRow: 512 }, [128, 128]);
  return c;
}
const addChunk = (c) => { chunks.set(c.key, c); chunkVer++; };
function dropChunk(c) { for (const b of c.bufs) b.destroy(); chunks.delete(c.key); chunkVer++; }
const chunkAt = (x, z) => chunks.get(ckey(floor(x / CHK), floor(z / CHK)));
// the chunk to build next: the nearest missing one around (x, z)
function wanted(x, z) {
  const ci = floor(x / CHK), cj = floor(z / CHK); let best = null, bd = 1e9;
  for (let j = cj - RAD; j <= cj + RAD; j++) for (let i = ci - RAD; i <= ci + RAD; i++) {
    if (chunks.has(ckey(i, j))) continue;
    const d = hypot((i + 0.5) * CHK - x, (j + 0.5) * CHK - z); if (d < bd) { bd = d; best = [i, j]; }
  }
  return best;
}
function stream() {
  const ci = floor(F[CX] / CHK), cj = floor(F[CZ] / CHK);
  for (const c of [...chunks.values()]) if (abs(c.ci - ci) > RAD + 1 || abs(c.cj - cj) > RAD + 1) dropChunk(c);
  if (building) return;
  const w = wanted(F[CX], F[CZ]); if (!w) return;
  building = true;
  buildChunk(w[0], w[1]).then(addChunk).catch((e) => console.error(e)).finally(() => { building = false; });
}

// ---------------------------------------------------------------- shadows
// Two shadow maps: one in use and one that is rebuilt around the camera once it has moved far from the centre of the one
// in use. Both are filled chunk by chunk, a few per frame, and the new one takes over when it holds every chunk there is.
const shS = [0, 1].map(() => ({ cx: 0, cz: 0, set: new Set(), clear: true, view: null }));
shS[0].view = tShadow[0].createView(); shS[1].view = tShadow[1].createView();
let shAct = 0, shPend = -1;
function bakeChunk(e, k, c) {
  const r = e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: shS[k].view, depthLoadOp: 'load', depthStoreOp: 'store' } });
  r.setBindGroup(0, bg0s[k]);
  if (c.nv) { r.setPipeline(pTerrSh); r.setVertexBuffer(0, c.vbT); r.setVertexBuffer(1, c.ibS); r.setIndexBuffer(c.ibT, 'uint32'); r.drawIndexed(c.nIdx, 1, 0, 0, c.nSolid); }
  r.setPipeline(pSolidSh); r.setVertexBuffer(0, vbMesh); r.setVertexBuffer(1, c.ibS); r.setIndexBuffer(ibMesh, 'uint32');
  for (let i = 0; i < 12; i++) { const g = c.solids[i]; if (g[1]) r.drawIndexed(meshes[i].ib.length, g[1], meshes[i].i0, meshes[i].v0, g[0]); }
  if (c.palms.n) { r.setVertexBuffer(1, c.palms.buf); r.drawIndexed(PALM.ib.length, c.palms.n, PALM.i0, PALM.v0, 0); }
  // small rocks, sponges and corals (~35M triangles) only on High: too much for a phone's driver
  if (!LV) for (let i = 0; i < NCHUNK; i++) if (c.rk[i].n) { r.setVertexBuffer(1, c.rk[i].buf); r.drawIndexed(meshes[14 + i].ib.length, c.rk[i].n, meshes[14 + i].i0, meshes[14 + i].v0, 0); }
  if (!LV) for (let i = 0; i < 6; i++) if (c.pr[i].n) { r.setVertexBuffer(1, c.pr[i].buf); r.drawIndexed(meshes[4 + i].ib.length, c.pr[i].n, meshes[4 + i].i0, meshes[4 + i].v0, 0); }
  if (c.big.n) { r.setPipeline(pLeafSh); r.setVertexBuffer(0, c.big.buf); r.draw(6, c.big.n); }
  r.end();
}
// `per`: the most chunks to add to each map in this frame
function updateShadow(e, per) {
  if (shPend < 0 && hypot(F[CX] - shS[shAct].cx, F[CZ] - shS[shAct].cz) > 70) {
    shPend = 1 - shAct; const p = shS[shPend];
    p.cx = (floor(F[CX] / CHK) + 0.5) * CHK; p.cz = (floor(F[CZ] / CHK) + 0.5) * CHK; p.set.clear(); p.clear = true; shadowMat(shPend, p.cx, p.cz);
  }
  const ready = [...chunks.values()].sort((a, b) => hypot(a.ci * CHK - F[CX], a.cj * CHK - F[CZ]) - hypot(b.ci * CHK - F[CX], b.cj * CHK - F[CZ]));
  for (const k of [shAct, shPend]) {
    if (k < 0) continue;
    const s = shS[k]; let n = 0;
    if (s.clear) { e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: s.view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } }).end(); s.clear = false; }
    for (const c of ready) if (n < per && !s.set.has(c.key)) { bakeChunk(e, k, c); s.set.add(c.key); n++; }
  }
  if (shPend >= 0 && ready.every((c) => shS[shPend].set.has(c.key))) { shAct = shPend; shPend = -1; }
}

// ---------------------------------------------------------------- render targets (rebuilt on resize)
// The scene is drawn at `pix` pixels and scaled up to the window. frame() tunes it and the draw distance scale `det`
// for 60 fps; both start where the last visit left them.
const PIXMAX = 2560 * 1440, PIXMIN = mob ? 25e4 : 5e5, DETMIN = 0.4;
let W = 0, H = 0, DW = 0, DH = 0, pix = +SV[1] || (LV > 1 ? 41e4 : mob ? 1280 * 720 : PIXMAX), det = +SV[2] || 1, dynN = 0, dynT = 0, dynG = 0, dynGN = 0, dynBad = 0, dynOk = 0, dynWait = 3;
let passScene, passRays, passBlur, bgBlur, passPost, bgRays = [], bgPost, bloomPass = [], bloomBG = [], targets = [];
const NB = 6;
function resize() {
  DW = max(2, round(canvas.clientWidth * devicePixelRatio)); DH = max(2, round(canvas.clientHeight * devicePixelRatio));
  const s = min(1, sqrt(pix / (DW * DH)));
  const w = max(2, round(DW * s) & ~1), h = max(2, round(DH * s) & ~1);
  if (w === W && h === H) return;
  dynN = dynG = dynGN = 0; dynT = -300; // let the new size settle before measuring again
  W = w; H = h; canvas.width = W; canvas.height = H;
  ctx.configure({ device, format: FMT, alphaMode: 'opaque' });
  for (const t of targets) t.destroy();
  const tMS = tex(AA > 1 ? W : 1, H, HDR, TU.RENDER_ATTACHMENT, { samples: AA }), tDp = tex(W, H, DEPTH, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING, { samples: AA });
  const tRes = tex(W, H, HDR, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING), tRay = tex(W / 2, H / 2, HDR, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING), tRay2 = tex(W / 2, H / 2, HDR, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING);
  targets = [tMS, tDp, tRes, tRay, tRay2];
  const bl = [];
  for (let i = 0; i < NB; i++) { const t = tex(max(1, W >> (i + 1)), max(1, H >> (i + 1)), HDR, TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING); bl.push(t); targets.push(t); }
  const vDp = tDp.createView(), vRes = tRes.createView(), vRay = tRay.createView(), vRay2 = tRay2.createView(), vBl = bl.map((t) => t.createView());
  // without anti-aliasing (Low) the scene goes straight into the resolve target, and tMS is one unused column
  passScene = { colorAttachments: [{ view: AA > 1 ? tMS.createView() : vRes, resolveTarget: AA > 1 ? vRes : undefined, loadOp: 'clear', storeOp: AA > 1 ? 'discard' : 'store', clearValue: [0, 0, 0, 1] }],
    depthStencilAttachment: { view: vDp, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' } };
  passRays = { colorAttachments: [colorAtt(vRay, true)] };
  passBlur = { colorAttachments: [colorAtt(vRay2, true)] };
  bgBlur = device.createBindGroup({ layout: pRB.getBindGroupLayout(0), entries: [{ binding: 0, resource: vRay }] });
  passPost = { colorAttachments: [{ view: null, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] };
  bgRays = [0, 1].map((k) => device.createBindGroup({ layout: pRays.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubo } }, { binding: 1, resource: sRep }, { binding: 2, resource: sCmp },
    { binding: 3, resource: shS[k].view }, { binding: 4, resource: tWater.createView() }, { binding: 5, resource: vDp }, { binding: 6, resource: tVol.createView() }, { binding: 7, resource: sVol }] }));
  bgPost = device.createBindGroup({ layout: pPost.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubo } }, { binding: 1, resource: sClamp }, { binding: 2, resource: vRes },
    { binding: 3, resource: vRay2 }, { binding: 4, resource: vBl[0] }, { binding: 5, resource: vDp }] });
  bloomPass = []; bloomBG = [];
  // down: res -> b0 -> ... -> b5 ; up: b5 -> b4 (additive) ... -> b0
  for (let i = 0; i < NB; i++) { bloomPass.push({ colorAttachments: [colorAtt(vBl[i], true)] }); bloomBG.push(blitBG(i ? vBl[i - 1] : vRes)); }
  for (let i = NB - 1; i > 0; i--) { bloomPass.push({ colorAttachments: [colorAtt(vBl[i - 1], false)] }); bloomBG.push(blitBG(vBl[i])); }
  UB[52] = W; UB[53] = H; UB[54] = 1 / W; UB[55] = 1 / H;
}
resize();
addEventListener('resize', resize);

// ---------------------------------------------------------------- timing (GPU timestamp queries)
let qs, qResolve, qRead = [], tsBegin, tsEnd;
if (hasTS) {
  qs = device.createQuerySet({ type: 'timestamp', count: 2 });
  qResolve = device.createBuffer({ size: 16, usage: BU.QUERY_RESOLVE | BU.COPY_SRC });
  for (let i = 0; i < 6; i++) {
    const b = device.createBuffer({ size: 16, usage: BU.MAP_READ | BU.COPY_DST });
    const o = { b, busy: false, done: null };
    o.done = () => {
      const a = new BigInt64Array(b.getMappedRange());
      const ms = Number(a[1] - a[0]) / 1e6; F[GPU] = ms; b.unmap(); o.busy = false;
      if (dynT > 0 && ms > 0 && ms < 1e3) { dynG += ms; dynGN++; }
    };
    qRead.push(o);
  }
  tsBegin = { querySet: qs, beginningOfPassWriteIndex: 0 }; tsEnd = { querySet: qs, endOfPassWriteIndex: 1 };
}

// ---------------------------------------------------------------- frame
let hud = false;
let kf = 0, kb = 0, kl = 0, kr = 0, ku = 0, kj = 0, kd = 0, ks = 0, mdx = 0, mdy = 0, lkx = 0, lky = 0, l2x = 0, l2y = 0, hN = 0, hMax = 0, hMin = 1e9, hPer = 1e9, hLate = 0, hTot = 0, tId = -1, tN = 0, tx0 = 0, ty0 = 0, tx = 0, ty = 0;
const TANH = 0.6, NEAR = 0.1, EXPO = 0.62, EXPO_A = 0.27, RAYS = 0.54;
const submitList = [null];
const rowOrd = new Uint8Array(CELLS);
// Draws the cells of one chunk's cell-sorted buffer that are in view and within [minD, maxD) (scaled by `det`, but not for
// the terrain) as merged runs, nearest rows first.
function drawCells(r, ch, start, lo, hi, mar, indexed, verts, minD, maxD) {
  const cx = F[CX], cy = F[CY], cz = F[CZ], fx = F[FX], fy = F[FY], fz = F[FZ], rx = F[RX], rz = F[RZ], ux = F[UX], uy = F[UY], uz = F[UZ];
  const ox = ch.ci * CHK, oz = ch.cj * CHK, ds = indexed === 1 ? 1 : det * det;
  const tx = TANH * W / H, hw = CELLW * 0.5, ex = hw + mar, min2 = minD * minD * ds, max2 = maxD * maxD * ds;
  { let cr = floor((cz - oz) / CELLW) | 0; cr = cr < 0 ? 0 : cr > CELLS - 1 ? CELLS - 1 : cr; let n = 0; rowOrd[n++] = cr; for (let d = 1; d < CELLS; d++) { if (cr - d >= 0) rowOrd[n++] = cr - d; if (cr + d < CELLS) rowOrd[n++] = cr + d; } }
  for (let k = 0; k < CELLS; k++) {
    const rw = rowOrd[k], row = rw * CELLS, pz = oz + (rw + 0.5) * CELLW - cz, hz = max(abs(pz) - hw, 0);
    let run = -1;
    for (let x = 0; x <= CELLS; x++) {
      const c = row + x; let v = false;
      if (x < CELLS) {
        const l = lo[c], h = hi[c];
        if (l <= h) {
          const px = ox + (x + 0.5) * CELLW - cx, py = (l + h) * 0.5 - cy, ey = (h - l) * 0.5 + mar, hx = max(abs(px) - hw, 0), h2 = hx * hx + hz * hz;
          if (h2 < max2 && h2 >= min2) {
            const lim = px * fx + py * fy + pz * fz + ex * abs(fx) + ey * abs(fy) + ex * abs(fz);
            if (lim >= 0 && abs(px * rx + pz * rz) - ex * (abs(rx) + abs(rz)) <= lim * tx) v = abs(px * ux + py * uy + pz * uz) - ex * (abs(ux) + abs(uz)) - ey * abs(uy) <= lim * TANH;
          }
        }
      }
      if (v) { if (run < 0) run = c; } else if (run >= 0) {
        const a = start[run], n = start[c] - a;
        if (n > 0) { if (indexed === 1) r.drawIndexed(n * 6, 1, a * 6, 0, ch.nSolid); else if (indexed) r.drawIndexed(indexed.ib.length, n, indexed.i0, indexed.v0, a); else r.draw(verts, n, 0, a); }
        run = -1;
      }
    }
  }
}
const vis = [];
function render() {
  // camera basis (right vector is horizontal)
  const cx = F[CX], cy = F[CY], cz = F[CZ], pitch = F[PIT], yaw = F[YAW];
  const cp = cos(pitch), fy = sin(pitch), rx = cos(yaw), rz = sin(yaw), fx = cp * rz, fz = -cp * rx;
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
  F[FX] = fx; F[FY] = fy; F[FZ] = fz; F[RX] = rx; F[RZ] = rz; F[UX] = ux; F[UY] = uy; F[UZ] = uz;
  const asp = W / H, sx = 1 / (TANH * asp), sy = 1 / TANH, m = UB;
  m[0] = rx * sx; m[4] = 0; m[8] = rz * sx; m[12] = -(rx * cx + rz * cz) * sx;
  m[1] = ux * sy; m[5] = uy * sy; m[9] = uz * sy; m[13] = -(ux * cx + uy * cy + uz * cz) * sy;
  m[2] = 0; m[6] = 0; m[10] = 0; m[14] = NEAR;
  m[3] = fx; m[7] = fy; m[11] = fz; m[15] = -(fx * cx + fy * cy + fz * cz);
  m[32] = cx; m[33] = cy; m[34] = cz; m[35] = F[TIME];
  m[36] = rx; m[37] = 0; m[38] = rz; m[39] = TANH * asp;
  m[40] = ux; m[41] = uy; m[42] = uz; m[43] = TANH;
  m[44] = fx; m[45] = fy; m[46] = fz; m[47] = NEAR;
  m[51] = zoneP(cx, cz);
  let ek = (-cy - 8) / 26; ek = ek < 0 ? 0 : ek > 1 ? 1 : ek;
  const air = cy > swellY(cx, cz, F[TIME]);
  m[56] = air ? EXPO_A : EXPO * (0.6 + 0.4 * ek); m[57] = RAYS; m[58] = det; m[59] = +air;
  const act = shAct;
  UB.set(UBS[act].subarray(16, 32), 16);
  Q.writeBuffer(ubo, 0, UB);
  WT[0] = F[TIME]; Q.writeBuffer(uboW, 0, WT);


  // chunks in view range, nearest first
  vis.length = 0;
  for (const c of chunks.values()) {
    const dx = max(abs((c.ci + 0.5) * CHK - cx) - CHK / 2, 0), dz = max(abs((c.cj + 0.5) * CHK - cz) - CHK / 2, 0);
    if (dx * dx + dz * dz < 205 * 205) { c.dist = dx * dx + dz * dz; vis.push(c); }
  }
  vis.sort((a, b) => a.dist - b.dist);
  const e = device.createCommandEncoder();
  updateShadow(e, blocking ? 1e9 : 3);
  let slot = null;
  if (hasTS) { for (let i = 0; i < qRead.length; i++) if (!qRead[i].busy) { slot = qRead[i]; break; } }
  waterPass[0].timestampWrites = slot ? tsBegin : undefined;
  passPost.timestampWrites = slot ? tsEnd : undefined;
  // animated water texture + mips
  let r = e.beginRenderPass(waterPass[0]); r.setPipeline(pWater); r.setBindGroup(0, bgWater); r.draw(3); r.end();
  for (let i = 1; i < 5; i++) { r = e.beginRenderPass(waterPass[i]); r.setPipeline(pMip16); r.setBindGroup(0, waterBG[i - 1]); r.draw(3); r.end(); }
  // scene
  r = e.beginRenderPass(passScene);
  r.setBindGroup(0, bg0[act]);
  r.setPipeline(pTerrain);
  for (const c of vis) if (c.nv) { r.setVertexBuffer(0, c.vbT); r.setVertexBuffer(1, c.ibS); r.setIndexBuffer(c.ibT, 'uint32'); drawCells(r, c, c.T.start, c.T.lo, c.T.hi, 1.5, 1, 0, 0, 200); }
  r.setPipeline(pSolid); r.setVertexBuffer(0, vbMesh); r.setIndexBuffer(ibMesh, 'uint32');
  for (const c of vis) { r.setVertexBuffer(1, c.ibS); for (let i = 0; i < 12; i++) { const g = c.solids[i]; if (g[1]) r.drawIndexed(meshes[i].ib.length, g[1], meshes[i].i0, meshes[i].v0, g[0]); } }
  for (const c of vis) if (c.palms.n) { r.setVertexBuffer(1, c.palms.buf); r.drawIndexed(PALM.ib.length, c.palms.n, PALM.i0, PALM.v0, 0); }
  // shells: only the cells within 25 m
  for (let k = 0; k < 4; k++) for (const c of vis) { const o = c.shells[k]; if (o.n) { r.setVertexBuffer(1, o.buf); drawCells(r, c, o.start, o.lo, o.hi, 1, SHELL[k], 0, 0, 25); } }
  for (let i = 0; i < NCHUNK; i++) {
    const big = i > 2 && i < 6;
    for (const c of vis) {
      const o = c.rk[i]; if (!o.n) continue;
      r.setVertexBuffer(1, o.buf);
      drawCells(r, c, o.start, o.lo, o.hi, 3, meshes[14 + i], 0, 0, i > 5 ? 30 : big ? 40 : 96);
      if (big) drawCells(r, c, o.start, o.lo, o.hi, 3, meshes[20 + i], 0, 40, 150);
    }
  }
  for (let i = 0; i < 6; i++) {
    const lod = i === 3 || i === 4;
    for (const c of vis) {
      const o = c.pr[i]; if (!o.n) continue;
      r.setVertexBuffer(1, o.buf);
      drawCells(r, c, o.start, o.lo, o.hi, 3, meshes[4 + i], 0, 0, lod ? 6 : 110);
      if (lod) drawCells(r, c, o.start, o.lo, o.hi, 3, meshes[18 + i], 0, 6, 110);
    }
  }
  r.setPipeline(pManta); for (const c of vis) if (c.mantas.n) { r.setVertexBuffer(1, c.mantas.buf); r.drawIndexed(MANTA.ib.length, c.mantas.n, MANTA.i0, MANTA.v0, 0); }
  r.setPipeline(pShark); for (const c of vis) if (c.sharks.n) { r.setVertexBuffer(1, c.sharks.buf); r.drawIndexed(SHARK.ib.length, c.sharks.n, SHARK.i0, SHARK.v0, 0); }
  for (let k = 0; k < 2; k++) { r.setPipeline(pBarra[k]); for (const c of vis) if (c.barras[k].n) { r.setVertexBuffer(1, c.barras[k].buf); r.drawIndexed(BARRA[k].ib.length, c.barras[k].n, BARRA[k].i0, BARRA[k].v0, 0); } }
  for (let k = 0; k < 2; k++) { r.setPipeline(pCrawl[k]); for (const c of vis) if (c.crawl[k].n) { r.setVertexBuffer(1, c.crawl[k].buf); r.drawIndexed(CRAWL[k].ib.length, c.crawl[k].n, CRAWL[k].i0, CRAWL[k].v0, 0); } }
  r.setPipeline(pDolphin); for (const c of vis) if (c.dolphins.n) { r.setVertexBuffer(1, c.dolphins.buf); r.drawIndexed(DOLPHIN.ib.length, c.dolphins.n, DOLPHIN.i0, DOLPHIN.v0, 0); }
  r.setPipeline(pTuna); for (const c of vis) if (c.tunas.n) { r.setVertexBuffer(1, c.tunas.buf); r.drawIndexed(TUNA.ib.length, c.tunas.n, TUNA.i0, TUNA.v0, 0); }
  for (let k = 0; k < 3; k++) { r.setPipeline(pTurtle[k]); for (const c of vis) if (c.turtles[k].n) { r.setVertexBuffer(1, c.turtles[k].buf); r.drawIndexed(TURTLE[k].ib.length, c.turtles[k].n, TURTLE[k].i0, TURTLE[k].v0, 0); } }
  for (let k = 0; k < 4; k++) { r.setPipeline(pReef[k]); for (const c of vis) if (c.reef[k].n) { r.setVertexBuffer(1, c.reef[k].buf); r.drawIndexed(REEF[k].ib.length, c.reef[k].n, REEF[k].i0, REEF[k].v0, 0); } }
  // sea birds: only seen from above the water
  if (air) for (let k = 0; k < 3; k++) { r.setPipeline(pBird[k]); for (const c of vis) if (c.birds[k].n) { r.setVertexBuffer(1, c.birds[k].buf); r.drawIndexed(BIRD[k].ib.length, c.birds[k].n, BIRD[k].i0, BIRD[k].v0, 0); } }
  r.setPipeline(pFish); for (const c of vis) if (c.fish.n) { r.setVertexBuffer(1, c.fish.buf); r.drawIndexed(FISH.ib.length, c.fish.n, FISH.i0, FISH.v0, 0); }
  // kelp and plants: 9-row blades up close, 5 rows mid-range, a decimated set far away
  r.setPipeline(pLeaf); for (const c of vis) if (c.big.n) { r.setVertexBuffer(0, c.big.buf); drawCells(r, c, c.big.start, c.big.lo, c.big.hi, 5, false, 18, 0, 24); }
  r.setPipeline(pLeaf5); for (const c of vis) if (c.big.n) { r.setVertexBuffer(0, c.big.buf); drawCells(r, c, c.big.start, c.big.lo, c.big.hi, 5, false, 10, 24, 58); }
  r.setPipeline(pLeafF); for (const c of vis) if (c.bigF.n) { r.setVertexBuffer(0, c.bigF.buf); drawCells(r, c, c.bigF.start, c.bigF.lo, c.bigF.hi, 5, false, 6, 58, 150); }
  r.setPipeline(pLeafS); for (const c of vis) if (c.small.n) { r.setVertexBuffer(0, c.small.buf); drawCells(r, c, c.small.start, c.small.lo, c.small.hi, 1.5, false, 6, 0, 70); }
  if (air) {
    // from above, the sky goes behind everything first and the see-through surface over what lies under the water
    r.setPipeline(pBack); r.draw(4);
    r.setPipeline(pSurfA); r.draw(SURF_R * SURF_S * 6);
  } else {
    r.setPipeline(pSurf); r.draw(SURF_R * SURF_S * 6);
    r.setPipeline(pBack); r.draw(4);
    r.setPipeline(pBub); for (const c of vis) if (c.bubbles.n) { r.setVertexBuffer(0, c.bubbles.buf); r.draw(4, c.bubbles.n); }
    r.setPipeline(pGl); for (const c of vis) if (c.glints.n) { r.setVertexBuffer(0, c.glints.buf); r.draw(4, c.glints.n); }
    r.setPipeline(pSnow); r.setVertexBuffer(0, ibSnowB); r.draw(4, nSnow);
  }
  r.end();
  // light shafts (under the water only: in the air the pass just clears them)
  r = e.beginRenderPass(passRays); if (!air) { r.setPipeline(pRays); r.setBindGroup(0, bgRays[act]); r.draw(3); } r.end();
  r = e.beginRenderPass(passBlur); r.setPipeline(pRB); r.setBindGroup(0, bgBlur); r.draw(3); r.end();
  // bloom
  for (let i = 0; i < bloomPass.length; i++) {
    r = e.beginRenderPass(bloomPass[i]); r.setPipeline(i === 0 ? pDown0 : i < NB ? pDown : pUp); r.setBindGroup(0, bloomBG[i]); r.draw(3); r.end();
  }
  // composite
  passPost.colorAttachments[0].view = ctx.getCurrentTexture().createView();
  r = e.beginRenderPass(passPost); r.setPipeline(pPost); r.setBindGroup(0, bgPost); r.draw(3); r.end();
  if (slot) { e.resolveQuerySet(qs, 0, 2, qResolve, 0); e.copyBufferToBuffer(qResolve, 0, slot.b, 0, 16); }
  submitList[0] = e.finish();
  Q.submit(submitList);
  if (slot) { slot.busy = true; slot.b.mapAsync(GPUMapMode.READ).then(slot.done); }
}

// CS[j] = distance to the rock (metres, < 0 in water) at the camera + CE[3j..3j+2]: the camera, then ±0.375 m on
// each axis for the gradient
const CE = new Float64Array([0, 0, 0, .375, 0, 0, -.375, 0, 0, 0, .375, 0, 0, -.375, 0, 0, 0, .375, 0, 0, -.375]), CS = new Float64Array(7);
// the distance to the rock at voxel (x, y, z) of the world grid, from the bricks of the chunk it is in (water where there is none)
let cvC = null, cvK = -1, cvV = -1;
const cv = (x, y, z) => {
  if (y < 0) return 127; if (y >= NY) return -127; // below the grid is rock, above it air
  const k = ckey(x >> 7, z >> 7);
  if (k !== cvK || cvV !== chunkVer) { cvK = k; cvV = chunkVer; cvC = chunks.get(k); }
  if (!cvC) return -127;
  const lx = x & 127, lz = z & 127, b = cvC.col.CI[(lx >> 2) + BX * ((y >> 2) + BY * (lz >> 2))];
  return b > 1 ? cvC.col.CG[b * 64 - 128 + (lx & 3) + 4 * (y & 3) + 16 * (lz & 3)] : b * 254 - 127;
};
// the distance to the rock (metres, clamped to +-1, < 0 in water or air) at (px, py, pz)
function rockD(px, py, pz) {
  const x = px / VS, y = (py - OY) / VS, z = pz / VS;
  const ix = floor(x), iy = floor(y), iz = floor(z), u = x - ix, v = y - iy, a = cv(ix, iy, iz), b = cv(ix, iy + 1, iz), c = cv(ix, iy, iz + 1), d = cv(ix, iy + 1, iz + 1);
  const p = a + (cv(ix + 1, iy, iz) - a) * u, q = b + (cv(ix + 1, iy + 1, iz) - b) * u, r = c + (cv(ix + 1, iy, iz + 1) - c) * u, s = d + (cv(ix + 1, iy + 1, iz + 1) - d) * u;
  const e = p + (q - p) * v; return (e + (r + (s - r) * v - e) * (z - iz)) / 127;
}
const sd = (j) => { CS[j] = rockD(F[CX] + CE[j * 3], F[CY] + CE[j * 3 + 1], F[CZ] + CE[j * 3 + 2]); };
// the height of the first ground below (x, y0, z), at most `range` m down: -1e9 if there is none, 1e9 if (x, y0, z) is
// itself in the rock
function ground(x, y0, z, range) {
  if (rockD(x, y0, z) > 0) return 1e9;
  for (let hi = y0, y = y0 - 0.3; y > y0 - range; hi = y, y -= 0.3) if (rockD(x, y, z) > 0) {
    let lo = y; for (let i = 0; i < 6; i++) { const m = (lo + hi) * 0.5; if (rockD(x, m, z) > 0) lo = m; else hi = m; }
    return (lo + hi) * 0.5;
  }
  return -1e9;
}
// Moves the camera by F[MX..MZ] in steps shorter than its radius CR (so it can't pass through thin rock), pushing it
// back out after each step and dropping velocity into the rock, so it slides along.
const CR = 0.5, EYE = 1.7;
function collide() {
  const n = floor(sqrt(F[MX] * F[MX] + F[MY] * F[MY] + F[MZ] * F[MZ]) / 0.4) + 1;
  for (let i = 0; i < n; i++) {
    F[CX] += F[MX] / n; F[CY] += F[MY] / n; F[CZ] += F[MZ] / n;
    for (let k = 0; k < 2; k++) {
      sd(0); const s = CS[0] + CR; if (s <= 0) break;
      for (let j = 1; j < 7; j++) sd(j);
      let gx = CS[1] - CS[2], gy = CS[3] - CS[4], gz = CS[5] - CS[6]; const l = sqrt(gx * gx + gy * gy + gz * gz);
      if (l < 0.075) break; // flat: deep in rock
      gx /= l; gy /= l; gz /= l; const vn = F[VX] * gx + F[VY] * gy + F[VZ] * gz;
      F[CX] -= gx * s; F[CY] -= gy * s; F[CZ] -= gz * s;
      if (vn > 0) { F[VX] -= gx * vn; F[VY] -= gy * vn; F[VZ] -= gz * vn; }
    }
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dtr = now - F[LAST]; F[LAST] = now;
  let dt = dtr / 1000; if (dt > 0.1) dt = 0.1;
  // Dynamic resolution for 60 fps: every second (0.4 s behind the menu) scale the load by k
  if (dtr < 1e3 && (dynT += dtr) > 0 && (dynN++, dynT > (menu ? 400 : 1000))) {
    const a = dynT / dynN, g = dynGN ? dynG / dynGN : 0; let k = 1;
    // with GPU timing: keep it between 9.8 and 13.6 ms
    if (g) { if (g > 13.6 || g < 9.8) k = 11.7 / g; }
    // without: slow for two periods in a row means fewer pixels, and twice as long before trying to go back up
    else if (a > 17.6) { dynOk = 0; if (++dynBad > 1) { k = 15 / a; dynBad = 0; dynWait = min(dynWait * 2, 60); } }
    // at the display's rate there is no telling if there is room, so try a little more now and then
    else { dynBad = 0; if (a < 12.5) k = 15 / a; else if (++dynOk > dynWait) { k = 1.17; dynOk = 0; } }
    k = k < 0.5 ? 0.5 : k > 1.7 ? 1.7 : k; const top = min(PIXMAX, DW * DH), mid = max(top / 2, PIXMIN), was = pix + det;
    // too slow: pixels down to `mid` first, then draw distance, then the remaining pixels; faster goes back the same way
    if (k < 1 ? pix > mid || det <= DETMIN : pix < mid || det >= 1) {
      const end = k < 1 ? (det > DETMIN ? mid : PIXMIN) : det < 1 ? mid : top;
      pix *= k; if (k < 1 ? pix < end : pix > end) pix = end;
    } else { det *= sqrt(k); det = det < DETMIN ? DETMIN : det > 1 ? 1 : det; }
    if (was !== pix + det) keep('abyssal', [LV, pix < top ? pix | 0 : '', det]); // nothing kept at full resolution
    dynN = dynT = dynG = dynGN = 0; resize();
  }
  F[TIME] += dt;
  deadline = performance.now() + (menu ? 12 : 5);
  for (const w of waiters.splice(0)) w();
  stream();
  {
    // touch: holding the finger away from where it went down keeps turning, like a joystick
    if (tId >= 0) {
      const tr = 4 / (innerWidth < innerHeight ? innerWidth : innerHeight); let jx = (tx - tx0) * tr, jy = (ty - ty0) * tr;
      jx = jx > 1 ? 1 : jx < -1 ? -1 : jx; jy = jy > 1 ? 1 : jy < -1 ? -1 : jy;
      lkx += jx * 1.5 * dt; lky += jy * dt;
    }
    // mouse look through two cascaded low-pass stages
    const kq = 1 - exp(-dt * 30); lkx += mdx * 0.0022; lky += mdy * 0.0022; mdx = 0; mdy = 0;
    const ax = lkx * kq, ay = lky * kq; lkx -= ax; lky -= ay; l2x += ax; l2y += ay;
    const dyw = l2x * kq, dpt = l2y * kq; l2x -= dyw; l2y -= dpt;
    const yaw = F[YAW] + dyw; let pitch = F[PIT] - dpt; pitch = pitch < -1.55 ? -1.55 : pitch > 1.55 ? 1.55 : pitch;
    const fast = ks || tN > 1, mf = tId >= 0 ? 0.7 : kf - kb, mr = kr - kl, cp = cos(pitch), sy = sin(yaw), cw = cos(yaw);
    let vx, vy, vz, x, y, z;
    if (F[WALK] && !chunkAt(F[CX], F[CZ])) {
      // just dropped on a beach whose ground is still being built: stand still until it is there
      vx = vy = vz = 0; x = F[CX]; y = F[CY]; z = F[CZ];
    } else if (F[WALK]) {
      // ashore: walk (Shift runs) over the ground at eye height, E jumps
      const sp = fast ? 9 : 4.2, k = 1 - exp(-dt * 8);
      vx = F[VX] + ((sy * mf + cw * mr) * sp - F[VX]) * k; vz = F[VZ] + ((-cw * mf + sy * mr) * sp - F[VZ]) * k; vy = F[VY];
      x = F[CX] + vx * dt; y = F[CY]; z = F[CZ] + vz * dt;
      if (chunkAt(F[CX], F[CZ]) && !chunkAt(x, z)) { x = F[CX]; z = F[CZ]; }
      // the ground under the eyes; ground that rises steeper than about 50 degrees (or above the eyes) is a wall
      let g = ground(x, y + 0.2, z, 14);
      if (g > F[GND] + 0.05 + 1.2 * hypot(x - F[CX], z - F[CZ])) { x = F[CX]; z = F[CZ]; vx = vz = 0; g = ground(x, y + 0.2, z, 14); }
      F[GND] = g;
      if (g < -1e8 || g > 1e8 || swellY(x, z, F[TIME]) - g > 1.9) F[WALK] = 0; // into deep water: swim again
      else {
        const tgt = g + EYE;
        if (vy > 0 || y > tgt + 0.4) { vy -= 16 * dt; y += vy * dt; if (y < tgt) { y = tgt; vy = 0; } } // in the air: fall
        else { y += (tgt - y) * (1 - exp(-dt * (tgt - y > 0.4 ? 5 : 14))); vy = ku || kj ? 5 : 0; } // on the ground: follow it (E or Space jumps)
      }
    } else {
      const sp = fast ? 26 : 7, k = 1 - exp(-dt * 4.5), mu = (ku || kj) - kd; // E or Space rises, Q sinks
      vx = F[VX] + ((sy * cp * mf + cw * mr) * sp - F[VX]) * k; vy = F[VY] + ((sin(pitch) * mf + mu) * sp - F[VY]) * k; vz = F[VZ] + ((-cw * cp * mf + sy * mr) * sp - F[VZ]) * k;
      x = F[CX] + vx * dt; y = F[CY] + vy * dt; z = F[CZ] + vz * dt;
      // the swimmer waits at the edge of the built chunks rather than swim into ones that are not there yet
      if (chunkAt(F[CX], F[CZ]) && !chunkAt(x, z)) { x = F[CX]; z = F[CZ]; }
      // the ceiling rides the swell: just under the surface the swimmer is lifted and lowered with it (and one who has
      // just walked into deep water sinks down to it)
      const w = swellY(x, z, F[TIME]), top = w - 1.2;
      if (y > top) { y = max(top, min(y, F[CY]) - 3 * dt); if (vy > 0) vy = 0; }
      if (y < -52) y = -52;
      // wading ashore: where the water is shallow enough to stand in, stand up and walk
      const g = ground(x, y + 0.6, z, 3);
      if (g > -1e8 && g < 1e8 && w - g < 1.6) { F[WALK] = 1; F[GND] = g; }
    }
    F[YAW] = yaw; F[PIT] = pitch; F[VX] = vx; F[VY] = vy; F[VZ] = vz; F[MX] = x - F[CX]; F[MY] = y - F[CY]; F[MZ] = z - F[CZ];
    collide();
  }
  render();
  minimap(dtr); bigMap();
  if (hud) {
    hN++; if (dtr > hMax) hMax = dtr; if (dtr < hMin) hMin = dtr; if (dtr > hPer * 1.5) { hLate++; hTot++; }
    F[HUDT] += dtr / 1000;
    if (F[HUDT] > 0.5) { info.textContent = `${(hN / F[HUDT]).toFixed(0)} fps  ·  worst frame ${hMax.toFixed(1)} ms  ·  late frames ${hLate} (total ${hTot})  ·  GPU ${F[GPU].toFixed(2)} ms  ·  ${W}x${H} (${W * 100 / DW | 0}%)`; F[HUDT] = 0; hPer = hMin; hN = 0; hMax = 0; hMin = 1e9; hLate = 0; }
  }
}

// ---------------------------------------------------------------- maps
// North up: -z is north, +x is east. The minimap (top right, N) shows 400 m around the camera; the large map (M) 1 km.
// Both show the islands (their real coastlines, and the shallows around them), the hand-made area around the start and
// an arrow for the camera. They are drawn every frame without allocating (fonts, dashes and labels are made once); the
// coordinates line under the minimap is rewritten 4 times a second.
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const num = (v) => (v < 0 ? '−' : '') + abs(round(v));
function coast(g, I, grow, px, pz, s, c) {
  g.beginPath();
  for (let k = 0; k <= 40; k++) {
    const th = k / 40 * TAU, Rm = I[2] * (1 + 0.14 * sin(3 * th + I[4]) + 0.08 * sin(5 * th + I[5]) + 0.05 * sin(8 * th + I[6])) + grow;
    const x = c + (I[0] + cos(th) * Rm - px) * s, y = c + (I[1] + sin(th) * Rm - pz) * s;
    if (k) g.lineTo(x, y); else g.moveTo(x, y);
  }
}
// islands (shallows, then dry sand), the start area and the camera's arrow, for a map centred on the camera
function mapContent(g, isl, px, pz, s, c, dp, dash, font) {
  for (let i = 0; i < isl.length; i++) {
    coast(g, isl[i], 18, px, pz, s, c); g.fillStyle = '#2fc6c866'; g.fill();
    coast(g, isl[i], 0, px, pz, s, c); g.fillStyle = '#e9d7a6'; g.fill();
  }
  const sx = c - px * s, sz = c - pz * s;
  g.beginPath(); g.arc(sx, sz, 110 * s, 0, TAU); g.lineWidth = dp; g.strokeStyle = '#ff8fd666'; g.setLineDash(dash); g.stroke(); g.setLineDash(NODASH);
  g.fillStyle = '#ff8fd6'; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('START', sx, sz);
}
function arrow(g, c, a) {
  g.setTransform(1, 0, 0, 1, c, c); g.rotate(F[YAW]);
  g.beginPath(); g.moveTo(0, -9 * a); g.lineTo(6 * a, 7 * a); g.lineTo(0, 3.5 * a); g.lineTo(-6 * a, 7 * a); g.closePath();
  g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.5 * a; g.strokeStyle = '#03222d'; g.stroke();
  g.setTransform(1, 0, 0, 1, 0, 0);
}
const NODASH = [];

// minimap
const mmC = $('n'), mg = mmC.getContext('2d'), mmBox = $('nm'), mmTxt = $('nc'), MMR = 400; // metres from centre to rim
const mmDash = [0, 0], mmF = ['', ''];
let mmPx = 0, mmIsl = [], mmCx = 1e9, mmCz = 1e9, mmT = 0;
function minimap(dtr) {
  if (mmBox.hidden || menu) return;
  const S = mmC.clientWidth * devicePixelRatio | 0; if (!S) return;
  const c = S / 2, dp = S / 160, s = (c - 14 * dp) / MMR;
  if (S !== mmPx) { mmC.width = mmC.height = mmPx = S; mmDash[0] = mmDash[1] = 3 * dp; mmF[0] = `800 ${9 * dp}px system-ui, sans-serif`; mmF[1] = `900 ${12 * dp}px system-ui, sans-serif`; }
  const px = F[CX], pz = F[CZ];
  if (abs(px - mmCx) > 150 || abs(pz - mmCz) > 150) { mmCx = px; mmCz = pz; mmIsl = islesNear(px - MMR - 300, pz - MMR - 300, px + MMR + 300, pz + MMR + 300); }
  mg.setTransform(1, 0, 0, 1, 0, 0); mg.clearRect(0, 0, S, S);
  mg.save(); mg.beginPath(); mg.arc(c, c, c - dp, 0, TAU); mg.fillStyle = '#062c3ae6'; mg.fill(); mg.clip();
  mg.lineWidth = dp; mg.strokeStyle = '#7ff3ff22';
  for (let k = 200; k < MMR + 200; k += 200) { mg.beginPath(); mg.arc(c, c, k * s, 0, TAU); mg.stroke(); }
  mapContent(mg, mmIsl, px, pz, s, c, dp, mmDash, mmF[0]);
  mg.restore();
  // rim and compass letters
  mg.beginPath(); mg.arc(c, c, c - dp, 0, TAU); mg.lineWidth = 1.5 * dp; mg.strokeStyle = '#7ff3ffb3'; mg.stroke();
  mg.font = mmF[1]; mg.textAlign = 'center'; mg.textBaseline = 'middle';
  const e = c - 8 * dp;
  mg.fillStyle = '#ff6b6b'; mg.fillText('N', c, c - e);
  mg.fillStyle = '#e8fbff'; mg.fillText('S', c, c + e); mg.fillText('E', c + e, c); mg.fillText('W', c - e, c);
  arrow(mg, c, dp);
  if ((mmT += dtr) > 250) {
    mmT = 0;
    let hd = (F[YAW] * 180 / PI) % 360; if (hd < 0) hd += 360;
    const y = F[CY];
    mmTxt.textContent = `x ${num(px)}  z ${num(pz)}\n${y < 0 ? `${round(-y)} m deep` : `${y.toFixed(1)} m up`} · ${COMPASS[round(hd / 45) % 8]} ${String(round(hd) % 360).padStart(3, '0')}°`;
  }
}

// large map: a square 2 km across, a grid every 250 m labelled with its coordinates, each island labelled with where it
// is, a scale bar
const bmC = $('bc'), bg = bmC.getContext('2d'), bmBox = $('bm'), BMR = 1000, BMG = 250;
const bmDash = [0, 0], bmF = ['', '', '', ''], gridL = [new Map(), new Map()];
let bmPx = 0, bmIsl = [], bmIslL = [], bmCx = 1e9, bmCz = 1e9;
const gridLabel = (axis, v) => { const m = gridL[axis]; let t = m.get(v); if (t === undefined) m.set(v, t = (axis ? 'z ' : 'x ') + num(v)); return t; };
// a compass letter on a dark disc, so it reads over the islands and labels under it
function compass(g, t, x, y, dp, col) { g.beginPath(); g.arc(x, y, 15 * dp, 0, TAU); g.fillStyle = '#062c3ae6'; g.fill(); g.lineWidth = dp; g.strokeStyle = '#7ff3ff80'; g.stroke(); g.fillStyle = col; g.fillText(t, x, y + dp); }
function bigMap() {
  if (bmBox.hidden || menu) return;
  const S = bmC.clientWidth * devicePixelRatio | 0; if (!S) return;
  const c = S / 2, dp = S / 600, s = S / (2 * BMR);
  if (S !== bmPx) {
    bmC.width = bmC.height = bmPx = S; bmDash[0] = bmDash[1] = 5 * dp;
    bmF[0] = `800 ${12 * dp}px system-ui, sans-serif`; bmF[1] = `600 ${10 * dp}px ui-monospace, Consolas, monospace`; bmF[2] = `900 ${20 * dp}px system-ui, sans-serif`; bmF[3] = `800 ${11 * dp}px system-ui, sans-serif`;
  }
  const px = F[CX], pz = F[CZ];
  if (abs(px - bmCx) > 250 || abs(pz - bmCz) > 250) {
    bmCx = px; bmCz = pz; bmIsl = islesNear(px - BMR - 400, pz - BMR - 400, px + BMR + 400, pz + BMR + 400);
    bmIslL = bmIsl.map((I) => `${num(I[0])}, ${num(I[1])}`);
  }
  bg.setTransform(1, 0, 0, 1, 0, 0); bg.fillStyle = '#062c3af2'; bg.fillRect(0, 0, S, S);
  // grid, labelled along the bottom (x) and the left (z)
  bg.lineWidth = dp; bg.strokeStyle = '#7ff3ff1f'; bg.fillStyle = '#7ff3ffa0'; bg.font = bmF[1];
  bg.textAlign = 'left'; bg.textBaseline = 'bottom';
  for (let v = ceil((px - BMR) / BMG) * BMG; v <= px + BMR; v += BMG) { const x = c + (v - px) * s; bg.beginPath(); bg.moveTo(x, 0); bg.lineTo(x, S); bg.stroke(); bg.fillText(gridLabel(0, v), x + 3 * dp, S - 3 * dp); }
  for (let v = ceil((pz - BMR) / BMG) * BMG; v <= pz + BMR; v += BMG) { const y = c + (v - pz) * s; bg.beginPath(); bg.moveTo(0, y); bg.lineTo(S, y); bg.stroke(); bg.fillText(gridLabel(1, v), 4 * dp, y - 2 * dp); }
  mapContent(bg, bmIsl, px, pz, s, c, 1.5 * dp, bmDash, bmF[0]);
  bg.font = bmF[1]; bg.fillStyle = '#e9d7a6'; bg.textAlign = 'center'; bg.textBaseline = 'top';
  for (let i = 0; i < bmIsl.length; i++) { const I = bmIsl[i]; bg.fillText(bmIslL[i], c + (I[0] - px) * s, c + (I[1] - pz + I[2] * 1.3 + 22) * s); }
  // compass letters on the edges, the title, a 200 m scale bar
  bg.font = bmF[2]; bg.textAlign = 'center'; bg.textBaseline = 'middle';
  compass(bg, 'N', c, 20 * dp, dp, '#ff6b6b'); compass(bg, 'S', c, S - 34 * dp, dp, '#e8fbff');
  compass(bg, 'E', S - 20 * dp, c, dp, '#e8fbff'); compass(bg, 'W', 56 * dp, c, dp, '#e8fbff');
  bg.font = bmF[3]; bg.textAlign = 'left'; bg.textBaseline = 'top'; bg.fillStyle = '#7ff3ff'; bg.fillText('MAP · M TO CLOSE', 12 * dp, 10 * dp);
  const bw = 200 * s, bx = S - 16 * dp - bw, by = S - 30 * dp;
  bg.fillStyle = '#e8fbff'; bg.fillRect(bx, by, bw, 2 * dp); bg.fillRect(bx, by - 4 * dp, dp, 6 * dp); bg.fillRect(bx + bw - dp, by - 4 * dp, dp, 6 * dp);
  bg.textAlign = 'center'; bg.textBaseline = 'bottom'; bg.fillText('200 m', bx + bw / 2, by - 4 * dp);
  arrow(bg, c, 1.6 * dp);
}

// ---------------------------------------------------------------- input
const key = (e, v) => {
  switch (e.code) {
    case 'KeyW': kf = v; break; case 'KeyS': kb = v; break; case 'KeyA': kl = v; break; case 'KeyD': kr = v; break;
    case 'KeyE': ku = v; break; case 'Space': kj = v; break; case 'KeyQ': kd = v; break; case 'ShiftLeft': case 'ShiftRight': ks = v; break;
    default: if (v && !e.repeat) {
      if (e.code === 'KeyH') { hud = !hud; hTot = 0; hPer = 1e9; info.textContent = ''; }
      else if (e.code === 'KeyP') mute();
      else if (e.code === 'KeyM') bmBox.hidden = !bmBox.hidden;
      else if (e.code === 'KeyN') mmBox.hidden = !mmBox.hidden;
      else if (e.code === 'Escape') ui(true);
      else if (e.code >= 'Digit1' && e.code <= 'Digit7') goPose(e.code.charCodeAt(5) - 49);
    }
  }
};
// behind the menu only the stats and mute keys work
addEventListener('keydown', (e) => {
  if (menu && e.code !== 'KeyH' && e.code !== 'KeyP') return;
  if (e.code === 'Space') e.preventDefault(); // not a click on whatever button has focus
  sound(); key(e, 1);
});
addEventListener('keyup', (e) => key(e, 0));
const release = () => { kf = kb = kl = kr = ku = kj = kd = ks = 0; tId = -1; tN = 0; };
const capture = () => { sound(); const p = canvas.requestPointerLock({ unadjustedMovement: true }); if (p && p.catch) p.catch(() => canvas.requestPointerLock()).catch(() => 0); };
canvas.addEventListener('click', capture);
addEventListener('mousemove', (e) => { if (document.pointerLockElement === canvas) { mdx += e.movementX; mdy += e.movementY; } });
addEventListener('blur', release);
const touch = (e) => {
  e.preventDefault(); sound(); tN = e.touches.length;
  let f = null, first = false; for (let i = 0; i < tN; i++) if (e.touches[i].identifier === tId) f = e.touches[i];
  if (!f) { tId = -1; if (tN) { f = e.touches[0]; tId = f.identifier; first = true; } }
  if (f) {
    // the touch axes turn with the page when it lies on its side
    const x = rot.matches ? f.clientY : f.clientX, y = rot.matches ? -f.clientX : f.clientY, s = 1100 / min(innerWidth, innerHeight);
    if (first) { tx0 = x; ty0 = y; } else { mdx += (x - tx) * s; mdy += (y - ty) * s; } // the view follows the finger at once
    tx = x; ty = y;
  }
};
for (const n of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) canvas.addEventListener(n, touch, { passive: false });

// ---------------------------------------------------------------- menu
// The scene keeps rendering (blurred by CSS) behind the menu. Esc, losing the mouse or the corner button open it.
let menu = true;
const bDive = $('d');
const ui = (m) => {
  if (dead) return;
  menu = m; body.className = m ? 'm' : document.pointerLockElement ? 'g p' : 'g';
  // focus the dive button so Enter works (delayed: it can't take focus while still hidden)
  if (m) { release(); setTimeout(() => menu && bDive.focus(), 100); } else document.activeElement.blur();
};
const go = () => {
  sound(); ui(false); bDive.textContent = 'Resume';
  // phones: go fullscreen and ask for landscape; where that is refused the CSS rotation still applies
  if (mob) document.documentElement.requestFullscreen?.()?.then(() => screen.orientation.lock('landscape')).catch(() => 0);
  if (!mob) capture();
};
bDive.onclick = go; $('o').onclick = () => ui(true);
// detail buttons: the current level is lit, the others reload the page with theirs
$('q').querySelectorAll('button').forEach((b, i) => { if (i === 2 - LV) b.className = 'on'; else b.onclick = () => { keep('abyssal', 2 - i); location.reload(); }; });
document.addEventListener('pointerlockchange', () => ui(!document.pointerLockElement));

// draw the first frame and wait for the GPU to finish it (pipelines get compiled on first use) before the reveal
// the viewpoints stand on the sea floor, wherever the density puts it
await say('Sculpting the seabed…', 0.15, 800);
for (const p of POSES) p[1] += await groundY(p[0], p[2]);
lookAt(...POSES[0]);
{
  // the chunks around the start are built before the reveal; the rest of the window streams in behind them
  const ci = floor(F[CX] / CHK), cj = floor(F[CZ] / CHK), todo = [];
  for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) todo.push([i, j]);
  todo.sort((a, b) => hypot((a[0] + 0.5) * CHK - F[CX], (a[1] + 0.5) * CHK - F[CZ]) - hypot((b[0] + 0.5) * CHK - F[CX], (b[1] + 0.5) * CHK - F[CZ]));
  for (let n = 0; n < todo.length; n++) {
    await say(n < 3 ? 'Sculpting the seabed…' : n < 6 ? 'Carving canyons…' : 'Growing kelp…', 0.15 + 0.8 * (n + 1) / todo.length, 1500);
    addChunk(await buildChunk(todo[n][0], todo[n][1]));
  }
  shS[0].cx = (ci + 0.5) * CHK; shS[0].cz = (cj + 0.5) * CHK; shadowMat(0, shS[0].cx, shS[0].cz);
}
await say('Letting the light in…', 1, 400);
render(); await Q.onSubmittedWorkDone();
blocking = false;
setTimeout(keep, 15e3, 'abyssalLoad', ''); // the load counts as survived after 15 s of frames
ui(true);
requestAnimationFrame((t) => { F[LAST] = t; requestAnimationFrame(frame); });
