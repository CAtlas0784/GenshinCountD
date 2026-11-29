import { RuinCube } from './RuinCube';

/** The ruin relic behind the timer: spinning fake-3D block cluster, rings and horizon glow. */
export function RuinEmblem({ tension = 0, zero = false }: { tension?: number; zero?: boolean }) {
  const warmOpacity = zero ? 0 : Math.max(0, 1 - tension * 1.45);
  const coolOpacity = zero ? 0 : Math.min(1, 0.25 + tension * 0.75);
  return (
    <div className="emblem" aria-hidden data-zero={zero ? 'true' : 'false'}>
      <div className="emblem-stage">
        <div className="emblem-glow" />

        <div className="emblem-ring-outer" />
        <div className="emblem-ring-inner" />
        <div className="emblem-crescent emblem-crescent--warm" style={{ opacity: warmOpacity }} />
        <div className="emblem-crescent emblem-crescent--cool" style={{ opacity: coolOpacity }} />

        <div className="emblem-cube-wrap">
          <RuinCube zero={zero} />
        </div>
      </div>
    </div>
  );
}
