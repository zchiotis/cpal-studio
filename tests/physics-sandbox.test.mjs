import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPayloadLayout,
  createPayloadBoundary,
  evaluatePayloadBounds,
  inferRetentionMode,
  stepGravityBody,
} from "../grippers/physics-sandbox.js";

test("builds a multi-box layout inside the gripper envelope", () => {
  const boundary = createPayloadBoundary({ usableEnvelope: { widthMm: 600, depthMm: 800, heightMm: 400 } });
  const layout = buildPayloadLayout({ length: 400, width: 250, height: 220 }, boundary, 2);
  assert.equal(layout.count, 2);
  assert.equal(layout.fits, true);
  assert.equal(evaluatePayloadBounds(layout, boundary).fits, true);
});

test("reports a payload group that exceeds the physical envelope", () => {
  const boundary = createPayloadBoundary({ usableEnvelope: { widthMm: 300, depthMm: 300, heightMm: 200 } });
  const layout = buildPayloadLayout({ length: 400, width: 250, height: 220 }, boundary, 2);
  assert.equal(layout.fits, false);
  assert.equal(evaluatePayloadBounds(layout, boundary).fits, false);
});

test("gravity settles a released payload on the floor", () => {
  const next = stepGravityBody(
    { centerZ: 20, velocityZ: -100 },
    { dtSeconds: 0.05, floorZ: 0, height: 40 },
  );
  assert.equal(next.centerZ, 20);
  assert.equal(next.velocityZ, 0);
  assert.equal(next.resting, true);
});

test("infers retention behavior from gripper contact semantics", () => {
  assert.equal(inferRetentionMode({ contact: { mode: "fork-support" } }), "bottom-support");
  assert.equal(inferRetentionMode({ contact: { mode: "vacuum-top" } }), "vacuum");
  assert.equal(inferRetentionMode({ contact: { mode: "side-jaw" } }), "clamp");
});
