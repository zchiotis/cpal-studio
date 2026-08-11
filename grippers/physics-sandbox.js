const DEFAULT_GRAVITY_MM_S2 = 9810;

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function createPayloadBoundary(transfer, fallback = {}) {
  const envelope = transfer?.usableEnvelope || {};
  const width = Math.max(1, finiteNumber(envelope.widthMm, fallback.width || 1));
  const depth = Math.max(1, finiteNumber(envelope.depthMm, fallback.depth || 1));
  const height = Math.max(1, finiteNumber(envelope.heightMm, fallback.height || 1));
  const supportZ = finiteNumber(fallback.supportZ, 0) + finiteNumber(envelope.payloadOffsetZMm, 0);
  return {
    minX: -width / 2,
    maxX: width / 2,
    minY: -depth / 2,
    maxY: depth / 2,
    minZ: supportZ,
    maxZ: supportZ + height,
    width,
    depth,
    height,
    supportZ,
  };
}

function makeLayoutCandidate(payload, count, columns, rotation) {
  const rows = Math.ceil(count / columns);
  const footprintX = rotation === 90 ? payload.width : payload.length;
  const footprintY = rotation === 90 ? payload.length : payload.width;
  const usedWidth = columns * footprintX;
  const usedDepth = rows * footprintY;
  const boxes = [];
  for (let index = 0; index < count; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    boxes.push({
      x: (column + 0.5) * footprintX - usedWidth / 2,
      y: (row + 0.5) * footprintY - usedDepth / 2,
      rotation,
    });
  }
  return { boxes, usedWidth, usedDepth, rows, columns, rotation };
}

export function buildPayloadLayout(payloadDefinition, boundary, requestedCount = 1) {
  const payload = {
    length: Math.max(1, finiteNumber(payloadDefinition?.length, 1)),
    width: Math.max(1, finiteNumber(payloadDefinition?.width, 1)),
    height: Math.max(1, finiteNumber(payloadDefinition?.height, 1)),
  };
  const count = Math.max(1, Math.min(32, Math.floor(finiteNumber(requestedCount, 1))));
  const candidates = [];
  for (const rotation of [0, 90]) {
    for (let columns = 1; columns <= count; columns += 1) {
      const candidate = makeLayoutCandidate(payload, count, columns, rotation);
      const overflowX = Math.max(0, candidate.usedWidth - boundary.width);
      const overflowY = Math.max(0, candidate.usedDepth - boundary.depth);
      candidate.overflow = overflowX + overflowY;
      candidate.fits = overflowX === 0 && overflowY === 0 && payload.height <= boundary.height;
      candidate.score = candidate.overflow * 1000000 + candidate.usedWidth * candidate.usedDepth;
      candidates.push(candidate);
    }
  }
  candidates.sort((a, b) => Number(b.fits) - Number(a.fits) || a.score - b.score || a.columns - b.columns);
  const best = candidates[0];
  return {
    ...best,
    count,
    payload,
    centerZ: boundary.supportZ + payload.height / 2,
    fitsHeight: payload.height <= boundary.height,
  };
}

export function evaluatePayloadBounds(layout, boundary, centerZ = layout.centerZ) {
  const halfWidth = layout.usedWidth / 2;
  const halfDepth = layout.usedDepth / 2;
  const halfHeight = layout.payload.height / 2;
  const insideX = -halfWidth >= boundary.minX && halfWidth <= boundary.maxX;
  const insideY = -halfDepth >= boundary.minY && halfDepth <= boundary.maxY;
  const insideZ = centerZ - halfHeight >= boundary.minZ && centerZ + halfHeight <= boundary.maxZ;
  return {
    insideX,
    insideY,
    insideZ,
    fits: insideX && insideY && insideZ,
  };
}

export function stepGravityBody(body, options = {}) {
  const dt = Math.min(0.05, Math.max(0, finiteNumber(options.dtSeconds, 0)));
  const floorZ = finiteNumber(options.floorZ, 0);
  const halfHeight = Math.max(0, finiteNumber(options.height, 0) / 2);
  const gravity = Math.max(0, finiteNumber(options.gravityMmS2, DEFAULT_GRAVITY_MM_S2));
  const next = {
    centerZ: finiteNumber(body?.centerZ, floorZ + halfHeight),
    velocityZ: finiteNumber(body?.velocityZ, 0),
    resting: false,
  };
  next.velocityZ -= gravity * dt;
  next.centerZ += next.velocityZ * dt;
  const restCenterZ = floorZ + halfHeight;
  if (next.centerZ <= restCenterZ) {
    next.centerZ = restCenterZ;
    next.velocityZ = 0;
    next.resting = true;
  }
  return next;
}

export function inferRetentionMode(transfer) {
  const declaredMode = String(transfer?.physics?.retentionMode || "").toLowerCase();
  if (["vacuum", "clamp", "bottom-support"].includes(declaredMode)) return declaredMode;
  const mode = String(transfer?.contact?.mode || "").toLowerCase();
  if (/vacuum|suction/.test(mode)) return "vacuum";
  if (/clamp|jaw|side/.test(mode)) return "clamp";
  if (/fork|support|bottom/.test(mode)) return "bottom-support";
  return "unclassified";
}
