#!/usr/bin/env python3
"""Export the reconstruction data the factory needs from object-sculpt-spec.json to src/deskSetData.ts.

The spec stays the single source of truth: layout table, dimensions, row profile, materials and
component transforms are copied here verbatim, never retyped by hand in TypeScript.
Usage: python3 design/tastiera/tools/export_data.py
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
spec = json.loads((HERE / "object-sculpt-spec.json").read_text())

comps = {c["id"]: c for c in spec["componentTree"]}
rep = {r["id"]: r for r in spec["repetitionSystems"]}
grid = rep["keycap-grid"]
case_desc = comps["kb-case"]["geometryDescriptor"]["tray"]
mouse_desc = comps["mouse-body"]["geometryDescriptor"]
materials = {}
for m in spec["materials"]:
    rough = m.get("roughness", {})
    entry = {
        "name": m.get("name", m["id"]),
        "color": m.get("baseColor"),
        "roughness": rough.get("base", 0.6) if isinstance(rough, dict) else rough,
        "roughnessVariation": rough.get("variation", 0.0) if isinstance(rough, dict) else 0.0,
        "textured": not bool(m.get("textureless")) and m.get("qualityTier") != "utility",
        "textureResolution": m.get("textureResolution", 0),
        "utility": m.get("qualityTier") == "utility",
    }
    met = m.get("metalness", {})
    entry["metalness"] = met.get("base", 0.0) if isinstance(met, dict) else (met or 0.0)
    if m.get("emissive"):
        entry["emissive"] = m["emissive"]
    if m.get("opacity") is not None:
        entry["opacity"] = m["opacity"]
    for o in m.get("localOverrides", []):
        if o.get("kind") == "decal" and o.get("color"):
            entry.setdefault("decals", {})[o["id"]] = o["color"]
        if o.get("kind") == "gloss" and o.get("roughness") is not None:
            entry.setdefault("gloss", {})[o["id"]] = o["roughness"]
    materials[m["id"]] = entry

components = {
    cid: {
        "name": c["name"], "level": c["level"], "parent": c["parent"], "material": c["material"],
        "position": c["transform"]["position"], "rotation": c["transform"]["rotation"],
        "dimensions": [c["dimensions"]["width"], c["dimensions"]["height"], c["dimensions"]["depth"]],
        "localFeatures": [f["id"] for f in c.get("localFeatures", [])],
    }
    for cid, c in comps.items()
}

data = {
    "U": grid["placement"]["pitch"],
    "KB": case_desc,
    "MOUSE": mouse_desc["mouse"],
    "ROW_PROFILE": grid["rowProfile"],
    "LAYOUT": grid["layout"],
    "MATERIALS": materials,
    "COMPONENTS": components,
    "KNURL": rep["wheel-knurl-lugs"],
    "FEET": rep["keyboard-feet"],
    "KB_INTERNALS": spec["keyboardInternals"],
    "EXPLODE": spec["explodeLayout"],
}

lines = ["// GENERATO da tools/export_data.py a partire da object-sculpt-spec.json: non modificare a mano.",
         "// Rigenerare dopo ogni modifica della specifica (tools/build_spec.py)."]
for key, value in data.items():
    lines.append(f"export const {key} = {json.dumps(value, ensure_ascii=False, indent=2)} as const;")
lines.append("export type KeyDef = (typeof LAYOUT)[number];")
(HERE / "src" / "deskSetData.ts").write_text("\n".join(lines) + "\n")
print(f"src/deskSetData.ts: {len(data['LAYOUT'])} keys, {len(materials)} materials, {len(components)} components")
