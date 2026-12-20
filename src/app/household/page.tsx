'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Copy,
  Link2,
  Loader2,
  LogIn,
  RefreshCw,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth } from '@/components/providers/AuthProvider';
import { useToast } from '@/hooks/use-toast';
import {
  createInvite,
  getActiveInvite,
  leaveHousehold,
  listMyHouseholds,
  removeMember,
  renameHousehold,
  revokeInvite,
  type ActiveInvite,
  type Household,
} from '@/lib/household-api';
import { buildInviteLink } from '@/lib/invite-utils';

// Household settings (Phase 1 step 1.5): members, invite link, rename.
// Reached from the avatar dropdown. Nothing here gates the rack itself —
// enforcement is step 1.8.
export default function HouseholdPage() {
  const { user, signIn } = useAuth();
  const { toast } = useToast();
  const [households, setHouseholds] = useState<Household[] | null>(null);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [invites, setInvites] = useState<Record<string, ActiveInvite | null>>({});
  const [freshLinks, setFreshLinks] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = await listMyHouseholds();
    setHouseholds(data.households);
    setDefaultId(data.defaultHouseholdId);
    setNames(Object.fromEntries(data.households.map((h) => [h.id, h.name])));
    const entries = await Promise.all(
      data.households
        .filter((h) => h.role === 'owner')
        .map(async (h) => [h.id, (await getActiveInvite(h.id)).invite] as const)
    );
    setInvites(Object.fromEntries(entries));
    return data;
  }, []);

  useEffect(() => {
    if (user) load().catch(() => setHouseholds([]));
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
          <Users className="h-6 w-6" /> Household
        </h1>
        <p className="text-sm text-muted-foreground">
          Sign in to see your household, its members, and invite links.
        </p>
        <Button onClick={() => signIn().catch(() => {})}>
          <LogIn className="mr-2 h-4 w-4" /> Sign in
        </Button>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Button asChild variant="ghost" size="icon" aria-label="Back">
          <Link href="/">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Users className="h-6 w-6" /> Household
        </h1>
      </div>

      {households === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading households…
        </p>
      ) : households.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No household found yet. Sign out and back in, then try again.
        </p>
      ) : (
        households.map((household) => {
          const isOwner = household.role === 'owner';
          const invite = invites[household.id];
          const freshLink = freshLinks[household.id];
          return (
            <Card key={household.id}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {household.name}
                  {household.id === defaultId ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                      default
                    </span>
                  ) : null}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal capitalize text-muted-foreground">
                    {household.role}
                  </span>
                </CardTitle>
                {/* IDs are the reference (name is display-only); shown so
                    the owner can pass them to admin tooling like the
                    step 1.6 backfill script. */}
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p className="flex flex-wrap items-center gap-1">
                    Household ID: <code className="break-all">{household.id}</code>
                    <button
                      type="button"
                      aria-label="Copy household ID"
                      className="inline-flex h-11 w-11 items-center justify-center rounded hover:bg-muted sm:h-6 sm:w-6"
                      onClick={async () => {
                        await navigator.clipboard.writeText(household.id);
                        toast({ title: 'Household ID copied' });
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </p>
                  {user ? (
                    <p className="flex flex-wrap items-center gap-1">
                      Your user ID: <code className="break-all">{user.uid}</code>
                      <button
                        type="button"
                        aria-label="Copy your user ID"
                        className="inline-flex h-11 w-11 items-center justify-center rounded hover:bg-muted sm:h-6 sm:w-6"
                        onClick={async () => {
                          await navigator.clipboard.writeText(user.uid);
                          toast({ title: 'User ID copied' });
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </p>
                  ) : null}
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                {isOwner ? (
                  <div className="flex gap-2">
                    <Input
                      className="min-w-0 flex-1"
                      aria-label="Household name"
                      value={names[household.id] ?? household.name}
                      onChange={(e) =>
                        setNames((prev) => ({ ...prev, [household.id]: e.target.value }))
                      }
                    />
                    <Button
                      variant="outline"
                      disabled={
                        busy !== null ||
                        !names[household.id]?.trim() ||
                        names[household.id]?.trim() === household.name
                      }
                      onClick={() =>
                        run(`rename-${household.id}`, async () => {
                          await renameHousehold(household.id, names[household.id].trim());
                          toast({ title: 'Household renamed' });
                          await load();
                        })
                      }
                    >
                      Rename
                    </Button>
                  </div>
                ) : null}

                <div>
                  <h2 className="mb-2 text-sm font-semibold">Members</h2>
                  <ul className="space-y-2">
                    {household.members.map((member) => {
                      const label = member.displayName || member.email || member.uid;
                      return (
                        <li key={member.uid} className="flex items-center gap-3">
                          <Avatar className="h-8 w-8">
                            {member.photoURL ? (
                              <AvatarImage src={member.photoURL} alt="" />
                            ) : null}
                            <AvatarFallback>
                              {label.slice(0, 1).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm">
                              {label}
                              {member.uid === user.uid ? ' (you)' : ''}
                            </div>
                            {member.email && member.displayName ? (
                              <div className="truncate text-xs text-muted-foreground">
                                {member.email}
                              </div>
                            ) : null}
                          </div>
                          <span className="text-xs capitalize text-muted-foreground">
                            {member.role}
                          </span>
                          {isOwner && member.role !== 'owner' ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove ${label}`}
                              disabled={busy !== null}
                              onClick={() =>
                                run(`remove-${member.uid}`, async () => {
                                  await removeMember(household.id, member.uid);
                                  // Only claim success once the refreshed
                                  // list confirms they are gone.
                                  const data = await load();
                                  const stillListed = data?.households
                                    .find((h) => h.id === household.id)
                                    ?.members.some((m) => m.uid === member.uid);
                                  if (stillListed) {
                                    throw new Error(
                                      `${label} is still listed as a member. Please try removing them again.`
                                    );
                                  }
                                  toast({ title: `${label} removed` });
                                })
                              }
                            >
                              <UserMinus className="h-4 w-4" />
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>

                {isOwner ? (
                  <div className="space-y-2">
                    <h2 className="text-sm font-semibold">Invite link</h2>
                    {freshLink ? (
                      <>
                        <div className="flex gap-2">
                          <Input readOnly value={freshLink} aria-label="Invite link" />
                          <Button
                            variant="outline"
                            aria-label="Copy invite link"
                            onClick={async () => {
                              await navigator.clipboard.writeText(freshLink);
                              toast({ title: 'Invite link copied' });
                            }}
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Copy and send this link now — for security it is shown
                          only once. Anyone with the link who signs in joins as
                          editor until it expires or you revoke it.
                        </p>
                      </>
                    ) : invite ? (
                      <p className="text-xs text-muted-foreground">
                        An invite link is active until{' '}
                        {new Date(invite.expiresAt).toLocaleDateString()}. The link
                        itself is shown only when created — regenerate to get a
                        fresh one (the old link stops working).
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Create a link to invite family members. They sign in with
                        Google and join as editors.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        className="flex-1 sm:flex-none"
                        disabled={busy !== null}
                        onClick={() =>
                          run(`invite-${household.id}`, async () => {
                            const created = await createInvite(household.id);
                            setFreshLinks((prev) => ({
                              ...prev,
                              [household.id]: buildInviteLink(
                                window.location.origin,
                                created.code
                              ),
                            }));
                            await load();
                          })
                        }
                      >
                        {invite || freshLink ? (
                          <>
                            <RefreshCw className="mr-2 h-4 w-4" /> Regenerate link
                          </>
                        ) : (
                          <>
                            <Link2 className="mr-2 h-4 w-4" /> Create invite link
                          </>
                        )}
                      </Button>
                      {invite || freshLink ? (
                        <Button
                          variant="ghost"
                          className="flex-1 sm:flex-none"
                          disabled={busy !== null}
                          onClick={() =>
                            run(`revoke-${household.id}`, async () => {
                              await revokeInvite(household.id);
                              setFreshLinks((prev) => {
                                const next = { ...prev };
                                delete next[household.id];
                                return next;
                              });
                              toast({ title: 'Invite link revoked' });
                              await load();
                            })
                          }
                        >
                          <Trash2 className="mr-2 h-4 w-4" /> Revoke
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() =>
                      run(`leave-${household.id}`, async () => {
                        await leaveHousehold(household.id);
                        toast({ title: `Left ${household.name}` });
                        await load();
                      })
                    }
                  >
                    Leave household
                  </Button>
                )}
              </CardContent>
            </Card>
          );
        })
      )}
    </main>
  );
}
