import { useEffect, useRef, useState } from 'react';
import { BGM_STAGES, type BgmTrackSettings } from '../../config';
import type { EffectiveTrackSettings } from '../../lib/bgm';
import { sfx, type AudioStudioSnapshot } from '../../lib/sfx';

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.00';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function WaveformScrubber({
  peaks,
  durationSec,
  positionSec,
  settings,
  onSeek,
}: {
  peaks: number[];
  durationSec: number;
  positionSec: number;
  settings: EffectiveTrackSettings | null;
  onSeek: (sec: number) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const seekFromClientX = (clientX: number) => {
    const el = boxRef.current;
    if (!el || durationSec <= 0) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(frac * durationSec);
  };

  const bars = peaks.length > 0 ? peaks : Array.from({ length: 96 }, (_, i) => 0.16 + ((i * 7) % 10) * 0.04);
  const startFrac = settings && durationSec > 0 ? Math.min(1, settings.startSec / durationSec) : 0;
  const endFrac =
    settings && durationSec > 0 && settings.endSec > 0
      ? Math.min(1, settings.endSec / durationSec)
      : 1;
  const loopAFrac =
    settings && durationSec > 0 ? Math.min(1, settings.loopStartSec / durationSec) : startFrac;
  const loopBFrac =
    settings && durationSec > 0 && settings.loopEndSec > 0
      ? Math.min(1, settings.loopEndSec / durationSec)
      : endFrac;
  const headFrac = durationSec > 0 ? Math.max(0, Math.min(1, positionSec / durationSec)) : 0;

  return (
    <div
      ref={boxRef}
      role="slider"
      aria-label="Audio waveform scrubber"
      aria-valuemin={0}
      aria-valuemax={Number(durationSec.toFixed(2))}
      aria-valuenow={Number(positionSec.toFixed(2))}
      tabIndex={0}
      className="relative h-20 w-full cursor-ew-resize select-none overflow-hidden rounded border border-sky-200/15 bg-[#05070e]/90"
      onPointerDown={(e) => {
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        seekFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) seekFromClientX(e.clientX);
      }}
      onPointerUp={(e) => {
        draggingRef.current = false;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onSeek(Math.max(0, positionSec - 2));
        if (e.key === 'ArrowRight') onSeek(Math.min(durationSec, positionSec + 2));
      }}
    >
      {/* Active A-B Loop Highlight */}
      {loopBFrac > loopAFrac && (
        <div
          className="pointer-events-none absolute inset-y-0 border-x border-sky-300/35 bg-sky-400/10"
          style={{
            left: `${loopAFrac * 100}%`,
            width: `${(loopBFrac - loopAFrac) * 100}%`,
          }}
        />
      )}

      {/* Amplitude Waveform Bars */}
      <div className="pointer-events-none flex h-full w-full items-center gap-[1.5px] px-1">
        {bars.map((amp, i) => {
          const barFrac = (i + 0.5) / bars.length;
          const activeRange = barFrac >= startFrac && barFrac <= endFrac;
          const played = barFrac <= headFrac;
          return (
            <div
              key={i}
              className="flex-1 rounded-full transition-colors duration-75"
              style={{
                height: `${Math.round(amp * 82)}%`,
                backgroundColor: !activeRange
                  ? 'rgba(130, 150, 185, 0.16)'
                  : played
                    ? 'rgba(218, 240, 255, 0.92)'
                    : 'rgba(128, 178, 238, 0.42)',
              }}
            />
          );
        })}
      </div>

      {/* Start / End Markers */}
      {startFrac > 0.002 && (
        <div
          className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-emerald-400/90"
          style={{ left: `${startFrac * 100}%` }}
        >
          <span className="absolute top-0.5 left-1 rounded bg-emerald-500/25 px-1 text-[8px] text-emerald-300">
            S
          </span>
        </div>
      )}
      {endFrac < 0.998 && (
        <div
          className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-rose-400/90"
          style={{ left: `${endFrac * 100}%` }}
        >
          <span className="absolute top-0.5 right-1 rounded bg-rose-500/25 px-1 text-[8px] text-rose-300">
            E
          </span>
        </div>
      )}

      {/* Moving Playhead */}
      <div
        className="pointer-events-none absolute inset-y-0 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]"
        style={{ left: `${headFrac * 100}%` }}
      />
    </div>
  );
}

function TimeControlRow({
  label,
  value,
  max,
  step = 0.05,
  placeholderZero,
  onChange,
  onMarkHere,
}: {
  label: string;
  value: number;
  max: number;
  step?: number;
  placeholderZero?: string;
  onChange: (next: number) => void;
  onMarkHere?: () => void;
}) {
  const safeMax = Math.max(1, max);
  return (
    <div className="flex flex-col gap-1 rounded border border-slate-200/10 bg-black/30 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2 text-[10px] tracking-wider text-slate-300">
        <span>{label}</span>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={0}
            max={Number(safeMax.toFixed(2))}
            step={step}
            value={Number(value.toFixed(2))}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChange(Math.max(0, Math.min(safeMax, v)));
            }}
            className="w-16 rounded border border-slate-200/20 bg-[#05070e] px-1.5 py-0.5 text-right text-[10px] tabular-nums text-sky-100 focus:border-sky-300 focus:outline-none"
          />
          {onMarkHere && (
            <button
              type="button"
              onClick={onMarkHere}
              title="Mark current playhead position"
              className="rounded border border-sky-300/30 bg-sky-400/15 px-1.5 py-0.5 text-[9px] text-sky-200 hover:bg-sky-400/25"
            >
              Mark
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={0}
          max={safeMax}
          step={step}
          value={Math.min(safeMax, value)}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-1 flex-1 accent-sky-300"
        />
        {placeholderZero && value <= 0.001 && (
          <span className="text-[9px] text-slate-400">{placeholderZero}</span>
        )}
      </div>
    </div>
  );
}

function ParamSlider({
  label,
  valueText,
  value,
  min,
  max,
  step,
  onChange,
  onReset,
}: {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
  onReset?: () => void;
}) {
  return (
    <div className="flex flex-col gap-1 rounded border border-slate-200/10 bg-black/30 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2 text-[10px] tracking-wider text-slate-300">
        <span>{label}</span>
        <div className="flex items-center gap-1.5">
          <span className="tabular-nums text-sky-100">{valueText}</span>
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="rounded border border-slate-200/20 px-1 py-0.5 text-[8px] text-slate-300 hover:border-sky-300/40 hover:text-white"
            >
              1x
            </button>
          )}
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 w-full accent-sky-300"
      />
    </div>
  );
}

export function AudioStudio({ onClose }: { onClose: () => void }) {
  const [snap, setSnap] = useState<AudioStudioSnapshot>(() => sfx.getStudioState());
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [customTimeText, setCustomTimeText] = useState('');
  const [customTimeErr, setCustomTimeErr] = useState(false);

  useEffect(() => {
    const sync = () => setSnap(sfx.getStudioState());
    const unsub = sfx.subscribe(sync);
    let raf = 0;
    let lastTick = 0;
    const poll = (now: number) => {
      if (now - lastTick >= 33) {
        lastTick = now;
        setSnap(sfx.getStudioState());
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => {
      unsub();
      cancelAnimationFrame(raf);
    };
  }, []);

  const track = snap.currentTrack;
  const settings = snap.settings;
  const dur = snap.durationSec;

  const patchTrack = (patch: BgmTrackSettings) => {
    if (!track) return;
    sfx.updateTrackStudioSettings(track.id, patch);
  };

  const copyAllConfig = () => {
    const fullBlock = sfx.exportAllBgmTracksConfig();
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(fullBlock).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      });
    }
  };

  const saveAllToCode = async () => {
    if (!import.meta.env.DEV) return;
    setSaveState('saving');
    try {
      const tracks = sfx.getExportableBgmTracksRecord();
      const res = await fetch('/__studio/save-bgm-tracks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks }),
      });
      if (!res.ok) throw new Error('Save HTTP error');
      const fullBlock = sfx.exportAllBgmTracksConfig();
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(fullBlock).catch(() => {});
      }
      setSaveState('saved');
      window.setTimeout(() => setSaveState('idle'), 2400);
    } catch {
      setSaveState('error');
      window.setTimeout(() => setSaveState('idle'), 2600);
    }
  };

  const editedSet = new Set(snap.editedTrackIds);

  return (
    <aside
      aria-label="Audio Studio Deck"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="fixed right-4 bottom-16 left-4 z-[85] mx-auto max-h-[78vh] max-w-4xl overflow-y-auto rounded-lg border border-sky-200/20 bg-[#080b14]/92 p-3.5 text-slate-100 shadow-2xl backdrop-blur-xl sm:p-4"
    >
      {/* Top Bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/10 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold tracking-[0.28em] text-sky-200">
            AUDIO STUDIO
          </span>
          <span className="rounded border border-sky-200/20 bg-sky-400/10 px-1.5 py-0.5 text-[9px] tracking-widest text-sky-200">
            STAGE: {snap.effectiveStage.toUpperCase()}
          </span>
          {snap.exportableCount > 0 && (
            <span className="rounded border border-amber-300/30 bg-amber-400/10 px-1.5 py-0.5 text-[9px] tracking-wider text-amber-200">
              {snap.hasOverride ? 'EDITED · ' : 'SAVED · '}
              {snap.exportableCount} TRACK{snap.exportableCount > 1 ? 'S' : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => sfx.setStudioPreviewStage(null, true)}
            className={`rounded border px-2 py-1 text-[9px] tracking-widest transition ${
              snap.previewStage === null
                ? 'border-sky-300/60 bg-sky-400/20 text-white'
                : 'border-slate-200/15 text-slate-300 hover:border-sky-300/40'
            }`}
          >
            AUTO
          </button>
          {BGM_STAGES.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => sfx.setStudioPreviewStage(st.id, true)}
              className={`rounded border px-2 py-1 text-[9px] tracking-widest uppercase transition ${
                snap.previewStage === st.id
                  ? 'border-sky-300/60 bg-sky-400/20 text-white'
                  : 'border-slate-200/15 text-slate-300 hover:border-sky-300/40'
              }`}
            >
              {st.id}
            </button>
          ))}
          <button
            type="button"
            onClick={() => sfx.testSlowReverbTransition()}
            className="ml-1 rounded border border-indigo-300/35 bg-indigo-500/15 px-2.5 py-1 text-[9px] tracking-wider text-indigo-200 hover:bg-indigo-500/25"
          >
            TEST SLOW+REVERB
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-200/20 px-2 py-1 text-[9px] tracking-wider text-slate-300 hover:border-white/50 hover:text-white"
          >
            CLOSE (Shift+M)
          </button>
        </div>
      </div>

      {snap.allTracks.length === 0 ? (
        <div className="rounded border border-dashed border-sky-200/20 bg-black/40 p-5 text-center text-xs text-slate-300">
          <p className="mb-1 text-sky-100">
            ยังไม่มีไฟล์เพลง (.wav / .mp3 / .ogg) ในโฟลเดอร์ <code className="text-sky-300">src/audio/</code>
          </p>
          <p className="text-[11px] text-slate-400">
            วางไฟล์ลงใน <code className="text-slate-200">src/audio/stage-14d/</code>,{' '}
            <code className="text-slate-200">stage-7d/</code>,{' '}
            <code className="text-slate-200">stage-1d/</code>,{' '}
            <code className="text-slate-200">stage-final/</code> หรือ{' '}
            <code className="text-slate-200">stage-zero/</code> แล้วแผงนี้จะขึ้น Waveform ให้ปรับแต่งทันทีครับ
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Dev Synced Time-Travel Bar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-sky-200/10 bg-black/35 px-2.5 py-1.5">
            <span className="text-[9px] tracking-[0.2em] text-slate-400">
              SYNC TIME TEST (Shift+1..6 / 0 / T)
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {[
                { label: '15D', ms: 15 * 86_400_000 },
                { label: '10D', ms: 10 * 86_400_000 },
                { label: '3D', ms: 3 * 86_400_000 },
                { label: '2H', ms: 2 * 3_600_000 },
                { label: '12S→0', ms: 12_000 },
                { label: '0S', ms: 0 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => sfx.setSyncedDevRemainingMs(p.ms)}
                  className="rounded border border-slate-200/15 px-1.5 py-0.5 text-[9px] text-sky-200 hover:border-sky-300/45 hover:bg-sky-400/15"
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => sfx.adjustSyncedDevRemainingMs(-10_000)}
                className="rounded border border-slate-200/15 px-1.5 py-0.5 text-[9px] text-slate-300 hover:border-sky-300/45"
              >
                -10s
              </button>
              <button
                type="button"
                onClick={() => sfx.adjustSyncedDevRemainingMs(10_000)}
                className="rounded border border-slate-200/15 px-1.5 py-0.5 text-[9px] text-slate-300 hover:border-sky-300/45"
              >
                +10s
              </button>
              <button
                type="button"
                onClick={() => sfx.setSyncedDevRemainingMs(null)}
                className="rounded border border-emerald-300/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-200 hover:bg-emerald-500/20"
              >
                REAL
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const r = sfx.applyCustomDevTimeInput(customTimeText);
                  setCustomTimeErr(!r.ok);
                }}
                className="ml-1 flex items-center gap-1"
              >
                <input
                  type="text"
                  value={customTimeText}
                  onChange={(e) => {
                    setCustomTimeText(e.target.value);
                    if (customTimeErr) setCustomTimeErr(false);
                  }}
                  placeholder="45s / 14:00:00:10"
                  title="พิมพ์เวลาเช่น 45s, 2h30m, 14:00:00:10, 2026-12-02 10:59:50, real"
                  className={`w-32 rounded border bg-[#05070e] px-1.5 py-0.5 text-[9px] text-sky-100 placeholder:text-slate-500 focus:outline-none ${
                    customTimeErr
                      ? 'border-rose-400/80'
                      : 'border-slate-200/20 focus:border-sky-300/50'
                  }`}
                />
                <button
                  type="submit"
                  className="rounded border border-sky-300/40 bg-sky-500/20 px-1.5 py-0.5 text-[9px] text-sky-100 hover:bg-sky-500/35"
                >
                  GO
                </button>
              </form>
            </div>
          </div>

          {/* Transport + Track Picker */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => sfx.togglePlayPause()}
                className="rounded border border-sky-300/40 bg-sky-400/20 px-3 py-1 text-[10px] font-medium tracking-widest text-white hover:bg-sky-400/30"
              >
                {snap.playing ? 'PAUSE' : 'PLAY'}
              </button>
              <button
                type="button"
                onClick={() => sfx.restartCurrentTrack()}
                className="rounded border border-slate-200/20 px-2.5 py-1 text-[10px] tracking-wider text-slate-200 hover:border-sky-300/40"
              >
                RESTART
              </button>
              <select
                aria-label="Select track"
                value={track?.id ?? ''}
                onChange={(e) => sfx.selectStudioTrack(e.target.value)}
                className="max-w-[260px] rounded border border-slate-200/20 bg-[#05070e] px-2 py-1 text-[11px] text-sky-100 focus:border-sky-300 focus:outline-none"
              >
                {snap.allTracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {editedSet.has(t.id) ? `* ${t.id}` : t.id}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-sky-100">
              <span>
                {formatClock(snap.positionSec)} / {formatClock(dur)}
              </span>
              {track && (
                <button
                  type="button"
                  onClick={() => sfx.resetTrackStudioSettings(track.id)}
                  className="rounded border border-slate-200/20 px-2 py-1 text-[9px] tracking-wider text-slate-300 hover:border-rose-300/40 hover:text-rose-200"
                >
                  RESET
                </button>
              )}
              {import.meta.env.DEV && (
                <button
                  type="button"
                  disabled={saveState === 'saving'}
                  onClick={() => void saveAllToCode()}
                  className="rounded border border-sky-300/45 bg-sky-500/20 px-2.5 py-1 text-[9px] font-medium tracking-wider text-sky-100 hover:bg-sky-500/30 disabled:opacity-60"
                >
                  {saveState === 'saving'
                    ? 'SAVING...'
                    : saveState === 'saved'
                      ? `SAVED ${snap.exportableCount} TRACKS!`
                      : saveState === 'error'
                        ? 'SAVE FAILED'
                        : `SAVE ALL (${snap.exportableCount})`}
                </button>
              )}
              <button
                type="button"
                onClick={copyAllConfig}
                className="rounded border border-emerald-300/40 bg-emerald-500/15 px-2.5 py-1 text-[9px] tracking-wider text-emerald-200 hover:bg-emerald-500/25"
              >
                {copied ? `COPIED ${snap.exportableCount} TRACKS!` : `COPY ALL (${snap.exportableCount})`}
              </button>
            </div>
          </div>

          {/* Interactive Waveform Scrubber */}
          <WaveformScrubber
            peaks={snap.waveformPeaks}
            durationSec={dur}
            positionSec={snap.positionSec}
            settings={settings}
            onSeek={(sec) => sfx.seekTrack(sec)}
          />

          {/* Precision Sliders */}
          {settings && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <TimeControlRow
                label="START (ข้ามช่วงเริ่ม)"
                value={settings.startSec}
                max={dur}
                onChange={(v) => patchTrack({ startSec: v })}
                onMarkHere={() => patchTrack({ startSec: Number(snap.positionSec.toFixed(2)) })}
              />
              <TimeControlRow
                label="END (ตัดจบ)"
                value={settings.endSec}
                max={dur}
                placeholderZero="End"
                onChange={(v) => patchTrack({ endSec: v })}
                onMarkHere={() => patchTrack({ endSec: Number(snap.positionSec.toFixed(2)) })}
              />
              <TimeControlRow
                label="LOOP A (เริ่มวน)"
                value={settings.loopStartSec}
                max={dur}
                onChange={(v) => patchTrack({ loopStartSec: v })}
                onMarkHere={() => patchTrack({ loopStartSec: Number(snap.positionSec.toFixed(2)) })}
              />
              <TimeControlRow
                label="LOOP B (จบวน)"
                value={settings.loopEndSec}
                max={dur}
                placeholderZero="Auto"
                onChange={(v) => patchTrack({ loopEndSec: v })}
                onMarkHere={() => patchTrack({ loopEndSec: Number(snap.positionSec.toFixed(2)) })}
              />

              <ParamSlider
                label="TRACK VOLUME"
                valueText={`${Math.round(settings.volume * 100)}%`}
                value={settings.volume}
                min={0}
                max={2}
                step={0.02}
                onChange={(v) => patchTrack({ volume: v })}
                onReset={() => patchTrack({ volume: 1 })}
              />
              <ParamSlider
                label="SPEED / PITCH"
                valueText={`${settings.playbackRate.toFixed(2)}x`}
                value={settings.playbackRate}
                min={0.5}
                max={1.5}
                step={0.01}
                onChange={(v) => patchTrack({ playbackRate: v })}
                onReset={() => patchTrack({ playbackRate: 1 })}
              />
              <ParamSlider
                label="REVERB MIX"
                valueText={`${Math.round(settings.reverb * 100)}%`}
                value={settings.reverb}
                min={0}
                max={1}
                step={0.02}
                onChange={(v) => patchTrack({ reverb: v })}
              />
              <ParamSlider
                label="FADE IN"
                valueText={settings.fadeInSec <= 0.01 ? 'Instant' : `${settings.fadeInSec.toFixed(1)}s`}
                value={settings.fadeInSec}
                min={0}
                max={6}
                step={0.1}
                onChange={(v) => patchTrack({ fadeInSec: v })}
              />
              <ParamSlider
                label="CROSSFADE / OUT"
                valueText={
                  settings.fadeOutSec <= 0.01 ? 'Auto / Loop' : `${settings.fadeOutSec.toFixed(1)}s xfade`
                }
                value={settings.fadeOutSec}
                min={0}
                max={6}
                step={0.1}
                onChange={(v) => patchTrack({ fadeOutSec: v })}
              />
              <ParamSlider
                label="HIGH-PASS EQ"
                valueText={`${Math.round(settings.highpassHz)} Hz`}
                value={settings.highpassHz}
                min={20}
                max={1200}
                step={10}
                onChange={(v) => patchTrack({ highpassHz: v })}
              />
              <ParamSlider
                label="LOW-PASS EQ"
                valueText={
                  settings.lowpassHz >= 19800 ? 'OPEN' : `${Math.round(settings.lowpassHz)} Hz`
                }
                value={settings.lowpassHz}
                min={400}
                max={20000}
                step={100}
                onChange={(v) => patchTrack({ lowpassHz: v })}
              />
              <div className="flex flex-col justify-between gap-1 rounded border border-slate-200/10 bg-black/30 px-2.5 py-2">
                <span className="text-[10px] tracking-wider text-slate-300">QUICK MOOD</span>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      patchTrack({ playbackRate: 1, reverb: 0, highpassHz: 20, lowpassHz: 20000 })
                    }
                    className="rounded border border-slate-200/20 px-1.5 py-0.5 text-[9px] text-slate-200 hover:border-sky-300/40"
                  >
                    Normal
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchTrack({ playbackRate: 0.86, reverb: 0.42, highpassHz: 40, lowpassHz: 11000 })
                    }
                    className="rounded border border-indigo-300/30 bg-indigo-500/15 px-1.5 py-0.5 text-[9px] text-indigo-200 hover:bg-indigo-500/25"
                  >
                    Slowed+Rev
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchTrack({ playbackRate: 1, reverb: 0.25, highpassHz: 60, lowpassHz: 1200 })
                    }
                    className="rounded border border-sky-300/25 bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-200 hover:bg-sky-500/20"
                  >
                    Muffled
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
