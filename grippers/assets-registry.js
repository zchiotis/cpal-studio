const BUILTIN_GRIPPER_ASSET_DESCRIPTORS = [
  {
    kind: "cpal-gripper-asset",
    version: 1,
    id: "dv-gr-24-1",
    label: "DV.GR.24-1",
    family: "condor-gripper",
    engine: "jaw-nail-bottom",
    description: "Condor installed gripper assembly imported from CAD.",
    modelFile: "DV.GR.24-1.glb",
    toolCenterPoint: [0, 0, 0],
    semantics: {
      frameNode: "Gear-moter.DMVD_3",
      contactMode: "bottom-support",
      suctionNodes: [
        "ZPT80HBNJ50_B01_A18_4",
        "ZPT63HBNJ25_B01_A18_5",
      ],
      movingGroups: [
        { node: "MGPM25TF_20Z_0_1_0__6", role: "left-actuator", axis: "x" },
        { node: "MGPM25TF_20Z_0_1_0_-1_7", role: "right-actuator", axis: "x" },
        { node: "MGPM32TF_200Z_0_1_0_DMVN_156", role: "lift-actuator", axis: "y" },
      ],
    },
    constraints: {
      minGrip: 169,
      maxGrip: 434,
      supportsBottom: true,
      supportsVacuum: true,
    },
  },
  {
    kind: "cpal-gripper-asset",
    version: 1,
    id: "dmvd-fork-gripper",
    label: "DMVD Fork Gripper",
    assetRevision: "20260410-1713",
    family: "forks-bottom",
    engine: "forks-bottom",
    description: "DMVD fork gripper assembly with explicit frame and TCP helper bodies.",
    modelFile: "dmvd_fork_gripper.glb",
    toolCenterPoint: [0, 0, 0],
    semantics: {
      frameNode: "frame",
      tcpNode: "Tool center point",
      contactMode: "fork-support",
      attachDirection: "+x",
        movingGroups: [
          { node: "fork carriage axle1", groupId: "carriage-main", role: "carriage-axis", axis: "x" },
          { node: "fork carriage axle2", groupId: "carriage-main", role: "carriage-axis", axis: "x" },
          { node: "fork carriage part1", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part2", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part3", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part4", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part5", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part6", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
          { node: "fork carriage part7", groupId: "carriage-main", role: "carriage-assembly", axis: "x" },
        ],
      forkNodes: [
        "fork1",
        "fork2",
        "fork3",
        "fork4",
        "fork5",
        "fork6",
        "fork7",
        "fork8",
        "fork9",
        "fork10",
        "fork 11",
      ],
      supportNodes: [
        "static load back rest",
      ],
      transfer: {
        usableWidthMm: 600,
        usableDepthMm: 400,
        usableHeightMm: 400,
        payloadOffsetZMm: 0,
        pickIngressDirection: "+x",
        placeEgressDirection: "+x",
        supportReference: "forks",
        stopReference: "backrest",
        pickOrientationMode: "align-ingress",
        placeOrientationMode: "inherit-pick",
        placeMotionMode: "translate-place-withdraw",
      },
    },
    constraints: {
      supportsBottom: true,
      supportsVacuum: false,
    },
  },
];

function resolveBuiltInModelUrl(modelFile) {
  return new URL(`./${modelFile}`, import.meta.url).href;
}

export function normalizeGripperAssetDescriptor(source, options = {}) {
  const descriptor = source && typeof source === "object" ? source : {};
  const id = String(descriptor.id || "").trim();
  const label = String(descriptor.label || descriptor.name || id).trim();
  const family = String(descriptor.family || descriptor.gripperToolType || "").trim();
  const modelFile = String(descriptor.modelFile || descriptor.model || "").trim();
  const assetRevision = String(descriptor.assetRevision || "").trim();
  if (!id) {
    throw new Error("Gripper asset descriptor is missing id.");
  }
  if (!label) {
    throw new Error("Gripper asset descriptor is missing label.");
  }
  if (!family) {
    throw new Error("Gripper asset descriptor is missing family.");
  }
  if (!modelFile && !options.modelUrlOverride) {
    throw new Error("Gripper asset descriptor is missing modelFile.");
  }
  return {
    kind: "cpal-gripper-asset",
    version: 1,
    id,
    label,
    family,
    engine: String(descriptor.engine || family).trim(),
    description: String(descriptor.description || "").trim(),
    modelFile,
    assetRevision,
    modelUrl:
      options.modelUrlOverride ||
      descriptor.modelUrl ||
      (modelFile
        ? `${resolveBuiltInModelUrl(modelFile)}${assetRevision ? `?rev=${encodeURIComponent(assetRevision)}` : ""}`
        : ""),
    toolCenterPoint: Array.isArray(descriptor.toolCenterPoint) ? descriptor.toolCenterPoint.slice(0, 3) : [0, 0, 0],
    geometry: descriptor.geometry && typeof descriptor.geometry === "object" ? descriptor.geometry : {},
    semantics: descriptor.semantics && typeof descriptor.semantics === "object" ? descriptor.semantics : {},
    constraints: descriptor.constraints && typeof descriptor.constraints === "object" ? descriptor.constraints : {},
    analysis: descriptor.analysis && typeof descriptor.analysis === "object" ? descriptor.analysis : {},
    source: options.source || descriptor.source || "builtin",
  };
}

const BUILTIN_GRIPPER_ASSETS = BUILTIN_GRIPPER_ASSET_DESCRIPTORS.map((descriptor) =>
  normalizeGripperAssetDescriptor(descriptor, { source: "builtin" }),
);

export function getAllBuiltinGripperAssets() {
  return BUILTIN_GRIPPER_ASSETS.slice();
}

export function getGripperAssetById(assetId, extraAssets = []) {
  return [...(extraAssets || []), ...BUILTIN_GRIPPER_ASSETS].find((asset) => asset.id === assetId) || null;
}

export function getAllGripperAssets(extraAssets = []) {
  const merged = new Map();
  [...BUILTIN_GRIPPER_ASSETS, ...(extraAssets || [])].forEach((asset) => {
    if (!asset?.id) {
      return;
    }
    merged.set(asset.id, asset);
  });
  return Array.from(merged.values());
}

export function getCompatibleGripperAssets(familyId, extraAssets = []) {
  return getAllGripperAssets(extraAssets).filter((asset) => !familyId || asset.family === familyId);
}

export function isGripperAssetDescriptor(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value.kind === "cpal-gripper-asset" || (value.id && value.family && (value.modelFile || value.modelUrl))),
  );
}
