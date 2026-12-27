/**
 * Режим готовки на кухне (стратегия PRO 26.11):
 *  — крупный шрифт: шаг виден с расстояния вытянутой руки;
 *  — Wake Lock: экран не гаснет, пока готовишь (с фолбэком, если API нет);
 *  — таймеры прямо в шагах: «Варить 12 минут» → яйцевой dial с бипом;
 *  — финал: «Готово» → запись в дневник + авто-вычитание из запасов.
 * Без внешних зависимостей: интервалы + WebAudio-бип.
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Pause, Play, X } from 'lucide-react';
import type { Dish } from '../data/dishes';
import { DishImage } from './DishCard';
import { cn } from '../lib/utils';

const TIMER_NUM = String.raw`\d{1,3}(?:[.,]\d+)?`;
const TIMER_RE = new RegExp(
  String.raw`(${TIMER_NUM})\s*(?:[-–—]\s*(${TIMER_NUM}))?\s*(мин|сек|час(?:а|ов)?(?![а-яё]))`,
  'i',
);
const TIMER_TAIL_MIN_RE = /^\s*(\d{1,2})\s*мин/i;

const toNum = (s: string) => Number(s.replace(',', '.'));

/** «Варить 12 минут», «жарь по 2–3 минуты», «1,5 часа», «1 час 20 минут», «на 45 сек» → секунды */
function parseTimerSec(step: string): number | null {
  const m = TIMER_RE.exec(step);
  if (!m) return null;
  const unit = m[3].toLowerCase();
  const a = toNum(m[1]);
  const b = m[2] ? toNum(m[2]) : a;
  const max = Math.max(a, b);
  if (unit.startsWith('час')) {
    const tail = TIMER_TAIL_MIN_RE.exec(step.slice(m.index + m[0].length));
    return Math.round(max * 3600) + (tail ? Number(tail[1]) * 60 : 0);
  }
  return Math.round(unit.startsWith('мин') ? max * 60 : max);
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

const CX = 100;
const CY = 100;
const R_FACE = 72;
const R_TICK = 78;
const R_SECTOR = 86;
const R_COUNT = 68;
const CIRC_COUNT = 2 * Math.PI * R_COUNT;

function polar(r: number, deg: number): { x: number; y: number } {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: CX + r * Math.cos(rad), y: CY + r * Math.sin(rad) };
}

/** Сектор на ободе: от startDeg до endDeg (дуга) */
function sectorPath(rInner: number, rOuter: number, startDeg: number, endDeg: number): string {
  const gap = 1.2;
  const a0 = startDeg + gap;
  const a1 = endDeg - gap;
  if (a1 <= a0) return '';
  const p0 = polar(rOuter, a0);
  const p1 = polar(rOuter, a1);
  const p2 = polar(rInner, a1);
  const p3 = polar(rInner, a0);
  const large = a1 - a0 > 180 ? 1 : 0;
  return [
    `M ${p0.x} ${p0.y}`,
    `A ${rOuter} ${rOuter} 0 ${large} 1 ${p1.x} ${p1.y}`,
    `L ${p2.x} ${p2.y}`,
    `A ${rInner} ${rInner} 0 ${large} 0 ${p3.x} ${p3.y}`,
    'Z',
  ].join(' ');
}

function EggTimerDial({
  stepCount,
  stepIdx,
  timerSec,
  left,
  running,
  winding,
  onStart,
  onTogglePause,
}: {
  stepCount: number;
  stepIdx: number;
  timerSec: number | null;
  left: number | null;
  running: boolean;
  winding: boolean;
  onStart: () => void;
  onTogglePause: () => void;
}) {
  const countdown =
    left !== null && timerSec
      ? Math.max(0, Math.min(1, left / timerSec))
      : timerSec
        ? 1
        : 0;

  const ticks = Array.from({ length: 60 }, (_, i) => {
    const deg = i * 6;
    const outer = polar(R_TICK, deg);
    const inner = polar(i % 5 === 0 ? R_TICK - 7 : R_TICK - 4, deg);
    return { i, outer, inner, major: i % 5 === 0 };
  });

  const sectors = Array.from({ length: stepCount }, (_, i) => {
    const span = 360 / stepCount;
    const start = i * span;
    const end = (i + 1) * span;
    return {
      i,
      d: sectorPath(R_SECTOR - 5, R_SECTOR + 2, start, end),
      state: i < stepIdx ? 'done' : i === stepIdx ? 'current' : 'todo',
    };
  });

  const centerLabel =
    left !== null
      ? fmtClock(left)
      : timerSec !== null
        ? fmtClock(timerSec)
        : `${stepIdx + 1}/${stepCount}`;

  const subLabel =
    left === 0 ? 'готово' : left !== null ? 'минуты' : timerSec !== null ? 'завести' : 'шаг';

  const interactive = timerSec !== null && left === null;
  const canPause = left !== null && left > 0;

  return (
    <div
      className={cn(
        'cook-egg',
        winding && 'cook-egg--wind',
        running && left !== null && left > 0 && 'cook-egg--live',
        left === 0 && 'cook-egg--done',
      )}
    >
      <button
        type="button"
        className="cook-egg__face"
        onClick={() => {
          if (interactive) onStart();
          else if (canPause) onTogglePause();
        }}
        aria-label={
          interactive
            ? `Запустить таймер ${fmtClock(timerSec!)}`
            : canPause
              ? running
                ? 'Пауза таймера'
                : 'Продолжить таймер'
              : undefined
        }
        disabled={!interactive && !canPause}
      >
        <svg className="cook-egg__svg" viewBox="0 0 200 200" aria-hidden>
          {/* корпус */}
          <circle cx={CX} cy={CY} r={92} className="cook-egg__shell" />
          <circle cx={CX} cy={CY} r={R_FACE + 6} className="cook-egg__rim" />

          {/* сектора шагов на ободе */}
          {sectors.map((s) =>
            s.d ? (
              <path
                key={s.i}
                d={s.d}
                className={cn(
                  'cook-egg__sector',
                  s.state === 'done' && 'cook-egg__sector--done',
                  s.state === 'current' && 'cook-egg__sector--current',
                )}
              />
            ) : null,
          )}

          {/* насечки минут */}
          {ticks.map((t) => (
            <line
              key={t.i}
              x1={t.inner.x}
              y1={t.inner.y}
              x2={t.outer.x}
              y2={t.outer.y}
              className={cn('cook-egg__tick', t.major && 'cook-egg__tick--major')}
            />
          ))}

          {/* циферблат */}
          <circle cx={CX} cy={CY} r={R_FACE} className="cook-egg__dial" />

          {/* дуга countdown */}
          {(timerSec !== null || left !== null) && (
            <>
              <circle
                cx={CX}
                cy={CY}
                r={R_COUNT}
                className="cook-egg__track"
                fill="none"
                strokeWidth="5.5"
              />
              <circle
                cx={CX}
                cy={CY}
                r={R_COUNT}
                className="cook-egg__arc"
                fill="none"
                strokeWidth="5.5"
                strokeLinecap="round"
                strokeDasharray={CIRC_COUNT}
                strokeDashoffset={CIRC_COUNT * (1 - countdown)}
                transform={`rotate(-90 ${CX} ${CY})`}
              />
            </>
          )}
        </svg>

        <div className="cook-egg__readout">
          <span
            className={cn('cook-egg__clock', centerLabel.length > 5 && 'cook-egg__clock--long')}
            aria-live="polite"
          >
            {centerLabel}
          </span>
          <span className="cook-egg__unit">
            <span className="cook-egg__unit-rule" />
            {subLabel}
            <span className="cook-egg__unit-rule" />
          </span>
          {interactive && (
            <span className="cook-egg__play">
              <Play size={14} className="fill-current" />
            </span>
          )}
          {canPause && (
            <span className="cook-egg__play cook-egg__play--soft">
              {running ? <Pause size={14} /> : <Play size={14} className="fill-current" />}
            </span>
          )}
        </div>
      </button>
    </div>
  );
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
  const [winding, setWinding] = useState(false);
  const wakeRef = useRef<WakeLockSentinelLike | null>(null);

  const step = dish.steps[stepIdx];
  const timerSec = parseTimerSec(step);
  /** Финальный шаг — единственный, где появляется большая «Готово».
   *  Баг-репорт 2026-12-05 №3: раньше кнопка стояла на каждом шаге —
   *  случайно завершить готовку и списать продукты можно было с первого же шага. */
  const isLastStep = stepIdx === dish.steps.length - 1;
  const nextPreview = !isLastStep ? dish.steps[stepIdx + 1] : null;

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
    setWinding(false);
  }, [stepIdx]);

  const startTimer = () => {
    if (!timerSec) return;
    setWinding(true);
    window.setTimeout(() => setWinding(false), 520);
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
      <div className="cook-mode__bg" aria-hidden>
        <DishImage dish={dish} className="cook-mode__bg-img absolute inset-0 h-full w-full" eager />
        <div className="cook-mode__bg-veil" />
      </div>

      <header className="cook-mode__top relative z-10">
        <button type="button" onClick={onClose} aria-label="Выйти из режима готовки" className="cook-mode__icon">
          <X size={18} strokeWidth={2.25} />
        </button>
        <p className="cook-mode__brand">СканРецепт</p>
        <span className="w-10" aria-hidden />
      </header>

      <div className="relative z-10 mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-safe">
        <div key={stepIdx} className="cook-mode__copy">
          <h2 className="cook-mode__title">{dish.nameRu}</h2>
          <p className="cook-mode__step-text">{step}</p>

          <div className="cook-mode__dots" aria-label={`Шаг ${stepIdx + 1} из ${dish.steps.length}`}>
            {dish.steps.map((_, i) => (
              <button
                key={i}
                type="button"
                className={cn(
                  'cook-mode__dot',
                  i < stepIdx && 'cook-mode__dot--done',
                  i === stepIdx && 'cook-mode__dot--current',
                )}
                onClick={() => setStepIdx(i)}
                aria-label={`Перейти к шагу ${i + 1}`}
                aria-current={i === stepIdx ? 'step' : undefined}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-1 flex-col items-center justify-center py-3">
          <EggTimerDial
            stepCount={dish.steps.length}
            stepIdx={stepIdx}
            timerSec={timerSec}
            left={left}
            running={running}
            winding={winding}
            onStart={startTimer}
            onTogglePause={() => setRunning((v) => !v)}
          />
          {left !== null && left > 0 && (
            <button
              type="button"
              className="cook-mode__reset"
              onClick={() => {
                setLeft(null);
                setRunning(false);
              }}
            >
              Сбросить таймер
            </button>
          )}
          {left === 0 && (
            <p className="cook-mode__done-note" role="status">
              Время вышло
            </p>
          )}
        </div>

        <footer className="cook-mode__footer">
          {!isLastStep ? (
            <button
              type="button"
              className="cook-mode__next"
              onClick={() => setStepIdx((i) => Math.min(dish.steps.length - 1, i + 1))}
            >
              <span className="cook-mode__next-label">
                Далее{nextPreview ? `: ${nextPreview}` : ''}
              </span>
              <ArrowRight size={18} className="cook-mode__next-arrow" aria-hidden />
            </button>
          ) : (
            <button type="button" className="cook-mode__finish" onClick={finish}>
              Готово
            </button>
          )}
          {stepIdx > 0 && !isLastStep && (
            <button
              type="button"
              className="cook-mode__back"
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              ← Предыдущий шаг
            </button>
          )}
          <button type="button" className="cook-mode__exit" onClick={onClose}>
            ← Выйти из режима готовки
          </button>
          <p className="cook-mode__hint">
            Экран не погаснет, пока открыта готовка
            {isLastStep ? ' · «Готово» запишет блюдо в дневник и вычтет продукты из запасов' : ''}
          </p>
        </footer>
      </div>
    </div>
  );
}
