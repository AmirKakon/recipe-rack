# Recipe Rack Multi-User Design

Status: **Draft for review** (2026-12-17)
Scope: identity, data isolation, collections, MCP auth, and hosted AI tools with
bring-your-own-key (BYOK). This document proposes; it does not change behavior.

## 1. Goals, non-goals, current state

### Goals

1. **Auth first.** Know who is calling before adding anything valuable (AI tools,
   sharing) to the hosted surface.
2. **Each user sees only their own recipes** (plus what is explicitly shared with
   them through a household or a shared collection).
3. **Collections/cookbooks** as a first-class, shareable grouping beyond tags.
4. **Hosted AI tools without burning the owner's quota**: users bring their own
   AI provider key (Gemini, OpenAI, or Anthropic — no Gemini lock-in).
5. **Zero data loss** for the existing family rack (~92 recipes + meal plan),
   with a rollback path at every phase.
6. Every phase independently shippable; the app stays usable throughout.

### Non-goals (for now)

- Public recipe discovery/social features, comments, following.
- Billing/subscriptions (free-tier limits are an open question, §9).
- Native mobile apps; the Next.js web app remains the client.
- Rewriting the REST API shape — we add auth and scoping, not a v2 API,
  unless a phase explicitly says otherwise.

### Current state (as of master, PR #9 merged)

- **Web app**: Next.js on Firebase App Hosting (`src/app/`, `src/components/`).
  No sign-in; anyone with the URL uses the one shared rack.
- **Backend**: one Express app in Cloud Functions (`functions/index.js`,
  `functions/setup.js`, Gen 1, us-central1), `cors({ origin: true })`, no auth
  middleware. Routes:
  - Recipes: `POST /api/recipes/create`, `POST /api/recipes/uploadImage`,
    `GET /api/recipes/get/:id`, `GET /api/recipes/getAll`,
    `PUT /api/recipes/update/:id`, `DELETE /api/recipes/delete/:id`
    (`functions/Routes/Controllers/Recipes/index.js`)
  - Meal plan: `GET/PUT /api/mealplan`, `POST /api/mealplan/entries`,
    `PUT/DELETE /api/mealplan/entries/:id`
    (`functions/Routes/Controllers/MealPlan/index.js`)
  - MCP: `POST /mcp` (Streamable HTTP, stateless)
    (`functions/Routes/Controllers/Mcp/index.js`)
- **Data** (Firestore, project `recipe-rack-ighp8`):
  - `recipes/{id}` — flat collection, no owner field. Shape per
    `src/lib/types.ts` (`Recipe`): title, ingredients, instructions, cuisines,
    prep/cook time, servingSize, kosherCategory, isFavorite, rating, notes,
    nutrition, imageUrl, createdAt. Service: `functions/Routes/Services/Recipes/index.js`.
  - `mealPlans/default` — a **single shared document** holding an `entries`
    array (`{date, mealType, recipeId}`), mutated transactionally
    (`functions/Routes/Services/MealPlan/index.js`, `DOC_ID = "default"`).
  - Recipe photos in Firebase Storage bucket
    `recipe-rack-ighp8.firebasestorage.app`, path `recipeImages/{uuid}.{ext}`,
    publicly readable via download token.
  - `firestore.rules` is the starter rule (open until 2025-06-28, now expired,
    so direct client access is denied; all access goes through functions with
    the Admin SDK, which bypasses rules). There are effectively **no rules**
    protecting data today — the functions layer is the only gate, and it is open.
- **MCP hosted**: 11 tools (list/search/get/create/update/delete recipe;
  get/set meal plan; add/update/delete meal-plan entry), all with MCP Apps UI.
  Open to anyone with the URL, including `delete_recipe`.
- **MCP local** (`mcp-server/index.js`, stdio): same tools via the REST API,
  plus 4 AI tools — `suggest_recipes`, `classify_kosher`,
  `generate_shopping_list`, `import_recipe_from_url` — using a local
  `GEMINI_API_KEY`. These are local-only precisely because the key is local.
- **Web AI**: Genkit (`src/ai/genkit.ts`) with `@genkit-ai/googleai`,
  model `googleai/gemini-2.5-flash`; ~13 flows in `src/ai/flows/`
  (classify kosher, extract from image/URL/TikTok, suggest, shopping list,
  substitutions, translate, nutrition…). Server actions run on App Hosting
  with the project's own Gemini key — i.e. web AI already spends the owner's
  quota for whoever opens the site.

The through-line: **identity is the missing primitive.** Auth, isolation,
collections, per-user keys, and MCP tokens all hang off "who is this?"

## 2. Identity

### Provider: Firebase Auth

Already on Firebase; no new vendor. Enable:

- **Google sign-in** (primary) — one tap for the family, no passwords to store.
- **Email link (passwordless)** — optional second provider for users without
  Google accounts. Decide in §9; cheap to add later, so not a blocker.

### Web session flow

1. Client uses Firebase Auth JS SDK (`signInWithPopup` / redirect on mobile).
2. Client sends the Firebase **ID token** as `Authorization: Bearer <token>`
   on every API call (`src/lib/recipes-api.ts`, `src/lib/meal-plan-api.ts` gain
   a token-attaching fetch wrapper; TanStack Query keys gain the uid so caches
   never leak across accounts on a shared device — note the existing
   localStorage recipe cache in `src/hooks/use-persisted-recipes.ts` must be
   keyed/cleared per user).
3. Functions verify with Admin SDK `getAuth().verifyIdToken()` in Express
   middleware (`functions/setup.js` or a new `functions/auth.js`), attaching
   `req.user = { uid, email, name }`. Invalid/absent token → 401.
4. Next.js server actions (AI flows) verify the same token passed from the
   client, so web AI is attributable to a user (needed for §5 quotas).

ID tokens are short-lived (1 h) and auto-refreshed by the SDK; no custom
session cookies needed initially. (If SSR personalization is wanted later,
Firebase session cookies are the upgrade path.)

### User profile document

On first sign-in, create `users/{uid}`:
`{ displayName, email, photoURL, createdAt, householdIds: [...],
   defaultHouseholdId, aiProvider?: {...see §5}, settings: {...} }`.
Created by a callable/REST endpoint (`POST /api/me/bootstrap`) idempotently,
not by client-side Firestore writes (rules stay deny-all for clients, §3.4).

## 3. Data model

### 3.1 Households as the sharing unit

A **household** is a shared space ("Kakon family") with members and roles.
Recipes belong to a household; a solo user simply has a household of one
(auto-created at signup). This preserves today's family behavior exactly —
the current rack becomes the Kakon household — while giving individuals
privacy by default (their own household nobody else is in).

```
users/{uid}
households/{householdId}
  { name, createdBy, createdAt,
    members: { [uid]: { role: "owner"|"editor"|"viewer", joinedAt } } }
recipes/{recipeId}
  { ...existing fields...,
    householdId,          // owning space (required after migration)
    createdBy,            // uid, for attribution
    collectionIds: []     // denormalized, see §6
  }
mealPlans/{householdId}   // was mealPlans/default; same entries-array shape
collections/{collectionId}
  { householdId, name, description?, coverImageUrl?, createdBy,
    recipeIds: [],        // ordered
    sharedWith: { [uid]: "viewer"|"editor" }   // cross-household sharing
  }
invites/{inviteId}        // household invites, §9
apiTokens/{tokenId}       // MCP personal access tokens, §4 (hashed)
```

Why household-scoped recipes rather than `ownerId`-only: meal plans, shopping
lists, and favorites/ratings/notes are household concepts today (one shared
plan, family notes). Scoping by household keeps those semantics; `createdBy`
still records who added what. Per-user favorites/ratings would be a later
refinement (move to `users/{uid}/recipeState/{recipeId}`) — flagged, not in
phase 1.

Queries change from "get all recipes" to
`where("householdId", "==", activeHouseholdId)`; add composite indexes in
`firestore.indexes.json` as needed (e.g. householdId + createdAt). The
service layer (`functions/Routes/Services/Recipes/index.js`,
`.../MealPlan/index.js`) takes a `householdId` parameter everywhere; every
read/write first checks membership. **Cross-household access returns 404,
not 403**, to avoid leaking existence.

### 3.2 Sharing model

- Private by default: a new household is visible only to its members.
- Household invite: owner/editor invites by email → `invites/{id}` with a
  signed, expiring token; accepting adds the member. (Flow details §9.)
- Collection sharing: a collection can be shared read-only (or edit) with
  specific users outside the household without exposing the whole rack.
  Shared-collection recipes are readable through that grant only.
- Roles: `owner` (manage members, delete household), `editor` (CRUD recipes,
  plan, collections), `viewer` (read-only). Start with owner/editor; viewer
  is nearly free once roles exist.

### 3.3 Storage

Recipe photos move to `households/{householdId}/recipeImages/{uuid}.{ext}`.
Download-token URLs are unguessable but public; acceptable short-term (same
as today). Hardening option later: serve via signed URLs from functions.
Existing photos keep working (URLs stored on recipes don't change).

### 3.4 Firestore security rules

Today all access is via Admin SDK (rules bypassed) and client rules are
expired-open. Keep that architecture — **clients never talk to Firestore
directly** — and set rules to deny-all as defense in depth:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} { allow read, write: if false; }
  }
}
```

Authorization lives in the functions service layer, where it is unit-testable
with mocks (consistent with current testing practice). If direct client
reads are ever wanted for latency, rules would mirror the membership checks;
explicitly out of scope now.

### 3.5 Migration plan (existing ~92 recipes + meal plan)

Zero-loss, reversible, no downtime window longer than a deploy:

1. **Backfill script** (Admin SDK, run manually, dry-run first): create
   Amir's user doc + "Kakon family" household (owner = Amir's uid, known
   after first sign-in); stamp every `recipes/*` doc with
   `householdId` + `createdBy`; copy `mealPlans/default` →
   `mealPlans/{householdId}` (keep `default` untouched as rollback).
2. **Dual-read deploy**: functions accept auth, scope queries by household,
   but if a recipe lacks `householdId` treat it as belonging to the legacy
   household. (Belt and braces if backfill missed a doc created mid-deploy.)
3. **Verify**: counts before/after (92 recipes, plan entries), spot-check via
   MCP `list_recipes` with Amir's token, web UI smoke test.
4. **Cut over**: remove dual-read fallback; delete `mealPlans/default` only
   after a quiet period (e.g. 2 weeks) — deletion is the only irreversible
   step and is deliberately last and separate.
5. **Rollback** at any point before step 4: redeploy previous functions;
   data additions are additive fields, old code ignores them.

Family members who use the rack today get invited to the household in
phase 1, so nobody loses access when auth turns on. **Auth enforcement
ships only after Amir + family can sign in** (feature-flag the middleware:
`AUTH_REQUIRED=false` → log-only mode first, then enforce).

## 4. MCP auth: personal access tokens

OAuth 2.1 is the MCP-spec direction for remote servers, but it is heavy for a
family app and client support varies. **Personal access tokens (PATs)** are
the pragmatic phase-2 choice; OAuth can layer on later without changing the
authorization model (both resolve to a uid + scopes).

- **Issuance**: in web app settings ("AI assistants" page): name, scopes
  (`read`, `write`; AI tools additionally require a configured key, §5),
  optional expiry (default 1 year). Token shown **once**.
- **Format/storage**: `rr_pat_<random 32+ bytes>`; store only
  `SHA-256(token)` in `apiTokens/{id}` with `{ uid, name, scopes, createdAt,
  expiresAt, lastUsedAt, revokedAt }`. Lookup by hash; constant-time compare
  is inherent to hash lookup. Revocation = set `revokedAt`; takes effect
  immediately (checked per request, stateless server).
- **Presentation**: `Authorization: Bearer rr_pat_...` header in the MCP
  client config, alongside the URL. The MCP controller resolves token →
  uid → household(s); tools operate on the user's default household (an
  optional `householdId` tool arg / `X-Household-Id` header can select
  another household the user belongs to — decide in implementation).
- **Unauthenticated behavior**: `initialize` and `tools/list` may succeed
  (discovery), but every tool call returns an auth error with instructions.
  Alternatively 401 everything except a health check. Recommendation: allow
  `tools/list` (helps clients show setup guidance), require auth for calls.
  AI tools are omitted from `tools/list` when the user has no key (§5).
- **Scopes enforcement**: `read` tokens cannot call create/update/delete/
  set-meal-plan tools; those tools are hidden from `tools/list` for
  read-only tokens.
- **Deprecation of the open endpoint**: announce in README + tool error
  messages; grace period with log-only warnings (count unauthenticated
  calls), then enforce. The local stdio server switches to sending a PAT
  (env var) instead of relying on open REST; REST API gets the same
  Bearer-token middleware as MCP (PAT or Firebase ID token both accepted).

## 5. Hosted AI tools + BYOK provider layer

### 5.1 Where keys live: compare and recommend

| | Header-only (per request) | Stored per user (encrypted) |
|---|---|---|
| Key at rest on server | Never | Yes, encrypted (KMS envelope) |
| Web app AI | Awkward (key in browser) | Natural (profile setting) |
| MCP AI | Natural (client config header) | Natural (nothing extra in client) |
| Rotation/revocation | User edits client config | User edits profile; instant |
| Blast radius of DB leak | None | Ciphertexts only, KMS-gated |
| Friction | Configure every client/device | Configure once |

**Recommendation: stored per user, encrypted, with header override.**
Profile stores `{ provider, model?, keyCiphertext, keyLast4 }`; encryption
via Google Cloud KMS envelope encryption (per-user DEK wrapped by a KMS key;
functions runtime SA gets decrypt permission; plaintext exists only in
memory during a call, never logged). Secret Manager per-user secrets are an
alternative but scale poorly (one secret per user, IAM per secret); KMS
envelope in Firestore is simpler. An `X-Ai-Api-Key` (+ `X-Ai-Provider`)
header, if present, overrides the stored key for that request — best of
both, and lets power users keep keys out of our DB entirely.

The owner's own key remains only for the owner's account, as his stored key.
Nobody else's usage touches his quota. A household-shared key (owner pays
for family) is a possible later toggle — open question §9.

### 5.2 Provider abstraction

The AI work is text-in/structured-JSON-out. Define one internal interface:

```ts
interface AiProvider {
  generateStructured<T>(prompt, zodSchema, opts): Promise<T>;
}
```

Implementations: **Gemini first** (prompts already tuned; reuse Genkit +
`@genkit-ai/googleai` as in `src/ai/genkit.ts`), then OpenAI and Anthropic
via Genkit plugins (`@genkit-ai/openai`, `@genkit-ai/anthropic` —
verify current plugin names/maintenance at implementation time; if a plugin
is immature, a thin direct-REST adapter behind the same interface is fine).
Per-provider default models (cheap/fast tier, e.g. Gemini Flash class),
user-overridable in profile. All outputs validated against the existing Zod
schemas (`src/lib/schemas.ts`, `src/ai/schemas/`); invalid output → one
repair retry → clean error. Kosher constraints stay in prompts + validation
(meat/dairy conflict check in `src/lib/kosher.ts` applies regardless of
provider), with the kosher-evals backlog item as regression tests per
provider.

Where it runs: hosted MCP AI tools in `functions/` (port the 4 local tools;
share prompt/schema code with `src/ai/flows/` — likely a small shared
package or duplicated-with-tests, decide at implementation; note functions
is CommonJS JS today, web is TS — this may motivate converting the MCP
controller to TS or keeping a JS port). Web AI flows switch from project
key to the signed-in user's key through the same layer.

### 5.3 No-key behavior, limits, attribution

- No key configured → AI tools **absent from `tools/list`**; web AI buttons
  show "Add your AI key in Settings" instead of erroring.
- Rate limits per user (e.g. token bucket in Firestore or in-memory per
  instance + daily cap) to bound abuse even with BYOK (protects our
  functions bill, not their quota).
- Usage log per call: `{ uid, provider, model, tool, tokensIn/Out?, ts }`
  — never prompt contents by default. Enables cost attribution and abuse
  detection. Provider errors (bad key, quota) surface verbatim-ish to the
  user whose key it is.

## 6. Collections within multi-user

- CRUD in web UI + REST (`/api/collections...`), scoped to household,
  role-checked like recipes.
- Recipe ↔ collection membership: `collections.recipeIds` (ordered, source
  of truth) + denormalized `recipes.collectionIds` for filtering; update
  both in a transaction. A recipe can be in many collections.
- UI: collection list/detail, add/remove recipes, cover from first recipe
  photo, filter recipe list by collection.
- Sharing: per §3.2 (`sharedWith` map); shared collections appear in the
  recipient's UI under "Shared with me", read-only unless editor.
- MCP tools: `list_collections`, `get_collection`, `create_collection`,
  `add_recipe_to_collection`, `remove_recipe_from_collection` (write-scoped),
  with UI cards reusing the recipe-card page patterns.
- Seed examples after migration: "Shabbat dinners" from existing Shabbat tag.

## 7. Phased implementation plan

Each phase: PR(s) for Amir's review, mocked tests, no production writes in
testing, auto-deploy on merge as today.

### Phase 1 — Auth + scoping (foundation) · size: L · risk: medium

Firebase Auth (Google), `users`/`households`, auth middleware (log-only →
enforce), household scoping in Recipes/MealPlan services, web sign-in UI +
token plumbing + per-user cache keying, migration script + backfill,
deny-all Firestore rules, invites (basic email invite).
*Risk*: locking family out → mitigated by log-only mode, invite-first
rollout, additive migration, rollback (§3.5).
*Ships value alone*: the open endpoint/API closes; data is private.

### Phase 2 — MCP tokens · size: M · risk: low

PAT issuance UI + `apiTokens`, MCP/REST Bearer auth, scopes, tool-list
filtering, local server PAT support, deprecation of unauthenticated calls.
*Ships value alone*: assistants act as a person, revocably.

### Phase 3 — Collections · size: M · risk: low

Collections CRUD + UI + sharing + MCP tools (§6).
*Ships value alone*: cookbooks, the visible product feature.

### Phase 4 — Hosted AI + BYOK · size: L · risk: medium

Provider layer (Gemini), stored-key encryption (KMS), settings UI, port 4 AI
tools to hosted MCP, web flows onto user keys, rate limits + usage log.
Then OpenAI/Anthropic adapters as fast-follow PRs (size S–M each).
*Risk*: key handling correctness → KMS envelope, never log plaintext,
security review of the settings endpoint; provider output variance →
schema validation + kosher evals.
*Ships value alone*: full toolset from any MCP client, owner's quota safe.

Ordering rationale (Amir's direction): auth before AI; tokens before
collections because collections' MCP tools need scoped identity; AI last
because it is the only phase that spends money and handles secrets.

## 8. Security & privacy

- **Authorization in one place**: service layer checks membership/role on
  every operation; controllers never trust client-supplied householdId
  without membership check. 404-not-403 for cross-household IDs.
- **Tokens**: hashed at rest, shown once, scoped, expiring, revocable,
  `lastUsedAt` visible to the user.
- **API keys**: KMS envelope encryption, decrypt only in functions memory,
  never returned to clients (only `keyLast4`), never logged; header-override
  keys likewise never persisted/logged. Settings endpoint requires fresh
  auth (recent sign-in) for key changes.
- **Abuse**: per-user rate limits on AI + write endpoints; App Check
  consideration for web; CORS tightened from `origin: true` to the app
  origin(s) once auth lands (MCP endpoint keeps permissive CORS — it is
  token-authenticated, not cookie-based).
- **Account deletion**: delete user doc, tokens, stored key; households
  where sole owner → delete or transfer (prompt); recipes they created in
  shared households → anonymize `createdBy` or delete per user choice.
- **Data export**: JSON export of user's households' recipes/collections/
  plan (also satisfies the import/export backlog item's export half).
- **Privacy**: usage logs exclude prompt/recipe contents; no third-party
  analytics added by this design.

## 9. Open questions for Amir (decisions needed)

1. **Household-first vs individual-first**: this doc proposes household as
   the owning unit (solo = household of one). Alternative: recipes owned by
   users, households only share. Household-first preserves today's family
   semantics; confirm.
2. **Sign-in providers**: Google only, or Google + email link from day one?
3. **Invite flow**: email invite links, or simpler shareable invite code per
   household? Who can invite (owner only vs editors)?
4. **Favorites/ratings/notes**: stay household-shared (today's behavior) or
   become per-user in phase 1? (Per-user is more correct multi-user, more
   work; doc defers it.)
5. **Household-shared AI key**: allow a household owner to fund AI for
   members with their key, or strictly per-user BYOK?
6. **Free-tier limits**: cap recipes/collections/AI calls per user, or
   unlimited while it's family-scale? (Affects rate-limit design only.)
7. **MCP household selection**: default household only, or `householdId`
   tool argument for multi-household users?
8. **Viewer role** in phase 1, or owner/editor only?
9. **Public sharing links** for a collection (anyone-with-link read), or
   named-user sharing only? (Anyone-with-link reintroduces an open surface;
   doc assumes named-only.)
10. **QRganize integration** under multi-user: pantry check is household
    inventory — does QRganize get the same household model later, or stay
    single-household? (Out of scope here; noted so phase 1 doesn't paint
    it into a corner.)

## 10. Alternatives considered

- **Header-only BYOK** (no stored keys): simplest and safest for keys, but
  web AI becomes clunky and every client/device needs configuring.
  Rejected as sole mechanism; kept as override (§5.1).
- **Owner's key + auth + rate limits**: zero friction, but quota/abuse risk
  concentrates on Amir and contradicts his BYOK direction. Rejected;
  household-shared key (§9.5) is the bounded version if wanted.
- **OAuth 2.1 for MCP instead of PATs**: spec-aligned, better UX in
  supporting clients, but significant implementation + client-support
  variance today. Deferred; PATs first, OAuth can front the same
  uid+scopes model later.
- **Single-tenant with tokens only** (no accounts/households; just lock the
  endpoint): much smaller, solves the open-endpoint problem, but blocks
  collections sharing, per-user keys, and anyone else joining — the
  direction Amir chose. Rejected, though phase 1's middleware is most of
  that work anyway, so little is wasted if priorities change.
- **Per-user recipe ownership without households**: cleaner isolation story,
  but breaks shared meal plan/family notes semantics and makes the family
  rack a special case. Rejected in favor of households (§3.1, §9.1).
- **Direct client Firestore access with security rules**: fewer function
  hops, but duplicates authorization in rules + services and complicates
  MCP/REST parity. Rejected; deny-all rules + service-layer auth (§3.4).
