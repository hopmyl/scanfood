/**
 * Подбор рецептов по имеющимся продуктам.
 * Используется на экране сканирования («что приготовить из фото холодильника»)
 * и на экране запасов («что приготовить из шкафчика»).
 */
import {
  DISHES,
  FRIDGE_PRODUCTS,
  PRODUCT_BY_NAME,
  isBaseIngredient,
  type Dish,
} from '../data/dishes';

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
    return n.includes(an) || an.includes(n);
  });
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
      const arr = missingMap.get(missing[0]) ?? [];
      arr.push(dish);
      missingMap.set(missing[0], arr);
    } else {
      far++;
    }
  }

  const missingGroups: MissingGroup[] = [...missingMap.entries()]
    .map(([ingredient, dishes]) => ({
      ingredient,
      emoji: emojiFor(ingredient),
      dishes: [...dishes].sort((a, b) => a.kcal - b.kcal),
    }))
    .sort((a, b) => b.dishes.length - a.dishes.length);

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
