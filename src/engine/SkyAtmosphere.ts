import * as THREE from 'three';
import { SharedEngineUniforms } from './SharedShaderChunks';

/**
 * Procedural atmospheric sky dome with Rayleigh/Mie sun scattering,
 * crisp sun disc, and drifting volumetric-style cumulus clouds matching
 * the bright alpine-meadow atmosphere in Chlorophyll Engine.
 */
export class SkyAtmosphere {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;

  constructor(shared: SharedEngineUniforms) {
    const geom = new THREE.SphereGeometry(4800, 40, 24);
    this.material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTime: shared.uTime,
        uSunDir: shared.uSunDir,
        uSunColor: shared.uSunColor,
        uSkyZenith: shared.uSkyZenith,
        uSkyHorizon: shared.uSkyHorizon,
        uCloudCover: shared.uCloudCover,
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform float uCloudCover;

        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }

        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 5; i++) {
            v += a * noise2(p);
            p = m * p * 2.04 + vec2(13.4, 29.1);
            a *= 0.49;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float elev = max(dir.y, 0.0);

          // Rayleigh vertical sky gradient
          float zenithMix = pow(elev, 0.56);
          vec3 sky = mix(uSkyHorizon, uSkyZenith, zenithMix);

          // Mie forward scatter & glowing sun disc (Frame 08)
          float sunDot = max(dot(dir, uSunDir), 0.0);
          sky += uSunColor * pow(sunDot, 10.0) * 0.34;
          sky += uSunColor * pow(sunDot, 96.0) * 0.65;
          float sunDisc = smoothstep(0.9985, 0.9995, sunDot);
          sky += vec3(1.8, 1.72, 1.55) * sunDisc;

          // Multi-layered procedural cumulus & high cirrus clouds
          if (dir.y > 0.015) {
            vec2 skyPlane = dir.xz / (dir.y + 0.16);
            vec2 drift = vec2(uTime * 0.012, uTime * 0.006);

            // Soft high wispy cirrus
            float cirrus = fbm(skyPlane * 1.45 + drift * 0.5);
            float cirrusMask = smoothstep(0.58, 0.85, cirrus) * smoothstep(0.02, 0.25, dir.y) * 0.22;
            sky = mix(sky, vec3(0.94, 0.97, 1.0), cirrusMask);

            // Volumetric-lit fluffy cumulus puffs
            vec2 cUV = skyPlane * 0.88 + drift;
            float baseCloud = fbm(cUV);
            float detailCloud = fbm(cUV * 2.6 - drift * 0.7);
            float density = baseCloud * 0.72 + detailCloud * 0.28;

            float threshold = 0.69 - uCloudCover * 0.36;
            float cloudMask = smoothstep(threshold, threshold + 0.18, density);

            // Approximate self-shadowing by sampling slightly toward sun direction
            vec2 sunOffset = (uSunDir.xz / max(0.3, uSunDir.y)) * 0.07;
            float towardSun = fbm(cUV + sunOffset);
            float litFactor = clamp(1.0 - (towardSun - baseCloud) * 2.2, 0.35, 1.0);
            float silverLining = pow(sunDot, 6.0) * (1.0 - cloudMask * 0.5) * 0.32;

            vec3 cloudDark = mix(vec3(0.56, 0.64, 0.74), uSkyHorizon * 0.9, 0.45);
            vec3 cloudBright = vec3(1.0, 0.99, 0.96) * (0.95 + silverLining);
            vec3 cloudCol = mix(cloudDark, cloudBright, litFactor);

            // Soft horizon fade so clouds tuck naturally behind distant mountains
            float horizonFade = smoothstep(0.02, 0.22, dir.y);
            sky = mix(sky, cloudCol, cloudMask * horizonFade * 0.92);
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geom, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100;
  }

  public updatePosition(cameraPos: THREE.Vector3): void {
    this.mesh.position.copy(cameraPos);
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
