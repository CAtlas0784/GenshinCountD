import { RELEASE_LABEL, VERSION_LABEL } from '../../config';
import { useCountdown } from '../../hooks/useCountdown';
import { spoken, tensionLevel } from '../../lib/time';
import { Atmosphere } from './Atmosphere';
import { RuinEmblem } from './RuinEmblem';
import { StageCanvas } from './StageCanvas';

export function CountdownStage({
  reduced,
  revealed = true,
}: {
  reduced: boolean;
  revealed?: boolean;
}) {
  const { ms, zero } = useCountdown();
  const tension = tensionLevel(ms);

  return (
    <section className="stage" aria-label="Version 7.3 countdown">
      <Atmosphere tension={tension} zero={zero} />
      <RuinEmblem tension={tension} zero={zero} />
      <div className="absolute inset-0">
        <StageCanvas reduced={reduced} revealed={revealed} />
      </div>

      <p className="stage-version">{VERSION_LABEL}</p>
      <p className="stage-date" data-zero={zero ? 'true' : 'false'}>
        {zero ? 'THE UPDATE IS LIVE' : RELEASE_LABEL}
      </p>

      <p className="sr-only" role="timer" aria-live="off">
        {zero ? 'Version 7.3 is live.' : `${spoken(ms)} until Version 7.3.`}
      </p>
    </section>
  );
}
