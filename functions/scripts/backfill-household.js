// Phase 1 step 1.6 — backfill migration (docs/multi-user-design.md §3.5/§11).
//
// Stamps every recipes/* doc with householdId + createdBy for the target
// household and copies mealPlans/default -> mealPlans/{householdId}
// (original untouched; deletion is step 1.9(d), deliberately last).
//
// Additive and idempotent: already-tagged docs are skipped, a conflicting
// householdId aborts before any write, and re-running changes nothing.
// DRY-RUN IS THE DEFAULT — writes happen only with an explicit --apply.
//
// The target household is identified ONLY by its Firestore document ID,
// passed explicitly. There is deliberately no lookup-by-name: household
// names are display-only and may collide (verified invariant, §13).
//
// Usage (from functions/, with Application Default Credentials for
// project recipe-rack-ighp8, e.g. `gcloud auth application-default login`):
//   node scripts/backfill-household.js --household-id <id> --owner-uid <uid>
//   node scripts/backfill-household.js --household-id <id> --owner-uid <uid> --apply
//
// Logs counts and document IDs only — never recipe contents.

const RECIPES = "recipes";
const MEAL_PLANS = "mealPlans";
const LEGACY_PLAN_ID = "default";
const DEFAULT_BATCH_SIZE = 400; // Firestore batch limit is 500 writes.

const parseArgs = (argv) => {
  const args = { apply: false, householdId: null, ownerUid: null, projectId: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--dry-run") args.apply = false;
    else if (arg === "--household-id") args.householdId = argv[++i] || null;
    else if (arg === "--owner-uid") args.ownerUid = argv[++i] || null;
    else if (arg === "--project") args.projectId = argv[++i] || null;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.householdId) {
    throw new Error(
      "Missing --household-id <id> (Firestore household document ID; copy it from the Household page). Refusing to guess — never resolved by name."
    );
  }
  if (!args.ownerUid) {
    throw new Error(
      "Missing --owner-uid <uid> (household owner's uid, stamped as createdBy; copy it from the Household page)."
    );
  }
  return args;
};

const entriesOf = (data) =>
  data && Array.isArray(data.entries) ? data.entries : [];

const sameEntries = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Pure classification of recipe docs (ids + the two migration fields only).
const classifyRecipes = (docs, householdId) => {
  const report = {
    total: docs.length,
    alreadyTagged: 0,
    toTag: [],
    missingCreatedBy: [],
    conflicts: [],
  };
  for (const doc of docs) {
    const { householdId: existing, createdBy } = doc.data || {};
    if (existing && existing !== householdId) {
      report.conflicts.push(doc.id);
    } else if (existing === householdId) {
      report.alreadyTagged += 1;
      if (!createdBy) report.missingCreatedBy.push(doc.id);
    } else {
      report.toTag.push(doc.id);
      if (!createdBy) report.missingCreatedBy.push(doc.id);
    }
  }
  return report;
};

const runBackfill = async (
  db,
  { householdId, ownerUid, apply = false, batchSize = DEFAULT_BATCH_SIZE, log = console.log }
) => {
  if (!householdId) throw new Error("householdId is required (explicit ID, never a name).");
  if (!ownerUid) throw new Error("ownerUid is required.");

  // Validate target household + ownership before touching anything.
  const householdSnap = await db.collection("households").doc(householdId).get();
  if (!householdSnap.exists) {
    throw new Error(`No household document with ID ${householdId}. Aborting, nothing written.`);
  }
  const household = householdSnap.data() || {};
  const membership = (household.members || {})[ownerUid];
  if (!membership || membership.role !== "owner") {
    throw new Error(
      `uid ${ownerUid} is not the owner of household ${householdId}. Aborting, nothing written.`
    );
  }

  const recipesSnap = await db.collection(RECIPES).get();
  const recipeDocs = recipesSnap.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} }));
  const recipes = classifyRecipes(recipeDocs, householdId);

  const legacyPlanSnap = await db.collection(MEAL_PLANS).doc(LEGACY_PLAN_ID).get();
  const targetPlanSnap = await db.collection(MEAL_PLANS).doc(householdId).get();
  const legacyEntries = entriesOf(legacyPlanSnap.exists ? legacyPlanSnap.data() : null);
  const targetEntries = entriesOf(targetPlanSnap.exists ? targetPlanSnap.data() : null);
  const mealPlan = {
    legacyExists: legacyPlanSnap.exists,
    legacyEntries: legacyEntries.length,
    targetExists: targetPlanSnap.exists,
    targetEntries: targetEntries.length,
    // Copy only when the target is absent; an existing target with
    // different entries is a conflict (never overwrite a live plan).
    action: !legacyPlanSnap.exists
      ? "none-no-legacy"
      : !targetPlanSnap.exists
        ? "copy"
        : sameEntries(legacyEntries, targetEntries)
          ? "skip-identical"
          : "conflict",
  };

  const report = {
    mode: apply ? "apply" : "dry-run",
    householdId,
    ownerUid,
    recipes: {
      total: recipes.total,
      alreadyTagged: recipes.alreadyTagged,
      toTag: recipes.toTag.length,
      missingCreatedBy: recipes.missingCreatedBy.length,
      conflicts: recipes.conflicts,
    },
    mealPlan,
    written: 0,
    verified: null,
  };

  log(
    `[${report.mode}] household=${householdId} recipes total=${recipes.total} ` +
      `alreadyTagged=${recipes.alreadyTagged} toTag=${recipes.toTag.length} ` +
      `missingCreatedBy=${recipes.missingCreatedBy.length} conflicts=${recipes.conflicts.length}`
  );
  log(
    `[${report.mode}] mealPlans/default exists=${mealPlan.legacyExists} entries=${mealPlan.legacyEntries} ` +
      `mealPlans/${householdId} exists=${mealPlan.targetExists} entries=${mealPlan.targetEntries} action=${mealPlan.action}`
  );
  if (recipes.conflicts.length > 0) {
    log(`conflicting recipe IDs (tagged with another household): ${recipes.conflicts.join(", ")}`);
  }

  if (recipes.conflicts.length > 0 || mealPlan.action === "conflict") {
    throw new Error(
      "Conflicts found (see report above). Aborting before any write — resolve manually, then re-run."
    );
  }

  if (!apply) {
    log("[dry-run] no writes made. Re-run with --apply to perform the backfill.");
    return report;
  }

  // Additive writes only: set householdId where missing; set createdBy
  // only where missing (never overwrite existing attribution).
  const byId = new Map(recipeDocs.map((doc) => [doc.id, doc.data]));
  const writeIds = [...new Set([...recipes.toTag, ...recipes.missingCreatedBy])];
  for (let i = 0; i < writeIds.length; i += batchSize) {
    const batch = db.batch();
    for (const id of writeIds.slice(i, i + batchSize)) {
      const data = byId.get(id) || {};
      const patch = {};
      if (!data.householdId) patch.householdId = householdId;
      if (!data.createdBy) patch.createdBy = ownerUid;
      if (Object.keys(patch).length > 0) {
        batch.update(db.collection(RECIPES).doc(id), patch);
        report.written += 1;
      }
    }
    await batch.commit();
  }

  if (mealPlan.action === "copy") {
    // Exact copy of the legacy doc; `default` stays untouched as rollback.
    await db.collection(MEAL_PLANS).doc(householdId).set(structuredClone(legacyPlanSnap.data()));
    report.written += 1;
    log(`[apply] copied mealPlans/default -> mealPlans/${householdId} (${legacyEntries.length} entries)`);
  }

  // Post-write verification: recount from scratch.
  const afterSnap = await db.collection(RECIPES).get();
  const after = classifyRecipes(
    afterSnap.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} })),
    householdId
  );
  const afterPlanSnap = await db.collection(MEAL_PLANS).doc(householdId).get();
  const afterPlanEntries = entriesOf(afterPlanSnap.exists ? afterPlanSnap.data() : null);
  report.verified = {
    recipesTotal: after.total,
    recipesTagged: after.alreadyTagged,
    recipesUntagged: after.toTag.length,
    recipesConflicting: after.conflicts.length,
    mealPlanEntries: afterPlanEntries.length,
    mealPlanMatchesLegacy: legacyPlanSnap.exists
      ? sameEntries(legacyEntries, afterPlanEntries)
      : null,
  };
  log(
    `[verify] recipes tagged=${after.alreadyTagged}/${after.total} untagged=${after.toTag.length} ` +
      `conflicting=${after.conflicts.length} mealPlanEntries=${afterPlanEntries.length} ` +
      `matchesLegacy=${report.verified.mealPlanMatchesLegacy}`
  );
  if (
    after.toTag.length > 0 ||
    after.conflicts.length > 0 ||
    report.verified.mealPlanMatchesLegacy === false
  ) {
    throw new Error("Verification failed after apply — see counts above. Data additions are additive; re-running is safe.");
  }
  log("[apply] done. Re-running this script should now be a no-op.");
  return report;
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  // Lazy require so tests can import the core without firebase-admin setup.
  const { initializeApp, applicationDefault } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({
    credential: applicationDefault(),
    projectId: args.projectId || process.env.GOOGLE_CLOUD_PROJECT || "recipe-rack-ighp8",
  });
  const report = await runBackfill(getFirestore(), args);
  console.log(JSON.stringify(report, null, 2));
};

if (require.main === module) {
  main().catch((error) => {
    console.error(`backfill-household failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, classifyRecipes, runBackfill };
