const { randomUUID } = require("crypto");
const { normalizeIngredients } = require("./quantity");
const { NotFoundError } = require("../errors");
const { isRecipeVisible } = require("../HouseholdScope");

const recipesDB = "recipes";

// Phase 1 step 1.7: household scoping with dual-read.
// scope = { uid, householdId } | null (anonymous/legacy).
// - Member reads: own household's recipes + untagged legacy docs
//   (dual-read fallback, logged); other households' recipes invisible,
//   get/update/delete by id -> 404 (existence not leaked).
// - Member writes: create stamps householdId + createdBy=uid; updating an
//   untagged legacy doc adopts it into the household. Client-supplied
//   householdId/createdBy are always stripped (never trusted).
// - Anonymous: exactly as before (enforcement is step 1.8), except the
//   strip above so anonymous creates cannot plant docs into a household.
const createRecipeService = ({ db, logger, mealPlanService, storageBucket, getStorage } = {}) => {
  if (!db) throw new Error("createRecipeService requires a db");
  const log = logger || console;
  const bucketName = storageBucket || "recipe-rack-ighp8.firebasestorage.app";
  const storage = getStorage || (() => require("firebase-admin/storage").getStorage());
  const mealPlan = mealPlanService || require("../MealPlan");

  const uploadRecipeImage = async (base64Data, contentType) => {
    const bucket = storage().bucket(bucketName);
    const buffer = Buffer.from(base64Data, "base64");
    const extension = (contentType && contentType.split("/")[1]) || "jpg";
    const token = randomUUID();
    const filePath = `recipeImages/${randomUUID()}.${extension}`;
    const file = bucket.file(filePath);
    await file.save(buffer, {
      metadata: {
        contentType: contentType || "image/jpeg",
        metadata: { firebaseStorageDownloadTokens: token },
      },
    });
    return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(filePath)}?alt=media&token=${token}`;
  };

  const withNormalizedIngredients = (recipeData) =>
    recipeData.ingredients ? { ...recipeData, ingredients: normalizeIngredients(recipeData.ingredients) } : recipeData;

  const deleteStoredImage = async (imageUrl) => {
    const match = typeof imageUrl === "string" && imageUrl.match(/\/v0\/b\/([^/]+)\/o\/([^?]+)/);
    if (!match || match[1] !== bucketName) return;
    const filePath = decodeURIComponent(match[2]);
    try {
      await storage().bucket(bucketName).file(filePath).delete({ ignoreNotFound: true });
    } catch (error) {
      log.error(`Failed to delete recipe image: ${filePath}`, error);
    }
  };

  // Strip ownership fields from client input; scope stamps them instead.
  const sanitize = (input) => {
    const { householdId: _h, createdBy: _c, ...rest } = input || {};
    return withNormalizedIngredients(rest);
  };

  const loadVisible = async (id, scope) => {
    const doc = await db.collection(recipesDB).doc(id).get();
    if (!doc.exists || !isRecipeVisible(doc.data(), scope)) {
      throw new NotFoundError(`No recipe found with id: ${id}`);
    }
    return doc;
  };

  const createRecipe = async (input, scope = null) => {
    const recipeData = sanitize(input);
    if (scope) {
      recipeData.householdId = scope.householdId;
      recipeData.createdBy = scope.uid;
    }
    let itemRef = null;
    if (recipeData.id) {
      // Client-chosen id must not overwrite another household's recipe.
      const existing = await db.collection(recipesDB).doc(String(recipeData.id)).get();
      if (existing.exists && !isRecipeVisible(existing.data(), scope)) {
        throw new NotFoundError(`No recipe found with id: ${recipeData.id}`);
      }
      if (existing.exists && !scope && existing.data().householdId) {
        // Preserve existing ownership on anonymous legacy overwrite.
        recipeData.householdId = existing.data().householdId;
        if (existing.data().createdBy) recipeData.createdBy = existing.data().createdBy;
      }
      itemRef = db.collection(recipesDB).doc(String(recipeData.id));
      await itemRef.set(recipeData);
    } else {
      itemRef = await db.collection(recipesDB).add(recipeData);
    }
    return { recipeId: itemRef.id };
  };

  const getRecipe = async (id, scope = null) => {
    const doc = await loadVisible(id, scope);
    return { id: doc.id, ...doc.data() };
  };

  const getAllRecipes = async (scope = null) => {
    // Dual-read note: Firestore cannot query for a *missing* householdId
    // field, so during the transition the scoped list is a full scan
    // filtered in memory (92 recipes; also index-missing-safe — the
    // householdId+createdAt composite index can take over once dual-read
    // is removed in step 1.9). Anonymous path is unchanged.
    const snapshot = await db.collection(recipesDB).get();
    const all = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const visible = scope ? all.filter((r) => isRecipeVisible(r, scope)) : all;
    if (scope) {
      const fallback = visible.filter((r) => !r.householdId).length;
      if (fallback > 0) {
        try {
          log.info("dual_read_fallback", { kind: "recipes", householdId: scope.householdId, count: fallback });
        } catch {}
      }
    }
    if (visible.length === 0) {
      log.info("Get all recipes | No recipes found");
      return { recipes: [] };
    }
    return {
      recipes: visible.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""))),
    };
  };

  const updateRecipe = async (input, scope = null) => {
    const { id, ...rawFields } = sanitize(input);
    const fields = rawFields;
    const doc = await loadVisible(id, scope);
    // Adopt untagged legacy docs into the writer's household.
    if (scope && !doc.data().householdId) {
      fields.householdId = scope.householdId;
      if (!doc.data().createdBy) fields.createdBy = scope.uid;
    }
    await db.collection(recipesDB).doc(id).update(fields);
    return true;
  };

  const deleteRecipe = async (id, scope = null) => {
    const doc = await loadVisible(id, scope);
    const { imageUrl } = doc.data();
    await db.collection(recipesDB).doc(id).delete();
    await deleteStoredImage(imageUrl);
    await mealPlan.removeRecipeFromPlan(id, scope);
    return true;
  };

  return { createRecipe, getRecipe, getAllRecipes, updateRecipe, deleteRecipe, uploadRecipeImage };
};

// Production wiring (lazy: importing in tests has no side effects).
let defaultService = null;
const getDefaultService = () => {
  if (!defaultService) {
    const { db, logger, STORAGE_BUCKET } = require("../../../setup");
    defaultService = createRecipeService({ db, logger, storageBucket: STORAGE_BUCKET });
  }
  return defaultService;
};
const delegate = (name) => (...args) => getDefaultService()[name](...args);

module.exports = {
  createRecipeService,
  createRecipe: delegate("createRecipe"),
  getRecipe: delegate("getRecipe"),
  getAllRecipes: delegate("getAllRecipes"),
  updateRecipe: delegate("updateRecipe"),
  deleteRecipe: delegate("deleteRecipe"),
  uploadRecipeImage: delegate("uploadRecipeImage"),
  NotFoundError,
};
