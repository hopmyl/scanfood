/**
 * Режим готовки на кухне (стратегия PRO 26.11):
 *  — крупный шрифт: шаг виден с расстояния вытянутой руки;
 *  — Wake Lock: экран не гаснет, пока готовишь (с фолбэком, если API нет);
 *  — таймеры прямо в шагах: «Варить 12 минут» → чип «▶ 12:00» с бипом;
 *  — финал: «Готово» → запись в дневник + авто-вычитание из запасов.
 * Без внешних зависимостей: интервалы + WebAudio-бип.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import type { Dish } from '../data/dishes';
import { cn } from '../lib/utils';

/** «Варить 12 минут», «жарь по 2–3 минуты», «на 45 сек» → {sec: 720} */
function parseTimerSec(step: string): number | null {
  const m = /(\d{1,3})\s*[-–—]?\s*(\d{1,3})?\s*(мин|сек)/i.exec(step);
  if (!m) return null;
  const unit = m[3].toLowerCase();
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  const max = Math.max(a, b);
  return unit.startsWith('мин') ? max * 60 : max;
}

const fmtClock = (sec: number): string => {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/** Короткий тройной бип без внешних файлов (WebAudio) */
function beep(): void {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      const t = ctx.currentTime + i * 0.45;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.start(t);
      osc.stop(t + 0.36);
    }
    window.setTimeout(() => void ctx.close(), 1800);
  } catch {
    /* звук не критичен */
  }
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', fn: () => void) => void;
}

const RING_R = 54;
const RING_C = 2 * Math.PI * RING_R;

export default function CookMode({
  dish,
  onClose,
  onCooked,
}: {
  dish: Dish;
  onClose: () => void;
  /** Нажали «Готово»: экран блюда запишет в дневник и вычтет запасы */
  onCooked: () => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const wakeRef = useRef<WakeLockSentinelLike | null>(null);

  const step = dish.steps[stepIdx];
  const timerSec = parseTimerSec(step);
  /** Финальный шаг — единственный, где появляется большая зелёная «Готово».
   *  Баг-репорт 2026-12-05 №3: раньше кнопка стояла на каждом шаге —
   *  случайно завершить готовку и списать продукты можно было с первого же шага. */
  const isLastStep = stepIdx === dish.steps.length - 1;

  const timerTotal = left !== null && timerSec ? timerSec : null;
  const ringProgress =
    timerTotal && left !== null ? Math.max(0, Math.min(1, left / timerTotal)) : 1;

  // Экран не гаснет: Wake Lock + перезахват после возврата в приложение
  useEffect(() => {
    let cancelled = false;
    const acquire = async () => {
      try {
        const wl = (navigator as unknown as {
          wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> };
        }).wakeLock;
        if (!wl) return;
        const sentinel = await wl.request('screen');
        if (cancelled) {
          void sentinel.release();
          return;
        }
        wakeRef.current = sentinel;
      } catch {
        /* нет поддержки или пользователь свернул — не критично */
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !wakeRef.current) void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      if (wakeRef.current && !wakeRef.current.released) void wakeRef.current.release();
      wakeRef.current = null;
    };
  }, []);

  // Обратный отсчёт
  useEffect(() => {
    if (!running || left === null) return;
    const id = window.setInterval(() => {
      setLeft((v) => {
        if (v === null) return null;
        if (v <= 1) {
          beep();
          setRunning(false);
          return 0;
        }
        return v - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, left === null]);

  // Сброс таймера при переходе к другому шагу
  useEffect(() => {
    setLeft(null);
    setRunning(false);
  }, [stepIdx]);

  const startTimer = () => {
    if (!timerSec) return;
    setLeft(timerSec);
    setRunning(true);
  };

  /** «Готово»: экран блюда запишет в дневник и вычтет продукты из запасов */
  const finish = () => {
    onCooked();
    onClose();
  };

  return (
    <div
      className="cook-mode fixed inset-0 z-50 flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label="Режим готовки"
    >
      <div className="cook-mode__glow" aria-hidden />

      {/* Шапка */}
      <header className="relative z-10 flex items-start justify-between gap-3 px-5 pt-5 pb-3 sm:px-8">
        <div className="min-w-0">
          <p className="cook-mode__brand">СканРецепт · кухня</p>
          <h2 className="cook-mode__title truncate">{dish.nameRu}</h2>
          <p className="mt-1 text-sm text-ink-2">
            Шаг {stepIdx + 1} из {dish.steps.length}
            {dish.timeMin !== undefined ? ` · ~${dish.timeMin} мин` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Выйти из режима готовки"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line/80 bg-card/80 text-ink-2 shadow-sm backdrop-blur-sm transition-colors hover:text-ink"
        >
          <X size={20} />
        </button>
      </header>

      {/* Прогресс */}
      <div className="relative z-10 mx-5 mb-4 flex gap-1.5 sm:mx-8" aria-hidden>
        {dish.steps.map((_, i) => (
          <span
            key={i}
            className={cn(
              'cook-mode__rail h-1.5 flex-1 overflow-hidden rounded-full bg-line/80',
              i === stepIdx && 'cook-mode__rail--active',
            )}
          >
            <span
              className={cn(
                'block h-full rounded-full transition-[width,background-color] duration-500 ease-out',
                i < stepIdx ? 'w-full bg-good' : i === stepIdx ? 'w-full bg-accent' : 'w-0 bg-transparent',
              )}
            />
          </span>
        ))}
      </div>

      {/* Шаг + таймер */}
      <div className="relative z-10 flex flex-1 flex-col justify-center px-5 pb-4 sm:px-10">
        <div key={stepIdx} className="cook-mode__step">
          <p className="cook-mode__step-text">{step}</p>

          {timerSec !== null && (
            <div className="mt-8 flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-6">
              {left === null ? (
                <button
                  type="button"
                  onClick={startTimer}
                  className="cook-mode__timer-start group inline-flex items-center gap-3 rounded-full bg-accent px-7 py-4 text-base font-bold text-on-accent shadow-[0_12px_32px_rgba(101,163,13,0.28)] transition-[transform,background-color] hover:bg-accent-strong active:scale-[0.98]"
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-on-accent/15 transition-transform group-hover:scale-105">
                    <Play size={18} className="fill-current" />
                  </span>
                  Таймер {fmtClock(timerSec)}
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    className={cn(
                      'cook-mode__ring relative flex h-[7.5rem] w-[7.5rem] items-center justify-center',
                      running && left > 0 && 'cook-mode__ring--running',
                      left === 0 && 'cook-mode__ring--done',
                    )}
                  >
                    <svg className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 120 120" aria-hidden>
                      <circle
                        cx="60"
                        cy="60"
                        r={RING_R}
                        fill="none"
                        stroke="var(--line)"
                        strokeWidth="6"
                        opacity="0.55"
                      />
                      <circle
                        cx="60"
                        cy="60"
                        r={RING_R}
                        fill="none"
                        stroke={left === 0 ? 'var(--good)' : 'var(--accent)'}
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeDasharray={RING_C}
                        strokeDashoffset={RING_C * (1 - ringProgress)}
                        className="transition-[stroke-dashoffset] duration-1000 linear"
                      />
                    </svg>
                    <span
                      className={cn(
                        'cook-mode__clock relative z-10 tabular-nums',
                        left === 0 && 'text-good',
                      )}
                      aria-live="polite"
                    >
                      {fmtClock(left)}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {left > 0 && (
                      <button
                        type="button"
                        onClick={() => setRunning((v) => !v)}
                        aria-label={running ? 'Пауза таймера' : 'Продолжить таймер'}
                        className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-line bg-card/90 px-5 text-sm font-semibold text-ink shadow-sm backdrop-blur-sm transition-colors hover:border-accent hover:text-accent"
                      >
                        {running ? <Pause size={18} /> : <Play size={18} className="fill-current" />}
                        {running ? 'Пауза' : 'Продолжить'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setLeft(null);
                        setRunning(false);
                      }}
                      className="inline-flex h-10 items-center justify-center rounded-full bg-soft/90 px-4 text-xs font-semibold text-ink-2 transition-colors hover:text-ink"
                    >
                      Сбросить
                    </button>
                    {left === 0 && (
                      <span className="cook-mode__done-label text-sm font-bold text-good" role="status">
                        Время вышло
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Навигация и финал */}
      <footer className="relative z-10 px-5 pb-safe pb-5 sm:px-8">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            disabled={stepIdx === 0}
            aria-label="Предыдущий шаг"
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-line bg-card/90 text-ink shadow-sm backdrop-blur-sm transition-colors hover:bg-soft disabled:opacity-30"
          >
            <ChevronLeft size={24} />
          </button>
          <button
            type="button"
            onClick={() => setStepIdx((i) => Math.min(dish.steps.length - 1, i + 1))}
            disabled={stepIdx === dish.steps.length - 1}
            className="flex h-14 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-accent text-base font-bold text-on-accent shadow-[0_10px_28px_rgba(101,163,13,0.22)] transition-[transform,background-color] hover:bg-accent-strong active:scale-[0.99] disabled:opacity-40 disabled:shadow-none"
          >
            Следующий шаг
            <ChevronRight size={20} />
          </button>
        </div>
        {/* «Готово» — только на последнем шаге, чтобы её не нажали случайно
            в начале готовки (баг-репорт 2026-12-05 №3) */}
        {isLastStep && (
          <button
            type="button"
            onClick={finish}
            className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-2xl bg-good py-3.5 text-sm font-bold text-white shadow-[0_10px_28px_rgba(22,163,74,0.28)] transition-opacity hover:opacity-95"
          >
            Готово
          </button>
        )}
        <p className="mt-2 text-center text-[11px] leading-relaxed text-ink-3">
          Экран не погаснет, пока открыта готовка
          {isLastStep
            ? ' · «Готово» запишет блюдо в дневник и вычтет продукты из запасов'
            : ` · «Готово» появится на шаге ${dish.steps.length}`}
        </p>
      </footer>
    </div>
  );
}
