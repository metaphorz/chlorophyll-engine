# Chlorophyll Engine — Video & Static Frame Reference

This reference directory contains the primary developer showcase movie for the **Chlorophyll Engine** by Toni Macaroni (`@tonimacaroniy`) together with curated static PNG frames and a contact sheet for visual and architectural reference.

## Primary Showcase Video

- **File:** `chlorophyll_engine_10m_trees_VC_NUxbeA0E.mp4` (1280x720, 60 fps, 7:18)
- **Title:** `[Chlorophyll Engine] 10M Trees - 15km² Test`
- **Creator:** Toni Macaroni (`https://www.youtube.com/watch?v=VC_NUxbeA0E`)
- **Related showcase (referenced in `Grow.eml`):** `Custom Engine Forest Showcase` (`https://www.youtube.com/watch?v=uR5EvBWxN14`) and commentary (`https://www.youtube.com/watch?v=jUcoVWxfw4s`)

## Core Chlorophyll Engine Methods (Reference Architecture)

1. **Close-Up Cluster Geometry (CLOD / Virtual Geometry):**
   - Nearby trees, tall grass blades, and wildflowers are represented with dense clustered geometry rather than traditional discrete mesh LODs or flat 2D impostors.
   - The landscape is partitioned into spatial tiles; individual tree instance buffers are kept resident in VRAM only while a tile's projected screen-space footprint exceeds a streaming threshold.
2. **Hierarchical Voxel Proxy Tiles for Distant Forests:**
   - Once a spatial tile recedes below the screen-footprint threshold, individual tree instance data is streamed out of the GPU.
   - The engine traverses a 3D voxel hierarchy for that tile and renders the entire distant forest tile as a single volumetric aggregate proxy — preserving true 3D depth, silhouette, parallax, and directional shading across distant hills.
   - Proxy tiles are generated on the fly on the user's hardware and streamed in/out of VRAM as the camera moves.
3. **Screenspace + Voxel Hybrid Global Illumination (Canopy Light Filtering):**
   - Avoids heavy hardware ray tracing by sharing the 3D voxel opacity/irradiance volume for both distant forest proxies and indirect lighting math.
   - Simulates sunlight filtering through dense deciduous canopies, leaf subsurface translucency, sky ambient occlusion, and soft emerald bounce light off sunlit meadows and forest floors.
4. **Expressive Landscape & Atmosphere:**
   - Sweeping rolling meadows with white and yellow wildflowers, billowing deciduous broadleaf forests, winding valley rivers, exposed cliff faces, hiking paths, volumetric-style cumulus clouds, and aerial perspective haze.

## Curated Static Reference Frames (`frames/`)

| Frame | Timestamp | Visual & Technical Focus |
| --- | --- | --- |
| `01_meadow_cliffs_and_forest_00m55s.png` | `00:55` | Meadow foreground, dramatic cliff face, distant voxel-proxy forested hills |
| `02_wildflower_meadow_distant_ridge_02m02s.png` | `02:02` | High-density close-up grass + white/yellow wildflowers with rolling forested ridges |
| `03_hillside_broadleaf_canopy_02m48s.png` | `02:48` | Aerial view of meadow clearings and billowing deciduous broadleaf tree clusters |
| `04_valley_river_15km2_vista_03m10s.png` | `03:10` | Wide 15 km² valley panorama with winding river, layered forests, and aerial haze |
| `05_dense_canopy_shadows_gi_03m32s.png` | `03:32` | Dense canopy casting soft shadows over ridges with rich voxel GI bounce |
| `06_deep_forest_stream_03m54s.png` | `03:54` | Deep broadleaf canopy flanking a valley stream |
| `07_meadow_horizon_clouds_04m38s.png` | `04:38` | Wide sunlit grassland looking toward treeline and soft cumulus clouds |
| `08_backlit_sun_canopy_haze_05m00s.png` | `05:00` | Backlit sun disc above canopy demonstrating rim translucency and mountain haze |
| `09_steep_valley_slope_trees_05m22s.png` | `05:22` | Steep grassy valley slope with scattered trees descending to river and distant ridges |
| `10_closeup_grass_shadow_boundary_06m28s.png` | `06:28` | Ground-level tall grass, wildflowers, tree shadow edge, and indirect forest-floor bounce |

Also included: `contact_sheet.jpg` (20-frame timeline overview at 22-second intervals).
