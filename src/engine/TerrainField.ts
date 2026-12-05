import * as THREE from 'three';
import { clamp, fbm2D, ridgedFbm2D, smoothstep } from './Noise';
import { WORLD_HALF } from './EngineConfig';
import { evaluateStoneDome } from './StoneDomeOutcrop';

export const WATER_LEVEL = 14.5;

export interface TerrainSample {
  height: number;
  riverFactor: number; // 0 = dry land, 1 = deep riverbed
  bankFactor: number; // 0..1 sandy/pebbly bank
  cliffFactor: number; // 0..1 sheer exposed cliff rock
  pathFactor: number; // 0..1 winding hiking trail
  forestDensity: number; // 0..1 dense broadleaf woods vs open meadow clearing
  meadowTint: number; // 0..1 grass/clover hue shift
  wildflowerDensity: number; // 0..1 white/yellow wildflowers
}

/**
 * Winding river valley centerline X(z) flowing north-south across the 15 km² world.
 */
export function getRiverCenterX(z: number): number {
  // Smooth natural westward sweep around the granite base of Stone Mountain (z ≈ -235)
  const domeDz = (z + 235) / 260;
  const domeDeflect = -125 * Math.exp(-domeDz * domeDz);
  return (
    45 +
    domeDeflect +
    Math.sin(z * 0.0021 + 0.4) * 145 +
    Math.sin(z * 0.0053 - 1.1) * 58 +
    Math.cos(z * 0.0011) * 65
  );
}

/**
 * Winding hiking trail along the western scenic meadow ridge (as in Toni Macaroni's showcase).
 */
export function getHikingPathX(z: number): number {
  return -195 + Math.sin(z * 0.0042 + 0.8) * 52 + Math.cos(z * 0.0095) * 18;
}

/**
 * Fast height-only evaluation for mesh generation, tree placement, and voxelization.
 */
export function sampleHeight(x: number, z: number): number {
  // Large sweeping Appalachian / Alpine-foothill mountain ranges
  const macro = fbm2D(x * 0.00072, z * 0.00072, 5, 2.05, 0.52, 101);
  const hills = fbm2D(x * 0.0021 + 11.3, z * 0.0021 - 7.1, 4, 2.04, 0.48, 307);
  const ridges = ridgedFbm2D(x * 0.00095 - 3.7, z * 0.00095 + 5.2, 4, 2.1, 0.48, 709);

  // Subtle basin-to-rim elevation rise so distant horizons frame the valley dramatically
  const distFromCenter = Math.hypot(x, z) / WORLD_HALF;
  const rimLift = smoothstep(0.32, 1.05, distFromCenter) * 105;

  let h = 58 + macro * 68 + hills * 24 + ridges * 52 + rimLift;

  // Monumental Stone Mountain granite exfoliation dome rising above the eastern valley floor
  const dome = evaluateStoneDome(x, z);
  if (dome.lift > 0.001) {
    h += dome.lift;
  }

  // Carve a continuous winding river valley AFTER the dome so the river NEVER dead-ends or gets plugged,
  // instead sweeping cleanly around the western granite foot of Stone Mountain all the way to the horizon!
  const riverX = getRiverCenterX(z);
  const shoreWobble = fbm2D(x * 0.014 + 2.1, z * 0.014 - 5.3, 3, 2.1, 0.52, 6551) * 16.0;
  const riverDist = Math.max(0, Math.abs(x - riverX) + shoreWobble);
  const gorgeWidth = 260 + fbm2D(z * 0.002, 1.7, 2, 2.0, 0.5, 911) * 45;
  const gorgeMask = 1.0 - smoothstep(26, gorgeWidth, riverDist);
  const riverBedMask = 1.0 - smoothstep(14, 52, riverDist);

  // Pull valley floor gently down to riverbank level so shores slope naturally into the water
  const valleyTarget = WATER_LEVEL + 2.2 + (1.0 - riverBedMask) * 9.5;
  h = h * (1.0 - gorgeMask * 0.94) + valleyTarget * (gorgeMask * 0.94);
  h = h * (1.0 - riverBedMask) + (WATER_LEVEL - 3.6) * riverBedMask;

  // Smooth scenic starting ridge meadow around (-215, 195) for a clear sweeping vista
  const startDist = Math.hypot((x + 205) * 0.85, (z - 175) * 0.85);
  const startMeadow = 1.0 - smoothstep(45, 165, startDist);
  if (startMeadow > 0.001) {
    const gentleHill = 72 + Math.sin(x * 0.012) * 4.5 + Math.cos(z * 0.01) * 3.5;
    h = h * (1.0 - startMeadow * 0.65) + gentleHill * (startMeadow * 0.65);
  }

  // Fine terrain undulation
  const detail = fbm2D(x * 0.011, z * 0.011, 2, 2.1, 0.45, 1601) * 2.1;
  h += detail * (1.0 - riverBedMask);

  return h;
}

export function sampleNormal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const eps = 2.0;
  const hL = sampleHeight(x - eps, z);
  const hR = sampleHeight(x + eps, z);
  const hD = sampleHeight(x, z - eps);
  const hU = sampleHeight(x, z + eps);
  out.set(hL - hR, 2.0 * eps, hD - hU).normalize();
  return out;
}

export function sampleTerrain(x: number, z: number): TerrainSample {
  const height = sampleHeight(x, z);
  const eps = 2.5;
  const dhdx = (sampleHeight(x + eps, z) - sampleHeight(x - eps, z)) / (2 * eps);
  const dhdz = (sampleHeight(x, z + eps) - sampleHeight(x, z - eps)) / (2 * eps);
  const slope = Math.hypot(dhdx, dhdz);

  const riverX = getRiverCenterX(z);
  const shoreWobble = fbm2D(x * 0.014 + 2.1, z * 0.014 - 5.3, 3, 2.1, 0.52, 6551) * 16.0;
  const riverDist = Math.max(0, Math.abs(x - riverX) + shoreWobble);
  const riverFactor = 1.0 - smoothstep(16, 34, riverDist);
  const bankFactor = (1.0 - smoothstep(22, 52, riverDist)) * (1.0 - riverFactor);

  // Steep escarpments and the Stone Mountain granite exfoliation dome become exposed stone
  const dome = evaluateStoneDome(x, z);
  const cliffFactor = clamp(Math.max(smoothstep(0.68, 1.18, slope), dome.rockMask * (1.0 - dome.summitSoilPocket)), 0, 1);

  // Winding hiking trail on the western rolling ridge
  const pathX = getHikingPathX(z);
  const pathDist = Math.abs(x - pathX);
  const pathZone = smoothstep(-320, -120, z) * (1.0 - smoothstep(240, 420, z));
  const pathFactor = (1.0 - smoothstep(1.8, 4.4, pathDist)) * pathZone * (1.0 - cliffFactor) * (1.0 - riverFactor);

  // Organic broadleaf forest coverage with picturesque bright-green meadow clearings (Frames 02, 03, 05)
  const clearingNoise = fbm2D(x * 0.0029 + 4.1, z * 0.0029 - 9.2, 4, 2.03, 0.52, 2203);
  const fineForest = fbm2D(x * 0.009, z * 0.009, 2, 2.0, 0.5, 3109) * 0.16;
  let forestDensity = smoothstep(-0.14, 0.18, clearingNoise + fineForest);

  // Guarantee the starting meadow overlook has a gorgeous open wildflower clearing framed by woods
  const overlookDist = Math.hypot(x + 205, z - 185);
  const overlookClearing = 1.0 - smoothstep(55, 128, overlookDist);
  forestDensity *= 1.0 - overlookClearing * 0.96;

  // Suppress trees on bare granite dome, cliffs, river, and hiking trail — keep a tiny resilient copse in the summit soil pocket!
  const waterSuppress = smoothstep(WATER_LEVEL + 1.5, WATER_LEVEL + 6.5, height);
  const cliffSuppress = 1.0 - smoothstep(0.45, 0.72, slope);
  const domeRockSuppress = 1.0 - smoothstep(0.18, 0.52, dome.rockMask * (1.0 - dome.summitSoilPocket * 0.92));
  const pathSuppress = 1.0 - smoothstep(0.15, 0.55, pathFactor);
  forestDensity = clamp(forestDensity * waterSuppress * cliffSuppress * domeRockSuppress * pathSuppress, 0, 1);
  if (dome.summitSoilPocket > 0.35) {
    forestDensity = Math.max(forestDensity, dome.summitSoilPocket * 0.72);
  }

  const meadowTint = fbm2D(x * 0.006, z * 0.006, 3, 2.0, 0.5, 4409) * 0.5 + 0.5;
  const flowerNoise = fbm2D(x * 0.022 + 3.2, z * 0.022 - 1.4, 2, 2.0, 0.5, 5501) * 0.5 + 0.5;
  const wildflowerDensity = clamp((1.0 - forestDensity * 1.15) * smoothstep(0.32, 0.72, flowerNoise) * (1.0 - cliffFactor) * (1.0 - riverFactor), 0, 1);

  return {
    height,
    riverFactor,
    bankFactor,
    cliffFactor,
    pathFactor,
    forestDensity,
    meadowTint,
    wildflowerDensity,
  };
}

/**
 * Bakes a 512x512 RGBA16F (HalfFloat) GPU Terrain & Biome Field texture covering the
 * 3920m x 3920m landscape once at startup so GPU-procedural grass (hundreds of thousands
 * of blades) can sample height, forest density, meadow tint, and suppression mask directly
 * in the vertex shader with guaranteed hardware bilinear filtering in WebGL 2.
 */
export function buildTerrainDataTexture(res = 512): THREE.DataTexture {
  const data = new Uint16Array(res * res * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  const worldSize = WORLD_HALF * 2;
  const step = worldSize / (res - 1);

  let o = 0;
  for (let iz = 0; iz < res; iz++) {
    const wz = -WORLD_HALF + iz * step;
    for (let ix = 0; ix < res; ix++) {
      const wx = -WORLD_HALF + ix * step;
      const s = sampleTerrain(wx, wz);
      const suppress = clamp(
        Math.max(s.riverFactor * 1.4, s.cliffFactor * 1.5, s.pathFactor * 1.3, s.height < WATER_LEVEL + 0.9 ? 1 : 0),
        0,
        1
      );
      data[o++] = toHalf(s.height);
      data[o++] = toHalf(s.forestDensity);
      data[o++] = toHalf(s.meadowTint);
      data[o++] = toHalf(suppress);
    }
  }

  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
