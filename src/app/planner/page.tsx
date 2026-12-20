'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import type { MealPlanEntry, MealType, Recipe } from '@/lib/types';
import { getWeekDays, getWeekLabel } from '@/lib/week';
import { RecipePickerDialog } from '@/components/recipe/RecipePickerDialog';
import { ShoppingListDialog } from '@/components/recipe/ShoppingListDialog';
import { KosherBadge } from '@/components/recipe/KosherBadge';
import { useRecipes } from '@/hooks/use-recipes';
import { useHasInAppHistory } from '@/components/providers/AppProviders';
import { addMealPlanEntry, deleteMealPlanEntry, fetchMealPlan } from '@/lib/meal-plan-api';
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, Plus, ShoppingCart, X } from 'lucide-react';

const MEAL_TYPES: { value: MealType; label: string }[] = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
];

const NO_RECIPES: Recipe[] = [];

export default function MealPlannerPage() {
  const router = useRouter();
  const { toast } = useToast();
  const hasInAppHistory = useHasInAppHistory();

  const { data: recipes = NO_RECIPES, isPending: isLoadingRecipes } = useRecipes();
  const [entries, setEntries] = useState<MealPlanEntry[]>([]);
  const [isLoadingPlan, setIsLoadingPlan] = useState(true);
  const isLoading = isLoadingRecipes || isLoadingPlan;
  const [weekOffset, setWeekOffset] = useState(0);
  const [picker, setPicker] = useState<{ date: string; mealType: MealType } | null>(null);
  const [shoppingOpen, setShoppingOpen] = useState(false);

  const recipesById = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const weekDays = useMemo(() => getWeekDays(weekOffset), [weekOffset]);

  useEffect(() => {
    (async () => {
      setIsLoadingPlan(true);
      try {
        setEntries(await fetchMealPlan());
      } catch (error) {
        console.error('Error loading planner:', error);
        toast({ title: 'Error loading planner', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
      } finally {
        setIsLoadingPlan(false);
      }
    })();
  }, [toast]);

  const entriesFor = (date: string, mealType: MealType) =>
    entries.filter((e) => e.date === date && e.mealType === mealType);

  const addRecipe = async (recipe: Recipe) => {
    if (!picker) return;
    const slot = { date: picker.date, mealType: picker.mealType, recipeId: recipe.id };
    try {
      await addMealPlanEntry(slot);
      setEntries(await fetchMealPlan());
    } catch (error) {
      toast({ title: 'Could not add to the plan', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    }
  };

  // Optimistic: the entry disappears immediately and comes back if the server refuses.
  const removeEntry = async (entry: MealPlanEntry) => {
    if (!entry.id) return;
    const previous = entries;
    setEntries(entries.filter((e) => e.id !== entry.id));
    try {
      await deleteMealPlanEntry(entry.id);
    } catch (error) {
      setEntries(previous);
      toast({ title: 'Could not remove from the plan', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const weekRecipeIds = useMemo(() => {
    const weekDates = new Set(weekDays.map((d) => d.date));
    return Array.from(new Set(entries.filter((e) => weekDates.has(e.date)).map((e) => e.recipeId)));
  }, [entries, weekDays]);

  return (
    <div className="min-h-screen bg-background py-8">
      <div className="container mx-auto px-4">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={() => (hasInAppHistory ? router.back() : router.push('/'))}>
              <ArrowLeft className="mr-2 h-4 w-4" /> Recipes
            </Button>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Meal Planner</h1>
          </div>
          <Button
            variant="default"
            onClick={() => setShoppingOpen(true)}
            disabled={weekRecipeIds.length === 0}
          >
            <ShoppingCart className="mr-2 h-4 w-4" /> Shop this week
          </Button>
        </div>

        <div className="mb-6 flex items-center gap-3">
          <Button variant="outline" size="icon" onClick={() => setWeekOffset((w) => Math.max(0, w - 1))} disabled={weekOffset === 0} aria-label="Previous week">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="text-center min-w-[10rem]">
            <p className="font-semibold text-foreground">{getWeekLabel(weekOffset)}</p>
            {weekOffset !== 0 && (
              <button className="inline-flex min-h-11 items-center px-2 text-sm text-primary hover:underline sm:min-h-0 sm:px-0 sm:text-xs" onClick={() => setWeekOffset(0)}>Back to this week</button>
            )}
          </div>
          <Button variant="outline" size="icon" onClick={() => setWeekOffset((w) => w + 1)} aria-label="Next week">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-20 text-muted-foreground">
            <Loader2 className="mr-2 h-6 w-6 animate-spin" /> Loading planner…
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-7">
            {weekDays.map((day) => (
              <div
                key={day.date}
                className={`rounded-lg border bg-card p-3 shadow-sm ${day.isToday ? 'ring-2 ring-primary' : ''}`}
              >
                <div className="mb-3 border-b border-border pb-2">
                  <p className="text-sm font-semibold text-foreground">{day.dayName}</p>
                  <p className="text-xs text-muted-foreground">{day.dayNumber}</p>
                </div>
                <div className="space-y-3">
                  {MEAL_TYPES.map((meal) => {
                    const slotEntries = entriesFor(day.date, meal.value);
                    return (
                      <div key={meal.value}>
                        <p className="mb-1 text-sm font-medium uppercase tracking-wide text-muted-foreground sm:text-xs">{meal.label}</p>
                        <div className="space-y-1">
                          {slotEntries.map((entry, i) => {
                            const recipe = recipesById.get(entry.recipeId);
                            return (
                              <div key={i} className="group flex items-center justify-between gap-1 rounded bg-secondary/40 px-2 py-1 sm:py-1">
                                <button
                                  className="flex min-h-11 flex-1 items-center truncate text-left text-sm text-foreground hover:underline sm:min-h-0 sm:text-xs"
                                  onClick={() => recipe && router.push(`/recipe/${recipe.id}`)}
                                  title={recipe?.title || 'Unknown recipe'}
                                >
                                  {recipe?.title || 'Unknown recipe'}
                                </button>
                                {recipe?.kosherCategory && <KosherBadge category={recipe.kosherCategory} className="hidden xl:inline-flex" />}
                                <button
                                  onClick={() => removeEntry(entry)}
                                  className="-mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:h-7 sm:w-7"
                                  aria-label={`Remove ${recipe?.title || 'meal'} from ${MEAL_TYPES.find((m) => m.value === meal.value)?.label ?? 'the plan'}`}
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              </div>
                            );
                          })}
                          <button
                            onClick={() => setPicker({ date: day.date, mealType: meal.value })}
                            className="flex min-h-11 w-full items-center gap-1 rounded border border-dashed border-border px-2 py-2 text-sm text-muted-foreground hover:border-primary hover:text-primary sm:min-h-0 sm:py-1 sm:text-xs"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <RecipePickerDialog
        recipes={recipes}
        open={picker !== null}
        onOpenChange={(o) => { if (!o) setPicker(null); }}
        onPick={addRecipe}
        title={picker ? `Add to ${MEAL_TYPES.find((m) => m.value === picker.mealType)?.label}` : undefined}
      />

      <ShoppingListDialog
        recipes={recipes}
        open={shoppingOpen}
        onOpenChange={setShoppingOpen}
        initialSelectedIds={weekRecipeIds}
      />
    </div>
  );
}
