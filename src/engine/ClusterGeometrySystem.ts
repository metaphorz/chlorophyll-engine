import * as THREE from 'three';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { buildBroadleafArchetypes, CLODTreeArchetype, TreeSpeciesKey } from './ProceduralTreeBuilder';

export interface TreeInstanceRecord {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotationY: number;
  speciesHue: number; // 0..1 broadleaf species & tint selector
  seed: number;
}

interface TreeBatch {
  speciesIndex: number;
  tier: 'high' | 'mid';
  mesh: THREE.InstancedMesh;
  metaAttr: THREE.InstancedBufferAttribute;
  maxInstances: number;
  leafCountPerTree: number;
}

const BASE = import.meta.env.BASE_URL;
const SPECIES_ASSETS: Record<TreeSpeciesKey, { leafUrl: string; barkUrl: string }> = {
  oak: { leafUrl: `${BASE}assets/leaves/LeafSet016.webp`, barkUrl: `${BASE}assets/bark/oak_color.jpg` },
  maple: { leafUrl: `${BASE}assets/leaves/LeafSet010.webp`, barkUrl: `${BASE}assets/bark/maple_color.jpg` },
  birch: { leafUrl: `${BASE}assets/leaves/LeafSet014.webp`, barkUrl: `${BASE}assets/bark/birch_color.jpg` },
  spruce: { leafUrl: `${BASE}assets/leaves/LeafSet019.webp`, barkUrl: `${BASE}assets/bark/spruce_color.jpg` },
};

/**
 * Close-Up Cluster-Based Geometry (CLOD) Tree System.
 *
 * Combines photorealistic ambientCG leaf-sheet cutouts & bark textures (from ~/code/games/forest)
 * on recursive 4-depth Oak, Maple/Beech, and Birch skeletons with Chlorophyll Engine's
 * screen-footprint spatial tile streaming & 3D Voxel Global Illumination.
 */
export class ClusterGeometrySystem {
  public readonly group = new THREE.Group();

  private readonly archetypes: CLODTreeArchetype[];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly batches: TreeBatch[] = [];
  private readonly dummy = new THREE.Object3D();

  public activeTreeCount = 0;
  public activeClusterCount = 0;
  public gpuBufferBytes = 0;

  constructor(shared: SharedEngineUniforms) {
    this.archetypes = buildBroadleafArchetypes();
    const loader = new THREE.TextureLoader();

    for (const arch of this.archetypes) {
      const assets = SPECIES_ASSETS[arch.speciesKey];

      const leafTex = loader.load(assets.leafUrl);
      leafTex.flipY = false; // rects.json UVs have v=0 at top (leaf tip), v=1 at bottom (stem)
      leafTex.colorSpace = THREE.SRGBColorSpace;
      leafTex.anisotropy = 8;
      leafTex.minFilter = THREE.LinearMipmapLinearFilter;
      leafTex.magFilter = THREE.LinearFilter;

      const barkTex = loader.load(assets.barkUrl);
      barkTex.wrapS = THREE.RepeatWrapping;
      barkTex.wrapT = THREE.RepeatWrapping;
      barkTex.colorSpace = THREE.SRGBColorSpace;
      barkTex.anisotropy = 4;

      this.textures.push(leafTex, barkTex);

      const mat = new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        uniforms: {
          ...shared,
          uLeafTex: { value: leafTex },
          uBarkTex: { value: barkTex },
        },
        vertexShader: /* glsl */ `
          attribute vec4 aTreeAttr; // (windFlex, leafRand, isLeaf 0=bark/1=leaf, localAO)
          attribute vec4 aInstMeta; // (speciesHue, seedNorm, tileState, speciesIndex)

          uniform float uTime;
          uniform float uWindStrength;

          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying vec3 vLocalPos;
          varying vec4 vTreeAttr;
          varying vec4 vInstMeta;

          vec3 rotAxis(vec3 v, vec3 axis, float a) {
            float c = cos(a);
            float s = sin(a);
            return v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
          }

          void main() {
            vUv = uv;
            vLocalPos = position;
            vTreeAttr = aTreeAttr;
            vInstMeta = aInstMeta;

            float windFlex = aTreeAttr.x;
            float leafRand = aTreeAttr.y;
            float isLeaf = aTreeAttr.z;

            // Natural arc sway pivoting from trunk base (branches bend cleanly without shearing)
            vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float phase = aInstMeta.y * 40.0;
            float gust = 0.55 + 0.45 * sin(uTime * 0.45 + instOrigin.x * 0.018 + instOrigin.z * 0.014);
            float reach = max(position.y, 0.5);
            float tip = windFlex * windFlex * uWindStrength * (0.012 * reach + 0.032);
            float ax = clamp(tip * gust * sin(uTime * 0.92 + phase) / reach, -0.24, 0.24);
            float az = clamp(tip * gust * 0.72 * cos(uTime * 0.74 + phase * 1.3) / reach, -0.24, 0.24);

            vec3 p = rotAxis(rotAxis(position, vec3(0.0, 0.0, -1.0), ax), vec3(1.0, 0.0, 0.0), az);
            vec3 n = rotAxis(rotAxis(normal, vec3(0.0, 0.0, -1.0), ax), vec3(1.0, 0.0, 0.0), az);

            if (isLeaf > 0.5) {
              float flutter = 0.018 * uWindStrength * (0.5 + gust) * windFlex;
              p += vec3(
                sin(uTime * 5.0 + leafRand * 60.0),
                sin(uTime * 6.4 + leafRand * 41.0),
                cos(uTime * 4.6 + leafRand * 77.0)
              ) * flutter;
            }

            vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * n);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          precision highp sampler3D;

          ${SHARED_GLSL_HELPERS}

          uniform sampler2D uLeafTex;
          uniform sampler2D uBarkTex;

          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          varying vec3 vLocalPos;
          varying vec4 vTreeAttr;
          varying vec4 vInstMeta;

          vec3 hsv2rgb(vec3 c) {
            vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
            vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
            return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
          }

          void main() {
            float leafRand = vTreeAttr.y;
            float isLeaf = vTreeAttr.z;
            float localAO = vTreeAttr.w;
            float speciesHue = vInstMeta.x;
            float tileState = vInstMeta.z;
            float speciesIdx = vInstMeta.w;

            vec3 N = normalize(vWorldNormal);
            vec3 V = normalize(cameraPosition - vWorldPos);
            vec4 voxelGI = sampleVoxelGI(vWorldPos, N);
            float cloudShadow = sampleCloudShadow(vWorldPos);

            float autumn = clamp(uSeason, 0.0, 1.0);
            float winter = clamp(uSeason - 1.0, 0.0, 1.0);
            bool isEvergreen = speciesIdx > 3.5;

            if (isLeaf < 0.5) {
              // Real photographic bark texture (oak / maple / birch / spruce) with moss -> winter snow on upper limbs!
              vec3 bark = texture2D(uBarkTex, vUv).rgb * (speciesIdx > 1.5 && speciesIdx < 2.5 ? 1.05 : 0.88);
              float footMoss = smoothstep(2.2, 0.1, vLocalPos.y) * 0.24 * (1.0 - winter);
              bark = mix(bark, vec3(0.10, 0.16, 0.06), footMoss);

              // Crisp winter snow resting on upper surfaces of branches & root flares
              float branchSnow = smoothstep(0.32, 0.78, N.y) * smoothstep(0.12, 0.75, winter) * 0.82;
              float rootSnow = smoothstep(1.4, 0.05, vLocalPos.y) * smoothstep(0.25, 0.85, winter) * 0.75;
              bark = mix(bark, vec3(0.88, 0.92, 0.97), max(branchSnow, rootSnow));

              float ndotl = max(dot(N, uSunDir), 0.0);
              vec3 direct = uSunColor * ndotl * voxelGI.a * cloudShadow * 1.28;
              vec3 ambBase = mix(vec3(0.08, 0.11, 0.055), vec3(0.18, 0.22, 0.28), winter);
              vec3 amb = mix(ambBase, uSkyHorizon * 0.36, N.y * 0.5 + 0.5) * localAO * voxelGI.a;
              vec3 col = bark * (direct + amb + voxelGI.rgb * uGIIntensity * 1.05 * localAO);

              if (abs(uDebugMode - 3.0) < 0.1) col = voxelGI.rgb * uGIIntensity * 1.4;
              else if (abs(uDebugMode - 4.0) < 0.1) col = vec3(0.48, 0.32, 0.18);

              col = applyAerialPerspective(col, vWorldPos, cameraPosition);
              gl_FragColor = vec4(col, 1.0);
              return;
            }

            // Deciduous winter leaf-drop: Birches & Maples bare out early, Oaks retain a few dried
            // marcescent brown leaves until deep winter; Evergreen Spruce NEVER sheds!
            if (!isEvergreen && winter > 0.02) {
              float shedRate = speciesIdx < 0.5 ? 0.90 : (speciesIdx > 2.5 ? 0.94 : 1.08);
              float dropThreshold = clamp(winter * shedRate + (speciesHue - 0.5) * 0.18, 0.0, 1.0);
              if (leafRand < dropThreshold) discard;
            }

            // Real photographic leaf / conifer sprig cutout
            vec4 leafPhoto = texture2D(uLeafTex, vUv);
            if (leafPhoto.a < 0.42) discard;

            float toneVar = 0.78 + 0.44 * (speciesHue * 0.6 + leafRand * 0.4);
            vec3 albedo;
            float snowCap = 0.0;

            if (isEvergreen) {
              // Evergreen Spruce stays lush deep pine-emerald year-round!
              // Real winter spruces accumulate snow in HORIZONTAL LAYERED SHELVES on top of every
              // bough tier from lower skirt to apex (with dark shadowed needles visible beneath each tier),
              // NOT just a dipped white top half (spherical outward N.y is negative on the lower half!).
              vec3 pineBase = leafPhoto.rgb * vec3(0.40, 0.58, 0.42) * toneVar;
              float radialOut = smoothstep(0.25, 2.1, length(vLocalPos.xz));
              float tierWaveA = sin(vLocalPos.y * 3.1 + speciesHue * 12.0 + vnoise2(vWorldPos.xz * 0.55) * 3.8);
              float tierWaveB = sin(vLocalPos.y * 6.4 - speciesHue * 7.0 + vnoise2(vWorldPos.xz * 1.35) * 2.6);
              float boughShelf = smoothstep(-0.15, 0.78, tierWaveA * 0.62 + tierWaveB * 0.38);
              float snowClump = vnoise2(vWorldPos.xz * 0.75 + vec2(vLocalPos.y * 0.65, -vLocalPos.y * 0.42));
              // Slight crown apex dusting + strong horizontal snow pillows on middle & lower outer boughs
              float apexHint = smoothstep(14.0, 21.5, vLocalPos.y) * 0.22;
              float outerCatch = mix(0.45, 1.0, radialOut);
              snowCap = smoothstep(0.26, 0.76, boughShelf * 0.68 + snowClump * 0.38 + apexHint)
                      * outerCatch
                      * smoothstep(0.14, 0.88, winter);
              albedo = mix(pineBase, vec3(0.90, 0.94, 0.98), snowCap * 0.86);
            } else {
              // Deciduous: Spring fresh buds & Georgia dogwood/redbud blossoms -> deep Summer -> Autumn -> Winter
              float spring = 1.0 - smoothstep(0.0, 0.24, uSeason);
              vec3 summerAlbedo = leafPhoto.rgb * vec3(0.66, 0.78, 0.58) * toneVar;
              if (speciesIdx > 1.5 && speciesIdx < 2.5) {
                summerAlbedo *= vec3(1.06, 1.12, 0.96); // fresh sunlit birch
              }
              // Tender bright yellow-green new spring leaves
              summerAlbedo *= mix(vec3(1.0), vec3(1.16, 1.22, 0.88), spring * 0.85);

              float photoLum = clamp(dot(leafPhoto.rgb, vec3(0.30, 0.59, 0.11)) * 2.1, 0.25, 1.45);
              // Subtle Georgia dogwood (creamy white) & eastern redbud (soft rose-pink) spring blooms
              bool isSpringBloom =
                (speciesIdx > 1.5 && speciesIdx < 2.5 && speciesHue > 0.64) ||
                (speciesIdx > 0.5 && speciesIdx < 1.5 && speciesHue > 0.55) ||
                (speciesIdx > 2.5 && speciesHue > 0.50);
              if (spring > 0.02 && isSpringBloom) {
                vec3 blossomCol = fract(speciesHue * 17.3) > 0.45
                  ? vec3(0.95, 0.94, 0.89)  // white flowering dogwood
                  : vec3(0.90, 0.56, 0.72); // pink eastern redbud
                float bloomAmt = smoothstep(0.14, 0.72, leafRand) * spring * 0.90;
                summerAlbedo = mix(summerAlbedo, blossomCol * clamp(photoLum * 1.0, 0.72, 1.32), bloomAmt);
              }
              vec3 autumnTint;
              if (speciesIdx > 1.5 && speciesIdx < 2.5) {
                autumnTint = mix(vec3(0.62, 0.44, 0.045), vec3(0.76, 0.56, 0.075), leafRand);
              } else if (speciesIdx > 0.5 && speciesIdx < 1.5) {
                autumnTint = mix(vec3(0.58, 0.12, 0.03), vec3(0.68, 0.32, 0.04), clamp(speciesHue * 0.55 + leafRand * 0.45, 0.0, 1.0));
              } else if (speciesIdx > 2.5) {
                autumnTint = mix(vec3(0.48, 0.14, 0.045), vec3(0.56, 0.36, 0.06), leafRand);
              } else {
                autumnTint = mix(vec3(0.44, 0.20, 0.045), vec3(0.58, 0.32, 0.055), leafRand);
              }

              float treeTurn = smoothstep(0.0, 1.0, autumn * 1.45 - speciesHue * 0.48 + (leafRand - 0.5) * 0.30);
              albedo = mix(summerAlbedo, autumnTint * photoLum, treeTurn);

              // Scattered dead brown leaves in autumn -> frosted dry russet on remaining winter leaves
              float deadThreshold = mix(0.965, 0.80, autumn);
              if (leafRand > deadThreshold || winter > 0.15) {
                vec3 deadCol = vec3(0.24, 0.15, 0.065) * photoLum;
                float deadMix = leafRand > deadThreshold ? 0.78 : smoothstep(0.15, 0.65, winter) * 0.88;
                albedo = mix(albedo, deadCol, deadMix);
              }
              snowCap = smoothstep(0.35, 0.78, N.y) * smoothstep(0.35, 0.9, winter) * 0.65;
              albedo = mix(albedo, vec3(0.88, 0.92, 0.97), snowCap);
            }

            float canopyTrans = mix(voxelGI.a, 1.0, localAO * 0.45);
            float ndotl = dot(N, uSunDir);
            float wrapDiffuse = clamp((ndotl + 0.35) / 1.35, 0.0, 1.0);
            vec3 directLight = uSunColor * wrapDiffuse * localAO * canopyTrans * cloudShadow * 1.55;

            // Waxy sunlit leaf specular highlight (or crisp ice/snow sparkle)
            vec3 H = normalize(uSunDir + V);
            float leafSpec = pow(max(dot(N, H), 0.0), mix(28.0, 42.0, snowCap)) * mix(0.15, 0.24, snowCap) * localAO * canopyTrans * cloudShadow;

            // Warm sun-filtered leaf translucency (muted on snow-covered evergreen caps)
            vec3 backDir = normalize(-uSunDir + N * 0.32);
            float sss = pow(clamp(dot(V, backDir), 0.0, 1.0), 3.0) * (0.35 + 0.65 * localAO) * (1.0 - snowCap * 0.75);
            vec3 translucency = albedo * vec3(1.45, 1.55, 0.45) * uSunColor * sss * cloudShadow * (isEvergreen ? 0.48 : 0.95);

            // Sky hemisphere ambient + Chlorophyll 3D Voxel GI bounce
            float hemi = N.y * 0.5 + 0.5;
            vec3 ambBot = mix(vec3(0.055, 0.105, 0.038), vec3(0.18, 0.22, 0.29), winter);
            vec3 skyAmb = mix(ambBot, uSkyZenith * 0.34 + uSkyHorizon * 0.24, hemi) * localAO;
            vec3 giBounce = voxelGI.rgb * uGIIntensity * (0.50 + 0.50 * localAO);

            vec3 col = albedo * (directLight + skyAmb + giBounce * 0.85)
                     + uSunColor * leafSpec
                     + translucency;

            // Debug View Modes
            if (abs(uDebugMode - 1.0) < 0.1) {
              col = mix(col, vec3(0.26, 0.74, 0.22) * (0.48 + 0.56 * wrapDiffuse), 0.28);
            } else if (abs(uDebugMode - 2.0) < 0.1) {
              vec3 stateTint = tileState < 1.5 ? vec3(0.15, 0.92, 0.38) : vec3(0.95, 0.84, 0.20);
              col = stateTint * (0.42 + 0.58 * wrapDiffuse * localAO);
            } else if (abs(uDebugMode - 3.0) < 0.1) {
              col = giBounce * 1.38 + vec3(0.20, 0.40, 0.10) * sss;
            } else if (abs(uDebugMode - 4.0) < 0.1) {
              vec3 clodCol = hsv2rgb(vec3(fract(leafRand * 1.618 + speciesIdx * 0.33), 0.72, 0.92));
              col = clodCol * (0.45 + 0.6 * wrapDiffuse * localAO);
            }

            col = applyAerialPerspective(col, vWorldPos, cameraPosition);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      this.materials.push(mat);

      const tiers: { tier: 'high' | 'mid'; geom: THREE.BufferGeometry; max: number; leaves: number }[] = [
        { tier: 'high', geom: arch.highGeometry, max: 7200, leaves: arch.highLeafCount },
        { tier: 'mid', geom: arch.midGeometry, max: 9600, leaves: arch.midLeafCount },
      ];
      for (const t of tiers) {
        const metaArr = new Float32Array(t.max * 4);
        const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);
        t.geom.setAttribute('aInstMeta', metaAttr);

        const mesh = new THREE.InstancedMesh(t.geom, mat, t.max);
        mesh.count = 0;
        mesh.frustumCulled = false;
        this.group.add(mesh);

        this.batches.push({
          speciesIndex: arch.speciesIndex,
          tier: t.tier,
          mesh,
          metaAttr,
          maxInstances: t.max,
          leafCountPerTree: t.leaves,
        });
      }
    }
  }

  public uploadActiveClusterTiles(
    highTiles: TreeInstanceRecord[][],
    midTiles: TreeInstanceRecord[][]
  ): void {
    const counts = new Int32Array(this.batches.length);
    const dummy = this.dummy;

    const pushTileGroup = (tiles: TreeInstanceRecord[][], isHigh: boolean) => {
      const stateVal = isHigh ? 1.0 : 2.0;
      for (let ti = 0; ti < tiles.length; ti++) {
        const list = tiles[ti];
        for (let i = 0; i < list.length; i++) {
          const tr = list[i];
          // Distribute species naturally: Oak, Maple/Beech, Birch, Evergreen Spruce (~22%) + Understory Bushes
          const speciesIdx =
            tr.speciesHue < 0
              ? 3
              : tr.speciesHue < 0.36
                ? 0
                : tr.speciesHue < 0.62
                  ? 1
                  : tr.speciesHue < 0.78
                    ? 2
                    : 4;
          const batchIdx = speciesIdx * 2 + (isHigh ? 0 : 1);
          const batch = this.batches[batchIdx];
          if (!batch) continue;
          const cur = counts[batchIdx];
          if (cur >= batch.maxInstances) continue;

          const s = tr.speciesHue < 0 ? tr.scale : tr.scale * 0.88;
          dummy.position.set(tr.x, tr.y, tr.z);
          dummy.rotation.set(0, tr.rotationY, 0);
          dummy.scale.set(s, s * (0.92 + ((tr.seed >>> 0) % 100) * 0.0018), s);
          dummy.updateMatrix();
          batch.mesh.setMatrixAt(cur, dummy.matrix);

          const meta = batch.metaAttr.array as Float32Array;
          const o = cur * 4;
          meta[o] = Math.abs(tr.speciesHue);
          meta[o + 1] = ((tr.seed >>> 0) % 1000) / 1000;
          meta[o + 2] = stateVal;
          meta[o + 3] = speciesIdx;
          counts[batchIdx] = cur + 1;
        }
      }
    };

    pushTileGroup(highTiles, true);
    pushTileGroup(midTiles, false);

    let totalTrees = 0;
    let totalLeafCards = 0;
    let totalBytes = 0;
    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b];
      const n = counts[b];
      batch.mesh.count = n;
      batch.mesh.instanceMatrix.needsUpdate = true;
      batch.metaAttr.needsUpdate = true;
      totalTrees += n;
      totalLeafCards += n * batch.leafCountPerTree;
      totalBytes += n * (64 + 16);
    }

    this.activeTreeCount = totalTrees;
    this.activeClusterCount = totalLeafCards;
    this.gpuBufferBytes = totalBytes;
  }

  public dispose(): void {
    for (const b of this.batches) b.mesh.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
