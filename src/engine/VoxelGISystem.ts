import * as THREE from 'three';
import { sampleHeight, sampleTerrain } from './TerrainField';
import { clamp } from './Noise';

/**
 * Voxel-Based Global Illumination & Canopy Light Filtering System.
 *
 * Implements Chlorophyll Engine's no-RT hybrid GI volume:
 *   1. Voxelizes terrain + forest canopy density & albedo into a 3D sliding clipmap volume.
 *   2. Marches sun rays through the 3D voxel grid (Beer-Lambert canopy light filtering)
 *      to compute soft canopy transmittance and forest-floor dappled shade.
 *   3. Propagates sunlit meadow & crown radiance via 3D multi-bounce diffusion so shaded
 *      understory, trunks, and distant voxel proxies receive warm emerald bounce light.
 *   4. Uploads packed RGBA8 (indirectR, indirectG, indirectB, sunTransmittance) into a
 *      hardware-trilinear WebGL2 Data3DTexture sampled by every engine shader.
 */
export class VoxelGISystem {
  public readonly gridX = 48;
  public readonly gridY = 18;
  public readonly gridZ = 48;

  public readonly volumeSize = new THREE.Vector3(720, 180, 720);
  public readonly volumeOrigin = new THREE.Vector3(-360, 0, -360);
  public readonly texture: THREE.Data3DTexture;

  private readonly data: Uint8Array<ArrayBuffer>;
  private readonly density: Float32Array;
  private readonly albedoR: Float32Array;
  private readonly albedoG: Float32Array;
  private readonly albedoB: Float32Array;
  private readonly directTrans: Float32Array;
  private readonly bounceR: Float32Array;
  private readonly bounceG: Float32Array;
  private readonly bounceB: Float32Array;
  private readonly scratchR: Float32Array;
  private readonly scratchG: Float32Array;
  private readonly scratchB: Float32Array;

  private lastSnapX = Number.NaN;
  private lastSnapY = Number.NaN;
  private lastSnapZ = Number.NaN;
  private lastSunKey = '';
  private lastSeasonKey = '';
  public lastUpdateMs = 0;

  constructor() {
    const total = this.gridX * this.gridY * this.gridZ;
    this.data = new Uint8Array(total * 4);
    this.density = new Float32Array(total);
    this.albedoR = new Float32Array(total);
    this.albedoG = new Float32Array(total);
    this.albedoB = new Float32Array(total);
    this.directTrans = new Float32Array(total);
    this.bounceR = new Float32Array(total);
    this.bounceG = new Float32Array(total);
    this.bounceB = new Float32Array(total);
    this.scratchR = new Float32Array(total);
    this.scratchG = new Float32Array(total);
    this.scratchB = new Float32Array(total);

    this.texture = new THREE.Data3DTexture(this.data, this.gridX, this.gridY, this.gridZ);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.wrapR = THREE.ClampToEdgeWrapping;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
  }

  private idx(x: number, y: number, z: number): number {
    return x + this.gridX * (y + this.gridY * z);
  }

  /**
   * Re-voxelizes & solves canopy light filtering + 3D indirect bounce when camera
   * moves across clipmap cells or sun direction changes.
   */
  public update(cameraPos: THREE.Vector3, sunDir: THREE.Vector3, season = 0, force = false): boolean {
    const cellX = this.volumeSize.x / this.gridX;
    const cellY = this.volumeSize.y / this.gridY;
    const cellZ = this.volumeSize.z / this.gridZ;

    // Snap origin to 2-voxel increments so voxel GI stays temporally rock-stable while moving
    const snapStepX = cellX * 2;
    const snapStepZ = cellZ * 2;
    const snapX = Math.floor(cameraPos.x / snapStepX) * snapStepX - this.volumeSize.x * 0.5;
    const snapZ = Math.floor(cameraPos.z / snapStepZ) * snapStepZ - this.volumeSize.z * 0.5;
    const camGround = sampleHeight(cameraPos.x, cameraPos.z);
    const snapY = Math.floor((Math.min(cameraPos.y, camGround + 35) - 55) / (cellY * 2)) * (cellY * 2);

    const sunKey = `${sunDir.x.toFixed(2)},${sunDir.y.toFixed(2)},${sunDir.z.toFixed(2)}`;
    const seasonKey = season.toFixed(2);
    if (
      !force &&
      snapX === this.lastSnapX &&
      snapY === this.lastSnapY &&
      snapZ === this.lastSnapZ &&
      sunKey === this.lastSunKey &&
      seasonKey === this.lastSeasonKey
    ) {
      return false;
    }

    const t0 = performance.now();
    this.lastSnapX = snapX;
    this.lastSnapY = snapY;
    this.lastSnapZ = snapZ;
    this.lastSunKey = sunKey;
    this.lastSeasonKey = seasonKey;
    this.volumeOrigin.set(snapX, snapY, snapZ);

    const gx = this.gridX;
    const gy = this.gridY;
    const gz = this.gridZ;

    const autumn = clamp(season, 0, 1);
    const winter = clamp(season - 1, 0, 1);

    // Pass 1: Voxelize terrain surface + broadleaf/conifer canopy volume & albedo
    for (let z = 0; z < gz; z++) {
      const wz = snapZ + (z + 0.5) * cellZ;
      for (let x = 0; x < gx; x++) {
        const wx = snapX + (x + 0.5) * cellX;
        const sample = sampleTerrain(wx, wz);
        const h = sample.height;
        const canopyThickness = sample.forestDensity > 0.08 ? 14.0 + sample.forestDensity * 15.0 : 0.0;
        const canopyTop = h + canopyThickness;

        for (let y = 0; y < gy; y++) {
          const wy = snapY + (y + 0.5) * cellY;
          const i = this.idx(x, y, z);

          if (wy < h - cellY * 0.45) {
            // Solid terrain interior
            this.density[i] = 1.0;
            this.albedoR[i] = 0.18 + winter * 0.35;
            this.albedoG[i] = 0.28 + winter * 0.32;
            this.albedoB[i] = 0.09 + winter * 0.55;
          } else if (wy <= h + cellY * 0.55) {
            // Terrain surface voxel (meadow -> autumn gold -> bright winter snowpack bounce!)
            this.density[i] = 0.55 + sample.forestDensity * 0.25;
            if (sample.cliffFactor > 0.5) {
              this.albedoR[i] = 0.34 + winter * 0.25;
              this.albedoG[i] = 0.36 + winter * 0.27;
              this.albedoB[i] = 0.38 + winter * 0.30;
            } else {
              const meadow = 1.0 - sample.forestDensity;
              const baseR = 0.16 + meadow * 0.26 + autumn * 0.16;
              const baseG = 0.32 + meadow * 0.36 - autumn * 0.08;
              const baseB = 0.08 + meadow * 0.07;
              this.albedoR[i] = baseR + (0.72 - baseR) * winter;
              this.albedoG[i] = baseG + (0.78 - baseG) * winter;
              this.albedoB[i] = baseB + (0.88 - baseB) * winter;
            }
          } else if (canopyThickness > 0 && wy <= canopyTop) {
            // Canopy volume: dense emerald in summer -> warm gold in autumn -> thinner bare branches + snow evergreens in winter!
            const crownFrac = clamp((wy - h) / canopyThickness, 0, 1);
            const crownProfile = Math.sin(crownFrac * Math.PI * 0.92);
            const winterThin = 1.0 - winter * 0.52;
            this.density[i] = sample.forestDensity * (0.35 + 0.55 * crownProfile) * winterThin;
            const cR = 0.14 + crownFrac * 0.12 + autumn * 0.36;
            const cG = (0.34 + crownFrac * 0.22) * (1.0 - autumn * 0.28);
            const cB = (0.08 + crownFrac * 0.05) * (1.0 - autumn * 0.45);
            this.albedoR[i] = cR + (0.48 - cR) * winter;
            this.albedoG[i] = cG + (0.55 - cG) * winter;
            this.albedoB[i] = cB + (0.64 - cB) * winter;
          } else {
            // Open sky air voxel
            this.density[i] = 0.0;
            this.albedoR[i] = 0.0;
            this.albedoG[i] = 0.0;
            this.albedoB[i] = 0.0;
          }
        }
      }
    }

    // Pass 2: Directional sun raymarch through 3D voxel grid (Beer-Lambert canopy light filtering)
    const stepX = sunDir.x * 1.15;
    const stepY = Math.max(sunDir.y, 0.16) * 1.15;
    const stepZ = sunDir.z * 1.15;
    const maxSteps = 10;

    for (let z = 0; z < gz; z++) {
      for (let y = 0; y < gy; y++) {
        for (let x = 0; x < gx; x++) {
          let opticalDepth = 0.0;
          let rx = x + stepX;
          let ry = y + stepY;
          let rz = z + stepZ;

          for (let s = 0; s < maxSteps; s++) {
            const ix = Math.round(rx);
            const iy = Math.round(ry);
            const iz = Math.round(rz);
            if (ix < 0 || ix >= gx || iy < 0 || iy >= gy || iz < 0 || iz >= gz) {
              break;
            }
            const d = this.density[this.idx(ix, iy, iz)];
            opticalDepth += d * 0.58;
            if (opticalDepth > 3.2) break;
            rx += stepX;
            ry += stepY;
            rz += stepZ;
          }

          const i = this.idx(x, y, z);
          const trans = Math.exp(-opticalDepth);
          this.directTrans[i] = trans;

          // Seed initial direct-sun bounce radiance from sunlit foliage & meadows + zenith sky fill
          const dHere = this.density[i];
          const sunLift = Math.max(sunDir.y, 0.15);
          const skyVis = clamp(0.32 + (y / (gy - 1)) * 0.68 - opticalDepth * 0.18, 0.12, 1.0);
          const directEnergy = trans * sunLift * 1.55;

          if (dHere > 0.02) {
            // Radiance bounced off leaves / sunlit meadow grass
            this.bounceR[i] = this.albedoR[i] * directEnergy * 1.15 + skyVis * 0.16;
            this.bounceG[i] = this.albedoG[i] * directEnergy * 1.38 + skyVis * 0.25;
            this.bounceB[i] = this.albedoB[i] * directEnergy * 0.85 + skyVis * 0.34;
          } else {
            // Open air carries warm green bounce + crisp sky scatter
            this.bounceR[i] = skyVis * 0.22;
            this.bounceG[i] = skyVis * 0.31;
            this.bounceB[i] = skyVis * 0.44;
          }
        }
      }
    }

    // Pass 3: Two iterations of 3D indirect bounce diffusion (simulating canopy-to-floor bounce GI)
    for (let iter = 0; iter < 2; iter++) {
      for (let z = 0; z < gz; z++) {
        const zm = z > 0 ? z - 1 : 0;
        const zp = z < gz - 1 ? z + 1 : gz - 1;
        for (let y = 0; y < gy; y++) {
          const ym = y > 0 ? y - 1 : 0;
          const yp = y < gy - 1 ? y + 1 : gy - 1;
          for (let x = 0; x < gx; x++) {
            const xm = x > 0 ? x - 1 : 0;
            const xp = x < gx - 1 ? x + 1 : gx - 1;
            const c = this.idx(x, y, z);
            const n0 = this.idx(xm, y, z);
            const n1 = this.idx(xp, y, z);
            const n2 = this.idx(x, ym, z);
            const n3 = this.idx(x, yp, z);
            const n4 = this.idx(x, y, zm);
            const n5 = this.idx(x, y, zp);

            // Upward-weighted indirect bounce (forest floor & sunlit canopy tops bounce into underside)
            const avgR =
              (this.bounceR[c] * 2.2 +
                this.bounceR[n0] +
                this.bounceR[n1] +
                this.bounceR[n2] * 1.25 +
                this.bounceR[n3] * 1.35 +
                this.bounceR[n4] +
                this.bounceR[n5]) /
              8.8;
            const avgG =
              (this.bounceG[c] * 2.2 +
                this.bounceG[n0] +
                this.bounceG[n1] +
                this.bounceG[n2] * 1.25 +
                this.bounceG[n3] * 1.35 +
                this.bounceG[n4] +
                this.bounceG[n5]) /
              8.8;
            const avgB =
              (this.bounceB[c] * 2.2 +
                this.bounceB[n0] +
                this.bounceB[n1] +
                this.bounceB[n2] * 1.25 +
                this.bounceB[n3] * 1.35 +
                this.bounceB[n4] +
                this.bounceB[n5]) /
              8.8;

            this.scratchR[c] = avgR;
            this.scratchG[c] = avgG;
            this.scratchB[c] = avgB;
          }
        }
      }
      this.bounceR.set(this.scratchR);
      this.bounceG.set(this.scratchG);
      this.bounceB.set(this.scratchB);
    }

    // Pack RGBA8 into Data3DTexture
    const total = gx * gy * gz;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      this.data[o] = clamp(Math.round(this.bounceR[i] * 255), 0, 255);
      this.data[o + 1] = clamp(Math.round(this.bounceG[i] * 255), 0, 255);
      this.data[o + 2] = clamp(Math.round(this.bounceB[i] * 255), 0, 255);
      this.data[o + 3] = clamp(Math.round(this.directTrans[i] * 255), 0, 255);
    }

    this.texture.needsUpdate = true;
    this.lastUpdateMs = performance.now() - t0;
    return true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
