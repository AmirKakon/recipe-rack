'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePersistedRecipes } from '@/hooks/use-persisted-recipes';
import { AuthProvider, useAuth } from '@/components/providers/AuthProvider';
import { SignInGate } from '@/components/layout/SignInGate';

const HasInAppHistoryContext = createContext(false);

export function useHasInAppHistory() {
  return useContext(HasInAppHistoryContext);
}

// Lets "Back" buttons use real history (restoring list state and scroll) only when the
// user actually navigated within the app, instead of leaving it on a direct/shared link.
function useTrackInAppNavigation() {
  const pathname = usePathname();
  const firstPathname = useRef(pathname);
  const [hasInAppHistory, setHasInAppHistory] = useState(false);

  useEffect(() => {
    if (pathname !== firstPathname.current) setHasInAppHistory(true);
  }, [pathname]);

  return hasInAppHistory;
}

export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            gcTime: 30 * 60_000,
            refetchOnWindowFocus: true,
            retry: 1,
          },
        },
      })
  );
  const hasInAppHistory = useTrackInAppNavigation();

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <PersistedRecipesScope queryClient={queryClient} />
        <HasInAppHistoryContext.Provider value={hasInAppHistory}>
          <SignInGate>{children}</SignInGate>
        </HasInAppHistoryContext.Provider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

// Persisted recipe cache is scoped to the signed-in user (or anon), so a
// shared device never shows one account's cached list under another.
function PersistedRecipesScope({ queryClient }: { queryClient: QueryClient }) {
  const { user, activeHouseholdId, authRequired } = useAuth();
  // Step 1.8: never restore/write the anonymous persisted cache unless we
  // know enforcement is off — under enforcement a signed-out visitor must
  // not see a previously cached rack.
  const blockAnonCache = !user && authRequired !== false;
  usePersistedRecipes(
    queryClient,
    user === undefined || blockAnonCache ? undefined : (user?.uid ?? null),
    user ? activeHouseholdId : null
  );
  return null;
}
