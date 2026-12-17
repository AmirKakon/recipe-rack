'use client';

import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { resolveAuthDomain } from './auth-utils';

// Firebase web config is public client configuration (not a secret); access
// control comes from Firebase Auth + server-side verification. Values are
// supplied via NEXT_PUBLIC_* env vars (see apphosting.yaml). If apiKey/appId
// are not configured yet, sign-in UI stays hidden and the app behaves
// exactly as before (sign-in is optional in Phase 1).
//
// authDomain is resolved at runtime (see resolveAuthDomain): production
// uses the app's own App Hosting domain so the auth handler is same-origin
// via the /__/auth/* rewrite in next.config.ts — cross-domain auth breaks
// under iOS storage partitioning ("missing initial state"). Localhost
// keeps the default firebaseapp.com handler.
const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'recipe-rack-ighp8',
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export const isFirebaseAuthConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.appId);

let authInstance: Auth | null = null;

export function getFirebaseAuth(): Auth | null {
  if (!isFirebaseAuthConfigured || typeof window === 'undefined') return null;
  if (!authInstance) {
    const authDomain = resolveAuthDomain(
      process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      window.location.hostname
    );
    const app: FirebaseApp = getApps().length
      ? getApp()
      : initializeApp({ ...firebaseConfig, authDomain });
    authInstance = getAuth(app);
  }
  return authInstance;
}
