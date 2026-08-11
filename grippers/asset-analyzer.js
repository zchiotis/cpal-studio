import * as THREE from "https://esm.sh/three@0.160.0";

function normalizeName(value) {
  return String(value || "").trim().toLowerCase();
}

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function unique(values) {
  return Array.from(new Set((values || []).filter(Boolean)));
}

function nameMatches(name, patterns) {
  return patterns.some((pattern) => pattern.test(name));
}

function getNodeBounds(node) {
  try {
    const bounds = new THREE.Box3().setFromObject(node);
    if (bounds.isEmpty()) {
      return null;
    }
    return bounds;
  } catch {
    return null;
  }
}

function combineBounds(boundsList) {
  const valid = (boundsList || []).filter(Boolean);
  if (!valid.length) {
    return null;
  }
  const combined = valid[0].clone();
  for (let index = 1; index < valid.length; index += 1) {
    combined.union(valid[index]);
  }
  return combined;
}

function collectNamedNodes(scene) {
  const nodes = [];
  scene?.traverse((node) => {
    const name = String(node?.name || "").trim();
    if (!name) {
      return;
    }
    nodes.push({
      node,
      name,
      normalizedName: normalizeName(name),
      bounds: getNodeBounds(node),
      isMesh: Boolean(node.isMesh),
    });
  });
  return nodes;
}

function inferFamily(namedNodes, descriptor) {
  if (descriptor?.family) {
    return descriptor.family;
  }
  const names = namedNodes.map((entry) => entry.normalizedName);
  if (names.some((name) => name.includes("fork"))) {
    return "forks-bottom";
  }
  if (names.some((name) => /(jaw|grip|clamp)/.test(name))) {
    return "side-jaw";
  }
  if (names.some((name) => /(vac|suction|zpt|cup|pad)/.test(name))) {
    return "vacuum";
  }
  return "condor-gripper";
}

function inferSemantics(namedNodes, family, descriptor) {
  const names = namedNodes.map((entry) => entry.normalizedName);
  const findFirst = (patterns) => namedNodes.find((entry) => nameMatches(entry.normalizedName, patterns))?.name || "";
  const filterMany = (patterns) => unique(namedNodes.filter((entry) => nameMatches(entry.normalizedName, patterns)).map((entry) => entry.name));

  const frameNode =
    descriptor?.semantics?.frameNode ||
    findFirst([/\bframe\b/, /gripper frame/, /tool frame/, /\bbase\b/]);
  const tcpNode =
    descriptor?.semantics?.tcpNode ||
    findFirst([/tool center point/, /\btcp\b/, /tool_center_point/, /tool-center-point/]);
  const forkNodes = descriptor?.semantics?.forkNodes?.length
    ? descriptor.semantics.forkNodes
    : filterMany([/\bfork\b/]);
  const supportNodes = descriptor?.semantics?.supportNodes?.length
    ? descriptor.semantics.supportNodes
    : filterMany([/back ?rest/, /\bsupport\b/, /\brest\b/, /\bstop\b/]);
  const suctionNodes = descriptor?.semantics?.suctionNodes?.length
    ? descriptor.semantics.suctionNodes
    : filterMany([/\bzpt\b/, /vac/, /suction/, /\bcup\b/, /\bpad\b/]);
  const movingCandidates = filterMany([/carriage/, /\baxle\b/, /slide/, /actuator/, /cylinder/, /\bmgpm\b/, /\bjaw\b/, /\bmotor\b/])
    .filter((name) => !forkNodes.includes(name) && !supportNodes.includes(name) && name !== frameNode && name !== tcpNode);

  const contactMode =
    descriptor?.semantics?.contactMode ||
    (forkNodes.length ? "fork-support" : suctionNodes.length ? "vacuum-top" : family === "side-jaw" ? "side-clamp" : "bottom-support");
  const attachDirection = descriptor?.semantics?.attachDirection || (forkNodes.length ? "+x" : "");
  const movingGroups =
    Array.isArray(descriptor?.semantics?.movingGroups) && descriptor.semantics.movingGroups.length
      ? descriptor.semantics.movingGroups
      : movingCandidates.map((name) => ({
          node: name,
          groupId: nameMatches(normalizeName(name), [/carriage/, /\baxle\b/, /slide/]) ? "carriage-main" : `group-${slugify(name)}`,
          role: nameMatches(normalizeName(name), [/carriage/, /\baxle\b/, /slide/]) ? "carriage-assembly" : "moving-part",
          axis: "y",
        }));

  const contactNodes = unique(
    descriptor?.semantics?.contactNodes?.length
      ? descriptor.semantics.contactNodes
      : contactMode === "vacuum-top"
        ? suctionNodes
        : forkNodes.length
          ? forkNodes
          : supportNodes,
  );

  return {
    frameNode,
    tcpNode,
    contactMode,
    attachDirection,
    forkNodes,
    supportNodes,
    suctionNodes,
    contactNodes,
    movingGroups,
  };
}

function inferGeometry(scene, namedNodes) {
  const overallBounds = new THREE.Box3().setFromObject(scene);
  const overallSize = overallBounds.getSize(new THREE.Vector3());
  const forkBounds = combineBounds(
    namedNodes
      .filter((entry) => /\bfork\b/.test(entry.normalizedName))
      .map((entry) => entry.bounds),
  );
  const supportBounds = combineBounds(
    namedNodes
      .filter((entry) => /back ?rest|\bsupport\b|\brest\b|\bstop\b/.test(entry.normalizedName))
      .map((entry) => entry.bounds),
  );
  return {
    overallWidthMm: Number(overallSize.x.toFixed(2)),
    overallHeightMm: Number(overallSize.y.toFixed(2)),
    overallDepthMm: Number(overallSize.z.toFixed(2)),
    forkBoundsSizeMm: forkBounds ? {
      width: Number(forkBounds.getSize(new THREE.Vector3()).x.toFixed(2)),
      height: Number(forkBounds.getSize(new THREE.Vector3()).y.toFixed(2)),
      depth: Number(forkBounds.getSize(new THREE.Vector3()).z.toFixed(2)),
    } : null,
    supportBoundsSizeMm: supportBounds ? {
      width: Number(supportBounds.getSize(new THREE.Vector3()).x.toFixed(2)),
      height: Number(supportBounds.getSize(new THREE.Vector3()).y.toFixed(2)),
      depth: Number(supportBounds.getSize(new THREE.Vector3()).z.toFixed(2)),
    } : null,
  };
}

function inferTransferSemantics(geometry, semantics, descriptor) {
  const current = descriptor?.semantics?.transfer || {};
  const usableWidthMm =
    current.usableWidthMm ??
    geometry?.forkBoundsSizeMm?.width ??
    Math.max(0, geometry?.overallWidthMm ? geometry.overallWidthMm * 0.9 : 0);
  const usableDepthMm =
    current.usableDepthMm ??
    geometry?.forkBoundsSizeMm?.depth ??
    Math.max(0, geometry?.overallDepthMm ? geometry.overallDepthMm * 0.8 : 0);
  const usableHeightMm =
    current.usableHeightMm ??
    Math.max(0, geometry?.overallHeightMm ? geometry.overallHeightMm * 0.8 : 0);

  return {
    usableWidthMm: Math.round(usableWidthMm),
    usableDepthMm: Math.round(usableDepthMm),
    usableHeightMm: Math.round(usableHeightMm),
    payloadOffsetZMm: Number(current.payloadOffsetZMm ?? 0),
    pickIngressDirection: current.pickIngressDirection || semantics.attachDirection || "",
    placeEgressDirection: current.placeEgressDirection || semantics.attachDirection || "",
    supportReference: current.supportReference || (semantics.forkNodes?.length ? "forks" : "bottom-plane"),
    stopReference: current.stopReference || (semantics.supportNodes?.length ? "backrest" : "none"),
    pickOrientationMode: current.pickOrientationMode || "align-ingress",
    placeOrientationMode: current.placeOrientationMode || "inherit-pick",
    placeMotionMode: current.placeMotionMode || "translate-place-withdraw",
  };
}

export function inferGripperAssetDescriptorFromScene(scene, descriptor = {}) {
  const namedNodes = collectNamedNodes(scene);
  const family = inferFamily(namedNodes, descriptor);
  const semantics = inferSemantics(namedNodes, family, descriptor);
  const geometry = inferGeometry(scene, namedNodes);
  const transfer = inferTransferSemantics(geometry, semantics, descriptor);

  return {
    kind: "cpal-gripper-asset",
    version: 1,
    id: descriptor.id || slugify(descriptor.label || descriptor.modelFile || `gripper-${family}`) || `gripper-${Date.now()}`,
    label: descriptor.label || descriptor.name || descriptor.id || "Imported Gripper",
    family,
    engine: descriptor.engine || family,
    description: descriptor.description || "Auto-generated from GLB import analysis.",
    modelFile: descriptor.modelFile || "",
    toolCenterPoint: Array.isArray(descriptor.toolCenterPoint) ? descriptor.toolCenterPoint.slice(0, 3) : [0, 0, 0],
    geometry: {
      ...(descriptor.geometry || {}),
      ...geometry,
      source: "glb-auto",
    },
    semantics: {
      ...(descriptor.semantics || {}),
      ...semantics,
      transfer,
    },
    constraints: {
      ...(descriptor.constraints || {}),
      supportsBottom:
        descriptor?.constraints?.supportsBottom ??
        Boolean(semantics.forkNodes?.length || semantics.supportNodes?.length),
      supportsVacuum:
        descriptor?.constraints?.supportsVacuum ??
        Boolean(semantics.suctionNodes?.length),
    },
    analysis: {
      namedNodeCount: namedNodes.length,
      source: "glb-auto",
      candidates: {
        frameNode: semantics.frameNode || "",
        tcpNode: semantics.tcpNode || "",
        contactNodes: semantics.contactNodes || [],
      },
    },
  };
}
