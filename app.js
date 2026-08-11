import * as THREE from "https://esm.sh/three@0.160.0";
import { OrbitControls } from "https://esm.sh/three@0.160.0/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "https://esm.sh/three@0.160.0/examples/jsm/loaders/GLTFLoader.js";
import {
  getAllGripperFamilies as getClientGripperFamilies,
  getGripperDefaults as getClientGripperDefaults,
  getGripperFamily as getClientGripperFamily,
} from "./grippers/registry.js";
import {
  getAllGripperAssets as getClientGripperAssets,
  getCompatibleGripperAssets as getClientCompatibleGripperAssets,
  getGripperAssetById as getClientGripperAssetById,
  normalizeGripperAssetDescriptor,
  isGripperAssetDescriptor,
} from "./grippers/assets-registry.js";
import {
  hostAnalyzeGripperAsset,
  hostBuildRuntimePackages,
  hostBuildPatternCandidates,
  hostBuildRecipePlan,
  hostCreateGripperModule,
  hostLoadGripperCatalog,
  hostLoadRecipes,
  hostEvaluateGripperTransfer,
  hostResolveGripperAsset,
  hostLoadSettings,
  hostPollRobotSend,
  hostSaveRecipes,
  hostSaveSettings,
  hostSendPlcPayload,
  hostStartRobotSend,
} from "./host-api.js";
import { getAllProductTypes, getProductTypeById } from "./product-types/registry.js";
import {
  buildPayloadLayout,
  createPayloadBoundary,
  evaluatePayloadBounds,
  inferRetentionMode,
  stepGravityBody,
} from "./grippers/physics-sandbox.js";

function getRuntimeState() {
  return globalThis.__CPAL_RUNTIME_STATE__ || null;
}

function getHostGripperFamilies() {
  const runtimeState = getRuntimeState();
  return Array.isArray(runtimeState?.hostGripperCatalog?.families) ? runtimeState.hostGripperCatalog.families : null;
}

function getAllGripperFamilies() {
  const clientFamilies = getClientGripperFamilies();
  const hostFamilies = getHostGripperFamilies();
  if (!hostFamilies) {
    return clientFamilies;
  }
  const mergedHostFamilies = hostFamilies
    .map((hostFamily) => {
      const rendererFamily =
        clientFamilies.find((family) => family.id === hostFamily.id) ||
        clientFamilies.find((family) => family.id === hostFamily.baseFamily);
      if (!rendererFamily) {
        return null;
      }
      return {
        ...rendererFamily,
        ...hostFamily,
        fields: Array.isArray(hostFamily.fields) ? hostFamily.fields.map((field) => ({ ...field })) : rendererFamily.fields,
        buildSummary: rendererFamily.buildSummary,
        addTool3D: rendererFamily.addTool3D,
      };
    })
    .filter(Boolean);
  const hostIds = new Set(mergedHostFamilies.map((family) => family.id));
  return [...mergedHostFamilies, ...clientFamilies.filter((family) => !hostIds.has(family.id))];
}

function getGripperFamily(type) {
  return getAllGripperFamilies().find((family) => family.id === type) || getClientGripperFamily(type);
}

function getGripperDefaults(type) {
  const hostCatalog = getRuntimeState()?.hostGripperCatalog;
  if (hostCatalog && typeof hostCatalog === "object") {
    const family = getGripperFamily(type);
    const familyDefaults = Object.fromEntries((family?.fields || []).map((field) => [field.id, field.value]));
    return {
      ...(hostCatalog.commonDefaults || {}),
      ...familyDefaults,
    };
  }
  return getClientGripperDefaults(type);
}

function getBuiltinGripperAssets() {
  const runtimeState = getRuntimeState();
  return Array.isArray(runtimeState?.hostGripperCatalog?.assets) ? runtimeState.hostGripperCatalog.assets : getClientGripperAssets([]);
}

function getAllGripperAssets(extraAssets = []) {
  const merged = new Map();
  [...getBuiltinGripperAssets(), ...(extraAssets || [])].forEach((asset) => {
    if (!asset?.id) {
      return;
    }
    merged.set(asset.id, asset);
  });
  return Array.from(merged.values());
}

function getCompatibleGripperAssets(familyId, extraAssets = []) {
  return getAllGripperAssets(extraAssets).filter((asset) => !familyId || asset.family === familyId);
}

function getGripperAssetById(assetId, extraAssets = []) {
  return getAllGripperAssets(extraAssets).find((asset) => asset.id === assetId) || getClientGripperAssetById(assetId, extraAssets);
}

const GRIPPER_PHYSICS_ENGINES = [
  { id: "vacuum-top", label: "Vacuum Top" },
  { id: "side-clamp", label: "Side Clamp" },
  { id: "forks-bottom", label: "Forks Bottom" },
  { id: "jaw-nail-bottom", label: "Jaw + Bottom Nail" },
  { id: "condor-gripper", label: "Condor Gripper" },
];

const INSTALLED_GRIPPER_FIELD_IDS = [
  "toolWidth",
  "toolDepth",
  "toolFrameHeight",
  "toolContactZ",
  "gripperLength",
  "gripperOverhang",
  "gripMin",
  "gripMax",
  "gripOpen",
  "gripClose",
  "vacuumPadLength",
  "vacuumPadWidth",
  "vacuumPadRows",
  "vacuumPadCols",
  "vacuumPadSpacingX",
  "vacuumPadSpacingY",
  "jawDepth",
  "jawHeight",
  "jawPadWidth",
  "jawInset",
  "forkCount",
  "forkLength",
  "forkWidth",
  "forkSpacing",
  "bottomNailLength",
  "bottomNailOffsetY",
  "bottomNailThickness",
  "supportLedge",
];

function getGripperPhysicsEngineOptions() {
  const known = new Map(GRIPPER_PHYSICS_ENGINES.map((item) => [item.id, { ...item }]));
  getAllGripperAssets(state.runtimeGripperAssets || []).forEach((asset) => {
    const engineId = String(asset?.engine || "").trim();
    if (engineId && !known.has(engineId)) {
      known.set(engineId, { id: engineId, label: engineId });
    }
  });
  return Array.from(known.values());
}

function makeInstalledGripperId() {
  return `gripper-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

function getInstalledGripperDefaults(source = {}) {
  const family = String(source.family || source.gripperToolType || state.activeGripperToolType || "vacuum").trim() || "vacuum";
  const assetId = String(source.assetId || source.gripperAssetId || state.selectedGripperAssetId || "").trim();
  const asset = getGripperAssetById(assetId, state.runtimeGripperAssets || []);
  const engineId = String(source.physicsEngineId || asset?.engine || family).trim() || family;
  const familyDefaults = getGripperDefaults(family);
  const settings = Object.fromEntries(
    INSTALLED_GRIPPER_FIELD_IDS.map((fieldId) => [fieldId, source?.settings?.[fieldId] ?? familyDefaults[fieldId] ?? ""]),
  );
  return {
    id: String(source.id || makeInstalledGripperId()),
    name: String(source.name || source.label || "Installed Gripper").trim() || "Installed Gripper",
    family,
    assetId,
    physicsEngineId: engineId,
    settings,
  };
}

function normalizeInstalledGrippers(grippers = [], fallback = {}) {
  const list = Array.isArray(grippers) ? grippers : [];
  const normalized = list
    .map((entry, index) => {
      const defaults = getInstalledGripperDefaults(entry || fallback);
      return {
        id: defaults.id || `gripper-${index + 1}`,
        name: defaults.name || `Gripper ${index + 1}`,
        family: defaults.family,
        assetId: defaults.assetId,
        physicsEngineId: defaults.physicsEngineId,
        settings: { ...(defaults.settings || {}) },
      };
    })
    .filter((entry) => entry.name);
  if (normalized.length) {
    return normalized;
  }
  return [
    {
      ...getInstalledGripperDefaults(fallback),
      name: String(fallback.name || "Gripper 1"),
    },
  ];
}

function getInstalledGripperById(installedGripperId) {
  return (state.systemInstalledGrippers || []).find((entry) => entry.id === installedGripperId) || null;
}

function getSelectedInstalledGripper(config = null) {
  const recipeSelectedId =
    elements.recipeInstalledGripperSelect?.value ||
    config?.installedGripperId ||
    state.selectedInstalledGripperId ||
    "";
  return getInstalledGripperById(recipeSelectedId) || state.systemInstalledGrippers?.[0] || null;
}

function getActiveInstalledGripperForConfigurator() {
  return getInstalledGripperById(state.selectedInstalledGripperId) || state.systemInstalledGrippers?.[0] || null;
}

function syncSelectedInstalledGripperId(preferredId = "") {
  const normalized = normalizeInstalledGrippers(state.systemInstalledGrippers, getInstalledGripperDefaults());
  state.systemInstalledGrippers = normalized;
  state.selectedInstalledGripperId =
    normalized.some((entry) => entry.id === preferredId) ? preferredId : normalized[0]?.id || "";
}

function updateInstalledGripper(installedGripperId, updater) {
  state.systemInstalledGrippers = normalizeInstalledGrippers(
    (state.systemInstalledGrippers || []).map((entry) => {
      if (entry.id !== installedGripperId) {
        return entry;
      }
      const next = typeof updater === "function" ? updater(entry) : updater;
      return {
        ...entry,
        ...(next || {}),
        settings: {
          ...(entry.settings || {}),
          ...(next?.settings || {}),
        },
      };
    }),
    getInstalledGripperDefaults(),
  );
}

function addInstalledGripper(seed = {}) {
  const defaults = getInstalledGripperDefaults(seed);
  const nextIndex = (state.systemInstalledGrippers || []).length + 1;
  const next = {
    ...defaults,
    name: defaults.name === "Installed Gripper" ? `Gripper ${nextIndex}` : defaults.name,
  };
  state.systemInstalledGrippers = normalizeInstalledGrippers([...(state.systemInstalledGrippers || []), next], defaults);
  state.selectedInstalledGripperId = next.id;
  state.activeGripperToolType = next.family;
  state.selectedGripperAssetId = next.assetId;
}

function removeInstalledGripper(installedGripperId) {
  const remaining = (state.systemInstalledGrippers || []).filter((entry) => entry.id !== installedGripperId);
  state.systemInstalledGrippers = normalizeInstalledGrippers(remaining, getInstalledGripperDefaults());
  syncSelectedInstalledGripperId(state.systemInstalledGrippers[0]?.id || "");
  const selected = getActiveInstalledGripperForConfigurator();
  state.activeGripperToolType = selected?.family || "vacuum";
  state.selectedGripperAssetId = selected?.assetId || "";
}

function collectInstalledGripperSettingsFromUi(familyId = "") {
  const defaults = getGripperDefaults(familyId || getActiveInstalledGripperForConfigurator()?.family || "vacuum");
  return Object.fromEntries(
    INSTALLED_GRIPPER_FIELD_IDS.map((fieldId) => [
      fieldId,
      elements[fieldId]?.value ?? defaults[fieldId] ?? "",
    ]),
  );
}

function applyInstalledGripperSettingsToUi(installedGripper) {
  const settings = installedGripper?.settings || getInstalledGripperDefaults(installedGripper || {}).settings || {};
  INSTALLED_GRIPPER_FIELD_IDS.forEach((fieldId) => {
    if (elements[fieldId] && settings[fieldId] != null) {
      elements[fieldId].value = settings[fieldId];
    }
  });
}

const ROBOT_POST_PROCESSOR_PROFILES = {
  abb: {
    postProcessor: "abb-rapid",
    coordinateSyntax: "ABB RAPID robtarget / X,Y,Z,Q1,Q2,Q3,Q4 / JT7",
    recipePayload: "RAPID module recipe",
    fileExtension: ".mod",
  },
  fanuc: {
    postProcessor: "fanuc-tp",
    coordinateSyntax: "FANUC XYZWPR / DO / R registers",
    recipePayload: "TP / LS recipe set",
    fileExtension: ".ls",
  },
  kawasaki: {
    postProcessor: "kawasaki-as",
    coordinateSyntax: "Kawasaki X,Y,Z,O,A,T,JT7",
    recipePayload: "AS recipe program",
    fileExtension: ".pg",
  },
  kuka: {
    postProcessor: "kuka-krl",
    coordinateSyntax: "KUKA FRAME / X,Y,Z,A,B,C / JT7",
    recipePayload: "KRL DAT/SRC recipe",
    fileExtension: ".src",
  },
  yaskawa: {
    postProcessor: "yaskawa-inform",
    coordinateSyntax: "INFORM XYZOAT / B-axis group",
    recipePayload: "INFORM job recipe",
    fileExtension: ".jbi",
  },
  universal: {
    postProcessor: "urscript",
    coordinateSyntax: "UR pose / p[x,y,z,rx,ry,rz] + JT7",
    recipePayload: "URScript recipe package",
    fileExtension: ".script",
  },
};

const PLC_POST_PROCESSOR_PROFILES = {
  siemens: { postProcessor: "siemens-scl", port: 4840 },
  omron: { postProcessor: "opcua-node-map", port: 4840 },
  beckhoff: { postProcessor: "opcua-node-map", port: 4840 },
  "allen-bradley": { postProcessor: "ethernetip-tag-map", port: 44818 },
  schneider: { postProcessor: "modbus-register-map", port: 502 },
  generic: { postProcessor: "json-generic", port: 4840 },
};

const PATTERN_ENGINES = [
  {
    id: "legacy-heuristic",
    name: "Legacy Heuristic",
    description: "Current in-house heuristic generator with grid, brick, woven, pocket and hybrid recipes.",
  },
  {
    id: "research-layered",
    name: "Research Layered",
    description: "Layer-first experimental engine inspired by row recipes, split zones and practical pallet-loading constraints.",
  },
  {
    id: "research-geometric",
    name: "Research Geometric",
    description: "Boundary-aware experimental engine that uses the same contact-aware placement logic as the manual editor.",
  },
  {
    id: "custom-manual",
    name: "Custom Manual",
    description: "User-defined first-layer template with per-box placement and orientation from the recipe editor.",
  },
];

const DEFAULT_PATTERN_ENGINE_ID = "legacy-heuristic";

function getPatternEngine(engineId) {
  return (
    PATTERN_ENGINES.find((engine) => engine.id === engineId) ||
    PATTERN_ENGINES.find((engine) => engine.id === DEFAULT_PATTERN_ENGINE_ID) ||
    PATTERN_ENGINES[0]
  );
}

const LABEL_ENGINES = [
  {
    id: "basic-pallet-metadata",
    name: "Basic Pallet Metadata",
    description: "Flat barcode and pallet label metadata payload for PLC and label workflows.",
  },
];

const DEFAULT_LABEL_ENGINE_ID = "basic-pallet-metadata";

function getProductType(productTypeId) {
  return getProductTypeById(productTypeId);
}

const LABEL_FIELD_DEFINITIONS = [
  { id: "barcodePayload", label: "Barcode payload", type: "textarea", rows: 3, placeholder: "e.g. 05201234567890|LOT240326A|PAL000123", maxLength: 240, required: true, helpText: "Primary barcode content forwarded to PLC and label print flow." },
  { id: "palletId", label: "Pallet ID", type: "text", placeholder: "e.g. PAL000123", maxLength: 64 },
  { id: "gtin", label: "GTIN", type: "text", placeholder: "e.g. 05201234567890", maxLength: 32 },
  { id: "lotCode", label: "Lot / Batch", type: "text", placeholder: "e.g. LOT240326A", maxLength: 64 },
  { id: "productionDate", label: "Production date", type: "date" },
  { id: "expiryDate", label: "Expiry date", type: "date" },
  { id: "customerName", label: "Customer", type: "text", placeholder: "e.g. Retail Customer A", maxLength: 64 },
  { id: "labelTemplate", label: "Label template", type: "text", placeholder: "e.g. PALLET_STD_A6", maxLength: 64 },
  { id: "netWeightKg", label: "Net weight (kg)", type: "number", min: 0, step: 0.01, placeholder: "0.00" },
];

function getLabelEngine(engineId) {
  return (
    LABEL_ENGINES.find((engine) => engine.id === engineId) ||
    LABEL_ENGINES.find((engine) => engine.id === DEFAULT_LABEL_ENGINE_ID) ||
    LABEL_ENGINES[0]
  );
}

function normalizeLabelString(value, maxLength = 80) {
  return String(value || "").trim().slice(0, maxLength);
}

function normalizeLabelDate(value) {
  const source = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(source) ? source : "";
}

function getLabelFieldDefinitions() {
  return LABEL_FIELD_DEFINITIONS.map((field) => ({ ...field }));
}

function renderProductTypeOptions(selectedId = "") {
  if (!elements.productType) {
    return;
  }
  const productTypes = getAllProductTypes();
  const nextSelectedId = productTypes.some((entry) => entry.id === selectedId) ? selectedId : productTypes[0].id;
  elements.productType.innerHTML = productTypes.map((entry) => `<option value="${entry.id}">${entry.label}</option>`).join("");
  elements.productType.value = nextSelectedId;
  elements.productType.dataset.previousValue = nextSelectedId;
}

function renderProductTypeSelectOptions(selectElement, selectedId = "") {
  if (!selectElement) {
    return;
  }
  const productTypes = getAllProductTypes();
  const nextSelectedId = productTypes.some((entry) => entry.id === selectedId) ? selectedId : productTypes[0].id;
  selectElement.innerHTML = productTypes.map((entry) => `<option value="${entry.id}">${entry.label}</option>`).join("");
  selectElement.value = nextSelectedId;
}

function renderRecipeOptionsForSelect(selectElement, selectedId = "", options = {}) {
  if (!selectElement) {
    return;
  }
  const includeEmpty = options.includeEmpty !== false;
  const recipeOptions = state.recipes.map((recipe) => ({
    id: recipe.id,
    label: recipe.name || recipe.id,
  }));
  selectElement.innerHTML = [
    includeEmpty ? '<option value="">Current recipe</option>' : "",
    ...recipeOptions.map((entry) => `<option value="${entry.id}">${escapeHtml(entry.label)}</option>`),
  ].join("");
  selectElement.value = recipeOptions.some((entry) => entry.id === selectedId) ? selectedId : "";
}

function getGripperSandboxPayloadDefinition(config) {
  const recipeId = elements.gripperSandboxRecipeSelect?.value || state.gripperSandbox.recipeId || "";
  const sourceRecipe = getRecipeById(recipeId) || getActiveRecipe();
  const recipeSettings = sourceRecipe?.settings || null;
  if (recipeSettings) {
    const recipeProductType = getProductType(recipeSettings.productTypeId || "carton");
    return {
      recipeId: sourceRecipe.id,
      recipeName: sourceRecipe.name || sourceRecipe.id,
      productTypeId: recipeProductType.id,
      productType: recipeProductType,
      length: Number(recipeSettings.boxLength) || recipeProductType.defaultLength,
      width: Number(recipeSettings.boxWidth) || recipeProductType.defaultWidth,
      height: Number(recipeSettings.boxHeight) || recipeProductType.defaultHeight,
      boxesPerPick: Math.max(1, Math.floor(Number(recipeSettings.boxesPerPick) || 1)),
    };
  }
  const fallbackProductType = getProductType(elements.gripperSandboxProductType?.value || state.gripperSandbox.productTypeId || config.productTypeId || "carton");
  return {
    recipeId: "",
    recipeName: "",
    productTypeId: fallbackProductType.id,
    productType: fallbackProductType,
    length: fallbackProductType.defaultLength,
    width: fallbackProductType.defaultWidth,
    height: fallbackProductType.defaultHeight,
    boxesPerPick: Math.max(1, Math.floor(Number(config.boxesPerPick) || 1)),
  };
}

function getGripperRenderSafetyStatus(config) {
  const limits = {
    min: 1,
    maxGeometry: 10000,
    maxVolume: 250000000000,
  };
  const toolWidth = Number(config?.toolWidth) || 0;
  const toolDepth = Number(config?.toolDepth) || 0;
  const toolFrameHeight = Number(config?.toolFrameHeight) || 0;
  const payload = getGripperSandboxPayloadDefinition(config);
  const values = [
    ["Tool width", toolWidth],
    ["Tool depth", toolDepth],
    ["Frame height", toolFrameHeight],
    ["Payload length", payload.length],
    ["Payload width", payload.width],
    ["Payload height", payload.height],
  ];
  const invalid = values.find(([, value]) => !Number.isFinite(value) || value < limits.min || value > limits.maxGeometry);
  if (invalid) {
    return {
      ok: false,
      message: `${invalid[0]} is out of safe render range.`,
    };
  }
  const toolVolume = toolWidth * toolDepth * toolFrameHeight;
  const payloadVolume = payload.length * payload.width * payload.height;
  if (toolVolume > limits.maxVolume || payloadVolume > limits.maxVolume) {
    return {
      ok: false,
      message: "Geometry volume exceeds safe render limit.",
    };
  }
  return {
    ok: true,
    payload,
  };
}

function resetGripperSandboxState(options = {}) {
  const nextProductTypeId = getProductType(elements.gripperSandboxProductType?.value || state.gripperSandbox.productTypeId || "carton").id;
  state.gripperSandbox = {
    ...state.gripperSandbox,
    loaded: false,
    supportWithdrawn: false,
    falling: false,
    payloadCenterZ: null,
    velocityZ: 0,
    lastTickMs: 0,
    contactState: "empty",
    boundaryFit: null,
    boundaryKey: "",
    boundarySummary: "-",
    layoutSummary: "-",
    productTypeId: options.keepProductType ? state.gripperSandbox.productTypeId : nextProductTypeId,
  };
}

function loadGripperSandboxPayload() {
  const payload = getGripperSandboxPayloadDefinition(getInputs());
  state.gripperSandbox = {
    ...state.gripperSandbox,
    recipeId: payload.recipeId || "",
    productTypeId: payload.productTypeId,
    payloadMode: elements.gripperSandboxPayloadMode?.value || "single",
    loaded: true,
    supportWithdrawn: false,
    falling: false,
    payloadCenterZ: null,
    velocityZ: 0,
    lastTickMs: performance.now(),
    contactState: "supported",
    boundaryFit: null,
    boundaryKey: "",
    boundarySummary: "-",
    layoutSummary: "-",
  };
}

function stepGripperSandboxAnimation() {
  if (state.gripperSandboxAnimationFrameId || !state.gripperSandbox.falling) {
    return;
  }
  const tick = () => {
    state.gripperSandboxAnimationFrameId = 0;
    if (!state.gripperSandbox.falling) {
      render();
      return;
    }
    const payloadGroup = gripperEditorThreeState.root?.getObjectByName("gripperSandboxPayloadGroup");
    if (!payloadGroup) {
      render();
    } else {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - (state.gripperSandbox.lastTickMs || now)) / 1000));
      state.gripperSandbox.lastTickMs = now;
      const nextBody = stepGravityBody(
        { centerZ: state.gripperSandbox.payloadCenterZ, velocityZ: state.gripperSandbox.velocityZ },
        {
          dtSeconds: dt,
          floorZ: payloadGroup.userData.floorZ,
          height: payloadGroup.userData.payloadHeight,
        },
      );
      state.gripperSandbox.payloadCenterZ = nextBody.centerZ;
      state.gripperSandbox.velocityZ = nextBody.velocityZ;
      payloadGroup.position.y = nextBody.centerZ;
      state.gripperSandbox.boundaryFit = evaluatePayloadBounds(
        payloadGroup.userData.layout,
        payloadGroup.userData.boundary,
        nextBody.centerZ,
      ).fits;
      if (nextBody.resting) {
        state.gripperSandbox.falling = false;
        state.gripperSandbox.contactState = "floor";
      }
      renderThreeScene(gripperEditorThreeState);
    }
    if (state.gripperSandbox.falling) {
      state.gripperSandboxAnimationFrameId = window.requestAnimationFrame(tick);
    } else {
      render();
    }
  };
  state.gripperSandboxAnimationFrameId = window.requestAnimationFrame(tick);
}

function withdrawGripperSandboxSupport() {
  if (!state.gripperSandbox.loaded) {
    loadGripperSandboxPayload();
  }
  state.gripperSandbox.supportWithdrawn = true;
  state.gripperSandbox.falling = true;
  state.gripperSandbox.velocityZ = Math.min(0, state.gripperSandbox.velocityZ || 0);
  state.gripperSandbox.lastTickMs = performance.now();
  state.gripperSandbox.contactState = "released";
  state.gripperMotionPreviewPreset = "open";
  state.gripperMotionPreviewRatio = 1;
  stepGripperSandboxAnimation();
}

function renderGripperSandboxInfo() {
  if (!elements.gripperSandboxInfo) {
    return;
  }
  const payload = getGripperSandboxPayloadDefinition(getInputs());
  const productType = payload.productType;
  const items = [
    { label: "Recipe", value: payload.recipeName || "Current/fallback" },
    { label: "Product", value: productType.label },
    { label: "Shape", value: productType.shape === "cylindrical-shrink" ? "Shrinked bottles" : "Carton" },
    { label: "Dimensions", value: `${Math.round(payload.length)} x ${Math.round(payload.width)} x ${Math.round(payload.height)} mm` },
    { label: "Payload count", value: state.gripperSandbox.payloadMode === "recipe-pick" ? payload.boxesPerPick : 1 },
    { label: "Payload", value: state.gripperSandbox.loaded ? "Loaded" : "Not loaded" },
    { label: "Retention", value: state.gripperSandbox.retentionMode || "-" },
    { label: "Usable boundary", value: state.gripperSandbox.boundarySummary || "-" },
    { label: "Payload layout", value: state.gripperSandbox.layoutSummary || "-" },
    { label: "Boundary fit", value: state.gripperSandbox.boundaryFit == null ? "-" : state.gripperSandbox.boundaryFit ? "Inside" : "Collision / outside" },
    { label: "Contact", value: state.gripperSandbox.contactState || "-" },
    { label: "Gravity", value: state.gripperSandbox.falling ? "Falling" : state.gripperSandbox.loaded ? "Stable" : "-" },
  ];
  elements.gripperSandboxInfo.innerHTML = items
    .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
    .join("");
}

function applyProductTypePreset(productTypeId, options = {}) {
  const productType = getProductType(productTypeId);
  const applyHeight = options.applyHeight === true;
  if (elements.productType) {
    elements.productType.value = productType.id;
  }
  if (elements.boxLength) {
    elements.boxLength.value = String(productType.defaultLength);
  }
  if (elements.boxWidth) {
    elements.boxWidth.value = String(productType.defaultWidth);
  }
  if (applyHeight && elements.boxHeight) {
    elements.boxHeight.value = String(productType.defaultHeight);
  }
}

function getDefaultLabelMetadata(context = {}) {
  const recipeName = normalizeLabelString(context?.recipe?.name, 80);
  return {
    barcodePayload: "",
    palletId: "",
    gtin: "",
    lotCode: "",
    productionDate: "",
    expiryDate: "",
    customerName: "",
    labelTemplate: recipeName ? `${recipeName}`.slice(0, 64) : "",
    netWeightKg: "",
  };
}

function normalizeLabelMetadata(source = {}, context = {}) {
  const defaults = getDefaultLabelMetadata(context);
  const metadata = {
    barcodePayload: normalizeLabelString(source.barcodePayload || defaults.barcodePayload, 240),
    palletId: normalizeLabelString(source.palletId || defaults.palletId, 64),
    gtin: normalizeLabelString(source.gtin || defaults.gtin, 32),
    lotCode: normalizeLabelString(source.lotCode || defaults.lotCode, 64),
    productionDate: normalizeLabelDate(source.productionDate || defaults.productionDate),
    expiryDate: normalizeLabelDate(source.expiryDate || defaults.expiryDate),
    customerName: normalizeLabelString(source.customerName || defaults.customerName, 64),
    labelTemplate: normalizeLabelString(source.labelTemplate || defaults.labelTemplate, 64),
    netWeightKg: source.netWeightKg === "" || source.netWeightKg == null ? "" : Number(source.netWeightKg),
  };
  if (!metadata.barcodePayload) {
    const parts = [
      normalizeLabelString(context?.recipe?.id, 64),
      normalizeLabelString(metadata.palletId, 64),
      normalizeLabelString(metadata.gtin, 32),
      normalizeLabelString(metadata.lotCode, 64),
    ].filter(Boolean);
    metadata.barcodePayload = parts.join("|").slice(0, 240);
  }
  if (metadata.netWeightKg !== "" && Number.isFinite(metadata.netWeightKg)) {
    metadata.netWeightKg = Number(metadata.netWeightKg.toFixed(2));
  } else {
    metadata.netWeightKg = "";
  }
  return metadata;
}

function buildLabelMetadataSummary(source = {}, context = {}) {
  const metadata = normalizeLabelMetadata(source, context);
  return [
    { label: "Barcode payload", value: metadata.barcodePayload || "-" },
    { label: "Pallet ID", value: metadata.palletId || "-" },
    { label: "GTIN", value: metadata.gtin || "-" },
    { label: "Lot / Batch", value: metadata.lotCode || "-" },
    { label: "Customer", value: metadata.customerName || "-" },
    { label: "Template", value: metadata.labelTemplate || "-" },
  ];
}


const PALLET_PRESETS = {
  "1200x800x150": { length: 1200, width: 800, height: 150 },
  "1200x1000x144": { length: 1200, width: 1000, height: 144 },
};

const USER_ROLE_META = {
  admin: {
    label: "Admin",
    scope: "Platform",
    creates: ["engineer", "tenant", "operator"],
    authorities: ["Manage engineers", "Assign tenants", "Configure robot cells", "Control platform settings"],
  },
  engineer: {
    label: "Engineer",
    scope: "Cell engineering",
    creates: ["tenant", "operator"],
    authorities: ["Create tenant spaces", "Author recipes", "Tune gripper and robot data", "Support operator rollout"],
  },
  tenant: {
    label: "Tenant",
    scope: "Site or customer",
    creates: ["operator"],
    authorities: ["Own tenant recipes", "Manage operator access", "Review runtime configuration"],
  },
  operator: {
    label: "Operator",
    scope: "Runtime",
    creates: [],
    authorities: ["Call approved recipes", "Run production view", "Acknowledge local workflow steps"],
  },
  guest: {
    label: "Guest",
    scope: "Read-only",
    creates: [],
    authorities: ["Preview the application in read-only mode"],
  },
};

const threeState = {
  renderer: null,
  scene: null,
  camera: null,
  controls: null,
  root: null,
  animationFrame: null,
};

const recipeThreeState = {
  renderer: null,
  scene: null,
  camera: null,
  controls: null,
  root: null,
  animationFrame: null,
};

const gripperEditorThreeState = {
  renderer: null,
  scene: null,
  camera: null,
  controls: null,
  root: null,
  gizmoScene: null,
  gizmoCamera: null,
  gizmoRoot: null,
  animationFrame: null,
  viewState: null,
  lastViewKey: "",
};

const gltfLoader = new GLTFLoader();
const gripperEditorRaycaster = new THREE.Raycaster();
const gripperEditorPointer = new THREE.Vector2();
let gripperEditorResizeObserver = null;

const ROBOT_VENDOR_OPTIONS = [
  { value: "abb", label: "ABB" },
  { value: "fanuc", label: "FANUC" },
  { value: "kawasaki", label: "Kawasaki" },
  { value: "kuka", label: "KUKA" },
  { value: "yaskawa", label: "Yaskawa" },
  { value: "universal", label: "Universal Robots" },
];

const ROBOT_CONFIG_DEFAULTS = {
  vendor: "kawasaki",
  model: "KR 120 R3200 PA",
  controllerName: "KR_C5_PAL_01",
  target: "Robot_A",
  protocol: "tcp",
  host: "127.0.0.1",
  port: 23,
  postProcessor: "auto",
  coordinateSyntax: "X,Y,Z,O,A,T,JT7",
  recipePayload: "Robot native recipe package",
  fileExtension: ".json",
};

let liveRobotSendPollTimer = null;

function setStartupLoadingProgress(percent, text = "Loading...") {
  const screen = document.getElementById("startupLoadingScreen");
  const bar = document.getElementById("startupLoadingProgressBar");
  const label = document.getElementById("startupLoadingText");
  if (bar) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    bar.style.width = `${clamped}%`;
  }
  if (label) {
    label.textContent = text;
  }
  if (screen && percent >= 100) {
    screen.classList.add("hidden");
  }
}

function updateLoadRecipeTerminalOutput(text) {
  if (!elements.loadRecipeTerminalOutput) {
    return;
  }
  elements.loadRecipeTerminalOutput.textContent = text;
  elements.loadRecipeTerminalOutput.scrollTop = elements.loadRecipeTerminalOutput.scrollHeight;
}

function appendLoadRecipeTerminalOutput(text) {
  if (!elements.loadRecipeTerminalOutput) {
    return;
  }
  const nextText = String(text || "");
  const current = elements.loadRecipeTerminalOutput.textContent || "";
  elements.loadRecipeTerminalOutput.textContent = current ? `${current}\n${nextText}` : nextText;
  elements.loadRecipeTerminalOutput.scrollTop = elements.loadRecipeTerminalOutput.scrollHeight;
}

function setLoadRecipeStatus(stateKey, title, text) {
  if (!elements.loadRecipeStatus) {
    return;
  }
  elements.loadRecipeStatus.classList.remove("hidden", "is-running", "is-success", "is-failed");
  const iconMap = {
    running: "...",
    success: "✓",
    failed: "X",
  };
  if (stateKey === "running") {
    elements.loadRecipeStatus.classList.add("is-running");
  } else if (stateKey === "success") {
    elements.loadRecipeStatus.classList.add("is-success");
  } else if (stateKey === "failed") {
    elements.loadRecipeStatus.classList.add("is-failed");
  } else {
    elements.loadRecipeStatus.classList.add("hidden");
  }
  if (elements.loadRecipeStatusIcon) {
    elements.loadRecipeStatusIcon.textContent = iconMap[stateKey] || "...";
  }
  if (elements.loadRecipeStatusTitle) {
    elements.loadRecipeStatusTitle.textContent = title || "";
  }
  if (elements.loadRecipeStatusText) {
    elements.loadRecipeStatusText.textContent = text || "";
  }
}

function updateLoadPlcTerminalOutput(text) {
  updateLoadRecipeTerminalOutput(text);
}

function setLoadPlcStatus(stateKey, title, text) {
  if (!elements.loadPlcStatus) {
    return;
  }
  elements.loadPlcStatus.classList.remove("hidden", "is-running", "is-success", "is-failed");
  const iconMap = {
    running: "...",
    success: "✓",
    failed: "X",
  };
  if (stateKey === "running") {
    elements.loadPlcStatus.classList.add("is-running");
  } else if (stateKey === "success") {
    elements.loadPlcStatus.classList.add("is-success");
  } else if (stateKey === "failed") {
    elements.loadPlcStatus.classList.add("is-failed");
  } else {
    elements.loadPlcStatus.classList.add("hidden");
  }
  if (elements.loadPlcStatusIcon) {
    elements.loadPlcStatusIcon.textContent = iconMap[stateKey] || "...";
  }
  if (elements.loadPlcStatusTitle) {
    elements.loadPlcStatusTitle.textContent = title || "";
  }
  if (elements.loadPlcStatusText) {
    elements.loadPlcStatusText.textContent = text || "";
  }
}

function renderInitialGripperTypePanels() {
  const host = document.getElementById("gripperTypePanels");
  if (!host) {
    return;
  }
  host.innerHTML = getAllGripperFamilies()
    .map((family, index) => {
      const hiddenClass = index === 0 ? "" : " hidden";
      const fields = (family.fields || [])
        .map((field) => {
          const minAttr = field.min !== undefined ? ` min="${field.min}"` : "";
          const stepAttr = field.step !== undefined ? ` step="${field.step}"` : "";
          const valueAttr = field.value !== undefined ? ` value="${field.value}"` : "";
          return `
            <label>
              <span>${field.label}</span>
              <input id="${field.id}" data-lockable="true" type="${field.type || "number"}"${minAttr}${stepAttr}${valueAttr} />
            </label>
          `;
        })
        .join("");
      return `
        <div class="group-card gripper-type-panel${hiddenClass}" id="${family.panelId}">
          <div class="group-title">${family.panelTitle || family.label}</div>
          <div class="form-grid">
            ${fields}
          </div>
        </div>
      `;
    })
    .join("");
}

renderInitialGripperTypePanels();

const state = {
  patterns: [],
  selectedPatternId: null,
  placements: [],
  cycleTargets: [],
  overviewPatterns: [],
  overviewPatternId: null,
  overviewPlacements: [],
  overviewCycleTargets: [],
  selectedTargetIndex: 0,
  selectedRecipeCycleIndex: 0,
  activeTab: "overview",
  settingsUnlocked: false,
  recipes: [],
  selectedRecipeId: "",
  overviewRecipeId: "",
  overviewRobotAssignment: "",
  overviewPickSource: "",
  overviewPalletFrame: "",
  activeGripperToolType: "vacuum",
  selectedEngineId: DEFAULT_PATTERN_ENGINE_ID,
  selectedLabelEngineId: DEFAULT_LABEL_ENGINE_ID,
  customPatternTool: "select",
  selectedManualLayer: "A",
  selectedManualRowId: 1,
  selectedManualRowIds: [1],
  customLayerLayout: [],
  customAlternateLayerLayout: [],
  manualRowPickOverrides: {},
  customAlternateLayers: true,
  customOddLayer: false,
  customPickOverlayEnabled: true,
  systemRobotControllers: [],
  customDrag: {
    active: false,
    rowId: null,
    startWorld: null,
    original: [],
  },
  camera: {
    yaw: -0.6,
    pitch: 0.52,
    zoom: 0.72,
    panX: 0,
    panY: 10,
  },
  pointer: {
    dragging: false,
    panning: false,
    lastX: 0,
    lastY: 0,
  },
  interlayerSelections: [],
  systemConfigTab: "general",
  systemUsers: [],
  sessionUserId: "",
  autoLogoutTimerId: null,
  selectedDirectoryUserId: "",
  userEditorMode: "create",
  editingUserId: "",
  editingRobotControllerName: "",
  systemBackupLog: [],
  systemEdgeConnections: [],
  systemInstalledGrippers: [],
  edgeConnectionEditorMode: "create",
  editingEdgeConnectionId: "",
  lastImportedGripperProfileName: "",
  lastImportedGripperStatus: "No imported gripper profile loaded.",
  runtimeGripperAssets: [],
  hostGripperCatalog: null,
  gripperOverrideCanonicalizationTokens: {},
  selectedGripperAssetId: "",
  selectedInstalledGripperId: "",
  selectedGripperSceneNodeName: "",
  selectedGripperSceneNodeNames: [],
  selectedGripperMovingGroupId: "",
  gripperTreeExpandedNodeNames: [],
  gripperTreeContextNodeName: "",
  gripperTreeContextGroupId: "",
  gripperTreeContextMode: "",
  gripperTreeDragNodeNames: [],
  gripperAssetSemanticOverrides: {},
  gripperMotionPreviewPreset: "home",
  gripperMotionPreviewRatio: 0,
  gripperSandboxAnimationFrameId: 0,
  gripperSandbox: {
    recipeId: "",
    productTypeId: "carton",
    payloadMode: "single",
    loaded: false,
    supportWithdrawn: false,
    falling: false,
    payloadCenterZ: null,
    velocityZ: 0,
    lastTickMs: 0,
    contactState: "empty",
    retentionMode: "unclassified",
    boundaryFit: null,
    boundaryKey: "",
    boundarySummary: "-",
    layoutSummary: "-",
  },
  hostPatternCache: {},
  hostPatternRequests: {},
  hostPatternFailures: {},
  hostPlanCache: {},
  hostPlanRequests: {},
  hostPlanFailures: {},
  hostGripperTransferCache: {},
  hostGripperTransferRequests: {},
  hostGripperTransferFailures: {},
  overviewCellLayoutHitRegions: [],
  mobileSidebarOpen: false,
};

globalThis.__CPAL_RUNTIME_STATE__ = state;

const elements = {
  palletPreset: document.getElementById("palletPreset"),
  productType: document.getElementById("productType"),
  boxLength: document.getElementById("boxLength"),
  boxWidth: document.getElementById("boxWidth"),
  boxHeight: document.getElementById("boxHeight"),
  maxLayers: document.getElementById("maxLayers"),
  boxMargin: document.getElementById("boxMargin"),
  layerCompressionRatio: document.getElementById("layerCompressionRatio"),
  palletOverhang: document.getElementById("palletOverhang"),
  interlayerEnabled: document.getElementById("interlayerEnabled"),
  interlayerThickness: document.getElementById("interlayerThickness"),
  interlayerPanel: document.getElementById("interlayerPanel"),
  offsetX: document.getElementById("offsetX"),
  offsetY: document.getElementById("offsetY"),
  gripMode: document.getElementById("gripMode"),
  recipeInstalledGripperSelect: document.getElementById("recipeInstalledGripperSelect"),
  approachHeight: document.getElementById("approachHeight"),
  boxesPerPick: document.getElementById("boxesPerPick"),
  gripperLength: document.getElementById("gripperLength"),
  gripperOverhang: document.getElementById("gripperOverhang"),
  gripMin: document.getElementById("gripMin"),
  gripMax: document.getElementById("gripMax"),
  gripOpen: document.getElementById("gripOpen"),
  gripClose: document.getElementById("gripClose"),
  vacuumPadLength: document.getElementById("vacuumPadLength"),
  vacuumPadWidth: document.getElementById("vacuumPadWidth"),
  toolOriginX: document.getElementById("toolOriginX"),
  toolOriginY: document.getElementById("toolOriginY"),
  toolOriginZ: document.getElementById("toolOriginZ"),
  pickX: document.getElementById("pickX"),
  pickY: document.getElementById("pickY"),
  pickZ: document.getElementById("pickZ"),
  pickRz: document.getElementById("pickRz"),
  patternEngineSelect: document.getElementById("patternEngineSelect"),
  customPatternPanel: document.getElementById("customPatternPanel"),
  customPatternCanvas: document.getElementById("customPatternCanvas"),
  clearCustomPatternBtn: document.getElementById("clearCustomPatternBtn"),
  autoDetectRowsBtn: document.getElementById("autoDetectRowsBtn"),
  customPatternHint: document.getElementById("customPatternHint"),
  manualLayerSelect: document.getElementById("manualLayerSelect"),
  manualLayerSelectWrapper: document.getElementById("manualLayerSelectWrapper"),
  manualGroupOutput: document.getElementById("manualGroupOutput"),
  manualPickQtyOutput: document.getElementById("manualPickQtyOutput"),
  manualRowSelect: document.getElementById("manualRowSelect"),
  manualRowPickQty: document.getElementById("manualRowPickQty"),
  customAlternateLayers: document.getElementById("customAlternateLayers"),
  customOddLayer: document.getElementById("customOddLayer"),
  customPickOverlayToggle: document.getElementById("customPickOverlayToggle"),
  offsetGroupToolBtn: document.getElementById("offsetGroupToolBtn"),
  customOffsetControl: document.getElementById("customOffsetControl"),
  manualRowUpBtn: document.getElementById("manualRowUpBtn"),
  manualRowLeftBtn: document.getElementById("manualRowLeftBtn"),
  manualRowRightBtn: document.getElementById("manualRowRightBtn"),
  manualRowDownBtn: document.getElementById("manualRowDownBtn"),
  customToolButtons: Array.from(document.querySelectorAll("[data-custom-tool]")),
  patternCards: document.getElementById("patternCards"),
  targetsTable: document.getElementById("targetsTable"),
  targetIndex: document.getElementById("targetIndex"),
  recipeCycleIndex: document.getElementById("recipeCycleIndex"),
  summaryStats: document.getElementById("summaryStats"),
  recipeName: document.getElementById("recipeName"),
  recipeSelect: document.getElementById("recipeSelect"),
  overviewRecipeSelect: document.getElementById("overviewRecipeSelect"),
  overviewRobotAssignment: document.getElementById("overviewRobotAssignment"),
  overviewPickSource: document.getElementById("overviewPickSource"),
  overviewPalletFrame: document.getElementById("overviewPalletFrame"),
  loadRecipeToRobotBtn: document.getElementById("loadRecipeToRobotBtn"),
  saveRecipeBtn: document.getElementById("saveRecipeBtn"),
  newRecipeBtn: document.getElementById("newRecipeBtn"),
  deleteRecipeBtn: document.getElementById("deleteRecipeBtn"),
  activeRecipeBanner: document.getElementById("activeRecipeBanner"),
  overviewInfo: document.getElementById("overviewInfo"),
  poseOutput: document.getElementById("poseOutput"),
  releaseOutput: document.getElementById("releaseOutput"),
  recipeDebugWorkspace: document.getElementById("recipeDebugWorkspace"),
  recipeDebugScenePanel: document.getElementById("recipeDebugScenePanel"),
  sceneCanvas: document.getElementById("sceneCanvas"),
  overviewCellLayoutCanvas: document.getElementById("overviewCellLayoutCanvas"),
  recipeSceneCanvas: document.getElementById("recipeSceneCanvas"),
  recipeMetadataPanel: document.getElementById("recipeMetadataPanel"),
  recipeMetadataEngineInfo: document.getElementById("recipeMetadataEngineInfo"),
  recipePalletMetadataFields: document.getElementById("recipePalletMetadataFields"),
  gripperCanvas: document.getElementById("gripperCanvas"),
  gripperInfo: document.getElementById("gripperInfo"),
  gripperTypeSelect: document.getElementById("gripperTypeSelect"),
  gripperPhysicsEngineSelect: document.getElementById("gripperPhysicsEngineSelect"),
  gripperEditorCanvas: document.getElementById("gripperEditorCanvas"),
  gripperEditorInfo: document.getElementById("gripperEditorInfo"),
  gripperSandboxRecipeSelect: document.getElementById("gripperSandboxRecipeSelect"),
  gripperSandboxProductType: document.getElementById("gripperSandboxProductType"),
  gripperSandboxPayloadMode: document.getElementById("gripperSandboxPayloadMode"),
  gripperSandboxLoadBtn: document.getElementById("gripperSandboxLoadBtn"),
  gripperSandboxWithdrawBtn: document.getElementById("gripperSandboxWithdrawBtn"),
  gripperSandboxResetBtn: document.getElementById("gripperSandboxResetBtn"),
  gripperSandboxInfo: document.getElementById("gripperSandboxInfo"),
  gripperEditorSidebarInfo: document.getElementById("gripperEditorSidebarInfo"),
  gripperSidebarToolType: document.getElementById("gripperSidebarToolType"),
  exportGripperBtn: document.getElementById("exportGripperBtn"),
  createGripperModuleBtn: document.getElementById("createGripperModuleBtn"),
  importGripperBtn: document.getElementById("importGripperBtn"),
  importGripperInput: document.getElementById("importGripperInput"),
  systemInstalledGripperSelect: document.getElementById("systemInstalledGripperSelect"),
  systemInstalledGripperName: document.getElementById("systemInstalledGripperName"),
  addInstalledGripperBtn: document.getElementById("addInstalledGripperBtn"),
  removeInstalledGripperBtn: document.getElementById("removeInstalledGripperBtn"),
  gripperImportStatus: document.getElementById("gripperImportStatus"),
  gripperAssetSelect: document.getElementById("gripperAssetSelect"),
  gripperAssetInfo: document.getElementById("gripperAssetInfo"),
  gripperSemanticSelectionInfo: document.getElementById("gripperSemanticSelectionInfo"),
  gripperSemanticContactMode: document.getElementById("gripperSemanticContactMode"),
  gripperSemanticAttachDirection: document.getElementById("gripperSemanticAttachDirection"),
  gripperSemanticGroupId: document.getElementById("gripperSemanticGroupId"),
  gripperSemanticMovingRole: document.getElementById("gripperSemanticMovingRole"),
  gripperSemanticMotionAxis: document.getElementById("gripperSemanticMotionAxis"),
  gripperSemanticActuationMode: document.getElementById("gripperSemanticActuationMode"),
  gripperSemanticMotionDirection: document.getElementById("gripperSemanticMotionDirection"),
  gripperSemanticClosedPositionRow: document.getElementById("gripperSemanticClosedPositionRow"),
  gripperSemanticClosedPosition: document.getElementById("gripperSemanticClosedPosition"),
  gripperSemanticOpenPositionRow: document.getElementById("gripperSemanticOpenPositionRow"),
  gripperSemanticOpenPosition: document.getElementById("gripperSemanticOpenPosition"),
  gripperSemanticServoMinRow: document.getElementById("gripperSemanticServoMinRow"),
  gripperSemanticServoMin: document.getElementById("gripperSemanticServoMin"),
  gripperSemanticServoMaxRow: document.getElementById("gripperSemanticServoMaxRow"),
  gripperSemanticServoMax: document.getElementById("gripperSemanticServoMax"),
  gripperSemanticServoHomeRow: document.getElementById("gripperSemanticServoHomeRow"),
  gripperSemanticServoHome: document.getElementById("gripperSemanticServoHome"),
  gripperSemanticServoAttachRow: document.getElementById("gripperSemanticServoAttachRow"),
  gripperSemanticServoAttach: document.getElementById("gripperSemanticServoAttach"),
  gripperTransferUsableWidth: document.getElementById("gripperTransferUsableWidth"),
  gripperTransferUsableDepth: document.getElementById("gripperTransferUsableDepth"),
  gripperTransferUsableHeight: document.getElementById("gripperTransferUsableHeight"),
  gripperTransferPayloadOffsetZ: document.getElementById("gripperTransferPayloadOffsetZ"),
  gripperTransferPickIngress: document.getElementById("gripperTransferPickIngress"),
  gripperTransferPlaceEgress: document.getElementById("gripperTransferPlaceEgress"),
  gripperTransferSupportReference: document.getElementById("gripperTransferSupportReference"),
  gripperTransferStopReference: document.getElementById("gripperTransferStopReference"),
  gripperTransferPickOrientation: document.getElementById("gripperTransferPickOrientation"),
  gripperTransferPlaceOrientation: document.getElementById("gripperTransferPlaceOrientation"),
  gripperTransferPlaceMotion: document.getElementById("gripperTransferPlaceMotion"),
  gripperSetFrameBtn: document.getElementById("gripperSetFrameBtn"),
  gripperSetTcpBtn: document.getElementById("gripperSetTcpBtn"),
  gripperToggleForkBtn: document.getElementById("gripperToggleForkBtn"),
  gripperToggleSupportBtn: document.getElementById("gripperToggleSupportBtn"),
  gripperSetMovingBtn: document.getElementById("gripperSetMovingBtn"),
  gripperClearSemanticBtn: document.getElementById("gripperClearSemanticBtn"),
  gripperMotionPreviewSlider: document.getElementById("gripperMotionPreviewSlider"),
  gripperMotionHomeBtn: document.getElementById("gripperMotionHomeBtn"),
  gripperMotionAttachBtn: document.getElementById("gripperMotionAttachBtn"),
  gripperMotionOpenBtn: document.getElementById("gripperMotionOpenBtn"),
  gripperSemanticSummary: document.getElementById("gripperSemanticSummary"),
  gripperObjectTree: document.getElementById("gripperObjectTree"),
  gripperMovingGroups: document.getElementById("gripperMovingGroups"),
  gripperTreeContextMenu: document.getElementById("gripperTreeContextMenu"),
  systemSidebarInfo: document.getElementById("systemSidebarInfo"),
  systemSidebarRobotTarget: document.getElementById("systemSidebarRobotTarget"),
  systemSidebarUserRole: document.getElementById("systemSidebarUserRole"),
  usersDirectory: document.getElementById("usersDirectory"),
  userOpenCreateBtn: document.getElementById("userOpenCreateBtn"),
  userCreateName: document.getElementById("userCreateName"),
  userCreateUsername: document.getElementById("userCreateUsername"),
  userCreateRole: document.getElementById("userCreateRole"),
  userCreateTenant: document.getElementById("userCreateTenant"),
  userCreatePassword: document.getElementById("userCreatePassword"),
  userCreatePasswordConfirm: document.getElementById("userCreatePasswordConfirm"),
  userCreateBtn: document.getElementById("userCreateBtn"),
  edgeConnectionsDirectory: document.getElementById("edgeConnectionsDirectory"),
  edgeOpenCreateBtn: document.getElementById("edgeOpenCreateBtn"),
  edgeConnectionEditorModal: document.getElementById("edgeConnectionEditorModal"),
  edgeConnectionEditorBackdrop: document.getElementById("edgeConnectionEditorBackdrop"),
  edgeConnectionEditorCloseBtn: document.getElementById("edgeConnectionEditorCloseBtn"),
  edgeConnectionEditorTitle: document.getElementById("edgeConnectionEditorTitle"),
  edgeConnectionEditorError: document.getElementById("edgeConnectionEditorError"),
  edgeConnectionName: document.getElementById("edgeConnectionName"),
  edgeConnectionType: document.getElementById("edgeConnectionType"),
  edgeConnectionEndpoint: document.getElementById("edgeConnectionEndpoint"),
  edgeConnectionTarget: document.getElementById("edgeConnectionTarget"),
  edgeConnectionTargetLabel: document.getElementById("edgeConnectionTargetLabel"),
  edgeConnectionMode: document.getElementById("edgeConnectionMode"),
  edgeConnectionEnabled: document.getElementById("edgeConnectionEnabled"),
  edgeConnectionSaveBtn: document.getElementById("edgeConnectionSaveBtn"),
  edgeConnectionDeleteBtn: document.getElementById("edgeConnectionDeleteBtn"),
  robotControllerEditorModal: document.getElementById("robotControllerEditorModal"),
  robotControllerEditorBackdrop: document.getElementById("robotControllerEditorBackdrop"),
  robotControllerEditorCloseBtn: document.getElementById("robotControllerEditorCloseBtn"),
  robotControllerEditorTitle: document.getElementById("robotControllerEditorTitle"),
  robotControllerEditorError: document.getElementById("robotControllerEditorError"),
  robotControllerRobotName: document.getElementById("robotControllerRobotName"),
  robotControllerVendor: document.getElementById("robotControllerVendor"),
  robotControllerTarget: document.getElementById("robotControllerTarget"),
  robotControllerHost: document.getElementById("robotControllerHost"),
  robotControllerPort: document.getElementById("robotControllerPort"),
  robotControllerPostProcessor: document.getElementById("robotControllerPostProcessor"),
  robotControllerSaveBtn: document.getElementById("robotControllerSaveBtn"),
  gripperVacuumPanel: document.getElementById("gripperVacuumPanel"),
  gripperSideJawPanel: document.getElementById("gripperSideJawPanel"),
  gripperForkPanel: document.getElementById("gripperForkPanel"),
  gripperNailPanel: document.getElementById("gripperNailPanel"),
  toolWidth: document.getElementById("toolWidth"),
  toolDepth: document.getElementById("toolDepth"),
  toolFrameHeight: document.getElementById("toolFrameHeight"),
  toolContactZ: document.getElementById("toolContactZ"),
  vacuumPadRows: document.getElementById("vacuumPadRows"),
  vacuumPadCols: document.getElementById("vacuumPadCols"),
  vacuumPadSpacingX: document.getElementById("vacuumPadSpacingX"),
  vacuumPadSpacingY: document.getElementById("vacuumPadSpacingY"),
  jawDepth: document.getElementById("jawDepth"),
  jawHeight: document.getElementById("jawHeight"),
  jawPadWidth: document.getElementById("jawPadWidth"),
  jawInset: document.getElementById("jawInset"),
  forkCount: document.getElementById("forkCount"),
  forkLength: document.getElementById("forkLength"),
  forkWidth: document.getElementById("forkWidth"),
  forkSpacing: document.getElementById("forkSpacing"),
  bottomNailLength: document.getElementById("bottomNailLength"),
  bottomNailOffsetY: document.getElementById("bottomNailOffsetY"),
  bottomNailThickness: document.getElementById("bottomNailThickness"),
  supportLedge: document.getElementById("supportLedge"),
  systemUserName: document.getElementById("systemUserName"),
  systemUserRole: document.getElementById("systemUserRole"),
  systemAppMode: document.getElementById("systemAppMode"),
  systemAllowRobotWrite: document.getElementById("systemAllowRobotWrite"),
  systemDebugModeRow: document.getElementById("systemDebugModeRow"),
  systemDebugMode: document.getElementById("systemDebugMode"),
  systemAutoLogoutMinutes: document.getElementById("systemAutoLogoutMinutes"),
  systemLabelEngine: document.getElementById("systemLabelEngine"),
  systemCellName: document.getElementById("systemCellName"),
  systemOutboundFormat: document.getElementById("systemOutboundFormat"),
  systemPalletFrame: document.getElementById("systemPalletFrame"),
  systemPickFrame: document.getElementById("systemPickFrame"),
  systemEdgeNodeName: document.getElementById("systemEdgeNodeName"),
  systemGatewayMode: document.getElementById("systemGatewayMode"),
  systemEdgeBroker: document.getElementById("systemEdgeBroker"),
  systemEdgeSyncSeconds: document.getElementById("systemEdgeSyncSeconds"),
  systemAllowRemoteBackup: document.getElementById("systemAllowRemoteBackup"),
  systemDefaultTab: document.getElementById("systemDefaultTab"),
  systemUiDensity: document.getElementById("systemUiDensity"),
  systemUiTheme: document.getElementById("systemUiTheme"),
  systemUiLanguage: document.getElementById("systemUiLanguage"),
  systemShow3dOverlays: document.getElementById("systemShow3dOverlays"),
  systemRobotVendor: document.getElementById("systemRobotVendor"),
  systemRobotModel: document.getElementById("systemRobotModel"),
  systemControllerName: document.getElementById("systemControllerName"),
  systemRobotTarget: document.getElementById("systemRobotTarget"),
  systemRobotResources: document.getElementById("systemRobotResources"),
  systemRobotControllersDirectory: document.getElementById("systemRobotControllersDirectory"),
  systemRobotPostProcessor: document.getElementById("systemRobotPostProcessor"),
  systemRobotCoordinateSyntax: document.getElementById("systemRobotCoordinateSyntax"),
  systemRobotRecipePayload: document.getElementById("systemRobotRecipePayload"),
  systemRobotFileExtension: document.getElementById("systemRobotFileExtension"),
  systemProtocol: document.getElementById("systemProtocol"),
  systemRobotHost: document.getElementById("systemRobotHost"),
  systemRobotPort: document.getElementById("systemRobotPort"),
  systemRobotCellSaveBtn: document.getElementById("systemRobotCellSaveBtn"),
  systemConveyorTarget: document.getElementById("systemConveyorTarget"),
  systemPlcTarget: document.getElementById("systemPlcTarget"),
  systemPlcVendor: document.getElementById("systemPlcVendor"),
  systemPlcProtocol: document.getElementById("systemPlcProtocol"),
  systemPlcHost: document.getElementById("systemPlcHost"),
  systemPlcPort: document.getElementById("systemPlcPort"),
  systemPlcPostProcessor: document.getElementById("systemPlcPostProcessor"),
  systemPickResources: document.getElementById("systemPickResources"),
  systemPalletResources: document.getElementById("systemPalletResources"),
  systemCellLayoutCanvas: document.getElementById("systemCellLayoutCanvas"),
  systemConfigInfo: document.getElementById("systemConfigInfo"),
  systemBackupLog: document.getElementById("systemBackupLog"),
  exportConfigBtn: document.getElementById("exportConfigBtn"),
  importConfigBtn: document.getElementById("importConfigBtn"),
  importConfigInput: document.getElementById("importConfigInput"),
  systemTabButtons: Array.from(document.querySelectorAll(".system-tab-button")),
  systemTabPanels: Array.from(document.querySelectorAll(".system-tab-panel")),
  userLoginButton: document.getElementById("userLoginButton"),
  mobileSidebarToggle: document.getElementById("mobileSidebarToggle"),
  sidebarDrawerBackdrop: document.getElementById("sidebarDrawerBackdrop"),
  userLoginLabel: document.getElementById("userLoginLabel"),
  loginModal: document.getElementById("loginModal"),
  loginBackdrop: document.getElementById("loginBackdrop"),
  loginCloseBtn: document.getElementById("loginCloseBtn"),
  loginSubmitBtn: document.getElementById("loginSubmitBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  loginUsername: document.getElementById("loginUsername"),
  loginPassword: document.getElementById("loginPassword"),
  loginError: document.getElementById("loginError"),
  loadRecipeModal: document.getElementById("loadRecipeModal"),
  loadRecipeBackdrop: document.getElementById("loadRecipeBackdrop"),
  loadRecipeCloseBtn: document.getElementById("loadRecipeCloseBtn"),
  loadRecipeCancelBtn: document.getElementById("loadRecipeCancelBtn"),
  loadRecipeConfirmBtn: document.getElementById("loadRecipeConfirmBtn"),
  loadRecipeSummary: document.getElementById("loadRecipeSummary"),
  loadRecipeSnapshot: document.getElementById("loadRecipeSnapshot"),
  loadRecipePayloadPreview: document.getElementById("loadRecipePayloadPreview"),
  loadRecipeTerminalOutput: document.getElementById("loadRecipeTerminalOutput"),
  loadRecipeError: document.getElementById("loadRecipeError"),
  loadRecipeStatus: document.getElementById("loadRecipeStatus"),
  loadRecipeStatusIcon: document.getElementById("loadRecipeStatusIcon"),
  loadRecipeStatusTitle: document.getElementById("loadRecipeStatusTitle"),
  loadRecipeStatusText: document.getElementById("loadRecipeStatusText"),
  loadPlcSummary: document.getElementById("loadPlcSummary"),
  loadPlcNodeMapPreview: document.getElementById("loadPlcNodeMapPreview"),
  loadPlcStatus: document.getElementById("loadPlcStatus"),
  loadPlcStatusIcon: document.getElementById("loadPlcStatusIcon"),
  loadPlcStatusTitle: document.getElementById("loadPlcStatusTitle"),
  loadPlcStatusText: document.getElementById("loadPlcStatusText"),
  userEditorModal: document.getElementById("userEditorModal"),
  userEditorBackdrop: document.getElementById("userEditorBackdrop"),
  userEditorCloseBtn: document.getElementById("userEditorCloseBtn"),
  userEditorTitle: document.getElementById("userEditorTitle"),
  userEditorError: document.getElementById("userEditorError"),
  sessionUserName: document.getElementById("sessionUserName"),
  sessionUserRole: document.getElementById("sessionUserRole"),
  sessionLoggedIn: document.getElementById("sessionLoggedIn"),
  sessionLoginPassword: document.getElementById("sessionLoginPassword"),
  settingsUnlocked: document.getElementById("settingsUnlocked"),
  tabButtons: Array.from(document.querySelectorAll(".tab-button")),
  tabPanels: Array.from(document.querySelectorAll(".tab-panel")),
  sidebarPanels: Array.from(document.querySelectorAll(".sidebar-panel")),
  lockableInputs: Array.from(document.querySelectorAll("[data-lockable='true']")),
};

function buildDefaultSystemUsers() {
  return [
    {
      id: "user-admin-1",
      fullName: "Sysadmin",
      username: "Sysadmin",
      role: "admin",
      tenant: "Global",
      password: "condor",
      createdBy: "system",
    },
    {
      id: "user-engineer-1",
      fullName: "Engineer",
      username: "Engineer",
      role: "engineer",
      tenant: "Condor Engineering",
      password: "condor",
      createdBy: "user-admin-1",
    },
    {
      id: "user-tenant-1",
      fullName: "Tenant",
      username: "Tenant",
      role: "tenant",
      tenant: "Demo Tenant",
      password: "tenant",
      createdBy: "user-engineer-1",
    },
    {
      id: "user-operator-1",
      fullName: "Operator",
      username: "Operator",
      role: "operator",
      tenant: "Demo Tenant",
      password: "operator",
      createdBy: "user-tenant-1",
    },
  ];
}

function mergeDefaultEnterpriseUsers(users) {
  const defaults = buildDefaultSystemUsers();
  const normalized = Array.isArray(users) ? [...users] : [];

  defaults.forEach((defaultUser) => {
    const matchIndex = normalized.findIndex((user) => {
      const sameId = user.id === defaultUser.id;
      const sameRole = user.role === defaultUser.role;
      const sameUsername = String(user.username || "").toLowerCase() === defaultUser.username.toLowerCase();
      return sameId || sameUsername || (sameRole && (user.createdBy === "system" || String(user.id || "").startsWith("user-")));
    });

    if (matchIndex >= 0) {
      normalized[matchIndex] = {
        ...normalized[matchIndex],
        id: defaultUser.id,
        fullName: defaultUser.fullName,
        username: defaultUser.username,
        role: defaultUser.role,
        tenant: defaultUser.tenant,
        password: defaultUser.password,
        createdBy: defaultUser.createdBy,
      };
    } else {
      normalized.push({ ...defaultUser });
    }
  });

  return normalized;
}

function normalizeSystemUsers(users) {
  const fallback = buildDefaultSystemUsers();
  const list = Array.isArray(users) && users.length ? users : fallback;
  return mergeDefaultEnterpriseUsers(
    list.map((user, index) => ({
      id: user.id || `user-${index + 1}`,
      fullName: user.fullName || user.name || `User ${index + 1}`,
      username: user.username || `user${index + 1}`,
      role: USER_ROLE_META[user.role] ? user.role : "operator",
      tenant: user.tenant || (user.role === "admin" ? "Global" : "Unassigned"),
      password: user.password || "",
      createdBy: user.createdBy || "system",
    })),
  );
}

function ensureSystemUsersState() {
  state.systemUsers = normalizeSystemUsers(state.systemUsers);
  if (!state.selectedDirectoryUserId || !state.systemUsers.some((user) => user.id === state.selectedDirectoryUserId)) {
    state.selectedDirectoryUserId = state.systemUsers[0]?.id || "";
  }
  if (state.sessionUserId && !state.systemUsers.some((user) => user.id === state.sessionUserId)) {
    state.sessionUserId = "";
  }
}

function buildDefaultEdgeConnections() {
  return [
    {
      id: "edge-1",
      name: "Primary MQTT Broker",
      type: "mqtt",
      endpoint: "mqtt://127.0.0.1:1883",
      target: "condor/palletizing/config",
      mode: "publish",
      enabled: true,
    },
  ];
}

function normalizeEdgeConnections(connections, fallbackBroker) {
  const list = Array.isArray(connections) && connections.length ? connections : buildDefaultEdgeConnections();
  const normalized = list.map((connection, index) => ({
    id: connection.id || `edge-${index + 1}`,
    name: connection.name || `Edge ${index + 1}`,
    type: ["mqtt", "opcua", "http"].includes(connection.type) ? connection.type : "mqtt",
    endpoint: connection.endpoint || (index === 0 && fallbackBroker ? fallbackBroker : ""),
    target: connection.target || "",
    mode: connection.mode || (connection.type === "http" ? "POST" : connection.type === "opcua" ? "write" : "publish"),
    enabled: connection.enabled !== false,
  }));
  if (!normalized.length && fallbackBroker) {
    normalized.push({
      id: "edge-1",
      name: "Primary MQTT Broker",
      type: "mqtt",
      endpoint: fallbackBroker,
      target: "condor/palletizing/config",
      mode: "publish",
      enabled: true,
    });
  }
  return normalized;
}

function getUserRoleLabel(role) {
  return USER_ROLE_META[role]?.label || "User";
}

function getUserScopeLabel(role) {
  return USER_ROLE_META[role]?.scope || "Scope";
}

function parseResourceList(value, fallback = []) {
  const items = String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items : fallback;
}

function parsePositionResources(value, fallback = []) {
  const lines = String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed = lines
    .map((line, index) => {
      const [name, x, y, z, rx, ry, rz] = line.split(",").map((part) => part?.trim());
      if (!name) {
        return null;
      }
      return {
        id: `${name}-${index + 1}`,
        name,
        x: Number(x) || 0,
        y: Number(y) || 0,
        z: Number(z) || 0,
        rx: Number(rx) || 0,
        ry: Number(ry) || 0,
        rz: Number(rz) || 0,
      };
    })
    .filter(Boolean);

  return parsed.length ? parsed : fallback;
}

function buildRobotControllerDefaults(source = {}) {
  return {
    vendor: source.systemRobotVendor || ROBOT_CONFIG_DEFAULTS.vendor,
    model: source.systemRobotModel || ROBOT_CONFIG_DEFAULTS.model,
    target: source.systemRobotTarget || ROBOT_CONFIG_DEFAULTS.target,
    host: source.systemRobotHost || ROBOT_CONFIG_DEFAULTS.host,
    port: String(source.systemRobotPort ?? ROBOT_CONFIG_DEFAULTS.port),
    postProcessor: source.systemRobotPostProcessor || ROBOT_CONFIG_DEFAULTS.postProcessor,
  };
}

function normalizeRobotControllerConfigs(resources, controllers = [], defaults = {}) {
  const rows = Array.isArray(controllers) ? controllers : [];
  const byName = new Map(
    rows
      .filter((row) => row && typeof row.robotName === "string" && row.robotName.trim())
      .map((row) => [row.robotName.trim(), row]),
  );

  return (resources || []).map((resource, index) => {
    const existing = byName.get(resource.name) || rows[index] || {};
    const vendor = existing.vendor || defaults.vendor || "kawasaki";
    const fallbackProfile = ROBOT_POST_PROCESSOR_PROFILES[vendor] || ROBOT_POST_PROCESSOR_PROFILES.kawasaki;
    return {
      robotName: resource.name,
      vendor,
      model: existing.model || defaults.model || "",
      target: existing.target || ((resources || []).length > 1 ? resource.name : defaults.target || resource.name),
      host: existing.host || defaults.host || "",
      port: String(existing.port ?? defaults.port ?? ""),
      postProcessor: existing.postProcessor || defaults.postProcessor || fallbackProfile?.postProcessor || "auto",
    };
  });
}

function getActiveRobotController(controllers = [], preferredRobotName = "") {
  const list = Array.isArray(controllers) ? controllers : [];
  return list.find((row) => row.robotName === preferredRobotName) || list[0] || null;
}

function syncRobotGlobalsFromController(controller, defaults = {}) {
  const resolved = controller || null;
  const nextTarget = resolved?.target || defaults.target || ROBOT_CONFIG_DEFAULTS.target;
  const nextHost = resolved?.host || defaults.host || ROBOT_CONFIG_DEFAULTS.host;
  const nextPort = String(resolved?.port ?? defaults.port ?? ROBOT_CONFIG_DEFAULTS.port);
  const nextVendor = resolved?.vendor || defaults.vendor || ROBOT_CONFIG_DEFAULTS.vendor;
  const nextPost = resolved?.postProcessor || defaults.postProcessor || ROBOT_CONFIG_DEFAULTS.postProcessor;

  if (elements.systemRobotTarget) {
    elements.systemRobotTarget.value = nextTarget;
  }
  if (elements.systemRobotHost) {
    elements.systemRobotHost.value = nextHost;
  }
  if (elements.systemRobotPort) {
    elements.systemRobotPort.value = nextPort;
  }
  if (elements.systemRobotPostProcessor) {
    elements.systemRobotPostProcessor.value = nextPost;
  }
  if (elements.systemRobotVendor) {
    elements.systemRobotVendor.value = nextVendor;
  }
}

function readRobotControllerConfigsFromTable(resources, defaults, fallbackControllers = []) {
  const rows = Array.from(elements.systemRobotControllersBody?.querySelectorAll("[data-robot-controller-row]") || []);
  if (!rows.length) {
    return normalizeRobotControllerConfigs(resources, fallbackControllers, defaults);
  }
  return normalizeRobotControllerConfigs(
    resources,
    rows.map((row) => ({
      robotName: row.dataset.robotName || "",
      vendor: row.querySelector('[data-field="vendor"]')?.value || defaults.vendor,
      target: row.querySelector('[data-field="target"]')?.value?.trim() || "",
      host: row.querySelector('[data-field="host"]')?.value?.trim() || "",
      port: row.querySelector('[data-field="port"]')?.value?.trim() || "",
      postProcessor: row.querySelector('[data-field="postProcessor"]')?.value || defaults.postProcessor,
    })),
    defaults,
  );
}

function resolveRobotControllerConfig(config) {
  const defaults = buildRobotControllerDefaults(config);
  const controllers = normalizeRobotControllerConfigs(config.systemRobotResources || [], config.systemRobotControllers, defaults);
  const activeController =
    controllers.find((row) => row.robotName === (config.overviewRobotAssignment || "")) || controllers[0] || null;
  if (!activeController) {
    return { ...config, systemRobotControllers: controllers };
  }
  return {
    ...config,
    systemRobotControllers: controllers,
    systemRobotVendor: activeController.vendor || config.systemRobotVendor,
    systemRobotModel: activeController.model || config.systemRobotModel,
    systemRobotTarget: activeController.target || config.systemRobotTarget,
    systemProtocol: config.systemProtocol || "tcp",
    systemRobotHost: activeController.host || config.systemRobotHost,
    systemRobotPort: Math.max(1, Math.floor(Number(activeController.port) || Number(config.systemRobotPort) || 1)),
    systemRobotPostProcessor: activeController.postProcessor || config.systemRobotPostProcessor,
  };
}

function renderRobotControllersDirectory(config) {
  if (!elements.systemRobotControllersDirectory) {
    return;
  }
  const defaults = buildRobotControllerDefaults(config);
  const controllers = normalizeRobotControllerConfigs(config.systemRobotResources || [], config.systemRobotControllers, defaults);
  state.systemRobotControllers = controllers.map((row) => ({ ...row }));
  const canEditSystem = canEditSystemConfiguration() && state.settingsUnlocked;
  elements.systemRobotControllersDirectory.innerHTML = controllers
    .map(
      (row) => `
        <tr>
          <td><strong>${escapeHtml(row.robotName)}</strong></td>
          <td>${escapeHtml((ROBOT_VENDOR_OPTIONS.find((option) => option.value === row.vendor)?.label) || row.vendor)}</td>
          <td>${escapeHtml(row.target || "-")}</td>
          <td>${escapeHtml(row.host || "-")}:${escapeHtml(row.port || "-")}</td>
          <td>${escapeHtml(row.postProcessor || "-")}</td>
          <td><button type="button" class="row-icon-button" data-edit-robot-name="${escapeHtml(row.robotName)}" aria-label="Edit robot controller" ${canEditSystem ? "" : "disabled"}>Edit</button></td>
        </tr>
      `,
    )
    .join("");
}

function getRoleRank(role) {
  switch (role) {
    case "admin":
      return 4;
    case "engineer":
      return 3;
    case "tenant":
      return 2;
    case "operator":
      return 1;
    default:
      return 0;
  }
}

function getUserById(userId) {
  return state.systemUsers.find((user) => user.id === userId) || null;
}

function getCurrentSessionUser() {
  if (!state.sessionUserId) {
    return null;
  }
  return getUserById(state.sessionUserId);
}

function getCurrentAuthorityRole() {
  const sessionUser = getCurrentSessionUser();
  if (sessionUser && elements.sessionLoggedIn?.checked) {
    return sessionUser.role;
  }
  return "guest";
}

function canEditUser(targetUser) {
  const actor = getCurrentSessionUser();
  if (!actor || !targetUser) {
    return false;
  }
  if (actor.id === targetUser.id) {
    return true;
  }
  return getRoleRank(actor.role) > getRoleRank(targetUser.role);
}

function getCreatableRoles(authorityRole) {
  return USER_ROLE_META[authorityRole]?.creates || [];
}

function canCreateUsers(authorityRole) {
  return getCreatableRoles(authorityRole).length > 0;
}

function getSelectedDirectoryUser() {
  return getUserById(state.selectedDirectoryUserId) || state.systemUsers[0] || null;
}

function syncLegacyUserFields() {
  const sessionUser = getCurrentSessionUser();
  if (elements.systemUserName) {
    elements.systemUserName.value = sessionUser?.fullName || "Guest";
  }
  if (elements.systemUserRole) {
    elements.systemUserRole.value = sessionUser?.role || "guest";
  }
  if (elements.sessionUserName) {
    elements.sessionUserName.value = sessionUser?.fullName || "Guest";
  }
  if (elements.sessionUserRole) {
    elements.sessionUserRole.value = sessionUser?.role || "guest";
  }
  if (elements.sessionLoggedIn) {
    elements.sessionLoggedIn.checked = Boolean(sessionUser);
  }
  if (elements.sessionLoginPassword) {
    elements.sessionLoginPassword.value = sessionUser?.password || "";
  }
}

function saveBrowserSession() {
  try {
    const payload = {
      sessionUserId: state.sessionUserId || "",
    };
    sessionStorage.setItem("cpal-browser-session", JSON.stringify(payload));
  } catch (error) {
  }
}

function loadBrowserSession() {
  try {
    const raw = sessionStorage.getItem("cpal-browser-session");
    if (!raw) {
      return;
    }
    const payload = JSON.parse(raw);
    state.sessionUserId = typeof payload?.sessionUserId === "string" ? payload.sessionUserId : "";
  } catch (error) {
  }
}

function syncMobileSidebar() {
  const isMobileLayout = window.innerWidth <= 1180;
  document.body.classList.toggle("mobile-sidebar-open", isMobileLayout && state.mobileSidebarOpen);
  elements.mobileSidebarToggle?.setAttribute("aria-expanded", String(isMobileLayout && state.mobileSidebarOpen));
  if (!isMobileLayout && state.mobileSidebarOpen) {
    state.mobileSidebarOpen = false;
    document.body.classList.remove("mobile-sidebar-open");
  }
}

function closeMobileSidebar() {
  if (!state.mobileSidebarOpen) {
    return;
  }
  state.mobileSidebarOpen = false;
  syncMobileSidebar();
}

function getInputs() {
  ensureSystemUsersState();
  const sessionUser = getCurrentSessionUser();
  const activeRecipe = getActiveRecipe();
  const selectedInstalledGripperId =
    elements.recipeInstalledGripperSelect?.value ||
    activeRecipe?.settings?.installedGripperId ||
    state.selectedInstalledGripperId ||
    "";
  const selectedInstalledGripper =
    getInstalledGripperById(selectedInstalledGripperId) ||
    getInstalledGripperById(state.selectedInstalledGripperId) ||
    state.systemInstalledGrippers?.[0] ||
    null;
  const activeGripperToolType =
    selectedInstalledGripper?.family ||
    state.activeGripperToolType ||
    elements.gripperTypeSelect?.value ||
    "vacuum";
  const installedGripperSettings = selectedInstalledGripper?.settings || {};
  const gripperDefaults = getGripperDefaults(activeGripperToolType);
  const selectedPreset = PALLET_PRESETS[elements.palletPreset.value] || PALLET_PRESETS["1200x800x150"];
  const productType = getProductType(elements.productType?.value || "carton");
  const robotResources = parsePositionResources(elements.systemRobotResources?.value, [
    { id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 },
  ]);
  const pickResources = parsePositionResources(elements.systemPickResources?.value, [
    { id: "PICK_1-1", name: "PICK_1", x: -1800, y: 1200 },
    { id: "PICK_2-2", name: "PICK_2", x: -1800, y: 0 },
    { id: "PICK_3-3", name: "PICK_3", x: -1800, y: -1200 },
  ]);
  const palletResources = parsePositionResources(elements.systemPalletResources?.value, [
    { id: "PALLET_A-1", name: "PALLET_A", x: 1800, y: 900 },
    { id: "PALLET_B-2", name: "PALLET_B", x: 1800, y: -900 },
  ]);
  const robotControllerDefaults = buildRobotControllerDefaults();
  const robotControllers = normalizeRobotControllerConfigs(robotResources, state.systemRobotControllers, robotControllerDefaults);
  state.systemRobotControllers = robotControllers.map((row) => ({ ...row }));
  const activeRobotName = elements.overviewRobotAssignment?.value || state.overviewRobotAssignment || robotResources[0]?.name || "";
  const activeRobotController = getActiveRobotController(robotControllers, activeRobotName);
  syncRobotGlobalsFromController(activeRobotController, robotControllerDefaults);

  return {
    palletLength: selectedPreset.length,
    palletWidth: selectedPreset.width,
    palletHeight: selectedPreset.height,
    productTypeId: productType.id,
    productShape: productType.shape,
    productDiameterMm: productType.diameterMm,
    boxLength: readNumber(elements.boxLength, 400),
    boxWidth: readNumber(elements.boxWidth, 250),
    boxHeight: readNumber(elements.boxHeight, 220),
    maxLayers: Math.max(1, Math.floor(readNumber(elements.maxLayers, 4))),
    boxMargin: Math.max(0, readNumber(elements.boxMargin, 8)),
    layerCompressionRatio: clamp(readNumber(elements.layerCompressionRatio, 0), 0, 20),
    palletOverhang: Math.max(0, readNumber(elements.palletOverhang, 0)),
    patternEngineId: elements.patternEngineSelect.value || state.selectedEngineId || DEFAULT_PATTERN_ENGINE_ID,
    interlayerEnabled: elements.interlayerEnabled.checked,
    interlayerThickness: readNumber(elements.interlayerThickness, 0),
    interlayerSelections: normalizeInterlayerSelections(Math.max(1, Math.floor(readNumber(elements.maxLayers, 4))), elements.interlayerEnabled.checked),
    offsetX: readNumber(elements.offsetX, 0),
    offsetY: readNumber(elements.offsetY, 0),
    gripMode: elements.gripMode.value,
    approachHeight: readNumber(elements.approachHeight, 120),
    boxesPerPick: Math.max(1, Math.floor(readNumber(elements.boxesPerPick, 1))),
    gripperLength: Number(installedGripperSettings.gripperLength ?? elements.gripperLength?.value) || 900,
    gripperOverhang: clamp(Number(installedGripperSettings.gripperOverhang ?? elements.gripperOverhang?.value) || 5, 0, 25),
    gripperToolType: activeGripperToolType,
    installedGripperId: selectedInstalledGripper?.id || "",
    gripperAssetId: selectedInstalledGripper?.assetId || elements.gripperAssetSelect?.value || state.selectedGripperAssetId || "",
    gripperPhysicsEngineId:
      selectedInstalledGripper?.physicsEngineId ||
      getGripperAssetById(selectedInstalledGripper?.assetId || "", state.runtimeGripperAssets || [])?.engine ||
      activeGripperToolType,
    toolWidth: Number(installedGripperSettings.toolWidth ?? elements.toolWidth?.value) || gripperDefaults.toolWidth,
    toolDepth: Number(installedGripperSettings.toolDepth ?? elements.toolDepth?.value) || gripperDefaults.toolDepth,
    toolFrameHeight: Number(installedGripperSettings.toolFrameHeight ?? elements.toolFrameHeight?.value) || gripperDefaults.toolFrameHeight,
    toolContactZ: Number(installedGripperSettings.toolContactZ ?? elements.toolContactZ?.value) || gripperDefaults.toolContactZ,
    vacuumPadRows: Math.max(1, Math.floor(Number(installedGripperSettings.vacuumPadRows ?? elements.vacuumPadRows?.value) || gripperDefaults.vacuumPadRows)),
    vacuumPadCols: Math.max(1, Math.floor(Number(installedGripperSettings.vacuumPadCols ?? elements.vacuumPadCols?.value) || gripperDefaults.vacuumPadCols)),
    vacuumPadSpacingX: Math.max(0, Number(installedGripperSettings.vacuumPadSpacingX ?? elements.vacuumPadSpacingX?.value) || gripperDefaults.vacuumPadSpacingX),
    vacuumPadSpacingY: Math.max(0, Number(installedGripperSettings.vacuumPadSpacingY ?? elements.vacuumPadSpacingY?.value) || gripperDefaults.vacuumPadSpacingY),
    jawDepth: Math.max(0, Number(installedGripperSettings.jawDepth ?? elements.jawDepth?.value) || gripperDefaults.jawDepth),
    jawHeight: Math.max(0, Number(installedGripperSettings.jawHeight ?? elements.jawHeight?.value) || gripperDefaults.jawHeight),
    jawPadWidth: Math.max(0, Number(installedGripperSettings.jawPadWidth ?? elements.jawPadWidth?.value) || gripperDefaults.jawPadWidth),
    jawInset: Math.max(0, Number(installedGripperSettings.jawInset ?? elements.jawInset?.value) || gripperDefaults.jawInset),
    forkCount: Math.max(1, Math.floor(Number(installedGripperSettings.forkCount ?? elements.forkCount?.value) || gripperDefaults.forkCount)),
    forkLength: Math.max(0, Number(installedGripperSettings.forkLength ?? elements.forkLength?.value) || gripperDefaults.forkLength),
    forkWidth: Math.max(0, Number(installedGripperSettings.forkWidth ?? elements.forkWidth?.value) || gripperDefaults.forkWidth),
    forkSpacing: Math.max(0, Number(installedGripperSettings.forkSpacing ?? elements.forkSpacing?.value) || gripperDefaults.forkSpacing),
    bottomNailLength: Math.max(0, Number(installedGripperSettings.bottomNailLength ?? elements.bottomNailLength?.value) || gripperDefaults.bottomNailLength),
    bottomNailOffsetY: Number(installedGripperSettings.bottomNailOffsetY ?? elements.bottomNailOffsetY?.value) || gripperDefaults.bottomNailOffsetY,
    bottomNailThickness: Math.max(0, Number(installedGripperSettings.bottomNailThickness ?? elements.bottomNailThickness?.value) || gripperDefaults.bottomNailThickness),
    supportLedge: Math.max(0, Number(installedGripperSettings.supportLedge ?? elements.supportLedge?.value) || gripperDefaults.supportLedge),
    systemUserName: sessionUser?.fullName || "Guest",
    systemUserRole: sessionUser?.role || "guest",
    sessionUserName: sessionUser?.fullName || "Guest",
    sessionUserRole: sessionUser?.role || "guest",
    sessionLoggedIn: Boolean(sessionUser),
    sessionLoginPassword: sessionUser?.password || "",
    systemUsers: state.systemUsers.map((user) => ({ ...user })),
    systemAppMode: elements.systemAppMode?.value || "engineering",
    systemAllowRobotWrite: Boolean(elements.systemAllowRobotWrite?.checked),
    systemDebugMode: Boolean(elements.systemDebugMode?.checked),
    systemAutoLogoutMinutes: Math.max(1, Math.floor(readNumber(elements.systemAutoLogoutMinutes, 15))),
    systemLabelEngine: elements.systemLabelEngine?.value || state.selectedLabelEngineId || DEFAULT_LABEL_ENGINE_ID,
    systemCellName: elements.systemCellName?.value?.trim() || "Palletizing Cell 01",
    systemOutboundFormat: elements.systemOutboundFormat?.value || "json",
    systemPalletFrame: elements.systemPalletFrame?.value?.trim() || "PALLET_FRAME",
    systemPickFrame: elements.systemPickFrame?.value?.trim() || "PICK_FRAME",
    systemPalletFrames: palletResources.map((resource) => resource.name),
    systemPickSources: pickResources.map((resource) => resource.name),
    systemRobotResourcesRaw: elements.systemRobotResources?.value?.trim() || "ROBOT_1,0,0,0,0,0,0",
    systemPickResourcesRaw:
      elements.systemPickResources?.value?.trim() || "PICK_1,-1800,1200,0,0,0,0\nPICK_2,-1800,0,0,0,0,0\nPICK_3,-1800,-1200,0,0,0,0",
    systemPalletResourcesRaw:
      elements.systemPalletResources?.value?.trim() || "PALLET_A,1800,900,0\nPALLET_B,1800,-900,0",
    systemRobotResources: robotResources,
    systemRobotControllers: robotControllers,
    systemPickSourceResources: pickResources,
    systemPalletFrameResources: palletResources,
    overviewRobotAssignment: elements.overviewRobotAssignment?.value || state.overviewRobotAssignment || robotResources[0]?.name || "ROBOT_1",
    overviewPickSource: elements.overviewPickSource?.value || state.overviewPickSource || pickResources[0]?.name || "PICK_1",
    overviewPalletFrame: elements.overviewPalletFrame?.value || state.overviewPalletFrame || palletResources[0]?.name || "PALLET_A",
    systemEdgeNodeName: elements.systemEdgeNodeName?.value?.trim() || "CONDOR-EDGE-01",
    systemGatewayMode: elements.systemGatewayMode?.value || "offline",
    systemEdgeBroker: elements.systemEdgeBroker?.value?.trim() || "mqtt://127.0.0.1:1883",
    systemEdgeSyncSeconds: Math.max(1, Math.floor(readNumber(elements.systemEdgeSyncSeconds, 10))),
    systemAllowRemoteBackup: Boolean(elements.systemAllowRemoteBackup?.checked),
    systemEdgeConnections: normalizeEdgeConnections(state.systemEdgeConnections, elements.systemEdgeBroker?.value?.trim()),
    systemDefaultTab: elements.systemDefaultTab?.value || "overview",
    systemUiDensity: elements.systemUiDensity?.value || "compact",
    systemUiTheme: elements.systemUiTheme?.value || "industrial-dark",
    systemUiLanguage: elements.systemUiLanguage?.value || "en",
    systemShow3dOverlays: Boolean(elements.systemShow3dOverlays?.checked),
    systemRobotVendor: activeRobotController?.vendor || ROBOT_CONFIG_DEFAULTS.vendor,
    systemRobotModel: activeRobotController?.model || ROBOT_CONFIG_DEFAULTS.model,
    systemControllerName: ROBOT_CONFIG_DEFAULTS.controllerName,
    systemRobotTarget: activeRobotController?.target || ROBOT_CONFIG_DEFAULTS.target,
    systemRobotPostProcessor: activeRobotController?.postProcessor || ROBOT_CONFIG_DEFAULTS.postProcessor,
    systemRobotCoordinateSyntax: ROBOT_CONFIG_DEFAULTS.coordinateSyntax,
    systemRobotRecipePayload: ROBOT_CONFIG_DEFAULTS.recipePayload,
    systemRobotFileExtension: ROBOT_CONFIG_DEFAULTS.fileExtension,
    systemProtocol: ROBOT_CONFIG_DEFAULTS.protocol,
    systemRobotHost: activeRobotController?.host || ROBOT_CONFIG_DEFAULTS.host,
    systemRobotPort: Math.max(1, Math.floor(Number(activeRobotController?.port) || ROBOT_CONFIG_DEFAULTS.port)),
    systemConveyorTarget: elements.systemConveyorTarget?.value?.trim() || "PICK_CONVEYOR_A",
    systemPlcTarget: elements.systemPlcTarget?.value?.trim() || "PICK_PLC_A",
    systemPlcVendor: elements.systemPlcVendor?.value || "siemens",
    systemPlcProtocol: elements.systemPlcProtocol?.value || "opcua",
    systemPlcHost: elements.systemPlcHost?.value?.trim() || "127.0.0.1",
    systemPlcPort: Math.max(1, Math.floor(readNumber(elements.systemPlcPort, 4840))),
    systemPlcPostProcessor: elements.systemPlcPostProcessor?.value || "auto",
    palletMetadata: collectPalletMetadataFromUi(
      elements.systemLabelEngine?.value || state.selectedLabelEngineId || DEFAULT_LABEL_ENGINE_ID,
      {
        recipe: activeRecipe,
        fallbackMetadata: activeRecipe?.settings?.palletMetadata,
      },
    ),
    gripMin: Number(installedGripperSettings.gripMin ?? elements.gripMin?.value) || gripperDefaults.gripMin,
    gripMax: Number(installedGripperSettings.gripMax ?? elements.gripMax?.value) || gripperDefaults.gripMax,
    gripOpen: Number(installedGripperSettings.gripOpen ?? elements.gripOpen?.value) || gripperDefaults.gripOpen,
    gripClose: Number(installedGripperSettings.gripClose ?? elements.gripClose?.value) || gripperDefaults.gripClose,
    vacuumPadLength: Number(installedGripperSettings.vacuumPadLength ?? elements.vacuumPadLength?.value) || gripperDefaults.vacuumPadLength,
    vacuumPadWidth: Number(installedGripperSettings.vacuumPadWidth ?? elements.vacuumPadWidth?.value) || gripperDefaults.vacuumPadWidth,
    toolOrigin: {
      x: readNumber(elements.toolOriginX, 0),
      y: readNumber(elements.toolOriginY, 0),
      z: readNumber(elements.toolOriginZ, 0),
    },
    pickPose: {
      x: readNumber(elements.pickX, 0),
      y: readNumber(elements.pickY, 0),
      z: readNumber(elements.pickZ, 0),
      rx: 180,
      ry: 0,
      rz: readNumber(elements.pickRz, 0),
    },
    customLayerLayout: state.customLayerLayout.map((placement) => ({
      ...placement,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    })),
    customAlternateLayerLayout: state.customAlternateLayerLayout.map((placement) => ({
      ...placement,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    })),
    systemConfigTab: state.systemConfigTab,
    systemBackupLog: state.systemBackupLog.map((entry) => ({ ...entry })),
    manualRowPickOverrides: { ...state.manualRowPickOverrides },
    customAlternateLayers: elements.customAlternateLayers?.checked ?? state.customAlternateLayers,
    customOddLayer: elements.customOddLayer?.checked ?? state.customOddLayer,
    customPickOverlayEnabled: elements.customPickOverlayToggle?.checked ?? state.customPickOverlayEnabled,
  };
}

function readNumber(input, fallback) {
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

function getGripperToolTypeLabel(type) {
  return getGripperFamily(type).label;
}

function setActiveGripperToolType(type) {
  const nextType = type || "vacuum";
  state.activeGripperToolType = nextType;
  if (elements.gripperTypeSelect && elements.gripperTypeSelect.value !== nextType) {
    elements.gripperTypeSelect.value = nextType;
  }
}

function renderGripperTypeCards(activeType) {
  if (!elements.gripperTypeSelect) {
    return;
  }
  const families = getAllGripperFamilies();
  const currentType = activeType || "vacuum";
  const signature = families.map((family) => `${family.id}:${family.label}`).join("|");
  if (elements.gripperTypeSelect.dataset.signature !== signature) {
    elements.gripperTypeSelect.innerHTML = families
      .map((family) => `<option value="${family.id}">${family.label}</option>`)
      .join("");
    elements.gripperTypeSelect.dataset.signature = signature;
  }
  setActiveGripperToolType(currentType);
}

function renderRecipeGripperToolTypeSelect(activeType) {
  if (!elements.recipeGripperToolType) {
    return;
  }
  const families = getAllGripperFamilies();
  const currentType = activeType || state.activeGripperToolType || "vacuum";
  const signature = families.map((family) => `${family.id}:${family.label}`).join("|");
  if (elements.recipeGripperToolType.dataset.signature !== signature) {
    elements.recipeGripperToolType.innerHTML = families
      .map((family) => `<option value="${family.id}">${family.label}</option>`)
      .join("");
    elements.recipeGripperToolType.dataset.signature = signature;
  }
  if (elements.recipeGripperToolType.value !== currentType) {
    elements.recipeGripperToolType.value = currentType;
  }
}

function renderInstalledGripperSelects(selectedId = "") {
  const installedGrippers = normalizeInstalledGrippers(state.systemInstalledGrippers, getInstalledGripperDefaults());
  state.systemInstalledGrippers = installedGrippers;
  const nextSelectedId = installedGrippers.some((entry) => entry.id === selectedId)
    ? selectedId
    : installedGrippers[0]?.id || "";
  state.selectedInstalledGripperId = nextSelectedId;
  const optionsHtml = installedGrippers
    .map((entry) => `<option value="${entry.id}">${escapeHtml(entry.name)}</option>`)
    .join("");
  if (elements.systemInstalledGripperSelect) {
    elements.systemInstalledGripperSelect.innerHTML = optionsHtml;
    elements.systemInstalledGripperSelect.value = nextSelectedId;
  }
  if (elements.recipeInstalledGripperSelect) {
    elements.recipeInstalledGripperSelect.innerHTML = optionsHtml;
    elements.recipeInstalledGripperSelect.value = nextSelectedId;
  }
  const selectedInstalledGripper = getInstalledGripperById(nextSelectedId);
  state.activeGripperToolType = selectedInstalledGripper?.family || state.activeGripperToolType || "vacuum";
  state.selectedGripperAssetId = selectedInstalledGripper?.assetId || "";
  if (elements.systemInstalledGripperName) {
    elements.systemInstalledGripperName.value = selectedInstalledGripper?.name || "";
  }
  if (elements.gripperPhysicsEngineSelect) {
    const engineOptions = getGripperPhysicsEngineOptions();
    elements.gripperPhysicsEngineSelect.innerHTML = engineOptions
      .map((option) => `<option value="${option.id}">${escapeHtml(option.label)}</option>`)
      .join("");
    elements.gripperPhysicsEngineSelect.value =
      selectedInstalledGripper?.physicsEngineId && engineOptions.some((option) => option.id === selectedInstalledGripper.physicsEngineId)
        ? selectedInstalledGripper.physicsEngineId
        : engineOptions[0]?.id || "";
  }
}

function getAllowedSystemTabs(authorityRole) {
  switch (authorityRole) {
    case "operator":
      return ["user-interface", "users"];
    case "tenant":
      return ["general", "edge-connectivity", "user-interface", "users", "integration"];
    case "engineer":
    case "admin":
      return ["general", "robot-cell", "gripper-configurator", "edge-connectivity", "user-interface", "users", "integration"];
    default:
      return ["user-interface", "users"];
  }
}

function canEditSystemConfiguration(authorityRole = getCurrentAuthorityRole()) {
  return authorityRole !== "guest";
}

function canLoadRecipeToRobot(authorityRole = getCurrentAuthorityRole()) {
  return getRoleRank(authorityRole) >= getRoleRank("operator") && Boolean(state.overviewRecipeId);
}

function canLoadRecipeToPlc(authorityRole = getCurrentAuthorityRole()) {
  return getRoleRank(authorityRole) >= getRoleRank("operator") && Boolean(state.overviewRecipeId);
}

function isRobotCellInput(input) {
  return Boolean(input?.closest?.('[data-system-panel="robot-cell"]'));
}

function syncSystemTabs() {
  const allowedTabs = getAllowedSystemTabs(getCurrentAuthorityRole());
  if (!allowedTabs.includes(state.systemConfigTab)) {
    state.systemConfigTab = allowedTabs[0] || "users";
  }
  elements.systemTabButtons.forEach((button) => {
    const tabId = button.dataset.systemTab;
    const isAllowed = allowedTabs.includes(tabId);
    button.style.display = isAllowed ? "" : "none";
    button.classList.toggle("active", isAllowed && tabId === state.systemConfigTab);
  });
  elements.systemTabPanels.forEach((panel) => {
    const panelId = panel.dataset.systemPanel;
    const isAllowed = allowedTabs.includes(panelId);
    panel.classList.toggle("active", isAllowed && panelId === state.systemConfigTab);
  });
}

function updateUserLoginButton(config) {
  if (!elements.userLoginLabel) {
    return;
  }
  const label = config.sessionLoggedIn
    ? `${config.sessionUserName || "User"} (${getUserRoleLabel(config.sessionUserRole || "guest")})`
    : "Guest";
  elements.userLoginLabel.textContent = label;
}

function applySystemUiSettings(config) {
  const theme = config.systemUiTheme || "industrial-dark";
  const density = config.systemUiDensity || "compact";
  document.body.dataset.theme = theme;
  document.body.dataset.uiDensity = density;
}

function applyLanguage(config) {
  const language = config.systemUiLanguage || "en";
  document.documentElement.lang = language === "el" ? "el" : "en";
  const translate = (selector, text) => {
    const node = document.querySelector(selector);
    if (node) {
      node.textContent = text;
    }
  };

  if (language === "el") {
    document.title = "Condor Palletizing Studio";
    translate('button[data-tab="overview"]', "Î•Ï€Î¹ÏƒÎºÏŒÏ€Î·ÏƒÎ·");
    translate('button[data-tab="recipe"]', "Recipe Editor");
    translate('button[data-tab="system"]', "Î¡Ï…Î¸Î¼Î¯ÏƒÎµÎ¹Ï‚ Î£Ï…ÏƒÏ„Î®Î¼Î±Ï„Î¿Ï‚");
    translate('[data-sidebar-panel="overview"] h2', "Î•Ï€Î¹ÏƒÎºÏŒÏ€Î·ÏƒÎ·");
    translate('[data-sidebar-panel="recipe"] h2', "Recipe Editor");
    translate('[data-sidebar-panel="system"] h2', "Î¡Ï…Î¸Î¼Î¯ÏƒÎµÎ¹Ï‚ Î£Ï…ÏƒÏ„Î®Î¼Î±Ï„Î¿Ï‚");
    translate('button[data-system-tab="general"]', "Î“ÎµÎ½Î¹ÎºÎ¬");
    translate('button[data-system-tab="robot-cell"]', "ÎšÏÏ„Ï„Î±ÏÎ¿ Î¡Î¿Î¼Ï€ÏŒÏ„");
    translate('button[data-system-tab="gripper-configurator"]', "Î”Î¹Î±Î¼ÏŒÏÏ†Ï‰ÏƒÎ· Î‘ÏÏ€Î¬Î³Î·Ï‚");
    translate('button[data-system-tab="edge-connectivity"]', "Edge Î£Ï…Î½Î´Î­ÏƒÎµÎ¹Ï‚");
    translate('button[data-system-tab="user-interface"]', "Î ÎµÏÎ¹Î²Î¬Î»Î»Î¿Î½ Î§ÏÎ®ÏƒÏ„Î·");
    translate('button[data-system-tab="users"]', "Î§ÏÎ®ÏƒÏ„ÎµÏ‚");
    translate('button[data-system-tab="integration"]', "Î”Î¹Î±ÏƒÏÎ½Î´ÎµÏƒÎ·");
    if (elements.systemDefaultTab) {
      elements.systemDefaultTab.options[0].text = "Î•Ï€Î¹ÏƒÎºÏŒÏ€Î·ÏƒÎ·";
      elements.systemDefaultTab.options[1].text = "Recipe Editor";
      elements.systemDefaultTab.options[2].text = "Î¡Ï…Î¸Î¼Î¯ÏƒÎµÎ¹Ï‚ Î£Ï…ÏƒÏ„Î®Î¼Î±Ï„Î¿Ï‚";
    }
    if (elements.systemUiDensity) {
      elements.systemUiDensity.options[0].text = "Compact";
      elements.systemUiDensity.options[1].text = "Comfortable";
    }
    if (elements.systemUiLanguage) {
      elements.systemUiLanguage.options[0].text = "Î‘Î³Î³Î»Î¹ÎºÎ¬";
      elements.systemUiLanguage.options[1].text = "Î•Î»Î»Î·Î½Î¹ÎºÎ¬";
    }
    if (elements.systemUiTheme) {
      elements.systemUiTheme.options[0].text = "Industrial Dark";
      elements.systemUiTheme.options[1].text = "Condor Light";
    }
    if (elements.exportConfigBtn) elements.exportConfigBtn.textContent = "Î•Î¾Î±Î³Ï‰Î³Î® Î¡Ï…Î¸Î¼Î¯ÏƒÎµÏ‰Î½";
    if (elements.importConfigBtn) elements.importConfigBtn.textContent = "Î•Î¹ÏƒÎ±Î³Ï‰Î³Î® Î¡Ï…Î¸Î¼Î¯ÏƒÎµÏ‰Î½";
  } else {
    document.title = "Condor Palletizing Studio";
    translate('button[data-tab="overview"]', "Overview");
    translate('button[data-tab="recipe"]', "Recipe Editor");
    translate('button[data-tab="system"]', "System Configuration");
    translate('[data-sidebar-panel="overview"] h2', "Overview");
    translate('[data-sidebar-panel="recipe"] h2', "Recipe Editor");
    translate('[data-sidebar-panel="system"] h2', "System Configuration");
    translate('button[data-system-tab="general"]', "General");
    translate('button[data-system-tab="robot-cell"]', "Robot Cell");
    translate('button[data-system-tab="gripper-configurator"]', "Gripper Configurator");
    translate('button[data-system-tab="edge-connectivity"]', "Edge Connections");
    translate('button[data-system-tab="user-interface"]', "User Interface");
    translate('button[data-system-tab="users"]', "Users");
    translate('button[data-system-tab="integration"]', "Integration");
    if (elements.systemDefaultTab) {
      elements.systemDefaultTab.options[0].text = "Overview";
      elements.systemDefaultTab.options[1].text = "Recipe Editor";
      elements.systemDefaultTab.options[2].text = "System Configuration";
    }
    if (elements.systemUiDensity) {
      elements.systemUiDensity.options[0].text = "Compact";
      elements.systemUiDensity.options[1].text = "Comfortable";
    }
    if (elements.systemUiLanguage) {
      elements.systemUiLanguage.options[0].text = "English";
      elements.systemUiLanguage.options[1].text = "Greek";
    }
    if (elements.systemUiTheme) {
      elements.systemUiTheme.options[0].text = "Industrial Dark";
      elements.systemUiTheme.options[1].text = "Condor Light";
    }
    if (elements.exportConfigBtn) elements.exportConfigBtn.textContent = "Export Configuration";
    if (elements.importConfigBtn) elements.importConfigBtn.textContent = "Import Configuration";
  }
}

function renderSystemBackupLog() {
  if (!elements.systemBackupLog) {
    return;
  }
  const entries = Array.isArray(state.systemBackupLog) ? state.systemBackupLog : [];
  if (!entries.length) {
    elements.systemBackupLog.innerHTML = `<tr><td colspan="3">No configuration activity recorded yet.</td></tr>`;
    return;
  }
  elements.systemBackupLog.innerHTML = entries
    .slice()
    .reverse()
    .map(
      (entry) => `
        <tr>
          <td>${escapeHtml(entry.when || "-")}</td>
          <td>${escapeHtml(entry.action || "-")}</td>
          <td>${escapeHtml(entry.details || "-")}</td>
        </tr>
      `,
    )
    .join("");
}

function addSystemBackupLogEntry(action, details) {
  const timestamp = new Date().toLocaleString("el-GR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  state.systemBackupLog = [...(state.systemBackupLog || []), { when: timestamp, action, details }].slice(-50);
  renderSystemBackupLog();
}

function buildConfigurationPackage() {
  return {
    schema: "condor-palletizing-studio-config/v1",
    exportedAt: new Date().toISOString(),
    exportedBy: getCurrentSessionUser()?.username || "guest",
    settings: collectPersistedSettings(),
    recipes: state.recipes,
  };
}

function downloadJsonFile(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function exportConfigurationPackage() {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    "-",
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  downloadJsonFile(`condor-palletizing-config-${stamp}.json`, buildConfigurationPackage());
  addSystemBackupLogEntry("Export", `Configuration package exported (${state.recipes.length} recipes, ${state.systemUsers.length} users)`);
  await savePersistedSettings();
}

async function importConfigurationPackage(file) {
  if (!file) {
    return;
  }
  const text = await file.text();
  const payload = JSON.parse(text);
  const settings = payload?.settings && typeof payload.settings === "object" ? payload.settings : payload;
  const recipes = Array.isArray(payload?.recipes) ? payload.recipes : Array.isArray(settings?.recipes) ? settings.recipes : null;

  if (!settings || typeof settings !== "object") {
    throw new Error("Invalid configuration file");
  }

  applyPersistedSettings(settings);
  if (recipes) {
    state.recipes = recipes;
    await saveRecipes();
  }
  addSystemBackupLogEntry(
    "Import",
    `Configuration imported from ${file.name || "file"}${recipes ? ` (${recipes.length} recipes)` : ""}`,
  );
  render();
  await savePersistedSettings();
}

function openLoginModal(config) {
  if (!elements.loginModal) {
    return;
  }
  ensureSystemUsersState();
  elements.loginUsername.value = config.sessionLoggedIn ? getCurrentSessionUser()?.username || "" : "";
  elements.loginPassword.value = "";
  elements.loginModal.classList.remove("hidden");
}

function closeLoginModal() {
  elements.loginModal?.classList.add("hidden");
}

function openLoadRecipeModal(config) {
  if (!elements.loadRecipeModal) {
    return;
  }
  renderLoadRecipeModal(config).catch((error) => {
    if (elements.loadRecipeTerminalOutput) {
      updateLoadRecipeTerminalOutput(`Error\n${error?.message || "Could not prepare runtime packages."}`);
    }
    elements.loadRecipeError.textContent = error?.message || "Could not prepare runtime packages.";
    elements.loadRecipeError?.classList.remove("hidden");
    setLoadRecipeStatus("failed", "Build Failed", error?.message || "Could not prepare runtime packages.");
    setLoadPlcStatus("failed", "Build Failed", "PLC package was not prepared.");
  });
  if (elements.loadRecipeError) {
    elements.loadRecipeError.textContent = "You must be logged in as operator or higher and have a called recipe selected.";
  }
  const canRun = canLoadRecipeToRobot() && canLoadRecipeToPlc();
  elements.loadRecipeError?.classList.toggle("hidden", canRun);
  setLoadRecipeStatus("running", "Ready To Send", "Robot package prepared. Waiting for operator confirmation.");
  setLoadPlcStatus("running", "Waiting For Robot", "PLC send will start automatically after robot success.");
  elements.loadRecipeModal.classList.remove("hidden");
}

function closeLoadRecipeModal() {
  elements.loadRecipeError?.classList.add("hidden");
  if (elements.loadRecipeConfirmBtn) {
    elements.loadRecipeConfirmBtn.disabled = !(canLoadRecipeToRobot() && canLoadRecipeToPlc());
    elements.loadRecipeConfirmBtn.textContent = "Send Recipe";
  }
  elements.loadRecipeModal?.classList.add("hidden");
}

function captureOverviewLoadRecipeSnapshot(config) {
  const previousTargetIndex = state.selectedTargetIndex;
  const previousSliderValue = elements.targetIndex?.value;
  const finalIndex = Math.max(0, state.overviewCycleTargets.length - 1);
  state.selectedTargetIndex = finalIndex;
  if (elements.targetIndex) {
    elements.targetIndex.value = String(finalIndex + 1);
  }
  drawScene(config);
  const snapshot = elements.sceneCanvas?.toDataURL("image/png") || "";
  state.selectedTargetIndex = previousTargetIndex;
  if (elements.targetIndex && previousSliderValue != null) {
    elements.targetIndex.value = previousSliderValue;
  }
  drawScene(config);
  return snapshot;
}

function buildRuntimeRobotPostProcessorContext(config) {
  const resolvedConfig = resolveRobotControllerConfig(config);
  const recipe = getOverviewRecipe();
  const pattern = state.overviewPatterns.find((item) => item.id === state.overviewPatternId);
  const totalBoxes = state.overviewPlacements.length;
  const totalCycles = state.overviewCycleTargets.length;
  const loadHeight = getTotalLoadHeight(resolvedConfig);
  const boxesPerPick = state.overviewCycleTargets.length
    ? Math.max(...state.overviewCycleTargets.map((target) => target.qty))
    : resolvedConfig.boxesPerPick;

  return {
    recipe,
    pattern,
    config: resolvedConfig,
    cycleTargets: state.overviewCycleTargets,
    patternName: pattern?.name || "-",
    totalBoxes,
    totalCycles,
    boxesPerPick,
    loadHeight,
  };
}

function buildRuntimePlcPostProcessorContext(config) {
  const recipe = getOverviewRecipe();
  const pattern = state.overviewPatterns.find((item) => item.id === state.overviewPatternId);
  const totalBoxes = state.overviewPlacements.length;
  const totalCycles = state.overviewCycleTargets.length;
  const loadHeight = getTotalLoadHeight(config);
  const boxesPerPick = state.overviewCycleTargets.length
    ? Math.max(...state.overviewCycleTargets.map((target) => target.qty))
    : config.boxesPerPick;

  return {
    recipe,
    pattern,
    config,
    placements: state.overviewPlacements,
    cycleTargets: state.overviewCycleTargets,
    patternName: pattern?.name || "-",
    totalBoxes,
    totalCycles,
    boxesPerPick,
    loadHeight,
  };
}

async function buildHostRuntimePackages(config) {
  const result = await hostBuildRuntimePackages({
    robotContext: buildRuntimeRobotPostProcessorContext(config),
    plcContext: buildRuntimePlcPostProcessorContext(config),
  });
  return {
    robotPackage: result?.robotPackage || null,
    plcPackage: result?.plcPackage || null,
  };
}

async function renderLoadRecipeModal(config) {
  const runtimeContext = buildRuntimeRobotPostProcessorContext(config);
  const { recipe, totalBoxes, totalCycles, loadHeight, boxesPerPick } = runtimeContext;
  const { robotPackage, plcPackage } = await buildHostRuntimePackages(config);
  const gripperTransfer = getResolvedGripperTransfer(config);
  if (!robotPackage || !plcPackage) {
    throw new Error("Host did not return runtime packages.");
  }
  const pattern = runtimeContext.pattern;
  const plcWrites = plcPackage.transport?.session?.writes || [];
  const activeInterlayers = (plcPackage.payload?.interlayer || []).reduce((count, value) => count + (value ? 1 : 0), 0);

    if (elements.loadRecipeSummary) {
      elements.loadRecipeSummary.innerHTML = [
        { label: "Recipe", value: recipe?.name || "No called recipe" },
        { label: "Recipe id", value: recipe?.id || "-" },
        { label: "Robot", value: config.overviewRobotAssignment || "-" },
        { label: "Pick source", value: config.overviewPickSource || "-" },
        { label: "Pallet frame", value: config.overviewPalletFrame || "-" },
        { label: "Boxes / layer", value: pattern?.boxesPerLayer || "-" },
        { label: "Boxes / pick", value: boxesPerPick || 0 },
        { label: "Total boxes", value: totalBoxes || 0 },
        { label: "Robot cycles", value: totalCycles || 0 },
        { label: "Load height", value: `${round(loadHeight)} mm` },
        { label: "Gripper fit", value: gripperTransfer?.fit?.fits ? "Fits" : gripperTransfer ? "Out of envelope" : "-" },
        { label: "Ingress / egress", value: gripperTransfer ? `${gripperTransfer.motion?.pickIngressDirection || "-"} / ${gripperTransfer.motion?.placeEgressDirection || "-"}` : "-" },
        { label: "Place motion", value: gripperTransfer?.motion?.placeMotionMode || "-" },
        { label: "Max layers", value: plcPackage.payload?.maxLayers ?? 0 },
        { label: "Max rows", value: plcPackage.payload?.maxRows ?? 0 },
        { label: "Interlayers on", value: activeInterlayers },
        { label: "Node writes", value: plcWrites.length },
      ]
        .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
        .join("");
    }

  if (elements.loadPlcNodeMapPreview) {
    elements.loadPlcNodeMapPreview.textContent = JSON.stringify(
      {
        endpointUrl: plcPackage.transport?.session?.endpointUrl || "",
        commitNodeId: plcPackage.transport?.session?.commitNodeId || "",
        dataReceivedNodeId: plcPackage.transport?.session?.dataReceivedNodeId || "",
        lastErrorCodeNodeId: plcPackage.transport?.session?.lastErrorCodeNodeId || "",
        handshakeTimeoutMs: plcPackage.transport?.session?.handshakeTimeoutMs || 0,
        handshakePollMs: plcPackage.transport?.session?.handshakePollMs || 0,
        writes: plcWrites,
      },
      null,
      2,
    );
  }

  if (elements.loadRecipeTerminalOutput) {
    updateLoadRecipeTerminalOutput(
      `Robot: ${robotPackage.transport?.host || "-"}:${robotPackage.transport?.port || "-"}\nPLC: ${plcPackage.transport?.session?.endpointUrl || `${plcPackage.transport?.host || "-"}:${plcPackage.transport?.port || "-"}`}\nStatus: Ready to send`,
    );
  }
  if (elements.loadRecipeSnapshot) {
    elements.loadRecipeSnapshot.src = captureOverviewLoadRecipeSnapshot(config);
  }
  setLoadRecipeStatus("running", "Ready To Send", "Robot package prepared. Waiting for operator confirmation.");
  setLoadPlcStatus("running", "Waiting For Robot", "PLC send will start automatically after robot success.");

  if (elements.loadRecipeConfirmBtn) {
    elements.loadRecipeConfirmBtn.disabled = !(canLoadRecipeToRobot() && canLoadRecipeToPlc());
    elements.loadRecipeConfirmBtn.textContent = "Send Recipe";
  }
}

function getAutoLogoutMinutes(config = null) {
  const source = config || getInputs();
  const minutes = Math.max(1, Math.floor(Number(source.systemAutoLogoutMinutes) || 15));
  return minutes;
}

function clearAutoLogoutTimer() {
  if (state.autoLogoutTimerId) {
    window.clearTimeout(state.autoLogoutTimerId);
    state.autoLogoutTimerId = null;
  }
}

function performAutoLogout() {
  state.sessionUserId = "";
  clearAutoLogoutTimer();
  syncLegacyUserFields();
  saveBrowserSession();
  render();
  savePersistedSettings();
  closeLoginModal();
}

function resetAutoLogoutTimer(config = null) {
  clearAutoLogoutTimer();
  if (!state.sessionUserId) {
    return;
  }
  const minutes = getAutoLogoutMinutes(config);
  state.autoLogoutTimerId = window.setTimeout(() => {
    performAutoLogout();
  }, minutes * 60 * 1000);
}

async function sendPlcPackage(config, postPackage) {
  return hostSendPlcPayload({
    host: postPackage.transport?.host || config.systemPlcHost || "",
    port: Number(postPackage.transport?.port || config.systemPlcPort || 4840),
    protocol: postPackage.transport?.protocol || "opcua",
    session: postPackage.transport?.session || null,
    fileName: postPackage.fileName,
    postProcessor: postPackage.postProcessor,
    payload: postPackage.payload || null,
    content: postPackage.content,
  });
}

async function sendRobotPackage(config, postPackage) {
  const result = await hostStartRobotSend({
    host: postPackage.transport?.host || config.systemRobotHost || "",
    port: Number(postPackage.transport?.port || config.systemRobotPort || 23),
    protocol: postPackage.transport?.protocol || "telnet",
    session: postPackage.transport?.session || null,
    fileName: postPackage.fileName,
    postProcessor: postPackage.postProcessor,
    payload: postPackage.content,
  });
  const sessionId = result.sessionId;
  if (!sessionId) {
    throw new Error("Robot send session was not created.");
  }

  while (true) {
    const session = await hostPollRobotSend(sessionId);
    updateLoadRecipeTerminalOutput(session.transcript || "Waiting for robot response...");
    if (session.status === "completed") {
      return session;
    }
    if (session.status === "failed") {
      throw new Error(session.error || "Robot send failed.");
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

async function confirmLoadRecipeToRobot(config) {
  if (!(canLoadRecipeToRobot() && canLoadRecipeToPlc())) {
    elements.loadRecipeError?.classList.remove("hidden");
    return;
  }
  const recipe = getOverviewRecipe();
  if (elements.loadRecipeConfirmBtn) {
    elements.loadRecipeConfirmBtn.disabled = true;
    elements.loadRecipeConfirmBtn.textContent = "Sending...";
  }
  elements.loadRecipeError?.classList.add("hidden");
  let stage = "robot";
  try {
    const { robotPackage, plcPackage } = await buildHostRuntimePackages(config);
    if (!robotPackage || !plcPackage) {
      throw new Error("Host did not return runtime packages.");
    }
    updateLoadRecipeTerminalOutput(`Connecting to ${robotPackage.transport?.host || "-"}:${robotPackage.transport?.port || "-"} ...`);
    setLoadRecipeStatus("running", "Sending Recipe", "Uploading program and waiting for robot completion status.");
    setLoadPlcStatus("running", "Waiting For Robot", "PLC send will start automatically after robot success.");
    await sendRobotPackage(config, robotPackage);
    setLoadRecipeStatus("success", "Robot Load Successful", "Recipe uploaded and execution completed successfully.");

    stage = "plc";
    setLoadPlcStatus("running", "Sending Recipe", "Writing OPC UA payload and waiting for PLC handshake.");
    appendLoadRecipeTerminalOutput("");
    appendLoadRecipeTerminalOutput(`Connecting to ${plcPackage.transport?.session?.endpointUrl || `${plcPackage.transport?.host || "-"}:${plcPackage.transport?.port || "-"}`} ...`);
    const plcResult = await sendPlcPackage(config, plcPackage);
    appendLoadRecipeTerminalOutput(plcResult.transcript || "PLC payload write completed.");
    setLoadPlcStatus("success", "PLC Load Successful", "Payload written and handshake acknowledged by PLC.");

    addSystemBackupLogEntry(
      "Runtime recipe + PLC send",
      `${recipe?.name || "Unknown recipe"} -> ${config.overviewRobotAssignment || "-"} / ${config.systemPlcTarget || "-"} / ${robotPackage.fileName} / ${plcPackage.fileName}`,
    );
    savePersistedSettings();
  } catch (error) {
    elements.loadRecipeError.textContent = error?.message || "Robot send failed.";
    elements.loadRecipeError?.classList.remove("hidden");
    if (stage === "robot") {
      setLoadRecipeStatus("failed", "Robot Load Failed", error?.message || "Robot send failed.");
      setLoadPlcStatus("failed", "PLC Not Started", "PLC send was skipped because robot load failed.");
      updateLoadRecipeTerminalOutput(`Error\n${error?.message || "Robot send failed."}`);
    } else {
      setLoadPlcStatus("failed", "PLC Load Failed", error?.message || "PLC send failed.");
      appendLoadRecipeTerminalOutput(`Error\n${error?.message || "PLC send failed."}`);
    }
    return;
  } finally {
    if (elements.loadRecipeConfirmBtn) {
      elements.loadRecipeConfirmBtn.disabled = !(canLoadRecipeToRobot() && canLoadRecipeToPlc());
      elements.loadRecipeConfirmBtn.textContent = "Send Recipe";
    }
  }
}

function openUserEditorModal(mode = "create", user = null) {
  state.userEditorMode = mode;
  state.editingUserId = user?.id || "";
  if (elements.userEditorTitle) {
    elements.userEditorTitle.textContent = mode === "edit" ? "Edit user" : "Create user";
  }
  if (elements.userCreateName) elements.userCreateName.value = user?.fullName || "";
  if (elements.userCreateUsername) elements.userCreateUsername.value = user?.username || "";
  if (elements.userCreateTenant) elements.userCreateTenant.value = user?.tenant || "";
  if (elements.userCreatePassword) elements.userCreatePassword.value = user?.password || "";
  if (elements.userCreatePasswordConfirm) elements.userCreatePasswordConfirm.value = user?.password || "";
  renderUserCreateRoleOptions();
  if (elements.userCreateRole) {
    elements.userCreateRole.value = user?.role || elements.userCreateRole.value;
    elements.userCreateRole.disabled =
      mode === "edit" && user ? !canEditUser(user) || getCurrentSessionUser()?.id === user.id : elements.userCreateRole.disabled;
  }
  if (elements.userEditorError) {
    elements.userEditorError.classList.add("hidden");
  }
  elements.userEditorModal?.classList.remove("hidden");
}

function closeUserEditorModal() {
  elements.userEditorModal?.classList.add("hidden");
}

function renderUserCreateRoleOptions() {
  if (!elements.userCreateRole) {
    return;
  }
  const authorityRole = getCurrentAuthorityRole();
  const creatableRoles = getCreatableRoles(authorityRole);
  elements.userCreateRole.innerHTML = creatableRoles.length
    ? creatableRoles.map((role) => `<option value="${role}">${getUserRoleLabel(role)}</option>`).join("")
    : `<option value="">No authority</option>`;
  elements.userCreateRole.disabled = !creatableRoles.length;
}

function renderUsersDirectory() {
  if (!elements.usersDirectory) {
    return;
  }
  const authorityRole = getCurrentAuthorityRole();
  const authorityRank = getRoleRank(authorityRole);
  const visibleUsers = state.systemUsers.filter((user) => getRoleRank(user.role) <= authorityRank);
  elements.usersDirectory.innerHTML = visibleUsers
    .map((user) => {
      const current = state.sessionUserId === user.id ? "Current" : "";
      const canEdit = canEditUser(user);
      return `
        <tr>
          <td>${escapeHtml(user.username)}</td>
          <td><span class="system-role-pill role-${escapeHtml(user.role)}">${escapeHtml(getUserRoleLabel(user.role))}</span></td>
          <td>${escapeHtml(user.tenant || "Global")}</td>
          <td>${escapeHtml(getUserById(user.createdBy)?.username || user.createdBy || "system")}</td>
          <td>${current}</td>
          <td><button type="button" class="row-icon-button" data-edit-user-id="${escapeHtml(user.id)}" aria-label="Edit user" ${canEdit ? "" : "disabled"}>Edit</button></td>
        </tr>
      `;
    })
    .join("");
}

function renderUsersConfiguration(config) {
  ensureSystemUsersState();
  syncLegacyUserFields();
  renderUserCreateRoleOptions();
  renderUsersDirectory();
  const canEditSystem = canEditSystemConfiguration();
  if (elements.userCreateBtn) {
    elements.userCreateBtn.disabled = !canEditSystem || !canCreateUsers(getCurrentAuthorityRole());
  }
  if (elements.userOpenCreateBtn) {
    elements.userOpenCreateBtn.disabled = !canEditSystem || !canCreateUsers(getCurrentAuthorityRole());
  }
}

function getEdgeConnectionTypeLabel(type) {
  switch (type) {
    case "opcua":
      return "OPC UA";
    case "http":
      return "HTTP";
    default:
      return "MQTT";
  }
}

function renderEdgeConnectionsDirectory() {
  if (!elements.edgeConnectionsDirectory) {
    return;
  }
  const canEditSystem = canEditSystemConfiguration();
  const connections = normalizeEdgeConnections(state.systemEdgeConnections, elements.systemEdgeBroker?.value?.trim());
  state.systemEdgeConnections = connections;
  elements.edgeConnectionsDirectory.innerHTML = connections
    .map(
      (connection) => `
        <tr>
          <td>${escapeHtml(connection.name)}</td>
          <td>${escapeHtml(getEdgeConnectionTypeLabel(connection.type))}</td>
          <td>${escapeHtml(connection.endpoint)}</td>
          <td>${escapeHtml(connection.target || "-")}</td>
          <td>${connection.enabled ? "Enabled" : "Disabled"}</td>
          <td><button type="button" class="row-icon-button" data-edit-edge-id="${escapeHtml(connection.id)}" aria-label="Edit edge connection" ${canEditSystem ? "" : "disabled"}>Edit</button></td>
        </tr>
      `,
    )
    .join("");
  if (elements.edgeOpenCreateBtn) {
    elements.edgeOpenCreateBtn.disabled = !canEditSystem;
  }
}

function syncEdgeConnectionTypeUi() {
  if (!elements.edgeConnectionType || !elements.edgeConnectionTargetLabel || !elements.edgeConnectionMode) {
    return;
  }
  const type = elements.edgeConnectionType.value || "mqtt";
  if (type === "opcua") {
    elements.edgeConnectionTargetLabel.textContent = "Node id";
    if (!elements.edgeConnectionMode.value) {
      elements.edgeConnectionMode.value = "write";
    }
  } else if (type === "http") {
    elements.edgeConnectionTargetLabel.textContent = "Path";
    if (!elements.edgeConnectionMode.value) {
      elements.edgeConnectionMode.value = "POST";
    }
  } else {
    elements.edgeConnectionTargetLabel.textContent = "Topic";
    if (!elements.edgeConnectionMode.value) {
      elements.edgeConnectionMode.value = "publish";
    }
  }
}

function openEdgeConnectionEditor(mode = "create", connection = null) {
  state.edgeConnectionEditorMode = mode;
  state.editingEdgeConnectionId = connection?.id || "";
  if (elements.edgeConnectionEditorTitle) {
    elements.edgeConnectionEditorTitle.textContent = mode === "edit" ? "Edit endpoint" : "Create endpoint";
  }
  if (elements.edgeConnectionName) elements.edgeConnectionName.value = connection?.name || "";
  if (elements.edgeConnectionType) elements.edgeConnectionType.value = connection?.type || "mqtt";
  if (elements.edgeConnectionEndpoint) elements.edgeConnectionEndpoint.value = connection?.endpoint || "";
  if (elements.edgeConnectionTarget) elements.edgeConnectionTarget.value = connection?.target || "";
  if (elements.edgeConnectionMode) elements.edgeConnectionMode.value = connection?.mode || "";
  if (elements.edgeConnectionEnabled) elements.edgeConnectionEnabled.checked = connection?.enabled !== false;
  elements.edgeConnectionDeleteBtn?.classList.toggle("hidden", mode !== "edit");
  elements.edgeConnectionEditorError?.classList.add("hidden");
  syncEdgeConnectionTypeUi();
  elements.edgeConnectionEditorModal?.classList.remove("hidden");
}

function closeEdgeConnectionEditor() {
  elements.edgeConnectionEditorModal?.classList.add("hidden");
}

function saveEdgeConnection() {
  const name = elements.edgeConnectionName?.value?.trim();
  const type = elements.edgeConnectionType?.value || "mqtt";
  const endpoint = elements.edgeConnectionEndpoint?.value?.trim();
  const target = elements.edgeConnectionTarget?.value?.trim();
  const mode = elements.edgeConnectionMode?.value?.trim();
  if (!name || !endpoint || !target || !mode) {
    elements.edgeConnectionEditorError?.classList.remove("hidden");
    return false;
  }
  const nextConnection = {
    id: state.editingEdgeConnectionId || `edge-${Date.now()}`,
    name,
    type,
    endpoint,
    target,
    mode,
    enabled: Boolean(elements.edgeConnectionEnabled?.checked),
  };
  if (state.edgeConnectionEditorMode === "edit") {
    state.systemEdgeConnections = state.systemEdgeConnections.map((connection) =>
      connection.id === nextConnection.id ? nextConnection : connection,
    );
  } else {
    state.systemEdgeConnections = [...state.systemEdgeConnections, nextConnection];
  }
  renderEdgeConnectionsDirectory();
  closeEdgeConnectionEditor();
  savePersistedSettings();
  return true;
}

function deleteEdgeConnection() {
  if (!state.editingEdgeConnectionId) {
    return;
  }
  state.systemEdgeConnections = state.systemEdgeConnections.filter((connection) => connection.id !== state.editingEdgeConnectionId);
  renderEdgeConnectionsDirectory();
  closeEdgeConnectionEditor();
  savePersistedSettings();
}

function renderRobotControllerPostProcessorOptions(vendor, selectedValue) {
  return ['<option value="auto" ' + (selectedValue === "auto" || !selectedValue ? "selected" : "") + '>Auto by vendor</option>']
    .concat(
      Object.values(ROBOT_POST_PROCESSOR_PROFILES).map(
        (profile) =>
          `<option value="${profile.postProcessor}" ${profile.postProcessor === selectedValue ? "selected" : ""}>${profile.postProcessor}</option>`,
      ),
    )
    .join("");
}

function syncRobotControllerEditorUi() {
  if (!elements.robotControllerVendor || !elements.robotControllerPostProcessor) {
    return;
  }
  const vendor = elements.robotControllerVendor.value || ROBOT_CONFIG_DEFAULTS.vendor;
  const selectedValue = elements.robotControllerPostProcessor.value || "auto";
  elements.robotControllerPostProcessor.innerHTML = renderRobotControllerPostProcessorOptions(vendor, selectedValue);
}

function openRobotControllerEditor(robotName) {
  const defaults = buildRobotControllerDefaults();
  const controller =
    normalizeRobotControllerConfigs(
      parsePositionResources(elements.systemRobotResources?.value, [{ id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 }]),
      state.systemRobotControllers,
      defaults,
    ).find((row) => row.robotName === robotName) || null;
  if (!controller) {
    return;
  }
  state.editingRobotControllerName = controller.robotName;
  if (elements.robotControllerEditorTitle) {
    elements.robotControllerEditorTitle.textContent = `Edit ${controller.robotName}`;
  }
  if (elements.robotControllerRobotName) elements.robotControllerRobotName.value = controller.robotName;
  if (elements.robotControllerVendor) elements.robotControllerVendor.value = controller.vendor || defaults.vendor;
  if (elements.robotControllerTarget) elements.robotControllerTarget.value = controller.target || "";
  if (elements.robotControllerHost) elements.robotControllerHost.value = controller.host || "";
  if (elements.robotControllerPort) elements.robotControllerPort.value = controller.port || defaults.port;
  if (elements.robotControllerPostProcessor) elements.robotControllerPostProcessor.value = controller.postProcessor || "auto";
  elements.robotControllerEditorError?.classList.add("hidden");
  syncRobotControllerEditorUi();
  if (elements.robotControllerPostProcessor) {
    elements.robotControllerPostProcessor.value = controller.postProcessor || "auto";
  }
  elements.robotControllerEditorModal?.classList.remove("hidden");
}

function closeRobotControllerEditor() {
  elements.robotControllerEditorModal?.classList.add("hidden");
}

function saveRobotController() {
  const robotName = state.editingRobotControllerName;
  const vendor = elements.robotControllerVendor?.value || ROBOT_CONFIG_DEFAULTS.vendor;
  const target = elements.robotControllerTarget?.value?.trim();
  const host = elements.robotControllerHost?.value?.trim();
  const port = Math.max(1, Math.floor(Number(elements.robotControllerPort?.value) || ROBOT_CONFIG_DEFAULTS.port));
  const postProcessor = elements.robotControllerPostProcessor?.value || "auto";
  if (!robotName || !target || !host) {
    elements.robotControllerEditorError?.classList.remove("hidden");
    return false;
  }
  const defaults = buildRobotControllerDefaults();
  const robotResources = parsePositionResources(elements.systemRobotResources?.value, [{ id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 }]);
  const controllers = normalizeRobotControllerConfigs(robotResources, state.systemRobotControllers, defaults).map((row) =>
    row.robotName === robotName
      ? {
          ...row,
          vendor,
          target,
          host,
          port: String(port),
          postProcessor,
        }
      : row,
  );
  state.systemRobotControllers = controllers;
  syncRobotGlobalsFromController(
    getActiveRobotController(controllers, state.overviewRobotAssignment || robotName),
    defaults,
  );
  renderRobotControllersDirectory(getInputs());
  closeRobotControllerEditor();
  savePersistedSettings();
  return true;
}

function applyRobotPostProcessorProfile(force = false) {
  const vendor = ROBOT_CONFIG_DEFAULTS.vendor;
  const profile = ROBOT_POST_PROCESSOR_PROFILES[vendor] || ROBOT_POST_PROCESSOR_PROFILES.kawasaki;
  if (!profile) {
    return;
  }
  const currentPost = ROBOT_CONFIG_DEFAULTS.postProcessor;
  if (force || currentPost === "auto" || !currentPost) {
    return;
  }
}

function applyPlcPostProcessorProfile(force = false) {
  const vendor = elements.systemPlcVendor?.value || "siemens";
  const profile = PLC_POST_PROCESSOR_PROFILES[vendor] || PLC_POST_PROCESSOR_PROFILES.siemens;
  if (!profile) {
    return;
  }
  const currentPost = elements.systemPlcPostProcessor?.value || "auto";
  if (force || currentPost === "auto" || !currentPost) {
    if (elements.systemPlcPostProcessor) elements.systemPlcPostProcessor.value = profile.postProcessor;
  }
  if (force && elements.systemPlcPort) {
    elements.systemPlcPort.value = String(profile.port);
  }
}

function createManagedUser() {
  ensureSystemUsersState();
  const authorityRole = getCurrentAuthorityRole();
  const allowedRoles = getCreatableRoles(authorityRole);
  const nextRole = elements.userCreateRole?.value || "";
  const editingUser = state.editingUserId ? getUserById(state.editingUserId) : null;

  if (state.userEditorMode === "edit" && editingUser && !canEditUser(editingUser)) {
    return false;
  }
  if (!allowedRoles.includes(nextRole)) {
    if (!(state.userEditorMode === "edit" && editingUser && getCurrentSessionUser()?.id === editingUser.id && editingUser.role === nextRole)) {
      return false;
    }
  }

  const fullName = elements.userCreateName?.value?.trim();
  const username = elements.userCreateUsername?.value?.trim();
  const tenantInput = elements.userCreateTenant?.value?.trim();
  const password = elements.userCreatePassword?.value || "";
  const passwordConfirm = elements.userCreatePasswordConfirm?.value || "";
  const actor = getCurrentSessionUser();

  if (!fullName || !username) {
    return false;
  }
  if (!password || password !== passwordConfirm) {
    return false;
  }
  if (
    state.systemUsers.some(
      (user) => user.id !== state.editingUserId && user.username.toLowerCase() === username.toLowerCase(),
    )
  ) {
    return false;
  }

  const tenant =
    nextRole === "admin"
      ? "Global"
      : nextRole === "engineer"
        ? tenantInput || "Condor Engineering"
        : tenantInput || actor?.tenant || "Unassigned";

  if (state.userEditorMode === "edit" && state.editingUserId) {
    const editIndex = state.systemUsers.findIndex((user) => user.id === state.editingUserId);
    if (editIndex >= 0) {
      state.systemUsers[editIndex] = {
        ...state.systemUsers[editIndex],
        fullName,
        username,
        role: getCurrentSessionUser()?.id === state.editingUserId ? state.systemUsers[editIndex].role : nextRole,
        tenant,
        password,
      };
      state.selectedDirectoryUserId = state.editingUserId;
    }
  } else {
    state.systemUsers.push({
      id: `user-${Date.now()}`,
      fullName,
      username,
      role: nextRole,
      tenant,
      password,
      createdBy: actor?.id || "system",
    });
    state.selectedDirectoryUserId = state.systemUsers[state.systemUsers.length - 1].id;
  }

  if (elements.userCreateName) elements.userCreateName.value = "";
  if (elements.userCreateUsername) elements.userCreateUsername.value = "";
  if (elements.userCreateTenant) elements.userCreateTenant.value = "";
  if (elements.userCreatePassword) elements.userCreatePassword.value = "";
  if (elements.userCreatePasswordConfirm) elements.userCreatePasswordConfirm.value = "";
  return true;
}

function getActiveManualLayout() {
  return state.selectedManualLayer === "B" ? state.customAlternateLayerLayout : state.customLayerLayout;
}

function setActiveManualLayout(nextLayout) {
  if (state.selectedManualLayer === "B") {
    state.customAlternateLayerLayout = nextLayout;
    return;
  }
  state.customLayerLayout = nextLayout;
}

function normalizeInterlayerSelections(maxLayers, enabled) {
  const count = Math.max(0, maxLayers);
  const next = [];
  for (let i = 0; i < count; i += 1) {
    const current = state.interlayerSelections[i];
    next.push(enabled ? current !== false : false);
  }
  state.interlayerSelections = next;
  return next;
}

function countInterlayersBeforeLayer(config, layerIndex) {
  return config.interlayerSelections.slice(0, layerIndex + 1).filter(Boolean).length;
}

function totalInterlayers(config) {
  return config.interlayerSelections.filter(Boolean).length;
}

function getCompressedLayerHeight(config, layerIndex, totalLayers = config.maxLayers) {
  const ratio = Math.max(0, Number(config.layerCompressionRatio) || 0) / 100;
  const layersAbove = Math.max(0, totalLayers - layerIndex - 1);
  const factor = Math.max(0.6, 1 - ratio * layersAbove);
  return config.boxHeight * factor;
}

function getCompressedStackHeight(config, layerCount, totalLayers = config.maxLayers) {
  let sum = 0;
  for (let layer = 0; layer < layerCount; layer += 1) {
    sum += getCompressedLayerHeight(config, layer, totalLayers);
  }
  return sum;
}

function getInterlayerOffsetBelowLayer(config, layerIndex) {
  const interlayerThickness = config.interlayerEnabled ? config.interlayerThickness : 0;
  return countInterlayersBeforeLayer(config, layerIndex) * interlayerThickness;
}

function getLayerBaseZ(config, layerIndex, totalLayers = config.maxLayers) {
  return (
    config.palletHeight +
    getCompressedStackHeight(config, layerIndex, totalLayers) +
    getInterlayerOffsetBelowLayer(config, layerIndex)
  );
}

function getLayerCenterZ(config, layerIndex, totalLayers = config.maxLayers) {
  return getLayerBaseZ(config, layerIndex, totalLayers) + getCompressedLayerHeight(config, layerIndex, totalLayers) / 2;
}

function getInterlayerCenterZ(config, layerIndex, totalLayers = config.maxLayers) {
  const interlayerThickness = Math.max(config.interlayerThickness, 2);
  const previousInterlayers =
    config.interlayerSelections.slice(0, layerIndex).filter(Boolean).length *
    (config.interlayerEnabled ? config.interlayerThickness : 0);
  return config.palletHeight + getCompressedStackHeight(config, layerIndex, totalLayers) + previousInterlayers + interlayerThickness / 2;
}

function getTotalLoadHeight(config, totalLayers = config.maxLayers) {
  const totalInterlayerHeight = config.interlayerEnabled ? totalInterlayers(config) * config.interlayerThickness : 0;
  return config.palletHeight + getCompressedStackHeight(config, totalLayers, totalLayers) + totalInterlayerHeight;
}

function averagePose(poses) {
  return {
    x: round(poses.reduce((sum, pose) => sum + pose.x, 0) / poses.length),
    y: round(poses.reduce((sum, pose) => sum + pose.y, 0) / poses.length),
    z: round(poses.reduce((sum, pose) => sum + pose.z, 0) / poses.length),
    rx: poses[0].rx,
    ry: poses[0].ry,
    rz: poses[0].rz,
    grip: poses[0].grip,
  };
}

function getAllowedGripModes(config) {
  if (config.gripMode === "vacuum") {
    return ["vacuum"];
  }
  if (config.patternEngineId === "custom-manual") {
    return [config.gripMode];
  }
  return ["clamp-length", "clamp-width"];
}

function buildCycleTargets(placements, config = null) {
  const groups = new Map();
  placements.forEach((placement) => {
    if (!groups.has(placement.pickCycle)) {
      groups.set(placement.pickCycle, []);
    }
    groups.get(placement.pickCycle).push(placement);
  });

  return Array.from(groups.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([cycle, members], index) => ({
      id: index + 1,
      pickCycle: cycle,
      qty: members.length,
      gripMode: members[0].gripMode || "vacuum",
      layer: members[0].layer,
      pattern: members[0].pattern,
      assignedRobot: config?.overviewRobotAssignment || "",
      pickSource: config?.overviewPickSource || "",
      palletFrame: config?.overviewPalletFrame || "",
      members,
      placePose: averagePose(members.map((member) => member.placePose)),
      releasePose: averagePose(members.map((member) => member.releasePose)),
      approachPose: averagePose(members.map((member) => member.approachPose)),
      pickPose: members[0].pickPose,
    }));
}

function sortCycleMembersForGrip(cycleTarget) {
  return cycleTarget.members
    .map((member) => ({
      member,
      bounds: getPlacementToolBounds(member, cycleTarget.placePose.rz),
    }))
    .sort((a, b) => a.bounds.minY - b.bounds.minY)
    .map((entry) => entry.member);
}

function applyGripLayoutToPlacements(placements, config) {
  const cycleTargets = buildCycleTargets(placements, config);
  cycleTargets.forEach((cycleTarget) => {
    const sortedMembers = sortCycleMembersForGrip(cycleTarget);
    const layout = buildToolPickupLayout(
      { ...cycleTarget, members: sortedMembers },
      { ...config, gripMode: cycleTarget.gripMode || config.gripMode },
      config.boxLength,
      config.boxWidth,
    );

    sortedMembers.forEach((member, index) => {
      const layoutBox = layout.boxes[index];
      if (!layoutBox) {
        return;
      }

      const local = { x: layoutBox.x, y: layoutBox.y };
      const rotated = rotateXY(local, cycleTarget.placePose.rz);
      member.box.x = round(cycleTarget.placePose.x + rotated.x);
      member.box.y = round(cycleTarget.placePose.y + rotated.y);
      member.placePose.x = member.box.x;
      member.placePose.y = member.box.y;
      member.releasePose.x = member.box.x;
      member.releasePose.y = member.box.y;
      member.approachPose.x = member.box.x;
      member.approachPose.y = member.box.y;
    });
  });
}

function makeRecipeId() {
  return `recipe-${Date.now()}`;
}

function getRecipeById(recipeId) {
  return state.recipes.find((recipe) => recipe.id === recipeId) || null;
}

function getActiveRecipe() {
  return state.recipes.find((recipe) => recipe.id === state.selectedRecipeId) || null;
}

function getOverviewRecipe() {
  return getRecipeById(state.overviewRecipeId);
}

function buildLayerRowsFromManualLayout(layout, config) {
  if (!Array.isArray(layout) || !layout.length) {
    return [];
  }

  const groups = new Map();
  layout.forEach((placement) => {
    const rowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    if (!groups.has(rowId)) {
      groups.set(rowId, []);
    }
    groups.get(rowId).push(placement);
  });

  return Array.from(groups.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, placements]) => {
      const rotation = placements[0]?.rotation === 90 ? 90 : 0;
      const footprintLength = rotation === 90 ? config.boxWidth : config.boxLength;
      const minX = Math.min(...placements.map((placement) => placement.x - footprintLength / 2));
      return {
        rotation,
        countX: placements.length,
        offsetX: Math.max(0, minX + config.palletOverhang),
      };
    })
    .filter((row) => row.countX > 0);
}

function buildLearnedManualRecipes(baseConfig) {
  return state.recipes
    .filter((recipe) => recipe?.settings?.patternEngineId === "custom-manual")
    .map((recipe) => {
      const config = buildConfigFromRecipe(recipe) || baseConfig;
      const layerRows = buildLayerRowsFromManualLayout(recipe.settings.customLayerLayout || [], config);
      const secondaryLayerRows =
        recipe.settings.customOddLayer && Array.isArray(recipe.settings.customAlternateLayerLayout)
          ? buildLayerRowsFromManualLayout(recipe.settings.customAlternateLayerLayout, config)
          : [];

      if (!layerRows.length) {
        return null;
      }

      return {
        name: recipe.name,
        layerRows,
        secondaryLayerRows,
        alternateByLayer: recipe.settings.customAlternateLayers !== false,
      };
    })
    .filter(Boolean);
}

function withEngineLearning(config) {
  return {
    ...config,
    learnedManualRecipes: buildLearnedManualRecipes(config),
  };
}

function buildConfigFromRecipe(recipe) {
  if (!recipe || !recipe.settings) {
    return null;
  }

  const settings = recipe.settings;
  const productType = getProductType(settings.productTypeId || "carton");
  const installedGripper =
    getInstalledGripperById(settings.installedGripperId) ||
    getInstalledGripperById(state.selectedInstalledGripperId) ||
    state.systemInstalledGrippers?.[0] ||
    null;
  const gripperFamily = installedGripper?.family || settings.gripperToolType || "vacuum";
  const installedGripperSettings = installedGripper?.settings || {};
  const gripperDefaults = getGripperDefaults(gripperFamily);
  const preset = PALLET_PRESETS[settings.palletPreset] || PALLET_PRESETS["1200x800x150"];
  const robotResources = parsePositionResources(settings.systemRobotResources, [
    { id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 },
  ]);
  const pickResources = parsePositionResources(settings.systemPickResources, [
    { id: "PICK_1-1", name: "PICK_1", x: -1800, y: 1200 },
    { id: "PICK_2-2", name: "PICK_2", x: -1800, y: 0 },
    { id: "PICK_3-3", name: "PICK_3", x: -1800, y: -1200 },
  ]);
  const palletResources = parsePositionResources(settings.systemPalletResources, [
    { id: "PALLET_A-1", name: "PALLET_A", x: 1800, y: 900 },
    { id: "PALLET_B-2", name: "PALLET_B", x: 1800, y: -900 },
  ]);
  const robotControllerDefaults = buildRobotControllerDefaults(settings);
  const labelEngineId = settings.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID;
  return {
    palletLength: preset.length,
    palletWidth: preset.width,
    palletHeight: preset.height,
    productTypeId: productType.id,
    productShape: productType.shape,
    productDiameterMm: productType.diameterMm,
    boxLength: Number(settings.boxLength) || 400,
    boxWidth: Number(settings.boxWidth) || 250,
    boxHeight: Number(settings.boxHeight) || 220,
    maxLayers: Math.max(1, Math.floor(Number(settings.maxLayers) || 4)),
    boxMargin: Math.max(0, Number(settings.boxMargin) || 8),
    layerCompressionRatio: clamp(Number(settings.layerCompressionRatio) || 0, 0, 20),
    palletOverhang: Math.max(0, Number(settings.palletOverhang) || 0),
    patternEngineId: settings.patternEngineId || state.selectedEngineId || DEFAULT_PATTERN_ENGINE_ID,
    systemLabelEngine: labelEngineId,
    interlayerEnabled: Boolean(settings.interlayerEnabled),
    interlayerThickness: Number(settings.interlayerThickness) || 0,
    interlayerSelections: Array.isArray(settings.interlayerSelections)
      ? settings.interlayerSelections.map(Boolean)
      : [],
    offsetX: Number(settings.offsetX) || 0,
    offsetY: Number(settings.offsetY) || 0,
    gripMode: settings.gripMode || "vacuum",
    approachHeight: Number(settings.approachHeight) || 120,
    boxesPerPick: Math.max(1, Math.floor(Number(settings.boxesPerPick) || 1)),
    gripperLength: Number(installedGripperSettings.gripperLength ?? settings.gripperLength) || 900,
    gripperOverhang: clamp(Number(installedGripperSettings.gripperOverhang ?? settings.gripperOverhang) || 5, 0, 25),
    installedGripperId: installedGripper?.id || settings.installedGripperId || "",
    gripperToolType: gripperFamily || gripperDefaults.gripperToolType,
    gripperAssetId: installedGripper?.assetId || settings.gripperAssetId || "",
    gripperPhysicsEngineId: installedGripper?.physicsEngineId || gripperFamily,
    toolWidth: Number(installedGripperSettings.toolWidth ?? settings.toolWidth) || gripperDefaults.toolWidth,
    toolDepth: Number(installedGripperSettings.toolDepth ?? settings.toolDepth) || gripperDefaults.toolDepth,
    toolFrameHeight: Number(installedGripperSettings.toolFrameHeight ?? settings.toolFrameHeight) || gripperDefaults.toolFrameHeight,
    toolContactZ: Number(installedGripperSettings.toolContactZ ?? settings.toolContactZ) || gripperDefaults.toolContactZ,
    vacuumPadRows: Math.max(1, Math.floor(Number(installedGripperSettings.vacuumPadRows ?? settings.vacuumPadRows) || gripperDefaults.vacuumPadRows || 1)),
    vacuumPadCols: Math.max(1, Math.floor(Number(installedGripperSettings.vacuumPadCols ?? settings.vacuumPadCols) || gripperDefaults.vacuumPadCols || 1)),
    vacuumPadSpacingX: Math.max(0, Number(installedGripperSettings.vacuumPadSpacingX ?? settings.vacuumPadSpacingX) || gripperDefaults.vacuumPadSpacingX || 0),
    vacuumPadSpacingY: Math.max(0, Number(installedGripperSettings.vacuumPadSpacingY ?? settings.vacuumPadSpacingY) || gripperDefaults.vacuumPadSpacingY || 0),
    jawDepth: Math.max(0, Number(installedGripperSettings.jawDepth ?? settings.jawDepth) || gripperDefaults.jawDepth || 0),
    jawHeight: Math.max(0, Number(installedGripperSettings.jawHeight ?? settings.jawHeight) || gripperDefaults.jawHeight || 0),
    jawPadWidth: Math.max(0, Number(installedGripperSettings.jawPadWidth ?? settings.jawPadWidth) || gripperDefaults.jawPadWidth || 0),
    jawInset: Math.max(0, Number(installedGripperSettings.jawInset ?? settings.jawInset) || gripperDefaults.jawInset || 0),
    forkCount: Math.max(1, Math.floor(Number(installedGripperSettings.forkCount ?? settings.forkCount) || gripperDefaults.forkCount || 1)),
    forkLength: Math.max(0, Number(installedGripperSettings.forkLength ?? settings.forkLength) || gripperDefaults.forkLength || 0),
    forkWidth: Math.max(0, Number(installedGripperSettings.forkWidth ?? settings.forkWidth) || gripperDefaults.forkWidth || 0),
    forkSpacing: Math.max(0, Number(installedGripperSettings.forkSpacing ?? settings.forkSpacing) || gripperDefaults.forkSpacing || 0),
    bottomNailLength: Math.max(0, Number(installedGripperSettings.bottomNailLength ?? settings.bottomNailLength) || gripperDefaults.bottomNailLength || 0),
    bottomNailOffsetY: Number(installedGripperSettings.bottomNailOffsetY ?? settings.bottomNailOffsetY) || gripperDefaults.bottomNailOffsetY || 0,
    bottomNailThickness: Math.max(0, Number(installedGripperSettings.bottomNailThickness ?? settings.bottomNailThickness) || gripperDefaults.bottomNailThickness || 0),
    supportLedge: Math.max(0, Number(installedGripperSettings.supportLedge ?? settings.supportLedge) || gripperDefaults.supportLedge || 0),
    gripMin: Number(installedGripperSettings.gripMin ?? settings.gripMin) || gripperDefaults.gripMin,
    gripMax: Number(installedGripperSettings.gripMax ?? settings.gripMax) || gripperDefaults.gripMax,
    gripOpen: Number(installedGripperSettings.gripOpen ?? settings.gripOpen) || gripperDefaults.gripOpen,
    gripClose: Number(installedGripperSettings.gripClose ?? settings.gripClose) || gripperDefaults.gripClose,
    vacuumPadLength: Number(installedGripperSettings.vacuumPadLength ?? settings.vacuumPadLength) || gripperDefaults.vacuumPadLength,
    vacuumPadWidth: Number(installedGripperSettings.vacuumPadWidth ?? settings.vacuumPadWidth) || gripperDefaults.vacuumPadWidth,
    toolOrigin: {
      x: Number(settings.toolOriginX) || 0,
      y: Number(settings.toolOriginY) || 0,
      z: Number(settings.toolOriginZ) || 0,
    },
    pickPose: {
      x: Number(settings.pickX) || 0,
      y: Number(settings.pickY) || 0,
      z: Number(settings.pickZ) || 0,
      rx: 180,
      ry: 0,
      rz: Number(settings.pickRz) || 0,
    },
    systemPalletFrame: settings.systemPalletFrame || "PALLET_A,PALLET_B",
    systemPickFrame: settings.systemPickFrame || "PICK_1,PICK_2,PICK_3",
    systemPalletFrames: palletResources.map((resource) => resource.name),
    systemPickSources: pickResources.map((resource) => resource.name),
    systemRobotResourcesRaw: settings.systemRobotResources || "ROBOT_1,0,0,0,0,0,0",
    systemPickResourcesRaw: settings.systemPickResources || "PICK_1,-1800,1200,0,0,0,0\nPICK_2,-1800,0,0,0,0,0\nPICK_3,-1800,-1200,0,0,0,0",
    systemPalletResourcesRaw: settings.systemPalletResources || "PALLET_A,1800,900,0\nPALLET_B,1800,-900,0",
    systemRobotResources: robotResources,
    systemRobotControllers: normalizeRobotControllerConfigs(robotResources, settings.systemRobotControllers, robotControllerDefaults),
    systemPickSourceResources: pickResources,
    systemPalletFrameResources: palletResources,
    palletMetadata: normalizeLabelMetadata(settings.palletMetadata, {
      recipe,
    }),
    customLayerLayout: Array.isArray(settings.customLayerLayout)
      ? settings.customLayerLayout.map((placement) => ({
          x: Number(placement.x) || 0,
          y: Number(placement.y) || 0,
          rotation: placement.rotation === 90 ? 90 : 0,
          rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
          manualOffset: Boolean(placement.manualOffset),
        }))
      : [],
    customAlternateLayerLayout: Array.isArray(settings.customAlternateLayerLayout)
      ? settings.customAlternateLayerLayout.map((placement) => ({
          x: Number(placement.x) || 0,
          y: Number(placement.y) || 0,
          rotation: placement.rotation === 90 ? 90 : 0,
          rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
          manualOffset: Boolean(placement.manualOffset),
        }))
      : [],
    manualRowPickOverrides:
      settings.manualRowPickOverrides && typeof settings.manualRowPickOverrides === "object"
        ? Object.fromEntries(
            Object.entries(settings.manualRowPickOverrides).map(([rowId, value]) => [
              String(rowId),
              value === "auto" || value == null ? "auto" : Math.max(1, Math.floor(Number(value) || 1)),
            ]),
          )
        : {},
    customAlternateLayers: settings.customAlternateLayers !== false,
    customOddLayer: settings.customOddLayer === true,
    customPickOverlayEnabled: settings.customPickOverlayEnabled !== false,
    gripperAssetId: settings.gripperAssetId || "",
  };
}

function syncActiveGripperToolTypeFromUi() {
  const nextType =
      getSelectedInstalledGripper()?.family ||
      elements.gripperTypeSelect?.value ||
      "vacuum";
  state.activeGripperToolType = nextType;
}

function collectRecipeData() {
  syncActiveGripperToolTypeFromUi();
  const rawSettings = {
    palletPreset: elements.palletPreset.value,
    productTypeId: elements.productType?.value || "carton",
    boxLength: elements.boxLength.value,
    boxWidth: elements.boxWidth.value,
    boxHeight: elements.boxHeight.value,
    maxLayers: elements.maxLayers.value,
    boxMargin: elements.boxMargin.value,
    layerCompressionRatio: elements.layerCompressionRatio.value,
    palletOverhang: elements.palletOverhang.value,
    patternEngineId: elements.patternEngineSelect.value,
    systemLabelEngine: elements.systemLabelEngine?.value || state.selectedLabelEngineId || DEFAULT_LABEL_ENGINE_ID,
    interlayerEnabled: elements.interlayerEnabled.checked,
    interlayerThickness: elements.interlayerThickness.value,
    interlayerSelections: [...state.interlayerSelections],
    offsetX: elements.offsetX.value,
    offsetY: elements.offsetY.value,
    gripMode: elements.gripMode.value,
    approachHeight: elements.approachHeight.value,
    boxesPerPick: elements.boxesPerPick.value,
    gripperLength: elements.gripperLength.value,
    gripperOverhang: elements.gripperOverhang.value,
    installedGripperId: elements.recipeInstalledGripperSelect?.value || state.selectedInstalledGripperId || "",
    gripperToolType: getSelectedInstalledGripper()?.family || state.activeGripperToolType || "vacuum",
    gripperAssetId: getSelectedInstalledGripper()?.assetId || elements.gripperAssetSelect?.value || state.selectedGripperAssetId || "",
    toolWidth: elements.toolWidth.value,
    toolDepth: elements.toolDepth.value,
    toolFrameHeight: elements.toolFrameHeight.value,
    toolContactZ: elements.toolContactZ.value,
    vacuumPadRows: elements.vacuumPadRows.value,
    vacuumPadCols: elements.vacuumPadCols.value,
    vacuumPadSpacingX: elements.vacuumPadSpacingX.value,
    vacuumPadSpacingY: elements.vacuumPadSpacingY.value,
    jawDepth: elements.jawDepth.value,
    jawHeight: elements.jawHeight.value,
    jawPadWidth: elements.jawPadWidth.value,
    jawInset: elements.jawInset.value,
    forkCount: elements.forkCount.value,
    forkLength: elements.forkLength.value,
    forkWidth: elements.forkWidth.value,
    forkSpacing: elements.forkSpacing.value,
    bottomNailLength: elements.bottomNailLength.value,
    bottomNailOffsetY: elements.bottomNailOffsetY.value,
    bottomNailThickness: elements.bottomNailThickness.value,
    supportLedge: elements.supportLedge.value,
    gripMin: elements.gripMin.value,
    gripMax: elements.gripMax.value,
    gripOpen: elements.gripOpen.value,
    gripClose: elements.gripClose.value,
    vacuumPadLength: elements.vacuumPadLength.value,
    vacuumPadWidth: elements.vacuumPadWidth.value,
    toolOriginX: elements.toolOriginX.value,
    toolOriginY: elements.toolOriginY.value,
    toolOriginZ: elements.toolOriginZ.value,
    pickX: elements.pickX.value,
    pickY: elements.pickY.value,
    pickZ: elements.pickZ.value,
    pickRz: elements.pickRz.value,
    palletMetadata: collectPalletMetadataFromUi(
      elements.systemLabelEngine?.value || state.selectedLabelEngineId || DEFAULT_LABEL_ENGINE_ID,
      {
        recipe: {
          id: state.selectedRecipeId || makeRecipeId(),
          name: elements.recipeName.value.trim() || `Recipe ${state.recipes.length + 1}`,
        },
        fallbackMetadata: getActiveRecipe()?.settings?.palletMetadata,
      },
    ),
    customLayerLayout: state.customLayerLayout.map((placement) => ({
      ...placement,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    })),
    customAlternateLayerLayout: state.customAlternateLayerLayout.map((placement) => ({
      ...placement,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    })),
    manualRowPickOverrides: { ...state.manualRowPickOverrides },
    customAlternateLayers: elements.customAlternateLayers?.checked ?? state.customAlternateLayers,
    customOddLayer: elements.customOddLayer?.checked ?? state.customOddLayer,
    customPickOverlayEnabled: elements.customPickOverlayToggle?.checked ?? state.customPickOverlayEnabled,
  };
  return {
    id: state.selectedRecipeId || makeRecipeId(),
    name: elements.recipeName.value.trim() || `Recipe ${state.recipes.length + 1}`,
    selectedPatternId: state.selectedPatternId,
    settings: getRecipeScopedSettings(rawSettings),
  };
}

function getRecipeScopedSettings(settings = {}) {
  const blockedPrefixes = ["systemRobot", "systemPlc", "systemEdge", "systemGateway", "systemUser", "systemApp", "systemUi"];
  const blockedKeys = new Set([
    "settingsUnlocked",
    "selectedRecipeId",
    "selectedPatternId",
    "overviewRecipeId",
    "overviewRobotAssignment",
    "overviewPickSource",
    "overviewPalletFrame",
    "systemPalletFrame",
    "systemPickFrame",
    "systemRobotResources",
    "systemPickResources",
    "systemPalletResources",
    "systemLabelEngine",
    "systemDebugMode",
    "systemAutoLogoutMinutes",
    "systemAllowRobotWrite",
    "systemAllowRemoteBackup",
    "systemShow3dOverlays",
    "systemConfigTab",
    "systemDefaultTab",
    "systemCellName",
    "systemOutboundFormat",
    "systemInstalledGrippers",
    "selectedInstalledGripperId",
  ]);
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => !blockedKeys.has(key) && !blockedPrefixes.some((prefix) => key.startsWith(prefix))),
  );
}

function applyRecipe(recipe) {
  if (!recipe) {
    return;
  }
  const currentSettings = collectPersistedSettings();
  const recipeSettings = getRecipeScopedSettings(recipe.settings || {});
  const preservedActiveTab = state.activeTab;
  const preservedSystemConfigTab = state.systemConfigTab;
  applyPersistedSettings({
    ...currentSettings,
    ...recipeSettings,
    selectedPatternId: recipe.selectedPatternId || currentSettings.selectedPatternId,
    currentRecipeName: recipe.name || currentSettings.currentRecipeName,
  }, { applyDefaultTabSelection: false });
  state.activeTab = preservedActiveTab;
  state.systemConfigTab = preservedSystemConfigTab;
  const recipeInstalledGripperId = typeof recipe.settings?.installedGripperId === "string" ? recipe.settings.installedGripperId : "";
  syncSelectedInstalledGripperId(recipeInstalledGripperId);
  renderInstalledGripperSelects(state.selectedInstalledGripperId);
  const recipeInstalledGripper = getSelectedInstalledGripper();
  const recipeGripperToolType = recipeInstalledGripper?.family || recipe.settings?.gripperToolType || state.activeGripperToolType || "vacuum";
  setActiveGripperToolType(recipeGripperToolType);
  state.selectedGripperAssetId = recipeInstalledGripper?.assetId || (typeof recipe.settings?.gripperAssetId === "string" ? recipe.settings.gripperAssetId : "");
  state.selectedPatternId = recipe.selectedPatternId || state.selectedPatternId;
  state.selectedRecipeId = recipe.id;
  elements.recipeName.value = recipe.name;
}

function renderRecipeLibrary() {
  renderPatternEngineOptions();
  renderProductTypeOptions(getActiveRecipe()?.settings?.productTypeId || elements.productType?.value || "carton");
  renderInstalledGripperSelects(getActiveRecipe()?.settings?.installedGripperId || state.selectedInstalledGripperId || "");
  const recipeOptions = ['<option value="">Unsaved current setup</option>']
    .concat(
      state.recipes.map(
        (recipe) => `<option value="${escapeHtml(recipe.id)}" ${recipe.id === state.selectedRecipeId ? "selected" : ""}>${escapeHtml(recipe.name)}</option>`,
      ),
    )
    .join("");

  const overviewOptions = ['<option value="">Current live setup</option>']
    .concat(
      state.recipes.map(
        (recipe) => `<option value="${escapeHtml(recipe.id)}" ${recipe.id === state.overviewRecipeId ? "selected" : ""}>${escapeHtml(recipe.name)}</option>`,
      ),
    )
    .join("");

  elements.recipeSelect.innerHTML = recipeOptions;
  elements.overviewRecipeSelect.innerHTML = overviewOptions;
  const activeRecipe = getActiveRecipe();
  const overviewRecipe = getOverviewRecipe();
  const currentConfig = getInputs();
  const overviewConfig = buildConfigFromRecipe(overviewRecipe) || currentConfig;
  const overviewEngine = getPatternEngine(overviewConfig.patternEngineId);
  const overviewInstalledGripper = getInstalledGripperById(overviewConfig.installedGripperId) || getSelectedInstalledGripper(overviewConfig);
  const robots = currentConfig.systemRobotResources?.map((resource) => resource.name) || ["ROBOT_1"];
  const pickSources = currentConfig.systemPickSourceResources?.map((resource) => resource.name) || currentConfig.systemPickSources || ["PICK_1"];
  const palletFrames =
    currentConfig.systemPalletFrameResources?.map((resource) => resource.name) || currentConfig.systemPalletFrames || ["PALLET_A"];
  const selectedRobot = state.overviewRobotAssignment || elements.overviewRobotAssignment?.value || robots[0];
  const selectedPickSource = state.overviewPickSource || elements.overviewPickSource?.value || pickSources[0];
  const selectedPalletFrame = state.overviewPalletFrame || elements.overviewPalletFrame?.value || palletFrames[0];

  state.overviewRobotAssignment = selectedRobot;
  state.overviewPickSource = selectedPickSource;
  state.overviewPalletFrame = selectedPalletFrame;

  if (elements.overviewRobotAssignment) {
    elements.overviewRobotAssignment.innerHTML = robots
      .map((robot) => `<option value="${escapeHtml(robot)}" ${robot === selectedRobot ? "selected" : ""}>${escapeHtml(robot)}</option>`)
      .join("");
  }
  if (elements.overviewPickSource) {
    elements.overviewPickSource.innerHTML = pickSources
      .map((pickSource) => `<option value="${escapeHtml(pickSource)}" ${pickSource === selectedPickSource ? "selected" : ""}>${escapeHtml(pickSource)}</option>`)
      .join("");
  }
  if (elements.overviewPalletFrame) {
    elements.overviewPalletFrame.innerHTML = palletFrames
      .map((palletFrame) => `<option value="${escapeHtml(palletFrame)}" ${palletFrame === selectedPalletFrame ? "selected" : ""}>${escapeHtml(palletFrame)}</option>`)
      .join("");
  }

  elements.activeRecipeBanner.textContent = overviewRecipe ? overviewRecipe.name : activeRecipe ? activeRecipe.name : "Unsaved recipe";
  elements.overviewInfo.innerHTML = [
    { label: "Engine", value: overviewEngine.name },
    { label: "Pattern", value: state.overviewPatterns.find((pattern) => pattern.id === state.overviewPatternId)?.name || "-" },
    { label: "Assigned robot", value: selectedRobot || "-" },
    { label: "Installed gripper", value: overviewInstalledGripper?.name || "-" },
    { label: "Pick source", value: selectedPickSource || "-" },
    { label: "Pallet frame", value: selectedPalletFrame || "-" },
    { label: "Cycles", value: state.overviewCycleTargets.length || 0 },
    { label: "Boxes", value: state.overviewPlacements.length || 0 },
  ]
    .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
    .join("");
}

function selectRecipeById(recipeId) {
  state.selectedRecipeId = recipeId;
  const recipe = getRecipeById(recipeId);
  if (recipe) {
    applyRecipe(recipe);
  } else {
    elements.recipeName.value = "";
  }
  render();
  savePersistedSettings();
}

function callOverviewRecipeById(recipeId) {
  state.overviewRecipeId = recipeId;
  render();
  savePersistedSettings();
}

function renderPatternEngineOptions() {
  const currentValue = elements.patternEngineSelect.value || state.selectedEngineId || DEFAULT_PATTERN_ENGINE_ID;
  elements.patternEngineSelect.innerHTML = PATTERN_ENGINES.map(
    (engine) =>
      `<option value="${engine.id}" ${engine.id === currentValue ? "selected" : ""}>${engine.name}</option>`,
  ).join("");
  if (!PATTERN_ENGINES.some((engine) => engine.id === elements.patternEngineSelect.value)) {
    elements.patternEngineSelect.value = DEFAULT_PATTERN_ENGINE_ID;
  }
  state.selectedEngineId = elements.patternEngineSelect.value || DEFAULT_PATTERN_ENGINE_ID;
}

function getCurrentLabelEngineId(config = null) {
  return (
    config?.systemLabelEngine ||
    elements.systemLabelEngine?.value ||
    state.selectedLabelEngineId ||
    DEFAULT_LABEL_ENGINE_ID
  );
}

function renderLabelEngineOptions(selectedValue = null) {
  if (!elements.systemLabelEngine) {
    return;
  }
  const currentValue = selectedValue || getCurrentLabelEngineId();
  elements.systemLabelEngine.innerHTML = LABEL_ENGINES.map(
    (engine) => `<option value="${engine.id}" ${engine.id === currentValue ? "selected" : ""}>${engine.name}</option>`,
  ).join("");
  if (!LABEL_ENGINES.some((engine) => engine.id === elements.systemLabelEngine.value)) {
    elements.systemLabelEngine.value = DEFAULT_LABEL_ENGINE_ID;
  }
  state.selectedLabelEngineId = elements.systemLabelEngine.value || DEFAULT_LABEL_ENGINE_ID;
}

function collectPalletMetadataFromUi(engineId = null, context = null) {
  const source = {
    ...(context?.fallbackMetadata && typeof context.fallbackMetadata === "object"
      ? normalizeLabelMetadata(context.fallbackMetadata, context || {})
      : {}),
  };
  getLabelFieldDefinitions().forEach((field) => {
    const input = document.getElementById(`palletMetadata_${field.id}`);
    if (!input) {
      return;
    }
    if (field.type === "number") {
      source[field.id] = input.value === "" ? "" : Number(input.value);
      return;
    }
    source[field.id] = input.value ?? "";
  });
  return normalizeLabelMetadata(source, context || {});
}

function renderPalletMetadataPanel(config) {
  if (!elements.recipePalletMetadataFields) {
    return;
  }
  const engine = getLabelEngine(config.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID);
  const metadata = normalizeLabelMetadata(config.palletMetadata, {
    recipe: getActiveRecipe(),
    config,
  });
  const fields = getLabelFieldDefinitions();

  if (elements.recipeMetadataEngineInfo) {
    elements.recipeMetadataEngineInfo.textContent = engine.description || "";
  }

  elements.recipePalletMetadataFields.innerHTML = fields
    .map((field) => {
      const value = metadata[field.id] ?? "";
      const disabledAttr = state.settingsUnlocked ? "" : "disabled";
      const lockableAttr = 'data-lockable="true"';
      const placeholderAttr = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : "";
      const minAttr = field.min !== undefined ? ` min="${field.min}"` : "";
      const maxAttr = field.max !== undefined ? ` max="${field.max}"` : "";
      const stepAttr = field.step !== undefined ? ` step="${field.step}"` : "";
      const rowsAttr = field.rows ? ` rows="${field.rows}"` : "";
      const maxLengthAttr = field.maxLength ? ` maxlength="${field.maxLength}"` : "";
      const inputHtml =
        field.type === "textarea"
          ? `<textarea id="palletMetadata_${field.id}" ${lockableAttr}${rowsAttr}${maxLengthAttr}${placeholderAttr} ${disabledAttr}>${escapeHtml(value)}</textarea>`
          : `<input id="palletMetadata_${field.id}" ${lockableAttr} type="${field.type || "text"}" value="${escapeHtml(value)}"${minAttr}${maxAttr}${stepAttr}${maxLengthAttr}${placeholderAttr} ${disabledAttr} />`;
      const helpText = field.helpText ? `<p class="help-text">${escapeHtml(field.helpText)}</p>` : "";
      return `
        <label class="full-row pallet-metadata-field">
          <span>${escapeHtml(field.label)}</span>
          ${inputHtml}
          ${helpText}
        </label>
      `;
    })
    .join("");
}

function renderInterlayerControls(config) {
  const layerCount = Math.max(0, config.maxLayers);
  if (!layerCount) {
    elements.interlayerPanel.innerHTML = '<p class="help-text">No layers configured.</p>';
    return;
  }

  elements.interlayerPanel.innerHTML = config.interlayerSelections
    .map((enabled, index) => `
      <label class="interlayer-row">
        <span>Interlayer under layer ${index + 1}</span>
        <input type="checkbox" data-lockable="true" data-interlayer-index="${index}" ${enabled ? "checked" : ""} ${config.interlayerEnabled && state.settingsUnlocked ? "" : "disabled"} />
      </label>
    `)
    .join("");

  elements.interlayerPanel.querySelectorAll("input[data-interlayer-index]").forEach((input) => {
    input.addEventListener("change", () => {
      const idx = Number(input.dataset.interlayerIndex);
      state.interlayerSelections[idx] = input.checked;
      render();
      savePersistedSettings();
    });
  });
}

function buildPatternCandidates(config) {
  const layerPatterns = [
    makeMaxDensityPattern(config),
    makePocketFillPattern(config),
    makeInterlockedMixedLayersPattern(config),
    makeGridPattern(config, "columns", 0),
    makeGridPattern(config, "rotated-columns", 90),
    makeBrickPattern(config),
    makeWovenPattern(config),
    makeHybridPattern(config),
  ].filter(Boolean);

  return layerPatterns
    .map((pattern) => scorePattern(pattern, config))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((pattern, index) => ({ ...pattern, id: `${pattern.type}-${index}` }));
}

function isHostPatternEngine(engineId) {
  return (
    engineId === "legacy-heuristic" ||
    engineId === "custom-manual" ||
    engineId === "research-layered" ||
    engineId === "research-geometric"
  );
}

function buildClientFallbackPatternCandidates(engineId, config) {
  if (engineId === "custom-manual") {
    const buildManualAlternatePlacements = (items, currentConfig) =>
      items.map((placement) => {
        const footprintLength = placement.rotation === 90 ? currentConfig.boxWidth : currentConfig.boxLength;
        const footprintWidth = placement.rotation === 90 ? currentConfig.boxLength : currentConfig.boxWidth;
        return {
          ...placement,
          x: clamp(
            currentConfig.palletLength - placement.x,
            footprintLength / 2,
            currentConfig.palletLength - footprintLength / 2,
          ),
          y: clamp(
            currentConfig.palletWidth - placement.y,
            footprintWidth / 2,
            currentConfig.palletWidth - footprintWidth / 2,
          ),
          rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
        };
      });
    const placements = Array.isArray(config?.customLayerLayout)
      ? config.customLayerLayout.map((placement) => ({
          x: Number(placement.x) || 0,
          y: Number(placement.y) || 0,
          length: Number(config?.boxLength) || 0,
          width: Number(config?.boxWidth) || 0,
          rotation: placement.rotation === 90 ? 90 : 0,
          rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
        }))
      : [];
    const alternateInput = Array.isArray(config?.customAlternateLayerLayout)
      ? config.customAlternateLayerLayout.map((placement) => ({
          x: Number(placement.x) || 0,
          y: Number(placement.y) || 0,
          length: Number(config?.boxLength) || 0,
          width: Number(config?.boxWidth) || 0,
          rotation: placement.rotation === 90 ? 90 : 0,
          rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
        }))
      : [];
    const alternatePlacements =
      config?.customAlternateLayers !== false
        ? config?.customOddLayer === true && alternateInput.length
          ? alternateInput
          : buildManualAlternatePlacements(placements, config)
        : placements;
    const palletArea = (Number(config?.palletLength) || 0) * (Number(config?.palletWidth) || 0);
    const utilization =
      palletArea > 0
        ? (placements.length * (Number(config?.boxLength) || 0) * (Number(config?.boxWidth) || 0)) / palletArea
        : 0;
    return [
      {
        id: "custom-manual-0",
        type: "custom-manual",
        name: "Manual First Layer",
        description: "Uses the boxes you place in the editor as the first-layer template and repeats that recipe through the stack.",
        placements,
        primaryPlacements: placements,
        secondaryPlacements: alternatePlacements,
        layerRows: null,
        boxesPerLayer: placements.length,
        footprintUtilization: utilization,
        stability: clamp(0.82 + Math.min(0.16, placements.length * 0.01), 0.82, 0.98),
        score: placements.length * 1000 + utilization * 100,
        engineId: "custom-manual",
        engineName: "Custom Manual",
        customEditable: true,
        alternateByLayer: config?.customAlternateLayers !== false,
        usesCustomOddLayer: config?.customOddLayer === true,
      },
    ];
  }
  return buildPatternCandidates(config);
}

function buildPatternHostPayload(config) {
  return {
    palletLength: Number(config?.palletLength) || 0,
    palletWidth: Number(config?.palletWidth) || 0,
    palletHeight: Number(config?.palletHeight) || 0,
    boxLength: Number(config?.boxLength) || 0,
    boxWidth: Number(config?.boxWidth) || 0,
    boxHeight: Number(config?.boxHeight) || 0,
    maxLayers: Number(config?.maxLayers) || 0,
    boxMargin: Number(config?.boxMargin) || 0,
    palletOverhang: Number(config?.palletOverhang) || 0,
    customLayerLayout: Array.isArray(config?.customLayerLayout) ? config.customLayerLayout : [],
    customAlternateLayerLayout: Array.isArray(config?.customAlternateLayerLayout) ? config.customAlternateLayerLayout : [],
    customAlternateLayers: config?.customAlternateLayers !== false,
    customOddLayer: config?.customOddLayer === true,
  };
}

function buildHostPatternCacheKey(engineId, patternPayload) {
  return `${engineId || DEFAULT_PATTERN_ENGINE_ID}:${JSON.stringify(patternPayload || {})}`;
}

const HOST_RETRY_COOLDOWN_MS = 5000;

function hostRequestIsCoolingDown(failures, cacheKey) {
  return Number(failures?.[cacheKey] || 0) > Date.now();
}

function recordHostRequestFailure(failures, cacheKey) {
  failures[cacheKey] = Date.now() + HOST_RETRY_COOLDOWN_MS;
}

function requestHostPatterns(engineId, patternPayload, cacheKey) {
  if (!isHostPatternEngine(engineId)) {
    return;
  }
  if (state.hostPatternRequests[cacheKey] || hostRequestIsCoolingDown(state.hostPatternFailures, cacheKey)) {
    return;
  }
  state.hostPatternRequests[cacheKey] = true;
  hostBuildPatternCandidates({ engineId, config: patternPayload })
    .then((result) => {
      state.hostPatternCache[cacheKey] = Array.isArray(result?.patterns) ? result.patterns : [];
      delete state.hostPatternFailures[cacheKey];
      render();
    })
    .catch((error) => {
      console.error("Host pattern build failed:", error);
      delete state.hostPatternCache[cacheKey];
      recordHostRequestFailure(state.hostPatternFailures, cacheKey);
    })
    .finally(() => {
      delete state.hostPatternRequests[cacheKey];
    });
}

function getResolvedPatternCandidates(engineId, config) {
  if (!isHostPatternEngine(engineId)) {
    return {
      patterns: buildClientFallbackPatternCandidates(engineId, config),
      loading: false,
    };
  }
  const patternPayload = buildPatternHostPayload(config);
  const cacheKey = buildHostPatternCacheKey(engineId, patternPayload);
  if (Object.prototype.hasOwnProperty.call(state.hostPatternCache, cacheKey)) {
    return {
      patterns: state.hostPatternCache[cacheKey],
      loading: false,
    };
  }
  requestHostPatterns(engineId, patternPayload, cacheKey);
  return {
    patterns: buildClientFallbackPatternCandidates(engineId, config),
    loading: false,
    pendingHost: true,
  };
}

function buildHostPlanPayload(config, pattern) {
  const selectedGripperAsset = getSelectedGripperAsset(config);
  return {
    config: {
      maxLayers: Number(config?.maxLayers) || 0,
      layerCompressionRatio: Number(config?.layerCompressionRatio) || 0,
      palletHeight: Number(config?.palletHeight) || 0,
      interlayerEnabled: Boolean(config?.interlayerEnabled),
      interlayerThickness: Number(config?.interlayerThickness) || 0,
      interlayerSelections: Array.isArray(config?.interlayerSelections) ? config.interlayerSelections : [],
      boxHeight: Number(config?.boxHeight) || 0,
      boxLength: Number(config?.boxLength) || 0,
      boxWidth: Number(config?.boxWidth) || 0,
      offsetX: Number(config?.offsetX) || 0,
      offsetY: Number(config?.offsetY) || 0,
      approachHeight: Number(config?.approachHeight) || 0,
      gripClose: Number(config?.gripClose) || 0,
      gripOpen: Number(config?.gripOpen) || 0,
      gripMode: config?.gripMode || "vacuum",
      boxesPerPick: Number(config?.boxesPerPick) || 1,
      pickPose: config?.pickPose || { x: 0, y: 0, z: 0, rx: 180, ry: 0, rz: 0 },
      overviewRobotAssignment: config?.overviewRobotAssignment || "",
      overviewPickSource: config?.overviewPickSource || "",
      overviewPalletFrame: config?.overviewPalletFrame || "",
      palletLength: Number(config?.palletLength) || 0,
      palletWidth: Number(config?.palletWidth) || 0,
      palletOverhang: Number(config?.palletOverhang) || 0,
      boxMargin: Number(config?.boxMargin) || 0,
    },
    pattern,
    gripperAsset: selectedGripperAsset,
  };
}

function buildHostPlanCacheKey(config, pattern) {
  return JSON.stringify(buildHostPlanPayload(config, pattern));
}

function buildLocalRecipePlan(pattern, config) {
  const placements = buildPlan(pattern, config);
  const cycleTargets = buildCycleTargets(placements, config);
  return { placements, cycleTargets };
}

function requestHostRecipePlan(config, pattern, cacheKey) {
  if (state.hostPlanRequests[cacheKey] || hostRequestIsCoolingDown(state.hostPlanFailures, cacheKey)) {
    return;
  }
  state.hostPlanRequests[cacheKey] = true;
  hostBuildRecipePlan(buildHostPlanPayload(config, pattern))
    .then((result) => {
      state.hostPlanCache[cacheKey] = {
        placements: Array.isArray(result?.placements) ? result.placements : [],
        cycleTargets: Array.isArray(result?.cycleTargets) ? result.cycleTargets : [],
        gripperTransfer: result?.gripperTransfer || null,
      };
      delete state.hostPlanFailures[cacheKey];
      render();
    })
    .catch((error) => {
      console.error("Host recipe plan failed:", error);
      delete state.hostPlanCache[cacheKey];
      recordHostRequestFailure(state.hostPlanFailures, cacheKey);
    })
    .finally(() => {
      delete state.hostPlanRequests[cacheKey];
    });
}

function buildHostGripperTransferPayload(config) {
  return {
    config: {
      boxLength: Number(config?.boxLength) || 0,
      boxWidth: Number(config?.boxWidth) || 0,
      boxHeight: Number(config?.boxHeight) || 0,
      boxesPerPick: Number(config?.boxesPerPick) || 1,
      gripMode: config?.gripMode || "vacuum",
      pickPose: config?.pickPose || { x: 0, y: 0, z: 0, rx: 180, ry: 0, rz: 0 },
      toolWidth: Number(config?.toolWidth) || 0,
      toolDepth: Number(config?.toolDepth) || 0,
      toolFrameHeight: Number(config?.toolFrameHeight) || 0,
      toolContactZ: Number(config?.toolContactZ) || 0,
    },
    asset: getSelectedGripperAsset(config),
  };
}

function buildHostGripperTransferCacheKey(config) {
  return JSON.stringify(buildHostGripperTransferPayload(config));
}

function requestHostGripperTransfer(config, cacheKey) {
  if (
    state.hostGripperTransferRequests[cacheKey] ||
    hostRequestIsCoolingDown(state.hostGripperTransferFailures, cacheKey)
  ) {
    return;
  }
  state.hostGripperTransferRequests[cacheKey] = true;
  hostEvaluateGripperTransfer(buildHostGripperTransferPayload(config))
    .then((result) => {
      state.hostGripperTransferCache[cacheKey] = result || null;
      delete state.hostGripperTransferFailures[cacheKey];
      render();
    })
    .catch((error) => {
      console.error("Host gripper transfer failed:", error);
      delete state.hostGripperTransferCache[cacheKey];
      recordHostRequestFailure(state.hostGripperTransferFailures, cacheKey);
    })
    .finally(() => {
      delete state.hostGripperTransferRequests[cacheKey];
    });
}

function getResolvedGripperTransfer(config) {
  const cacheKey = buildHostGripperTransferCacheKey(config);
  if (Object.prototype.hasOwnProperty.call(state.hostGripperTransferCache, cacheKey)) {
    return state.hostGripperTransferCache[cacheKey];
  }
  requestHostGripperTransfer(config, cacheKey);
  return null;
}

function getResolvedRecipePlan(pattern, config) {
  const cacheKey = buildHostPlanCacheKey(config, pattern);
  if (Object.prototype.hasOwnProperty.call(state.hostPlanCache, cacheKey)) {
    return state.hostPlanCache[cacheKey];
  }
  requestHostRecipePlan(config, pattern, cacheKey);
  return buildLocalRecipePlan(pattern, config);
}

function buildPlacementsFromRows(rows, config) {
  const placements = [];
  let yCursor = -config.palletOverhang;

  rows.forEach((row) => {
    const footprintLength = row.rotation === 90 ? config.boxWidth : config.boxLength;
    const footprintWidth = row.rotation === 90 ? config.boxLength : config.boxWidth;
    const pitchX = footprintLength + config.boxMargin;
    const offsetX = row.offsetX || 0;
    const startX = -config.palletOverhang + offsetX;

    for (let ix = 0; ix < row.countX; ix += 1) {
      const x = startX + ix * pitchX + footprintLength / 2;
      if (
        x - footprintLength / 2 < -config.palletOverhang ||
        x + footprintLength / 2 > config.palletLength + config.palletOverhang
      ) {
        continue;
      }

      placements.push({
        x,
        y: yCursor + footprintWidth / 2,
        length: config.boxLength,
        width: config.boxWidth,
        rotation: row.rotation,
      });
    }

    yCursor += footprintWidth + config.boxMargin;
  });

  return placements;
}

function rotateRows(rows) {
  return rows.map((row) => ({
    ...row,
    rotation: row.rotation === 90 ? 0 : 90,
  }));
}

function buildLayerPlacementsForPattern(pattern, config, layerIndex) {
  if (pattern.primaryLayerRows?.length && pattern.secondaryLayerRows?.length) {
    const rows = layerIndex % 2 === 1 ? pattern.secondaryLayerRows : pattern.primaryLayerRows;
    return buildPlacementsFromRows(rows, config);
  }

  if (pattern.primaryPlacements?.length && pattern.secondaryPlacements?.length) {
    const placements = layerIndex % 2 === 1 ? pattern.secondaryPlacements : pattern.primaryPlacements;
    return placements.map((placement) => ({ ...placement }));
  }

  if (pattern.layerRows?.length) {
    const rows =
      pattern.alternateByLayer && layerIndex % 2 === 1
        ? rotateRows(pattern.layerRows)
        : pattern.layerRows;
    return buildPlacementsFromRows(rows, config);
  }

  const useRotatedLayer = pattern.alternateByLayer && layerIndex % 2 === 1;
  if (useRotatedLayer && pattern.type === "hybrid") {
    const alternatePattern = makeGridPattern(config, "alternate", 90);
    return alternatePattern ? alternatePattern.placements : pattern.placements;
  }

  if (!useRotatedLayer) {
    return pattern.placements;
  }

  return pattern.placements.map((placement) => ({
    ...placement,
    rotation: ((placement.rotation || 0) + 90) % 180,
  }));
}

function makeMaxDensityPattern(config) {
  const margin = config.boxMargin;
  const rowOptions = buildRowOptions(config, margin);

  if (!rowOptions.length) {
    return null;
  }

  const widthLimit = Math.floor(config.palletWidth + config.palletOverhang * 2);
  const dp = Array.from({ length: widthLimit + 1 }, () => null);
  dp[0] = { boxes: 0, rows: [] };

  for (let usedWidth = 0; usedWidth <= widthLimit; usedWidth += 1) {
    const current = dp[usedWidth];
    if (!current) {
      continue;
    }

    rowOptions.forEach((option) => {
      const nextWidth = usedWidth + option.rowHeight;
      if (nextWidth > widthLimit) {
        return;
      }

      const candidate = {
        boxes: current.boxes + option.countX,
        rows: [...current.rows, option],
      };

      const existing = dp[nextWidth];
      const candidateMixed = countMixedRows(candidate.rows);
      const existingMixed = existing ? countMixedRows(existing.rows) : -1;
      const candidateFullness = totalRowFullness(candidate.rows);
      const existingFullness = existing ? totalRowFullness(existing.rows) : -1;

      if (
        !existing ||
        candidate.boxes > existing.boxes ||
        (candidate.boxes === existing.boxes && candidateMixed > existingMixed) ||
        (candidate.boxes === existing.boxes && candidateMixed === existingMixed && candidateFullness > existingFullness)
      ) {
        dp[nextWidth] = candidate;
      }
    });
  }

  const best = dp.reduce((acc, entry) => {
    if (!entry) {
      return acc;
    }
    if (!acc) {
      return entry;
    }
    const entryMixed = countMixedRows(entry.rows);
    const accMixed = countMixedRows(acc.rows);
    const entryFullness = totalRowFullness(entry.rows);
    const accFullness = totalRowFullness(acc.rows);
    if (entry.boxes !== acc.boxes) {
      return entry.boxes > acc.boxes ? entry : acc;
    }
    if (entryMixed !== accMixed) {
      return entryMixed > accMixed ? entry : acc;
    }
    if (entryFullness !== accFullness) {
      return entryFullness > accFullness ? entry : acc;
    }
    return totalRowHeight(entry.rows) < totalRowHeight(acc.rows) ? entry : acc;
  }, null);

  if (!best?.rows?.length || best.boxes < 1) {
    return null;
  }

  const placements = buildPlacementsFromRows(best.rows, config);

  return {
    type: "max-density",
    name: "Max Density",
    description: "Builds each layer from the row combination that fits the most boxes on the pallet.",
    layerRows: best.rows.map((row) => ({
      rotation: row.rotation,
      countX: row.countX,
      offsetX: 0,
    })),
    placements,
    boxesPerLayer: placements.length,
    footprintUtilization:
      (placements.length * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: countMixedRows(best.rows) > 0 ? 0.95 : 0.9,
  };
}

function makePocketFillPattern(config) {
  const margin = config.boxMargin;
  const rowOptions = buildRowOptions(config, margin);
  if (!rowOptions.length) {
    return null;
  }

  const rows = [];
  let usedWidth = 0;
  let previousRotation = null;

  while (true) {
    const remainingWidth = config.palletWidth - usedWidth;
    const candidates = rowOptions
      .filter((option) => option.rowHeight <= remainingWidth)
      .sort((a, b) => {
        if (a.rotation !== b.rotation) {
          if (previousRotation === null) {
            return a.rotation - b.rotation;
          }
          return a.rotation === previousRotation ? 1 : -1;
        }
        if (a.countX !== b.countX) {
          return b.countX - a.countX;
        }
        return b.fullness - a.fullness;
      });

    const selected = candidates[0];
    if (!selected) {
      break;
    }

    const maxUsedLength =
      selected.countX * selected.footprintLength + Math.max(0, selected.countX - 1) * margin;
    const freeLength = Math.max(0, config.palletLength + config.palletOverhang * 2 - maxUsedLength);
    const centeredOffset = freeLength / 2;

    rows.push({
      rotation: selected.rotation,
      countX: selected.countX,
      offsetX: centeredOffset,
      fullness: selected.fullness,
    });

    usedWidth += selected.rowHeight;
    previousRotation = selected.rotation;

    if (remainingWidth - selected.rowHeight < Math.min(config.boxWidth, config.boxLength)) {
      break;
    }
  }

  if (!rows.length) {
    return null;
  }

  const placements = buildPlacementsFromRows(rows, config);
  return {
    type: "pocket-fill",
    name: "Pocket Fill",
    description: "Centers partial rows and alternates orientations to fill leftover pallet pockets more intelligently.",
    layerRows: rows.map((row) => ({
      rotation: row.rotation,
      countX: row.countX,
      offsetX: row.offsetX,
    })),
    placements,
    boxesPerLayer: placements.length,
    footprintUtilization:
      (placements.length * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: countMixedRows(rows) > 0 ? 0.96 : 0.91,
  };
}

function makeInterlockedMixedLayersPattern(config) {
  const primary = makePocketFillPattern(config);
  if (!primary?.layerRows?.length) {
    return null;
  }

  const secondaryRows = buildSecondaryLayerRows(primary.layerRows, config);
  const primaryPlacements = buildPlacementsFromRows(primary.layerRows, config);
  const secondaryPlacements = buildPlacementsFromRows(secondaryRows, config);
  const boxesPerLayer = Math.min(primaryPlacements.length, secondaryPlacements.length);

  if (boxesPerLayer < 1) {
    return null;
  }

  return {
    type: "interlocked-mixed-layers",
    name: "Interlocked Mixed Layers",
    description: "Alternates two mixed-row layer recipes with centered and shifted rows, closer to real palletizing examples.",
    primaryLayerRows: primary.layerRows,
    secondaryLayerRows: secondaryRows,
    placements: primaryPlacements,
    boxesPerLayer,
    footprintUtilization:
      (boxesPerLayer * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: 0.98,
    alternateByLayer: true,
  };
}

function buildSecondaryLayerRows(rows, config) {
  return rows.map((row, index) => {
    const footprintLength = row.rotation === 90 ? config.boxWidth : config.boxLength;
    const pitch = footprintLength + config.boxMargin;
    const shiftedOffset = row.offsetX + (index % 2 === 0 ? pitch / 2 : 0);
    const maxOffset = Math.max(
      0,
      config.palletLength + config.palletOverhang * 2 - (row.countX * footprintLength + Math.max(0, row.countX - 1) * config.boxMargin),
    );

    return {
      rotation: row.rotation === 90 ? 0 : 90,
      countX: row.countX,
      offsetX: clamp(shiftedOffset, 0, maxOffset),
    };
  });
}

function buildRowOptions(config, margin) {
  const families = [
    {
      rotation: 0,
      rowHeight: config.boxWidth + margin,
      boxPitch: config.boxLength + margin,
      footprintLength: config.boxLength,
      footprintWidth: config.boxWidth,
      maxCount: getCountForSpan(config.palletLength, config.boxLength, margin, config.palletOverhang),
    },
    {
      rotation: 90,
      rowHeight: config.boxLength + margin,
      boxPitch: config.boxWidth + margin,
      footprintLength: config.boxWidth,
      footprintWidth: config.boxLength,
      maxCount: getCountForSpan(config.palletLength, config.boxWidth, margin, config.palletOverhang),
    },
  ].filter((family) => family.maxCount > 0 && family.rowHeight <= config.palletWidth + config.palletOverhang * 2);

  return families.flatMap((family) => {
    const options = [];
    for (let countX = 1; countX <= family.maxCount; countX += 1) {
      options.push({
        ...family,
        countX,
        usedLength: countX * family.footprintLength + Math.max(0, countX - 1) * margin,
        fullness: countX / family.maxCount,
      });
    }
    return options;
  });
}

function countMixedRows(rows) {
  if (!rows.length) {
    return 0;
  }
  let changes = 0;
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].rotation !== rows[index - 1].rotation) {
      changes += 1;
    }
  }
  return changes;
}

function totalRowHeight(rows) {
  return rows.reduce((sum, row) => sum + row.rowHeight, 0);
}

function totalRowFullness(rows) {
  return rows.reduce((sum, row) => sum + (row.fullness || 0), 0);
}

function validatePatternForGrip(pattern, config) {
  try {
  if (config.gripMode === "vacuum") {
    return {
      ...pattern,
      validation: {
        valid: true,
        reason: "Vacuum mode",
      },
    };
  }

  const cycleTargets = getRepresentativeCycleTargets(pattern, config);

  const invalidCycle = cycleTargets.find((cycleTarget) => {
    const gripCheck = getCycleGripCheck(cycleTarget, config);
    return !gripCheck.valid;
  });

  if (invalidCycle) {
    const gripCheck = getCycleGripCheck(invalidCycle, config);
    return {
      ...pattern,
      validation: {
        valid: false,
        reason: gripCheck.reason,
      },
    };
  }

  return {
    ...pattern,
    validation: {
      valid: true,
      reason: "Grip-valid pattern",
    },
  };
  } catch (error) {
    return {
      ...pattern,
      validation: {
        valid: true,
        reason: "Validation fallback",
      },
    };
  }
}

function makeGridPattern(config, type, rotationDeg) {
  const rotated = rotationDeg === 90;
  const footprintLength = rotated ? config.boxWidth : config.boxLength;
  const footprintWidth = rotated ? config.boxLength : config.boxWidth;
  const countX = getCountForSpan(config.palletLength, footprintLength, config.boxMargin, config.palletOverhang);
  const countY = getCountForSpan(config.palletWidth, footprintWidth, config.boxMargin, config.palletOverhang);
  if (countX < 1 || countY < 1) {
    return null;
  }

  const placements = [];
  for (let ix = 0; ix < countX; ix += 1) {
    for (let iy = 0; iy < countY; iy += 1) {
      placements.push({
        x: -config.palletOverhang + ix * (footprintLength + config.boxMargin) + footprintLength / 2,
        y: -config.palletOverhang + iy * (footprintWidth + config.boxMargin) + footprintWidth / 2,
        length: footprintLength,
        width: footprintWidth,
        rotation: rotationDeg,
      });
    }
  }

  return {
    type,
    name: rotationDeg === 90 ? "Rotated Columns" : "Columns",
    description: rotated
      ? "Uniform 90 degree rotation for denser transverse loading."
      : "Uniform aligned stacking for simple, robust palletizing.",
    placements,
    boxesPerLayer: placements.length,
    footprintUtilization:
      (placements.length * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: rotated ? 0.86 : 0.9,
  };
}

function makeBrickPattern(config) {
  const margin = config.boxMargin;
  const baseCols = getCountForSpan(config.palletLength, config.boxLength, margin, config.palletOverhang);
  const rows = getCountForSpan(config.palletWidth, config.boxWidth, margin, config.palletOverhang);
  if (baseCols < 1 || rows < 1) {
    return null;
  }

  const placements = [];
  for (let iy = 0; iy < rows; iy += 1) {
    const pitchX = config.boxLength + margin;
    const pitchY = config.boxWidth + margin;
    const offset = iy % 2 === 1 ? pitchX / 2 : 0;
    for (let ix = 0; ix < baseCols; ix += 1) {
      const centerX = -config.palletOverhang + ix * pitchX + config.boxLength / 2 + offset;
      if (
        centerX - config.boxLength / 2 >= -config.palletOverhang &&
        centerX + config.boxLength / 2 <= config.palletLength + config.palletOverhang
      ) {
        placements.push({
          x: centerX,
          y: -config.palletOverhang + iy * pitchY + config.boxWidth / 2,
          length: config.boxLength,
          width: config.boxWidth,
          rotation: 0,
        });
      }
    }
  }

  if (!placements.length) {
    return null;
  }

  return {
    type: "brick",
    name: "Brick Offset",
    description: "Alternate row offsets improve lock-in and reduce column weakness.",
    placements,
    boxesPerLayer: placements.length,
    footprintUtilization:
      (placements.length * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: 0.96,
  };
}

function makeWovenPattern(config) {
  const rows = [];
  let yCursor = -config.palletOverhang;
  let rowIndex = 0;
  const margin = config.boxMargin;

  while (true) {
    const rotation = rowIndex % 2 === 0 ? 0 : 90;
    const footprintLength = rotation === 90 ? config.boxWidth : config.boxLength;
    const footprintWidth = rotation === 90 ? config.boxLength : config.boxWidth;

    if (yCursor + footprintWidth > config.palletWidth + config.palletOverhang) {
      break;
    }

    const countX = getCountForSpan(config.palletLength, footprintLength, margin, config.palletOverhang);
    if (countX < 1) {
      break;
    }

    rows.push({
      rotation,
      countX,
      offsetX: 0,
    });
    yCursor += footprintWidth + margin;
    rowIndex += 1;
  }

  if (!rows.length) {
    return null;
  }

  const placements = buildPlacementsFromRows(rows, config);

  return {
    type: "woven",
    name: "Woven Rows",
    description: "Alternates box orientation by row to create an interlocked, grip-friendly layer.",
    layerRows: rows,
    placements,
    boxesPerLayer: placements.length,
    footprintUtilization:
      (placements.length * config.boxLength * config.boxWidth) /
      (config.palletLength * config.palletWidth),
    stability: 0.94,
  };
}

function makeHybridPattern(config) {
  const woven = makeWovenPattern(config);
  const gridA = makeGridPattern(config, "hybrid-a", 0);
  const gridB = makeGridPattern(config, "hybrid-b", 90);
  const candidates = [woven, gridA, gridB].filter(Boolean);
  if (!candidates.length) {
    return null;
  }

  const primary = candidates.reduce((best, current) => (current.boxesPerLayer > best.boxesPerLayer ? current : best));
  return {
    type: "hybrid",
    name: "Alternating Layers",
    description: "Alternates layer orientation to improve stack stability across the height.",
    placements: primary.placements,
    layerRows: primary.layerRows || null,
    boxesPerLayer: primary.boxesPerLayer,
    footprintUtilization: primary.footprintUtilization,
    stability: Math.min(1, primary.stability + 0.06),
    alternateByLayer: true,
  };
}

function scorePattern(pattern, config) {
  const verticalFactor = Math.min(1, config.maxLayers / 6);
  const densityFactor = Math.min(1, pattern.boxesPerLayer / Math.max(1, Math.floor((config.palletLength * config.palletWidth) / (config.boxLength * config.boxWidth))));
  const score =
    pattern.footprintUtilization * 0.45 +
    pattern.stability * 0.2 +
    densityFactor * 0.25 +
    verticalFactor * 0.1;
  return { ...pattern, score };
}

function getCountForSpan(span, footprint, margin, overhang = 0) {
  if (footprint <= 0 || span < footprint) {
    return 0;
  }
  return Math.floor((span + margin + overhang * 2) / (footprint + margin));
}

function rotateXY(point, degrees) {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos,
  };
}

function getGripBatchMetrics(placement, config) {
  const boxLength = placement.length;
  const boxWidth = placement.width;

  if (config.gripMode === "clamp-width") {
    return {
      rowPitch: boxWidth,
      slotPitch: boxLength,
    };
  }

  return {
    rowPitch: boxLength,
    slotPitch: boxWidth,
  };
}

function getBatchFitForMode(items, mode, config) {
  const allowedGripperLength = config.gripperLength * (1 + config.gripperOverhang / 100);
  const autoPickEnabled = config.patternEngineId === "custom-manual";
  const maxBoxes = autoPickEnabled ? Math.max(1, items.length) : Math.max(1, config.boxesPerPick);
  const workingConfig = { ...config, gripMode: mode };
  const gap = 16;
  let batchLength = 0;
  let batchWidth = 0;
  let count = 0;

  for (let idx = 0; idx < items.length && count < maxBoxes; idx += 1) {
    const preview = getPreviewBoxSize(
      {
        box: {
          length: config.boxLength,
          width: config.boxWidth,
        },
      },
      workingConfig,
    );
    const nextLength = batchLength + preview.length + (count > 0 ? gap : 0);
    const nextWidth = Math.max(batchWidth, preview.width);
    const widthValid =
      mode === "vacuum"
        ? true
        : nextWidth >= config.gripMin && nextWidth <= config.gripMax && config.gripClose >= nextWidth;
    const lengthValid = mode === "vacuum" ? true : nextLength <= allowedGripperLength;

    if (!widthValid || !lengthValid) {
      break;
    }

    batchLength = nextLength;
    batchWidth = nextWidth;
    count += 1;
  }

  return {
    mode,
    count,
    batchLength,
    batchWidth,
  };
}

function getPlacementToolBounds(placement, toolAngle) {
  const corners = getBoxFootprintCorners(placement.box).map((corner) => rotateXY(corner, -toolAngle));
  return corners.reduce(
    (acc, corner) => ({
      minX: Math.min(acc.minX, corner.x),
      maxX: Math.max(acc.maxX, corner.x),
      minY: Math.min(acc.minY, corner.y),
      maxY: Math.max(acc.maxY, corner.y),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );
}

function assignPickCyclesForLayer(placements, config, cycleBase) {
  if (
    config.patternEngineId === "custom-manual" &&
    placements.length > 0 &&
    placements.every((placement) => Number.isFinite(Number(placement.manualRowId || placement.rowId)))
  ) {
    let cycle = cycleBase;
    const rowGroups = getManualRowGroupingForPlacements(placements);

    rowGroups.forEach((rowGroup) => {
      for (let index = 0; index < rowGroup.placements.length; ) {
        const remaining = rowGroup.placements.slice(index).map((placement) => ({ placement }));
        const bestFit = getAllowedGripModes(config)
          .map((mode) => getBatchFitForMode(remaining, mode, config))
          .reduce((best, current) => {
            if (!best) {
              return current;
            }
            if (current.count !== best.count) {
            return current.count > best.count ? current : best;
          }
          return current.batchLength < best.batchLength ? current : best;
        }, null);

        const feasibleCount = Math.max(1, bestFit?.count || 1);
        const requestedCount =
          rowGroup.pickOverride === "auto" ? feasibleCount : Math.max(1, Number(rowGroup.pickOverride) || 1);
        const batchCount = Math.min(requestedCount, feasibleCount, rowGroup.placements.length - index);
        cycle += 1;
        rowGroup.placements.slice(index, index + batchCount).forEach((placement) => {
          placement.pickCycle = cycle;
          placement.gripMode = bestFit?.mode || config.gripMode;
        });
        index += batchCount;
      }
    });

    return cycle;
  }

  const rowGroupsMap = new Map();
  placements.forEach((placement) => {
    const toolAngle = placement.placePose.rz;
    const bounds = getPlacementToolBounds(placement, toolAngle);
    const metrics = getGripBatchMetrics(
      {
        length: placement.box.length,
        width: placement.box.width,
      },
      config,
    );
    const rowCenter = (bounds.minX + bounds.maxX) / 2;
    const rowKey = Math.round(rowCenter / Math.max(1, metrics.rowPitch));
    const angleKey = Math.round(toolAngle);
    const groupKey = `${angleKey}:${rowKey}`;

    if (!rowGroupsMap.has(groupKey)) {
      rowGroupsMap.set(groupKey, {
        anchor: rowKey * metrics.rowPitch,
        toolAngle,
        rowPitch: metrics.rowPitch,
        slotPitch: metrics.slotPitch,
        items: [],
      });
    }

    rowGroupsMap.get(groupKey).items.push({
      placement,
      bounds,
    });
  });

  const rowGroups = Array.from(rowGroupsMap.values()).sort((a, b) => {
    const angleDiff = a.toolAngle - b.toolAngle;
    if (Math.abs(angleDiff) > 0.1) {
      return angleDiff;
    }
    return a.anchor - b.anchor;
  });

  let cycle = cycleBase;
  rowGroups.forEach((group) => {
    group.items.sort((a, b) => a.bounds.minY - b.bounds.minY);
    for (let index = 0; index < group.items.length; ) {
      let nextIndex = index + 1;
      let currentMaxY = group.items[index].bounds.maxY;
      const contiguousItems = [group.items[index]];

      while (nextIndex < group.items.length) {
        const candidate = group.items[nextIndex];
        const edgeGap = candidate.bounds.minY - currentMaxY;
        if (edgeGap > group.slotPitch * 0.35) {
          break;
        }
        contiguousItems.push(candidate);
        currentMaxY = Math.max(currentMaxY, candidate.bounds.maxY);
        nextIndex += 1;
      }

      const bestFit = getAllowedGripModes(config)
        .map((mode) => getBatchFitForMode(contiguousItems, mode, config))
        .reduce((best, current) => {
          if (!best) {
            return current;
          }
          if (current.count !== best.count) {
            return current.count > best.count ? current : best;
          }
          return current.batchLength < best.batchLength ? current : best;
        }, null);

      const batchCount = Math.max(1, bestFit?.count || 1);
      cycle += 1;
      contiguousItems.slice(0, batchCount).forEach((entry) => {
        entry.placement.pickCycle = cycle;
        entry.placement.gripMode = bestFit?.mode || config.gripMode;
      });
      index += batchCount;
    }
  });

  return cycle;
}

function buildPlan(pattern, config) {
  const placements = [];
  let cycleBase = 0;

  for (let layer = 0; layer < config.maxLayers; layer += 1) {
    const compressedHeight = getCompressedLayerHeight(config, layer, config.maxLayers);
    const zCenter = getLayerCenterZ(config, layer, config.maxLayers);

    const sourcePlacements = buildLayerPlacementsForPattern(pattern, config, layer);

    const layerPlacements = sourcePlacements.map((placement, index) => {
      const rotation = placement.rotation;
      const placePose = {
        x: round(placement.x + config.offsetX),
        y: round(placement.y + config.offsetY),
        z: round(zCenter),
        rx: config.pickPose.rx,
        ry: config.pickPose.ry,
        rz: round(config.pickPose.rz + rotation + gripRotationOffset(config.gripMode)),
      };
      const pickPose = {
        ...config.pickPose,
        rz: round(config.pickPose.rz + gripRotationOffset(config.gripMode)),
        grip: round(config.gripClose),
      };
      const placePoseWithGrip = {
        ...placePose,
        grip: round(config.gripClose),
      };
      const releasePose = buildReleasePose(placePoseWithGrip, config);

      return {
        id: placements.length + index + 1,
        layer: layer + 1,
        sequenceInLayer: index + 1,
        pattern: pattern.name,
        pickCycle: 0,
        gripMode: config.gripMode,
        manualRowId: placement.rowId || placement.manualRowId || null,
        box: {
          x: placement.x + config.offsetX,
          y: placement.y + config.offsetY,
          z: zCenter,
          length: config.boxLength,
          width: config.boxWidth,
          height: compressedHeight,
          rotation,
        },
        pickPose,
        placePose: placePoseWithGrip,
        releasePose,
        approachPose: {
          ...placePoseWithGrip,
          z: round(placePose.z + config.approachHeight),
        },
      };
    });

    cycleBase = assignPickCyclesForLayer(layerPlacements, config, cycleBase);
    layerPlacements.forEach((placement, index) => {
      placement.id = placements.length + index + 1;
    });
    placements.push(...layerPlacements);
  }

  return placements;
}

function gripRotationOffset(mode) {
  return 0;
}

function buildReleasePose(placePose, config) {
  return {
    x: placePose.x,
    y: placePose.y,
    z: placePose.z,
    rx: placePose.rx,
    ry: placePose.ry,
    rz: placePose.rz,
    grip: round(config.gripOpen),
  };
}

function render() {
  const baseConfig = getInputs();
  normalizeCustomLayerLayout(baseConfig);
  const config = baseConfig;
  applySystemUiSettings(config);
  applyLanguage(config);
  const canSeeRecipeDebug = getRoleRank(getCurrentAuthorityRole()) >= getRoleRank("engineer") && Boolean(config.systemDebugMode);
  if (elements.recipeDebugScenePanel) {
    elements.recipeDebugScenePanel.classList.toggle("hidden", !canSeeRecipeDebug);
  }
  if (elements.recipeDebugWorkspace) {
    elements.recipeDebugWorkspace.classList.toggle("hidden", !canSeeRecipeDebug);
  }
  state.selectedEngineId = config.patternEngineId || DEFAULT_PATTERN_ENGINE_ID;
  state.selectedLabelEngineId = config.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID;
  const selectedEngine = getPatternEngine(state.selectedEngineId);
  const selectedPatternSource = getResolvedPatternCandidates(state.selectedEngineId, config);
  state.patterns = selectedPatternSource.patterns;
  if (!state.patterns.length) {
    renderNoFit();
    return;
  }

  if (!state.selectedPatternId || !state.patterns.some((pattern) => pattern.id === state.selectedPatternId)) {
    state.selectedPatternId = state.patterns[0].id;
  }

  const selectedPattern = state.patterns.find((pattern) => pattern.id === state.selectedPatternId);
  const selectedPlan = getResolvedRecipePlan(selectedPattern, config);
  state.placements = selectedPlan.placements;
  state.cycleTargets = selectedPlan.cycleTargets;

  const overviewRecipe = getOverviewRecipe();
  const overviewBaseConfig = buildConfigFromRecipe(overviewRecipe) || config;
  const overviewConfig = {
    ...overviewBaseConfig,
    systemPalletFrame: config.systemPalletFrame,
    systemPickFrame: config.systemPickFrame,
    systemPalletFrames: config.systemPalletFrames,
    systemPickSources: config.systemPickSources,
    systemRobotResourcesRaw: config.systemRobotResourcesRaw,
    systemPickResourcesRaw: config.systemPickResourcesRaw,
    systemPalletResourcesRaw: config.systemPalletResourcesRaw,
    systemRobotResources: config.systemRobotResources,
    systemRobotControllers: config.systemRobotControllers,
    systemPickSourceResources: config.systemPickSourceResources,
    systemPalletFrameResources: config.systemPalletFrameResources,
    overviewRobotAssignment: config.overviewRobotAssignment,
    overviewPickSource: config.overviewPickSource,
    overviewPalletFrame: config.overviewPalletFrame,
  };
  const overviewEngineId = overviewConfig.patternEngineId || config.patternEngineId || DEFAULT_PATTERN_ENGINE_ID;
  const overviewPatternSource = getResolvedPatternCandidates(overviewEngineId, overviewConfig);
  if (overviewPatternSource.loading) {
    state.overviewPatterns = [];
    state.overviewPatternId = null;
    state.overviewPlacements = [];
    state.overviewCycleTargets = [];
  } else {
    state.overviewPatterns = overviewPatternSource.patterns;
  }
  if (!state.overviewPatterns.length) {
    state.overviewPatternId = null;
    state.overviewPlacements = [];
    state.overviewCycleTargets = [];
  } else {
    const requestedOverviewPatternId = overviewRecipe?.selectedPatternId || state.selectedPatternId;
    if (!requestedOverviewPatternId || !state.overviewPatterns.some((pattern) => pattern.id === requestedOverviewPatternId)) {
      state.overviewPatternId = state.overviewPatterns[0].id;
    } else {
      state.overviewPatternId = requestedOverviewPatternId;
    }
    const overviewPattern = state.overviewPatterns.find((pattern) => pattern.id === state.overviewPatternId);
    const overviewPlan = getResolvedRecipePlan(overviewPattern, overviewConfig);
    state.overviewPlacements = overviewPlan.placements;
    state.overviewCycleTargets = overviewPlan.cycleTargets;
  }

  if (state.selectedTargetIndex >= state.overviewCycleTargets.length) {
    state.selectedTargetIndex = 0;
  }
  if (state.selectedRecipeCycleIndex >= state.cycleTargets.length) {
    state.selectedRecipeCycleIndex = 0;
  }

  renderInterlayerControls(config);
  syncSettingsLock();
  renderRecipeLibrary();
  renderSummary(
    state.overviewPatterns.find((pattern) => pattern.id === state.overviewPatternId) || selectedPattern,
    overviewConfig,
  );
  renderPatternCards(selectedPattern, selectedEngine);
  renderCustomPatternEditor(config);
  renderRecipeCycleControl();
  renderTargets();
  renderPose();
  renderPalletMetadataPanel(config);
  drawScene(overviewConfig);
  drawOverviewCellLayout(overviewConfig);
  drawRecipeScene(config);
  renderGripperInfo(config);
  if (canSeeRecipeDebug) {
    drawGripper(config);
  }
  renderGripperEditor(config);
  renderSystemConfiguration(config);
  syncTabs();
}

function getCycleGripCheck(cycleTarget, config) {
  if (!cycleTarget) {
    return { valid: false, reason: "No cycle target" };
  }

  const firstMember = cycleTarget.members[0];
  const fallbackLength = firstMember ? firstMember.box.length : config.boxLength;
  const fallbackWidth = firstMember ? firstMember.box.width : config.boxWidth;
  const pickupLayout = buildToolPickupLayout(
    cycleTarget,
    { ...config, gripMode: cycleTarget.gripMode || config.gripMode },
    fallbackLength,
    fallbackWidth,
  );
  const batchLength = pickupLayout.totalLength;
  const batchWidth = pickupLayout.totalWidth;
  const allowedGripperLength = config.gripperLength * (1 + config.gripperOverhang / 100);

  if (batchLength > allowedGripperLength) {
    return { valid: false, reason: "Exceeds gripper length" };
  }
  if (batchWidth < config.gripMin || batchWidth > config.gripMax) {
    return { valid: false, reason: "Out of Dgrip range" };
  }
  if (config.gripClose < batchWidth) {
    return { valid: false, reason: "Grip close over-compresses box" };
  }

  return {
    valid: true,
    reason: "Grip-valid pattern",
  };
}

function getCycleCollisionCheck(cycleTarget, config) {
  if (!cycleTarget?.members?.length) {
    return { valid: true, reason: "No collision" };
  }

  const allPlacements = (cycleTarget.allPlacements || state.placements).filter((placement) => placement.layer === cycleTarget.layer);
  if (!allPlacements.length) {
    return { valid: true, reason: "No collision" };
  }

  const fallbackLength = cycleTarget.members[0].box.length;
  const fallbackWidth = cycleTarget.members[0].box.width;
  const pickupLayout = buildToolPickupLayout(
    cycleTarget,
    { ...config, gripMode: cycleTarget.gripMode || config.gripMode },
    fallbackLength,
    fallbackWidth,
  );
  const halfGripOpen = Math.max(pickupLayout.totalWidth, config.gripOpen) / 2;
  const halfGripLength = pickupLayout.totalLength / 2;
  const envelopeCorners = [
    { x: -halfGripOpen, y: -halfGripLength },
    { x: halfGripOpen, y: -halfGripLength },
    { x: halfGripOpen, y: halfGripLength },
    { x: -halfGripOpen, y: halfGripLength },
  ].map((corner) => {
    const rotated = rotateXY(corner, cycleTarget.placePose.rz);
    return {
      x: cycleTarget.placePose.x + rotated.x,
      y: cycleTarget.placePose.y + rotated.y,
    };
  });

  const envMinX = Math.min(...envelopeCorners.map((corner) => corner.x));
  const envMaxX = Math.max(...envelopeCorners.map((corner) => corner.x));
  const envMinY = Math.min(...envelopeCorners.map((corner) => corner.y));
  const envMaxY = Math.max(...envelopeCorners.map((corner) => corner.y));
  const memberIds = new Set(cycleTarget.members.map((member) => member.id));

  const collides = allPlacements.some((placement) => {
    if (memberIds.has(placement.id)) {
      return false;
    }
    const corners = getBoxFootprintCorners(placement.box);
    const minX = Math.min(...corners.map((corner) => corner.x));
    const maxX = Math.max(...corners.map((corner) => corner.x));
    const minY = Math.min(...corners.map((corner) => corner.y));
    const maxY = Math.max(...corners.map((corner) => corner.y));
    const overlapXY = !(maxX <= envMinX || minX >= envMaxX || maxY <= envMinY || minY >= envMaxY);
    const isAlreadyPlaced = placement.sequenceInLayer < Math.min(...cycleTarget.members.map((member) => member.sequenceInLayer));
    return overlapXY && isAlreadyPlaced;
  });

  return collides
    ? { valid: false, reason: "Gripper collision on placed boxes" }
    : { valid: true, reason: "No collision" };
}

function getRepresentativeCycleTargets(pattern, config) {
  const placements = buildPlan(pattern, {
    ...config,
    maxLayers: 1,
  });
  const cycleTargets = buildCycleTargets(placements).map((cycle) => ({ ...cycle, allPlacements: placements }));
  if (!cycleTargets.length) {
    return [];
  }

  const maxQty = Math.max(...cycleTargets.map((cycle) => cycle.qty));
  return cycleTargets.filter((cycle) => cycle.qty === Math.min(config.boxesPerPick, maxQty));
}

function renderNoFit() {
  elements.patternCards.innerHTML =
    '<article class="pattern-card"><h3>No valid pattern</h3><p>Adjust pallet or box dimensions so at least one carton fits on the pallet footprint.</p></article>';
  elements.targetsTable.innerHTML = "";
  elements.summaryStats.innerHTML = "";
  if (elements.poseOutput) {
    elements.poseOutput.innerHTML = "";
  }
  if (elements.releaseOutput) {
    elements.releaseOutput.innerHTML = "";
  }
  elements.gripperInfo.innerHTML = "";
  renderPalletMetadataPanel(getInputs());
  clearCanvas(elements.sceneCanvas, "No valid palletizing layout.");
  clearCanvas(elements.recipeSceneCanvas, "No valid recipe preview.");
  if (elements.gripperCanvas) {
    clearCanvas(elements.gripperCanvas, "No valid gripper preview.");
  }
}

function clearCanvas(canvas, message) {
  if (!canvas) {
    return;
  }
  resizeCanvas(canvas, 640, 420);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#95a8b2";
  ctx.font = "18px IBM Plex Sans";
  ctx.fillText(message, 28, 46);
}

function renderSummary(pattern, config) {
  const totalBoxes = state.overviewPlacements.length;
  const totalCycles = state.overviewCycleTargets.length;
  const loadHeight = getTotalLoadHeight(config);
  const picksPerLayer = Number.isFinite(Number(pattern?.estimatedPicksPerLayer))
    ? Number(pattern.estimatedPicksPerLayer)
    : "-";
  const derivedBoxesPerPick =
    state.overviewCycleTargets.length > 0
      ? Math.max(...state.overviewCycleTargets.map((target) => target.qty))
      : config.boxesPerPick;
  const boxesPerPickLabel =
    (config.patternEngineId || state.selectedEngineId) === "custom-manual"
      ? `Auto (${derivedBoxesPerPick})`
      : config.boxesPerPick;
  const stats = [
    { label: "Boxes / layer", value: pattern.boxesPerLayer },
    { label: "Total boxes", value: totalBoxes },
    { label: "Robot cycles", value: totalCycles },
    { label: "Picks / layer", value: picksPerLayer },
    { label: "Boxes / pick", value: boxesPerPickLabel },
    { label: "Compression", value: `${round(config.layerCompressionRatio, 1)}% / layer` },
    { label: "Offset", value: `${config.offsetX}, ${config.offsetY}` },
    { label: "Load height", value: `${round(loadHeight)} mm` },
  ];

  elements.summaryStats.innerHTML = stats
    .map((item) => `<div class="stat-chip"><span>${item.label}</span><strong>${item.value}</strong></div>`)
    .join("");

  if (elements.loadRecipeToRobotBtn) {
    elements.loadRecipeToRobotBtn.disabled = !Boolean(state.overviewRecipeId);
  }
}

function renderPatternCards(selectedPattern, engine) {
  elements.patternCards.innerHTML = state.patterns
    .map((pattern) => {
      const isActive = pattern.id === selectedPattern.id;
      const picksPerLayer = Number.isFinite(Number(pattern.estimatedPicksPerLayer))
        ? Number(pattern.estimatedPicksPerLayer)
        : "-";
      return `
        <article class="pattern-card ${isActive ? "active" : ""} ${pattern.customEditable ? "custom-manual" : ""}">
          <p class="eyebrow">${escapeHtml(engine?.name || pattern.engineName || "Pattern engine")}</p>
          <h3>${escapeHtml(pattern.name)}</h3>
          <p>${escapeHtml(pattern.description)}</p>
          <div class="pattern-metrics">
            <div class="metric"><span>Boxes / layer</span><strong>${pattern.boxesPerLayer}</strong></div>
            <div class="metric"><span>Picks / layer</span><strong>${picksPerLayer}</strong></div>
            <div class="metric"><span>Stability</span><strong>${Math.round(pattern.stability * 100)}%</strong></div>
            <div class="metric"><span>Utilization</span><strong>${Math.round(pattern.footprintUtilization * 100)}%</strong></div>
            <div class="metric"><span>Score</span><strong>${pattern.score.toFixed(2)}</strong></div>
          </div>
          <button type="button" data-pattern="${escapeHtml(pattern.id)}">${isActive ? "Selected" : "Use pattern"}</button>
        </article>
      `;
    })
    .join("");

  elements.patternCards.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedPatternId = button.dataset.pattern;
      state.selectedTargetIndex = 0;
      state.selectedRecipeCycleIndex = 0;
      render();
    });
  });
}

function renderTargets() {
  elements.targetIndex.min = state.overviewCycleTargets.length ? "1" : "0";
  elements.targetIndex.max = `${Math.max(1, state.overviewCycleTargets.length)}`;
  elements.targetIndex.value = `${state.selectedTargetIndex + 1}`;

  elements.targetsTable.innerHTML = state.overviewCycleTargets
    .map((target, index) => {
      const active = index === state.selectedTargetIndex ? ' class="active-row"' : "";
      return `
        <tr${active} data-target-index="${index}">
          <td>${target.id}</td>
          <td>${target.pickCycle}</td>
          <td>${target.qty}</td>
          <td>${target.layer}</td>
          <td>${escapeHtml(target.pattern)}</td>
          <td>${escapeHtml(target.assignedRobot || "-")}</td>
          <td>${escapeHtml(target.pickSource || "-")}</td>
          <td>${escapeHtml(target.palletFrame || "-")}</td>
          <td>${target.placePose.x}</td>
          <td>${target.placePose.y}</td>
          <td>${target.placePose.z}</td>
          <td>${target.placePose.rz}</td>
          <td>${target.placePose.grip}</td>
        </tr>
      `;
    })
    .join("");

  elements.targetsTable.querySelectorAll("tr").forEach((row) => {
    row.addEventListener("click", () => {
      state.selectedTargetIndex = Number(row.dataset.targetIndex || 0);
      renderPose();
      renderTargets();
      const overviewConfig = buildConfigFromRecipe(getOverviewRecipe()) || getInputs();
      drawScene(overviewConfig);
    });
  });
}

function renderRecipeCycleControl() {
  if (!elements.recipeCycleIndex) {
    return;
  }
  const count = Math.max(1, state.cycleTargets.length);
  elements.recipeCycleIndex.min = "1";
  elements.recipeCycleIndex.max = `${count}`;
  elements.recipeCycleIndex.value = `${Math.min(count, state.selectedRecipeCycleIndex + 1)}`;
}

function getCustomBoxFootprint(config, rotation) {
  return {
    length: rotation === 90 ? config.boxWidth : config.boxLength,
    width: rotation === 90 ? config.boxLength : config.boxWidth,
  };
}

function isCustomPlacementValid(candidate, config, layout, ignoreIndex = -1) {
  const footprint = getCustomBoxFootprint(config, candidate.rotation);
  const minX = candidate.x - footprint.length / 2 + config.offsetX;
  const maxX = candidate.x + footprint.length / 2 + config.offsetX;
  const minY = candidate.y - footprint.width / 2 + config.offsetY;
  const maxY = candidate.y + footprint.width / 2 + config.offsetY;

  if (
    minX < -config.palletOverhang ||
    maxX > config.palletLength + config.palletOverhang ||
    minY < -config.palletOverhang ||
    maxY > config.palletWidth + config.palletOverhang
  ) {
    return false;
  }

  return !layout.some((placement, index) => {
    if (index === ignoreIndex) {
      return false;
    }
    const other = getCustomBoxFootprint(config, placement.rotation);
    const dx = Math.abs(candidate.x - placement.x);
    const dy = Math.abs(candidate.y - placement.y);
    return (
      dx < (footprint.length + other.length) / 2 + config.boxMargin &&
      dy < (footprint.width + other.width) / 2 + config.boxMargin
    );
  });
}

function getCustomPatternCanvasScene(config) {
  const canvas = elements.customPatternCanvas;
  resizeCanvas(canvas, 640, 320);
  const width = canvas.width;
  const height = canvas.height;
  const layoutMinX = -config.palletOverhang;
  const layoutMinY = -config.palletOverhang;
  const layoutLength = config.palletLength + config.palletOverhang * 2;
  const layoutWidth = config.palletWidth + config.palletOverhang * 2;
  const scale = Math.min((width - 80) / Math.max(1, layoutLength), (height - 80) / Math.max(1, layoutWidth));
  const offsetX = (width - layoutLength * scale) / 2;
  const offsetY = (height - layoutWidth * scale) / 2;
  return { width, height, scale, offsetX, offsetY, layoutMinX, layoutMinY, layoutLength, layoutWidth };
}

function customWorldToCanvas(point, scene, config) {
  return {
    x: scene.offsetX + point.x * scene.scale,
    y: scene.offsetY + point.y * scene.scale,
  };
}

function getCanvasThemePalette() {
  const lightTheme = isLightThemeActive();
  return {
    background: lightTheme ? "#f6fbfe" : "#0f1f27",
    emptyText: lightTheme ? "#5f7689" : "#95a8b2",
    grid: lightTheme ? "rgba(74, 118, 166, 0.12)" : "rgba(168, 187, 197, 0.14)",
    palletFill: lightTheme ? "rgba(182, 205, 219, 0.72)" : "rgba(59, 96, 110, 0.55)",
    palletStroke: lightTheme ? "rgba(74, 118, 166, 0.8)" : "rgba(232, 241, 245, 0.85)",
    darkLabel: lightTheme ? "rgba(23, 54, 77, 0.9)" : "rgba(8, 17, 23, 0.88)",
    lightLabel: lightTheme ? "#17364d" : "#dce7ee",
    groupLabel: lightTheme ? "#17364d" : "#f4fbff",
    footerText: lightTheme ? "#5f7689" : "#a8bbc5",
    boundsStroke: lightTheme ? "rgba(74, 118, 166, 0.16)" : "rgba(255,255,255,0.08)",
    pickFillActive: lightTheme ? "rgba(30, 148, 122, 0.32)" : "rgba(84, 210, 177, 0.32)",
    pickFillIdle: lightTheme ? "rgba(30, 148, 122, 0.18)" : "rgba(84, 210, 177, 0.14)",
    pickStrokeActive: lightTheme ? "#127b65" : "#7bf0cb",
    pickStrokeIdle: lightTheme ? "rgba(18, 123, 101, 0.72)" : "rgba(123, 240, 203, 0.55)",
    palletFillActive: lightTheme ? "rgba(207, 145, 28, 0.34)" : "rgba(240, 195, 107, 0.34)",
    palletFillIdle: lightTheme ? "rgba(207, 145, 28, 0.18)" : "rgba(240, 195, 107, 0.14)",
    palletStrokeActive: lightTheme ? "#b57b12" : "#f0c36b",
    palletStrokeIdle: lightTheme ? "rgba(181, 123, 18, 0.72)" : "rgba(240, 195, 107, 0.55)",
    robotFill: lightTheme ? "#3f7fd1" : "#72a7ff",
    robotStroke: lightTheme ? "#eef5ff" : "#dfe9ff",
    pickLink: lightTheme ? "rgba(18, 123, 101, 0.44)" : "rgba(123, 240, 203, 0.35)",
    palletLink: lightTheme ? "rgba(181, 123, 18, 0.44)" : "rgba(240, 195, 107, 0.35)",
  };
}

function customLayoutToCanvas(point, scene, config) {
  return {
    x: scene.offsetX + (point.x + config.offsetX - scene.layoutMinX) * scene.scale,
    y: scene.offsetY + (point.y + config.offsetY - scene.layoutMinY) * scene.scale,
  };
}

function customCanvasToWorld(point, scene, config) {
  return {
    x: (point.x - scene.offsetX) / scene.scale,
    y: (point.y - scene.offsetY) / scene.scale,
  };
}

function customCanvasToLayout(point, scene, config) {
  return {
    x: (point.x - scene.offsetX) / scene.scale + scene.layoutMinX - config.offsetX,
    y: (point.y - scene.offsetY) / scene.scale + scene.layoutMinY - config.offsetY,
  };
}

function getCustomGridSpec(config, rotation) {
  const footprint = getCustomBoxFootprint(config, rotation);
  return {
    footprint,
    pitchX: footprint.length + config.boxMargin,
    pitchY: footprint.width + config.boxMargin,
    originX: -config.palletOverhang + footprint.length / 2,
    originY: -config.palletOverhang + footprint.width / 2,
    minX: -config.palletOverhang + footprint.length / 2,
    minY: -config.palletOverhang + footprint.width / 2,
    maxX: config.palletLength + config.palletOverhang - footprint.length / 2,
    maxY: config.palletWidth + config.palletOverhang - footprint.width / 2,
  };
}

function snapCustomPlacement(point, config, rotation) {
  const grid = getCustomGridSpec(config, rotation);
  const snappedX =
    grid.originX + Math.round((point.x - grid.originX) / Math.max(1, grid.pitchX)) * grid.pitchX;
  const snappedY =
    grid.originY + Math.round((point.y - grid.originY) / Math.max(1, grid.pitchY)) * grid.pitchY;

  return {
    x: clamp(snappedX, grid.minX, grid.maxX),
    y: clamp(snappedY, grid.minY, grid.maxY),
    rotation,
  };
}

function findNearestValidCustomPlacement(point, config, rotation, layout) {
  const grid = getCustomGridSpec(config, rotation);
  const baseIX = Math.round((point.x - grid.originX) / Math.max(1, grid.pitchX));
  const baseIY = Math.round((point.y - grid.originY) / Math.max(1, grid.pitchY));
  const candidates = [];
  const candidateKeys = new Set();

  const addCandidate = (x, y) => {
    const snapped = {
      x: clamp(x, grid.minX, grid.maxX),
      y: clamp(y, grid.minY, grid.maxY),
      rotation,
      manualOffset: false,
    };
    const key = `${round(snapped.x)}:${round(snapped.y)}:${rotation}`;
    if (candidateKeys.has(key)) {
      return;
    }
    candidateKeys.add(key);
    if (!isCustomPlacementValid(snapped, config, layout)) {
      return;
    }
    const distance = Math.hypot(snapped.x - point.x, snapped.y - point.y);
    candidates.push({ snapped, distance });
  };

  for (let radius = 0; radius <= 4; radius += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      for (let dy = -radius; dy <= radius; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) {
          continue;
        }
        addCandidate(
          grid.originX + (baseIX + dx) * grid.pitchX,
          grid.originY + (baseIY + dy) * grid.pitchY,
        );
      }
    }
  }

  const candidateFootprint = getCustomBoxFootprint(config, rotation);
  layout.forEach((placement) => {
    const otherFootprint = getCustomBoxFootprint(config, placement.rotation);
    const xGap = (candidateFootprint.length + otherFootprint.length) / 2 + config.boxMargin;
    const yGap = (candidateFootprint.width + otherFootprint.width) / 2 + config.boxMargin;
    [
      { x: placement.x + xGap, y: placement.y },
      { x: placement.x - xGap, y: placement.y },
      { x: placement.x, y: placement.y + yGap },
      { x: placement.x, y: placement.y - yGap },
    ].forEach((candidatePoint) => {
      const snapped = {
        x: clamp(candidatePoint.x, grid.minX, grid.maxX),
        y: clamp(candidatePoint.y, grid.minY, grid.maxY),
        rotation,
        manualOffset: true,
      };
      const key = `${round(snapped.x)}:${round(snapped.y)}:${rotation}`;
      if (candidateKeys.has(key)) {
        return;
      }
      candidateKeys.add(key);
      if (!isCustomPlacementValid(snapped, config, layout)) {
        return;
      }
      const distance = Math.hypot(snapped.x - point.x, snapped.y - point.y);
      candidates.push({ snapped, distance });
    });
  });

  if (candidates.length) {
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates[0].snapped;
  }

  return null;
}

function getCustomPlacementIndexAt(point, config) {
  const layout = getActiveManualLayout();
  for (let index = layout.length - 1; index >= 0; index -= 1) {
    const placement = layout[index];
    const footprint = getCustomBoxFootprint(config, placement.rotation);
    if (
      point.x >= placement.x - footprint.length / 2 &&
      point.x <= placement.x + footprint.length / 2 &&
      point.y >= placement.y - footprint.width / 2 &&
      point.y <= placement.y + footprint.width / 2
    ) {
      return index;
    }
  }
  return -1;
}

function normalizeCustomLayerLayout(config) {
  const normalizeLayout = (layout) => {
    if (!layout.length) {
      return { normalized: layout, hadAnyRowIds: true };
    }

    const normalized = [];
    const seen = new Set();
    const hadAnyRowIds = layout.some((placement) => placement.rowId != null);

    layout
      .slice()
    .sort((a, b) => {
      if (a.y !== b.y) {
        return a.y - b.y;
      }
      if (a.x !== b.x) {
        return a.x - b.x;
      }
      return a.rotation - b.rotation;
    })
    .forEach((placement) => {
      const footprint = getCustomBoxFootprint(config, placement.rotation);
      const snapped = placement.manualOffset
        ? {
            x: placement.x,
            y: placement.y,
            rotation: placement.rotation,
            manualOffset: true,
          }
        : snapCustomPlacement(placement, config, placement.rotation);
      snapped.rowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
      snapped.manualOffset = Boolean(placement.manualOffset);
      const key = `${snapped.rotation}:${round(snapped.x)}:${round(snapped.y)}`;
      if (seen.has(key)) {
        return;
      }
      if (!isCustomPlacementValid(snapped, config, normalized)) {
        return;
      }
      seen.add(key);
      normalized.push(snapped);
    });

    return { normalized, hadAnyRowIds };
  };

  const primary = normalizeLayout(state.customLayerLayout);
  const secondary = normalizeLayout(state.customAlternateLayerLayout);
  state.customLayerLayout = primary.normalized;
  state.customAlternateLayerLayout = secondary.normalized;

  const previousLayer = state.selectedManualLayer;
  if (state.customLayerLayout.length && !primary.hadAnyRowIds) {
    state.selectedManualLayer = "A";
    autoAssignCustomRows(config);
  }
  if (state.customAlternateLayerLayout.length && !secondary.hadAnyRowIds) {
    state.selectedManualLayer = "B";
    autoAssignCustomRows(config);
  }
  state.selectedManualLayer = previousLayer;
}

function autoAssignCustomRows(config) {
  const layout = getActiveManualLayout();
  if (!layout.length) {
    return;
  }

  const bands = [];
  layout
    .slice()
    .sort((a, b) => {
      if (a.rotation !== b.rotation) {
        return a.rotation - b.rotation;
      }
      const bandAxis = a.rotation === 90 ? "y" : "x";
      const placeAxis = bandAxis === "x" ? "y" : "x";
      if (a[bandAxis] !== b[bandAxis]) {
        return a[bandAxis] - b[bandAxis];
      }
      return a[placeAxis] - b[placeAxis];
    })
    .forEach((placement) => {
      const footprint = getCustomBoxFootprint(config, placement.rotation);
      const bandAxis = placement.rotation === 90 ? "y" : "x";
      const placeAxis = bandAxis === "x" ? "y" : "x";
      const bandSize = bandAxis === "x" ? footprint.length : footprint.width;
      const bandTolerance = Math.max(10, bandSize * 0.35);
      const existing = bands.find(
        (band) =>
          band.rotation === placement.rotation &&
          band.bandAxis === bandAxis &&
          Math.abs(band.anchor - placement[bandAxis]) <= bandTolerance,
      );
      if (existing) {
        existing.members.push(placement);
        existing.anchor =
          existing.members.reduce((sum, item) => sum + item[bandAxis], 0) / Math.max(1, existing.members.length);
      } else {
        bands.push({
          anchor: placement[bandAxis],
          bandAxis,
          placeAxis,
          rotation: placement.rotation,
          members: [placement],
        });
      }
    });

  let nextGroupId = 1;
  bands
    .sort((a, b) => {
      if (a.bandAxis !== b.bandAxis) {
        return a.bandAxis.localeCompare(b.bandAxis);
      }
      if (a.anchor !== b.anchor) {
        return a.anchor - b.anchor;
      }
      return a.rotation - b.rotation;
    })
    .forEach((band) => {
      const orderedMembers = band.members.slice().sort((a, b) => {
        if (a[band.placeAxis] !== b[band.placeAxis]) {
          return a[band.placeAxis] - b[band.placeAxis];
        }
        return a[band.bandAxis] - b[band.bandAxis];
      });

      const fit = getBatchFitForMode(
        orderedMembers.map((placement) => ({ placement })),
        config.gripMode,
        config,
      );
      const targetGroupSize = Math.max(1, fit?.count || 1);

      for (let index = 0; index < orderedMembers.length; index += targetGroupSize) {
        orderedMembers.slice(index, index + targetGroupSize).forEach((placement) => {
          placement.rowId = nextGroupId;
        });
        nextGroupId += 1;
      }
    });

  setActiveManualLayout(layout);
  state.manualRowPickOverrides = {};
  setSingleSelectedManualRow(1);
}

function getRowColor(rowId, alpha = 1) {
  const palette = [
    [214, 170, 66],
    [126, 181, 204],
    [123, 240, 203],
    [240, 126, 107],
    [182, 155, 245],
    [120, 216, 120],
    [240, 195, 107],
    [143, 199, 255],
  ];
  const [r, g, b] = palette[(Math.max(1, rowId) - 1) % palette.length];
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function renderCustomPatternEditor(config) {
  const isCustomEngine = (elements.patternEngineSelect.value || state.selectedEngineId) === "custom-manual";
  elements.customPatternPanel?.classList.toggle("hidden", !isCustomEngine);
  if (!isCustomEngine) {
    return;
  }
  const activeLayout = getActiveManualLayout();

  elements.customToolButtons.forEach((button) => {
    button.disabled = !state.settingsUnlocked;
    button.classList.toggle("active", button.dataset.customTool === state.customPatternTool);
  });
  if (elements.manualLayerSelect) {
    elements.manualLayerSelect.disabled = !state.settingsUnlocked;
    elements.manualLayerSelect.value = state.selectedManualLayer;
  }
  elements.manualLayerSelectWrapper?.classList.toggle("hidden", !state.customOddLayer);
  if (elements.manualRowSelect) {
    elements.manualRowSelect.disabled = !state.settingsUnlocked;
    const existingRowIds = activeLayout
      .map((placement) => Math.max(1, Math.floor(Number(placement.rowId) || 1)))
      .sort((a, b) => a - b);
    const highestRowId = Math.max(8, state.selectedManualRowId, ...existingRowIds, 1);
    const availableRowIds = Array.from({ length: highestRowId }, (_, index) => index + 1);
    elements.manualRowSelect.innerHTML = availableRowIds
      .map((rowId) => `<option value="${rowId}">${rowId}</option>`)
      .join("");
    elements.manualRowSelect.value = `${state.selectedManualRowId}`;
  }
  if (elements.manualRowPickQty) {
    elements.manualRowPickQty.disabled = !state.settingsUnlocked;
    const pickOverride = state.manualRowPickOverrides[String(state.selectedManualRowId)] ?? "auto";
    elements.manualRowPickQty.value = `${pickOverride}`;
  }
  if (elements.customAlternateLayers) {
    elements.customAlternateLayers.disabled = !state.settingsUnlocked;
    elements.customAlternateLayers.checked = state.customAlternateLayers;
  }
  if (elements.customOddLayer) {
    elements.customOddLayer.disabled = !state.settingsUnlocked;
    elements.customOddLayer.checked = state.customOddLayer;
  }
  if (elements.customPickOverlayToggle) {
    elements.customPickOverlayToggle.disabled = !state.settingsUnlocked;
    elements.customPickOverlayToggle.checked = state.customPickOverlayEnabled;
  }
  if (elements.autoDetectRowsBtn) {
    elements.autoDetectRowsBtn.disabled = !state.settingsUnlocked;
  }
  if (elements.clearCustomPatternBtn) {
    elements.clearCustomPatternBtn.disabled = !state.settingsUnlocked;
  }
  [elements.manualRowUpBtn, elements.manualRowLeftBtn, elements.manualRowRightBtn, elements.manualRowDownBtn].forEach(
    (button) => {
      if (button) {
        button.disabled = !state.settingsUnlocked || getSelectedManualMultiPlacements().length === 0;
      }
    },
  );
  const canOffsetSelectedGroup = state.settingsUnlocked && getSelectedManualMultiPlacements().length > 0;
  const selectedGroupIds = getSelectedManualRowIds();
  const selectedMultiCount = getSelectedManualMultiPlacements().length;
  elements.offsetGroupToolBtn?.classList.toggle("ready", canOffsetSelectedGroup);
  elements.customOffsetControl?.classList.toggle("ready", canOffsetSelectedGroup);
  if (elements.manualGroupOutput) {
    elements.manualGroupOutput.textContent = canOffsetSelectedGroup
      ? selectedGroupIds.length === 1
        ? `R${selectedGroupIds[0]}`
        : `${selectedGroupIds.length} groups`
      : "-";
  }
  if (elements.manualPickQtyOutput) {
    const pickOverride = state.manualRowPickOverrides[String(state.selectedManualRowId)] ?? "auto";
    const selectedCount = selectedGroupIds.length === 1 ? getSelectedManualRowPlacements().length : selectedMultiCount;
    elements.manualPickQtyOutput.textContent =
      canOffsetSelectedGroup
        ? pickOverride === "auto"
          ? `Auto (${selectedCount})`
          : `${pickOverride}`
        : "Auto";
  }
  if (elements.customPatternCanvas) {
    elements.customPatternCanvas.style.cursor = !state.settingsUnlocked
      ? "not-allowed"
      : state.customPatternTool === "place-length" || state.customPatternTool === "place-width"
        ? "crosshair"
        : "pointer";
  }

  const count = activeLayout.length;
  const rowCount =
    activeLayout.length > 0
      ? Math.max(...activeLayout.map((placement) => Math.max(1, Math.floor(Number(placement.rowId) || 1))))
      : 0;
  const derivedBoxesPerPick =
    state.cycleTargets.length > 0 ? Math.max(...state.cycleTargets.map((target) => target.qty)) : 0;
  const selectedRowPickOverride = state.manualRowPickOverrides[String(state.selectedManualRowId)] ?? "auto";
  const selectedRowCount =
    selectedGroupIds.length === 1 ? getSelectedManualRowPlacements().length : selectedMultiCount;
  if (elements.customPatternHint) {
    elements.customPatternHint.textContent =
      count > 0
        ? `${state.selectedManualLayer === "A" ? "Layer A" : "Layer B"} has ${count} boxes in ${rowCount} place groups. Selected selection has ${selectedRowCount} boxes across ${selectedGroupIds.length} group(s). Pick qty: ${selectedRowPickOverride}. Alternating layers: ${state.customAlternateLayers ? "On" : "Off"}. Custom odd layer: ${state.customOddLayer ? "On" : "Off"}. Pick overlay: ${state.customPickOverlayEnabled ? "On" : "Off"}. Auto boxes / pick: ${derivedBoxesPerPick}. Box margin: ${config.boxMargin} mm.`
        : `Click inside the pallet to place cartons for ${state.selectedManualLayer === "A" ? "Layer A" : "Layer B"}.`;
  }

  drawCustomPatternEditor(config);
}

function drawCustomPatternEditor(config) {
  const canvas = elements.customPatternCanvas;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) {
    return;
  }
  const activeLayout = getActiveManualLayout();
  const palette = getCanvasThemePalette();

  const scene = getCustomPatternCanvasScene(config);
  ctx.clearRect(0, 0, scene.width, scene.height);
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, scene.width, scene.height);

  const palletStart = customWorldToCanvas({ x: 0, y: 0 }, scene, config);
  ctx.fillStyle = palette.palletFill;
  ctx.fillRect(palletStart.x, palletStart.y, config.palletLength * scene.scale, config.palletWidth * scene.scale);
  ctx.strokeStyle = palette.palletStroke;
  ctx.lineWidth = 2;
  ctx.strokeRect(palletStart.x, palletStart.y, config.palletLength * scene.scale, config.palletWidth * scene.scale);

  const gridRotation = state.customPatternTool === "place-width" ? 90 : 0;
  const grid = getCustomGridSpec(config, gridRotation);
  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;
  for (let x = grid.originX; x <= grid.maxX + 0.1; x += grid.pitchX) {
    const a = customLayoutToCanvas({ x, y: -config.palletOverhang }, scene, config);
    const b = customLayoutToCanvas({ x, y: config.palletWidth + config.palletOverhang }, scene, config);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let y = grid.originY; y <= grid.maxY + 0.1; y += grid.pitchY) {
    const a = customLayoutToCanvas({ x: -config.palletOverhang, y }, scene, config);
    const b = customLayoutToCanvas({ x: config.palletLength + config.palletOverhang, y }, scene, config);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  activeLayout.forEach((placement, index) => {
    const footprint = getCustomBoxFootprint(config, placement.rotation);
    const topLeft = customLayoutToCanvas(
      { x: placement.x - footprint.length / 2, y: placement.y - footprint.width / 2 },
      scene,
      config,
    );
    const valid = isCustomPlacementValid(placement, config, activeLayout, index);
    const rowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    const isSelectedRow = getSelectedManualRowIds().includes(rowId);
    ctx.fillStyle = valid ? getRowColor(rowId, 0.82) : "rgba(230, 107, 93, 0.85)";
    ctx.strokeStyle = valid
      ? isSelectedRow
        ? "rgba(255, 255, 255, 0.95)"
        : "rgba(8, 17, 23, 0.88)"
      : "rgba(255, 237, 237, 0.95)";
    ctx.lineWidth = isSelectedRow ? 3 : 2;
    ctx.fillRect(topLeft.x, topLeft.y, footprint.length * scene.scale, footprint.width * scene.scale);
    ctx.strokeRect(topLeft.x, topLeft.y, footprint.length * scene.scale, footprint.width * scene.scale);
    ctx.fillStyle = palette.darkLabel;
    ctx.font = '12px "IBM Plex Sans"';
    ctx.fillText(`R${rowId}`, topLeft.x + 8, topLeft.y + 16);
  });

  if (state.customPickOverlayEnabled) {
    getCustomPickGroupOverlays(config, activeLayout).forEach((group) => {
      const topLeft = customLayoutToCanvas({ x: group.bounds.minX, y: group.bounds.minY }, scene, config);
      const width = (group.bounds.maxX - group.bounds.minX) * scene.scale;
      const height = (group.bounds.maxY - group.bounds.minY) * scene.scale;
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = getRowColor(group.rowId, 0.95);
      ctx.lineWidth = 2;
      ctx.strokeRect(topLeft.x - 3, topLeft.y - 3, width + 6, height + 6);
      ctx.setLineDash([]);
      ctx.fillStyle = getRowColor(group.rowId, 0.18);
      ctx.fillRect(topLeft.x - 3, topLeft.y - 3, width + 6, height + 6);
      ctx.fillStyle = palette.groupLabel;
      ctx.font = '11px "IBM Plex Sans"';
      ctx.fillText(`G${group.rowId} / ${group.members.length}`, topLeft.x + 4, topLeft.y - 8);
      ctx.restore();
    });
  }

  ctx.fillStyle = palette.footerText;
  ctx.font = '12px "IBM Plex Sans"';
  ctx.fillText("Pallet bounds", palletStart.x + 8, palletStart.y + 18);
  ctx.fillText(
    `Grid nesting: ${gridRotation === 90 ? "widthwise" : "lengthwise"} placement | Offset: ${config.offsetX}, ${config.offsetY} mm`,
    palletStart.x + 8,
    palletStart.y - 10,
  );
}

function commitCustomPatternChange() {
  state.selectedPatternId = null;
  render();
  savePersistedSettings();
}

function getCustomPickGroupOverlays(config, layout) {
  const groups = new Map();
  layout.forEach((placement) => {
    const rowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    if (!groups.has(rowId)) {
      groups.set(rowId, []);
    }
    groups.get(rowId).push(placement);
  });

  return Array.from(groups.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rowId, members]) => {
      const bounds = members.reduce(
        (acc, placement) => {
          const footprint = getCustomBoxFootprint(config, placement.rotation);
          const minX = placement.x - footprint.length / 2;
          const maxX = placement.x + footprint.length / 2;
          const minY = placement.y - footprint.width / 2;
          const maxY = placement.y + footprint.width / 2;
          return {
            minX: Math.min(acc.minX, minX),
            maxX: Math.max(acc.maxX, maxX),
            minY: Math.min(acc.minY, minY),
            maxY: Math.max(acc.maxY, maxY),
          };
        },
        {
          minX: Number.POSITIVE_INFINITY,
          maxX: Number.NEGATIVE_INFINITY,
          minY: Number.POSITIVE_INFINITY,
          maxY: Number.NEGATIVE_INFINITY,
        },
      );
      return { rowId, members, bounds };
    });
}

function getManualRowGroupingForPlacements(placements) {
  const rowGroups = new Map();
  placements.forEach((placement) => {
    const rowId = Math.max(1, Math.floor(Number(placement.manualRowId || placement.rowId || 1)));
    if (!rowGroups.has(rowId)) {
      rowGroups.set(rowId, []);
    }
    rowGroups.get(rowId).push(placement);
  });

  return Array.from(rowGroups.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rowId, members]) => {
      const referenceRotation = (((members[0]?.box.rotation || 0) % 180) + 180) % 180;
      const sortByX = referenceRotation === 90;
      return {
        rowId,
        pickOverride: state.manualRowPickOverrides[String(rowId)] ?? "auto",
        placements: members.sort((a, b) => {
          if (sortByX) {
            if (a.box.x !== b.box.x) {
              return a.box.x - b.box.x;
            }
            return a.box.y - b.box.y;
          }

          if (a.box.y !== b.box.y) {
            return a.box.y - b.box.y;
          }
          return a.box.x - b.box.x;
        }),
      };
    });
}

function getSelectedManualRowPlacements() {
  const rowId = Math.max(1, state.selectedManualRowId);
  return getActiveManualLayout().filter(
    (placement) => Math.max(1, Math.floor(Number(placement.rowId) || 1)) === rowId,
  );
}

function getSelectedManualRowIds() {
  const ids = (state.selectedManualRowIds || [])
    .map((rowId) => Math.max(1, Math.floor(Number(rowId) || 1)))
    .filter((rowId, index, array) => array.indexOf(rowId) === index);
  if (!ids.length) {
    return [Math.max(1, state.selectedManualRowId || 1)];
  }
  return ids;
}

function getSelectedManualMultiPlacements() {
  const selectedIds = getSelectedManualRowIds();
  return getActiveManualLayout().filter((placement) =>
    selectedIds.includes(Math.max(1, Math.floor(Number(placement.rowId) || 1))),
  );
}

function setSingleSelectedManualRow(rowId) {
  const normalized = Math.max(1, Math.floor(Number(rowId) || 1));
  state.selectedManualRowId = normalized;
  state.selectedManualRowIds = [normalized];
}

function toggleSelectedManualRow(rowId) {
  const normalized = Math.max(1, Math.floor(Number(rowId) || 1));
  const current = getSelectedManualRowIds();
  const exists = current.includes(normalized);
  const next = exists ? current.filter((value) => value !== normalized) : current.concat(normalized);
  if (!next.length) {
    state.selectedManualRowIds = [normalized];
    state.selectedManualRowId = normalized;
    return;
  }
  state.selectedManualRowIds = next;
  state.selectedManualRowId = next[next.length - 1];
}

function canMoveCustomRow(rowId, dx, dy, config) {
  const layout = getActiveManualLayout();
  const moved = layout.map((placement) => {
    const currentRowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    if (currentRowId !== rowId) {
      return { ...placement };
    }
    return {
      ...placement,
      x: placement.x + dx,
      y: placement.y + dy,
    };
  });

  return moved.every((placement, index) => isCustomPlacementValid(placement, config, moved, index));
}

function canMoveCustomRows(rowIds, dx, dy, config) {
  const selectedIds = rowIds.map((rowId) => Math.max(1, Math.floor(Number(rowId) || 1)));
  const layout = getActiveManualLayout();
  const moved = layout.map((placement) => {
    const currentRowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    if (!selectedIds.includes(currentRowId)) {
      return { ...placement };
    }
    return {
      ...placement,
      x: placement.x + dx,
      y: placement.y + dy,
    };
  });

  return moved.every((placement, index) => isCustomPlacementValid(placement, config, moved, index));
}

function applyCustomRowMove(rowId, dx, dy) {
  setActiveManualLayout(
    getActiveManualLayout().map((placement) => {
    const currentRowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
    if (currentRowId !== rowId) {
      return placement;
    }
    return {
      ...placement,
      x: placement.x + dx,
      y: placement.y + dy,
      manualOffset: true,
    };
    }),
  );
}

function applyCustomRowsMove(rowIds, dx, dy) {
  const selectedIds = rowIds.map((rowId) => Math.max(1, Math.floor(Number(rowId) || 1)));
  setActiveManualLayout(
    getActiveManualLayout().map((placement) => {
      const currentRowId = Math.max(1, Math.floor(Number(placement.rowId) || 1));
      if (!selectedIds.includes(currentRowId)) {
        return placement;
      }
      return {
        ...placement,
        x: placement.x + dx,
        y: placement.y + dy,
        manualOffset: true,
      };
    }),
  );
}

function nudgeSelectedCustomRow(dx, dy) {
  const rowIds = getSelectedManualRowIds();
  const config = getInputs();
  if (!getSelectedManualMultiPlacements().length) {
    return;
  }
  if (canMoveCustomRows(rowIds, dx, dy, config)) {
    applyCustomRowsMove(rowIds, dx, dy);
    commitCustomPatternChange();
    return;
  }
  renderCustomPatternEditor(config);
}

function handleCustomPatternCanvasClick(event) {
  event.preventDefault();
  event.stopPropagation();
  const config = getInputs();
  if ((config.patternEngineId || state.selectedEngineId) !== "custom-manual" || !state.settingsUnlocked) {
    return;
  }

  const canvas = elements.customPatternCanvas;
  if (!canvas) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const scene = getCustomPatternCanvasScene(config);
  const point = customCanvasToLayout(
    {
      x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
      y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    },
    scene,
    config,
  );
  const placementIndex = getCustomPlacementIndexAt(point, config);

  if (state.customPatternTool === "select" || state.customPatternTool === "offset-group") {
    if (placementIndex >= 0) {
      const clickedPlacement = getActiveManualLayout()[placementIndex];
      const clickedRowId = Math.max(1, Math.floor(Number(clickedPlacement?.rowId) || 1));
      if (state.customPatternTool === "select") {
        setSingleSelectedManualRow(clickedRowId);
      } else {
        toggleSelectedManualRow(clickedRowId);
      }
    }
    renderCustomPatternEditor(config);
    return;
  }

  if (state.customPatternTool === "erase") {
    if (placementIndex >= 0) {
      const layout = getActiveManualLayout().slice();
      layout.splice(placementIndex, 1);
      setActiveManualLayout(layout);
      autoAssignCustomRows(config);
      commitCustomPatternChange();
    } else {
      drawCustomPatternEditor(config);
    }
    return;
  }

  if (state.customPatternTool === "paint-row") {
    if (placementIndex >= 0) {
      const layout = getActiveManualLayout().slice();
      layout[placementIndex] = {
        ...layout[placementIndex],
        rowId: Math.max(1, state.selectedManualRowId),
      };
      setActiveManualLayout(layout);
      commitCustomPatternChange();
    } else {
      drawCustomPatternEditor(config);
    }
    return;
  }

  if (placementIndex >= 0) {
    drawCustomPatternEditor(config);
    return;
  }

  const rotation = state.customPatternTool === "place-width" ? 90 : 0;
  const layout = getActiveManualLayout();
  const snapped = findNearestValidCustomPlacement(point, config, rotation, layout);
  if (!snapped) {
    drawCustomPatternEditor(config);
    return;
  }

  snapped.rowId = 1;
  snapped.manualOffset = Boolean(snapped.manualOffset);
  setActiveManualLayout(layout.concat(snapped));
  autoAssignCustomRows(config);
  commitCustomPatternChange();
}

function handleCustomPatternPointerDown(event) {
  return;
}

function handleCustomPatternPointerMove(event) {
  return;
}

function handleCustomPatternPointerUp() {
  return;
}

function renderPose() {
  if (!elements.poseOutput || !elements.releaseOutput) {
    return;
  }
  const target = state.overviewCycleTargets[state.selectedTargetIndex];
  if (!target) {
    elements.poseOutput.innerHTML = "";
    elements.releaseOutput.innerHTML = "";
    return;
  }

  const pose = target.placePose;
  const release = target.releasePose;
  const cycleQty = target.qty;
  const placeOutput = [
    ["Qty", cycleQty],
    ["Robot", target.assignedRobot || "-"],
    ["Pick", target.pickSource || "-"],
    ["Pallet", target.palletFrame || "-"],
    ["X", pose.x],
    ["Y", pose.y],
    ["Z", pose.z],
    ["O", pose.rx],
    ["A", pose.ry],
    ["T", pose.rz],
    ["JT7", pose.grip],
  ];
  const releaseOutput = [
    ["Robot", target.assignedRobot || "-"],
    ["Pick", target.pickSource || "-"],
    ["Pallet", target.palletFrame || "-"],
    ["X", release.x],
    ["Y", release.y],
    ["Z", release.z],
    ["O", release.rx],
    ["A", release.ry],
    ["T", release.rz],
    ["JT7", release.grip],
  ];

  elements.poseOutput.innerHTML = placeOutput
    .map(([axis, value]) => `<div class="pose-item"><span>${axis}</span><strong>${value}</strong></div>`)
    .join("");
  elements.releaseOutput.innerHTML = releaseOutput
    .map(([axis, value]) => `<div class="pose-item"><span>${axis}</span><strong>${value}</strong></div>`)
    .join("");
}

function ensureThreeScene() {
  ensureSceneFor(threeState, elements.sceneCanvas);
}

function ensureRecipeThreeScene() {
  ensureSceneFor(recipeThreeState, elements.recipeSceneCanvas);
}

function ensureGripperEditorThreeScene() {
  ensureSceneFor(gripperEditorThreeState, elements.gripperEditorCanvas);
}

function isLightThemeActive() {
  return document.body?.dataset.theme === "condor-light";
}

function applyThreeSceneTheme(targetState) {
  if (!targetState?.scene) {
    return;
  }
  const lightTheme = isLightThemeActive();
  targetState.scene.background = new THREE.Color(lightTheme ? 0xf6fbfe : 0x081117);
  const grid = targetState.scene.getObjectByName("themeGrid");
  if (grid?.material && Array.isArray(grid.material)) {
    grid.material[0].color.setHex(lightTheme ? 0x9eb7c7 : 0x29414e);
    grid.material[1].color.setHex(lightTheme ? 0xd8e5ee : 0x16242d);
    grid.material[0].transparent = true;
    grid.material[1].transparent = true;
    grid.material[0].opacity = lightTheme ? 0.08 : 0.15;
    grid.material[1].opacity = lightTheme ? 0.08 : 0.15;
  }
}

function makeAxisLabelSprite(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = "700 52px IBM Plex Sans";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 8;
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.fillStyle = color;
  ctx.strokeText(text, canvas.width / 2, canvas.height / 2);
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(21, 21, 1);
  return sprite;
}

function ensureGripperEditorGizmo(targetState) {
  if (targetState !== gripperEditorThreeState || targetState.gizmoScene) {
    return;
  }
  const gizmoScene = new THREE.Scene();
  const gizmoCamera = new THREE.PerspectiveCamera(38, 1, 1, 1000);
  gizmoCamera.position.set(0, 0, 220);
  gizmoCamera.lookAt(0, 0, 0);

  const gizmoRoot = new THREE.Group();
  gizmoScene.add(gizmoRoot);

  const axisLength = 39;
  const headLength = 12;
  const headWidth = 7;
  const xArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), axisLength, 0xff4d4d, headLength, headWidth);
  const yArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), axisLength, 0x4d7dff, headLength, headWidth);
  const zArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), axisLength, 0x37b36b, headLength, headWidth);
  gizmoRoot.add(xArrow);
  gizmoRoot.add(yArrow);
  gizmoRoot.add(zArrow);

  const xLabel = makeAxisLabelSprite("X", "#ff4d4d");
  const yLabel = makeAxisLabelSprite("Y", "#4d7dff");
  const zLabel = makeAxisLabelSprite("Z", "#37b36b");
  if (xLabel) {
    xLabel.position.set(axisLength + 13, 0, 0);
    gizmoRoot.add(xLabel);
  }
  if (yLabel) {
    yLabel.position.set(0, 0, axisLength + 13);
    gizmoRoot.add(yLabel);
  }
  if (zLabel) {
    zLabel.position.set(0, axisLength + 13, 0);
    gizmoRoot.add(zLabel);
  }

  const light = new THREE.AmbientLight(0xffffff, 1);
  gizmoScene.add(light);

  targetState.gizmoScene = gizmoScene;
  targetState.gizmoCamera = gizmoCamera;
  targetState.gizmoRoot = gizmoRoot;
}

function renderThreeScene(targetState) {
  if (!targetState?.renderer || !targetState.scene || !targetState.camera) {
    return;
  }
  const renderer = targetState.renderer;
  renderer.setScissorTest(false);
  renderer.autoClear = true;
  renderer.render(targetState.scene, targetState.camera);

  if (targetState !== gripperEditorThreeState || !targetState.gizmoScene || !targetState.gizmoCamera || !targetState.gizmoRoot) {
    return;
  }

  const width = renderer.domElement.clientWidth || renderer.domElement.width || 0;
  const height = renderer.domElement.clientHeight || renderer.domElement.height || 0;
  if (!width || !height) {
    return;
  }

  const selectedAsset = getSelectedGripperAsset();
  const tcpNodeName = selectedAsset?.semantics?.tcpNode || "";
  const tcpNode = tcpNodeName ? findGripperSceneNodeBySemanticName(targetState.root, tcpNodeName) : null;
  if (tcpNode) {
    const tcpQuaternion = new THREE.Quaternion();
    tcpNode.getWorldQuaternion(tcpQuaternion);
    targetState.gizmoRoot.quaternion.copy(targetState.camera.quaternion).invert().multiply(tcpQuaternion);
  } else {
    targetState.gizmoRoot.quaternion.copy(targetState.camera.quaternion).invert();
  }

  const gizmoSize = Math.max(72, Math.min(108, Math.floor(Math.min(width, height) * 0.18)));
  const pad = 12;

  renderer.clearDepth();
  renderer.autoClear = false;
  renderer.setViewport(pad, pad, gizmoSize, gizmoSize);
  renderer.setScissor(pad, pad, gizmoSize, gizmoSize);
  renderer.setScissorTest(true);
  renderer.render(targetState.gizmoScene, targetState.gizmoCamera);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, width, height);
}

function ensureSceneFor(targetState, canvas) {
  if (targetState.renderer || targetState.webglBlocked || !canvas) {
    return;
  }
  try {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;

    canvas.addEventListener(
      "webglcontextlost",
      (event) => {
        event.preventDefault();
        targetState.webglBlocked = true;
        targetState.renderer = null;
        targetState.scene = null;
        targetState.camera = null;
        targetState.controls = null;
        targetState.root = null;
        canvas.dataset.webglBlocked = "true";
      },
      { once: true },
    );

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(42, 1, 1, 10000);
    camera.position.set(1800, 1300, 1800);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.target.set(600, 300, 400);
    controls.addEventListener("change", () => {
      if (targetState === gripperEditorThreeState && targetState.camera && targetState.controls) {
        targetState.viewState = {
          position: targetState.camera.position.toArray(),
          target: targetState.controls.target.toArray(),
        };
      }
      renderThreeScene(targetState);
    });

    const ambient = new THREE.AmbientLight(0xffffff, 1.45);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(1600, 2200, 900);
    keyLight.castShadow = true;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x9fc7ff, 0.45);
    fillLight.position.set(-800, 900, -900);
    scene.add(fillLight);

    if (targetState !== gripperEditorThreeState) {
      const axes = new THREE.AxesHelper(420);
      axes.name = "themeAxes";
      scene.add(axes);
    }

    const grid = new THREE.GridHelper(3200, 20, 0x29414e, 0x16242d);
    grid.name = "themeGrid";
    grid.position.set(600, 0, 500);
    scene.add(grid);

    const root = new THREE.Group();
    scene.add(root);

    targetState.renderer = renderer;
    targetState.scene = scene;
    targetState.camera = camera;
    targetState.controls = controls;
    targetState.root = root;
    canvas.dataset.webglBlocked = "false";
    applyThreeSceneTheme(targetState);
    ensureGripperEditorGizmo(targetState);
  } catch (error) {
    targetState.webglBlocked = true;
    canvas.dataset.webglBlocked = "true";
    console.warn("WebGL disabled for canvas:", canvas.id || "<unknown>", error);
  }
}

function worldToThree(point) {
  return new THREE.Vector3(point.x, point.z, point.y);
}

function disposeThreeObject(object) {
  while (object.children && object.children.length) {
    const child = object.children.pop();
    disposeThreeObject(child);
  }

  if (object.geometry) {
    object.geometry.dispose();
  }

  if (object.material) {
    if (Array.isArray(object.material)) {
      object.material.forEach((material) => material.dispose());
    } else {
      object.material.dispose();
    }
  }
}

function disposeThreeGroup(group) {
  while (group.children.length) {
    const child = group.children.pop();
    disposeThreeObject(child);
  }
}

function makeRoundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function addShrinkBundleDetails2d(ctx, corners, config) {
  const productType = getProductType(config?.productTypeId || "carton");
  const renderProfile = productType.renderProfile || {};
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const width = maxX - minX;
  const height = maxY - minY;
  const columns = Math.max(1, renderProfile.columns || 5);
  const rows = Math.max(1, renderProfile.rows || 3);
  const radius = Math.max(3, Math.min(width / (columns * 2.8), height / (rows * 2.8)));
  ctx.save();
  ctx.strokeStyle = "rgba(214, 230, 239, 0.9)";
  ctx.fillStyle = "rgba(223, 240, 248, 0.42)";
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const cx = minX + width * ((col + 0.5) / columns);
      const cy = minY + height * ((row + 0.5) / rows);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function addShrinkBundleDetails3d(group, box, options = {}) {
  const productType = getProductType(options?.productTypeId || "carton");
  const renderProfile = productType.renderProfile || {};
  const columns = Math.max(1, renderProfile.columns || 5);
  const rows = Math.max(1, renderProfile.rows || 3);
  const bottleRadius = Math.max(
    8,
    Math.min(
      (renderProfile.bottleDiameterMm || productType.diameterMm || 65) / 2,
      box.width / (rows * 2.6),
      box.length / (columns * 2.6),
    ),
  );
  const bottleHeight = Math.max(20, Math.min(renderProfile.bottleHeightMm || box.height - 16, box.height - 10));
  const bottleGeo = new THREE.CylinderGeometry(bottleRadius, bottleRadius, bottleHeight, 18);
  const bottleMat = new THREE.MeshStandardMaterial({
    color: 0xcfe4ef,
    transparent: true,
    opacity: 0.72,
    roughness: 0.26,
    metalness: 0.02,
  });
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const bottle = new THREE.Mesh(bottleGeo, bottleMat.clone());
      bottle.position.set(
        -box.length / 2 + box.length * ((col + 0.5) / columns),
        0,
        -box.width / 2 + box.width * ((row + 0.5) / rows),
      );
      bottle.castShadow = true;
      bottle.receiveShadow = true;
      group.add(bottle);
    }
  }
}

function makeBoxMesh(box, baseColor, config, options = {}) {
  const { highlight = false, future = false, completed = false } = options;
  const color = highlight ? 0xf2d27a : completed ? 0x9fd8ea : future ? 0x5b8191 : baseColor;
  const isShrinkBundle = config?.productShape === "cylindrical-shrink";
  const geometry = new THREE.BoxGeometry(box.length, box.height, box.width);
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: highlight ? 0x6a4712 : 0x000000,
    roughness: 0.42,
    metalness: 0.08,
    transparent: future || isShrinkBundle,
    opacity: isShrinkBundle ? (future ? 0.03 : 0.05) : future ? 0.28 : 1,
    depthWrite: !isShrinkBundle,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(box.x, box.z, box.y);
  mesh.rotation.y = -((box.rotation || 0) * Math.PI) / 180;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({
      color: isShrinkBundle
        ? highlight
          ? 0xfff4c6
          : completed
            ? 0xe9f8ff
            : future
              ? 0x9ebdcb
              : 0xbfd6e2
        : highlight
          ? 0xfff4c6
          : completed
            ? 0xdff7ff
            : future
              ? 0x6f99ab
              : 0x17313d,
      transparent: true,
      opacity: isShrinkBundle ? (highlight ? 0.9 : future ? 0.22 : 0.45) : highlight ? 1 : future ? 0.45 : 0.95,
    }),
  );
  mesh.add(edges);

  if (isShrinkBundle) {
    addShrinkBundleDetails3d(mesh, box, config);
    const wrap = new THREE.Mesh(
      new THREE.BoxGeometry(box.length, box.height, box.width),
      new THREE.MeshStandardMaterial({
        color: 0xddeef7,
        transparent: true,
        opacity: future ? 0.1 : getProductType(config?.productTypeId || "carton").renderProfile?.wrapOpacity || 0.18,
        roughness: 0.15,
        metalness: 0,
      }),
    );
    wrap.renderOrder = 1;
    mesh.add(wrap);
  }

  return mesh;
}

function addCycleOutline(root, box) {
  const outlineGeo = new THREE.BoxGeometry(box.length + 10, box.height + 10, box.width + 10);
  const edges = new THREE.EdgesGeometry(outlineGeo);
  const line = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: 0xfff0bf, transparent: true, opacity: 0.95 }),
  );
  line.position.set(box.x, box.z, box.y);
  line.rotation.y = -((box.rotation || 0) * Math.PI) / 180;
  root.add(line);
}

function getCycleBounds(cycleTarget) {
  if (!cycleTarget || !cycleTarget.members.length) {
    return null;
  }

  return cycleTarget.members.reduce(
    (acc, member) => {
      const corners = getBoxFootprintCorners(member.box);
      const minX = Math.min(...corners.map((corner) => corner.x));
      const maxX = Math.max(...corners.map((corner) => corner.x));
      const minY = Math.min(...corners.map((corner) => corner.y));
      const maxY = Math.max(...corners.map((corner) => corner.y));
      const minZ = member.box.z - member.box.height / 2;
      const maxZ = member.box.z + member.box.height / 2;

      return {
        minX: Math.min(acc.minX, minX),
        maxX: Math.max(acc.maxX, maxX),
        minY: Math.min(acc.minY, minY),
        maxY: Math.max(acc.maxY, maxY),
        minZ: Math.min(acc.minZ, minZ),
        maxZ: Math.max(acc.maxZ, maxZ),
      };
    },
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      minZ: Number.POSITIVE_INFINITY,
      maxZ: Number.NEGATIVE_INFINITY,
    },
  );
}

function getCycleFootprint(cycleTarget, config) {
  if (!cycleTarget || !cycleTarget.members.length) {
    return null;
  }

  const angle = cycleTarget.placePose.rz;
  const cornersLocal = [];
  cycleTarget.members.forEach((member) => {
    const corners = getBoxFootprintCorners(member.box);

    corners.forEach((corner) => {
      cornersLocal.push(
        rotateXY(
          {
            x: corner.x - cycleTarget.placePose.x,
            y: corner.y - cycleTarget.placePose.y,
          },
          -angle,
        ),
      );
    });
  });

  const bounds = cornersLocal.reduce(
    (acc, corner) => ({
      minX: Math.min(acc.minX, corner.x),
      maxX: Math.max(acc.maxX, corner.x),
      minY: Math.min(acc.minY, corner.y),
      maxY: Math.max(acc.maxY, corner.y),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );

  const localCenter = {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
  };
  const worldOffset = rotateXY(localCenter, angle);

  return {
    width: bounds.maxX - bounds.minX,
    depth: bounds.maxY - bounds.minY,
    angle,
    centerX: cycleTarget.placePose.x + worldOffset.x,
    centerY: cycleTarget.placePose.y + worldOffset.y,
    topZ: Math.max(...cycleTarget.members.map((member) => member.box.z + member.box.height / 2)),
  };
}

function addCycleFootprint(root, cycleTarget, config) {
  const footprint = getCycleFootprint(cycleTarget, config);
  const bounds = getCycleBounds(cycleTarget);
  if (!bounds || !footprint) {
    return;
  }

  const pad = 18;
  const width = footprint.width + pad * 2;
  const depth = footprint.depth + pad * 2;

  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({
      color: 0xf2d27a,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
    }),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.rotation.z = (-footprint.angle * Math.PI) / 180;
  plane.position.set(
    footprint.centerX,
    footprint.topZ + 12,
    footprint.centerY,
  );
  root.add(plane);

  const frame = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(width, bounds.maxZ - bounds.minZ + 24, depth)),
    new THREE.LineBasicMaterial({ color: 0xffefbb, transparent: true, opacity: 0.9 }),
  );
  frame.rotation.y = (-footprint.angle * Math.PI) / 180;
  frame.position.set(
    footprint.centerX,
    (bounds.minZ + bounds.maxZ) / 2,
    footprint.centerY,
  );
  root.add(frame);
}

function addRobotPath(root, cycleTarget) {
  const points = [cycleTarget.pickPose, cycleTarget.approachPose, cycleTarget.placePose, cycleTarget.releasePose].map(worldToThree);
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const line = new THREE.Line(
    geometry,
    new THREE.LineDashedMaterial({ color: 0xf0c36b, dashSize: 45, gapSize: 18 }),
  );
  line.computeLineDistances();
  root.add(line);

  [cycleTarget.placePose, cycleTarget.releasePose].forEach((pose, index) => {
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(index === 0 ? 16 : 12, 20, 20),
      new THREE.MeshStandardMaterial({ color: index === 0 ? 0xe1fff7 : 0x7bf0cb, emissive: 0x18372f }),
    );
    sphere.position.copy(worldToThree(pose));
    root.add(sphere);
  });
}

function fitCameraToScene(config) {
  fitCameraToSceneState(threeState, config);
}

function fitCameraToSceneState(targetState, config) {
  const totalHeight = getTotalLoadHeight(config);
  const radius = Math.max(config.palletLength, config.palletWidth, totalHeight) * 1.2;
  targetState.controls.target.set(config.palletLength / 2, totalHeight * 0.45, config.palletWidth / 2);
  if (!targetState.camera.userData.initialized) {
    targetState.camera.position.set(config.palletLength * 2.1, radius * 1.2, config.palletWidth * 2.65);
    targetState.camera.userData.initialized = true;
  }
}

function addShrinkBundleCycleOutline(root, box) {
  const line = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(box.length + 10, box.height + 10, box.width + 10)),
    new THREE.LineBasicMaterial({ color: 0xfff0bf, transparent: true, opacity: 0.95 }),
  );
  line.position.set(box.x, box.z, box.y);
  line.rotation.y = -((box.rotation || 0) * Math.PI) / 180;
  root.add(line);
}

function drawScene(config) {
  drawSceneToState(threeState, elements.sceneCanvas, config, true);
}

function drawOverviewCellLayout(config) {
  drawCellLayoutToCanvas(elements.overviewCellLayoutCanvas, config);
}

function drawRecipeScene(config) {
  drawSceneToState(recipeThreeState, elements.recipeSceneCanvas, config, false);
}

function drawSceneToState(targetState, canvas, config, includePath) {
  ensureSceneFor(targetState, canvas);
  if (!canvas || !targetState.renderer) {
    return;
  }
  applyThreeSceneTheme(targetState);
  const width = Math.max(640, Math.floor(canvas.clientWidth || 640));
  const height = Math.max(420, Math.floor(canvas.clientHeight || 420));
  targetState.renderer.setSize(width, height, false);
  targetState.camera.aspect = width / height;
  targetState.camera.updateProjectionMatrix();

  disposeThreeGroup(targetState.root);

  const placements = includePath ? state.overviewPlacements : state.placements;
  const cycleTargets = includePath ? state.overviewCycleTargets : state.cycleTargets;
  const selectedCycle = cycleTargets[includePath ? state.selectedTargetIndex : state.selectedRecipeCycleIndex] || null;
  const selectedCycleId = selectedCycle ? selectedCycle.pickCycle : null;

  const pallet = makeBoxMesh(
    {
      x: config.palletLength / 2,
      y: config.palletWidth / 2,
      z: config.palletHeight / 2,
      length: config.palletLength,
      width: config.palletWidth,
      height: config.palletHeight,
    },
    0x7a583a,
    { productShape: "rectangular" },
    {},
  );
  targetState.root.add(pallet);

  if (config.interlayerEnabled) {
    for (let layer = 0; layer < config.maxLayers; layer += 1) {
      if (!config.interlayerSelections[layer]) continue;
      const plate = makeBoxMesh(
        {
          x: config.palletLength / 2,
          y: config.palletWidth / 2,
          z: getInterlayerCenterZ(config, layer, config.maxLayers),
          length: config.palletLength,
          width: config.palletWidth,
          height: Math.max(config.interlayerThickness, 2),
        },
        0xe0d2a2,
        { productShape: "rectangular" },
        {},
      );
      targetState.root.add(plate);
    }
  }

  placements.forEach((placement) => {
    const box = {
      x: placement.box.x,
      y: placement.box.y,
      z: placement.box.z,
      length: placement.box.length,
      width: placement.box.width,
      height: placement.box.height,
      rotation: placement.box.rotation,
    };
    const isSelected = placement.pickCycle === selectedCycleId;
    const isCompleted = selectedCycleId !== null && placement.pickCycle < selectedCycleId;
    const isFuture = selectedCycleId !== null && placement.pickCycle > selectedCycleId;
    const mesh = makeBoxMesh(box, 0x7eb5cc, config, {
      highlight: isSelected,
      completed: isCompleted,
      future: isFuture,
    });
    targetState.root.add(mesh);
    if (isSelected) {
      if (config.productShape === "cylindrical-shrink") {
        addShrinkBundleCycleOutline(targetState.root, box);
      } else {
        addCycleOutline(targetState.root, box);
      }
    }
  });

  if (selectedCycle) {
    addCycleFootprint(targetState.root, selectedCycle, config);
    if (includePath) {
      addRobotPath(targetState.root, selectedCycle);
    }
  }

  fitCameraToSceneState(targetState, config);
  targetState.controls.update();
  renderThreeScene(targetState);
}

function buildScene(config) {
  const canvas = elements.sceneCanvas;
  const totalHeight = getTotalLoadHeight(config);
  const sceneCenter = {
    x: config.palletLength / 2,
    y: config.palletWidth / 2,
    z: totalHeight / 2,
  };
  const fitScale = Math.min(canvas.width / (config.palletLength + 320), canvas.height / (totalHeight + 320)) * state.camera.zoom;
  const camera = {
    yaw: state.camera.yaw,
    pitch: state.camera.pitch,
    scale: Math.max(0.16, fitScale),
    viewportWidth: canvas.width,
    viewportHeight: canvas.height,
    center: sceneCenter,
    offsetX: 0,
    offsetY: 0,
  };

  const interlayers = [];
  if (config.interlayerEnabled) {
    for (let layer = 1; layer < config.maxLayers; layer += 1) {
      if (!config.interlayerSelections[layer - 1]) {
        continue;
      }
      interlayers.push({
        x: 0,
        y: 0,
        z: getInterlayerCenterZ(config, layer, config.maxLayers) - Math.max(config.interlayerThickness, 2) / 2,
        length: config.palletLength,
        width: config.palletWidth,
        height: Math.max(config.interlayerThickness, 2),
      });
    }
  }

  return {
    camera,
    center: sceneCenter,
    pallet: {
      x: 0,
      y: 0,
      z: 0,
      length: config.palletLength,
      width: config.palletWidth,
      height: config.palletHeight,
    },
    interlayers,
    boxes: state.placements.map((placement) => ({
      x: placement.box.x - placement.box.length / 2,
      y: placement.box.y - placement.box.width / 2,
      z: placement.box.z - placement.box.height / 2,
      length: placement.box.length,
      width: placement.box.width,
      height: placement.box.height,
      pickCycle: placement.pickCycle,
    })),
    selectedTarget: state.cycleTargets[state.selectedTargetIndex] || null,
  };
}

function drawAxes(ctx, scene) {
  const origin = { x: 0, y: 0, z: 0 };
  const axes = [
    { to: { x: 300, y: 0, z: 0 }, color: "#68e0ba", label: "X" },
    { to: { x: 0, y: 300, z: 0 }, color: "#f0c36b", label: "Y" },
    { to: { x: 0, y: 0, z: 300 }, color: "#72a7ff", label: "Z" },
  ];

  axes.forEach((axis) => {
    const start = projectWorldPoint(origin, scene.camera);
    const end = projectWorldPoint(axis.to, scene.camera);
    ctx.strokeStyle = axis.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.fillStyle = axis.color;
    ctx.font = "bold 18px IBM Plex Sans";
    ctx.fillText(axis.label, end.x + 8, end.y - 6);
  });
}

function drawBox(ctx, scene, box, colors) {
  const corners = getBoxCorners(box);
  const projected = corners.map((corner) => projectWorldPoint(corner, scene.camera));
  const faces = [
    { idx: [0, 1, 2, 3], fill: shadeColor(colors.left, 0.88) },
    { idx: [4, 5, 6, 7], fill: colors.top },
    { idx: [0, 1, 5, 4], fill: colors.left },
    { idx: [1, 2, 6, 5], fill: colors.right },
    { idx: [2, 3, 7, 6], fill: shadeColor(colors.left, 0.72) },
    { idx: [3, 0, 4, 7], fill: shadeColor(colors.right, 0.84) },
  ]
    .map((face) => ({
      ...face,
      avgDepth: face.idx.reduce((sum, i) => sum + projected[i].depth, 0) / face.idx.length,
    }))
    .sort((a, b) => a.avgDepth - b.avgDepth);

  faces.forEach((face) => {
    fillFace(ctx, face.idx.map((i) => projected[i]), face.fill, colors.stroke);
  });
}

function getBoxCorners(box) {
  return [
    { x: box.x, y: box.y, z: box.z },
    { x: box.x + box.length, y: box.y, z: box.z },
    { x: box.x + box.length, y: box.y + box.width, z: box.z },
    { x: box.x, y: box.y + box.width, z: box.z },
    { x: box.x, y: box.y, z: box.z + box.height },
    { x: box.x + box.length, y: box.y, z: box.z + box.height },
    { x: box.x + box.length, y: box.y + box.width, z: box.z + box.height },
    { x: box.x, y: box.y + box.width, z: box.z + box.height },
  ];
}

function shadeColor(color, factor) {
  const match = color.match(/^#([0-9a-f]{6})$/i);
  if (!match) {
    return color;
  }
  const hex = match[1];
  const rgb = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  const shaded = rgb.map((value) => Math.max(0, Math.min(255, Math.round(value * factor))));
  return `#${shaded.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function fillFace(ctx, points, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawCycleHalo(ctx, scene, box) {
  const top = [
    projectWorldPoint({ x: box.x, y: box.y, z: box.z + box.height + 8 }, scene.camera),
    projectWorldPoint({ x: box.x + box.length, y: box.y, z: box.z + box.height + 8 }, scene.camera),
    projectWorldPoint({ x: box.x + box.length, y: box.y + box.width, z: box.z + box.height + 8 }, scene.camera),
    projectWorldPoint({ x: box.x, y: box.y + box.width, z: box.z + box.height + 8 }, scene.camera),
  ];
  ctx.strokeStyle = "rgba(255, 240, 191, 0.95)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(top[0].x, top[0].y);
  top.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
  ctx.closePath();
  ctx.stroke();
}

function drawTargetMarker(ctx, scene, pose) {
  const point = projectWorldPoint(pose, scene.camera);
  ctx.fillStyle = "#e1fff7";
  ctx.beginPath();
  ctx.arc(point.x, point.y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#e1fff7";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(point.x, point.y);
  ctx.lineTo(point.x, point.y - 42);
  ctx.stroke();
}

function drawRobotLink(ctx, scene, pickPose, approachPose, placePose, releasePose) {
  const pick = projectWorldPoint(pickPose, scene.camera);
  const approach = projectWorldPoint(approachPose, scene.camera);
  const place = projectWorldPoint(placePose, scene.camera);
  const release = projectWorldPoint(releasePose, scene.camera);
  ctx.strokeStyle = "rgba(240, 195, 107, 0.95)";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(pick.x, pick.y);
  ctx.lineTo(approach.x, approach.y);
  ctx.lineTo(place.x, place.y);
  ctx.lineTo(release.x, release.y);
  ctx.stroke();
  ctx.setLineDash([]);
}
function drawSceneLegend(ctx, canvas) {
  drawOverlayLegend(ctx, canvas, [
    "Origin: pallet corner",
    "Target pose: box center",
    "Drag: orbit camera",
    "Shift-drag: pan, wheel: zoom",
  ]);
}

function drawGripperLegend(ctx, canvas) {
  drawOverlayLegend(ctx, canvas, [
    "Green cross: tool origin",
    "Amber frame: picked boxes",
    "Symmetric jaw motion",
  ]);
}

function drawOverlayLegend(ctx, canvas, lines) {
  const width = 238;
  const height = 28 + lines.length * 22;
  const x = canvas.width - width - 24;
  const y = 24;
  ctx.fillStyle = "rgba(9, 19, 26, 0.78)";
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = "rgba(152, 201, 221, 0.18)";
  ctx.strokeRect(x, y, width, height);
  ctx.fillStyle = "#e6f0f4";
  ctx.font = "13px IBM Plex Sans";
  lines.forEach((line, index) => {
    ctx.fillText(line, x + 14, y + 24 + index * 22);
  });
}

function projectWorldPoint(point, camera) {
  const local = {
    x: point.x - camera.center.x,
    y: point.y - camera.center.y,
    z: point.z - camera.center.z,
  };
  const rotated = rotateVector(local, camera.yaw, camera.pitch);
  return {
    x: camera.viewportWidth * 0.5 + rotated.x * camera.scale + camera.offsetX,
    y: camera.viewportHeight * 0.5 - rotated.y * camera.scale + camera.offsetY,
    depth: rotated.z,
  };
}

function rotateVector(vector, yaw, pitch) {
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const yawedX = vector.x * cosYaw - vector.y * sinYaw;
  const yawedY = vector.x * sinYaw + vector.y * cosYaw;
  const yawedZ = vector.z;
  return {
    x: yawedX,
    y: yawedZ * cosPitch - yawedY * sinPitch,
    z: yawedZ * sinPitch + yawedY * cosPitch,
  };
}

function resizeCanvas(canvas, minWidth, minHeight) {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(minWidth, Math.floor(rect.width || minWidth));
  canvas.height = Math.max(minHeight, Math.floor(rect.height || minHeight));
}

function round(value) {
  return Math.round(value * 10) / 10;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getEditorCycleTarget() {
  if (!state.cycleTargets.length) {
    return null;
  }
  if (state.selectedRecipeCycleIndex >= state.cycleTargets.length) {
    state.selectedRecipeCycleIndex = 0;
  }
  return state.cycleTargets[state.selectedRecipeCycleIndex] || state.cycleTargets[0];
}

function getBoxFootprintCorners(box) {
  const halfLength = box.length / 2;
  const halfWidth = box.width / 2;
  const corners = [
    { x: -halfLength, y: -halfWidth },
    { x: halfLength, y: -halfWidth },
    { x: halfLength, y: halfWidth },
    { x: -halfLength, y: halfWidth },
  ];

  return corners.map((corner) => {
    const rotated = rotateXY(corner, box.rotation || 0);
    return {
      x: box.x + rotated.x,
      y: box.y + rotated.y,
    };
  });
}

function rotateCornersAroundCenter(corners, degrees) {
  const center = corners.reduce(
    (acc, corner) => ({
      x: acc.x + corner.x / corners.length,
      y: acc.y + corner.y / corners.length,
    }),
    { x: 0, y: 0 },
  );

  return corners.map((corner) => {
    const rotated = rotateXY(
      {
        x: corner.x - center.x,
        y: corner.y - center.y,
      },
      degrees,
    );
    return {
      x: center.x + rotated.x,
      y: center.y + rotated.y,
    };
  });
}

function getPreviewBoxSize(member, config) {
  const alongBeam = config.gripMode === "clamp-length" ? member.box.width : member.box.length;
  const acrossGrip = config.gripMode === "clamp-length" ? member.box.length : member.box.width;
  return {
    length: alongBeam,
    width: acrossGrip,
  };
}

function buildToolPickupLayout(cycleTarget, config, fallbackLength, fallbackWidth) {
  const gap = 16;
  const canonicalBox = {
    length: fallbackLength,
    width: fallbackWidth,
  };
  const sourceBoxes = cycleTarget
    ? cycleTarget.members
        .map((member) => ({
          member,
          bounds: getPlacementToolBounds(member, cycleTarget.placePose.rz),
        }))
        .sort((a, b) => a.bounds.minY - b.bounds.minY)
        .map(({ member }, index) => {
        const size = getPreviewBoxSize({ box: canonicalBox }, config);
        return {
          id: index + 1,
          length: size.length,
          width: size.width,
          sourceRotation: member.box.rotation,
        };
        })
    : [
        {
          id: 1,
          length: config.gripMode === "clamp-length" ? fallbackWidth : fallbackLength,
          width: config.gripMode === "clamp-length" ? fallbackLength : fallbackWidth,
          sourceRotation: 0,
        },
      ];

  let cursor = 0;
  const boxes = sourceBoxes.map((box, index) => {
    const centerY = cursor + box.length / 2;
    cursor += box.length + (index < sourceBoxes.length - 1 ? gap : 0);
    return {
      ...box,
      x: 0,
      y: centerY,
      rotation: 90,
      corners: getBoxFootprintCorners({
        x: 0,
        y: centerY,
        length: box.length,
        width: box.width,
        rotation: 90,
      }),
    };
  });

  const totalLength = boxes.length ? cursor : 0;
  const offsetY = totalLength / 2;
  const centeredBoxes = boxes.map((box) => {
    const centered = {
      ...box,
      y: box.y - offsetY,
    };
    return {
      ...centered,
      corners: getBoxFootprintCorners({
        x: centered.x,
        y: centered.y,
        length: centered.length,
        width: centered.width,
        rotation: centered.rotation,
      }),
    };
  });

  const bounds = centeredBoxes.reduce(
    (acc, box) =>
      box.corners.reduce(
        (next, corner) => ({
          minX: Math.min(next.minX, corner.x),
          maxX: Math.max(next.maxX, corner.x),
          minY: Math.min(next.minY, corner.y),
          maxY: Math.max(next.maxY, corner.y),
        }),
        acc,
      ),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );

  return {
    boxes: centeredBoxes,
    bounds,
    totalLength: Math.max(1, bounds.maxY - bounds.minY),
    totalWidth: Math.max(1, bounds.maxX - bounds.minX),
  };
}

function getGripperModel(config) {
  const cycleTarget = getEditorCycleTarget();
  const effectiveGripMode = cycleTarget?.gripMode || config.gripMode;
  const selectedPlacement = cycleTarget ? cycleTarget.members[0] : null;
  const baseLength = selectedPlacement ? selectedPlacement.box.length : config.boxLength;
  const baseWidth = selectedPlacement ? selectedPlacement.box.width : config.boxWidth;
  const activeBoxHeight = selectedPlacement ? selectedPlacement.box.height : config.boxHeight;
  const cycleQty = cycleTarget ? cycleTarget.qty : config.boxesPerPick;
  const pickupLayout = buildToolPickupLayout(
    cycleTarget,
    { ...config, gripMode: effectiveGripMode },
    baseLength,
    baseWidth,
  );
  const boxes = pickupLayout.boxes;
  const bounds = pickupLayout.bounds;
  const batchLength = pickupLayout.totalLength;
  const batchWidth = pickupLayout.totalWidth;
  const requiredDGrip = batchWidth;
  const inClampRange = requiredDGrip >= config.gripMin && requiredDGrip <= config.gripMax;
  const closeWithinBox = config.gripClose >= requiredDGrip;
  const allowedGripperLength = config.gripperLength * (1 + config.gripperOverhang / 100);
  const withinBeam = batchLength <= allowedGripperLength;
  const clampOk = config.gripMode === "vacuum" ? true : withinBeam && inClampRange && closeWithinBox;
  const orientationLabel =
    effectiveGripMode === "clamp-length"
      ? "Clamps on width faces"
      : effectiveGripMode === "clamp-width"
        ? "Clamps on length faces"
        : "Boxes presented for vacuum top pick";
  const placedOrientations = cycleTarget
    ? Array.from(
        new Set(
          cycleTarget.members.map((member) => (((member.box.rotation || 0) % 180) + 180) % 180).map((rotation) =>
            rotation === 90 ? "Width on pallet X" : "Length on pallet X",
          ),
        ),
      )
    : ["Length on pallet X"];
  const placedOrientationLabel =
    placedOrientations.length > 1 ? `Mixed: ${placedOrientations.join(" / ")}` : placedOrientations[0];
  const pickOrientationLabel =
    effectiveGripMode === "clamp-length"
      ? "Pre-pick rotated for width-face clamp"
      : effectiveGripMode === "clamp-width"
        ? "Pre-pick rotated for length-face clamp"
        : "Top pick, no side-clamp orientation";

  return {
    selectedPlacement,
    cycleQty,
    effectiveGripMode,
    productShape: config.productShape || "rectangular",
    productTypeId: config.productTypeId || "carton",
    activeBoxHeight,
    batchLength,
    batchWidth,
    allowedGripperLength,
    bounds,
    withinBeam,
    requiredDGrip,
    inClampRange,
    closeWithinBox,
    clampOk,
    orientationLabel,
    placedOrientationLabel,
    pickOrientationLabel,
    boxes,
  };
}

function renderGripperInfo(config) {
  const model = getGripperModel(config);
  const hostTransfer = getResolvedGripperTransfer(config);
  const modeLabel = model.effectiveGripMode === "vacuum" ? "Vacuum" : "Side clamp";
  const status =
    model.effectiveGripMode === "vacuum"
      ? "Pad-driven"
      : !model.withinBeam
        ? "Pickup exceeds gripper length"
      : !model.inClampRange
        ? "Out of Dgrip range"
        : !model.closeWithinBox
          ? "Grip close over-compresses box"
          : "Within range";
  const info = [
    { label: "Tool family", value: getGripperToolTypeLabel(config.gripperToolType || "vacuum") },
    { label: "Recipe cycle", value: `${Math.min(state.selectedRecipeCycleIndex + 1, Math.max(1, state.cycleTargets.length))} / ${Math.max(1, state.cycleTargets.length)}` },
    { label: "Derived grip mode", value: `${modeLabel} (${model.orientationLabel})` },
    { label: "Derived boxes per pick", value: model.cycleQty },
    { label: "Placed orientation", value: model.placedOrientationLabel },
    { label: "Pick orientation", value: model.pickOrientationLabel },
    { label: "Clamp length usage", value: `${round(model.batchLength)} / ${round(model.allowedGripperLength)} mm allowed` },
    { label: "Allowed overhang", value: `${round(config.gripperOverhang)}%` },
    { label: "Required grip opening", value: `${round(model.batchWidth)} mm` },
    { label: "Gripper length", value: `${round(config.gripperLength)} mm` },
    { label: "Required Dgrip", value: `${round(model.requiredDGrip)} mm` },
    { label: "Box orientation", value: model.orientationLabel },
    { label: "Grip axis open", value: `${config.gripOpen} mm` },
    { label: "Grip axis close", value: `${config.gripClose} mm` },
    { label: "Clamp status", value: status },
    { label: "Release model", value: "Symmetric around tool center" },
    { label: "Tool origin", value: `${config.toolOrigin.x}, ${config.toolOrigin.y}, ${config.toolOrigin.z}` },
  ];

  if (hostTransfer?.usableEnvelope) {
    info.splice(
      7,
      0,
      { label: "Usable envelope", value: `${Math.round(hostTransfer.usableEnvelope.widthMm)} x ${Math.round(hostTransfer.usableEnvelope.depthMm)} x ${Math.round(hostTransfer.usableEnvelope.heightMm)} mm` },
      { label: "Transfer fit", value: hostTransfer.fit?.fits ? "Fits" : "Out of envelope" },
      { label: "Ingress / egress", value: `${hostTransfer.motion?.pickIngressDirection || "-"} / ${hostTransfer.motion?.placeEgressDirection || "-"}` },
      { label: "Place motion", value: hostTransfer.motion?.placeMotionMode || "-" },
      { label: "Orientation", value: `${hostTransfer.orientation?.pickRzDeg ?? 0}° -> ${hostTransfer.orientation?.placeRzDeg ?? 0}°` },
    );
  }

  if (model.effectiveGripMode === "vacuum") {
    info[3] = { label: "Pad size", value: `${config.vacuumPadLength} x ${config.vacuumPadWidth} mm` };
    info[4] = { label: "Box orientation", value: model.orientationLabel };
    info[5] = {
      label: "Pad coverage",
      value: `${Math.round((config.vacuumPadLength * config.vacuumPadWidth) / Math.max(1, model.boxes[0].length * model.boxes[0].width) * 100)}% / box`,
    };
  }

  elements.gripperInfo.innerHTML = info
    .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
    .join("");
}

const GRIPPER_COMMON_IMPORT_FIELD_IDS = [
  "toolWidth",
  "toolDepth",
  "toolFrameHeight",
  "toolContactZ",
  "gripperLength",
  "gripperOverhang",
  "gripMin",
  "gripMax",
  "gripOpen",
  "gripClose",
  "vacuumPadLength",
  "vacuumPadWidth",
];

function getKnownGripperImportFieldIds() {
  return Array.from(
    new Set([
      ...GRIPPER_COMMON_IMPORT_FIELD_IDS,
      ...getAllGripperFamilies().flatMap((family) => (family.fields || []).map((field) => field.id)),
    ]),
  );
}

function getAllKnownGripperAssets() {
  return getAllGripperAssets(state.runtimeGripperAssets || []);
}

function getGripperAssetOverride(assetId) {
  if (!assetId) {
    return {};
  }
  return state.gripperAssetSemanticOverrides?.[assetId] || {};
}

function isGenericGripperNodeName(name) {
  const candidate = String(name || "").trim();
  if (!candidate) {
    return true;
  }
  return /^solid\d*(?:[_:.-].*)?$/i.test(candidate);
}

function normalizeMovingGroupId(value, fallbackNodeName = "") {
  const candidate = String(value || "").trim();
  if (candidate) {
    return candidate;
  }
  const fallback = String(fallbackNodeName || "").trim();
  return fallback ? `group:${fallback}` : "";
}

function sanitizeGripperMovingGroups(movingGroups) {
  if (!Array.isArray(movingGroups)) {
    return [];
  }
  const seen = new Set();
  return movingGroups
    .filter((entry) => entry && typeof entry === "object" && !isGenericGripperNodeName(entry.node))
    .filter((entry) => {
      const node = String(entry.node || "").trim();
      if (!node || seen.has(node)) {
        return false;
      }
      seen.add(node);
      return true;
    })
    .map((entry) => ({
      ...entry,
      node: String(entry.node || "").trim(),
      groupId: normalizeMovingGroupId(entry.groupId, entry.node),
    }));
}

function getEffectiveMovingGroups(movingGroups) {
  const normalizedEntries = sanitizeGripperMovingGroups(movingGroups);
  const groups = new Map();
  normalizedEntries.forEach((entry) => {
    const id = normalizeMovingGroupId(entry.groupId, entry.node);
    if (!id) {
      return;
    }
      if (!groups.has(id)) {
      groups.set(id, {
        id,
        role: entry.role || "carriage-axis",
        axis: entry.axis || "y",
        actuationMode: entry.actuationMode || "pneumatic-cylinder",
        direction: Number(entry.direction ?? 1) || 1,
        closedPosition: Number(entry.closedPosition ?? entry.homePosition ?? 0) || 0,
        openPosition: Number(entry.openPosition ?? entry.travelMax ?? 220) || 0,
        servoMin: Number(entry.servoMin ?? entry.travelMin ?? 0) || 0,
        servoMax: Number(entry.servoMax ?? entry.travelMax ?? 220) || 0,
        servoHome: Number(entry.servoHome ?? entry.homePosition ?? 0) || 0,
        servoAttach: Number(entry.servoAttach ?? entry.attachPosition ?? 180) || 0,
        nodes: [],
      });
    }
    const group = groups.get(id);
    if (!group.nodes.includes(entry.node)) {
      group.nodes.push(entry.node);
    }
  });
  return Array.from(groups.values());
}

function getSelectedGripperNodeNames() {
  return Array.isArray(state.selectedGripperSceneNodeNames) && state.selectedGripperSceneNodeNames.length
    ? state.selectedGripperSceneNodeNames
    : state.selectedGripperSceneNodeName
      ? [state.selectedGripperSceneNodeName]
      : [];
}

function buildGripperObjectTree(root) {
  if (!root) {
    return [];
  }
  const seen = new Set();
  function walk(node) {
    const children = [];
    (node.children || []).forEach((child) => {
      const built = walk(child);
      if (built) {
        children.push(built);
      }
    });
    const candidate = String(node.userData?.gripperNodeName || node.name || "").trim();
    const named = candidate && !isGenericGripperNodeName(candidate) && !seen.has(candidate);
    if (named) {
      seen.add(candidate);
      return { name: candidate, children };
    }
    if (children.length === 1) {
      return children[0];
    }
    if (children.length > 1) {
      return {
        name: "",
        children,
      };
    }
    return null;
  }
  const built = walk(root);
  return built?.children || (built?.name ? [built] : []);
}

function flattenGripperTreeForRender(nodes, depth = 0, parentExpanded = true) {
  const expanded = new Set(Array.isArray(state.gripperTreeExpandedNodeNames) ? state.gripperTreeExpandedNodeNames : []);
  const rows = [];
  (nodes || []).forEach((node) => {
    if (!node?.name && Array.isArray(node?.children)) {
      rows.push(...flattenGripperTreeForRender(node.children, depth, parentExpanded));
      return;
    }
    if (!node?.name || !parentExpanded) {
      return;
    }
    const hasChildren = Array.isArray(node.children) && node.children.some((child) => child?.name || child?.children?.length);
    const isExpanded = hasChildren ? expanded.has(node.name) : false;
    rows.push({
      name: node.name,
      depth,
      hasChildren,
      isExpanded,
    });
    if (hasChildren && isExpanded) {
      rows.push(...flattenGripperTreeForRender(node.children, depth + 1, true));
    }
  });
  return rows;
}

function sanitizeGripperSemantics(semantics) {
  if (!semantics || typeof semantics !== "object") {
    return {};
  }
  function sanitizeTransferSemantics(transfer) {
    if (!transfer || typeof transfer !== "object") {
      return {};
    }
    const numeric = (value, fallback = 0) => {
      const next = Number(value);
      return Number.isFinite(next) ? next : fallback;
    };
    return {
      usableWidthMm: Math.max(0, numeric(transfer.usableWidthMm, 0)),
      usableDepthMm: Math.max(0, numeric(transfer.usableDepthMm, 0)),
      usableHeightMm: Math.max(0, numeric(transfer.usableHeightMm, 0)),
      payloadOffsetZMm: numeric(transfer.payloadOffsetZMm, 0),
      pickIngressDirection: String(transfer.pickIngressDirection || "").trim(),
      placeEgressDirection: String(transfer.placeEgressDirection || "").trim(),
      supportReference: String(transfer.supportReference || "forks").trim() || "forks",
      stopReference: String(transfer.stopReference || "backrest").trim() || "backrest",
      pickOrientationMode: String(transfer.pickOrientationMode || "align-ingress").trim() || "align-ingress",
      placeOrientationMode: String(transfer.placeOrientationMode || "inherit-pick").trim() || "inherit-pick",
      placeMotionMode: String(transfer.placeMotionMode || "translate-place-withdraw").trim() || "translate-place-withdraw",
    };
  }
  const sanitized = {
    ...semantics,
  };
  if (isGenericGripperNodeName(sanitized.frameNode)) {
    delete sanitized.frameNode;
  }
  if (isGenericGripperNodeName(sanitized.tcpNode)) {
    delete sanitized.tcpNode;
  }
  sanitized.forkNodes = Array.isArray(sanitized.forkNodes)
    ? sanitized.forkNodes.filter((node) => !isGenericGripperNodeName(node))
    : [];
  sanitized.supportNodes = Array.isArray(sanitized.supportNodes)
    ? sanitized.supportNodes.filter((node) => !isGenericGripperNodeName(node))
    : [];
  sanitized.suctionNodes = Array.isArray(sanitized.suctionNodes)
    ? sanitized.suctionNodes.filter((node) => !isGenericGripperNodeName(node))
    : [];
  sanitized.movingGroups = sanitizeGripperMovingGroups(sanitized.movingGroups);
  sanitized.transfer = sanitizeTransferSemantics(sanitized.transfer);
  return sanitized;
}

function sanitizeGripperAssetSemanticOverrides(overrides) {
  if (!overrides || typeof overrides !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(overrides).map(([assetId, override]) => [
      assetId,
      {
        ...(override || {}),
        semantics: sanitizeGripperSemantics(override?.semantics),
      },
    ]),
  );
}

function resolveGripperSelectionNodeName(node) {
  let current = node || null;
  let fallbackNamedNode = "";
  while (current) {
    const candidateName = String(current.userData?.gripperNodeName || current.name || "").trim();
    if (candidateName) {
      if (!fallbackNamedNode) {
        fallbackNamedNode = candidateName;
      }
      if (!isGenericGripperNodeName(candidateName)) {
        return candidateName;
      }
    }
    current = current.parent || null;
  }
  return fallbackNamedNode;
}

function getMergedGripperAsset(asset) {
  if (!asset?.id) {
    return asset;
  }
  const override = getGripperAssetOverride(asset.id);
  if (!override || !Object.keys(override).length) {
    return asset;
  }
  const sanitizedOverrideSemantics = sanitizeGripperSemantics(override.semantics);
  return {
    ...asset,
    semantics: {
      ...(asset.semantics || {}),
      ...sanitizedOverrideSemantics,
      movingGroups: Array.isArray(sanitizedOverrideSemantics?.movingGroups)
        ? sanitizedOverrideSemantics.movingGroups
        : Array.isArray(asset.semantics?.movingGroups)
          ? asset.semantics.movingGroups
          : [],
      forkNodes: Array.isArray(sanitizedOverrideSemantics?.forkNodes)
        ? sanitizedOverrideSemantics.forkNodes
        : Array.isArray(asset.semantics?.forkNodes)
          ? asset.semantics.forkNodes
          : [],
      supportNodes: Array.isArray(sanitizedOverrideSemantics?.supportNodes)
        ? sanitizedOverrideSemantics.supportNodes
        : Array.isArray(asset.semantics?.supportNodes)
          ? asset.semantics.supportNodes
          : [],
      suctionNodes: Array.isArray(sanitizedOverrideSemantics?.suctionNodes)
        ? sanitizedOverrideSemantics.suctionNodes
        : Array.isArray(asset.semantics?.suctionNodes)
          ? asset.semantics.suctionNodes
          : [],
    },
  };
}

function getSelectedGripperAsset(config = null) {
  const installedGripper = config?.installedGripperId ? getInstalledGripperById(config.installedGripperId) : getActiveInstalledGripperForConfigurator();
  const explicitAssetId = installedGripper?.assetId || elements.gripperAssetSelect?.value || state.selectedGripperAssetId || config?.gripperAssetId || "";
  if (!explicitAssetId) {
    return null;
  }
  return getMergedGripperAsset(getGripperAssetById(explicitAssetId, state.runtimeGripperAssets || []));
}

function getCompatibleAssetsForToolType(toolType) {
  return getCompatibleGripperAssets(toolType, state.runtimeGripperAssets || []);
}

function renderGripperAssetOptions(toolType, selectedAssetId = "") {
  if (!elements.gripperAssetSelect) {
    return;
  }
  const compatibleAssets = getCompatibleAssetsForToolType(toolType);
  let nextSelectedId = compatibleAssets.some((asset) => asset.id === selectedAssetId) ? selectedAssetId : "";
  if (!nextSelectedId && compatibleAssets.length === 1) {
    nextSelectedId = compatibleAssets[0].id;
  }
  const optionsHtml = [
    '<option value="">Procedural preview</option>',
    ...compatibleAssets.map((asset) => `<option value="${asset.id}">${asset.label}</option>`),
  ].join("");
  if (elements.gripperAssetSelect) {
    elements.gripperAssetSelect.innerHTML = optionsHtml;
    elements.gripperAssetSelect.value = nextSelectedId;
  }
  state.selectedGripperAssetId = nextSelectedId;
}

function updateGripperAssetInfo(asset) {
  if (!elements.gripperAssetInfo) {
    return;
  }
  if (!asset) {
    elements.gripperAssetInfo.innerHTML = '<div class="info-card"><span>Model asset</span><strong>Procedural preview only</strong></div>';
    return;
  }
  const movingGroups = getEffectiveMovingGroups(asset.semantics?.movingGroups).length;
  const suctionNodes = Array.isArray(asset.semantics?.suctionNodes) ? asset.semantics.suctionNodes.length : 0;
  const forkNodes = Array.isArray(asset.semantics?.forkNodes) ? asset.semantics.forkNodes.length : 0;
  const supportNodes = Array.isArray(asset.semantics?.supportNodes) ? asset.semantics.supportNodes.length : 0;
  const contactMode = asset.semantics?.contactMode || asset.engine || asset.family;
  const frameNode = asset.semantics?.frameNode || "-";
  const tcpNode = asset.semantics?.tcpNode || "-";
  elements.gripperAssetInfo.innerHTML = [
    { label: "Model asset", value: asset.label },
    { label: "Family", value: asset.family },
    { label: "Frame node", value: frameNode },
    { label: "TCP node", value: tcpNode },
    { label: "Contact mode", value: contactMode },
    { label: "Attach dir", value: asset.semantics?.attachDirection || "-" },
    { label: "Fork nodes", value: String(forkNodes) },
    { label: "Moving groups", value: String(movingGroups) },
    { label: "Suction nodes", value: String(suctionNodes) },
    { label: "Support nodes", value: String(supportNodes) },
  ]
    .map((item) => `<div class="info-card"><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></div>`)
    .join("");
}

function renderGripperSemanticEditor(asset) {
  const transfer = asset?.semantics?.transfer || {};
  if (elements.gripperSemanticContactMode) {
    elements.gripperSemanticContactMode.value = asset?.semantics?.contactMode || "fork-support";
    elements.gripperSemanticContactMode.disabled = !asset;
  }
  if (elements.gripperSemanticAttachDirection) {
    elements.gripperSemanticAttachDirection.value = asset?.semantics?.attachDirection || "";
    elements.gripperSemanticAttachDirection.disabled = !asset;
  }
  const selectedNodeNames = getSelectedGripperNodeNames();
  const selectedNodeName = selectedNodeNames[0] || "";
  const effectiveMovingGroups = getEffectiveMovingGroups(asset?.semantics?.movingGroups);
  const movingGroup =
    (state.selectedGripperMovingGroupId ? effectiveMovingGroups.find((entry) => entry.id === state.selectedGripperMovingGroupId) : null) ||
    (selectedNodeName ? effectiveMovingGroups.find((entry) => entry.nodes.includes(selectedNodeName)) : null);
  if (elements.gripperSemanticGroupId) {
    elements.gripperSemanticGroupId.value = movingGroup?.id || "carriage-main";
    elements.gripperSemanticGroupId.disabled = !asset;
  }
  if (elements.gripperSemanticMovingRole) {
    elements.gripperSemanticMovingRole.value = movingGroup?.role || "carriage-axis";
    elements.gripperSemanticMovingRole.disabled = !asset;
  }
  if (elements.gripperSemanticMotionAxis) {
    elements.gripperSemanticMotionAxis.value = movingGroup?.axis || "y";
    elements.gripperSemanticMotionAxis.disabled = !asset;
  }
  if (elements.gripperSemanticActuationMode) {
    elements.gripperSemanticActuationMode.value = movingGroup?.actuationMode || "pneumatic-cylinder";
    elements.gripperSemanticActuationMode.disabled = !asset;
  }
  if (elements.gripperSemanticMotionDirection) {
    elements.gripperSemanticMotionDirection.value = String(movingGroup?.direction ?? 1);
    elements.gripperSemanticMotionDirection.disabled = !asset;
  }
  if (elements.gripperSemanticClosedPosition) {
    elements.gripperSemanticClosedPosition.value = String(movingGroup?.closedPosition ?? 0);
    elements.gripperSemanticClosedPosition.disabled = !asset;
  }
  if (elements.gripperSemanticOpenPosition) {
    elements.gripperSemanticOpenPosition.value = String(movingGroup?.openPosition ?? 220);
    elements.gripperSemanticOpenPosition.disabled = !asset;
  }
  if (elements.gripperSemanticServoMin) {
    elements.gripperSemanticServoMin.value = String(movingGroup?.servoMin ?? 0);
    elements.gripperSemanticServoMin.disabled = !asset;
  }
  if (elements.gripperSemanticServoMax) {
    elements.gripperSemanticServoMax.value = String(movingGroup?.servoMax ?? 220);
    elements.gripperSemanticServoMax.disabled = !asset;
  }
  if (elements.gripperSemanticServoHome) {
    elements.gripperSemanticServoHome.value = String(movingGroup?.servoHome ?? 0);
    elements.gripperSemanticServoHome.disabled = !asset;
  }
  if (elements.gripperSemanticServoAttach) {
    elements.gripperSemanticServoAttach.value = String(movingGroup?.servoAttach ?? 180);
    elements.gripperSemanticServoAttach.disabled = !asset;
  }
  const actuationMode = movingGroup?.actuationMode || elements.gripperSemanticActuationMode?.value || "pneumatic-cylinder";
  elements.gripperSemanticClosedPositionRow?.classList.toggle("hidden", actuationMode !== "pneumatic-cylinder");
  elements.gripperSemanticOpenPositionRow?.classList.toggle("hidden", actuationMode !== "pneumatic-cylinder");
  elements.gripperSemanticServoMinRow?.classList.toggle("hidden", actuationMode !== "servo-motor-jt7");
  elements.gripperSemanticServoMaxRow?.classList.toggle("hidden", actuationMode !== "servo-motor-jt7");
  elements.gripperSemanticServoHomeRow?.classList.toggle("hidden", actuationMode !== "servo-motor-jt7");
  elements.gripperSemanticServoAttachRow?.classList.toggle("hidden", actuationMode !== "servo-motor-jt7");
  if (elements.gripperMotionHomeBtn) {
    elements.gripperMotionHomeBtn.textContent = actuationMode === "servo-motor-jt7" ? "Home" : "Closed";
  }
  if (elements.gripperMotionAttachBtn) {
    elements.gripperMotionAttachBtn.textContent = actuationMode === "servo-motor-jt7" ? "Attach" : "Open";
  }
  if (elements.gripperMotionOpenBtn) {
    elements.gripperMotionOpenBtn.textContent = actuationMode === "servo-motor-jt7" ? "Open" : "Toggle";
  }
  if (elements.gripperMotionPreviewSlider) {
    elements.gripperMotionPreviewSlider.value = String(Math.round((state.gripperMotionPreviewRatio || 0) * 100));
    elements.gripperMotionPreviewSlider.disabled = !asset;
  }
  if (elements.gripperTransferUsableWidth) {
    elements.gripperTransferUsableWidth.value = String(transfer.usableWidthMm ?? 600);
    elements.gripperTransferUsableWidth.disabled = !asset;
  }
  if (elements.gripperTransferUsableDepth) {
    elements.gripperTransferUsableDepth.value = String(transfer.usableDepthMm ?? 400);
    elements.gripperTransferUsableDepth.disabled = !asset;
  }
  if (elements.gripperTransferUsableHeight) {
    elements.gripperTransferUsableHeight.value = String(transfer.usableHeightMm ?? 400);
    elements.gripperTransferUsableHeight.disabled = !asset;
  }
  if (elements.gripperTransferPayloadOffsetZ) {
    elements.gripperTransferPayloadOffsetZ.value = String(transfer.payloadOffsetZMm ?? 0);
    elements.gripperTransferPayloadOffsetZ.disabled = !asset;
  }
  if (elements.gripperTransferPickIngress) {
    elements.gripperTransferPickIngress.value = transfer.pickIngressDirection || "";
    elements.gripperTransferPickIngress.disabled = !asset;
  }
  if (elements.gripperTransferPlaceEgress) {
    elements.gripperTransferPlaceEgress.value = transfer.placeEgressDirection || "";
    elements.gripperTransferPlaceEgress.disabled = !asset;
  }
  if (elements.gripperTransferSupportReference) {
    elements.gripperTransferSupportReference.value = transfer.supportReference || "forks";
    elements.gripperTransferSupportReference.disabled = !asset;
  }
  if (elements.gripperTransferStopReference) {
    elements.gripperTransferStopReference.value = transfer.stopReference || "backrest";
    elements.gripperTransferStopReference.disabled = !asset;
  }
  if (elements.gripperTransferPickOrientation) {
    elements.gripperTransferPickOrientation.value = transfer.pickOrientationMode || "align-ingress";
    elements.gripperTransferPickOrientation.disabled = !asset;
  }
  if (elements.gripperTransferPlaceOrientation) {
    elements.gripperTransferPlaceOrientation.value = transfer.placeOrientationMode || "inherit-pick";
    elements.gripperTransferPlaceOrientation.disabled = !asset;
  }
  if (elements.gripperTransferPlaceMotion) {
    elements.gripperTransferPlaceMotion.value = transfer.placeMotionMode || "translate-place-withdraw";
    elements.gripperTransferPlaceMotion.disabled = !asset;
  }
  renderGripperSemanticEditorSummary(asset, movingGroup);
  [
    elements.gripperSetFrameBtn,
    elements.gripperSetTcpBtn,
    elements.gripperToggleForkBtn,
    elements.gripperToggleSupportBtn,
    elements.gripperSetMovingBtn,
    elements.gripperClearSemanticBtn,
  ].forEach((button) => {
    if (button) {
      button.disabled = !asset || !selectedNodeNames.length;
    }
  });
  renderGripperObjectTree(asset);
  renderGripperMovingGroups(asset);
}

function updateGripperAssetOverride(assetId, updater) {
  if (!assetId) {
    return;
  }
  const current = getGripperAssetOverride(assetId);
  const next = typeof updater === "function" ? updater(current) : updater;
  state.gripperAssetSemanticOverrides = {
    ...(state.gripperAssetSemanticOverrides || {}),
    [assetId]: {
      ...(next || {}),
      semantics: sanitizeGripperSemantics(next?.semantics),
    },
  };
  canonicalizeGripperAssetOverride(assetId);
}

async function canonicalizeGripperAssetOverride(assetId) {
  if (!assetId) {
    return;
  }
  const asset = getGripperAssetById(assetId, state.runtimeGripperAssets || []);
  if (!asset) {
    return;
  }
  const token = `${Date.now()}-${Math.random()}`;
  state.gripperOverrideCanonicalizationTokens = {
    ...(state.gripperOverrideCanonicalizationTokens || {}),
    [assetId]: token,
  };
  try {
    const result = await hostResolveGripperAsset({
      asset,
      override: getGripperAssetOverride(assetId),
    });
    if (state.gripperOverrideCanonicalizationTokens?.[assetId] !== token) {
      return;
    }
    if (result?.overrideSemantics) {
      state.gripperAssetSemanticOverrides = {
        ...(state.gripperAssetSemanticOverrides || {}),
        [assetId]: {
          ...(getGripperAssetOverride(assetId) || {}),
          semantics: sanitizeGripperSemantics(result.overrideSemantics),
        },
      };
      render();
    }
  } catch (error) {
  }
}

async function canonicalizeAllGripperOverrides() {
  const overrides = state.gripperAssetSemanticOverrides || {};
  if (!Object.keys(overrides).length) {
    return;
  }
  try {
    const result = await hostResolveGripperAsset({ overrides });
    if (result?.overrides && typeof result.overrides === "object") {
      state.gripperAssetSemanticOverrides = sanitizeGripperAssetSemanticOverrides(result.overrides);
    }
  } catch (error) {
  }
}

function replaceSemanticArrayValue(items, nodeName, nextState = null) {
  const currentItems = Array.isArray(items) ? items.slice() : [];
  const withoutNode = currentItems.filter((value) => value !== nodeName);
  if (nextState === false) {
    return withoutNode;
  }
  if (nextState === true || !currentItems.includes(nodeName)) {
    withoutNode.push(nodeName);
    return withoutNode;
  }
  return withoutNode;
}

function updateSelectedAssetSemanticPatch(patchBuilder) {
  const asset = getSelectedGripperAsset();
  if (!asset?.id) {
    return;
  }
  updateGripperAssetOverride(asset.id, (current) => {
    const currentSemantics = {
      ...(asset.semantics || {}),
      ...(current.semantics || {}),
      movingGroups: Array.isArray(current.semantics?.movingGroups)
        ? current.semantics.movingGroups
        : Array.isArray(asset.semantics?.movingGroups)
          ? asset.semantics.movingGroups
          : [],
      forkNodes: Array.isArray(current.semantics?.forkNodes)
        ? current.semantics.forkNodes
        : Array.isArray(asset.semantics?.forkNodes)
          ? asset.semantics.forkNodes
          : [],
      supportNodes: Array.isArray(current.semantics?.supportNodes)
        ? current.semantics.supportNodes
        : Array.isArray(asset.semantics?.supportNodes)
          ? asset.semantics.supportNodes
          : [],
      suctionNodes: Array.isArray(current.semantics?.suctionNodes)
        ? current.semantics.suctionNodes
        : Array.isArray(asset.semantics?.suctionNodes)
          ? asset.semantics.suctionNodes
          : [],
    };
    const nextSemantics = patchBuilder(currentSemantics);
    return {
      ...current,
      semantics: nextSemantics,
    };
  });
  render();
  savePersistedSettings();
}

function handleGripperSemanticSelection(action) {
  const asset = getSelectedGripperAsset();
  const selectedNodeNames =
    Array.isArray(state.selectedGripperSceneNodeNames) && state.selectedGripperSceneNodeNames.length
      ? state.selectedGripperSceneNodeNames
      : state.selectedGripperSceneNodeName
        ? [state.selectedGripperSceneNodeName]
        : [];
  const selectedNodeName = selectedNodeNames[0] || "";
  if (!asset?.id || !selectedNodeNames.length) {
    return;
  }
  if (action === "frame") {
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      frameNode: selectedNodeName,
    }));
    return;
  }
  if (action === "tcp") {
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      tcpNode: selectedNodeName,
    }));
    return;
  }
  if (action === "fork") {
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      forkNodes: selectedNodeNames.reduce((items, nodeName) => replaceSemanticArrayValue(items, nodeName), semantics.forkNodes),
    }));
    return;
  }
  if (action === "support") {
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      supportNodes: selectedNodeNames.reduce((items, nodeName) => replaceSemanticArrayValue(items, nodeName), semantics.supportNodes),
    }));
    return;
  }
  if (action === "moving") {
    const motionFields = getSelectedMovingPartFields();
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      movingGroups: [
        ...(Array.isArray(semantics.movingGroups) ? semantics.movingGroups.filter((entry) => !selectedNodeNames.includes(entry.node)) : []),
        ...selectedNodeNames.map((nodeName) => ({ node: nodeName, ...motionFields })),
      ],
    }));
    return;
  }
  if (action === "clear") {
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      frameNode: semantics.frameNode === selectedNodeName ? "" : semantics.frameNode,
      tcpNode: semantics.tcpNode === selectedNodeName ? "" : semantics.tcpNode,
      forkNodes: selectedNodeNames.reduce((items, nodeName) => replaceSemanticArrayValue(items, nodeName, false), semantics.forkNodes),
      supportNodes: selectedNodeNames.reduce((items, nodeName) => replaceSemanticArrayValue(items, nodeName, false), semantics.supportNodes),
      movingGroups: Array.isArray(semantics.movingGroups) ? semantics.movingGroups.filter((entry) => !selectedNodeNames.includes(entry.node)) : [],
    }));
  }
}

function updateSelectedAssetGlobalSemantics() {
  const asset = getSelectedGripperAsset();
  if (!asset?.id) {
    return;
  }
  updateSelectedAssetSemanticPatch((semantics) => ({
    ...semantics,
    contactMode: elements.gripperSemanticContactMode?.value || semantics.contactMode || "",
    attachDirection: elements.gripperSemanticAttachDirection?.value || "",
  }));
}

function updateSelectedAssetTransferSemantics() {
  const asset = getSelectedGripperAsset();
  if (!asset?.id) {
    return;
  }
  updateSelectedAssetSemanticPatch((semantics) => ({
    ...semantics,
    transfer: {
      ...(semantics.transfer || {}),
      usableWidthMm: Math.max(0, Number(elements.gripperTransferUsableWidth?.value || 0) || 0),
      usableDepthMm: Math.max(0, Number(elements.gripperTransferUsableDepth?.value || 0) || 0),
      usableHeightMm: Math.max(0, Number(elements.gripperTransferUsableHeight?.value || 0) || 0),
      payloadOffsetZMm: Number(elements.gripperTransferPayloadOffsetZ?.value || 0) || 0,
      pickIngressDirection: elements.gripperTransferPickIngress?.value || "",
      placeEgressDirection: elements.gripperTransferPlaceEgress?.value || "",
      supportReference: elements.gripperTransferSupportReference?.value || "forks",
      stopReference: elements.gripperTransferStopReference?.value || "backrest",
      pickOrientationMode: elements.gripperTransferPickOrientation?.value || "align-ingress",
      placeOrientationMode: elements.gripperTransferPlaceOrientation?.value || "inherit-pick",
      placeMotionMode: elements.gripperTransferPlaceMotion?.value || "translate-place-withdraw",
    },
  }));
}

function getSelectedMovingPartFields() {
  const actuationMode = elements.gripperSemanticActuationMode?.value || "pneumatic-cylinder";
  return {
    groupId: normalizeMovingGroupId(elements.gripperSemanticGroupId?.value || "", getSelectedGripperNodeNames()[0] || ""),
    role: elements.gripperSemanticMovingRole?.value?.trim() || "carriage-axis",
    axis: elements.gripperSemanticMotionAxis?.value || "y",
    actuationMode,
    direction: Number(elements.gripperSemanticMotionDirection?.value || "1") || 1,
    closedPosition: Number(elements.gripperSemanticClosedPosition?.value || "0") || 0,
    openPosition: Number(elements.gripperSemanticOpenPosition?.value || "220") || 0,
    servoMin: Number(elements.gripperSemanticServoMin?.value || "0") || 0,
    servoMax: Number(elements.gripperSemanticServoMax?.value || "220") || 0,
    servoHome: Number(elements.gripperSemanticServoHome?.value || "0") || 0,
    servoAttach: Number(elements.gripperSemanticServoAttach?.value || "180") || 0,
  };
}

function renderGripperSemanticEditorSummary(asset, movingGroup = null) {
  const selectedNodeNames = getSelectedGripperNodeNames();
  const selectedNodeName = selectedNodeNames[0] || "";
  const draftMoving = selectedNodeName ? getSelectedMovingPartFields() : null;
  const currentMoving = movingGroup || null;
  const movingSummarySource = currentMoving || draftMoving;
  const effectiveMovingGroups = getEffectiveMovingGroups(asset?.semantics?.movingGroups);
  if (elements.gripperSemanticSelectionInfo) {
    const selectedRoleSummary = selectedNodeName
      ? [
          asset?.semantics?.frameNode === selectedNodeName ? "Frame" : null,
          asset?.semantics?.tcpNode === selectedNodeName ? "TCP" : null,
          asset?.semantics?.forkNodes?.includes(selectedNodeName) ? "Fork" : null,
          asset?.semantics?.supportNodes?.includes(selectedNodeName) ? "Support" : null,
          movingSummarySource ? `Moving (${movingSummarySource.axis}${movingSummarySource.direction > 0 ? "+" : "-"})` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : "";
    elements.gripperSemanticSelectionInfo.innerHTML = [
      { label: "Selected", value: selectedNodeNames.length ? `${selectedNodeNames.length} part(s)` : "None" },
      { label: "Primary part", value: selectedNodeName || "-" },
      { label: "Assigned roles", value: selectedRoleSummary || "-" },
      { label: "Hint", value: asset ? "Click to select. Ctrl/Shift-click adds to selection." : "Select a model asset first." },
    ]
      .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
      .join("");
  }
  if (elements.gripperSemanticSummary) {
    elements.gripperSemanticSummary.innerHTML = asset
      ? [
          { label: "Frame", value: asset.semantics?.frameNode || "-" },
          { label: "TCP", value: asset.semantics?.tcpNode || "-" },
          { label: "Contact mode", value: elements.gripperSemanticContactMode?.value || asset.semantics?.contactMode || "-" },
          { label: "Attach dir", value: elements.gripperSemanticAttachDirection?.value || asset.semantics?.attachDirection || "-" },
          { label: "Selected group", value: state.selectedGripperMovingGroupId || elements.gripperSemanticGroupId?.value || currentMoving?.id || "-" },
          { label: "Actuation", value: draftMoving?.actuationMode === "servo-motor-jt7" ? "Servo Motor JT7" : "Pneumatic Cylinder" },
          { label: "Selected axis", value: draftMoving?.axis || "-" },
          { label: "Selected dir", value: draftMoving ? (draftMoving.direction > 0 ? "Positive" : "Negative") : "-" },
          { label: "Motion preset", value: state.gripperMotionPreviewPreset || "home" },
          { label: "Slider", value: `${Math.round((state.gripperMotionPreviewRatio || 0) * 100)}%` },
          { label: "Fork nodes", value: String(asset.semantics?.forkNodes?.length || 0) },
          { label: "Support nodes", value: String(asset.semantics?.supportNodes?.length || 0) },
          { label: "Moving groups", value: String(effectiveMovingGroups.length || 0) },
        ]
          .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
          .join("")
      : "";
  }
}

function renderGripperObjectTree(asset) {
  if (!elements.gripperObjectTree) {
    return;
  }
  const selectedNodeNames = getSelectedGripperNodeNames();
  if (!asset?.id) {
    elements.gripperObjectTree.innerHTML = '<div class="placeholder-card">Select a model asset first.</div>';
    return;
  }
  const cachedAssetScene =
    asset.id && state.gripperAssetModelCache instanceof Map ? state.gripperAssetModelCache.get(asset.id) : null;
  if (!cachedAssetScene) {
    elements.gripperObjectTree.innerHTML = '<div class="placeholder-card">Model not loaded yet.</div>';
    return;
  }
  const tree = buildGripperObjectTree(cachedAssetScene);
  const rows = flattenGripperTreeForRender(tree);
  elements.gripperObjectTree.innerHTML = rows
    .map(
      (entry) => `
        <div class="gripper-tree-row" style="padding-left:${8 + entry.depth * 14}px">
          <button type="button" class="gripper-tree-node-toggle ${entry.hasChildren ? "" : "placeholder"}" data-tree-toggle="${escapeHtml(entry.name)}">${entry.hasChildren ? (entry.isExpanded ? "▾" : "▸") : "▸"}</button>
          <button type="button" draggable="true" class="gripper-tree-node ${selectedNodeNames.includes(entry.name) ? "active" : ""}" data-node-name="${escapeHtml(entry.name)}">
            <span class="gripper-tree-node-name">${escapeHtml(entry.name)}</span>
          </button>
        </div>`,
    )
    .join("");
}

function renderGripperMovingGroups(asset) {
  if (!elements.gripperMovingGroups) {
    return;
  }
  if (!asset?.id) {
    elements.gripperMovingGroups.innerHTML = '<div class="placeholder-card">No moving groups.</div>';
    return;
  }
  const groups = getEffectiveMovingGroups(asset.semantics?.movingGroups);
  if (!groups.length) {
    elements.gripperMovingGroups.innerHTML = '<div class="placeholder-card">No moving groups defined.</div>';
    return;
  }
  elements.gripperMovingGroups.innerHTML = groups
    .map(
      (group) => `
        <button type="button" class="gripper-group-row ${state.selectedGripperMovingGroupId === group.id ? "active" : ""}" data-group-id="${escapeHtml(group.id)}">
          <span class="gripper-group-id">${escapeHtml(group.id)}</span>
          <span class="gripper-group-meta">${escapeHtml(group.actuationMode === "servo-motor-jt7" ? "Servo JT7" : "Pneumatic")} | ${escapeHtml((group.axis || "y").toUpperCase())} | ${group.nodes.length} nodes</span>
        </button>`,
    )
    .join("");
}

function selectGripperMovingGroup(groupId) {
  const asset = getSelectedGripperAsset();
  if (!asset?.id || !groupId) {
    return;
  }
  const group = getEffectiveMovingGroups(asset.semantics?.movingGroups).find((entry) => entry.id === groupId);
  if (!group) {
    return;
  }
  state.selectedGripperMovingGroupId = group.id;
  state.selectedGripperSceneNodeNames = group.nodes.slice();
  state.selectedGripperSceneNodeName = group.nodes[0] || "";
  render();
}

function deleteGripperMovingGroup(groupId) {
  const asset = getSelectedGripperAsset();
  if (!asset?.id || !groupId) {
    return;
  }
  updateSelectedAssetSemanticPatch((semantics) => ({
    ...semantics,
    movingGroups: Array.isArray(semantics.movingGroups) ? semantics.movingGroups.filter((entry) => normalizeMovingGroupId(entry.groupId, entry.node) !== groupId) : [],
  }));
  if (state.selectedGripperMovingGroupId === groupId) {
    state.selectedGripperMovingGroupId = "";
    state.selectedGripperSceneNodeName = "";
    state.selectedGripperSceneNodeNames = [];
  }
}

function hideGripperTreeContextMenu() {
  if (!elements.gripperTreeContextMenu) {
    return;
  }
  elements.gripperTreeContextMenu.classList.add("hidden");
  elements.gripperTreeContextMenu.style.left = "";
  elements.gripperTreeContextMenu.style.top = "";
  state.gripperTreeContextNodeName = "";
  state.gripperTreeContextGroupId = "";
  state.gripperTreeContextMode = "";
}

function showGripperTreeContextMenu(mode, clientX, clientY) {
  if (!elements.gripperTreeContextMenu) {
    return;
  }
  state.gripperTreeContextMode = mode;
  if (mode === "group") {
    elements.gripperTreeContextMenu.innerHTML = [
      '<button type="button" data-gripper-context-action="select-group">Select Group</button>',
      '<button type="button" data-gripper-context-action="edit-group">Edit Group</button>',
      '<button type="button" data-gripper-context-action="delete-group">Delete Group</button>',
    ].join("");
  } else {
    elements.gripperTreeContextMenu.innerHTML = [
      '<button type="button" data-gripper-context-action="frame">Set Frame</button>',
      '<button type="button" data-gripper-context-action="tcp">Set TCP</button>',
      '<button type="button" data-gripper-context-action="fork">Toggle Fork</button>',
      '<button type="button" data-gripper-context-action="support">Toggle Support</button>',
      '<button type="button" data-gripper-context-action="moving">Assign To Moving Group</button>',
      '<button type="button" data-gripper-context-action="clear">Clear Mapping</button>',
    ].join("");
  }
  elements.gripperTreeContextMenu.classList.remove("hidden");
  const menuWidth = elements.gripperTreeContextMenu.offsetWidth || 180;
  const menuHeight = elements.gripperTreeContextMenu.offsetHeight || 120;
  const pad = 8;
  const left = Math.min(Math.max(pad, clientX + 2), Math.max(pad, window.innerWidth - menuWidth - pad));
  const top = Math.min(Math.max(pad, clientY + 2), Math.max(pad, window.innerHeight - menuHeight - pad));
  elements.gripperTreeContextMenu.style.left = `${left}px`;
  elements.gripperTreeContextMenu.style.top = `${top}px`;
}

function getMotionOffsetForGroup(group) {
  const actuationMode = group?.actuationMode || "pneumatic-cylinder";
  if (actuationMode === "pneumatic-cylinder") {
    const closedPosition = Number(group?.closedPosition ?? 0) || 0;
    const openPosition = Number(group?.openPosition ?? 220) || 0;
    if (state.gripperMotionPreviewPreset === "open") {
      return openPosition;
    }
    if (state.gripperMotionPreviewPreset === "attach") {
      return openPosition;
    }
    if (state.gripperMotionPreviewPreset === "custom") {
      const ratio = clamp(Number(state.gripperMotionPreviewRatio) || 0, 0, 1);
      return closedPosition + (openPosition - closedPosition) * ratio;
    }
    return closedPosition;
  }
  const servoMin = Number(group?.servoMin ?? 0) || 0;
  const servoMax = Number(group?.servoMax ?? 220) || 0;
  const servoHome = Number(group?.servoHome ?? servoMin) || 0;
  const servoAttach = Number(group?.servoAttach ?? servoMax) || 0;
  if (state.gripperMotionPreviewPreset === "home") {
    return servoHome;
  }
  if (state.gripperMotionPreviewPreset === "attach") {
    return servoAttach;
  }
  if (state.gripperMotionPreviewPreset === "open") {
    return servoMax;
  }
  const ratio = clamp(Number(state.gripperMotionPreviewRatio) || 0, 0, 1);
  return servoMin + (servoMax - servoMin) * ratio;
}

function hasMovingAncestor(node, movingGroups) {
  const effectiveGroups = getEffectiveMovingGroups(movingGroups);
  let current = node?.parent || null;
  while (current) {
    const currentName = current.userData?.gripperNodeName || current.name || "";
    if (currentName && effectiveGroups.some((entry) => entry.nodes.includes(currentName))) {
      return true;
    }
    current = current.parent || null;
  }
  return false;
}

function cloneGripperAssetScene(source) {
  return source.clone(true);
}

function getGripperNodeSemanticAncestors(node) {
  const ancestors = new Set();
  let current = node || null;
  while (current) {
    const name = String(current.userData?.gripperNodeName || current.name || "").trim();
    if (name) {
      ancestors.add(name);
    }
    current = current.parent || null;
  }
  return ancestors;
}

function findGripperSceneNodeBySemanticName(root, nodeName) {
  if (!root || !nodeName) {
    return null;
  }
  let match = null;
  root.traverse((node) => {
    if (match) {
      return;
    }
    const candidate = String(node.userData?.gripperNodeName || node.name || "").trim();
    if (candidate === nodeName) {
      match = node;
    }
  });
  return match;
}

function requestGripperAssetModel(asset) {
  if (!asset?.id || !asset.modelUrl) {
    return Promise.resolve(null);
  }
  if (!state.gripperAssetModelCache) {
    state.gripperAssetModelCache = new Map();
  }
  if (!state.gripperAssetModelPromises) {
    state.gripperAssetModelPromises = new Map();
  }
  if (state.gripperAssetModelCache.has(asset.id)) {
    return Promise.resolve(state.gripperAssetModelCache.get(asset.id));
  }
  if (state.gripperAssetModelPromises.has(asset.id)) {
    return state.gripperAssetModelPromises.get(asset.id);
  }
  const promise = new Promise((resolve, reject) => {
    gltfLoader.load(
      asset.modelUrl,
      (gltf) => {
        const scene = gltf?.scene || gltf?.scenes?.[0] || null;
        if (!scene) {
          reject(new Error(`Gripper asset ${asset.label || asset.id} has no scene.`));
          return;
        }
        state.gripperAssetModelCache.set(asset.id, scene);
        state.gripperAssetModelPromises.delete(asset.id);
        resolve(scene);
      },
      undefined,
      (error) => {
        state.gripperAssetModelPromises.delete(asset.id);
        reject(error instanceof Error ? error : new Error(`Could not load gripper asset ${asset.id}.`));
      },
    );
  });
  state.gripperAssetModelPromises.set(asset.id, promise);
  return promise;
}

function loadGripperSceneFromUrl(modelUrl) {
  if (!modelUrl) {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    gltfLoader.load(
      modelUrl,
      (gltf) => {
        const scene = gltf?.scene || gltf?.scenes?.[0] || null;
        if (!scene) {
          reject(new Error("Imported GLB has no scene."));
          return;
        }
        resolve(scene);
      },
      undefined,
      (error) => reject(error),
    );
  });
}

function attachGripperAssetPreview(root, assetScene, asset, config) {
  if (!root || !assetScene) {
    return null;
  }
  const preview = cloneGripperAssetScene(assetScene);
  preview.name = `gripper-asset-${asset.id}`;
  const staticBounds = new THREE.Box3().setFromObject(preview);
  const staticSize = staticBounds.getSize(new THREE.Vector3());
  const staticCenter = staticBounds.getCenter(new THREE.Vector3());
  const referenceWidth = Math.max(1, staticSize.x || config.toolWidth || 1);
  const scaleFactor = (config.toolWidth || referenceWidth) / referenceWidth;
  preview.userData.baseCenter = staticCenter.clone();
  preview.userData.baseSize = staticSize.clone();
  preview.traverse((node) => {
    if (node.name) {
      node.userData.gripperNodeName = node.name;
    }
    const movingGroups = getEffectiveMovingGroups(asset.semantics?.movingGroups);
    const movingGroup =
      node.name && movingGroups.length
        ? movingGroups.find((entry) => entry.nodes.includes(node.name))
        : null;
    if (movingGroup && !hasMovingAncestor(node, movingGroups)) {
      const displayOffset = getMotionOffsetForGroup(movingGroup) * (Number(movingGroup.direction) || 1);
      const offset = displayOffset / Math.max(scaleFactor || 1, 0.0001);
      const axis = (movingGroup.axis || "x").toLowerCase();
      const worldAxis =
        axis === "y"
          ? new THREE.Vector3(0, 0, 1)
          : axis === "z"
            ? new THREE.Vector3(0, 1, 0)
            : new THREE.Vector3(1, 0, 0);
      const deltaWorld = worldAxis.multiplyScalar(offset);
      const worldPosition = new THREE.Vector3();
      const targetWorldPosition = new THREE.Vector3();
      const localTargetPosition = new THREE.Vector3();
      node.getWorldPosition(worldPosition);
      targetWorldPosition.copy(worldPosition).add(deltaWorld);
      if (node.parent) {
        node.parent.worldToLocal(localTargetPosition.copy(targetWorldPosition));
      } else {
        localTargetPosition.copy(targetWorldPosition);
      }
      node.position.copy(localTargetPosition);
    }
    if (node.isMesh && node.material) {
      if (Array.isArray(node.material)) {
        node.material = node.material.map((material) => material.clone());
      } else {
        node.material = node.material.clone();
      }
      const semanticAncestors = getGripperNodeSemanticAncestors(node);
      const selectedNodeNames =
        Array.isArray(state.selectedGripperSceneNodeNames) && state.selectedGripperSceneNodeNames.length
          ? state.selectedGripperSceneNodeNames
          : state.selectedGripperSceneNodeName
            ? [state.selectedGripperSceneNodeName]
            : [];
      const isSelected = selectedNodeNames.some((name) => semanticAncestors.has(name));
      const isFrame = asset.semantics?.frameNode && semanticAncestors.has(asset.semantics.frameNode);
      const isTcp = asset.semantics?.tcpNode && semanticAncestors.has(asset.semantics.tcpNode);
      const isFork = Array.isArray(asset.semantics?.forkNodes) && asset.semantics.forkNodes.some((name) => semanticAncestors.has(name));
      const isSupport = Array.isArray(asset.semantics?.supportNodes) && asset.semantics.supportNodes.some((name) => semanticAncestors.has(name));
      const isMoving = movingGroups.some((entry) => entry.nodes.some((name) => semanticAncestors.has(name)));
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      materials.forEach((material) => {
        if ("emissive" in material) {
          material.emissive.setHex(0x000000);
          material.emissiveIntensity = 0;
          if (isFork) {
            material.emissive.setHex(0x1e6aa8);
            material.emissiveIntensity = 0.32;
          }
          if (isSupport) {
            material.emissive.setHex(0x98731d);
            material.emissiveIntensity = 0.36;
          }
          if (isMoving) {
            material.emissive.setHex(0x1f6d6f);
            material.emissiveIntensity = 0.38;
          }
          if (isFrame) {
            material.emissive.setHex(0x3a3fb2);
            material.emissiveIntensity = 0.42;
          }
          if (isTcp) {
            material.emissive.setHex(0x2ea34f);
            material.emissiveIntensity = 0.48;
          }
          if (isSelected) {
            material.emissive.setHex(0xd88b1c);
            material.emissiveIntensity = 0.82;
          }
        }
      });
    }
  });
  preview.position.sub(staticCenter);
  preview.scale.setScalar(scaleFactor);
  root.add(preview);
  return {
    baseCenter: staticCenter,
    baseSize: staticSize,
    scaleFactor,
    preview,
  };
}

function renderGripperImportStatus() {
  if (!elements.gripperImportStatus) {
    return;
  }
  elements.gripperImportStatus.textContent = state.lastImportedGripperStatus || "No imported gripper profile loaded.";
}

function buildCurrentGripperProfilePayload(config) {
  const family = getGripperFamily(config.gripperToolType || "vacuum");
  const settings = Object.fromEntries(
    [...GRIPPER_COMMON_IMPORT_FIELD_IDS, ...(family.fields || []).map((field) => field.id)].map((fieldId) => [fieldId, config[fieldId]]),
  );
  return {
    kind: "cpal-gripper-profile",
    version: 1,
    name: state.lastImportedGripperProfileName || `${family.label} Profile`,
    family: family.id,
    gripperAssetId: config.gripperAssetId || state.selectedGripperAssetId || "",
    settings,
  };
}

function slugifyGripperValue(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function downloadTextFile(filename, text, mimeType = "application/json") {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function exportCurrentGripperProfile() {
  const config = getInputs();
  const payload = buildCurrentGripperProfilePayload(config);
  const fileStem = slugifyGripperValue(payload.name || `${payload.family}-profile`) || `${payload.family}-profile`;
  downloadTextFile(`${fileStem}.json`, JSON.stringify(payload, null, 2));
  state.lastImportedGripperStatus = `Exported profile: ${payload.name}`;
  renderGripperImportStatus();
}

async function createCurrentGripperModule() {
  if (!state.settingsUnlocked) {
    return;
  }
  const config = getInputs();
  const family = getGripperFamily(config.gripperToolType || "vacuum");
  const defaultLabel = state.lastImportedGripperProfileName || `${family.label} Custom`;
  const label = window.prompt("Gripper module label", defaultLabel);
  if (!label) {
    return;
  }
  const suggestedId = slugifyGripperValue(label);
  const id = window.prompt("Gripper module id", suggestedId || `custom-${family.id}`);
  if (!id) {
    return;
  }
  const description = window.prompt("Gripper module description", `${label} generated from the editor.`);
  const payload = buildCurrentGripperProfilePayload(config);
  const data = await hostCreateGripperModule({
    id,
    label,
    description: description || "",
    baseFamily: family.id,
    profile: payload,
  });
  state.lastImportedGripperStatus = `Gripper family created: ${data.file || id}. Refresh to load it.`;
  renderGripperImportStatus();
}

async function importGripperAssetBundle(files) {
  const jsonFile = files.find((file) => /\.json$/i.test(file.name));
  if (!jsonFile) {
    throw new Error("Select a gripper asset descriptor JSON.");
  }
  const raw = await jsonFile.text();
  const parsed = JSON.parse(raw);
  if (!isGripperAssetDescriptor(parsed)) {
    throw new Error("Imported JSON is not a gripper asset descriptor.");
  }
  const glbFile = files.find((file) => /\.glb$/i.test(file.name));
  const modelUrlOverride = glbFile ? URL.createObjectURL(glbFile) : undefined;
  let analyzedDescriptor = parsed;
  if (modelUrlOverride) {
    const analysis = await hostAnalyzeGripperAsset({
      fileName: glbFile.name,
      glbBase64: await fileToBase64(glbFile),
      descriptor: parsed,
    });
    analyzedDescriptor = analysis.asset || parsed;
  }
  const normalizedAsset = normalizeGripperAssetDescriptor(analyzedDescriptor, {
    modelUrlOverride,
    source: glbFile ? "session-import" : "descriptor-import",
  });
  const nextAssets = getAllKnownGripperAssets().filter((asset) => asset.id !== normalizedAsset.id && asset.source !== "builtin");
  nextAssets.push(normalizedAsset);
  state.runtimeGripperAssets = nextAssets;
  if (!state.selectedInstalledGripperId) {
    addInstalledGripper({ family: normalizedAsset.family, assetId: normalizedAsset.id, physicsEngineId: normalizedAsset.engine });
  } else {
    updateInstalledGripper(state.selectedInstalledGripperId, {
      family: normalizedAsset.family,
      assetId: normalizedAsset.id,
      physicsEngineId: normalizedAsset.engine || normalizedAsset.family,
    });
    state.selectedGripperAssetId = normalizedAsset.id;
  }
  state.lastImportedGripperProfileName = normalizedAsset.label;
  state.lastImportedGripperStatus =
    `Imported gripper asset: ${normalizedAsset.label}` +
    (normalizedAsset.geometry?.overallWidthMm
      ? ` | ${Math.round(normalizedAsset.geometry.overallWidthMm)}x${Math.round(normalizedAsset.geometry.overallHeightMm || 0)}x${Math.round(normalizedAsset.geometry.overallDepthMm || 0)} mm`
      : "");
  if (normalizedAsset.family) {
    setActiveGripperToolType(normalizedAsset.family);
  }
  render();
  savePersistedSettings();
}

async function importGripperGlbAutoDescriptor(file) {
  const modelUrlOverride = URL.createObjectURL(file);
  const fileStem = String(file.name || "imported-gripper").replace(/\.[^.]+$/, "");
  const analysis = await hostAnalyzeGripperAsset({
    fileName: file.name,
    glbBase64: await fileToBase64(file),
    descriptor: {
      id: slugifyGripperValue(fileStem) || `gripper-${Date.now()}`,
      label: fileStem,
      modelFile: file.name,
    },
  });
  const inferredDescriptor = analysis.asset || {
    id: slugifyGripperValue(fileStem) || `gripper-${Date.now()}`,
    label: fileStem,
    modelFile: file.name,
  };
  const normalizedAsset = normalizeGripperAssetDescriptor(inferredDescriptor, {
    modelUrlOverride,
    source: "session-import",
  });
  const nextAssets = getAllKnownGripperAssets().filter((asset) => asset.id !== normalizedAsset.id && asset.source !== "builtin");
  nextAssets.push(normalizedAsset);
  state.runtimeGripperAssets = nextAssets;
  if (!state.selectedInstalledGripperId) {
    addInstalledGripper({ family: normalizedAsset.family, assetId: normalizedAsset.id, physicsEngineId: normalizedAsset.engine });
  } else {
    updateInstalledGripper(state.selectedInstalledGripperId, {
      family: normalizedAsset.family,
      assetId: normalizedAsset.id,
      physicsEngineId: normalizedAsset.engine || normalizedAsset.family,
    });
    state.selectedGripperAssetId = normalizedAsset.id;
  }
  state.lastImportedGripperProfileName = normalizedAsset.label;
  state.lastImportedGripperStatus =
    `Imported GLB with auto-analysis: ${normalizedAsset.label} | ${normalizedAsset.family}` +
    ` | ${Math.round(normalizedAsset.geometry?.overallWidthMm || 0)}x${Math.round(normalizedAsset.geometry?.overallHeightMm || 0)}x${Math.round(normalizedAsset.geometry?.overallDepthMm || 0)} mm`;
  if (normalizedAsset.family) {
    setActiveGripperToolType(normalizedAsset.family);
  }
  render();
  savePersistedSettings();
}

async function importGripperProfile(file) {
  const raw = await file.text();
  const parsed = JSON.parse(raw);
  const source = parsed?.gripperProfile && typeof parsed.gripperProfile === "object" ? parsed.gripperProfile : parsed;
  const familyId = String(source.family || source.gripperToolType || source.type || source.toolType || "").trim();
  const family = getAllGripperFamilies().find((item) => item.id === familyId);
  if (!family) {
    throw new Error("Unsupported gripper family in imported profile.");
  }

  const settings =
    source.settings && typeof source.settings === "object"
      ? source.settings
      : source.values && typeof source.values === "object"
        ? source.values
        : source.config && typeof source.config === "object"
          ? source.config
          : source;

  const defaults = getGripperDefaults(family.id);
  const activeFieldIds = new Set([...GRIPPER_COMMON_IMPORT_FIELD_IDS, ...(family.fields || []).map((field) => field.id)]);

  setActiveGripperToolType(family.id);

  activeFieldIds.forEach((fieldId) => {
    const input = elements[fieldId];
    if (!input) {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(settings, fieldId)) {
      input.value = settings[fieldId];
      return;
    }
    if (Object.prototype.hasOwnProperty.call(defaults, fieldId)) {
      input.value = defaults[fieldId];
    }
  });

  const importedAssetId = String(source.gripperAssetId || source.assetId || "").trim();
  const compatibleAssets = getCompatibleAssetsForToolType(family.id);
  const nextAssetId = compatibleAssets.some((asset) => asset.id === importedAssetId) ? importedAssetId : "";
  if (!state.selectedInstalledGripperId) {
    addInstalledGripper({ family: family.id, assetId: nextAssetId, physicsEngineId: family.id });
  } else {
    updateInstalledGripper(state.selectedInstalledGripperId, {
      family: family.id,
      assetId: nextAssetId,
      physicsEngineId: nextAssetId ? (getGripperAssetById(nextAssetId, state.runtimeGripperAssets || [])?.engine || family.id) : family.id,
    });
    state.selectedGripperAssetId = nextAssetId;
  }

  state.lastImportedGripperProfileName = String(source.name || source.profileName || file.name || family.label).trim();
  state.lastImportedGripperStatus = `Imported profile: ${state.lastImportedGripperProfileName}`;
  render();
  savePersistedSettings();
}

function drawGripper(config) {
  const canvas = elements.gripperCanvas;
  resizeCanvas(canvas, 560, 360);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const model = getGripperModel(config);
  const margin = 70;
  const spanX = Math.max(model.batchWidth, config.vacuumPadWidth, config.gripOpen, config.gripMax, 300);
  const spanY = Math.max(model.batchLength, config.vacuumPadLength, config.gripperLength, 300);
  const scale = Math.min((canvas.width - margin * 2) / spanX, (canvas.height - margin * 2) / spanY, 1.2);
  const center = { x: canvas.width * 0.5, y: canvas.height * 0.52 };
  const origin = {
    x: center.x + config.toolOrigin.x * scale,
    y: center.y - config.toolOrigin.y * scale,
  };

  drawGrid(ctx, canvas);
  drawBatchBoxes(ctx, model, center, scale);
  drawRecipeToolOverlay(ctx, config, model, center, scale);

  drawToolOrigin(ctx, origin);
  drawOriginLabel(ctx, origin, config.toolOrigin);
  drawGripperLegend(ctx, canvas);
}

function renderGripperEditor(config) {
  const installedGripper = getActiveInstalledGripperForConfigurator();
  const toolType = installedGripper?.family || config.gripperToolType || "vacuum";
  const family = getGripperFamily(toolType);
  const selectedAssetId = installedGripper?.assetId || config.gripperAssetId || "";
  renderInstalledGripperSelects(installedGripper?.id || state.selectedInstalledGripperId || "");
  renderGripperTypeCards(toolType);
  setActiveGripperToolType(toolType);
  applyInstalledGripperSettingsToUi(installedGripper);
  renderGripperAssetOptions(toolType, selectedAssetId);
  if (elements.gripperTypeSelect) {
    elements.gripperTypeSelect.value = toolType;
  }
  const resolvedSelectedAssetId = elements.gripperAssetSelect?.value || selectedAssetId || "";
  if (elements.gripperAssetSelect) {
    elements.gripperAssetSelect.value = resolvedSelectedAssetId;
  }
  if (installedGripper && installedGripper.assetId !== resolvedSelectedAssetId) {
    updateInstalledGripper(installedGripper.id, { assetId: resolvedSelectedAssetId });
  }
  if (elements.gripperPhysicsEngineSelect) {
    elements.gripperPhysicsEngineSelect.value = installedGripper?.physicsEngineId || getGripperAssetById(resolvedSelectedAssetId, state.runtimeGripperAssets || [])?.engine || toolType;
  }
  renderRecipeOptionsForSelect(
    elements.gripperSandboxRecipeSelect,
    state.gripperSandbox.recipeId || getActiveRecipe()?.id || "",
  );
  renderProductTypeSelectOptions(
    elements.gripperSandboxProductType,
    state.gripperSandbox.productTypeId || config.productTypeId || "carton",
  );
  if (elements.gripperSandboxPayloadMode) {
    elements.gripperSandboxPayloadMode.value = state.gripperSandbox.payloadMode || "single";
  }
  const selectedAsset = getSelectedGripperAsset({ gripperAssetId: resolvedSelectedAssetId });
  updateGripperAssetInfo(selectedAsset);
  if (elements.exportGripperBtn) {
    elements.exportGripperBtn.disabled = false;
  }
  if (elements.createGripperModuleBtn) {
    elements.createGripperModuleBtn.disabled = !state.settingsUnlocked;
  }
  if (elements.importGripperBtn) {
    elements.importGripperBtn.disabled = !state.settingsUnlocked;
  }
  if (elements.gripperSidebarToolType) {
    elements.gripperSidebarToolType.textContent = getGripperToolTypeLabel(toolType);
  }
  [elements.gripperVacuumPanel, elements.gripperSideJawPanel, elements.gripperForkPanel, elements.gripperNailPanel].forEach((panel) => {
    panel?.classList.add("hidden");
  });
  document.getElementById(family.panelId)?.classList.remove("hidden");

  const summary = [
    { label: "Installed gripper", value: installedGripper?.name || "-" },
    { label: "Tool family", value: getGripperToolTypeLabel(toolType) },
    { label: "Model asset", value: selectedAsset?.label || "Procedural preview" },
    { label: "Physics engine", value: installedGripper?.physicsEngineId || selectedAsset?.engine || toolType },
    { label: "Tool envelope", value: `${round(config.toolWidth)} x ${round(config.toolDepth)} x ${round(config.toolFrameHeight)} mm` },
    { label: "TCP to contact", value: `${round(config.toolContactZ)} mm` },
    { label: "Beam length", value: `${round(config.gripperLength)} mm` },
  ];
  if (state.lastImportedGripperProfileName) {
    summary.push({ label: "Imported profile", value: state.lastImportedGripperProfileName });
  }
  summary.push(...family.buildSummary(config, round));

  if (elements.gripperEditorInfo) {
    elements.gripperEditorInfo.innerHTML = summary
      .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
      .join("");
  }

  drawGripperEditorCanvas(config);
  renderGripperSandboxInfo();
  renderGripperImportStatus();
}

function renderSystemConfiguration(config) {
  ensureSystemUsersState();
  syncLegacyUserFields();
  syncSystemTabs();
  updateUserLoginButton(config);
  const authorityRole = getCurrentAuthorityRole();
  const canSeeDebugMode = getRoleRank(authorityRole) >= getRoleRank("engineer");
  renderRobotControllersDirectory(config);
  renderLabelEngineOptions(config.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID);
  if (elements.systemDebugModeRow) {
    elements.systemDebugModeRow.classList.toggle("hidden", !canSeeDebugMode);
  }
  if (!canSeeDebugMode && elements.systemDebugMode) {
    elements.systemDebugMode.checked = false;
  }
  if (elements.systemSidebarRobotTarget) {
    elements.systemSidebarRobotTarget.textContent = config.systemRobotTarget || "Not configured";
  }
  if (elements.systemSidebarUserRole) {
    elements.systemSidebarUserRole.textContent = getUserRoleLabel(config.systemUserRole || "guest");
  }

  renderUsersConfiguration(config);
  renderEdgeConnectionsDirectory();

  const info = [
    { label: "Active user", value: config.systemUserName },
    { label: "User role", value: getUserRoleLabel(config.systemUserRole) },
    { label: "Session login", value: config.sessionLoggedIn ? `${config.sessionUserName} (${getUserRoleLabel(config.sessionUserRole)})` : "Guest / signed out" },
    { label: "Application mode", value: config.systemAppMode },
    { label: "Debug mode", value: config.systemDebugMode ? "Enabled" : "Disabled" },
    { label: "Auto logout", value: `${Math.max(1, Math.floor(Number(config.systemAutoLogoutMinutes) || 15))} min` },
    { label: "Pallet metadata engine", value: getLabelEngine(config.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID).name },
    { label: "Default tab", value: config.systemDefaultTab || "overview" },
    { label: "Theme", value: config.systemUiTheme || "condor-light" },
    { label: "Density", value: config.systemUiDensity || "compact" },
    { label: "Edge node", value: config.systemEdgeNodeName || "CONDOR-EDGE-01" },
    { label: "Gateway", value: config.systemGatewayMode || "offline" },
    { label: "Edge endpoints", value: String((config.systemEdgeConnections || []).length || 0) },
    { label: "Remote backups", value: config.systemAllowRemoteBackup ? "Enabled" : "Disabled" },
    { label: "Robot target", value: `${config.systemRobotVendor.toUpperCase()} / ${config.systemRobotTarget}` },
    { label: "Robot model", value: config.systemRobotModel },
    { label: "Robots", value: String((config.systemRobotResources || []).length || 0) },
    { label: "Installed grippers", value: String((state.systemInstalledGrippers || []).length || 0) },
    { label: "Post processor", value: config.systemRobotPostProcessor || "-" },
    { label: "Connection", value: `${config.systemProtocol.toUpperCase()} ${config.systemRobotHost}:${config.systemRobotPort}` },
    { label: "Outbound", value: config.systemOutboundFormat },
    { label: "Cell", value: config.systemCellName },
    { label: "Pallet frames", value: String((config.systemPalletFrameResources || []).length || 0) },
    { label: "Pick sources", value: String((config.systemPickSourceResources || []).length || 0) },
    { label: "PLC target", value: config.systemPlcTarget || "-" },
    { label: "PLC connection", value: `${(config.systemPlcProtocol || "opcua").toUpperCase()} ${config.systemPlcHost || "-"}:${config.systemPlcPort || "-"}` },
    { label: "PLC post processor", value: config.systemPlcPostProcessor || "-" },
    { label: "Robot write", value: config.systemAllowRobotWrite ? "Enabled" : "Disabled" },
  ];

  if (elements.systemConfigInfo) {
    elements.systemConfigInfo.innerHTML = info
      .map((item) => `<div class="info-card"><span>${item.label}</span><strong>${item.value}</strong></div>`)
      .join("");
  }
  drawSystemCellLayout(config);
  renderSystemBackupLog();
}

function drawSystemCellLayout(config) {
  drawCellLayoutToCanvas(elements.systemCellLayoutCanvas, config);
}

function getOverviewCellLayoutHitAtPoint(x, y) {
  return (state.overviewCellLayoutHitRegions || []).find((region) => {
    if (region.shape === "circle") {
      const dx = x - region.x;
      const dy = y - region.y;
      return dx * dx + dy * dy <= region.radius * region.radius;
    }
    return (
      x >= region.x - region.width / 2 &&
      x <= region.x + region.width / 2 &&
      y >= region.y - region.height / 2 &&
      y <= region.y + region.height / 2
    );
  });
}

function updateOverviewRuntimeAssignmentsFromAsset(region) {
  if (!region) {
    return;
  }
  if (region.kind === "robot") {
    state.overviewRobotAssignment = region.name;
    if (elements.overviewRobotAssignment) {
      elements.overviewRobotAssignment.value = region.name;
    }
  } else if (region.kind === "pick") {
    state.overviewPickSource = region.name;
    if (elements.overviewPickSource) {
      elements.overviewPickSource.value = region.name;
    }
  } else if (region.kind === "pallet") {
    state.overviewPalletFrame = region.name;
    if (elements.overviewPalletFrame) {
      elements.overviewPalletFrame.value = region.name;
    }
  }
  render();
  savePersistedSettings();
}

function drawCellLayoutToCanvas(canvas, config) {
  if (!canvas) {
    return;
  }

  resizeCanvas(canvas, 720, 460);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const robots = config.systemRobotResources || [];
  const pickSources = config.systemPickSourceResources || [];
  const palletFrames = config.systemPalletFrameResources || [];
  const allResources = [...robots, ...pickSources, ...palletFrames];
  const hitRegions = [];
  const palette = getCanvasThemePalette();

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (!allResources.length) {
    ctx.fillStyle = palette.emptyText;
    ctx.font = "18px IBM Plex Sans";
    ctx.fillText("No cell resources configured.", 28, 42);
    return;
  }

  const minX = Math.min(...allResources.map((resource) => resource.x));
  const maxX = Math.max(...allResources.map((resource) => resource.x));
  const minY = Math.min(...allResources.map((resource) => resource.y));
  const maxY = Math.max(...allResources.map((resource) => resource.y));
  const spanX = Math.max(1200, maxX - minX);
  const spanY = Math.max(1200, maxY - minY);
  const padding = 64;
  const scale = Math.min((canvas.width - padding * 2) / spanX, (canvas.height - padding * 2) / spanY);
  const originX = padding + ((canvas.width - padding * 2) - spanX * scale) / 2;
  const originY = padding + ((canvas.height - padding * 2) - spanY * scale) / 2;
  const toCanvas = (x, y) => ({
    x: originX + (x - minX) * scale,
    y: canvas.height - originY - (y - minY) * scale,
  });

  ctx.strokeStyle = palette.boundsStroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(originX, canvas.height - originY - spanY * scale, spanX * scale, spanY * scale);

  const selectedRobotName = config.overviewRobotAssignment || robots[0]?.name || "";
  const selectedPickName = config.overviewPickSource || pickSources[0]?.name || "";
  const selectedPalletName = config.overviewPalletFrame || palletFrames[0]?.name || "";

  const drawLabel = (label, point, align = "center") => {
    ctx.fillStyle = palette.lightLabel;
    ctx.font = "12px IBM Plex Sans";
    ctx.textAlign = align;
    ctx.fillText(label, point.x, point.y);
    ctx.textAlign = "center";
  };

  pickSources.forEach((resource) => {
    const point = toCanvas(resource.x, resource.y);
    const width = Math.max(44, 320 * scale);
    const height = Math.max(20, 110 * scale);
    const active = resource.name === selectedPickName;
    ctx.fillStyle = active ? palette.pickFillActive : palette.pickFillIdle;
    ctx.strokeStyle = active ? palette.pickStrokeActive : palette.pickStrokeIdle;
    ctx.lineWidth = active ? 3 : 2;
    ctx.fillRect(point.x - width / 2, point.y - height / 2, width, height);
    ctx.strokeRect(point.x - width / 2, point.y - height / 2, width, height);
    drawLabel(resource.name, { x: point.x, y: point.y + height / 2 + 16 });
    hitRegions.push({ kind: "pick", name: resource.name, shape: "rect", x: point.x, y: point.y, width, height });
  });

  palletFrames.forEach((resource) => {
    const point = toCanvas(resource.x, resource.y);
    const width = Math.max(64, config.palletLength * scale);
    const height = Math.max(44, config.palletWidth * scale);
    const active = resource.name === selectedPalletName;
    ctx.fillStyle = active ? palette.palletFillActive : palette.palletFillIdle;
    ctx.strokeStyle = active ? palette.palletStrokeActive : palette.palletStrokeIdle;
    ctx.lineWidth = active ? 3 : 2;
    ctx.fillRect(point.x - width / 2, point.y - height / 2, width, height);
    ctx.strokeRect(point.x - width / 2, point.y - height / 2, width, height);
    drawLabel(resource.name, { x: point.x, y: point.y + height / 2 + 16 });
    hitRegions.push({ kind: "pallet", name: resource.name, shape: "rect", x: point.x, y: point.y, width, height });
  });

  robots.forEach((resource) => {
    const point = toCanvas(resource.x, resource.y);
    const radius = Math.max(16, 90 * scale);
    ctx.fillStyle = palette.robotFill;
    ctx.strokeStyle = palette.robotStroke;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    drawLabel(resource.name, { x: point.x, y: point.y - Math.max(24, 90 * scale) - 8 });
    hitRegions.push({ kind: "robot", name: resource.name, shape: "circle", x: point.x, y: point.y, radius });

    if (resource.name === selectedRobotName && selectedPickName) {
      const selectedPick = pickSources.find((item) => item.name === selectedPickName);
      if (selectedPick) {
        const pickPoint = toCanvas(selectedPick.x, selectedPick.y);
        ctx.strokeStyle = palette.pickLink;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 8]);
        ctx.beginPath();
        ctx.moveTo(point.x, point.y);
        ctx.lineTo(pickPoint.x, pickPoint.y);
        ctx.stroke();
      }
    }
    if (resource.name === selectedRobotName && selectedPalletName) {
      const selectedPallet = palletFrames.find((item) => item.name === selectedPalletName);
      if (selectedPallet) {
        const palletPoint = toCanvas(selectedPallet.x, selectedPallet.y);
        ctx.strokeStyle = palette.palletLink;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 8]);
        ctx.beginPath();
        ctx.moveTo(point.x, point.y);
        ctx.lineTo(palletPoint.x, palletPoint.y);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  });

  ctx.fillStyle = palette.lightLabel;
  ctx.font = "12px IBM Plex Sans";
  ctx.textAlign = "left";
  ctx.fillText(`Assigned robot: ${selectedRobotName || "-"}`, 18, 24);
  ctx.fillText(`Selected pick: ${selectedPickName || "-"}`, 18, 42);
  ctx.fillText(`Selected pallet: ${selectedPalletName || "-"}`, 18, 60);
  ctx.textAlign = "right";
  ctx.fillText(`Scale: 1 px â‰ˆ ${Math.max(1, Math.round(1 / Math.max(scale, 0.0001)))} mm`, canvas.width - 18, 24);
  ctx.textAlign = "center";
  if (canvas === elements.overviewCellLayoutCanvas) {
    state.overviewCellLayoutHitRegions = hitRegions;
  }
}

function drawGripperEditorCanvas(config) {
  drawGripperEditor3D(config);
}

function getSemanticDirectionVector(direction) {
  const value = String(direction || "").trim().toLowerCase();
  switch (value) {
    case "+x":
      return new THREE.Vector3(1, 0, 0);
    case "-x":
      return new THREE.Vector3(-1, 0, 0);
    case "+y":
      return new THREE.Vector3(0, 0, 1);
    case "-y":
      return new THREE.Vector3(0, 0, -1);
    case "+z":
      return new THREE.Vector3(0, 1, 0);
    case "-z":
      return new THREE.Vector3(0, -1, 0);
    default:
      return new THREE.Vector3(1, 0, 0);
  }
}

function addGripperTransferDebugOverlays(root, options = {}) {
  const transfer = options.transfer;
  const model = options.model;
  const size = options.size;
  const center = options.center;
  if (!root || !transfer?.usableEnvelope || !model || !size || !center) {
    return;
  }

  const fitOk = Boolean(transfer.fit?.fits);
  const ghostWidth = Math.max(20, Number(transfer.fit?.estimatedPickSpanWidthMm || model.batchWidth || 0));
  const ghostDepth = Math.max(20, Number(transfer.fit?.estimatedPickSpanDepthMm || model.batchLength || 0));
  const ghostHeight = Math.max(20, Number(transfer.summary?.boxHeightMm || model.activeBoxHeight || 0));
  const payloadOffsetZ = Number(transfer.usableEnvelope?.payloadOffsetZMm || 0);

  const overlayRoot = new THREE.Group();
  overlayRoot.name = "gripperTransferOverlay";

  const ghostMaterial = new THREE.MeshStandardMaterial({
    color: fitOk ? 0x7bf0cb : 0xff7a7a,
    transparent: true,
    opacity: 0.18,
    roughness: 0.4,
    metalness: 0.02,
    depthWrite: false,
  });
  const ghostBox = new THREE.Mesh(new THREE.BoxGeometry(ghostWidth, ghostHeight, ghostDepth), ghostMaterial);
  const ghostEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(ghostWidth, ghostHeight, ghostDepth)),
    new THREE.LineBasicMaterial({ color: fitOk ? 0x7bf0cb : 0xff7a7a, transparent: true, opacity: 0.9 }),
  );
  const ghostY = center.y - size.y * 0.16 + ghostHeight / 2 - payloadOffsetZ;
  ghostBox.position.set(0, ghostY - center.y, 0);
  ghostEdges.position.copy(ghostBox.position);
  overlayRoot.add(ghostBox);
  overlayRoot.add(ghostEdges);

  const supportPlate = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(ghostWidth, 40), 6, Math.max(Math.min(ghostDepth, size.z * 0.9), 30)),
    new THREE.MeshStandardMaterial({
      color: 0xf0c36b,
      transparent: true,
      opacity: 0.2,
      roughness: 0.55,
      metalness: 0.02,
      depthWrite: false,
    }),
  );
  supportPlate.position.set(0, ghostBox.position.y - ghostHeight / 2 - 6, 0);
  overlayRoot.add(supportPlate);

  if (String(transfer.contact?.stopReference || "").toLowerCase() !== "none") {
    const stopPlane = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(ghostWidth, 40), Math.max(ghostHeight, 40), 8),
      new THREE.MeshStandardMaterial({
        color: 0x4d7dff,
        transparent: true,
        opacity: 0.16,
        roughness: 0.45,
        metalness: 0.02,
        depthWrite: false,
      }),
    );
    stopPlane.position.set(0, ghostBox.position.y, -(ghostDepth / 2 + 12));
    overlayRoot.add(stopPlane);
  }

  const arrowLength = Math.max(120, Math.min(Math.max(size.x, 1), Math.max(size.z, 1)) * 0.42);
  const ingressDir = getSemanticDirectionVector(transfer.motion?.pickIngressDirection);
  const egressDir = getSemanticDirectionVector(transfer.motion?.placeEgressDirection);
  const ingressOrigin = ghostBox.position.clone().sub(ingressDir.clone().multiplyScalar(arrowLength * 0.65));
  const egressOrigin = ghostBox.position.clone();
  overlayRoot.add(new THREE.ArrowHelper(ingressDir, ingressOrigin, arrowLength, 0x37b36b, 28, 16));
  overlayRoot.add(new THREE.ArrowHelper(egressDir, egressOrigin, arrowLength, 0xffb347, 28, 16));

  root.add(overlayRoot);
}

function addGripperSandboxFloor(root, size) {
  if (!root || !size) {
    return;
  }
  const floorY = -size.y / 2 - 50;
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(size.x * 1.5, 800), 12, Math.max(size.z * 1.5, 800)),
    new THREE.MeshStandardMaterial({
      color: 0x33434d,
      roughness: 0.95,
      metalness: 0.02,
    }),
  );
  floor.position.set(0, floorY - 6, 0);
  floor.receiveShadow = true;
  root.add(floor);
  return floorY;
}

function addGripperSandboxBoundary(root, boundary, fit = null) {
  if (!root || !boundary) {
    return;
  }
  const color = fit === false ? 0xff6b6b : 0x4fc3f7;
  const geometry = new THREE.BoxGeometry(boundary.width, boundary.height, boundary.depth);
  const volume = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.88 }),
  );
  volume.name = "gripperPayloadBoundary";
  volume.position.set(0, boundary.minZ + boundary.height / 2, 0);
  root.add(volume);

  const support = new THREE.Mesh(
    new THREE.BoxGeometry(boundary.width, 6, boundary.depth),
    new THREE.MeshStandardMaterial({
      color: 0xf0c36b,
      transparent: true,
      opacity: state.gripperSandbox.supportWithdrawn ? 0.08 : 0.3,
      roughness: 0.7,
      metalness: 0,
      depthWrite: false,
    }),
  );
  support.name = "gripperPayloadSupportPlane";
  support.position.set(0, boundary.supportZ - 3, 0);
  root.add(support);
}

function updateGripperSandboxPhysics(boundary, payloadHeight, floorZ) {
  if (!state.gripperSandbox.loaded) {
    return null;
  }
  if (state.gripperSandbox.payloadCenterZ == null) {
    state.gripperSandbox.payloadCenterZ = boundary.supportZ + payloadHeight / 2;
    state.gripperSandbox.lastTickMs = performance.now();
  }
  if (!state.gripperSandbox.falling) {
    return {
      floorZ,
      payloadCenterZ: state.gripperSandbox.payloadCenterZ,
    };
  }
  const now = performance.now();
  const dt = Math.min(0.05, Math.max(0.001, (now - (state.gripperSandbox.lastTickMs || now)) / 1000));
  state.gripperSandbox.lastTickMs = now;
  const nextBody = stepGravityBody(
    { centerZ: state.gripperSandbox.payloadCenterZ, velocityZ: state.gripperSandbox.velocityZ },
    { dtSeconds: dt, floorZ, height: payloadHeight },
  );
  state.gripperSandbox.payloadCenterZ = nextBody.centerZ;
  state.gripperSandbox.velocityZ = nextBody.velocityZ;
  if (nextBody.resting) {
    state.gripperSandbox.falling = false;
    state.gripperSandbox.supportWithdrawn = true;
    state.gripperSandbox.contactState = "floor";
  }
  return {
    floorZ,
    payloadCenterZ: state.gripperSandbox.payloadCenterZ,
  };
}

function addGripperSandboxPayload(root, config, size, transfer) {
  if (!root || !size) {
    return null;
  }
  const payload = getGripperSandboxPayloadDefinition(config);
  const productType = payload.productType;
  const floorZ = -size.y / 2 - 50;
  const boundary = createPayloadBoundary(transfer, {
    width: Math.max(100, size.x * 0.8),
    depth: Math.max(100, size.z * 0.8),
    height: Math.max(payload.height, size.y * 0.7),
    supportZ: -size.y / 2 + 12,
  });
  const requestedCount = state.gripperSandbox.payloadMode === "recipe-pick" ? payload.boxesPerPick : 1;
  const layout = buildPayloadLayout(payload, boundary, requestedCount);
  state.gripperSandbox.retentionMode = inferRetentionMode(transfer);
  state.gripperSandbox.boundarySummary = `${Math.round(boundary.width)} x ${Math.round(boundary.depth)} x ${Math.round(boundary.height)} mm`;
  state.gripperSandbox.layoutSummary = `${layout.columns} x ${layout.rows}, R${layout.rotation}`;
  const boundaryKey = [boundary.width, boundary.depth, boundary.height, boundary.supportZ, payload.height, requestedCount].join(":");
  if (state.gripperSandbox.boundaryKey !== boundaryKey && !state.gripperSandbox.supportWithdrawn) {
    state.gripperSandbox.payloadCenterZ = null;
  }
  state.gripperSandbox.boundaryKey = boundaryKey;

  if (!state.gripperSandbox.loaded) {
    addGripperSandboxBoundary(root, boundary, null);
    return { boundary, layout, floorZ };
  }

  const physics = updateGripperSandboxPhysics(boundary, payload.height, floorZ);
  if (!physics) {
    return { boundary, layout, floorZ };
  }
  const fit = evaluatePayloadBounds(layout, boundary, physics.payloadCenterZ);
  state.gripperSandbox.boundaryFit = fit.fits;
  if (!state.gripperSandbox.falling && !state.gripperSandbox.supportWithdrawn) {
    state.gripperSandbox.contactState = fit.fits ? "supported" : "boundary-collision";
  }
  addGripperSandboxBoundary(root, boundary, fit.fits);

  const payloadConfig = {
    productShape: productType.shape,
    productTypeId: productType.id,
  };
  const payloadGroup = new THREE.Group();
  payloadGroup.name = "gripperSandboxPayloadGroup";
  payloadGroup.position.y = physics.payloadCenterZ;
  payloadGroup.userData.floorZ = floorZ;
  payloadGroup.userData.payloadHeight = payload.height;
  payloadGroup.userData.layout = layout;
  payloadGroup.userData.boundary = boundary;
  layout.boxes.forEach((box, index) => {
    const payloadMesh = makeBoxMesh(
      {
        length: payload.length,
        width: payload.width,
        height: payload.height,
        x: box.x,
        y: box.y,
        z: 0,
        rotation: box.rotation,
      },
      fit.fits ? 0x89b8cc : 0xff7a7a,
      payloadConfig,
      {},
    );
    payloadMesh.name = `gripperSandboxPayload_${index + 1}`;
    payloadGroup.add(payloadMesh);
  });
  root.add(payloadGroup);
  return { boundary, layout, fit, floorZ };
}

function scheduleGripperEditorRefresh() {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (state.activeTab !== "system" || state.systemConfigTab !== "gripper-configurator") {
        return;
      }
      drawGripperEditorCanvas(getInputs());
    });
  });
}

function handleGripperEditorCanvasClick(event) {
  const canvas = elements.gripperEditorCanvas;
  const targetState = gripperEditorThreeState;
  if (!canvas || !targetState.renderer || !targetState.camera || !targetState.root) {
    return;
  }
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    return;
  }
  gripperEditorPointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  gripperEditorPointer.y = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
  gripperEditorRaycaster.setFromCamera(gripperEditorPointer, targetState.camera);
  const intersections = gripperEditorRaycaster.intersectObjects(targetState.root.children, true);
  const hit = intersections.find((entry) => Boolean(resolveGripperSelectionNodeName(entry.object)));
  if (!hit) {
    return;
  }
  const selectedNodeName = resolveGripperSelectionNodeName(hit.object);
  if (!selectedNodeName) {
    return;
  }
  const allowMultiSelect = event.ctrlKey || event.metaKey || event.shiftKey;
  const currentSelection = Array.isArray(state.selectedGripperSceneNodeNames) ? state.selectedGripperSceneNodeNames.slice() : [];
  let nextSelection = [];
  if (allowMultiSelect) {
    nextSelection = currentSelection.includes(selectedNodeName)
      ? currentSelection.filter((name) => name !== selectedNodeName)
      : currentSelection.concat(selectedNodeName);
  } else {
    nextSelection = [selectedNodeName];
  }
  state.selectedGripperSceneNodeNames = nextSelection;
  state.selectedGripperSceneNodeName = nextSelection[0] || "";
  state.selectedGripperMovingGroupId = "";
  render();
}

function drawGripperEditor3D(config) {
  ensureGripperEditorThreeScene();
  const canvas = elements.gripperEditorCanvas;
  const targetState = gripperEditorThreeState;
  if (!canvas || !targetState.renderer) {
    return;
  }
  const renderSafety = getGripperRenderSafetyStatus(config);
  if (!renderSafety.ok) {
    if (targetState.root) {
      targetState.root.parent?.remove(targetState.root);
      disposeThreeGroup(targetState.root);
      targetState.root = null;
    }
    renderGripperImportStatus();
    if (elements.gripperImportStatus) {
      elements.gripperImportStatus.textContent = renderSafety.message;
    }
    renderThreeScene(targetState);
    return;
  }
  applyThreeSceneTheme(targetState);

  const width = Math.max(480, Math.floor(canvas.clientWidth || 480));
  const height = Math.max(360, Math.floor(canvas.clientHeight || Math.round(width * 0.75) || 360));
  targetState.renderer.setSize(width, height, false);
  targetState.camera.aspect = width / height;
  targetState.camera.updateProjectionMatrix();

  if (targetState.root) {
    targetState.root.parent?.remove(targetState.root);
    disposeThreeGroup(targetState.root);
  }

  const root = new THREE.Group();
  targetState.root = root;
  targetState.scene.add(root);

  const frameMaterial = new THREE.MeshStandardMaterial({ color: 0x2f5160, roughness: 0.45, metalness: 0.2 });
  const accentMaterial = new THREE.MeshStandardMaterial({ color: 0x7bf0cb, roughness: 0.32, metalness: 0.08 });
  const supportMaterial = new THREE.MeshStandardMaterial({ color: 0xf0c36b, roughness: 0.42, metalness: 0.06 });

  const selectedAsset = getSelectedGripperAsset({
    gripperAssetId: elements.gripperAssetSelect?.value || state.selectedGripperAssetId || config?.gripperAssetId || "",
  });
  const viewKey = `${config.gripperToolType || ""}:${selectedAsset?.id || "procedural"}`;
  let assetPreviewMeta = null;
  const cachedAssetScene =
    selectedAsset?.id && state.gripperAssetModelCache instanceof Map ? state.gripperAssetModelCache.get(selectedAsset.id) : null;
  if (selectedAsset && cachedAssetScene) {
    assetPreviewMeta = attachGripperAssetPreview(root, cachedAssetScene, selectedAsset, config);
  } else {
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(config.toolWidth, config.toolFrameHeight, config.toolDepth),
      frameMaterial,
    );
    frame.position.set(0, 0, 0);
    root.add(frame);

    const contactPlane = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(40, config.toolWidth * 0.75), 8, Math.max(40, config.toolDepth * 0.75)),
      new THREE.MeshStandardMaterial({ color: 0x1b2d36, roughness: 0.9, metalness: 0 }),
    );
    contactPlane.position.set(0, -(config.toolFrameHeight / 2 + config.toolContactZ), 0);
    root.add(contactPlane);

    getGripperFamily(config.gripperToolType).addTool3D({
      THREE,
      root,
      accentMaterial,
      supportMaterial,
      config,
    });
    if (selectedAsset?.modelUrl) {
      requestGripperAssetModel(selectedAsset)
        .then(() => {
          render();
        })
        .catch((error) => {
          state.lastImportedGripperStatus = error?.message || `Could not load gripper asset ${selectedAsset.label || selectedAsset.id}.`;
          renderGripperImportStatus();
        });
    }
  }

  const bounds =
    assetPreviewMeta?.baseCenter && assetPreviewMeta?.baseSize
      ? new THREE.Box3().setFromCenterAndSize(assetPreviewMeta.baseCenter.clone(), assetPreviewMeta.baseSize.clone())
      : new THREE.Box3().setFromObject(root);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  root.position.sub(center);
  const sandboxTransfer = getResolvedGripperTransfer(config);
  addGripperSandboxFloor(root, size);
  addGripperSandboxPayload(root, config, size, sandboxTransfer);
  const canReuseView =
    targetState.viewState &&
    targetState.lastViewKey === viewKey &&
    Array.isArray(targetState.viewState.position) &&
    Array.isArray(targetState.viewState.target);
  if (canReuseView) {
    targetState.camera.position.fromArray(targetState.viewState.position);
    targetState.controls.target.fromArray(targetState.viewState.target);
  } else {
    targetState.controls.target.set(0, -size.y * 0.18, 0);
    targetState.camera.position.set(size.x * 1.3 + 220, size.y * 1.1 + 220, size.z * 1.5 + 260);
    targetState.viewState = {
      position: targetState.camera.position.toArray(),
      target: targetState.controls.target.toArray(),
    };
  }
  targetState.lastViewKey = viewKey;
  targetState.controls.update();
  renderThreeScene(targetState);
}

function drawGrid(ctx, canvas) {
  ctx.strokeStyle = "rgba(152, 201, 221, 0.08)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= canvas.width; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }
  for (let y = 0; y <= canvas.height; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
}

function drawBatchBoxes(ctx, model, center, scale) {
  const batchCenterX = (model.bounds.minX + model.bounds.maxX) / 2;
  const batchCenterY = (model.bounds.minY + model.bounds.maxY) / 2;

  model.boxes.forEach((box) => {
    const points = box.corners.map((corner) => ({
      x: center.x + (corner.x - batchCenterX) * scale,
      y: center.y - (corner.y - batchCenterY) * scale,
    }));
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const width = maxX - minX;
    const height = maxY - minY;
    if (model.productShape === "cylindrical-shrink") {
      ctx.fillStyle = "rgba(223, 240, 248, 0.22)";
      ctx.strokeStyle = "rgba(191, 223, 239, 0.95)";
      ctx.lineWidth = 2;
      makeRoundedRectPath(ctx, minX, minY, width, height, Math.max(8, Math.min(width, height) * 0.08));
      ctx.fill();
      ctx.stroke();
      addShrinkBundleDetails2d(ctx, points, {
        productTypeId: model.productTypeId,
      });
    } else {
      ctx.fillStyle = "rgba(240, 195, 107, 0.18)";
      ctx.strokeStyle = "rgba(240, 195, 107, 0.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  });
}

function drawVacuumPad(ctx, config, center, scale) {
  const padL = config.vacuumPadLength * scale;
  const padW = config.vacuumPadWidth * scale;
  ctx.fillStyle = "rgba(84, 210, 177, 0.18)";
  ctx.strokeStyle = "rgba(123, 240, 203, 0.95)";
  ctx.lineWidth = 3;
  ctx.fillRect(center.x - padL / 2, center.y - padW / 2, padL, padW);
  ctx.strokeRect(center.x - padL / 2, center.y - padW / 2, padL, padW);
}

function drawClamp(ctx, config, model, center, scale, options = {}) {
  const clampLength = config.gripperLength * scale;
  const minGap = config.gripMin * scale;
  const maxGap = config.gripMax * scale;
  const closeGap = config.gripClose * scale;
  const openGap = config.gripOpen * scale;
  const jawWidth = 16;
  const drawBottomSupport = Boolean(options.drawBottomSupport);
  const supportOffset = Number.isFinite(options.supportOffset) ? options.supportOffset : 0;
  const supportThickness = Number.isFinite(options.supportThickness) ? options.supportThickness : 8;
  const supportLength = Number.isFinite(options.supportLength) ? options.supportLength : Math.max(48, config.toolDepth * scale * 0.5);

  ctx.strokeStyle = model.withinBeam ? "rgba(123, 240, 203, 0.22)" : "rgba(255, 110, 110, 0.3)";
  ctx.lineWidth = 2;
  ctx.strokeRect(center.x - maxGap / 2 - 24, center.y - clampLength / 2, maxGap + 48, clampLength);

  ctx.strokeStyle = "rgba(114, 167, 255, 0.28)";
  ctx.setLineDash([10, 8]);
  ctx.strokeRect(center.x - maxGap / 2, center.y - clampLength / 2, maxGap, clampLength);
  ctx.strokeRect(center.x - minGap / 2, center.y - clampLength / 2, minGap, clampLength);
  ctx.setLineDash([]);

  const drawJawPair = (gap, color, alpha, label, labelY) => {
    const gapX = gap / 2;
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    ctx.fillRect(center.x - gapX - jawWidth, center.y - clampLength / 2, jawWidth, clampLength);
    ctx.fillRect(center.x + gapX, center.y - clampLength / 2, jawWidth, clampLength);
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.font = "12px IBM Plex Sans";
    ctx.fillText(`${label}: ${Math.round(gap / scale)} mm`, center.x + gapX + 24, labelY);
  };

  drawJawPair(openGap, "#7bf0cb", 0.25, "Release", center.y - clampLength / 2 - 18);
  drawJawPair(closeGap, model.clampOk ? "#7bf0cb" : "#ff6e6e", 0.9, "Grip", center.y + clampLength / 2 + 24);

  if (drawBottomSupport) {
    ctx.fillStyle = "rgba(240, 195, 107, 0.88)";
    ctx.fillRect(
      center.x - supportLength / 2,
      center.y + supportOffset * scale - supportThickness / 2,
      supportLength,
      Math.max(4, supportThickness),
    );
  }
}

function drawForkSupport(ctx, config, center, scale) {
  const count = Math.max(1, config.forkCount);
  const totalPitch = (count - 1) * config.forkSpacing * scale;
  const startX = center.x - totalPitch / 2;
  const forkWidth = Math.max(10, config.forkWidth * scale);
  const forkLength = Math.max(28, config.forkLength * scale * 0.36);
  const y = center.y + Math.max(12, config.toolDepth * scale * 0.08);

  ctx.fillStyle = "rgba(123, 240, 203, 0.88)";
  ctx.strokeStyle = "rgba(123, 240, 203, 0.95)";
  ctx.lineWidth = 2;
  for (let index = 0; index < count; index += 1) {
    const x = startX + index * config.forkSpacing * scale;
    ctx.fillRect(x - forkWidth / 2, y - 8, forkWidth, forkLength);
    ctx.strokeRect(x - forkWidth / 2, y - 8, forkWidth, forkLength);
  }
}

function drawRecipeToolOverlay(ctx, config, model, center, scale) {
  const toolType = config.gripperToolType || "vacuum";
  if (toolType === "vacuum") {
    drawVacuumPad(ctx, config, center, scale);
    return;
  }
  if (toolType === "forks-bottom") {
    drawForkSupport(ctx, config, center, scale);
    return;
  }
  if (toolType === "jaw-nail-bottom") {
    drawClamp(ctx, config, model, center, scale, {
      drawBottomSupport: true,
      supportOffset: config.bottomNailOffsetY,
      supportThickness: config.bottomNailThickness,
      supportLength: Math.max(20, config.bottomNailLength * scale),
    });
    return;
  }
  drawClamp(ctx, config, model, center, scale);
}

function drawToolOrigin(ctx, origin) {
  ctx.strokeStyle = "#7bf0cb";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(origin.x - 18, origin.y);
  ctx.lineTo(origin.x + 18, origin.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y - 18);
  ctx.lineTo(origin.x, origin.y + 18);
  ctx.stroke();
  ctx.fillStyle = "#7bf0cb";
  ctx.beginPath();
  ctx.arc(origin.x, origin.y, 5, 0, Math.PI * 2);
  ctx.fill();
}

function drawOriginLabel(ctx, origin, toolOrigin) {
  ctx.fillStyle = "#e6f0f4";
  ctx.font = "13px IBM Plex Sans";
  ctx.fillText(`Tool origin (${toolOrigin.x}, ${toolOrigin.y}, ${toolOrigin.z})`, origin.x + 16, origin.y - 14);
}

function syncTabs() {
  elements.tabButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === state.activeTab);
  });
  elements.tabPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panel === state.activeTab);
  });
  elements.sidebarPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.sidebarPanel === state.activeTab);
  });
}

function attachSceneInteractions() {
  // Scenes are initialized lazily on first render to avoid exhausting WebGL contexts at startup.
  if ("ResizeObserver" in window && elements.gripperEditorCanvas && !gripperEditorResizeObserver) {
    gripperEditorResizeObserver = new ResizeObserver(() => {
      if (state.activeTab === "system" && state.systemConfigTab === "gripper-configurator") {
        scheduleGripperEditorRefresh();
      }
    });
    gripperEditorResizeObserver.observe(elements.gripperEditorCanvas);
  }
}

function collectPersistedSettings() {
  syncLegacyUserFields();
  syncSelectedInstalledGripperId(state.selectedInstalledGripperId);
  const robotResources = parsePositionResources(elements.systemRobotResources?.value, [{ id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 }]);
  const robotControllerDefaults = buildRobotControllerDefaults();
  const robotControllers = normalizeRobotControllerConfigs(robotResources, state.systemRobotControllers, robotControllerDefaults);
  const activeRobotName = state.overviewRobotAssignment || elements.overviewRobotAssignment?.value || robotResources[0]?.name || "";
  const activeRobotController = getActiveRobotController(robotControllers, activeRobotName);
  const activeRecipe = getActiveRecipe();
  return {
    settingsUnlocked: state.settingsUnlocked,
    selectedRecipeId: state.selectedRecipeId,
    selectedPatternId: state.selectedPatternId,
    overviewRecipeId: state.overviewRecipeId,
    currentRecipeName: elements.recipeName?.value || "",
    palletPreset: elements.palletPreset.value,
    productTypeId: elements.productType?.value || "carton",
    boxLength: elements.boxLength.value,
    boxWidth: elements.boxWidth.value,
    boxHeight: elements.boxHeight.value,
    maxLayers: elements.maxLayers.value,
    boxMargin: elements.boxMargin.value,
    layerCompressionRatio: elements.layerCompressionRatio.value,
    palletOverhang: elements.palletOverhang.value,
    patternEngineId: elements.patternEngineSelect.value,
    interlayerEnabled: elements.interlayerEnabled.checked,
    interlayerThickness: elements.interlayerThickness.value,
    interlayerSelections: state.interlayerSelections,
    offsetX: elements.offsetX.value,
    offsetY: elements.offsetY.value,
    gripMode: elements.gripMode.value,
    approachHeight: elements.approachHeight.value,
    boxesPerPick: elements.boxesPerPick.value,
    gripperLength: elements.gripperLength.value,
    gripperOverhang: elements.gripperOverhang.value,
    systemInstalledGrippers: (state.systemInstalledGrippers || []).map((entry) => ({ ...entry })),
    selectedInstalledGripperId: state.selectedInstalledGripperId || "",
    gripperToolType: getActiveInstalledGripperForConfigurator()?.family || state.activeGripperToolType || "vacuum",
    gripperAssetId: getActiveInstalledGripperForConfigurator()?.assetId || elements.gripperAssetSelect?.value || state.selectedGripperAssetId || "",
    toolWidth: elements.toolWidth.value,
    toolDepth: elements.toolDepth.value,
    toolFrameHeight: elements.toolFrameHeight.value,
    toolContactZ: elements.toolContactZ.value,
    vacuumPadRows: elements.vacuumPadRows.value,
    vacuumPadCols: elements.vacuumPadCols.value,
    vacuumPadSpacingX: elements.vacuumPadSpacingX.value,
    vacuumPadSpacingY: elements.vacuumPadSpacingY.value,
    jawDepth: elements.jawDepth.value,
    jawHeight: elements.jawHeight.value,
    jawPadWidth: elements.jawPadWidth.value,
    jawInset: elements.jawInset.value,
    forkCount: elements.forkCount.value,
    forkLength: elements.forkLength.value,
    forkWidth: elements.forkWidth.value,
    forkSpacing: elements.forkSpacing.value,
    bottomNailLength: elements.bottomNailLength.value,
    bottomNailOffsetY: elements.bottomNailOffsetY.value,
    bottomNailThickness: elements.bottomNailThickness.value,
    supportLedge: elements.supportLedge.value,
    systemUsers: state.systemUsers.map((user) => ({ ...user })),
    systemAppMode: elements.systemAppMode?.value,
    systemAllowRobotWrite: elements.systemAllowRobotWrite?.checked,
    systemDebugMode: elements.systemDebugMode?.checked,
    systemAutoLogoutMinutes: elements.systemAutoLogoutMinutes?.value,
    systemLabelEngine: elements.systemLabelEngine?.value,
    gripperAssetSemanticOverrides: JSON.parse(JSON.stringify(sanitizeGripperAssetSemanticOverrides(state.gripperAssetSemanticOverrides || {}))),
    systemCellName: elements.systemCellName?.value,
    systemOutboundFormat: elements.systemOutboundFormat?.value,
    systemPalletFrame: elements.systemPalletFrame?.value,
    systemPickFrame: elements.systemPickFrame?.value,
    systemPalletFrames: parseResourceList(elements.systemPalletFrame?.value, ["PALLET_A"]),
    systemPickSources: parseResourceList(elements.systemPickFrame?.value, ["PICK_1"]),
    systemRobotResources: elements.systemRobotResources?.value,
    systemRobotControllers: robotControllers,
    systemPickResources: elements.systemPickResources?.value,
    systemPalletResources: elements.systemPalletResources?.value,
    systemEdgeNodeName: elements.systemEdgeNodeName?.value,
    systemGatewayMode: elements.systemGatewayMode?.value,
    systemEdgeBroker: elements.systemEdgeBroker?.value,
    systemEdgeSyncSeconds: elements.systemEdgeSyncSeconds?.value,
    systemAllowRemoteBackup: elements.systemAllowRemoteBackup?.checked,
    systemEdgeConnections: state.systemEdgeConnections.map((connection) => ({ ...connection })),
    systemDefaultTab: elements.systemDefaultTab?.value,
    systemUiDensity: elements.systemUiDensity?.value,
    systemUiTheme: elements.systemUiTheme?.value,
    systemUiLanguage: elements.systemUiLanguage?.value,
    systemShow3dOverlays: elements.systemShow3dOverlays?.checked,
    systemRobotVendor: activeRobotController?.vendor || ROBOT_CONFIG_DEFAULTS.vendor,
    systemRobotModel: activeRobotController?.model || ROBOT_CONFIG_DEFAULTS.model,
    systemControllerName: ROBOT_CONFIG_DEFAULTS.controllerName,
    systemRobotTarget: activeRobotController?.target || ROBOT_CONFIG_DEFAULTS.target,
    systemRobotPostProcessor: activeRobotController?.postProcessor || ROBOT_CONFIG_DEFAULTS.postProcessor,
    systemRobotCoordinateSyntax: ROBOT_CONFIG_DEFAULTS.coordinateSyntax,
    systemRobotRecipePayload: ROBOT_CONFIG_DEFAULTS.recipePayload,
    systemRobotFileExtension: ROBOT_CONFIG_DEFAULTS.fileExtension,
    systemProtocol: ROBOT_CONFIG_DEFAULTS.protocol,
    systemRobotHost: activeRobotController?.host || ROBOT_CONFIG_DEFAULTS.host,
    systemRobotPort: Math.max(1, Math.floor(Number(activeRobotController?.port) || ROBOT_CONFIG_DEFAULTS.port)),
    systemConveyorTarget: elements.systemConveyorTarget?.value,
    systemPlcTarget: elements.systemPlcTarget?.value,
    systemPlcVendor: elements.systemPlcVendor?.value,
    systemPlcProtocol: elements.systemPlcProtocol?.value,
    systemPlcHost: elements.systemPlcHost?.value,
    systemPlcPort: elements.systemPlcPort?.value,
    systemPlcPostProcessor: elements.systemPlcPostProcessor?.value,
    palletMetadata: collectPalletMetadataFromUi(
      elements.systemLabelEngine?.value || state.selectedLabelEngineId || DEFAULT_LABEL_ENGINE_ID,
      {
        recipe: activeRecipe,
        fallbackMetadata: activeRecipe?.settings?.palletMetadata,
      },
    ),
    overviewRobotAssignment: state.overviewRobotAssignment,
    overviewPickSource: state.overviewPickSource,
    overviewPalletFrame: state.overviewPalletFrame,
    systemConfigTab: state.systemConfigTab,
    systemBackupLog: state.systemBackupLog.map((entry) => ({ ...entry })),
    gripMin: elements.gripMin.value,
    gripMax: elements.gripMax.value,
    gripOpen: elements.gripOpen.value,
    gripClose: elements.gripClose.value,
    vacuumPadLength: elements.vacuumPadLength.value,
    vacuumPadWidth: elements.vacuumPadWidth.value,
    toolOriginX: elements.toolOriginX.value,
    toolOriginY: elements.toolOriginY.value,
    toolOriginZ: elements.toolOriginZ.value,
    pickX: elements.pickX.value,
    pickY: elements.pickY.value,
    pickZ: elements.pickZ.value,
    pickRz: elements.pickRz.value,
    customLayerLayout: state.customLayerLayout.map((placement) => ({ ...placement })),
    customAlternateLayerLayout: state.customAlternateLayerLayout.map((placement) => ({ ...placement })),
    manualRowPickOverrides: { ...state.manualRowPickOverrides },
    customAlternateLayers: elements.customAlternateLayers?.checked ?? state.customAlternateLayers,
    customOddLayer: elements.customOddLayer?.checked ?? state.customOddLayer,
    customPickOverlayEnabled: elements.customPickOverlayToggle?.checked ?? state.customPickOverlayEnabled,
    lastImportedGripperProfileName: state.lastImportedGripperProfileName,
    lastImportedGripperStatus: state.lastImportedGripperStatus,
  };
}

function applyPersistedSettings(settings, options = {}) {
  const applyDefaultTabSelection = options.applyDefaultTabSelection !== false;
  if (!settings) {
    return;
  }

  if (Array.isArray(settings.systemUsers)) {
    state.systemUsers = normalizeSystemUsers(settings.systemUsers);
  } else if (!state.systemUsers.length) {
    state.systemUsers = buildDefaultSystemUsers();
  }
  const ids = [
    "palletPreset",
    "productType",
    "boxLength",
    "boxWidth",
    "boxHeight",
    "maxLayers",
    "boxMargin",
    "layerCompressionRatio",
    "palletOverhang",
    "interlayerThickness",
    "offsetX",
    "offsetY",
    "gripMode",
    "approachHeight",
    "boxesPerPick",
    "gripperLength",
    "gripperOverhang",
    "gripperAssetId",
    "toolWidth",
    "toolDepth",
    "toolFrameHeight",
    "toolContactZ",
    "vacuumPadRows",
    "vacuumPadCols",
    "vacuumPadSpacingX",
    "vacuumPadSpacingY",
    "jawDepth",
    "jawHeight",
    "jawPadWidth",
    "jawInset",
    "forkCount",
    "forkLength",
    "forkWidth",
    "forkSpacing",
    "bottomNailLength",
    "bottomNailOffsetY",
    "bottomNailThickness",
    "supportLedge",
    "systemUserName",
    "systemUserRole",
    "systemAppMode",
    "systemDebugMode",
    "systemAutoLogoutMinutes",
    "systemLabelEngine",
    "systemCellName",
    "systemOutboundFormat",
    "systemPalletFrame",
    "systemPickFrame",
    "systemRobotResources",
    "systemPickResources",
    "systemPalletResources",
    "systemEdgeNodeName",
    "systemGatewayMode",
    "systemEdgeBroker",
    "systemEdgeSyncSeconds",
    "systemRobotPostProcessor",
    "systemRobotCoordinateSyntax",
    "systemRobotRecipePayload",
    "systemRobotFileExtension",
    "systemDefaultTab",
    "systemUiDensity",
    "systemUiTheme",
    "systemUiLanguage",
    "systemRobotVendor",
    "systemRobotModel",
    "systemControllerName",
    "systemRobotTarget",
    "systemProtocol",
    "systemRobotHost",
    "systemRobotPort",
    "systemConveyorTarget",
    "systemPlcTarget",
    "systemPlcVendor",
    "systemPlcProtocol",
    "systemPlcHost",
    "systemPlcPort",
    "systemPlcPostProcessor",
    "overviewRobotAssignment",
    "overviewPickSource",
    "overviewPalletFrame",
    "gripMin",
    "gripMax",
    "gripOpen",
    "gripClose",
    "vacuumPadLength",
    "vacuumPadWidth",
    "toolOriginX",
    "toolOriginY",
    "toolOriginZ",
    "pickX",
    "pickY",
    "pickZ",
    "pickRz",
  ];

  ids.forEach((id) => {
    if (settings[id] != null && elements[id]) {
      elements[id].value = settings[id];
    }
  });

  if (settings.patternEngineId != null) {
    state.selectedEngineId = settings.patternEngineId || DEFAULT_PATTERN_ENGINE_ID;
    if (elements.patternEngineSelect) {
      elements.patternEngineSelect.value = state.selectedEngineId;
    }
  }
  if (settings.systemLabelEngine != null) {
    state.selectedLabelEngineId = settings.systemLabelEngine || DEFAULT_LABEL_ENGINE_ID;
    if (elements.systemLabelEngine) {
      elements.systemLabelEngine.value = state.selectedLabelEngineId;
    }
  }

  if (settings.interlayerEnabled != null) {
    elements.interlayerEnabled.checked = Boolean(settings.interlayerEnabled);
  }
  if (settings.systemAllowRemoteBackup != null && elements.systemAllowRemoteBackup) {
    elements.systemAllowRemoteBackup.checked = Boolean(settings.systemAllowRemoteBackup);
  }
  if (settings.systemShow3dOverlays != null && elements.systemShow3dOverlays) {
    elements.systemShow3dOverlays.checked = Boolean(settings.systemShow3dOverlays);
  }
  if (settings.systemConfigTab) {
    state.systemConfigTab = settings.systemConfigTab;
  }
  if (Array.isArray(settings.systemBackupLog)) {
    state.systemBackupLog = settings.systemBackupLog.map((entry) => ({ ...entry }));
  }
  if (Array.isArray(settings.systemEdgeConnections)) {
    state.systemEdgeConnections = normalizeEdgeConnections(settings.systemEdgeConnections, settings.systemEdgeBroker);
  } else if (!state.systemEdgeConnections.length) {
    state.systemEdgeConnections = normalizeEdgeConnections([], settings.systemEdgeBroker);
  }
  state.systemInstalledGrippers = normalizeInstalledGrippers(settings.systemInstalledGrippers, {
    family: settings.gripperToolType,
    assetId: settings.gripperAssetId,
  });
  syncSelectedInstalledGripperId(typeof settings.selectedInstalledGripperId === "string" ? settings.selectedInstalledGripperId : "");
  state.systemRobotControllers = normalizeRobotControllerConfigs(
    parsePositionResources(settings.systemRobotResources, [{ id: "ROBOT_1-1", name: "ROBOT_1", x: 0, y: 0 }]),
    settings.systemRobotControllers,
    buildRobotControllerDefaults(settings),
  );
  syncRobotGlobalsFromController(
    getActiveRobotController(
      state.systemRobotControllers,
      typeof settings.overviewRobotAssignment === "string" ? settings.overviewRobotAssignment : "",
    ),
    buildRobotControllerDefaults(settings),
  );
  if (applyDefaultTabSelection && settings.systemDefaultTab && ["overview", "recipe", "system"].includes(settings.systemDefaultTab)) {
    state.activeTab = settings.systemDefaultTab;
  } else if (applyDefaultTabSelection && settings.systemDefaultTab === "gripper") {
    state.activeTab = "system";
  }
  if (typeof settings.gripperToolType === "string" && settings.gripperToolType) {
    state.activeGripperToolType = settings.gripperToolType;
  }
  state.selectedGripperAssetId = typeof settings.gripperAssetId === "string" ? settings.gripperAssetId : "";
  state.gripperAssetSemanticOverrides =
    settings.gripperAssetSemanticOverrides && typeof settings.gripperAssetSemanticOverrides === "object"
      ? sanitizeGripperAssetSemanticOverrides(settings.gripperAssetSemanticOverrides)
      : {};
  if (settings.settingsUnlocked != null) {
    state.settingsUnlocked = Boolean(settings.settingsUnlocked);
    elements.settingsUnlocked.checked = state.settingsUnlocked;
  }
  if (Array.isArray(settings.recipes) && !state.recipes.length) {
    state.recipes = settings.recipes;
  }
  if (settings.selectedRecipeId != null) {
    state.selectedRecipeId = settings.selectedRecipeId;
  }
  if (settings.selectedPatternId != null) {
    state.selectedPatternId = settings.selectedPatternId;
  }
  if (settings.overviewRecipeId != null) {
    state.overviewRecipeId = settings.overviewRecipeId;
  }
  if (typeof settings.currentRecipeName === "string" && elements.recipeName) {
    elements.recipeName.value = settings.currentRecipeName;
  }
  renderProductTypeOptions(typeof settings.productTypeId === "string" ? settings.productTypeId : "carton");
  if (typeof settings.overviewRobotAssignment === "string") {
    state.overviewRobotAssignment = settings.overviewRobotAssignment;
  }
  if (typeof settings.overviewPickSource === "string") {
    state.overviewPickSource = settings.overviewPickSource;
  }
  if (typeof settings.overviewPalletFrame === "string") {
    state.overviewPalletFrame = settings.overviewPalletFrame;
  }
  if (Array.isArray(settings.interlayerSelections)) {
    state.interlayerSelections = settings.interlayerSelections.map(Boolean);
  }
  if (Array.isArray(settings.customLayerLayout)) {
    state.customLayerLayout = settings.customLayerLayout.map((placement) => ({
      x: Number(placement.x) || 0,
      y: Number(placement.y) || 0,
      rotation: placement.rotation === 90 ? 90 : 0,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    }));
  }
  if (Array.isArray(settings.customAlternateLayerLayout)) {
    state.customAlternateLayerLayout = settings.customAlternateLayerLayout.map((placement) => ({
      x: Number(placement.x) || 0,
      y: Number(placement.y) || 0,
      rotation: placement.rotation === 90 ? 90 : 0,
      rowId: Math.max(1, Math.floor(Number(placement.rowId) || 1)),
      manualOffset: Boolean(placement.manualOffset),
    }));
  }
  if (settings.manualRowPickOverrides && typeof settings.manualRowPickOverrides === "object") {
    state.manualRowPickOverrides = Object.fromEntries(
      Object.entries(settings.manualRowPickOverrides).map(([rowId, value]) => [
        String(rowId),
        value === "auto" || value == null ? "auto" : Math.max(1, Math.floor(Number(value) || 1)),
      ]),
    );
  }
  if (settings.customAlternateLayers != null) {
    state.customAlternateLayers = Boolean(settings.customAlternateLayers);
    if (elements.customAlternateLayers) {
      elements.customAlternateLayers.checked = state.customAlternateLayers;
    }
  }
  if (settings.customOddLayer != null) {
    state.customOddLayer = Boolean(settings.customOddLayer);
    if (elements.customOddLayer) {
      elements.customOddLayer.checked = state.customOddLayer;
    }
  }
  if (settings.customPickOverlayEnabled != null) {
    state.customPickOverlayEnabled = Boolean(settings.customPickOverlayEnabled);
    if (elements.customPickOverlayToggle) {
      elements.customPickOverlayToggle.checked = state.customPickOverlayEnabled;
    }
  }
  if (typeof settings.lastImportedGripperProfileName === "string") {
    state.lastImportedGripperProfileName = settings.lastImportedGripperProfileName;
  }
  if (typeof settings.lastImportedGripperStatus === "string") {
    state.lastImportedGripperStatus = settings.lastImportedGripperStatus;
  }
  if (settings.systemAllowRobotWrite != null && elements.systemAllowRobotWrite) {
    elements.systemAllowRobotWrite.checked = Boolean(settings.systemAllowRobotWrite);
  }
  if (elements.systemDebugMode) {
    elements.systemDebugMode.checked = Boolean(settings.systemDebugMode);
  }
  if (elements.systemAutoLogoutMinutes) {
    elements.systemAutoLogoutMinutes.value = Math.max(1, Math.floor(Number(settings.systemAutoLogoutMinutes) || 15));
  }
  ensureSystemUsersState();
  state.systemEdgeConnections = normalizeEdgeConnections(state.systemEdgeConnections, settings.systemEdgeBroker);
  syncLegacyUserFields();
  const selectedInstalledGripper = getActiveInstalledGripperForConfigurator();
  setActiveGripperToolType(selectedInstalledGripper?.family || settings.gripperToolType || "vacuum");
  state.selectedGripperAssetId = selectedInstalledGripper?.assetId || state.selectedGripperAssetId;
  renderInstalledGripperSelects(state.selectedInstalledGripperId);
  applyRobotPostProcessorProfile(false);
  applyPlcPostProcessorProfile(false);
}

function syncSettingsLock() {
  elements.lockableInputs.forEach((input) => {
    input.disabled = !state.settingsUnlocked;
  });

  if (elements.createGripperModuleBtn) {
    elements.createGripperModuleBtn.disabled = !state.settingsUnlocked;
  }
  if (elements.importGripperBtn) {
    elements.importGripperBtn.disabled = !state.settingsUnlocked;
  }

  document.querySelectorAll("input[data-interlayer-index]").forEach((input) => {
    input.disabled = !state.settingsUnlocked || !elements.interlayerEnabled.checked;
  });

  const vacuumPadGroup = document.getElementById("vacuumPadGroup");
  if (vacuumPadGroup) {
    vacuumPadGroup.classList.toggle("hidden", elements.gripMode.value !== "vacuum");
  }

  const canEditSystem = canEditSystemConfiguration();
  document
    .querySelectorAll(
      '.system-tab-panel [data-lockable="true"], #userEditorModal [data-lockable="true"], #edgeConnectionEditorModal input, #edgeConnectionEditorModal select',
    )
    .forEach((input) => {
      input.disabled = !canEditSystem;
    });
  if (elements.systemRobotCellSaveBtn) {
    elements.systemRobotCellSaveBtn.disabled = !canEditSystem;
  }
}

async function loadPersistedSettings() {
  try {
    const data = await hostLoadSettings();
    applyPersistedSettings(data);
    return;
  } catch (error) {
  }

  try {
    const raw = localStorage.getItem("palletizing-studio-settings");
    if (raw) {
      applyPersistedSettings(JSON.parse(raw));
    }
  } catch (error) {
  }
}

async function loadRecipes() {
  try {
    const data = await hostLoadRecipes();
    const recipes = Array.isArray(data.recipes) ? data.recipes : [];
    if (recipes.length || !state.recipes.length) {
      state.recipes = recipes;
    }
    return;
  } catch (error) {
  }

  try {
    const raw = localStorage.getItem("palletizing-studio-recipes");
    if (raw) {
      const data = JSON.parse(raw);
      state.recipes = Array.isArray(data.recipes) ? data.recipes : [];
    }
  } catch (error) {
  }
}

async function loadGripperCatalog() {
  try {
    const data = await hostLoadGripperCatalog();
    if (data && typeof data === "object" && Array.isArray(data.families) && Array.isArray(data.assets)) {
      state.hostGripperCatalog = {
        commonDefaults: data.commonDefaults && typeof data.commonDefaults === "object" ? { ...data.commonDefaults } : {},
        families: data.families.map((family) => ({
          ...family,
          fields: Array.isArray(family.fields) ? family.fields.map((field) => ({ ...field })) : [],
        })),
        assets: data.assets.map((asset) => ({ ...asset })),
      };
    }
  } catch (error) {
  }
}

async function savePersistedSettings() {
  const settings = collectPersistedSettings();
  try {
    await hostSaveSettings(settings);
  } catch (error) {
  }

  try {
    localStorage.setItem("palletizing-studio-settings", JSON.stringify(settings));
  } catch (error) {
  }
}

async function saveRecipes() {
  const payload = { recipes: state.recipes };
  try {
    await hostSaveRecipes(state.recipes);
  } catch (error) {
  }

  try {
    localStorage.setItem("palletizing-studio-recipes", JSON.stringify(payload));
  } catch (error) {
  }
}

async function initialize() {
  setStartupLoadingProgress(8, "Loading settings...");
  await loadPersistedSettings();
  setStartupLoadingProgress(24, "Loading users...");
  ensureSystemUsersState();
  setStartupLoadingProgress(42, "Loading recipes...");
  await loadRecipes();
  setStartupLoadingProgress(50, "Loading grippers...");
  await loadGripperCatalog();
  await canonicalizeAllGripperOverrides();
  setStartupLoadingProgress(58, "Restoring session...");
  loadBrowserSession();
  ensureSystemUsersState();
  if (state.recipes.length) {
    saveRecipes();
  }
  if (!state.overviewRecipeId && state.selectedRecipeId) {
    state.overviewRecipeId = state.selectedRecipeId;
  }
  setStartupLoadingProgress(76, "Preparing interface...");
  syncSettingsLock();
  syncActiveGripperToolTypeFromUi();
  render();
  setStartupLoadingProgress(92, "Finalizing modules...");
  ["pointerdown", "keydown", "wheel", "touchstart"].forEach((eventName) => {
    window.addEventListener(
      eventName,
      () => {
        if (!state.sessionUserId) {
          return;
        }
        resetAutoLogoutTimer();
      },
      { passive: true },
    );
  });
  resetAutoLogoutTimer();
  syncMobileSidebar();
  setStartupLoadingProgress(100, "Loading complete");
}

let renderDebounceTimer = null;

function queueRenderAndSave(delay = 450) {
  window.clearTimeout(renderDebounceTimer);
  renderDebounceTimer = window.setTimeout(() => {
    render();
    savePersistedSettings();
  }, delay);
}

function flushQueuedRenderAndSave() {
  window.clearTimeout(renderDebounceTimer);
  renderDebounceTimer = null;
  render();
  savePersistedSettings();
}

function attachUi() {
  elements.gripperTypeSelect?.addEventListener("change", () => {
    if (!state.settingsUnlocked) {
      renderGripperTypeCards(state.activeGripperToolType || "vacuum");
      return;
    }
    const nextType = elements.gripperTypeSelect.value || "vacuum";
    if (state.selectedInstalledGripperId) {
      updateInstalledGripper(state.selectedInstalledGripperId, {
        family: nextType,
        physicsEngineId: elements.gripperPhysicsEngineSelect?.value || nextType,
      });
    }
    setActiveGripperToolType(nextType);
    resetGripperSandboxState({ keepProductType: true });
    render();
    savePersistedSettings();
  });

  elements.gripperAssetSelect?.addEventListener("change", () => {
    state.selectedGripperAssetId = elements.gripperAssetSelect?.value || "";
    const selectedAsset = getGripperAssetById(state.selectedGripperAssetId, state.runtimeGripperAssets || []);
    if (state.selectedInstalledGripperId) {
      updateInstalledGripper(state.selectedInstalledGripperId, {
        assetId: state.selectedGripperAssetId,
        family: selectedAsset?.family || getActiveInstalledGripperForConfigurator()?.family || "vacuum",
        physicsEngineId: elements.gripperPhysicsEngineSelect?.value || selectedAsset?.engine || selectedAsset?.family || "vacuum",
      });
    }
    state.selectedGripperSceneNodeName = "";
    state.selectedGripperSceneNodeNames = [];
    state.selectedGripperMovingGroupId = "";
    resetGripperSandboxState({ keepProductType: true });
    render();
    savePersistedSettings();
  });

  elements.gripperPhysicsEngineSelect?.addEventListener("change", () => {
    if (!state.settingsUnlocked || !state.selectedInstalledGripperId) {
      return;
    }
    updateInstalledGripper(state.selectedInstalledGripperId, {
      physicsEngineId: elements.gripperPhysicsEngineSelect?.value || getActiveInstalledGripperForConfigurator()?.physicsEngineId || "vacuum-top",
    });
    render();
    savePersistedSettings();
  });

  elements.gripperSandboxProductType?.addEventListener("change", () => {
    state.gripperSandbox.productTypeId = getProductType(elements.gripperSandboxProductType?.value || "carton").id;
    state.gripperSandbox.recipeId = "";
    resetGripperSandboxState({ keepProductType: true });
    render();
  });

  elements.gripperSandboxRecipeSelect?.addEventListener("change", () => {
    state.gripperSandbox.recipeId = elements.gripperSandboxRecipeSelect?.value || "";
    if (state.gripperSandbox.recipeId) {
      const payload = getGripperSandboxPayloadDefinition(getInputs());
      state.gripperSandbox.productTypeId = payload.productTypeId;
    }
    resetGripperSandboxState({ keepProductType: true });
    render();
  });

  elements.gripperSandboxPayloadMode?.addEventListener("change", () => {
    const wasLoaded = state.gripperSandbox.loaded;
    state.gripperSandbox.payloadMode = elements.gripperSandboxPayloadMode?.value || "single";
    if (wasLoaded) {
      loadGripperSandboxPayload();
    }
    render();
  });

  elements.gripperSandboxLoadBtn?.addEventListener("click", () => {
    loadGripperSandboxPayload();
    state.gripperMotionPreviewPreset = "home";
    state.gripperMotionPreviewRatio = 0;
    render();
  });

  elements.gripperSandboxWithdrawBtn?.addEventListener("click", () => {
    withdrawGripperSandboxSupport();
    render();
  });

  elements.gripperSandboxResetBtn?.addEventListener("click", () => {
    resetGripperSandboxState({ keepProductType: true });
    state.gripperMotionPreviewPreset = "home";
    state.gripperMotionPreviewRatio = 0;
    render();
  });

  elements.mobileSidebarToggle?.addEventListener("click", () => {
    state.mobileSidebarOpen = !state.mobileSidebarOpen;
    syncMobileSidebar();
  });

  elements.sidebarDrawerBackdrop?.addEventListener("click", () => {
    closeMobileSidebar();
  });

  elements.targetIndex.addEventListener("input", () => {
    state.selectedTargetIndex = Math.max(0, Number(elements.targetIndex.value) - 1);
    renderPose();
    renderTargets();
    drawScene(getInputs());
    if (!elements.recipeDebugWorkspace?.classList.contains("hidden")) {
      drawGripper(getInputs());
    }
    renderGripperInfo(getInputs());
  });

  elements.recipeCycleIndex?.addEventListener("input", () => {
    state.selectedRecipeCycleIndex = Math.max(0, Number(elements.recipeCycleIndex.value) - 1);
    drawRecipeScene(getInputs());
    if (!elements.recipeDebugWorkspace?.classList.contains("hidden")) {
      drawGripper(getInputs());
    }
    renderGripperInfo(getInputs());
  });

  INSTALLED_GRIPPER_FIELD_IDS.forEach((fieldId) => {
    const input = elements[fieldId];
    if (!input) {
      return;
    }
    const syncInstalledSettings = () => {
      if (!state.settingsUnlocked || !state.selectedInstalledGripperId) {
        return;
      }
      updateInstalledGripper(state.selectedInstalledGripperId, {
        settings: collectInstalledGripperSettingsFromUi(getActiveInstalledGripperForConfigurator()?.family || state.activeGripperToolType || "vacuum"),
      });
    };
    input.addEventListener("input", syncInstalledSettings);
    input.addEventListener("change", syncInstalledSettings);
  });

  document.querySelectorAll("input, select").forEach((input) => {
    if (
      input === elements.recipeSelect ||
      input === elements.overviewRecipeSelect ||
      input === elements.overviewRobotAssignment ||
      input === elements.overviewPickSource ||
      input === elements.overviewPalletFrame ||
      input === elements.patternEngineSelect ||
      input === elements.manualLayerSelect ||
      input === elements.manualRowSelect ||
      input === elements.manualRowPickQty ||
      input === elements.customAlternateLayers ||
      input === elements.customOddLayer ||
      input === elements.customPickOverlayToggle ||
      input === elements.gripperSemanticContactMode ||
      input === elements.gripperSemanticAttachDirection ||
      input === elements.gripperSemanticGroupId ||
      input === elements.gripperSemanticMotionAxis ||
      input === elements.gripperSemanticActuationMode ||
      input === elements.gripperSemanticMotionDirection ||
      input === elements.gripperSemanticMovingRole ||
      input === elements.gripperSemanticClosedPosition ||
      input === elements.gripperSemanticOpenPosition ||
      input === elements.gripperSemanticServoMin ||
      input === elements.gripperSemanticServoMax ||
      input === elements.gripperSemanticServoHome ||
      input === elements.gripperSemanticServoAttach ||
      input === elements.gripperTransferUsableWidth ||
      input === elements.gripperTransferUsableDepth ||
      input === elements.gripperTransferUsableHeight ||
      input === elements.gripperTransferPayloadOffsetZ ||
      input === elements.gripperTransferPickIngress ||
      input === elements.gripperTransferPlaceEgress ||
      input === elements.gripperTransferSupportReference ||
      input === elements.gripperTransferStopReference ||
      input === elements.gripperTransferPickOrientation ||
      input === elements.gripperTransferPlaceOrientation ||
      input === elements.gripperTransferPlaceMotion ||
      input === elements.gripperMotionPreviewSlider
      || input === elements.gripperSandboxProductType
      || input === elements.gripperSandboxPayloadMode
    ) {
      return;
    }

    if (input === elements.targetIndex || input === elements.recipeCycleIndex) {
      return;
    }

    if (isRobotCellInput(input)) {
      return;
    }

    const isDeferredNumericInput =
      input.tagName === "INPUT" &&
      input.type === "number" &&
      input !== elements.boxMargin &&
      input !== elements.settingsUnlocked;

    const isDeferredTextInput =
      (input.tagName === "INPUT" && (input.type === "text" || input.type === "password")) ||
      input.tagName === "TEXTAREA";

    input.addEventListener("input", () => {
      if (isDeferredTextInput) {
        return;
      }

      if (isDeferredNumericInput) {
        queueRenderAndSave();
        return;
      }

      render();
      savePersistedSettings();
    });
    input.addEventListener("change", () => {
      if (isDeferredNumericInput || isDeferredTextInput) {
        flushQueuedRenderAndSave();
        return;
      }

      render();
      savePersistedSettings();
    });
    input.addEventListener("blur", () => {
      if (isDeferredNumericInput || isDeferredTextInput) {
        flushQueuedRenderAndSave();
      }
    });
  });

  elements.settingsUnlocked.addEventListener("change", () => {
    state.settingsUnlocked = elements.settingsUnlocked.checked;
    syncSettingsLock();
    render();
    savePersistedSettings();
  });

  elements.recipeSelect.addEventListener("change", () => {
    selectRecipeById(elements.recipeSelect.value);
  });

  elements.patternEngineSelect.addEventListener("change", () => {
    state.selectedEngineId = elements.patternEngineSelect.value || DEFAULT_PATTERN_ENGINE_ID;
    state.selectedPatternId = null;
    state.selectedRecipeCycleIndex = 0;
    queueRenderAndSave(0);
  });

  elements.productType?.addEventListener("change", () => {
    if (!state.settingsUnlocked) {
      renderProductTypeOptions(getInputs().productTypeId || "carton");
      return;
    }
    const selectedType = elements.productType?.value || "carton";
    const previousType = getProductType(elements.productType?.dataset.previousValue || "carton");
    applyProductTypePreset(selectedType, {
      applyHeight:
        elements.boxHeight?.value === String(previousType.defaultHeight) ||
        !String(elements.boxHeight?.value || "").trim(),
    });
    elements.productType.dataset.previousValue = selectedType;
    render();
    savePersistedSettings();
  });

  elements.systemLabelEngine?.addEventListener("change", () => {
    state.selectedLabelEngineId = elements.systemLabelEngine.value || DEFAULT_LABEL_ENGINE_ID;
    render();
    savePersistedSettings();
  });

  elements.recipeInstalledGripperSelect?.addEventListener("change", () => {
    if (!state.settingsUnlocked) {
      if (elements.recipeInstalledGripperSelect) {
        elements.recipeInstalledGripperSelect.value = state.selectedInstalledGripperId || "";
      }
      return;
    }
    syncSelectedInstalledGripperId(elements.recipeInstalledGripperSelect?.value || "");
    state.selectedGripperSceneNodeName = "";
    state.selectedGripperSceneNodeNames = [];
    state.selectedGripperMovingGroupId = "";
    render();
    savePersistedSettings();
  });

  elements.systemInstalledGripperSelect?.addEventListener("change", () => {
    if (!state.settingsUnlocked) {
      renderInstalledGripperSelects(state.selectedInstalledGripperId);
      return;
    }
    syncSelectedInstalledGripperId(elements.systemInstalledGripperSelect?.value || "");
    state.selectedGripperSceneNodeName = "";
    state.selectedGripperSceneNodeNames = [];
    state.selectedGripperMovingGroupId = "";
    render();
    savePersistedSettings();
  });

  elements.systemInstalledGripperName?.addEventListener("input", () => {
    if (!state.settingsUnlocked || !state.selectedInstalledGripperId) {
      return;
    }
    updateInstalledGripper(state.selectedInstalledGripperId, {
      name: elements.systemInstalledGripperName?.value || "Installed Gripper",
    });
    renderInstalledGripperSelects(state.selectedInstalledGripperId);
    savePersistedSettings();
  });

  elements.addInstalledGripperBtn?.addEventListener("click", () => {
    if (!state.settingsUnlocked) {
      return;
    }
    const current = getActiveInstalledGripperForConfigurator();
    addInstalledGripper({
      family: current?.family || "vacuum",
      assetId: current?.assetId || "",
      physicsEngineId: current?.physicsEngineId || current?.family || "vacuum-top",
    });
    render();
    savePersistedSettings();
  });

  elements.removeInstalledGripperBtn?.addEventListener("click", () => {
    if (!state.settingsUnlocked || !state.selectedInstalledGripperId) {
      return;
    }
    removeInstalledGripper(state.selectedInstalledGripperId);
    render();
    savePersistedSettings();
  });

  elements.recipePalletMetadataFields?.addEventListener("change", () => {
    savePersistedSettings();
  });

  elements.recipePalletMetadataFields?.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      return;
    }
    if (target.type === "text" || target.tagName === "TEXTAREA") {
      return;
    }
    savePersistedSettings();
  });

  elements.manualRowSelect?.addEventListener("change", () => {
    state.selectedManualRowId = Math.max(1, Number(elements.manualRowSelect.value) || 1);
    renderCustomPatternEditor(getInputs());
  });

  elements.manualLayerSelect?.addEventListener("change", () => {
    state.selectedManualLayer = elements.manualLayerSelect.value === "B" ? "B" : "A";
    setSingleSelectedManualRow(1);
    renderCustomPatternEditor(getInputs());
  });

  elements.manualRowPickQty?.addEventListener("change", () => {
    const value = elements.manualRowPickQty.value;
    state.manualRowPickOverrides[String(state.selectedManualRowId)] =
      value === "auto" ? "auto" : Math.max(1, Number(value) || 1);
    render();
    savePersistedSettings();
  });

  elements.manualRowUpBtn?.addEventListener("click", () => {
    nudgeSelectedCustomRow(0, -5);
  });
  elements.manualRowDownBtn?.addEventListener("click", () => {
    nudgeSelectedCustomRow(0, 5);
  });
  elements.manualRowLeftBtn?.addEventListener("click", () => {
    nudgeSelectedCustomRow(-5, 0);
  });
  elements.manualRowRightBtn?.addEventListener("click", () => {
    nudgeSelectedCustomRow(5, 0);
  });

  elements.customAlternateLayers?.addEventListener("change", () => {
    state.customAlternateLayers = Boolean(elements.customAlternateLayers.checked);
    render();
    savePersistedSettings();
  });

  elements.customOddLayer?.addEventListener("change", () => {
    state.customOddLayer = Boolean(elements.customOddLayer.checked);
    if (!state.customOddLayer && state.selectedManualLayer === "B") {
      state.selectedManualLayer = "A";
    }
    render();
    savePersistedSettings();
  });

  elements.customPickOverlayToggle?.addEventListener("change", () => {
    state.customPickOverlayEnabled = Boolean(elements.customPickOverlayToggle.checked);
    renderCustomPatternEditor(getInputs());
    savePersistedSettings();
  });

  elements.customToolButtons.forEach((button) => {
    button.addEventListener("click", () => {
      state.customPatternTool = button.dataset.customTool || "place-length";
      renderCustomPatternEditor(getInputs());
    });
  });

  elements.systemPlcVendor?.addEventListener("change", () => {
    applyPlcPostProcessorProfile(true);
  });

  elements.systemRobotCellSaveBtn?.addEventListener("click", () => {
    applyPlcPostProcessorProfile(false);
    render();
    savePersistedSettings();
  });

  elements.edgeConnectionType?.addEventListener("change", () => {
    if (elements.edgeConnectionMode) {
      elements.edgeConnectionMode.value = "";
    }
    syncEdgeConnectionTypeUi();
  });

  elements.systemTabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      state.systemConfigTab = button.dataset.systemTab || "users";
      syncSystemTabs();
      if (state.activeTab === "system" && state.systemConfigTab === "gripper-configurator") {
        scheduleGripperEditorRefresh();
      }
      closeMobileSidebar();
      savePersistedSettings();
    });
  });

  elements.exportConfigBtn?.addEventListener("click", async () => {
    await exportConfigurationPackage();
  });

  elements.importConfigBtn?.addEventListener("click", () => {
    elements.importConfigInput?.click();
  });

  elements.exportGripperBtn?.addEventListener("click", () => {
    exportCurrentGripperProfile();
  });

  elements.createGripperModuleBtn?.addEventListener("click", async () => {
    try {
      await createCurrentGripperModule();
    } catch (error) {
      state.lastImportedGripperStatus = error?.message || "Could not create gripper module.";
      renderGripperImportStatus();
    }
  });

  elements.importGripperBtn?.addEventListener("click", () => {
    if (!state.settingsUnlocked) {
      return;
    }
    elements.importGripperInput?.click();
  });

  elements.importGripperInput?.addEventListener("change", async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) {
      return;
    }
    try {
      const jsonFile = files.find((file) => /\.json$/i.test(file.name));
      const glbFile = files.find((file) => /\.glb$/i.test(file.name));
      if (files.length > 1 || (jsonFile && /\.asset\.json$/i.test(jsonFile.name))) {
        await importGripperAssetBundle(files);
      } else if (glbFile && files.length === 1) {
        await importGripperGlbAutoDescriptor(glbFile);
      } else {
        await importGripperProfile(files[0]);
      }
    } catch (error) {
      state.lastImportedGripperStatus = error?.message || "Could not import gripper data.";
      renderGripperImportStatus();
    } finally {
      event.target.value = "";
    }
  });

  elements.gripperObjectTree?.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-tree-toggle]");
    if (toggle) {
      const nodeName = toggle.dataset.treeToggle || "";
      const expanded = new Set(Array.isArray(state.gripperTreeExpandedNodeNames) ? state.gripperTreeExpandedNodeNames : []);
      if (expanded.has(nodeName)) {
        expanded.delete(nodeName);
      } else if (nodeName) {
        expanded.add(nodeName);
      }
      state.gripperTreeExpandedNodeNames = Array.from(expanded);
      render();
      return;
    }
    const button = event.target.closest("[data-node-name]");
    if (!button) {
      return;
    }
    const nodeName = button.dataset.nodeName || "";
    if (!nodeName) {
      return;
    }
    const allowMultiSelect = event.ctrlKey || event.metaKey || event.shiftKey;
    const currentSelection = getSelectedGripperNodeNames().slice();
    const nextSelection = allowMultiSelect
      ? currentSelection.includes(nodeName)
        ? currentSelection.filter((name) => name !== nodeName)
        : currentSelection.concat(nodeName)
      : [nodeName];
    state.selectedGripperSceneNodeNames = nextSelection;
    state.selectedGripperSceneNodeName = nextSelection[0] || "";
    state.selectedGripperMovingGroupId = "";
    hideGripperTreeContextMenu();
    render();
  });

  elements.gripperObjectTree?.addEventListener("contextmenu", (event) => {
    event.stopPropagation();
    const button = event.target.closest("[data-node-name]");
    if (!button || !elements.gripperTreeContextMenu) {
      return;
    }
    event.preventDefault();
    const nodeName = button.dataset.nodeName || "";
    if (!nodeName) {
      return;
    }
    const currentSelection = getSelectedGripperNodeNames().slice();
    if (!currentSelection.includes(nodeName)) {
      state.selectedGripperSceneNodeNames = [nodeName];
      state.selectedGripperSceneNodeName = nodeName;
      state.selectedGripperMovingGroupId = "";
      render();
    }
    state.gripperTreeContextNodeName = nodeName;
    state.gripperTreeContextGroupId = "";
    showGripperTreeContextMenu("node", event.clientX, event.clientY);
  });

  elements.gripperObjectTree?.addEventListener("dragstart", (event) => {
    const button = event.target.closest("[data-node-name]");
    if (!button) {
      return;
    }
    const nodeName = button.dataset.nodeName || "";
    const selected = getSelectedGripperNodeNames();
    const dragNodes = selected.includes(nodeName) ? selected : [nodeName];
    state.gripperTreeDragNodeNames = dragNodes.slice();
    try {
      event.dataTransfer.setData("application/x-cpal-gripper-nodes", JSON.stringify(dragNodes));
      event.dataTransfer.effectAllowed = "move";
    } catch (error) {
    }
    button.classList.add("dragging");
  });

  elements.gripperObjectTree?.addEventListener("dragend", (event) => {
    event.target.closest("[data-node-name]")?.classList.remove("dragging");
    state.gripperTreeDragNodeNames = [];
  });

  elements.gripperMovingGroups?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-group-id]");
    if (!button) {
      return;
    }
    selectGripperMovingGroup(button.dataset.groupId || "");
  });

  elements.gripperMovingGroups?.addEventListener("contextmenu", (event) => {
    event.stopPropagation();
    const button = event.target.closest("[data-group-id]");
    if (!button) {
      return;
    }
    event.preventDefault();
    const groupId = button.dataset.groupId || "";
    if (!groupId) {
      return;
    }
    state.gripperTreeContextNodeName = "";
    state.gripperTreeContextGroupId = groupId;
    showGripperTreeContextMenu("group", event.clientX, event.clientY);
  });

  elements.gripperMovingGroups?.addEventListener("dragover", (event) => {
    const button = event.target.closest("[data-group-id]");
    if (!button) {
      return;
    }
    event.preventDefault();
    button.classList.add("drop-target");
  });

  elements.gripperMovingGroups?.addEventListener("dragleave", (event) => {
    event.target.closest("[data-group-id]")?.classList.remove("drop-target");
  });

  elements.gripperMovingGroups?.addEventListener("drop", (event) => {
    const button = event.target.closest("[data-group-id]");
    if (!button) {
      return;
    }
    event.preventDefault();
    button.classList.remove("drop-target");
    const asset = getSelectedGripperAsset();
    if (!asset?.id) {
      return;
    }
    const groupId = button.dataset.groupId || "";
    const group = getEffectiveMovingGroups(asset.semantics?.movingGroups).find((entry) => entry.id === groupId);
    if (!group) {
      return;
    }
    let nodeNames = state.gripperTreeDragNodeNames.slice();
    if (!nodeNames.length) {
      try {
        nodeNames = JSON.parse(event.dataTransfer.getData("application/x-cpal-gripper-nodes") || "[]");
      } catch (error) {
        nodeNames = [];
      }
    }
    if (!nodeNames.length) {
      return;
    }
    updateSelectedAssetSemanticPatch((semantics) => ({
      ...semantics,
      movingGroups: [
        ...(Array.isArray(semantics.movingGroups) ? semantics.movingGroups.filter((entry) => !nodeNames.includes(entry.node)) : []),
        ...nodeNames.map((nodeName) => ({
          node: nodeName,
          groupId: group.id,
          role: group.role,
          axis: group.axis,
          actuationMode: group.actuationMode,
          direction: group.direction,
          closedPosition: group.closedPosition,
          openPosition: group.openPosition,
          servoMin: group.servoMin,
          servoMax: group.servoMax,
          servoHome: group.servoHome,
          servoAttach: group.servoAttach,
        })),
      ],
    }));
    state.selectedGripperMovingGroupId = group.id;
    state.selectedGripperSceneNodeNames = nodeNames.slice();
    state.selectedGripperSceneNodeName = nodeNames[0] || "";
  });

  elements.gripperTreeContextMenu?.addEventListener("click", (event) => {
    event.stopPropagation();
    const button = event.target.closest("[data-gripper-context-action]");
    if (!button) {
      return;
    }
    const action = button.dataset.gripperContextAction || "";
    const contextGroupId = state.gripperTreeContextGroupId;
    const contextNodeName = state.gripperTreeContextNodeName;
    if (action === "select-group") {
      hideGripperTreeContextMenu();
      selectGripperMovingGroup(contextGroupId);
      return;
    }
    if (action === "edit-group") {
      hideGripperTreeContextMenu();
      selectGripperMovingGroup(contextGroupId);
      elements.gripperSemanticGroupId?.focus();
      return;
    }
    if (action === "delete-group") {
      hideGripperTreeContextMenu();
      deleteGripperMovingGroup(contextGroupId);
      return;
    }
    hideGripperTreeContextMenu();
    if (contextNodeName && !getSelectedGripperNodeNames().includes(contextNodeName)) {
      state.selectedGripperSceneNodeNames = [contextNodeName];
      state.selectedGripperSceneNodeName = contextNodeName;
      state.selectedGripperMovingGroupId = "";
    }
    if (action) {
      handleGripperSemanticSelection(action);
    }
  });

  elements.gripperSemanticContactMode?.addEventListener("change", () => {
    updateSelectedAssetGlobalSemantics();
  });
  elements.gripperSemanticContactMode?.addEventListener("input", () => {
    renderGripperSemanticEditorSummary(getSelectedGripperAsset());
  });

  elements.gripperSemanticAttachDirection?.addEventListener("change", () => {
    updateSelectedAssetGlobalSemantics();
  });
  elements.gripperSemanticAttachDirection?.addEventListener("input", () => {
    renderGripperSemanticEditorSummary(getSelectedGripperAsset());
  });
  [
    elements.gripperTransferUsableWidth,
    elements.gripperTransferUsableDepth,
    elements.gripperTransferUsableHeight,
    elements.gripperTransferPayloadOffsetZ,
    elements.gripperTransferPickIngress,
    elements.gripperTransferPlaceEgress,
    elements.gripperTransferSupportReference,
    elements.gripperTransferStopReference,
    elements.gripperTransferPickOrientation,
    elements.gripperTransferPlaceOrientation,
    elements.gripperTransferPlaceMotion,
  ].forEach((element) => {
    element?.addEventListener("change", updateSelectedAssetTransferSemantics);
    element?.addEventListener("input", updateSelectedAssetTransferSemantics);
  });
  elements.gripperSemanticActuationMode?.addEventListener("change", () => {
    renderGripperSemanticEditor(getSelectedGripperAsset());
    handleMovingFieldUpdate();
  });
  elements.gripperSemanticActuationMode?.addEventListener("input", () => {
    renderGripperSemanticEditor(getSelectedGripperAsset());
  });

  elements.gripperSetFrameBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("frame");
  });

  elements.gripperSetTcpBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("tcp");
  });

  elements.gripperToggleForkBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("fork");
  });

  elements.gripperToggleSupportBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("support");
  });

  elements.gripperSetMovingBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("moving");
  });

  elements.gripperClearSemanticBtn?.addEventListener("click", () => {
    handleGripperSemanticSelection("clear");
  });

  function handleMovingFieldUpdate() {
    const asset = getSelectedGripperAsset();
    const selectedNodeNames =
      Array.isArray(state.selectedGripperSceneNodeNames) && state.selectedGripperSceneNodeNames.length
        ? state.selectedGripperSceneNodeNames
        : state.selectedGripperSceneNodeName
          ? [state.selectedGripperSceneNodeName]
          : [];
    renderGripperSemanticEditorSummary(asset);
    if (!asset?.id || !selectedNodeNames.length) {
      return;
    }
    const hasMovingPart = getEffectiveMovingGroups(asset.semantics?.movingGroups).some((entry) =>
      selectedNodeNames.some((nodeName) => entry.nodes.includes(nodeName)),
    );
    if (!hasMovingPart) {
      return;
    }
    handleGripperSemanticSelection("moving");
  }

  [
    elements.gripperSemanticGroupId,
    elements.gripperSemanticMotionAxis,
    elements.gripperSemanticActuationMode,
    elements.gripperSemanticMotionDirection,
    elements.gripperSemanticMovingRole,
    elements.gripperSemanticClosedPosition,
    elements.gripperSemanticOpenPosition,
    elements.gripperSemanticServoMin,
    elements.gripperSemanticServoMax,
    elements.gripperSemanticServoHome,
    elements.gripperSemanticServoAttach,
  ].forEach((element) => {
    element?.addEventListener("change", handleMovingFieldUpdate);
    element?.addEventListener("input", handleMovingFieldUpdate);
  });

  elements.gripperMotionPreviewSlider?.addEventListener("input", () => {
    state.gripperMotionPreviewPreset = "custom";
    state.gripperMotionPreviewRatio = clamp((Number(elements.gripperMotionPreviewSlider?.value || "0") || 0) / 100, 0, 1);
    render();
  });

  elements.gripperMotionHomeBtn?.addEventListener("click", () => {
    state.gripperMotionPreviewPreset = "home";
    state.gripperMotionPreviewRatio = 0;
    render();
  });

  elements.gripperMotionAttachBtn?.addEventListener("click", () => {
    state.gripperMotionPreviewPreset = "attach";
    state.gripperMotionPreviewRatio = 0;
    render();
  });

  elements.gripperMotionOpenBtn?.addEventListener("click", () => {
    state.gripperMotionPreviewPreset = "open";
    state.gripperMotionPreviewRatio = 1;
    render();
  });

  elements.importConfigInput?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    try {
      await importConfigurationPackage(file);
    } catch (error) {
      addSystemBackupLogEntry("Import failed", error?.message || "Could not import configuration package");
    } finally {
      event.target.value = "";
    }
  });

  elements.userLoginButton?.addEventListener("click", () => {
    openLoginModal(getInputs());
  });

  elements.loadRecipeToRobotBtn?.addEventListener("click", () => {
    openLoadRecipeModal(getInputs());
  });

  elements.loadRecipeCloseBtn?.addEventListener("click", () => {
    closeLoadRecipeModal();
  });

  elements.loadRecipeCancelBtn?.addEventListener("click", () => {
    closeLoadRecipeModal();
  });

  elements.loadRecipeBackdrop?.addEventListener("click", () => {
    closeLoadRecipeModal();
  });

  elements.loadRecipeConfirmBtn?.addEventListener("click", () => {
    confirmLoadRecipeToRobot(getInputs());
  });

  elements.loginCloseBtn?.addEventListener("click", () => {
    closeLoginModal();
  });

  elements.loginBackdrop?.addEventListener("click", () => {
    closeLoginModal();
  });

  elements.loginSubmitBtn?.addEventListener("click", () => {
    elements.loginError?.classList.add("hidden");
    const enteredUsername = elements.loginUsername?.value?.trim() || "";
    const selectedUser = state.systemUsers.find(
      (user) => String(user.username || "").toLowerCase() === enteredUsername.toLowerCase(),
    );
    if (!selectedUser) {
      elements.loginError?.classList.remove("hidden");
      elements.loginUsername?.focus();
      return;
    }
    const enteredPassword = elements.loginPassword.value || "";
    if (selectedUser.password && enteredPassword !== selectedUser.password) {
      elements.loginError?.classList.remove("hidden");
      elements.loginPassword.focus();
      return;
    }
    state.sessionUserId = selectedUser.id;
    syncLegacyUserFields();
    saveBrowserSession();
    render();
    savePersistedSettings();
    resetAutoLogoutTimer();
    closeLoginModal();
  });

  elements.logoutBtn?.addEventListener("click", () => {
    performAutoLogout();
  });

  elements.systemAutoLogoutMinutes?.addEventListener("change", () => {
    if (state.sessionUserId) {
      resetAutoLogoutTimer();
    }
  });

  elements.systemDebugMode?.addEventListener("change", () => {
    render();
    savePersistedSettings();
  });

  elements.userOpenCreateBtn?.addEventListener("click", () => {
    openUserEditorModal("create");
  });

  elements.edgeOpenCreateBtn?.addEventListener("click", () => {
    openEdgeConnectionEditor("create");
  });

  elements.edgeConnectionEditorCloseBtn?.addEventListener("click", () => {
    closeEdgeConnectionEditor();
  });

  elements.edgeConnectionEditorBackdrop?.addEventListener("click", () => {
    closeEdgeConnectionEditor();
  });

  elements.edgeConnectionSaveBtn?.addEventListener("click", () => {
    saveEdgeConnection();
  });

  elements.edgeConnectionDeleteBtn?.addEventListener("click", () => {
    deleteEdgeConnection();
  });

  elements.robotControllerEditorCloseBtn?.addEventListener("click", () => {
    closeRobotControllerEditor();
  });

  elements.robotControllerEditorBackdrop?.addEventListener("click", () => {
    closeRobotControllerEditor();
  });

  elements.robotControllerVendor?.addEventListener("change", () => {
    syncRobotControllerEditorUi();
  });

  elements.robotControllerSaveBtn?.addEventListener("click", () => {
    saveRobotController();
  });

  elements.edgeConnectionsDirectory?.addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-edge-id]");
    if (!editButton) {
      return;
    }
    const connection = state.systemEdgeConnections.find((item) => item.id === editButton.dataset.editEdgeId);
    if (connection) {
      openEdgeConnectionEditor("edit", connection);
    }
  });

  elements.systemRobotControllersDirectory?.addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-robot-name]");
    if (!editButton) {
      return;
    }
    openRobotControllerEditor(editButton.dataset.editRobotName || "");
  });

  elements.userEditorCloseBtn?.addEventListener("click", () => {
    closeUserEditorModal();
  });

  elements.userEditorBackdrop?.addEventListener("click", () => {
    closeUserEditorModal();
  });

  elements.usersDirectory?.addEventListener("click", (event) => {
    const editButton = event.target.closest("[data-edit-user-id]");
    if (!editButton) {
      return;
    }
    const user = getUserById(editButton.dataset.editUserId || "");
    if (!user) {
      return;
    }
    if (!canEditUser(user)) {
      return;
    }
    openUserEditorModal("edit", user);
  });

  elements.userCreateBtn?.addEventListener("click", () => {
    if (!createManagedUser()) {
      elements.userEditorError?.classList.remove("hidden");
      return;
    }
    closeUserEditorModal();
    render();
    savePersistedSettings();
  });

  elements.autoDetectRowsBtn?.addEventListener("click", () => {
    autoAssignCustomRows(getInputs());
    commitCustomPatternChange();
  });

  elements.clearCustomPatternBtn?.addEventListener("click", () => {
    setActiveManualLayout([]);
    state.selectedPatternId = null;
    state.manualRowPickOverrides = {};
    setSingleSelectedManualRow(1);
    queueRenderAndSave(0);
  });

  elements.customPatternCanvas?.addEventListener("click", handleCustomPatternCanvasClick);
  elements.gripperEditorCanvas?.addEventListener("click", handleGripperEditorCanvasClick);
  elements.customPatternCanvas?.addEventListener("pointerdown", handleCustomPatternPointerDown);
  window.addEventListener("pointermove", handleCustomPatternPointerMove);
  window.addEventListener("pointerup", handleCustomPatternPointerUp);

  elements.overviewRecipeSelect.addEventListener("change", () => {
    callOverviewRecipeById(elements.overviewRecipeSelect.value);
  });

  elements.overviewRobotAssignment?.addEventListener("change", () => {
    state.overviewRobotAssignment = elements.overviewRobotAssignment.value || "";
    render();
    savePersistedSettings();
  });

  elements.overviewPickSource?.addEventListener("change", () => {
    state.overviewPickSource = elements.overviewPickSource.value || "";
    render();
    savePersistedSettings();
  });

  elements.overviewPalletFrame?.addEventListener("change", () => {
    state.overviewPalletFrame = elements.overviewPalletFrame.value || "";
    render();
    savePersistedSettings();
  });

  elements.overviewCellLayoutCanvas?.addEventListener("click", (event) => {
    const canvas = elements.overviewCellLayoutCanvas;
    if (!canvas) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(rect.width, 1);
    const scaleY = canvas.height / Math.max(rect.height, 1);
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    updateOverviewRuntimeAssignmentsFromAsset(getOverviewCellLayoutHitAtPoint(x, y));
  });

  elements.overviewCellLayoutCanvas?.addEventListener("pointermove", (event) => {
    const canvas = elements.overviewCellLayoutCanvas;
    if (!canvas) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(rect.width, 1);
    const scaleY = canvas.height / Math.max(rect.height, 1);
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    canvas.style.cursor = getOverviewCellLayoutHitAtPoint(x, y) ? "pointer" : "default";
  });

  elements.saveRecipeBtn.addEventListener("click", () => {
    const recipe = collectRecipeData();
    const existingIndex = state.recipes.findIndex((item) => item.id === recipe.id);
    if (existingIndex >= 0) {
      state.recipes[existingIndex] = recipe;
    } else {
      state.recipes.push(recipe);
    }
    state.selectedRecipeId = recipe.id;
    if (!state.overviewRecipeId) {
      state.overviewRecipeId = recipe.id;
    }
    elements.recipeName.value = recipe.name;
    render();
    saveRecipes();
    savePersistedSettings();
  });

  elements.newRecipeBtn.addEventListener("click", () => {
    state.selectedRecipeId = "";
    elements.recipeSelect.value = "";
    elements.recipeName.value = "";
    renderRecipeLibrary();
    savePersistedSettings();
  });

  elements.deleteRecipeBtn.addEventListener("click", () => {
    if (!state.selectedRecipeId) {
      return;
    }

    state.recipes = state.recipes.filter((recipe) => recipe.id !== state.selectedRecipeId);
    if (state.overviewRecipeId === state.selectedRecipeId) {
      state.overviewRecipeId = "";
    }
    state.selectedRecipeId = "";
    elements.recipeName.value = "";
    render();
    saveRecipes();
    savePersistedSettings();
  });

  elements.tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      syncTabs();
      if (state.activeTab === "recipe") {
        drawRecipeScene(getInputs());
        if (!elements.recipeDebugWorkspace?.classList.contains("hidden")) {
          drawGripper(getInputs());
        }
        renderGripperInfo(getInputs());
      } else if (state.activeTab === "system") {
        renderSystemConfiguration(getInputs());
        if (state.systemConfigTab === "gripper-configurator") {
          scheduleGripperEditorRefresh();
        }
      } else if (state.activeTab === "overview") {
        const overviewConfig = buildConfigFromRecipe(getOverviewRecipe()) || getInputs();
        drawScene(overviewConfig);
      }
    });
  });

  window.addEventListener("resize", () => {
    drawScene(getInputs());
    drawOverviewCellLayout(getInputs());
    drawRecipeScene(getInputs());
    if (!elements.recipeDebugWorkspace?.classList.contains("hidden")) {
      drawGripper(getInputs());
    }
    renderGripperEditor(getInputs());
    renderSystemConfiguration(getInputs());
    if (state.activeTab === "system" && state.systemConfigTab === "gripper-configurator") {
      scheduleGripperEditorRefresh();
    }
  });
  window.addEventListener("click", () => {
    hideGripperTreeContextMenu();
  });
  window.addEventListener("blur", () => {
    hideGripperTreeContextMenu();
  });

  elements.tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      closeMobileSidebar();
    });
  });

  window.addEventListener("resize", syncMobileSidebar);
}

attachSceneInteractions();
attachUi();
initialize().catch((error) => {
  console.error("Application initialization failed.", error);
  setStartupLoadingProgress(100, "Initialization failed");
});
