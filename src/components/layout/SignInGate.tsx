'use client';

import { useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { CookingPot, Loader2, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/components/providers/AuthProvider';
import { resolveAuthGate } from '@/lib/auth-utils';

// Step 1.8 web gate. While AUTH_REQUIRED is off this is transparent
// (signed-out use exactly as in 1.7). When the flag flips on, signed-out
// visitors get this sign-in prompt instead of a broken empty rack —
// rendered in place at the current URL, so deep links (/recipe/:id,
// /planner, filtered home) show what was linked right after sign-in.
// /join and /household stay open (invite shell / own prompt). Children
// are not mounted while gated, so no anonymous recipe/plan fetches fire.
export function SignInGate({ children }: { children: ReactNode }) {
  const { user, configured, signIn, authRequired } = useAuth();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const gate = resolveAuthGate(
    pathname,
    user === undefined ? null : user !== null,
    authRequired
  );

  if (gate === 'open') return <>{children}</>;

  if (gate === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="p-8 text-center">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
          <p className="mt-4 text-lg">Loading Recipe Rack…</p>
        </div>
      </div>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md items-center justify-center bg-background p-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CookingPot className="h-5 w-5" /> Recipe Rack
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            This recipe rack is private. Sign in with Google to see your
            household&apos;s recipes and meal plan. New here? Signing in
            creates your own household — or open a household invite link
            to join an existing one.
          </p>
          <Button
            className="min-h-11 w-full"
            disabled={!configured || busy}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                await signIn();
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <LogIn className="mr-2 h-4 w-4" />
            )}
            Sign in with Google
          </Button>
          {failed ? (
            <p className="text-sm text-destructive">
              Sign-in failed. If you opened this link inside WhatsApp or
              another app, its built-in browser can block Google sign-in —
              tap the menu (⋯) and choose &ldquo;Open in Safari&rdquo; or
              &ldquo;Open in Chrome&rdquo;, then try again.
            </p>
          ) : null}
          {!configured ? (
            <p className="text-sm text-destructive">
              Sign-in is not configured for this deployment yet.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
}
