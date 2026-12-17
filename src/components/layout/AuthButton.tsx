'use client';

import { useState } from 'react';
import { LogIn, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth } from '@/components/providers/AuthProvider';
import { useToast } from '@/hooks/use-toast';

// Optional Google sign-in. Hidden entirely when Firebase web config is not
// set, so the signed-out app looks exactly as before.
export function AuthButton() {
  const { user, configured, signIn, signOut } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  if (!configured) return null;

  if (user === undefined) {
    return (
      <Button variant="outline" size="lg" disabled aria-label="Checking sign-in status">
        <LogIn className="mr-2 h-5 w-5" />
        Sign in
      </Button>
    );
  }

  if (!user) {
    return (
      <Button
        variant="outline"
        size="lg"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await signIn();
          } catch {
            toast({
              title: 'Sign-in failed',
              description: 'You can keep using Recipe Rack without signing in.',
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

  return (
    <div className="flex items-center gap-2">
      <Avatar className="h-9 w-9">
        {user.photoURL ? <AvatarImage src={user.photoURL} alt="" /> : null}
        <AvatarFallback>{initials || '?'}</AvatarFallback>
      </Avatar>
      <span className="hidden max-w-[10rem] truncate text-sm font-medium sm:inline" title={name}>
        {name}
      </span>
      <Button
        variant="ghost"
        size="lg"
        disabled={busy}
        aria-label="Sign out"
        onClick={async () => {
          setBusy(true);
          try {
            await signOut();
          } finally {
            setBusy(false);
          }
        }}
      >
        <LogOut className="mr-2 h-5 w-5" />
        Sign out
      </Button>
    </div>
  );
}
