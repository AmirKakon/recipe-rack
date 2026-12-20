# Recipe Rack — Mobile-first UX/UI audit, step 1 findings

Audit date: 2026-12-19. Approved by Amir 2026-12-19. This is step 1
(findings only, no UI code changes). Canonical backlog entry:
`features.md` → "Mobile-first UX/UI audit (side task)".

## Method and limits

- Static sweep of every screen/component at 360 / 390 / 430px
  assumptions: home/list, recipe detail, add/edit form (+ scan
  dialog), suggest dialog, planner, shopping list, household,
  join, sign-in gate, header + household switcher, empty/error/
  loading states, dialogs/dropdowns/toasts, Cook Mode.
- Checked: fixed widths, `flex` without wrap, `whitespace-nowrap`,
  tap targets <44px, truncation, sticky elements, form input font
  sizes (iOS zoom), `vh` vs `dvh`, safe-area insets, Hebrew/RTL.
- Known finding #1 is from Amir's real-device screenshot
  (2026-12-19, Android). No production sign-in was used and no
  real recipe contents were captured; populated signed-in states
  are assessed from code and must be confirmed on real devices
  (see "Needs real-device verification").
- Line numbers are against master `73bfeef` (PR #29 merge).

Severity: **High** = clipped/blocking or every-screen friction;
**Medium** = frequent annoyance or mis-tap risk; **Low** = polish.

## Findings

| # | Sev | Screen | Issue | Evidence | Fix size |
|---|-----|--------|-------|----------|----------|
| 1 ✅ merged PR #31 | High | Home empty state | CTA row `flex gap-4` with two `size="lg"` (h-11, px-8) `whitespace-nowrap` buttons cannot fit 360–430px; both clipped at screen edges (Amir's screenshot). Card also has no horizontal padding, so text touches edges. | `src/app/HomePageClient.tsx:488-500`, `src/components/ui/button.tsx` (lg px-8, nowrap) | S |
| 2 ✅ merged PR #32 | High | Home empty state / household context | Empty rack gives no hint which household is active or that switching exists — solo-household users think recipes vanished. Active household is only inside the avatar dropdown. | `HomePageClient.tsx:488-500`; `src/components/layout/AuthButton.tsx:104-130` | M |
| 3 ✅ merged PR #33 | High | Header (home) | Sticky header stacks title + 4 full-width `size="lg"` buttons vertically on mobile and stays pinned (`sticky top-0`): roughly 300px of a ~700px viewport permanently consumed while scrolling the list. | `src/components/layout/Header.tsx:14-48` | M |
| 4 ✅ merged PR #31 | High | All dialogs | `DialogContent` is `w-full max-w-lg` with no side margin — flush to both screen edges on phones; close button is a 16px icon with no padding (tiny target, overlaps long titles). | `src/components/ui/dialog.tsx` DialogContent | S |
| 5 ✅ merged PR #35 (shell PR #31) | High | Dialogs with forms | `max-h-[90vh]` + centered positioning: `vh` ignores mobile browser chrome/keyboard, so form footers (Save) can sit under the keyboard or off-screen; no `dvh`, no sticky footer. Scan dialog has no max-height at all. | `RecipeForm.tsx:580,984`; `HomePageClient.tsx:539`; `ShoppingListDialog.tsx:177`; swap/pantry/translate dialogs | M |
| 6 ✅ merged PR #35 | High | Add/edit form | Ingredient name/quantity inputs are `text-sm` (14px) → iOS Safari auto-zooms on focus and doesn't zoom back. Same for scan URL/TikTok inputs (`text-sm`). Main fields correctly use `text-base`. | `RecipeForm.tsx:853,866,1008,1051,1065` | S |
| 7 ✅ merged PR #36 | High | Planner | Densest screen, smallest targets: entry title `text-xs` truncated, remove button 28px, "Add" row ~24px tall `text-xs`, "Back to this week" bare `text-xs` link. Mis-taps likely; titles unreadable at a glance in kitchen. | `src/app/planner/page.tsx:113,146-172` | M |
| 8 ✅ merged PR #34 | Medium | Global buttons | Base sizes below 44px guideline: default h-10 (40px), sm h-9 (36px), icon h-10. Used everywhere (filters, scale, swaps, save-notes…). Fixing base sizes shifts desktop too — needs care or a mobile-only bump. | `src/components/ui/button.tsx` size variants | M |
| 9 ✅ merged PR #34 | Medium | Recipe list (mobile cards) | Favorite/edit/delete icon buttons forced to 32px (`h-8 w-8`), adjacent with 4px gap — delete is a mis-tap away from edit. Cuisine tag badges are tap targets ~22px tall. | `src/components/recipe/RecipeList.tsx:44-90,116` | S |
| 10 🔧 stars merged PR #34; rest open | Medium | Recipe detail | Four action buttons (Back/Edit/Cook/Print) wrap into 2 rows eating top of screen; Print is low-value on phone. Card padding p-6 wastes width. Star rating interactive targets are 28px. Scale buttons sm (36px). | `src/app/recipe/[id]/page.tsx:72-90`; `RecipeView.tsx:124,250`; `StarRating.tsx` (size 28, no padding) | S–M |
| 11 ✅ merged PR #34 | Medium | Home filters | Cuisine filter badges ~22px tap targets; sort select `w-44 h-9` (176×36) plus Favorites/Shabbat sm buttons wrap awkwardly at 360px. | `HomePageClient.tsx:386-437` | S |
| 12 ✅ merged PR #35 | Medium | Add/edit form | Ingredient row: name + quantity (w-1/3) + delete squeezed in one row at 360px; instruction reorder/delete buttons 28px stacked. Photo row: fixed `w-40` preview + buttons side-by-side squeezes. Scan tabs: 3 labels in `grid-cols-3` truncate. | `RecipeForm.tsx:713-765,845-880,905-925,993` | M |
| 13 ✅ merged PR #36 | Medium | Shopping list | Recipe-picker rows ~36px (`py-2` + checkbox), item rows similar; footer buttons not full-width/sticky, so "Build" scrolls away in long lists. Nested scroll (`max-h-[45vh]` inside 90vh dialog) traps touch scroll. | `ShoppingListDialog.tsx:177-280` | S–M |
| 14 ✅ merged PR #34 | Medium | Household page | Copy-ID buttons 24px; rename input+button row squeezes at 360px; invite/regenerate/revoke buttons wrap without full-width treatment; member remove is 40px icon next to role text. | `src/app/household/page.tsx:151-180,186-210,260-340` | S |
| 15 ✅ merged PR #37 | Medium | Toasts | Mobile toasts pin to top, full-width, p-6 — cover the sticky header/title and ignore notch safe-area; long messages block the screen's primary area. | `src/components/ui/toast.tsx:20` | S |
| 16 ✅ merged PR #37 | Medium | Global viewport | No `viewport-fit=cover` / safe-area padding anywhere; `min-h-screen` (100vh) on gate/join/detail causes jumpiness with mobile browser chrome. Cook Mode fixed overlay has no safe-area padding for notch/home indicator, footer nav sits at very bottom edge. | `src/app/layout.tsx` (no viewport export); `SignInGate.tsx:34,44`; `join/page.tsx:103`; `CookMode.tsx:158,254` | S |
| 17 ✅ merged PR #37 | Medium | Hebrew/RTL | No `dir="auto"` on recipe titles, ingredients, instructions, or list cards (only Translate dialog sets dir). Hebrew titles render LTR-aligned, list markers/quantities can order oddly. Long Hebrew titles also lack `break-words` (overflow risk with nowrap contexts). | `RecipeView.tsx:128-130,265-295`; `RecipeList.tsx:104-115`; cf. `TranslateDialog.tsx:57,83` | S |
| 18 ✅ merged PR #31 | Low | Sign-in gate / join | Sign-in button not full-width (small target, left-aligned in card); otherwise gate/join cards are sound (max-w-md, p-4). | `SignInGate.tsx:58-75`; `join/page.tsx:103` | S |
| 19 ✅ merged PR #31 | Low | Recipe detail error state | "Go Home" + "Try Again" `flex space-x-4` lg buttons — same overflow pattern as #1 at 360px when both show. | `src/app/recipe/[id]/page.tsx:55-64` | S |
| 20 ✅ merged PR #37 | Low | Home loading skeleton | Skeleton rows don't match mobile card layout (title+tags+actions), causing reflow when recipes arrive. | `HomePageClient.tsx:439-455` | S |
| 21 ✅ merged PR #37 | Low | Holiday banner / suggest dialog | Banner wraps acceptably but CTA drops below text full-width-less; suggest result cards' sm buttons 36px. Acceptable, polish only. | `HolidayBanner.tsx:25-35`; `HomePageClient.tsx:560-640` | S |
| 22 ✅ merged PR #32 | Low | Avatar / switcher | Avatar target 40px (close to guideline); dropdown w-56 fits 360px; household names truncate with title tooltip (no tooltip on touch — long names indistinguishable). | `AuthButton.tsx:88,96,123` | S |

### What's already good (keep)

- Mobile recipe cards instead of table (`RecipeList.tsx:96-122`),
  `min-w-0`/truncate in the right places, tags wrap.
- Search input `text-base` (no iOS zoom), filter toggle collapses
  to icon on mobile, active-filter count badge.
- Planner grid is 1-column on phones (not a squeezed 7-col table).
- Form main fields `text-base`, most form buttons `w-full sm:w-auto`,
  dialogs scroll internally, suggestion footer stacks full-width.
- Recipe hero image `aspect-video object-cover` with responsive
  `sizes`; thumbnails fixed 40px, no distortion.
- Gate/join centered cards; invite flow auto-redirects home.

## Proposed fix sequence (one sub-step = one PR)

1. **Overflow + dialog shell** (findings 1, 4, 19, 18) — **merged
   PR #31 2026-12-19** (empty-state/error CTAs stack full-width on
   mobile + card padding; dialog/alert-dialog shell: side margin,
   `max-h-[calc(100dvh-2rem)]`, scrollable body, sticky footer,
   44px close target; full-width sign-in button). Original scope: stack
   empty-state CTAs full-width on mobile + card padding; dialog
   side margin + 44px close target; error-state buttons wrap;
   full-width sign-in button. Small, visible, closes Amir's
   screenshot issue.
2. **Household context visibility** (2, 22) — **merged PR #32
   2026-12-19**: active household name beside the avatar in the
   header, empty-state "You're viewing {household}" guidance with
   one-tap switch buttons (or invite/join link), 44px avatar,
   dropdown fits phone width, switcher names wrap.
3. **Header compaction** (3) — **merged PR #33 2026-12-19**,
   option A chosen by Amir: 2×2 action grid with full labels on
   mobile that scrolls away; only the title bar (title +
   household + avatar) stays sticky. Desktop row unchanged.
   Awaiting real-device verification.
4. **Tap-target pass** (8, 9, 11, 14, 10-stars) — **merged
   PR #34 2026-12-20**: base button sizes 44px on mobile
   (default/sm/icon, `sm:` reverts to desktop sizes), list
   actions 44px with wider gap on mobile cards, cuisine/filter
   badges 44px tall on mobile, sort select 44px, household
   copy buttons 44px + invite buttons wrap/full-width,
   interactive stars 44px targets. Desktop sizes unchanged.
5. **Forms + dialogs under keyboard** (5, 6, 12) — **merged
   PR #35 2026-12-20**: dialog top-anchored on mobile (centered
   `sm+`) on top of cluster 1's `dvh` cap + sticky footer, so the
   keyboard cannot push the header/Save off-screen;
   `text-base` (16px) on ingredient/quantity/scan inputs and the
   select trigger on mobile (`sm:` reverts) to stop iOS focus
   zoom; ingredient rows wrap (name full-width, quantity + delete
   below), instruction reorder/delete 44px on mobile, photo row
   stacks, scan tabs use short mobile labels at 44px height.
   Desktop layout unchanged. Keyboard behavior still needs
   real-device verification (step 8), especially iOS Safari
   where `dvh` does not shrink with the keyboard.
6. **Planner + shopping density** (7, 13) — **merged
   PR #36 2026-12-20**: planner entry titles `text-sm` + 44px title/
   remove/Add/"Back to this week" targets on mobile (`sm:`
   reverts to dense desktop); shopping picker/item rows 44px
   with `text-base` on mobile, nested `45vh` scroll removed
   (dialog shell scrolls, sticky footer from cluster 1 keeps
   Build/Copy reachable), footer buttons full-width on mobile.
   Desktop density unchanged.
7. **Viewport/RTL/toast polish** (15, 16, 17, 20, 21) —
   **merged PR #37 2026-12-20**: `viewport-fit=cover` viewport
   export; `min-h-dvh` on home/gate/join/detail/planner;
   Cook Mode header/footer/timer safe-area padding; toasts move
   to bottom on mobile with safe-area padding, compact padding,
   always-visible 44px close (desktop bottom-right unchanged);
   `dir="auto"` + `break-words` on recipe titles, ingredients,
   instructions, list cards, Cook Mode step, suggestion cards;
   loading skeleton matches mobile card layout; holiday CTA and
   suggestion actions full-width on mobile.
8. **Real-device verification** (below) — **pending** (Amir /
   family, Android Chrome + iPhone Safari + WhatsApp in-app
   browser). Clusters 1–7 are all merged (PRs #31–#37,
   2026-12-19/20); this step is the remaining gate before the
   audit can be called verified on real devices. Known remainder
   outside the clusters: finding 10's non-star part (recipe-detail
   action-button wrap / Print on phone / card padding) is still
   open — optional follow-up if Amir wants it.

## Needs real-device verification (Amir / family)

Signed-in populated states could not be screenshot-verified
without a production session, by design. Please check on
Android Chrome + iPhone Safari (and WhatsApp in-app browser):

- Home populated list scroll under sticky header (finding 3 feel).
- Recipe detail with long Hebrew title + photo; Cook Mode with
  notch/home indicator; timer row.
- Add/edit form with keyboard open (Save reachable? iOS zoom on
  ingredient fields — finding 6), photo picker, scan dialog tabs.
- Planner with a full week; shopping list build + check-off
  one-handed in a store.
- Household page as owner (invite link copy), join flow from a
  WhatsApp link on iPhone.
- Toasts at the bottom over the home indicator (finding 15);
  avatar dropdown with long household names.
- Header 2×2 grid label fit at 360px ("Shopping List" /
  "Suggest Recipe"); empty-state buttons + household switch hint.
- Dialog margins + sticky footer; scan-dialog tabs; shopping
  footer buttons reachable one-handed.
- Loading skeleton → populated list reflow (finding 20).

## Visual-test polish (2026-12-20)

Local headless rendering at 360/390/430px (mocked data, no
prod sign-in) plus a signed-out browser check found three
leftovers, fixed in PR #39 (merged 2026-12-20):

- Signed-in header title truncated to "Recipe Ra…" beside the
  household name + avatar at ~443px and below. Title now never
  truncates; the household name truncates first (3.5rem cap and
  no Users icon below 420px, 6.5rem at 420px+, 10rem at `sm+`),
  so household context stays visible at 360px.
- Header "Sign in" button 40px → 44px on mobile (`sm:` reverts
  to 40px desktop).
- Select trigger (kosher-category select in the recipe form)
  40px → 44px on mobile via the shared `SelectTrigger`
  (`sm:` reverts); sort select already 44px.
- Cuisine badge pills render tall (44px tap target from
  cluster 4) — intentional, left as is.

Still needs real-device verification (step 8): signed-in
header at 360px with a long household name, keyboard/iOS
behavior, safe-area, WhatsApp in-app browser.
