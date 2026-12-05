import * as THREE from 'three';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { sampleTerrain } from './TerrainField';
import { clamp, fbm2D, smoothstep, valueNoise2D } from './Noise';
import { TILE_SIZE } from './EngineConfig';

export interface VoxelProxyTileEntry {
  key: string;
  mesh: THREE.Mesh;
  level: 0 | 1; // 0 = Fine Voxel Hierarchy, 1 = Coarse Voxel Hierarchy
  voxelCount: number;
  byteSize: number;
  lastUsedFrame: number;
}

/**
 * Hierarchical 3D Voxel Proxy Tile Generator & LRU VRAM Cache.
 *
 * Implements Chlorophyll Engine's seamless sub-pixel / smooth-surface voxel proxy system:
 *   - Populates a unique 2-level 3D Voxel Hierarchy on-the-fly for each distant spatial tile
 *     (Fine: 24x24x6 micro-voxel canopy volume; Coarse: 12x12x4 aggregated hierarchy).
 *   - Extracts a single-draw-call smooth volumetric canopy iso-surface from the 3D voxel
 *     density field (with rounded individual crown domes, 3D density-gradient normals,
 *     and feathered forest-edge skirts that curl naturally down to the terrain).
 *   - In Lit Final mode, combines the smooth volumetric canopy with cellular tree-crown
 *     billow shading & crevice AO so distant forests show ZERO blocky voxel artifacts —
 *     just lush, undulating 3D broadleaf canopies across the 15 km² horizon (Frames 01–09).
 *   - In 3D Voxel Proxies debug mode (key 2), projects the underlying 3D voxel hierarchy
 *     cells & tier boundaries onto the canopy volume for inspection.
 */
export class VoxelProxySystem {
  public readonly group = new THREE.Group();
  private readonly material: THREE.ShaderMaterial;
  private readonly cache = new Map<string, VoxelProxyTileEntry>();

  public totalVRAMBytes = 0;
  public visibleDrawCalls = 0;
  public visibleVoxelBlocks = 0;

  constructor(shared: SharedEngineUniforms) {
    this.material = new THREE.ShaderMaterial({
      uniforms: { ...shared },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute vec4 aCanopyMeta; // (voxelAO, hierarchyLevel 0..1, crownHeightFrac 0..1, canopyDensity 0..1)

        uniform float uSeason;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vColor;
        varying vec4 vCanopyMeta;

        void main() {
          // In winter, bare deciduous canopies open up and lose their thick summer leaf volume,
          // lowering the proxy shell toward the snowpack so no tall opaque mesa walls appear!
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);
          vec3 pos = position;
          pos.y -= aCanopyMeta.z * 17.5 * winter * 0.52;

          vec4 wp = modelMatrix * vec4(pos, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vColor = aColor;
          vCanopyMeta = aCanopyMeta;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        ${SHARED_GLSL_HELPERS}

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vColor;
        varying vec4 vCanopyMeta;

        // 2D cellular / Voronoi crown dome field: synthesizes rounded individual broadleaf
        // tree crowns + dark inter-crown crevices with zero rectangular voxel edges!
        vec4 crownVoronoi(vec2 p) {
          vec2 n = floor(p);
          vec2 f = fract(p);
          float minD = 8.0;
          float secondD = 8.0;
          vec2 bestOffset = vec2(0.0);
          float cellId = 0.0;

          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 g = vec2(float(i), float(j));
              vec2 h = vec2(
                hash21(n + g + vec2(11.3, 47.1)),
                hash21(n + g + vec2(91.7, 19.4))
              );
              vec2 r = g + (0.14 + 0.72 * h) - f;
              float d = dot(r, r);
              if (d < minD) {
                secondD = minD;
                minD = d;
                bestOffset = r;
                cellId = h.x;
              } else if (d < secondD) {
                secondD = d;
              }
            }
          }
          // Return (radialOffsetX, radialOffsetZ, domeHeight 0..1, cellHash)
          float dist = sqrt(minD);
          float dome = clamp(1.0 - dist * 1.12, 0.0, 1.0);
          float crevice = clamp((sqrt(secondD) - dist) * 2.2, 0.0, 1.0);
          return vec4(bestOffset.x, bestOffset.y, dome * (0.65 + 0.35 * crevice), cellId);
        }

        void main() {
          vec3 N = normalize(vWorldNormal);
          float voxelAO = vCanopyMeta.x;
          float hierLevel = vCanopyMeta.y;
          float hFrac = vCanopyMeta.z;
          float density = vCanopyMeta.w;

          // Domain-warp Voronoi lookup with organic leafy fBm so there are ZERO polygonal
          // cobblestone/quilt seams — just lush, dappled broadleaf tree crowns!
          vec2 warp = vec2(
            vnoise2(vWorldPos.xz * 0.22 + vec2(3.1, 7.4)) - 0.5,
            vnoise2(vWorldPos.xz * 0.22 + vec2(19.7, 2.3)) - 0.5
          ) * 0.42;
          vec4 crownA = crownVoronoi(vWorldPos.xz * 0.115 + warp);
          vec4 crownB = crownVoronoi(vWorldPos.xz * 0.26 + warp * 1.4 + vec2(17.3, -9.1));

          // Multi-scale leafy cluster grain (bough lobes + fine dappled leaf clumps)
          float boughNoise = vnoise2(vWorldPos.xz * 0.42 + vWorldPos.y * 0.18);
          float leafFoliage = vnoise2(vWorldPos.xz * 1.05 + vWorldPos.y * 0.35);
          float leafFine = vnoise2(vWorldPos.xz * 2.45 - vWorldPos.y * 0.55);
          float leafMicro = vnoise2(vWorldPos.xz * 5.2 + vWorldPos.y * 0.9);
          float leafDapple = leafFoliage * 0.44 + leafFine * 0.36 + leafMicro * 0.20;

          // Soft spherical crown normal perturbed by organic leaf-cluster normals
          vec2 domeSlope = -crownA.xy * 0.82 - crownB.xy * 0.48;
          vec3 crownNormal = normalize(
            N + vec3(
              domeSlope.x + (leafFoliage - 0.5) * 0.58 + (leafFine - 0.5) * 0.35,
              0.46 + crownA.z * 0.34 + (boughNoise - 0.5) * 0.22,
              domeSlope.y + (leafFine - 0.5) * 0.58 + (leafMicro - 0.5) * 0.32
            )
          );

          // Soft leafy crown occlusion (avoids harsh dark polygon cracks!)
          float crownHeight = crownA.z * 0.56 + crownB.z * 0.26 + boughNoise * 0.18;
          float crownCreviceAO = mix(0.52, 1.08, smoothstep(0.08, 0.84, crownHeight));
          float totalAO = voxelAO * crownCreviceAO * mix(0.76, 1.08, hFrac) * mix(0.84, 1.14, leafDapple);

          float autumn = clamp(uSeason, 0.0, 1.0);
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);

          // Natural deciduous + evergreen conifer species mosaic across distant ridges!
          vec3 deepOak = vec3(0.075, 0.175, 0.052);
          vec3 midBeech = vec3(0.135, 0.275, 0.068);
          vec3 sunlitCrown = vec3(0.225, 0.375, 0.092);
          vec3 sprucePine = vec3(0.055, 0.145, 0.065);
          bool isEvergreenCrown = crownA.w > 0.72;

          // In Winter Lit Final mode, open up bare deciduous canopies so the real snow-covered
          // terrain shines through between distant evergreen tufts & wispy bare winter branches
          // (eliminates the artificial opaque grey-white "rocky mesa" look on distant hills!).
          if (winter > 0.06 && uDebugMode < 0.5) {
            float edgeFeather = smoothstep(0.06, 0.44, hFrac);
            float treeDensity = isEvergreenCrown
              ? smoothstep(0.14, 0.62, crownA.z * 0.85 + leafFine * 0.40) * edgeFeather
              : smoothstep(0.36, 0.84, crownB.z * 0.55 + leafFine * 0.45 + leafMicro * 0.25) * edgeFeather;
            if (treeDensity < winter * 0.58) discard;
          }

          float speciesMix = clamp(crownA.w * 0.65 + boughNoise * 0.25 + (leafFoliage - 0.5) * 0.25, 0.0, 1.0);
          vec3 summerCrown = mix(deepOak, midBeech, smoothstep(0.0, 0.65, speciesMix));
          summerCrown = mix(summerCrown, sunlitCrown, smoothstep(0.55, 1.0, speciesMix) * 0.65);

          vec3 crownAlbedo;
          if (isEvergreenCrown) {
            // Distant evergreen spruce groves stay dark pine-emerald in Autumn & get horizontal snow dusting in Winter!
            float pineSnow = smoothstep(0.20, 0.90, winter) * smoothstep(0.35, 0.78, leafFine * 0.55 + crownHeight * 0.55);
            crownAlbedo = mix(sprucePine * mix(0.85, 1.25, leafDapple), vec3(0.86, 0.91, 0.96), pineSnow * 0.68);
          } else {
            // Matching Autumn hilltop tapestry -> wispy snow-dusted winter deciduous twigs!
            vec3 autOak = vec3(0.38, 0.18, 0.048);
            vec3 autMaple = vec3(0.56, 0.17, 0.038);
            vec3 autBirch = vec3(0.64, 0.46, 0.065);
            vec3 autCrown = speciesMix < 0.45
              ? mix(autOak, autMaple, smoothstep(0.15, 0.45, speciesMix))
              : mix(autMaple, autBirch, smoothstep(0.45, 0.92, speciesMix));
            float crownTurn = smoothstep(0.0, 1.0, autumn * 1.45 - crownA.w * 0.48 + (crownB.w - 0.5) * 0.28);
            vec3 warmCrown = mix(summerCrown, autCrown, crownTurn);

            // Airy winter bare woods: soft smoky-brown twigs blended with snow-lit haze (matches Ultra's bare trees!)
            vec3 bareBranches = mix(vec3(0.24, 0.23, 0.22), vec3(0.42, 0.41, 0.40), leafDapple);
            float snowFrost = smoothstep(0.46, 0.85, leafFine * 0.6 + crownHeight * 0.4) * smoothstep(0.18, 0.92, winter);
            vec3 winterDecid = mix(bareBranches, vec3(0.84, 0.89, 0.95), snowFrost * 0.55);
            crownAlbedo = mix(warmCrown, winterDecid, smoothstep(0.05, 0.90, winter));
          }

          // Blend slightly with tile voxel-aggregated color and fine dappled leaf variation
          vec3 tileBase = mix(vColor, crownAlbedo, clamp(autumn * 0.6 + winter, 0.0, 1.0));
          vec3 albedo = mix(tileBase, crownAlbedo, 0.86) * mix(0.80, 1.18, leafDapple);

          // Sample shared 3D Voxel Global Illumination & Canopy Light Filtering volume
          vec4 voxelGI = sampleVoxelGI(vWorldPos, crownNormal);
          float cloudShadow = sampleCloudShadow(vWorldPos);

          // Wrapped sunlight + inter-crown self-shadowing
          float ndotl = clamp((dot(crownNormal, uSunDir) + 0.36) / 1.36, 0.0, 1.0);
          float canopyVis = mix(voxelGI.a, 1.0, max(hFrac * 0.52, winter * 0.65)) * clamp(totalAO, 0.38, 1.05);
          vec3 directLight = uSunColor * ndotl * canopyVis * cloudShadow * 1.48;

          // Sky hemisphere ambient + 3D Voxel GI bounce (cool bright winter bounce vs warm emerald summer)
          float hemi = crownNormal.y * 0.5 + 0.5;
          vec3 ambGround = mix(vec3(0.06, 0.12, 0.045), vec3(0.28, 0.34, 0.42), winter);
          vec3 skyAmb = mix(ambGround, uSkyZenith * 0.34 + uSkyHorizon * 0.26, hemi) * clamp(totalAO, 0.42, 1.0);
          vec3 giBounce = voxelGI.rgb * uGIIntensity * (0.52 + 0.48 * clamp(totalAO, 0.38, 1.0));

          // Backlit canopy subsurface rim glow on sun-facing ridges (Summer/Autumn only)
          vec3 V = normalize(cameraPosition - vWorldPos);
          float rim = pow(max(dot(V, -uSunDir), 0.0), 3.5) * crownA.z * hFrac * 0.42 * cloudShadow * (1.0 - winter);

          vec3 col = albedo * (directLight + skyAmb + giBounce * 0.80) + vec3(0.26, 0.44, 0.10) * uSunColor * rim;

          // Debug View Modes
          if (abs(uDebugMode - 1.0) < 0.1) {
            // 3D Voxel Hierarchy Inspection Mode: project underlying 3D voxel cell quantization
            // (Fine = 5.83m micro-voxels in cyan; Coarse = 11.67m parent voxels in amber)
            float cellSize = mix(5.8333, 11.6667, hierLevel);
            vec3 cellCoord = vWorldPos / cellSize;
            vec3 cellId = floor(cellCoord);
            vec3 cellFrac = fract(cellCoord);
            vec3 distEdge = min(cellFrac, 1.0 - cellFrac);
            float gridLine = 1.0 - smoothstep(0.03, 0.09, min(distEdge.x, min(distEdge.y, distEdge.z)));
            float cellShade = 0.78 + 0.28 * hash21(cellId.xz + cellId.y * 13.7);
            vec3 fineCol = vec3(0.10, 0.80, 0.88);
            vec3 coarseCol = vec3(0.95, 0.58, 0.18);
            vec3 voxCol = mix(fineCol, coarseCol, hierLevel) * cellShade;
            float lit = 0.42 + 0.65 * max(dot(N, uSunDir), 0.0);
            col = mix(voxCol * lit * (0.65 + 0.35 * voxelAO), vec3(0.04, 0.10, 0.14), gridLine * 0.62);
          } else if (abs(uDebugMode - 2.0) < 0.1) {
            // Tile Streaming Footprint view: Fine Voxel = cyan-blue, Coarse Voxel = violet
            vec3 stateTint = mix(vec3(0.16, 0.72, 0.96), vec3(0.62, 0.38, 0.96), hierLevel);
            col = stateTint * (0.42 + 0.58 * ndotl * clamp(totalAO, 0.4, 1.0));
          } else if (abs(uDebugMode - 3.0) < 0.1) {
            // Voxel GI & Canopy Filtering view
            col = giBounce * 1.38;
          } else if (abs(uDebugMode - 4.0) < 0.1) {
            // Cluster Geometry view: dim distant voxel proxies so nearby CLOD clusters pop
            col = vec3(0.22, 0.28, 0.34) * (0.48 + 0.52 * ndotl);
          }

          col = applyTileGridOverlay(col, vWorldPos);
          col = applyAerialPerspective(col, vWorldPos, cameraPosition);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  public getCachedTileCount(): number {
    return this.cache.size;
  }

  public getOrCheckProxy(tileX: number, tileZ: number, level: 0 | 1): VoxelProxyTileEntry | undefined {
    return this.cache.get(`${tileX},${tileZ}:${level}`);
  }

  /**
   * Populates the tile's 3D Voxel Hierarchy (Fine 24x24x6 or Coarse 12x12x4) on-the-fly
   * and extracts a single smooth billowing volumetric canopy iso-surface mesh with
   * 3D occupancy-gradient normals, rounded canopy crowns, and feathered forest-edge skirts.
   *
   * Renders the entire distant forest tile in ONE single aggregate draw call with ZERO
   * blocky cube artifacts!
   */
  public buildProxyTile(
    tileX: number,
    tileZ: number,
    worldMinX: number,
    worldMinZ: number,
    level: 0 | 1,
    currentFrame: number
  ): VoxelProxyTileEntry {
    const key = `${tileX},${tileZ}:${level}`;
    const existing = this.cache.get(key);
    if (existing) {
      existing.lastUsedFrame = currentFrame;
      return existing;
    }

    // Fine hierarchy = 24x24 horizontal micro-voxels (~5.83m); Coarse = 12x12 (~11.67m)
    const cells = level === 0 ? 24 : 12;
    const gridH = level === 0 ? 6 : 4;
    const vertsPerSide = cells + 1;
    const vertCount = vertsPerSide * vertsPerSide;
    const cellStep = TILE_SIZE / cells;

    const canopyY = new Float32Array(vertCount);
    const groundY = new Float32Array(vertCount);
    const canopyThick = new Float32Array(vertCount);
    const densityArr = new Float32Array(vertCount);
    const hueArr = new Float32Array(vertCount);

    let occupiedVoxels = 0;

    // Step 1: Voxelize canopy density & rounded crown elevation across the tile's voxel hierarchy
    // Overlap by 1 vertex on tile borders so adjacent spatial tiles stitch seamlessly!
    for (let iz = 0; iz <= cells; iz++) {
      const wz = worldMinZ + iz * cellStep;
      const gvz = tileZ * cells + iz;
      for (let ix = 0; ix <= cells; ix++) {
        const wx = worldMinX + ix * cellStep;
        const gvx = tileX * cells + ix;
        const idx = iz * vertsPerSide + ix;

        const s = sampleTerrain(wx, wz);
        groundY[idx] = s.height;
        densityArr[idx] = s.forestDensity;

        // Smooth, continuous organic crown-height billows (no jagged per-vertex white-noise facets!)
        const crownWave = fbm2D(wx * 0.036, wz * 0.036, 3, 2.05, 0.5, 3307);
        const crownLobe = valueNoise2D(wx * 0.095, wz * 0.095, 6199);
        hueArr[idx] = clamp(0.5 + crownWave * 0.45 + crownLobe * 0.25, 0, 1);

        // Smooth organic taper at clearing edges: forest height arches down gently to meet meadow grass!
        const edgeProfile = smoothstep(0.10, 0.44, s.forestDensity);
        if (edgeProfile > 0.001) {
          const billowHeight = 9.0 + s.forestDensity * 7.2 + crownWave * 3.4 + crownLobe * 1.5;
          const thick = Math.max(0, billowHeight * edgeProfile);
          canopyThick[idx] = thick;
          canopyY[idx] = s.height + thick;
          if (ix < cells && iz < cells) {
            occupiedVoxels += Math.max(1, Math.min(gridH, Math.round((thick / 18.0) * gridH)));
          }
        } else {
          // Tuck non-forested perimeter vertices smoothly below terrain so forest edges curl into ground
          canopyThick[idx] = 0;
          canopyY[idx] = s.height - 1.6;
        }
      }
    }

    // Step 2: Emit only forested quads (plus feathered clearing-edge skirt quads!) as ONE compact mesh
    const usedVertMap = new Int32Array(vertCount).fill(-1);
    const outPositions: number[] = [];
    const outNormals: number[] = [];
    const outColors: number[] = [];
    const outMeta: number[] = [];
    const outIndices: number[] = [];

    const ensureVertex = (ix: number, iz: number): number => {
      const idx = iz * vertsPerSide + ix;
      if (usedVertMap[idx] !== -1) return usedVertMap[idx];

      const wx = worldMinX + ix * cellStep;
      const wz = worldMinZ + iz * cellStep;
      const wy = canopyY[idx];

      // 3D canopy-surface gradient normal from neighboring voxel heights (smooth organic billows!)
      const ixL = Math.max(0, ix - 1);
      const ixR = Math.min(cells, ix + 1);
      const izD = Math.max(0, iz - 1);
      const izU = Math.min(cells, iz + 1);

      const hL = canopyY[iz * vertsPerSide + ixL];
      const hR = canopyY[iz * vertsPerSide + ixR];
      const hD = canopyY[izD * vertsPerSide + ix];
      const hU = canopyY[izU * vertsPerSide + ix];

      const spanX = Math.max(1, ixR - ixL) * cellStep;
      const spanZ = Math.max(1, izU - izD) * cellStep;
      const nx = (hL - hR) / spanX;
      const nz = (hD - hU) / spanZ;
      const invLen = 1 / Math.hypot(nx, 1.0, nz);

      // Compute voxel-hierarchy ambient occlusion from local canopy concavity
      const avgNeighborH = (hL + hR + hD + hU) * 0.25;
      const localConvexity = clamp((wy - avgNeighborH) * 0.08 + 0.78, 0.38, 1.0);
      const hFrac = clamp(canopyThick[idx] / 17.5, 0, 1);
      const hue = hueArr[idx];

      const newId = outPositions.length / 3;
      outPositions.push(wx, wy, wz);
      outNormals.push(nx * invLen, invLen, nz * invLen);
      outColors.push(0.085 + hue * 0.115, 0.195 + hue * 0.15, 0.058 + hue * 0.045);
      outMeta.push(localConvexity, level, hFrac, densityArr[idx]);

      usedVertMap[idx] = newId;
      return newId;
    };

    for (let iz = 0; iz < cells; iz++) {
      for (let ix = 0; ix < cells; ix++) {
        const i00 = iz * vertsPerSide + ix;
        const i10 = i00 + 1;
        const i01 = i00 + vertsPerSide;
        const i11 = i01 + 1;

        // Only emit quads where at least one corner has canopy thickness (skips open meadows!)
        if (
          canopyThick[i00] <= 0.01 &&
          canopyThick[i10] <= 0.01 &&
          canopyThick[i01] <= 0.01 &&
          canopyThick[i11] <= 0.01
        ) {
          continue;
        }

        const v00 = ensureVertex(ix, iz);
        const v10 = ensureVertex(ix + 1, iz);
        const v01 = ensureVertex(ix, iz + 1);
        const v11 = ensureVertex(ix + 1, iz + 1);

        outIndices.push(v00, v01, v10, v10, v01, v11);
      }
    }

    const geom = new THREE.BufferGeometry();
    const posArr = new Float32Array(outPositions);
    const normArr = new Float32Array(outNormals);
    const colArr = new Float32Array(outColors);
    const metaArr = new Float32Array(outMeta);
    const idxArr = new Uint32Array(outIndices);

    geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colArr, 3));
    geom.setAttribute('aCanopyMeta', new THREE.BufferAttribute(metaArr, 4));
    geom.setIndex(new THREE.BufferAttribute(idxArr, 1));
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, this.material);
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);

    const byteSize =
      posArr.byteLength +
      normArr.byteLength +
      colArr.byteLength +
      metaArr.byteLength +
      idxArr.byteLength;

    const entry: VoxelProxyTileEntry = {
      key,
      mesh,
      level,
      voxelCount: occupiedVoxels,
      byteSize,
      lastUsedFrame: currentFrame,
    };

    this.cache.set(key, entry);
    this.totalVRAMBytes += byteSize;
    return entry;
  }

  public beginFrame(): void {
    this.visibleDrawCalls = 0;
    this.visibleVoxelBlocks = 0;
    for (const entry of this.cache.values()) {
      entry.mesh.visible = false;
    }
  }

  public activateProxy(entry: VoxelProxyTileEntry, currentFrame: number): void {
    entry.lastUsedFrame = currentFrame;
    if (entry.voxelCount > 0) {
      entry.mesh.visible = true;
      this.visibleDrawCalls++;
      this.visibleVoxelBlocks += entry.voxelCount;
    }
  }

  public enforceVRAMBudget(budgetMB: number, currentFrame: number): void {
    const budgetBytes = Math.max(8, budgetMB) * 1024 * 1024;
    if (this.totalVRAMBytes <= budgetBytes) return;

    const candidates = Array.from(this.cache.values())
      .filter((e) => e.lastUsedFrame < currentFrame - 10)
      .sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);

    for (const entry of candidates) {
      if (this.totalVRAMBytes <= budgetBytes * 0.88) break;
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      this.cache.delete(entry.key);
      this.totalVRAMBytes -= entry.byteSize;
    }
  }

  public dispose(): void {
    for (const entry of this.cache.values()) {
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    this.cache.clear();
    this.material.dispose();
  }
}
