# Credits & Acknowledgments

**Test Engine** was grown by **Paul Fishwick** and **Gemini**.

## Engine Architecture & Visual Inspiration

- **Chlorophyll Engine** (created by Toni Macaroni, `@tonimacaroniy`) and the game **"The Isle"** — primary architectural inspiration for screen-footprint spatial tile streaming, close-up cluster geometry (CLODs), on-the-fly hierarchical 3D voxel proxy tiles for distant landscapes, and hybrid voxel-based global illumination without hardware ray tracing.
  - Showcase references archived in `reference/`:
    - `[Chlorophyll Engine] 10M Trees - 15km² Test` (`https://www.youtube.com/watch?v=VC_NUxbeA0E`)
    - `Custom Engine Forest Showcase` (`https://www.youtube.com/watch?v=uR5EvBWxN14`)
- **Stone Mountain, Georgia** — geological reference for the pale quartz-monzonite granite exfoliation dome outcrop, down-slope runoff/lichen streaking, summit vegetation pockets, and weathered granite talus boulders.
- **`~/code/games/forest` (Paul Fishwick)** — reference craft for high-density GPU-procedural grass blade fields, recursive multi-depth broadleaf tree skeletons, seasonal foliage recoloring, and photographic leaf-card cutouts.

## Textures & Open Assets

- **Foliage & Bark Maps (`public/assets/leaves/`, `public/assets/bark/`):** CC0 photographic leaf & conifer sheets (`LeafSet010`, `LeafSet014`, `LeafSet016`, `LeafSet019`) and bark textures (`oak`, `maple`, `birch`, `spruce`) sourced from ambientCG & Poly Haven (CC0 1.0 Universal), documented in `public/assets/NOTICE.txt`.
- **Granite & Stone Photogrammetry PBR Maps (`public/assets/stone/`):** `rock_face_03` and `rock_boulder_dry` (Diffuse, OpenGL Normal, Roughness) sourced from [Poly Haven](https://polyhaven.com) (CC0 1.0 Universal Public Domain).
- **Ambient Nature Audio (`public/assets/audio/`):** Seamless crossfaded loops derived from Public Domain Wikimedia Commons field recordings (`Birds forest.ogg`, `Shallow small river with stony riverbed.ogg`), paired with stereo broadband Web Audio wind synthesis for smooth seasonal & spatial ambience.

## Libraries

- [Three.js](https://threejs.org/) (MIT License)
- [Vite](https://vite.dev/) & TypeScript
