import { createWater, type Water } from 'webgpu-water-physics';
import type { Vec3 } from 'webgpu-solids-physics';
import { guessDetail, type Detail } from '../coast/detail';
import { Operator } from '../excavator/operator';
import { isPhone } from '../shared/device-speed';
import { keepApart, type Bulky } from '../testzone/apart';
import { ChaseCamera } from '../testzone/chase-camera';
import { bulkOfBarge, bulkOfShip, isOnLand } from '../testzone/fleet';
import levers from '../testzone/levers.html?raw';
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
} from '../testzone/page';
import { Parking } from '../testzone/parking';
import { changeTexts, language, showTexts, text } from '../testzone/texts';
import controls from './controls.html?raw';
import { Crew } from './crew';
import { isRoomName, isVehicle, VEHICLES, type Vehicle } from './online/protocol';
import { Room } from './online/room';
import { CELL_SIZE, createScene, FROM_SCRATCH, type Scene, type Start } from './scene';
import { groundFrom, mapGrains, pack, unpack, UNTOUCHED, type Ground } from './terrain';

const OVERVIEW = { azimuth: 24, elevation: 30, zoom: 1.12 } as const;
const OVERVIEW_TARGET: Vec3 = [-1, 1.5, 0];
const CLOSE_UP: Readonly<Record<Vehicle, number>> = {
  excavator: 3.2,
  truck: 2.8,
  bulldozer: 3,
  loader: 3,
  roller: 3.2,
  barge: 2.4,
  dinghy: 3,
  workboat: 2.4,
};
/** Below this, everything runs slower instead of in larger steps. */
const REAL_TIME_FPS = 28;
/** Seconds until gravity is at its full strength. At once, the lake would sink into the sand and splash. */
const SETTLING_SECONDS = 1.5;
/** Milliseconds out of sight after which too much has changed to go on from there. */
const LONG_ABSENCE = 20_000;
/** Nobody at the helm. */
const ADRIFT = { throttle: 0, rudder: 0 } as const;

changeTexts({
  en: {
    title: 'Lake: dig, drive and sail',
    loading: 'Filling the lake…',
    overview: 'Whole lake',
    hint: 'All of it is simulated at once. Dig a ditch from the lake and the water follows. Drag to look around, scroll to zoom.',
  },
  es: {
    title: 'Lago: excava, conduce y navega',
    loading: 'Llenando el lago…',
    overview: 'Todo el lago',
    hint: 'Se simula todo a la vez. Excava una zanja desde el lago y el agua entrará. Arrastra para mirar y usa la rueda para acercarte.',
  },
});
document.body.insertAdjacentHTML('beforeend', controls.replace('<!-- levers -->', levers));
const canvas = find<HTMLCanvasElement>('canvas');
const detailSelect = find<HTMLSelectElement>('[data-setting="detail"]');
const machineSelect = find<HTMLSelectElement>('[data-setting="machine"]');
const overviewButton = find('[data-overview]');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));

const followSelect = find<HTMLSelectElement>('[data-setting="follow"]');
const resetButton = find('[data-reset]');
const inviteButton = find('[data-invite]');

let lake: Lake | null = null;
/** What you drive, or null to watch. */
let machine: Vehicle | null = null;
/** What the next lake starts with. */
let ground: Ground = UNTOUCHED;

const room = new Room(relayUrl(), roomName(), {
  onChange: showRoom,
  onPoses: (message) => crew.receive(message, performance.now()),
  onReset: restart,
  onGroundWanted: async () => (lake ? pack(await lake.map()) : null),
});
const crew = new Crew(room);

function relayUrl(): string {
  const { hostname, host } = location;
  // The dev server is a relay as well.
  if (import.meta.env.DEV) return `ws://${host}`;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return `ws://${hostname}:5197`;
  return (import.meta.env.VITE_LAKE_RELAY_URL as string | undefined) ?? `wss://${host}`;
}

/** From the address, so that a link leads to the same room. */
function roomName(): string {
  const url = new URL(location.href);
  const asked = url.searchParams.get('room');
  if (isRoomName(asked)) return asked;
  const name = crypto.randomUUID().slice(0, 8);
  url.searchParams.set('room', name);
  history.replaceState(null, '', url);
  return name;
}

/** What the camera looks at, or null for all of the lake. */
function subject(): Vehicle | null {
  if (!machine) return isVehicle(followSelect.value) ? followSelect.value : null;
  return isPressed(overviewButton) ? null : machine;
}

function moveCamera(): void {
  const vehicle = subject();
  if (!lake) return;
  lake.camera.goal = vehicle ? { zoom: CLOSE_UP[vehicle], elevation: 24 } : { ...OVERVIEW };
}

function setOverview(on: boolean): void {
  overviewButton.ariaPressed = String(on);
  moveCamera();
}

/** Who is here, and what is free. */
function showRoom(): void {
  const { connection, people, seat } = room;
  const status = {
    connecting: 'connecting',
    lost: 'lost',
    full: 'fullRoom',
    open: 'alone',
  } as const;
  find('[data-room]').textContent =
    people > 1 ? `${people} ${text('people')}` : text(status[connection]);
  inviteButton.textContent = text('invite');
  resetButton.textContent = text(people > 1 ? 'resetAll' : 'reset');
  for (const vehicle of VEHICLES) {
    const option = machineSelect.querySelector<HTMLOptionElement>(`[value="${vehicle}"]`)!;
    option.disabled = room.isTaken(vehicle);
    option.textContent = option.disabled ? `${text(vehicle)} (${text('taken')})` : text(vehicle);
  }
  machineSelect.value = seat ?? 'spectator';
  if (seat === machine) return;
  machine = seat;
  showControls();
  moveCamera();
}

function showControls(): void {
  if (machine) showControlsOf(machine, isOnLand(machine) ? 'land' : 'sea');
  else showControlsOf('spectator', 'spectator');
}

class Lake {
  readonly water: Water;
  readonly scene: Scene;
  readonly camera: ChaseCamera;
  readonly #parking: Parking;
  readonly #bulky: readonly Bulky[];
  /** Whether a reset leads back to the untouched lake. */
  readonly #isFromScratch: boolean;
  #age = 0;
  #fps = 60;
  #payload = 0;
  #nextGauge = 0;

  static async create(detail: Detail, start: Start): Promise<Lake> {
    const scene = createScene(detail, CELL_SIZE[detail], start, !isPhone);
    const water = await createWater(canvas, {
      ...scene.water,
      realTimeFps: REAL_TIME_FPS,
      camera: { ...OVERVIEW },
      pixelRatio: isPhone ? 1.25 : Math.min(Math.max(devicePixelRatio, 1.5), 2),
      onError: showError,
    });
    return new Lake(water, scene, start === FROM_SCRATCH);
  }

  private constructor(water: Water, scene: Scene, isFromScratch: boolean) {
    this.#isFromScratch = isFromScratch;
    this.water = water;
    this.scene = scene;
    const { land, boats } = scene;
    const { barge, ...ships } = boats;
    this.#parking = new Parking(land);
    this.#bulky = [...land.bulky, bulkOfBarge(barge), ...Object.values(ships).map(bulkOfShip)];
    this.camera = new ChaseCamera(water.camera);
    water.camera.target = OVERVIEW_TARGET;
    water.onFrame((elapsed) => this.#update(elapsed));
  }

  /** False if it takes a new lake. */
  reset(): boolean {
    if (!this.#isFromScratch) return false;
    const { land, boats } = this.scene;
    this.#age = 0;
    land.reset();
    this.#parking.reset();
    this.water.reset();
    for (const boat of Object.values(boats)) boat.reset();
    return true;
  }

  /** What was dug so far. */
  async map() {
    return mapGrains(await this.scene.layer.readGrains());
  }

  destroy(): void {
    this.water.destroy();
  }

  #update(elapsed: number): void {
    const { land, boats, layer, hulks } = this.scene;
    // On a slow device less time passes in the water than outside of it.
    this.#age += Math.min(elapsed, 1 / REAL_TIME_FPS);
    this.water.gravity = [0, -9.81 * Math.min(0.05 + this.#age / SETTLING_SECONDS, 1), 0];
    const pulled = operator.read();
    if (machine && isPressed(overviewButton) && Object.values(pulled).some((pull) => pull !== 0)) {
      setOverview(false);
    }
    // When the frame is due, which is steadier than when it gets here.
    const now = Number(document.timeline.currentTime ?? performance.now());
    const motions = crew.lead(this.scene, now);
    land.update(machine && isOnLand(machine) ? machine : null, pulled, elapsed, motions);
    const inUse = land.names.filter((name) => isVehicle(name) && room.isDriven(name));
    this.#parking.update(
      inUse.map((name) => land.at(name).body),
      elapsed,
    );
    for (const name of ['barge', 'dinghy', 'workboat'] as const) {
      const boat = boats[name];
      const weight = -(layer.loadOn(boat.collider)?.force[1] ?? 0);
      const helm = name === machine ? { throttle: pulled.drive, rudder: pulled.steer } : ADRIFT;
      const motion = motions[name];
      if (motion) boat.follow(motion, weight, elapsed);
      else boat.update(helm, weight, elapsed);
    }
    keepApart(this.#bulky);
    hulks.update();
    crew.send(this.scene, now);
    this.#moveCamera(elapsed);
    this.#showGauges(elapsed);
  }

  #speedOf(vehicle: Vehicle): number {
    const { land, boats } = this.scene;
    return isOnLand(vehicle) ? land.speedOf(vehicle) : boats[vehicle].speed;
  }

  #moveCamera(elapsed: number): void {
    const vehicle = subject();
    if (!vehicle) {
      this.camera.update(elapsed, OVERVIEW_TARGET, null);
      return;
    }
    const { land, boats } = this.scene;
    const { heading } = isOnLand(vehicle) ? land[vehicle] : boats[vehicle];
    const [x, y, z] = isOnLand(vehicle)
      ? land[vehicle].body.position
      : boats[vehicle].collider.position;
    // Diggers turn too often, on the spot.
    const isDigger = vehicle === 'excavator' || vehicle === 'bulldozer';
    this.camera.update(elapsed, [x, y + 1.3, z], {
      speed: this.#speedOf(vehicle),
      ...(!isDigger && { heading }),
    });
  }

  #showGauges(elapsed: number): void {
    const { land, boats, layer } = this.scene;
    if (elapsed > 0) this.#fps += (1 / elapsed - this.#fps) * 0.05;
    const { payload } = land[machine === 'loader' ? 'loader' : 'excavator'];
    this.#payload += (payload - this.#payload) * 0.08;
    if (performance.now() < this.#nextGauge) return;
    this.#nextGauge = performance.now() + 250;
    gauge('fps').textContent = `${Math.round(this.#fps)} fps`;
    gauge('water').textContent = this.water.particleCount.toLocaleString(language);
    gauge('grains').textContent = layer.particleCount.toLocaleString(language);
    gauge('bucket').textContent = tonnes(this.#payload);
    gauge('truckCargo').textContent = tonnes(land.truck.cargo);
    gauge('cargo').textContent = tonnes(boats.barge.cargo);
    if (machine) gauge('speed').textContent = kilometresPerHour(this.#speedOf(machine));
    if (machine && isOnLand(machine)) {
      gauge('wheels').textContent = kilometresPerHour(this.scene.land.wheelSpeedOf(machine));
    }
  }
}

const start = createStarter(
  () => {
    room.isPresent = false;
    lake?.destroy();
    lake = null;
    crew.leave();
  },
  async () => {
    const isNew = ground === UNTOUCHED && crew.known.size === 0;
    const from = isNew ? FROM_SCRATCH : { ground, states: crew.known };
    lake = await Lake.create(detailSelect.value as Detail, from);
    room.isPresent = !document.hidden;
    // For trying things in the console.
    Object.assign(globalThis, { lake, running: lake.water, room });
  },
);

/** Goes on from what the others have dug. */
async function join(): Promise<void> {
  const packed = await room.askGround();
  const terrain = packed && (await unpack(packed));
  ground = terrain ? groundFrom(terrain) : UNTOUCHED;
  await start();
}

function restart(): void {
  crew.reset();
  ground = UNTOUCHED;
  if (!lake?.reset()) void start();
}

machineSelect.addEventListener('change', () => {
  overviewButton.ariaPressed = 'false';
  room.take(isVehicle(machineSelect.value) ? machineSelect.value : null);
  // Or the keys that drive the machine would pick another one.
  machineSelect.blur();
});
followSelect.addEventListener('change', moveCamera);
overviewButton.addEventListener('click', () => setOverview(!isPressed(overviewButton)));
resetButton.addEventListener('click', () => room.reset());
inviteButton.addEventListener('click', () => {
  navigator.clipboard.writeText(location.href).then(
    () => (inviteButton.textContent = text('copied')),
    () => (inviteButton.textContent = text('notCopied')),
  );
});
detailSelect.addEventListener('change', () => {
  void (async () => {
    // The ground stays as it is, only with more or fewer grains.
    if (lake) ground = groundFrom(await lake.map());
    await start();
  })();
});
let hiddenSince = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenSince = performance.now();
  if (!lake) return;
  const isLate = performance.now() - hiddenSince > LONG_ABSENCE && room.people > 1;
  if (!document.hidden && isLate) void join();
  else room.isPresent = !document.hidden;
});
connectCamera(canvas, () => lake?.camera);

showTexts();
connectLanguageButton();
find('[data-language]').addEventListener('click', showRoom);
showControls();
showRoom();
if (isPhone) find<HTMLDetailsElement>('.panel').open = false;
const asked = new URLSearchParams(location.search).get('detail');
await room.connect();
// With others around, you first see what they are doing.
if (room.people === 1) room.take('excavator');
detailSelect.value = asked && asked in CELL_SIZE ? asked : await guessDetail();
await join();
