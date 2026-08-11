import { sideJawGripperFamily } from "./side-jaw.js";

export const jawNailBottomGripperFamily = {
  id: "jaw-nail-bottom",
  label: "Jaw + Bottom Nail",
  description: "Side grip with lower nail or ledge support.",
  panelId: "gripperNailPanel",
  panelTitle: "Jaw + bottom nail support",
  fields: [
    { id: "bottomNailLength", label: "Nail length (mm)", type: "number", min: 0, step: 1, value: 45 },
    { id: "bottomNailOffsetY", label: "Nail offset Y (mm)", type: "number", step: 1, value: 0 },
    { id: "bottomNailThickness", label: "Nail thickness (mm)", type: "number", min: 0, step: 1, value: 8 },
    { id: "supportLedge", label: "Support ledge (mm)", type: "number", min: 0, step: 1, value: 18 },
  ],
  buildSummary(config, round) {
    return [
      { label: "Bottom nail", value: `${round(config.bottomNailLength)} mm x ${round(config.bottomNailThickness)} mm` },
      { label: "Nail offset", value: `${round(config.bottomNailOffsetY)} mm` },
      { label: "Support ledge", value: `${round(config.supportLedge)} mm` },
    ];
  },
  addTool3D({ THREE, root, accentMaterial, supportMaterial, config }) {
    sideJawGripperFamily.addTool3D({ THREE, root, accentMaterial, supportMaterial, config });
    const nail = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(16, config.bottomNailLength), Math.max(4, config.bottomNailThickness), Math.max(20, config.toolDepth * 0.5)),
      supportMaterial.clone(),
    );
    nail.position.set(
      0,
      -(config.toolFrameHeight / 2 + config.toolContactZ - config.supportLedge),
      config.bottomNailOffsetY,
    );
    root.add(nail);
  },
};
