import { CAMERA_PRESETS, DebugViewMode, EngineTelemetry } from '../engine/EngineConfig';
import { ChlorophyllEngine } from '../engine/ChlorophyllEngine';

const MODE_CAPTIONS: Record<DebugViewMode, string> = {
  [DebugViewMode.LitFinal]:
    'Full rendering pipeline: close-up photographic leaf clusters, smooth distant 3D voxel proxy tiles, and 3D Voxel GI canopy light filtering.',
  [DebugViewMode.VoxelHierarchy]:
    'Projects the underlying 3D voxel hierarchy cells (cyan = fine 24×24×6 micro-voxels, amber = coarse 12×12×4 hierarchy) onto distant proxy canopies.',
  [DebugViewMode.TileStreaming]:
    'Screen-footprint residency heatmap: green/yellow = active close-up CLOD cluster tiles; cyan/violet = streamed-out 3D Voxel Proxy tiles.',
  [DebugViewMode.VoxelGI]:
    'Pure 3D Voxel Global Illumination bounce irradiance & Beer-Lambert canopy light transmittance sampled from the live WebGL2 Data3DTexture.',
  [DebugViewMode.ClusterGeometry]:
    'Color-codes every individual 3D foliage cluster (CLOD lobe) and grass/wildflower cluster currently resident in close-up GPU buffers.',
};

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export class EngineHUD {
  private readonly engine: ChlorophyllEngine;

  // Telemetry DOM nodes
  private readonly elFps = document.getElementById('stat-fps')!;
  private readonly elWorld = document.getElementById('stat-world')!;
  private readonly elVirtualTrees = document.getElementById('stat-virtual-trees')!;
  private readonly elDraws = document.getElementById('stat-draws')!;
  private readonly elVram = document.getElementById('stat-vram')!;
  private readonly elTileTotal = document.getElementById('stat-tile-total')!;
  private readonly elActiveClusters = document.getElementById('stat-active-clusters')!;
  private readonly elTHigh = document.getElementById('stat-t-high')!;
  private readonly elTMid = document.getElementById('stat-t-mid')!;
  private readonly elTVFine = document.getElementById('stat-t-vfine')!;
  private readonly elTVCoarse = document.getElementById('stat-t-vcoarse')!;
  private readonly elBarHigh = document.getElementById('bar-high')!;
  private readonly elBarMid = document.getElementById('bar-mid')!;
  private readonly elBarVFine = document.getElementById('bar-vfine')!;
  private readonly elBarVCoarse = document.getElementById('bar-vcoarse')!;
  private readonly elTris = document.getElementById('stat-tris')!;
  private readonly elVoxels = document.getElementById('stat-voxels')!;
  private readonly elGrass = document.getElementById('stat-grass')!;
  private readonly elCam = document.getElementById('stat-cam');
  private readonly elCamRot = document.getElementById('stat-cam-rot');
  private readonly elModeCaption = document.getElementById('mode-caption')!;
  private readonly btnAudio = document.getElementById('btn-toggle-audio') as HTMLButtonElement | null;
  private readonly elAudioLabel = document.getElementById('audio-btn-label');

  private readonly modeButtons: HTMLButtonElement[];
  private readonly tierButtons: HTMLButtonElement[];
  private readonly presetButtons: HTMLButtonElement[] = [];
  private readonly sliderSyncers = new Map<string, (v: number) => void>();

  constructor(engine: ChlorophyllEngine) {
    this.engine = engine;
    this.modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));
    this.tierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tier-btn'));

    this.buildPresetButtons();
    this.bindControls();
    this.bindHotkeys();

    // Enable ambient sound by default (starts immediately if allowed, or unlocks cleanly on first click/drag/key)
    this.engine.setOnAudioStateChange(() => this.syncAudioButtonLabel());
    void this.engine.setAudioEnabled(true);
  }

  private buildPresetButtons(): void {
    const container = document.getElementById('preset-list')!;
    container.innerHTML = '';

    CAMERA_PRESETS.forEach((preset, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-btn${idx === 0 ? ' active' : ''}`;
      btn.dataset.presetId = preset.id;

      const titleRow = document.createElement('div');
      titleRow.className = 'preset-title-row';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'preset-name';
      nameSpan.textContent = preset.name;

      const refSpan = document.createElement('span');
      refSpan.className = 'preset-ref';
      refSpan.textContent = preset.referenceFrame;

      titleRow.append(nameSpan, refSpan);

      const subSpan = document.createElement('span');
      subSpan.className = 'preset-sub';
      subSpan.textContent = preset.subtitle;

      btn.append(titleRow, subSpan);
      btn.addEventListener('click', () => {
        this.presetButtons.forEach((b) => b.classList.toggle('active', b === btn));
        this.engine.updateSettings({ autoOrbit: false });
        const chkOrbit = document.getElementById('chk-orbit') as HTMLInputElement;
        if (chkOrbit) chkOrbit.checked = false;
        this.engine.goToPreset(preset.id);
      });

      this.presetButtons.push(btn);
      container.appendChild(btn);
    });
  }

  private bindRange(
    id: string,
    outId: string,
    format: (v: number) => string,
    onChange: (v: number) => void
  ): void {
    const slider = document.getElementById(id) as HTMLInputElement;
    const output = document.getElementById(outId) as HTMLOutputElement;

    const sync = () => {
      const val = parseFloat(slider.value);
      // Sync CSS custom properties for WebKit/Safari track fill fallback (Modern Web Guidance)
      slider.style.setProperty('--attr-min', slider.min || '0');
      slider.style.setProperty('--attr-max', slider.max || '100');
      slider.style.setProperty('--control-value', slider.value);
      const formatted = format(val);
      output.textContent = formatted;
      slider.setAttribute('aria-valuetext', formatted);
    };

    sync();
    this.sliderSyncers.set(id, (nextVal: number) => {
      slider.value = String(nextVal);
      sync();
      onChange(nextVal);
    });
    slider.addEventListener('input', () => {
      sync();
      onChange(parseFloat(slider.value));
    });
  }

  private setDebugMode(mode: DebugViewMode): void {
    this.engine.updateSettings({ debugMode: mode });
    this.modeButtons.forEach((b) => b.classList.toggle('active', Number(b.dataset.mode) === mode));
    this.elModeCaption.textContent = MODE_CAPTIONS[mode];
  }

  private bindControls(): void {
    // Minimize (−) / Expand (+) controls for both HUD panes
    const bindPaneToggle = (btnId: string, bodyId: string, paneId: string, label: string) => {
      const btn = document.getElementById(btnId) as HTMLButtonElement | null;
      const body = document.getElementById(bodyId);
      const pane = document.getElementById(paneId);
      if (!btn || !body || !pane) return;

      btn.addEventListener('click', () => {
        const nextHidden = !body.hidden;
        body.hidden = nextHidden;
        pane.classList.toggle('is-collapsed', nextHidden);
        btn.setAttribute('aria-expanded', String(!nextHidden));
        btn.textContent = nextHidden ? '+' : '−';
        btn.title = nextHidden ? 'Expand' : 'Minimize';
        btn.setAttribute('aria-label', `${nextHidden ? 'Expand' : 'Minimize'} ${label}`);
      });
    };

    bindPaneToggle('btn-toggle-telemetry', 'telemetry-body', 'telemetry-hud', 'Engine Telemetry');
    bindPaneToggle('btn-toggle-panel', 'panel-body', 'inspector-panel', 'Engine Inspector');
    bindPaneToggle('btn-toggle-controls', 'controls-body', 'controls-pill', 'Navigation Controls');

    // Draggable HUD panes (grab header/handle bar to reposition; clamped inside viewport)
    let topZ = 12;
    const makeDraggable = (paneId: string, handleSelector: string) => {
      const pane = document.getElementById(paneId);
      const handle = pane?.querySelector<HTMLElement>(handleSelector);
      if (!pane || !handle) return;

      let dragging = false;
      let startX = 0;
      let startY = 0;
      let originLeft = 0;
      let originTop = 0;

      const clampToViewport = (left: number, top: number) => {
        const margin = 8;
        const maxLeft = Math.max(margin, window.innerWidth - pane.offsetWidth - margin);
        const maxTop = Math.max(margin, window.innerHeight - pane.offsetHeight - margin);
        return {
          left: Math.min(Math.max(margin, left), maxLeft),
          top: Math.min(Math.max(margin, top), maxTop),
        };
      };

      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        dragging = true;
        const rect = pane.getBoundingClientRect();
        originLeft = rect.left;
        originTop = rect.top;
        startX = e.clientX;
        startY = e.clientY;
        pane.style.left = `${rect.left}px`;
        pane.style.top = `${rect.top}px`;
        pane.style.right = 'auto';
        pane.style.bottom = 'auto';
        pane.style.transform = 'none';
        pane.style.zIndex = String(++topZ);
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const pos = clampToViewport(originLeft + (e.clientX - startX), originTop + (e.clientY - startY));
        pane.style.left = `${pos.left}px`;
        pane.style.top = `${pos.top}px`;
      });

      const endDrag = (e: PointerEvent) => {
        if (!dragging) return;
        dragging = false;
        try {
          handle.releasePointerCapture(e.pointerId);
        } catch {
          // ignore if already released
        }
      };

      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);

      window.addEventListener('resize', () => {
        if (pane.style.left && pane.style.top) {
          const pos = clampToViewport(parseFloat(pane.style.left), parseFloat(pane.style.top));
          pane.style.left = `${pos.left}px`;
          pane.style.top = `${pos.top}px`;
        }
      });
    };

    makeDraggable('telemetry-hud', '.brand-row');
    makeDraggable('inspector-panel', '.panel-header');
    makeDraggable('controls-pill', '.controls-pill-handle');

    // Debug View Mode Buttons
    this.modeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setDebugMode(Number(btn.dataset.mode) as DebugViewMode);
      });
    });

    // Hardware Detail Preset Tiers (Perf -> Extreme 10-15 FPS)
    const tierPresets: Record<
      string,
      { grass: number; tree: number; footprint: number; res: number }
    > = {
      perf: { grass: 0.7, tree: 0.75, footprint: 320, res: 0.75 },
      balanced: { grass: 1.55, tree: 1.4, footprint: 155, res: 1.0 },
      ultra: { grass: 2.35, tree: 1.85, footprint: 135, res: 1.0 },
      extreme: { grass: 3.0, tree: 2.5, footprint: 80, res: 1.25 },
    };

    this.tierButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.tier || 'balanced';
        const p = tierPresets[key];
        if (!p) return;
        this.tierButtons.forEach((b) => b.classList.toggle('active', b === btn));
        this.sliderSyncers.get('sl-grass-density')?.(p.grass);
        this.sliderSyncers.get('sl-tree-detail')?.(p.tree);
        this.sliderSyncers.get('sl-footprint')?.(p.footprint);
        this.sliderSyncers.get('sl-res-scale')?.(p.res);
      });
    });

    // Hardware & Detail Sliders
    this.bindRange(
      'sl-grass-density',
      'val-grass-density',
      (v) => `${v.toFixed(2)}× (${formatCompact(v * 1_360_800)})`,
      (v) => this.engine.updateSettings({ grassDensity: v })
    );
    this.bindRange(
      'sl-tree-detail',
      'val-tree-detail',
      (v) => `${v.toFixed(2)}×`,
      (v) => this.engine.updateSettings({ treeDetailScale: v })
    );
    this.bindRange(
      'sl-footprint',
      'val-footprint',
      (v) => `${Math.round(v)} px`,
      (v) => this.engine.updateSettings({ footprintThresholdPx: v })
    );
    this.bindRange(
      'sl-res-scale',
      'val-res-scale',
      (v) => `${Math.round(v * 100)}%`,
      (v) => this.engine.updateSettings({ resolutionScale: v })
    );

    const chkVoxels = document.getElementById('chk-voxels') as HTMLInputElement;
    chkVoxels.addEventListener('change', () => {
      this.engine.updateSettings({ enableVoxelProxies: chkVoxels.checked });
    });
    this.bindRange(
      'sl-season',
      'val-season',
      (v) =>
        v < 0.18
          ? 'Spring'
          : v < 0.5
            ? 'Summer'
            : v < 0.85
              ? 'Early Autumn'
              : v < 1.15
                ? 'Peak Autumn'
                : v < 1.45
                  ? 'First Frost'
                  : v < 1.78
                    ? 'Early Winter'
                    : 'Deep Winter',
      (v) => {
        this.engine.updateSettings({ season: v });
        this.syncAudioButtonLabel();
      }
    );

    if (this.btnAudio) {
      this.btnAudio.addEventListener('click', () => {
        void this.toggleAudio();
      });
    }
    this.bindRange(
      'sl-volume',
      'val-volume',
      (v) => `${Math.round(v * 100)}%`,
      (v) => this.engine.setAudioVolume(v)
    );
    this.bindRange(
      'sl-sun-el',
      'val-sun-el',
      (v) => `${Math.round(v)}°`,
      (v) => this.engine.updateSettings({ sunElevationDeg: v })
    );
    this.bindRange(
      'sl-sun-az',
      'val-sun-az',
      (v) => `${Math.round(v)}°`,
      (v) => this.engine.updateSettings({ sunAzimuthDeg: v })
    );
    this.bindRange(
      'sl-gi',
      'val-gi',
      (v) => `${v.toFixed(2)}×`,
      (v) => this.engine.updateSettings({ giIntensity: v })
    );
    this.bindRange(
      'sl-clouds',
      'val-clouds',
      (v) => `${Math.round(v * 100)}%`,
      (v) => this.engine.updateSettings({ cloudCover: v })
    );
    this.bindRange(
      'sl-wind',
      'val-wind',
      (v) => `${Math.round(v * 100)}%`,
      (v) => this.engine.updateSettings({ windStrength: v })
    );

    // Checkboxes
    const chkGrid = document.getElementById('chk-grid') as HTMLInputElement;
    chkGrid.addEventListener('change', () => {
      this.engine.updateSettings({ showTileGridOverlay: chkGrid.checked });
    });

    const chkOrbit = document.getElementById('chk-orbit') as HTMLInputElement;
    chkOrbit.addEventListener('change', () => {
      this.engine.updateSettings({ autoOrbit: chkOrbit.checked });
    });
  }

  private bindHotkeys(): void {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key >= '1' && e.key <= '5') {
        this.setDebugMode((Number(e.key) - 1) as DebugViewMode);
      } else if (e.key === 'g' || e.key === 'G') {
        const chk = document.getElementById('chk-grid') as HTMLInputElement;
        chk.checked = !chk.checked;
        this.engine.updateSettings({ showTileGridOverlay: chk.checked });
      } else if (e.key === 'o' || e.key === 'O') {
        const chk = document.getElementById('chk-orbit') as HTMLInputElement;
        chk.checked = !chk.checked;
        this.engine.updateSettings({ autoOrbit: chk.checked });
      } else if (e.key === 'm' || e.key === 'M') {
        void this.toggleAudio();
      } else if (e.key === 'h' || e.key === 'H') {
        document.body.classList.toggle('hud-hidden');
      }
    });
  }

  private async toggleAudio(): Promise<void> {
    const next = !this.engine.isAudioEnabled();
    await this.engine.setAudioEnabled(next);
    this.syncAudioButtonLabel();
  }

  private syncAudioButtonLabel(): void {
    if (!this.btnAudio || !this.elAudioLabel) return;
    const on = this.engine.isAudioEnabled();
    const awaiting = this.engine.isAudioAwaitingGesture();
    this.btnAudio.classList.toggle('active', on);
    this.btnAudio.setAttribute('aria-pressed', String(on));
    if (!on) {
      this.elAudioLabel.innerHTML = 'Sound: Off (<kbd>M</kbd>)';
      return;
    }
    if (awaiting) {
      this.elAudioLabel.textContent = 'Sound: On (Click to start)';
      return;
    }
    const s = this.engine.settings.season;
    const mix =
      s < 0.55
        ? 'Songbirds + Breeze'
        : s < 1.18
          ? 'Autumn Birds + Wind'
          : 'Winter Wind + River';
    this.elAudioLabel.textContent = `Sound: ${mix}`;
  }

  public updateTelemetry(t: EngineTelemetry): void {
    this.elFps.textContent = `${Math.round(t.fps)} FPS · ${t.frameTimeMs.toFixed(0)}ms`;
    this.elWorld.textContent = `${t.worldAreaKm2.toFixed(1)} km²`;
    this.elVirtualTrees.textContent = formatCompact(t.virtualWorldTrees);
    this.elDraws.textContent = String(t.drawCalls);
    this.elVram.textContent = `${t.vramUsedMB.toFixed(1)} MB`;
    this.elTileTotal.textContent = String(t.totalTiles);
    this.elActiveClusters.textContent = `${formatCompact(t.activeFoliageClusters)} leaves`;

    this.elTHigh.textContent = String(t.clusterHighTiles);
    this.elTMid.textContent = String(t.clusterMidTiles);
    this.elTVFine.textContent = String(t.voxelFineTiles);
    this.elTVCoarse.textContent = String(t.voxelCoarseTiles);

    const visibleTiles = Math.max(
      1,
      t.clusterHighTiles + t.clusterMidTiles + t.voxelFineTiles + t.voxelCoarseTiles
    );
    this.elBarHigh.style.width = `${(t.clusterHighTiles / visibleTiles) * 100}%`;
    this.elBarMid.style.width = `${(t.clusterMidTiles / visibleTiles) * 100}%`;
    this.elBarVFine.style.width = `${(t.voxelFineTiles / visibleTiles) * 100}%`;
    this.elBarVCoarse.style.width = `${(t.voxelCoarseTiles / visibleTiles) * 100}%`;

    this.elTris.textContent = formatCompact(t.triangles);
    this.elVoxels.textContent = formatCompact(t.voxelProxyBlocksVisible);
    this.elGrass.textContent = formatCompact(t.activeGrassInstances);
    if (this.elCam) {
      this.elCam.textContent = `${t.cameraPos[0]}, ${t.cameraPos[1]}, ${t.cameraPos[2]}`;
    }
    if (this.elCamRot) {
      this.elCamRot.textContent = `Yaw ${t.cameraYawDeg}° · Pitch ${t.cameraPitchDeg}° · FOV ${t.cameraFovDeg}°`;
    }
  }
}
