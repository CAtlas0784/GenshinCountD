import { useEffect, useState } from 'react';
import { remainingMs } from '../config';
import { formatTimer, splitDuration, type TimerParts } from '../lib/time';

export interface CountdownState {
  ms: number;
  text: string;
  parts: TimerParts;
  zero: boolean;
}

function snapshot(): CountdownState {
  const ms = remainingMs();
  return { ms, text: formatTimer(ms), parts: splitDuration(ms), zero: ms <= 0 };
}

/** Re-renders only when the displayed second changes. The canvas reads the clock directly. */
export function useCountdown(): CountdownState {
  const [state, setState] = useState<CountdownState>(snapshot);

  useEffect(() => {
    let raf = 0;
    let lastText = '';
    let lastZero = false;
    const tick = () => {
      const ms = remainingMs();
      const text = formatTimer(ms);
      const zero = ms <= 0;
      if (text !== lastText || zero !== lastZero) {
        lastText = text;
        lastZero = zero;
        setState({ ms, text, parts: splitDuration(ms), zero });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return state;
}
