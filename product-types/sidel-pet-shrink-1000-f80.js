const sidelPetShrink1000F80 = {
  id: "sidel-pet-shrink-1000-f80",
  label: "Sidel PET shrink package 1000ml (3x6, F80)",
  shape: "cylindrical-shrink",
  diameterMm: 80,
  defaultLength: 480,
  defaultWidth: 240,
  defaultHeight: 280,
  renderProfile: {
    kind: "shrink-bottle-bundle",
    rows: 3,
    columns: 6,
    bottleDiameterMm: 80,
    bottleHeightMm: 270,
    wrapOpacity: 0.18,
  },
};

export default sidelPetShrink1000F80;
