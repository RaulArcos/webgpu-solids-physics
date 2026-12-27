import type { Solids, TankSize } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';
import { Autopilot } from './autopilot';
import controls from './controls.html?raw';
import { Excavator } from './excavator';
import { ExcavatorLooks } from './looks';
import { Operator } from './operator';
import { Skip } from './skip';
import { DIG_DEPTH, groundLevel, LAYERS, SKIP, SOILS, START, YARD } from './terrain';

/** Counts the rock below too, which costs nothing. About two thirds of them are really used. */
const PARTICLES = 900_000;
/** Any fewer, and the bucket is only a few cells wide and does not fill. */
const PHONE_PARTICLES = 250_000;
/** With fewer, the yard gets smaller, so that the bucket is still a good number of cells wide. */
const SMALLEST_YARD: TankSize = { width: 15, height: 6.5, depth: 15 };

/** Seconds the camera trails behind the machine. */
const CAMERA_LAG = 0.35;
const EYE_HEIGHT = 1.4;
const ZOOM_RANGE = [0.8, 7] as const;

document.body.insertAdjacentHTML('beforeend', controls);
const gauge = <T extends HTMLElement>(name: string) =>
  document.querySelector<T>(`[data-gauge="${name}"]`)!;
const bucketGauge = gauge('bucket');
const skipGauge = gauge('skip');
const effortGauge = gauge<HTMLMeterElement>('effort');
const operator = new Operator(document.querySelectorAll<HTMLElement>('[data-lever]'));
const autopilot = new Autopilot();
const autopilotButton = document.querySelector<HTMLElement>('[data-autopilot]')!;
const chaseButton = document.querySelector<HTMLElement>('[data-chase]')!;

function setAutopilot(on: boolean): void {
  if (on) autopilot.start();
  else autopilot.stop();
  autopilotButton.ariaPressed = String(on);
}
autopilotButton.addEventListener('click', () => setAutopilot(!autopilot.running));
chaseButton.addEventListener('click', () => {
  chaseButton.ariaPressed = String(chaseButton.ariaPressed !== 'true');
});

let resetScene = () => {};

await runDemo({
  particles: PARTICLES,
  phoneParticles: PHONE_PARTICLES,
  performance: { focus: { depth: DIG_DEPTH }, stepHeight: 'tank', firmness: 3 },
  options: ({ particles }) => {
    const share = Math.min(Math.sqrt(particles / PARTICLES), 1);
    const fit = (side: keyof TankSize) => Math.max(YARD[side] * share, SMALLEST_YARD[side]);
    return {
      tank: { width: fit('width'), height: fit('height'), depth: fit('depth') },
      materials: SOILS,
      material: 'topsoil',
      fill: LAYERS,
      maxFill: 0.4,
      dryingTime: Infinity,
      // Dragging turns the camera everywhere. The bucket is there to move the ground.
      interaction: { stir: false },
      camera: { azimuth: 38, elevation: 24, zoom: 2.4 },
    };
  },
  onStart: (solids) => {
    const skip = new Skip([SKIP[0], groundLevel(...SKIP) - 0.02, SKIP[1]], [3.4, 1, 2.1]);
    const excavator = new Excavator([START[0], groundLevel(...START), START[1]], [skip]);
    const looks = new ExcavatorLooks(excavator);
    solids.colliders.push(...excavator.colliders, ...skip.colliders);
    solids.models.push(...looks.models, skip.model);
    resetScene = () => {
      excavator.reset();
      skip.reset();
      setAutopilot(false);
    };
    // For trying things in the console.
    Object.assign(globalThis, { excavator, skip, autopilot });

    solids.onFrame((elapsed) => {
      let levers = operator.read();
      if (Object.values(levers).some((pull) => pull !== 0)) setAutopilot(false);
      if (autopilot.running) levers = autopilot.read(excavator, elapsed);
      excavator.update(levers, elapsed);
      looks.update();
      skip.update(elapsed);
      follow(solids, excavator, elapsed);
      showGauges(excavator, skip);
    });
  },
  onReset: () => resetScene(),
});

const canvas = document.querySelector('canvas')!;
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const camera = (globalThis as { running?: Solids }).running?.camera;
    if (!camera) return;
    const zoom = camera.zoom * Math.exp(-event.deltaY * 0.0012);
    camera.zoom = Math.min(Math.max(zoom, ZOOM_RANGE[0]), ZOOM_RANGE[1]);
  },
  { passive: false },
);

/** Moves the camera after the machine, and behind the cab if that is wanted. */
function follow({ camera }: Solids, { body, heading, joints }: Excavator, elapsed: number): void {
  const share = 1 - Math.exp(-elapsed / CAMERA_LAG);
  const goal = [body.position[0], body.position[1] + EYE_HEIGHT, body.position[2]] as const;
  const [x, y, z] = camera.target;
  camera.target = [x + (goal[0] - x) * share, y + (goal[1] - y) * share, z + (goal[2] - z) * share];
  if (chaseButton.ariaPressed !== 'true') return;
  const degrees = ((heading + joints.swing) * 180) / Math.PI - 90;
  const turn = ((((degrees - camera.azimuth) % 360) + 540) % 360) - 180;
  camera.azimuth += turn * share * 0.6;
}

let nextGauge = 0;
let shownPayload = 0;
function showGauges(excavator: Excavator, skip: Skip): void {
  const { boom, stick, bucket } = excavator.strain;
  const effort = Math.max(...[boom, stick, bucket].map(Math.abs));
  effortGauge.value += (Math.min(effort, 1) - effortGauge.value) * 0.2;
  shownPayload += (excavator.payload - shownPayload) * 0.08;
  if (performance.now() < nextGauge) return;
  nextGauge = performance.now() + 200;
  bucketGauge.textContent = formatWeight(shownPayload);
  skipGauge.textContent = formatWeight(skip.weight);
}

const formatWeight = (kilograms: number) =>
  `${(Math.round(kilograms / 10) * 10).toLocaleString('en')} kg`;
