import { useEffect, useRef, useState } from 'react';
import { ShoppingBag } from 'lucide-react';

interface PageReloadSplashProps {
  /** True once initial app auth + storefront shell initialization has settled. */
  appReady: boolean;
  /** Minimum branded reload animation duration in milliseconds. Defaults to 3000ms. */
  durationMs?: number;
  /** Invoked after reaching 100% and finishing the exit fade-out. */
  onComplete: () => void;
}

const DEFAULT_DURATION_MS = 3000;
const COMPLETE_HOLD_MS = 140;
const EXIT_FADE_MS = 300;

function computeProgressCurve(elapsedMs: number, durationMs: number): number {
  const t = Math.max(0, Math.min(1, elapsedMs / Math.max(1, durationMs)));
  const easeOut = 1 - Math.pow(1 - t, 2.2);
  const blended = 0.32 * t + 0.68 * easeOut;
  return Math.min(99, blended * 99);
}

export function PageReloadSplash({
  appReady,
  durationMs = DEFAULT_DURATION_MS,
  onComplete,
}: PageReloadSplashProps) {
  const [progress, setProgress] = useState(0);
  const [exiting, setExiting] = useState(false);

  const appReadyRef = useRef(appReady);
  appReadyRef.current = appReady;

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const prefersReducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const startMs = performance.now();

    let rafId: number | null = null;
    let holdTimer: number | null = null;
    let exitTimer: number | null = null;
    let finished = false;
    let cancelled = false;

    const triggerExitSequence = () => {
      if (finished || cancelled) return;
      finished = true;
      setProgress(100);

      const holdDelay = prefersReducedMotion ? 40 : COMPLETE_HOLD_MS;
      const fadeDelay = prefersReducedMotion ? 40 : EXIT_FADE_MS;

      holdTimer = window.setTimeout(() => {
        if (cancelled) return;
        setExiting(true);
        exitTimer = window.setTimeout(() => {
          if (cancelled) return;
          onCompleteRef.current();
        }, fadeDelay);
      }, holdDelay);
    };

    const tick = (now: number) => {
      if (cancelled || finished) return;
      const elapsed = now - startMs;

      if (elapsed >= durationMs && appReadyRef.current) {
        triggerExitSequence();
        return;
      }

      if (elapsed >= durationMs) {
        setProgress(99);
      } else {
        setProgress(computeProgressCurve(elapsed, durationMs));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      if (exitTimer !== null) window.clearTimeout(exitTimer);
    };
  }, [durationMs]);

  const roundedPercent = Math.min(100, Math.max(0, Math.round(progress)));
  const statusMessage =
    roundedPercent >= 100
      ? 'Storefront ready'
      : roundedPercent >= 99 && !appReady
      ? 'Finalizing your session…'
      : roundedPercent >= 55
      ? 'Syncing catalog & collections…'
      : 'Preparing your storefront…';

  return (
    <div
      data-testid="page-reload-splash"
      role="status"
      aria-live="polite"
      aria-label="Loading NOVARA COMMERCE"
      className={`fixed inset-0 z-[100] flex items-center justify-center px-5 sm:px-8 transition-opacity duration-300 ease-out ${
        exiting ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      style={{
        background:
          'radial-gradient(circle at 82% 18%, rgba(34, 197, 94, 0.24), transparent 46%), radial-gradient(circle at 18% 84%, rgba(163, 230, 53, 0.12), transparent 42%), linear-gradient(155deg, #041A0F 0%, #06381C 50%, #0B1A2B 100%)',
      }}
    >
      {/* Subtle architectural hairline frame */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-4 sm:inset-8 rounded-3xl border border-white/[0.07]"
      />

      <div className="relative z-10 w-full max-w-sm flex flex-col items-center text-center">
        {/* Brand Emblem matching StorefrontHeader */}
        <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-[#22C55E] to-[#16A34A] flex items-center justify-center text-white shadow-[0_16px_36px_rgba(22,163,74,0.4)] ring-1 ring-white/25">
          <ShoppingBag className="w-7 h-7 sm:w-8 sm:h-8" strokeWidth={2.1} />
        </div>

        {/* Storefront Wordmark */}
        <div className="mt-5 space-y-1.5">
          <p className="font-display text-2xl sm:text-[1.85rem] font-extrabold tracking-tight leading-none text-white">
            NOVARA <span className="text-[#A3E635]">COMMERCE</span>
          </p>
          <p className="text-xs sm:text-sm font-medium text-emerald-100/75 tracking-wide">
            Curated Essentials Across Bangladesh
          </p>
        </div>

        {/* Progress Bar & Synchronized Percentage Readout */}
        <div className="mt-8 w-full space-y-2.5">
          <div
            role="progressbar"
            aria-label="Storefront loading progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={roundedPercent}
            className="relative h-2 w-full rounded-full bg-white/10 ring-1 ring-white/10 overflow-hidden"
          >
            <div
              data-testid="reload-progress-fill"
              className="h-full w-full rounded-full bg-gradient-to-r from-[#16A34A] via-[#22C55E] to-[#A3E635] will-change-transform"
              style={{
                transform: `scaleX(${Math.max(0, Math.min(1, progress / 100))})`,
                transformOrigin: 'left center',
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-4 text-xs">
            <span className="text-emerald-100/80 font-medium truncate">
              {statusMessage}
            </span>
            <span
              data-testid="reload-progress-percent"
              className="font-mono font-bold tabular-nums text-sm text-[#A3E635] shrink-0"
            >
              {roundedPercent}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
