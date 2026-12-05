(function () {
  "use strict";

  const catalog = window.IZIFOOD_CATALOG;
  const databaseName = "izifood-local";
  const databaseVersion = 1;
  const stateKey = "primary";
  const goalLabels = {
    lose: "Снизить вес",
    gain: "Набрать вес",
    maintain: "Поддерживать вес",
    healthy: "Питаться разнообразнее"
  };
  const activityLabels = {
    inactive: "Низкая",
    low: "Умеренная",
    active: "Активная",
    very: "Очень высокая"
  };
  const slotLabels = {
    breakfast: "Завтрак",
    lunch: "Обед",
    dinner: "Ужин",
    snack: "Перекус"
  };
  const days = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
  const activityOrder = ["inactive", "low", "active", "very"];
  const eerCoefficients = {
    male: {
      inactive: [753.07, -10.83, 6.50, 14.10],
      low: [581.47, -10.83, 8.30, 14.94],
      active: [1004.82, -10.83, 6.52, 15.91],
      very: [-517.88, -10.83, 15.61, 19.11]
    },
    female: {
      inactive: [584.90, -7.01, 5.72, 11.71],
      low: [575.77, -7.01, 6.60, 12.14],
      active: [710.25, -7.01, 6.54, 12.34],
      very: [511.83, -7.01, 9.07, 12.56]
    }
  };
  const allergyAliases = {
    "молоч": ["молоко"],
    "лактоз": ["молоко"],
    "яйц": ["яйцо"],
    "пшениц": ["глютен"],
    "глютен": ["глютен"],
    "рыб": ["рыба"],
    "арахис": ["арахис", "орехи"],
    "орех": ["орехи", "арахис"]
  };
  const defaultProfile = {
    completed: false,
    step: 0,
    goal: "healthy",
    age: "",
    height: "",
    weight: "",
    formulaSex: "unspecified",
    activity: "",
    dietStyle: "omnivore",
    mealsPerDay: 3,
    allergies: [],
    intolerances: [],
    excluded: [],
    dislikes: [],
    likes: [],
    maxCookMinutes: 30,
    weeklyBudget: "",
    city: "",
    currency: "RUB",
    calorieOverride: "",
    specialDiet: false
  };

  let state = createInitialState();
  let dbPromise = null;
  let saveTimer = null;
  let toastTimer = null;
  let activeDay = 0;

  function createInitialState() {
    return {
      schemaVersion: 1,
      profile: Object.assign({}, defaultProfile),
      plan: null,
      history: [],
      checkedItems: {},
      priceOverrides: {},
      packageSizeOverrides: {},
      purchaseModes: {},
      nutritionOverrides: {},
      currentView: "profile"
    };
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function escapeHTML(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
      const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
      return entities[character];
    });
  }

  function parseList(value) {
    return String(value || "").split(/[,\n;]+/).map(function (item) {
      return item.trim();
    }).filter(Boolean);
  }

  function listToText(value) {
    return Array.isArray(value) ? value.join(", ") : "";
  }

  function numberValue(value) {
    if (value === "" || value == null) return "";
    const number = Number(value);
    return Number.isFinite(number) ? number : "";
  }

  function formatNumber(value, decimals) {
    return new Intl.NumberFormat("ru-RU", {
      maximumFractionDigits: decimals == null ? 0 : decimals,
      minimumFractionDigits: 0
    }).format(Number(value) || 0);
  }

  function formatCurrency(value) {
    return new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: "RUB",
      maximumFractionDigits: 0
    }).format(Math.round(Number(value) || 0));
  }

  function getPurchaseMode(ingredientId) {
    const ingredient = catalog.ingredients[ingredientId];
    const mode = state.purchaseModes && state.purchaseModes[ingredientId];
    return mode === "weight" || mode === "package" ? mode : (ingredient.purchaseMode || "package");
  }

  function getPackageSize(ingredientId) {
    const ingredient = catalog.ingredients[ingredientId];
    const override = state.packageSizeOverrides && Number(state.packageSizeOverrides[ingredientId]);
    return Number.isFinite(override) && override >= 1 ? override : ingredient.packG;
  }

  function getPurchasePrice(ingredientId) {
    const ingredient = catalog.ingredients[ingredientId];
    const override = state.priceOverrides && Number(state.priceOverrides[ingredientId]);
    if (Number.isFinite(override) && override >= 0) return override;
    return getPurchaseMode(ingredientId) === "weight" ? ingredient.packPrice * 1000 / ingredient.packG : ingredient.packPrice;
  }

  function getPriceSourceMarkup(ingredientId) {
    if (state.priceOverrides[ingredientId] != null) return "Твоя цена";
    const source = catalog.priceSources && catalog.priceSources[ingredientId];
    if (!source || source.status === "estimate") return "Пример · цену не удалось подтвердить";
    const kind = source.status === "analog" ? "Аналог" : "Ориентир";
    const freshness = source.freshness ? " · " + source.freshness : "";
    const label = kind + " · " + source.retailer + " · " + source.checkedAt + freshness;
    const link = source.url
      ? ' · <a href="' + escapeHTML(source.url) + '" target="_blank" rel="noopener noreferrer">источник</a>'
      : "";
    return escapeHTML(label) + link;
  }

  function getIngredientPricePerGram(ingredientId) {
    const price = getPurchasePrice(ingredientId);
    return getPurchaseMode(ingredientId) === "weight" ? price / 1000 : price / getPackageSize(ingredientId);
  }

  function getIngredientNutrition(ingredientId) {
    const ingredient = catalog.ingredients[ingredientId];
    const overrides = state.nutritionOverrides && state.nutritionOverrides[ingredientId] || {};
    return {
      kcal: Number.isFinite(Number(overrides.kcal)) && overrides.kcal != null ? Number(overrides.kcal) : ingredient.kcal,
      protein: Number.isFinite(Number(overrides.protein)) && overrides.protein != null ? Number(overrides.protein) : ingredient.protein,
      fat: Number.isFinite(Number(overrides.fat)) && overrides.fat != null ? Number(overrides.fat) : ingredient.fat,
      carbs: Number.isFinite(Number(overrides.carbs)) && overrides.carbs != null ? Number(overrides.carbs) : ingredient.carbs
    };
  }

  function formatInputNumber(value) {
    return String(Number(value) || 0);
  }

  function roundToFifty(value) {
    return Math.max(0, Math.round(Number(value) / 50) * 50);
  }

  function goalMultiplier(goal) {
    if (goal === "lose") return 0.9;
    if (goal === "gain") return 1.1;
    return 1;
  }

  function getEer(profile, formulaSex) {
    const coefficients = eerCoefficients[formulaSex] && eerCoefficients[formulaSex][profile.activity];
    if (!coefficients) return null;
    return coefficients[0] +
      coefficients[1] * Number(profile.age) +
      coefficients[2] * Number(profile.height) +
      coefficients[3] * Number(profile.weight);
  }

  function getTargetInfo(profile) {
    if (profile.specialDiet) return { safeMode: true, ready: false };
    if (!profile.age || !profile.height || !profile.weight || !profile.activity) {
      return { ready: false, incomplete: true };
    }

    const sexes = profile.formulaSex === "unspecified" ? ["female", "male"] : [profile.formulaSex];
    const estimates = sexes.map(function (sex) {
      return getEer(profile, sex);
    }).filter(function (value) {
      return Number.isFinite(value) && value > 0;
    });
    if (!estimates.length) return { ready: false, incomplete: true };

    const factor = goalMultiplier(profile.goal);
    const adjusted = estimates.map(function (value) {
      return value * factor;
    });
    const low = roundToFifty(Math.min.apply(null, adjusted));
    const high = roundToFifty(Math.max.apply(null, adjusted));
    const manual = numberValue(profile.calorieOverride);
    const usesRange = profile.formulaSex === "unspecified";

    if (manual !== "" && manual > 0) {
      if (usesRange && (manual < low || manual > high)) {
        return { ready: false, needsManual: true, invalidManual: true, low: low, high: high };
      }
      return {
        ready: true,
        kcal: roundToFifty(manual),
        low: low,
        high: high,
        manual: true,
        usesRange: usesRange
      };
    }

    if (usesRange) {
      return { ready: false, needsManual: true, low: low, high: high, usesRange: true };
    }

    return {
      ready: true,
      kcal: roundToFifty(adjusted[0]),
      low: low,
      high: high,
      manual: false,
      usesRange: false
    };
  }

  function getMacroTargets(kcal) {
    return {
      protein: Math.round(kcal * 0.2 / 4),
      fat: Math.round(kcal * 0.3 / 9),
      carbs: Math.round(kcal * 0.5 / 4)
    };
  }

  function getScaledRecipeItems(recipe, multiplier) {
    const factor = Number(multiplier) > 0 ? Number(multiplier) : 1;
    return recipe.items.map(function (item) {
      return [item[0], Math.max(1, Math.round(item[1] * factor))];
    });
  }

  function getServingMultiplier(recipe, targetKcal) {
    const baseKcal = getRecipeStats(recipe).kcal;
    if (!baseKcal || !targetKcal) return 1;
    const raw = Math.max(0.5, Math.min(2.5, Number(targetKcal) / baseKcal));
    return Math.round(raw * 20) / 20;
  }

  function getRecipeStats(recipe, multiplier) {
    const totals = { kcal: 0, protein: 0, fat: 0, carbs: 0, cost: 0 };
    getScaledRecipeItems(recipe, multiplier).forEach(function (item) {
      const ingredient = catalog.ingredients[item[0]];
      const nutrition = getIngredientNutrition(item[0]);
      const grams = item[1];
      if (!ingredient) return;
      totals.kcal += nutrition.kcal * grams / 100;
      totals.protein += nutrition.protein * grams / 100;
      totals.fat += nutrition.fat * grams / 100;
      totals.carbs += nutrition.carbs * grams / 100;
      totals.cost += getIngredientPricePerGram(item[0]) * grams;
    });
    return {
      kcal: Math.round(totals.kcal),
      protein: Math.round(totals.protein),
      fat: Math.round(totals.fat),
      carbs: Math.round(totals.carbs),
      cost: Math.round(totals.cost)
    };
  }

  function normalizeText(value) {
    return String(value || "").toLowerCase().replace(/ё/g, "е").trim();
  }

  function matchesRestriction(token, ingredient) {
    const normalized = normalizeText(token);
    if (!normalized) return false;
    const name = normalizeText(ingredient.name);
    const allergens = ingredient.allergens.map(normalizeText);
    if (name.includes(normalized) || allergens.some(function (allergen) { return allergen.includes(normalized) || normalized.includes(allergen); })) {
      return true;
    }
    return Object.keys(allergyAliases).some(function (alias) {
      return normalized.includes(alias) && allergyAliases[alias].some(function (mapped) {
        return allergens.some(function (allergen) { return allergen.includes(mapped); });
      });
    });
  }

  function recipeIsAllowed(recipe, profile) {
    const hardRestrictions = [].concat(profile.allergies || [], profile.intolerances || [], profile.excluded || []);
    for (let index = 0; index < recipe.items.length; index += 1) {
      const ingredient = catalog.ingredients[recipe.items[index][0]];
      if (!ingredient) continue;
      if (hardRestrictions.some(function (token) { return matchesRestriction(token, ingredient); })) return false;
      if (profile.dietStyle === "vegetarian" && (ingredient.group === "meat" || ingredient.group === "fish")) return false;
      if (profile.dietStyle === "vegan" && ingredient.group !== "plant") return false;
    }
    return true;
  }

  function recipeDislikeCount(recipe, profile) {
    const dislikes = profile.dislikes || [];
    return recipe.items.reduce(function (count, item) {
      const ingredient = catalog.ingredients[item[0]];
      if (!ingredient) return count;
      return count + (dislikes.some(function (token) {
        return normalizeText(ingredient.name).includes(normalizeText(token));
      }) ? 1 : 0);
    }, 0);
  }

  function recipeLikeCount(recipe, profile) {
    const likes = profile.likes || [];
    return recipe.items.reduce(function (count, item) {
      const ingredient = catalog.ingredients[item[0]];
      if (!ingredient) return count;
      return count + (likes.some(function (token) {
        return normalizeText(ingredient.name).includes(normalizeText(token));
      }) ? 1 : 0);
    }, 0);
  }

  function getMealSlots(mealsPerDay) {
    if (Number(mealsPerDay) === 5) {
      return [
        { slot: "breakfast", share: 0.23 },
        { slot: "snack", share: 0.10 },
        { slot: "lunch", share: 0.30 },
        { slot: "snack", share: 0.10 },
        { slot: "dinner", share: 0.27 }
      ];
    }
    if (Number(mealsPerDay) === 4) {
      return [
        { slot: "breakfast", share: 0.25 },
        { slot: "lunch", share: 0.30 },
        { slot: "snack", share: 0.15 },
        { slot: "dinner", share: 0.30 }
      ];
    }
    return [
      { slot: "breakfast", share: 0.25 },
      { slot: "lunch", share: 0.38 },
      { slot: "dinner", share: 0.37 }
    ];
  }

  function getShoppingItems(plan) {
    const totals = {};
    plan.days.forEach(function (day) {
      day.meals.forEach(function (meal) {
        const recipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
        if (!recipe) return;
        getScaledRecipeItems(recipe, meal.portionMultiplier).forEach(function (ingredientItem) {
          totals[ingredientItem[0]] = (totals[ingredientItem[0]] || 0) + ingredientItem[1];
        });
      });
    });
    return Object.keys(totals).map(function (ingredientId) {
      const ingredient = catalog.ingredients[ingredientId];
      const grams = totals[ingredientId];
      const mode = getPurchaseMode(ingredientId);
      const packG = getPackageSize(ingredientId);
      const unitPrice = getPurchasePrice(ingredientId);
      const packages = mode === "package" ? Math.ceil(grams / packG) : null;
      return {
        id: ingredientId,
        name: ingredient.name,
        grams: grams,
        mode: mode,
        packG: packG,
        unitPrice: unitPrice,
        packages: packages,
        cost: Math.round(mode === "weight" ? grams * unitPrice / 1000 : packages * unitPrice)
      };
    }).sort(function (left, right) {
      return left.name.localeCompare(right.name, "ru");
    });
  }

  function getPlanCost(plan) {
    return getShoppingItems(plan).reduce(function (sum, item) { return sum + item.cost; }, 0);
  }

  function refreshCurrentPlanCost() {
    if (!state.plan) return;
    state.plan.purchaseCost = getPlanCost(state.plan);
    state.plan.withinBudget = state.plan.purchaseCost <= state.plan.weeklyBudget;
  }

  function ensurePlanPortions(plan, profile) {
    if (!plan || !Array.isArray(plan.days)) return;
    const slots = getMealSlots(profile.mealsPerDay);
    plan.days.forEach(function (day) {
      day.meals.forEach(function (meal, index) {
        const existingMultiplier = Number(meal.portionMultiplier);
        if (Number.isFinite(existingMultiplier) && existingMultiplier >= 0.5 && existingMultiplier <= 2.5) return;
        const recipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
        if (!recipe) return;
        const share = slots[index] ? slots[index].share : 1 / Math.max(day.meals.length, 1);
        meal.portionMultiplier = getServingMultiplier(recipe, Number(plan.targetKcal) * share);
      });
    });
  }

  function recalibratePlanPortions(plan, profile) {
    if (!plan || !Array.isArray(plan.days)) return;
    const slots = getMealSlots(profile.mealsPerDay);
    plan.days.forEach(function (day) {
      day.meals.forEach(function (meal, index) {
        const recipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
        if (!recipe) return;
        const share = slots[index] ? slots[index].share : 1 / Math.max(day.meals.length, 1);
        meal.portionMultiplier = getServingMultiplier(recipe, Number(plan.targetKcal) * share);
      });
    });
  }

  function getDayStats(day) {
    return day.meals.reduce(function (totals, meal) {
      const recipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
      if (!recipe) return totals;
      const stats = getRecipeStats(recipe, meal.portionMultiplier);
      totals.kcal += stats.kcal;
      totals.protein += stats.protein;
      totals.fat += stats.fat;
      totals.carbs += stats.carbs;
      totals.consumedCost += stats.cost;
      return totals;
    }, { kcal: 0, protein: 0, fat: 0, carbs: 0, consumedCost: 0 });
  }

  function createWeekPlan(profile) {
    const target = getTargetInfo(profile);
    if (!target.ready) {
      if (target.safeMode) throw new Error("Для этого профиля автоматический расчёт отключён. Можно сохранить настройки и использовать рецепты без персональной цели.");
      if (target.needsManual) throw new Error("Выбери ориентир калорийности внутри показанного диапазона, чтобы собрать меню.");
      throw new Error("Заполни параметры профиля перед генерацией меню.");
    }

    const slots = getMealSlots(profile.mealsPerDay);
    const weeklyBudget = Number(profile.weeklyBudget) || 0;
    const dailyBudget = weeklyBudget / 7;
    const repeatCounts = {};
    const daysResult = [];

    for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
      const meals = [];
      for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        const slot = slots[slotIndex];
        const targetKcal = target.kcal * slot.share;
        const mealBudget = dailyBudget / slots.length;
        const candidates = catalog.recipes.filter(function (recipe) {
          return recipe.slot === slot.slot && recipeIsAllowed(recipe, profile);
        });
        if (!candidates.length) {
          throw new Error("В каталоге пока нет подходящих блюд для раздела «" + slotLabels[slot.slot].toLowerCase() + "». Попробуй изменить тип питания или ограничения.");
        }
        candidates.sort(function (left, right) {
          return scoreRecipe(left, targetKcal, mealBudget, repeatCounts, profile) -
            scoreRecipe(right, targetKcal, mealBudget, repeatCounts, profile);
        });
        const chosen = candidates[0];
        repeatCounts[chosen.id] = (repeatCounts[chosen.id] || 0) + 1;
        meals.push({
          slot: slot.slot,
          recipeId: chosen.id,
          portionMultiplier: getServingMultiplier(chosen, targetKcal)
        });
      }
      daysResult.push({ label: days[dayIndex], meals: meals });
    }

    const plan = {
      id: createId(),
      createdAt: new Date().toISOString(),
      version: 1,
      goal: profile.goal,
      targetKcal: target.kcal,
      targetRange: [target.low, target.high],
      targetMacros: getMacroTargets(target.kcal),
      weeklyBudget: weeklyBudget,
      city: profile.city || "",
      days: daysResult
    };
    plan.purchaseCost = getPlanCost(plan);
    plan.withinBudget = plan.purchaseCost <= weeklyBudget;
    return plan;
  }

  function scoreRecipe(recipe, targetKcal, mealBudget, repeatCounts, profile) {
    const portionMultiplier = getServingMultiplier(recipe, targetKcal);
    const stats = getRecipeStats(recipe, portionMultiplier);
    const calorieDifference = Math.abs(stats.kcal - targetKcal) / Math.max(targetKcal, 1);
    const targetMacros = getMacroTargets(targetKcal);
    const macroDifference = (
      Math.abs(stats.protein - targetMacros.protein) / Math.max(targetMacros.protein, 1) +
      Math.abs(stats.fat - targetMacros.fat) / Math.max(targetMacros.fat, 1) +
      Math.abs(stats.carbs - targetMacros.carbs) / Math.max(targetMacros.carbs, 1)
    ) / 3;
    const budgetPressure = stats.cost / Math.max(mealBudget, 1);
    const repeats = repeatCounts[recipe.id] || 0;
    const disliked = recipeDislikeCount(recipe, profile);
    const liked = recipeLikeCount(recipe, profile);
    const cookingPenalty = recipe.minutes > Number(profile.maxCookMinutes || 30) ? 0.2 : 0;
    return calorieDifference * 1.8 + macroDifference * 0.45 + Math.min(budgetPressure, 3) * 0.2 + repeats * 0.42 + disliked * 0.7 - liked * 0.25 + cookingPenalty;
  }

  function createId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return "izifood-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  }

  function getDatabase() {
    if (!window.indexedDB) return Promise.reject(new Error("IndexedDB недоступна"));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      const request = window.indexedDB.open(databaseName, databaseVersion);
      request.onupgradeneeded = function () {
        const database = request.result;
        if (!database.objectStoreNames.contains("app-state")) database.createObjectStore("app-state");
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error("Не удалось открыть хранилище")); };
    });
    return dbPromise;
  }

  function readFromDatabase() {
    return getDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        const request = database.transaction("app-state", "readonly").objectStore("app-state").get(stateKey);
        request.onsuccess = function () { resolve(request.result || null); };
        request.onerror = function () { reject(request.error || new Error("Не удалось прочитать профиль")); };
      });
    });
  }

  async function loadState() {
    let saved = null;
    try {
      saved = await readFromDatabase();
    } catch (error) {}
    if (saved) return normalizeState(saved);
    try {
      const savedText = window.localStorage.getItem("izifood-state");
      if (savedText) return normalizeState(JSON.parse(savedText));
    } catch (storageError) {}
    return createInitialState();
  }

  function normalizeState(saved) {
    const fresh = createInitialState();
    const safeProfile = Object.assign({}, fresh.profile, saved && saved.profile ? saved.profile : {});
    safeProfile.step = Math.max(0, Math.min(3, Number(safeProfile.step) || 0));
    safeProfile.allergies = Array.isArray(safeProfile.allergies) ? safeProfile.allergies : [];
    safeProfile.intolerances = Array.isArray(safeProfile.intolerances) ? safeProfile.intolerances : [];
    safeProfile.excluded = Array.isArray(safeProfile.excluded) ? safeProfile.excluded : [];
    safeProfile.dislikes = Array.isArray(safeProfile.dislikes) ? safeProfile.dislikes : [];
    safeProfile.likes = Array.isArray(safeProfile.likes) ? safeProfile.likes : [];
    const normalized = Object.assign(fresh, saved || {});
    normalized.profile = safeProfile;
    normalized.history = Array.isArray(normalized.history) ? normalized.history.slice(0, 40) : [];
    normalized.checkedItems = normalized.checkedItems && typeof normalized.checkedItems === "object" ? normalized.checkedItems : {};
    normalized.priceOverrides = normalizeNumberMap(normalized.priceOverrides, 0, 100000000);
    normalized.packageSizeOverrides = normalizeNumberMap(normalized.packageSizeOverrides, 1, 1000000);
    normalized.nutritionOverrides = normalizeNutritionOverrides(normalized.nutritionOverrides);
    normalized.purchaseModes = normalized.purchaseModes && typeof normalized.purchaseModes === "object" ? normalized.purchaseModes : {};
    Object.keys(normalized.purchaseModes).forEach(function (ingredientId) {
      if (!catalog.ingredients[ingredientId] || !["weight", "package"].includes(normalized.purchaseModes[ingredientId])) delete normalized.purchaseModes[ingredientId];
    });
    normalized.currentView = ["profile", "menu", "shopping", "history"].includes(normalized.currentView) ? normalized.currentView : "profile";
    return normalized;
  }

  function normalizeNumberMap(value, minimum, maximum) {
    const normalized = {};
    if (!value || typeof value !== "object") return normalized;
    Object.keys(value).forEach(function (ingredientId) {
      if (value[ingredientId] == null || value[ingredientId] === "") return;
      const number = Number(value[ingredientId]);
      if (catalog.ingredients[ingredientId] && Number.isFinite(number) && number >= minimum && number <= maximum) normalized[ingredientId] = number;
    });
    return normalized;
  }

  function normalizeNutritionOverrides(value) {
    const normalized = {};
    if (!value || typeof value !== "object") return normalized;
    Object.keys(value).forEach(function (ingredientId) {
      if (!catalog.ingredients[ingredientId] || !value[ingredientId] || typeof value[ingredientId] !== "object") return;
      const fields = {};
      ["kcal", "protein", "fat", "carbs"].forEach(function (field) {
        const raw = value[ingredientId][field];
        const maximum = field === "kcal" ? 1000 : 100;
        if (raw == null || raw === "") return;
        const number = Number(raw);
        if (Number.isFinite(number) && number >= 0 && number <= maximum) fields[field] = number;
      });
      if (Object.keys(fields).length) normalized[ingredientId] = fields;
    });
    return normalized;
  }

  async function persistState() {
    const status = document.getElementById("save-status");
    const snapshot = clone(state);
    try {
      const database = await getDatabase();
      await new Promise(function (resolve, reject) {
        const transaction = database.transaction("app-state", "readwrite");
        transaction.objectStore("app-state").put(snapshot, stateKey);
        transaction.oncomplete = resolve;
        transaction.onerror = function () { reject(transaction.error || new Error("Не удалось сохранить данные")); };
      });
      if (status) status.textContent = "Сохранено в браузере";
    } catch (error) {
      try {
        window.localStorage.setItem("izifood-state", JSON.stringify(snapshot));
        if (status) status.textContent = "Сохранено локально";
      } catch (storageError) {
        if (status) status.textContent = "Не удалось сохранить";
      }
    }
  }

  function scheduleSave() {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(function () {
      persistState();
      saveTimer = null;
    }, 250);
  }

  function renderApp() {
    const screen = document.getElementById("screen");
    document.querySelectorAll(".nav-button").forEach(function (button) {
      const isActive = button.dataset.view === state.currentView;
      button.classList.toggle("active", isActive);
      if (isActive) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    if (state.currentView === "profile") screen.innerHTML = renderProfile();
    else if (state.currentView === "menu") screen.innerHTML = renderMenu();
    else if (state.currentView === "shopping") screen.innerHTML = renderShopping();
    else screen.innerHTML = renderHistory();
  }

  function renderProfile() {
    if (state.profile.completed) return renderProfileOverview();
    return renderWizard();
  }

  function renderProfileOverview() {
    const profile = state.profile;
    const target = getTargetInfo(profile);
    const calorieText = target.ready ? formatNumber(target.kcal) + " ккал в день" :
      (target.safeMode ? "Автоматическая цель отключена" : "Нужен ручной ориентир");
    const params = [
      Number(profile.age) + " лет",
      Number(profile.height) + " см",
      Number(profile.weight) + " кг",
      activityLabels[profile.activity] || "Активность не выбрана"
    ].join(" · ");
    const preferenceSummary = profile.dietStyle === "vegan" ? "Веганское питание" :
      profile.dietStyle === "vegetarian" ? "Вегетарианское питание" : "Без особых предпочтений";
    const safety = profile.specialDiet ?
      '<div class="notice warning"><strong>Автоматический расчёт выключен.</strong><span>При беременности, грудном вскармливании или лечебной диете IZIFOOD не назначает цель по калориям.</span></div>' : "";

    return [
      '<div class="screen-heading"><div class="heading-copy"><div class="eyebrow">Твой профиль</div><h1>Настройки сохранены</h1><p class="subtitle">Изменить параметры или собрать новое меню можно в любой момент.</p></div><div class="heading-art">', stillLifeMarkup(), '<div class="local-badge">Хранится в браузере</div></div></div>',
      safety,
      '<div class="content-grid"><section class="surface content-stack">',
      '<div><div class="eyebrow">Цель</div><h2>', escapeHTML(goalLabels[profile.goal] || goalLabels.healthy), '</h2><p class="hint">', escapeHTML(calorieText), '</p></div>',
      '<div class="list-row"><div class="list-row-main"><div class="list-row-title">Параметры</div><div class="list-row-meta">', escapeHTML(params), '</div></div></div>',
      '<div class="list-row"><div class="list-row-main"><div class="list-row-title">Питание</div><div class="list-row-meta">', escapeHTML(preferenceSummary), ' · ', Number(profile.mealsPerDay) || 3, ' приёма в день</div></div></div>',
      '<div class="list-row"><div class="list-row-main"><div class="list-row-title">Бюджет на неделю</div><div class="list-row-meta">', formatCurrency(profile.weeklyBudget), profile.city ? " · " + escapeHTML(profile.city) : "", '</div></div></div>',
      '<div class="form-actions"><button type="button" class="secondary-button" data-action="edit-profile">Изменить профиль</button>',
      profile.specialDiet ? "" : '<button type="button" class="primary-button" data-action="generate">Собрать меню</button>',
      '</div></section><aside class="surface"><div class="eyebrow">Сохранение</div><h3>Только на этом устройстве</h3><p class="hint">Профиль не отправляется на сервер. Чтобы перенести данные на другое устройство, воспользуйся экспортом вверху.</p></aside></div>'
    ].join("");
  }

  function renderWizard() {
    const profile = state.profile;
    const step = profile.step;
    const steps = ["Цель", "Параметры", "Питание", "Бюджет"];
    let panel = "";
    if (step === 0) panel = renderGoalStep(profile);
    if (step === 1) panel = renderBodyStep(profile);
    if (step === 2) panel = renderFoodStep(profile);
    if (step === 3) panel = renderBudgetStep(profile);
    const stepButtons = steps.map(function (label, index) {
      const disabled = index > step ? " disabled" : "";
      const current = index === step ? ' aria-current="step"' : "";
      return '<button type="button" class="step-button" data-action="step" data-step="' + index + '"' + current + disabled + '><span class="step-number">' + (index + 1) + '</span><span class="step-label">' + label + '</span></button>';
    }).join("");
    const last = step === 3;
    const nextText = last ? (profile.specialDiet ? "Сохранить профиль" : "Собрать меню на неделю") : "Дальше";

    return [
      '<div class="screen-heading"><div class="heading-copy"><div class="eyebrow">Настройка профиля</div><h1>Соберём рацион под тебя</h1><p class="subtitle">Четыре коротких шага — и план на неделю готов.</p></div><div class="heading-art">', stillLifeMarkup(), '<div class="local-badge">Демо-цены · профиль локально</div></div></div>',
      '<div class="stepper" aria-label="Шаги анкеты">', stepButtons, '</div>',
      '<form id="profile-form" class="surface" novalidate><div class="eyebrow">Шаг ', step + 1, ' из 4</div>',
      panel,
      '<div class="form-error" id="form-error" role="alert"></div>',
      '<div class="form-actions"><button type="button" class="secondary-button" data-action="back"', step === 0 ? " disabled" : "", '>Назад</button>',
      '<button type="button" class="primary-button" data-action="', last ? "finish" : "next", '">', nextText, '</button></div></form>'
    ].join("");
  }

  function renderGoalStep(profile) {
    const goals = [
      ["lose", "Снизить вес", "Ориентир на 10% ниже поддержания"],
      ["gain", "Набрать вес", "Ориентир на 10% выше поддержания"],
      ["maintain", "Поддерживать вес", "Без поправки к ориентиру"],
      ["healthy", "Питаться разнообразнее", "Без цели менять вес"]
    ];
    const cards = goals.map(function (goal) {
      return '<button type="button" class="goal-choice" data-action="goal" data-goal="' + goal[0] + '" aria-pressed="' + String(profile.goal === goal[0]) + '"><strong>' + goal[1] + '</strong><span>' + goal[2] + '</span></button>';
    }).join("");
    return '<p class="form-question">Какой результат тебе нужен?</p><div class="goal-grid">' + cards + '</div><p class="hint">Расчёты дают ориентир, а не медицинское назначение. Цель можно будет изменить.</p>';
  }

  function renderBodyStep(profile) {
    return [
      '<p class="form-question">Расскажи о своих параметрах</p><div class="form-grid">',
      '<div class="field"><label for="profile-age">Возраст, полных лет</label><input id="profile-age" name="age" type="number" min="19" max="110" step="1" value="', escapeHTML(profile.age), '" required></div>',
      '<div class="field"><label for="formula-sex">Параметр формулы</label><select id="formula-sex" name="formulaSex" required>',
      option("", "Выбери вариант", profile.formulaSex), option("female", "Женский", profile.formulaSex), option("male", "Мужской", profile.formulaSex), option("unspecified", "Не указывать · показать диапазон", profile.formulaSex),
      '</select></div>',
      '<div class="field"><label for="profile-height">Рост, см</label><input id="profile-height" name="height" type="number" min="120" max="240" step="1" value="', escapeHTML(profile.height), '" required></div>',
      '<div class="field"><label for="profile-weight">Текущий вес, кг</label><input id="profile-weight" name="weight" type="number" min="30" max="350" step="0.1" value="', escapeHTML(profile.weight), '" required></div>',
      '<div class="field full"><label for="profile-activity">Повседневная активность</label><select id="profile-activity" name="activity" required>',
      option("", "Выбери уровень активности", profile.activity),
      option("inactive", "Низкая · в основном обычные дела", profile.activity),
      option("low", "Умеренная · регулярные прогулки", profile.activity),
      option("active", "Активная · тренировки несколько раз в неделю", profile.activity),
      option("very", "Очень высокая · интенсивная активность почти каждый день", profile.activity),
      '</select></div></div><p class="hint">Для расчёта используем возраст, рост, вес и выбранный уровень активности. Дату рождения указывать не нужно.</p>'
    ].join("");
  }

  function renderFoodStep(profile) {
    return [
      '<p class="form-question">Что учитывать в еде?</p><div class="form-grid">',
      '<div class="field"><label for="diet-style">Тип питания</label><select id="diet-style" name="dietStyle">',
      option("omnivore", "Без особых предпочтений", profile.dietStyle),
      option("vegetarian", "Вегетарианское", profile.dietStyle),
      option("vegan", "Веганское", profile.dietStyle),
      '</select></div>',
      '<div class="field"><label for="meals-per-day">Приёмов пищи в день</label><select id="meals-per-day" name="mealsPerDay">',
      option("3", "3 приёма", profile.mealsPerDay), option("4", "4 приёма", profile.mealsPerDay), option("5", "5 приёмов", profile.mealsPerDay),
      '</select></div>',
      '<div class="field full"><label for="allergies">Аллергии · перечисли через запятую</label><input id="allergies" name="allergies" type="text" value="', escapeHTML(listToText(profile.allergies)), '" placeholder="Например: арахис, молоко"></div>',
      '<div class="field"><label for="intolerances">Непереносимости</label><input id="intolerances" name="intolerances" type="text" value="', escapeHTML(listToText(profile.intolerances)), '" placeholder="Например: лактоза"></div>',
      '<div class="field"><label for="excluded">Другие исключения</label><input id="excluded" name="excluded" type="text" value="', escapeHTML(listToText(profile.excluded)), '" placeholder="Продукты, которые не использую"></div>',
      '<div class="field"><label for="dislikes">Не люблю · мягкое предпочтение</label><input id="dislikes" name="dislikes" type="text" value="', escapeHTML(listToText(profile.dislikes)), '" placeholder="Например: грибы"></div>',
      '<div class="field"><label for="likes">Люблю</label><input id="likes" name="likes" type="text" value="', escapeHTML(listToText(profile.likes)), '" placeholder="Например: фасоль"></div>',
      '<div class="field"><label for="cook-time">Обычно готовлю не дольше</label><select id="cook-time" name="maxCookMinutes">',
      option("15", "15 минут", profile.maxCookMinutes), option("30", "30 минут", profile.maxCookMinutes), option("45", "45 минут", profile.maxCookMinutes), option("60", "Не ограничивать", profile.maxCookMinutes),
      '</select></div></div>',
      '<div class="notice"><strong>Аллергии — жёсткое исключение.</strong><span>Каталог демонстрационный. Всегда проверяй состав и предупреждения на упаковке, включая возможные следы производства.</span></div>'
    ].join("");
  }

  function renderBudgetStep(profile) {
    const target = getTargetInfo(profile);
    let targetMarkup = "";
    if (profile.specialDiet) {
      targetMarkup = '<div class="notice warning"><strong>Автоматическая цель не задаётся.</strong><span>Отметка отключит персональный расчёт калорий. Приложение сохранит профиль, но не будет создавать меню по цели КБЖУ.</span></div>';
    } else if (target.needsManual) {
      const validationText = target.invalidManual ? "Значение должно быть внутри показанного диапазона." : "Укажи стартовый ориентир внутри диапазона, чтобы IZIFOOD не выбирал его за тебя.";
      targetMarkup = '<div class="calorie-range"><strong>Ориентир для выбранной цели: ' + formatNumber(target.low) + "–" + formatNumber(target.high) + ' ккал в день</strong><span>' + validationText + '</span><div class="field target-field"><label for="calorie-override">Мой ориентир, ккал в день</label><input id="calorie-override" name="calorieOverride" type="number" min="' + target.low + '" max="' + target.high + '" step="50" value="' + escapeHTML(profile.calorieOverride) + '" required></div></div>';
    } else if (target.ready) {
      targetMarkup = '<div class="calorie-range"><strong>Стартовый ориентир: около ' + formatNumber(target.kcal) + ' ккал в день</strong><span>Расчётное значение можно вручную скорректировать.</span><div class="field target-field"><label for="calorie-override">Свой ориентир, ккал в день · необязательно</label><input id="calorie-override" name="calorieOverride" type="number" min="500" max="6000" step="50" value="' + escapeHTML(profile.calorieOverride) + '" placeholder="' + target.kcal + '"></div></div>';
    } else {
      targetMarkup = '<div class="calorie-range"><strong>Сначала заполни параметры профиля</strong><span>Ориентир по калориям появится после шага «Параметры».</span></div>';
    }

    return [
      '<p class="form-question">Подстроим рацион под бюджет</p><div class="form-grid">',
      '<div class="field"><label for="weekly-budget">Бюджет на неделю, ₽</label><input id="weekly-budget" name="weeklyBudget" type="number" min="1" step="100" value="', escapeHTML(profile.weeklyBudget), '" placeholder="Например, 5000" required></div>',
      '<div class="field"><label for="city">Город или регион · необязательно</label><input id="city" name="city" type="text" value="', escapeHTML(profile.city), '" placeholder="Например, твой город"></div>',
      '<div class="field full"><label class="choice-chip safety-choice"><input type="checkbox" name="specialDiet"', profile.specialDiet ? " checked" : "", '> Беременность, грудное вскармливание или назначенная лечебная диета</label></div>',
      '<div class="field full">', targetMarkup, '</div></div>',
      '<p class="hint">Цены — ориентиры из онлайн-витрин Екатеринбурга от 05.12.2026 и могут отличаться в твоём магазине. Список покупок округляется до целых упаковок и может превышать расход продуктов на порции.</p>'
    ].join("");
  }

  function option(value, label, selectedValue) {
    return '<option value="' + escapeHTML(value) + '"' + (String(value) === String(selectedValue) ? " selected" : "") + '>' + escapeHTML(label) + '</option>';
  }

  function stillLifeMarkup() {
    return '<div class="still-life" aria-hidden="true"><span class="board"></span><span class="knife"></span><span class="produce"></span><span class="herb"></span><span class="shaker salt"></span><span class="shaker pepper"></span></div>';
  }

  function renderMenu() {
    if (!state.plan) {
      const safety = state.profile.completed && state.profile.specialDiet;
      return '<div class="screen-heading"><div><div class="eyebrow">Твой план</div><h1>Меню недели</h1></div>' + stillLifeMarkup() + '</div><div class="empty-state"><h2>' + (safety ? "Персональный расчёт отключён" : "Сначала настроим профиль") + '</h2><p>' + (safety ? "Из-за выбранного условия IZIFOOD не рассчитывает цель КБЖУ и не собирает персональное меню автоматически." : "Укажи цель, параметры, ограничения и бюджет — затем приложение соберёт меню на 7 дней.") + '</p><button type="button" class="primary-button" data-view="profile">Перейти к профилю</button></div>';
    }

    const plan = state.plan;
    const dayIndex = Math.max(0, Math.min(6, activeDay));
    const day = plan.days[dayIndex];
    const stats = getDayStats(day);
    const targets = plan.targetMacros;
    const dayButtons = days.map(function (label, index) {
      return '<button class="day-button" type="button" data-action="day" data-day="' + index + '" aria-pressed="' + String(index === dayIndex) + '"><small>' + label.slice(0, 2).toUpperCase() + '</small><strong>' + (index + 1) + '</strong></button>';
    }).join("");
    const mealCards = day.meals.map(function (meal, index) {
      const recipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
      if (!recipe) return "";
      const portionMultiplier = Number(meal.portionMultiplier) > 0 ? Number(meal.portionMultiplier) : 1;
      const recipeStats = getRecipeStats(recipe, portionMultiplier);
      const timeText = index === 0 ? "08:30" : index === day.meals.length - 1 ? "19:00" : index === 1 ? "13:00" : "16:30";
      return '<article class="meal-card"><div class="meal-time"><strong>' + escapeHTML(slotLabels[meal.slot]) + '</strong>' + timeText + ' · ' + recipe.minutes + ' мин</div><div><div class="meal-title">' + escapeHTML(recipe.name) + '</div><div class="meal-meta">Порция ×' + formatNumber(portionMultiplier, 2) + ' · ≈ ' + formatNumber(recipeStats.kcal) + ' ккал · Б ' + formatNumber(recipeStats.protein) + ' · Ж ' + formatNumber(recipeStats.fat) + ' · У ' + formatNumber(recipeStats.carbs) + ' г · ' + formatCurrency(recipeStats.cost) + '</div></div><div class="meal-actions"><button class="meal-action" type="button" data-action="recipe" data-recipe-id="' + escapeHTML(recipe.id) + '" data-portion-multiplier="' + formatInputNumber(portionMultiplier) + '">Рецепт</button><button class="meal-action" type="button" data-action="swap" data-day="' + dayIndex + '" data-meal="' + index + '">Заменить</button></div></article>';
    }).join("");
    const costMessage = plan.purchaseCost <= plan.weeklyBudget ?
      "в пределах бюджета" :
      "примерно на " + formatCurrency(plan.purchaseCost - plan.weeklyBudget) + " выше бюджета";
    const caloriePercent = Math.min(100, Math.round(stats.kcal / Math.max(plan.targetKcal, 1) * 100));
    const pPercent = Math.min(100, Math.round(stats.protein / Math.max(targets.protein, 1) * 100));
    const fPercent = Math.min(100, Math.round(stats.fat / Math.max(targets.fat, 1) * 100));
    const cPercent = Math.min(100, Math.round(stats.carbs / Math.max(targets.carbs, 1) * 100));
    const calorieDeviation = Math.round((stats.kcal - plan.targetKcal) / Math.max(plan.targetKcal, 1) * 100);
    const accuracyNote = Math.abs(calorieDeviation) > 10 ?
      '<div class="notice warning"><strong>Итог дня отклоняется от цели на ' + (calorieDeviation > 0 ? "+" : "") + calorieDeviation + '%.</strong><span>Порции масштабируются от 0,5× до 2,5×. Каталог пока не собрал более близкий вариант; попробуй заменить несколько блюд.</span></div>' :
      '<p class="screen-note">Порции подобраны под дневную цель в диапазоне 0,5×–2,5×. Фактические калории и КБЖУ показаны выше; индивидуальная точность зависит от данных продуктов и активности.</p>';
    return [
      '<div class="screen-heading"><div class="heading-copy"><div class="eyebrow">Твой план · 7 дней</div><h1>Меню на неделю</h1><p class="subtitle">', escapeHTML(days[dayIndex]), ' · ', Number(state.profile.mealsPerDay) || 3, ' приёма пищи</p></div><div class="heading-art">', stillLifeMarkup(), '<div class="cost-summary"><strong>≈ ', formatCurrency(plan.purchaseCost), '</strong><span>', escapeHTML(costMessage), '</span></div></div></div>',
      '<div class="day-picker" role="group" aria-label="Выбрать день">', dayButtons, '</div>',
      '<div class="macro-grid">',
      macroCard("Калории", stats.kcal, plan.targetKcal, "ккал", caloriePercent),
      macroCard("Белки", stats.protein, targets.protein, "г", pPercent),
      macroCard("Жиры", stats.fat, targets.fat, "г", fPercent),
      macroCard("Углеводы", stats.carbs, targets.carbs, "г", cPercent),
      '</div>',
      '<div class="meal-list">', mealCards, '</div>',
      accuracyNote,
      '<p class="screen-note">Ориентир калорийности рассчитан по формуле EER; пропорция КБЖУ: 20% белки · 30% жиры · 50% углеводы. КБЖУ продуктов справочное. Стоимость меню использует ориентиры из онлайн-витрин Екатеринбурга от 05.12.2026; цена и наличие зависят от магазина.</p>',
      '<div class="form-actions"><button type="button" class="secondary-button" data-view="shopping">Открыть список покупок</button><button type="button" class="primary-button" data-action="generate">Собрать другой вариант</button></div>'
    ].join("");
  }

  function macroCard(label, actual, target, unit, percent) {
    return '<div class="macro-item"><div class="macro-label">' + label + '</div><div class="macro-value">' + formatNumber(actual) + ' <small>/ ' + formatNumber(target) + ' ' + unit + '</small></div><div class="meter" role="progressbar" aria-label="' + label + '" aria-valuenow="' + Math.min(percent, 100) + '" aria-valuemin="0" aria-valuemax="100"><span style="width:' + percent + '%"></span></div></div>';
  }

  function renderShopping() {
    if (!state.plan) {
      return '<div class="screen-heading"><div><div class="eyebrow">На неделю</div><h1>Список покупок</h1></div>' + stillLifeMarkup() + '</div><div class="empty-state"><h2>Пока нечего покупать</h2><p>Сначала собери меню на неделю.</p><button type="button" class="primary-button" data-view="profile">Настроить профиль</button></div>';
    }
    const items = getShoppingItems(state.plan);
    const checkedCount = items.filter(function (item) { return Boolean(state.checkedItems[item.id]); }).length;
    const rows = items.map(function (item) {
      const checked = Boolean(state.checkedItems[item.id]);
      const modeOptions = '<option value="weight"' + (item.mode === "weight" ? " selected" : "") + '>На развес</option><option value="package"' + (item.mode === "package" ? " selected" : "") + '>В упаковке</option>';
      const priceLabel = item.mode === "weight" ? "Цена за кг, ₽" : "Цена упаковки, ₽";
      return '<div class="check-row' + (checked ? " checked" : "") + '" data-ingredient-id="' + escapeHTML(item.id) + '">' +
        '<label class="shopping-check"><input type="checkbox" data-action="check-item" data-ingredient-id="' + escapeHTML(item.id) + '" aria-label="Отметить ' + escapeHTML(item.name) + ' купленным"' + (checked ? " checked" : "") + '><span class="visually-hidden">Куплено</span></label>' +
        '<div class="shopping-main"><div class="list-row-title">' + escapeHTML(item.name) + '</div><div class="list-row-meta" data-role="shopping-details">' + escapeHTML(getShoppingDetails(item)) + '</div>' +
        '<div class="shopping-price-controls">' +
        '<label class="price-editor-field"><span>Формат покупки</span><select data-price-kind="mode" data-ingredient-id="' + escapeHTML(item.id) + '" aria-label="Формат покупки: ' + escapeHTML(item.name) + '">' + modeOptions + '</select></label>' +
        '<label class="price-editor-field"><span data-role="price-label">' + priceLabel + '</span><input type="number" min="0" step="0.01" value="' + formatInputNumber(item.unitPrice) + '" data-price-kind="price" data-ingredient-id="' + escapeHTML(item.id) + '" aria-label="' + priceLabel + ': ' + escapeHTML(item.name) + '"><small data-role="price-source">' + getPriceSourceMarkup(item.id) + '</small></label>' +
        '<label class="price-editor-field package-size-field" data-role="package-size-field"' + (item.mode === "weight" ? " hidden" : "") + '><span>Размер упаковки, г</span><input type="number" min="1" step="1" value="' + formatInputNumber(item.packG) + '" data-price-kind="pack-size" data-ingredient-id="' + escapeHTML(item.id) + '" aria-label="Размер упаковки в граммах: ' + escapeHTML(item.name) + '"></label>' +
        '</div>' + renderNutritionEditor(item.id) + '</div><strong class="list-row-price" data-role="item-cost">' + formatCurrency(item.cost) + '</strong></div>';
    }).join("");
    return [
      '<div class="section-heading"><div><div class="eyebrow">На неделю</div><h1>Список покупок</h1><p class="subtitle">Отмечай продукты и укажи цены своего магазина.</p></div><div class="cost-summary"><strong data-role="shopping-total">', formatCurrency(state.plan.purchaseCost), '</strong><span>', checkedCount, ' из ', items.length, ' отмечено</span></div></div>',
      '<div class="content-grid"><section class="surface"><h2>Продукты</h2><div class="content-stack" style="gap:0;margin-top:8px">', rows, '</div></section>',
      '<aside class="surface"><div class="eyebrow">Бюджет</div><h3>', formatCurrency(state.plan.weeklyBudget), ' на неделю</h3><p class="hint" data-role="budget-status">', escapeHTML(getBudgetStatus(state.plan)), '</p><p class="hint">Цены — ориентиры из онлайн-витрин, а не гарантия стоимости в твоём магазине. В строках есть дата и ссылка на источник; пометка «Пример» означает, что цену не удалось корректно сопоставить. Для развесных продуктов вводи цену за кг, для фасованных — цену и вес упаковки.</p><p class="hint">Раскрой «КБЖУ на 100 г» в строке продукта, чтобы внести значения с этикетки. Порции и граммовки покупок пересчитаются сразу.</p><p class="hint">', escapeHTML(catalog.label), '</p><button class="secondary-button reset-prices-button" type="button" data-action="reset-prices">Вернуть базовые цены каталога</button></aside></div>'
    ].join("");
  }

  function renderNutritionEditor(ingredientId) {
    const values = getIngredientNutrition(ingredientId);
    const fields = [
      ["kcal", "Ккал", 1000, 1],
      ["protein", "Белки, г", 100, 0.1],
      ["fat", "Жиры, г", 100, 0.1],
      ["carbs", "Углеводы, г", 100, 0.1]
    ];
    const inputs = fields.map(function (field) {
      return '<label class="nutrition-field"><span>' + field[1] + '</span><input type="number" min="0" max="' + field[2] + '" step="' + field[3] + '" value="' + formatInputNumber(values[field[0]]) + '" data-nutrient-field="' + field[0] + '" data-ingredient-id="' + escapeHTML(ingredientId) + '" aria-label="' + field[1] + ' на 100 г"></label>';
    }).join("");
    const sourceText = getNutritionSourceLabel(ingredientId);
    const ingredient = catalog.ingredients[ingredientId];
    const basis = ingredient.nutritionBasis || "Состояние и источник значения не уточнены.";
    const source = ingredient.nutritionSource
      ? '<a href="' + escapeHTML(ingredient.nutritionSource.url) + '" target="_blank" rel="noopener noreferrer">' + escapeHTML(ingredient.nutritionSource.name) + ' · запись ' + escapeHTML(ingredient.nutritionSource.id) + '</a>'
      : 'Источник для этого значения не закреплён; для точности внеси данные с упаковки или уточни запись в справочнике.';
    return '<details class="nutrition-editor"><summary>КБЖУ на 100 г <small data-role="nutrition-source">' + escapeHTML(sourceText) + '</small></summary><p class="nutrition-help"><strong>Основа:</strong> ' + escapeHTML(basis) + '.<br><strong>Источник:</strong> ' + source + '</p><div class="nutrition-grid">' + inputs + '</div><button class="text-button nutrition-reset" type="button" data-action="reset-nutrition" data-ingredient-id="' + escapeHTML(ingredientId) + '">Вернуть данные каталога</button></details>';
  }

  function getNutritionSourceLabel(ingredientId) {
    const overrides = state.nutritionOverrides[ingredientId] || {};
    const count = Object.keys(overrides).length;
    if (count === 4) return "введено вручную";
    if (count) return "частично вручную";
    return catalog.ingredients[ingredientId].nutritionSource ? "USDA FoodData Central" : "оценка, требует уточнения";
  }

  function updateNutritionValue(target) {
    const ingredientId = target.dataset.ingredientId;
    const field = target.dataset.nutrientField;
    const limits = { kcal: 1000, protein: 100, fat: 100, carbs: 100 };
    if (!catalog.ingredients[ingredientId] || !Object.prototype.hasOwnProperty.call(limits, field)) return;
    if (!state.nutritionOverrides[ingredientId]) state.nutritionOverrides[ingredientId] = {};
    if (target.value === "") delete state.nutritionOverrides[ingredientId][field];
    else {
      const number = Number(target.value);
      if (!Number.isFinite(number) || number < 0 || number > limits[field]) return;
      state.nutritionOverrides[ingredientId][field] = number;
    }
    if (!Object.keys(state.nutritionOverrides[ingredientId]).length) delete state.nutritionOverrides[ingredientId];
    const row = target.closest(".check-row");
    const source = row && row.querySelector('[data-role="nutrition-source"]');
    if (source) source.textContent = getNutritionSourceLabel(ingredientId);
    recalibratePlanPortions(state.plan, state.profile);
    refreshCurrentPlanCost();
    syncShoppingPriceView();
    scheduleSave();
  }

  function resetNutritionRow(ingredientId) {
    delete state.nutritionOverrides[ingredientId];
    const row = document.querySelector('.check-row[data-ingredient-id="' + ingredientId + '"]');
    if (row) {
      const values = getIngredientNutrition(ingredientId);
      row.querySelectorAll("[data-nutrient-field]").forEach(function (input) {
        input.value = formatInputNumber(values[input.dataset.nutrientField]);
      });
      const source = row.querySelector('[data-role="nutrition-source"]');
      if (source) source.textContent = getNutritionSourceLabel(ingredientId);
    }
    recalibratePlanPortions(state.plan, state.profile);
    refreshCurrentPlanCost();
    syncShoppingPriceView();
    scheduleSave();
    showToast("Данные каталога восстановлены.");
  }

  function getShoppingDetails(item) {
    if (item.mode === "weight") return "Около " + formatNumber(item.grams) + " г · " + formatCurrency(item.unitPrice) + " за кг";
    return item.packages + " уп. × " + formatNumber(item.packG) + " г · " + formatCurrency(item.unitPrice) + " за упаковку";
  }

  function getBudgetStatus(plan) {
    const difference = Number(plan.purchaseCost) - Number(plan.weeklyBudget);
    return difference <= 0 ? "Ориентировочная корзина в пределах бюджета." : "Примерно на " + formatCurrency(difference) + " выше бюджета.";
  }

  function syncPriceRow(row, resetValues) {
    const ingredientId = row.dataset.ingredientId;
    const mode = getPurchaseMode(ingredientId);
    const priceLabel = row.querySelector('[data-role="price-label"]');
    const packageSizeField = row.querySelector('[data-role="package-size-field"]');
    const priceSource = row.querySelector('[data-role="price-source"]');
    if (priceLabel) priceLabel.textContent = mode === "weight" ? "Цена за кг, ₽" : "Цена упаковки, ₽";
    if (packageSizeField) packageSizeField.hidden = mode === "weight";
    if (priceSource) priceSource.innerHTML = getPriceSourceMarkup(ingredientId);
    if (resetValues) {
      const priceInput = row.querySelector('[data-price-kind="price"]');
      const sizeInput = row.querySelector('[data-price-kind="pack-size"]');
      if (priceInput) priceInput.value = formatInputNumber(getPurchasePrice(ingredientId));
      if (sizeInput) sizeInput.value = formatInputNumber(getPackageSize(ingredientId));
    }
  }

  function syncShoppingPriceView() {
    if (!state.plan) return;
    getShoppingItems(state.plan).forEach(function (item) {
      const row = document.querySelector('.check-row[data-ingredient-id="' + item.id + '"]');
      if (!row) return;
      const details = row.querySelector('[data-role="shopping-details"]');
      const cost = row.querySelector('[data-role="item-cost"]');
      if (details) details.textContent = getShoppingDetails(item);
      if (cost) cost.textContent = formatCurrency(item.cost);
    });
    const total = document.querySelector('[data-role="shopping-total"]');
    const budgetStatus = document.querySelector('[data-role="budget-status"]');
    if (total) total.textContent = formatCurrency(state.plan.purchaseCost);
    if (budgetStatus) budgetStatus.textContent = getBudgetStatus(state.plan);
  }

  function updateShoppingPrice(target) {
    const ingredientId = target.dataset.ingredientId;
    const kind = target.dataset.priceKind;
    if (!catalog.ingredients[ingredientId]) return;
    if (kind === "mode") {
      if (!["weight", "package"].includes(target.value)) return;
      state.purchaseModes[ingredientId] = target.value;
      delete state.priceOverrides[ingredientId];
    } else if (kind === "price") {
      if (target.value === "") delete state.priceOverrides[ingredientId];
      else {
        const price = Number(target.value);
        if (!Number.isFinite(price) || price < 0 || price > 100000000) return;
        state.priceOverrides[ingredientId] = price;
      }
    } else if (kind === "pack-size") {
      if (target.value === "") delete state.packageSizeOverrides[ingredientId];
      else {
        const size = Number(target.value);
        if (!Number.isFinite(size) || size < 1 || size > 1000000) return;
        state.packageSizeOverrides[ingredientId] = size;
      }
    }
    const row = target.closest(".check-row");
    if (row) syncPriceRow(row, kind === "mode");
    refreshCurrentPlanCost();
    syncShoppingPriceView();
    scheduleSave();
  }

  function renderHistory() {
    const entries = state.history.slice().sort(function (left, right) {
      return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
    });
    if (!entries.length) {
      return '<div class="screen-heading"><div><div class="eyebrow">Сохранённые варианты</div><h1>История рационов</h1></div>' + stillLifeMarkup() + '</div><div class="empty-state"><h2>История пока пуста</h2><p>Созданные меню и их версии будут появляться здесь автоматически.</p><button type="button" class="primary-button" data-view="profile">Настроить профиль</button></div>';
    }
    const rows = entries.map(function (entry) {
      const plan = entry.plan;
      return '<div class="history-entry"><div><div class="list-row-title">' + escapeHTML(entry.title || "Рацион") + ' · ' + escapeHTML(goalLabels[plan.goal] || goalLabels.healthy) + '</div><div class="list-row-meta">' + escapeHTML(formatDate(entry.createdAt)) + ' · ' + formatNumber(plan.targetKcal) + ' ккал · ' + formatCurrency(plan.purchaseCost) + '</div></div><button class="history-action" type="button" data-action="restore" data-history-id="' + escapeHTML(entry.id) + '">Открыть</button></div>';
    }).join("");
    return '<div class="screen-heading"><div><div class="eyebrow">Сохранённые варианты</div><h1>История рационов</h1><p class="subtitle">Планы сохраняются только в этом браузере.</p></div>' + stillLifeMarkup() + '</div><section class="surface">' + rows + '</section>';
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Дата не указана";
    return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(date);
  }

  function openRecipe(recipeId, portionMultiplier) {
    const recipe = catalog.recipes.find(function (item) { return item.id === recipeId; });
    if (!recipe) return;
    const multiplier = Number(portionMultiplier) > 0 ? Number(portionMultiplier) : 1;
    const stats = getRecipeStats(recipe, multiplier);
    const ingredients = getScaledRecipeItems(recipe, multiplier).map(function (item) {
      const ingredient = catalog.ingredients[item[0]];
      return '<li><span>' + escapeHTML(ingredient.name) + '</span><span>' + formatNumber(item[1]) + ' г</span></li>';
    }).join("");
    const steps = recipe.steps.map(function (step) { return "<li>" + escapeHTML(step) + "</li>"; }).join("");
    document.getElementById("recipe-content").innerHTML = [
      '<div class="eyebrow">', escapeHTML(slotLabels[recipe.slot]), ' · ', recipe.minutes, ' минут</div>',
      '<h2>', escapeHTML(recipe.name), '</h2>',
      '<p class="hint">≈ ', formatNumber(stats.kcal), ' ккал · Б ', formatNumber(stats.protein), ' г · Ж ', formatNumber(stats.fat), ' г · У ', formatNumber(stats.carbs), ' г</p>',
      '<h3 style="margin-top:18px">Ингредиенты · порция ×', formatNumber(multiplier, 2), '</h3><ul class="recipe-ingredients">', ingredients, '</ul>',
      '<p class="nutrition-recipe-note">Вес указан до приготовления: мясо, рыба и овощи — сырые; крупы и макароны — сухие; фасоль и нут — готовые, без жидкости; яйцо — без скорлупы.</p>',
      '<h3>Приготовление</h3><ol class="recipe-steps">', steps, '</ol>'
    ].join("");
    const dialog = document.getElementById("recipe-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
  }

  function createHistoryEntry(plan, title) {
    if (!plan) return;
    state.history.unshift({
      id: createId(),
      createdAt: new Date().toISOString(),
      title: title,
      plan: clone(plan)
    });
    state.history = state.history.slice(0, 40);
  }

  function generateMenu() {
    if (state.profile.specialDiet) {
      showToast("Автоматический расчёт отключён для этого профиля.");
      return false;
    }
    try {
      const plan = createWeekPlan(state.profile);
      if (state.plan) createHistoryEntry(state.plan, "Предыдущий вариант");
      state.plan = plan;
      activeDay = 0;
      state.checkedItems = {};
      createHistoryEntry(plan, "Новое меню");
      state.currentView = "menu";
      renderApp();
      scheduleSave();
      showToast("Меню на неделю готово.");
      return true;
    } catch (error) {
      showToast(error.message || "Не удалось собрать меню.");
      return false;
    }
  }

  function swapMeal(dayIndex, mealIndex) {
    if (!state.plan || !state.plan.days[dayIndex]) return;
    const day = state.plan.days[dayIndex];
    const meal = day.meals[mealIndex];
    if (!meal) return;
    const currentRecipe = catalog.recipes.find(function (item) { return item.id === meal.recipeId; });
    if (!currentRecipe) return;
    const options = catalog.recipes.filter(function (recipe) {
      return recipe.slot === meal.slot && recipe.id !== currentRecipe.id && recipeIsAllowed(recipe, state.profile);
    });
    if (!options.length) {
      showToast("Для этих ограничений пока нет другой замены в каталоге.");
      return;
    }
    const target = getTargetInfo(state.profile);
    const slots = getMealSlots(state.profile.mealsPerDay);
    const share = slots[mealIndex] ? slots[mealIndex].share : 1 / day.meals.length;
    const repeats = {};
    state.plan.days.forEach(function (planDay, dIndex) {
      planDay.meals.forEach(function (planMeal, mIndex) {
        if (dIndex === dayIndex && mIndex === mealIndex) return;
        repeats[planMeal.recipeId] = (repeats[planMeal.recipeId] || 0) + 1;
      });
    });
    const targetKcal = target.kcal * share;
    options.sort(function (left, right) {
      return scoreRecipe(left, targetKcal, Number(state.profile.weeklyBudget) / 7 / day.meals.length, repeats, state.profile) -
        scoreRecipe(right, targetKcal, Number(state.profile.weeklyBudget) / 7 / day.meals.length, repeats, state.profile);
    });
    meal.recipeId = options[0].id;
    meal.portionMultiplier = getServingMultiplier(options[0], targetKcal);
    state.plan.version = (Number(state.plan.version) || 1) + 1;
    state.plan.purchaseCost = getPlanCost(state.plan);
    state.plan.withinBudget = state.plan.purchaseCost <= state.plan.weeklyBudget;
    state.checkedItems = {};
    activeDay = dayIndex;
    createHistoryEntry(state.plan, "Меню с заменой");
    renderApp();
    scheduleSave();
    showToast("Блюдо заменено. КБЖУ и стоимость пересчитаны.");
  }

  function collectProfileForm() {
    const form = document.getElementById("profile-form");
    if (!form) return;
    const formData = new FormData(form);
    const profile = state.profile;
    if (formData.has("age")) profile.age = numberValue(formData.get("age"));
    if (formData.has("height")) profile.height = numberValue(formData.get("height"));
    if (formData.has("weight")) profile.weight = numberValue(formData.get("weight"));
    if (formData.has("formulaSex")) profile.formulaSex = formData.get("formulaSex");
    if (formData.has("activity")) profile.activity = formData.get("activity");
    if (formData.has("dietStyle")) profile.dietStyle = formData.get("dietStyle");
    if (formData.has("mealsPerDay")) profile.mealsPerDay = Number(formData.get("mealsPerDay")) || 3;
    if (formData.has("allergies")) profile.allergies = parseList(formData.get("allergies"));
    if (formData.has("intolerances")) profile.intolerances = parseList(formData.get("intolerances"));
    if (formData.has("excluded")) profile.excluded = parseList(formData.get("excluded"));
    if (formData.has("dislikes")) profile.dislikes = parseList(formData.get("dislikes"));
    if (formData.has("likes")) profile.likes = parseList(formData.get("likes"));
    if (formData.has("maxCookMinutes")) profile.maxCookMinutes = Number(formData.get("maxCookMinutes")) || 30;
    if (formData.has("weeklyBudget")) profile.weeklyBudget = numberValue(formData.get("weeklyBudget"));
    if (formData.has("city")) profile.city = String(formData.get("city") || "").trim();
    if (formData.has("calorieOverride")) profile.calorieOverride = numberValue(formData.get("calorieOverride"));
    if (formData.has("specialDiet")) profile.specialDiet = formData.has("specialDiet");
  }

  function validateStep(step) {
    const profile = state.profile;
    if (step === 1) {
      if (!profile.age || Number(profile.age) < 19 || Number(profile.age) > 110) return "Автоматический расчёт доступен взрослым от 19 лет.";
      if (!profile.height || Number(profile.height) < 120 || Number(profile.height) > 240) return "Проверь значение роста.";
      if (!profile.weight || Number(profile.weight) < 30 || Number(profile.weight) > 350) return "Проверь значение веса.";
      if (!profile.formulaSex) return "Выбери параметр формулы или вариант с диапазоном.";
      if (!profile.activity) return "Выбери уровень активности.";
    }
    if (step === 3) {
      if (!profile.weeklyBudget || Number(profile.weeklyBudget) < 1) return "Укажи бюджет на неделю.";
      if (!profile.specialDiet) {
        const target = getTargetInfo(profile);
        if (target.needsManual && !profile.calorieOverride) return "Укажи стартовый ориентир внутри показанного диапазона.";
        if (target.invalidManual) return "Ориентир должен находиться внутри показанного диапазона.";
        if (target.incomplete) return "Проверь параметры на предыдущем шаге.";
        if (!target.needsManual && profile.calorieOverride && (Number(profile.calorieOverride) < 500 || Number(profile.calorieOverride) > 6000)) return "Ручной ориентир должен быть от 500 до 6 000 ккал.";
      }
    }
    return "";
  }

  function moveToStep(nextStep) {
    const current = Number(state.profile.step) || 0;
    if (nextStep > current) {
      const error = validateStep(current);
      if (error) {
        showFormError(error);
        return;
      }
    }
    state.profile.step = Math.max(0, Math.min(3, nextStep));
    state.formError = "";
    renderApp();
    scheduleSave();
  }

  function showFormError(message) {
    const error = document.getElementById("form-error");
    if (error) error.textContent = message;
  }

  function completeProfile() {
    collectProfileForm();
    const error = validateStep(3);
    if (error) {
      showFormError(error);
      return;
    }
    state.profile.completed = true;
    state.profile.step = 3;
    state.profile.updatedAt = new Date().toISOString();
    if (state.profile.specialDiet) {
      state.currentView = "profile";
      renderApp();
      scheduleSave();
      showToast("Профиль сохранён без автоматической цели КБЖУ.");
      return;
    }
    generateMenu();
  }

  function restoreHistory(entryId) {
    const entry = state.history.find(function (item) { return item.id === entryId; });
    if (!entry || !entry.plan) return;
    state.plan = clone(entry.plan);
    recalibratePlanPortions(state.plan, state.profile);
    refreshCurrentPlanCost();
    state.currentView = "menu";
    activeDay = 0;
    state.checkedItems = {};
    renderApp();
    scheduleSave();
    showToast("Сохранённый вариант открыт.");
  }

  function exportProfile() {
    const payload = {
      application: "IZIFOOD",
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      state: state
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "izifood-profile.json";
    link.click();
    URL.revokeObjectURL(url);
    showToast("Файл профиля подготовлен.");
  }

  async function importProfile(file) {
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      if (payload.application !== "IZIFOOD" || payload.schemaVersion !== 1 || !payload.state || !payload.state.profile) {
        throw new Error("Файл не похож на экспорт профиля IZIFOOD.");
      }
      if (!window.confirm("Импорт заменит текущий профиль и меню. Продолжить?")) return;
      state = normalizeState(payload.state);
      ensurePlanPortions(state.plan, state.profile);
      refreshCurrentPlanCost();
      activeDay = 0;
      await persistState();
      renderApp();
      showToast("Профиль импортирован.");
    } catch (error) {
      showToast(error.message || "Не удалось импортировать файл.");
    }
  }

  async function clearAllData() {
    if (!window.confirm("Удалить профиль, меню и историю из этого браузера?")) return;
    state = createInitialState();
    activeDay = 0;
    try {
      const database = await getDatabase();
      await new Promise(function (resolve) {
        const transaction = database.transaction("app-state", "readwrite");
        transaction.objectStore("app-state").delete(stateKey);
        transaction.oncomplete = resolve;
        transaction.onerror = resolve;
      });
    } catch (error) {
      try { window.localStorage.removeItem("izifood-state"); } catch (storageError) {}
    }
    renderApp();
    const status = document.getElementById("save-status");
    if (status) status.textContent = "Данные удалены";
    showToast("Локальные данные удалены.");
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove("visible");
    }, 3000);
  }

  document.addEventListener("input", function (event) {
    const nutrientInput = event.target.closest && event.target.closest("[data-nutrient-field]");
    if (nutrientInput) {
      updateNutritionValue(nutrientInput);
      return;
    }
    const priceControl = event.target.closest && event.target.closest("[data-price-kind]");
    if (priceControl) {
      updateShoppingPrice(priceControl);
      return;
    }
    if (!event.target.closest || !event.target.closest("#profile-form")) return;
    collectProfileForm();
    scheduleSave();
  });

  document.addEventListener("change", function (event) {
    const nutrientInput = event.target.closest && event.target.closest("[data-nutrient-field]");
    if (nutrientInput) {
      updateNutritionValue(nutrientInput);
      return;
    }
    const priceControl = event.target.closest && event.target.closest("[data-price-kind]");
    if (priceControl) {
      updateShoppingPrice(priceControl);
      return;
    }
    const checkbox = event.target.closest && event.target.closest('[data-action="check-item"]');
    if (checkbox) {
      state.checkedItems[checkbox.dataset.ingredientId] = checkbox.checked;
      renderApp();
      scheduleSave();
      return;
    }
    if (event.target.closest && event.target.closest("#profile-form")) {
      collectProfileForm();
      if (event.target.name === "specialDiet") renderApp();
      else scheduleSave();
    }
  });

  document.addEventListener("click", function (event) {
    const button = event.target.closest && event.target.closest("button");
    if (!button) return;

    if (button.dataset.view) {
      collectProfileForm();
      state.currentView = button.dataset.view;
      renderApp();
      scheduleSave();
      return;
    }

    const action = button.dataset.action;
    if (action === "goal") {
      state.profile.goal = button.dataset.goal;
      renderApp();
      scheduleSave();
    } else if (action === "step") {
      collectProfileForm();
      const requestedStep = Number(button.dataset.step);
      if (requestedStep <= state.profile.step) moveToStep(requestedStep);
    } else if (action === "next") {
      collectProfileForm();
      moveToStep(Number(state.profile.step) + 1);
    } else if (action === "back") {
      collectProfileForm();
      moveToStep(Number(state.profile.step) - 1);
    } else if (action === "finish") {
      completeProfile();
    } else if (action === "edit-profile") {
      state.profile.completed = false;
      state.profile.step = 0;
      state.currentView = "profile";
      renderApp();
      scheduleSave();
    } else if (action === "generate") {
      generateMenu();
    } else if (action === "day") {
      activeDay = Number(button.dataset.day);
      renderApp();
      scheduleSave();
    } else if (action === "recipe") {
      openRecipe(button.dataset.recipeId, Number(button.dataset.portionMultiplier));
    } else if (action === "swap") {
      swapMeal(Number(button.dataset.day), Number(button.dataset.meal));
    } else if (action === "restore") {
      restoreHistory(button.dataset.historyId);
    } else if (action === "reset-prices") {
      state.priceOverrides = {};
      state.packageSizeOverrides = {};
      state.purchaseModes = {};
      refreshCurrentPlanCost();
      renderApp();
      scheduleSave();
      showToast("Базовые ориентиры каталога восстановлены.");
    } else if (action === "reset-nutrition") {
      resetNutritionRow(button.dataset.ingredientId);
    }
  });

  document.getElementById("export-button").addEventListener("click", exportProfile);
  document.getElementById("import-button").addEventListener("click", function () {
    document.getElementById("import-file").click();
  });
  document.getElementById("import-file").addEventListener("change", function (event) {
    const file = event.target.files && event.target.files[0];
    importProfile(file);
    event.target.value = "";
  });
  document.getElementById("clear-data").addEventListener("click", clearAllData);

  async function start() {
    state = await loadState();
    ensurePlanPortions(state.plan, state.profile);
    refreshCurrentPlanCost();
    renderApp();
    if (state.profile.completed && state.plan) {
      const status = document.getElementById("save-status");
      status.textContent = "Профиль найден в браузере";
    }
  }

  start();
})();

