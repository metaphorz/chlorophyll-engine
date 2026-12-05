export enum DebugViewMode {
  LitFinal = 0,
  VoxelHierarchy = 1,
  TileStreaming = 2,
  VoxelGI = 3,
  ClusterGeometry = 4,
}

export enum TileResidencyState {
  Culled = 0,
  ClusterHigh = 1,
  ClusterMid = 2,
  VoxelFine = 3,
  VoxelCoarse = 4,
}

export interface EngineSettings {
  debugMode: DebugViewMode;
  /** Screen-space footprint threshold (pixels) below which a tile streams out clusters and switches to a 3D Voxel Proxy */
  footprintThresholdPx: number;
  /** Live GPU grass density multiplier (0.25x .. 3.0x -> up to 1.12M live 3D grass blades) */
  grassDensity: number;
  /** Close-up CLOD tree streaming budget & density multiplier (0.5x .. 2.5x) */
  treeDetailScale: number;
  /** Internal render resolution scale relative to display pixel ratio (0.5x .. 1.5x) */
  resolutionScale: number;
  /** Toggle Chlorophyll's on-the-fly 3D Voxel Proxy tiles for distant forests */
  enableVoxelProxies: boolean;
  /** Season blend: 0.0 = Lush Summer, 1.0 = Peak Autumn, 2.0 = Deep Winter */
  season: number;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  giIntensity: number;
  cloudCover: number;
  windStrength: number;
  vramBudgetMB: number;
  autoOrbit: boolean;
  showTileGridOverlay: boolean;
}

export interface EngineTelemetry {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  virtualWorldTrees: number;
  worldAreaKm2: number;
  totalTiles: number;
  clusterHighTiles: number;
  clusterMidTiles: number;
  voxelFineTiles: number;
  voxelCoarseTiles: number;
  culledTiles: number;
  activeTreeInstances: number;
  activeFoliageClusters: number;
  activeGrassInstances: number;
  voxelProxyDrawCalls: number;
  voxelProxyBlocksVisible: number;
  cachedProxyTiles: number;
  vramUsedMB: number;
  vramBudgetMB: number;
  giUpdateMs: number;
  cameraPos: [number, number, number];
  cameraYawDeg: number;
  cameraPitchDeg: number;
  cameraFovDeg: number;
}

export interface CameraPreset {
  id: string;
  name: string;
  subtitle: string;
  referenceFrame: string;
  position: [number, number, number];
  lookAt: [number, number, number];
}

export const WORLD_TILE_COUNT = 28; // 28 x 28 = 784 tiles
export const TILE_SIZE = 140; // 140m per tile -> 3920m x 3920m = 15.36 km²
export const WORLD_SIZE = WORLD_TILE_COUNT * TILE_SIZE; // 3920m
export const WORLD_HALF = WORLD_SIZE * 0.5; // 1960m
export const WORLD_AREA_KM2 = (WORLD_SIZE * WORLD_SIZE) / 1_000_000;

export const DEFAULT_SETTINGS: EngineSettings = {
  debugMode: DebugViewMode.LitFinal,
  footprintThresholdPx: 155,
  grassDensity: 1.55,
  treeDetailScale: 1.4,
  resolutionScale: 1.0,
  enableVoxelProxies: true,
  season: 0.28,
  sunElevationDeg: 38,
  sunAzimuthDeg: 225,
  giIntensity: 1.15,
  cloudCover: 0.42,
  windStrength: 0.75,
  vramBudgetMB: 192,
  autoOrbit: false,
  showTileGridOverlay: false,
};

export const CAMERA_PRESETS: CameraPreset[] = [
  {
    id: 'meadow-cliff',
    name: 'Meadow & Cliff Overlook',
    subtitle: 'Wildflower foreground, cliff wall & distant voxel hills',
    referenceFrame: 'Frame 01 & 02',
    position: [-195, 0, 155], // elevated meadow ridge looking across gorge to cliff & far voxel ridges
    lookAt: [120, 48, -220],
  },
  {
    id: 'valley-vista',
    name: 'Stone Mountain & Valley Vista',
    subtitle: 'Granite exfoliation dome rising above 15 km² forest & river',
    referenceFrame: 'Stone Mtn · Frame 04',
    position: [-235, 152, 285],
    lookAt: [175, 112, -235],
  },
  {
    id: 'stone-dome-shore',
    name: 'Stone Dome River Vista',
    subtitle: 'Open river corridor sweeping past the photogrammetry granite dome',
    referenceFrame: 'Stone Mtn Photo 2',
    position: [58, 34, 45],
    lookAt: [120, 96, -245],
  },
  {
    id: 'canopy-flyover',
    name: 'Broadleaf Canopy Flyover',
    subtitle: 'Dense deciduous clearings & soft canopy GI bounce',
    referenceFrame: 'Frame 03 & 05',
    position: [265, 118, 220],
    lookAt: [-60, 48, -110],
  },
  {
    id: 'forest-floor',
    name: 'Forest Edge GI Walk',
    subtitle: 'Ground-level grass, wildflowers & canopy light filtering',
    referenceFrame: 'Frame 10',
    position: [-145, 0, 68], // terrain + 2.4m
    lookAt: [-35, 0, -45],
  },
  {
    id: 'backlit-ridge',
    name: 'Backlit Sun Ridge',
    subtitle: 'Looking into sun-filtered leaves & misty mountain ridges',
    referenceFrame: 'Frame 08',
    position: [135, 92, -165],
    lookAt: [-290, 65, 290],
  },
];
