import { combineRotations, rotateVector, type Vec3 } from 'webgpu-solids-physics';
import { createSolidsLayer, type SolidsLayer } from 'webgpu-solids-physics/water';
import {
  createWater,
  WaterError,
  type BoxCollider,
  type BucketCollider,
  type Water,
} from 'webgpu-water-physics';
import { Autopilot } from '../excavator/autopilot';
import { Excavator, LEVERS_AT_REST } from '../excavator/excavator';
import { BUCKET_SIZE, TRACK } from '../excavator/geometry';
import { ExcavatorLooks } from '../excavator/looks';
import { Operator } from '../excavator/operator';
import { connectApplyButton } from '../shared/apply-button';
import { isPhone } from '../shared/device-speed';
import { Barge } from './barge';
import controls from './controls.html?raw';
import { CELL_SIZE, guessDetail, type Detail } from './detail';
import { JOBS, type JobName } from './jobs';
import {
  COAST_SOILS,
  DIG_DEPTH,
  groundLevel,
  LAYERS,
  SEA,
  SEA_VOLUME,
  START,
  TANK,
} from './landscape';
import { createCargo, createLighthouse, createPalms, createQuay, createShed } from './scenery';
import { language, showTexts, switchLanguage, text } from './texts';

const PARTICLES_PER_CELL = 4;
/** Deeper than the sea is, for the waves and for what they pile up. */
const DEEPEST_WATER = 3;
const WAVE_SECONDS = 4.2;
/** Metres that the wave maker moves at most. */
const WAVE_STROKE = 0.75;
/** Below this, everything runs slower instead of in larger steps. */
const REAL_TIME_FPS = 28;
/** Seconds until gravity is at its full strength. At once, the sea would sink and spring back. */
const SETTLING_SECONDS = 2.5;
/** How far its middle starts behind the edge of the tank. */
const PADDLE_OFFSET = 0.1;
/** Seconds the camera trails behind. */
const CAMERA_LAG = 0.35;
const ZOOM_RANGE = [0.7, 9] as const;
const OVERVIEW = { azimuth: 32, elevation: 27, zoom: 1.12 } as const;
/** A little to the left of the middle, which the controls cover. */
const OVERVIEW_TARGET: Vec3 = isPhone ? [0, 1.6, 0] : [-1.6, 1.4, 1.2];
const CLOSE_UP = { excavator: 3, boat: 2.4 } as const;

type Machine = 'excavator' | 'boat';

document.body.insertAdjacentHTML('beforeend', controls);
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const gauge = (name: string) => find(`[data-gauge="${name}"]`);
const canvas = find<HTMLCanvasElement>('canvas');
const loading = find('.loading');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const waveSlider = find<HTMLInputElement>('[data-setting="waves"]');
const jobButtons = document.querySelectorAll<HTMLElement>('[data-job]');
const overviewButton = find('[data-overview]');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));
const autopilot = new Autopilot();

let machine: Machine = 'excavator';
let coast: Coast | null = null;

const isPressed = (button: HTMLElement) => button.ariaPressed === 'true';

/** Without a job, the levers go back to the user. */
function setJob(job: JobName | null): void {
  if (job) autopilot.start(JOBS[job]);
  else autopilot.stop();
  for (const button of jobButtons) button.ariaPressed = String(button.dataset.job === job);
}

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  if (!coast) return;
  coast.goal = on ? { ...OVERVIEW } : { zoom: CLOSE_UP[machine] };
}

function setMachine(next: Machine): void {
  machine = next;
  for (const button of document.querySelectorAll<HTMLElement>('[data-machine]')) {
    button.ariaPressed = String(button.dataset.machine === machine);
  }
  for (const part of document.querySelectorAll<HTMLElement>('[data-for]')) {
    part.hidden = part.dataset.for !== machine;
  }
}

/** Everything in the tank. */
class Coast {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly excavator: Excavator;
  readonly barge: Barge;
  /** Where the camera is going. Dragging or scrolling cancels it. */
  goal: { azimuth?: number; elevation?: number; zoom?: number } | null = null;
  readonly #looks: ExcavatorLooks;
  /** What the water feels of the excavator. The soil feels the real one. */
  readonly #hulk: BoxCollider;
  readonly #scoop: BucketCollider;
  readonly #paddle: BoxCollider;
  #age = 0;
  #phase = 0;
  #swell = 0;
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;

  static async create(detail: Detail): Promise<Coast> {
    const quay = createQuay();
    const lighthouse = createLighthouse();
    const shed = createShed();
    const cargo = createCargo();
    const barge = new Barge();
    const excavator = new Excavator(
      [START[0], groundLevel(...START), START[1]],
      [barge, shed.obstacle],
    );
    const looks = new ExcavatorLooks(excavator);
    const unseen = { visible: false, waterOnly: true } as const;
    const own = {
      hulk: {
        ...unseen,
        shape: 'box',
        position: [0, 0, 0],
        size: [TRACK.length, 0.9, 3.2],
      } as BoxCollider,
      scoop: {
        ...unseen,
        shape: 'bucket',
        position: [0, 0, 0],
        size: BUCKET_SIZE,
      } as BucketCollider,
      paddle: {
        ...unseen,
        shape: 'box',
        position: [TANK.width / 2 + PADDLE_OFFSET, 2, 0],
        size: [0.6, 4, TANK.depth + 2],
      } as BoxCollider,
    };
    const isSlow = detail === 'low';
    const layer = createSolidsLayer({
      materials: COAST_SOILS,
      material: 'topsoil',
      fill: LAYERS,
      maxFill: 0.1,
      dryingTime: Infinity,
      // Small waves may lick at the beach without waking all of it.
      erosionSpeed: 1.2,
      performance: {
        preset: isSlow ? 'fast' : 'balanced',
        focus: { depth: DIG_DEPTH },
        stepHeight: 'tank',
        firmness: 2.5,
        sleepSpeed: 0.06,
        halfSurface: detail !== 'ultra',
      },
      colliders: [...excavator.colliders, shed.collider],
      models: [
        ...looks.models,
        barge.model,
        quay.model,
        lighthouse.model,
        shed.model,
        ...cargo.models,
        ...createPalms(),
      ],
    });
    const water = await createWater(canvas, {
      tank: TANK,
      fill: [...SEA],
      particles: (SEA_VOLUME * PARTICLES_PER_CELL) / CELL_SIZE[detail] ** 3,
      maxFill: 0.13,
      interaction: { stir: false },
      camera: OVERVIEW,
      appearance: { waterColor: '#4db0c0', clarity: 6, foam: 0.8, floorColor: '#8d7a5c' },
      performance: {
        preset: isSlow ? 'speed' : 'balanced',
        reflections: true,
        maxWaterDepth: DEEPEST_WATER,
        surfaceScale: detail === 'ultra' ? 1 : isSlow ? 0.5 : 0.75,
        causticsInterval: 3,
        maxFoam: isSlow ? 2 ** 15 : 2 ** 17,
        targetFps: 45,
        minPixelRatio: 0.6,
      },
      colliders: [
        quay.collider,
        lighthouse.collider,
        barge.collider,
        own.hulk,
        own.scoop,
        own.paddle,
        ...cargo.colliders,
      ],
      extensions: [layer],
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      realTimeFps: REAL_TIME_FPS,
      onError: showError,
    });
    return new Coast(water, layer, excavator, looks, barge, own);
  }

  private constructor(
    water: Water,
    layer: SolidsLayer,
    excavator: Excavator,
    looks: ExcavatorLooks,
    barge: Barge,
    own: { hulk: BoxCollider; scoop: BucketCollider; paddle: BoxCollider },
  ) {
    this.water = water;
    this.layer = layer;
    this.excavator = excavator;
    this.barge = barge;
    this.#looks = looks;
    this.#hulk = own.hulk;
    this.#scoop = own.scoop;
    this.#paddle = own.paddle;
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  reset(): void {
    this.excavator.reset();
    this.water.reset();
    this.barge.reset();
    this.#age = 0;
    this.#phase = this.#swell = 0;
  }

  destroy(): void {
    this.water.destroy();
  }

  #update(elapsed: number): void {
    // On a slow device less time passes in the water than outside of it.
    this.#age += Math.min(elapsed, 1 / REAL_TIME_FPS);
    this.water.gravity = [0, -9.81 * Math.min(0.05 + this.#age / SETTLING_SECONDS, 1), 0];
    let levers = operator.read();
    const isTouched = Object.values(levers).some((pull) => pull !== 0);
    if (isTouched) {
      setJob(null);
      if (isPressed(overviewButton)) setOverview(false);
    }
    const helm = { throttle: 0, rudder: 0 };
    if (machine === 'boat') {
      helm.throttle = levers.drive;
      helm.rudder = levers.steer;
      levers = LEVERS_AT_REST;
    }
    if (autopilot.running) levers = autopilot.read(this.excavator, elapsed);
    this.excavator.update(levers, elapsed);
    this.#looks.update();
    const load = this.layer.loadOn(this.barge.collider);
    this.barge.update(helm, -(load?.force[1] ?? 0), elapsed);
    this.#shadowMachine();
    this.#makeWaves(elapsed);
    this.#moveCamera(elapsed);
    this.#showGauges(elapsed);
  }

  #shadowMachine(): void {
    const { body, colliders } = this.excavator;
    const turn = body.rotation ?? ([0, 0, 0, 1] as const);
    const place = (point: Vec3): Vec3 => {
      const [x, y, z] = rotateVector(turn, point);
      return [body.position[0] + x, body.position[1] + y, body.position[2] + z];
    };
    this.#hulk.position = place([0, 0.45, 0]);
    this.#hulk.rotation = turn;
    const bucket = colliders.find(({ shape }) => shape === 'bucket')!;
    this.#scoop.position = place(bucket.position);
    this.#scoop.rotation = combineRotations(turn, bucket.rotation ?? [0, 0, 0, 1]);
  }

  /** A wall at the far end of the sea that rocks back and forth. */
  #makeWaves(elapsed: number): void {
    // Starts gently, while the sea settles.
    this.#swell += (waveSlider.valueAsNumber - this.#swell) * (1 - Math.exp(-elapsed / 3));
    this.#phase += (elapsed / WAVE_SECONDS) * 2 * Math.PI;
    // Two rhythms that drift apart, so that no two waves are the same.
    const swell = 1 - Math.cos(this.#phase) * (0.75 + 0.25 * Math.sin(this.#phase * 0.23));
    this.#paddle.position = [
      TANK.width / 2 + PADDLE_OFFSET - (swell / 2) * WAVE_STROKE * this.#swell,
      2,
      0,
    ];
  }

  #moveCamera(elapsed: number): void {
    const { camera } = this.water;
    const share = 1 - Math.exp(-elapsed / CAMERA_LAG);
    let target: Vec3 = OVERVIEW_TARGET;
    if (!isPressed(overviewButton)) {
      const [x, y, z] =
        machine === 'boat' ? this.barge.collider.position : this.excavator.body.position;
      target = [x, y + 1.3, z];
    }
    const at = camera.target;
    camera.target = [0, 1, 2].map(
      (axis) => at[axis]! + (target[axis]! - at[axis]!) * share,
    ) as unknown as Vec3;
    if (!this.goal) return;
    const { zoom = camera.zoom, azimuth, elevation } = this.goal;
    camera.zoom *= (zoom / camera.zoom) ** share;
    if (elevation !== undefined) camera.elevation += (elevation - camera.elevation) * share;
    if (azimuth !== undefined) {
      const turn = ((((azimuth - camera.azimuth) % 360) + 540) % 360) - 180;
      camera.azimuth += turn * share;
    }
    if (Math.abs(camera.zoom / zoom - 1) < 0.005) this.goal = null;
  }

  #showGauges(elapsed: number): void {
    if (elapsed > 0) this.#fps += (1 / elapsed - this.#fps) * 0.05;
    this.#payload += (this.excavator.payload - this.#payload) * 0.08;
    if (performance.now() < this.#nextGauge) return;
    this.#nextGauge = performance.now() + 250;
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = this.layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('cargo').textContent = tonnes(this.barge.cargo);
    gauge('speed').textContent =
      `${(this.barge.speed * 3.6).toLocaleString(language, ONE_DIGIT)} km/h`;
  }
}

function showError(error: unknown): void {
  console.error(error);
  const isOld = error instanceof WaterError && error.code === 'unsupported';
  const reason = error instanceof Error ? error.message : String(error);
  const message = document.createElement('p');
  message.className = 'error';
  message.textContent = isOld ? text('unsupported') : `${text('failed')} ${reason}`;
  canvas.replaceWith(message);
}

const ONE_DIGIT = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

function tonnes(kilograms: number): string {
  return `${(kilograms / 1000).toLocaleString(language, ONE_DIGIT)} t`;
}

// Starts run one after another, so quick changes never leave two simulations on one canvas.
let queue = Promise.resolve();
function start(detail: Detail): Promise<void> {
  queue = queue
    .then(async () => {
      loading.hidden = false;
      coast?.destroy();
      coast = null;
      setJob(null);
      // Lets the page show that something is going on first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      coast = await Coast.create(detail);
      loading.hidden = true;
      // For trying things in the console.
      Object.assign(globalThis, { coast, autopilot, running: coast.water });
    })
    .catch((error: unknown) => {
      loading.hidden = true;
      showError(error);
    });
  return queue;
}

for (const button of document.querySelectorAll<HTMLElement>('[data-machine]')) {
  button.addEventListener('click', () => {
    setMachine(button.dataset.machine as Machine);
    setOverview(false);
  });
}
for (const button of jobButtons) {
  button.addEventListener('click', () => {
    setJob(isPressed(button) ? null : (button.dataset.job as JobName));
    if (autopilot.running) setOverview(false);
  });
}
overviewButton.addEventListener('click', () => setOverview(!isPressed(overviewButton)));
find('[data-reset]').addEventListener('click', () => {
  setJob(null);
  coast?.reset();
});
const languageButton = find('[data-language]');
languageButton.addEventListener('click', () => {
  switchLanguage();
  nameLanguageButton();
});
canvas.addEventListener('pointerdown', () => {
  if (coast) coast.goal = null;
});
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    if (!coast) return;
    coast.goal = null;
    const zoom = coast.water.camera.zoom * Math.exp(-event.deltaY * 0.0012);
    coast.water.camera.zoom = Math.min(Math.max(zoom, ZOOM_RANGE[0]), ZOOM_RANGE[1]);
  },
  { passive: false },
);

function nameLanguageButton(): void {
  languageButton.textContent = language === 'en' ? 'Español' : 'English';
  languageButton.lang = language === 'en' ? 'es' : 'en';
}

showTexts();
nameLanguageButton();
setMachine('excavator');
if (isPhone) find<HTMLDetailsElement>('.panel').open = false;
const asked = new URLSearchParams(location.search).get('detail');
const detail = asked && asked in CELL_SIZE ? (asked as Detail) : await guessDetail();
detailSelect.value = detail;
connectApplyButton(find<HTMLButtonElement>('[data-apply]'), [detailSelect], () => {
  void start(detailSelect.value as Detail);
});
await start(detail);
