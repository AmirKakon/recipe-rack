'use client';

import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';

// Firebase web config is public client configuration (not a secret); access
// control comes from Firebase Auth + server-side verification. Values are
// supplied via NEXT_PUBLIC_* env vars (see apphosting.yaml); projectId and
// authDomain have safe defaults for this project. If apiKey/appId are not
// configured yet, sign-in UI stays hidden and the app behaves exactly as
// before (sign-in is optional in Phase 1).
const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || 'recipe-rack-ighp8.firebaseapp.com',
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 'recipe-rack-ighp8',
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export const isFirebaseAuthConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.appId);

let authInstance: Auth | null = null;

export function getFirebaseAuth(): Auth | null {
  if (!isFirebaseAuthConfigured || typeof window === 'undefined') return null;
  if (!authInstance) {
    const app: FirebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
    authInstance = getAuth(app);
  }
  return authInstance;
}
