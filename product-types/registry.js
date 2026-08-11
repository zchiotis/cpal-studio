import cartonProductType from "./carton.js";
import sidelPetShrink500F65 from "./sidel-pet-shrink-500-f65.js";
import sidelPetShrink1000F80 from "./sidel-pet-shrink-1000-f80.js";

const PRODUCT_TYPES = [
  cartonProductType,
  sidelPetShrink500F65,
  sidelPetShrink1000F80,
];

export function getAllProductTypes() {
  return PRODUCT_TYPES.map((entry) => ({
    ...entry,
    renderProfile: entry.renderProfile ? { ...entry.renderProfile } : undefined,
  }));
}

export function getProductTypeById(productTypeId) {
  return getAllProductTypes().find((entry) => entry.id === productTypeId) || getAllProductTypes()[0];
}
