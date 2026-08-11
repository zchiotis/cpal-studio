import math

def to_bounded_int(value, fallback=0):
    try:
        return int(math.floor(float(value)))
    except (TypeError, ValueError):
        return fallback



def normalize_string(value, max_length=80):
    return str(value or "").strip()[:max_length]



def normalize_date_string(value):
    text = str(value or "").strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        return text
    return ""



def build_basic_label_metadata(source=None, context=None):
    source = source or {}
    context = context or {}
    recipe = context.get("recipe") if isinstance(context.get("recipe"), dict) else {}
    recipe_id = normalize_string(recipe.get("id"), 64)
    metadata = {
        "barcodePayload": normalize_string(source.get("barcodePayload"), 240),
        "palletId": normalize_string(source.get("palletId"), 64),
        "gtin": normalize_string(source.get("gtin"), 32),
        "lotCode": normalize_string(source.get("lotCode"), 64),
        "productionDate": normalize_date_string(source.get("productionDate")),
        "expiryDate": normalize_date_string(source.get("expiryDate")),
        "customerName": normalize_string(source.get("customerName"), 64),
        "labelTemplate": normalize_string(source.get("labelTemplate") or recipe.get("name"), 64),
        "netWeightKg": source.get("netWeightKg", 0),
    }
    try:
        metadata["netWeightKg"] = round(float(metadata["netWeightKg"]), 2)
    except (TypeError, ValueError):
        metadata["netWeightKg"] = 0
    if not metadata["barcodePayload"]:
        parts = [recipe_id, metadata["palletId"], metadata["gtin"], metadata["lotCode"]]
        metadata["barcodePayload"] = "|".join(part for part in parts if part)[:240]
    return metadata
