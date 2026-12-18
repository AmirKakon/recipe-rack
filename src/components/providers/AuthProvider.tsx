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
import {
  setIdTokenProvider,
  setActiveHouseholdId as setApiActiveHouseholdId,
  setAuthRequiredListener,
} from '@/lib/api-fetch';
import { RECIPE_API_BASE_URL } from '@/lib/recipes-api';
import {
  activeHouseholdStorageKey,
  isIdentityTransition,
  resolveActiveHouseholdId,
  shouldBootstrap,
  shouldFallbackToRedirect,
} from '@/lib/auth-utils';
import {
  joinOutcomeNavigation,
  JOIN_REDIRECT_DELAY_MS,
  PENDING_INVITE_KEY,
} from '@/lib/invite-utils';
import { listMyHouseholds, redeemInvite, type Household } from '@/lib/household-api';
import { toast } from '@/hooks/use-toast';

export interface AuthState {
  /** null = signed out (or auth not configured); undefined = still loading. */
  user: User | null | undefined;
  /** False when Firebase web config env vars are not set yet: hide sign-in UI. */
  configured: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Households the signed-in user belongs to (step 1.7 switcher). */
  households: Household[];
  /** Active household id sent as X-Household-Id; null signed out/unknown. */
  activeHouseholdId: string | null;
  setActiveHousehold: (householdId: string) => void;
  /**
   * Step 1.8 enforcement state from GET /api/auth/status: true = API
   * requires sign-in (web shows the sign-in gate signed-out), false =
   * 1.7 behavior, null = status not known yet.
   */
  authRequired: boolean | null;
}

const AuthContext = createContext<AuthState>({
  user: null,
  configured: false,
  signIn: async () => {},
  signOut: async () => {},
  households: [],
  activeHouseholdId: null,
  setActiveHousehold: () => {},
  authRequired: null,
});

export function useAuth() {
  return useContext(AuthContext);
}

// Sign-in (Phase 1 step 1.4; enforcement step 1.8): while the server's
// AUTH_REQUIRED flag is off, signed-out use is identical to before. When
// it flips on, authRequired (from /api/auth/status) turns on the web
// sign-in gate for signed-out visitors. Signing in (a) attaches ID
// tokens to API calls, (b) bootstraps the user/household once, and
// (c) scopes local caches per user.
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null | undefined>(
    isFirebaseAuthConfigured ? undefined : null
  );
  const previousUidRef = useRef<string | null | undefined>(undefined);
  const bootstrappedUidsRef = useRef<Set<string>>(new Set());
  const [households, setHouseholds] = useState<Household[]>([]);
  const [authRequired, setAuthRequired] = useState<boolean | null>(null);

  // Step 1.8: learn the enforcement state once on load. Any failure
  // (API down, older functions without the endpoint during rollout)
  // resolves to false — never lock the web UI on a status hiccup; if
  // the API really is enforcing, the first 401 flips this via the
  // api-fetch listener below.
  useEffect(() => {
    let cancelled = false;
    setAuthRequiredListener(() => {
      if (!cancelled) setAuthRequired(true);
    });
    // Bound the wait: signed-out visitors see a loading gate until the
    // status is known, and a functions cold start must not hang it.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    fetch(`${RECIPE_API_BASE_URL}/api/auth/status`, { signal: controller.signal })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setAuthRequired(false);
          return;
        }
        const body = await res.json().catch(() => null);
        if (!cancelled) setAuthRequired(body?.data?.authRequired === true);
      })
      .catch(() => {
        if (!cancelled) setAuthRequired(false);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timeout);
      setAuthRequiredListener(null);
    };
  }, []);
  const [activeHouseholdId, setActiveHouseholdIdState] = useState<string | null>(null);
  const activeHouseholdRef = useRef<string | null>(null);

  const applyActiveHousehold = useCallback(
    (uid: string | null, householdId: string | null, clearCache: boolean) => {
      const changed = activeHouseholdRef.current !== householdId;
      activeHouseholdRef.current = householdId;
      setActiveHouseholdIdState(householdId);
      setApiActiveHouseholdId(uid ? householdId : null);
      if (uid && householdId) {
        try {
          localStorage.setItem(activeHouseholdStorageKey(uid), householdId);
        } catch {}
      }
      // Never show one household's cached recipes/plan under another.
      if (clearCache && changed) queryClient.clear();
    },
    [queryClient]
  );

  const refreshHouseholds = useCallback(
    async (uid: string) => {
      try {
        const { households: mine, defaultHouseholdId } = await listMyHouseholds();
        setHouseholds(mine);
        let stored: string | null = null;
        try {
          stored = localStorage.getItem(activeHouseholdStorageKey(uid));
        } catch {}
        applyActiveHousehold(
          uid,
          resolveActiveHouseholdId(mine.map((h) => h.id), defaultHouseholdId, stored),
          true
        );
      } catch {
        // Non-blocking: server falls back to the default household.
      }
    },
    [applyActiveHousehold]
  );

  const setActiveHousehold = useCallback(
    (householdId: string) => {
      const uid = previousUidRef.current;
      if (!uid) return;
      applyActiveHousehold(uid, householdId, true);
    },
    [applyActiveHousehold]
  );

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
      if (!nextUser) {
        setHouseholds([]);
        applyActiveHousehold(null, null, false);
      }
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
            if (nextUid) return refreshHouseholds(nextUid);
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
                if (nextUid) {
                  // Joined household becomes the default server-side;
                  // make it active here too.
                  try {
                    localStorage.setItem(
                      activeHouseholdStorageKey(nextUid),
                      result.household.id
                    );
                  } catch {}
                  refreshHouseholds(nextUid);
                }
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
      } else if (nextUser && nextUid) {
        // Already bootstrapped this session (e.g. sign-out/sign-in):
        // still load households for the switcher + scoping header.
        refreshHouseholds(nextUid);
      }
    });
  }, [queryClient, applyActiveHousehold, refreshHouseholds]);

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
      value={{
        user,
        configured: isFirebaseAuthConfigured,
        signIn,
        signOut,
        households,
        activeHouseholdId,
        setActiveHousehold,
        authRequired,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
