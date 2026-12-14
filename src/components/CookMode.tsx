/**
 * Режим готовки на кухне (стратегия PRO 26.11):
 *  — крупный шрифт: шаг виден с расстояния вытянутой руки;
 *  — Wake Lock: экран не гаснет, пока готовишь (с фолбэком, если API нет);
 *  — таймеры прямо в шагах: «Варить 12 минут» → чип «▶ 12:00» с бипом;
 *  — финал: «Готово» → запись в дневник + авто-вычитание из запасов.
 * Без внешних зависимостей: интервалы + WebAudio-бип.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, Pause, Play, X } from 'lucide-react';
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
  const stepLabel = String(stepIdx + 1).padStart(2, '0');
  const progress = (stepIdx + 1) / dish.steps.length;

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
      <div className="cook-mode__atmosphere" aria-hidden>
        <span className="cook-mode__bloom cook-mode__bloom--a" />
        <span className="cook-mode__bloom cook-mode__bloom--b" />
        <span className="cook-mode__grain" />
      </div>

      <header className="cook-mode__header relative z-10">
        <div className="min-w-0">
          <p className="cook-mode__brand">СканРецепт</p>
          <p className="cook-mode__dish truncate">{dish.nameRu}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Выйти из режима готовки"
          className="cook-mode__icon-btn"
        >
          <X size={18} strokeWidth={2.25} />
        </button>
      </header>

      <div className="cook-mode__progress relative z-10" aria-hidden>
        <div className="cook-mode__progress-track">
          <div className="cook-mode__progress-fill" style={{ width: `${progress * 100}%` }} />
        </div>
        <p className="cook-mode__progress-meta">
          Шаг {stepIdx + 1} из {dish.steps.length}
          {dish.timeMin !== undefined ? ` · ~${dish.timeMin} мин` : ''}
        </p>
      </div>

      <div className="relative z-10 flex flex-1 flex-col justify-center px-6 pb-6 sm:px-12">
        <div key={stepIdx} className="cook-mode__stage">
          <p className="cook-mode__num" aria-hidden>
            {stepLabel}
          </p>
          <p className="cook-mode__step-text">{step}</p>

          {timerSec !== null && (
            <div className="cook-mode__timer">
              {left === null ? (
                <button type="button" onClick={startTimer} className="cook-mode__timer-start">
                  <Play size={16} className="fill-current" />
                  Запустить таймер · {fmtClock(timerSec)}
                </button>
              ) : (
                <div className="cook-mode__timer-live">
                  <p
                    className={cn('cook-mode__clock', left === 0 && 'cook-mode__clock--done')}
                    aria-live="polite"
                  >
                    {fmtClock(left)}
                  </p>
                  <div className="cook-mode__timer-actions">
                    {left > 0 && (
                      <button
                        type="button"
                        onClick={() => setRunning((v) => !v)}
                        aria-label={running ? 'Пауза таймера' : 'Продолжить таймер'}
                        className="cook-mode__text-btn"
                      >
                        {running ? <Pause size={16} /> : <Play size={16} className="fill-current" />}
                        {running ? 'Пауза' : 'Продолжить'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setLeft(null);
                        setRunning(false);
                      }}
                      className="cook-mode__text-btn cook-mode__text-btn--muted"
                    >
                      Сбросить
                    </button>
                    {left === 0 && (
                      <span className="cook-mode__done-label" role="status">
                        Время вышло
                      </span>
                    )}
                  </div>
                  {left !== null && timerSec > 0 && (
                    <div className="cook-mode__timer-bar" aria-hidden>
                      <span
                        style={{
                          width: `${Math.max(0, Math.min(100, (left / timerSec) * 100))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="cook-mode__footer relative z-10">
        <div className="cook-mode__nav">
          <button
            type="button"
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            disabled={stepIdx === 0}
            aria-label="Предыдущий шаг"
            className="cook-mode__nav-back"
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            onClick={() => setStepIdx((i) => Math.min(dish.steps.length - 1, i + 1))}
            disabled={stepIdx === dish.steps.length - 1}
            className="cook-mode__nav-next"
          >
            Следующий шаг
          </button>
        </div>
        {/* «Готово» — только на последнем шаге, чтобы её не нажали случайно
            в начале готовки (баг-репорт 2026-12-05 №3) */}
        {isLastStep && (
          <button type="button" onClick={finish} className="cook-mode__finish">
            Готово
          </button>
        )}
        <p className="cook-mode__hint">
          Экран не погаснет, пока открыта готовка
          {isLastStep
            ? ' · «Готово» запишет блюдо в дневник и вычтет продукты из запасов'
            : ` · «Готово» появится на шаге ${dish.steps.length}`}
        </p>
      </footer>
    </div>
  );
}
