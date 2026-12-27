import { LOAD, type Job, type Move } from '../excavator/autopilot';
import { DITCH_SIDE, PLUG, START } from './island';

/** Moves of `LOAD` that happen over the skip. */
const isOverSkip = ({ to }: Move) => to.swing !== undefined && to.swing !== 0;

/** What the autopilot of the excavator can do. The names are those of the buttons. */
export const JOBS = {
  loadBoat: {
    from: { at: START, heading: 0 },
    // The boat is a bit further away than the skip in the yard, and the truck is on the other side.
    moves: LOAD.map((move) => {
      const isReaching = isOverSkip(move) && move.to.stick !== undefined;
      return isReaching ? { ...move, to: { ...move.to, stick: move.to.stick! + 0.35 } } : move;
    }),
  },
  loadTruck: {
    from: { at: START, heading: 0 },
    moves: LOAD.map((move) =>
      isOverSkip(move)
        ? { ...move, to: { ...move.to, swing: -Math.PI / 2, ...(move.to.boom && { boom: 1.05 }) } }
        : move,
    ),
  },
  flood: {
    from: {
      at: DITCH_SIDE,
      heading: Math.atan2(DITCH_SIDE[1] - PLUG.z, PLUG.x - DITCH_SIDE[0]),
    },
    moves: [
      { to: { swing: 0, boom: 0.6, stick: -0.6, bucket: -0.6 }, within: 6, returns: true },
      // The teeth go in behind the crest and come back at the same depth, below the sea.
      { to: { boom: -0.2 }, within: 3.5 },
      { to: { boom: -0.05, stick: -1.65, bucket: -0.6 }, within: 6, digs: true },
      { to: { boom: 0.1, stick: -1.95, bucket: -1.9 }, within: 3.5, digs: true },
      { to: { boom: 0.8, stick: -1.65, bucket: -2.45 }, within: 4 },
      // Onto the beach, out of the way of the water.
      { to: { swing: 1.4, boom: 0.7, bucket: -2.6 }, within: 6 },
      { to: { bucket: 0.2 }, within: 3.5 },
      { to: { bucket: -0.5 }, within: 1.5 },
    ],
  },
} as const satisfies Record<string, Job>;

export type JobName = keyof typeof JOBS;
