import { vacuumGripperFamily } from "./vacuum.js";
import { sideJawGripperFamily } from "./side-jaw.js";
import { forksBottomGripperFamily } from "./forks-bottom.js";
import { jawNailBottomGripperFamily } from "./jaw-nail-bottom.js";

import { CondorGripperGripperFamily } from "./condor-gripper.js";

export const GRIPPER_COMMON_DEFAULTS = {
  gripperToolType: "vacuum",
  toolWidth: 600,
  toolDepth: 260,
  toolFrameHeight: 160,
  toolContactZ: 120,
  gripMin: 180,
  gripMax: 420,
  gripOpen: 460,
  gripClose: 260,
  vacuumPadLength: 320,
  vacuumPadWidth: 180,
};

export const GRIPPER_FAMILIES = [
  vacuumGripperFamily,
  sideJawGripperFamily,
  forksBottomGripperFamily,
  jawNailBottomGripperFamily,
  CondorGripperGripperFamily,
];

export function getGripperFamily(type) {
  return GRIPPER_FAMILIES.find((family) => family.id === type) || GRIPPER_FAMILIES[0];
}

export function getAllGripperFamilies() {
  return GRIPPER_FAMILIES.slice();
}

export function getGripperDefaults(type) {
  const family = getGripperFamily(type);
  const familyDefaults = Object.fromEntries((family.fields || []).map((field) => [field.id, field.value]));
  return {
    ...GRIPPER_COMMON_DEFAULTS,
    ...familyDefaults,
  };
}
