import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Loader2, ShieldCheck } from 'lucide-react';
import { exchangeOAuthCode } from '../lib/auth-client';
import { useAuthStore } from '../store/useAuthStore';

/**
 * Финал входа через Яндекс (роут /auth/finish, этап 2 OAuth).
 *
 * Колбэк api/auth-yandex-callback.ts приводит браузер сюда с одноразовым
 * кодом (?code=…) или ошибкой (?error=…). Код меняем на сессию через
 * /api/auth-exchange, синхронизируем стор и ведём в Профиль. Код/ошибку
 * сразу чистим из адресной строки (history.replaceState) — они одноразовые
 * и не должны переживать обновление страницы.
 */

const ERROR_TEXT: Record<string, string> = {
  oauth_not_configured:
    'Вход через Яндекс ещё настраивается на сервере — пока войдите по email и паролю.',
  cancelled: 'Вход через Яндекс отменён — ничего не изменилось.',
  no_email:
    'Яндекс не передал email аккаунта — такой вход невозможен. Используйте email и пароль.',
  blocked: 'Аккаунт заблокирован — напишите нам, разберёмся.',
  bad_state: 'Вход не подтверждён: истекла метка безопасности. Начните заново.',
  signup_limit: 'С этого адреса сегодня уже создано несколько аккаунтов — попробуйте завтра.',
  yandex_error: 'Яндекс вернул ошибку — попробуйте ещё раз через минуту.',
  exchange_failed: 'Сервер не смог завершить вход — попробуйте ещё раз.',
  db_not_configured: 'Аккаунты ещё настраиваются на сервере — скоро заработает.',
  session_secret_not_set: 'Аккаунты ещё настраиваются на сервере — скоро заработает.',
  bad_code: 'Ссылка входа устарела — попробуйте войти заново.',
  user_not_found: 'Аккаунт не найден — попробуйте войти заново.',
  rate_limited: 'Слишком много попыток — подождите несколько минут.',
};

export default function AuthFinishScreen() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return; // StrictMode/перерисовки — обмен строго один раз
    startedRef.current = true;

    const q = new URLSearchParams(window.location.search);
    const err = q.get('error');
    const code = q.get('code');
    window.history.replaceState(null, '', '/auth/finish');

    if (err) {
      setError(ERROR_TEXT[err] ?? 'Вход через Яндекс не удался — попробуйте ещё раз.');
      return;
    }
    if (!code) {
      setError('Вход через Яндекс не завершён — начните заново.');
      return;
    }

    void (async () => {
      const res = await exchangeOAuthCode(code);
      if (res.ok) {
        await useAuthStore.getState().refresh(); // стор как после обычного входа
        navigate('/profile', { replace: true });
      } else {
        setError(res.error);
      }
    })();
  }, [navigate]);

  return (
    <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-2xl border border-line bg-card px-6 py-10 text-center shadow-sm">
      {error ? (
        <>
          <AlertCircle size={28} className="text-red-500" />
          <p className="mt-3 text-sm font-bold text-ink">Вход через Яндекс не завершён</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">{error}</p>
          <Link
            to="/profile"
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong"
          >
            Войти по email и паролю
          </Link>
          <Link to="/" className="mt-2 text-xs text-ink-3 underline-offset-2 hover:underline">
            На главную
          </Link>
        </>
      ) : (
        <>
          <Loader2 size={28} className="animate-spin text-accent" />
          <p className="mt-3 flex items-center gap-1.5 text-sm font-bold text-ink">
            <ShieldCheck size={15} className="text-accent" />
            Завершаем вход через Яндекс…
          </p>
          <p className="mt-1 text-xs text-ink-2">Это займёт пару секунд.</p>
        </>
      )}
    </div>
  );
}
