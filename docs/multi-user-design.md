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
- Household invite: shareable invite code/link per household (decided
  2026-12-17, §9.3) → `invites/{id}` with a signed, expiring token;
  accepting adds the member.
- Collection sharing: a collection can be shared read-only (or edit) with
  specific users outside the household without exposing the whole rack.
  Shared-collection recipes are readable through that grant only.
- Roles: `owner` (manage members, delete household), `editor` (CRUD recipes,
  plan, collections). `viewer` (read-only) deferred by decision 2026-12-17
  (§9.8); the role field leaves room to add it later.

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
testing, auto-deploy on merge as today. **§11 breaks each phase into small,
sequential, PR-sized sub-steps** with verification gates and rollback notes —
that is the working checklist; this section is the summary.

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

1. **Household-first vs individual-first** — ✅ **DECIDED 2026-12-17:
   household-first confirmed** by Amir. Household is the owning unit
   (solo = household of one), preserving today's family semantics.
2. **Sign-in providers** — ✅ **DECIDED 2026-12-17: Firebase Auth as the
   identity provider, Google first, providers kept pluggable.** Amir is
   open on the starting set; email link and other Firebase providers can
   be enabled later without architectural change.
3. **Invite flow** — ✅ **DECIDED 2026-12-17: shareable invite code/link
   per household** approved by Amir. (Who may invite — owner only vs
   editors — to be settled in step 1.5; default owner + editors.)
4. **Favorites/ratings/notes**: stay household-shared (today's behavior) or
   become per-user in phase 1? (Per-user is more correct multi-user, more
   work; doc defers it.)
5. **Household-shared AI key**: allow a household owner to fund AI for
   members with their key, or strictly per-user BYOK?
6. **Free-tier limits**: cap recipes/collections/AI calls per user, or
   unlimited while it's family-scale? (Affects rate-limit design only.)
7. **MCP household selection** — ✅ **DECIDED 2026-12-20: default
   household + optional selection.** Implemented in 2.3 via the existing
   `X-Household-Id` header (validated against membership, non-member →
   404; MCP clients set it alongside `Authorization`) rather than a
   per-tool `householdId` argument, which would churn all 11 tool
   schemas and the UI cards; a tool argument can be added later if a
   client cannot set headers.
8. **Viewer role** — ✅ **DECIDED 2026-12-17: deferred.** Phase 1 ships
   owner/editor only; viewer role added later if needed.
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

## 11. Sub-step breakdown (working checklist)

Amir's direction (2026-12-17): break each phase into smaller sections so
everything is verified working before the next step, and nothing breaks.
Rules for every sub-step below:

- **One sub-step = one PR** (docs/config-only steps may be smaller), reviewed
  and merged by Amir; auto-deploy on merge as today.
- **Additive before restrictive.** New fields/endpoints/flags land first and
  are verified in production; only then does anything start *requiring* them.
  Enforcement is always its own sub-step, never bundled with the feature it
  enforces.
- **Verify gate before proceeding.** Each sub-step lists a "Done when" check.
  The next sub-step does not start until that check passes in production
  (not just in tests).
- **Rollback is a redeploy** unless stated otherwise: because changes are
  additive, reverting the PR restores prior behavior and old code ignores
  new data. The few irreversible steps are marked ⚠️ and placed last.
- **Owner tags**: `[Amir]` = needs Amir's action/approval (console change,
  merge, secret, IAM, family coordination); `[code]` = code-only PR;
  `[both]` = code PR plus an Amir action to land/verify it.
- Mocked tests only; no production writes in testing (existing practice).
  Production verification is read-only or done by Amir/family using the app.

### Phase 1 — Auth + scoping, in 9 sub-steps

**1.1 Decisions + enable Firebase Auth** `[Amir]`
- Decisions: ✅ recorded 2026-12-17 — §9.1 household-first confirmed;
  §9.2 Firebase Auth as IdP, Google first, providers pluggable;
  §9.3 shareable invite code/link per household; §9.8 viewer role
  deferred (Phase 1 owner/editor only).
- Remaining changes: ✅ Google sign-in enabled in Firebase console
  2026-12-17 (support email pppchevy@gmail.com); web config values +
  authorized domains confirmed as part of step 1.4.
- Depends on: this doc approved. Blocks: 1.4 sign-in UI (1.2 code does
  not depend on console enablement and can proceed in parallel).
- Verify: test sign-in works against the project (console/Auth emulator or
  a throwaway page); no app behavior changed yet.
- Breaks/rollback: nothing user-facing; disabling the provider undoes it.
- Done when: Amir can sign in with Google against `recipe-rack-ighp8`.
  ✅ Done 2026-12-17 (decisions recorded; Google provider enabled).

**1.2 User/household data model + bootstrap endpoint** `[code]`
- Changes: `users/{uid}`, `households/{id}` shapes (§3.1); idempotent
  `POST /api/me/bootstrap` creating user doc + solo household on first
  sign-in; membership-check helper in service layer (unused by existing
  routes yet).
- Depends on: 1.1.
- Verify: mocked unit tests (bootstrap idempotency, membership roles);
  manual call with Amir's real ID token creates exactly one user + household.
- Breaks/rollback: purely additive collections/endpoints; revert PR.
- Done when: bootstrap works in prod for Amir, existing app untouched.
  ✅ Merged 2026-12-17 (PR #11), deployed and verified live (401 without
  token, existing MCP/API unchanged); real-token bootstrap gate completes
  with the sign-in UI in step 1.4.

**1.3 Auth middleware in log-only mode** `[code]`
- Changes: Express middleware verifying `Authorization: Bearer` ID tokens
  (§2), attaching `req.user`; `AUTH_REQUIRED=false` → log
  authenticated/anonymous per route, never reject. Structured logs only
  (no tokens logged).
- Depends on: 1.2.
- Verify: tests for valid/expired/absent token; prod logs show anonymous
  traffic as today and Amir's calls as authenticated once 1.4 ships;
  zero 401s introduced.
- Breaks/rollback: a middleware bug could 500 requests → keep it
  fail-open in log-only mode (catch verify errors, log, continue);
  rollback = env flag off / revert.
- Done when: a few days of logs (or one full family usage cycle) show
  expected auth states and no errors.
  ✅ Merged 2026-12-17 (PR #12), deployed and verified live: existing
  routes/MCP unchanged (200s, zero new 401s), fail-open confirmed with an
  invalid token; observation logs accrue from then on.

**1.4 Web sign-in UI + token plumbing (optional sign-in)** `[both]`
- Changes: sign-in/out UI, token-attaching fetch wrapper, TanStack Query
  keys + localStorage cache keyed by uid (§2). Signing in is *optional*;
  signed-out use works exactly as today.
- Depends on: 1.3 (so tokens are observed), 1.2 (bootstrap on sign-in).
- Verify: Amir signs in/out on phone + desktop; recipes/plan identical
  signed in or out; cache does not leak across account switch on one device.
- Breaks/rollback: cache-keying bugs could show stale/empty list →
  cache version bump forces refetch; rollback = revert (server unaffected).
- Done when: Amir + at least one family member have signed in successfully
  and see the unchanged rack.
  ✅ Merged 2026-12-17 (PR #13), deployed via App Hosting; Amir signed in
  successfully on mobile the same day (screenshot evidence), completing the
  step 1.2 bootstrap gate. Family-member sign-in follows with invites (1.5).
  Header avatar layout fixed same day (PR #14, merged + live): avatar circle
  in the header bar, account dropdown with sign-out.

**1.5 Invites + family onboarding** `[both]`
- Changes: invite creation/acceptance per §9.3 decision (email link or
  code), household member management UI (list, role, remove). Create the
  "Kakon family" household owned by Amir; invite everyone who uses the
  rack today.
- Depends on: 1.4. Blocked by: §9.3 (invite flow), §9.8 (viewer role).
- Verify: a family member accepts an invite and appears as member with the
  right role; non-member cannot accept twice / expired invite rejected
  (tests + one real acceptance).
- Breaks/rollback: invite-token bugs could add wrong person → signed,
  expiring, single-use tokens; owner can remove members; feature is inert
  until enforcement (1.8), so no access changes yet.
- Done when: **every current family user is a household member and has
  signed in at least once.** This is the hard gate for enforcement.
  ✅ Code merged + verified live 2026-12-17 (PR #15): shareable invite link
  per household (high-entropy code, hashed at rest, shown once, 7-day expiry,
  owner create/regenerate/revoke — owner-only rather than the §9.3
  owner+editors default, tighten-able later), join flow with pending-code
  completion across sign-in, member list/remove/leave, household rename.
  Joining keeps any existing solo household and makes the joined household
  the default. Family onboarding underway: at least one family member joined
  via the invite link on 2026-12-17. **Gate still open: Amir to confirm the
  full member list (everyone a member + signed in once) before 1.8.**

**1.6 Migration backfill (additive) + count verification** `[both]`
- Changes: backfill script (§3.5 step 1) with dry-run mode: stamp
  `householdId` + `createdBy` on all recipes, copy
  `mealPlans/default` → `mealPlans/{householdId}` (original untouched).
  Composite indexes (`firestore.indexes.json`) deployed first so scoped
  queries are ready.
- Depends on: 1.5 (household + members exist). Amir runs/approves the
  script against production (it is a production write, done deliberately,
  not in tests).
- Verify: dry-run report first (counts it *would* change); after run,
  counts match exactly (recipes stamped = total, e.g. 92; plan entries
  equal); spot-check several recipes + plan in console/UI; re-running the
  script is a no-op (idempotent).
- Breaks/rollback: wrong household stamp → script is re-runnable with
  corrected mapping; old code ignores new fields, so app behavior is
  unchanged throughout; `mealPlans/default` still authoritative.
- Done when: verification counts match and a re-run changes nothing.
- Status (2026-12-18): code ready — `functions/scripts/backfill-household.js`
  (dry-run default, explicit `--apply`, target household by ID only,
  owner-checked, conflict-abort, batched, post-write count verification)
  plus `householdId + createdAt` composite index and copyable
  household/user IDs on the `/household` page. Amir confirmed 2026-12-18
  the current family members are onboard (more can join later via
  invites), satisfying the 1.5 gate for 1.8.
  ✅ Applied + verified 2026-12-18 via Cloud Shell (PR #23 merged):
  dry-run 92 total / 92 toTag / 0 conflicts, meal plan copy (22 entries);
  Amir approved apply; verification 92/92 tagged, 0 untagged/conflicting,
  meal plan matches legacy; re-run dry-run toTag=0, skip-identical.

**1.7 Household scoping with dual-read** `[code]`
- Changes: Recipes/MealPlan services take `householdId`, check membership,
  404-not-403 cross-household (§3.1); queries scoped by household;
  **dual-read fallback**: docs lacking `householdId` treated as legacy
  household (§3.5 step 2); meal plan reads `mealPlans/{householdId}` with
  fallback to `default`. Still no auth *requirement* — anonymous requests
  map to the legacy household so nothing breaks yet.
- Depends on: 1.6 (data stamped), 1.3 (identity available when present).
- Verify: mocked tests incl. cross-household 404 and dual-read paths;
  prod: signed-in family sees identical rack/plan; anonymous still works;
  logs show zero dual-read fallbacks after a usage cycle (proves backfill
  complete).
- Breaks/rollback: scoping bug could hide recipes → dual-read + anonymous
  legacy mapping bound the blast radius; rollback = revert PR (data fields
  remain, harmless).
- Done when: family usage is normal signed-in, and fallback-hit logs are
  zero.
- Status (2026-12-18): code ready in the 1.7 PR — scope resolver +
  middleware (`X-Household-Id`, non-member 404), scoped Recipes/MealPlan
  services with dual-read fallback + `dual_read_fallback` logging, MCP
  parity when a Bearer token is present, web household switcher
  (multi-household only; single-household shows name) with persisted
  choice and uid+household cache keys. Dual-read list is a filtered full
  scan (Firestore cannot query a missing field; index-missing-safe) —
  the `householdId + createdAt` index takes over when dual-read is
  removed in 1.9.
  ✅ Done live 2026-12-18: PR #24 merged (`115be74`), anonymous rack
  unchanged (92 recipes), composite index deployed/building. No
  enforcement yet (1.8).

**1.8 Enforce auth** `[both]` ⚠️ behavior-changing
- Changes: `AUTH_REQUIRED=true`: API + web require sign-in; anonymous
  requests get 401 with a friendly sign-in page in the web app.
  (2026-12-18 decision, superseding the original "MCP not flipped here"
  plan: hosted MCP tool calls are enforced in 1.8 too — discovery
  `initialize`/`tools/list` stays anonymous per §4, every `tools/call`
  requires a Bearer ID token + household membership. PATs remain
  Phase 2; until then MCP clients need a Firebase ID token, and the
  local stdio server's anonymous REST calls will 401 after the flip.)
- Depends on: 1.5 gate (all family onboarded ✅ confirmed 2026-12-18) +
  1.7 gate (✅ live 2026-12-18). Amir flips the flag, ideally at a time
  family is reachable.
- Verify: signed-out browser sees sign-in, not data; each family member
  signs in and sees the rack; anonymous API + MCP tool call get 401;
  logs show no legitimate-user 401s after the first day.
- Breaks/rollback: someone locked out → flip `AUTH_REQUIRED` back to
  `false` in `functions/.env` and merge (Cloud Build redeploys
  functions, ~minutes; web follows via `GET /api/auth/status`, no web
  redeploy); data untouched.
- Done when: a full week (or agreed period) of enforced auth with no
  lockouts and no rollback.
- Status (2026-12-18): code ready in the 1.8 PR, flag OFF by default in
  code and in the committed `functions/.env` (`AUTH_REQUIRED=false`), so
  merging changes nothing. Flag on: recipes/meal-plan API + MCP tool
  calls 401 anonymous/invalid, members scoped as in 1.7 (cross-household
  404, dual-read kept until 1.9), authenticated no-household users are
  bootstrapped to a solo household instead of locked out, resolver
  errors fail closed (500). Web learns the flag from the public
  `GET /api/auth/status` (+ 401 backstop) and shows an in-place sign-in
  gate signed-out (deep links preserved; `/join` + `/household` open);
  flag off the web is exactly 1.7. **Flip procedure:** edit
  `functions/.env` → `AUTH_REQUIRED=true`, merge to master (Cloud Build
  trigger `deploy-functions-master` redeploys functions because
  `functions/**` changed; or manually
  `firebase deploy --only functions --project recipe-rack-ighp8` from
  Cloud Shell), wait for deploy, then verify (anon API 401, member
  200/92, anon MCP `tools/call` 401, signed-out web prompt). Rollback is
  the same edit back to `false`. ⚠️ Timing: Amir wants Phase 1 finished
  before the weekend / Zurich trip (Dec 20) — flipping right before
  travel shortens the soak/watch period; flip only while family is
  reachable and rollback is at hand. **Flip PR opened 2026-12-18**
  (`chore/enable-auth-required`, `AUTH_REQUIRED=true`): enforcement
  takes effect only when Amir merges it and the functions redeploy
  completes; until then the flag remains OFF live. **Flip done
  2026-12-18:** Amir merged PR #26 (`58f4161`); verified live ~16:00
  IST — `authRequired:true`, anonymous recipes/meal-plan API 401,
  anonymous MCP `tools/call` 401 (discovery open), web shells 200
  with sign-in gate signed-out.

**1.9 Hardening + cleanup** `[both]` ⚠️ contains the irreversible step
- Changes, in order, each verified before the next: (a) deny-all
  Firestore rules (§3.4) deployed; (b) CORS tightened from `origin: true`
  to app origins for REST (MCP stays permissive, §8); (c) remove dual-read
  fallback + anonymous legacy mapping; (d) ⚠️ after a quiet period
  (≥2 weeks post-1.8), delete `mealPlans/default`.
- Depends on: 1.8 gate. Amir approves rules deploy + deletion explicitly.
- Verify: (a) direct client Firestore read is denied, app unaffected
  (Admin SDK path); (b) web app works, cross-origin REST from a random
  origin is blocked; (c) tests + prod smoke; (d) final count check that
  `mealPlans/{householdId}` is the live doc before deleting `default`.
- Breaks/rollback: (a)–(c) revert by redeploy; (d) is irreversible —
  mitigated by the copy in 1.6, the quiet period, and an export of the
  doc taken immediately before deletion.
- Done when: rules deny-all, dual-read gone, legacy doc deleted.
  **Phase 1 complete: data is private, family unaffected.**
- Status (2026-12-19): (a)+(b) code ready in the 1.9(a)+(b) PR —
  `firestore.rules` deny-all for clients (no client Firestore SDK in
  `src/`; Admin SDK bypasses rules, service layer enforces auth +
  scoping) and split CORS in `functions/cors-config.js` (`/api/*`
  allowlisted to the App Hosting + firebaseapp/web.app origins and
  localhost dev; `/mcp` permissive per §8; no-Origin non-browser
  clients unaffected). Merging deploys the CORS change with functions
  (auto-deploy) but **not** the rules: rules deploy is a separate,
  explicit step after merge + Amir's approval —
  `firebase deploy --only firestore:rules --project recipe-rack-ighp8`
  from Cloud Shell, then verify a direct client Firestore read is
  denied and the app is unaffected. Rollback: revert PR (CORS) /
  redeploy previous rules from git history. No `storage.rules` exists
  and none is added here: image upload is base64 → API → Admin SDK,
  no client Storage access; adding storage rules is a flagged
  follow-up, not bundled blindly. (c) dual-read removal and (d)
  legacy `mealPlans/default` deletion remain gated: ≥2 weeks
  post-enforcement quiet period + export, revisit at the Jan 3
  check-in, deletion only with Amir's explicit approval.

### Phase 2 — MCP tokens, in 7 sub-steps

**2.1 Token model + service** `[code]`
- Changes: `apiTokens/{id}` (§4): `rr_pat_` generation, SHA-256 hash at
  rest, scopes (`read`/`write`), expiry, `lastUsedAt`, revocation;
  resolve-token → uid + scopes in service layer. No endpoint accepts
  tokens yet.
- Depends on: Phase 1 complete (identity + households exist).
- Verify: mocked tests (hash-only storage, expired/revoked rejected,
  scope checks); plaintext token never appears in logs/DB fixtures.
- Breaks/rollback: none user-facing; revert PR.
- Done when: token lifecycle tests pass and a token can be minted/revoked
  via test harness against staging data.

**2.2 Token issuance UI** `[both]`
- Changes: "AI assistants" settings page: create (name, scopes, expiry),
  show-once display, list with last-used, revoke. Requires signed-in
  session (Phase 1).
- Depends on: 2.1.
- Verify: Amir creates a read token and a write token, sees each once,
  revokes one; list never re-shows plaintext.
- Breaks/rollback: UI bug could leak token in page state → show-once
  component cleared on navigation; a leaked token is revocable in one
  click; rollback = revert (tokens minted remain valid but unused until
  2.3 — or revoke-all script if needed).
- Done when: Amir has minted his real tokens and revoked a test one.

**2.3 Accept PATs on MCP + REST (additive)** `[code]`
- Changes: Bearer PAT accepted alongside Firebase ID token on REST;
  MCP controller resolves PAT → uid → default household (§4; §9.7 decides
  household selection). Unauthenticated MCP calls **still work** but are
  logged and counted, and tool results carry a deprecation notice.
- Depends on: 2.2 (tokens exist to test with). Blocked by: §9.7.
- Verify: Amir's MCP client with PAT lists/reads recipes as himself;
  same client without PAT still works (with notice); logs distinguish
  PAT / ID-token / anonymous calls.
- Breaks/rollback: auth-resolution bug could scope to wrong household →
  membership check on every call (Phase 1 service layer) bounds it;
  rollback = revert, open behavior returns.
- Done when: Amir's and (if applicable) his wife's assistants run on PATs
  for a usage cycle with correct data.

**2.4 Scopes + tool-list filtering** `[code]`
- Changes: `read` tokens cannot call write tools; write tools hidden from
  `tools/list` for read tokens; unauthenticated `tools/list` still allowed
  for discovery (§4).
- Depends on: 2.3.
- Verify: read-token client sees only read tools and write attempts are
  rejected (tests + manual); write token unaffected.
- Breaks/rollback: over-filtering could hide tools from legitimate write
  tokens → filtering keyed strictly on resolved scopes, tested per scope;
  rollback = revert.
- Done when: read vs write tool lists verified in a real MCP client.

**2.5 Local stdio server on PAT** `[both]`
- Changes: `mcp-server/` sends PAT from env var instead of relying on open
  REST; README updated with setup (URL + token header) for hosted and
  local.
- Depends on: 2.3.
- Verify: local server with PAT passes its mocked suite and a live
  read-only `list_recipes`; without PAT it errors with setup instructions,
  not a stack trace.
- Breaks/rollback: local-only; old version still works until 2.7.
- Done when: Amir's local setup runs on a PAT.

**2.6 Grace period: measure + warn** `[both]`
- Changes: no code behavior change; monitor unauthenticated-call counts
  from 2.3 logging; README + tool-error deprecation notice already live;
  agree the enforcement date with anyone using the endpoint.
- Depends on: 2.3–2.5.
- Verify: unauthenticated calls trend to zero (only health checks /
  discovery remain); every known user confirmed on a PAT.
- Breaks/rollback: n/a — this step exists to make 2.7 safe.
- Done when: **zero unauthenticated tool calls for an agreed window**
  (e.g. 7 days). Hard gate for 2.7.

**2.7 Enforce MCP/REST token auth** `[both]` ⚠️ behavior-changing
- Changes: unauthenticated tool calls rejected with setup instructions;
  REST requires ID token or PAT (already true for web since 1.8; this
  closes the MCP surface).
- Depends on: 2.6 gate. Amir merges/flips at an agreed time.
- Verify: no-token client gets clear auth error; PAT clients unaffected;
  logs show no legitimate rejections after day one.
- Breaks/rollback: a forgotten client breaks → it gets instructions, and
  rollback is reverting to 2.3 behavior (open + logged) in one deploy.
- Done when: a week enforced with no legitimate breakage.
  **Phase 2 complete: no open surface remains.**

### Phase 3 — Collections, in 6 sub-steps

**3.1 Collections model + REST CRUD** `[code]`
- Changes: `collections/{id}` (§6), household-scoped, role-checked CRUD
  endpoints; `recipes.collectionIds` denormalization defined but not yet
  written by UI flows.
- Depends on: Phase 1 (households/roles). Phase 2 not strictly required,
  but ordered after it per §7 rationale.
- Verify: mocked tests incl. cross-household 404, viewer cannot write;
  create/read/update/delete a test collection via API as Amir.
- Breaks/rollback: additive collection/endpoints; revert PR.
- Done when: CRUD verified via API, no UI yet, existing app unchanged.

**3.2 Collections UI (list/detail)** `[code]`
- Changes: collection list + detail pages, create/rename/delete, cover
  from first recipe photo; empty states.
- Depends on: 3.1.
- Verify: Amir creates "Shabbat dinners" in prod UI; family member with
  editor role sees it; viewer (if enabled) cannot edit.
- Breaks/rollback: UI-only over 3.1 API; revert PR, data remains readable
  via API.
- Done when: family can browse/create collections in the web app.

**3.3 Add/remove recipes (transactional membership)** `[code]`
- Changes: add/remove recipe ↔ collection updating `collections.recipeIds`
  and `recipes.collectionIds` in one transaction (§6); recipe-list filter
  by collection; add-to-collection action on recipe page.
- Depends on: 3.2.
- Verify: tests for transaction consistency (both sides always agree,
  including failure injection); manual: add/remove, filter, reorder if
  supported; recipe deletion cleans memberships (test).
- Breaks/rollback: denormalization drift → consistency check script
  (read-only report) + repair path; rollback = revert, memberships remain
  in `collections.recipeIds` as source of truth.
- Done when: membership stays consistent under tests + a week of family
  use, drift report clean.

**3.4 Cross-household sharing** `[both]`
- Changes: `sharedWith` grants (§3.2/§6), "Shared with me" UI section,
  read-only unless editor grant; sharing UI by email/user lookup.
  Blocked by: §9.9 (named-only vs anyone-with-link; doc assumes named).
- Depends on: 3.3.
- Verify: share a collection to a second account; recipient reads only
  that collection's recipes, cannot reach the rest of the household rack
  (explicit negative tests); unshare revokes immediately.
- Breaks/rollback: over-broad grant is the risk → grant checked in
  service layer per recipe read, negative tests are the gate; rollback =
  revert + clear `sharedWith` if needed.
- Done when: negative-access tests pass and a real share/unshare cycle
  works between two accounts.

**3.5 MCP collection tools + UI cards** `[code]`
- Changes: `list_collections`, `get_collection`, `create_collection`,
  `add_recipe_to_collection`, `remove_recipe_from_collection` (§6),
  write-scoped per Phase 2, UI cards reusing recipe-card patterns (both
  UI copies byte-identical, per existing practice).
- Depends on: 3.3 (3.4 if shared collections must appear via MCP —
  decide in PR; default: own-household only first).
- Verify: mocked tool tests; read token sees no write tools; live
  read-only `list_collections` with Amir's PAT.
- Breaks/rollback: additive tools; revert PR removes them.
- Done when: collections usable from an MCP client with correct scoping.

**3.6 Seed + polish** `[both]`
- Changes: seed "Shabbat dinners" from existing Shabbat tag (script,
  dry-run first, Amir-approved run); empty-state copy, cover-image
  fallbacks.
- Depends on: 3.3.
- Verify: dry-run lists exactly the Shabbat-tagged recipes; after run,
  collection contents match tag list; re-run is a no-op.
- Breaks/rollback: seed is additive and deletable as a collection.
- Done when: seeded collection verified. **Phase 3 complete.**

### Phase 4 — Hosted AI + BYOK, in 10 sub-steps

**4.1 Provider layer + Gemini adapter (no user keys yet)** `[code]`
- Changes: `AiProvider` interface + Gemini implementation via Genkit
  (§5.2), structured-output Zod validation + one repair retry; prompts
  shared/ported from `src/ai/flows/`; kosher validation unchanged.
  Exercised only by tests with mocked provider responses.
- Depends on: Phase 2 (identity for attribution); can overlap Phase 3.
- Verify: mocked tests for valid/invalid/repaired outputs; kosher-eval
  cases pass against recorded fixtures; no endpoint exposes it yet.
- Breaks/rollback: none user-facing; revert PR.
- Done when: adapter passes eval fixtures and error taxonomy
  (bad key / quota / invalid output) is defined.

**4.2 KMS + encrypted key storage** `[both]` ⚠️ secrets/IAM
- Changes: Cloud KMS key ring/key; functions runtime SA gets decrypt-only
  IAM; profile key fields (`provider`, `model?`, `keyCiphertext`,
  `keyLast4`, §5.1); settings endpoints to set/replace/delete key,
  requiring fresh auth; plaintext never stored/logged/returned.
- Depends on: 4.1. Amir approves KMS + IAM grants (scoped, decrypt-only)
  and any console steps.
- Verify: security-focused tests (ciphertext at rest, `keyLast4` only in
  responses, logs contain no plaintext — grep test); Amir stores a test
  key, deletes it, confirms gone.
- Breaks/rollback: IAM over-grant is the risk → decrypt-only on the one
  key, reviewed before merge; rollback = disable endpoints + delete
  stored ciphertexts; KMS key itself can be scheduled for destruction
  only after ciphertexts are gone.
- Done when: key round-trip (store → decrypt in memory → delete) verified
  and log-scrubbing tests pass. **Hard gate: no AI tool ships before this.**

**4.3 AI settings UI** `[both]`
- Changes: settings page section: choose provider/model, paste key
  (write-only field), see `keyLast4`, replace/delete; "test key" button
  making one minimal provider call with the user's key.
- Depends on: 4.2.
- Verify: Amir saves his Gemini key, test call succeeds, UI never
  re-displays the key; wrong key yields a clear provider error.
- Breaks/rollback: UI over 4.2 endpoints; revert PR, stored keys remain
  encrypted and deletable via API.
- Done when: Amir's key is stored and test-verified from the UI.

**4.4 Pilot hosted AI tool: `classify_kosher`** `[code]`
- Changes: first AI tool on hosted MCP, using caller's stored key;
  read-scope + key required; tool absent from `tools/list` without a key
  (§5.3). Chosen as pilot: stateless, no writes, easy to verify.
- Depends on: 4.3, Phase 2 scopes.
- Verify: with key → correct classification on known recipes; without
  key → tool hidden; bad key → clean error naming the provider problem;
  usage attributed to Amir in logs (no prompt contents logged).
- Breaks/rollback: provider variance → schema validation + kosher rules
  check (§5.2); rollback = revert PR, tool disappears.
- Done when: pilot runs correctly for Amir in a real MCP client and
  quota usage appears on *his* provider account, not a project key.

**4.5 Remaining AI tools** `[code]`
- Changes: port `suggest_recipes`, `generate_shopping_list`,
  `import_recipe_from_url` to hosted MCP (import stays unsaved-preview +
  Save button from PR #9; saving remains a normal write-scoped
  `create_recipe`).
- Depends on: 4.4 gate.
- Verify: per-tool mocked tests + live read-only checks; import preview
  → save flow end-to-end with a test recipe Amir approves creating (or
  mocked save); kosher constraints hold in suggestions (evals).
- Breaks/rollback: each tool independently revertible; none writes except
  through existing write tools.
- Done when: all 4 AI tools work hosted with BYOK; local server parity
  noted in README.

**4.6 Header override** `[code]`
- Changes: `X-Ai-Api-Key` / `X-Ai-Provider` per-request override (§5.1);
  header keys never persisted or logged; override also enables AI tools
  in `tools/list` for keyless profiles.
- Depends on: 4.5.
- Verify: header-only user (no stored key) can call AI tools; logs/DB
  contain no header key (grep test); stored key resumes when header absent.
- Breaks/rollback: accidental key logging is the risk → log-scrubbing
  tests are the gate; revert PR removes the path.
- Done when: override verified + log-scrub tests pass.

**4.7 Rate limits + usage log** `[code]`
- Changes: per-user rate limits + daily cap (§5.3; §9.6 decides numbers),
  usage log `{uid, provider, model, tool, tokens?, ts}` with a simple
  admin/self view.
- Depends on: 4.5 (real traffic shape known). Blocked by: §9.6 limits.
- Verify: limit triggers in tests; usage rows appear per call without
  prompt contents; legitimate family use stays under limits.
- Breaks/rollback: over-tight limits annoy family → start generous,
  tighten from data; limits are config, rollback = raise/disable.
- Done when: limits + attribution live and observed for a usage cycle.

**4.8 Web AI flows onto user keys** `[both]` ⚠️ quota behavior change
- Changes: web AI server actions (§1: currently project key) switch to
  signed-in user's stored key via the provider layer; no-key users see
  "Add your AI key in Settings" (§5.3) instead of working AI.
- Depends on: 4.3 + 4.7. Amir decides cutover timing and whether a
  household-shared key (§9.5) softens this for family.
- Verify: Amir's web AI usage bills his key; family member without key
  sees the settings prompt, not errors; project-key usage drops to ~zero
  in provider console.
- Breaks/rollback: family AI breaks if they have no key → onboard keys
  first (like 1.5), or household-shared key if §9.5 says yes; rollback =
  flag back to project key temporarily.
- Done when: web AI runs entirely on user keys for a usage cycle.
  **Owner-quota exposure closed.**

**4.9 OpenAI adapter** `[code]`
- Changes: OpenAI implementation behind `AiProvider` (Genkit plugin or
  thin REST adapter, §5.2), default model, settings UI provider option.
- Depends on: 4.5 (interface proven), 4.3 (UI pattern).
- Verify: same eval fixtures + kosher evals pass on OpenAI; a user with
  only an OpenAI key completes suggest/classify/import flows.
- Breaks/rollback: provider-specific output quirks → validation/repair
  path; adapter independently revertible, Gemini unaffected.
- Done when: OpenAI BYOK works end-to-end for a real user.

**4.10 Anthropic adapter** `[code]`
- Changes: as 4.9, for Anthropic.
- Depends on: 4.9 (second adapter proves the abstraction; third is copy).
- Verify: as 4.9, with an Anthropic key.
- Breaks/rollback: as 4.9.
- Done when: all three providers work via BYOK.
  **Phase 4 complete: full toolset hosted, no Gemini lock-in, owner's
  quota untouched by others.**

### Cross-phase safety summary

- **Lockout risk** is concentrated in 1.8 and 2.7; both are gated on
  measured readiness (family onboarded; zero unauthenticated calls) and
  both roll back by flag/revert without data changes.
- **Data-loss risk** is concentrated in 1.6 (additive, verified counts)
  and 1.9(d) (the single irreversible deletion, last, after quiet period
  + export).
- **Secret-handling risk** is concentrated in 4.2/4.6; both are gated on
  log-scrubbing tests, and no AI tool ships before 4.2's gate passes.
- **Open questions (§9) blocking specific sub-steps**: 9.1/9.2/9.3/9.8 →
  1.1/1.5; 9.7 → 2.3; 9.9 → 3.4; 9.6 → 4.7; 9.5 → 4.8. Others (9.4, 9.10)
  do not block this plan.

## 12. Side task: bug reporting from UI + MCP (backlog)

Approved 2026-12-17 as a side task parallel to Phase 1, non-blocking.
Canonical backlog entry: `features.md` → Backlog → "Bug reporting from
UI + MCP (side task)".

Motivation: family onboarding (2026-12-17) surfaced four bugs via
chat/screenshots (join redirect, iOS storage-partitioned sign-in, account
chooser, remove-member 500). Scope: UI "Report a bug" in the avatar menu
(description, optional screenshot, auto context: page, `householdId`, uid,
app version, recent error); MCP `report_bug` tool (tool name + error
context); `bugReports` collection (status `new`/`triaged`/`fixed`/
`wontfix`, severity, source `ui`/`mcp`); owner backlog view; later GitHub
Issues sync; future hook: new report notifies Muse → triage/reproduce →
fix PR for Amir's review, never auto-merge. Guardrails: rate-limit/spam
once multi-household; never attach recipe contents or tokens, context
metadata only. Rough sub-steps are listed in the `features.md` entry.

### Side task 2: runtime config toggle for AUTH_REQUIRED (backlog)

Approved 2026-12-18, parallel to Phase 1, non-blocking. Canonical
backlog entry: `features.md` → Backlog → "Runtime config toggle for
AUTH_REQUIRED (side task)".

Motivation: Amir questioned why flipping `AUTH_REQUIRED` needs a PR +
full redeploy when it's only a config change — because the env var is
baked in at deploy time. Refactor: Firestore `system/config.authRequired`
read at runtime with ~30–60s cache, env var as bootstrap fallback when
the doc is missing; flip/rollback becomes a one-field console edit
effective within a minute. Guardrails: last-known value served on
refresh failure (no enforcement flapping), owner/admin-only writes
(deny-all rules deployed in 1.9 cover client writes),
structured log on every observed flip, mocked tests for
present/absent/error/cache paths. Until this lands, the §11 step 1.8
flip/rollback procedure (edit `functions/.env`, merge, redeploy) stands.

### Side task: mobile-first UX/UI audit (backlog)

Approved 2026-12-19, parallel to multi-user work, non-blocking.
Canonical backlog entry: `features.md` → Backlog → "Mobile-first
UX/UI audit (side task)".

Motivation: Amir's 2026-12-19 Android screenshot — empty-state CTA
buttons ("Let's Cook Up Something!" / "Get a Suggestion") overflow
and clip at both screen edges. Scope: screenshot audit of every
screen at 360–430px widths (home/list, detail, add/edit,
suggest/AI, planner, shopping list, household/join, sign-in gate,
header/switcher, empty states), checklist covering horizontal
overflow, ≥44px tap targets, truncation/wrapping, sticky
header/actions, forms/keyboard, dialogs/dropdowns, image aspect,
loading skeletons, safe-area insets. Includes household-context
visibility: a user in a solo/wrong household sees "Your Recipe
Rack is Empty!" with no hint to switch — current-household
indicator, switcher discoverability, and empty-state guidance are
in scope. Method: prioritized findings first, then small PRs per
screen/issue, verified on real Android + iPhone Safari. Layout/UX
only; desktop must not regress. Rough sub-steps are listed in the
`features.md` entry.

## 13. Status as of 2026-12-17 evening — continue here

(Updated 2026-12-19: 1.6 applied/verified, 1.7 live, 1.8 enforcement
flipped on and verified live 2026-12-18, 1.9(a)+(b) code-ready —
see the dated status notes in §11 and Next steps below.)

(Updated 2026-12-20: Phase 2 started — 2.1 token model + service in
progress. Because 1.8 enforcement is already live (`AUTH_REQUIRED=true`;
anonymous MCP tool calls already return 401), the 2.6 grace period and
2.7 enforcement step are moot: Phase 2 now restores practical MCP
access via PATs rather than closing an open endpoint, and 2.3 becomes
"accept PATs" without a still-open unauthenticated path.)

(Updated 2026-12-20: 2.1 merged (PR #40) and verified behavior-neutral
live the same day; 2.2 token issuance UI + ID-token-only management
endpoints in progress. Tokens still cannot be used as credentials —
that is 2.3, still gated on the §9.7 household-selection decision.)

(Updated 2026-12-20: 2.2 merged (PR #41) and verified live the same
day — anonymous `GET/POST /api/me/tokens` 401, `/ai-assistants` 200,
no regressions. §9.7 decided the same day (default household +
optional `X-Household-Id` header selection, see §9). 2.3 — accept
PATs on MCP + REST scoped surfaces with read/write scope enforcement
on calls (tool-list filtering stays 2.4) — in progress.)

(Updated 2026-12-20: 2.3 merged (PR #42) and live the same day —
PATs authenticate on the scoped surfaces, read-scope write attempts
rejected 403. 2.4 — scope-based MCP tool-list filtering (read PAT
sees only read tools; anonymous/invalid-token discovery list stays
full per §4) — in progress.)

(Updated 2026-12-20: 2.4 merged (PR #43) and live the same day.
2.5 — local stdio server on PAT (`RECIPE_RACK_PAT` env, optional
`RECIPE_RACK_HOUSEHOLD_ID`; missing/invalid token yields setup
instructions per tool call, server still starts; no local tool-list
filtering — API scope enforcement is the boundary, hosted endpoint
filters) — in progress. Phase 2 completion pending Amir's real-token
verification across 2.2–2.5.)

Written at end of day 2026-12-17 so work can resume (2026-12-18) without
context loss. Master at that point: PR #21 merged (`977b354`).

### Done, merged, verified live

- **1.1** Firebase Auth enabled, Google provider only (support email
  pppchevy@gmail.com). Authorized domains include localhost,
  `recipe-rack-ighp8.firebaseapp.com`, `recipe-rack-ighp8.web.app`, and
  `studio--recipe-rack-ighp8.us-central1.hosted.app`.
- **1.2** User/household model + idempotent `POST /api/me/bootstrap`
  (PR #11).
- **1.3** Auth middleware, log-only + fail-open, zero new 401s (PR #12).
- **1.4** Web sign-in UI + token plumbing, sign-in optional (PR #13);
  header avatar in the title bar (PR #14). Amir signed in on mobile;
  bootstrap ran (user + household created), completing the 1.2 gate.
- **1.5** Invites/members/rename (PR #15): shareable invite link (hashed
  at rest, shown once, 7-day expiry, owner create/regenerate/revoke),
  `/join` flow, `/household` page. Family onboarding underway — at least
  one family member joined via invite link on 2026-12-17.
  **Hard gate NOT yet confirmed complete: Amir to confirm everyone who
  uses the rack is a member and has signed in once, before 1.8.**

Nothing is enforced or scoped yet: signed-out app works exactly as before,
all recipes visible to everyone. That changes only at 1.7/1.8.

### Bug fixes from real family use (2026-12-17, all merged + live)

- PR #16 — join flow now redirects home after joining (was stranding the
  member on `/join`; redirect sign-in could also lose the code from the
  URL, now falls back to the sessionStorage pending code).
- PR #17 — iOS sign-in: `authDomain` is now
  `studio--recipe-rack-ighp8.us-central1.hosted.app` with Next.js rewrites
  proxying `/__/auth/*` (and `/__/firebase/*`) to
  `recipe-rack-ighp8.firebaseapp.com`, so the auth handler is same-origin
  (Safari/in-app-browser storage partitioning broke the cross-domain
  redirect: "missing initial state"). Localhost keeps the firebaseapp.com
  default. **Required console config, do not remove:** the Firebase OAuth
  web client ("Web client (auto created by Google Service)", GCP project
  `recipe-rack-ighp8`) has authorized redirect URI
  `https://studio--recipe-rack-ighp8.us-central1.hosted.app/__/auth/handler`
  and JS origin `https://studio--recipe-rack-ighp8.us-central1.hosted.app`
  (added 2026-12-17; without them sign-in fails with
  `redirect_uri_mismatch` on all platforms).
- PR #18 — Google account chooser forced (`prompt: "select_account"`);
  previously Google silently picked the default account.
- PR #19 — Firestore transactions must read before writing:
  remove-member/leave (and a latent bootstrap profile-refresh path) wrote
  then read → 500 in prod.
- PR #21 — Firestore merge-writes deep-merge nested maps: removing a
  member via merge-set left their key in `household.members` (UI said
  removed, refresh showed them back). Membership writes now use
  `tx.update()` to replace the field exactly.
- Lesson: the mocked Firestore fakes now enforce transaction
  read-before-write ordering and deep-merge semantics, so this class of
  bug fails tests instead of reaching prod. Keep fakes faithful.

### Key invariants (verified with Amir 2026-12-17)

- Household correlation is **ID-based**: Firestore household document ID
  is the reference everywhere (`householdIds`, `defaultHouseholdId`,
  invite `householdId`, planned recipe `householdId`,
  `mealPlans/{householdId}`). Name is display-only; duplicate names are
  allowed; rename touches only the `name` field; no lookup-by-name.
  Amir explicitly checked this — never key anything off the name.
- Multi-household membership is supported: joining adds a membership,
  makes the joined household the default, and keeps any solo household.
  **No household switcher UI yet — needed by 1.7.**
- Invite management is owner-only (tighter than §9.3 default, relaxable).
- Owner cannot leave or be removed until ownership transfer exists.
- Roles are owner/editor only (§9.8 viewer deferred).

### Next steps, in order

1. ✅ **1.6 Backfill migration** — applied + verified 2026-12-18 via
   Cloud Shell: 92/92 recipes tagged to the family household, meal plan
   copied (22 entries, legacy untouched), verification re-run toTag=0.
2. ✅ **1.7 Household scoping with dual-read** (+ household switcher UI) —
   merged PR #24 (`115be74`) and live 2026-12-18: anonymous unchanged
   (92), composite index deployed/building (see §11 step 1.7 status).
3. ✅ **1.8 Enforcement** — code merged 2026-12-18 (PR #25, `1b126db`),
   flip merged same day (PR #26, `58f4161`), verified live ~16:00 IST:
   `authRequired:true`, anonymous API + MCP tool calls 401, discovery
   open, signed-out web gate. Rollback is flipping `AUTH_REQUIRED`
   back to `false` in `functions/.env` and merging.
4. **1.9 Hardening** — (a) deny-all rules + (b) CORS tightening code
   ready 2026-12-19 (1.9(a)+(b) PR); rules deploy after merge only
   with Amir's explicit approval (Cloud Shell command in §11). (c)
   remove dual-read and (d) delete `mealPlans/default` stay gated
   until the ≥2-week post-enforcement quiet period + export
   (Jan 3 check-in).

Open §9 decisions (none block 1.6): §9.4 favorites/ratings/notes
household-shared vs per-user; §9.5 household-shared AI key vs per-user
BYOK (blocks 4.8); §9.6 free-tier limits (blocks 4.7); §9.9 public
collection links vs named-only (blocks 3.4). (§9.7 MCP household
selection decided 2026-12-20 — see §9.)

Side task (parallel, non-blocking): bug reporting from UI + MCP — backlog
entry in `features.md`, cross-referenced in §12 above (PR #20).

### Working agreements

- Amir merges his own PRs; never merge without his explicit ask.
- One sub-step = one PR; verify in production before starting the next
  (~3 min for functions auto-deploy, ~4 min for App Hosting web rollout).
- No production writes for testing — mock/stub; read-only live checks
  fine. The 1.6 prod run is a deliberate, Amir-approved exception.
- IAM grants, key revocation, and other console/security changes need
  Amir's explicit approval naming the route/role; prefer narrow scopes.
