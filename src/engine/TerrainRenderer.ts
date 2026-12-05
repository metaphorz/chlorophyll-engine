import * as THREE from 'three';
import { sampleHeight, sampleNormal, sampleTerrain, getRiverCenterX, WATER_LEVEL } from './TerrainField';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { WORLD_HALF, WORLD_SIZE } from './EngineConfig';

/**
 * Renders the 15.36 km² (3920m x 3920m) Chlorophyll Engine landscape mesh
 * with lush meadows, mossy forest floors, rocky sheer cliffs, hiking trail,
 * Voxel GI bounce, cloud shadows, and animated central valley river water.
 */
export class TerrainRenderer {
  public readonly group = new THREE.Group();
  public readonly terrainMesh: THREE.Mesh;
  public readonly waterMesh: THREE.Mesh;
  public readonly tileStateTex: THREE.DataTexture;
  private readonly tileStateData: Uint8Array;
  private readonly rockDiffTex: THREE.Texture;
  private readonly rockNorTex: THREE.Texture;

  constructor(
    shared: SharedEngineUniforms,
    tileCount: number,
    terrainDataTex: THREE.DataTexture,
    terrainTexRes: number
  ) {
    // Small tileCount x tileCount texture encoding live TileResidencyState for Terrain debug overlays
    this.tileStateData = new Uint8Array(tileCount * tileCount * 4);
    this.tileStateTex = new THREE.DataTexture(this.tileStateData, tileCount, tileCount, THREE.RGBAFormat);
    this.tileStateTex.minFilter = THREE.NearestFilter;
    this.tileStateTex.magFilter = THREE.NearestFilter;
    this.tileStateTex.needsUpdate = true;

    const base = import.meta.env.BASE_URL;
    const loader = new THREE.TextureLoader();
    this.rockDiffTex = loader.load(`${base}assets/stone/granite_boulder_diff.jpg`);
    this.rockDiffTex.wrapS = THREE.RepeatWrapping;
    this.rockDiffTex.wrapT = THREE.RepeatWrapping;
    this.rockDiffTex.colorSpace = THREE.SRGBColorSpace;
    this.rockDiffTex.anisotropy = 4;

    this.rockNorTex = loader.load(`${base}assets/stone/granite_boulder_nor.jpg`);
    this.rockNorTex.wrapS = THREE.RepeatWrapping;
    this.rockNorTex.wrapT = THREE.RepeatWrapping;
    this.rockNorTex.anisotropy = 4;

    this.terrainMesh = this.buildTerrainMesh(shared, tileCount);
    this.waterMesh = this.buildRiverMesh(shared, terrainDataTex, terrainTexRes);

    this.group.add(this.terrainMesh);
    this.group.add(this.waterMesh);
  }

  public updateTileStates(states: Uint8Array): void {
    const n = states.length;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      this.tileStateData[o] = states[i] * 50;
      this.tileStateData[o + 1] = states[i] === 1 ? 255 : states[i] === 2 ? 180 : 0;
      this.tileStateData[o + 2] = states[i] >= 3 ? 255 : 0;
      this.tileStateData[o + 3] = 255;
    }
    this.tileStateTex.needsUpdate = true;
  }

  private buildTerrainMesh(shared: SharedEngineUniforms, tileCount: number): THREE.Mesh {
    const segs = 280;
    const vertsPerSide = segs + 1;
    const vertCount = vertsPerSide * vertsPerSide;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const biomeA = new Float32Array(vertCount * 4); // forestDensity, cliffFactor, pathFactor, meadowTint
    const biomeB = new Float32Array(vertCount * 2); // bankFactor, wildflowerDensity

    const tmpN = new THREE.Vector3();

    // Slightly denser vertex spacing toward the central valley while still spanning full 3920m x 3920m
    const mapCoord = (u: number): number => {
      const s = u * 2 - 1; // -1..1
      const warped = Math.sign(s) * (0.58 * Math.abs(s) + 0.42 * Math.pow(Math.abs(s), 1.65));
      return warped * WORLD_HALF;
    };

    let pIdx = 0;
    let bAIdx = 0;
    let bBIdx = 0;
    for (let iz = 0; iz <= segs; iz++) {
      const vz = iz / segs;
      const wz = mapCoord(vz);
      for (let ix = 0; ix <= segs; ix++) {
        const ux = ix / segs;
        const wx = mapCoord(ux);

        const s = sampleTerrain(wx, wz);
        sampleNormal(wx, wz, tmpN);

        positions[pIdx] = wx;
        positions[pIdx + 1] = s.height;
        positions[pIdx + 2] = wz;

        normals[pIdx] = tmpN.x;
        normals[pIdx + 1] = tmpN.y;
        normals[pIdx + 2] = tmpN.z;
        pIdx += 3;

        biomeA[bAIdx] = s.forestDensity;
        biomeA[bAIdx + 1] = s.cliffFactor;
        biomeA[bAIdx + 2] = s.pathFactor;
        biomeA[bAIdx + 3] = s.meadowTint;
        bAIdx += 4;

        biomeB[bBIdx] = s.bankFactor;
        biomeB[bBIdx + 1] = s.wildflowerDensity;
        bBIdx += 2;
      }
    }

    const indices = new Uint32Array(segs * segs * 6);
    let iIdx = 0;
    for (let iz = 0; iz < segs; iz++) {
      for (let ix = 0; ix < segs; ix++) {
        const a = iz * vertsPerSide + ix;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        indices[iIdx++] = a;
        indices[iIdx++] = c;
        indices[iIdx++] = b;
        indices[iIdx++] = b;
        indices[iIdx++] = c;
        indices[iIdx++] = d;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('aBiomeA', new THREE.BufferAttribute(biomeA, 4));
    geom.setAttribute('aBiomeB', new THREE.BufferAttribute(biomeB, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeBoundingSphere();

    const material = new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        uTileStateTex: { value: this.tileStateTex },
        uTileCount: { value: tileCount },
        uRockDiff: { value: this.rockDiffTex },
        uRockNor: { value: this.rockNorTex },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aBiomeA;
        attribute vec2 aBiomeB;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec4 vBiomeA;
        varying vec2 vBiomeB;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vBiomeA = aBiomeA;
          vBiomeB = aBiomeB;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        ${SHARED_GLSL_HELPERS}

        uniform sampler2D uTileStateTex;
        uniform float uTileCount;
        uniform sampler2D uRockDiff;
        uniform sampler2D uRockNor;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec4 vBiomeA;
        varying vec2 vBiomeB;

        void main() {
          vec3 N = normalize(vWorldNormal);
          float forestDensity = vBiomeA.x;
          float cliffFactor = vBiomeA.y;
          float pathFactor = vBiomeA.z;
          float meadowTint = vBiomeA.w;
          float bankFactor = vBiomeB.x;
          float flowerDensity = vBiomeB.y;

          // Multi-scale world-space micro-detail so hills stay crisp from 1m to 2000m
          float detailCoarse = vnoise2(vWorldPos.xz * 0.045);
          float detailMid = vnoise2(vWorldPos.xz * 0.28);
          float detailFine = vnoise2(vWorldPos.xz * 1.45);
          float micro = detailCoarse * 0.5 + detailMid * 0.35 + detailFine * 0.15;

          float autumn = clamp(uSeason, 0.0, 1.0);
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);

          // Naturalistic meadow greens shifting smoothly toward golden autumn fescue with autumn
          vec3 meadowBright = mix(vec3(0.25, 0.44, 0.105), vec3(0.42, 0.34, 0.11), autumn * 0.85);
          vec3 meadowRich = mix(vec3(0.14, 0.30, 0.072), vec3(0.28, 0.24, 0.075), autumn * 0.85);
          vec3 meadowCol = mix(meadowRich, meadowBright, clamp(meadowTint * 0.75 + micro * 0.35, 0.0, 1.0));

          // Colorful distant wildflower speckle on open meadows (fades out before winter)
          float flowerSpec = smoothstep(0.74, 0.93, detailFine) * flowerDensity * (1.0 - forestDensity);
          vec3 flowerCol = mix(vec3(0.95, 0.92, 0.62), vec3(0.82, 0.68, 0.94), step(0.65, detailMid));
          meadowCol = mix(meadowCol, flowerCol, flowerSpec * 0.36 * (1.0 - autumn * 0.65) * (1.0 - winter));

          // Rich dark humus + fallen dead-leaf litter carpet beneath broadleaf forest canopies!
          vec3 humus = mix(vec3(0.09, 0.14, 0.055), vec3(0.16, 0.12, 0.07), detailMid);
          float leafFleckA = smoothstep(0.48, 0.78, vnoise2(vWorldPos.xz * 2.4));
          float leafFleckB = smoothstep(0.55, 0.86, vnoise2(vWorldPos.xz * 5.8 + vec2(9.1, -3.7)));
          vec3 dryOakLeaf = vec3(0.28, 0.17, 0.075);
          vec3 russetLeaf = vec3(0.46, 0.21, 0.055);
          vec3 goldLeaf = vec3(0.56, 0.38, 0.085);
          vec3 deadLeaves = mix(dryOakLeaf, mix(russetLeaf, goldLeaf, detailCoarse), leafFleckB);
          float litterCoverage = clamp(0.26 + autumn * 0.68, 0.0, 0.95);
          vec3 forestFloor = mix(humus, deadLeaves, leafFleckA * litterCoverage);
          // Break up vertex-grid sawtooth edges using high-frequency world-space fBm breakup!
          float edgeBreakup = (fbmCloud(vWorldPos.xz * 0.085) - 0.5) * 0.42 + (detailMid - 0.5) * 0.18;
          float organicForest = clamp(forestDensity + edgeBreakup, 0.0, 1.0);
          vec3 albedo = mix(meadowCol, forestFloor, smoothstep(0.14, 0.66, organicForest));

          // Winding hiking dirt trail splat
          vec3 dirtPath = mix(vec3(0.42, 0.35, 0.25), vec3(0.54, 0.45, 0.33), detailMid);
          albedo = mix(albedo, dirtPath, smoothstep(0.15, 0.75, pathFactor + (detailMid - 0.5) * 0.16) * 0.85);

          // Organic wet cobble, river gravel & damp silt shoreline (eliminates straight artificial river edge!)
          float shoreNoise = (fbmCloud(vWorldPos.xz * 0.14) - 0.5) * 2.1 + (detailFine - 0.5) * 0.65;
          float heightAboveWater = (vWorldPos.y - ${WATER_LEVEL.toFixed(2)}) + shoreNoise;
          vec3 cobbleTex = texture2D(uRockDiff, vWorldPos.xz * 0.34).rgb;
          vec3 gravelDry = mix(vec3(0.36, 0.32, 0.25), cobbleTex * vec3(0.95, 0.90, 0.82), 0.75);
          vec3 mudWet = gravelDry * vec3(0.42, 0.40, 0.36);

          float gravelBand = clamp(max(bankFactor * 0.72, 1.0 - smoothstep(-0.5, 3.6, heightAboveWater)), 0.0, 1.0);
          float wetness = 1.0 - smoothstep(-0.2, 1.55, heightAboveWater);
          vec3 shoreCol = mix(gravelDry, mudWet, wetness);
          albedo = mix(albedo, shoreCol, gravelBand);

          // Real photogrammetry triplanar granite rock ONLY on genuinely sheer ledges (never gentle riverbanks!)
          vec3 triW = pow(abs(N), vec3(5.0));
          triW /= max(triW.x + triW.y + triW.z, 0.0001);

          float rockScale = 0.036;
          vec3 photoRock = texture2D(uRockDiff, vWorldPos.zy * rockScale).rgb * triW.x
                         + texture2D(uRockDiff, vWorldPos.xz * rockScale).rgb * triW.y
                         + texture2D(uRockDiff, vWorldPos.xy * rockScale).rgb * triW.z;
          float pLum = dot(photoRock, vec3(0.30, 0.59, 0.11));
          vec3 cliffCol = mix(vec3(pLum * 1.05, pLum * 1.07, pLum * 1.11), photoRock, 0.36);

          vec3 rnx = texture2D(uRockNor, vWorldPos.zy * rockScale).xyz * 2.0 - 1.0;
          vec3 rny = texture2D(uRockNor, vWorldPos.xz * rockScale).xyz * 2.0 - 1.0;
          vec3 rnz = texture2D(uRockNor, vWorldPos.xy * rockScale).xyz * 2.0 - 1.0;
          vec3 rockN = normalize(
            vec3(N.x, N.y + rnx.y, N.z + rnx.x) * triW.x +
            vec3(N.x + rny.x, N.y, N.z + rny.y) * triW.y +
            vec3(N.x + rnz.x, N.y + rnz.y, N.z) * triW.z
          );

          // High threshold keeps gentle meadows & grassy riverbanks lush green instead of grey walls!
          float slopeRock = smoothstep(0.54, 0.78, 1.0 - N.y);
          float rockMask = clamp(max(cliffFactor * 0.9, slopeRock), 0.0, 1.0);
          albedo = mix(albedo, cliffCol, rockMask);

          // Crisp winter snow blanket across meadows, forest floors & trails (organic edge breakup on riverbanks!)
          float snowDrift = (fbmCloud(vWorldPos.xz * 0.12) - 0.5) * 0.42 + (detailMid - 0.5) * 0.18;
          float snowSlope = smoothstep(0.44, 0.78, N.y + snowDrift * 0.48);
          float snowDryBank = smoothstep(-0.15, 0.95, heightAboveWater);
          float snowCover = smoothstep(0.06, 0.88, winter + snowDrift * 0.55 - rockMask * 0.38) * snowSlope * snowDryBank;
          vec3 snowAlbedo = mix(vec3(0.84, 0.89, 0.95), vec3(0.95, 0.97, 1.0), clamp(detailMid * 0.6 + detailFine * 0.4, 0.0, 1.0));
          albedo = mix(albedo, snowAlbedo, snowCover * 0.94);

          vec3 meadowN = normalize(N + vec3((detailMid - 0.5) * 0.15, 0.0, (detailFine - 0.5) * 0.15));
          vec3 pertN = normalize(mix(meadowN, rockN, rockMask * (1.0 - snowCover * 0.75)));

          // Sample Chlorophyll's 3D Voxel Global Illumination & Canopy Light Filtering volume
          vec4 voxelGI = sampleVoxelGI(vWorldPos, pertN);
          vec3 giBounce = voxelGI.rgb * uGIIntensity;
          float canopyTrans = voxelGI.a;
          float cloudShadow = sampleCloudShadow(vWorldPos);

          // Direct sun lighting filtered through 3D voxel canopy + cloud shadows
          float ndotl = max(dot(pertN, uSunDir), 0.0);
          // Slight wrap lighting on meadow grass so hillsides glow naturally like Frame 03
          float grassWrap = max((dot(pertN, uSunDir) + 0.18) / 1.18, 0.0);
          float diffuse = mix(grassWrap, ndotl, max(cliffFactor, slopeRock));
          float directVis = canopyTrans * cloudShadow;
          vec3 directLight = uSunColor * diffuse * directVis * 1.42;

          // Sky hemisphere ambient modulated by voxel canopy occlusion (cool icy shadows in winter)
          float hemi = pertN.y * 0.5 + 0.5;
          vec3 ambGround = mix(vec3(0.11, 0.17, 0.08), vec3(0.24, 0.30, 0.40), snowCover);
          vec3 skyAmb = mix(ambGround, uSkyZenith * 0.42 + uSkyHorizon * 0.28, hemi);
          skyAmb *= mix(0.45, 1.0, canopyTrans);

          // Combine direct + sky + 3D Voxel GI indirect bounce + damp shoreline pebble glint + snow sparkle
          vec3 Vcam = normalize(cameraPosition - vWorldPos);
          vec3 Hwet = normalize(uSunDir + Vcam);
          float wetSpec = pow(max(dot(pertN, Hwet), 0.0), 44.0) * wetness * gravelBand * directVis * 0.32;
          float snowGlint = pow(max(dot(pertN, Hwet), 0.0), 64.0) * smoothstep(0.68, 0.96, detailFine) * snowCover * directVis * 0.38;
          vec3 litColor = albedo * (directLight + skyAmb + giBounce * 0.72) + uSunColor * (wetSpec + snowGlint);

          // Debug View Modes
          if (abs(uDebugMode - 3.0) < 0.1) {
            // Voxel GI & Canopy Filtering view: pure indirect irradiance + filtered sun
            vec3 giOnly = giBounce * 1.4 + vec3(0.06, 0.12, 0.04) * canopyTrans;
            litColor = giOnly;
          } else if (abs(uDebugMode - 2.0) < 0.1) {
            // Tile Streaming Footprint heatmap overlay
            vec2 tileUV = clamp((vWorldPos.xz + uWorldHalf) / (uTileSize * uTileCount), 0.0, 0.9999);
            float stateCode = floor(texture2D(uTileStateTex, tileUV).r * 255.0 / 50.0 + 0.5);
            vec3 tint = vec3(0.25, 0.28, 0.32); // Culled / far
            if (stateCode > 0.5 && stateCode < 1.5) tint = vec3(0.18, 0.88, 0.35); // Cluster High
            else if (stateCode >= 1.5 && stateCode < 2.5) tint = vec3(0.88, 0.82, 0.22); // Cluster Mid
            else if (stateCode >= 2.5 && stateCode < 3.5) tint = vec3(0.18, 0.72, 0.96); // Voxel Fine
            else if (stateCode >= 3.5) tint = vec3(0.62, 0.38, 0.95); // Voxel Coarse
            litColor = mix(litColor * 0.45, tint, 0.58);
          } else if (abs(uDebugMode - 1.0) < 0.1) {
            // Desaturate ground slightly in Voxel Hierarchy mode so 3D voxel proxy blocks pop
            float lum = dot(litColor, vec3(0.299, 0.587, 0.114));
            litColor = mix(vec3(lum * 0.65), litColor * 0.65, 0.35);
          } else if (abs(uDebugMode - 4.0) < 0.1) {
            float lum = dot(litColor, vec3(0.299, 0.587, 0.114));
            litColor = vec3(lum * 0.52);
          }

          litColor = applyTileGridOverlay(litColor, vWorldPos);
          litColor = applyAerialPerspective(litColor, vWorldPos, cameraPosition);

          gl_FragColor = vec4(litColor, 1.0);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    return mesh;
  }

  private buildRiverMesh(
    shared: SharedEngineUniforms,
    terrainDataTex: THREE.DataTexture,
    terrainTexRes: number
  ): THREE.Mesh {
    const lengthSegs = 280;
    const widthSegs = 12;
    const riverHalfWidth = 54; // Wide enough to fill organic coves while depth-fading cleanly to 0 alpha at banks!

    const vertsX = widthSegs + 1;
    const vertsZ = lengthSegs + 1;
    const positions = new Float32Array(vertsX * vertsZ * 3);
    const riverUvs = new Float32Array(vertsX * vertsZ * 2); // (signed cross-channel meters, cumulative downstream arcLen meters)
    const flowDirs = new Float32Array(vertsX * vertsZ * 2); // unit downstream world tangent (tx, tz)

    let pIdx = 0;
    let uvIdx = 0;
    let fIdx = 0;
    let arcLen = 0;
    let prevCx = getRiverCenterX(-WORLD_HALF);
    let prevWz = -WORLD_HALF;

    for (let iz = 0; iz <= lengthSegs; iz++) {
      const tz = iz / lengthSegs;
      const wz = -WORLD_HALF + tz * WORLD_SIZE;
      const cx = getRiverCenterX(wz);
      if (iz > 0) {
        arcLen += Math.hypot(cx - prevCx, wz - prevWz);
      }
      prevCx = cx;
      prevWz = wz;

      // Exact unit downstream tangent along the curved river centerline (flows north -> south)
      const dxdz = (getRiverCenterX(wz + 2.5) - getRiverCenterX(wz - 2.5)) / 5.0;
      const invTan = 1 / Math.hypot(dxdz, 1.0);
      const tanX = dxdz * invTan;
      const tanZ = invTan;

      for (let ix = 0; ix <= widthSegs; ix++) {
        const tx = ix / widthSegs;
        const crossMeters = (tx * 2 - 1) * riverHalfWidth;
        const wx = cx + crossMeters;
        positions[pIdx++] = wx;
        positions[pIdx++] = WATER_LEVEL;
        positions[pIdx++] = wz;
        riverUvs[uvIdx++] = crossMeters;
        riverUvs[uvIdx++] = arcLen;
        flowDirs[fIdx++] = tanX;
        flowDirs[fIdx++] = tanZ;
      }
    }

    const indices = new Uint32Array(lengthSegs * widthSegs * 6);
    let idx = 0;
    for (let iz = 0; iz < lengthSegs; iz++) {
      for (let ix = 0; ix < widthSegs; ix++) {
        const a = iz * vertsX + ix;
        const b = a + 1;
        const c = a + vertsX;
        const d = c + 1;
        indices[idx++] = a;
        indices[idx++] = c;
        indices[idx++] = b;
        indices[idx++] = b;
        indices[idx++] = c;
        indices[idx++] = d;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aRiverUv', new THREE.BufferAttribute(riverUvs, 2));
    geom.setAttribute('aFlowDir', new THREE.BufferAttribute(flowDirs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...shared,
        uTerrainTex: { value: terrainDataTex },
        uTerrainTexRes: { value: terrainTexRes },
        uWorldSize: { value: WORLD_SIZE },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aRiverUv;
        attribute vec2 aFlowDir;

        varying vec3 vWorldPos;
        varying vec2 vRiverUv;
        varying vec2 vFlowDir;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vRiverUv = aRiverUv;
          vFlowDir = aFlowDir;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        ${SHARED_GLSL_HELPERS}

        uniform sampler2D uTerrainTex;
        uniform float uTerrainTexRes;
        uniform float uWorldSize;

        varying vec3 vWorldPos;
        varying vec2 vRiverUv;
        varying vec2 vFlowDir;

        // Nyquist band-limited multi-octave downstream river wave field:
        // Uses hardware screen-space pixel footprint (pxFootprint) to smoothly attenuate
        // high-frequency octaves before they alias — eliminating all distant Moiré shimmering!
        float riverWaveHeight(vec2 rUv, float t, float speedMult, float pxFootprint) {
          float flowT = t * speedMult;

          // Per-octave Nyquist attenuation (1.0 up close -> 0.0 once wavelength < 2.5 pixels)
          float att1 = 1.0 - smoothstep(1.10, 3.20, pxFootprint);
          float att2 = 1.0 - smoothstep(0.42, 1.35, pxFootprint);
          float att3 = 1.0 - smoothstep(0.16, 0.52, pxFootprint);
          float att4 = 1.0 - smoothstep(0.07, 0.22, pxFootprint);

          // Mild domain warp to break any geometric regularity into organic swirling river riffles
          vec2 warp = vec2(
            vnoise2(vec2(rUv.x * 0.24, (rUv.y - flowT * 1.15) * 0.16)) - 0.5,
            vnoise2(vec2(rUv.x * 0.24 + 13.7, (rUv.y - flowT * 1.15) * 0.16 + 5.2)) - 0.5
          ) * (1.25 * att1);

          // Octave 1: Broad elongated downstream swells (stretched along channel axis)
          float h = 0.0;
          if (att1 > 0.005) {
            vec2 p1 = vec2((rUv.x + warp.x) * 0.40, (rUv.y + warp.y - flowT * 1.65) * 0.21);
            p1 = mat2(0.92, 0.39, -0.39, 0.92) * p1;
            h += (vnoise2(p1) - 0.5) * 0.46 * att1;
          }
          // Octave 2: Mid-scale braided current riffles flowing downstream
          if (att2 > 0.005) {
            vec2 p2 = vec2((rUv.x - warp.x * 0.6) * 0.92, (rUv.y - flowT * 2.35) * 0.46);
            p2 = mat2(0.76, -0.65, 0.65, 0.76) * p2;
            h += (vnoise2(p2) - 0.5) * 0.30 * att2;
          }
          // Octave 3: Crisp surface wind/current chop advected downstream
          if (att3 > 0.005) {
            vec2 p3 = vec2(rUv.x * 2.10, (rUv.y - flowT * 3.05) * 1.12);
            p3 = mat2(0.62, 0.78, -0.78, 0.62) * p3;
            h += (vnoise2(p3) - 0.5) * 0.17 * att3;
          }
          // Octave 4: Fine close-up capillary sparkle ripples advected downstream
          if (att4 > 0.005) {
            vec2 p4 = vec2(rUv.x * 4.30, (rUv.y - flowT * 3.65) * 2.40);
            p4 = mat2(0.86, -0.51, 0.51, 0.86) * p4;
            h += (vnoise2(p4) - 0.5) * 0.08 * att4;
          }

          return 0.5 + h;
        }

        void main() {
          // Sample true riverbed elevation to compute organic per-pixel water depth!
          vec2 tUv = (vWorldPos.xz + uWorldHalf) / uWorldSize;
          tUv = tUv * ((uTerrainTexRes - 1.0) / uTerrainTexRes) + 0.5 / uTerrainTexRes;
          float bedH = texture2D(uTerrainTex, clamp(tUv, 0.0, 1.0)).r;

          // Screen-space pixel footprint in river meters (handles both distance AND grazing angles!)
          float camDist = distance(cameraPosition, vWorldPos);
          float pxFootprint = max(max(fwidth(vRiverUv.x), fwidth(vRiverUv.y)), camDist * 0.0022);
          float farSmooth = smoothstep(55.0, 260.0, camDist);

          // Organic shoreline edge perturbation (also band-limited at distance)
          float fineEdgeAtt = 1.0 - smoothstep(0.25, 0.90, pxFootprint);
          float edgeWave = (fbmCloud(vec2(vRiverUv.x * 0.22, (vRiverUv.y - uTime * 0.35) * 0.18)) - 0.5) * 0.65
                         + (vnoise2(vWorldPos.xz * 0.95) - 0.5) * 0.22 * fineEdgeAtt;
          float depth = (${WATER_LEVEL.toFixed(2)} - bedH) + edgeWave;

          // Discard dry bank pixels smoothly so ZERO straight polygon shoreline seam ever shows!
          if (depth <= 0.02) discard;

          vec3 V = normalize(cameraPosition - vWorldPos);
          float depthFactor = smoothstep(0.05, 2.4, depth);

          // Center of channel flows faster than drag-slowed shallow banks
          float speedMult = mix(0.55, 1.08, depthFactor);

          // Footprint-adaptive finite-difference gradient normal (eliminates grazing-angle Moiré!)
          float eps = clamp(max(0.20, pxFootprint * 0.52), 0.20, 1.8);
          float hC = riverWaveHeight(vRiverUv, uTime, speedMult, pxFootprint);
          float hX = riverWaveHeight(vRiverUv + vec2(eps, 0.0), uTime, speedMult, pxFootprint);
          float hY = riverWaveHeight(vRiverUv + vec2(0.0, eps), uTime, speedMult, pxFootprint);
          float dAcross = (hC - hX) / eps;
          float dDown = (hC - hY) / eps;

          // Rotate river-space normal gradient into world XZ using the curved centerline tangent
          vec2 fwd = normalize(vFlowDir);
          vec2 rgt = vec2(fwd.y, -fwd.x);
          float amp = mix(0.18, 0.34, depthFactor) * mix(1.0, 0.36, farSmooth);
          vec2 worldSlope = (rgt * dAcross + fwd * dDown) * amp;
          vec3 N = normalize(vec3(worldSlope.x, 1.0, worldSlope.y));

          float autumn = clamp(uSeason, 0.0, 1.0);
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);

          // Shallow clear amber-olive water transitioning smoothly into deep reflective river teal (colder slate-blue in winter)
          vec3 shallowTint = mix(vec3(0.16, 0.20, 0.14), vec3(0.20, 0.26, 0.32), winter);
          vec3 deepWater = mix(vec3(0.055, 0.105, 0.115), vec3(0.045, 0.075, 0.125), winter);
          vec3 waterBody = mix(shallowTint, deepWater, depthFactor);

          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
          // Subtle forest/sky reflection modulated by Fresnel
          vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, 0.42) * 0.82;
          vec3 forestRefl = mix(vec3(0.10, 0.18, 0.07), vec3(0.28, 0.17, 0.06), autumn * 0.8);
          forestRefl = mix(forestRefl, vec3(0.55, 0.62, 0.70), winter * 0.75);
          vec3 envRefl = mix(forestRefl, skyRefl, smoothstep(0.14, 0.84, fresnel));

          vec3 col = mix(waterBody, envRefl, clamp(0.16 + fresnel * 0.80, 0.0, 0.94));

          // Subtle elongated downstream current streaks in mid-channel (band-limited at distance)
          float streakAtt = 1.0 - smoothstep(0.75, 2.2, pxFootprint);
          float streakNoise = fbmCloud(vec2(vRiverUv.x * 0.58, (vRiverUv.y - uTime * 2.4 * speedMult) * 0.11));
          float currentStreak = smoothstep(0.60, 0.88, streakNoise) * smoothstep(0.50, 0.80, hC) * depthFactor * 0.15 * streakAtt;
          col = mix(col, vec3(0.82, 0.88, 0.92), currentStreak);

          // Delicate downstream-moving shoreline foam wisps + frosted winter shore ice rim
          float shoreBand = (1.0 - smoothstep(0.04, 0.55, depth)) * smoothstep(0.02, 0.12, depth);
          float foamNoise = fbmCloud(vec2(vRiverUv.x * 0.85, (vRiverUv.y - uTime * 1.15) * 0.42));
          float foam = shoreBand * smoothstep(0.46, 0.84, foamNoise) * 0.54 * (1.0 - farSmooth * 0.55);
          col = mix(col, vec3(0.84, 0.88, 0.90), foam);

          float iceNoise = fbmCloud(vWorldPos.xz * 0.35);
          float shoreIce = smoothstep(0.28, 0.92, winter) * (1.0 - smoothstep(0.15, 0.82 + iceNoise * 0.55, depth));
          col = mix(col, vec3(0.80, 0.88, 0.94), shoreIce * 0.82);

          // Specular antialiasing: relax specular exponent gently as ripples filter out at distance
          vec3 H = normalize(uSunDir + V);
          float specPow = mix(125.0, 32.0, farSmooth);
          float spec = pow(max(dot(N, H), 0.0), specPow) * sampleCloudShadow(vWorldPos) * (0.35 + 0.65 * depthFactor);
          col += uSunColor * spec * mix(1.30, 0.72, farSmooth);

          col = applyAerialPerspective(col, vWorldPos, cameraPosition);

          // Soft alpha feather at shallow edge so water blends organically over wet cobbles
          float alpha = clamp(smoothstep(0.02, 0.48, depth) + foam * 0.65, 0.0, 0.96);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    return mesh;
  }

  public dispose(): void {
    this.terrainMesh.geometry.dispose();
    (this.terrainMesh.material as THREE.Material).dispose();
    this.waterMesh.geometry.dispose();
    (this.waterMesh.material as THREE.Material).dispose();
    this.tileStateTex.dispose();
    this.rockDiffTex.dispose();
    this.rockNorTex.dispose();
  }
}
