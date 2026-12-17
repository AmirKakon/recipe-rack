'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2, Loader2, LogIn, Users, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/components/providers/AuthProvider';
import { redeemInvite } from '@/lib/household-api';
import {
  joinOutcomeNavigation,
  JOIN_REDIRECT_DELAY_MS,
  PENDING_INVITE_KEY,
  resolveInviteCode,
} from '@/lib/invite-utils';

// Household invite landing page (Phase 1 step 1.5). Pre-auth it reveals
// nothing about the household; after sign-in the code is redeemed and the
// household name is shown. The code is stashed in sessionStorage so the
// join also completes if sign-in goes through a full-page redirect.
function JoinInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, configured, signIn } = useAuth();
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'no-code' }
    | { kind: 'sign-in' }
    | { kind: 'joining' }
    | { kind: 'joined'; householdName: string; alreadyMember: boolean }
    | { kind: 'error'; message: string; signInFailed?: boolean }
  >({ kind: 'loading' });
  const attemptedRef = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // URL code wins; fall back to the code stashed before sign-in, since a
  // redirect sign-in can return to /join without the query string.
  const [pendingCode] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(PENDING_INVITE_KEY);
    } catch {
      return null;
    }
  });
  const code = resolveInviteCode(searchParams.toString(), pendingCode);

  useEffect(() => {
    if (!code) {
      setState({ kind: 'no-code' });
      return;
    }
    try {
      sessionStorage.setItem(PENDING_INVITE_KEY, code);
    } catch {}
    if (user === undefined) return; // auth still loading
    if (!user) {
      setState({ kind: 'sign-in' });
      return;
    }
    if (attemptedRef.current === code) return;
    attemptedRef.current = code;
    setState({ kind: 'joining' });
    redeemInvite(code)
      .then((result) => {
        try {
          sessionStorage.removeItem(PENDING_INVITE_KEY);
        } catch {}
        setState({
          kind: 'joined',
          householdName: result.household.name,
          alreadyMember: result.alreadyMember,
        });
      })
      .catch((error) => {
        try {
          sessionStorage.removeItem(PENDING_INVITE_KEY);
        } catch {}
        setState({
          kind: 'error',
          message:
            error instanceof Error
              ? error.message
              : 'This invite link is invalid or has expired.',
        });
      });
  }, [code, user, attempt]);

  // After a successful join (or already a member), briefly show the
  // confirmation, then go home automatically — landing back in Recipe
  // Rack is the expected end of the invite flow, not a button hunt.
  useEffect(() => {
    if (state.kind !== 'joined') return;
    const target = joinOutcomeNavigation(
      state.alreadyMember ? 'already-member' : 'joined'
    );
    if (!target) return;
    const timer = setTimeout(() => router.replace(target), JOIN_REDIRECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state, router]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md items-center justify-center p-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" /> Household invite
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.kind === 'loading' || state.kind === 'joining' ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {state.kind === 'joining' ? 'Joining household…' : 'Loading…'}
            </p>
          ) : state.kind === 'no-code' ? (
            <>
              <p className="text-sm text-muted-foreground">
                This link is missing its invite code. Ask whoever invited you to
                send the full link again.
              </p>
              <Button asChild variant="outline">
                <Link href="/">Go to Recipe Rack</Link>
              </Button>
            </>
          ) : state.kind === 'sign-in' ? (
            <>
              <p className="text-sm text-muted-foreground">
                You&apos;ve been invited to join a Recipe Rack household. Sign in
                to accept the invite.
              </p>
              <Button
                disabled={!configured}
                onClick={() => {
                  signIn().catch(() =>
                    setState({
                      kind: 'error',
                      message: 'Sign-in failed. Please try again.',
                      signInFailed: true,
                    })
                  );
                }}
              >
                <LogIn className="mr-2 h-4 w-4" /> Sign in to join
              </Button>
            </>
          ) : state.kind === 'joined' ? (
            <>
              <p className="flex items-center gap-2 text-sm">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
                {state.alreadyMember
                  ? `You're already a member of ${state.householdName}.`
                  : `Welcome to ${state.householdName}!`}
              </p>
              <p className="text-sm text-muted-foreground">
                Taking you to Recipe Rack…
              </p>
              <Button asChild>
                <Link href="/">Open Recipe Rack now</Link>
              </Button>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-sm">
                <XCircle className="h-5 w-5 text-destructive" />
                {state.message}
              </p>
              {state.signInFailed ? (
                <p className="text-sm text-muted-foreground">
                  If you opened this link inside WhatsApp or another app, its
                  built-in browser can block Google sign-in. Tap the menu
                  (⋯) and choose &ldquo;Open in Safari&rdquo; or &ldquo;Open
                  in Chrome&rdquo;, then try again — the invite link still
                  works.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Ask the household owner to send you a fresh invite link.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    attemptedRef.current = null;
                    setState({ kind: 'loading' });
                    setAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </Button>
                <Button asChild variant="outline">
                  <Link href="/">Go to Recipe Rack</Link>
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

export default function JoinPage() {
  return (
    <Suspense>
      <JoinInner />
    </Suspense>
  );
}
