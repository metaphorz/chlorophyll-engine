import './styles.css';
import { ChlorophyllEngine } from './engine/ChlorophyllEngine';
import { EngineHUD } from './ui/EngineHUD';

const canvas = document.getElementById('viewport') as HTMLCanvasElement | null;
const fallback = document.getElementById('webgl-fallback') as HTMLElement | null;

function supportsWebGL2(): boolean {
  try {
    const test = document.createElement('canvas');
    return Boolean(test.getContext('webgl2'));
  } catch {
    return false;
  }
}

if (!canvas || !supportsWebGL2()) {
  if (fallback) fallback.hidden = false;
} else {
  let hud: EngineHUD | null = null;
  const engine = new ChlorophyllEngine(canvas, (telemetry) => {
    hud?.updateTelemetry(telemetry);
  });
  hud = new EngineHUD(engine);

  // Optional URL deep-link params for reproducible snapshots & shared vistas:
  // e.g. ?cam=-201,121,102&yaw=322&pitch=-6&fov=58&season=1.0&tier=extreme&sunEl=32&hud=0&credit=0
  const params = new URLSearchParams(window.location.search);
  const tierParam = params.get('tier');
  if (tierParam) {
    const tierBtn = document.querySelector<HTMLButtonElement>(`.tier-btn[data-tier="${tierParam}"]`);
    tierBtn?.click();
  }
  const seasonParam = params.get('season');
  if (seasonParam !== null) {
    const val = parseFloat(seasonParam);
    if (Number.isFinite(val)) {
      const sl = document.getElementById('sl-season') as HTMLInputElement | null;
      if (sl) {
        sl.value = String(val);
        sl.dispatchEvent(new Event('input'));
      } else {
        engine.updateSettings({ season: val });
      }
    }
  }
  const sunElParam = params.get('sunEl');
  if (sunElParam !== null) {
    const val = parseFloat(sunElParam);
    if (Number.isFinite(val)) {
      const sl = document.getElementById('sl-sun-el') as HTMLInputElement | null;
      if (sl) {
        sl.value = String(val);
        sl.dispatchEvent(new Event('input'));
      } else {
        engine.updateSettings({ sunElevationDeg: val });
      }
    }
  }
  const camParam = params.get('cam');
  if (camParam) {
    const parts = camParam.split(',').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      const yawDeg = parseFloat(params.get('yaw') ?? '0') || 0;
      const pitchDeg = parseFloat(params.get('pitch') ?? '0') || 0;
      const fovParam = params.get('fov');
      const fovDeg = fovParam !== null ? parseFloat(fovParam) : undefined;
      engine.setCameraPose(parts[0], parts[1], parts[2], yawDeg, pitchDeg, fovDeg);
    }
  }
  if (params.get('hud') === '0') {
    document.body.classList.add('hud-hidden');
  }
  if (params.get('credit') === '0') {
    const credit = document.querySelector<HTMLElement>('.corner-credit');
    if (credit) credit.style.display = 'none';
  }

  // Expose debug handle on window for programmatic inspection
  (window as unknown as { __chlorophyll?: ChlorophyllEngine }).__chlorophyll = engine;
}
