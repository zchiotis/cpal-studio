async function parseJsonOrThrow(response, fallbackMessage) {
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    if (!response.ok) {
      throw new Error(text || fallbackMessage);
    }
    return {};
  }
  if (!response.ok) {
    throw new Error(data?.error || data?.message || text || fallbackMessage);
  }
  return data;
}

async function requestJson(path, options = {}, fallbackMessage = "Host request failed.") {
  const response = await fetch(path, options);
  return parseJsonOrThrow(response, fallbackMessage);
}

export async function hostLoadSettings() {
  return requestJson("/api/settings", { cache: "no-store" }, "Could not load settings.");
}

export async function hostSaveSettings(settings) {
  return requestJson(
    "/api/settings",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings || {}),
    },
    "Could not save settings.",
  );
}

export async function hostLoadRecipes() {
  return requestJson("/api/recipes", { cache: "no-store" }, "Could not load recipes.");
}

export async function hostLoadGripperCatalog() {
  return requestJson("/api/grippers/catalog", { cache: "no-store" }, "Could not load gripper catalog.");
}

export async function hostSaveRecipes(recipes) {
  return requestJson(
    "/api/recipes",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipes: Array.isArray(recipes) ? recipes : [] }),
    },
    "Could not save recipes.",
  );
}

export async function hostCreateGripperModule(payload) {
  return requestJson(
    "/api/grippers/module",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload || {}),
    },
    "Could not create gripper module.",
  );
}

export async function hostAnalyzeGripperAsset(payload) {
  return requestJson(
    "/api/grippers/analyze",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload || {}),
    },
    "Could not analyze gripper asset.",
  );
}

export async function hostResolveGripperAsset(payload) {
  return requestJson(
    "/api/grippers/resolve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    },
    "Could not resolve gripper semantics.",
  );
}

export async function hostEvaluateGripperTransfer(payload) {
  return requestJson(
    "/api/grippers/evaluate",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    },
    "Could not evaluate gripper transfer.",
  );
}

export async function hostStartRobotSend(payload) {
  return requestJson(
    "/api/robot/send",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    },
    "Could not start robot send session.",
  );
}

export async function hostPollRobotSend(sessionId) {
  return requestJson(
    `/api/robot/send?sessionId=${encodeURIComponent(sessionId || "")}`,
    { cache: "no-store" },
    "Could not poll robot send session.",
  );
}

export async function hostSendPlcPayload(payload) {
  return requestJson(
    "/api/plc/send",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    },
    "Could not send PLC payload.",
  );
}

export async function hostBuildRuntimePackages(payload) {
  return requestJson(
    "/api/runtime/build",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload || {}),
    },
    "Could not build runtime packages.",
  );
}

export async function hostBuildPatternCandidates(payload) {
  return requestJson(
    "/api/patterns/build",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload || {}),
    },
    "Could not build pattern candidates.",
  );
}

export async function hostBuildRecipePlan(payload) {
  return requestJson(
    "/api/recipe/plan",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload || {}),
    },
    "Could not build recipe plan.",
  );
}
