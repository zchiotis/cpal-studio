FAMILY = {
    "id": "vacuum",
    "baseFamily": "vacuum",
    "label": "Vacuum",
    "description": "Top pick with pad array or frame suction.",
    "panelId": "gripperVacuumPanel",
    "panelTitle": "Vacuum geometry",
    "fields": [
        {"id": "vacuumPadRows", "label": "Pad rows", "type": "number", "min": 1, "step": 1, "value": 2},
        {"id": "vacuumPadCols", "label": "Pad columns", "type": "number", "min": 1, "step": 1, "value": 3},
        {"id": "vacuumPadSpacingX", "label": "Pad spacing X (mm)", "type": "number", "min": 0, "step": 1, "value": 140},
        {"id": "vacuumPadSpacingY", "label": "Pad spacing Y (mm)", "type": "number", "min": 0, "step": 1, "value": 90},
    ],
}
