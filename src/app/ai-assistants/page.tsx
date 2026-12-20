'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Bot,
  Check,
  Copy,
  KeyRound,
  Loader2,
  LogIn,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/components/providers/AuthProvider';
import { useToast } from '@/hooks/use-toast';
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  type ApiToken,
  type ApiTokenScope,
} from '@/lib/api-tokens-api';

// "AI assistants" settings (Phase 2 step 2.2): mint / list / revoke MCP
// personal access tokens. Reached from the avatar dropdown — tokens are
// per-user, not per-household, so they don't live on the household page.
// The plaintext is shown exactly once after minting and kept only in
// this component's state: dismissing it or navigating away clears it,
// and the list never re-shows it. Tokens can't be used as credentials
// yet (step 2.3 wires them into MCP/REST).

type ScopeChoice = 'read' | 'write';

const EXPIRY_OPTIONS: { label: string; days: number | null }[] = [
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '1 year', days: 365 },
  { label: 'No expiry', days: null },
];

function tokenStatus(token: ApiToken): 'Active' | 'Expired' | 'Revoked' {
  if (token.revokedAt) return 'Revoked';
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) return 'Expired';
  return 'Active';
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

export default function AiAssistantsPage() {
  const { user, signIn } = useAuth();
  const { toast } = useToast();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [name, setName] = useState('');
  const [scopeChoice, setScopeChoice] = useState<ScopeChoice>('read');
  const [expiryDays, setExpiryDays] = useState<number | null>(365);
  // Show-once plaintext. Cleared on dismiss; component state only, so
  // navigating away drops it too. Never persisted anywhere.
  const [freshToken, setFreshToken] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = await listApiTokens();
    setTokens(data.tokens);
    return data;
  }, []);

  useEffect(() => {
    if (user) load().catch(() => setTokens([]));
  }, [user, load]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      toast({
        title: 'Something went wrong',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setBusy(null);
    }
  };

  if (user === undefined) {
    return (
      <main className="mx-auto w-full max-w-2xl p-4">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Bot className="h-6 w-6" /> AI assistants
        </h1>
        <p className="text-sm text-muted-foreground">
          Sign in to create access tokens for AI assistants that connect to
          your Recipe Rack.
        </p>
        <Button onClick={() => signIn().catch(() => {})}>
          <LogIn className="mr-2 h-4 w-4" /> Sign in
        </Button>
      </main>
    );
  }

  const create = () =>
    run('create', async () => {
      const scopes: ApiTokenScope[] =
        scopeChoice === 'write' ? ['read', 'write'] : ['read'];
      const minted = await createApiToken({
        name: name.trim(),
        scopes,
        expiresInDays: expiryDays,
      });
      setFreshToken({ name: minted.name, token: minted.token });
      setCopied(false);
      setName('');
      await load();
    });

  return (
    <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Button asChild variant="ghost" size="icon" aria-label="Back">
          <Link href="/">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Bot className="h-6 w-6" /> AI assistants
        </h1>
      </div>

      <p className="text-sm text-muted-foreground">
        Access tokens let an AI assistant (for example Claude) connect to
        your Recipe Rack over MCP. A token acts as you, in your households —
        treat it like a password and revoke it if it leaks.
      </p>

      {freshToken ? (
        <Card className="border-yellow-500/60">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              Copy your new token now
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This is the only time “{freshToken.name}” will be shown. If you
              lose it, revoke it and create a new one.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                readOnly
                value={freshToken.token}
                aria-label="New access token"
                className="h-11 min-h-[44px] min-w-0 flex-1 font-mono"
                onFocus={(e) => e.target.select()}
              />
              <Button
                variant="outline"
                className="min-h-[44px] shrink-0"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(freshToken.token);
                    setCopied(true);
                    toast({ title: 'Token copied' });
                  } catch {
                    toast({
                      title: 'Copy failed',
                      description: 'Select the token text and copy it manually.',
                      variant: 'destructive',
                    });
                  }
                }}
              >
                {copied ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                {copied ? 'Copied' : 'Copy token'}
              </Button>
            </div>
            <Button
              className="min-h-[44px] w-full sm:w-auto"
              onClick={() => {
                setFreshToken(null);
                setCopied(false);
              }}
            >
              I’ve saved it
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-5 w-5 shrink-0" /> Create a token
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="token-name" className="text-sm font-medium">
              Name
            </label>
            <Input
              id="token-name"
              className="h-11"
              placeholder="e.g. Claude on my laptop"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Access</legend>
            <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
              {(
                [
                  { value: 'read', label: 'Read only', hint: 'Can view recipes and meal plan' },
                  { value: 'write', label: 'Read + write', hint: 'Can also add and change recipes' },
                ] as const
              ).map((option) => (
                <label
                  key={option.value}
                  className={`flex min-h-[44px] cursor-pointer items-start gap-2 rounded-md border p-3 ${
                    scopeChoice === option.value
                      ? 'border-primary bg-primary/10'
                      : 'border-input'
                  }`}
                >
                  <input
                    type="radio"
                    name="token-scope"
                    value={option.value}
                    checked={scopeChoice === option.value}
                    onChange={() => setScopeChoice(option.value)}
                    className="mt-1 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{option.label}</span>
                    <span className="block text-xs text-muted-foreground">{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor="token-expiry" className="text-sm font-medium">
              Expires after
            </label>
            <select
              id="token-expiry"
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:w-auto"
              value={expiryDays === null ? 'never' : String(expiryDays)}
              onChange={(e) =>
                setExpiryDays(e.target.value === 'never' ? null : Number(e.target.value))
              }
            >
              {EXPIRY_OPTIONS.map((option) => (
                <option
                  key={option.label}
                  value={option.days === null ? 'never' : String(option.days)}
                >
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <Button
            className="min-h-[44px] w-full sm:w-auto"
            disabled={busy !== null || !name.trim() || freshToken !== null}
            onClick={create}
          >
            {busy === 'create' ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="mr-2 h-4 w-4" />
            )}
            Create token
          </Button>
          {freshToken ? (
            <p className="text-xs text-muted-foreground">
              Save the token above before creating another.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your tokens</CardTitle>
        </CardHeader>
        <CardContent>
          {tokens === null ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading tokens…
            </p>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No tokens yet. Create one above to connect an AI assistant.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {tokens.map((token) => {
                const status = tokenStatus(token);
                const confirming = confirmRevokeId === token.id;
                return (
                  <li key={token.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span dir="auto" className="min-w-0 break-words text-sm font-medium">
                        {token.name}
                      </span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        {token.scopes.includes('write') ? 'Read + write' : 'Read only'}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          status === 'Active'
                            ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {status}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Created {formatDate(token.createdAt)} · Last used{' '}
                      {token.lastUsedAt ? formatDate(token.lastUsedAt) : 'never'} ·{' '}
                      {token.expiresAt
                        ? `Expires ${formatDate(token.expiresAt)}`
                        : 'No expiry'}
                    </p>
                    {status === 'Active' ? (
                      confirming ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm">Revoke “{token.name}”?</span>
                          <Button
                            variant="destructive"
                            size="sm"
                            className="min-h-[44px]"
                            disabled={busy !== null}
                            onClick={() =>
                              run(`revoke-${token.id}`, async () => {
                                await revokeApiToken(token.id);
                                setConfirmRevokeId(null);
                                toast({ title: `“${token.name}” revoked` });
                                await load();
                              })
                            }
                          >
                            {busy === `revoke-${token.id}` ? (
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            ) : null}
                            Yes, revoke
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-h-[44px]"
                            disabled={busy !== null}
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="min-h-[44px] text-destructive hover:text-destructive"
                          disabled={busy !== null}
                          aria-label={`Revoke ${token.name}`}
                          onClick={() => setConfirmRevokeId(token.id)}
                        >
                          <Trash2 className="mr-2 h-4 w-4" /> Revoke
                        </Button>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
