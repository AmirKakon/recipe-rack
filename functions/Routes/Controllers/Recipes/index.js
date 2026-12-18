const { app, logger } = require("../../../setup");
const RecipeService = require("../../Services/Recipes");
const { sendServiceError } = require("../../Services/errors");

// Create a recipe
app.post("/api/recipes/create", async (req, res) => {
  try {
    const recipeData = req.body;

    // Basic validation (you might want more robust validation)
    if (!recipeData.title || !Array.isArray(recipeData.ingredients) || !Array.isArray(recipeData.instructions)) {
      return res.status(400).send("Missing or invalid required fields");
    }
    const result = await RecipeService.createRecipe(recipeData, req.scope);

    res.status(200).send({ id: result.recipeId });
  } catch (error) {
    console.error("Error adding recipe:", error);
    res.status(500).send("Error adding recipe");
  }
});

// Upload a recipe image
app.post("/api/recipes/uploadImage", async (req, res) => {
  try {
    const { imageBase64, contentType } = req.body;
    if (!imageBase64 || typeof imageBase64 !== "string") {
      return res.status(400).send("Missing or invalid image data");
    }
    const url = await RecipeService.uploadRecipeImage(imageBase64, contentType);
    return res.status(200).send({ status: "Success", data: { url } });
  } catch (error) {
    console.error("Error uploading recipe image:", error);
    res.status(500).send("Error uploading recipe image");
  }
});

// Get a single recipe
app.get("/api/recipes/get/:id", async (req, res) => {
  try {
    const recipe = await RecipeService.getRecipe(req.params.id, req.scope);
    return res.status(200).send({ status: "Success", data: recipe });
  } catch (error) {
    return sendServiceError(res, error, "Error getting recipe", logger);
  }
});

// Get all recipes
app.get("/api/recipes/getAll", async (req, res) => {
  try {
    const recipes = await RecipeService.getAllRecipes(req.scope);

    return res.status(200).send({
      status: "Success",
      data: recipes,
    });
  } catch (error) {
    console.error("Error getting all recipes:", error);
    res.status(500).send("Error getting all recipes");
  }
});

// Update a recipe
app.put("/api/recipes/update/:id", async (req, res) => {
  try {
    const recipeData = req.body;
    const id = req.params.id;

    // Basic validation (you might want more robust validation)
    if (!id || !recipeData.title || !Array.isArray(recipeData.ingredients) || !Array.isArray(recipeData.instructions)) {
      return res.status(400).send("Missing or invalid required fields");
    }

    await RecipeService.updateRecipe({ ...recipeData, id }, req.scope);
    return res.status(200).send({ status: "Success", msg: "Recipe Updated" });
  } catch (error) {
    return sendServiceError(res, error, "Error updating recipe", logger);
  }
});

// Delete a recipe
app.delete("/api/recipes/delete/:id", async (req, res) => {
  try {
    await RecipeService.deleteRecipe(req.params.id, req.scope);
    return res.status(200).send({ status: "Success", msg: "Recipe Deleted" });
  } catch (error) {
    return sendServiceError(res, error, "Error deleting recipe", logger);
  }
});
