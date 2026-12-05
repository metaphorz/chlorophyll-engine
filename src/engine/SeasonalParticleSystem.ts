import * as THREE from 'three';
import { SHARED_GLSL_HELPERS, SharedEngineUniforms } from './SharedShaderChunks';
import { WORLD_SIZE } from './EngineConfig';

// Exact LeafSet010 (Maple/Beech) cutout rectangles matching rects.json (flipY = false)
const AUTUMN_LEAF_RECTS: [number, number, number, number][] = [
  [0.065, 0.045, 0.47, 0.4625],
  [0.5675, 0.045, 0.9025, 0.4575],
  [0.595, 0.4975, 0.9025, 0.9725],
  [0.0725, 0.5, 0.4425, 0.985],
];

/**
 * GPU-Driven Seasonal Atmospheric Particles:
 *   1. Occasional tumbling photographic Autumn leaves (active around Peak Autumn)
 *      drifting & spiraling on intermittent breeze flurries.
 *   2. Occasional drifting Winter snowflakes (active in First Frost -> Deep Winter)
 *      with natural calm lulls and gentle wind-blown snow squalls.
 *
 * Both layers wrap seamlessly inside camera-centered 3D volumes entirely in the
 * vertex shader (0 ms CPU overhead, zero per-frame allocations, respects reduced motion).
 */
export class SeasonalParticleSystem {
  public readonly group = new THREE.Group();

  private readonly leafMesh: THREE.Mesh;
  private readonly leafGeom: THREE.InstancedBufferGeometry;
  private readonly leafMat: THREE.ShaderMaterial;
  private readonly leafTex: THREE.Texture;

  private readonly snowMesh: THREE.Mesh;
  private readonly snowGeom: THREE.InstancedBufferGeometry;
  private readonly snowMat: THREE.ShaderMaterial;

  constructor(
    shared: SharedEngineUniforms,
    terrainDataTex: THREE.DataTexture,
    terrainTexRes: number
  ) {
    const loader = new THREE.TextureLoader();
    this.leafTex = loader.load(`${import.meta.env.BASE_URL}assets/leaves/LeafSet010.webp`);
    this.leafTex.flipY = false;
    this.leafTex.colorSpace = THREE.SRGBColorSpace;
    this.leafTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.leafTex.magFilter = THREE.LinearFilter;

    const leafBundle = this.buildFallingLeaves(shared, this.leafTex, terrainDataTex, terrainTexRes);
    this.leafGeom = leafBundle.geom;
    this.leafMat = leafBundle.mat;
    this.leafMesh = leafBundle.mesh;

    const snowBundle = this.buildFallingSnow(shared, terrainDataTex, terrainTexRes);
    this.snowGeom = snowBundle.geom;
    this.snowMat = snowBundle.mat;
    this.snowMesh = snowBundle.mesh;

    this.group.add(this.leafMesh, this.snowMesh);
  }

  private buildFallingLeaves(
    shared: SharedEngineUniforms,
    leafTex: THREE.Texture,
    terrainDataTex: THREE.DataTexture,
    terrainTexRes: number
  ): { mesh: THREE.Mesh; geom: THREE.InstancedBufferGeometry; mat: THREE.ShaderMaterial } {
    const count = 1200;

    // Unit quad centered at origin
    const quadPos = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]);
    const quadUv = new Float32Array([
      0, 1,
      1, 1,
      1, 0,
      0, 0,
    ]);
    const indices = [0, 1, 2, 0, 2, 3];

    // Deterministic per-leaf attributes: seed4 (x0, y0, z0, phase) + uvRect (u0, v0, u1, v1)
    const seeds = new Float32Array(count * 4);
    const uvRects = new Float32Array(count * 4);
    let s = 48271;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      const o = i * 4;
      seeds[o] = rand();
      seeds[o + 1] = rand();
      seeds[o + 2] = rand();
      seeds[o + 3] = rand();
      const rect = AUTUMN_LEAF_RECTS[i % AUTUMN_LEAF_RECTS.length];
      uvRects[o] = rect[0];
      uvRects[o + 1] = rect[1];
      uvRects[o + 2] = rect[2];
      uvRects[o + 3] = rect[3];
    }

    const geom = new THREE.InstancedBufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(quadPos, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(quadUv, 2));
    geom.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geom.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(uvRects, 4));
    geom.setIndex(indices);
    geom.instanceCount = count;
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 5000);

    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...shared,
        uLeafTex: { value: leafTex },
        uTerrainTex: { value: terrainDataTex },
        uTerrainTexRes: { value: terrainTexRes },
        uWorldSize: { value: WORLD_SIZE },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        attribute vec4 aUvRect;

        uniform sampler2D uTerrainTex;
        uniform float uTerrainTexRes;
        uniform float uWorldSize;
        uniform float uWorldHalf;
        uniform float uTime;
        uniform float uWindStrength;
        uniform float uSeason;

        varying vec2 vUv;
        varying float vRand;
        varying float vAlpha;
        varying vec3 vWorldPos;

        mat3 rotEuler(float ax, float ay, float az) {
          float cx = cos(ax), sx = sin(ax);
          float cy = cos(ay), sy = sin(ay);
          float cz = cos(az), sz = sin(az);
          return mat3(
            cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
            cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
            -sy,     sx * cy,                cx * cy
          );
        }

        vec4 sampleTerrainGPU(vec2 xz) {
          vec2 uv = (xz + uWorldHalf) / uWorldSize;
          uv = uv * ((uTerrainTexRes - 1.0) / uTerrainTexRes) + 0.5 / uTerrainTexRes;
          return texture2D(uTerrainTex, clamp(uv, 0.0, 1.0));
        }

        void main() {
          // Active mainly in Early Autumn -> Peak Autumn -> early First Frost
          float autumnWindow = smoothstep(0.42, 0.86, uSeason) * (1.0 - smoothstep(1.12, 1.48, uSeason));
          // Occasional natural gust flurries (calm periods with lone drifting leaves + periodic showers)
          float gustWave = 0.5 + 0.5 * sin(uTime * 0.21 + 0.4) * cos(uTime * 0.13 - 0.8);
          float activeFrac = autumnWindow * mix(0.20, 0.90, smoothstep(0.22, 0.84, gustWave));

          if (autumnWindow <= 0.01 || aSeed.w > activeFrac) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }

          // Horizontal wrap around camera XZ, while vertical Y is strictly anchored from tree canopies DOWN to the ground!
          float spanXZ = 92.0;
          float wind = max(0.22, uWindStrength);
          float fallSpeed = 0.68 + aSeed.x * 0.58;
          float t = uTime;

          vec2 driftXZ = vec2(
            t * (1.15 + aSeed.z * 0.95) * wind + sin(t * (0.9 + aSeed.y) + aSeed.w * 20.0) * 1.5,
            t * (0.72 + aSeed.x * 0.60) * wind + cos(t * (0.75 + aSeed.z) + aSeed.w * 17.0) * 1.3
          );
          vec2 baseXZ = aSeed.xz * spanXZ + driftXZ;
          vec2 relXZ = mod(baseXZ - (cameraPosition.xz - spanXZ * 0.5), spanXZ) - spanXZ * 0.5;
          vec2 worldXZ = cameraPosition.xz + relXZ;

          // Sample true ground height & forest density — leaves ONLY detach from actual tree crowns (never 200 ft up in empty sky!)
          vec4 tSample = sampleTerrainGPU(worldXZ);
          float groundH = tSample.r;
          float forest = tSample.g;
          float forestMask = smoothstep(0.06, 0.28, forest);
          if (forestMask <= 0.01) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }

          // Fall strictly from canopy crown height (~16–19 m above ground) down to the forest floor!
          float canopyTop = 14.0 + forest * 5.0;
          float yRel = mod(aSeed.y * canopyTop - t * fallSpeed, canopyTop);
          vec3 center = vec3(worldXZ.x, groundH + 0.35 + yRel, worldXZ.y);

          // Natural 3D fluttering & tumbling around all 3 axes
          float phase = aSeed.w * 62.83;
          float rx = t * (1.6 + aSeed.x * 2.1) + phase;
          float ry = t * (1.2 + aSeed.y * 1.8) + phase * 1.3;
          float rz = sin(t * (2.2 + aSeed.z * 1.6) + phase) * 1.25;
          float size = 0.19 + aSeed.y * 0.16;
          vec3 offset = rotEuler(rx, ry, rz) * (position * size);

          vec3 wp = center + offset;
          vWorldPos = wp;
          vUv = mix(aUvRect.xy, aUvRect.zw, uv);
          vRand = aSeed.w;

          // Fade smoothly as leaves detach from upper boughs, land on the floor, or approach the lens/box edges
          float camDist = distance(center, cameraPosition);
          float boxFadeX = 1.0 - smoothstep(spanXZ * 0.36, spanXZ * 0.50, abs(relXZ.x));
          float boxFadeZ = 1.0 - smoothstep(spanXZ * 0.36, spanXZ * 0.50, abs(relXZ.y));
          float detachFade = 1.0 - smoothstep(canopyTop - 3.2, canopyTop, yRel);
          float groundFade = smoothstep(0.0, 1.4, yRel);
          float nearFade = smoothstep(1.5, 4.0, camDist);
          float flurryFade = smoothstep(activeFrac, max(0.0, activeFrac - 0.12), aSeed.w);
          vAlpha = autumnWindow * forestMask * boxFadeX * boxFadeZ * detachFade * groundFade * nearFade * flurryFade;

          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler3D;

        ${SHARED_GLSL_HELPERS}

        uniform sampler2D uLeafTex;

        varying vec2 vUv;
        varying float vRand;
        varying float vAlpha;
        varying vec3 vWorldPos;

        void main() {
          if (vAlpha < 0.02) discard;
          vec4 photo = texture2D(uLeafTex, vUv);
          if (photo.a < 0.42) discard;

          float lum = clamp(dot(photo.rgb, vec3(0.30, 0.59, 0.11)) * 2.15, 0.30, 1.45);
          // Warm autumn falling-leaf palette: crimson maple, burnt orange, golden birch, russet brown
          vec3 colA = vec3(0.72, 0.16, 0.04);
          vec3 colB = vec3(0.84, 0.42, 0.05);
          vec3 colC = vec3(0.88, 0.68, 0.09);
          vec3 colD = vec3(0.42, 0.23, 0.08);
          vec3 tint = vRand < 0.33
            ? mix(colA, colB, vRand * 3.0)
            : (vRand < 0.72 ? mix(colB, colC, (vRand - 0.33) / 0.39) : mix(colC, colD, (vRand - 0.72) / 0.28));

          vec3 albedo = tint * lum;
          vec3 lit = albedo * (uSunColor * 0.85 + uSkyHorizon * 0.35);
          lit = applyAerialPerspective(lit, vWorldPos, cameraPosition);
          gl_FragColor = vec4(lit, vAlpha * 0.95);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    return { mesh, geom, mat };
  }

  private buildFallingSnow(
    shared: SharedEngineUniforms,
    terrainDataTex: THREE.DataTexture,
    terrainTexRes: number
  ): { mesh: THREE.Mesh; geom: THREE.InstancedBufferGeometry; mat: THREE.ShaderMaterial } {
    const count = 3200;

    const quadPos = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]);
    const quadUv = new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]);
    const indices = [0, 1, 2, 0, 2, 3];

    const seeds = new Float32Array(count * 4);
    let s = 918273;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      seeds[o] = rand();
      seeds[o + 1] = rand();
      seeds[o + 2] = rand();
      seeds[o + 3] = rand();
    }

    const geom = new THREE.InstancedBufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(quadPos, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(quadUv, 2));
    geom.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geom.setIndex(indices);
    geom.instanceCount = count;
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 5000);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...shared,
        uTerrainTex: { value: terrainDataTex },
        uTerrainTexRes: { value: terrainTexRes },
        uWorldSize: { value: WORLD_SIZE },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;

        uniform sampler2D uTerrainTex;
        uniform float uTerrainTexRes;
        uniform float uWorldSize;
        uniform float uWorldHalf;
        uniform float uTime;
        uniform float uWindStrength;
        uniform float uSeason;

        varying vec2 vUv;
        varying float vAlpha;
        varying float vSparkle;

        float sampleGroundH(vec2 xz) {
          vec2 uv = (xz + uWorldHalf) / uWorldSize;
          uv = uv * ((uTerrainTexRes - 1.0) / uTerrainTexRes) + 0.5 / uTerrainTexRes;
          return texture2D(uTerrainTex, clamp(uv, 0.0, 1.0)).r;
        }

        void main() {
          float winter = clamp(uSeason - 1.0, 0.0, 1.0);
          float snowSeason = smoothstep(0.16, 0.85, winter);
          // Occasional gentle snow flurries & calm spells (so winter feels dynamic, not constant static noise!)
          float squallWave = 0.5 + 0.5 * sin(uTime * 0.15 + 0.9) * cos(uTime * 0.085 - 0.5);
          float activeFrac = snowSeason * mix(0.24, 0.95, smoothstep(0.18, 0.86, squallWave));

          if (snowSeason <= 0.01 || aSeed.w > activeFrac) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }

          vec3 boxSize = vec3(72.0, 34.0, 72.0);
          float wind = 0.35 + uWindStrength * 1.15;
          float fallSpeed = 1.05 + aSeed.x * 1.15;
          float t = uTime;

          vec3 drift = vec3(
            t * (1.8 + aSeed.z * 1.6) * wind + sin(t * (1.1 + aSeed.y) + aSeed.w * 25.0) * 1.35,
            -t * fallSpeed,
            t * (1.1 + aSeed.x * 0.9) * wind + cos(t * (0.9 + aSeed.z) + aSeed.w * 19.0) * 1.15
          );
          vec3 baseWorld = aSeed.xyz * boxSize + drift;
          vec3 rel = mod(baseWorld - (cameraPosition - boxSize * 0.5), boxSize) - boxSize * 0.5;
          rel.y += 3.0;
          vec3 center = cameraPosition + rel;

          // Snow falls from the sky and disappears cleanly upon touching the ground
          float groundH = sampleGroundH(center.xz);
          float aboveGround = smoothstep(groundH, groundH + 1.2, center.y);
          if (aboveGround <= 0.01) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }

          // Camera-facing soft snowflake billboard
          vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          float size = 0.075 + aSeed.y * 0.105;
          vec3 wp = center + camRight * (position.x * size) + camUp * (position.y * size);

          vUv = uv;
          vSparkle = 0.75 + 0.25 * sin(t * 4.5 + aSeed.w * 50.0);

          float camDist = length(rel);
          float boxFadeX = 1.0 - smoothstep(boxSize.x * 0.36, boxSize.x * 0.50, abs(rel.x));
          float boxFadeZ = 1.0 - smoothstep(boxSize.z * 0.36, boxSize.z * 0.50, abs(rel.z));
          float boxFadeY = 1.0 - smoothstep(boxSize.y * 0.34, boxSize.y * 0.50, abs(rel.y - 3.0));
          float nearFade = smoothstep(1.8, 4.5, camDist);
          float flurryFade = smoothstep(activeFrac, max(0.0, activeFrac - 0.14), aSeed.w);
          vAlpha = snowSeason * aboveGround * boxFadeX * boxFadeZ * boxFadeY * nearFade * flurryFade * 0.88;

          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        uniform vec3 uSunColor;
        uniform vec3 uSkyHorizon;

        varying vec2 vUv;
        varying float vAlpha;
        varying float vSparkle;

        void main() {
          if (vAlpha < 0.02) discard;
          vec2 d = vUv * 2.0 - 1.0;
          float r2 = dot(d, d);
          if (r2 > 1.0) discard;
          float soft = pow(1.0 - r2, 1.6);
          vec3 snowCol = mix(uSkyHorizon * 0.95, vec3(0.98, 0.99, 1.0), 0.72) * (0.88 + 0.16 * uSunColor) * vSparkle;
          gl_FragColor = vec4(snowCol, vAlpha * soft);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    return { mesh, geom, mat };
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public dispose(): void {
    this.leafGeom.dispose();
    this.leafMat.dispose();
    this.leafTex.dispose();
    this.snowGeom.dispose();
    this.snowMat.dispose();
  }
}
