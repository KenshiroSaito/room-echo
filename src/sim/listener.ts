// The listening position (spec 10-room-echo 4.4, 5.7): a head with two ears 17 cm apart,
// facing a direction. The ears are the two cells whose pressure is recorded. No DOM here.

import type { Vec } from './walls';

/** Position [cm] and facing direction [degrees], 0 = to the right, 90 = down the screen. */
export type Listener = [x: number, y: number, angle: number];

/** Distance between the ears [cm] (spec 5.7). */
export const EAR_SPACING_CM = 17;

/** The left and right ear [cm], in that order. */
export function ears(listener: Listener): [Vec, Vec] {
  const [x, y, angle] = listener;
  const a = (angle * Math.PI) / 180;
  // Facing (cos a, sin a) on a screen whose y grows downwards: the left ear lies at
  // (sin a, −cos a) from the centre, the right ear opposite.
  const half = EAR_SPACING_CM / 2;
  const lx = Math.sin(a) * half;
  const ly = -Math.cos(a) * half;
  return [
    [x + lx, y + ly],
    [x - lx, y - ly],
  ];
}

/** The facing angle [degrees] from the centre of the head towards a point. */
export function angleTowards(from: Vec, to: Vec): number {
  return Math.round((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI);
}
