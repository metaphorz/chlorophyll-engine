# Test Engine — Rendering Architecture

Test Engine is a Three.js / WebGL 2 real-time 3D landscape engine spanning **15.36 km²** (`3920m × 3920m`), combining spatial streaming and voxel global illumination methods inspired by the Chlorophyll Engine (see [CREDITS.md](./CREDITS.md)) with high-density GPU-procedural grass and photogrammetry foliage/stone rendering.

## Core Subsystems

1. **Spatial Tile Streaming (`src/engine/SpatialTileStreamer.ts`)**
   - Partitions the 15.36 km² world into `28 × 28 = 784` spatial tiles (`140m × 140m` each).
   - Frustum-culls tiles every frame and computes each visible tile's projected screen-space footprint in pixels.
   - Nearby tiles above the footprint threshold stream recursive broadleaf trees into GPU `InstancedMesh` batches (`ClusterHigh` / `ClusterMid`); distant tiles stream out individual instances and activate on-the-fly 3D Voxel Proxy tiles (`VoxelFine` / `VoxelCoarse`).
2. **Close-Up Cluster Geometry (`src/engine/ProceduralTreeBuilder.ts`, `src/engine/ClusterGeometrySystem.ts`)**
   - Grows 4-depth recursive branching skeletons for Oak, Maple/Beech, Birch, and Understory Shrubs populated with aspect-accurate CC0 photographic leaf cutouts and bark textures.
   - Supports luminance-preserving seasonal transitions (`Summer → Autumn`), scattered dried/dead leaves, and arc-pivoting wind sway.
3. **GPU-Procedural Multi-Ring Grass (`src/engine/GPUGrassSystem.ts`)**
   - Samples a baked `512×512` `RGBA16F` GPU terrain/biome texture in the vertex shader across 3 world-locked concentric tile rings (`0–33m`, `24–98m`, `84–235m`).
   - Renders 3 diverging curved blades per GPU tuft using blade-major instance ordering for instant `O(1)` live scaling (`0.25×–3.0×`, `340k` up to `4.08M` live arched 3D blades).
4. **Hierarchical 3D Voxel Proxy Tiles (`src/engine/VoxelProxySystem.ts`)**
   - Generates unique 2-level 3D voxel canopy hierarchies (`24×24×6` fine / `12×12×4` coarse) on the fly per distant tile with an LRU VRAM cache.
   - Extracts a smooth billowing volumetric canopy iso-surface with Voronoi crown domes and feathered clearing skirts for artifact-free `Lit Final` rendering, while retaining a `3D Voxel Proxies` X-Ray debug view (hotkey `2`).
5. **3D Voxel Global Illumination (`src/engine/VoxelGISystem.ts`)**
   - Maintains a sliding `48×18×48` WebGL 2 `Data3DTexture` volume centered on the camera.
   - Performs canopy density voxelization, directional Beer-Lambert sunlight transmittance marching, and 3D multi-bounce indirect irradiance diffusion (shifting from emerald canopy bounce in summer to warm golden-amber bounce in autumn).
6. **Photogrammetry Stone Dome Outcrop & Organic River (`src/engine/StoneDomeOutcrop.ts`, `src/engine/TerrainRenderer.ts`)**
   - Dedicated `152×152` granite exfoliation dome modeled after Stone Mountain, Georgia with dual-scale triplanar PBR diffuse/normal/roughness maps and 340 weathered talus & riverside boulders.
   - Depth-faded translucent river water sampling riverbed depth per pixel for organic shoreline edges, shallow translucency, animated foam wisps, and wet cobble banks.
