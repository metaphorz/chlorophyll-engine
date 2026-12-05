import * as THREE from 'three';
import {
  EngineSettings,
  TILE_SIZE,
  TileResidencyState,
  WORLD_HALF,
  WORLD_TILE_COUNT,
} from './EngineConfig';
import { ClusterGeometrySystem, TreeInstanceRecord } from './ClusterGeometrySystem';
import { VoxelProxySystem } from './VoxelProxySystem';
import { sampleHeight, sampleTerrain } from './TerrainField';
import { hash2D } from './Noise';

interface SpatialTile {
  ix: number;
  iz: number;
  index: number;
  minX: number;
  minZ: number;
  center: THREE.Vector3;
  box: THREE.Box3;
  radius: number;
  avgForestDensity: number;
  virtualTreeCount: number;
  state: TileResidencyState;
  treeCache: TreeInstanceRecord[] | null;
  lastClusterFrame: number;
}

export interface StreamingStats {
  totalTiles: number;
  clusterHighTiles: number;
  clusterMidTiles: number;
  voxelFineTiles: number;
  voxelCoarseTiles: number;
  culledTiles: number;
  virtualWorldTrees: number;
}

/**
 * Spatial Tile Streaming Manager.
 *
 * Implements Chlorophyll Engine's screen-footprint-driven streaming pipeline:
 *   - Partitions the 15.36 km² world into 28 x 28 = 784 spatial tiles (140m x 140m each).
 *   - Each frame, frustum-culls tiles and computes each tile's projected screen-space
 *     footprint in pixels.
 *   - Nearby tiles with large screen footprint stream individual tree cluster geometry
 *     into GPU instanced buffers (CLUSTER_HIGH / CLUSTER_MID).
 *   - Distant tiles below the screen-footprint threshold stream individual tree instances
 *     OUT of VRAM and activate their on-the-fly 3D Hierarchical Voxel Proxy tile
 *     (VOXEL_FINE / VOXEL_COARSE), rendering each distant forest tile as one aggregate unit.
 */
export class SpatialTileStreamer {
  public readonly tiles: SpatialTile[] = [];
  public readonly tileStateArray = new Uint8Array(WORLD_TILE_COUNT * WORLD_TILE_COUNT);
  public readonly virtualWorldTrees: number;

  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private frameCounter = 0;
  private lastActiveClusterSignature = '';

  constructor() {
    let totalVirtualTrees = 0;

    for (let iz = 0; iz < WORLD_TILE_COUNT; iz++) {
      const minZ = -WORLD_HALF + iz * TILE_SIZE;
      const cz = minZ + TILE_SIZE * 0.5;
      for (let ix = 0; ix < WORLD_TILE_COUNT; ix++) {
        const minX = -WORLD_HALF + ix * TILE_SIZE;
        const cx = minX + TILE_SIZE * 0.5;

        // Probe 5 sample points inside the tile to determine vertical AABB & forest coverage
        let minH = Infinity;
        let maxH = -Infinity;
        let sumForest = 0;
        const probes: [number, number][] = [
          [cx, cz],
          [minX + TILE_SIZE * 0.22, minZ + TILE_SIZE * 0.22],
          [minX + TILE_SIZE * 0.78, minZ + TILE_SIZE * 0.22],
          [minX + TILE_SIZE * 0.22, minZ + TILE_SIZE * 0.78],
          [minX + TILE_SIZE * 0.78, minZ + TILE_SIZE * 0.78],
        ];
        for (const [px, pz] of probes) {
          const s = sampleTerrain(px, pz);
          if (s.height < minH) minH = s.height;
          if (s.height > maxH) maxH = s.height;
          sumForest += s.forestDensity;
        }

        const avgForest = sumForest / probes.length;
        const box = new THREE.Box3(
          new THREE.Vector3(minX, minH - 5, minZ),
          new THREE.Vector3(minX + TILE_SIZE, maxH + 28, minZ + TILE_SIZE)
        );
        const center = new THREE.Vector3();
        box.getCenter(center);
        const radius = Math.hypot(TILE_SIZE * 0.5, (maxH - minH + 28) * 0.5, TILE_SIZE * 0.5);

        // Full 15km² micro-forest density scale (~1.1 trees/m² in dense canopy -> ~10M trees across forested tiles)
        const virtualTrees = Math.round(avgForest * TILE_SIZE * TILE_SIZE * 0.96);
        totalVirtualTrees += virtualTrees;

        this.tiles.push({
          ix,
          iz,
          index: iz * WORLD_TILE_COUNT + ix,
          minX,
          minZ,
          center,
          box,
          radius,
          avgForestDensity: avgForest,
          virtualTreeCount: virtualTrees,
          state: TileResidencyState.Culled,
          treeCache: null,
          lastClusterFrame: -100,
        });
      }
    }

    this.virtualWorldTrees = totalVirtualTrees;
  }

  /**
   * Generates deterministic individual tree instance records for a close-up spatial tile.
   */
  private getOrBuildTileTrees(tile: SpatialTile): TreeInstanceRecord[] {
    if (tile.treeCache) return tile.treeCache;

    const list: TreeInstanceRecord[] = [];
    // 16 x 16 jittered candidate grid inside each 140m tile -> lush overlapping broadleaf canopy
    const gridN = 16;
    const step = TILE_SIZE / gridN;

    for (let gz = 0; gz < gridN; gz++) {
      for (let gx = 0; gx < gridN; gx++) {
        const sx = tile.ix * 32 + gx;
        const sz = tile.iz * 32 + gz;
        const r1 = hash2D(sx, sz, 1103);
        const r2 = hash2D(sx, sz, 2207);
        const r3 = hash2D(sx, sz, 3313);

        const wx = tile.minX + (gx + 0.14 + r1 * 0.72) * step;
        const wz = tile.minZ + (gz + 0.14 + r2 * 0.72) * step;
        const s = sampleTerrain(wx, wz);

        if (s.forestDensity < 0.13) continue;
        // Organic Poisson-like thinning at forest edges so clearings feather naturally
        if (r3 > s.forestDensity * 1.15) continue;

        const scale = 0.85 + hash2D(sx, sz, 4421) * 0.62 + s.forestDensity * 0.25;
        const speciesHue = hash2D(sx, sz, 5527);
        list.push({
          x: wx,
          y: s.height - 0.35,
          z: wz,
          scale,
          rotationY: r1 * Math.PI * 2,
          speciesHue,
          seed: (sx * 73856093) ^ (sz * 19349663),
        });

        // Scatter lush leafy understory bushes along forest edges & beneath tree crowns (forest_edge.png!)
        if (hash2D(sx, sz, 8831) < 0.58) {
          const bx = wx + (r2 - 0.5) * 6.5;
          const bz = wz + (r1 - 0.5) * 6.5;
          const bs = sampleTerrain(bx, bz);
          if (bs.cliffFactor < 0.45 && bs.riverFactor < 0.2) {
            list.push({
              x: bx,
              y: bs.height - 0.12,
              z: bz,
              scale: 0.78 + r3 * 0.72,
              rotationY: r2 * Math.PI * 2,
              speciesHue: -(0.2 + speciesHue * 0.8), // negative flags understory Bush archetype
              seed: (sx * 19349663) ^ (sz * 83492791),
            });
          }
        }
      }
    }

    tile.treeCache = list;
    return list;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    viewportHeight: number,
    settings: EngineSettings,
    clusters: ClusterGeometrySystem,
    voxels: VoxelProxySystem
  ): StreamingStats {
    this.frameCounter++;
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const projScale = viewportHeight / (2 * Math.tan(fovRad * 0.5));
    // Tree Detail Scale widens close-up CLOD tile budgets & extends high-detail switch range
    const detailScale = Math.max(0.5, settings.treeDetailScale);
    const thresholdPx = settings.footprintThresholdPx / Math.sqrt(detailScale);
    const maxHighTiles = Math.round(18 * detailScale);
    const maxTotalClusterTiles = Math.round(44 * detailScale);

    let clusterHighTiles = 0;
    let clusterMidTiles = 0;
    let voxelFineTiles = 0;
    let voxelCoarseTiles = 0;
    let culledTiles = 0;

    const highTreeLists: TreeInstanceRecord[][] = [];
    const midTreeLists: TreeInstanceRecord[][] = [];
    const highIndices: number[] = [];
    const midIndices: number[] = [];
    const pendingProxyBuilds: { tile: SpatialTile; level: 0 | 1; dist: number }[] = [];
    const visibleTiles: { tile: SpatialTile; boxDist: number; screenFootprintPx: number }[] = [];

    voxels.beginFrame();

    // Pass 1: Frustum-cull all 784 tiles and measure exact nearest-surface distance & screen footprint
    for (let i = 0; i < this.tiles.length; i++) {
      const tile = this.tiles[i];

      if (!this.frustum.intersectsBox(tile.box)) {
        tile.state = TileResidencyState.Culled;
        this.tileStateArray[i] = TileResidencyState.Culled;
        culledTiles++;
        continue;
      }

      const boxDist = tile.box.distanceToPoint(camera.position);
      const effectiveDist = Math.max(25, boxDist + TILE_SIZE * 0.45);
      // Projected screen-space footprint diameter in pixels
      const screenFootprintPx = (tile.radius * 2 * projScale) / effectiveDist;
      visibleTiles.push({ tile, boxDist, screenFootprintPx });
    }

    // Pass 2: Sort visible tiles NEAREST-FIRST so close-up foreground tiles ALWAYS claim
    // CLOD High/Mid budgets before distant tiles (prevents far tiles stealing cluster slots on Ultra/Extreme!)
    visibleTiles.sort((a, b) => a.boxDist - b.boxDist);

    for (let v = 0; v < visibleTiles.length; v++) {
      const { tile, boxDist, screenFootprintPx } = visibleTiles[v];
      const i = tile.index;

      // Keep high-detail cluster geometry when tile spans a large screen footprint (or is immediately near camera);
      // stream out individual instances and switch to 3D Voxel Proxy once footprint shrinks!
      const forceNearHigh = boxDist < 175;
      if (
        (forceNearHigh || screenFootprintPx >= thresholdPx * 1.48) &&
        (forceNearHigh || highTreeLists.length < maxHighTiles)
      ) {
        tile.state = TileResidencyState.ClusterHigh;
        tile.lastClusterFrame = this.frameCounter;
        this.tileStateArray[i] = TileResidencyState.ClusterHigh;
        clusterHighTiles++;
        if (tile.avgForestDensity > 0.02) {
          highTreeLists.push(this.getOrBuildTileTrees(tile));
          highIndices.push(i);
        }
      } else if (
        screenFootprintPx >= thresholdPx &&
        highTreeLists.length + midTreeLists.length < maxTotalClusterTiles
      ) {
        tile.state = TileResidencyState.ClusterMid;
        tile.lastClusterFrame = this.frameCounter;
        this.tileStateArray[i] = TileResidencyState.ClusterMid;
        clusterMidTiles++;
        if (tile.avgForestDensity > 0.02) {
          midTreeLists.push(this.getOrBuildTileTrees(tile));
          midIndices.push(i);
        }
      } else {
        // Distant tile: evict CPU tree cache if idle & activate 3D Voxel Hierarchy Proxy!
        if (tile.treeCache && this.frameCounter - tile.lastClusterFrame > 120) {
          tile.treeCache = null;
        }

        if (!settings.enableVoxelProxies) {
          tile.state = TileResidencyState.Culled;
          this.tileStateArray[i] = TileResidencyState.Culled;
          culledTiles++;
          continue;
        }

        const level: 0 | 1 = screenFootprintPx >= thresholdPx * 0.34 ? 0 : 1;
        tile.state = level === 0 ? TileResidencyState.VoxelFine : TileResidencyState.VoxelCoarse;
        this.tileStateArray[i] = tile.state;
        if (level === 0) voxelFineTiles++;
        else voxelCoarseTiles++;

        if (tile.avgForestDensity > 0.02) {
          const cached = voxels.getOrCheckProxy(tile.ix, tile.iz, level);
          if (cached) {
            voxels.activateProxy(cached, this.frameCounter);
          } else {
            // Fall back momentarily to alternate level if cached while building desired level
            const alt = voxels.getOrCheckProxy(tile.ix, tile.iz, level === 0 ? 1 : 0);
            if (alt) voxels.activateProxy(alt, this.frameCounter);
            pendingProxyBuilds.push({ tile, level, dist: boxDist });
          }
        }
      }
    }

    // On-the-fly procedural proxy generation: prioritize closest unbuilt tiles, capped per frame for silky 60fps
    if (pendingProxyBuilds.length > 0) {
      pendingProxyBuilds.sort((a, b) => a.dist - b.dist);
      const maxBuildsPerFrame = this.frameCounter < 20 ? 36 : 10;
      const count = Math.min(maxBuildsPerFrame, pendingProxyBuilds.length);
      for (let k = 0; k < count; k++) {
        const { tile, level } = pendingProxyBuilds[k];
        const built = voxels.buildProxyTile(tile.ix, tile.iz, tile.minX, tile.minZ, level, this.frameCounter);
        voxels.activateProxy(built, this.frameCounter);
      }
    }

    // Re-upload GPU cluster instance buffers ONLY when the resident close-up tile set actually changes
    const sig = `H:${highIndices.join(',')}|M:${midIndices.join(',')}`;
    if (sig !== this.lastActiveClusterSignature) {
      this.lastActiveClusterSignature = sig;
      clusters.uploadActiveClusterTiles(highTreeLists, midTreeLists);
    }

    // Enforce configured LRU VRAM budget for unique proxy tiles
    if (this.frameCounter % 20 === 0) {
      voxels.enforceVRAMBudget(settings.vramBudgetMB, this.frameCounter);
    }

    return {
      totalTiles: this.tiles.length,
      clusterHighTiles,
      clusterMidTiles,
      voxelFineTiles,
      voxelCoarseTiles,
      culledTiles,
      virtualWorldTrees: this.virtualWorldTrees,
    };
  }
}
