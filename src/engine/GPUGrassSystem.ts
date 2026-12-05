import * as THREE from 'three';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { WORLD_SIZE } from './EngineConfig';

interface GrassRingConfig {
  name: string;
  segments: number;
  bladesPerTuft: number;
  tileSize: number;
  gridTiles: number;
  baseTuftsPerTile: number;
  minDist: number;
  maxDist: number;
  widthMin: number;
  widthMax: number;
}

const MAX_DENSITY_MULT = 3.0;

/**
 * Builds a natural 3-blade diverging grass tuft geometry (3 slender multi-segment blades
 * per GPU instance, each with distinct local root offset, yaw angle, height/arch seed)
 * plus blade-major instance IDs so O(1) density scaling (`0.25x .. 3.0x`) reaches
 * 1.36M blades at default 1.0x and up to 4.08M live arched 3D blades at 3.0x!
 */
function createGrassTuftGeometry(
  segments: number,
  bladesPerTuft: number,
  maxInstanceCount: number
): THREE.InstancedBufferGeometry {
  const positions: number[] = [];
  const along: number[] = [];
  const side: number[] = [];
  // aSubBlade = (localOffsetX, localOffsetZ, yawOffsetRad, heightAndArchSeed)
  const subBlade: number[] = [];
  const indices: number[] = [];

  const tuftSpecs: [number, number, number, number][] = [
    [0.0, 0.0, 0.0, 0.52],
    [0.075, -0.055, 2.094, 0.84],
    [-0.068, 0.062, 4.188, 0.24],
  ];

  for (let b = 0; b < bladesPerTuft; b++) {
    const [ox, oz, yawOff, seed] = tuftSpecs[b % tuftSpecs.length];
    const baseV = positions.length / 3;

    for (let s = 0; s < segments; s++) {
      const t = s / segments;
      positions.push(-0.5, t, 0, 0.5, t, 0);
      along.push(t, t);
      side.push(-1, 1);
      subBlade.push(ox, oz, yawOff, seed, ox, oz, yawOff, seed);
    }
    // Sharp pointed apex tip
    positions.push(0, 1, 0);
    along.push(1);
    side.push(0);
    subBlade.push(ox, oz, yawOff, seed);

    for (let s = 0; s < segments - 1; s++) {
      const r0 = baseV + s * 2;
      const r1 = r0 + 2;
      indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
    }
    const topBase = baseV + (segments - 1) * 2;
    const tipIdx = baseV + segments * 2;
    indices.push(topBase, topBase + 1, tipIdx);
  }

  const instIds = new Float32Array(maxInstanceCount);
  for (let i = 0; i < maxInstanceCount; i++) instIds[i] = i;

  const geom = new THREE.InstancedBufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  geom.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  geom.setAttribute('aSubBlade', new THREE.Float32BufferAttribute(subBlade, 4));
  geom.setAttribute('aBladeIdx', new THREE.InstancedBufferAttribute(instIds, 1));
  geom.setIndex(indices);
  geom.instanceCount = maxInstanceCount;
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 80, 0), 5000);
  return geom;
}

/**
 * GPU-Procedural Multi-Ring Grass & Wildflower Meadow System.
 *
 * Matches ~/code/games/forest's dense velvety meadow carpet (~150-200+ blades/m² up close,
 * scaling cleanly out to 230m with distance-adaptive width `1 + d * 0.048`) while sampling
 * Chlorophyll Engine's 3D Voxel GI & Canopy Light Filtering volume.
 *
 * Live Grass Density slider (`0.25x .. 3.0x`) scales from 340k up to 4.08M live 3D blades
 * in O(1) with zero CPU overhead so users can push right to their GPU's sweet spot.
 */
export class GPUGrassSystem {
  public readonly group = new THREE.Group();
  private readonly rings: {
    mesh: THREE.Mesh;
    geom: THREE.InstancedBufferGeometry;
    mat: THREE.ShaderMaterial;
    cfg: GrassRingConfig;
    totalTiles: number;
  }[] = [];

  public activeBladeCount = 0;

  constructor(shared: SharedEngineUniforms, terrainDataTex: THREE.DataTexture, terrainTexRes: number) {
    const configs: GrassRingConfig[] = [
      // Ring 0 (Ultra-dense foreground: 6x6 tiles of 10m; 1.0x = 518k blades = 144 blades/m², 3.0x = 1.55M blades = 432/m²!)
      {
        name: 'near',
        segments: 4,
        bladesPerTuft: 3,
        tileSize: 10.0,
        gridTiles: 6,
        baseTuftsPerTile: 4800,
        minDist: 0.0,
        maxDist: 33.0,
        widthMin: 0.009,
        widthMax: 0.0155,
      },
      // Ring 1 (Mid lush meadow: 10x10 tiles of 18m; 1.0x = 540k blades, 3.0x = 1.62M blades!)
      {
        name: 'mid',
        segments: 3,
        bladesPerTuft: 3,
        tileSize: 18.0,
        gridTiles: 10,
        baseTuftsPerTile: 1800,
        minDist: 24.0,
        maxDist: 98.0,
        widthMin: 0.012,
        widthMax: 0.020,
      },
      // Ring 2 (Far hillside meadow blend: 12x12 tiles of 36m; 1.0x = 302k blades, 3.0x = 907k blades!)
      {
        name: 'far',
        segments: 2,
        bladesPerTuft: 3,
        tileSize: 36.0,
        gridTiles: 12,
        baseTuftsPerTile: 700,
        minDist: 84.0,
        maxDist: 235.0,
        widthMin: 0.018,
        widthMax: 0.030,
      },
    ];

    for (const cfg of configs) {
      const totalTiles = cfg.gridTiles * cfg.gridTiles;
      const maxTuftsPerTile = Math.ceil(cfg.baseTuftsPerTile * MAX_DENSITY_MULT);
      const maxInstanceCount = totalTiles * maxTuftsPerTile;
      const geom = createGrassTuftGeometry(cfg.segments, cfg.bladesPerTuft, maxInstanceCount);

      const mat = new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        uniforms: {
          ...shared,
          uTerrainTex: { value: terrainDataTex },
          uTerrainTexRes: { value: terrainTexRes },
          uWorldSize: { value: WORLD_SIZE },
          uGrassAnchor: { value: new THREE.Vector2(0, 0) },
          uTileSizeG: { value: cfg.tileSize },
          uGridTiles: { value: cfg.gridTiles },
          uTotalTiles: { value: totalTiles },
          uActiveTuftsPerTile: { value: cfg.baseTuftsPerTile },
          uMinDist: { value: cfg.minDist },
          uMaxDist: { value: cfg.maxDist },
          uWidthRange: { value: new THREE.Vector2(cfg.widthMin, cfg.widthMax) },
        },
        vertexShader: /* glsl */ `
          precision highp float;

          attribute float aAlong;
          attribute float aSide;
          attribute vec4 aSubBlade; // (ox, oz, yawOff, subSeed)
          attribute float aBladeIdx;

          uniform sampler2D uTerrainTex;
          uniform float uTerrainTexRes;
          uniform float uWorldSize;
          uniform float uWorldHalf;
          uniform float uTime;
          uniform float uWindStrength;
          uniform float uSeason;
          uniform vec2 uGrassAnchor;
          uniform float uTileSizeG;
          uniform float uGridTiles;
          uniform float uTotalTiles;
          uniform float uActiveTuftsPerTile;
          uniform float uMinDist;
          uniform float uMaxDist;
          uniform vec2 uWidthRange;

          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying float vAlong;
          varying vec3 vTone;
          varying float vFlower;

          vec4 hash43(vec3 p3) {
            vec4 p4 = fract(p3.xyzx * vec4(0.1031, 0.1030, 0.0973, 0.1099));
            p4 += dot(p4, p4.wzxy + 33.33);
            return fract((p4.xxyz + p4.yzzw) * p4.zywx);
          }

          float hash21v(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }

          float vnoise2v(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash21v(i), hash21v(i + vec2(1.0, 0.0)), u.x),
              mix(hash21v(i + vec2(0.0, 1.0)), hash21v(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }

          float fbm2v(vec2 p) {
            float s = 0.0;
            float a = 0.5;
            for (int i = 0; i < 3; i++) {
              s += a * vnoise2v(p);
              p = p * 2.03 + vec2(17.1, -9.7);
              a *= 0.5;
            }
            return s;
          }

          vec4 sampleTerrainGPU(vec2 xz) {
            vec2 uv = (xz + uWorldHalf) / uWorldSize;
            uv = uv * ((uTerrainTexRes - 1.0) / uTerrainTexRes) + 0.5 / uTerrainTexRes;
            return texture2D(uTerrainTex, clamp(uv, 0.0, 1.0));
          }

          void main() {
            float tuftId = floor(aBladeIdx / uTotalTiles);
            float tileLinear = aBladeIdx - tuftId * uTotalTiles;
            float localTZ = floor(tileLinear / uGridTiles);
            float localTX = tileLinear - localTZ * uGridTiles;

            float halfGrid = floor(uGridTiles * 0.5);
            float tileX = uGrassAnchor.x + (localTX - halfGrid);
            float tileZ = uGrassAnchor.y + (localTZ - halfGrid);

            vec3 seedA = vec3(tileX * 1.13 + 31.7, tileZ * 1.37 - 19.3, tuftId * 0.731);
            vec4 rA = hash43(seedA);
            vec4 rB = hash43(seedA + vec3(17.4, -43.2, 11.9));

            // Per-blade root offset spreads the 3 blades inside each natural tuft
            float spreadScale = 1.0 + uMinDist * 0.035;
            float px = (tileX + rA.x) * uTileSizeG + aSubBlade.x * spreadScale;
            float pz = (tileZ + rA.y) * uTileSizeG + aSubBlade.y * spreadScale;
            vec2 xz = vec2(px, pz);

            float camDist = distance(xz, cameraPosition.xz);
            float tuftFrac = tuftId / max(1.0, uActiveTuftsPerTile);

            float fadeIn = uMinDist <= 0.1 ? 1.0 : smoothstep(uMinDist, uMinDist + 9.0, camDist);
            float fadeOut = 1.0 - smoothstep(uMaxDist * 0.72, uMaxDist, camDist);
            float ringKeep = fadeIn * fadeOut;

            if (abs(px) > uWorldHalf - 20.0 || abs(pz) > uWorldHalf - 20.0 || camDist > uMaxDist || tuftFrac > ringKeep) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }

            vec4 tSample = sampleTerrainGPU(xz);
            float groundH = tSample.r;
            float forest = tSample.g;
            float meadowTint = tSample.b;
            float suppress = tSample.a;

            float mask = (1.0 - smoothstep(0.38, 0.86, forest)) * (1.0 - smoothstep(0.18, 0.48, suppress));
            if (rA.z > mask) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }

            float subSeed = aSubBlade.w;
            float rh = fract(rA.w + subSeed * 0.67);
            float ry = rB.x;
            float rb = fract(rB.y + subSeed * 0.41);
            float rw = fract(rB.z + subSeed * 0.53);
            float rf = rB.w;

            float autumn = clamp(uSeason, 0.0, 1.0);
            float winter = clamp(uSeason - 1.0, 0.0, 1.0);

            float patchN = fbm2v(xz * 0.022);
            float medN = fbm2v(xz * 0.16);
            float tallness = mix(0.62, 1.24, smoothstep(0.20, 0.62, patchN));
            // In winter, dormant meadow stalks thin out & sink beneath the snowpack (only scattered frosted tufts poke through!)
            if (winter > 0.15 && fract(rA.w * 13.7 + subSeed * 5.3) < smoothstep(0.15, 0.95, winter) * 0.72) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }
            float H = (0.56 + rh * 0.72) * tallness * mix(1.0, 0.68, forest) * mix(1.0, 0.34, winter);
            H *= (1.0 - smoothstep(uMaxDist * 0.80, uMaxDist, camDist));

            // Match ~/code/games/forest's smooth distance width growth (1 + d * 0.052) for unbroken meadow density!
            float W = mix(uWidthRange.x, uWidthRange.y, rw) * (1.0 + camDist * 0.052);

            float yaw = ry * 6.2831853 + aSubBlade.z;
            vec2 facing = vec2(cos(yaw), sin(yaw));
            vec3 side3 = vec3(-facing.y, 0.0, facing.x);
            vec3 forward = vec3(facing.x, 0.0, facing.y);

            float wave = sin(px * 0.21 + pz * 0.13 + uTime * 1.8) + 0.55 * sin(px * 0.53 - pz * 0.31 + uTime * 2.7 + rh * 2.0);
            float gust = fbm2v(xz * 0.032 + vec2(uTime * 0.16, uTime * 0.09));
            float push = (wave * 0.24 + 0.28) * uWindStrength * (0.35 + gust * 1.28);

            float bendStatic = 0.20 + rb * 0.50;
            float tAlong = aAlong;
            float lean = tAlong * tAlong;

            vec3 windDir = vec3(0.82, 0.0, 0.57);
            vec3 bent = forward * (lean * H * bendStatic) + windDir * (lean * H * push);
            float width = W * (1.0 - pow(tAlong, 1.58));

            vec3 base = vec3(px, groundH - 0.05, pz);
            vec3 world = base + vec3(0.0, tAlong * H * (1.0 - 0.28 * bendStatic * lean), 0.0) + bent + side3 * (width * aSide);

            vec3 bladeN = normalize(cross(side3, vec3(0.0, 1.0, 0.0) + forward * (2.0 * tAlong * bendStatic)));
            vWorldNormal = normalize(bladeN * 0.38 + vec3(0.0, 0.92, 0.0));
            vWorldPos = world;
            vAlong = tAlong;

            float sunWarmth = smoothstep(0.26, 0.70, patchN + (medN - 0.5) * 0.36 + (rb - 0.5) * 0.18);
            vec3 lushGreen = vec3(0.095, 0.225, 0.034);
            vec3 sunlitOlive = vec3(0.245, 0.365, 0.062);
            vec3 warmGolden = vec3(0.42, 0.34, 0.075);
            vec3 autumnWheat = vec3(0.48, 0.31, 0.075);
            vec3 winterStraw = vec3(0.56, 0.52, 0.44);
            vec3 c = mix(lushGreen, sunlitOlive, clamp(meadowTint * 0.52 + sunWarmth * 0.56, 0.0, 1.0));
            c = mix(c, warmGolden, smoothstep(0.58, 0.92, sunWarmth) * 0.58);
            c = mix(c, autumnWheat * (0.85 + 0.35 * sunWarmth), clamp(autumn * 0.92, 0.0, 0.92));
            c = mix(c, winterStraw, winter * 0.85);
            vTone = c * (0.76 + 0.48 * rw);

            // Delicate natural meadow florets & wildflower buds on slender tapered stalks (none in winter)
            vFlower = 0.0;
            float flowerChance = mix(0.972, 0.990, autumn);
            if (winter < 0.08 && aSubBlade.z < 0.1 && rf > flowerChance && forest < 0.24 && camDist < 110.0) {
              vFlower = fract(rf * 731.0) + 0.02;
            }

            gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          precision highp sampler3D;

          ${SHARED_GLSL_HELPERS}

          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying float vAlong;
          varying vec3 vTone;
          varying float vFlower;

          void main() {
            vec3 N = normalize(vWorldNormal);
            vec3 V = normalize(cameraPosition - vWorldPos);
            vec3 L = uSunDir;

            float winter = clamp(uSeason - 1.0, 0.0, 1.0);
            vec3 albedo = mix(vTone * 0.20, vTone * 1.18, smoothstep(0.0, 0.72, vAlong));
            // Hoarfrost tips & snow-coated bases on emergent winter grass stalks
            float frost = smoothstep(0.18, 0.92, winter) * (smoothstep(0.65, 1.0, vAlong) * 0.65 + smoothstep(0.32, 0.0, vAlong) * 0.75);
            albedo = mix(albedo, vec3(0.88, 0.92, 0.97), clamp(frost, 0.0, 0.85));

            if (vFlower > 0.0 && vAlong > 0.78) {
              // Soft botanical wildflower floret tips smoothly blending from stem into natural petal hues
              float tipBlend = smoothstep(0.78, 0.92, vAlong);
              vec3 softDaisy = vec3(0.86, 0.84, 0.72);
              vec3 softButtercup = vec3(0.82, 0.64, 0.12);
              vec3 softClover = vec3(0.60, 0.48, 0.70);
              vec3 petalCol = vFlower < 0.52 ? softDaisy : (vFlower < 0.84 ? softButtercup : softClover);
              albedo = mix(albedo, petalCol, tipBlend);
            }

            vec4 gi = sampleVoxelGI(vWorldPos, vec3(0.0, 1.0, 0.0));
            float cloudShadow = sampleCloudShadow(vWorldPos);
            float sunVis = gi.a * cloudShadow;
            float ao = 0.34 + 0.66 * smoothstep(0.0, 0.76, vAlong);

            float ndotl = max(dot(N, L) * 0.85 + 0.15, 0.0);
            vec3 col = albedo * uSunColor * ndotl * sunVis * 1.48;

            float back = pow(clamp(dot(-V, L), 0.0, 1.0), 3.0) * 1.18 + 0.10;
            col += albedo * vec3(1.22, 1.12, 0.42) * uSunColor * back * sunVis * vAlong * 0.42;

            vec3 H = normalize(L + V);
            float sheen = pow(max(dot(N, H), 0.0), 42.0) * vAlong * sunVis * 0.22;
            col += uSunColor * sheen;

            vec3 skyAmb = mix(vec3(0.06, 0.11, 0.03), uSkyHorizon * 0.32 + uSkyZenith * 0.18, 0.62) * ao * gi.a;
            col += albedo * (skyAmb + gi.rgb * uGIIntensity * 0.85 * ao);

            if (abs(uDebugMode - 3.0) < 0.1) col = gi.rgb * uGIIntensity * 1.4 * ao;
            else if (abs(uDebugMode - 4.0) < 0.1) col = vec3(0.24, 0.86, 0.44) * (0.25 + 0.75 * vAlong);

            col = applyAerialPerspective(col, vWorldPos, cameraPosition);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.rings.push({ mesh, geom, mat, cfg, totalTiles });
    }

    this.setDensity(1.0);
  }

  /**
   * Scales live GPU grass blade count across all 3 rings in O(1) (0.25x..3.0x -> 340k..4.08M blades!).
   */
  public setDensity(densityMult: number): void {
    const mult = THREE.MathUtils.clamp(densityMult, 0.2, MAX_DENSITY_MULT);
    let totalBlades = 0;
    for (const r of this.rings) {
      const tuftsPerTile = Math.max(48, Math.floor(r.cfg.baseTuftsPerTile * mult));
      const activeTufts = tuftsPerTile * r.totalTiles;
      r.geom.instanceCount = activeTufts;
      r.mat.uniforms.uActiveTuftsPerTile.value = tuftsPerTile;
      totalBlades += activeTufts * r.cfg.bladesPerTuft;
    }
    this.activeBladeCount = totalBlades;
  }

  public update(cameraPos: THREE.Vector3): void {
    for (const r of this.rings) {
      const tx = Math.floor(cameraPos.x / r.cfg.tileSize);
      const tz = Math.floor(cameraPos.z / r.cfg.tileSize);
      r.mat.uniforms.uGrassAnchor.value.set(tx, tz);
    }
  }

  public dispose(): void {
    for (const r of this.rings) {
      r.geom.dispose();
      r.mat.dispose();
    }
  }
}
