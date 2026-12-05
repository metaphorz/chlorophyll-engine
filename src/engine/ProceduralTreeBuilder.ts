import * as THREE from 'three';
import { mulberry32 } from './Noise';

type Vec3 = [number, number, number];
// [u0, v0, u1, v1, turned] matching public/assets/leaves/rects.json from ~/code/games/forest
type LeafRect = [number, number, number, number, number];

export type TreeSpeciesKey = 'oak' | 'maple' | 'birch' | 'spruce';

const LEAF_RECTS: Record<TreeSpeciesKey, LeafRect[]> = {
  // LeafSet016 (Oak)
  oak: [
    [0.0425, 0.0325, 0.265, 0.46, 0],
    [0.335, 0.045, 0.5975, 0.4275, 0],
    [0.655, 0.0575, 0.9375, 0.4275, 0],
    [0.0325, 0.5575, 0.3225, 0.9475, 0],
    [0.6875, 0.565, 0.9225, 0.9475, 0],
    [0.38, 0.5675, 0.63, 0.9375, 0],
  ],
  // LeafSet010 (Maple / Beech broadleaf)
  maple: [
    [0.065, 0.045, 0.47, 0.4625, 0],
    [0.5675, 0.045, 0.9025, 0.4575, 0],
    [0.595, 0.4975, 0.9025, 0.9725, 0],
    [0.0725, 0.5, 0.4425, 0.985, 0],
  ],
  // LeafSet014 (Birch)
  birch: [
    [0.385, 0.0275, 0.6225, 0.4675, 0],
    [0.7275, 0.0475, 0.9425, 0.46, 0],
    [0.055, 0.0525, 0.2575, 0.5025, 0],
    [0.405, 0.5275, 0.6375, 0.9675, 0],
    [0.7225, 0.5325, 0.935, 0.9675, 0],
    [0.06, 0.5425, 0.3025, 0.9625, 0],
  ],
  // LeafSet019 (Evergreen Spruce / Conifer needle boughs)
  spruce: [
    [0.2825, 0.0625, 0.715, 0.2725, 1],
    [0.075, 0.3125, 0.9025, 0.6125, 1],
    [0.0375, 0.64, 0.9325, 0.9775, 1],
  ],
};

const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  norm: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
};

function perpendicular(d: Vec3): Vec3 {
  const a: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  return V.norm(V.cross(d, a));
}

function rotateAround(v: Vec3, axis: Vec3, ang: number): Vec3 {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const k = V.dot(axis, v) * (1 - c);
  const x = V.cross(axis, v);
  return [
    v[0] * c + x[0] * s + axis[0] * k,
    v[1] * c + x[1] * s + axis[1] * k,
    v[2] * c + x[2] * s + axis[2] * k,
  ];
}

interface TreeSpec {
  name: string;
  speciesKey: TreeSpeciesKey;
  speciesIndex: number;
  height: number;
  trunkFrac: number;
  trunkRad: number;
  segs: number[];
  wiggle: number[];
  photo: number[];
  taper: number;
  kids: number[];
  start: number[];
  angle: number[];
  shrink: number;
  radRatio: number;
  lenRatio: number[];
  leavesPerTwig: number;
  droop: number;
  leafSize: number;
}

interface BranchPt {
  p: Vec3;
  r: number;
}

interface BranchSeg {
  pts: BranchPt[];
  depth: number;
}

interface LeafPlacement {
  p: Vec3;
  d: Vec3;
  s: Vec3;
}

export interface CLODTreeArchetype {
  speciesKey: TreeSpeciesKey;
  speciesIndex: number;
  evergreen: boolean;
  highGeometry: THREE.BufferGeometry;
  midGeometry: THREE.BufferGeometry;
  highLeafCount: number;
  midLeafCount: number;
}

class TreeMeshAccum {
  public pos: number[] = [];
  public nrm: number[] = [];
  public uv: number[] = [];
  // aTreeAttr = (windFlex, leafRand, isLeaf 0=bark/1=leaf, localAO)
  public attr: number[] = [];
  public idx: number[] = [];

  public vert(p: Vec3, n: Vec3, u: number, v: number, wind: number, rand: number, isLeaf: number, ao: number): number {
    const id = this.pos.length / 3;
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    this.attr.push(wind, rand, isLeaf, ao);
    return id;
  }

  public tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  public toBufferGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aTreeAttr', new THREE.Float32BufferAttribute(this.attr, 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

function addTube(m: TreeMeshAccum, pts: BranchPt[], sides: number, height: number, windBase: number): void {
  if (pts.length < 2) return;
  let t = perpendicular(V.norm(V.sub(pts[1].p, pts[0].p)));
  let prev: number[] | null = null;
  let distAlong = 0;

  for (let s = 0; s < pts.length; s++) {
    if (s > 0) distAlong += V.len(V.sub(pts[s].p, pts[s - 1].p));
    const a = pts[Math.max(0, s - 1)].p;
    const b = pts[Math.min(pts.length - 1, s + 1)].p;
    const d = V.norm(V.sub(b, a));
    t = V.norm(V.sub(t, V.mul(d, V.dot(t, d))));
    const bt = V.cross(d, t);
    const ring: number[] = [];
    for (let k = 0; k <= sides; k++) {
      const ang = (k / sides) * Math.PI * 2;
      const n = V.add(V.mul(t, Math.cos(ang)), V.mul(bt, Math.sin(ang)));
      const p = V.add(pts[s].p, V.mul(n, pts[s].r));
      const h = Math.max(0, p[1]) / height;
      const ao = 0.45 + 0.55 * Math.min(1, h * 4.5);
      // Metric bark UV so photographic bark plates have consistent physical size
      ring.push(m.vert(p, n, (k / sides) * 2.0, distAlong * 0.55, windBase + h * h, 0.5, 0.0, ao));
    }
    if (prev) {
      for (let k = 0; k < sides; k++) {
        m.tri(prev[k], ring[k], ring[k + 1]);
        m.tri(prev[k], ring[k + 1], prev[k + 1]);
      }
    }
    prev = ring;
  }
}

function growBroadleafSkeleton(spec: TreeSpec, rng: () => number): { branches: BranchSeg[]; leaves: LeafPlacement[] } {
  const branches: BranchSeg[] = [];
  const leaves: LeafPlacement[] = [];
  const up: Vec3 = [0, 1, 0];

  function grow(p: Vec3, dir: Vec3, len: number, rad: number, depth: number): void {
    const segs = spec.segs[depth];
    const pts: BranchPt[] = [{ p, r: rad }];
    let d = dir;
    let q = p;
    for (let i = 1; i <= segs; i++) {
      const wig = spec.wiggle[depth];
      d = V.norm(
        V.add(
          V.add(d, [(rng() - 0.5) * wig, (rng() - 0.5) * wig, (rng() - 0.5) * wig]),
          V.mul(up, spec.photo[depth])
        )
      );
      q = V.add(q, V.mul(d, len / segs));
      pts.push({ p: q, r: rad * (1 - (i / segs) * spec.taper) });
    }
    branches.push({ pts, depth });

    if (depth < spec.kids.length) {
      const count = spec.kids[depth];
      for (let k = 0; k < count; k++) {
        const t = spec.start[depth] + ((1 - spec.start[depth]) * (k + rng())) / count;
        const f = t * segs;
        const si = Math.min(segs - 1, Math.floor(f));
        const at = V.lerp(pts[si].p, pts[si + 1].p, f - si);
        const axis = V.norm(V.sub(pts[si + 1].p, pts[si].p));
        const roll = k * 2.39996 + rng() * 0.85;
        const kick = rotateAround(perpendicular(axis), axis, roll);
        const spread = spec.angle[depth] * (0.76 + rng() * 0.48);
        const cd = V.norm(V.add(V.mul(axis, Math.cos(spread)), V.mul(kick, Math.sin(spread))));
        const tipShrink = 1 - t * spec.shrink;
        const r = rad * (1 - t * spec.taper) * spec.radRatio;
        grow(at, cd, len * spec.lenRatio[depth] * tipShrink * (0.82 + rng() * 0.36), r, depth + 1);
      }
    } else {
      for (let n = 0; n < spec.leavesPerTwig; n++) {
        const t = rng();
        const f = t * segs;
        const si = Math.min(segs - 1, Math.floor(f));
        const at = V.lerp(pts[si].p, pts[si + 1].p, f - si);
        const axis = V.norm(V.sub(pts[si + 1].p, pts[si].p));
        const roll = rng() * Math.PI * 2;
        const kick = rotateAround(perpendicular(axis), axis, roll);
        const ld = V.norm(V.add(V.add(V.mul(axis, 0.55), V.mul(kick, 0.80)), [0, -spec.droop, 0]));
        const s = V.norm(V.cross(ld, rotateAround(up, ld, rng() * 1.6 - 0.8)));
        leaves.push({ p: V.add(at, V.mul(kick, 0.05)), d: ld, s });
      }
    }
  }

  grow(
    [0, -0.35, 0],
    V.norm([(rng() - 0.5) * 0.08, 1, (rng() - 0.5) * 0.08]),
    spec.height * spec.trunkFrac,
    spec.trunkRad,
    0
  );
  return { branches, leaves };
}

/**
 * Emits a real photographic leaf card cut from ambientCG LeafSet sheets using exact rects.json UVs
 * (preserving real aspect ratio and stem-to-tip orientation, just like ~/code/games/forest!).
 */
function addPhotoLeafCard(
  m: TreeMeshAccum,
  l: LeafPlacement,
  size: number,
  rects: LeafRect[],
  crownCenter: Vec3,
  crownRadius: number,
  height: number,
  rng: () => number
): void {
  const fn = V.norm(V.cross(l.d, l.s));
  const outward = V.norm(V.sub(l.p, crownCenter));

  // Blend outward crown normal (68%) + leaf plane normal (32%) + per-leaf hash scatter
  const h = (k: number) => {
    const s = Math.sin(l.p[0] * 12.9898 + l.p[1] * 78.233 + l.p[2] * 37.719 + k) * 43758.5453;
    return s - Math.floor(s) - 0.5;
  };
  const n = V.norm(V.add(V.add(V.mul(fn, 0.32), V.mul(outward, 0.68)), V.mul([h(0), h(1.7), h(3.1)], 0.65)));

  const depth = Math.min(1, V.len(V.sub(l.p, crownCenter)) / crownRadius);
  const lift = Math.min(1, Math.max(0, ((l.p[1] - crownCenter[1]) / crownRadius) * 0.5 + 0.5));
  const ao = 0.22 + 0.50 * depth * depth + 0.28 * lift;
  const wind = 0.38 + 0.62 * Math.min(1, l.p[1] / height);
  const rand = rng();

  const [u0, v0, u1, v1, turned] = rects[Math.floor(rng() * rects.length)];
  const longSpan = turned ? u1 - u0 : v1 - v0;
  const wideSpan = turned ? v1 - v0 : u1 - u0;

  const length = size * (0.85 + rng() * 0.35);
  const halfW = V.mul(l.s, (length * wideSpan) / longSpan * 0.5);
  const end = V.add(l.p, V.mul(l.d, length));
  const corners = [V.sub(l.p, halfW), V.add(l.p, halfW), V.add(end, halfW), V.sub(end, halfW)];

  // With flipY = false on the WebP texture: v=0 is image top (leaf tip), v=1 is bottom (stem)
  const uv = turned
    ? [
        [u0, v1],
        [u0, v0],
        [u1, v0],
        [u1, v1],
      ]
    : [
        [u0, v1],
        [u1, v1],
        [u1, v0],
        [u0, v0],
      ];

  const a = m.vert(corners[0], n, uv[0][0], uv[0][1], wind, rand, 1.0, ao);
  const b = m.vert(corners[1], n, uv[1][0], uv[1][1], wind, rand, 1.0, ao);
  const c = m.vert(corners[2], n, uv[2][0], uv[2][1], wind, rand, 1.0, ao);
  const d = m.vert(corners[3], n, uv[3][0], uv[3][1], wind, rand, 1.0, ao);
  m.tri(a, b, c);
  m.tri(a, c, d);
}

function buildArchetype(spec: TreeSpec, seed: number): CLODTreeArchetype {
  const rng = mulberry32(seed);
  const { branches, leaves } = growBroadleafSkeleton(spec, rng);
  const rects = LEAF_RECTS[spec.speciesKey];

  let c: Vec3 = [0, 0, 0];
  for (const l of leaves) c = V.add(c, l.p);
  c = V.mul(c, 1 / Math.max(1, leaves.length));
  let r = 0.1;
  for (const l of leaves) r = Math.max(r, V.len(V.sub(l.p, c)));

  const shuffled = leaves.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }

  const buildTier = (everyLeaf: number, maxBranchDepth: number, sides: number[], leafScale: number) => {
    const m = new TreeMeshAccum();
    for (const br of branches) {
      if (br.depth > maxBranchDepth) continue;
      addTube(m, br.pts, sides[Math.min(br.depth, sides.length - 1)], spec.height, br.depth * 0.14);
    }
    const count = Math.floor(shuffled.length / everyLeaf);
    for (let i = 0; i < count; i++) {
      addPhotoLeafCard(m, shuffled[i], spec.leafSize * leafScale, rects, c, r, spec.height, rng);
    }
    return { geom: m.toBufferGeometry(), leafCount: count };
  };

  // High CLOD: full 4-depth skeleton + ~2,400–3,000 crisp individual photographic leaves!
  const hi = buildTier(1, 3, [8, 5, 4, 3], 1.0);
  // Mid CLOD: primary & secondary boughs + ~550 larger overlapping photographic leaf cards
  const mid = buildTier(5, 1, [5, 3], 2.05);

  return {
    speciesKey: spec.speciesKey,
    speciesIndex: spec.speciesIndex,
    evergreen: false,
    highGeometry: hi.geom,
    midGeometry: mid.geom,
    highLeafCount: hi.leafCount,
    midLeafCount: mid.leafCount,
  };
}

/**
 * Generates an evergreen conifer (Spruce / Pine) with whorled tiered drooping boughs
 * and photographic needle-sprig cutouts (LeafSet019) that stay emerald through Autumn
 * and catch winter snow caps!
 */
function buildSpruceArchetype(seed: number): CLODTreeArchetype {
  const rng = mulberry32(seed);
  const H = 22.0;
  const trunkRad = 0.32;
  const spread = 4.2;
  const branches: BranchSeg[] = [];
  const leaves: LeafPlacement[] = [];

  // Tall tapering central conifer spire trunk rising to a fine apical leader tip
  const trunk: BranchPt[] = [];
  for (let i = 0; i <= 12; i++) {
    const f = i / 12;
    trunk.push({
      p: [(rng() - 0.5) * 0.07 * (1 - f * 0.7), -0.35 + H * 1.04 * f, (rng() - 0.5) * 0.07 * (1 - f * 0.7)],
      r: trunkRad * Math.pow(Math.max(0, 1 - f * 0.98), 1.2) + 0.008,
    });
  }
  branches.push({ pts: trunk, depth: 0 });

  const addSprigs = (p: Vec3, axis: Vec3, count: number, reach: number, upwardBias = -0.24) => {
    for (let n = 0; n < count; n++) {
      const t = rng();
      const roll = rng() * Math.PI * 2;
      const kick = rotateAround(perpendicular(axis), axis, roll);
      const at = V.add(p, V.mul(axis, t * reach));
      const ld = V.norm(V.add(V.add(V.mul(axis, 0.74), V.mul(kick, 0.48)), [0, upwardBias, 0]));
      const side = V.norm(V.cross(ld, [kick[1], kick[2], kick[0]]));
      leaves.push({ p: at, d: ld, s: side });
    }
  };

  // Tiered conical whorls rising from 14% height and tapering sharply to a pointed steeple
  for (let y = H * 0.14; y < H * 0.96; y += 0.54 + rng() * 0.30) {
    const frac = Math.min(1, (y - H * 0.14) / (H * 0.84));
    const whorl = frac > 0.8 ? 4 : 4 + Math.floor(rng() * 3);
    const blen = Math.pow(Math.max(0, 1 - frac), 1.18) * spread * (0.84 + rng() * 0.28) + 0.05;
    for (let k = 0; k < whorl; k++) {
      const a = (k / whorl) * Math.PI * 2 + rng() * 0.85;
      const dirH: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      // Lower boughs droop gently; upper whorls sweep steeply upward into a narrow spire
      const down = -0.22 - (1 - frac) * 0.34 + frac * 1.22;
      const pts: BranchPt[] = [];
      let p: Vec3 = [dirH[0] * 0.03, y, dirH[2] * 0.03];
      let d = V.norm([dirH[0], down, dirH[2]]);
      const rad = trunkRad * 0.12 * (1 - frac * 0.78);
      for (let s = 0; s <= 4; s++) {
        pts.push({ p, r: rad * (1 - s / 5) + 0.006 });
        d = V.norm(V.add(d, [0, -0.07 + s * 0.055 + frac * 0.05, 0]));
        p = V.add(p, V.mul(d, blen / 4));
      }
      branches.push({ pts, depth: 1 });

      const side = V.norm(V.cross(d, [0, 1, 0]));
      const twigBias = -0.24 + frac * 0.55;
      for (let s = 1; s <= 4; s++) {
        const at = pts[s].p;
        const lateral = blen * 0.45 * (1 - s / 5.5);
        for (const sgn of [-1, 1]) {
          const tw = V.norm(V.add(V.mul(side, sgn), V.mul(d, 0.80)));
          const tipPt = V.add(V.add(at, V.mul(tw, lateral)), [0, -lateral * 0.18, 0]);
          branches.push({ pts: [{ p: at, r: 0.012 }, { p: tipPt, r: 0.003 }], depth: 2 });
          addSprigs(at, tw, frac > 0.75 ? 2 : 4, Math.max(0.08, lateral), twigBias);
        }
        addSprigs(at, d, frac > 0.75 ? 1 : 2, Math.max(0.08, blen * 0.26), twigBias);
      }
    }
  }

  // Pointed apical leader spire at the very top (y = 92%..105% H) so spruces NEVER look flat-topped!
  for (let i = 0; i < 24; i++) {
    const f = i / 23;
    const ay = H * (0.91 + f * 0.14);
    const a = i * 2.39996 + rng() * 0.4;
    const outward = 0.24 * (1 - f);
    const ld = V.norm([Math.cos(a) * outward, 1.0, Math.sin(a) * outward]);
    const side = V.norm(V.cross(ld, [Math.sin(a), 0, -Math.cos(a)]));
    leaves.push({
      p: [Math.cos(a) * 0.05 * (1 - f), ay, Math.sin(a) * 0.05 * (1 - f)],
      d: ld,
      s: side,
    });
  }

  let c: Vec3 = [0, 0, 0];
  for (const l of leaves) c = V.add(c, l.p);
  c = V.mul(c, 1 / Math.max(1, leaves.length));
  let r = 0.1;
  for (const l of leaves) r = Math.max(r, V.len(V.sub(l.p, c)));

  const shuffled = leaves.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }

  const rects = LEAF_RECTS.spruce;
  const buildTier = (everyLeaf: number, maxBranchDepth: number, sides: number[], leafScale: number) => {
    const m = new TreeMeshAccum();
    for (const br of branches) {
      if (br.depth > maxBranchDepth) continue;
      addTube(m, br.pts, sides[Math.min(br.depth, sides.length - 1)], H, br.depth * 0.10);
    }
    const count = Math.floor(shuffled.length / everyLeaf);
    for (let i = 0; i < count; i++) {
      const leaf = shuffled[i];
      // Taper needle-sprig card size smoothly down toward the spire tip so silhouettes stay razor-pointed!
      const yFrac = Math.min(1, Math.max(0, leaf.p[1] / (H * 1.04)));
      const tipTaper = 1.06 - Math.pow(yFrac, 1.35) * 0.78;
      // Also cap Mid-LOD card magnification near the narrow apex so distant spruces keep sharp spires
      const apexScale = leafScale > 1.2 ? 1.0 + (leafScale - 1.0) * (1.0 - yFrac * 0.65) : leafScale;
      addPhotoLeafCard(m, leaf, 0.94 * tipTaper * apexScale, rects, c, r, H, rng);
    }
    return { geom: m.toBufferGeometry(), leafCount: count };
  };

  const hi = buildTier(1, 2, [7, 4, 3], 1.0);
  const mid = buildTier(4, 1, [5, 3], 1.95);

  return {
    speciesKey: 'spruce',
    speciesIndex: 4,
    evergreen: true,
    highGeometry: hi.geom,
    midGeometry: mid.geom,
    highLeafCount: hi.leafCount,
    midLeafCount: mid.leafCount,
  };
}

/**
 * Generates 3 recursive 4-depth broadleaf deciduous tree archetypes (Oak, Maple/Beech, Birch)
 * with exact photographic leaf cutouts for Chlorophyll's close-up CLOD tile streaming.
 */
export function buildBroadleafArchetypes(): CLODTreeArchetype[] {
  const oakSpec: TreeSpec = {
    name: 'Oak',
    speciesKey: 'oak',
    speciesIndex: 0,
    height: 18.0,
    trunkFrac: 0.42,
    trunkRad: 0.44,
    segs: [6, 5, 4, 2],
    wiggle: [0.14, 0.32, 0.42, 0.48],
    photo: [0.03, 0.09, 0.14, 0.18],
    taper: 0.62,
    kids: [9, 5, 4],
    start: [0.35, 0.20, 0.15],
    angle: [0.92, 0.72, 0.68],
    shrink: 0.42,
    radRatio: 0.60,
    lenRatio: [0.94, 0.60, 0.50],
    leavesPerTwig: 30,
    droop: 0.20,
    leafSize: 0.52,
  };

  const mapleSpec: TreeSpec = {
    name: 'Maple/Beech',
    speciesKey: 'maple',
    speciesIndex: 1,
    height: 19.2,
    trunkFrac: 0.46,
    trunkRad: 0.38,
    segs: [6, 5, 4, 2],
    wiggle: [0.11, 0.28, 0.38, 0.45],
    photo: [0.04, 0.11, 0.12, 0.14],
    taper: 0.65,
    kids: [9, 5, 4],
    start: [0.32, 0.18, 0.15],
    angle: [0.78, 0.68, 0.66],
    shrink: 0.45,
    radRatio: 0.56,
    lenRatio: [0.85, 0.58, 0.48],
    leavesPerTwig: 28,
    droop: 0.24,
    leafSize: 0.54,
  };

  const birchSpec: TreeSpec = {
    name: 'Birch',
    speciesKey: 'birch',
    speciesIndex: 2,
    height: 16.8,
    trunkFrac: 0.65,
    trunkRad: 0.22,
    segs: [7, 4, 3, 2],
    wiggle: [0.09, 0.30, 0.40, 0.45],
    photo: [0.03, 0.07, -0.05, -0.10],
    taper: 0.74,
    kids: [11, 5, 3],
    start: [0.28, 0.20, 0.15],
    angle: [0.58, 0.58, 0.62],
    shrink: 0.56,
    radRatio: 0.48,
    lenRatio: [0.62, 0.54, 0.46],
    leavesPerTwig: 26,
    droop: 0.42,
    leafSize: 0.46,
  };

  // Understory forest-edge shrub/bush (matches ~/code/games/forest's lush treeline base!)
  const bushSpec: TreeSpec = {
    name: 'Bush',
    speciesKey: 'oak',
    speciesIndex: 3,
    height: 2.8,
    trunkFrac: 0.38,
    trunkRad: 0.06,
    segs: [3, 3, 2],
    wiggle: [0.42, 0.52, 0.62],
    photo: [0.12, 0.14, 0.16],
    taper: 0.72,
    kids: [9, 5],
    start: [0.10, 0.22],
    angle: [0.88, 0.85],
    shrink: 0.28,
    radRatio: 0.60,
    lenRatio: [1.18, 0.58],
    leavesPerTwig: 28,
    droop: 0.12,
    leafSize: 0.30,
  };

  return [
    buildArchetype(oakSpec, 1109),
    buildArchetype(mapleSpec, 2311),
    buildArchetype(birchSpec, 3719),
    buildArchetype(bushSpec, 7103),
    buildSpruceArchetype(5903),
  ];
}
