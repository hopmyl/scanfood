import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import {
  Barcode as BarcodeIcon,
  Camera,
  CameraOff,
  Check,
  CookingPot,
  ImagePlus,
  Package,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  ScanBarcode,
  ScanLine,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import { FRIDGE_PRODUCTS, SCAN_POOL } from '../data/dishes';
import { canonicalProduct, emojiFor, matchDishes, useFreshPantry, type MatchResult } from '../lib/match';
import DishCard from '../components/DishCard';
import SiteHeader from '../components/SiteHeader';
import { useAppStore } from '../store/useAppStore';
import { useAuthStore } from '../store/useAuthStore';
import { cn, pluralRu } from '../lib/utils';
import { looksLikeProviderDump, SCAN_OUTAGE_DETAIL, scanProducts, scanReceipt } from '../lib/scan-client';
import { LITE_RECEIPT_SCANS_PER_WEEK, receiptScansUsed, rememberReceiptUsage } from '../lib/receipt-quota';
import { ymGoal } from '../lib/analytics';

type Phase = 'idle' | 'scanning' | 'result';
type ScanMode = 'products' | 'barcode' | 'receipt';
type CamState = 'starting' | 'on' | 'denied';
/** Ступень зума как в системной камере: 1x / 2x / 3x */
type ZoomLevel = 1 | 2 | 3;

/** Чип зума: целые — «1×», дробные — с десятичной запятой («0,6×») */
const fmtZoom = (f: number): string =>
  `${Number.isInteger(f) ? f : f.toFixed(1).replace('.', ',')}×`;
/** Уверенность распознавания: high — точно, medium — возможно */
type Confidence = 'high' | 'medium';
/** Продукт из распознавания: имя + уверенность + отметка пользователя */
interface ScanItem {
  name: string;
  confidence: Confidence;
  /** зелёные отмечены по умолчанию, жёлтые — нет */
  checked: boolean;
}
/** Причина неудачи распознавания: null — нет ошибки; 'quota' — исчерпана недельная квота тарифа */
type ScanFail = null | 'generic' | 'noprovider' | 'quota';

/**
 * Заголовок ошибки распознавания. Отдельный текст для перегрузки сервиса
 * (429/лимит квоты ИИ): совет «при другом освещении» тут вводил бы в заблуждение.
 */
function failHeadline(fail: ScanFail, detail: string | null): string {
  if (fail === 'noprovider') {
    return 'Распознавание фото ещё не подключено. Штрих-коды уже работают — попробуйте их.';
  }
  if (detail && detail.includes('перегружен')) {
    return 'Сервис распознавания сейчас занят — попробуйте ещё раз через минуту.';
  }
  if (detail === SCAN_OUTAGE_DETAIL || looksLikeProviderDump(detail) || (detail && /временно недоступн/i.test(detail))) {
    return SCAN_OUTAGE_DETAIL;
  }
  return 'Не получилось распознать фото. Попробуйте ещё раз при другом освещении.';
}

/** На экране не показываем сырой JSON провайдера и не дублируем уже сказанную фразу. */
function failReasonLine(detail: string | null): string | null {
  if (!detail || detail.includes('перегружен')) return null;
  if (detail === SCAN_OUTAGE_DETAIL || looksLikeProviderDump(detail) || /временно недоступн/i.test(detail)) {
    return null;
  }
  return detail;
}
type ProductState =
  | { kind: 'idle' }
  | { kind: 'loading'; code: string }
  | { kind: 'found'; code: string; product: BarcodeProduct }
  | { kind: 'notfound'; code: string }
  | { kind: 'error'; code: string };

interface BarcodeProduct {
  barcode: string;
  name: string;
  brands: string;
  image: string | null;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  ingredientsText: string;
}

function pickRandom<T>(arr: T[], n: number): T[] {
  const copy = [...arr];
  const out: T[] = [];
  while (out.length < n && copy.length > 0) {
    out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
  }
  return out;
}

// --- Автоподбор самой широкой задней камеры ---
// Часть телефонов (в т.ч. realme и др.) по умолчанию включает телеобъектив
// или «склеенный» блок, у которого минимальный зум 2-2.5x: чип «1x» врёт,
// холодильник вблизи не снять. Перебираем задние камеры и ищем самую широкую.

/** Кеш самой широкой задней камеры — зондирование один раз за сессию */
const WIDE_CAM_KEY = 'skanrecept-wide-cam';

/** Соотношение сторон видоискателя 3:4 — под него кропается снимок в frameToDataUrl */
const VIEWFINDER_AR = 3 / 4;

/** Мин зум трека или null, если зум не поддерживается */
function trackZoomMin(track: MediaStreamTrack | null | undefined): number | null {
  if (!track || typeof track.getCapabilities !== 'function') return null;
  try {
    const caps = track.getCapabilities() as unknown as { zoom?: { min?: number; max?: number } };
    if (caps.zoom && typeof caps.zoom.min === 'number') return caps.zoom.min;
  } catch {
    /* некоторые движки кидают на getCapabilities — считаем, что зума нет */
  }
  return null;
}

/** Быстро открыть камеру по id, узнать её минимальный зум и сразу закрыть */
async function probeZoomMin(deviceId: string, timeoutMs = 2500): Promise<number | null> {
  let stream: MediaStream | null = null;
  const stop = () => stream?.getTracks().forEach((t) => t.stop());
  const gump = navigator.mediaDevices
    .getUserMedia({ video: { deviceId: { exact: deviceId } }, audio: false })
    .then((s) => {
      stream = s;
      return s;
    });
  try {
    const s = await Promise.race([
      gump,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('probe timeout')), timeoutMs),
      ),
    ]);
    const track = s.getVideoTracks()[0] ?? null;
    // Страховка: вдруг попали на фронталку — её в подбор не берём
    if (track?.getSettings?.().facingMode === 'user') {
      stop();
      return null;
    }
    const min = trackZoomMin(track);
    stop();
    return min;
  } catch {
    // Таймаут: getUserMedia может разрешиться позже — гасим камеру тогда,
    // иначе на медленном телефоне она останется включённой
    void gump.then(stop).catch(stop);
    return null;
  }
}

/**
 * Перебираем «задние» камеры по подписи и ищем самую широкую (min zoom).
 * На десктопе (нет «задних» подписей) и iOS (нет getCapabilities) — no-op.
 */
async function findWidestBackCamera(
  currentDeviceId: string | null,
): Promise<{ deviceId: string; min: number } | null> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const isFront = (label: string) => /front|фронт|передн|user|face/i.test(label);
    const backs = devices
      .filter((d) => d.kind === 'videoinput' && d.label && !isFront(d.label))
      .slice(0, 6);
    if (backs.length === 0) return null;
    let best: { deviceId: string; min: number } | null = null;
    for (const d of backs) {
      if (currentDeviceId && d.deviceId === currentDeviceId) continue;
      const min = await probeZoomMin(d.deviceId);
      if (min !== null && min < (best?.min ?? Infinity)) best = { deviceId: d.deviceId, min };
      if (best && best.min <= 0.71) break; // ультраширик найден — хватит
    }
    return best;
  } catch {
    return null;
  }
}

/** Приводим распознанную строку к каноническому продукту справочника */
function mapToCanonical(raw: string): string {
  const n = raw.toLowerCase();
  for (const p of FRIDGE_PRODUCTS) {
    if (p.keys.some((k) => n.includes(k))) return p.name;
  }
  return raw;
}

/** Позиция чека → продукт справочника; общие категории оставляем как есть */
function mapReceiptItem(raw: string): string {
  const canonical = canonicalProduct(raw);
  if (canonical && canonical !== 'Соусы и заправки') return canonical;
  const name = raw.trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Снимок кадра видео в JPEG-датаURL — СТРОГО то, что видит пользователь:
 * сначала кроп под видоискатель 3:4 (object-cover), затем цифровой зум
 * (центральный кроп), затем уменьшение до 1024px. Без этого превью и
 * снимок расходились: пользователь наводил на продукты, а на сервер
 * уходил весь широкий кадр — продукты становились мелкими.
 */
function frameToDataUrl(video: HTMLVideoElement, digitalZoom: number): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const zoom = Math.max(1, digitalZoom);
  // 1) Кроп под видоискатель
  let sw = video.videoWidth;
  let sh = video.videoHeight;
  const streamAR = sw / sh;
  if (streamAR > VIEWFINDER_AR) {
    sw = sh * VIEWFINDER_AR; // альбомный поток — режем бока
  } else if (streamAR < VIEWFINDER_AR) {
    sh = sw / VIEWFINDER_AR; // более вертикальный поток — режем верх/низ
  }
  // 2) Цифровой зум — центральный кроп поверх видоискателя
  sw /= zoom;
  sh /= zoom;
  const sx = (video.videoWidth - sw) / 2;
  const sy = (video.videoHeight - sh) / 2;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1024 / Math.max(sw, sh));
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}

/** Файл из галереи → уменьшенный JPEG-датаURL (с учётом EXIF-поворота) */
async function fileToDataUrl(file: File, maxSide = 1024): Promise<string> {
  // createImageBitmap уважает EXIF-поворот — фото с телефона часто повёрнуты,
  // и без этого блюда распознаются «лёжа на боку»
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas');
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      return canvas.toDataURL('image/jpeg', 0.82);
    } catch {
      /* фолбэк ниже — через Image */
    }
  }
  return new Promise((resolve, reject) => {
    const drawAndResolve = (
      source: ImageBitmap | HTMLImageElement,
      w: number,
      h: number,
      cleanup: () => void,
    ) => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, maxSide / Math.max(w, h));
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        cleanup();
        reject(new Error('canvas'));
        return;
      }
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      cleanup();
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };

    // createImageBitmap({ imageOrientation: 'from-image' }) уважает EXIF —
    // фото с телефона не окажется вверх ногами на сервере
    const modern = () =>
      createImageBitmap(file, { imageOrientation: 'from-image' })
        .then((bmp) =>
          drawAndResolve(bmp, bmp.width, bmp.height, () => {
            bmp.close();
          }),
        )
        .catch(() => legacy());

    const legacy = () => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () =>
        drawAndResolve(img, img.width, img.height, () => URL.revokeObjectURL(url));
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image decode'));
      };
      img.src = url;
    };

    if (typeof createImageBitmap === 'function') modern();
    else legacy();
  });
}

export default function ScanScreen() {
  const isPro = useAppStore((s) => s.userProfile.isPro);
  const countScan = useAppStore((s) => s.countScan);
  const addToPantry = useAppStore((s) => s.addToPantry);
  const addToShoppingList = useAppStore((s) => s.addToShoppingList);
  const pantry = useFreshPantry();

  // Этап 1.2: квоту ведёт сервер — статус, тариф и остаток гостя отсюда
  const authStatus = useAuthStore((s) => s.status);
  const authUser = useAuthStore((s) => s.user);
  const authQuota = useAuthStore((s) => s.quota);
  const anonQuota = useAuthStore((s) => s.anonQuota);
  const setAnonQuota = useAuthStore((s) => s.setAnonQuota);
  const refreshAuth = useAuthStore((s) => s.refresh);
  const initAuth = useAuthStore((s) => s.init);
  const isAuthed = authStatus === 'authed';

  // Скан открывают напрямую: без init вошедший пользователь выглядел бы гостем
  useEffect(() => {
    if (useAuthStore.getState().status === 'idle') void initAuth();
  }, [initAuth]);

  const [mode, setMode] = useState<ScanMode>('products');
  /** Сессия barcode-сканера: инкремент = перезапуск чтения кода
   *  (после «Сканировать другой» или автоперезапуска после ошибки) */
  const [barcodeSession, setBarcodeSession] = useState(0);
  /** Последний прочитанный код + время — защита от повторного чтения того же кода */
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [phase, setPhase] = useState<Phase>('idle');
  const [camState, setCamState] = useState<CamState>('starting');
  /** Распознанные продукты с уверенностью и отметками */
  const [items, setItems] = useState<ScanItem[]>([]);
  /** Имя продукта, который сейчас переименовывают */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [isDemo, setIsDemo] = useState(false);
  /** Счётчик, чтобы перечитать недельный лимит чека после скана */
  const [receiptTick, setReceiptTick] = useState(0);
  /** Вкладка, к которой относятся текущие фаза, результат и ошибка */
  const [scanOwner, setScanOwner] = useState<'products' | 'receipt'>('products');
  const [match, setMatch] = useState<MatchResult | null>(null);
  const [savedToPantry, setSavedToPantry] = useState(false);
  const [addedNames, setAddedNames] = useState<string[]>([]);
  const [scanFailed, setScanFailed] = useState<ScanFail>(null);
  /** Детали ошибки от сервера (например, «на фото не найдено продуктов») */
  const [scanDetail, setScanDetail] = useState<string | null>(null);
  /** Квитанция исчерпания недельной квоты тарифа (серверный ответ 429 quota) */
  const [quotaFail, setQuotaFail] = useState<{
    planLabel: string;
    limit: number;
    resetsAt: string;
    trialActive: boolean;
    /** true — квоту исчерпал гость (нет аккаунта) — зовём регистрироваться */
    anon: boolean;
  } | null>(null);
  /** Реальный аспект потока камеры — видоискатель подстраивается, ничего не обрезая */
  const [streamAR, setStreamAR] = useState<number | null>(null);
  /**
   * Способ съёмки. По умолчанию — системная камера (input capture=environment):
   * нативное приложение камеры с честным зумом 1×, автофокусом и вспышкой.
   * Живой видоискатель getUserMedia — опциональный режим по кнопке:
   * у ряда телефонов браузерный поток стартует «приближённым» независимо от правок.
   */
  const [liveCam, setLiveCam] = useState(false);

  // --- штрих-код ---
  const [productState, setProductState] = useState<ProductState>({ kind: 'idle' });
  const [manualCode, setManualCode] = useState('');
  const [productInList, setProductInList] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** Скрытый input с capture=environment — открывает системную камеру телефона */
  const sysCamRef = useRef<HTMLInputElement | null>(null);
  const zxingRef = useRef<IScannerControls | null>(null);
  /** Последний снимок — для кнопки «Повторить» после ошибки */
  const lastShotRef = useRef<string | null>(null);

  // --- зум камеры ---
  /** Активная ступень зума — реальный множитель (может быть 0,6 у ультраширика) */
  const [zoomFactor, setZoomFactor] = useState(1);
  /** Честные ступени: вычисляются из возможностей камеры после старта */
  const [zoomChips, setZoomChips] = useState<number[]>([1, 2, 3]);
  /** Цифровой зум (CSS scale) — только когда нативный track.zoom недоступен */
  const [cssZoom, setCssZoom] = useState(1);
  const cssZoomRef = useRef(1);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const nativeZoomRef = useRef<{ min: number; max: number } | null>(null);
  /** Зум потока при старте = честная 1x в единицах устройства (калибровка) */
  const baseZoomRef = useRef(1);

  /** Переключение зума: нативный зум объектива, иначе CSS-кроп.
   *  Цели считаем от базовой точки — зума только что открытого потока
   *  (он равен родному полю зрения камеры в ЛЮБЫХ единицах: у ряда телефонов
   *  min диапазона — не 1x, из-за чего чип «1x» оказывался реальными 2-2.5x). */
  const applyZoom = async (level: ZoomLevel) => {
    setZoomFactor(level);
    const caps = nativeZoomRef.current;
    const track = trackRef.current;
    if (caps && track) {
      const target = Math.min(caps.max, Math.max(caps.min, baseZoomRef.current * level));
      try {
        await track.applyConstraints(
          { advanced: [{ zoom: target }] } as unknown as MediaTrackConstraints,
        );
        cssZoomRef.current = 1;
        setCssZoom(1);
        return;
      } catch {
        /* нативный зум не применился — уходим в цифровой */
      }
    }
    cssZoomRef.current = level;
    setCssZoom(level);
  };

  // ================= Камера (продукты) =================
  useEffect(() => {
    if (mode !== 'products') return;
    // Живой видоискатель включается только по кнопке; по умолчанию снимаем
    // системной камерой (см. liveCam) — там зум/фокус управляются ОС
    if (!liveCam) return;
    let stream: MediaStream | null = null;
    let cancelled = false;

    /** Подключить поток и дождаться метаданных, вернуть реальную ориентацию кадра */
    const attach = async (s: MediaStream): Promise<'portrait' | 'landscape'> => {
      const video = videoRef.current;
      if (!video) return 'landscape';
      video.srcObject = s;
      await video.play().catch(() => undefined);
      if (video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 3000);
          video.addEventListener(
            'loadedmetadata',
            () => {
              window.clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
      return video.videoWidth > 0 && video.videoWidth / video.videoHeight > 1.05
        ? 'landscape'
        : 'portrait';
    };

    setCamState('starting');
    (async () => {
      /** Базовые видео-констрейнты: без жёсткого aspectRatio — принудительный 3:4
       *  заставляет часть HAL кропировать сенсор (ложный «зум 2-2.5x»). */
      const VIDEO_BASE: MediaTrackConstraints = {
        facingMode: 'environment',
        width: { ideal: 1280 },
        height: { ideal: 720 },
      };
      const VIDEO_PORTRAIT: MediaTrackConstraints = {
        facingMode: 'environment',
        width: { ideal: 720 },
        height: { ideal: 1280 },
      };
      /** Открыть поток, опционально на конкретной камере */
      const openWith = async (deviceId?: string | null) => {
        const video: MediaTrackConstraints = deviceId
          ? { ...VIDEO_BASE, deviceId: { exact: deviceId } }
          : { ...VIDEO_BASE };
        return navigator.mediaDevices.getUserMedia({ video, audio: false });
      };
      /** Перезапуск в портрете, не теряя выбранную камеру */
      const restartPortrait = async (deviceId?: string | null) => {
        const video: MediaTrackConstraints = deviceId
          ? { ...VIDEO_PORTRAIT, deviceId: { exact: deviceId } }
          : { ...VIDEO_PORTRAIT };
        return navigator.mediaDevices.getUserMedia({ video, audio: false });
      };

      try {
        // Быстрый путь: в прошлый раз уже нашли самую широкую заднюю камеру
        let cachedWide: string | null = null;
        try {
          cachedWide = sessionStorage.getItem(WIDE_CAM_KEY);
        } catch {
          /* нет доступа к хранилищу */
        }
        if (cachedWide) {
          try {
            stream = await openWith(cachedWide);
          } catch {
            try {
              sessionStorage.removeItem(WIDE_CAM_KEY);
            } catch {
              /* не критично */
            }
            stream = null;
          }
        }
        if (!stream) {
          stream = await openWith();
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const deviceIdOf = (s: MediaStream | null): string | null => {
          const id = s?.getVideoTracks()[0]?.getSettings?.().deviceId;
          return typeof id === 'string' && id ? id : null;
        };
        let activeDeviceId = deviceIdOf(stream);

        // Альбомный кадр в портретном видоискателе = скрытый кроп-зум —
        // перезапускаем поток явно портретными размерами (камеру сохраняем)
        let orientation = await attach(stream);
        if (orientation === 'landscape') {
          stream.getTracks().forEach((t) => t.stop());
          stream = await restartPortrait(activeDeviceId);
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          activeDeviceId = deviceIdOf(stream);
          orientation = await attach(stream);
          if (orientation === 'landscape') {
            // Телефон отдаёт только ландшафт — принимаем: видоискатель object-contain,
            // покажет весь кадр без обрезки, так что «1x» остаётся честным 1x
            console.info('[scan] камера отдаёт ландшафтный поток, показываем весь кадр');
          }
        }

        // Подбор самой широкой камеры: если у текущей min зум заметно больше 1 —
        // вероятно, попали на телеобъектив. Ищем шире и переключаемся.
        let track = stream.getVideoTracks()[0] ?? null;
        const currentMin = trackZoomMin(track);
        if (currentMin !== null && currentMin > 1.05) {
          const wider = await findWidestBackCamera(activeDeviceId);
          if (wider && wider.min < currentMin) {
            try {
              sessionStorage.setItem(WIDE_CAM_KEY, wider.deviceId);
            } catch {
              /* нет доступа к хранилищу — просто будем искать каждый раз */
            }
            stream.getTracks().forEach((t) => t.stop());
            if (cancelled) return;
            stream = await openWith(wider.deviceId);
            if (cancelled) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            activeDeviceId = deviceIdOf(stream);
            orientation = await attach(stream);
            if (orientation === 'landscape') {
              stream.getTracks().forEach((t) => t.stop());
              try {
                stream = await restartPortrait(activeDeviceId);
                if (cancelled) {
                  stream.getTracks().forEach((t) => t.stop());
                  return;
                }
                await attach(stream);
              } catch {
                /* не вышло — оставляем как есть, снимок всё равно кропается под превью */
              }
            }
            track = stream.getVideoTracks()[0] ?? null;
          }
        }

        const video = videoRef.current;
        setStreamAR(
          video && video.videoWidth > 0 ? video.videoWidth / video.videoHeight : 3 / 4,
        );

        // Калибровка зума: запоминаем диапазон нативного зума и ТОЧКУ ОТСЧЁТА —
        // текущий зум свежего потока (getSettings().zoom), а не min диапазона.
        trackRef.current = track;
        nativeZoomRef.current = null;
        baseZoomRef.current = 1;
        let caps: { min: number; max: number } | null = null;
        if (track && typeof track.getCapabilities === 'function') {
          const raw = track.getCapabilities() as unknown as {
            zoom?: { min?: number; max?: number };
          };
          if (
            raw.zoom &&
            typeof raw.zoom.min === 'number' &&
            typeof raw.zoom.max === 'number' &&
            raw.zoom.max > raw.zoom.min
          ) {
            caps = { min: raw.zoom.min, max: raw.zoom.max };
            nativeZoomRef.current = caps;
          }
        }

        // Стартуем с минимума объектива — это и есть настоящая «1×»
        if (caps && track) {
          try {
            await track.applyConstraints(
              { advanced: [{ zoom: caps.min }] } as unknown as MediaTrackConstraints,
            );
          } catch {
            /* игнорируем — остаётся цифровой зум */
          }
          const settings = track.getSettings() as unknown as { zoom?: number };
          if (typeof settings.zoom === 'number' && settings.zoom > 0) {
            // Свежий поток уже находится в своей честной 1x — фиксируем её как базу
            baseZoomRef.current = settings.zoom;
          } else if (nativeZoomRef.current) {
            // Единицы не рассказывают, где 1x, — берём min: хуже не станет,
            // потому что принудительный сброс зума мы больше не делаем
            baseZoomRef.current = nativeZoomRef.current.min;
          }
        }

        setCamState('on');
      } catch {
        if (!cancelled) setCamState('denied');
      }
    })();

    return () => {
      cancelled = true;
      trackRef.current = null;
      nativeZoomRef.current = null;
      baseZoomRef.current = 1;
      cssZoomRef.current = 1;
      setZoomFactor(1);
      setZoomChips([1, 2, 3]);
      setCssZoom(1);
      setStreamAR(null);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [mode, liveCam]);

  // ================= Сканер штрих-кода =================
  useEffect(() => {
    if (mode !== 'barcode') return;
    let cancelled = false;

    setCamState('starting');
    (async () => {
      try {
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromVideoDevice(
          undefined,
          videoRef.current ?? undefined,
          (result) => {
            if (result && !cancelled) {
              const code = result.getText();
              // тот же код в течение 5 с игнорируем — после автоперезапуска
              // он ещё висит перед камерой и не должен зациклить запрос
              if (code === lastCodeRef.current.code && Date.now() - lastCodeRef.current.at < 5000) return;
              lastCodeRef.current = { code, at: Date.now() };
              void handleBarcode(code);
            }
          },
        );
        if (cancelled) {
          controls.stop();
          return;
        }
        zxingRef.current = controls;
        setCamState('on');
      } catch {
        if (!cancelled) setCamState('denied');
      }
    })();

    return () => {
      cancelled = true;
      zxingRef.current?.stop();
      zxingRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, barcodeSession]);

  /** Пересчитать подборку рецептов из отмеченных продуктов + запасов */
  const recomputeMatch = (list: ScanItem[]) => {
    const checked = list.filter((i) => i.checked).map((i) => i.name);
    setMatch(checked.length > 0 ? matchDishes([...checked, ...pantry]) : null);
  };

  // ================= Распознавание фото =================
  const runRecognition = async (dataUrl: string, kind: 'products' | 'receipt' = 'products') => {
    const receipt = kind === 'receipt';
    setScanOwner(kind);
    setPhase('scanning');
    ymGoal('scan_start'); // цель: пользователь запустил распознавание
    setScanFailed(null);
    setScanDetail(null);
    setQuotaFail(null);
    setIsDemo(false);
    lastShotRef.current = dataUrl;
    try {
      // Цепочка: /api/scan этого origin → внешний API (VITE_SCAN_API_URL) →
      // OpenRouter из браузера (VITE_OPENROUTER_KEY) → «недоступно» (демо-скан).
      // Статусы 404/405/501 означают «распознавание недоступно», а не ошибку:
      // GitHub Pages отвечает 405 на любой POST — раньше это выглядело как «scan api 405».
      const outcome: Awaited<ReturnType<typeof scanReceipt>> = receipt
        ? await scanReceipt(dataUrl)
        : await scanProducts(dataUrl);
      if (!outcome.ok) {
        setPhase('idle');
        if (outcome.reason === 'unavailable') {
          setScanFailed('noprovider');
        } else if (outcome.reason === 'quota' && receipt) {
          if (authUser) rememberReceiptUsage(authUser.id, outcome.limit);
          setReceiptTick((n) => n + 1);
          return;
        } else if (outcome.reason === 'quota') {
          // Серверная квота исчерпана: тарифная или гостевая — объясняем и ведём
          // в аккаунт (гость) или в PRO (владелец Лайта)
          setQuotaFail({
            planLabel: outcome.planLabel,
            limit: outcome.limit,
            resetsAt: outcome.resetsAt,
            trialActive: outcome.trialActive,
            anon: outcome.anon,
          });
          setScanFailed('quota');
          return;
        } else {
          setScanFailed('generic');
          setScanDetail(outcome.detail ? outcome.detail.slice(0, 160) : SCAN_OUTAGE_DETAIL);
        }
        return;
      }
      // Статистика сканов и остаток гостевой демо-квоты с сервера
      if (outcome.anon) setAnonQuota(outcome.anon);
      countScan();
      if (receipt && authUser) {
        const q = outcome.receipt;
        rememberReceiptUsage(
          authUser.id,
          q ? q.limit - q.left : receiptScansUsed(authUser.id) + 1,
        );
        setReceiptTick((n) => n + 1);
      } else if (authStatus === 'authed') void refreshAuth();
      const byName = new Map<string, Confidence>();
      for (const p of outcome.products) {
        const name = (receipt ? mapReceiptItem(p.name) : mapToCanonical(p.name)).trim();
        if (name.length < 2) continue;
        const conf: Confidence = p.confidence === 'medium' ? 'medium' : 'high';
        byName.set(name, byName.get(name) === 'high' ? 'high' : conf);
      }
      if (byName.size === 0) throw new Error('на фото не удалось найти продукты');

      const list: ScanItem[] = [...byName.entries()].map(([name, confidence]) => ({
        name,
        confidence,
        // зелёные отмечены сразу, жёлтые ждут ручной проверки
        checked: confidence === 'high',
      }));
      setItems(list);
      recomputeMatch(list);
      setSavedToPantry(false);
      setAddedNames([]);
      setRenaming(null);
      setPhase('result');
      ymGoal('scan_done'); // цель: распознавание успешно (на фото нашлись продукты)
    } catch (err) {
      setPhase('idle');
      setScanFailed('generic');
      setScanDetail(
        err instanceof Error && !looksLikeProviderDump(err.message)
          ? err.message.slice(0, 160)
          : SCAN_OUTAGE_DETAIL,
      );
    }
  };

  const capture = () => {
    const dataUrl = videoRef.current
      ? frameToDataUrl(videoRef.current, cssZoomRef.current)
      : null;
    if (!dataUrl) return;
    void runRecognition(dataUrl);
  };

  const onFilePicked = (file: File | undefined | null, kind: 'products' | 'receipt' = 'products') => {
    if (!file) return;
    // Мелкий шрифт чека требует большего разрешения, чем фото продуктов
    fileToDataUrl(file, kind === 'receipt' ? 1600 : 1024)
      .then((dataUrl) => runRecognition(dataUrl, kind))
      .catch(() => {
        setScanOwner(kind);
        lastShotRef.current = null;
        setScanFailed('generic');
        setScanDetail('не удалось прочитать выбранное фото');
      });
  };

  /** Демо-скан: фолбэк без списания скана */
  const demoScan = () => {
    const detected = pickRandom(SCAN_POOL, 5 + Math.floor(Math.random() * 3));
    // имитируем реальную уверенность модели: часть продуктов «под вопросом»
    const list: ScanItem[] = detected.map((name, i) => ({
      name,
      confidence: i < detected.length - 2 ? 'high' : 'medium',
      checked: i < detected.length - 2,
    }));
    setScanOwner('products');
    setItems(list);
    recomputeMatch(list);
    setSavedToPantry(false);
    setAddedNames([]);
    setIsDemo(true);
    setScanFailed(null);
    setScanDetail(null);
    setPhase('result');
  };

  const receiptLimit = authQuota?.limit ?? LITE_RECEIPT_SCANS_PER_WEEK;
  const receiptLeft =
    isAuthed && authUser && receiptTick >= 0
      ? Math.max(0, receiptLimit - receiptScansUsed(authUser.id))
      : 0;

  // ================= Штрих-код =================
  /** Прямой запрос в Open Food Facts из браузера — фолбэк, когда /api недоступен (статический хостинг).
   *  Таймаут 9 с: база отвечает быстро, долгий ответ = плохая сеть, лучше сразу честная ошибка. */
  const fetchOffDirect = async (code: string): Promise<BarcodeProduct | null> => {
    const fields =
      'product_name,product_name_ru,brands,image_front_small_url,image_url,' +
      'nutriments,ingredients_text,ingredients_text_ru';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    let r: Response;
    try {
      r = await fetch(
        `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${fields}`,
        { signal: ctrl.signal },
      );
    } finally {
      clearTimeout(timer);
    }
    const data = await r.json();
    if (data?.status !== 1) return null;
    const p = data.product;
    const name: string = (p.product_name_ru || p.product_name || '').trim();
    if (!name) return null;
    const n = p.nutriments ?? {};
    const toNum = (v: unknown): number | null => {
      const x = typeof v === 'string' ? Number.parseFloat(v) : (v as number);
      return Number.isFinite(x) ? Math.round(x * 10) / 10 : null;
    };
    let kcal = toNum(n['energy-kcal_100g']);
    if (kcal === null && n['energy_100g'] !== undefined) {
      const kj = toNum(n['energy_100g']);
      if (kj !== null) kcal = Math.round((kj / 4.184) * 10) / 10;
    }
    return {
      barcode: code,
      name,
      brands: (p.brands || '').split(',').map((s: string) => s.trim()).filter(Boolean)[0] ?? '',
      image: p.image_front_small_url || p.image_url || null,
      kcal,
      protein: toNum(n.proteins_100g),
      fat: toNum(n.fat_100g),
      carbs: toNum(n.carbohydrates_100g),
      ingredientsText: (p.ingredients_text_ru || p.ingredients_text || '').trim(),
    };
  };

  const handleBarcode = async (code: string) => {
    if (productState.kind === 'loading') return;
    zxingRef.current?.stop();
    setProductState({ kind: 'loading', code });
    setProductInList(false);
    // Если карточка товара не открылась (notfound/error) — сами перезапускаем
    // сканер через 2,5 с; при found перезапуск делает кнопка «Сканировать другой»
    const autoRestart = setTimeout(() => setBarcodeSession((s) => s + 1), 2500);
    try {
      const r = await fetch(`/api/barcode?code=${encodeURIComponent(code)}`);
      const data = (await r.json()) as
        | { found: true; product: BarcodeProduct }
        | { found: false }
        | { error: string };
      if ('found' in data && data.found) {
        clearTimeout(autoRestart);
        setProductState({ kind: 'found', code, product: data.product });
      } else if ('found' in data) {
        setProductState({ kind: 'notfound', code });
      } else {
        // сервер вернул ошибку — пробуем напрямую из браузера
        const direct = await fetchOffDirect(code).catch(() => null);
        if (direct) {
          clearTimeout(autoRestart);
          setProductState({ kind: 'found', code, product: direct });
        } else {
          setProductState({ kind: 'error', code });
        }
      }
    } catch {
      // например, статический хостинг без /api — Open Food Facts отвечает и из браузера (CORS разрешён)
      const direct = await fetchOffDirect(code).catch(() => null);
      if (direct) {
        clearTimeout(autoRestart);
        setProductState({ kind: 'found', code, product: direct });
      } else {
        setProductState({ kind: 'error', code });
      }
    }
  };

  const submitManualCode = () => {
    const code = manualCode.trim();
    if (!/^\d{8,14}$/.test(code)) return;
    void handleBarcode(code);
  };

  /** «Найти рецепты» для найденного товара */
  const findRecipesForProduct = (product: BarcodeProduct) => {
    const list: ScanItem[] = [
      { name: mapToCanonical(product.name), confidence: 'high', checked: true },
    ];
    setScanOwner('products');
    setItems(list);
    recomputeMatch(list);
    setIsDemo(false);
    setSavedToPantry(false);
    setAddedNames([]);
    setRenaming(null);
    setPhase('result');
  };

  /** В запасы уходят только отмеченные продукты */
  const saveToPantry = () => {
    const checked = items.filter((i) => i.checked).map((i) => i.name);
    if (checked.length === 0) return;
    addToPantry(checked);
    setSavedToPantry(true);
  };

  /** Отметить/снять продукт — подборка рецептов пересчитывается сразу */
  const toggleItem = (name: string) => {
    const next = items.map((i) => (i.name === name ? { ...i, checked: !i.checked } : i));
    setItems(next);
    recomputeMatch(next);
    setSavedToPantry(false);
  };

  const renameStart = (name: string) => {
    setRenaming(name);
    setRenameDraft(name);
  };

  /** Заменить название (например, «возможно сыр» → «брынза») */
  const renameCommit = () => {
    const oldName = renaming;
    setRenaming(null);
    if (!oldName) return;
    const newName =
      scanOwner === 'receipt' ? mapReceiptItem(renameDraft.trim()) : mapToCanonical(renameDraft.trim());
    if (!newName || newName === oldName) return;
    const old = items.find((i) => i.name === oldName);
    const existing = items.find((i) => i.name === newName);
    let next: ScanItem[];
    if (old && existing) {
      // переименование в уже существующий продукт — объединяем их
      next = items
        .filter((i) => i.name !== oldName && i.name !== newName)
        .concat([
          {
            name: newName,
            confidence:
              existing.confidence === 'high' || old.confidence === 'high' ? 'high' : 'medium',
            checked: existing.checked || old.checked,
          },
        ]);
    } else {
      next = items.map((i) => (i.name === oldName ? { ...i, name: newName } : i));
    }
    setItems(next);
    recomputeMatch(next);
    setSavedToPantry(false);
  };

  const addMissing = (ingredient: string) => {
    addToShoppingList([{ name: ingredient }]);
    setAddedNames((prev) => [...prev, ingredient]);
  };

  const resetResult = () => {
    setPhase('idle');
    setScanFailed(null);
    setScanDetail(null);
    setRenaming(null);
  };

  const productBusy = productState.kind === 'loading';
  const product = productState.kind === 'found' ? productState.product : null;

  const headerHint = useMemo(() => {
    // Квоту ведёт сервер: тариф — из профиля аккаунта, гость — из ответа сканера
    if (mode === 'receipt' && authStatus === 'authed' && authQuota) {
      const label = authQuota.trial?.active ? 'Пробный PRO' : authQuota.planLabel;
      return `${label}: ${receiptLeft === 1 ? 'остался' : 'осталось'} ${receiptLeft} из ${receiptLimit} ${pluralRu(receiptLimit, 'скана', 'сканов', 'сканов')} чека в неделю`;
    }
    if (authStatus === 'authed' && authQuota) {
      const label = authQuota.trial?.active ? 'Пробный PRO' : authQuota.planLabel;
      return `${label}: ${authQuota.left === 1 ? 'остался' : 'осталось'} ${authQuota.left} из ${authQuota.limit} сканов в неделю`;
    }
    if (authStatus === 'authed') return 'Аккаунт: остаток сканов обновляется…';
    const left = anonQuota ? anonQuota.left : 1;
    return left === 0
      ? 'Гость: бесплатные сканы на этой неделе закончились — зарегистрируйтесь и получите неделю PRO'
      : `Гость: остался ${left} ${pluralRu(left, 'бесплатный скан', 'бесплатных скана', 'бесплатных сканов')} в неделю — зарегистрируйтесь и получите неделю PRO`;
  }, [authStatus, authQuota, anonQuota, mode, receiptLeft, receiptLimit]);

  /** Результат распознавания — общий для «Продуктов» и «Чека» */
  const scanResultBlock = (
    <ScanResult
      items={items}
      isDemo={isDemo}
      match={match}
      savedToPantry={savedToPantry}
      addedNames={addedNames}
      renaming={renaming}
      renameDraft={renameDraft}
      emojiFor={emojiFor}
      onToggle={toggleItem}
      onRenameStart={renameStart}
      onRenameDraft={setRenameDraft}
      onRenameCommit={renameCommit}
      onSavePantry={saveToPantry}
      onAddMissing={addMissing}
      onReset={resetResult}
    />
  );

  return (
    <div>
      {/* Единая шапка (логотип + статус тарифа) + заголовок экрана — баг-репорт 2026-12-04 №3 */}
      <SiteHeader />
      <header className="mb-4">
        <h1 className="text-xl font-bold tracking-tight text-ink">Сканирование</h1>
        <p className="text-xs text-ink-2">{headerHint}</p>
      </header>

      {/* ---------- Переключатель режимов ---------- */}
      <div className="mb-4 grid grid-cols-3 gap-1 rounded-2xl bg-soft p-1">
        <button
          type="button"
          onClick={() => {
            // фазу НЕ сбрасываем: результат «Продуктов» должен переживать
            // переключение вкладок и возвращаться обратно (баг-репорт 26.11)
            if (phase !== 'scanning') setMode('products');
          }}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold transition-colors',
            mode === 'products' ? 'bg-card text-ink shadow-sm' : 'text-ink-2',
          )}
        >
          <ScanLine size={16} />
          Продукты
        </button>
        <button
          type="button"
          onClick={() => {
            // то же: не трогаем фазу — демо-скан не теряется при возврате
            if (phase !== 'scanning') setMode('barcode');
          }}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold transition-colors',
            mode === 'barcode' ? 'bg-card text-ink shadow-sm' : 'text-ink-2',
          )}
        >
          <ScanBarcode size={16} />
          Штрих-код
        </button>
        <button
          type="button"
          onClick={() => {
            if (phase !== 'scanning') setMode('receipt');
          }}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold transition-colors',
            mode === 'receipt' ? 'bg-card text-ink shadow-sm' : 'text-ink-2',
          )}
        >
          <Receipt size={16} />
          Чек
        </button>
      </div>

      {mode === 'products' ? (
        <>
          {/* ================= РЕЖИМ: ПРОДУКТЫ ================= */}
          {scanOwner === 'products' && phase === 'result' ? (
            scanResultBlock
          ) : (
            <>
              <div
                className={cn(
                  'relative mx-auto flex w-full max-w-md items-center justify-center overflow-hidden rounded-3xl lg:max-w-[520px]',
                  liveCam && camState === 'on'
                    ? 'bg-stone-900'
                    : 'aspect-[3/4] border-2 border-dashed border-accent/40 bg-card lg:aspect-[3/2]',
                  // Десктоп: высота ≤340px — ручной ввод штрих-кода всегда на первом экране
                  'max-h-[58vh] lg:max-h-[340px]',
                )}
                // Видоискатель повторяет аспект потока: виден ВЕСЬ кадр,
                // поэтому «1x» — честный угол обзора без скрытого кропа
                style={
                  liveCam && camState === 'on' && streamAR
                    ? { aspectRatio: String(streamAR) }
                    : undefined
                }
              >
                {/* Живое видео: contain — ничего не обрезаем (CSS-цифровой зум, если нативный недоступен) */}
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  style={{
                    transform: `scale(${cssZoom})`,
                    transition: 'transform 250ms ease',
                  }}
                  className={cn(
                    'absolute inset-0 h-full w-full object-contain',
                    liveCam && camState === 'on' ? 'block' : 'hidden',
                  )}
                />

                {/* Ступени зума как в системной камере — честные множители,
                    минимальный = настоящий минимум объектива (может быть 0,6×) */}
                {liveCam && camState === 'on' && phase !== 'scanning' && (
                  <div className="absolute bottom-24 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/40 p-1 backdrop-blur-sm">
                    {zoomChips.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => void applyZoom(f as ZoomLevel)}
                        aria-label={`Зум ${fmtZoom(f)}`}
                        className={cn(
                          'flex h-9 min-w-9 items-center justify-center rounded-full px-1.5 text-xs font-bold transition-colors',
                          zoomFactor === f
                            ? 'bg-white text-stone-900'
                            : 'text-white/85 hover:text-white',
                        )}
                      >
                        {fmtZoom(f)}
                      </button>
                    ))}
                  </div>
                )}

                {/* Панель съёмки внутри видоискателя — затвор всегда виден */}
                {liveCam && camState === 'on' && phase !== 'scanning' && (
                  <div className="absolute bottom-4 left-0 right-0 z-10 flex items-center justify-center gap-6">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      aria-label="Загрузить фото из галереи"
                      className="flex h-12 w-12 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition-colors hover:bg-white/25"
                    >
                      <ImagePlus size={20} />
                    </button>
                    <button
                      type="button"
                      onClick={capture}
                      aria-label="Сделать снимок"
                      className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-[3px] border-white/90 bg-white/10 transition-transform active:scale-90 disabled:opacity-60"
                    >
                      <span className="flex h-[56px] w-[56px] items-center justify-center rounded-full bg-accent text-on-accent shadow-lg shadow-black/30">
                        <Camera size={26} />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={demoScan}
                      className="flex h-12 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white backdrop-blur-sm transition-colors hover:bg-white/25"
                    >
                      <RefreshCw size={14} />
                      Демо
                    </button>
                  </div>
                )}

                {/* Рамка видоискателя */}
                {liveCam && camState === 'on' && phase !== 'scanning' && (
                  <>
                    <span className="pointer-events-none absolute top-6 left-6 h-10 w-10 rounded-tl-2xl border-t-2 border-l-2 border-white/80" />
                    <span className="pointer-events-none absolute top-6 right-6 h-10 w-10 rounded-tr-2xl border-t-2 border-r-2 border-white/80" />
                    <span className="pointer-events-none absolute bottom-6 left-6 h-10 w-10 rounded-bl-2xl border-b-2 border-l-2 border-white/80" />
                    <span className="pointer-events-none absolute bottom-6 right-6 h-10 w-10 rounded-br-2xl border-b-2 border-r-2 border-white/80" />
                    <p className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-full bg-black/45 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
                      Наведите на продукты или холодильник
                    </p>
                  </>
                )}

                {/* Оверлей обработки */}
                {phase === 'scanning' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-stone-900/70 backdrop-blur-sm">
                    <span className="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-accent text-on-accent">
                      <ScanLine size={30} />
                    </span>
                    <p className="text-sm font-medium text-white">Распознаём продукты…</p>
                    <p className="max-w-[70%] text-center text-xs text-white/70">
                      Снимок уходит на сервер и приходит обратно списком продуктов
                    </p>
                  </div>
                )}

                {/* Системная камера: основной способ — снимок через нативное приложение камеры */}
                {!liveCam && phase !== 'scanning' && (
                  <div className="flex w-full flex-col items-center gap-3 px-6 py-6 text-center">
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent-soft text-accent">
                      <Camera size={28} />
                    </span>
                    <p className="text-sm font-semibold text-ink">Сфотографируйте продукты</p>
                    {/* Баг-репорт 2026-12-05 №4: на десктопе текст про камеру телефона
                        заменён на текст про загрузку фото / веб-камеру */}
                    <p className="text-xs text-ink-2">
                      <span className="md:hidden">Откроется камера телефона — автофокус и вспышка работают как обычно</span>
                      <span className="hidden md:inline">
                        Загрузите фото продуктов — снимок с камеры или из галереи, можно и с веб-камеры
                      </span>
                    </p>
                    <button
                      type="button"
                      onClick={() => sysCamRef.current?.click()}
                      className="mt-1 flex w-full items-center justify-center gap-2 rounded-2xl bg-accent py-3.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                    >
                      <Camera size={17} />
                      <span className="md:hidden">Сделать фото</span>
                      <span className="hidden md:inline">Загрузить фото</span>
                    </button>
                    <div className={cn('grid w-full gap-2', isAuthed ? 'grid-cols-2' : 'grid-cols-1')}>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex items-center justify-center gap-1.5 rounded-2xl border border-line bg-card py-2.5 text-xs font-semibold text-ink-2 transition-colors hover:text-ink"
                      >
                        <ImagePlus size={14} />
                        Из галереи
                      </button>
                      {isAuthed && (
                        <button
                          type="button"
                          onClick={demoScan}
                          className="flex items-center justify-center gap-1.5 rounded-2xl border border-line bg-card py-2.5 text-xs font-semibold text-ink-2 transition-colors hover:text-ink"
                        >
                          <RefreshCw size={14} />
                          Демо-скан
                        </button>
                      )}
                    </div>
                    {isAuthed && (
                      <button
                        type="button"
                        onClick={() => setLiveCam(true)}
                        className="mt-0.5 text-xs font-semibold text-accent underline-offset-2 hover:underline"
                      >
                        Открыть камеру
                      </button>
                    )}
                  </div>
                )}

                {/* Закрыть камеру */}
                {liveCam && phase !== 'scanning' && (
                  <button
                    type="button"
                    onClick={() => setLiveCam(false)}
                    aria-label="Закрыть камеру"
                    className="absolute top-3 right-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
                  >
                    <X size={16} />
                  </button>
                )}

                {/* Нет камеры / стартуем (только в живом видоискателе) */}
                {liveCam && camState !== 'on' && phase !== 'scanning' && (
                  <div className="flex flex-col items-center gap-3 px-8 text-center">
                    <span
                      className={cn(
                        'flex h-16 w-16 items-center justify-center rounded-full',
                        camState === 'denied' ? 'bg-soft text-ink-3' : 'bg-accent-soft text-accent',
                      )}
                    >
                      {camState === 'denied' ? <CameraOff size={28} /> : <Camera size={28} />}
                    </span>
                    {camState === 'denied' ? (
                      <>
                        <p className="text-sm font-semibold text-ink">Нет доступа к камере</p>
                        <p className="text-xs text-ink-2">
                          Разрешите доступ в настройках браузера или загрузите фото из галереи
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-medium text-ink-2">Запускаем камеру…</p>
                        <p className="text-xs text-ink-3">
                          Наведите на содержимое холодильника и сделайте снимок
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>

              {liveCam && camState !== 'on' && (
                <div className="mt-4 space-y-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={phase === 'scanning'}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl bg-accent py-3.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong disabled:opacity-60"
                  >
                    <ImagePlus size={17} />
                    Загрузить фото из галереи
                  </button>
                  {isAuthed && (
                    <button
                      type="button"
                      onClick={demoScan}
                      disabled={phase === 'scanning'}
                      className="w-full rounded-2xl border border-line bg-card py-3 text-sm font-semibold text-ink-2 transition-colors hover:text-ink disabled:opacity-60"
                    >
                      Демо-скан (без списания)
                    </button>
                  )}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  onFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />

              {/* Системная камера: нативное приложение камеры с честным зумом и фокусом */}
              <input
                ref={sysCamRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  onFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />

              {scanOwner !== 'products' ? null : scanFailed === 'quota' && quotaFail ? (
                quotaFail.anon ? (
                  <div className="mt-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 text-center">
                    <p className="text-xs font-semibold text-accent-ink">
                      Бесплатные сканы гостя закончились ({quotaFail.limit} в неделю)
                    </p>
                    <p className="mt-1 text-[11px] text-accent-ink/80">
                      Создайте аккаунт — первая неделя PRO бесплатно: 5 сканов в неделю,
                      скан чека одним фото и автоплан недели.
                    </p>
                    <Link
                      to="/profile"
                      className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                    >
                      Создать аккаунт
                    </Link>
                  </div>
                ) : (
                <div className="mt-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 text-center">
                  <p className="text-xs font-semibold text-accent-ink">
                    Недельный лимит сканов по тарифу «{quotaFail.planLabel}»{quotaFail.trialActive ? ' (пробный)' : ''} исчерпан
                    {' '}({quotaFail.limit} в неделю)
                  </p>
                  <p className="mt-1 text-[11px] text-accent-ink/80">
                    {quotaFail.trialActive
                      ? 'Это бесплатный пробный PRO — лимит обновится в понедельник. Дальше можно оформить PRO или «Семью».'
                      : 'Обновится'}
                    {!quotaFail.trialActive &&
                      ` ${quotaFail.resetsAt ? new Date(quotaFail.resetsAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : 'в понедельник'} в 00:00 по Москве. PRO — 5 сканов в неделю, «Семья» — 25.`}
                  </p>
                  <Link
                    to="/profile"
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                  >
                    Аккаунт и тарифы
                  </Link>
                </div>
                )
              ) : scanFailed && (
                <div className="mt-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 text-center">
                  <p className="text-xs font-medium text-accent-ink">
                    {failHeadline(scanFailed, scanDetail)}
                  </p>
                  {scanFailed === 'generic' && failReasonLine(scanDetail) && (
                    <p className="mt-1 text-[11px] text-accent-ink/80">Причина: {failReasonLine(scanDetail)}</p>
                  )}
                  {scanFailed === 'generic' && lastShotRef.current && (
                    <button
                      type="button"
                      onClick={() => void runRecognition(lastShotRef.current as string)}
                      className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                    >
                      <RefreshCw size={13} />
                      Повторить
                    </button>
                  )}
                </div>
              )}

              <p className="mt-3 text-center text-[11px] leading-snug text-ink-3">
                Снимок обрабатывается автоматически и не сохраняется. Для распознавания он
                может передаваться стороннему провайдеру обработки изображений —{' '}
                <Link to="/privacy" className="underline underline-offset-2 transition-colors hover:text-ink-2">
                  подробнее в Политике
                </Link>
              </p>
            </>
          )}
        </>
      ) : mode === 'barcode' ? (
        <>
          {/* ================= РЕЖИМ: ШТРИХ-КОД ================= */}
          {/* Результаты «Продуктов» живут в своей фазе и переживают переключение
              вкладок — поэтому здесь НЕ проверяем phase === 'result' */}
          {product ? (
            /* ---------- Карточка найденного товара ---------- */
            <div className="rounded-3xl border border-line bg-card p-4 shadow-sm">
              <div className="flex items-start gap-3.5">
                <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-soft">
                  {product.image ? (
                    <img
                      src={product.image}
                      alt={product.name}
                      className="h-full w-full object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <Package size={34} className="text-ink-3" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-base leading-snug font-bold text-ink">{product.name}</h2>
                  {product.brands && (
                    <p className="mt-0.5 text-xs text-ink-2">{product.brands}</p>
                  )}
                  <p className="mt-1 text-[11px] text-ink-3">Код: {product.barcode}</p>
                </div>
              </div>

              {/* КБЖУ на 100 г */}
              <div className="mt-4 grid grid-cols-4 gap-2">
                {[
                  { label: 'ккал', value: product.kcal },
                  { label: 'белки', value: product.protein, unit: 'г' },
                  { label: 'жиры', value: product.fat, unit: 'г' },
                  { label: 'углеводы', value: product.carbs, unit: 'г' },
                ].map((tile) => (
                  <div key={tile.label} className="rounded-xl bg-soft px-2 py-2.5 text-center">
                    <p className="text-sm font-bold text-ink">
                      {tile.value === null ? '—' : String(tile.value).replace('.', ',')}
                      {tile.value !== null && tile.unit ? (
                        <>
                          {' '}
                          <span className="text-[10px] font-normal text-ink-3">{tile.unit}</span>
                        </>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-[10px] text-ink-3">{tile.label}</p>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-right text-[10px] text-ink-3">на 100 г продукта</p>

              {product.ingredientsText && (
                <p className="mt-3 line-clamp-3 rounded-xl bg-soft/60 px-3 py-2 text-[11px] leading-relaxed text-ink-2">
                  <span className="font-semibold text-ink-2">Состав: </span>
                  {product.ingredientsText}
                </p>
              )}

              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  onClick={() => findRecipesForProduct(product)}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                >
                  <CookingPot size={16} />
                  Найти рецепты с этим продуктом
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      addToShoppingList([{ name: product.name }]);
                      setProductInList(true);
                    }}
                    className={cn(
                      'flex items-center justify-center gap-1.5 rounded-2xl py-2.5 text-xs font-semibold transition-colors',
                      productInList ? 'bg-good/10 text-good' : 'bg-soft text-ink-2 hover:text-ink',
                    )}
                  >
                    {productInList ? <Check size={13} strokeWidth={3} /> : <Plus size={13} />}
                    {productInList ? 'В списке покупок' : 'В список покупок'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProductState({ kind: 'idle' });
                      setManualCode('');
                      setBarcodeSession((s) => s + 1); // перезапуск чтения кода
                    }}
                    className="flex items-center justify-center gap-1.5 rounded-2xl bg-soft py-2.5 text-xs font-semibold text-ink-2 transition-colors hover:text-ink"
                  >
                    <RefreshCw size={13} />
                    Сканировать другой
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Видоискатель: ограничен по ширине (как в режиме «Продукты») и
                  по высоте — иначе на десктопе aspect-[3/4] от всей ширины
                  контейнера давал окно ~1400 px и уносил контент вниз
                  (баг-репорт 2026-12-04 №1) */}
              <div
                className={cn(
                  'relative mx-auto flex aspect-[3/4] w-full max-w-md items-center justify-center overflow-hidden rounded-3xl lg:max-w-[520px] lg:aspect-[3/2]',
                  camState === 'on' ? 'bg-stone-900' : 'border-2 border-dashed border-accent/40 bg-card',
                  // Десктоп: ≤520×340px, чтобы форма ручного ввода оставалась на первом экране
                  'max-h-[62vh] lg:max-h-[340px]',
                )}
              >
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={cn(
                    'absolute inset-0 h-full w-full object-cover',
                    camState === 'on' ? 'block' : 'hidden',
                  )}
                />

                {/* Линия-прицел */}
                {camState === 'on' && (
                  <>
                    <div className="pointer-events-none absolute top-1/2 left-[12%] right-[12%] h-0.5 -translate-y-1/2 overflow-hidden rounded-full">
                      <div className="barcode-laser h-full w-full bg-accent" />
                    </div>
                    <p className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-black/45 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
                      Наведи на штрих-код упаковки
                    </p>
                  </>
                )}

                {camState !== 'on' && (
                  <div className="flex flex-col items-center gap-3 px-8 text-center">
                    <span
                      className={cn(
                        'flex h-16 w-16 items-center justify-center rounded-full',
                        camState === 'denied' ? 'bg-soft text-ink-3' : 'bg-accent-soft text-accent',
                      )}
                    >
                      {camState === 'denied' ? <CameraOff size={28} /> : <BarcodeIcon size={28} />}
                    </span>
                    {camState === 'denied' ? (
                      <>
                        <p className="text-sm font-semibold text-ink">Нет доступа к камере</p>
                        <p className="text-xs text-ink-2">
                          Введите цифры штрих-кода вручную ниже
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-medium text-ink-2">Запускаем сканер…</p>
                        <p className="text-xs text-ink-3">Наведите камеру на код на упаковке</p>
                      </>
                    )}
                  </div>
                )}

                {productBusy && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-stone-900/70 backdrop-blur-sm">
                    <span className="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-accent text-on-accent">
                      <BarcodeIcon size={30} />
                    </span>
                    <p className="text-sm font-medium text-white">Ищем товар в базе…</p>
                  </div>
                )}
              </div>

              {/* Результаты поиска по коду */}
              {productState.kind === 'notfound' && (
                <div className="mt-3 rounded-2xl border border-line bg-card px-4 py-3 text-center">
                  <p className="text-xs font-semibold text-ink">Товар не найден в базе</p>
                  <p className="mt-0.5 text-[11px] text-ink-2">
                    Код {productState.code} нет в открытой базе продуктов. Попробуйте другой код.
                  </p>
                </div>
              )}
              {productState.kind === 'error' && (
                <div className="mt-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 text-center">
                  <p className="text-xs font-medium text-accent-ink">
                    Сервис штрих-кодов недоступен. Проверьте интернет и попробуйте снова.
                  </p>
                </div>
              )}

              {/* Ручной ввод кода */}
              <div className="mt-4 rounded-3xl border border-line bg-card p-4 shadow-sm">
                <p className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <ScanBarcode size={14} className="text-accent" />
                  Или введите код вручную
                </p>
                <div className="flex gap-2">
                  <input
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value.replace(/\D/g, '').slice(0, 14))}
                    onKeyDown={(e) => e.key === 'Enter' && submitManualCode()}
                    inputMode="numeric"
                    placeholder="Например, 3017620422003"
                    className="min-w-0 flex-1 rounded-xl border border-line bg-app px-3.5 py-2.5 text-sm tracking-wider text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={submitManualCode}
                    disabled={productBusy || !/^\d{8,14}$/.test(manualCode.trim())}
                    className="shrink-0 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong disabled:opacity-50"
                  >
                    Найти
                  </button>
                </div>
                <p className="mt-2 text-[11px] text-ink-3">
                  Данные товаров — открытая база Open Food Facts
                </p>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          {/* ================= РЕЖИМ: ЧЕК ================= */}
          {/* Гость регистрируется; лимит чека отдельный: Лайт 1, PRO 5, Семья 25 в неделю */}
          {scanOwner === 'receipt' && phase === 'result' ? (
            scanResultBlock
          ) : !isAuthed ? (
            <div className="rounded-3xl border border-line bg-card p-6 text-center shadow-sm">
              <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft text-accent">
                <Receipt size={26} />
              </span>
              <h2 className="text-lg font-bold text-ink">Скан чека — одним фото</h2>
              <p className="mt-1 mb-4 text-sm text-ink-2">
                Сфотографируйте чек — до 20 продуктов из него можно сразу добавить в Кладовую.
                Без ручного ввода позиций.
              </p>
              <ul className="mb-5 space-y-2 text-left">
                <li className="flex items-center gap-2.5 rounded-xl bg-soft px-3.5 py-2.5 text-sm text-ink">
                  <Receipt size={16} className="shrink-0 text-accent" />
                  Один снимок вместо набора позиций вручную
                </li>
                <li className="flex items-center gap-2.5 rounded-xl bg-soft px-3.5 py-2.5 text-sm text-ink">
                  <Sparkles size={16} className="shrink-0 text-accent" />
                  Сразу после чека — подборка «что приготовить из купленного»
                </li>
              </ul>
              <p className="mb-4 text-sm text-ink-2">
                Чтобы сканировать чек, создайте аккаунт. На тарифе Лайт доступен 1 бесплатный
                скан чека в неделю.
              </p>
              <Link
                to="/profile"
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong"
              >
                Создать аккаунт
              </Link>
            </div>
          ) : receiptLeft <= 0 ? (
            <div className="rounded-3xl border border-line bg-card p-6 text-center shadow-sm">
              <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft text-accent">
                <Receipt size={26} />
              </span>
              <h2 className="text-lg font-bold text-ink">
                {receiptLimit === 1
                  ? 'Скан чека на этой неделе уже использован'
                  : 'Сканы чека на этой неделе закончились'}
              </h2>
              <p className="mt-2 text-sm text-ink-2">
                {!isPro
                  ? 'На тарифе Лайт доступен 1 бесплатный скан чека в неделю.'
                  : `На вашем тарифе доступно ${receiptLimit} ${pluralRu(receiptLimit, 'скан', 'скана', 'сканов')} чека в неделю.`}{' '}
                Лимит обновится в понедельник в 00:00 по Москве.
              </p>
            </div>
          ) : (
            <div className="mx-auto w-full max-w-md rounded-3xl border border-line bg-card p-6 text-center shadow-sm lg:max-w-[520px]">
              <span
                className={cn(
                  'mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft text-accent',
                  scanOwner === 'receipt' && phase === 'scanning' && 'animate-pulse',
                )}
              >
                <Receipt size={26} />
              </span>
              {scanOwner === 'receipt' && phase === 'scanning' ? (
                <>
                  <h2 className="text-lg font-bold text-ink">Распознаём чек…</h2>
                  <p className="mt-1 text-sm text-ink-2">
                    Снимок уходит на сервер и приходит обратно списком продуктов
                  </p>
                </>
              ) : (
                <>
                  <h2 className="text-lg font-bold text-ink">Сфотографируйте чек</h2>
                  <p className="mt-1 text-sm text-ink-2">
                    До 20 продуктов из чека превратятся в список для Кладовой. Снимайте чек
                    целиком, при хорошем свете.
                  </p>
                  <button
                    type="button"
                    onClick={() => sysCamRef.current?.click()}
                    className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-accent py-3 text-sm font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                  >
                    <Camera size={16} />
                    <span className="md:hidden">Сделать фото</span>
                    <span className="hidden md:inline">Загрузить фото чека</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-line bg-card py-2.5 text-xs font-semibold text-ink-2 transition-colors hover:text-ink md:hidden"
                  >
                    <ImagePlus size={14} />
                    Из галереи
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      onFilePicked(e.target.files?.[0], 'receipt');
                      e.target.value = '';
                    }}
                  />
                  <input
                    ref={sysCamRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      onFilePicked(e.target.files?.[0], 'receipt');
                      e.target.value = '';
                    }}
                  />
                  {scanOwner === 'receipt' && scanFailed && (
                    <div className="mt-3 rounded-2xl border border-accent/30 bg-accent-soft px-4 py-3 text-center">
                      <p className="text-xs font-medium text-accent-ink">
                        {scanFailed === 'noprovider'
                          ? 'Распознавание чека сейчас недоступно. Попробуйте позже.'
                          : failHeadline(scanFailed, scanDetail)}
                      </p>
                      {scanFailed === 'generic' && failReasonLine(scanDetail) && (
                        <p className="mt-1 text-[11px] text-accent-ink/80">Причина: {failReasonLine(scanDetail)}</p>
                      )}
                      {scanFailed === 'generic' && lastShotRef.current && (
                        <button
                          type="button"
                          onClick={() => void runRecognition(lastShotRef.current as string, 'receipt')}
                          className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-strong"
                        >
                          <RefreshCw size={13} />
                          Повторить
                        </button>
                      )}
                    </div>
                  )}
                  <p className="mt-3 text-[11px] leading-snug text-ink-3">
                    Позиции можно снять галочками и переименовать. Фото чека обрабатывается
                    автоматически и не сохраняется —{' '}
                    <Link to="/privacy" className="underline underline-offset-2 transition-colors hover:text-ink-2">
                      подробнее в Политике
                    </Link>
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ============================================================================
// Результат скана: список продуктов с индикаторами уверенности + подбор рецептов
// ============================================================================

interface ScanResultProps {
  items: ScanItem[];
  isDemo: boolean;
  match: MatchResult | null;
  savedToPantry: boolean;
  addedNames: string[];
  renaming: string | null;
  renameDraft: string;
  emojiFor: (name: string) => string;
  onToggle: (name: string) => void;
  onRenameStart: (name: string) => void;
  onRenameDraft: (value: string) => void;
  onRenameCommit: () => void;
  onSavePantry: () => void;
  onAddMissing: (ingredient: string) => void;
  onReset: () => void;
}

function ScanResult({
  items,
  isDemo,
  match,
  savedToPantry,
  addedNames,
  renaming,
  renameDraft,
  emojiFor,
  onToggle,
  onRenameStart,
  onRenameDraft,
  onRenameCommit,
  onSavePantry,
  onAddMissing,
  onReset,
}: ScanResultProps) {
  const checkedCount = items.filter((i) => i.checked).length;

  return (
    <section>
      {/* Распознанные продукты — список с индикаторами уверенности */}
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink">
          {isDemo && <span className="mr-1.5 text-xs font-semibold text-ink-3">ДЕМО · </span>}
          Найдено: {items.length} {pluralRu(items.length, 'продукт', 'продукта', 'продуктов')}
        </h2>
        <button
          type="button"
          onClick={onSavePantry}
          disabled={checkedCount === 0}
          className={cn(
            'flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-50',
            savedToPantry ? 'bg-good/10 text-good' : 'bg-accent text-on-accent hover:bg-accent-strong',
          )}
        >
          {savedToPantry ? <Check size={12} strokeWidth={3} /> : <Store size={12} />}
          {savedToPantry
            ? 'В запасах'
            : `В запасы (${checkedCount})`}
        </button>
      </div>
      <p className="mb-2.5 text-xs text-ink-2">
        Отметьте то, что действительно есть дома — отмеченное попадёт в запасы и в подборку
      </p>
      {/* Легенда цветов */}
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl bg-soft/70 px-3.5 py-2 text-[11px] text-ink-2">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-good" aria-hidden />
          зелёный — точно определили
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden />
          жёлтый — возможно, проверьте или замените
        </span>
      </div>

      <div className="mb-5 space-y-2">
        {items.map((item) => {
          const isRenaming = renaming === item.name;
          const isHigh = item.confidence === 'high';
          return (
            <div
              key={item.name}
              className={cn(
                'rounded-2xl border bg-card p-3 transition-colors',
                item.checked ? 'border-good/35' : 'border-line',
              )}
            >
              <div className="flex items-center gap-3">
                {/* Чекбокс: отмеченный продукт уйдёт в запасы */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={item.checked}
                  aria-label={`Отметить «${item.name}»`}
                  onClick={() => onToggle(item.name)}
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                    item.checked ? 'border-good bg-good text-white' : 'border-line bg-soft text-transparent hover:border-ink-3',
                  )}
                >
                  <Check size={13} strokeWidth={3} />
                </button>
                {/* Индикатор уверенности */}
                <span
                  className={cn(
                    'h-2.5 w-2.5 shrink-0 rounded-full',
                    isHigh ? 'bg-good' : 'bg-amber-400',
                  )}
                  aria-hidden
                />
                {isRenaming ? (
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => onRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onRenameCommit();
                      if (e.key === 'Escape') onRenameCommit();
                    }}
                    onBlur={onRenameCommit}
                    aria-label="Новое название продукта"
                    className="min-w-0 flex-1 rounded-lg border border-accent bg-app px-2.5 py-1.5 text-sm text-ink focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => onRenameStart(item.name)}
                    className="min-w-0 flex-1 text-left"
                    aria-label={`Проверить или заменить «${item.name}»`}
                  >
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                      <span aria-hidden className="text-base">
                        {emojiFor(item.name)}
                      </span>
                      <span className="truncate">{item.name}</span>
                      <Pencil size={11} className="shrink-0 text-ink-3" aria-hidden />
                    </span>
                    <span
                      className={cn(
                        'mt-0.5 block text-[11px]',
                        isHigh ? 'text-good' : 'font-medium text-amber-600',
                      )}
                    >
                      {isHigh ? 'Точно распознано' : 'Возможно — проверьте или замените вручную'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Можно приготовить прямо сейчас */}
      {match && match.canCook.length > 0 && (
        <>
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-ink">
            <CookingPot size={18} className="text-good" />
            Можно приготовить: {match.canCook.length}
            <span className="text-xs font-normal text-ink-3">с учётом запасов</span>
          </h2>
          <div className="grid grid-cols-2 gap-3">
            {match.canCook.map((dish) => (
              <DishCard key={dish.id} dish={dish} />
            ))}
          </div>
        </>
      )}

      {/* Добавьте один продукт — и приготовьте */}
      {match && match.missingGroups.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-1 text-base font-bold text-ink">Добавьте один продукт</h2>
          <p className="mb-3 text-xs text-ink-2">
            Не хватает чего-то одного до новых рецептов — с учётом запасов шкафчика
          </p>
          <div className="space-y-2.5">
            {match.missingGroups.map((g) => {
              const added = addedNames.includes(g.ingredient);
              return (
                <div key={g.ingredient} className="rounded-2xl border border-line bg-card p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                        <span aria-hidden className="text-lg">
                          {g.emoji}
                        </span>
                        Добавьте: {g.ingredient}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-2">
                        и приготовьте {g.dishes.length}{' '}
                        {pluralRu(g.dishes.length, 'блюдо', 'блюда', 'блюд')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAddMissing(g.ingredient)}
                      className={cn(
                        'flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors',
                        added
                          ? 'bg-good/10 text-good'
                          : 'bg-accent text-on-accent hover:bg-accent-strong',
                      )}
                    >
                      {added ? <Check size={12} strokeWidth={3} /> : <Plus size={12} />}
                      {added ? 'В списке' : 'В список'}
                    </button>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {g.dishes.slice(0, 4).map((d) => (
                      <Link
                        key={d.id}
                        to={`/dish/${d.id}`}
                        className="rounded-full bg-soft px-2.5 py-1 text-[11px] font-medium text-ink-2 transition-colors hover:text-accent"
                      >
                        {d.nameRu}
                      </Link>
                    ))}
                    {g.dishes.length > 4 && (
                      <span className="rounded-full px-2 py-1 text-[11px] text-ink-3">
                        +{g.dishes.length - 4} ещё
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Совсем ничего */}
      {match && match.canCook.length === 0 && match.missingGroups.length === 0 && (
        <p className="mt-6 rounded-2xl border border-dashed border-line px-4 py-6 text-center text-sm text-ink-2">
          Из этих продуктов пока нечего приготовить.
          <br />
          Попробуйте отсканировать ещё раз или пополните запасы.
        </p>
      )}

      <div className="mt-4 flex justify-center gap-4">
        <Link to="/" className="text-xs font-medium text-ink-3 hover:text-ink-2">
          Вся база рецептов →
        </Link>
        <Link to="/pantry" className="text-xs font-medium text-ink-3 hover:text-ink-2">
          Моя Кладовая →
        </Link>
        <button
          type="button"
          onClick={onReset}
          className="flex items-center gap-1 text-xs font-medium text-accent hover:underline"
        >
          <RefreshCw size={12} />
          Сканировать снова
        </button>
      </div>
    </section>
  );
}
