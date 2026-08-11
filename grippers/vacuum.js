export const vacuumGripperFamily = {
  id: "vacuum",
  label: "Vacuum",
  description: "Top pick with pad array or frame suction.",
  panelId: "gripperVacuumPanel",
  panelTitle: "Vacuum geometry",
  fields: [
    { id: "vacuumPadRows", label: "Pad rows", type: "number", min: 1, step: 1, value: 2 },
    { id: "vacuumPadCols", label: "Pad columns", type: "number", min: 1, step: 1, value: 3 },
    { id: "vacuumPadSpacingX", label: "Pad spacing X (mm)", type: "number", min: 0, step: 1, value: 140 },
    { id: "vacuumPadSpacingY", label: "Pad spacing Y (mm)", type: "number", min: 0, step: 1, value: 90 },
  ],
  buildSummary(config, round) {
    return [
      { label: "Pad matrix", value: `${config.vacuumPadRows} x ${config.vacuumPadCols}` },
      { label: "Pad pitch", value: `${round(config.vacuumPadSpacingX)} x ${round(config.vacuumPadSpacingY)} mm` },
    ];
  },
  addTool3D({ THREE, root, accentMaterial, config }) {
    const cols = Math.max(1, config.vacuumPadCols);
    const rows = Math.max(1, config.vacuumPadRows);
    const startX = -((cols - 1) * config.vacuumPadSpacingX) / 2;
    const startZ = -((rows - 1) * config.vacuumPadSpacingY) / 2;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(24, 24, 18, 20), accentMaterial.clone());
        pad.rotation.x = Math.PI / 2;
        pad.position.set(
          startX + col * config.vacuumPadSpacingX,
          -(config.toolFrameHeight / 2 + config.toolContactZ - 10),
          startZ + row * config.vacuumPadSpacingY,
        );
        root.add(pad);
      }
    }
  },
};
