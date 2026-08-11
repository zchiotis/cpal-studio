from .basic_pallet_metadata import (
    build_basic_label_metadata,
    normalize_date_string,
    normalize_string,
    to_bounded_int,
)

DEFAULT_LABEL_ENGINE_ID = "basic-pallet-metadata"
LABEL_ENGINE_BUILDERS = {
    DEFAULT_LABEL_ENGINE_ID: build_basic_label_metadata,
}


def build_label_metadata(engine_id, source=None, context=None):
    resolved = str(engine_id or DEFAULT_LABEL_ENGINE_ID).strip() or DEFAULT_LABEL_ENGINE_ID
    builder = LABEL_ENGINE_BUILDERS.get(resolved)
    if builder is None:
        raise ValueError(f"Label engine '{resolved}' is not host-enabled yet.")
    return builder(source, context)
