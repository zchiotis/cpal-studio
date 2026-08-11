from .common import GRIPPER_COMMON_DEFAULTS
from .condor import FAMILY as CONDOR
from .forks_bottom import FAMILY as FORKS_BOTTOM
from .jaw_nail_bottom import FAMILY as JAW_NAIL_BOTTOM
from .side_jaw import FAMILY as SIDE_JAW
from .vacuum import FAMILY as VACUUM

BUILTIN_FAMILIES = [VACUUM, SIDE_JAW, FORKS_BOTTOM, JAW_NAIL_BOTTOM, CONDOR]


def get_builtin_families():
    return [{**family, "fields": [dict(field) for field in family.get("fields", [])]} for family in BUILTIN_FAMILIES]
