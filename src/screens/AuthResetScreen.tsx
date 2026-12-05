import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { resetPassword } from '../lib/auth-client';

/**
 * Экран установки нового пароля (роут /auth/reset, баг-репорт 2026-12-05 №3).
 *
 * Пользователь приходит по ссылке из письма: /auth/reset?token=… — токен
 * одноразовый (HMAC-подпись от {uid, exp, хеш текущего пароля}, 1 час).
 * Вводим новый пароль дважды, POST /api/auth action=reset_confirm.
 * Правила пароля как при регистрации: от 8 символов, буквы и цифры.
 */

/** Совпадает с validatePassword на сервере: ≥8 символов, есть буква и цифра */
function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return 'Пароль должен быть не короче 8 символов';
  if (!/[a-zA-Zа-яА-ЯёЁ]/.test(pw) || !/\d/.test(pw)) return 'Пароль должен содержать буквы и цифры';
  return null;
}

export default function AuthResetScreen() {
  const navigate = useNavigate();
  const token = new URLSearchParams(window.location.search).get('token') ?? '';

  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const noToken = token.trim() === '';
  const problem = pw === '' ? null : passwordProblem(pw);
  const mismatch = pw2 !== '' && pw2 !== pw;

  const submit = async () => {
    if (busy || noToken) return;
    const p = passwordProblem(pw);
    if (p) return setError(p);
    if (pw2 !== pw) return setError('Пароли не совпадают');
    setBusy(true);
    setError(null);
    const res = await resetPassword(token.trim(), pw);
    setBusy(false);
    if (res.ok) {
      setDone(true);
    } else {
      setError(res.error ?? 'Не получилось, попробуйте ещё раз');
    }
  };

  return (
    <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-2xl border border-line bg-card px-6 py-10 text-center shadow-sm">
      {noToken ? (
        <>
          <AlertCircle size={28} className="text-red-500" />
          <p className="mt-3 text-sm font-bold text-ink">Ссылка неполная</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            В ссылке нет кода сброса — откройте письмо и перейдите по ссылке целиком.
          </p>
          <Link
            to="/profile"
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong"
          >
            К входу в аккаунт
          </Link>
        </>
      ) : done ? (
        <>
          <CheckCircle2 size={28} className="text-good" />
          <p className="mt-3 text-sm font-bold text-ink">Пароль изменён</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            Теперь войдите с новым паролем — на всех устройствах работает тот же аккаунт.
          </p>
          <button
            type="button"
            onClick={() => navigate('/profile', { replace: true })}
            className="mt-5 inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong"
          >
            <ShieldCheck size={15} />
            Войти с новым паролем
          </button>
        </>
      ) : (
        <>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <KeyRound size={24} />
          </span>
          <p className="mt-3 text-sm font-bold text-ink">Новый пароль</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            Придумайте пароль от 8 символов — буквы и цифры. Текущие сессии останутся активными.
          </p>

          <div className="mt-4 w-full space-y-2">
            <input
              type="password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder="новый пароль"
              autoComplete="new-password"
              className="w-full rounded-xl border border-line bg-app px-3.5 py-2.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
            />
            {problem && <p className="text-left text-[11px] font-medium text-red-500">{problem}</p>}
            <input
              type="password"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void submit()}
              placeholder="повторите новый пароль"
              autoComplete="new-password"
              className="w-full rounded-xl border border-line bg-app px-3.5 py-2.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
            />
            {mismatch && (
              <p className="text-left text-[11px] font-medium text-red-500">Пароли не совпадают</p>
            )}
          </div>

          {error && <p className="mt-3 text-[11px] font-medium text-red-500">{error}</p>}

          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || pw === '' || pw2 !== pw || problem !== null}
            className="mt-4 w-full rounded-xl bg-accent py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong disabled:opacity-50"
          >
            {busy ? 'Сохраняем…' : 'Сохранить новый пароль'}
          </button>
          <Link to="/" className="mt-3 text-xs text-ink-3 underline-offset-2 hover:underline">
            На главную
          </Link>
        </>
      )}
    </div>
  );
}
