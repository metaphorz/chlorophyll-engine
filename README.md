# Test Engine — Three.js Spatial Streaming & Voxel GI Environment

*Grown by Paul Fishwick and Gemini.*

An interactive Three.js WebGL 2 landscape environment spanning **15.36 km²**, implementing spatial tile streaming, close-up cluster geometry, on-the-fly hierarchical 3D voxel proxy tiles, and 3D voxel global illumination inspired by the **Chlorophyll Engine** and **"The Isle"** (see [docs/CREDITS.md](docs/CREDITS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)), alongside a curated `reference/` archive.

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in a WebGL 2 browser.

## Implemented Chlorophyll Engine Methods

| Engine Subsystem | Source Module | What It Implements |
| --- | --- | --- |
| **15.36 km² Procedural World** | `src/engine/TerrainField.ts`, `src/engine/TerrainRenderer.ts` | Rolling foothills, sunlit wildflower meadows, broadleaf clearings, winding central river gorge, sheer cliff escarpment, and dirt hiking trail. |
| **Screen-Footprint Spatial Tile Streaming** | `src/engine/SpatialTileStreamer.ts` | Partitions the 15.36 km² world into 784 spatial tiles (`28 × 28`, 140m each), frustum-culls tiles, evaluates projected pixel footprint per frame, and dynamically streams tiles between close-up cluster buffers and distant voxel proxies. |
| **Close-Up Cluster Geometry (CLODs)** | `src/engine/ClusterGeometrySystem.ts` | Volumetric 3D multi-lobe broadleaf foliage clusters (procedural oak/beech leaf sprigs, radial crown normals, wind sway, subsurface translucency) + branching trunks + streaming tall grass & wildflower meadow clusters around the camera. |
| **Hierarchical 3D Voxel Proxy Tiles** | `src/engine/VoxelProxySystem.ts` | On-the-fly procedural generation of unique 2-level 3D voxel hierarchy proxies (`14×14×4` fine and `7×7×3` coarse) with interior face culling, occupancy-gradient normals, per-voxel AO, single-draw-call tile aggregation, and LRU VRAM cache eviction. |
| **3D Voxel Global Illumination** | `src/engine/VoxelGISystem.ts` | Sliding `48×18×48` WebGL2 `Data3DTexture` volume performing canopy density voxelization, directional Beer-Lambert sunlight filtering, and 3D indirect emerald bounce propagation sampled by every terrain, foliage, grass, and voxel proxy shader (no hardware ray tracing). |
| **Atmosphere & Clouds** | `src/engine/SkyAtmosphere.ts`, `src/engine/SharedShaderChunks.ts` | Rayleigh/Mie sky scattering, sun disc, procedural drifting cumulus clouds with projected ground/canopy cloud shadows, and height-attenuated aerial perspective. |

## Interactive Controls & Debug Modes

- **Navigation:** Click-drag to look, `WASD` to fly, `Q`/`E` for vertical movement, `Shift` for fast flight, scroll wheel to dolly, `H` to toggle HUD.
- **Render & Debug Views (`1`–`5`):**
  1. **Lit Final** — Complete Chlorophyll shading pipeline.
  2. **3D Voxel Proxies** — Exposes distant 3D voxel hierarchy blocks (cyan = fine, amber = coarse) alongside active close-up cluster trees.
  3. **Tile Streaming** — Screen-footprint tile residency heatmap (green/yellow = CLOD clusters; cyan/violet = streamed-out voxel proxies).
  4. **Voxel GI Bounce** — Visualizes pure indirect bounce irradiance and canopy light transmittance from the live 3D texture.
  5. **CLOD Clusters** — Color-codes each individual close-up 3D foliage cluster lobe.
- **Reference Materials:** See `reference/README.md`, `reference/chlorophyll_engine_10m_trees_VC_NUxbeA0E.mp4`, `reference/contact_sheet.jpg`, and `reference/frames/`.
