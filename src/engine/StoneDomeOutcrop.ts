import * as THREE from 'three';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { fbm2D, hash2D, mulberry32, ridgedFbm2D, smoothstep } from './Noise';
import { getRiverCenterX, sampleHeight, WATER_LEVEL } from './TerrainField';

// Stone Mountain granite exfoliation dome world coordinates & dimensions
export const DOME_CENTER_X = 215;
export const DOME_CENTER_Z = -235;
export const DOME_RADIUS_X = 235;
export const DOME_RADIUS_Z = 162;
export const DOME_MAX_HEIGHT = 124;
export const DOME_ROT_RAD = -0.46;

/**
 * Evaluates the Stone Mountain granite exfoliation dome height contribution & rock exposure mask (0..1)
 * at any world (x, z). Shared by TerrainField and StoneDomeOutcrop.
 */
export function evaluateStoneDome(x: number, z: number): {
  lift: number;
  rockMask: number;
  summitSoilPocket: number;
} {
  const dx = x - DOME_CENTER_X;
  const dz = z - DOME_CENTER_Z;

  const cosR = Math.cos(DOME_ROT_RAD);
  const sinR = Math.sin(DOME_ROT_RAD);
  const u = dx * cosR - dz * sinR;
  const v = dx * sinR + dz * cosR;

  // Asymmetric whaleback exfoliation dome silhouette (Stone Mountain Photo 1)
  const uScale = u > 0 ? DOME_RADIUS_X * 1.15 : DOME_RADIUS_X * 0.86;
  const vScale = v > 0 ? DOME_RADIUS_Z * 0.82 : DOME_RADIUS_Z * 1.05;

  const nu = u / uScale;
  const nv = v / vScale;
  const r2 = nu * nu + nv * nv;
  if (r2 >= 1.18) {
    return { lift: 0, rockMask: 0, summitSoilPocket: 0 };
  }

  const r = Math.sqrt(r2);
  const radialFade = 1.0 - smoothstep(0.0, 1.04, r);

  const domeShape = Math.pow(radialFade, 0.72) * (1.0 - 0.14 * r * r);
  const steepFrontBoost = v > 0 ? smoothstep(0.05, 0.65, nv) * (1.0 - smoothstep(0.65, 1.0, r)) * 18.0 : 0.0;

  // Natural broad granite exfoliation ribs & subtle shallow weathering shelves
  const slabNoise = fbm2D(u * 0.011, v * 0.011, 3, 2.05, 0.5, 7309);
  const slabStep =
    Math.sin((r * 6.2 + slabNoise * 1.8) * Math.PI * 2) *
    1.35 *
    smoothstep(0.22, 0.85, r) *
    (1.0 - smoothstep(0.85, 1.02, r));

  const crag = ridgedFbm2D(x * 0.019, z * 0.019, 3, 2.05, 0.5, 8821) * 4.2 * radialFade;
  const lift = Math.max(0, domeShape * DOME_MAX_HEIGHT + steepFrontBoost + slabStep + crag);

  const edgeNoise = fbm2D(x * 0.018 + 3.1, z * 0.018 - 5.4, 3, 2.0, 0.5, 4127) * 0.14;
  const rockMask = 1.0 - smoothstep(0.68 + edgeNoise, 0.90 + edgeNoise, r);

  // Small weathered crest soil pocket supporting resilient summit trees (Photo 1)
  const pocketDist = Math.hypot((u - 18) * 0.9, (v + 10) * 1.15);
  const summitSoilPocket = 1.0 - smoothstep(14, 32, pocketDist);

  return { lift, rockMask, summitSoilPocket };
}

function createGraniteBoulderGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.0, 2);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = fbm2D(v.x * 1.8 + 4.1, v.z * 1.8 + v.y * 1.4 - 2.3, 3, 2.1, 0.5, 3119);
    const n2 = ridgedFbm2D(v.x * 3.2 - v.y * 2.1, v.z * 3.2 + 5.7, 2, 2.0, 0.5, 5171);
    const displace = 0.78 + n1 * 0.24 + n2 * 0.22;
    v.x *= displace * 1.28;
    v.y = Math.max(v.y, -0.45) * displace * 0.76;
    v.z *= displace * 1.08;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Photogrammetry-Textured Stone Mountain Granite Exfoliation Dome & Weathered Boulders.
 *
 * Uses dual-scale triplanar PBR mapping of real CC0 Poly Haven photogrammetry granite maps
 * (`granite_face_*` + `granite_boulder_*` diffuse, OpenGL normal, and roughness) combined
 * with Stone Mountain's subtle down-slope water-runoff / cyanobacteria streaking, pale
 * quartz-monzonite washes, and Chlorophyll Engine's 3D Voxel GI bounce lighting.
 */
export class StoneDomeOutcrop {
  public readonly group = new THREE.Group();
  private readonly domeMesh: THREE.Mesh;
  private readonly boulderMesh: THREE.InstancedMesh;
  private readonly textures: THREE.Texture[] = [];

  constructor(shared: SharedEngineUniforms) {
    const loader = new THREE.TextureLoader();
    const loadMap = (url: string, isSRGB: boolean) => {
      const tex = loader.load(url);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      this.textures.push(tex);
      return tex;
    };

    const base = import.meta.env.BASE_URL;
    const faceDiff = loadMap(`${base}assets/stone/granite_face_diff.jpg`, true);
    const faceNor = loadMap(`${base}assets/stone/granite_face_nor.jpg`, false);
    const faceRough = loadMap(`${base}assets/stone/granite_face_rough.jpg`, false);

    const boulderDiff = loadMap(`${base}assets/stone/granite_boulder_diff.jpg`, true);
    const boulderNor = loadMap(`${base}assets/stone/granite_boulder_nor.jpg`, false);
    const boulderRough = loadMap(`${base}assets/stone/granite_boulder_rough.jpg`, false);

    this.domeMesh = this.buildDomeMesh(shared, faceDiff, faceNor, faceRough, boulderDiff, boulderNor, boulderRough);
    this.boulderMesh = this.buildTalusBoulders(shared, boulderDiff, boulderNor, boulderRough);
    this.group.add(this.domeMesh, this.boulderMesh);
  }

  private buildDomeMesh(
    shared: SharedEngineUniforms,
    faceDiff: THREE.Texture,
    faceNor: THREE.Texture,
    faceRough: THREE.Texture,
    boulderDiff: THREE.Texture,
    boulderNor: THREE.Texture,
    boulderRough: THREE.Texture
  ): THREE.Mesh {
    const segs = 152;
    const vertsPerSide = segs + 1;
    const vertCount = vertsPerSide * vertsPerSide;

    const spanX = DOME_RADIUS_X * 2.35;
    const spanZ = DOME_RADIUS_Z * 2.55;
    const halfX = spanX * 0.5;
    const halfZ = spanZ * 0.5;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const domeMeta = new Float32Array(vertCount * 4);

    const cosInv = Math.cos(-DOME_ROT_RAD);
    const sinInv = Math.sin(-DOME_ROT_RAD);

    let pIdx = 0;
    let mIdx = 0;
    for (let iz = 0; iz <= segs; iz++) {
      const lv = -halfZ + (iz / segs) * spanZ;
      for (let ix = 0; ix <= segs; ix++) {
        const lu = -halfX + (ix / segs) * spanX;
        const wx = DOME_CENTER_X + (lu * cosInv - lv * sinInv);
        const wz = DOME_CENTER_Z + (lu * sinInv + lv * cosInv);

        const baseTerrainH = sampleHeight(wx, wz);
        const d = evaluateStoneDome(wx, wz);

        // Suppress exposed granite dome mesh where the river channel cuts past its western foot
        const waterClearance = smoothstep(WATER_LEVEL + 1.5, WATER_LEVEL + 9.0, baseTerrainH);
        const effectiveRockMask = d.rockMask * waterClearance;

        // Clean clearance above coarser global terrain across the rock face (zero poke-through!)
        const domeClearance = smoothstep(0.05, 0.35, effectiveRockMask) * 3.6;
        const skirtSink = (1.0 - smoothstep(0.02, 0.22, effectiveRockMask)) * 3.0;
        const wy = baseTerrainH + domeClearance - skirtSink;

        positions[pIdx++] = wx;
        positions[pIdx++] = wy;
        positions[pIdx++] = wz;

        const rNorm = Math.hypot(lu / DOME_RADIUS_X, lv / DOME_RADIUS_Z);
        const angle = Math.atan2(lv, lu);
        domeMeta[mIdx++] = effectiveRockMask;
        domeMeta[mIdx++] = d.summitSoilPocket;
        domeMeta[mIdx++] = rNorm;
        domeMeta[mIdx++] = angle;
      }
    }

    const indices: number[] = [];
    for (let iz = 0; iz < segs; iz++) {
      for (let ix = 0; ix < segs; ix++) {
        const a = iz * vertsPerSide + ix;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;
        if (
          domeMeta[a * 4] <= 0.005 &&
          domeMeta[b * 4] <= 0.005 &&
          domeMeta[c * 4] <= 0.005 &&
          domeMeta[d * 4] <= 0.005
        ) {
          continue;
        }
        indices.push(a, c, b, b, c, d);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('aDomeMeta', new THREE.BufferAttribute(domeMeta, 4));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    const mat = new THREE.ShaderMaterial({
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        ...shared,
        uDomeCenter: { value: new THREE.Vector3(DOME_CENTER_X, 0, DOME_CENTER_Z) },
        uDomeRot: { value: DOME_ROT_RAD },
        uFaceDiff: { value: faceDiff },
        uFaceNor: { value: faceNor },
        uFaceRough: { value: faceRough },
        uBoulderDiff: { value: boulderDiff },
        uBoulderNor: { value: boulderNor },
        uBoulderRough: { value: boulderRough },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aDomeMeta;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec4 vDomeMeta;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vDomeMeta = aDomeMeta;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        ${SHARED_GLSL_HELPERS}

        uniform vec3 uDomeCenter;
        uniform float uDomeRot;
        uniform sampler2D uFaceDiff;
        uniform sampler2D uFaceNor;
        uniform sampler2D uFaceRough;
        uniform sampler2D uBoulderDiff;
        uniform sampler2D uBoulderNor;
        uniform sampler2D uBoulderRough;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec4 vDomeMeta;

        vec3 triplanarColor(sampler2D tex, vec3 pos, vec3 w, float scale) {
          vec3 cx = texture2D(tex, pos.zy * scale).rgb;
          vec3 cy = texture2D(tex, pos.xz * scale).rgb;
          vec3 cz = texture2D(tex, pos.xy * scale).rgb;
          return cx * w.x + cy * w.y + cz * w.z;
        }

        // Whiteout triplanar OpenGL normal map blending into world space
        vec3 triplanarNormal(sampler2D norTex, vec3 pos, vec3 geomN, vec3 w, float scale, float strength) {
          vec3 tx = texture2D(norTex, pos.zy * scale).xyz * 2.0 - 1.0;
          vec3 ty = texture2D(norTex, pos.xz * scale).xyz * 2.0 - 1.0;
          vec3 tz = texture2D(norTex, pos.xy * scale).xyz * 2.0 - 1.0;

          tx.xy *= strength;
          ty.xy *= strength;
          tz.xy *= strength;

          vec3 nx = vec3(geomN.x, geomN.y + tx.y, geomN.z + tx.x);
          vec3 ny = vec3(geomN.x + ty.x, geomN.y, geomN.z + ty.y);
          vec3 nz = vec3(geomN.x + tz.x, geomN.y + tz.y, geomN.z);

          return normalize(nx * w.x + ny * w.y + nz * w.z);
        }

        void main() {
          float rockMask = vDomeMeta.x;
          float summitPocket = vDomeMeta.y;
          float radialNorm = vDomeMeta.z;

          if (rockMask < 0.01) discard;

          vec3 geomN = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);

          // Sharp triplanar blend weights
          vec3 triW = pow(abs(geomN), vec3(5.0));
          triW /= max(triW.x + triW.y + triW.z, 0.0001);

          // Local dome coordinates for natural down-slope rain runoff & mineral zones
          vec2 dXZ = vWorldPos.xz - uDomeCenter.xz;
          float cR = cos(uDomeRot);
          float sR = sin(uDomeRot);
          vec2 localUV = vec2(dXZ.x * cR - dXZ.y * sR, dXZ.x * sR + dXZ.y * cR);

          // 1. Dual-Scale Photogrammetry Granite Albedo (zero tiling repetition, real rock detail!)
          // Macro scale: fractured cliff sheet detail (granite_face_diff)
          vec3 faceMacro = triplanarColor(uFaceDiff, vWorldPos, triW, 0.016);
          // Mid/Fine scale: weathered pale quartz-monzonite granite (granite_boulder_diff)
          vec3 graniteMid = triplanarColor(uBoulderDiff, vWorldPos + vec3(13.7, 0.0, -9.2), triW, 0.044);
          vec3 graniteFine = triplanarColor(uBoulderDiff, vWorldPos * 1.0 + vec3(-21.3, 7.1, 14.5), triW, 0.14);

          // Re-grade the warm brown cliff photogrammetry scan into authentic cool silver-grey
          // Stone Mountain quartz monzonite while keeping real micro-cracks & warm iron accents!
          float faceLum = dot(faceMacro, vec3(0.30, 0.59, 0.11));
          vec3 coolFace = mix(vec3(faceLum * 1.15, faceLum * 1.17, faceLum * 1.21), faceMacro * 1.25, 0.28);

          float graniteLum = dot(graniteMid, vec3(0.30, 0.59, 0.11));
          vec3 coolGranite = mix(vec3(graniteLum * 1.08, graniteLum * 1.10, graniteLum * 1.13), graniteMid, 0.35);

          float patchBlend = fbmCloud(vWorldPos.xz * 0.018);
          vec3 photoRock = mix(coolGranite, coolFace, 0.38 + patchBlend * 0.28);
          // High-frequency real photographic mineral speckle breakup (prevents any flat areas!)
          photoRock *= mix(0.80, 1.20, dot(graniteFine, vec3(0.333)));

          // 2. Subtle, Authentic Stone Mountain Down-Slope Runoff & Bleached Quartz Veils (Photo 1 & 2)
          float warp = fbmCloud(localUV * 0.014) * 1.85;
          float runA = fbmCloud(vec2(localUV.x * 0.048 + warp, vWorldPos.y * 0.0065));
          float runB = fbmCloud(vec2(localUV.x * 0.145 - warp * 0.55, vWorldPos.y * 0.014 + 4.1));
          float runFine = vnoise2(vec2(localUV.x * 0.42 + warp * 0.3, vWorldPos.y * 0.025));
          float darkVeil = smoothstep(0.42, 0.78, runA * 0.48 + runB * 0.36 + runFine * 0.16);

          // Subtle pale silvery bleached quartz-wash streaks (Photo 1 center & Photo 2 right!)
          float quartzWash = smoothstep(0.58, 0.86, fbmCloud(vec2(localUV.x * 0.036 - warp * 0.4, vWorldPos.y * 0.008 + 8.3)));

          // Gentle warm sunlit buff flank weathering (Photo 1 far right flank)
          float warmFlank = smoothstep(0.35, 0.85, fbmCloud(vWorldPos.xz * 0.009 + vec2(3.4, -2.8)));
          photoRock = mix(photoRock, photoRock * vec3(1.12, 1.03, 0.92), warmFlank * 0.42);

          // Apply soft natural water-streak darkening & bleached quartz lift over the photogrammetry rock
          float flankMask = smoothstep(0.08, 0.48, radialNorm);
          vec3 albedo = mix(photoRock, photoRock * vec3(0.38, 0.42, 0.48), darkVeil * (0.42 + 0.34 * flankMask));
          albedo = mix(albedo, vec3(0.76, 0.77, 0.78) * (0.85 + 0.3 * graniteLum), quartzWash * 0.52);

          float autumn = clamp(uSeason, 0.0, 1.0);
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);

          // Summit weathered soil pocket & lower rim lichen transition (snow-dusted shelves in winter)
          vec3 mossFloor = mix(vec3(0.13, 0.22, 0.07), vec3(0.26, 0.22, 0.08), autumn * 0.65);
          float soilBlend = clamp(summitPocket * smoothstep(0.68, 0.90, geomN.y) * 0.88, 0.0, 0.88);
          albedo = mix(albedo, mossFloor, soilBlend);

          // Winter snow settling on flatter granite ledges & summit crest while steep dark granite walls stay exposed!
          float domeSnowNoise = fbmCloud(vWorldPos.xz * 0.055);
          float domeSnow = smoothstep(0.56, 0.84, geomN.y + (domeSnowNoise - 0.5) * 0.24) * smoothstep(0.16, 0.92, winter);
          albedo = mix(albedo, vec3(0.88, 0.92, 0.97), domeSnow * 0.90);

          // 3. Real Photogrammetry Triplanar Normal & Roughness Maps!
          vec3 nMacro = triplanarNormal(uFaceNor, vWorldPos, geomN, triW, 0.016, 1.35);
          vec3 nFine = triplanarNormal(uBoulderNor, vWorldPos + vec3(13.7, 0.0, -9.2), nMacro, triW, 0.068, 0.95);
          vec3 N = normalize(mix(nFine, geomN, soilBlend * 0.75));

          float roughMacro = triplanarColor(uFaceRough, vWorldPos, triW, 0.016).r;
          float roughFine = triplanarColor(uBoulderRough, vWorldPos, triW, 0.044).r;
          float roughness = clamp(mix(roughFine, roughMacro, 0.45) - quartzWash * 0.18, 0.32, 0.95);

          // Sample Chlorophyll's 3D Voxel GI & Canopy Light Filtering volume + drifting cloud shadows
          vec4 voxelGI = sampleVoxelGI(vWorldPos, N);
          float cloudShadow = sampleCloudShadow(vWorldPos);

          float ndotl = max(dot(N, uSunDir), 0.0);
          float directVis = mix(voxelGI.a, 1.0, 0.82) * cloudShadow;
          vec3 directLight = uSunColor * ndotl * directVis * 1.48;

          // Physically grounded Blinn-Phong specular driven by real photogrammetry roughness map
          vec3 H = normalize(uSunDir + V);
          float specPow = mix(96.0, 14.0, roughness * roughness);
          float specAmp = mix(0.26, 0.03, roughness);
          float spec = pow(max(dot(N, H), 0.0), specPow) * specAmp * directVis;

          // Sky hemisphere ambient + Chlorophyll 3D Voxel GI bounce
          float hemi = N.y * 0.5 + 0.5;
          vec3 skyAmb = mix(vec3(0.11, 0.13, 0.15), uSkyZenith * 0.40 + uSkyHorizon * 0.34, hemi);
          vec3 giBounce = voxelGI.rgb * uGIIntensity * 0.58;

          vec3 col = albedo * (directLight + skyAmb + giBounce) + uSunColor * spec;

          if (abs(uDebugMode - 3.0) < 0.1) {
            col = giBounce * 1.6 + vec3(0.08, 0.10, 0.12) * directVis;
          } else if (abs(uDebugMode - 1.0) < 0.1 || abs(uDebugMode - 4.0) < 0.1) {
            float lum = dot(col, vec3(0.299, 0.587, 0.114));
            col = vec3(lum * 0.72);
          }

          col = applyTileGridOverlay(col, vWorldPos);
          col = applyAerialPerspective(col, vWorldPos, cameraPosition);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  private buildTalusBoulders(
    shared: SharedEngineUniforms,
    boulderDiff: THREE.Texture,
    boulderNor: THREE.Texture,
    boulderRough: THREE.Texture
  ): THREE.InstancedMesh {
    const geom = createGraniteBoulderGeometry();
    const maxBoulders = 340;

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...shared,
        uBoulderDiff: { value: boulderDiff },
        uBoulderNor: { value: boulderNor },
        uBoulderRough: { value: boulderRough },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;
        ${SHARED_GLSL_HELPERS}

        uniform sampler2D uBoulderDiff;
        uniform sampler2D uBoulderNor;
        uniform sampler2D uBoulderRough;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        void main() {
          vec3 geomN = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 w = pow(abs(geomN), vec3(4.0));
          w /= max(w.x + w.y + w.z, 0.0001);

          float sc = 0.28;
          vec3 diff = texture2D(uBoulderDiff, vWorldPos.zy * sc).rgb * w.x
                    + texture2D(uBoulderDiff, vWorldPos.xz * sc).rgb * w.y
                    + texture2D(uBoulderDiff, vWorldPos.xy * sc).rgb * w.z;
          float lum = dot(diff, vec3(0.30, 0.59, 0.11));
          vec3 albedo = mix(vec3(lum * 1.06, lum * 1.09, lum * 1.14), diff, 0.38);

          vec3 tx = texture2D(uBoulderNor, vWorldPos.zy * sc).xyz * 2.0 - 1.0;
          vec3 ty = texture2D(uBoulderNor, vWorldPos.xz * sc).xyz * 2.0 - 1.0;
          vec3 tz = texture2D(uBoulderNor, vWorldPos.xy * sc).xyz * 2.0 - 1.0;
          vec3 N = normalize(
            vec3(geomN.x, geomN.y + tx.y, geomN.z + tx.x) * w.x +
            vec3(geomN.x + ty.x, geomN.y, geomN.z + ty.y) * w.y +
            vec3(geomN.x + tz.x, geomN.y + tz.y, geomN.z) * w.z
          );

          float winter = clamp(uSeason - 1.0, 0.0, 1.0);
          float rough = texture2D(uBoulderRough, vWorldPos.xz * sc).r;
          float moss = smoothstep(0.68, 0.92, N.y) * smoothstep(0.38, 0.72, vnoise2(vWorldPos.xz * 1.4));
          albedo = mix(albedo, vec3(0.16, 0.24, 0.09), moss * 0.45 * (1.0 - winter));
          float boulderSnow = smoothstep(0.45, 0.80, N.y) * smoothstep(0.14, 0.85, winter);
          albedo = mix(albedo, vec3(0.90, 0.94, 0.98), boulderSnow * 0.92);

          vec4 gi = sampleVoxelGI(vWorldPos, N);
          float sunVis = gi.a * sampleCloudShadow(vWorldPos);
          float ndotl = max(dot(N, uSunDir), 0.0);
          vec3 H = normalize(uSunDir + V);
          float spec = pow(max(dot(N, H), 0.0), mix(64.0, 14.0, rough)) * mix(0.22, 0.04, rough) * sunVis;

          vec3 skyAmb = mix(vec3(0.10, 0.12, 0.14), uSkyHorizon * 0.38 + uSkyZenith * 0.26, N.y * 0.5 + 0.5);
          vec3 col = albedo * (uSunColor * ndotl * sunVis * 1.42 + skyAmb + gi.rgb * uGIIntensity * 0.68) + uSunColor * spec;

          if (abs(uDebugMode - 3.0) < 0.1) col = gi.rgb * uGIIntensity * 1.4;
          col = applyAerialPerspective(col, vWorldPos, cameraPosition);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const mesh = new THREE.InstancedMesh(geom, mat, maxBoulders);
    const dummy = new THREE.Object3D();
    const rng = mulberry32(99103);
    let idx = 0;

    const cosInv = Math.cos(-DOME_ROT_RAD);
    const sinInv = Math.sin(-DOME_ROT_RAD);
    for (let i = 0; i < 190 && idx < maxBoulders; i++) {
      const ang = rng() * Math.PI * 2;
      const rad = 0.78 + rng() * 0.26;
      const lu = Math.cos(ang) * DOME_RADIUS_X * rad;
      const lv = Math.sin(ang) * DOME_RADIUS_Z * rad;
      const wx = DOME_CENTER_X + (lu * cosInv - lv * sinInv);
      const wz = DOME_CENTER_Z + (lu * sinInv + lv * cosInv);
      const wy = sampleHeight(wx, wz);
      if (wy < 22.0) continue;

      const s = 1.6 + Math.pow(rng(), 1.6) * 5.2;
      dummy.position.set(wx, wy - s * 0.52, wz);
      dummy.rotation.set((rng() - 0.5) * 0.4, rng() * Math.PI * 2, (rng() - 0.5) * 0.4);
      dummy.scale.set(s * (0.85 + rng() * 0.5), s * (0.65 + rng() * 0.4), s * (0.85 + rng() * 0.5));
      dummy.updateMatrix();
      mesh.setMatrixAt(idx++, dummy.matrix);
    }

    for (let i = 0; i < 50 && idx < maxBoulders; i++) {
      const a = hash2D(i, 17, 4099) * Math.PI * 2;
      const dist = 16 + rng() * 82;
      const wx = -195 + Math.cos(a) * dist;
      const wz = 155 + Math.sin(a) * dist;
      const wy = sampleHeight(wx, wz);
      const s = 0.8 + rng() * 2.1;
      dummy.position.set(wx, wy - s * 0.42, wz);
      dummy.rotation.set((rng() - 0.5) * 0.35, rng() * Math.PI * 2, (rng() - 0.5) * 0.35);
      dummy.scale.set(s * (0.9 + rng() * 0.45), s * (0.55 + rng() * 0.35), s * (0.85 + rng() * 0.45));
      dummy.updateMatrix();
      mesh.setMatrixAt(idx++, dummy.matrix);
    }

    // 3. Natural partially submerged river rocks & bank cobbles along the winding shoreline!
    for (let i = 0; i < 100 && idx < maxBoulders; i++) {
      const wz = -520 + rng() * 1040;
      const cx = getRiverCenterX(wz);
      const side = rng() < 0.5 ? -1 : 1;
      const bankOffset = side * (17 + rng() * 16);
      const wx = cx + bankOffset;
      const wy = sampleHeight(wx, wz);
      if (Math.abs(wy - WATER_LEVEL) > 3.2) continue;

      const s = 0.65 + Math.pow(rng(), 1.8) * 2.6;
      dummy.position.set(wx, wy - s * 0.35, wz);
      dummy.rotation.set((rng() - 0.5) * 0.3, rng() * Math.PI * 2, (rng() - 0.5) * 0.3);
      dummy.scale.set(s * (0.9 + rng() * 0.5), s * (0.45 + rng() * 0.35), s * (0.85 + rng() * 0.5));
      dummy.updateMatrix();
      mesh.setMatrixAt(idx++, dummy.matrix);
    }

    mesh.count = idx;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  public dispose(): void {
    this.domeMesh.geometry.dispose();
    (this.domeMesh.material as THREE.Material).dispose();
    this.boulderMesh.geometry.dispose();
    (this.boulderMesh.material as THREE.Material).dispose();
    for (const t of this.textures) t.dispose();
  }
}
