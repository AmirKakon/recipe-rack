import type { MealPlanEntry, MealType } from '@/lib/types';
import { RECIPE_API_BASE_URL } from '@/lib/recipes-api';
import { apiFetch } from '@/lib/api-fetch';

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null);
  return body?.msg || `${fallback}: ${response.statusText}`;
}

// The backend returns this week onward; past weeks stay stored as history.
export async function fetchMealPlan(): Promise<MealPlanEntry[]> {
  const response = await apiFetch(`${RECIPE_API_BASE_URL}/api/mealplan`);
  if (!response.ok) throw new Error(`Failed to load the meal plan: ${response.statusText}`);
  const result = await response.json();
  return Array.isArray(result?.data?.entries) ? result.data.entries : [];
}

export async function addMealPlanEntry(entry: { date: string; mealType: MealType; recipeId: string }): Promise<void> {
  const response = await apiFetch(`${RECIPE_API_BASE_URL}/api/mealplan/entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });
  if (!response.ok) throw new Error(await parseErrorMessage(response, 'Could not add the meal'));
}

export async function deleteMealPlanEntry(id: string): Promise<void> {
  const response = await apiFetch(`${RECIPE_API_BASE_URL}/api/mealplan/entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(await parseErrorMessage(response, 'Could not remove the meal'));
}
