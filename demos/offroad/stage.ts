import type { Pose, Vec3 } from 'webgpu-solids-physics';
import { createSolidsLayer, type Hold, type SolidsLayer } from 'webgpu-solids-physics/water';
import { createWater, type Swell, type Water } from 'webgpu-water-physics';
import { Barge } from '../coast/barge';
import { CELL_SIZE, type Detail } from '../coast/detail';
import { DRAUGHT, HULL } from '../coast/landscape';
import { Excavator, LEVERS_AT_REST } from '../excavator/excavator';
import { BUCKET_SIZE } from '../excavator/geometry';
import { ExcavatorLooks } from '../excavator/looks';
import { Operator } from '../excavator/operator';
import { connectApplyButton } from '../shared/apply-button';
import { isPhone } from '../shared/device-speed';
import type { Place } from '../shared/shapes';
import { Truck } from '../vehicles/truck';
import type { Obstacle } from '../excavator/skip';
import { keepApart, type Bulky } from '../vehicles/apart';
import { Buggy } from '../vehicles/buggy';
import { RACING_BUGGY } from '../vehicles/racing-buggy';
import { Boundary } from './boundary';
import { Bulldozer } from '../vehicles/bulldozer';
import { ChaseCamera } from './chase-camera';
import controls from './controls.html?raw';
import { bulkOfBarge, bulkOfShip, isOnLand, LandFleet, type LandMachine } from './fleet';
import { Hulks } from './hulks';
import type { Lap } from './lap';
import { Crew, type Vehicles } from './crew';
import { isRoomName, type State } from './online/protocol';
import { Room } from './online/room';
import type { Level } from './level';
import levers from './levers.html?raw';
import { Loader, SCOOP } from '../vehicles/loader';
import {
  connectCamera,
  connectLanguageButton,
  createStarter,
  find,
  gauge,
  isPressed,
  kilometresPerHour,
  minutes,
  showControlsOf,
  showError,
  tonnes,
} from './page';
import { Parking } from './parking';
import { Roller } from '../vehicles/roller';
import { Ship, SHIPS, type ShipName } from '../vehicles/ships';
import { onBoard, seatOf } from './seats';
import { findLand, findWater } from './spots';
import { language, showTexts, text, type TextName } from './texts';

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
const TANK = { width: 130, depth: 110 } as const;
/** Metres around a machine in which the ground is made of grains. */
const REACH: Readonly<Record<Detail, number>> = { low: 8, medium: 9, high: 11, ultra: 11 };
const PARTICLES_PER_CELL = 4;
/** Deeper than the sea is, for the waves and for what they pile up. */
const DEEPEST_WATER = 3.2;
/** Metres to where the sea fades into the sky. */
const HORIZON = 1600;
const HAZE = 1300;
const CLOSE_UP: Readonly<Record<Machine, number>> = {
  excavator: 2.7,
  truck: 2.2,
  bulldozer: 2.6,
  loader: 2.5,
  roller: 2.8,
  buggy: 2.9,
  racer: 2.7,
  barge: 1.8,
  dinghy: 2.5,
  workboat: 1.9,
  catamaran: 1.8,
  fireboat: 1.5,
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
const JUMP = 7;
/** Seconds ships are held after that, until the new water has come to rest. */
const SETTLING_SECONDS = 0.6;

type SeaMachine = 'barge' | ShipName;
type Machine = LandMachine | SeaMachine;

/** Which one of them is shown, before the page starts. */
let level: Level;
document.body.insertAdjacentHTML('beforeend', controls.replace('<!-- levers -->', levers));
const canvas = find<HTMLCanvasElement>('canvas');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const amountSelect = find<HTMLSelectElement>('[data-setting="amount"]');
const areaSelect = find<HTMLSelectElement>('[data-setting="area"]');
const edgeSelect = find<HTMLSelectElement>('[data-setting="edge"]');
const waveSlider = find<HTMLInputElement>('[data-setting="waves"]');
const machineSelect = find<HTMLSelectElement>('[data-setting="machine"]');
const followSelect = find<HTMLSelectElement>('[data-setting="follow"]');
const addSelect = find<HTMLSelectElement>('[data-setting="add"]');
const placeSelect = find<HTMLSelectElement>('[data-setting="place"]');
const overviewButton = find('[data-overview]');
const onboardButton = find('[data-onboard]');
const onlineButton = find('[data-online]');
const resetButton = find('[data-reset]');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));

/** What you drive, or what you look at while you just watch. */
let machine: Machine = 'excavator';
let isWatching = false;
let zone: Zone | null = null;

const room = new Room(relayUrl(), {
  onChange: showRoom,
  onPoses: (message) => crew.receive(message, performance.now()),
  onReset: () => {
    crew.reset();
    zone?.reset();
  },
});
const crew = new Crew(room);
/** What to do once the seat of a machine is yours. */
let boarding: { readonly name: Machine; readonly then: () => void } | null = null;

/** What you get into when you join others, if nobody has it yet. */
const FAVOURITES: readonly Machine[] = [
  'buggy',
  'racer',
  'catamaran',
  'dinghy',
  'truck',
  'workboat',
];

function relayUrl(): string {
  const { hostname, host } = location;
  // The dev server is a relay as well.
  if (import.meta.env.DEV) return `ws://${host}`;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return `ws://${hostname}:5197`;
  return (import.meta.env.VITE_RELAY_URL as string | undefined) ?? `wss://${host}`;
}

/** Asks for the seat of a machine, which someone else may have by now. */
function board(name: Machine, then: () => void = () => undefined): void {
  boarding = { name, then };
  room.take(name);
}

/** Nobody at the helm. */
const ADRIFT = { throttle: 0, rudder: 0 } as const;

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  if (on) onboardButton.ariaPressed = 'false';
  if (zone) zone.camera.goal = on ? overview() : { zoom: CLOSE_UP[machine], elevation: 20 };
}

/** Looks out of the seat of the machine, or at it from behind. */
function setOnboard(on: boolean): void {
  onboardButton.ariaPressed = String(on);
  setOverview(false);
}

function setMachine(next: Machine, watching = false): void {
  machine = next;
  isWatching = watching;
  machineSelect.value = watching ? 'spectator' : next;
  if (watching) showControlsOf('spectator', 'spectator');
  else showControlsOf(next, isOnLand(next) ? 'land' : 'sea');
  followSelect.value = next;
}

/** Who is here, and what is free. */
function showRoom(): void {
  const { connection, people, seat } = room;
  const status = {
    off: '',
    connecting: 'connecting',
    lost: 'lost',
    full: 'fullRoom',
    open: 'alone',
  } as const;
  const words = status[connection];
  find('[data-room]').textContent =
    people > 1 ? `${people} ${text('people')}` : words && text(words);
  onlineButton.textContent = text(connection === 'off' ? 'online' : 'invite');
  resetButton.textContent = text(people > 1 ? 'resetAll' : 'reset');
  for (const option of document.querySelectorAll<HTMLOptionElement>(
    '[data-setting="machine"] optgroup option, [data-setting="add"] optgroup option',
  )) {
    const name = option.value as Machine;
    option.disabled = room.isTaken(name);
    option.textContent = option.disabled ? `${text(name)} (${text('taken')})` : text(name);
  }
  // One that is still to be added is not there yet.
  if (!zone || !seat || zone.has(seat)) setMachine(seat ?? machine, seat === null);
  if (!boarding || boarding.name !== seat) return;
  const { then } = boarding;
  boarding = null;
  then();
}

/** Those that the level has. */
type Vessels = Partial<Record<SeaMachine, Barge | Ship>>;
interface Fleet {
  readonly land: LandFleet;
  readonly vessels: Vessels;
  /** What the excavator can load things into. */
  readonly loadable: Obstacle[];
}

/** Puts a ship into the water, tied up at its berth. */
function launch(name: SeaMachine, berth: Place): Barge | Ship {
  const { seaLevel, surface } = level;
  return name === 'barge'
    ? new Barge({ berth, seaLevel, ground: surface })
    : new Ship({ ...SHIPS[name], berth }, { level: seaLevel, ground: surface });
}

const sizeOf = (name: SeaMachine) => {
  const [length, , width] = name === 'barge' ? HULL : SHIPS[name].size;
  return {
    halfLength: length / 2,
    halfWidth: width / 2,
    draught: name === 'barge' ? DRAUGHT : SHIPS[name].draught,
  };
};

const cannonOf = (vessel: Barge | Ship) => (vessel instanceof Ship ? vessel.cannon : null);

const modelsOf = (vessel: Barge | Ship) => {
  const cannon = cannonOf(vessel);
  return [vessel.model, ...(cannon ? [cannon.model] : [])];
};

/** The room for a cargo, on those that have one. */
function holdsOf(vessel: Barge | Ship): Hold[] {
  if (vessel instanceof Barge) return [holdOf(vessel.collider, HULL, 1.2)];
  return vessel.type.look === 'hopper' ? [holdOf(vessel.collider, vessel.type.size, 2)] : [];
}

const isLoadable = (vessel: Barge | Ship) => holdsOf(vessel).length > 0;

const overview = () => ({ azimuth: 14, elevation: 30, zoom: level.overview.zoom });

const overviewTarget = (): Vec3 => [level.overview.target[0], 0, level.overview.target[1]];

/** World position on the surface. */
const onSurface = ([x, z]: Place): Vec3 => [x, level.surface(x, z), z];

class Zone implements Vehicles {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly land: LandFleet;
  readonly vessels: Vessels;
  readonly camera: ChaseCamera;
  readonly #hulks: Hulks;
  readonly #parking: Parking;
  #settling = SETTLING_SECONDS;
  readonly #loadable: Obstacle[];
  readonly #boundary: Boundary;
  #bulky: readonly Bulky[] = [];
  readonly #window: { readonly width: number; readonly depth: number };
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;
  #waves = -1;
  readonly #lap: Lap | null = level.startLap?.() ?? null;
  #timed: Machine | null = null;
  /** Those that go where someone else says. */
  readonly #guided = new Set<Machine>();

  static async create({ detail, isHalf, area, isSmooth }: Setup): Promise<Zone> {
    const { seaLevel, surface, lineUp, world, berths } = level;
    const vessels: Vessels = Object.fromEntries(
      (Object.entries(berths) as [SeaMachine, Place][]).map(([name, berth]) => [
        name,
        launch(name, berth),
      ]),
    );
    const afloat = Object.values(vessels);
    const truck = new Truck(onSurface(lineUp.truck));
    const bulldozer = new Bulldozer(onSurface(lineUp.bulldozer));
    const loader = new Loader(onSurface(lineUp.loader));
    const roller = new Roller(onSurface(lineUp.roller));
    const buggy = new Buggy(onSurface(lineUp.buggy));
    const racer = new Buggy(onSurface(lineUp.racer), RACING_BUGGY);
    const loadable: Obstacle[] = [...afloat.filter(isLoadable), truck];
    const excavator = new Excavator(onSurface(lineUp.excavator), loadable, 2.4);
    const looks = new ExcavatorLooks(excavator);
    const rovers = { bulldozer, loader, roller, buggy, racer };
    const land = new LandFleet({ excavator, looks, truck, ...rovers });
    const hulks = new Hulks(land);
    const share = isHalf ? HALF.area : 1;
    const small = { width: WINDOWS[detail].width * share, depth: WINDOWS[detail].depth * share };
    const window = area === 'small' ? small : LARGE_WINDOWS[area];
    // The camera measures distances in windows, but should not move back for a larger one.
    const view = Math.hypot(window.width, window.depth) / Math.hypot(small.width, small.depth);
    const volume = window.width * window.depth * seaLevel;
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
      ...afloat.flatMap(holdsOf),
    ];
    const boundary = new Boundary(level);
    const isSlow = detail === 'low';
    const layer = createSolidsLayer({
      world,
      materials: level.soils,
      material: 'topsoil',
      terrain: {
        at: level.terrainAt,
        resolution: 0.5,
        seaLevel,
        depth: level.depth,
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
        stepMargin: 0.65,
        firmness: 2.5,
        sleepSpeed: 0.06,
        halfSurface: detail !== 'ultra',
      },
      colliders: land.colliders,
      models: [...land.models, ...afloat.flatMap(modelsOf), ...boundary.models, ...level.models],
    });
    const water = await createWater(canvas, {
      tank: { ...TANK, height: level.height },
      endless: true,
      horizon: HORIZON,
      detailArea: { ...window, center: lineUp[level.first], smooth: isSmooth },
      seabed: { ...world, height: surface, exposure: level.exposure },
      fill: seaLevel / level.height,
      particles: (volume * PARTICLES_PER_CELL) / cellSize ** 3,
      interaction: { stir: false },
      camera: { ...overview(), zoom: level.overview.zoom * view },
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
        keepSwirls: !isPhone,
        reflections: true,
        maxWaterDepth: DEEPEST_WATER,
        surfaceScale: detail === 'ultra' ? 1 : 0.75,
        causticsInterval: 3,
        maxFoam: isSlow ? 2 ** 15 : 2 ** 17,
        // Splashes fill the screen, so the image gets a little less sharp for as long as they do.
        targetFps: isSlow ? 45 : 60,
        minPixelRatio: isSlow ? 0.6 : 0.9,
      },
      colliders: [...afloat.map((vessel) => vessel.collider), ...hulks.colliders],
      emitters: afloat.flatMap((vessel) => cannonOf(vessel)?.emitter ?? []),
      extensions: [layer],
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      realTimeFps: 28,
      onError: showError,
    });
    return new Zone(water, layer, { land, vessels, loadable }, hulks, boundary, window, view);
  }

  private constructor(
    water: Water,
    layer: SolidsLayer,
    fleet: Fleet,
    hulks: Hulks,
    boundary: Boundary,
    window: { readonly width: number; readonly depth: number },
    view: number,
  ) {
    this.water = water;
    this.layer = layer;
    this.land = fleet.land;
    this.vessels = fleet.vessels;
    this.#loadable = fleet.loadable;
    this.#boundary = boundary;
    this.#hulks = hulks;
    this.#parking = new Parking(fleet.land);
    this.#listBulky();
    this.#window = window;
    this.camera = new ChaseCamera(water.camera, view);
    water.camera.target = overviewTarget();
    for (const [name, state] of crew.known) this.#settle(name, state);
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  /** What there is to drive. */
  get machines(): readonly Machine[] {
    return [...this.land.names, ...(Object.keys(this.vessels) as SeaMachine[])];
  }

  has(name: Machine): boolean {
    return isOnLand(name) || this.vessels[name] !== undefined;
  }

  summon(name: Machine, state: State): void {
    if (isOnLand(name)) return;
    this.#dock(name, [state.position[0], state.position[2]]);
    this.move(name, state);
    showMachines(this.machines);
    showRoom();
  }

  stateOf(name: Machine): State {
    const { motion } = isOnLand(name) ? this.land.at(name) : this.#vessel(name);
    return { ...this.#drawnPoseOf(name), motion };
  }

  guide(name: Machine, on: boolean): void {
    if (on) this.#guided.add(name);
    else this.#guided.delete(name);
    // Ships are held in `#moveWindow`, together with those that are too far away.
    if (isOnLand(name)) this.land.at(name).body.guided = on;
  }

  move(name: Machine, { position, rotation }: State): void {
    const pose = this.#poseOf(name);
    pose.position = position;
    pose.rotation = rotation;
  }

  #poseOf(name: Machine) {
    return isOnLand(name) ? this.land.at(name).body : this.#vessel(name).collider;
  }

  /** Where it is in the next picture. The physics tells where it was a few frames ago. */
  #drawnPoseOf(name: Machine): Pose {
    return isOnLand(name)
      ? this.layer.poseOf(this.land.at(name).body, this.water.pictureTime)
      : this.water.poseOf(this.#vessel(name).collider);
  }

  /** Puts one where others have seen it last, before anything moves. */
  #settle(name: Machine, state: State): void {
    if (!this.has(name)) this.summon(name, state);
    const [x, y, z] = state.position;
    // Whatever pit it stood in is not there any more.
    const height = isOnLand(name) ? Math.max(y, level.surface(x, z)) : y;
    this.move(name, { ...state, position: [x, height, z] });
    // As if it took a second to get there, so that nothing on it moves fast.
    if (isOnLand(name)) this.land.at(name).follow(state.motion, 1);
    else this.#vessel(name).follow(state.motion, 0, 1);
  }

  #listBulky(): void {
    this.#bulky = [
      ...this.land.bulky,
      ...Object.values(this.vessels).map((vessel) =>
        vessel instanceof Barge ? bulkOfBarge(vessel) : bulkOfShip(vessel),
      ),
    ];
  }

  /** Gets a machine to the nearest place where it can be. False if there is none. */
  add(name: Machine): boolean {
    const [x, , z] = this.#active;
    if (!isOnLand(name)) return this.#launch(name, [x, z]);
    const { body } = this.land.at(name);
    const own = this.#bulky.find(({ pose }) => pose === body)!;
    const others = this.#bulky.filter((one) => one !== own);
    const spot = findLand(level, [x, z], own, others);
    if (!spot) return false;
    this.#parking.reset();
    this.land.at(name).place(onSurface(spot), 0);
    return true;
  }

  #launch(name: SeaMachine, near: Place): boolean {
    const old = this.vessels[name];
    const others = this.#bulky.filter(({ pose }) => pose !== old?.collider);
    const berth = findWater(level, near, sizeOf(name), others);
    if (!berth) return false;
    this.#dock(name, berth);
    return true;
  }

  /** Puts a ship there, in place of the one that there was. */
  #dock(name: SeaMachine, berth: Place): void {
    const old = this.vessels[name];
    if (old) this.#scrap(old);
    const vessel = (this.vessels[name] = launch(name, berth));
    const cannon = cannonOf(vessel);
    this.water.colliders.push(vessel.collider);
    if (cannon) this.water.emitters.push(cannon.emitter);
    this.layer.models.push(...modelsOf(vessel));
    this.layer.holds.push(...holdsOf(vessel));
    if (isLoadable(vessel)) this.#loadable.push(vessel);
    this.#listBulky();
  }

  #scrap(vessel: Barge | Ship): void {
    const models: readonly unknown[] = modelsOf(vessel);
    const { colliders, emitters } = this.water;
    const { layer } = this;
    remove(colliders, (one) => one === vessel.collider);
    remove(emitters, (one) => one === cannonOf(vessel)?.emitter);
    remove(layer.models, (one) => models.includes(one));
    remove(layer.holds, ({ solid }) => solid === vessel.collider);
    remove(this.#loadable, (one) => one === vessel);
  }

  reset(): void {
    this.#settling = SETTLING_SECONDS;
    this.#lap?.cancel();
    this.land.reset();
    this.#parking.reset();
    this.water.reset();
    for (const vessel of Object.values(this.vessels)) vessel.reset();
  }

  destroy(): void {
    this.water.destroy();
  }

  /** Puts the machine down somewhere else. */
  bring(name: string): void {
    const place = level.places[name];
    if (!isOnLand(machine) || !place) return;
    const [middle, truck, heading] = place;
    let spot: Place = machine === 'truck' ? truck : middle;
    const beside = level.beside[machine];
    if (beside) {
      const [ahead, right] = beside;
      const [c, s] = [Math.cos(heading), Math.sin(heading)];
      spot = [middle[0] + ahead * c + right * s, middle[1] - ahead * s + right * c];
    }
    this.#parking.reset();
    this.#lap?.cancel();
    this.land.at(machine).place(onSurface(spot), heading);
  }

  get #active(): Vec3 {
    return this.#drawnPoseOf(machine).position;
  }

  /** m/s of the machine in use. */
  get #speed(): number {
    return isOnLand(machine) ? this.land.speedOf(machine) : this.#vessel(machine).speed;
  }

  #vessel(name: SeaMachine): Barge | Ship {
    const vessel = this.vessels[name];
    if (!vessel) throw new Error(`There is no ${name} here`);
    return vessel;
  }

  #update(elapsed: number): void {
    const levers = isWatching ? LEVERS_AT_REST : operator.read();
    // When the frame is due, which is steadier than when it gets here.
    const now = Number(document.timeline.currentTime ?? performance.now());
    const motions = crew.lead(this, now);
    if (isPressed(overviewButton) && Object.values(levers).some((pull) => pull !== 0)) {
      setOverview(false);
    }
    const { drive, steer } = levers;
    const driven = isOnLand(machine) ? machine : null;
    this.land.update(isWatching ? null : driven, levers, elapsed, motions);
    const inUse = this.land.names.filter((name) => name === driven || room.isTaken(name));
    this.#parking.update(
      inUse.map((name) => this.land.at(name).body),
      elapsed,
    );
    this.#moveWindow(elapsed);
    const sailing = isOnLand(machine) || isWatching ? null : this.#vessel(machine);
    for (const [name, vessel] of Object.entries(this.vessels) as [SeaMachine, Barge | Ship][]) {
      const helm = vessel === sailing ? { throttle: drive, rudder: steer } : ADRIFT;
      const load = this.layer.loadOn(vessel.collider);
      const weight = -(load?.force[1] ?? 0);
      const motion = motions[name];
      if (motion) {
        vessel.follow(motion, weight, elapsed);
        const jet = cannonOf(vessel)?.emitter;
        // There is only water to throw where it is simulated.
        if (jet && !this.#isInWindow(jet.position)) jet.enabled = false;
        continue;
      }
      vessel.update(helm, weight, elapsed);
      if (!(vessel instanceof Ship)) continue;
      const { swing, boom, bucket } = vessel === sailing ? levers : LEVERS_AT_REST;
      vessel.cannon?.update({ turn: swing, raise: boom, spray: bucket > 0 }, elapsed);
    }
    keepApart(this.#bulky);
    this.#boundary.hold(this.#bulky);
    this.#boundary.float(this.water.time, this.water.swell);
    this.#hulks.update(driven, elapsed);
    this.#makeWaves();
    this.#timeLap(elapsed);
    crew.send(this, now);
    this.#moveCamera(elapsed);
    this.#showGauges(elapsed);
  }

  #isInWindow([x, , z]: Vec3): boolean {
    const [middleX, middleZ] = this.water.detailCenter ?? [Infinity, Infinity];
    const { width, depth } = this.#window;
    return Math.abs(x - middleX) < width / 2 - 2 && Math.abs(z - middleZ) < depth / 2 - 2;
  }

  /** A lap counts for the machine that started it. */
  #timeLap(elapsed: number): void {
    if (!this.#lap) return;
    if (machine !== this.#timed) this.#lap.cancel();
    this.#timed = machine;
    const [x, , z] = this.#active;
    if (isOnLand(machine) && !isWatching) this.#lap.update([x, z], elapsed);
  }

  /** Everything is simulated around the machine in use, and stays as it is everywhere else. */
  #moveWindow(elapsed: number): void {
    const [x, , z] = this.#active;
    const { width, depth } = this.#window;
    const reachX = (level.world.width - width) / 2 - 2;
    const reachZ = (level.world.depth - depth) / 2 - 2;
    const [middleX, middleZ] = [
      Math.min(Math.max(x, -reachX), reachX),
      Math.min(Math.max(z, -reachZ), reachZ),
    ];
    const [lastX, lastZ] = this.water.detailCenter ?? level.lineUp[level.first];
    this.water.detailCenter = [middleX, middleZ];
    const hasJumped = Math.hypot(middleX - lastX, middleZ - lastZ) > JUMP;
    this.#settling = hasJumped ? SETTLING_SECONDS : Math.max(this.#settling - elapsed, 0);
    const isSettling = this.#settling > 0;
    this.layer.focus = [x, z];
    const isNear = ([px, , pz]: Vec3, margin: number) =>
      Math.abs(px - x) < width / 2 - margin && Math.abs(pz - z) < depth / 2 - margin;
    const { barge, ...ships } = this.vessels;
    barge?.hold(
      this.#guided.has('barge') || isSettling || !isNear(barge.collider.position, BOAT_MARGIN),
    );
    const { hopper, ...others } = ships as Partial<Record<ShipName, Ship>>;
    const isLoaded = hopper?.isLoaded ?? false;
    if (hopper && isLoaded) {
      const [hopperX, , hopperZ] = hopper.collider.position;
      const isOutside =
        Math.abs(hopperX - x) > width / 2 - hopper.reach[0] - HOPPER_MARGIN ||
        Math.abs(hopperZ - z) > depth / 2 - hopper.reach[1] - HOPPER_MARGIN;
      hopper.hold(this.#guided.has('hopper') || isSettling || isOutside);
    }
    const light = { ...others, ...(hopper && !isLoaded && { hopper }) };
    for (const [name, ship] of Object.entries(light) as [ShipName, Ship][]) {
      const [px, , pz] = ship.collider.position;
      const margin = ship.max[0] + TANK_MARGIN;
      ship.hold(
        this.#guided.has(name) ||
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
      this.camera.update(elapsed, overviewTarget(), null);
      return;
    }
    const pose = this.#drawnPoseOf(machine);
    if (isPressed(onboardButton)) {
      this.camera.ride(elapsed, onBoard(pose, seatOf(machine, this.land.excavator.joints.swing)));
      return;
    }
    const [x, y, z] = pose.position;
    const { heading } = isOnLand(machine) ? this.land.at(machine) : this.#vessel(machine);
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
    const loaded = this.vessels[machine === 'hopper' ? 'hopper' : 'barge'];
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = this.layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('truckCargo').textContent = tonnes(this.land.truck.cargo);
    gauge('cargo').textContent = tonnes(loaded?.cargo ?? 0);
    gauge('speed').textContent = kilometresPerHour(this.#speed);
    if (isOnLand(machine)) {
      gauge('wheels').textContent = kilometresPerHour(this.land.wheelSpeedOf(machine));
    }
    if (this.#lap) {
      gauge('lap').textContent = minutes(this.#lap.time);
      gauge('best').textContent = minutes(this.#lap.best);
    }
  }
}

/** Takes out of a list what somebody else keeps using. */
function remove<T>(list: T[], isGone: (item: T) => boolean): void {
  list.splice(0, list.length, ...list.filter((item) => !isGone(item)));
}

/** The room inside of a box that is open at the top, and `above` metres on top of it. */
function holdOf(solid: object, [length, height, width]: Vec3, above: number): Hold {
  const half = [length / 2, height / 2, width / 2] as const;
  return { solid, min: [-half[0], -half[1], -half[2]], max: [half[0], half[1] + above, half[2]] };
}

const start = createStarter(
  () => {
    room.isPresent = false;
    zone?.destroy();
    zone = null;
    crew.leave();
  },
  async () => {
    zone = await Zone.create({
      detail: detailSelect.value as Detail,
      isHalf: amountSelect.value === 'half',
      area: areaSelect.value as Area,
      isSmooth: edgeSelect.value === 'smooth',
    });
    showMachines(zone.machines);
    if (zone.machines.includes(machine)) setMachine(machine, isWatching);
    else board(level.first);
    showRoom();
    room.isPresent = !document.hidden;
    // For trying things in the console.
    Object.assign(globalThis, { zone, running: zone.water, room });
  },
);

machineSelect.addEventListener('change', () => {
  if (machineSelect.value === 'spectator') {
    boarding = null;
    room.take(null);
  } else board(machineSelect.value as Machine, () => setOverview(false));
  // Or the keys that drive the machine would pick another one.
  machineSelect.blur();
});
addSelect.addEventListener('change', () => {
  const name = addSelect.value as Machine;
  addSelect.value = '';
  addSelect.blur();
  const before = isWatching ? null : machine;
  board(name, () => {
    if (!zone?.add(name)) {
      room.take(before);
      return;
    }
    showMachines(zone.machines);
    setMachine(name);
    setOverview(false);
  });
});
followSelect.addEventListener('change', () => {
  setMachine(followSelect.value as Machine, true);
  setOverview(false);
  followSelect.blur();
});
placeSelect.addEventListener('change', () => {
  zone?.bring(placeSelect.value);
  setOverview(false);
  // Or the keys that drive the machine would pick another place.
  placeSelect.blur();
});
overviewButton.addEventListener('click', () => setOverview(!isPressed(overviewButton)));
onboardButton.addEventListener('click', () => setOnboard(!isPressed(onboardButton)));
window.addEventListener('keydown', ({ code, repeat, ctrlKey, metaKey, altKey }) => {
  if (code !== 'KeyC' || repeat || ctrlKey || metaKey || altKey) return;
  setOnboard(!isPressed(onboardButton));
});
resetButton.addEventListener('click', () => room.reset());
onlineButton.addEventListener('click', () => {
  if (room.connection === 'off') {
    const url = new URL(location.href);
    const name = crypto.randomUUID().slice(0, 8);
    url.searchParams.set('room', name);
    history.replaceState(null, '', url);
    void room.connect(name);
  }
  navigator.clipboard.writeText(location.href).then(
    () => (onlineButton.textContent = text('copied')),
    () => (onlineButton.textContent = text('notCopied')),
  );
});
document.addEventListener('visibilitychange', () => {
  if (zone) room.isPresent = !document.hidden;
});
connectCamera(canvas, () => zone?.camera);

const allMachines = [...machineSelect.querySelectorAll('optgroup')].map((group) => ({
  group,
  options: [...group.querySelectorAll('option')],
}));

/** Leaves only those in the menu. */
function showMachines(names: readonly Machine[]): void {
  for (const { group, options } of allMachines) {
    group.replaceChildren(...options.filter(({ value }) => names.includes(value as Machine)));
  }
  followSelect.replaceChildren(
    ...names.map((name) => {
      const option = new Option(text(name), name);
      option.dataset.text = name;
      return option;
    }),
  );
  followSelect.value = machine;
}

/** Leaves only the places of the level in the menu. */
function fillMenus({ places, startLap }: Level): void {
  placeSelect.append(
    ...Object.keys(places).map((name) => {
      const option = document.createElement('option');
      option.value = option.dataset.text = name;
      option.textContent = text(name as TextName);
      return option;
    }),
  );
  if (!startLap) for (const part of document.querySelectorAll('[data-lap]')) part.remove();
}

/** Shows a level on the page. */
export async function open(shown: Level): Promise<void> {
  level = shown;
  fillMenus(level);
  showTexts();
  connectLanguageButton();
  find('[data-language]').addEventListener('click', showRoom);
  setMachine(level.first);
  room.take(level.first);
  if (isPhone) find<HTMLDetailsElement>('.panel').open = false;
  const query = new URLSearchParams(location.search);
  const asked = query.get('detail');
  const detail = asked && asked in CELL_SIZE ? (asked as Detail) : isPhone ? 'low' : 'high';
  detailSelect.value = detail;
  // On Low, half would leave too little of everything.
  amountSelect.value = query.get('particles') ?? (detail === 'low' ? 'full' : 'half');
  areaSelect.value = query.get('area') ?? (isPhone ? 'small' : 'large');
  edgeSelect.value = query.get('edge') ?? 'smooth';
  connectApplyButton(
    find<HTMLButtonElement>('[data-apply]'),
    [detailSelect, amountSelect, areaSelect, edgeSelect],
    () => void start(),
  );
  const name = query.get('room');
  if (isRoomName(name)) {
    // Not in what someone else may be driving already.
    room.take(null);
    await room.connect(name);
    const free = FAVOURITES.find((one) => !room.isTaken(one));
    if (free) board(free);
  }
  await start();
}
