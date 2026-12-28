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
import { Barge, DENSITY as BARGE_DENSITY } from '../coast/barge';
import { CELL_SIZE, guessDetail, type Detail } from '../coast/detail';
import { HULL } from '../coast/landscape';
import { Excavator, LEVERS_AT_REST } from '../excavator/excavator';
import { BUCKET_SIZE, TRACK } from '../excavator/geometry';
import { ExcavatorLooks } from '../excavator/looks';
import { Operator } from '../excavator/operator';
import { isPhone } from '../shared/device-speed';
import { clamp01, type Place } from '../island/shapes';
import { Truck } from '../island/truck';
import { keepApart, type Bulky } from './apart';
import { Bulldozer } from './bulldozer';
import controls from './controls.html?raw';
import { Loader, SCOOP } from './loader';
import { Roller } from './roller';
import { HANDS_OFF, type Rover } from './rover';
import { Ship, SHIPS, type ShipName } from './ships';
import { language, showTexts, switchLanguage, text } from './texts';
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

/** The part around a machine in which the water is made of particles. */
const WINDOWS: Readonly<Record<Detail, { readonly width: number; readonly depth: number }>> = {
  low: { width: 32, depth: 24 },
  medium: { width: 38, depth: 28 },
  high: { width: 48, depth: 36 },
  ultra: { width: 48, depth: 36 },
};
/** With half of the particles: slightly less area, and slightly larger cells. */
const HALF = { area: 0.88, cell: 1.17 } as const;

/** What the page starts with. All of it can be changed there. */
interface Setup {
  readonly detail: Detail;
  readonly isHalf: boolean;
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

const LAND_MACHINES = ['excavator', 'truck', 'bulldozer', 'loader', 'roller'] as const;
type LandMachine = (typeof LAND_MACHINES)[number];
type SeaMachine = 'barge' | ShipName;
type Machine = LandMachine | SeaMachine;
const isOnLand = (name: Machine): name is LandMachine =>
  (LAND_MACHINES as readonly string[]).includes(name);

document.body.insertAdjacentHTML('beforeend', controls);
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const gauge = (name: string) => find(`[data-gauge="${name}"]`);
const canvas = find<HTMLCanvasElement>('canvas');
const loading = find('.loading');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const amountSelect = find<HTMLSelectElement>('[data-setting="amount"]');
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

const isPressed = (button: HTMLElement) => button.ariaPressed === 'true';

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  if (zone) zone.goal = on ? { ...OVERVIEW } : { zoom: CLOSE_UP[machine], elevation: 20 };
}

function setMachine(next: Machine): void {
  machine = next;
  machineSelect.value = next;
  const kinds = isOnLand(next) ? [next, 'land'] : [next, 'sea'];
  for (const part of document.querySelectorAll<HTMLElement>('[data-for]')) {
    part.hidden = !part.dataset.for!.split(' ').some((kind) => kinds.includes(kind));
  }
}

/** What the water feels of the machines. The soil feels the real ones. */
interface Hulks {
  readonly excavator: BoxCollider;
  readonly scoop: BucketCollider;
  readonly truck: BoxCollider;
}

/** The body of a machine, for the water: what it moves with, its middle and its size. */
interface Hulk {
  readonly rover: Rover;
  readonly middle: Vec3;
  readonly collider: BoxCollider;
}

interface Fleet {
  readonly excavator: Excavator;
  readonly truck: Truck;
  readonly bulldozer: Bulldozer;
  readonly loader: Loader;
  readonly roller: Roller;
  readonly barge: Barge;
  readonly ships: Readonly<Record<ShipName, Ship>>;
}

/** Everything that would drive or float through something else. */
function bulkOf(fleet: Fleet): readonly Bulky[] {
  const { excavator, truck, bulldozer, loader, roller, barge, ships } = fleet;
  const [length, height, width] = HULL;
  return [
    { pose: excavator.body, halfLength: 2, halfWidth: 1.6, mass: 14_000 },
    { pose: truck.body, halfLength: 3.1, halfWidth: 1.3, mass: 9_000 },
    { pose: bulldozer.body, halfLength: 2.1, halfWidth: 1.5, mass: 12_000 },
    { pose: loader.body, halfLength: 2.3, halfWidth: 1.35, mass: 11_000 },
    { pose: roller.body, halfLength: 2.3, halfWidth: 1.15, mass: 12_000 },
    {
      pose: barge.collider,
      halfLength: length / 2,
      halfWidth: width / 2,
      mass: BARGE_DENSITY * length * height * width,
    },
    ...Object.values(ships).map((ship) => ({
      pose: ship.collider,
      halfLength: ship.max[0],
      halfWidth: ship.max[2],
      mass: ship.mass,
    })),
  ];
}

class Zone {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly excavator: Excavator;
  readonly truck: Truck;
  readonly bulldozer: Bulldozer;
  readonly loader: Loader;
  readonly roller: Roller;
  readonly barge: Barge;
  readonly ships: Readonly<Record<ShipName, Ship>>;
  /** Where the camera is going. Dragging or scrolling cancels it. */
  goal: { azimuth?: number; elevation?: number; zoom?: number } | null = null;
  /** When the camera was last turned by hand. */
  lastDrag = -Infinity;
  readonly #looks: ExcavatorLooks;
  readonly #hulks: Hulks;
  #settling = SETTLING_SECONDS;
  readonly #roverHulks: readonly Hulk[];
  readonly #bulky: readonly Bulky[];
  readonly #window: { readonly width: number; readonly depth: number };
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;
  #waves = -1;

  static async create({ detail, isHalf, isSmooth }: Setup): Promise<Zone> {
    const barge = new Barge({
      berth: BERTH,
      seaLevel: SEA_LEVEL,
      ground: surface,
      thrust: 34_000,
      topSpeed: 3.2,
    });
    const ships = Object.fromEntries(
      Object.entries(SHIPS).map(([name, type]) => [name, new Ship(type)]),
    ) as Record<ShipName, Ship>;
    const truck = new Truck(onSurface(TRUCK_START));
    const bulldozer = new Bulldozer(onSurface(LINE_UP.bulldozer));
    const loader = new Loader(onSurface(LINE_UP.loader));
    const roller = new Roller(onSurface(LINE_UP.roller));
    const rovers = [bulldozer, loader, roller];
    const excavator = new Excavator(onSurface(START), [barge, ships.hopper, truck], 2.4);
    const looks = new ExcavatorLooks(excavator);
    const unseen = { visible: false, waterOnly: true, position: [0, -9, 0] as Vec3 } as const;
    const hulks: Hulks = {
      excavator: { ...unseen, shape: 'box', size: [TRACK.length, 0.9, 3.2] },
      scoop: { ...unseen, shape: 'bucket', size: BUCKET_SIZE },
      truck: { ...unseen, shape: 'box', size: [6, 1.4, 2.5] },
    };
    const hulk = (rover: Rover, height: number, size: Vec3): Hulk => ({
      rover,
      middle: [0, height, 0],
      collider: { ...unseen, shape: 'box', size },
    });
    const roverHulks = [
      hulk(bulldozer, 0.6, [3.6, 1.2, 2.9]),
      hulk(loader, 0.8, [4.4, 1.3, 2.6]),
      hulk(roller, 0.8, [4.4, 1.4, 2.1]),
    ];
    const share = isHalf ? HALF.area : 1;
    const window = { width: WINDOWS[detail].width * share, depth: WINDOWS[detail].depth * share };
    const cellSize = CELL_SIZE[detail] * (isHalf ? HALF.cell : 1);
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
      colliders: [excavator, truck, ...rovers].flatMap((one) => [...one.colliders]),
      models: [
        ...[looks, truck, ...rovers].flatMap((one) => [...one.models]),
        ...[barge, ...Object.values(ships)].map((ship) => ship.model),
      ],
    });
    const volume = window.width * window.depth * SEA_LEVEL;
    const water = await createWater(canvas, {
      tank: TANK,
      endless: true,
      horizon: HORIZON,
      detailArea: { ...window, center: START, smooth: isSmooth },
      seabed: { ...WORLD, height: surface, exposure },
      fill: SEA_LEVEL / TANK.height,
      particles: (volume * PARTICLES_PER_CELL) / cellSize ** 3,
      interaction: { stir: false },
      camera: OVERVIEW,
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
        hulks.excavator,
        hulks.scoop,
        hulks.truck,
        ...roverHulks.map(({ collider }) => collider),
      ],
      extensions: [layer],
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      realTimeFps: 28,
      onError: showError,
    });
    const fleet = { excavator, truck, bulldozer, loader, roller, barge, ships };
    return new Zone(water, layer, fleet, looks, hulks, roverHulks, window);
  }

  private constructor(
    water: Water,
    layer: SolidsLayer,
    fleet: Fleet,
    looks: ExcavatorLooks,
    hulks: Hulks,
    roverHulks: readonly Hulk[],
    window: { readonly width: number; readonly depth: number },
  ) {
    this.water = water;
    this.layer = layer;
    this.excavator = fleet.excavator;
    this.truck = fleet.truck;
    this.bulldozer = fleet.bulldozer;
    this.loader = fleet.loader;
    this.roller = fleet.roller;
    this.barge = fleet.barge;
    this.ships = fleet.ships;
    this.#looks = looks;
    this.#hulks = hulks;
    this.#roverHulks = roverHulks;
    this.#bulky = bulkOf(fleet);
    this.#window = window;
    water.camera.target = OVERVIEW_TARGET;
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  reset(): void {
    this.#settling = SETTLING_SECONDS;
    this.excavator.reset();
    this.truck.reset();
    for (const rover of this.#rovers) rover.reset();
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
    this[machine].place(onSurface(spot), heading);
  }

  get #rovers(): readonly Rover[] {
    return [this.bulldozer, this.loader, this.roller];
  }

  get #active(): Vec3 {
    if (isOnLand(machine)) return this[machine].body.position;
    return machine === 'barge' ? this.barge.collider.position : this.ships[machine].position;
  }

  #vessel(name: SeaMachine): Barge | Ship {
    return name === 'barge' ? this.barge : this.ships[name];
  }

  #update(elapsed: number): void {
    const levers = operator.read();
    if (isPressed(overviewButton) && Object.values(levers).some((pull) => pull !== 0)) {
      setOverview(false);
    }
    const { drive, steer, boom, bucket } = levers;
    this.excavator.update(machine === 'excavator' ? levers : LEVERS_AT_REST, elapsed);
    this.#looks.update();
    this.truck.update(
      machine === 'truck' ? { drive, steer, tip: boom } : { drive: 0, steer: 0, tip: 0 },
      elapsed,
    );
    const pedals = { drive, steer, lift: boom, tilt: bucket };
    for (const rover of this.#rovers) {
      const isDriven = isOnLand(machine) && rover === this[machine];
      rover.update(isDriven ? pedals : HANDS_OFF, elapsed);
    }
    this.#moveWindow(elapsed);
    const sailing = isOnLand(machine) ? null : this.#vessel(machine);
    for (const vessel of [this.barge, ...Object.values(this.ships)]) {
      const helm = vessel === sailing ? { throttle: drive, rudder: steer } : ADRIFT;
      const load = this.layer.loadOn(vessel.collider);
      vessel.update(helm, -(load?.force[1] ?? 0), elapsed);
    }
    for (const { pose } of this.#bulky.slice(0, LAND_MACHINES.length)) pose.torque = [0, 0, 0];
    keepApart(this.#bulky);
    this.#shadowMachines();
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
    for (const { rover, middle, collider } of this.#roverHulks) {
      collider.position = place(rover.body, middle);
      collider.rotation = rover.body.rotation;
    }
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
    // The bulldozer turns too often, on the spot.
    if (isPressed(overviewButton) || machine === 'excavator' || machine === 'bulldozer') return;
    if (performance.now() - this.lastDrag < DRAG_PAUSE) return;
    const { speed, heading } = isOnLand(machine) ? this[machine] : this.#vessel(machine);
    const share = clamp01((speed - 0.6) / 2) * (1 - Math.exp(-elapsed / CHASE_LAG));
    if (share === 0) return;
    const { camera } = this.water;
    const behind = (Math.atan2(-Math.cos(heading), Math.sin(heading)) * 180) / Math.PI;
    const turn = ((((behind + CHASE_ANGLE - camera.azimuth) % 360) + 540) % 360) - 180;
    camera.azimuth += turn * share;
  }

  #showGauges(elapsed: number): void {
    if (elapsed > 0) this.#fps += (1 / elapsed - this.#fps) * 0.05;
    const payload = (machine === 'loader' ? this.loader : this.excavator).payload;
    this.#payload += (payload - this.#payload) * 0.08;
    if (performance.now() < this.#nextGauge) return;
    this.#nextGauge = performance.now() + 250;
    const speed = isOnLand(machine)
      ? Math.abs(machine === 'excavator' ? 0 : this[machine].speed)
      : this.#vessel(machine).speed;
    const loaded = machine === 'hopper' ? this.ships.hopper : this.barge;
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = this.layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('truckCargo').textContent = tonnes(this.truck.cargo);
    gauge('cargo').textContent = tonnes(loaded.cargo);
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
function start(): Promise<void> {
  queue = queue
    .then(async () => {
      loading.hidden = false;
      zone?.destroy();
      zone = null;
      // Lets the page show that something is going on first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      zone = await Zone.create({
        detail: detailSelect.value as Detail,
        isHalf: amountSelect.value === 'half',
        isSmooth: edgeSelect.value === 'smooth',
      });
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
const languageButton = find('[data-language]');
languageButton.addEventListener('click', () => {
  switchLanguage();
  nameLanguageButton();
});
for (const select of [detailSelect, amountSelect, edgeSelect]) {
  select.addEventListener('change', () => void start());
}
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
const query = new URLSearchParams(location.search);
const asked = query.get('detail');
const detail = asked && asked in CELL_SIZE ? (asked as Detail) : await guessDetail();
detailSelect.value = detail;
// On Low, half would leave too little of everything.
amountSelect.value = query.get('particles') ?? (detail === 'low' ? 'full' : 'half');
edgeSelect.value = query.get('edge') ?? 'smooth';
await start();
