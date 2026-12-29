/**
 * Подбор рецептов по имеющимся продуктам.
 * Используется на экране сканирования («что приготовить из фото холодильника»)
 * и на экране запасов («что приготовить из шкафчика»).
 */
import {
  DISHES,
  FRIDGE_PRODUCTS,
  PRODUCT_BY_NAME,
  SHELF_POOL,
  isBaseIngredient,
  type Dish,
} from '../data/dishes';
import { useMemo } from 'react';
import { useAppStore } from '../store/useAppStore';
import { daysLeft } from './utils';

/** Запасы без просроченных продуктов — только из них подбираем рецепты */
export function freshPantry(pantry: string[], expiry: Record<string, string>): string[] {
  return pantry.filter((name) => {
    const iso = expiry[name];
    if (!iso) return true;
    const days = daysLeft(iso);
    return days === null || days >= 0;
  });
}

export function useFreshPantry(): string[] {
  const pantry = useAppStore((s) => s.pantry);
  const expiry = useAppStore((s) => s.pantryExpiry);
  return useMemo(() => freshPantry(pantry, expiry), [pantry, expiry]);
}

/**
 * Пасты — «ложные друзья» макарон: арахисовая/томатная/кунжутная паста и
 * паста том-ям/мисо не должны покрываться продуктом «Паста» (макароны).
 * Для таких ингредиентов ключ продукта обязан сам быть пастовым
 * ('арахис', 'томатная паста', 'тахини', 'паста том', …).
 */
const PASTE_INGREDIENT_RE =
  /(арахисовая|кунжутная|томатная)\s+паста|паста\s+(том|мисо)|мисо-паста/;
// Пастоспецифичные ключи. ВАЖНО: без универсального 'паста' — иначе
// ключ макаронного продукта «Паста» снова покрывает арахисовую пасту.
const PASTE_KEY_RE = /арахис|томатная паста|тахини|мисо|паста том|том ям|кунжут/;

/**
 * Покрыт ли ингредиент набором доступных продуктов.
 * available — канонические имена продуктов (FRIDGE_PRODUCTS) либо сырые строки
 * (например, ингредиент, добавленный из блока «добавь X»).
 */
export function coveredBy(ingredientName: string, available: string[]): boolean {
  const n = ingredientName.toLowerCase();
  const isPaste = PASTE_INGREDIENT_RE.test(n);
  return available.some((a) => {
    const prod = PRODUCT_BY_NAME.get(a.toLowerCase());
    if (prod) {
      return prod.keys.some(
        (k) => (!isPaste || PASTE_KEY_RE.test(k)) && n.includes(k),
      );
    }
    const an = a.toLowerCase();
    if (n.includes(an) || an.includes(n)) return true;
    const alias = rawProductAlias(an);
    return alias !== null && !isPaste && canonicalProduct(n) === alias;
  });
}

/** Продукты, которые можно узнать по свободному названию («куриное бедро без кости») */
const RAW_ALIAS_PRODUCTS = new Set([
  'Курица', 'Говядина', 'Свинина', 'Баранина', 'Яйца', 'Молоко', 'Сливки', 'Йогурт',
  'Творог', 'Сметана', 'Кефир', 'Картофель', 'Морковь', 'Свёкла', 'Лук', 'Чеснок',
  'Помидоры', 'Огурцы', 'Кабачки', 'Баклажаны', 'Болгарский перец', 'Лосось',
  'Креветки', 'Тунец', 'Шампиньоны', 'Яблоко', 'Банан',
]);
/** Производные и субпродукты не заменяют основной продукт */
const RAW_ALIAS_EXCLUDE_RE =
  /масл|уксус|мук|сок|бульон|соус|фарш|печен|желудк|сердц|сгущ|кокос|паст|крахмал|пюре|чипс|суш[её]н|порош|индей|утк|утин|кролик|или|,/;

const rawAliasCache = new Map<string, string | null>();

function rawProductAlias(raw: string): string | null {
  const cached = rawAliasCache.get(raw);
  if (cached !== undefined) return cached;
  let alias: string | null = null;
  if (!RAW_ALIAS_EXCLUDE_RE.test(raw)) {
    const name = canonicalProduct(raw);
    const prod = name ? PRODUCT_BY_NAME.get(name.toLowerCase()) : undefined;
    // Ключ должен начинать слово: «лук», но не случайное совпадение внутри слова
    if (/говяж/.test(raw)) {
      alias = 'Говядина';
    } else if (
      name &&
      prod &&
      RAW_ALIAS_PRODUCTS.has(name) &&
      prod.keys.some((k) => new RegExp(`(^|[^а-яё])${k}`).test(raw))
    ) {
      alias = name;
    }
  }
  rawAliasCache.set(raw, alias);
  return alias;
}

/** Ингредиенты, участвующие в подборе (без соли/специй/масла) */
export function realIngredients(dish: Dish) {
  return dish.ingredients.filter((ing) => !isBaseIngredient(ing.name));
}

/**
 * Безопасность пайволла (2026-12-06): тексты PRO-блюд живут на сервере —
 * в клиентском бандле у них пустые ingredients. Такие блюда в подбор
 * «из запасов» не участвуют (иначе ложное «можно приготовить» у всех).
 */
function recipeAvailableOnClient(dish: Dish): boolean {
  return !(dish.tier === 'pro' && dish.ingredients.length === 0);
}

export interface MissingGroup {
  /** какого продукта не хватает (имя ингредиента рецепта) */
  ingredient: string;
  emoji: string;
  dishes: Dish[];
}

export interface MatchResult {
  /** блюда, которые можно приготовить прямо сейчас */
  canCook: Dish[];
  /** «добавь X — и приготовь N блюд» */
  missingGroups: MissingGroup[];
  /** блюд, которым не хватает 2+ продуктов */
  far: number;
}

/** Сопоставить все блюда базы с доступными продуктами */
export function matchDishes(available: string[]): MatchResult {
  const canCook: Dish[] = [];
  /** Ключ — канонический продукт («Курица»), иначе сырое имя ингредиента */
  const missingMap = new Map<string, Dish[]>();
  let far = 0;

  for (const dish of DISHES) {
    if (!recipeAvailableOnClient(dish)) continue;
    const missing: string[] = [];
    for (const ing of realIngredients(dish)) {
      if (!coveredBy(ing.name, available)) missing.push(ing.name);
    }
    if (missing.length === 0) {
      canCook.push(dish);
    } else if (missing.length === 1) {
      const raw = missing[0];
      const key = canonicalProduct(raw) ?? raw;
      const arr = missingMap.get(key) ?? [];
      // одно блюдо не дублируем, если несколько ингредиентов схлопнулись в один продукт
      if (!arr.some((d) => d.id === dish.id)) arr.push(dish);
      missingMap.set(key, arr);
    } else {
      far++;
    }
  }

  // Не предлагаем добавить продукт, который уже лежит в запасах
  const owned = new Set(
    available.map((a) => {
      const an = a.toLowerCase();
      return PRODUCT_BY_NAME.has(an) ? an : (rawProductAlias(an) ?? an).toLowerCase();
    }),
  );

  const missingGroups: MissingGroup[] = [...missingMap.entries()]
    .map(([ingredient, dishes]) => ({
      ingredient,
      emoji: emojiFor(ingredient),
      dishes: [...dishes].sort((a, b) => a.kcal - b.kcal),
    }))
    // Не предлагаем «добавь отбивные → откроется отбивная» и прочий шум
    .filter((g) => !isTrivialHeroMissing(g.ingredient, g.dishes))
    .filter((g) => !UMBRELLA_PRODUCTS.has(g.ingredient))
    .filter((g) => !owned.has(g.ingredient.toLowerCase()))
    // Сначала то, что открывает больше рецептов; одиночки — только полка/частые продукты
    .filter((g) => g.dishes.length >= 2 || SHELF_POOL.includes(g.ingredient))
    .sort((a, b) => b.dishes.length - a.dishes.length || a.ingredient.localeCompare(b.ingredient, 'ru'));

  return { canCook, missingGroups, far };
}

/** Можно ли приготовить блюдо целиком из available */
export function canCookFrom(dish: Dish, available: string[]): boolean {
  if (!recipeAvailableOnClient(dish)) return false;
  return realIngredients(dish).every((ing) => coveredBy(ing.name, available));
}

/**
 * Какие канонические продукты из available реально используются в блюде
 * (для «Приготовил» — авто-вычитания из Кладовой). Базовые специи/масло
 * не вычитаются — они не участвуют в подборе.
 */
export function pantryProductsUsed(dish: Dish, available: string[]): string[] {
  const used: string[] = [];
  if (!recipeAvailableOnClient(dish)) return used;
  for (const p of available) {
    const covered = realIngredients(dish).some((ing) => coveredBy(ing.name, [p]));
    if (covered) used.push(p);
  }
  return used;
}

/** Эмодзи для произвольного ингредиента (по справочнику продуктов) */
export function emojiFor(ingredientName: string): string {
  const n = ingredientName.toLowerCase();
  for (const p of FRIDGE_PRODUCTS) {
    if (p.keys.some((k) => n.includes(k))) return p.emoji;
  }
  return '🥫';
}

/**
 * Каноническое имя продукта из справочника (для «В запасы» и группировки
 * «не хватает одного»). «Куриные бёдра» / «куриное филе» → «Курица».
 * Берём самое длинное совпадение ключа, чтобы «арахисовая паста» не
 * схлопывалась в макаронную «Паста».
 */
const canonicalCache = new Map<string, string | null>();

export function canonicalProduct(ingredientName: string): string | null {
  const n = ingredientName.toLowerCase();
  const cached = canonicalCache.get(n);
  if (cached !== undefined) return cached;
  const result = findCanonicalProduct(n);
  canonicalCache.set(n, result);
  return result;
}

function findCanonicalProduct(n: string): string | null {
  const isPaste = PASTE_INGREDIENT_RE.test(n);
  let best: { name: string; score: number } | null = null;
  for (const p of FRIDGE_PRODUCTS) {
    for (const k of p.keys) {
      if (!n.includes(k)) continue;
      // Макаронная «Паста» не покрывает арахисовую/томатную/мисо-пасту
      if (isPaste && p.name === 'Паста') continue;
      if (isPaste && !PASTE_KEY_RE.test(k) && !PASTE_KEY_RE.test(p.name.toLowerCase())) continue;
      const score = k.length;
      if (!best || score > best.score) best = { name: p.name, score };
    }
  }
  return best?.name ?? null;
}

/** Слишком общие позиции справочника — плохие подсказки «добавь X» */
const UMBRELLA_PRODUCTS = new Set(['Соусы и заправки']);

/**
 * Подсказка «добавь X» бессмысленна, если X — суть единственного блюда
 * («свиные отбивные» → «свиная отбивная»). Такие строки не показываем.
 */
function isTrivialHeroMissing(ingredient: string, dishes: Dish[]): boolean {
  if (dishes.length !== 1) return false;
  const dishName = dishes[0].nameRu.toLowerCase();
  const tokens = ingredient
    .toLowerCase()
    .split(/[^a-zа-яё0-9]+/i)
    .filter((t) => t.length >= 4);
  if (tokens.length === 0) return false;
  const hits = tokens.filter((t) => dishName.includes(t) || dishName.includes(t.slice(0, 5)));
  return hits.length >= Math.ceil(tokens.length / 2);
}
