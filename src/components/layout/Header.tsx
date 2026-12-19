'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { PlusCircle, Utensils, Lightbulb, ShoppingCart, CalendarDays } from 'lucide-react';
import { AuthButton } from '@/components/layout/AuthButton';

interface HeaderProps {
  onAddRecipeClick: () => void;
  onSuggestRecipeClick?: () => void;
  onShoppingListClick?: () => void;
}

export function Header({ onAddRecipeClick, onSuggestRecipeClick, onShoppingListClick }: HeaderProps) {
  return (
    <>
      {/* Sticky title bar only (mobile UX audit finding 3, option A):
          title + household + avatar stay pinned while scrolling; the
          action buttons below scroll away with the page. */}
      <header className="sticky top-0 z-10 border-b border-border bg-background/80 px-4 py-4 backdrop-blur-md md:px-8">
        <div className="container mx-auto flex w-full items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <Utensils className="h-7 w-7 shrink-0 text-primary sm:h-8 sm:w-8" />
            <h1 className="truncate whitespace-nowrap text-2xl font-bold text-foreground sm:text-3xl">
              Recipe Rack
            </h1>
          </div>
          <div className="shrink-0">
            <AuthButton />
          </div>
        </div>
      </header>
      {/* Actions: 2x2 grid with full labels on mobile (44px targets,
          reduced horizontal padding so labels fit half-width cells),
          single right-aligned row on sm+ as before. Not sticky. */}
      <div className="border-b border-border px-4 py-3 md:px-8">
        <div className="container mx-auto grid w-full grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
          <Button asChild variant="outline" size="lg" className="w-full min-w-0 px-2 sm:w-auto sm:px-8">
            <Link href="/planner">
              <CalendarDays className="mr-1.5 h-5 w-5 shrink-0 sm:mr-2" />
              Planner
            </Link>
          </Button>
          {onShoppingListClick && (
            <Button onClick={onShoppingListClick} variant="outline" size="lg" className="w-full min-w-0 px-2 sm:w-auto sm:px-8">
              <ShoppingCart className="mr-1.5 h-5 w-5 shrink-0 sm:mr-2" />
              Shopping List
            </Button>
          )}
          {onSuggestRecipeClick && (
            <Button onClick={onSuggestRecipeClick} variant="yellow" size="lg" className="w-full min-w-0 px-2 sm:w-auto sm:px-8">
              <Lightbulb className="mr-1.5 h-5 w-5 shrink-0 sm:mr-2" />
              Suggest Recipe
            </Button>
          )}
          <Button onClick={onAddRecipeClick} variant="default" size="lg" className="w-full min-w-0 px-2 sm:w-auto sm:px-8">
            <PlusCircle className="mr-1.5 h-5 w-5 shrink-0 sm:mr-2" />
            Add Recipe
          </Button>
        </div>
      </div>
    </>
  );
}
