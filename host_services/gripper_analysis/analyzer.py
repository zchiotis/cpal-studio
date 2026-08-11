import base64
import json
import math
import struct
import uuid

GLTF_COMPONENT_SIZES = {
    5120: 1,
    5121: 1,
    5122: 2,
    5123: 2,
    5125: 4,
    5126: 4,
}

GLTF_TYPE_COMPONENTS = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
    "MAT2": 4,
    "MAT3": 9,
    "MAT4": 16,
}
def slugify(value):
    text = str(value or "").strip().lower()
    pieces = []
    last_dash = False
    for char in text:
        if char.isalnum():
            pieces.append(char)
            last_dash = False
        elif not last_dash:
            pieces.append("-")
            last_dash = True
    slug = "".join(pieces).strip("-")
    return slug[:64] or "gripper"



def glb_parse(glb_bytes):
    if len(glb_bytes) < 20:
        raise ValueError("GLB file is too small.")
    magic, version, total_length = struct.unpack_from("<III", glb_bytes, 0)
    if magic != 0x46546C67:
        raise ValueError("Invalid GLB header.")
    if version != 2:
        raise ValueError("Only GLB version 2 is supported.")
    if total_length > len(glb_bytes):
        raise ValueError("Invalid GLB length.")
    offset = 12
    json_chunk = None
    bin_chunk = b""
    while offset + 8 <= total_length:
        chunk_length, chunk_type = struct.unpack_from("<II", glb_bytes, offset)
        offset += 8
        chunk = glb_bytes[offset : offset + chunk_length]
        offset += chunk_length
        if chunk_type == 0x4E4F534A:
            json_chunk = json.loads(chunk.decode("utf-8"))
        elif chunk_type == 0x004E4942:
            bin_chunk = bytes(chunk)
    if json_chunk is None:
        raise ValueError("GLB has no JSON chunk.")
    return json_chunk, bin_chunk



def mat4_identity():
    return [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]



def mat4_multiply(a, b):
    result = [[0.0, 0.0, 0.0, 0.0] for _ in range(4)]
    for row in range(4):
        for col in range(4):
            result[row][col] = sum(a[row][k] * b[k][col] for k in range(4))
    return result



def mat4_from_translation_rotation_scale(translation, rotation, scale):
    tx, ty, tz = translation
    x, y, z, w = rotation
    sx, sy, sz = scale
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    return [
        [(1 - 2 * (yy + zz)) * sx, (2 * (xy - wz)) * sy, (2 * (xz + wy)) * sz, tx],
        [(2 * (xy + wz)) * sx, (1 - 2 * (xx + zz)) * sy, (2 * (yz - wx)) * sz, ty],
        [(2 * (xz - wy)) * sx, (2 * (yz + wx)) * sy, (1 - 2 * (xx + yy)) * sz, tz],
        [0.0, 0.0, 0.0, 1.0],
    ]



def mat4_transform_point(matrix, point):
    x, y, z = point
    return (
        matrix[0][0] * x + matrix[0][1] * y + matrix[0][2] * z + matrix[0][3],
        matrix[1][0] * x + matrix[1][1] * y + matrix[1][2] * z + matrix[1][3],
        matrix[2][0] * x + matrix[2][1] * y + matrix[2][2] * z + matrix[2][3],
    )



def bounds_from_points(points):
    if not points:
        return None
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    zs = [point[2] for point in points]
    return {
        "min": (min(xs), min(ys), min(zs)),
        "max": (max(xs), max(ys), max(zs)),
    }



def bounds_union(bounds_list):
    valid = [bounds for bounds in bounds_list if bounds]
    if not valid:
        return None
    mins = [bounds["min"] for bounds in valid]
    maxs = [bounds["max"] for bounds in valid]
    return {
        "min": (
            min(value[0] for value in mins),
            min(value[1] for value in mins),
            min(value[2] for value in mins),
        ),
        "max": (
            max(value[0] for value in maxs),
            max(value[1] for value in maxs),
            max(value[2] for value in maxs),
        ),
    }



def bounds_size(bounds):
    if not bounds:
        return None
    return (
        bounds["max"][0] - bounds["min"][0],
        bounds["max"][1] - bounds["min"][1],
        bounds["max"][2] - bounds["min"][2],
    )



def bounds_corners(bounds):
    if not bounds:
        return []
    min_x, min_y, min_z = bounds["min"]
    max_x, max_y, max_z = bounds["max"]
    return [
        (x, y, z)
        for x in (min_x, max_x)
        for y in (min_y, max_y)
        for z in (min_z, max_z)
    ]



def normalize_name(value):
    return str(value or "").strip().lower()



def name_matches(name, patterns):
    return any(pattern in name for pattern in patterns)



def unique_strings(values):
    seen = set()
    items = []
    for value in values or []:
        candidate = str(value or "").strip()
        if candidate and candidate not in seen:
            seen.add(candidate)
            items.append(candidate)
    return items



def accessor_vec3_bounds(gltf, bin_chunk, accessor_index):
    accessors = gltf.get("accessors") or []
    buffer_views = gltf.get("bufferViews") or []
    if accessor_index is None or accessor_index >= len(accessors):
        return None
    accessor = accessors[accessor_index]
    if accessor.get("type") != "VEC3":
        return None
    if accessor.get("min") and accessor.get("max"):
        return {
            "min": tuple(float(value) for value in accessor.get("min", [0, 0, 0])[:3]),
            "max": tuple(float(value) for value in accessor.get("max", [0, 0, 0])[:3]),
        }
    buffer_view_index = accessor.get("bufferView")
    if buffer_view_index is None or buffer_view_index >= len(buffer_views):
        return None
    component_type = accessor.get("componentType")
    if component_type != 5126:
        return None
    component_size = GLTF_COMPONENT_SIZES.get(component_type)
    component_count = GLTF_TYPE_COMPONENTS.get(accessor.get("type") or "")
    if not component_size or component_count != 3:
        return None
    buffer_view = buffer_views[buffer_view_index]
    start = int(buffer_view.get("byteOffset", 0)) + int(accessor.get("byteOffset", 0))
    stride = int(buffer_view.get("byteStride", component_size * component_count)) or (component_size * component_count)
    count = int(accessor.get("count", 0))
    min_values = [math.inf, math.inf, math.inf]
    max_values = [-math.inf, -math.inf, -math.inf]
    for index in range(count):
        offset = start + index * stride
        values = struct.unpack_from("<fff", bin_chunk, offset)
        for axis in range(3):
            min_values[axis] = min(min_values[axis], values[axis])
            max_values[axis] = max(max_values[axis], values[axis])
    if any(math.isinf(value) for value in min_values + max_values):
        return None
    return {
        "min": tuple(min_values),
        "max": tuple(max_values),
    }



def node_local_matrix(node):
    matrix_values = node.get("matrix")
    if isinstance(matrix_values, list) and len(matrix_values) == 16:
        return [
            [float(matrix_values[0]), float(matrix_values[4]), float(matrix_values[8]), float(matrix_values[12])],
            [float(matrix_values[1]), float(matrix_values[5]), float(matrix_values[9]), float(matrix_values[13])],
            [float(matrix_values[2]), float(matrix_values[6]), float(matrix_values[10]), float(matrix_values[14])],
            [float(matrix_values[3]), float(matrix_values[7]), float(matrix_values[11]), float(matrix_values[15])],
        ]
    translation = [float(value) for value in node.get("translation", [0, 0, 0])]
    rotation = [float(value) for value in node.get("rotation", [0, 0, 0, 1])]
    scale = [float(value) for value in node.get("scale", [1, 1, 1])]
    return mat4_from_translation_rotation_scale(translation, rotation, scale)



def mesh_world_bounds(gltf, bin_chunk, mesh_index, world_matrix):
    meshes = gltf.get("meshes") or []
    if mesh_index is None or mesh_index >= len(meshes):
        return None
    mesh = meshes[mesh_index]
    primitive_bounds = []
    for primitive in mesh.get("primitives", []):
        attributes = primitive.get("attributes") or {}
        position_accessor = attributes.get("POSITION")
        local_bounds = accessor_vec3_bounds(gltf, bin_chunk, position_accessor)
        if not local_bounds:
            continue
        transformed = [mat4_transform_point(world_matrix, corner) for corner in bounds_corners(local_bounds)]
        primitive_bounds.append(bounds_from_points(transformed))
    return bounds_union(primitive_bounds)



def analyze_glb_bytes(glb_bytes, descriptor=None):
    descriptor = descriptor or {}
    gltf, bin_chunk = glb_parse(glb_bytes)
    nodes = gltf.get("nodes") or []
    scenes = gltf.get("scenes") or []
    default_scene_index = int(gltf.get("scene", 0)) if scenes else 0
    scene_roots = scenes[default_scene_index].get("nodes", []) if scenes else list(range(len(nodes)))
    children_map = {index: node.get("children", []) for index, node in enumerate(nodes)}
    world_matrices = {}

    def visit(node_index, parent_matrix):
        local_matrix = node_local_matrix(nodes[node_index])
        world_matrix = mat4_multiply(parent_matrix, local_matrix)
        world_matrices[node_index] = world_matrix
        for child_index in children_map.get(node_index, []):
            visit(child_index, world_matrix)

    for root_index in scene_roots:
        if 0 <= root_index < len(nodes):
            visit(root_index, mat4_identity())

    named_nodes = []
    mesh_bounds_map = {}
    for index, node in enumerate(nodes):
        name = str(node.get("name") or "").strip()
        if not name:
            continue
        mesh_bounds = mesh_world_bounds(gltf, bin_chunk, node.get("mesh"), world_matrices.get(index, mat4_identity()))
        mesh_bounds_map[index] = mesh_bounds
        named_nodes.append({
            "index": index,
            "name": name,
            "normalized_name": normalize_name(name),
            "bounds": mesh_bounds,
        })

    def descendant_bounds(node_index):
        direct = [mesh_bounds_map.get(node_index)]
        for child_index in children_map.get(node_index, []):
            direct.append(descendant_bounds(child_index))
        return bounds_union(direct)

    for entry in named_nodes:
        entry["bounds"] = descendant_bounds(entry["index"])

    all_bounds = bounds_union([entry["bounds"] for entry in named_nodes])
    if not all_bounds:
        raise ValueError("Could not infer geometry from GLB.")

    def find_first(patterns):
        for entry in named_nodes:
            if name_matches(entry["normalized_name"], patterns):
                return entry["name"]
        return ""

    def find_many(patterns):
        return unique_strings(entry["name"] for entry in named_nodes if name_matches(entry["normalized_name"], patterns))

    family = str(descriptor.get("family") or "").strip()
    if not family:
        normalized_names = [entry["normalized_name"] for entry in named_nodes]
        if any("fork" in name for name in normalized_names):
            family = "forks-bottom"
        elif any(any(token in name for token in ("jaw", "grip", "clamp")) for name in normalized_names):
            family = "side-jaw"
        elif any(any(token in name for token in ("vac", "suction", "zpt", "cup", "pad")) for name in normalized_names):
            family = "vacuum"
        else:
            family = "condor-gripper"

    existing_semantics = descriptor.get("semantics") if isinstance(descriptor.get("semantics"), dict) else {}
    frame_node = str(existing_semantics.get("frameNode") or "").strip() or find_first(["frame", "gripper frame", "tool frame", "base"])
    tcp_node = str(existing_semantics.get("tcpNode") or "").strip() or find_first(["tool center point", "tcp", "tool_center_point", "tool-center-point"])
    fork_nodes = unique_strings(existing_semantics.get("forkNodes") or find_many(["fork"]))
    support_nodes = unique_strings(existing_semantics.get("supportNodes") or find_many(["back rest", "backrest", "support", "rest", "stop"]))
    suction_nodes = unique_strings(existing_semantics.get("suctionNodes") or find_many(["zpt", "vac", "suction", "cup", "pad"]))
    moving_candidates = [
        name
        for name in find_many(["carriage", "axle", "slide", "actuator", "cylinder", "mgpm", "jaw", "motor"])
        if name not in fork_nodes and name not in support_nodes and name != frame_node and name != tcp_node
    ]
    contact_mode = str(existing_semantics.get("contactMode") or "").strip()
    if not contact_mode:
        if fork_nodes:
            contact_mode = "fork-support"
        elif suction_nodes:
            contact_mode = "vacuum-top"
        elif family == "side-jaw":
            contact_mode = "side-clamp"
        else:
            contact_mode = "bottom-support"
    attach_direction = str(existing_semantics.get("attachDirection") or "").strip() or ("+x" if fork_nodes else "")
    moving_groups = existing_semantics.get("movingGroups") if isinstance(existing_semantics.get("movingGroups"), list) and existing_semantics.get("movingGroups") else [
        {
            "node": name,
            "groupId": "carriage-main" if any(token in normalize_name(name) for token in ("carriage", "axle", "slide")) else f"group-{slugify(name)}",
            "role": "carriage-assembly" if any(token in normalize_name(name) for token in ("carriage", "axle", "slide")) else "moving-part",
            "axis": "y",
        }
        for name in moving_candidates
    ]
    contact_nodes = unique_strings(existing_semantics.get("contactNodes") or (suction_nodes if contact_mode == "vacuum-top" else fork_nodes or support_nodes))

    def find_bounds_for_names(names):
        indexed = {entry["name"]: entry["bounds"] for entry in named_nodes}
        return bounds_union([indexed.get(name) for name in names])

    overall_size = bounds_size(all_bounds)
    fork_bounds = find_bounds_for_names(fork_nodes)
    fork_size = bounds_size(fork_bounds)
    transfer = existing_semantics.get("transfer") if isinstance(existing_semantics.get("transfer"), dict) else {}
    inferred_transfer = {
        "usableWidthMm": int(round(float(transfer.get("usableWidthMm", fork_size[0] if fork_size else overall_size[0] * 0.9)))),
        "usableDepthMm": int(round(float(transfer.get("usableDepthMm", fork_size[2] if fork_size else overall_size[2] * 0.8)))),
        "usableHeightMm": int(round(float(transfer.get("usableHeightMm", overall_size[1] * 0.8)))),
        "payloadOffsetZMm": float(transfer.get("payloadOffsetZMm", 0)),
        "pickIngressDirection": str(transfer.get("pickIngressDirection") or attach_direction or "").strip(),
        "placeEgressDirection": str(transfer.get("placeEgressDirection") or attach_direction or "").strip(),
        "supportReference": str(transfer.get("supportReference") or ("forks" if fork_nodes else "bottom-plane")).strip(),
        "stopReference": str(transfer.get("stopReference") or ("backrest" if support_nodes else "none")).strip(),
        "pickOrientationMode": str(transfer.get("pickOrientationMode") or "align-ingress").strip(),
        "placeOrientationMode": str(transfer.get("placeOrientationMode") or "inherit-pick").strip(),
        "placeMotionMode": str(transfer.get("placeMotionMode") or "translate-place-withdraw").strip(),
    }

    return {
        "kind": "cpal-gripper-asset",
        "version": 1,
        "id": str(descriptor.get("id") or slugify(descriptor.get("label") or descriptor.get("modelFile") or f"gripper-{family}") or f"gripper-{uuid.uuid4().hex[:8]}"),
        "label": str(descriptor.get("label") or descriptor.get("name") or descriptor.get("id") or "Imported Gripper"),
        "family": family,
        "engine": str(descriptor.get("engine") or family),
        "description": str(descriptor.get("description") or "Auto-generated from GLB import analysis."),
        "modelFile": str(descriptor.get("modelFile") or ""),
        "toolCenterPoint": descriptor.get("toolCenterPoint") if isinstance(descriptor.get("toolCenterPoint"), list) else [0, 0, 0],
        "geometry": {
            **(descriptor.get("geometry") if isinstance(descriptor.get("geometry"), dict) else {}),
            "overallWidthMm": round(overall_size[0], 2),
            "overallHeightMm": round(overall_size[1], 2),
            "overallDepthMm": round(overall_size[2], 2),
            "source": "host-glb-auto",
        },
        "semantics": {
            **existing_semantics,
            "frameNode": frame_node,
            "tcpNode": tcp_node,
            "contactMode": contact_mode,
            "attachDirection": attach_direction,
            "forkNodes": fork_nodes,
            "supportNodes": support_nodes,
            "suctionNodes": suction_nodes,
            "contactNodes": contact_nodes,
            "movingGroups": moving_groups,
            "transfer": inferred_transfer,
        },
        "constraints": {
            **(descriptor.get("constraints") if isinstance(descriptor.get("constraints"), dict) else {}),
            "supportsBottom": bool(fork_nodes or support_nodes),
            "supportsVacuum": bool(suction_nodes),
        },
        "analysis": {
            "namedNodeCount": len(named_nodes),
            "source": "host-glb-auto",
            "candidates": {
                "frameNode": frame_node,
                "tcpNode": tcp_node,
                "contactNodes": contact_nodes,
            },
        },
    }



def analyze_gripper_asset(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid gripper analyze payload.")
    glb_base64 = str(payload.get("glbBase64") or "").strip()
    if not glb_base64:
        raise ValueError("Missing GLB payload.")
    try:
        glb_bytes = base64.b64decode(glb_base64)
    except Exception as error:
        raise ValueError("Invalid GLB base64 payload.") from error
    descriptor = payload.get("descriptor") if isinstance(payload.get("descriptor"), dict) else {}
    if payload.get("fileName") and not descriptor.get("modelFile"):
        descriptor = {**descriptor, "modelFile": str(payload.get("fileName"))}
    result = analyze_glb_bytes(glb_bytes, descriptor)
    return {
        "ok": True,
        "asset": result,
    }
