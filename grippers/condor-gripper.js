import { jawNailBottomGripperFamily } from "./jaw-nail-bottom.js";

const FIELD_OVERRIDES = {
  "toolWidth": 600,
  "toolDepth": 400,
  "toolFrameHeight": 30,
  "toolContactZ": 300,
  "gripperLength": 400,
  "gripperOverhang": 7,
  "gripMin": 169,
  "gripMax": 434,
  "gripOpen": 449,
  "gripClose": 250,
  "vacuumPadLength": 320,
  "vacuumPadWidth": 180,
  "bottomNailLength": 45,
  "bottomNailOffsetY": 0,
  "bottomNailThickness": 8,
  "supportLedge": 18
};

export const CondorGripperGripperFamily = {
  ...jawNailBottomGripperFamily,
  id: "condor-gripper",
  label: "Condor Gripper",
  description: "Condor Gripper generated from the editor.",
  panelId: "gripperCondorGripperPanel",
  panelTitle: "Condor Gripper geometry",
  fields: (jawNailBottomGripperFamily.fields || []).map((field) => ({
    ...field,
    value: Object.prototype.hasOwnProperty.call(FIELD_OVERRIDES, field.id) ? FIELD_OVERRIDES[field.id] : field.value,
  })),
  buildSummary(config, round) {
    return jawNailBottomGripperFamily.buildSummary(config, round);
  },
  addTool3D(args) {
    return jawNailBottomGripperFamily.addTool3D(args);
  },
};
