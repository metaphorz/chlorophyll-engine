import * as THREE from 'three';
import {
  CAMERA_PRESETS,
  DEFAULT_SETTINGS,
  EngineSettings,
  EngineTelemetry,
  TILE_SIZE,
  WORLD_AREA_KM2,
  WORLD_HALF,
  WORLD_TILE_COUNT,
} from './EngineConfig';
import { SharedEngineUniforms } from './SharedShaderChunks';
import { VoxelGISystem } from './VoxelGISystem';
import { SkyAtmosphere } from './SkyAtmosphere';
import { TerrainRenderer } from './TerrainRenderer';
import { ClusterGeometrySystem } from './ClusterGeometrySystem';
import { GPUGrassSystem } from './GPUGrassSystem';
import { StoneDomeOutcrop } from './StoneDomeOutcrop';
import { VoxelProxySystem } from './VoxelProxySystem';
import { SpatialTileStreamer } from './SpatialTileStreamer';
import { SeasonalParticleSystem } from './SeasonalParticleSystem';
import { AmbientAudioSystem } from './AmbientAudioSystem';
import { buildTerrainDataTexture, sampleHeight } from './TerrainField';

/**
 * ChlorophyllEngine — Three.js implementation of Toni Macaroni's Chlorophyll Engine methods:
 *   1. Close-Up Cluster-Based Geometry (3D CLOD broadleaf crowns + streaming meadow grass/wildflowers)
 *   2. Screen-Footprint Spatial Tile Streaming across a 15.36 km² landscape
 *   3. On-the-Fly Hierarchical 3D Voxel Proxy Tiles with LRU VRAM caching
 *   4. 3D Voxel Global Illumination & Canopy Light Filtering (WebGL2 Data3DTexture, zero RT)
 */
export class ChlorophyllEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly voxelGI: VoxelGISystem;
  private readonly sky: SkyAtmosphere;
  private readonly terrain: TerrainRenderer;
  private readonly terrainDataTex: THREE.DataTexture;
  private readonly stoneDome: StoneDomeOutcrop;
  private readonly clusters: ClusterGeometrySystem;
  private readonly gpuGrass: GPUGrassSystem;
  private readonly voxelProxies: VoxelProxySystem;
  private readonly particles: SeasonalParticleSystem;
  private readonly audio: AmbientAudioSystem;
  private readonly streamer: SpatialTileStreamer;
  private readonly sharedUniforms: SharedEngineUniforms;

  public settings: EngineSettings = { ...DEFAULT_SETTINGS };
  private telemetry: EngineTelemetry;
  private onTelemetry?: (t: EngineTelemetry) => void;

  // Camera & input state
  private yaw = 0;
  private pitch = 0;
  private readonly keys = new Set<string>();
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Smooth preset transition
  private transitionT = 1;
  private readonly transStartPos = new THREE.Vector3();
  private readonly transEndPos = new THREE.Vector3();
  private transStartYaw = 0;
  private transEndYaw = 0;
  private transStartPitch = 0;
  private transEndPitch = 0;

  // Timing & reduced motion
  private rafId = 0;
  private lastFrameTs = 0;
  private elapsedTime = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private smoothedFps = 60;
  private smoothedFrameMs = 16.6;
  private lastTelemetryEmit = 0;
  private prefersReducedMotion = false;
  private reducedMotionQuery: MediaQueryList;

  constructor(canvas: HTMLCanvasElement, onTelemetry?: (t: EngineTelemetry) => void) {
    this.canvas = canvas;
    this.onTelemetry = onTelemetry;

    // Respect user reduced-motion preference (Modern Web Guidance)
    this.reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.prefersReducedMotion = this.reducedMotionQuery.matches;
    this.reducedMotionQuery.addEventListener('change', (e) => {
      this.prefersReducedMotion = e.matches;
      if (e.matches) this.settings.autoOrbit = false;
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.4, 6200);

    // Initialize Chlorophyll subsystems
    this.voxelGI = new VoxelGISystem();

    this.sharedUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3() },
      uSunColor: { value: new THREE.Color(1.0, 0.96, 0.86) },
      uSkyZenith: { value: new THREE.Color(0.24, 0.50, 0.85) },
      uSkyHorizon: { value: new THREE.Color(0.74, 0.85, 0.95) },
      uFogColor: { value: new THREE.Color(0.60, 0.74, 0.86) },
      uGIIntensity: { value: this.settings.giIntensity },
      uCloudCover: { value: this.settings.cloudCover },
      uWindStrength: { value: this.settings.windStrength },
      uSeason: { value: this.settings.season },
      uDebugMode: { value: this.settings.debugMode },
      uShowTileGrid: { value: this.settings.showTileGridOverlay ? 1 : 0 },
      uTileSize: { value: TILE_SIZE },
      uWorldHalf: { value: WORLD_HALF },
      uVoxelGITex: { value: this.voxelGI.texture },
      uVoxelGIOrigin: { value: this.voxelGI.volumeOrigin },
      uVoxelGISize: { value: this.voxelGI.volumeSize },
    };

    this.sky = new SkyAtmosphere(this.sharedUniforms);
    this.terrainDataTex = buildTerrainDataTexture(512);
    this.terrain = new TerrainRenderer(this.sharedUniforms, WORLD_TILE_COUNT, this.terrainDataTex, 512);
    this.stoneDome = new StoneDomeOutcrop(this.sharedUniforms);
    this.clusters = new ClusterGeometrySystem(this.sharedUniforms);
    this.gpuGrass = new GPUGrassSystem(this.sharedUniforms, this.terrainDataTex, 512);
    this.voxelProxies = new VoxelProxySystem(this.sharedUniforms);
    this.particles = new SeasonalParticleSystem(this.sharedUniforms, this.terrainDataTex, 512);
    this.audio = new AmbientAudioSystem();
    this.streamer = new SpatialTileStreamer();

    this.scene.add(this.sky.mesh);
    this.scene.add(this.terrain.group);
    this.scene.add(this.stoneDome.group);
    this.scene.add(this.gpuGrass.group);
    this.scene.add(this.clusters.group);
    this.scene.add(this.voxelProxies.group);
    this.scene.add(this.particles.group);

    this.telemetry = {
      fps: 60,
      frameTimeMs: 16.6,
      drawCalls: 0,
      triangles: 0,
      virtualWorldTrees: this.streamer.virtualWorldTrees,
      worldAreaKm2: WORLD_AREA_KM2,
      totalTiles: WORLD_TILE_COUNT * WORLD_TILE_COUNT,
      clusterHighTiles: 0,
      clusterMidTiles: 0,
      voxelFineTiles: 0,
      voxelCoarseTiles: 0,
      culledTiles: 0,
      activeTreeInstances: 0,
      activeFoliageClusters: 0,
      activeGrassInstances: 0,
      voxelProxyDrawCalls: 0,
      voxelProxyBlocksVisible: 0,
      cachedProxyTiles: 0,
      vramUsedMB: 0,
      vramBudgetMB: this.settings.vramBudgetMB,
      giUpdateMs: 0,
      cameraPos: [0, 0, 0],
      cameraYawDeg: 0,
      cameraPitchDeg: 0,
      cameraFovDeg: 58,
    };

    this.syncLightingUniforms();
    this.gpuGrass.setDensity(this.settings.grassDensity);
    this.goToPreset('meadow-cliff', true);
    this.voxelGI.update(this.camera.position, this.sharedUniforms.uSunDir.value, this.settings.season, true);
    this.gpuGrass.update(this.camera.position);

    this.bindEvents();
    this.lastFrameTs = performance.now();
    this.loop(this.lastFrameTs);
  }

  public async setAudioEnabled(on: boolean): Promise<boolean> {
    return this.audio.setEnabled(on);
  }

  public isAudioEnabled(): boolean {
    return this.audio.isEnabled();
  }

  public isAudioAwaitingGesture(): boolean {
    return this.audio.isAwaitingGesture();
  }

  public setOnAudioStateChange(cb: () => void): void {
    this.audio.setOnStateChange(cb);
  }

  public setAudioVolume(v: number): void {
    this.audio.setVolume(v);
  }

  public updateSettings(partial: Partial<EngineSettings>): void {
    const prevSunEl = this.settings.sunElevationDeg;
    const prevSunAz = this.settings.sunAzimuthDeg;
    const prevGrass = this.settings.grassDensity;
    const prevRes = this.settings.resolutionScale;
    const prevSeason = this.settings.season;
    this.settings = { ...this.settings, ...partial };

    this.sharedUniforms.uGIIntensity.value = this.settings.giIntensity;
    this.sharedUniforms.uCloudCover.value = this.settings.cloudCover;
    this.sharedUniforms.uWindStrength.value = this.prefersReducedMotion ? 0 : this.settings.windStrength;
    this.sharedUniforms.uSeason.value = this.settings.season;
    this.sharedUniforms.uDebugMode.value = this.settings.debugMode;
    this.sharedUniforms.uShowTileGrid.value = this.settings.showTileGridOverlay ? 1 : 0;

    if (prevGrass !== this.settings.grassDensity) {
      this.gpuGrass.setDensity(this.settings.grassDensity);
    }

    if (prevRes !== this.settings.resolutionScale) {
      const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
      this.renderer.setPixelRatio(Math.max(0.5, baseDpr * this.settings.resolutionScale));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    }

    if (
      prevSunEl !== this.settings.sunElevationDeg ||
      prevSunAz !== this.settings.sunAzimuthDeg ||
      prevSeason !== this.settings.season
    ) {
      this.syncLightingUniforms();
      this.voxelGI.update(this.camera.position, this.sharedUniforms.uSunDir.value, this.settings.season, true);
    }
  }

  private syncLightingUniforms(): void {
    const el = THREE.MathUtils.degToRad(this.settings.sunElevationDeg);
    const az = THREE.MathUtils.degToRad(this.settings.sunAzimuthDeg);

    const sx = Math.cos(el) * Math.sin(az);
    const sy = Math.sin(el);
    const sz = Math.cos(el) * Math.cos(az);
    this.sharedUniforms.uSunDir.value.set(sx, sy, sz).normalize();

    // Dynamic golden-hour to crisp midday color palette (cools into crisp pale-blue winter air when season > 1)
    const midday = THREE.MathUtils.clamp((this.settings.sunElevationDeg - 6) / 36, 0, 1);
    const winter = THREE.MathUtils.clamp(this.settings.season - 1.0, 0, 1);

    const warmSun = new THREE.Color(1.0, 0.64, 0.34);
    const crispSun = new THREE.Color(1.0, 0.96, 0.87);
    const winterSun = new THREE.Color(0.95, 0.97, 1.0);
    this.sharedUniforms.uSunColor.value.copy(warmSun).lerp(crispSun, midday).lerp(winterSun, winter * 0.45);

    const duskZenith = new THREE.Color(0.14, 0.25, 0.48);
    const dayZenith = new THREE.Color(0.24, 0.50, 0.86);
    const winterZenith = new THREE.Color(0.32, 0.48, 0.72);
    this.sharedUniforms.uSkyZenith.value.copy(duskZenith).lerp(dayZenith, midday).lerp(winterZenith, winter * 0.55);

    const duskHorizon = new THREE.Color(0.86, 0.62, 0.48);
    const dayHorizon = new THREE.Color(0.75, 0.86, 0.96);
    const winterHorizon = new THREE.Color(0.79, 0.85, 0.92);
    this.sharedUniforms.uSkyHorizon.value.copy(duskHorizon).lerp(dayHorizon, midday).lerp(winterHorizon, winter * 0.65);

    const duskFog = new THREE.Color(0.68, 0.56, 0.52);
    const dayFog = new THREE.Color(0.60, 0.74, 0.86);
    const winterFog = new THREE.Color(0.76, 0.82, 0.89);
    this.sharedUniforms.uFogColor.value.copy(duskFog).lerp(dayFog, midday).lerp(winterFog, winter * 0.72);
  }

  public setCameraPose(x: number, y: number, z: number, yawDeg: number, pitchDeg: number, fovDeg?: number): void {
    this.camera.position.set(x, y, z);
    this.yaw = THREE.MathUtils.degToRad(yawDeg);
    this.pitch = THREE.MathUtils.clamp(THREE.MathUtils.degToRad(pitchDeg), -1.45, 1.45);
    if (fovDeg !== undefined && Number.isFinite(fovDeg)) {
      this.camera.fov = THREE.MathUtils.clamp(fovDeg, 20, 110);
      this.camera.updateProjectionMatrix();
    }
    this.transitionT = 1;
    this.applyCameraOrientation();
    this.voxelGI.update(this.camera.position, this.sharedUniforms.uSunDir.value, this.settings.season, true);
    this.gpuGrass.update(this.camera.position);
  }

  public goToPreset(presetId: string, instant = false): void {
    const preset = CAMERA_PRESETS.find((p) => p.id === presetId) ?? CAMERA_PRESETS[0];
    const [px, py, pz] = preset.position;
    const [lx, ly, lz] = preset.lookAt;

    const targetPos = new THREE.Vector3(px, py === 0 ? sampleHeight(px, pz) + (presetId === 'forest-floor' ? 1.75 : 1.9) : py, pz);
    const targetLook = new THREE.Vector3(lx, ly === 0 ? sampleHeight(lx, lz) + 12 : ly, lz);

    const dir = targetLook.clone().sub(targetPos).normalize();
    const targetYaw = Math.atan2(-dir.x, -dir.z);
    const targetPitch = Math.asin(THREE.MathUtils.clamp(dir.y, -0.95, 0.95));

    if (instant || this.prefersReducedMotion) {
      this.camera.position.copy(targetPos);
      this.yaw = targetYaw;
      this.pitch = targetPitch;
      this.transitionT = 1;
      this.applyCameraOrientation();
    } else {
      this.transStartPos.copy(this.camera.position);
      this.transEndPos.copy(targetPos);
      this.transStartYaw = this.yaw;
      this.transEndYaw = targetYaw;
      // Shortest angular path for yaw
      let dy = this.transEndYaw - this.transStartYaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      this.transEndYaw = this.transStartYaw + dy;
      this.transStartPitch = this.pitch;
      this.transEndPitch = targetPitch;
      this.transitionT = 0;
    }
  }

  private applyCameraOrientation(): void {
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;
    this.camera.rotation.z = 0;
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') {
      return;
    }
    this.keys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private handlePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.isDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.transitionT = 1;
    this.canvas.setPointerCapture(e.pointerId);
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (document.pointerLockElement === this.canvas) {
      this.yaw -= e.movementX * 0.0022;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0022, -1.45, 1.45);
      return;
    }
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.yaw -= dx * 0.0032;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0032, -1.45, 1.45);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (this.isDragging) {
      this.isDragging = false;
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if already released
      }
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.transitionT = 1;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const step = -Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 80) * 0.35;
    this.camera.position.addScaledVector(forward, step);
    this.clampCameraAboveTerrain();
  };

  private clampCameraAboveTerrain(): void {
    const limit = WORLD_HALF - 90;
    this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -limit, limit);
    this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -limit, limit);
    const groundY = sampleHeight(this.camera.position.x, this.camera.position.z);
    if (this.camera.position.y < groundY + 1.8) {
      this.camera.position.y = groundY + 1.8;
    }
    if (this.camera.position.y > 480) {
      this.camera.position.y = 480;
    }
  }

  private updateCameraMovement(dt: number): void {
    if (this.transitionT < 1) {
      this.transitionT = Math.min(1, this.transitionT + dt * 1.15);
      const t = this.transitionT * this.transitionT * (3 - 2 * this.transitionT);
      this.camera.position.lerpVectors(this.transStartPos, this.transEndPos, t);
      this.yaw = THREE.MathUtils.lerp(this.transStartYaw, this.transEndYaw, t);
      this.pitch = THREE.MathUtils.lerp(this.transStartPitch, this.transEndPitch, t);
      this.applyCameraOrientation();
      return;
    }

    if (this.settings.autoOrbit && !this.prefersReducedMotion && !this.isDragging && this.keys.size === 0) {
      const orbitAngle = this.elapsedTime * 0.085;
      const radius = 380;
      const ox = Math.cos(orbitAngle) * radius;
      const oz = Math.sin(orbitAngle) * radius;
      const targetY = Math.max(sampleHeight(ox, oz) + 65, 138);
      this.camera.position.lerp(new THREE.Vector3(ox, targetY, oz), Math.min(1, dt * 1.4));
      const lookDir = new THREE.Vector3(0, 42, -40).sub(this.camera.position).normalize();
      this.yaw = Math.atan2(-lookDir.x, -lookDir.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(lookDir.y, -0.9, 0.9));
      this.applyCameraOrientation();
      return;
    }

    this.applyCameraOrientation();

    const speed = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 135 : 42) * dt;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0);

    let moved = false;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) {
      this.camera.position.addScaledVector(forward, speed);
      moved = true;
    }
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) {
      this.camera.position.addScaledVector(forward, -speed);
      moved = true;
    }
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) {
      this.camera.position.addScaledVector(right, speed);
      moved = true;
    }
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) {
      this.camera.position.addScaledVector(right, -speed);
      moved = true;
    }
    if (this.keys.has('KeyE') || this.keys.has('Space')) {
      this.camera.position.addScaledVector(up, speed * 0.75);
      moved = true;
    }
    if (this.keys.has('KeyQ') || this.keys.has('ControlLeft')) {
      this.camera.position.addScaledVector(up, -speed * 0.75);
      moved = true;
    }

    if (moved) {
      this.clampCameraAboveTerrain();
    }
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = Math.min((now - this.lastFrameTs) / 1000, 0.1);
    this.lastFrameTs = now;

    if (!this.prefersReducedMotion) {
      this.elapsedTime += rawDt;
    }
    this.sharedUniforms.uTime.value = this.elapsedTime;
    this.sharedUniforms.uWindStrength.value = this.prefersReducedMotion ? 0 : this.settings.windStrength;

    this.updateCameraMovement(rawDt);
    this.sky.updatePosition(this.camera.position);

    // 1. Update sliding 3D Voxel Global Illumination clipmap if camera crossed voxel bounds
    this.voxelGI.update(this.camera.position, this.sharedUniforms.uSunDir.value, this.settings.season, false);

    // 2. Run Chlorophyll's screen-footprint Spatial Tile Streaming (Cluster Geometry <-> Voxel Proxy Tiles)
    const streamStats = this.streamer.update(
      this.camera,
      this.renderer.domElement.clientHeight || window.innerHeight,
      this.settings,
      this.clusters,
      this.voxelProxies
    );

    // 3. Snap GPU-procedural 3-ring grass clipmap tiles around camera (0ms CPU cost!)
    this.gpuGrass.update(this.camera.position);
    this.particles.setVisible(!this.prefersReducedMotion);

    // 3b. Update dynamic seasonal & spatial ambient soundscape (songbirds, winter wind, river)
    this.audio.update(
      this.elapsedTime,
      this.camera.position,
      this.settings.season,
      this.settings.windStrength
    );

    // 4. Sync terrain debug tile-state heatmap when needed
    if (this.settings.debugMode === 2) {
      this.terrain.updateTileStates(this.streamer.tileStateArray);
    }

    // 5. Render frame
    this.renderer.render(this.scene, this.camera);

    // Telemetry accumulation
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.25) {
      this.smoothedFps = this.fpsFrames / this.fpsAccum;
      this.smoothedFrameMs = (this.fpsAccum / this.fpsFrames) * 1000;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    if (this.onTelemetry && now - this.lastTelemetryEmit > 160) {
      this.lastTelemetryEmit = now;
      const giBytes = this.voxelGI.gridX * this.voxelGI.gridY * this.voxelGI.gridZ * 4;
      const totalVramMB =
        (this.voxelProxies.totalVRAMBytes + this.clusters.gpuBufferBytes + giBytes) / (1024 * 1024);

      this.telemetry = {
        fps: this.smoothedFps,
        frameTimeMs: this.smoothedFrameMs,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        virtualWorldTrees: streamStats.virtualWorldTrees,
        worldAreaKm2: WORLD_AREA_KM2,
        totalTiles: streamStats.totalTiles,
        clusterHighTiles: streamStats.clusterHighTiles,
        clusterMidTiles: streamStats.clusterMidTiles,
        voxelFineTiles: streamStats.voxelFineTiles,
        voxelCoarseTiles: streamStats.voxelCoarseTiles,
        culledTiles: streamStats.culledTiles,
        activeTreeInstances: this.clusters.activeTreeCount,
        activeFoliageClusters: this.clusters.activeClusterCount,
        activeGrassInstances: this.gpuGrass.activeBladeCount,
        voxelProxyDrawCalls: this.voxelProxies.visibleDrawCalls,
        voxelProxyBlocksVisible: this.voxelProxies.visibleVoxelBlocks,
        cachedProxyTiles: this.voxelProxies.getCachedTileCount(),
        vramUsedMB: totalVramMB,
        vramBudgetMB: this.settings.vramBudgetMB,
        giUpdateMs: this.voxelGI.lastUpdateMs,
        cameraPos: [
          Math.round(this.camera.position.x),
          Math.round(this.camera.position.y),
          Math.round(this.camera.position.z),
        ],
        cameraYawDeg: Math.round(((THREE.MathUtils.radToDeg(this.yaw) % 360) + 360) % 360),
        cameraPitchDeg: Math.round(THREE.MathUtils.radToDeg(this.pitch)),
        cameraFovDeg: Math.round(this.camera.fov),
      };
      this.onTelemetry(this.telemetry);
    }
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.voxelGI.dispose();
    this.sky.dispose();
    this.terrain.dispose();
    this.terrainDataTex.dispose();
    this.stoneDome.dispose();
    this.gpuGrass.dispose();
    this.clusters.dispose();
    this.voxelProxies.dispose();
    this.particles.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}
