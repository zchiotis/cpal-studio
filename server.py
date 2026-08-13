from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import socket
import threading
import time
import uuid
from urllib.parse import parse_qs, unquote, urlparse

try:
    from asyncua import ua
    from asyncua.sync import Client as OpcUaClient
except ImportError:
    ua = None
    OpcUaClient = None

from host_services.gripper_analysis.registry import analyze_gripper_asset as host_analyze_gripper_asset
from host_services.grippers.registry import (
    evaluate_gripper_transfer as host_evaluate_gripper_transfer,
    get_gripper_catalog as host_get_gripper_catalog,
    resolve_gripper_asset as host_resolve_gripper_asset,
    sanitize_gripper_asset_semantic_overrides as host_sanitize_gripper_asset_semantic_overrides,
)
from host_services.pattern_engines.registry import build_pattern_candidates_host as host_build_pattern_candidates
from host_services.recipe_planning.registry import build_recipe_plan_host as host_build_recipe_plan
from host_services.runtime_builders.registry import build_runtime_packages as host_build_runtime_packages

ROOT = Path(__file__).resolve().parent
SETTINGS_PATH = ROOT / "settings.json"
RECIPES_PATH = ROOT / "recipes.json"
RECIPES_DIR = ROOT / "recipes"
GRIPPERS_DIR = ROOT / "grippers"
CUSTOM_GRIPPER_FAMILIES_DIR = GRIPPERS_DIR / "families"
HOST = os.environ.get("CPAL_HOST", "127.0.0.1")
PORT = int(os.environ.get("CPAL_PORT", "58473"))
ROBOT_SEND_SESSIONS = {}
ROBOT_SEND_SESSIONS_LOCK = threading.Lock()
ROBOT_SEND_SESSION_TTL_SECONDS = 60 * 60
ROBOT_SEND_SESSION_LIMIT = 100
ROBOT_SEND_TRANSCRIPT_LIMIT = 256 * 1024
JSON_WRITE_LOCK = threading.Lock()
MAX_REQUEST_BYTES = 32 * 1024 * 1024

STATIC_ROOT_FILES = {
    "/index.html",
    "/app.js",
    "/host-api.js",
    "/styles.css",
    "/condor_logo.png",
}
STATIC_DIRECTORY_EXTENSIONS = {
    "/grippers/": {".js", ".json", ".glb"},
    "/product-types/": {".js"},
}

GRIPPER_BASE_FAMILIES = {"vacuum", "side-jaw", "forks-bottom", "jaw-nail-bottom"}

def read_json(path, fallback):
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return fallback
    return fallback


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


def is_allowed_static_path(url_path):
    decoded_path = unquote(url_path)
    if decoded_path in STATIC_ROOT_FILES:
        return True
    for prefix, extensions in STATIC_DIRECTORY_EXTENSIONS.items():
        if not decoded_path.startswith(prefix) or Path(decoded_path).suffix.lower() not in extensions:
            continue
        static_root = (ROOT / prefix.strip("/")).resolve()
        target = (ROOT / decoded_path.lstrip("/")).resolve()
        return target == static_root or static_root in target.parents
    return False


def write_json(path, data):
    ensure_directory(path.parent)
    temporary_path = path.with_suffix(f"{path.suffix}.{uuid.uuid4().hex}.tmp")
    payload = json.dumps(data, indent=2)
    with JSON_WRITE_LOCK:
        temporary_path.write_text(payload, encoding="utf-8")
        temporary_path.replace(path)


def ensure_directory(path):
    path.mkdir(parents=True, exist_ok=True)


def recipe_file_name(recipe_id):
    safe_id = "".join(char if str(char).isalnum() or char in ("-", "_") else "-" for char in str(recipe_id or "recipe"))
    while "--" in safe_id:
        safe_id = safe_id.replace("--", "-")
    safe_id = safe_id.strip("-_") or str(uuid.uuid4())
    return f"{safe_id}.json"


def normalize_recipe_record(recipe):
    if not isinstance(recipe, dict):
        return None
    recipe_id = str(recipe.get("id") or "").strip() or str(uuid.uuid4())
    normalized = {**recipe, "id": recipe_id}
    return normalized


def load_recipe_records_from_directory():
    if not RECIPES_DIR.exists():
        return []
    records = []
    for path in sorted(RECIPES_DIR.glob("*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            continue
        normalized = normalize_recipe_record(payload)
        if normalized:
            records.append(normalized)
    return records


def migrate_legacy_recipe_store():
    ensure_directory(RECIPES_DIR)
    legacy = read_json(RECIPES_PATH, {"recipes": []})
    migrated = []
    for recipe in legacy.get("recipes", []):
        normalized = normalize_recipe_record(recipe)
        if not normalized:
            continue
        target = RECIPES_DIR / recipe_file_name(normalized["id"])
        write_json(target, normalized)
        migrated.append(normalized)
    return migrated


def read_recipes_store():
    records = load_recipe_records_from_directory()
    if records:
        return {"recipes": records}
    if RECIPES_PATH.exists():
        migrated = migrate_legacy_recipe_store()
        return {"recipes": migrated}
    ensure_directory(RECIPES_DIR)
    return {"recipes": []}


def write_recipes_store(data):
    ensure_directory(RECIPES_DIR)
    recipes = []
    for recipe in data.get("recipes", []):
        normalized = normalize_recipe_record(recipe)
        if normalized:
            recipes.append(normalized)

    incoming_ids = {recipe["id"] for recipe in recipes}
    for path in RECIPES_DIR.glob("*.json"):
        recipe_id = path.stem
        if recipe_id not in incoming_ids:
            path.unlink(missing_ok=True)

    for recipe in recipes:
        target = RECIPES_DIR / recipe_file_name(recipe["id"])
        write_json(target, recipe)

    write_json(RECIPES_PATH, {"recipes": recipes})


def create_gripper_module(payload):
    if not isinstance(payload, dict):
        raise ValueError("Invalid gripper module payload.")

    base_family = str(payload.get("baseFamily") or "").strip()
    if base_family not in GRIPPER_BASE_FAMILIES:
        raise ValueError("Unsupported base gripper family.")

    label = str(payload.get("label") or "").strip()
    if not label:
        raise ValueError("Gripper family label is required.")

    family_id = slugify(payload.get("id") or label)
    profile = payload.get("profile") if isinstance(payload.get("profile"), dict) else {}
    settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}
    catalog = host_get_gripper_catalog()
    base_descriptor = next(
        (family for family in catalog.get("families", []) if family.get("id") == base_family),
        None,
    )
    if not base_descriptor:
        raise ValueError("Base gripper family is not available.")

    fields = []
    for field in base_descriptor.get("fields", []):
        field_id = field.get("id")
        fields.append({**field, "value": settings.get(field_id, field.get("value"))})

    descriptor = {
        "id": family_id,
        "baseFamily": base_family,
        "label": label[:80],
        "description": str(payload.get("description") or f"{label} generated from the editor.").strip()[:240],
        "panelId": f"gripper-{family_id}-panel",
        "panelTitle": f"{label[:64]} geometry",
        "fields": fields,
    }
    ensure_directory(CUSTOM_GRIPPER_FAMILIES_DIR)
    file_name = f"{family_id}.family.json"
    target = CUSTOM_GRIPPER_FAMILIES_DIR / file_name
    if target.exists():
        raise ValueError("A gripper family with this id already exists.")
    write_json(target, descriptor)
    return {"ok": True, "id": family_id, "file": f"families/{file_name}"}

def sanitize_telnet_text(data):
    if not data:
        return ""
    text = data.decode("utf-8", errors="replace")
    return "".join(char for char in text if char in "\r\n\t" or ord(char) >= 32)


def telnet_read_available(connection, duration=0.1, linger_after_data=0.03):
    chunks = []
    end_at = time.time() + duration
    while time.time() < end_at:
        try:
            chunk = connection.recv(8192)
            if not chunk:
                break
            chunks.append(chunk)
            if linger_after_data > 0:
                end_at = time.time() + linger_after_data
            else:
                break
        except socket.timeout:
            break
    return b"".join(chunks)


def telnet_send_line(connection, line):
    connection.sendall((line + "\r\n").encode("utf-8"))


class SessionTranscript(list):
    def __init__(self, log_fn=None, initial=None):
        super().__init__()
        self.log_fn = log_fn
        for line in initial or []:
            self.append(line)

    def append(self, item):
        if item:
            super().append(item)
            if self.log_fn:
                self.log_fn(item)


def create_robot_send_session():
    session_id = uuid.uuid4().hex
    with ROBOT_SEND_SESSIONS_LOCK:
        ROBOT_SEND_SESSIONS[session_id] = {
            "id": session_id,
            "status": "running",
            "transcript": "",
            "error": "",
            "created_at": time.time(),
            "updated_at": time.time(),
        }
        prune_robot_send_sessions_locked()
    return session_id


def append_robot_send_session(session_id, line):
    with ROBOT_SEND_SESSIONS_LOCK:
        session = ROBOT_SEND_SESSIONS.get(session_id)
        if not session:
            return
        current = session.get("transcript", "")
        transcript = f"{current}\n{line}".strip() if current else line
        session["transcript"] = transcript[-ROBOT_SEND_TRANSCRIPT_LIMIT:]
        session["updated_at"] = time.time()


def finalize_robot_send_session(session_id, status, error=""):
    with ROBOT_SEND_SESSIONS_LOCK:
        session = ROBOT_SEND_SESSIONS.get(session_id)
        if not session:
            return
        session["status"] = status
        session["error"] = error
        session["updated_at"] = time.time()


def get_robot_send_session(session_id):
    with ROBOT_SEND_SESSIONS_LOCK:
        prune_robot_send_sessions_locked()
        session = ROBOT_SEND_SESSIONS.get(session_id)
        return dict(session) if session else None


def prune_robot_send_sessions_locked():
    now = time.time()
    expired_ids = [
        session_id
        for session_id, session in ROBOT_SEND_SESSIONS.items()
        if now - float(session.get("updated_at") or session.get("created_at") or now) > ROBOT_SEND_SESSION_TTL_SECONDS
    ]
    for session_id in expired_ids:
        ROBOT_SEND_SESSIONS.pop(session_id, None)
    overflow = len(ROBOT_SEND_SESSIONS) - ROBOT_SEND_SESSION_LIMIT
    if overflow > 0:
        oldest = sorted(ROBOT_SEND_SESSIONS.values(), key=lambda session: float(session.get("updated_at") or 0))
        for session in oldest[:overflow]:
            ROBOT_SEND_SESSIONS.pop(session.get("id"), None)


def normalize_terminal_text(value):
    return " ".join(str(value or "").lower().split())


def close_robot_connection(connection):
    try:
        connection.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    try:
        connection.close()
    except OSError:
        pass


def run_telnet_command(connection, transcript, command_spec):
    command = str(command_spec.get("send") or "").strip()
    if not command:
        return ""
    transcript.append(f">> {command}")
    telnet_send_line(connection, command)
    response = telnet_read_available(connection, float(command_spec.get("readWindow") or 0.15))
    response_text = sanitize_telnet_text(response)
    if response_text.strip():
        transcript.append(response_text.strip())
    return response_text


def run_telnet_command_sequence(connection, transcript, commands):
    combined_text = ""
    for command_spec in commands or []:
        combined_text += run_telnet_command(connection, transcript, command_spec)
    return combined_text


def wait_for_telnet_marker(connection, transcript, marker, timeout=10.0, read_window=0.1):
    text_stream = ""
    deadline = time.time() + timeout
    while time.time() < deadline:
        chunk = telnet_read_available(connection, read_window)
        if chunk:
            text_piece = sanitize_telnet_text(chunk)
            if text_piece.strip():
                transcript.append(text_piece.strip())
            text_stream += text_piece
            if marker in text_stream:
                return text_stream
            deadline = time.time() + min(timeout, 2.0)
    raise OSError(f"Timed out waiting for telnet marker: {marker}")


def kawasaki_frame(code, payload=b""):
    if isinstance(code, str):
        code = code.encode("ascii")
    return b"\x02" + code + b"    0" + payload + b"\x17"


def chunk_bytes(data, size):
    return [data[index:index + size] for index in range(0, len(data), size)] or [b""]


def kawasaki_send_recipe(connection, file_name, recipe_payload, transcript, session_config=None):
    telnet_payload = recipe_payload.replace("\r\n", "\n").replace("\n", "\r\n").encode("utf-8")
    session_config = session_config or {}
    chunk_size = int(session_config.get("chunkSize") or 512)
    data_chunks = chunk_bytes(telnet_payload, chunk_size)
    login_command = str(session_config.get("loginCommand") or "as")
    ready_marker = str(session_config.get("readyMarker") or ">")
    load_command = str(session_config.get("loadCommand") or f"load {file_name}")
    load_success_marker = str(session_config.get("loadSuccessMarker") or "File load completed. (0 errors)")
    pre_load_commands = session_config.get("preLoadCommands") or []
    post_load_commands = session_config.get("postLoadCommands") or []

    transcript.append("Kawasaki framed upload mode enabled.")
    transcript.append(f">> {login_command}")
    telnet_send_line(connection, login_command)
    text_stream = wait_for_telnet_marker(connection, transcript, ready_marker, timeout=10.0)
    run_telnet_command_sequence(connection, transcript, pre_load_commands)
    transcript.append(f">> {load_command}")
    telnet_send_line(connection, load_command)

    raw_stream = b""
    text_stream = ""
    continue_answers = 0
    a_requests_handled = 0
    c_requests_handled = 0
    c_frames_sent = 0
    eof_sent = False
    e_requests_handled = 0
    success = False
    upload_progress_logged = set()

    transcript.append(f"Kawasaki upload started: {len(data_chunks)} data chunks of up to {chunk_size} bytes.")

    deadline = time.time() + 30.0
    while time.time() < deadline:
        chunk = telnet_read_available(connection, 0.1)
        if chunk:
            raw_stream += chunk
            text_piece = sanitize_telnet_text(chunk)
            if text_piece.strip():
                transcript.append(text_piece.strip())
            text_stream += sanitize_telnet_text(chunk)
            deadline = time.time() + 2.0

        a_requests_seen = raw_stream.count(b"\x05\x02A")
        while a_requests_handled < a_requests_seen:
            connection.sendall(kawasaki_frame("A"))
            a_requests_handled += 1

        prompt_count = text_stream.count("Go on loading ?")
        while continue_answers < prompt_count:
            connection.sendall(b"9\r\n")
            continue_answers += 1

        c_requests_seen = raw_stream.count(b"\x05\x02C\x17")
        while c_requests_handled < c_requests_seen:
            if c_frames_sent < len(data_chunks):
                payload_chunk = data_chunks[c_frames_sent]
                connection.sendall(kawasaki_frame("C", payload_chunk))
                c_frames_sent += 1
                progress_markers = {
                    1,
                    len(data_chunks),
                    max(1, len(data_chunks) // 4),
                    max(1, len(data_chunks) // 2),
                    max(1, (3 * len(data_chunks)) // 4),
                }
                if c_frames_sent in progress_markers and c_frames_sent not in upload_progress_logged:
                    upload_progress_logged.add(c_frames_sent)
                    transcript.append(
                        f"Upload progress: chunk {c_frames_sent}/{len(data_chunks)} ({len(payload_chunk)} bytes)."
                    )
            elif not eof_sent:
                connection.sendall(kawasaki_frame("C", b"\x1a"))
                eof_sent = True
                transcript.append("Upload progress: EOF frame sent.")
            c_requests_handled += 1

        e_requests_seen = raw_stream.count(b"\x05\x02E\x17")
        while e_requests_handled < e_requests_seen:
            connection.sendall(kawasaki_frame("E"))
            e_requests_handled += 1

        if load_success_marker in text_stream:
            success = True
            break

    if not success:
        raise OSError("Kawasaki upload did not report completion.")
    for command_spec in post_load_commands:
        command_text = run_telnet_command(connection, transcript, command_spec)
        execute_deadline = time.time() + float(command_spec.get("overallTimeout") or 15.0)
        success_patterns = [normalize_terminal_text(pattern) for pattern in command_spec.get("successPatterns") or []]
        completion_pattern = normalize_terminal_text(command_spec.get("completionPattern") or "")
        extend_timeout = float(command_spec.get("extendTimeout") or 2.5)
        read_window = float(command_spec.get("readWindow") or 0.15)
        while time.time() < execute_deadline:
            execute_response = telnet_read_available(connection, read_window)
            if execute_response:
                execute_piece = sanitize_telnet_text(execute_response)
                if execute_piece.strip():
                    transcript.append(execute_piece.strip())
                command_text += execute_piece
                execute_deadline = time.time() + extend_timeout
            normalized_command_text = normalize_terminal_text(command_text)
            if any(pattern in normalized_command_text for pattern in success_patterns):
                break
            if "error" in normalized_command_text and not any(pattern in normalized_command_text for pattern in success_patterns):
                raise OSError(f"Kawasaki execute ended without success marker: {command_text.strip()}")
        else:
            normalized_command_text = normalize_terminal_text(command_text)
            if completion_pattern and completion_pattern in normalized_command_text and not any(pattern in normalized_command_text for pattern in success_patterns):
                raise OSError(f"Kawasaki execute returned unexpected completion status: {command_text.strip()}")
            raise OSError("Kawasaki execute did not report success marker.")


def telnet_send_recipe(payload, log_fn=None):
    if not isinstance(payload, dict):
        raise ValueError("Invalid robot send payload.")

    protocol = str(payload.get("protocol") or "telnet").strip().lower()
    if protocol != "telnet":
        raise ValueError("Only telnet transport is supported.")

    host = str(payload.get("host") or "").strip()
    if not host:
        raise ValueError("Robot host is required.")

    try:
        port = int(payload.get("port") or 23)
    except (TypeError, ValueError):
        raise ValueError("Robot port must be numeric.")

    recipe_payload = str(payload.get("payload") or "")
    if not recipe_payload.strip():
        raise ValueError("Robot payload is empty.")

    file_name = str(payload.get("fileName") or "recipe.pg").strip() or "recipe.pg"
    post_processor = str(payload.get("postProcessor") or "").strip().lower()
    session_config = payload.get("session") if isinstance(payload.get("session"), dict) else {}
    transcript = SessionTranscript(
        log_fn=log_fn,
        initial=[f"Connecting to {host}:{port}", f"Postprocessor file: {file_name}"],
    )

    connection = socket.create_connection((host, port), timeout=5)
    try:
        connection.settimeout(0.1)
        banner = telnet_read_available(connection, 0.15)
        if banner:
            transcript.append("---- Robot banner ----")
            transcript.append(sanitize_telnet_text(banner).strip())
        else:
            transcript.append("No initial banner received.")

        if post_processor == "kawasaki-as":
            kawasaki_send_recipe(connection, file_name, recipe_payload, transcript, session_config=session_config)
        else:
            transcript.append(">> as")
            telnet_send_line(connection, "as")
            login_response = telnet_read_available(connection, 0.15)
            if login_response:
                transcript.append("---- Login response ----")
                transcript.append(sanitize_telnet_text(login_response).strip())

            load_command = f"load {file_name}"
            transcript.append(f">> {load_command}")
            telnet_send_line(connection, load_command)
            load_response = telnet_read_available(connection, 0.15)
            if load_response:
                transcript.append("---- Load response ----")
                transcript.append(sanitize_telnet_text(load_response).strip())

            telnet_payload = recipe_payload.replace("\r\n", "\n").replace("\n", "\r\n").encode("utf-8")
            connection.sendall(telnet_payload)
            if not recipe_payload.endswith(("\n", "\r")):
                connection.sendall(b"\r\n")
            time.sleep(0.05)
            connection.sendall(b"\x1a")
            transcript.append(f"Sent {len(telnet_payload)} payload bytes + EOF (Ctrl+Z).")

            final_response = telnet_read_available(connection, 0.15)
            if final_response:
                transcript.append("---- Robot response ----")
                transcript.append(sanitize_telnet_text(final_response).strip())
            else:
                transcript.append("No robot response received after payload send.")
    finally:
        close_robot_connection(connection)

    return {
        "ok": True,
        "transcript": "\n".join(line for line in transcript if line),
    }


def run_robot_send_session(session_id, payload):
    try:
        telnet_send_recipe(payload, log_fn=lambda line: append_robot_send_session(session_id, line))
    except (ValueError, OSError) as error:
        append_robot_send_session(session_id, f"Error\n{error}")
        finalize_robot_send_session(session_id, "failed", str(error))
        return
    finalize_robot_send_session(session_id, "completed")


def opcua_variant_type_from_name(type_name):
    normalized = str(type_name or "").strip().lower()
    if ua is None:
        return None
    mapping = {
        "bool": ua.VariantType.Boolean,
        "boolean": ua.VariantType.Boolean,
        "int16": ua.VariantType.Int16,
        "int32": ua.VariantType.Int32,
        "string": ua.VariantType.String,
    }
    return mapping.get(normalized)


def opcua_prepare_value(value, type_name):
    normalized = str(type_name or "").strip().lower()
    if normalized in {"bool", "boolean"}:
        return bool(value), opcua_variant_type_from_name("boolean")
    if normalized in {"int16", "int32"}:
        return int(value), opcua_variant_type_from_name(normalized)
    if normalized == "string":
        return str(value or ""), opcua_variant_type_from_name("string")
    if normalized == "booleanarray":
        return [bool(item) for item in (value or [])], opcua_variant_type_from_name("boolean")
    raise ValueError(f"Unsupported OPC UA value type: {type_name}")


def opcua_send_payload(payload):
    if OpcUaClient is None or ua is None:
        raise ValueError("OPC UA client library is not installed on this server.")

    session = payload.get("session") if isinstance(payload.get("session"), dict) else {}
    endpoint_url = str(session.get("endpointUrl") or "").strip()
    writes = session.get("writes") if isinstance(session.get("writes"), list) else []
    commit_node_id = str(session.get("commitNodeId") or "").strip()
    data_received_node_id = str(session.get("dataReceivedNodeId") or "").strip()
    last_error_code_node_id = str(session.get("lastErrorCodeNodeId") or "").strip()
    handshake_timeout_ms = max(500, int(session.get("handshakeTimeoutMs") or 8000))
    handshake_poll_ms = max(50, int(session.get("handshakePollMs") or 150))
    if not endpoint_url:
        raise ValueError("Missing OPC UA endpointUrl.")
    if not writes:
        raise ValueError("Missing OPC UA writes list.")
    if not commit_node_id or not data_received_node_id or not last_error_code_node_id:
        raise ValueError("Missing OPC UA handshake node ids.")

    transcript = [f"Connecting OPC UA client to {endpoint_url}"]
    write_results = []
    with OpcUaClient(endpoint_url, timeout=4) as client:
        transcript.append("OPC UA session connected.")
        for item in writes:
            node_id = str(item.get("nodeId") or "").strip()
            value_type = str(item.get("type") or "").strip()
            label = str(item.get("label") or node_id).strip() or node_id
            if not node_id:
                raise ValueError("Encountered OPC UA write entry without nodeId.")
            prepared_value, variant_type = opcua_prepare_value(item.get("value"), value_type)
            node = client.get_node(node_id)
            if value_type.strip().lower() == "booleanarray":
                node.write_value(prepared_value, variant_type)
                write_results.append({"nodeId": node_id, "label": label, "count": len(prepared_value)})
                transcript.append(f"Wrote {label} ({len(prepared_value)} values) -> {node_id}")
            else:
                node.write_value(prepared_value, variant_type)
                write_results.append({"nodeId": node_id, "label": label, "value": prepared_value})
                transcript.append(f"Wrote {label} = {prepared_value} -> {node_id}")
        commit_node = client.get_node(commit_node_id)
        data_received_node = client.get_node(data_received_node_id)
        error_node = client.get_node(last_error_code_node_id)

        commit_node.write_value(False, ua.VariantType.Boolean)
        transcript.append(f"Reset CommitRequest -> {commit_node_id}")
        time.sleep(0.05)
        commit_node.write_value(True, ua.VariantType.Boolean)
        transcript.append(f"Set CommitRequest TRUE -> {commit_node_id}")

        deadline = time.time() + handshake_timeout_ms / 1000.0
        success = False
        while time.time() < deadline:
            data_received = bool(data_received_node.read_value())
            last_error = int(error_node.read_value() or 0)
            if data_received:
                transcript.append(f"PLC acknowledged payload via {data_received_node_id}")
                success = True
                break
            if last_error:
                raise ValueError(f"PLC reported LastErrorCode={last_error}")
            time.sleep(handshake_poll_ms / 1000.0)

        commit_node.write_value(False, ua.VariantType.Boolean)
        transcript.append(f"Reset CommitRequest FALSE -> {commit_node_id}")
        if not success:
            raise ValueError("PLC handshake timed out waiting for DataReceived.")
    transcript.append("OPC UA payload write completed.")
    return {
        "ok": True,
        "endpointUrl": endpoint_url,
        "writes": write_results,
        "transcript": "\n".join(transcript),
    }


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        elif path.endswith(".glb"):
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' https://esm.sh; connect-src 'self' https://esm.sh; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'")
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path in ("", "/"):
            self.path = "/index.html"
            return super().do_GET()
        if parsed.path == "/api/settings":
            data = read_json(SETTINGS_PATH, {})
            body = json.dumps(data).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/recipes":
            data = read_recipes_store()
            body = json.dumps(data).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/grippers/catalog":
            body = json.dumps(host_get_gripper_catalog()).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/grippers/resolve":
            self.send_error(405, "Use POST for gripper resolve")
            return
        if parsed.path == "/api/grippers/evaluate":
            self.send_error(405, "Use POST for gripper evaluate")
            return
        if parsed.path == "/api/robot/send":
            session_id = parse_qs(parsed.query).get("sessionId", [""])[0]
            if not session_id:
                self.send_error(400, "Missing sessionId")
                return
            session = get_robot_send_session(session_id)
            if not session:
                self.send_error(404, "Robot send session not found")
                return
            body = json.dumps({"ok": True, **session}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/plc/send":
            self.send_error(405, "Use POST for PLC send")
            return
        if parsed.path == "/api/patterns/build":
            self.send_error(405, "Use POST for pattern build")
            return
        if parsed.path == "/api/recipe/plan":
            self.send_error(405, "Use POST for recipe plan")
            return
        if parsed.path == "/api/runtime/build":
            self.send_error(405, "Use POST for runtime build")
            return
        if is_allowed_static_path(parsed.path):
            return super().do_GET()
        self.send_error(404, "File not found")

    def do_POST(self):
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400, "Invalid Content-Length")
            return
        if content_length < 0 or content_length > MAX_REQUEST_BYTES:
            self.send_error(413, "Request payload too large")
            return
        if self.path == "/api/settings":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            write_json(SETTINGS_PATH, data)
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/recipes":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b'{"recipes":[]}'
            try:
                data = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            if not isinstance(data, dict) or not isinstance(data.get("recipes", []), list):
                self.send_error(400, "Invalid recipes payload")
                return
            write_recipes_store(data)
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/grippers/module":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = create_gripper_module(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/grippers/analyze":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = host_analyze_gripper_asset(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/grippers/resolve":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                if isinstance(data, dict) and isinstance(data.get("overrides"), dict):
                    result = {"ok": True, "overrides": host_sanitize_gripper_asset_semantic_overrides(data.get("overrides"))}
                else:
                    result = host_resolve_gripper_asset(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/grippers/evaluate":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = host_evaluate_gripper_transfer(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/robot/send":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            session_id = create_robot_send_session()
            thread = threading.Thread(target=run_robot_send_session, args=(session_id, data), daemon=True)
            thread.start()
            body = json.dumps({"ok": True, "sessionId": session_id, "status": "running"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/plc/send":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = opcua_send_payload(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/runtime/build":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = host_build_runtime_packages(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/patterns/build":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = host_build_pattern_candidates(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path == "/api/recipe/plan":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
                result = host_build_recipe_plan(data)
            except json.JSONDecodeError:
                self.send_error(400, "Invalid JSON")
                return
            except ValueError as error:
                self.send_error(400, str(error))
                return
            except Exception as error:
                self.send_error(500, str(error))
                return
            body = json.dumps(result).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Serving on http://{HOST}:{PORT}")
    server.serve_forever()
