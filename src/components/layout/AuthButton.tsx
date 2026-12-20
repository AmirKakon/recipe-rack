'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Bot, Check, LogIn, LogOut, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/components/providers/AuthProvider';
import { useToast } from '@/hooks/use-toast';

// Google sign-in, compact enough for the header bar on mobile (optional
// while AUTH_REQUIRED is off; the SignInGate prompts when it is on).
// Hidden entirely when Firebase web config is not set. Signed in: avatar circle in the header;
// name + Sign out live in its dropdown menu.
export function AuthButton() {
  const { user, configured, signIn, signOut, households, activeHouseholdId, setActiveHousehold, authRequired } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  if (!configured) return null;

  if (user === undefined) {
    return (
      <Button
        variant="outline"
        disabled
        aria-label="Checking sign-in status"
        className="h-11 min-h-[44px] px-3 sm:h-10 sm:min-h-[40px]"
      >
        <LogIn className="mr-2 h-5 w-5" />
        Sign in
      </Button>
    );
  }

  if (!user) {
    return (
      <Button
        variant="outline"
        disabled={busy}
        className="h-11 min-h-[44px] px-3 sm:h-10 sm:min-h-[40px]"
        onClick={async () => {
          setBusy(true);
          try {
            await signIn();
          } catch {
            toast({
              title: 'Sign-in failed',
              description: authRequired
              ? 'Please try signing in again.'
              : 'You can keep using Recipe Rack without signing in.',
              variant: 'destructive',
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        <LogIn className="mr-2 h-5 w-5" />
        Sign in
      </Button>
    );
  }

  const name = user.displayName || user.email || 'Signed in';
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  const activeHousehold = households.find((h) => h.id === activeHouseholdId) ?? households[0];

  return (
    <div className="flex min-w-0 items-center gap-2">
      {activeHousehold ? (
        <span
          className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
          title={`Active household: ${activeHousehold.name}`}
        >
          <Users className="hidden h-4 w-4 shrink-0 min-[420px]:block" aria-hidden="true" />
          <span dir="auto" className="max-w-[3.5rem] truncate min-[420px]:max-w-[6.5rem] sm:max-w-[10rem]">
            {activeHousehold.name}
          </span>
        </span>
      ) : null}
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          aria-label={`Account: ${name}`}
          title={name}
          className="flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full outline-none ring-offset-background transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
        >
          <Avatar className="h-11 w-11">
            {user.photoURL ? <AvatarImage src={user.photoURL} alt="" /> : null}
            <AvatarFallback>{initials || '?'}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(16rem,calc(100vw-2rem))]">
        <DropdownMenuLabel className="truncate" title={name}>
          {name}
        </DropdownMenuLabel>
        {user.email && user.displayName ? (
          <div className="truncate px-2 pb-1.5 text-xs text-muted-foreground" title={user.email}>
            {user.email}
          </div>
        ) : null}
        {households.length > 1 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Active household
            </DropdownMenuLabel>
            {households.map((household) => (
              <DropdownMenuItem
                key={household.id}
                aria-label={`Switch to ${household.name}`}
                onSelect={(event) => {
                  event.preventDefault();
                  setActiveHousehold(household.id);
                }}
              >
                <span className="flex h-4 w-4 items-center justify-center">
                  {household.id === activeHouseholdId ? <Check className="h-4 w-4" /> : null}
                </span>
                <span dir="auto" className="min-w-0 break-words">{household.name}</span>
              </DropdownMenuItem>
            ))}
          </>
        ) : households.length === 1 ? (
          <div className="truncate px-2 pb-1.5 text-xs text-muted-foreground" title={households[0].name}>
            {households[0].name}
          </div>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/household" aria-label="Household">
            <Users className="mr-2 h-4 w-4" />
            Household
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/ai-assistants" aria-label="AI assistants">
            <Bot className="mr-2 h-4 w-4" />
            AI assistants
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          aria-label="Sign out"
          onSelect={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              await signOut();
            } finally {
              setBusy(false);
            }
          }}
        >
          <LogOut className="mr-2 h-4 w-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    </div>
  );
}
