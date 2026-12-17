'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { getFirebaseAuth, isFirebaseAuthConfigured } from '@/lib/firebase-client';
import { setIdTokenProvider } from '@/lib/api-fetch';
import { RECIPE_API_BASE_URL } from '@/lib/recipes-api';
import {
  isIdentityTransition,
  shouldBootstrap,
  shouldFallbackToRedirect,
} from '@/lib/auth-utils';
import {
  joinOutcomeNavigation,
  JOIN_REDIRECT_DELAY_MS,
  PENDING_INVITE_KEY,
} from '@/lib/invite-utils';
import { redeemInvite } from '@/lib/household-api';
import { toast } from '@/hooks/use-toast';

export interface AuthState {
  /** null = signed out (or auth not configured); undefined = still loading. */
  user: User | null | undefined;
  /** False when Firebase web config env vars are not set yet: hide sign-in UI. */
  configured: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  configured: false,
  signIn: async () => {},
  signOut: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

// Optional sign-in (Phase 1 step 1.4): signed-out use is identical to before.
// Signing in only (a) attaches ID tokens to API calls, (b) bootstraps the
// user/household once, and (c) scopes local caches per user.
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null | undefined>(
    isFirebaseAuthConfigured ? undefined : null
  );
  const previousUidRef = useRef<string | null | undefined>(undefined);
  const bootstrappedUidsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const auth = getFirebaseAuth();
    if (!auth) {
      setUser(null);
      return;
    }
    // Complete a redirect sign-in if we just came back from one; errors are
    // non-blocking (the app works signed out).
    getRedirectResult(auth).catch(() => {});
    return onAuthStateChanged(auth, (nextUser) => {
      const nextUid = nextUser?.uid ?? null;
      if (isIdentityTransition(previousUidRef.current, nextUid)) {
        // Never show one identity's cached data under another.
        queryClient.clear();
      }
      previousUidRef.current = nextUid;
      setUser(nextUser);
      setIdTokenProvider(
        nextUser ? () => nextUser.getIdToken().catch(() => null) : null
      );
      if (nextUser && shouldBootstrap(nextUid, bootstrappedUidsRef.current)) {
        // Fire-and-forget: bootstrap failure must not break the UI; it
        // retries on next sign-in/load because we only record success.
        nextUser
          .getIdToken()
          .then((token) =>
            fetch(`${RECIPE_API_BASE_URL}/api/me/bootstrap`, {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}` },
            })
          )
          .then((res) => {
            if (res.ok && nextUid) bootstrappedUidsRef.current.add(nextUid);
          })
          .catch(() => {})
          .then(() => {
            // Step 1.5: complete a pending invite join after sign-in
            // (the /join page stores the code before prompting sign-in).
            let pending: string | null = null;
            try {
              pending = sessionStorage.getItem(PENDING_INVITE_KEY);
            } catch {}
            if (!pending) return;
            return redeemInvite(pending)
              .then((result) => {
                try {
                  sessionStorage.removeItem(PENDING_INVITE_KEY);
                } catch {}
                toast({
                  title: result.alreadyMember
                    ? `You're already in ${result.household.name}`
                    : `Welcome to ${result.household.name}`,
                });
                // If the join completed here while the user is still on
                // /join (e.g. redirect sign-in returned without the code
                // in the URL), land them back in Recipe Rack. Slightly
                // longer than the /join page's own redirect so its
                // confirmation wins when both paths run.
                const target = joinOutcomeNavigation(
                  result.alreadyMember ? 'already-member' : 'joined'
                );
                if (target && window.location.pathname === '/join') {
                  setTimeout(() => {
                    if (window.location.pathname === '/join') {
                      window.location.assign(target);
                    }
                  }, JOIN_REDIRECT_DELAY_MS + 500);
                }
              })
              .catch(() => {
                // Invalid/expired code: drop it so it does not retry
                // forever; the /join page shows the error state too.
                try {
                  sessionStorage.removeItem(PENDING_INVITE_KEY);
                } catch {}
              });
          });
      }
    });
  }, [queryClient]);

  const signIn = useCallback(async () => {
    const auth = getFirebaseAuth();
    if (!auth) return;
    const provider = new GoogleAuthProvider();
    // Always show Google's account chooser: family members may have
    // several Google accounts on one device, and without this Google
    // silently signs in with whichever account it picks.
    provider.setCustomParameters({ prompt: "select_account" });
    // Popup first: it keeps the user (and any pending invite) in this
    // window. Redirect is only a fallback for environments where a popup
    // genuinely cannot open — and now works same-origin via the
    // /__/auth/* rewrite. A user-closed popup is an abort, not a reason
    // to bounce the whole page through redirect sign-in.
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (shouldFallbackToRedirect(code)) {
        await signInWithRedirect(auth, provider);
      } else {
        throw error;
      }
    }
  }, []);

  const signOut = useCallback(async () => {
    const auth = getFirebaseAuth();
    if (auth) await firebaseSignOut(auth);
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, configured: isFirebaseAuthConfigured, signIn, signOut }}
    >
      {children}
    </AuthContext.Provider>
  );
}
