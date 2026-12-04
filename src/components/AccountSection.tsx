import { useEffect, useState } from 'react';
import { Crown, LogIn, LogOut, Mail, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { cn } from '../lib/utils';

/**
 * Блок «Аккаунт» в Профиле (этап 1): вход/регистрация по email+пароль,
 * тариф и остаток недельных сканов. Тарифы (сервер считает сам, окно Пн 00:00 МСК):
 *   Лайт — 1 скан/нед, PRO — 5/нед, Семья — 25/нед.
 * Пробный PRO (этап 1.1): при регистрации аккаунт неделю работает с лимитами
 * PRO — чтобы пользователь увидел все возможности до оформления подписки
 * (оплата — ЮKassa: карты, SberPay, T-Pay, СБП; подписка оформляется на /pro).
 *
 * Аудит 2026-12-04: кнопка «Войти через Яндекс» убрана — OAuth на сервере ещё
 * не настроен (api/auth-yandex-start отвечает error=oauth_not_configured).
 * Вернём вместе с настройкой OAuth; роут /auth/finish остаётся как фолбэк.
 * «Забыли пароль?» — рабочая мини-форма: собирает готовое письмо в почтовом
 * приложении (авто-рассылка появится вместе с SMTP-отправкой почты).
 */
export default function AccountSection() {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const quota = useAuthStore((s) => s.quota);
  const error = useAuthStore((s) => s.error);
  const init = useAuthStore((s) => s.init);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const logout = useAuthStore((s) => s.logout);
  const refresh = useAuthStore((s) => s.refresh);

  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  /** Панель «Забыли пароль?» (баг-репорт 2026-12-04 №4) — email для письма о сбросе */
  const [showForgot, setShowForgot] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');

  /** Готовое письмо о сбросе пароля: тема + текст, открывается в почтовом приложении */
  const forgotMailto = `mailto:support@scanrecipe.ru?subject=${encodeURIComponent(
    'Сброс пароля — СканРецепт',
  )}&body=${encodeURIComponent(
    `Здравствуйте!\nПрошу сбросить пароль для аккаунта ${forgotEmail.trim() || email.trim() || '(укажите ваш email)'}.\n`,
  )}`;

  // Проверяем сохранённый токен один раз при появлении блока
  useEffect(() => {
    if (useAuthStore.getState().status === 'idle') void init();
  }, [init]);

  const submit = async () => {
    if (busy || !email.trim() || !password) return;
    setBusy(true);
    if (tab === 'login') await login(email.trim(), password);
    else await register(email.trim(), password);
    setBusy(false);
    setPassword('');
  };

  const resetDate = quota?.resetsAt
    ? new Date(quota.resetsAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
    : null;

  const trial = quota?.trial ?? null;
  const trialEnd = trial
    ? new Date(trial.endsAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
    : null;

  return (
    <section aria-label="Аккаунт" className="mb-4 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <ShieldCheck size={15} className="text-accent" />
        Аккаунт СканРецепт
      </p>

      {status === 'authed' && user ? (
        <>
          <p className="mt-1 text-xs text-ink-2">
            {user.email}
            <span
              className={cn(
                'ml-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                quota?.plan === 'lite' ? 'bg-soft text-ink-2' : 'bg-pro/10 text-pro-ink',
              )}
            >
              <Crown size={10} className={cn(quota?.plan !== 'lite' && 'fill-current')} />
              {quota?.planLabel ?? 'Лайт'}
              {trial?.active && ' · пробный'}
            </span>
          </p>

          {/* Баннер пробного ПРО: активен / только что закончился */}
          {trial?.active ? (
            <p className="mt-2 rounded-xl bg-pro/10 px-3 py-2 text-[11px] leading-snug text-pro-ink">
              PRO открыт на неделю бесплатно — попробуйте всё. Активен до{' '}
              <b>{trialEnd}</b>
              {trial.daysLeft > 0 ? ` · осталось ${trial.daysLeft} дн.` : ' · последний день'}, дальше — тариф Лайт
              (1 скан/нед), PRO можно оформить отдельно.
            </p>
          ) : trial && !trial.active ? (
            <p className="mt-2 rounded-xl bg-soft px-3 py-2 text-[11px] leading-snug text-ink-2">
              Пробный PRO закончился {trialEnd ? `(${trialEnd})` : ''} — сейчас тариф Лайт. PRO с 5 сканами в неделю
              можно оформить отдельно.
            </p>
          ) : null}

          <div className="mt-3">
            <div className="flex items-center justify-between text-[11px] text-ink-2">
              <span>
                Сканов на этой неделе: <b className="text-ink">{quota?.used ?? 0}</b> из{' '}
                <b className="text-ink">{quota?.limit ?? '—'}</b>
              </span>
              {resetDate && <span>обновится {resetDate}</span>}
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-soft">
              <div
                className={cn('h-full rounded-full transition-all', quota?.left === 0 ? 'bg-red-500' : 'bg-accent')}
                style={{
                  width: `${Math.min(100, Math.round(((quota?.used ?? 0) / Math.max(1, quota?.limit ?? 1)) * 100))}%`,
                }}
              />
            </div>
            <p className="mt-1 text-[10px] leading-snug text-ink-3">
              Лимит действует на аккаунт на всех устройствах: Лайт — 1/нед, PRO — 5/нед, «Семья» — 25/нед.
              При регистрации — PRO на 7 дней бесплатно.
            </p>
          </div>

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-ink-2 transition-colors hover:bg-soft"
            >
              <RefreshCw size={12} />
              Обновить
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-ink-3 transition-colors hover:bg-red-500/10 hover:text-red-500"
            >
              <LogOut size={12} />
              Выйти
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Войдите, чтобы недельные лимиты сканов работали на всех устройствах.
            {tab === 'register' ? (
              <>
                {' '}
                <b className="text-pro-ink">Регистрация сразу даёт PRO на 7 дней бесплатно</b> — 5 сканов в неделю,
                чтобы попробовать всё до оформления подписки.
              </>
            ) : (
              <> Лайт — 1 скан/нед бесплатно; PRO и «Семья» — по подписке: карты, SberPay, T-Pay или СБП через ЮKassa.</>
            )}
          </p>

          {/* Табы Вход/Регистрация */}
          <div className="mt-3 flex rounded-xl bg-soft p-1">
            {(['login', 'register'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                aria-pressed={tab === t}
                className={cn(
                  'flex-1 rounded-lg py-1.5 text-xs font-semibold transition-colors',
                  tab === t ? 'bg-card text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
                )}
              >
                {t === 'login' ? 'Вход' : 'Регистрация'}
              </button>
            ))}
          </div>

          <div className="mt-2.5 space-y-2">
            <label className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 focus-within:border-accent">
              <Mail size={14} className="shrink-0 text-ink-3" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email"
                autoComplete="email"
                className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
              />
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 focus-within:border-accent">
              <LogIn size={14} className="shrink-0 text-ink-3" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void submit()}
                placeholder="пароль (от 8 символов, буквы и цифры)"
                autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
              />
            </label>
          </div>

          {/* Забыли пароль? (баг-репорт 2026-12-04 №4): рабочая мини-форма —
              подставляем email и открываем почтовое приложение с готовым письмом.
              Авто-сброс по ссылке появится вместе с SMTP-отправкой почты */}
          {tab === 'login' && (
            <div className="mt-2 text-right">
              <button
                type="button"
                onClick={() => setShowForgot((v) => !v)}
                aria-expanded={showForgot}
                className="text-[11px] font-medium text-ink-2 underline underline-offset-2 transition-colors hover:text-accent"
              >
                Забыли пароль?
              </button>
            </div>
          )}
          {showForgot && tab === 'login' && (
            <div className="mt-1 rounded-xl bg-soft px-3 py-2.5 text-[11px] leading-snug text-ink-2">
              <p>
                Укажите email аккаунта — откроем почтовое приложение с готовым письмом о сбросе.
              </p>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  type="email"
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (window.location.href = forgotMailto)}
                  placeholder="email аккаунта"
                  autoComplete="email"
                  className="w-full rounded-lg border border-line bg-card px-2.5 py-1.5 text-xs text-ink outline-none placeholder:text-ink-3 focus:border-accent"
                />
                <a
                  href={forgotMailto}
                  className="shrink-0 self-center rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90"
                >
                  Составить письмо
                </a>
              </div>
              <p className="mt-1.5">
                Отправьте письмо с адреса своего аккаунта — пришлём ссылку для сброса пароля.
                После входа пароль меняется в Профиле, раздел «Личный кабинет».
              </p>
            </div>
          )}

          {error && <p className="mt-2 text-[11px] font-medium text-red-500">{error}</p>}

          <button
            type="button"
            disabled={busy || status === 'loading'}
            onClick={() => void submit()}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-accent py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong disabled:opacity-50"
          >
            <UserPlus size={14} />
            {busy || status === 'loading'
              ? 'Секунду…'
              : tab === 'login'
                ? 'Войти'
                : 'Создать аккаунт — PRO на 7 дней бесплатно'}
          </button>
        </>
      )}
    </section>
  );
}
