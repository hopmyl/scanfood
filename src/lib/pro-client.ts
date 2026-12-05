/**
 * Загрузка текстов PRO-рецептов с api.scanrecipe.ru (безопасность пайволла,
 * запрос владельца 2026-12-06): ингредиенты и шаги авторских блюд НЕ лежат в
 * статическом JS на GitHub Pages — сервер возвращает их только после проверки
 * активной подписки или триала (api/pro-recipe.ts, тот же Bearer-токен, что у
 * /api/auth, /api/scan и /api/diary).
 *
 * Кэш — на сессию страницы (Map по id): повторное открытие рецепта не бьёт API.
 * Кэш в localStorage не держим: подписка может кончиться, а тексты — нет.
 */
import { apiBase, getToken } from './auth-client';
import type { Dish } from '../data/dishes';

interface ProRecipePayload {
  id: string;
  ingredients: Dish['ingredients'];
  steps: string[];
}

const cache = new Map<string, Promise<ProRecipePayload>>();

/** Загрузить полный рецепт PRO-блюда (кэш на Promise — параллельные вызовы делят один запрос) */
export function fetchProRecipe(id: string): Promise<ProRecipePayload> {
  const hit = cache.get(id);
  if (hit) return hit;

  const promise = (async () => {
    const token = getToken();
    if (!token) throw new Error('no_token');
    const r = await fetch(`${apiBase()}/api/pro-recipe?id=${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (r.status === 401 || r.status === 403) {
      // подписка истекла/нет прав — не кэшируем «пустой» результат: кэш чистим
      cache.delete(id);
      throw new Error(`pro_denied:${r.status}`);
    }
    if (!r.ok) throw new Error(`pro_recipe:${r.status}`);
    const data = (await r.json()) as { ok?: boolean } & Partial<ProRecipePayload>;
    if (!data.ok || !Array.isArray(data.ingredients) || !Array.isArray(data.steps)) {
      throw new Error('pro_recipe_bad_payload');
    }
    return { id, ingredients: data.ingredients, steps: data.steps };
  })();

  cache.set(id, promise);
  return promise;
}
