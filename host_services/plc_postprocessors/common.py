from ..label_engines.basic_pallet_metadata import build_basic_label_metadata, normalize_string, to_bounded_int
from ..robot_postprocessors.common import to_program_safe_name


def plc_profile_for_vendor(vendor):
    vendor = str(vendor or "siemens").strip().lower()
    profiles = {
        "siemens": {"postProcessor": "siemens-scl", "port": 4840},
        "omron": {"postProcessor": "opcua-node-map", "port": 4840},
        "beckhoff": {"postProcessor": "opcua-node-map", "port": 4840},
        "allen-bradley": {"postProcessor": "ethernetip-tag-map", "port": 44818},
        "schneider": {"postProcessor": "modbus-register-map", "port": 502},
        "generic": {"postProcessor": "json-generic", "port": 4840},
    }
    return profiles.get(vendor, {"postProcessor": "json-generic", "port": 4840})


def get_resource_ordinal(resources, selected_name):
    if not isinstance(resources, list):
        return 0
    for index, resource in enumerate(resources):
        if isinstance(resource, dict) and resource.get("name") == selected_name:
            return index + 1
    return 0


def build_interlayer_array(config):
    source = config.get("interlayerSelections") if isinstance(config.get("interlayerSelections"), list) else []
    return [bool(source[index]) if index < len(source) else False for index in range(31)]


def derive_max_rows(placements, fallback=0):
    row_ids = []
    if isinstance(placements, list):
        for placement in placements:
            if not isinstance(placement, dict):
                continue
            value = placement.get("manualRowId", placement.get("rowId"))
            row_id = to_bounded_int(value, 0)
            if row_id > 0:
                row_ids.append(row_id)
    return max(row_ids) if row_ids else max(0, to_bounded_int(fallback, 0))


def quote_scl_string(value, max_length=80):
    return "'" + str(value or "").replace("'", "''")[:max_length] + "'"


def build_write(node_id, value_type, value, label):
    return {"nodeId": node_id, "type": value_type, "value": value, "label": label}
