import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  Check,
  ChevronDown,
  Copy,
  Crown,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import {
  accountAction,
  fetchCabinet,
  type CabinetData,
  type NotifSettings,
} from '../lib/auth-client';
import { useAuthStore } from '../store/useAuthStore';
import { cn } from '../lib/utils';

/**
 * Личный кабинет (этап 3): «Семья», «Уведомления», «Безопасность».
 * Рендерится в Профиле только для вошедших (см. ProfileScreen).
 *   — Семья: тариф PRO Семья → владелец приглашает кодом (до 4 участников);
 *     остальные могут вступить по коду или посмотреть тариф.
 *   — Уведомления: выбор тем писем, хранится на сервере (users.notif_settings);
 *     сама рассылка включается вместе с оплатой подписки (ЮKassa, этап 2).
 *   — Безопасность: смена пароля (email-аккаунты) и удаление аккаунта (152-ФЗ).
 */

/** Тумблер в стиле приложения */
function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-10 shrink-0 rounded-full transition-colors',
        checked ? 'bg-accent' : 'bg-line',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all',
          checked ? 'left-[18px]' : 'left-0.5',
        )}
      />
    </button>
  );
}

const ruDate = (iso: string): string =>
  iso
    ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
    : '';

/** Дата с годом — для сроков подписки (до года вперёд) */
const ruDateFull = (iso: string | null): string =>
  iso
    ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
    : '';

export default function CabinetSection() {
  const status = useAuthStore((s) => s.status);
  const [data, setData] = useState<CabinetData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchCabinet();
    if (!res) setError('кабинет недоступен — проверьте связь');
    else if ('error' in res) setError(res.error);
    else setData(res.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (status === 'authed') void load();
  }, [status, load]);

  if (status !== 'authed') return null;

  return (
    <section aria-label="Личный кабинет" className="mb-4">
      <h2 className="mb-2 text-sm font-bold text-ink">Личный кабинет</h2>

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-line bg-card p-5 text-sm text-ink-3 shadow-sm">
          <Loader2 size={16} className="animate-spin" />
          Загружаем кабинет…
        </div>
      ) : error && !data ? (
        <div className="rounded-2xl border border-line bg-card p-4 text-sm text-ink-2 shadow-sm">
          {error}
          <button
            type="button"
            onClick={() => void load()}
            className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-ink-2 transition-colors hover:bg-soft"
          >
            <RefreshCw size={12} />
            Обновить
          </button>
        </div>
      ) : data ? (
        <>
          <SubscriptionCard data={data} />
          <FamilyCard data={data} reload={load} />
          <NotifCard data={data} />
          <SecurityCard data={data} />
        </>
      ) : null}
    </section>
  );
}

/* ==================== Подписка (этап 2, ЮKassa) ==================== */

function SubscriptionCard({ data }: { data: CabinetData }) {
  const q = data.quota;
  const paidActive = q.paidUntil ? new Date(q.paidUntil).getTime() > Date.now() : false;
  const trial = q.trial;
  return (
    <div className="mb-3 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <Crown size={15} className={cn(paidActive ? 'fill-current text-pro' : 'text-ink-3')} />
        Подписка
      </p>
      {paidActive ? (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Тариф <span className="font-semibold text-ink">{q.planLabel}</span> — действует до{' '}
            <span className="font-semibold text-ink">{ruDateFull(q.paidUntil)}</span>. Лимиты
            сканов обновляются каждый понедельник.
          </p>
          <Link
            to="/pro"
            className="mt-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-pro py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
          >
            <Crown size={14} className="fill-current" />
            Продлить или сменить тариф
          </Link>
        </>
      ) : trial?.active ? (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Пробный PRO — осталось{' '}
            <span className="font-semibold text-ink">{trial.daysLeft} дн.</span> Дальше — Лайт:
            1 скан в неделю.
          </p>
          <Link
            to="/pro"
            className="mt-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-pro py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
          >
            <Crown size={14} className="fill-current" />
            Оформить PRO — от 199 ₽/мес
          </Link>
        </>
      ) : (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Тариф Лайт: 1 скан камеры в неделю, штрих-коды без лимита. PRO — 5 сканов, скан чека
            и КБЖУ без размытия.
          </p>
          <Link
            to="/pro"
            className="mt-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-pro py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
          >
            <Crown size={14} className="fill-current" />
            Оформить PRO — от 199 ₽/мес
          </Link>
        </>
      )}
    </div>
  );
}

/* ==================== Семья ==================== */

function FamilyCard({ data, reload }: { data: CabinetData; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const family = data.family;

  const act = async (body: Record<string, unknown>, okText: string) => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const res = await accountAction(body);
    setBusy(false);
    if (res.ok) {
      setMsg(okText);
      await reload();
    } else {
      setMsg(res.error ?? 'не получилось');
    }
  };

  const invite = async () => act({ action: 'family-invite' }, 'Код готов — передайте его участнику');
  const removeMember = async (userId: string) =>
    act({ action: 'family-remove', userId }, 'Участник удалён из семьи');
  const leave = async () => act({ action: 'family-leave' }, 'Вы вышли из семьи');

  const copyCode = async () => {
    if (!family.invite) return;
    try {
      await navigator.clipboard.writeText(family.invite.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard недоступен — код и так виден текстом */
    }
  };

  return (
    <div className="mb-3 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <Users size={15} className="text-accent" />
        Семья
      </p>

      {family.role === 'owner' ? (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Вы владелец подписки PRO Семья (до {ruDateFull(data.quota.paidUntil)}). Пригласите до{' '}
            {family.max} участников — код одноразовый и действует 7 дней.
          </p>
          <ul className="mt-2.5 space-y-1.5">
            {family.members.length === 0 && (
              <li className="rounded-xl bg-soft px-3 py-2 text-xs text-ink-3">
                Пока только вы — пригласите первого участника
              </li>
            )}
            {family.members.map((m) => (
              <li
                key={m.userId || m.email}
                className="flex items-center justify-between gap-2 rounded-xl bg-soft px-3 py-2 text-xs"
              >
                <span className="min-w-0 flex-1 truncate text-ink">
                  {m.email}
                  <span className="ml-2 text-[10px] text-ink-3">с {ruDate(m.joinedAt)}</span>
                </span>
                <button
                  type="button"
                  disabled={busy || !m.userId}
                  onClick={() => void removeMember(m.userId)}
                  aria-label={`Удалить участника ${m.email}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-2 py-1 text-[10px] font-medium text-ink-3 transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
                >
                  <UserMinus size={11} />
                  Удалить
                </button>
              </li>
            ))}
          </ul>
          {family.invite ? (
            <div className="mt-2.5 rounded-xl border border-dashed border-line bg-soft px-3 py-2.5">
              <p className="text-[10px] uppercase tracking-wide text-ink-3">
                Код приглашения · до {ruDate(family.invite.expiresAt)}
              </p>
              <p className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 select-all truncate font-mono text-sm font-semibold text-ink">
                  {family.invite.code}
                </code>
                <button
                  type="button"
                  onClick={() => void copyCode()}
                  aria-label="Скопировать код"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[11px] font-medium text-ink-2 transition-colors hover:bg-card"
                >
                  {copied ? <Check size={12} className="text-good" /> : <Copy size={12} />}
                  {copied ? 'Скопировано' : 'Копировать'}
                </button>
              </p>
            </div>
          ) : null}
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || family.members.length >= family.max}
              onClick={() => void invite()}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent transition-opacity hover:bg-accent-strong disabled:opacity-50"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
              {family.invite ? 'Новый код' : 'Пригласить участника'}
            </button>
          </div>
          {family.members.length >= family.max && (
            <p className="mt-1.5 text-[10px] text-ink-3">
              Семья заполнена ({family.max} из {family.max}) — чтобы добавить нового, удалите кого-то из участников
            </p>
          )}
          <p className="mt-2 text-[10px] leading-snug text-ink-3">
            Участник вводит код в разделе «Семья» своего профиля; код одноразовый.
          </p>
        </>
      ) : family.role === 'member' ? (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Вы участник семьи — всего с вами {family.members.length + 1}{' '}
            {family.members.length + 1 === 1 ? 'человек' : family.members.length + 1 < 5 ? 'человека' : 'человек'}.
          </p>
          <ul className="mt-2.5 space-y-1.5">
            {family.members.map((m) => (
              <li key={m.email} className="rounded-xl bg-soft px-3 py-2 text-xs text-ink">
                {m.email}
              </li>
            ))}
          </ul>
          <button
            type="button"
            disabled={busy}
            onClick={() => void leave()}
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-ink-3 transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
          >
            <UserMinus size={12} />
            Выйти из семьи
          </button>
        </>
      ) : (
        <>
          <p className="mt-1 text-xs text-ink-2">
            Общий доступ для всей семьи: до {family.max} участников, общая Кладовая, синхронный
            список покупок и 25 сканов в неделю.
          </p>
          <Link
            to="/pro"
            className="mt-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-pro py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
          >
            <Crown size={14} className="fill-current" />
            Тариф Семья — 890 ₽/мес (8 900 ₽/год)
          </Link>
          <JoinBlock reload={reload} />
        </>
      )}

      {msg && <p className="mt-2 text-[11px] font-medium text-ink-2">{msg}</p>}
    </div>
  );
}

/** Вступление в семью по коду — для тех, кого пригласили */
function JoinBlock({ reload }: { reload: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const join = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    setMsg(null);
    const res = await accountAction({ action: 'family-join', code: code.trim() });
    setBusy(false);
    if (res.ok) {
      setCode('');
      setMsg('Вы в семье!');
      await reload();
    } else {
      setMsg(res.error ?? 'не получилось');
    }
  };

  return (
    <div className="mt-3 border-t border-line pt-3">
      <p className="text-xs text-ink-2">Вас пригласили в семью?</p>
      <div className="mt-1.5 flex gap-2">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void join()}
          placeholder="код приглашения"
          aria-label="Код приглашения"
          className="w-full min-w-0 rounded-xl border border-line bg-transparent px-3 py-2 font-mono text-sm text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent"
        />
        <button
          type="button"
          disabled={busy || !code.trim()}
          onClick={() => void join()}
          className="shrink-0 rounded-xl bg-soft px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:text-accent disabled:opacity-50"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : 'Вступить'}
        </button>
      </div>
      {msg && <p className="mt-1.5 text-[11px] font-medium text-ink-2">{msg}</p>}
    </div>
  );
}

/* ==================== Уведомления ==================== */

const NOTIF_ROWS: Array<{ key: keyof NotifSettings; label: string; hint: string }> = [
  { key: 'pantry', label: 'Запасы', hint: 'что скоро испортится и чем приготовить' },
  { key: 'shopping', label: 'Список покупок', hint: 'изменения и напоминания о списке' },
  { key: 'pro', label: 'Подписка', hint: 'статус тарифа и важные новости сервиса' },
];

function NotifCard({ data }: { data: CabinetData }) {
  const [notif, setNotif] = useState<NotifSettings>(data.notif);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const toggle = async (key: keyof NotifSettings, value: boolean) => {
    const prev = notif;
    setNotif({ ...notif, [key]: value });
    setBusy(true);
    const res = await accountAction({ action: 'notif', settings: { ...notif, [key]: value } });
    setBusy(false);
    if (res.ok) {
      setMsg('Сохранено');
      setTimeout(() => setMsg(null), 1500);
    } else {
      setNotif(prev);
      setMsg(res.error ?? 'не сохранилось');
    }
  };

  return (
    <div className="mb-3 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <Bell size={15} className="text-accent" />
        Уведомления
      </p>
      <ul className="mt-2.5 space-y-2">
        {NOTIF_ROWS.map(({ key, label, hint }) => (
          <li key={key} className="flex items-center justify-between gap-3 rounded-xl bg-soft px-3 py-2">
            <span className="min-w-0">
              <span className="block text-xs font-medium text-ink">{label}</span>
              <span className="block text-[10px] leading-snug text-ink-3">{hint}</span>
            </span>
            <Switch checked={notif[key]} onChange={(v) => void toggle(key, v)} label={label} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] leading-snug text-ink-3">
        Письма приходят на ваш email. Рассылка включается вместе с запуском оплаты подписки —
        выбор уже сохраняется на сервере.
      </p>
      {busy && <p className="mt-1 text-[10px] text-ink-3">Сохраняем…</p>}
      {msg && !busy && <p className="mt-1 text-[10px] text-ink-2">{msg}</p>}
    </div>
  );
}

/* ==================== Безопасность ==================== */

function SecurityCard({ data }: { data: CabinetData }) {
  const isEmail = data.user.provider === 'email';
  const logout = useAuthStore((s) => s.logout);
  const [pwOpen, setPwOpen] = useState(false);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [rep, setRep] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [delOpen, setDelOpen] = useState(false);
  const [delPass, setDelPass] = useState('');
  const [delConfirm, setDelConfirm] = useState(false);

  const changePassword = async () => {
    if (busy) return;
    if (!cur || !next) return setMsg('заполните оба поля');
    if (next !== rep) return setMsg('новые пароли не совпадают');
    setBusy(true);
    setMsg(null);
    const res = await accountAction({ action: 'password-change', currentPassword: cur, newPassword: next });
    setBusy(false);
    if (res.ok) {
      setMsg('Пароль изменён');
      setCur('');
      setNext('');
      setRep('');
      setTimeout(() => {
        setMsg(null);
        setPwOpen(false);
      }, 1500);
    } else {
      setMsg(res.error ?? 'не получилось');
    }
  };

  const deleteAccount = async () => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const res = await accountAction(
      isEmail
        ? { action: 'delete', password: delPass }
        : { action: 'delete', confirm: true },
    );
    setBusy(false);
    if (res.ok) {
      logout(); // токен и профиль сброшены; данные на сервере удалены
    } else {
      setMsg(res.error ?? 'не получилось');
    }
  };

  return (
    <div className="rounded-2xl border border-line bg-card p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <ShieldAlert size={15} className="text-accent" />
        Безопасность
      </p>

      {isEmail ? (
        <>
          <button
            type="button"
            onClick={() => setPwOpen(!pwOpen)}
            aria-expanded={pwOpen}
            className="mt-2.5 flex w-full items-center justify-between rounded-xl bg-soft px-3 py-2.5 text-xs font-medium text-ink transition-colors hover:bg-line/60"
          >
            Сменить пароль
            <ChevronDown size={14} className={cn('text-ink-3 transition-transform', pwOpen && 'rotate-180')} />
          </button>
          {pwOpen && (
            <div className="mt-2 space-y-2">
              <input
                type="password"
                value={cur}
                onChange={(e) => setCur(e.target.value)}
                placeholder="текущий пароль"
                autoComplete="current-password"
                className="w-full rounded-xl border border-line bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
              />
              <input
                type="password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                placeholder="новый пароль (от 8 символов, буквы и цифры)"
                autoComplete="new-password"
                className="w-full rounded-xl border border-line bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
              />
              <input
                type="password"
                value={rep}
                onChange={(e) => setRep(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void changePassword()}
                placeholder="новый пароль ещё раз"
                autoComplete="new-password"
                className="w-full rounded-xl border border-line bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
              />
              <button
                type="button"
                disabled={busy || !cur || !next || !rep}
                onClick={() => void changePassword()}
                className="w-full rounded-xl bg-accent py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:bg-accent-strong disabled:opacity-50"
              >
                {busy ? <Loader2 size={14} className="mx-auto animate-spin" /> : 'Сохранить пароль'}
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="mt-2 text-xs text-ink-2">
          Вход через Яндекс — пароль не нужен, вы всегда входите через аккаунт Яндекса.
        </p>
      )}

      {/* Опасная зона: удаление аккаунта (право по 152-ФЗ, см. Политику) */}
      <button
        type="button"
        onClick={() => setDelOpen(!delOpen)}
        aria-expanded={delOpen}
        className={cn(
          'mt-2.5 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-xs font-medium transition-colors',
          delOpen ? 'bg-red-500/10 text-red-500' : 'bg-soft text-ink-2 hover:bg-red-500/10 hover:text-red-500',
        )}
      >
        <span className="flex items-center gap-1.5">
          <Trash2 size={13} />
          Удалить аккаунт
        </span>
        <ChevronDown size={14} className={cn('transition-transform', delOpen && 'rotate-180')} />
      </button>
      {delOpen && (
        <div className="mt-2 rounded-xl border border-red-500/30 bg-red-500/5 p-3">
          <p className="text-[11px] leading-snug text-ink-2">
            Будут удалены аккаунт, история сканов и все данные кабинета. Рецепты, запасы и списки
            на этом устройстве тоже пропадут — это необратимо.
          </p>
          {isEmail && (
            <input
              type="password"
              value={delPass}
              onChange={(e) => setDelPass(e.target.value)}
              placeholder="введите пароль для подтверждения"
              autoComplete="current-password"
              className="mt-2 w-full rounded-xl border border-line bg-transparent px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-red-500"
            />
          )}
          <label className="mt-2 flex items-start gap-2 text-[11px] leading-snug text-ink-2">
            <input
              type="checkbox"
              checked={delConfirm}
              onChange={(e) => setDelConfirm(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-red-500"
            />
            Я понимаю, что удаление необратимо
          </label>
          <button
            type="button"
            disabled={busy || !delConfirm || (isEmail && !delPass)}
            onClick={() => void deleteAccount()}
            className="mt-2 w-full rounded-xl bg-red-500 py-2.5 text-sm font-semibold text-white transition-opacity hover:bg-red-600 disabled:opacity-50"
          >
            {busy ? <Loader2 size={14} className="mx-auto animate-spin" /> : 'Удалить навсегда'}
          </button>
        </div>
      )}

      {msg && <p className="mt-2 text-[11px] font-medium text-ink-2">{msg}</p>}
    </div>
  );
}
