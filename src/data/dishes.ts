/**
 * База блюд СканРецепт — v2.
 *  • ingredients — структурированные ({ name, qty, unit }) для пересчёта порций
 *  • bju — белки/жиры/углеводы на порцию (для PRO-подписки)
 *  • FRIDGE_PRODUCTS — канонические продукты: распознавание, запасы, подбор рецептов
 *  • isBaseIngredient — соль/специи/масло не учитываются при подборе «что приготовить»
 */
import { DISH_META } from './dish-meta';

export type DishCategory =
  | 'breakfast'
  | 'chicken'
  | 'meat'
  | 'fish'
  | 'veg'
  | 'soups'
  | 'salads'
  | 'baking';

/** Ингредиент рецепта: qty — количество на 1 порцию */
export interface Ingredient {
  name: string;
  qty?: number;
  unit?: string;
  /** текст без количества («по вкусу», «горсть») — не масштабируется */
  note?: string;
}

/** БЖУ на порцию, граммы */
export interface Bju {
  p: number;
  f: number;
  c: number;
}

export interface Dish {
  id: string;
  nameEn: string;
  nameRu: string;
  category: DishCategory;
  /** На сколько порций написан базовый рецепт (например, Борщ: 2,5 л бульона = 6 порций).
   *  КБЖУ всегда на 1 порцию; ингредиенты умножаются на выбранное число порций.
   *  Не задано => 1. */
  servings?: number;
  /** Калорийность на порцию, ккал */
  kcal: number;
  bju: Bju;
  image: string;
  ingredients: Ingredient[];
  steps: string[];
  /** Кухня (для фильтра каталога); старые блюда получают её из CUISINE_OVERRIDES */
  cuisine?: import('./dishes').CuisineId;
  /** Тир доступа: free — классика (бесплатно), pro — авторская коллекция */
  tier?: 'free' | 'pro';
  /** Оценка времени приготовления, минуты (dish-meta.ts, генерируется скриптом) */
  timeMin?: number;
  /** Сложность: easy/medium/hard (dish-meta.ts, генерируется скриптом) */
  difficulty?: import('./dish-meta').Difficulty;
  /** Сколько ингредиентов/шагов в полном рецепте (безопасность пайволла:
   *  тексты PRO-блюд живут на сервере, в бандле — только счётчики) */
  ingCount?: number;
  stepCount?: number;
}

export const CATEGORY_META: Record<DishCategory, { labelRu: string; emoji: string }> = {
  breakfast: { labelRu: 'Завтраки и перекусы', emoji: '🥐' },
  chicken: { labelRu: 'Курица', emoji: '🍗' },
  meat: { labelRu: 'Мясо', emoji: '🥩' },
  fish: { labelRu: 'Рыба и морепродукты', emoji: '🐟' },
  veg: { labelRu: 'Вегетарианское', emoji: '🥗' },
  soups: { labelRu: 'Супы', emoji: '🍲' },
  salads: { labelRu: 'Салаты и закуски', emoji: '🥙' },
  baking: { labelRu: 'Выпечка и десерты', emoji: '🧁' },
};

export const CATEGORY_FILTERS: Array<{
  id: DishCategory | 'all';
  labelRu: string;
  emoji: string;
}> = [
  { id: 'all', labelRu: 'Все', emoji: '🍽️' },
  { id: 'breakfast', labelRu: 'Завтраки', emoji: '🥐' },
  { id: 'soups', labelRu: 'Супы', emoji: '🍲' },
  { id: 'salads', labelRu: 'Салаты', emoji: '🥙' },
  { id: 'veg', labelRu: 'Вег', emoji: '🥗' },
  { id: 'baking', labelRu: 'Выпечка', emoji: '🧁' },
];

/** Диапазоны фильтра калорийности (чипсы) */
export interface KcalRange {
  id: string;
  labelRu: string;
  min?: number;
  max?: number;
}

export const KCAL_RANGES: KcalRange[] = [
  { id: 'any', labelRu: 'Любая' },
  { id: 'lt300', labelRu: 'до 300', max: 300 },
  { id: '300-500', labelRu: '300–500', min: 300, max: 500 },
  { id: '500-700', labelRu: '500–700', min: 500, max: 700 },
  { id: 'gt700', labelRu: '700+', min: 700 },
];

/**
 * Отдельный фильтр «Мясо» (запрос владельца 2026-12-06: категории — только типы блюд,
 * все виды мяса, включая курицу и рыбу, живут в отдельном выпадающем фильтре).
 * Курица — dish.category='chicken', рыба — 'fish'; говядина/свинина/баранина/фарш
 * ищутся по тегам белка (dishProteins), поэтому супы и салаты с этим мясом тоже попадают.
 */
export type ProteinId = 'beef' | 'pork' | 'lamb' | 'mince';

/** Вариант фильтра «Мясо»: четыре вида мяса по тегам + курица/рыба по категории */
export type MeatFilterId = ProteinId | 'chicken' | 'fish';

export const MEAT_FILTERS: Array<{ id: MeatFilterId; labelRu: string; emoji: string }> = [
  { id: 'chicken', labelRu: 'Курица', emoji: '🍗' },
  { id: 'fish', labelRu: 'Рыба', emoji: '🐟' },
  { id: 'beef', labelRu: 'Говядина', emoji: '🥩' },
  { id: 'pork', labelRu: 'Свинина', emoji: '🐖' },
  { id: 'lamb', labelRu: 'Баранина', emoji: '🐑' },
  { id: 'mince', labelRu: 'Фарш', emoji: '🍡' },
];

/** Ключи для блюд вне PROTEIN_TAG_MAP (новые блюда с ингредиентами в бандле);
 *  консервативно: неоднозначные продукты («сосиски») тегов не получают */
const PROTEIN_KEYS: Record<ProteinId, string[]> = {
  beef: ['говядин', 'говяж', 'рибай', 'телят'],
  pork: ['свин', 'бекон', 'ветчин', 'пепперони', 'буженин', 'карбонад'],
  lamb: ['баранин', 'баран', 'ягня', 'бараний', 'люля'],
  mince: ['фарш', 'фрикадель', 'тефтел', 'биточк', 'кнели'],
};

const proteinCache = new Map<string, ProteinId[]>();

/** Виды мяса в блюде (для фильтра каталога); с кэшем — вызывается на каждую карточку */
export function dishProteins(dish: Dish): ProteinId[] {
  const cached = proteinCache.get(dish.id);
  if (cached) return cached;
  const baked = PROTEIN_TAG_MAP[dish.id] as readonly ProteinId[] | undefined;
  let tags: ProteinId[] = baked ? [...baked] : [];
  if (tags.length === 0 && dish.ingredients.length > 0) {
    const names = dish.ingredients.map((i) => i.name.toLowerCase());
    tags = (Object.entries(PROTEIN_KEYS) as Array<[ProteinId, string[]]>)
      .filter(([, keys]) => names.some((n) => keys.some((k) => n.includes(k))))
      .map(([t]) => t);
  }
  proteinCache.set(dish.id, tags);
  return tags;
}

/** Чипы фильтра сложности */
export const DIFFICULTY_META: Record<import('./dish-meta').Difficulty, {
  labelRu: string;
}> = {
  easy: { labelRu: 'Лёгкая' },
  medium: { labelRu: 'Средняя' },
  hard: { labelRu: 'Высокая' },
};

/** Диапазоны фильтра времени приготовления (чипы) */
export interface TimeRange {
  id: string;
  labelRu: string;
  max?: number;
}

export const TIME_RANGES: TimeRange[] = [
  { id: 'any', labelRu: 'Любое' },
  { id: 'le15', labelRu: 'до 15 мин', max: 15 },
  { id: 'le30', labelRu: 'до 30 мин', max: 30 },
  { id: 'le60', labelRu: 'до 60 мин', max: 60 },
];

// ============================================================================
// ПРОДУКТЫ: канонический справочник для скана холодильника, запасов и подбора
// ============================================================================

export interface FridgeProduct {
  name: string;
  emoji: string;
  /** подстроки (в нижнем регистре) для сопоставления с ингредиентами рецептов */
  keys: string[];
  /** показывать в мок-пуле «сканирование холодильника» */
  inFridge: boolean;
  /** показывать в подборке «пополнить запасы» */
  inShelf: boolean;
}

/*
 * Эмодзи подобраны по правилу «первая ассоциация русского покупателя».
 * Там, где точного эмодзи не существует, взято ближайшее по смыслу — это
 * осознанные допущения, а не ошибки:
 *   Свёкла 🍠, Кабачки 🥒, Тофу 🥡, Тесто 🥟, Сахар 🍬, Сухофрукты 🍇,
 *   Фарш 🥩, Сметана 🥄, Мидии 🦪 (нет отдельных эмодзи).
 * Семейные группы: белые напитки (Молоко/Сливки/Кефир/Йогурт) — 🥛,
 * зерно и крупы (Крупы/Мука/Гречка/Киноа/Овсяные хлопья) — 🌾, листовые
 * (Капуста/Шпинат/Салат/Нори) — 🥬.
 */
export const FRIDGE_PRODUCTS: FridgeProduct[] = [
  { name: 'Яйца', emoji: '🥚', keys: ['яйц'], inFridge: true, inShelf: false },
  { name: 'Молоко', emoji: '🥛', keys: ['молок'], inFridge: true, inShelf: false },
  { name: 'Сливки', emoji: '🥛', keys: ['сливк'], inFridge: true, inShelf: false },
  { name: 'Йогурт', emoji: '🥛', keys: ['йогурт'], inFridge: true, inShelf: false },
  { name: 'Творог', emoji: '🥣', keys: ['творог'], inFridge: true, inShelf: false },
  { name: 'Сметана', emoji: '🥄', keys: ['сметан'], inFridge: true, inShelf: false },
  { name: 'Сыр', emoji: '🧀', keys: ['сыр', 'пармезан', 'моцарелла', 'чеддер', 'фета', 'сулугуни', 'чечил', 'рокфор', 'рикотта', 'маскарпоне'], inFridge: true, inShelf: false },
  { name: 'Кефир', emoji: '🥛', keys: ['кефир', 'простокваш', 'ряженк', 'айран'], inFridge: true, inShelf: true },
  { name: 'Колбаса и копчёности', emoji: '🌭', keys: ['колбас', 'сосиск', 'сардельк', 'бекон', 'карбонад', 'буженин', 'копчён'], inFridge: true, inShelf: false },
  { name: 'Ветчина', emoji: '🥓', keys: ['ветчин'], inFridge: true, inShelf: false },
  { name: 'Масло сливочное', emoji: '🧈', keys: ['сливочное масло'], inFridge: false, inShelf: false },
  { name: 'Курица', emoji: '🍗', keys: ['кури', 'грудка', 'бедр', 'крылышк'], inFridge: true, inShelf: false },
  { name: 'Фарш', emoji: '🥩', keys: ['фарш'], inFridge: true, inShelf: false },
  { name: 'Говядина', emoji: '🥩', keys: ['говядин', 'рибай', 'вырезка'], inFridge: true, inShelf: false },
  { name: 'Свинина', emoji: '🥓', keys: ['свин', 'рёбр', 'ребр', 'отбивн'], inFridge: false, inShelf: false },
  { name: 'Лосось', emoji: '🐟', keys: ['лосос'], inFridge: true, inShelf: false },
  { name: 'Креветки', emoji: '🦐', keys: ['креветк'], inFridge: true, inShelf: false },
  { name: 'Тунец', emoji: '🐟', keys: ['тунец'], inFridge: true, inShelf: true },
  { name: 'Треска', emoji: '🐟', keys: ['треск', 'минтай', 'хек', 'путассу'], inFridge: false, inShelf: false },
  { name: 'Дорадо', emoji: '🐟', keys: ['дорадо'], inFridge: false, inShelf: false },
  { name: 'Кальмары', emoji: '🦑', keys: ['кальмар'], inFridge: false, inShelf: false },
  { name: 'Мидии', emoji: '🦪', keys: ['мидии'], inFridge: false, inShelf: false },
  { name: 'Тофу', emoji: '🥡', keys: ['тофу'], inFridge: true, inShelf: false },
  { name: 'Нут', emoji: '🫘', keys: ['нут'], inFridge: false, inShelf: true },
  { name: 'Фалафель', emoji: '🧆', keys: ['фалафел'], inFridge: false, inShelf: false },
  { name: 'Шампиньоны', emoji: '🍄', keys: ['шампиньон', 'гриб'], inFridge: true, inShelf: false },
  { name: 'Помидоры', emoji: '🍅', keys: ['томат', 'помидор'], inFridge: true, inShelf: false },
  { name: 'Огурцы', emoji: '🥒', keys: ['огурц'], inFridge: true, inShelf: false },
  { name: 'Болгарский перец', emoji: '🫑', keys: ['болгар'], inFridge: true, inShelf: false },
  { name: 'Лук', emoji: '🧅', keys: ['лук', 'шалот'], inFridge: true, inShelf: true },
  { name: 'Чеснок', emoji: '🧄', keys: ['чеснок'], inFridge: true, inShelf: true },
  { name: 'Морковь', emoji: '🥕', keys: ['морков'], inFridge: true, inShelf: true },
  // ⚠️ «батат» — НЕ картофель: раньше ключ 'батат' внутри Картофеля давал ложное
  // «из запасов» для фри из батата (баг-репорт 2026-11-26). Батат — отдельный продукт.
  { name: 'Картофель', emoji: '🥔', keys: ['картоф'], inFridge: true, inShelf: true },
  { name: 'Батат', emoji: '🍠', keys: ['батат'], inFridge: false, inShelf: true },
  { name: 'Свёкла', emoji: '🍠', keys: ['свёкл', 'свекл'], inFridge: false, inShelf: false },
  { name: 'Тыква', emoji: '🎃', keys: ['тыкв'], inFridge: false, inShelf: false },
  { name: 'Баклажаны', emoji: '🍆', keys: ['баклажан'], inFridge: false, inShelf: false },
  { name: 'Кабачки', emoji: '🥒', keys: ['кабачк', 'цуккини', 'патиссон'], inFridge: false, inShelf: false },
  { name: 'Капуста', emoji: '🥬', keys: ['капуст', 'кольраби', 'брюссельск', 'цветн'], inFridge: true, inShelf: true },
  { name: 'Сельдь', emoji: '🐟', keys: ['сельд', 'селёдк', 'иваси'], inFridge: false, inShelf: false },
  { name: 'Скумбрия', emoji: '🐟', keys: ['скумбри', 'макрель'], inFridge: false, inShelf: false },
  { name: 'Форель', emoji: '🐟', keys: ['форель', 'горбуш', 'кета', 'радужн', 'сёмг', 'семг'], inFridge: false, inShelf: false },
  { name: 'Баранина', emoji: '🥩', keys: ['баран', 'ягнят', 'люля'], inFridge: false, inShelf: false },
  { name: 'Крабовые палочки', emoji: '🦀', keys: ['крабов'], inFridge: true, inShelf: false },
  { name: 'Кукуруза', emoji: '🌽', keys: ['кукуруз'], inFridge: false, inShelf: true },
  { name: 'Зелёный горошек', emoji: '🫛', keys: ['горошек', 'горошк'], inFridge: false, inShelf: true },
  { name: 'Чечевица', emoji: '🫘', keys: ['чечевиц'], inFridge: false, inShelf: true },
  { name: 'Крупы', emoji: '🌾', keys: ['перлов', 'пшено', 'булгур', 'ячнев', 'манка', 'манной', 'горох', 'нут', 'кускус'], inFridge: false, inShelf: true },
  { name: 'Брокколи', emoji: '🥦', keys: ['брокколи', 'спаржа'], inFridge: true, inShelf: false },
  { name: 'Шпинат', emoji: '🥬', keys: ['шпинат'], inFridge: true, inShelf: false },
  { name: 'Салат', emoji: '🥬', keys: ['салат', 'латук'], inFridge: true, inShelf: false },
  { name: 'Зелень', emoji: '🌿', keys: ['базилик', 'зелень'], inFridge: true, inShelf: false },
  { name: 'Авокадо', emoji: '🥑', keys: ['авокадо'], inFridge: true, inShelf: false },
  { name: 'Лимон', emoji: '🍋', keys: ['лимон', 'лайм'], inFridge: true, inShelf: false },
  { name: 'Яблоко', emoji: '🍎', keys: ['яблок'], inFridge: true, inShelf: true },
  { name: 'Банан', emoji: '🍌', keys: ['банан'], inFridge: true, inShelf: true },
  { name: 'Ягоды', emoji: '🫐', keys: ['ягод', 'черник', 'малин', 'клубник', 'смородин', 'вишн', 'брусник', 'клюкв'], inFridge: true, inShelf: false },
  { name: 'Ананас', emoji: '🍍', keys: ['ананас'], inFridge: false, inShelf: false },
  { name: 'Оливки и маслины', emoji: '🫒', keys: ['оливк', 'маслин', 'каперс'], inFridge: false, inShelf: true },
  { name: 'Мёд', emoji: '🍯', keys: ['мёд', 'мед'], inFridge: false, inShelf: true },
  { name: 'Мука', emoji: '🌾', keys: ['мука', 'муки', 'крахмал'], inFridge: false, inShelf: true },
  { name: 'Сахар', emoji: '🍬', keys: ['сахар'], inFridge: false, inShelf: true },
  { name: 'Соль', emoji: '🧂', keys: ['соль'], inFridge: false, inShelf: true },
  { name: 'Рис', emoji: '🍚', keys: ['рис'], inFridge: false, inShelf: true },
  { name: 'Гречка', emoji: '🌾', keys: ['гречк'], inFridge: false, inShelf: true },
  { name: 'Киноа', emoji: '🌾', keys: ['киноа'], inFridge: false, inShelf: true },
  { name: 'Паста', emoji: '🍝', keys: ['паста', 'спагетти', 'лапша', 'макарон'], inFridge: false, inShelf: true },
  { name: 'Овсяные хлопья', emoji: '🌾', keys: ['овсян'], inFridge: false, inShelf: true },
  { name: 'Хлеб', emoji: '🥖', keys: ['хлеб', 'булочк', 'круассан', 'тортил', 'лаваш', 'сухар', 'багет', 'чиабатт'], inFridge: false, inShelf: true },
  { name: 'Печенье', emoji: '🍪', keys: ['печенье', 'бисквит', 'песочн'], inFridge: false, inShelf: true },
  { name: 'Сухофрукты', emoji: '🍇', keys: ['изюм', 'курага', 'чернослив', 'цукат', 'финик', 'инжир суш'], inFridge: false, inShelf: true },
  { name: 'Шоколад и какао', emoji: '🍫', keys: ['шоколад', 'какао', 'ганаш', 'нутелла', 'нутэлла'], inFridge: false, inShelf: true },
  { name: 'Тесто', emoji: '🥟', keys: ['тесто'], inFridge: false, inShelf: false },
  { name: 'Нори', emoji: '🥬', keys: ['нори'], inFridge: false, inShelf: true },
  { name: 'Орехи и семечки', emoji: '🥜', keys: ['орех', 'семечк', 'кунжут', 'чиа', 'гранол'], inFridge: false, inShelf: true },
  // Пасты-«ложные друзья» макарон: арахисовая паста раньше покрывалась продуктом
  // «Паста» по подстроке 'паста' (баг-репорт 2026-11-26). Теперь — отдельные продукты.
  { name: 'Арахисовая паста', emoji: '🥜', keys: ['арахис'], inFridge: false, inShelf: true },
  { name: 'Томатная паста', emoji: '🥫', keys: ['томатная паста', 'томат-паста'], inFridge: false, inShelf: true },
  { name: 'Соевый соус', emoji: '🍶', keys: ['соев'], inFridge: false, inShelf: true },
  { name: 'Соусы и заправки', emoji: '🥫', keys: ['соус', 'кетчуп', 'майонез', 'хумус', 'тахини', 'бальзам', 'паста том', 'том ям', 'тикка', 'горчиц', 'хрен', 'аджик', 'сироп'], inFridge: false, inShelf: true },
  { name: 'Бульон', emoji: '🥫', keys: ['бульон'], inFridge: false, inShelf: true },
  { name: 'Кокосовое молоко', emoji: '🥥', keys: ['кокос'], inFridge: false, inShelf: true },
  { name: 'Вино', emoji: '🍷', keys: ['вино'], inFridge: false, inShelf: true },
  { name: 'Пиво', emoji: '🍺', keys: ['пиво'], inFridge: false, inShelf: false },
];

/** Быстрый поиск продукта по имени (в нижнем регистре) */
export const PRODUCT_BY_NAME: Map<string, FridgeProduct> = new Map(
  FRIDGE_PRODUCTS.map((p) => [p.name.toLowerCase(), p]),
);

/**
 * Базовые ингредиенты, которые presumed «всегда есть дома»:
 * соль, перец, специи, масло, вода, зелень — не участвуют в подборе рецептов.
 * ВАЖНО: проверка «болгар» идёт первой — болгарский перец это реальный продукт.
 */
export function isBaseIngredient(name: string): boolean {
  const n = name.toLowerCase();
  if (n.includes('болгар')) return false;
  return /(соль|чёрн\S* перец|черн\S* перец|перец, |специ|приправ|масл|вода|мускат|лавров|паприк|зира|орегано|тимьян|розмарин|кунжут|имбирь|васаби|хлопья чили|ванил|укроп|петрушк|кинза|мята|лимонн|порошок|сода|разрыхл|дрожж|уксус|бальзам|кориц|куркум|кориандр|сунели|гвоздик|шафран|прованск|итальянск трав)/.test(
    n,
  );
}

/** Мок-пул «что распознаёт ИИ на фото холодильника» */
export const SCAN_POOL: string[] = FRIDGE_PRODUCTS.filter((p) => p.inFridge).map((p) => p.name);

/** Подборка «пополнить запасы» на экране шкафчика */
export const SHELF_POOL: string[] = FRIDGE_PRODUCTS.filter((p) => p.inShelf).map((p) => p.name);

/**
 * Старый демо-набор (13 позиций) — нужен migrate в store,
 * чтобы у гостей, которые его не трогали, остался только пример.
 */
export const LEGACY_DEFAULT_PANTRY: string[] = [
  'Мука',
  'Яйца',
  'Молоко',
  'Сахар',
  'Соль',
  'Рис',
  'Паста',
  'Лук',
  'Чеснок',
  'Морковь',
  'Помидоры',
  'Сыр',
  'Картофель',
];

/** Стартовый набор запасов: минимальный пример (сахар и соль), не полный холодильник */
export const DEFAULT_PANTRY: string[] = ['Сахар', 'Соль'];

import { DISHES_MORE } from './dishes-more';
import { DISHES_WORLD, WORLD_PRO_IDS } from './dishes-world';
import { DISHES_BEEF } from './dishes-beef';
import { DISHES_GAP_SOUPS } from './dishes-gap-soups';
import { DISHES_HIDDEN_100 } from './dishes-hidden-100';
import { DISHES_REGIONAL_100 } from './dishes-regional-100';
import { PROTEIN_TAG_MAP } from './protein-tags';

/** Полный массив до фильтра фото (экспорт для скриптов обслуживания: strip-pro-recipes и др.) */
export const ALL_DISHES: Dish[] = [
  {
    id: 'cottage-cheese-pancakes',
    nameEn: 'Cottage cheese pancakes with berries',
    nameRu: 'Домашние сырники с ягодами',
    category: 'breakfast',
    servings: 2,
    kcal: 490,
    bju: { p: 32, f: 23, c: 39 },
    image: '/dishes/cottage-cheese-pancakes.jpg',
    /* Граммовка — на 2 порции (150 г творога на порцию); КБЖУ на 1 порцию */
    ingredients: [
      { name: 'Творог 9%', qty: 300, unit: 'г' },
      { name: 'Яйцо', qty: 1, unit: 'шт' },
      { name: 'Мука', qty: 4, unit: 'ст. л.' },
      { name: 'Сахар', qty: 2, unit: 'ст. л.' },
      { name: 'Сметана', qty: 2, unit: 'ст. л.' },
      { name: 'Свежие ягоды', qty: 100, unit: 'г' },
    ],
    steps: [
      'Смешайте творог, яйцо, сахар и муку до однородного теста.',
      'Сформируйте небольшие сырники и обваляйте в муке.',
      'Обжарьте по 2–3 минуты с каждой стороны на среднем огне.',
      'Подавайте со сметаной и свежими ягодами.',
    ],
  },
  {
    id: 'shakshuka',
    nameEn: 'Shakshuka with eggs and feta',
    nameRu: 'Шакшука с фетой',
    category: 'breakfast',
    kcal: 450,
    bju: { p: 26, f: 24, c: 27 },
    image: '/dishes/shakshuka.jpg',
    /* Граммовка и КБЖУ согласованы (аудит 2026-12-04): было 3 яйца + 400 г томатов
       + 80 г феты при «350 ккал» — реальная калорийность была ~600 */
    ingredients: [
      { name: 'Яйца', qty: 2, unit: 'шт' },
      { name: 'Томаты в собственном соку', qty: 300, unit: 'г' },
      { name: 'Болгарский перец', qty: 1, unit: 'шт' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Фета', qty: 50, unit: 'г' },
      { name: 'Зира и паприка', qty: 0.5, unit: 'ч. л.' },
    ],
    steps: [
      'Обжарьте лук и перец до мягкости.',
      'Добавьте томаты и специи, тушите 10 минут.',
      'Сделайте лунки в соусе, влейте яйца, накройте крышкой на 5–7 минут.',
      'Посыпьте фетой и зеленью, подавайте с хлебом.',
    ],
  },
  {
    id: 'avocado-toast',
    nameEn: 'Avocado toast with poached egg',
    nameRu: 'Тост с авокадо и яйцом пашот',
    category: 'breakfast',
    servings: 2,
    kcal: 320,
    bju: { p: 15, f: 12, c: 38 },
    image: '/dishes/avocado-toast.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'oatmeal-bowl',
    nameEn: 'Oatmeal bowl with fresh fruits and nuts',
    nameRu: 'Овсяная каша с фруктами и орехами',
    category: 'breakfast',
    kcal: 690,
    bju: { p: 19, f: 22, c: 104 },
    image: '/dishes/oatmeal-bowl.jpg',
    /* КБЖУ пересчитаны по граммовке (аудит 2026-12-04): банан + яблоко + орехи
       и мёд — это честные ~700 ккал, а не 340 */
    ingredients: [
      { name: 'Овсяные хлопья', qty: 50, unit: 'г' },
      { name: 'Молоко или вода', qty: 250, unit: 'мл' },
      { name: 'Банан', qty: 1, unit: 'шт' },
      { name: 'Яблоко', qty: 1, unit: 'шт' },
      { name: 'Грецкие орехи', qty: 20, unit: 'г' },
      { name: 'Мёд', qty: 1, unit: 'ч. л.' },
    ],
    steps: [
      'Сварите овсянку на молоке 5–7 минут, помешивая.',
      'Нарежьте фрукты кусочками.',
      'Выложите кашу в боул, украсьте фруктами и орехами.',
      'Полейте мёдом и подавайте сразу.',
    ],
  },
  {
    id: 'cheese-ham-omelette',
    nameEn: 'Cheese and ham omelette',
    nameRu: 'Омлет с сыром и ветчиной',
    category: 'breakfast',
    /* КБЖУ по граммам (аудит 2026-12-11): было У 47 при почти нулевых углеводах */
    kcal: 520,
    bju: { p: 38, f: 38, c: 5 },
    image: '/dishes/cheese-ham-omelette.jpg',
    ingredients: [
      { name: 'Яйца', qty: 3, unit: 'шт' },
      { name: 'Молоко', qty: 50, unit: 'мл' },
      { name: 'Ветчина', qty: 60, unit: 'г' },
      { name: 'Сыр твёрдый', qty: 40, unit: 'г' },
      { name: 'Зелень, соль, перец' },
    ],
    steps: [
      'Взбейте яйца с молоком, солью и перцем до однородности.',
      'На среднем огне обжарьте кубики ветчины 1–2 минуты.',
      'Влейте яичную смесь, готовьте под крышкой 3–4 минуты до схватывания.',
      'Посыпьте сыром и зеленью, сложите пополам и прогрейте ещё минуту.',
    ],
  },
  {
    id: 'tuna-sandwich',
    nameEn: 'Tuna salad sandwich on whole wheat bread',
    nameRu: 'Сэндвич с тунцом на зерновом хлебе',
    category: 'breakfast',
    kcal: 380,
    bju: { p: 17, f: 14, c: 47 },
    image: '/dishes/tuna-sandwich.jpg',
    ingredients: [
      { name: 'Хлеб зерновой', qty: 2, unit: 'ломтика' },
      { name: 'Тунец в собственном соку', qty: 1, unit: 'банка' },
      { name: 'Йогурт греческий', qty: 2, unit: 'ст. л.' },
      { name: 'Огурец', qty: 0.5, unit: 'шт' },
      { name: 'Листья салата' },
      { name: 'Соль, перец' },
    ],
    steps: [
      'Слейте жидкость с тунца и разомните вилкой.',
      'Смешайте тунец с йогуртом, солью и перцем.',
      'Выложите на хлеб с огурцом и салатом.',
      'Накройте вторым ломтиком и разрежьте по диагонали.',
    ],
  },
  {
    id: 'greek-yogurt-granola',
    nameEn: 'Greek yogurt with honey and granola',
    nameRu: 'Греческий йогурт с гранолой и мёдом',
    category: 'breakfast',
    kcal: 290,
    bju: { p: 13, f: 11, c: 35 },
    image: '/dishes/greek-yogurt-granola.jpg',
    ingredients: [
      { name: 'Йогурт греческий', qty: 200, unit: 'г' },
      { name: 'Гранола', qty: 40, unit: 'г' },
      { name: 'Мёд', qty: 1, unit: 'ст. л.' },
      { name: 'Ягоды', note: 'горсть' },
      { name: 'Мята для украшения' },
    ],
    steps: [
      'Выложите йогурт в креманку.',
      'Добавьте слой гранолы.',
      'Полейте мёдом и добавьте ягоды.',
      'Украсьте мятой и подавайте.',
    ],
  },
  {
    id: 'spinach-cheese-pancake',
    nameEn: 'Cheese pancakes with spinach',
    nameRu: 'Сырный блин со шпинатом',
    category: 'breakfast',
    servings: 2,
    kcal: 330,
    bju: { p: 16, f: 12, c: 40 },
    image: '/dishes/spinach-cheese-pancake.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'croissant-salmon',
    nameEn: 'Croissant with salted salmon and cream cheese',
    nameRu: 'Круассан с лососем и творожным сыром',
    category: 'breakfast',
    kcal: 420,
    bju: { p: 19, f: 15, c: 52 },
    image: '/dishes/croissant-salmon.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'smoothie-bowl',
    nameEn: 'Smoothie bowl with chia seeds',
    nameRu: 'Смузи-боул с семенами чиа',
    category: 'breakfast',
    kcal: 280,
    bju: { p: 12, f: 9, c: 38 },
    image: '/dishes/smoothie-bowl.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'chicken-teriyaki',
    nameEn: 'Chicken Teriyaki with rice and sesame',
    nameRu: 'Курица Терияки с рисом и кунжутом',
    category: 'chicken',
    servings: 2,
    kcal: 720,
    bju: { p: 42, f: 26, c: 80 },
    image: '/dishes/chicken-teriyaki.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'caesar-salad',
    nameEn: 'Caesar salad with grilled chicken breast',
    nameRu: 'Салат Цезарь с курицей гриль',
    category: 'chicken',
    /* КБЖУ ближе к граммам (аудит 2026-12-11): жир был занижен */
    kcal: 520,
    bju: { p: 48, f: 28, c: 20 },
    image: '/dishes/caesar-salad.jpg',
    ingredients: [
      { name: 'Куриная грудка', qty: 150, unit: 'г' },
      { name: 'Салат романо', qty: 1, unit: 'пучок' },
      { name: 'Пармезан', qty: 30, unit: 'г' },
      { name: 'Сухарики', qty: 30, unit: 'г' },
      { name: 'Соус цезарь', qty: 2, unit: 'ст. л.' },
      { name: 'Соль, перец' },
    ],
    steps: [
      'Посолите и поперчите грудку, дайте полежать 5 минут.',
      'Обжарьте на гриле или сковороде по 4–5 минут с каждой стороны до готовности; дайте отдохнуть 3 минуты и нарежьте.',
      'Промойте и обсушите романо, нарвите руками в миску.',
      'Заправьте соусом цезарь и аккуратно перемешайте.',
      'Сверху выложите курицу, тонкие стружки пармезана и сухарики.',
    ],
  },
  {
    id: 'sweet-sour-chicken',
    nameEn: 'Sweet and sour chicken with bell peppers',
    nameRu: 'Курица в кисло-сладком соусе с перцем',
    category: 'chicken',
    servings: 2,
    kcal: 540,
    bju: { p: 54, f: 21, c: 34 },
    image: '/dishes/sweet-sour-chicken.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'chicken-mushroom-pasta',
    nameEn: 'Creamy mushroom and chicken pasta',
    nameRu: 'Паста с курицей и грибами в сливках',
    category: 'chicken',
    servings: 2,
    kcal: 580,
    bju: { p: 40, f: 26, c: 46 },
    image: '/dishes/chicken-mushroom-pasta.jpg',
    ingredients: [
      { name: 'Паста', qty: 200, unit: 'г' },
      { name: 'Куриная грудка', qty: 250, unit: 'г' },
      { name: 'Шампиньоны', qty: 200, unit: 'г' },
      { name: 'Сливки 20%', qty: 150, unit: 'мл' },
      { name: 'Пармезан', qty: 30, unit: 'г' },
      { name: 'Чеснок', qty: 1, unit: 'зубчик' },
      { name: 'Соль, перец' },
    ],
    steps: [
      'Отварите пасту в подсоленной воде до аль денте, отлейте немного воды.',
      'Нарежьте грудку кубиками, обжарьте до румяности 5–6 минут; посолите и поперчите.',
      'Добавьте нарезанные шампиньоны и чеснок, жарьте ещё 4–5 минут.',
      'Влейте сливки, тушите 3–4 минуты до лёгкого загустения.',
      'Смешайте с пастой, при необходимости разбавьте водой от пасты; посыпьте пармезаном.',
    ],
  },
  {
    id: 'bbq-chicken-wings',
    nameEn: 'Baked chicken wings with BBQ sauce',
    nameRu: 'Запечённые куриные крылышки BBQ',
    category: 'chicken',
    servings: 2,
    kcal: 560,
    bju: { p: 58, f: 23, c: 30 },
    image: '/dishes/bbq-chicken-wings.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'chicken-noodle-soup',
    nameEn: 'Chicken noodle soup',
    nameRu: 'Куриный суп с лапшой',
    category: 'chicken',
    servings: 2,
    kcal: 320,
    bju: { p: 22, f: 13, c: 29 },
    image: '/dishes/chicken-noodle-soup.jpg',
    /* Граммовка и КБЖУ согласованы (аудит 2026-12-04): было 300 г бёдер + 80 г
       сухой лапши при «350 ккал» — реальная калорийность была ~720 */
    ingredients: [
      { name: 'Куриные бёдра', qty: 200, unit: 'г' },
      { name: 'Лапша', qty: 60, unit: 'г' },
      { name: 'Морковь', qty: 1, unit: 'шт' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Лавровый лист, зелень' },
    ],
    steps: [
      'Сварите бульон из курицы 30 минут, снимая пену.',
      'Добавьте морковь и лук, варите 10 минут.',
      'Всыпьте лапшу, готовьте 5–7 минут.',
      'Добавьте зелень и подавайте.',
    ],
  },
  {
    id: 'grilled-chicken-broccoli',
    nameEn: 'Grilled chicken breast with steamed broccoli',
    nameRu: 'Куриная грудка гриль с брокколи',
    category: 'chicken',
    kcal: 320,
    bju: { p: 33, f: 13, c: 18 },
    image: '/dishes/grilled-chicken-broccoli.jpg',
    ingredients: [
      { name: 'Куриная грудка', qty: 250, unit: 'г' },
      { name: 'Брокколи', qty: 200, unit: 'г' },
      { name: 'Оливковое масло', qty: 1, unit: 'ст. л.' },
      { name: 'Паприка, соль, перец' },
      { name: 'Лимон', qty: 0.5, unit: 'шт' },
    ],
    steps: [
      'Замаринуйте грудку в масле и специях на 15 минут.',
      'Обжарьте на гриль-сковороде по 5 минут с каждой стороны.',
      'Брокколи готовьте на пару 5 минут.',
      'Подавайте с долькой лимона.',
    ],
  },
  {
    id: 'chicken-tikka-masala',
    nameEn: 'Chicken Tikka Masala with rice',
    nameRu: 'Курица Тикка Масала с рисом',
    category: 'chicken',
    servings: 2,
    kcal: 740,
    bju: { p: 42, f: 34, c: 66 },
    image: '/dishes/chicken-tikka-masala.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'chicken-fajitas',
    nameEn: 'Chicken fajitas with tortillas',
    nameRu: 'Куриный фахитас с тортильями',
    category: 'chicken',
    servings: 2,
    kcal: 510,
    bju: { p: 51, f: 20, c: 32 },
    image: '/dishes/chicken-fajitas.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'chicken-stir-fry',
    nameEn: 'Chicken and vegetable stir fry',
    nameRu: 'Курица вок с овощами',
    category: 'chicken',
    servings: 2,
    kcal: 470,
    bju: { p: 49, f: 19, c: 26 },
    image: '/dishes/chicken-stir-fry.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'pasta-carbonara',
    nameEn: 'Pasta Carbonara with crispy bacon',
    nameRu: 'Паста Карбонара с хрустящим беконом',
    category: 'meat',
    /* servings: 2 — граммовка на двоих; КБЖУ на 1 порцию (аудит 2026-12-11) */
    servings: 2,
    kcal: 620,
    bju: { p: 35, f: 32, c: 44 },
    image: '/dishes/pasta-carbonara.jpg',
    ingredients: [
      { name: 'Спагетти', qty: 200, unit: 'г' },
      { name: 'Бекон', qty: 120, unit: 'г' },
      { name: 'Яичные желтки', qty: 3, unit: 'шт' },
      { name: 'Пармезан', qty: 50, unit: 'г' },
      { name: 'Чеснок', qty: 1, unit: 'зубчик' },
      { name: 'Соль, чёрный перец' },
    ],
    steps: [
      'Вскипятите воду с солью и отварите спагетти до аль денте; отлейте ½ стакана воды от пасты.',
      'Обжарьте бекон на сухой сковороде 6–8 минут до хрустящей корочки; чеснок раздавите и прогрейте 20 секунд, затем уберите.',
      'Смешайте желтки с тёртым пармезаном и щедро помолотым перцем в пасту.',
      'Снимите сковороду с огня, добавьте горячую пасту и бекон, влейте желтково-сырную смесь.',
      'Быстро перемешайте, добавляя воду от пасты по ложке, пока соус не станет кремовым — без кипячения, иначе желтки свернутся.',
      'Подавайте сразу с пармезаном и перцем.',
    ],
  },
  {
    id: 'beef-steak',
    nameEn: 'Juicy beef steak with rosemary and garlic',
    nameRu: 'Стейк из говядины с розмарином',
    category: 'meat',
    kcal: 800,
    bju: { p: 58, f: 62, c: 2 },
    image: '/dishes/beef-steak.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'soba-beef',
    nameEn: 'Soba noodles with beef and vegetables',
    nameRu: 'Лапша соба с говядиной и овощами',
    category: 'meat',
    kcal: 520,
    bju: { p: 50, f: 23, c: 28 },
    image: '/dishes/soba-beef.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'beef-burger',
    nameEn: 'Classic beef burger with melted cheese',
    nameRu: 'Классический бургер с говядиной',
    category: 'meat',
    kcal: 780,
    bju: { p: 42, f: 47, c: 47 },
    image: '/dishes/beef-burger.jpg',
    ingredients: [], ingCount: 7,
    steps: [], stepCount: 4,
  },
  {
    id: 'spaghetti-bolognese',
    nameEn: 'Spaghetti Bolognese with parmesan',
    nameRu: 'Спагетти Болоньезе с пармезаном',
    category: 'meat',
    servings: 3,
    kcal: 580,
    bju: { p: 30, f: 25, c: 58 },
    image: '/dishes/spaghetti-bolognese.jpg',
    ingredients: [
      { name: 'Спагетти', qty: 200, unit: 'г' },
      { name: 'Фарш говяжий', qty: 300, unit: 'г' },
      { name: 'Томаты в соку', qty: 400, unit: 'г' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Морковь', qty: 1, unit: 'шт' },
      { name: 'Пармезан', qty: 40, unit: 'г' },
      { name: 'Базилик, соль, перец' },
    ],
    steps: [
      'Мелко нарежьте лук и морковь, обжарьте на среднем огне 5–7 минут до мягкости.',
      'Добавьте фарш, разбивайте комочки лопаткой, жарьте 7–8 минут до изменения цвета.',
      'Влейте томаты в соку, посолите, поперчите и тушите 20–30 минут под крышкой.',
      'Параллельно отварите спагетти в подсоленной воде до аль денте.',
      'Смешайте пасту с соусом, посыпьте пармезаном и базиликом.',
    ],
  },
  {
    id: 'bbq-pork-ribs',
    nameEn: 'Pork ribs with BBQ glaze',
    nameRu: 'Свиные рёбрышки барбекю',
    category: 'meat',
    servings: 2,
    kcal: 680,
    bju: { p: 48, f: 42, c: 26 },
    image: '/dishes/bbq-pork-ribs.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'beef-stroganoff',
    nameEn: 'Beef Stroganoff with mashed potatoes',
    nameRu: 'Бефстроганов с картофельным пюре',
    category: 'meat',
    servings: 2,
    kcal: 620,
    bju: { p: 57, f: 26, c: 40 },
    image: '/dishes/beef-stroganoff.jpg',
    ingredients: [
      { name: 'Говяжья вырезка', qty: 300, unit: 'г' },
      { name: 'Шампиньоны', qty: 200, unit: 'г' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Сметана', qty: 3, unit: 'ст. л.' },
      { name: 'Картофель', qty: 500, unit: 'г' },
      { name: 'Молоко, масло' },
    ],
    steps: [
      'Отварите картофель и сделайте пюре с молоком.',
      'Обжарьте полоски говядины на сильном огне 3 минуты.',
      'Добавьте лук и грибы, жарьте до мягкости.',
      'Влейте сметану, тушите 5 минут и подавайте с пюре.',
    ],
  },
  {
    id: 'pork-chops',
    nameEn: 'Pork chops with roasted potatoes',
    nameRu: 'Свиная отбивная с запечённым картофелем',
    category: 'meat',
    servings: 2,
    kcal: 700,
    bju: { p: 32, f: 46, c: 39 },
    image: '/dishes/pork-chops.jpg',
    ingredients: [
      { name: 'Свиные отбивные', qty: 2, unit: 'шт' },
      { name: 'Картофель', qty: 400, unit: 'г' },
      { name: 'Розмарин', qty: 2, unit: 'веточки' },
      { name: 'Оливковое масло', qty: 2, unit: 'ст. л.' },
      { name: 'Чеснок', qty: 3, unit: 'зубчика' },
    ],
    steps: [
      'Отбейте отбивные, посолите и поперчите.',
      'Картофель нарежьте дольками и запекайте с розмарином 35 минут при 200°C.',
      'Жарьте отбивные по 4 минуты с каждой стороны.',
      'Дайте отдохнуть 3 минуты и подавайте с картофелем.',
    ],
  },
  {
    id: 'meatballs-tomato',
    nameEn: 'Meatballs in tomato sauce',
    nameRu: 'Мясные тефтели в томатном соусе',
    category: 'meat',
    servings: 3,
    kcal: 420,
    bju: { p: 28, f: 22, c: 28 },
    image: '/dishes/meatballs-tomato.jpg',
    ingredients: [
      { name: 'Фарш смешанный', qty: 400, unit: 'г' },
      { name: 'Рис', qty: 60, unit: 'г' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Томаты в соку', qty: 400, unit: 'г' },
      { name: 'Сметана', qty: 2, unit: 'ст. л.' },
      { name: 'Лавровый лист, соль, перец' },
    ],
    steps: [
      'Рис отварите до полуготовности (около 10 минут), остудите.',
      'Смешайте фарш с рисом, мелко нарезанным луком, солью и перцем; сформируйте тефтели.',
      'Слегка обжарьте тефтели со всех сторон 3–4 минуты.',
      'Залейте томатами в соку, добавьте сметану и лавровый лист.',
      'Тушите под крышкой на медленном огне 25 минут.',
    ],
  },
  {
    id: 'beef-tacos',
    nameEn: 'Beef tacos with fresh salsa',
    nameRu: 'Тако с говядиной и сальсой',
    category: 'meat',
    servings: 3,
    kcal: 520,
    bju: { p: 26, f: 23, c: 51 },
    image: '/dishes/beef-tacos.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'baked-salmon-quinoa',
    nameEn: 'Baked salmon with quinoa and lemon',
    nameRu: 'Запечённый лосось с киноа и лимоном',
    category: 'fish',
    servings: 2,
    kcal: 520,
    bju: { p: 53, f: 18, c: 37 },
    image: '/dishes/baked-salmon-quinoa.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'baked-dorado',
    nameEn: 'Baked Dorado fish with herbs and lemon',
    nameRu: 'Запечённая дорадо с травами',
    category: 'fish',
    kcal: 360,
    bju: { p: 38, f: 20, c: 6 },
    image: '/dishes/baked-dorado.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'shrimp-pasta',
    nameEn: 'Shrimp pasta in garlic butter sauce',
    nameRu: 'Паста с креветками в чесночном соусе',
    category: 'fish',
    servings: 2,
    kcal: 570,
    bju: { p: 27, f: 29, c: 49 },
    image: '/dishes/shrimp-pasta.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'sushi-set',
    nameEn: 'Assorted sushi rolls set',
    nameRu: 'Сет суши-роллов',
    category: 'fish',
    servings: 4,
    kcal: 420,
    bju: { p: 16, f: 13, c: 60 },
    image: '/dishes/sushi-set.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'poke-bowl',
    nameEn: 'Poke bowl with fresh raw salmon',
    nameRu: 'Поке-боул с лососем',
    category: 'fish',
    servings: 2,
    kcal: 510,
    bju: { p: 24, f: 18, c: 63 },
    image: '/dishes/poke-bowl.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'fried-calamari',
    nameEn: 'Fried calamari rings with sauce',
    nameRu: 'Жареные кольца кальмара с соусом',
    category: 'fish',
    servings: 2,
    kcal: 390,
    bju: { p: 36, f: 12, c: 35 },
    image: '/dishes/fried-calamari.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'tuna-steak-sesame',
    nameEn: 'Grilled tuna steak with sesame crust',
    nameRu: 'Стейк тунца в кунжутной корочке',
    category: 'fish',
    kcal: 410,
    bju: { p: 43, f: 14, c: 28 },
    image: '/dishes/tuna-steak-sesame.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'mussels-cream',
    nameEn: 'Mussels in creamy white wine sauce',
    nameRu: 'Мидии в сливочном соусе с вином',
    category: 'fish',
    servings: 2,
    kcal: 380,
    bju: { p: 40, f: 13, c: 26 },
    image: '/dishes/mussels-cream.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'tom-yum',
    nameEn: 'Tom Yum soup with shrimps',
    nameRu: 'Суп Том Ям с креветками',
    category: 'fish',
    servings: 2,
    kcal: 350,
    bju: { p: 33, f: 11, c: 30 },
    image: '/dishes/tom-yum.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'fish-and-chips',
    nameEn: 'Fish and chips with tartar sauce',
    nameRu: 'Фиш-энд-чипс с тартаром',
    category: 'fish',
    servings: 2,
    kcal: 780,
    bju: { p: 36, f: 32, c: 84 },
    image: '/dishes/fish-and-chips.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'crispy-tofu',
    nameEn: 'Asian style crispy tofu with rice',
    nameRu: 'Тофу в азиатском стиле с рисом',
    category: 'veg',
    servings: 2,
    kcal: 440,
    bju: { p: 17, f: 18, c: 53 },
    image: '/dishes/crispy-tofu.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'pumpkin-soup',
    nameEn: 'Creamy pumpkin soup with pumpkin seeds',
    nameRu: 'Крем-суп из тыквы с семечками',
    category: 'veg',
    servings: 3,
    kcal: 230,
    bju: { p: 9, f: 9, c: 28 },
    image: '/dishes/pumpkin-soup.jpg',
    ingredients: [
      { name: 'Тыква', qty: 600, unit: 'г' },
      { name: 'Лук', qty: 1, unit: 'шт' },
      { name: 'Сливки', qty: 100, unit: 'мл' },
      { name: 'Овощной бульон', qty: 400, unit: 'мл' },
      { name: 'Тыквенные семечки', qty: 2, unit: 'ст. л.' },
      { name: 'Мускатный орех' },
    ],
    steps: [
      'Обжарьте лук, добавьте кубики тыквы.',
      'Влейте бульон и варите 20 минут до мягкости.',
      'Пробейте блендером со сливками до кремовости.',
      'Подавайте с семечками и каплей сливок.',
    ],
  },
  {
    id: 'greek-salad',
    nameEn: 'Greek salad with feta cheese and olives',
    nameRu: 'Греческий салат с фетой',
    category: 'veg',
    servings: 2,
    kcal: 260,
    bju: { p: 11, f: 20, c: 9 },
    image: '/dishes/greek-salad.jpg',
    ingredients: [
      { name: 'Помидоры', qty: 3, unit: 'шт' },
      { name: 'Огурец', qty: 1, unit: 'шт' },
      { name: 'Фета', qty: 100, unit: 'г' },
      { name: 'Оливки', note: 'горсть' },
      { name: 'Красный лук', qty: 0.25, unit: 'шт' },
      { name: 'Оливковое масло, орегано' },
    ],
    steps: [
      'Нарежьте помидоры и огурец крупными кусками.',
      'Добавьте лук полукольцами и оливки.',
      'Полейте оливковым маслом и посыпьте орегано.',
      'Сверху положите целый пласт феты.',
    ],
  },
  {
    id: 'margherita-pizza',
    nameEn: 'Margherita pizza with fresh basil',
    nameRu: 'Пицца Маргарита с базиликом',
    category: 'veg',
    servings: 2,
    kcal: 580,
    bju: { p: 23, f: 24, c: 68 },
    image: '/dishes/margherita-pizza.jpg',
    ingredients: [
      { name: 'Тесто для пиццы', qty: 250, unit: 'г' },
      { name: 'Томаты в соку', qty: 150, unit: 'г' },
      { name: 'Моцарелла', qty: 150, unit: 'г' },
      { name: 'Базилик', note: 'пучок' },
      { name: 'Оливковое масло', qty: 1, unit: 'ст. л.' },
    ],
    steps: [
      'Разогрейте духовку с противнем до 250°C.',
      'Раскатайте тесто и смажьте томатным соусом.',
      'Выложите моцареллу и запекайте 8–10 минут.',
      'Украсьте базиликом и оливковым маслом.',
    ],
  },
  {
    id: 'falafel-wrap',
    nameEn: 'Falafel wrap with fresh vegetables',
    nameRu: 'Ролл с фалафелем и овощами',
    category: 'veg',
    servings: 2,
    kcal: 460,
    bju: { p: 18, f: 19, c: 54 },
    image: '/dishes/falafel-wrap.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'mushroom-risotto',
    nameEn: 'Mushroom risotto with parmesan',
    nameRu: 'Грибное ризотто с пармезаном',
    category: 'veg',
    servings: 2,
    kcal: 540,
    bju: { p: 21, f: 22, c: 65 },
    image: '/dishes/mushroom-risotto.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'roasted-roots',
    nameEn: 'Roasted root vegetables with thyme',
    nameRu: 'Запечённые корнеплоды с тимьяном',
    category: 'veg',
    servings: 3,
    kcal: 260,
    bju: { p: 10, f: 11, c: 30 },
    image: '/dishes/roasted-roots.jpg',
    ingredients: [
      { name: 'Морковь', qty: 3, unit: 'шт' },
      { name: 'Свёкла', qty: 2, unit: 'шт' },
      { name: 'Пастернак', qty: 2, unit: 'шт' },
      { name: 'Оливковое масло', qty: 2, unit: 'ст. л.' },
      { name: 'Тимьян', qty: 4, unit: 'веточки' },
      { name: 'Мёд', qty: 1, unit: 'ч. л.' },
    ],
    steps: [
      'Нарежьте корнеплоды крупными брусками.',
      'Смешайте с маслом, тимьяном и солью.',
      'Запекайте при 200°C 35–40 минут.',
      'Сбрызните мёдом перед подачей.',
    ],
  },
  {
    id: 'caprese-salad',
    nameEn: 'Caprese salad with tomatoes and mozzarella',
    nameRu: 'Салат Капрезе с моцареллой',
    category: 'veg',
    servings: 3,
    kcal: 290,
    bju: { p: 13, f: 23, c: 8 },
    image: '/dishes/caprese-salad.jpg',
    ingredients: [], ingCount: 5,
    steps: [], stepCount: 4,
  },
  {
    id: 'eggplant-parmesan',
    nameEn: 'Eggplant parmesan baked with cheese',
    nameRu: 'Баклажаны пармиджано',
    category: 'veg',
    servings: 2,
    kcal: 420,
    bju: { p: 16, f: 17, c: 51 },
    image: '/dishes/eggplant-parmesan.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  {
    id: 'buddha-bowl',
    nameEn: 'Buddha bowl with chickpeas and sweet potato',
    nameRu: 'Боул с нутом и бататом',
    category: 'veg',
    servings: 2,
    kcal: 470,
    bju: { p: 18, f: 18, c: 59 },
    image: '/dishes/buddha-bowl.jpg',
    ingredients: [], ingCount: 6,
    steps: [], stepCount: 4,
  },
  // ==================== v3: +50 оригинальных домашних рецептов ====================
  ...DISHES_MORE,
  // ==================== v4: +300 блюд 9 мировых кухонь ====================
  ...DISHES_WORLD,
  ...DISHES_BEEF,
  // ==================== добор слабых категорий (супы / завтраки / рыба) ====================
  ...DISHES_GAP_SOUPS,
  // ==================== 100 домашних рецептов: фото в public/dishes, каталог открыт ====================
  ...DISHES_HIDDEN_100,
  // ==================== новая партия 100 региональных блюд: фото в public/dishes, каталог открыт ====================
  ...DISHES_REGIONAL_100,
];

// ==================== Кухни: тип и подписи фильтра ====================

export type CuisineId =
  | 'russian'
  | 'mediterranean'
  | 'italian'
  | 'thai'
  | 'chinese'
  | 'japanese'
  | 'american'
  | 'mexican'
  | 'indian'
  | 'korean';

export const CUISINE_META: Record<CuisineId, { labelRu: string; emoji: string }> = {
  russian: { labelRu: 'Русская', emoji: '🫕' },
  mediterranean: { labelRu: 'Средиземноморская', emoji: '🫒' },
  italian: { labelRu: 'Итальянская', emoji: '🍝' },
  thai: { labelRu: 'Тайская', emoji: '🍜' },
  chinese: { labelRu: 'Китайская', emoji: '🥡' },
  japanese: { labelRu: 'Японская', emoji: '🍱' },
  american: { labelRu: 'Американская', emoji: '🍔' },
  mexican: { labelRu: 'Мексиканская', emoji: '🌮' },
  indian: { labelRu: 'Индийская', emoji: '🍛' },
  korean: { labelRu: 'Корейская', emoji: '🌶️' },
};

/** Кухни существующих 100 блюд (по умолчанию — русская) */
const CUISINE_OVERRIDES: Partial<Record<CuisineId, string[]>> = {
  mediterranean: ['shakshuka', 'greek-salad', 'falafel-wrap', 'baked-dorado', 'fried-calamari', 'mussels-cream', 'tuna-steak-sesame', 'pumpkin-soup', 'ratatouille', 'garlic-shrimp', 'croissant-salmon', 'lyulya-kebab', 'greek-yogurt-granola', 'baked-salmon-quinoa'],
  italian: ['pasta-carbonara', 'spaghetti-bolognese', 'margherita-pizza', 'caprese-salad', 'mushroom-risotto', 'eggplant-parmesan', 'pepperoni-pizza', 'bruschetta', 'chicken-mushroom-pasta', 'shrimp-pasta'],
  thai: ['tom-yum'],
  japanese: ['sushi-set', 'poke-bowl', 'soba-beef', 'chicken-teriyaki'],
  chinese: ['sweet-sour-chicken', 'chicken-stir-fry'],
  american: ['beef-burger', 'bbq-pork-ribs', 'fish-and-chips', 'ny-cheesecake', 'brownies', 'bbq-chicken-wings', 'tuna-sandwich', 'blueberry-muffins', 'banana-bread', 'caesar-salad', 'avocado-toast', 'smoothie-bowl'],
  mexican: ['beef-tacos', 'chicken-fajitas'],
  indian: ['chicken-tikka-masala'],
  korean: ['korean-carrot'],
};

const CUISINE_BY_ID: Map<string, CuisineId> = new Map(
  Object.entries(CUISINE_OVERRIDES).flatMap(([c, ids]) =>
    (ids ?? []).map((id) => [id, c as CuisineId]),
  ),
);

// ============ Free (ЛАЙТ) / PRO: домашняя классика бесплатно, ресторанная коллекция + кухни мира — PRO ============

/**
 * Авторская коллекция PRO: блюда видны в каталоге (фото, название, ккал),
 * но ингредиенты и шаги открываются по подписке PRO.
 *
 * Разделение ЛАЙТ/PRO по категориям и количеству (решение пользователя 2026-11-05):
 *   ЛАЙТ (бесплатно) — повседневная домашняя кухня, ~60% каталога;
 *   PRO — ресторанные хиты базовой коллекции по квотам ниже + КУХНИ МИРА ЦЕЛИКОМ
 *   (WORLD_PRO_IDS), ~40% каталога. Квота на базовую коллекцию:
 *     Завтраки 4 · Салаты/закуски 3 · Овощи 8 · Курица 6 · Мясо/гриль 7 ·
 *     Рыба/морепродукты 14 · Выпечка/десерты 3  =  45 базовых + 54 мира.
 * Правило отбора: PRO — «как в ресторане» (стейки, морепродукты, десерты кафе),
 * ЛАЙТ — домашняя классика (пельмени, драники, супы, паста, котлеты).
 */
export const PRO_DISH_IDS: ReadonlySet<string> = new Set([
  // Завтраки и перекусы (4): ресторанные завтраки и смузи
  'avocado-toast',
  'smoothie-bowl',
  'croissant-salmon',
  'spinach-cheese-pancake',
  // Салаты и закуски (3): ресторанные закуски
  'bruschetta',
  'cobb-salad',
  'salade-nicoise',
  // Овощи и гарниры (8): ресторанные вегетарианские позиции
  'julienne',
  'ratatouille',
  'mushroom-risotto',
  'eggplant-parmesan',
  'crispy-tofu',
  'falafel-wrap',
  'buddha-bowl',
  'caprese-salad',
  // Курица (6): кухни ресторанов и стритфуд
  'chicken-tikka-masala',
  'chicken-teriyaki',
  'chicken-stir-fry',
  'sweet-sour-chicken',
  'chicken-fajitas',
  'bbq-chicken-wings',
  // Мясо и гриль (7): стейки и гриль — витрина PRO
  'beef-steak',
  'beef-burger',
  'bbq-pork-ribs',
  'pork-french',
  'lyulya-kebab',
  'beef-tacos',
  'soba-beef',
  // Рыба и морепродукты (14): морепродукты — главный премиум-раздел
  'tom-yum',
  'poke-bowl',
  'sushi-set',
  'mussels-cream',
  'tuna-steak-sesame',
  'fried-calamari',
  'baked-dorado',
  'baked-salmon-quinoa',
  'shrimp-pasta',
  'garlic-shrimp',
  'fish-and-chips',
  'cajun-shrimp-pasta',
  'shrimp-saganaki',
  'salt-pepper-shrimp',
  // Выпечка и десерты (3): кондитерская и пицца
  'pepperoni-pizza',
  'adjarian-khachapuri',
  'ny-cheesecake',
  // Кухни мира: авторская коллекция целиком
  ...WORLD_PRO_IDS,
  // Партия B01 «Говядина × 30»: ресторанные и авторские позиции (30%)
  'goan-beef-vindaloo',
  'kerala-beef-biryani',
  'birria-quesatacos',
  'osso-buco',
  'hongshao-beef',
  'panang-beef-curry',
  'stifado-beef',
  'bbq-beef-brisket',
  'braised-beef-short-ribs',
  // Партия 100: ресторанные и премиальные позиции, остальное — домашняя классика (Lite)
  'poached-egg-rye-cheese',
  'creamy-salmon-soup',
  'pike-perch-quenelle-soup',
  'lamb-shashlik',
  'lamb-kazan-kebab',
  'duck-breast-orange',
  'steamed-pink-salmon-veg',
  'squid-sour-cream',
  'turkey-baked-apples',
  'baked-pike-perch-onion',
  // Новая партия 100: ресторанные и кафе-позиции, остальное — домашняя классика (Lite)
  'honey-mustard-chicken-wings',
  'turkey-roll-spinach-cheese',
  'udon-wok-chicken-veg',
  'chicken-broccoli-quiche',
  'chia-pudding-mango',
  'tiramisu-glasses',
  'satsivi-chicken-walnuts',
  'chakapuli-lamb-tarragon',
  'botvinya-red-fish',
  'fish-kulebyaka',
]);

// Фото-манифест: карточки без фото скрыты (решение пользователя 2026-10-31),
// появляются автоматически по мере добавления фото (манифест пересобирается prebuild'ом).
import { PHOTO_IDS } from './photo-manifest';

/** Блюда, фото которых ещё нет — ждут генерации, в каталоге не показываются */
export const PENDING_PHOTO_IDS: ReadonlySet<string> = new Set(
  ALL_DISHES.map((d) => d.id).filter((id) => !PHOTO_IDS.has(id)),
);

export const PRO_DISHES_COUNT = [...PRO_DISH_IDS].filter((id) => PHOTO_IDS.has(id)).length;
export const FREE_DISHES_COUNT =
  ALL_DISHES.filter((d) => !PRO_DISH_IDS.has(d.id) && PHOTO_IDS.has(d.id)).length;

/** Итоговый каталог: каждому блюду присвоены тир free/pro, кухня и мета времени/сложности.
 *  Без фото — скрыто (PHOTO_IDS собирает скрипт make-photo-manifest.mjs). */
export const DISHES: Dish[] = ALL_DISHES.filter((d) => PHOTO_IDS.has(d.id)).map((d) => ({
  ...d,
  cuisine: (d.cuisine ?? CUISINE_BY_ID.get(d.id) ?? 'russian') as Dish['cuisine'],
  tier: PRO_DISH_IDS.has(d.id) ? ('pro' as const) : undefined,
  timeMin: DISH_META[d.id]?.timeMin,
  difficulty: DISH_META[d.id]?.difficulty,
}));
