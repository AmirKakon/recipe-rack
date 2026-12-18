const { app, logger } = require("../../../setup");
const MealPlanService = require("../../Services/MealPlan");
const { isDateKey } = require("../../Services/MealPlan/rules");
const { sendServiceError } = require("../../Services/errors");

// Get the meal plan from this week onward, or from `?from=YYYY-MM-DD` if given.
app.get("/api/mealplan", async (req, res) => {
  try {
    const from = req.query.from;
    if (from !== undefined && !isDateKey(from)) {
      return res.status(400).send({ status: "Failed", msg: "from must be in YYYY-MM-DD format." });
    }
    const data = await MealPlanService.getMealPlan({ from }, req.scope);
    return res.status(200).send({ status: "Success", data });
  } catch (error) {
    return sendServiceError(res, error, "Error getting meal plan", logger);
  }
});

// Replace the meal plan from this week onward (earlier weeks are kept as history).
app.put("/api/mealplan", async (req, res) => {
  try {
    const { entries, from } = req.body;
    if (!Array.isArray(entries)) {
      return res.status(400).send("Missing or invalid entries");
    }
    await MealPlanService.setMealPlan(entries, from, req.scope);
    return res.status(200).send({ status: "Success", msg: "Meal plan saved" });
  } catch (error) {
    return sendServiceError(res, error, "Error saving meal plan", logger);
  }
});

// Add one planned meal.
app.post("/api/mealplan/entries", async (req, res) => {
  try {
    const data = await MealPlanService.addMealPlanEntry(req.body, req.scope);
    return res.status(201).send({ status: "Success", data });
  } catch (error) {
    return sendServiceError(res, error, "Error adding meal plan entry", logger);
  }
});

// Change one planned meal's date, slot or recipe. Send only the fields to change.
app.put("/api/mealplan/entries/:id", async (req, res) => {
  try {
    const data = await MealPlanService.updateMealPlanEntry(req.params.id, req.body || {}, req.scope);
    return res.status(200).send({ status: "Success", data });
  } catch (error) {
    return sendServiceError(res, error, "Error updating meal plan entry", logger);
  }
});

// Remove one planned meal.
app.delete("/api/mealplan/entries/:id", async (req, res) => {
  try {
    const data = await MealPlanService.deleteMealPlanEntry(req.params.id, req.scope);
    return res.status(200).send({ status: "Success", data });
  } catch (error) {
    return sendServiceError(res, error, "Error deleting meal plan entry", logger);
  }
});

module.exports = { app };
