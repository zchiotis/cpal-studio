export const forksBottomGripperFamily = {
  id: "forks-bottom",
  label: "Forks At Bottom",
  description: "Bottom support forks with carton carry support.",
  panelId: "gripperForkPanel",
  panelTitle: "Bottom fork geometry",
  fields: [
    { id: "forkCount", label: "Fork count", type: "number", min: 1, step: 1, value: 3 },
    { id: "forkLength", label: "Fork length (mm)", type: "number", min: 20, step: 1, value: 220 },
    { id: "forkWidth", label: "Fork width (mm)", type: "number", min: 10, step: 1, value: 35 },
    { id: "forkSpacing", label: "Fork spacing (mm)", type: "number", min: 0, step: 1, value: 120 },
  ],
  buildSummary(config, round) {
    return [
      { label: "Fork count", value: `${config.forkCount}` },
      { label: "Fork length", value: `${round(config.forkLength)} mm` },
      { label: "Fork pitch", value: `${round(config.forkSpacing)} mm` },
    ];
  },
  addTool3D({ THREE, root, accentMaterial, config }) {
    const count = Math.max(1, config.forkCount);
    const startX = -((count - 1) * config.forkSpacing) / 2;
    for (let index = 0; index < count; index += 1) {
      const fork = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(12, config.forkWidth), 14, Math.max(40, config.forkLength)),
        accentMaterial.clone(),
      );
      fork.position.set(
        startX + index * config.forkSpacing,
        -(config.toolFrameHeight / 2 + config.toolContactZ - 10),
        config.forkLength * 0.1,
      );
      root.add(fork);
    }
  },
};
