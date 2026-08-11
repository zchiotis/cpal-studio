export const sideJawGripperFamily = {
  id: "side-jaw",
  label: "Side Jaw",
  description: "Symmetric side clamp with beam-guided pickup.",
  panelId: "gripperSideJawPanel",
  panelTitle: "Side jaw geometry",
  fields: [
    { id: "jawDepth", label: "Jaw depth (mm)", type: "number", min: 10, step: 1, value: 90 },
    { id: "jawHeight", label: "Jaw height (mm)", type: "number", min: 10, step: 1, value: 140 },
    { id: "jawPadWidth", label: "Jaw pad width (mm)", type: "number", min: 10, step: 1, value: 40 },
    { id: "jawInset", label: "Jaw inset (mm)", type: "number", min: 0, step: 1, value: 12 },
  ],
  buildSummary(config, round) {
    return [
      { label: "Jaw depth", value: `${round(config.jawDepth)} mm` },
      { label: "Jaw height", value: `${round(config.jawHeight)} mm` },
      { label: "Jaw inset", value: `${round(config.jawInset)} mm` },
    ];
  },
  addTool3D({ THREE, root, accentMaterial, supportMaterial, config }) {
    const jawHeight = Math.max(40, config.jawHeight);
    const jawPadWidth = Math.max(10, config.jawPadWidth);
    const jawDepth = Math.max(20, config.jawDepth);
    const inset = config.jawInset;
    const gap = Math.max(config.gripClose, 60);

    const leftPad = new THREE.Mesh(new THREE.BoxGeometry(jawPadWidth, jawHeight, config.toolDepth * 0.7), accentMaterial.clone());
    leftPad.position.set(-(gap / 2 + inset + jawPadWidth / 2), -(config.toolFrameHeight / 2 + config.toolContactZ - jawHeight / 2), 0);
    root.add(leftPad);

    const rightPad = leftPad.clone();
    rightPad.position.x *= -1;
    root.add(rightPad);

    const leftArm = new THREE.Mesh(new THREE.BoxGeometry(jawDepth, jawHeight * 0.7, config.toolDepth * 0.28), supportMaterial.clone());
    leftArm.position.set(-(gap / 2 + inset + jawPadWidth + jawDepth / 2), leftPad.position.y, 0);
    root.add(leftArm);

    const rightArm = leftArm.clone();
    rightArm.position.x *= -1;
    root.add(rightArm);
  },
};
