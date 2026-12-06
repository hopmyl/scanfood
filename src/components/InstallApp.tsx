/**
 * Кнопка «Создать ярлык на рабочем столе» (PWA, запрос владельца 2026-12-06).
 *
 * Как работает:
 *  • Android/Desktop Chrome (и другие Chromium-браузеры) шлют событие
 *    beforeinstallprompt — перехватываем и по клику показываем системный
 *    диалог установки (диалог ставит ярлык на домашний экран / рабочий стол);
 *  • iOS Safari (аудитория СканРецепта в основном с iPhone) не даёт
 *    программный диалог — показываем инструкцию «Поделиться → На экран
 *    "Домой"» в 3 шага;
 *  • если приложение уже установлено (display-mode: standalone) — блок
 *    не показываем вовсе.
 *
 * Манифест: public/manifest.webmanifest (start_url/scope относительные —
 * работают и на апексе scanrecipe.ru, и на зеркале /scanfood/).
 */
import { useEffect, useState } from 'react';
import { MonitorDown, PlusSquare, Share2, X } from 'lucide-react';
import { ymGoal } from '../lib/analytics';

/** Событие Chrome: системный диалог установки */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

/** Запущено ли приложение как установленное (без адресной строки) */
function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
  if (window.matchMedia?.('(display-mode: minimal-ui)').matches) return true;
  // iOS Safari: navigator.standalone === true у установленного PWA
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone/iPad (iPadOS маскируется под Mac, но имеет touch) */
function isAppleHandheld(): boolean {
  if (typeof navigator === 'undefined') return false;
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const iPadOS13 = /Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
  return iOS || iPadOS13;
}

export default function InstallApp() {
  /** Перехваченный beforeinstallprompt (Chromium) — null, если браузер его не дал */
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [standalone, setStandalone] = useState(false);
  /** Инструкция для iOS открыта */
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    setStandalone(isStandalone());
    const onBip = (e: Event) => {
      e.preventDefault(); // не показываем системный баннер сами — только по кнопке
      setDeferred(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener('beforeinstallprompt', onBip);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBip);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  /** Уже стоит как приложение — не предлагаем */
  if (standalone || installed) return null;

  const onInstall = async () => {
    if (deferred) {
      ymGoal('pwa_install'); // цель: ярлык создан (добавить в Метрике при желании)
      try {
        await deferred.prompt();
        const { outcome } = await deferred.userChoice;
        if (outcome === 'accepted') setInstalled(true);
      } catch {
        /* пользователь закрыл диалог — предложим в следующий раз */
      }
      setDeferred(null);
    } else if (isAppleHandheld()) {
      setHelpOpen(true);
    }
  };

  /** Не Chromium-установка и не iOS — браузер не умеет ставить (Firefox и др.): молчим */
  if (!deferred && !isAppleHandheld()) return null;

  return (
    <>
      <section
        aria-label="Ярлык на рабочий стол"
        className="mb-4 rounded-2xl border border-line bg-card p-4 shadow-sm"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
              <MonitorDown size={15} className="text-accent" />
              СканРецепт как приложение
            </p>
            <p className="mt-0.5 text-xs text-ink-2">
              Создайте ярлык на рабочем столе — откроется сразу, как родное приложение.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onInstall()}
            className="shrink-0 rounded-full bg-accent px-3.5 py-2 text-[11px] font-bold text-on-accent transition-colors hover:bg-accent-strong"
          >
            Создать ярлык
          </button>
        </div>
      </section>

      {/* iOS: программного диалога нет — инструкция из трёх шагов */}
      {helpOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 pb-24 sm:items-center sm:pb-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Как создать ярлык на iPhone"
            className="w-full max-w-sm rounded-3xl border border-line bg-card p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-bold text-ink">Ярлык на iPhone — за 10 секунд</h3>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                aria-label="Закрыть"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-soft text-ink-2 transition-colors hover:text-ink"
              >
                <X size={15} />
              </button>
            </div>
            <ol className="mt-3 space-y-2.5">
              {[
                {
                  icon: Share2,
                  text: 'Нажмите кнопку «Поделиться» в Safari — квадратик со стрелкой вверх',
                },
                {
                  icon: PlusSquare,
                  text: 'Выберите «На экран "Домой"» (может быть в списке ниже)',
                },
                {
                  icon: MonitorDown,
                  text: 'Нажмите «Добавить» — иконка СканРецепт появится на рабочем столе',
                },
              ].map(({ icon: Icon, text }, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent-ink">
                    {i + 1}
                  </span>
                  <span className="flex items-start gap-2 pt-1 text-sm text-ink">
                    <Icon size={16} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
                    {text}
                  </span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-[11px] text-ink-3">
              Работает только в Safari — если открыли СканРецепт из другого браузера, скопируйте
              ссылку и откройте её в Safari.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
