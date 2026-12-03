const { randomUUID } = require("crypto");
const { getStorage } = require("firebase-admin/storage");
const { db, logger, STORAGE_BUCKET } = require("../../../setup");
const { normalizeIngredients } = require("./quantity");
const { NotFoundError } = require("../errors");
const MealPlanService = require("../MealPlan");

const recipesDB = "recipes";

// Upload a recipe image (base64) to Storage and return a public download URL.
// Storage is resolved lazily (inside the handler) so module load stays fast.
const uploadRecipeImage = async (base64Data, contentType) => {
  const bucket = getStorage().bucket(STORAGE_BUCKET);
  const buffer = Buffer.from(base64Data, "base64");
  const extension = (contentType && contentType.split("/")[1]) || "jpg";
  const token = randomUUID();
  const filePath = `recipeImages/${randomUUID()}.${extension}`;
  const file = bucket.file(filePath);

  await file.save(buffer, {
    metadata: {
      contentType: contentType || "image/jpeg",
      // A download token makes the object publicly readable via the Firebase URL
      // without needing object ACLs (which uniform bucket-level access disables).
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });

  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(
    filePath
  )}?alt=media&token=${token}`;
};

const withNormalizedIngredients = (recipeData) =>
  recipeData.ingredients ? { ...recipeData, ingredients: normalizeIngredients(recipeData.ingredients) } : recipeData;

// Removes a recipe's stored photo. Failures are logged rather than thrown: the recipe change
// itself already succeeded, and an orphaned file is harmless.
const deleteStoredImage = async (imageUrl) => {
  const match = typeof imageUrl === "string" && imageUrl.match(/\/v0\/b\/([^/]+)\/o\/([^?]+)/);
  if (!match || match[1] !== STORAGE_BUCKET) return;
  const filePath = decodeURIComponent(match[2]);
  try {
    await getStorage().bucket(STORAGE_BUCKET).file(filePath).delete({ ignoreNotFound: true });
  } catch (error) {
    logger.error(`Failed to delete recipe image: ${filePath}`, error);
  }
};

// Create a recipe
const createRecipe = async (input) => {
  const recipeData = withNormalizedIngredients(input);
  let itemRef = null;

  if (recipeData.id) {
    await db
      .collection(recipesDB)
      .doc(String(recipeData.id))
      .set(recipeData);
    itemRef = db.collection(recipesDB).doc(String(recipeData.id));
  } else {
    itemRef = await db.collection(recipesDB).add(recipeData);
  }

  return {
    recipeId: itemRef.id,
  };
};

// Get a single recipe
const getRecipe = async (id) => {
  const doc = await db.collection(recipesDB).doc(id).get();

  if (!doc.exists) {
    throw new NotFoundError(`No recipe found with id: ${id}`);
  }

  return { id: doc.id, ...doc.data() };
};

// Get all recipes
const getAllRecipes = async () => {
  const snapshot = await db.collection(recipesDB).get();

  if (snapshot.empty) {
    logger.info("Get all recipes | No recipes found");
    return { recipes: [] };
  }

  return {
    recipes: snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  };
};

// Update a recipe. Only the fields provided change, and the path id always wins over the body.
const updateRecipe = async (input) => {
  const { id, ...fields } = withNormalizedIngredients(input);
  const docRef = db.collection(recipesDB).doc(id);
  if (!(await docRef.get()).exists) {
    throw new NotFoundError(`No recipe found with id: ${id}`);
  }
  await docRef.update(fields);
  return true;
};

// Delete a recipe, its stored photo, and any meal-plan entries that use it.
const deleteRecipe = async (id) => {
  const docRef = db.collection(recipesDB).doc(id);
  const snapshot = await docRef.get();
  if (!snapshot.exists) {
    throw new NotFoundError(`No recipe found with id: ${id}`);
  }
  const { imageUrl } = snapshot.data();
  await docRef.delete();
  await deleteStoredImage(imageUrl);
  await MealPlanService.removeRecipeFromPlan(id);
  return true;
};

module.exports = {
  createRecipe,
  getRecipe,
  getAllRecipes,
  updateRecipe,
  deleteRecipe,
  uploadRecipeImage,
  NotFoundError,
};