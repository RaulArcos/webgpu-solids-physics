import { combineRotations, rotateVector, type Vec3 } from 'webgpu-solids-physics';
import { createSolidsLayer, type Hold, type SolidsLayer } from 'webgpu-solids-physics/water';
import {
  createWater,
  WaterError,
  type BoxCollider,
  type BucketCollider,
  type Swell,
  type TankSize,
  type Water,
} from 'webgpu-water-physics';
import { Barge } from '../coast/barge';
import { CELL_SIZE, guessDetail, type Detail } from '../coast/detail';
import { HULL } from '../coast/landscape';
import { Excavator, LEVERS_AT_REST } from '../excavator/excavator';
import { BUCKET_SIZE, TRACK } from '../excavator/geometry';
import { ExcavatorLooks } from '../excavator/looks';
import { Operator } from '../excavator/operator';
import { isPhone } from '../shared/device-speed';
import { clamp01 } from '../island/shapes';
import { Truck } from '../island/truck';
import controls from './controls.html?raw';
import { language, showTexts, switchLanguage, text } from './texts';
import {
  BERTH,
  DEPTH,
  exposure,
  onSurface,
  PLACES,
  SEA_LEVEL,
  surface,
  terrainAt,
  WORLD,
  ZONE_SOILS,
  type PlaceName,
} from './zone';

/** The part around a machine in which the water is made of particles. */
const WINDOWS: Readonly<Record<Detail, { readonly width: number; readonly depth: number }>> = {
  low: { width: 32, depth: 24 },
  medium: { width: 38, depth: 28 },
  high: { width: 48, depth: 36 },
  ultra: { width: 48, depth: 36 },
};
/** The part of the sea around it that waves and wakes run through. */
const TANK: TankSize = { width: 130, height: 7.5, depth: 110 };
/** Metres around a machine in which the ground is made of grains. */
const REACH: Readonly<Record<Detail, number>> = { low: 8, medium: 9, high: 11, ultra: 11 };
const PARTICLES_PER_CELL = 4;
/** Deeper than the sea is, for the waves and for what they pile up. */
const DEEPEST_WATER = 2.6;
/** Metres to where the sea fades into the sky. */
const HORIZON = 1600;
const HAZE = 1300;
/** Seconds the camera and the simulated part of the world trail behind. */
const CAMERA_LAG = 0.35;
/** Seconds it takes the camera to get behind a truck or a boat, and degrees that it stays beside it. */
const CHASE_LAG = 0.9;
const CHASE_ANGLE = 16;
/** Milliseconds without chasing after the camera was turned by hand. */
const DRAG_PAUSE = 4000;
const ZOOM_RANGE = [0.12, 9] as const;
const OVERVIEW = { azimuth: 14, elevation: 30, zoom: 0.24 } as const;
const OVERVIEW_TARGET: Vec3 = [0, 0, 40];
const CLOSE_UP = { excavator: 2.7, truck: 2.2, boat: 1.8 } as const;
/** Waves from the open sea with the slider all the way up. */
const SWELLS: readonly Swell[] = [
  { height: 0.62, length: 15, direction: [0.35, 1] },
  { height: 0.34, length: 9.4, direction: [-0.3, 1] },
  { height: 0.2, length: 6.1, direction: [0.9, 0.7] },
  { height: 0.11, length: 4.1, direction: [0.1, 1] },
];
/** Metres from the edge of the simulated part at which a boat is not simulated any more. */
const BOAT_MARGIN = 5.5;
const [START, TRUCK_START] = PLACES.quay;

type Machine = 'excavator' | 'truck' | 'boat';

document.body.insertAdjacentHTML('beforeend', controls);
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const gauge = (name: string) => find(`[data-gauge="${name}"]`);
const canvas = find<HTMLCanvasElement>('canvas');
const loading = find('.loading');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const waveSlider = find<HTMLInputElement>('[data-setting="waves"]');
const placeSelect = find<HTMLSelectElement>('[data-setting="place"]');
const overviewButton = find('[data-overview]');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));

let machine: Machine = 'excavator';
let zone: Zone | null = null;

const isPressed = (button: HTMLElement) => button.ariaPressed === 'true';

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  if (zone) zone.goal = on ? { ...OVERVIEW } : { zoom: CLOSE_UP[machine], elevation: 20 };
}

function setMachine(next: Machine): void {
  machine = next;
  for (const button of document.querySelectorAll<HTMLElement>('[data-machine]')) {
    button.ariaPressed = String(button.dataset.machine === machine);
  }
  for (const part of document.querySelectorAll<HTMLElement>('[data-for]')) {
    part.hidden = !part.dataset.for!.split(' ').includes(machine);
  }
}

/** What the water feels of the machines. The soil feels the real ones. */
interface Hulks {
  readonly excavator: BoxCollider;
  readonly scoop: BucketCollider;
  readonly truck: BoxCollider;
}

class Zone {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly excavator: Excavator;
  readonly truck: Truck;
  readonly barge: Barge;
  /** Where the camera is going. Dragging or scrolling cancels it. */
  goal: { azimuth?: number; elevation?: number; zoom?: number } | null = null;
  /** When the camera was last turned by hand. */
  lastDrag = -Infinity;
  readonly #looks: ExcavatorLooks;
  readonly #hulks: Hulks;
  readonly #window: { readonly width: number; readonly depth: number };
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;
  #waves = -1;

  static async create(detail: Detail): Promise<Zone> {
    const barge = new Barge({
      berth: BERTH,
      seaLevel: SEA_LEVEL,
      ground: surface,
      thrust: 34_000,
      topSpeed: 3.2,
    });
    const truck = new Truck(onSurface(TRUCK_START));
    const excavator = new Excavator(onSurface(START), [barge, truck], 2.4);
    const looks = new ExcavatorLooks(excavator);
    const unseen = { visible: false, waterOnly: true, position: [0, -9, 0] as Vec3 } as const;
    const hulks: Hulks = {
      excavator: { ...unseen, shape: 'box', size: [TRACK.length, 0.9, 3.2] },
      scoop: { ...unseen, shape: 'bucket', size: BUCKET_SIZE },
      truck: { ...unseen, shape: 'box', size: [6, 1.4, 2.5] },
    };
    const window = WINDOWS[detail];
    // What is in the bucket, on the truck and in the boat is no part of the ground.
    const holds: Hold[] = [
      holdOf(
        excavator.colliders.find(({ shape }) => shape === 'bucket')!,
        BUCKET_SIZE,
        0.3,
      ),
      { solid: truck.floor, min: [-1.9, 0.1, -1.2], max: [1.9, 2.4, 1.2] },
      holdOf(barge.collider, HULL, 1.2),
    ];
    const isSlow = detail === 'low';
    const layer = createSolidsLayer({
      world: WORLD,
      materials: ZONE_SOILS,
      material: 'topsoil',
      terrain: {
        at: terrainAt,
        resolution: 0.5,
        seaLevel: SEA_LEVEL,
        depth: DEPTH,
        reach: REACH[detail],
        // Deep enough to leave tracks.
        give: 0.12,
        pavement: 'asphalt',
        edgeLine: 0.14,
      },
      holds,
      dryingTime: Infinity,
      // Small waves may lick at the beach without waking all of it.
      erosionSpeed: 1.2,
      performance: {
        preset: isSlow ? 'fast' : 'balanced',
        stepHeight: 'tank',
        firmness: 2.5,
        sleepSpeed: 0.06,
        halfSurface: detail !== 'ultra',
      },
      colliders: [...excavator.colliders, ...truck.colliders],
      models: [...looks.models, ...truck.models, barge.model],
    });
    const volume = window.width * window.depth * SEA_LEVEL;
    const water = await createWater(canvas, {
      tank: TANK,
      endless: true,
      horizon: HORIZON,
      detailArea: { ...window, center: START },
      seabed: { ...WORLD, height: surface, exposure },
      fill: SEA_LEVEL / TANK.height,
      particles: (volume * PARTICLES_PER_CELL) / CELL_SIZE[detail] ** 3,
      interaction: { stir: false },
      camera: OVERVIEW,
      appearance: {
        waterColor: '#3f9fb5',
        clarity: 4.5,
        foam: 0.55,
        floorColor: '#6f8f86',
        background: 'sky',
        haze: HAZE,
      },
      performance: {
        preset: isSlow ? 'speed' : 'balanced',
        maxWaterDepth: DEEPEST_WATER,
        surfaceScale: detail === 'ultra' ? 1 : 0.75,
        causticsInterval: 3,
        maxFoam: isSlow ? 2 ** 15 : 2 ** 17,
        targetFps: 45,
        minPixelRatio: 0.6,
      },
      colliders: [barge.collider, hulks.excavator, hulks.scoop, hulks.truck],
      extensions: [layer],
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      realTimeFps: 28,
      onError: showError,
    });
    return new Zone(water, layer, excavator, truck, barge, looks, hulks, window);
  }

  private constructor(
    water: Water,
    layer: SolidsLayer,
    excavator: Excavator,
    truck: Truck,
    barge: Barge,
    looks: ExcavatorLooks,
    hulks: Hulks,
    window: { readonly width: number; readonly depth: number },
  ) {
    this.water = water;
    this.layer = layer;
    this.excavator = excavator;
    this.truck = truck;
    this.barge = barge;
    this.#looks = looks;
    this.#hulks = hulks;
    this.#window = window;
    water.camera.target = OVERVIEW_TARGET;
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  reset(): void {
    this.excavator.reset();
    this.truck.reset();
    this.water.reset();
    this.barge.reset();
  }

  destroy(): void {
    this.water.destroy();
  }

  /** Puts the machine down somewhere else. */
  bring(name: PlaceName): void {
    if (machine === 'boat') return;
    const [excavator, truck, heading] = PLACES[name];
    this[machine].place(onSurface(machine === 'truck' ? truck : excavator), heading);
  }

  get #active(): Vec3 {
    if (machine === 'boat') return this.barge.collider.position;
    return this[machine].body.position;
  }

  #update(elapsed: number): void {
    let levers = operator.read();
    if (isPressed(overviewButton) && Object.values(levers).some((pull) => pull !== 0)) {
      setOverview(false);
    }
    const helm = { throttle: 0, rudder: 0 };
    let wheel = { drive: 0, steer: 0, tip: 0 };
    if (machine === 'boat') helm.throttle = levers.drive;
    if (machine === 'boat') helm.rudder = levers.steer;
    if (machine === 'truck') wheel = { drive: levers.drive, steer: levers.steer, tip: levers.boom };
    if (machine !== 'excavator') levers = LEVERS_AT_REST;

    this.excavator.update(levers, elapsed);
    this.#looks.update();
    this.truck.update(wheel, elapsed);
    this.#moveWindow();
    const load = this.layer.loadOn(this.barge.collider);
    this.barge.update(helm, -(load?.force[1] ?? 0), elapsed);
    this.#shadowMachines();
    this.#makeWaves();
    this.#moveCamera(elapsed);
    this.#showGauges(elapsed);
  }

  /** Everything is simulated around the machine in use, and stays as it is everywhere else. */
  #moveWindow(): void {
    const [x, , z] = this.#active;
    const { width, depth } = this.#window;
    const reachX = (WORLD.width - width) / 2 - 2;
    const reachZ = (WORLD.depth - depth) / 2 - 2;
    this.water.detailCenter = [
      Math.min(Math.max(x, -reachX), reachX),
      Math.min(Math.max(z, -reachZ), reachZ),
    ];
    this.layer.focus = [x, z];
    const isNear = ([px, , pz]: Vec3, margin: number) =>
      Math.abs(px - x) < width / 2 - margin && Math.abs(pz - z) < depth / 2 - margin;
    this.barge.hold(!isNear(this.barge.collider.position, BOAT_MARGIN));
  }

  #shadowMachines(): void {
    const { body, colliders } = this.excavator;
    const hulks = this.#hulks;
    const turn = body.rotation ?? ([0, 0, 0, 1] as const);
    const place = ({ position, rotation = [0, 0, 0, 1] }: typeof body, point: Vec3): Vec3 => {
      const [x, y, z] = rotateVector(rotation, point);
      return [position[0] + x, position[1] + y, position[2] + z];
    };
    hulks.excavator.position = place(body, [0, 0.45, 0]);
    hulks.excavator.rotation = turn;
    const bucket = colliders.find(({ shape }) => shape === 'bucket')!;
    hulks.scoop.position = place(body, bucket.position);
    hulks.scoop.rotation = combineRotations(turn, bucket.rotation ?? [0, 0, 0, 1]);
    hulks.truck.position = place(this.truck.body, [0, 0.9, 0]);
    hulks.truck.rotation = this.truck.body.rotation;
  }

  #makeWaves(): void {
    const strength = waveSlider.valueAsNumber;
    if (strength === this.#waves) return;
    this.#waves = strength;
    this.water.swell = SWELLS.map((swell) => ({ ...swell, height: swell.height * strength }));
  }

  #moveCamera(elapsed: number): void {
    const { camera } = this.water;
    const share = 1 - Math.exp(-elapsed / CAMERA_LAG);
    let target: Vec3 = OVERVIEW_TARGET;
    if (!isPressed(overviewButton)) {
      const [x, y, z] = this.#active;
      target = [x, y + 1.3, z];
    }
    const at = camera.target;
    camera.target = [0, 1, 2].map(
      (axis) => at[axis]! + (target[axis]! - at[axis]!) * share,
    ) as unknown as Vec3;
    this.#chase(elapsed);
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

  /** Turns to look over the shoulder of the driver, unless somebody has just turned the camera. */
  #chase(elapsed: number): void {
    if (isPressed(overviewButton) || machine === 'excavator') return;
    if (performance.now() - this.lastDrag < DRAG_PAUSE) return;
    const { speed, heading } = machine === 'truck' ? this.truck : this.barge;
    const share = clamp01((speed - 0.6) / 2) * (1 - Math.exp(-elapsed / CHASE_LAG));
    if (share === 0) return;
    const { camera } = this.water;
    const behind = (Math.atan2(-Math.cos(heading), Math.sin(heading)) * 180) / Math.PI;
    const turn = ((((behind + CHASE_ANGLE - camera.azimuth) % 360) + 540) % 360) - 180;
    camera.azimuth += turn * share;
  }

  #showGauges(elapsed: number): void {
    if (elapsed > 0) this.#fps += (1 / elapsed - this.#fps) * 0.05;
    this.#payload += (this.excavator.payload - this.#payload) * 0.08;
    if (performance.now() < this.#nextGauge) return;
    this.#nextGauge = performance.now() + 250;
    const speed = machine === 'boat' ? this.barge.speed : Math.abs(this.truck.speed);
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = this.layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('truckCargo').textContent = tonnes(this.truck.cargo);
    gauge('cargo').textContent = tonnes(this.barge.cargo);
    gauge('speed').textContent = `${(speed * 3.6).toLocaleString(language, ONE_DIGIT)} km/h`;
  }
}

/** The room inside of a box that is open at the top, and `above` metres on top of it. */
function holdOf(solid: object, [length, height, width]: Vec3, above: number): Hold {
  const half = [length / 2, height / 2, width / 2] as const;
  return { solid, min: [-half[0], -half[1], -half[2]], max: [half[0], half[1] + above, half[2]] };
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
      zone?.destroy();
      zone = null;
      // Lets the page show that something is going on first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      zone = await Zone.create(detail);
      loading.hidden = true;
      // For trying things in the console.
      Object.assign(globalThis, { zone, running: zone.water });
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
placeSelect.addEventListener('change', () => {
  zone?.bring(placeSelect.value as PlaceName);
  setOverview(false);
  // Or the keys that drive the machine would pick another place.
  placeSelect.blur();
});
overviewButton.addEventListener('click', () => setOverview(!isPressed(overviewButton)));
find('[data-reset]').addEventListener('click', () => {
  zone?.reset();
});
const languageButton = find('[data-language]');
languageButton.addEventListener('click', () => {
  switchLanguage();
  nameLanguageButton();
});
detailSelect.addEventListener('change', () => void start(detailSelect.value as Detail));
canvas.addEventListener('pointerdown', () => {
  if (zone) zone.goal = null;
});
canvas.addEventListener('pointermove', ({ buttons }) => {
  if (zone && buttons > 0) zone.lastDrag = performance.now();
});
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    if (!zone) return;
    zone.goal = null;
    const zoom = zone.water.camera.zoom * Math.exp(-event.deltaY * 0.0012);
    zone.water.camera.zoom = Math.min(Math.max(zoom, ZOOM_RANGE[0]), ZOOM_RANGE[1]);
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
await start(detail);
