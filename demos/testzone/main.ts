import type { Vec3 } from 'webgpu-solids-physics';
import { createSolidsLayer, type Hold, type SolidsLayer } from 'webgpu-solids-physics/water';
import { createWater, type Swell, type TankSize, type Water } from 'webgpu-water-physics';
import { Barge } from '../coast/barge';
import { CELL_SIZE, guessDetail, type Detail } from '../coast/detail';
import { HULL } from '../coast/landscape';
import { Excavator } from '../excavator/excavator';
import { BUCKET_SIZE } from '../excavator/geometry';
import { ExcavatorLooks } from '../excavator/looks';
import { Operator } from '../excavator/operator';
import { isPhone } from '../shared/device-speed';
import type { Place } from '../island/shapes';
import { Truck } from '../island/truck';
import { keepApart, type Bulky } from './apart';
import { Bulldozer } from './bulldozer';
import { ChaseCamera } from './chase-camera';
import controls from './controls.html?raw';
import { bulkOfBarge, bulkOfShip, isOnLand, LandFleet, type LandMachine } from './fleet';
import { Hulks } from './hulks';
import levers from './levers.html?raw';
import { Loader, SCOOP } from './loader';
import {
  connectCamera,
  connectLanguageButton,
  createStarter,
  find,
  gauge,
  isPressed,
  kilometresPerHour,
  showControlsOf,
  showError,
  tonnes,
} from './page';
import { Parking } from './parking';
import { Roller } from './roller';
import { Ship, SHIPS, type ShipName } from './ships';
import { language, showTexts } from './texts';
import {
  BERTH,
  BESIDE,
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

/** Width and depth in metres of the part around a machine in which the water is made of particles. */
const WINDOWS: Readonly<Record<Detail, { readonly width: number; readonly depth: number }>> = {
  low: { width: 32, depth: 24 },
  medium: { width: 38, depth: 28 },
  high: { width: 48, depth: 36 },
  ultra: { width: 48, depth: 36 },
};
/** The same with enough room for the frigate and its bow wave, whichever way it points. */
const LARGE_WINDOWS = {
  large: { width: 48, depth: 48, edge: 4.4 },
  huge: { width: 64, depth: 64, edge: 4.4 },
} as const;
type Area = 'small' | keyof typeof LARGE_WINDOWS;
/** The solver cannot handle many more. Above this, the cells get larger. */
const MOST_PARTICLES = 4e6;
/** With half of the particles: slightly less area, and slightly larger cells. */
const HALF = { area: 0.88, cell: 1.17 } as const;

/** What the page starts with. All of it can be changed there. */
interface Setup {
  readonly detail: Detail;
  readonly isHalf: boolean;
  /** The small one is only around the middle of the largest ship, the others around all of it. */
  readonly area: Area;
  /** Whether the edges of what is simulated are drawn as if they moved evenly. */
  readonly isSmooth: boolean;
}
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
const OVERVIEW = { azimuth: 14, elevation: 30, zoom: 0.24 } as const;
const OVERVIEW_TARGET: Vec3 = [0, 0, 40];
const CLOSE_UP: Readonly<Record<Machine, number>> = {
  excavator: 2.7,
  truck: 2.2,
  bulldozer: 2.6,
  loader: 2.5,
  roller: 2.8,
  barge: 1.8,
  dinghy: 2.5,
  workboat: 1.9,
  freighter: 1.25,
  container: 0.8,
  frigate: 0.7,
  hopper: 0.95,
};
/** Waves from the open sea with the slider all the way up. */
const SWELLS: readonly Swell[] = [
  { height: 0.62, length: 15, direction: [0.35, 1] },
  { height: 0.34, length: 9.4, direction: [-0.3, 1] },
  { height: 0.2, length: 6.1, direction: [0.9, 0.7] },
  { height: 0.11, length: 4.1, direction: [0.1, 1] },
];
/** Metres from the edge of the simulated part at which a boat is not simulated any more. */
const BOAT_MARGIN = 5.5;
/** The same for the space around the hopper barge, which is long but narrow. */
const HOPPER_MARGIN = 0.7;
/** The same for boats without a cargo, which can float anywhere in the tank. */
const TANK_MARGIN = 12;
/** Metres that the simulated part jumps when another machine is picked, at least. */
const JUMP = 4;
/** Seconds ships are held after that, until the new water has come to rest. */
const SETTLING_SECONDS = 0.6;
const [START, TRUCK_START] = PLACES.quay;
/** Next to each other on the quay. */
const LINE_UP = { loader: [31, -34], bulldozer: [40, -34], roller: [49, -34] } as const;

type SeaMachine = 'barge' | ShipName;
type Machine = LandMachine | SeaMachine;
document.body.insertAdjacentHTML('beforeend', controls.replace('<!-- levers -->', levers));
const canvas = find<HTMLCanvasElement>('canvas');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const amountSelect = find<HTMLSelectElement>('[data-setting="amount"]');
const areaSelect = find<HTMLSelectElement>('[data-setting="area"]');
const edgeSelect = find<HTMLSelectElement>('[data-setting="edge"]');
const waveSlider = find<HTMLInputElement>('[data-setting="waves"]');
const machineSelect = find<HTMLSelectElement>('[data-setting="machine"]');
const placeSelect = find<HTMLSelectElement>('[data-setting="place"]');
const overviewButton = find('[data-overview]');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));

let machine: Machine = 'excavator';
let zone: Zone | null = null;

/** Nobody at the helm. */
const ADRIFT = { throttle: 0, rudder: 0 } as const;

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  if (zone) zone.camera.goal = on ? { ...OVERVIEW } : { zoom: CLOSE_UP[machine], elevation: 20 };
}

function setMachine(next: Machine): void {
  machine = next;
  machineSelect.value = next;
  showControlsOf(next, isOnLand(next) ? 'land' : 'sea');
}

interface Fleet {
  readonly land: LandFleet;
  readonly barge: Barge;
  readonly ships: Readonly<Record<ShipName, Ship>>;
}

class Zone {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly land: LandFleet;
  readonly barge: Barge;
  readonly ships: Readonly<Record<ShipName, Ship>>;
  readonly camera: ChaseCamera;
  readonly #hulks: Hulks;
  readonly #parking: Parking;
  #settling = SETTLING_SECONDS;
  readonly #bulky: readonly Bulky[];
  readonly #window: { readonly width: number; readonly depth: number };
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;
  #waves = -1;

  static async create({ detail, isHalf, area, isSmooth }: Setup): Promise<Zone> {
    const barge = new Barge({
      berth: BERTH,
      seaLevel: SEA_LEVEL,
      ground: surface,
    });
    const ships = Object.fromEntries(
      Object.entries(SHIPS).map(([name, type]) => [name, new Ship(type)]),
    ) as Record<ShipName, Ship>;
    const truck = new Truck(onSurface(TRUCK_START));
    const bulldozer = new Bulldozer(onSurface(LINE_UP.bulldozer));
    const loader = new Loader(onSurface(LINE_UP.loader));
    const roller = new Roller(onSurface(LINE_UP.roller));
    const excavator = new Excavator(onSurface(START), [barge, ships.hopper, truck], 2.4);
    const looks = new ExcavatorLooks(excavator);
    const land = new LandFleet({ excavator, looks, truck, bulldozer, loader, roller });
    const hulks = new Hulks(land);
    const share = isHalf ? HALF.area : 1;
    const small = { width: WINDOWS[detail].width * share, depth: WINDOWS[detail].depth * share };
    const window = area === 'small' ? small : LARGE_WINDOWS[area];
    // The camera measures distances in windows, but should not move back for a larger one.
    const view = Math.hypot(window.width, window.depth) / Math.hypot(small.width, small.depth);
    const volume = window.width * window.depth * SEA_LEVEL;
    const cellSize = Math.max(
      CELL_SIZE[detail] * (isHalf ? HALF.cell : 1),
      Math.cbrt((volume * PARTICLES_PER_CELL) / MOST_PARTICLES),
    );
    // What is in the bucket, on the truck and in the boat is no part of the ground.
    const holds: Hold[] = [
      holdOf(
        excavator.colliders.find(({ shape }) => shape === 'bucket')!,
        BUCKET_SIZE,
        0.3,
      ),
      holdOf(loader.bucket, SCOOP, 0.4),
      { solid: truck.floor, min: [-1.9, 0.1, -1.2], max: [1.9, 2.4, 1.2] },
      holdOf(barge.collider, HULL, 1.2),
      holdOf(ships.hopper.collider, SHIPS.hopper.size, 2),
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
        reach: REACH[detail] * share,
        ...(!isSmooth && { blend: 0 }),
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
      colliders: land.colliders,
      models: [...land.models, ...[barge, ...Object.values(ships)].map((ship) => ship.model)],
    });
    const water = await createWater(canvas, {
      tank: TANK,
      endless: true,
      horizon: HORIZON,
      detailArea: { ...window, center: START, smooth: isSmooth },
      seabed: { ...WORLD, height: surface, exposure },
      fill: SEA_LEVEL / TANK.height,
      particles: (volume * PARTICLES_PER_CELL) / cellSize ** 3,
      interaction: { stir: false },
      camera: { ...OVERVIEW, zoom: OVERVIEW.zoom * view },
      appearance: {
        waterColor: '#3f9fb5',
        clarity: 4.5,
        foam: 0.55,
        // Real ships are about five times as large as those that the foam is made for.
        foamSpeed: 2.2,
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
      colliders: [
        barge.collider,
        ...Object.values(ships).map((ship) => ship.collider),
        ...hulks.colliders,
      ],
      extensions: [layer],
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      realTimeFps: 28,
      onError: showError,
    });
    return new Zone(water, layer, { land, barge, ships }, hulks, window, view);
  }

  private constructor(
    water: Water,
    layer: SolidsLayer,
    fleet: Fleet,
    hulks: Hulks,
    window: { readonly width: number; readonly depth: number },
    view: number,
  ) {
    this.water = water;
    this.layer = layer;
    this.land = fleet.land;
    this.barge = fleet.barge;
    this.ships = fleet.ships;
    this.#hulks = hulks;
    this.#parking = new Parking(fleet.land);
    this.#bulky = [
      ...fleet.land.bulky,
      bulkOfBarge(fleet.barge),
      ...Object.values(fleet.ships).map(bulkOfShip),
    ];
    this.#window = window;
    this.camera = new ChaseCamera(water.camera, view);
    water.camera.target = OVERVIEW_TARGET;
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  reset(): void {
    this.#settling = SETTLING_SECONDS;
    this.land.reset();
    this.#parking.reset();
    this.water.reset();
    this.barge.reset();
    for (const ship of Object.values(this.ships)) ship.reset();
  }

  destroy(): void {
    this.water.destroy();
  }

  /** Puts the machine down somewhere else. */
  bring(name: PlaceName): void {
    if (!isOnLand(machine)) return;
    const [excavator, truck, heading] = PLACES[name];
    let spot: Place = machine === 'truck' ? truck : excavator;
    if (machine !== 'truck' && machine !== 'excavator') {
      const [ahead, right] = BESIDE[machine];
      const [c, s] = [Math.cos(heading), Math.sin(heading)];
      spot = [excavator[0] + ahead * c + right * s, excavator[1] - ahead * s + right * c];
    }
    this.#parking.reset();
    this.land[machine].place(onSurface(spot), heading);
  }

  get #active(): Vec3 {
    if (isOnLand(machine)) return this.land[machine].body.position;
    return machine === 'barge' ? this.barge.collider.position : this.ships[machine].position;
  }

  /** m/s of the machine in use. */
  get #speed(): number {
    return isOnLand(machine) ? this.land.speedOf(machine) : this.#vessel(machine).speed;
  }

  #vessel(name: SeaMachine): Barge | Ship {
    return name === 'barge' ? this.barge : this.ships[name];
  }

  #update(elapsed: number): void {
    const levers = operator.read();
    if (isPressed(overviewButton) && Object.values(levers).some((pull) => pull !== 0)) {
      setOverview(false);
    }
    const { drive, steer } = levers;
    const driven = isOnLand(machine) ? machine : null;
    this.land.update(driven, levers, elapsed);
    this.#parking.update(driven ? [this.land[driven].body] : [], elapsed);
    this.#moveWindow(elapsed);
    const sailing = isOnLand(machine) ? null : this.#vessel(machine);
    for (const vessel of [this.barge, ...Object.values(this.ships)]) {
      const helm = vessel === sailing ? { throttle: drive, rudder: steer } : ADRIFT;
      const load = this.layer.loadOn(vessel.collider);
      vessel.update(helm, -(load?.force[1] ?? 0), elapsed);
    }
    keepApart(this.#bulky);
    this.#hulks.update();
    this.#makeWaves();
    this.#moveCamera(elapsed);
    this.#showGauges(elapsed);
  }

  /** Everything is simulated around the machine in use, and stays as it is everywhere else. */
  #moveWindow(elapsed: number): void {
    const [x, , z] = this.#active;
    const { width, depth } = this.#window;
    const reachX = (WORLD.width - width) / 2 - 2;
    const reachZ = (WORLD.depth - depth) / 2 - 2;
    const [middleX, middleZ] = [
      Math.min(Math.max(x, -reachX), reachX),
      Math.min(Math.max(z, -reachZ), reachZ),
    ];
    const [lastX, lastZ] = this.water.detailCenter ?? START;
    this.water.detailCenter = [middleX, middleZ];
    const hasJumped = Math.hypot(middleX - lastX, middleZ - lastZ) > JUMP;
    this.#settling = hasJumped ? SETTLING_SECONDS : Math.max(this.#settling - elapsed, 0);
    const isSettling = this.#settling > 0;
    this.layer.focus = [x, z];
    const isNear = ([px, , pz]: Vec3, margin: number) =>
      Math.abs(px - x) < width / 2 - margin && Math.abs(pz - z) < depth / 2 - margin;
    this.barge.hold(isSettling || !isNear(this.barge.collider.position, BOAT_MARGIN));
    const { hopper, ...others } = this.ships;
    const [hopperX, , hopperZ] = hopper.collider.position;
    const isHopperOutside =
      Math.abs(hopperX - x) > width / 2 - hopper.reach[0] - HOPPER_MARGIN ||
      Math.abs(hopperZ - z) > depth / 2 - hopper.reach[1] - HOPPER_MARGIN;
    if (hopper.isLoaded) hopper.hold(isSettling || isHopperOutside);
    for (const ship of hopper.isLoaded ? Object.values(others) : Object.values(this.ships)) {
      const [px, , pz] = ship.collider.position;
      const margin = ship.max[0] + TANK_MARGIN;
      ship.hold(
        isSettling ||
          Math.abs(px - middleX) > TANK.width / 2 - margin ||
          Math.abs(pz - middleZ) > TANK.depth / 2 - margin,
      );
    }
  }

  #makeWaves(): void {
    const strength = waveSlider.valueAsNumber;
    if (strength === this.#waves) return;
    this.#waves = strength;
    this.water.swell = SWELLS.map((swell) => ({ ...swell, height: swell.height * strength }));
  }

  #moveCamera(elapsed: number): void {
    if (isPressed(overviewButton)) {
      this.camera.update(elapsed, OVERVIEW_TARGET, null);
      return;
    }
    const [x, y, z] = this.#active;
    const { heading } = isOnLand(machine) ? this.land[machine] : this.#vessel(machine);
    const speed = this.#speed;
    // Diggers turn too often, on the spot.
    const isDigger = machine === 'excavator' || machine === 'bulldozer';
    this.camera.update(elapsed, [x, y + 1.3, z], {
      speed,
      ...(!isDigger && { heading }),
    });
  }

  #showGauges(elapsed: number): void {
    if (elapsed > 0) this.#fps += (1 / elapsed - this.#fps) * 0.05;
    const payload = this.land[machine === 'loader' ? 'loader' : 'excavator'].payload;
    this.#payload += (payload - this.#payload) * 0.08;
    if (performance.now() < this.#nextGauge) return;
    this.#nextGauge = performance.now() + 250;
    const loaded = machine === 'hopper' ? this.ships.hopper : this.barge;
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = this.layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('truckCargo').textContent = tonnes(this.land.truck.cargo);
    gauge('cargo').textContent = tonnes(loaded.cargo);
    gauge('speed').textContent = kilometresPerHour(this.#speed);
  }
}

/** The room inside of a box that is open at the top, and `above` metres on top of it. */
function holdOf(solid: object, [length, height, width]: Vec3, above: number): Hold {
  const half = [length / 2, height / 2, width / 2] as const;
  return { solid, min: [-half[0], -half[1], -half[2]], max: [half[0], half[1] + above, half[2]] };
}

const start = createStarter(
  () => {
    zone?.destroy();
    zone = null;
  },
  async () => {
    zone = await Zone.create({
      detail: detailSelect.value as Detail,
      isHalf: amountSelect.value === 'half',
      area: areaSelect.value as Area,
      isSmooth: edgeSelect.value === 'smooth',
    });
    // For trying things in the console.
    Object.assign(globalThis, { zone, running: zone.water });
  },
);

machineSelect.addEventListener('change', () => {
  setMachine(machineSelect.value as Machine);
  setOverview(false);
  // Or the keys that drive the machine would pick another one.
  machineSelect.blur();
});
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
for (const select of [detailSelect, amountSelect, areaSelect, edgeSelect]) {
  select.addEventListener('change', () => void start());
}
connectCamera(canvas, () => zone?.camera);

showTexts();
connectLanguageButton();
setMachine('excavator');
if (isPhone) find<HTMLDetailsElement>('.panel').open = false;
const query = new URLSearchParams(location.search);
const asked = query.get('detail');
const detail = asked && asked in CELL_SIZE ? (asked as Detail) : await guessDetail();
detailSelect.value = detail;
// On Low, half would leave too little of everything.
amountSelect.value = query.get('particles') ?? (detail === 'low' ? 'full' : 'half');
areaSelect.value = query.get('area') ?? (isPhone ? 'small' : 'large');
edgeSelect.value = query.get('edge') ?? 'smooth';
await start();
