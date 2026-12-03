/** Phones and tablets: used to trade a little polish for a steady frame rate. */
export const LOW_POWER = window.matchMedia('(pointer: coarse)').matches;

/** Latest device tilt, each axis in -1..1. Stays at zero without a gyroscope or permission. */
export const tilt = { x: 0, y: 0, active: false };

/** Degrees of tilt that count as a full deflection. */
const RANGE = 18;

const limit = (v: number) => Math.max(-1, Math.min(1, v));

type PermissionedOrientation = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

/** Starts feeding `tilt` from the gyroscope; returns a cleanup function. */
export function startGyro(): () => void {
  if (!LOW_POWER || typeof DeviceOrientationEvent === 'undefined') return () => {};

  let baseX: number | null = null;
  let baseY = 0;
  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    // swap the axes when the phone is held sideways
    const angle = window.screen.orientation?.angle ?? 0;
    const x = angle === 90 ? e.beta : angle === 270 ? -e.beta : e.gamma;
    const y = angle === 90 ? -e.gamma : angle === 270 ? e.gamma : e.beta;
    if (baseX === null || Math.abs(x - baseX) > 70 || Math.abs(y - baseY) > 70) {
      baseX = x;
      baseY = y;
    }
    // the neutral pose slowly follows how the phone is being held
    baseX += (x - baseX) * 0.008;
    baseY += (y - baseY) * 0.008;
    tilt.x = limit((x - baseX) / RANGE);
    tilt.y = limit((y - baseY) / RANGE);
    tilt.active = true;
  };

  const listen = () => window.addEventListener('deviceorientation', onOrientation);

  // listening costs nothing where no permission is needed; iOS stays silent until a tap grants it
  listen();
  const request = (DeviceOrientationEvent as PermissionedOrientation).requestPermission;
  const ask = () => {
    request?.()
      .then((answer) => {
        // a real answer, either way: stop asking. (A rejected call means "not from a tap".)
        window.removeEventListener('click', ask, true);
        if (answer === 'granted') listen();
      })
      .catch(() => {});
  };
  if (request) window.addEventListener('click', ask, true);

  return () => {
    window.removeEventListener('click', ask, true);
    window.removeEventListener('deviceorientation', onOrientation);
    tilt.x = tilt.y = 0;
    tilt.active = false;
  };
}
