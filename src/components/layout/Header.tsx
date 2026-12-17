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
    <header className="py-4 px-4 md:px-8 border-b border-border sticky top-0 bg-background/80 backdrop-blur-md z-10">
      <div className="container mx-auto flex flex-col gap-4">
        {/* Title bar: avatar / sign-in lives here, right-aligned, on every screen size. */}
        <div className="flex w-full items-center justify-between gap-3">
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
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
            <Link href="/planner">
              <CalendarDays className="mr-2 h-5 w-5" />
              Planner
            </Link>
          </Button>
          {onShoppingListClick && (
            <Button onClick={onShoppingListClick} variant="outline" size="lg" className="w-full sm:w-auto">
              <ShoppingCart className="mr-2 h-5 w-5" />
              Shopping List
            </Button>
          )}
          {onSuggestRecipeClick && (
            <Button onClick={onSuggestRecipeClick} variant="yellow" size="lg" className="w-full sm:w-auto">
              <Lightbulb className="mr-2 h-5 w-5" />
              Suggest Recipe
            </Button>
          )}
          <Button onClick={onAddRecipeClick} variant="default" size="lg" className="w-full sm:w-auto">
            <PlusCircle className="mr-2 h-5 w-5" />
            Add Recipe
          </Button>
        </div>
      </div>
    </header>
  );
}
