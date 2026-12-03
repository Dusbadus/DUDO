#!/usr/bin/env python3
"""Fill the img2threejs ObjectSculptSpec for the 65% keyboard + mouse desk set.

The starter spec comes from forge/stage2_spec/new_sculpt_spec.py. This script makes every
reconstruction decision explicit as data (layout table, dimensions, materials, pivots), so the
TypeScript factory reads the same numbers the spec records. Re-run it after changing a decision:
  python3 design/tastiera/tools/build_spec.py design/tastiera/object-sculpt-spec.json
World scale: 1 unit = 100 mm. Y up, +Z = front of the keyboard (towards the reference camera).
"""
import json
import sys

U = 0.1905  # key pitch (19.05 mm)
CREAM, GREY, ORANGE = "cream", "grey", "orange"

# ---------------------------------------------------------------- 68-key layout (5 rows)
# (id, widthU, colour, legend) ; legend = {"kind": letter|stacked|word, ...}
def L(ch):
    return {"kind": "letter", "text": ch}


def S(top, bottom):
    return {"kind": "stacked", "top": top, "bottom": bottom}


def W(text, icon=None):
    d = {"kind": "word", "text": text}
    if icon:
        d["icon"] = icon
    return d


ROWS = [
    [("esc", 1, ORANGE, W("Esc")), ("1", 1, CREAM, S("!", "1")), ("2", 1, CREAM, S("@", "2")),
     ("3", 1, CREAM, S("#", "3")), ("4", 1, CREAM, S("$", "4")), ("5", 1, GREY, S("%", "5")),
     ("6", 1, GREY, S("^", "6")), ("7", 1, GREY, S("&", "7")), ("8", 1, GREY, S("*", "8")),
     ("9", 1, CREAM, S("(", "9")), ("0", 1, CREAM, S(")", "0")), ("minus", 1, CREAM, S("_", "-")),
     ("equal", 1, CREAM, S("+", "=")), ("backspace", 2, GREY, W("Back", icon="arrow-left")),
     ("home", 1, GREY, W("Home"))],
    [("tab", 1.5, GREY, W("Tab"))] + [(c.lower(), 1, CREAM, L(c)) for c in "QWERTYUIOP"] +
    [("lbracket", 1, CREAM, S("{", "[")), ("rbracket", 1, CREAM, S("}", "]")),
     ("backslash", 1.5, CREAM, S("|", "\\")), ("del", 1, GREY, W("Del"))],
    [("caps", 1.75, GREY, W("Caps"))] + [(c.lower(), 1, CREAM, L(c)) for c in "ASDFGHJKL"] +
    [("semicolon", 1, CREAM, S(":", ";")), ("quote", 1, CREAM, S("\"", "'")),
     ("enter", 2.25, ORANGE, W("Enter", icon="return")), ("pgup", 1, GREY, W("PgUp"))],
    [("lshift", 2.25, GREY, W("Shift", icon="shift-outline"))] + [(c.lower(), 1, CREAM, L(c)) for c in "ZXCVBNM"] +
    [("comma", 1, CREAM, S("<", ",")), ("period", 1, CREAM, S(">", ".")), ("slash", 1, CREAM, S("?", "/")),
     ("rshift", 1.75, GREY, W("Shift")), ("up", 1, GREY, W("", icon="arrow-up")), ("pgdn", 1, GREY, W("PgDn"))],
    [("lctrl", 1.25, GREY, W("Ctrl")), ("win", 1.25, GREY, W("Win")), ("lalt", 1.25, GREY, W("Alt")),
     ("space", 6.25, ORANGE, {"kind": "homing-bar"}), ("ralt", 1, GREY, W("Alt")), ("fn", 1, GREY, W("Fn")),
     ("rctrl", 1, GREY, W("Ctrl")), ("left", 1, GREY, W("", icon="arrow-left")),
     ("down", 1, GREY, W("", icon="arrow-down")), ("right", 1, GREY, W("", icon="arrow-right"))],
]

CLUSTER = {
    "esc": "kb-esc", "space": "kb-spacebar",
    **{k: "kb-number-row" for k in ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "minus", "equal"]},
    **{k: "kb-modifier-left" for k in ["tab", "caps", "lshift", "lctrl", "win", "lalt"]},
    **{k: "kb-modifier-right" for k in ["backspace", "backslash", "enter", "rshift", "ralt", "fn", "rctrl"]},
    **{k: "kb-nav-column" for k in ["home", "del", "pgup", "pgdn"]},
    **{k: "kb-arrow-cluster" for k in ["up", "left", "down", "right"]},
}

# Row profile (OEM-like sculpt, inferred from perspective): height of the cap and tilt of its top.
ROW_PROFILE = [
    {"row": 1, "capHeight": 0.130, "topTiltDeg": 8.0},
    {"row": 2, "capHeight": 0.120, "topTiltDeg": 4.0},
    {"row": 3, "capHeight": 0.112, "topTiltDeg": 0.0},
    {"row": 4, "capHeight": 0.116, "topTiltDeg": -5.0},
    {"row": 5, "capHeight": 0.116, "topTiltDeg": -5.0},
]


def layout_table():
    keys = []
    for r, row in enumerate(ROWS):
        x = -8.0 * U  # 16U wide field centred on X=0
        z = (r - 2) * U  # row 1 at the back (-Z), row 5 at the front (+Z)
        total = sum(k[1] for k in row)
        assert abs(total - 16.0) < 1e-6, (r, total)
        for kid, w, colour, legend in row:
            cx = x + w * U / 2
            keys.append({
                "id": kid, "row": r + 1, "widthU": w, "colour": colour,
                "legend": legend, "cluster": CLUSTER.get(kid, "kb-alpha-block"),
                "center": [round(cx, 5), round(z, 5)],
            })
            x += w * U
    assert len(keys) == 68, len(keys)
    return keys


# ---------------------------------------------------------------- dimensions (units)
KB = {
    "keyFieldWidth": 16 * U, "keyFieldDepth": 5 * U, "keyGap": 0.0105,
    "bezel": 0.07, "caseHeight": 0.19, "caseCornerRadius": 0.06, "rimChamfer": 0.006,
    "plateTopY": 0.135, "keycapBottomY": 0.18, "feetHeight": 0.012,
    "keycapTopInsetPerSide": 0.02, "keycapCornerRadius": 0.016, "dishDepth": 0.006,
    "splitSeamY": 0.08, "splitSeamWidth": 0.004,
}
KB["caseWidth"] = round(KB["keyFieldWidth"] + 2 * KB["bezel"], 4)
KB["caseDepth"] = round(KB["keyFieldDepth"] + 2 * KB["bezel"], 4)

# Mouse v2 (2026-12-02, rifatto sul riferimento): gusci veri (spessore), linee di giunzione come nel
# riferimento, parti interne dedotte da smontaggi reali. Tabelle dei profili in mm lungo zn
# (zn = -1 retro, +1 fronte); x = fianco del pollice (+X), y = altezza dalla base.
MOUSE = {
    "length": 1.24, "width": 0.64, "height": 0.41,
    "position": [2.3068, 0.0, -0.2826], "yawDeg": -26.54,
    "frontFacing": "+Z (buttons towards the reference camera, as in the reference)",
    # valori stimati sul riferimento (tools/mouse: zone di colore + punti di riscontro) e corretti a vista
    "profile": {
        "top": [[-1.0, 13], [-0.95, 21.8], [-0.85, 30.3], [-0.65, 35.9], [-0.42, 35.9], [-0.25, 35.7], [-0.05, 35.2],
                [0.2, 32.4], [0.45, 27.6], [0.7, 22.4], [0.85, 18.8], [0.94, 16.6], [1.0, 15.8]],
        "belt": [[-1.0, 9], [-0.6, 12], [0.6, 12], [1.0, 11]],
        "halfWidthThumb": [[-1.0, 27.0], [-0.55, 29.8], [-0.1, 29.5], [0.4, 28.2], [0.7, 29.0], [1.0, 28.6]],
        "halfWidthPinky": [[-1.0, 27.0], [-0.45, 30.2], [0.15, 29.0], [0.6, 26.2], [1.0, 22.8]],
        "flare": [[-1.0, 0.0], [-0.7, 3.0], [-0.2, 4.0], [0.35, 2.8], [0.75, 0.8], [1.0, 0.0]],
        "crestX": [[-1.0, 0.0], [-0.4, 0.8], [0.3, 1.2], [1.0, 0.0]],
        "planExpFront": 6.0, "planExpRear": 2.7, "nUpThumb": 2.3, "nUpPinky": 3.0, "nLo": 5.0, "nLoPinky": 3.3,
        "scoop": {"depth": 1.7, "y": 17.5, "w": 6.5, "zn": [-0.4, 0.55]},
    },
    "parting": {
        "thumb": [[-1.0, 10], [-0.92, 15], [-0.78, 24], [-0.6, 29.5], [-0.35, 30.8], [-0.05, 28.0], [0.25, 25.2],
                  [0.55, 22.4], [0.8, 17.8], [0.93, 14.4], [1.0, 13.0]],
        "pinky": [[-1.0, 10], [-0.9, 8.6], [-0.6, 7.2], [0.55, 7.4], [0.82, 9.4], [0.9, 11.6], [0.95, 13.2], [1.0, 14.2]],
        "lip": {"center": 13.4, "slope": -0.06},
        "seamZn": -0.094, "seamCurve": 0.07, "gap": 0.5,
        "channel": {"halfWidth": [[0.226, 3.9], [0.36, 5.0], [0.44, 6.3], [0.66, 6.4], [1.0, 6.0]], "uEndZn": 0.226,
                    "recess": 1.3, "blockBottomY": 11.4},
        "wheelSlot": {"zn": [0.405, 0.645], "halfWidth": 5.7, "r": 3.0},
        "ledZn": 0.23, "led": [5.6, 1.9],
        "dpi": {"zn": -0.094, "w": 9.2, "d": 6.4, "h": 2.8, "r": 1.8, "gap": 0.55},
        "chinRecess": 1.4,
    },
    "thickness": {"cream": 1.6, "chassis": 1.8, "channel": 1.4},
    "wheel": {"radius": 10.4, "width": 8.2, "zn": 0.525, "protrude": 3.8, "scaleRows": 4, "scalesPerRow": 30},
    "sideButtons": [{"id": "front", "zn": [0.276, 0.486], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0},
                    {"id": "rear", "zn": [0.046, 0.256], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0}],
    "port": {"y": 7.6, "pocket": [10.2, 7.4, 2.6], "diameter": 5.6},
    "internals": {
        "pcb": {"y": 3.8, "t": 1.6, "zn": [-0.3, 0.9], "inset": 3.0},
        "mainSwitchZn": 0.8, "mainSwitchX": 12.0, "sensorZn": 0.09, "dpiSwitchZn": 0.02,
        "battery": {"zn": [-0.66, -0.34], "size": [22, 5.0], "capacityMah": 350},
        "screws": [[19, 0.83], [-19, 0.83], [14, -0.83], [-14, -0.83]],
        "skates": {"front": [42, 6.5, 0.83], "rear": [40, 7.0, -0.83], "ring": [7.0, 4.6], "t": 0.7},
    },
}


def rgba(hexstr, a=1.0):
    h = hexstr.lstrip("#")
    return f"rgba({int(h[0:2], 16)}, {int(h[2:4], 16)}, {int(h[4:6], 16)}, {a})"


ALBEDO = {
    "keycap-cream": "#EAE0CD", "keycap-grey": "#5E6066", "keycap-orange": "#F27A2C",
    "case-charcoal": "#232427", "plate-dark": "#141416", "mouse-cream": "#EAE0CD",
    "mouse-charcoal": "#46474B", "mouse-orange": "#F07F35", "wheel-rubber": "#E8722A",
    "mouse-led": "#E6E7E9", "feet-rubber": "#111111", "container-hidden": "#FFFFFF",
    "legend-black": "#151515", "legend-white": "#F4F4F2",
    # parti interne (non visibili nel riferimento: colori tipici dei componenti reali, dedotti)
    "pcb-black": "#17181A", "pcb-gold": "#C9A24B", "metal-steel": "#B9BCC0", "metal-dark": "#4A4D52",
    "foam-poron": "#5C5F64", "foam-ixpe": "#ECEBE6", "foam-bottom": "#2A2B2E", "silicone-gasket": "#3A3C40",
    "battery-pouch": "#AEB3B8", "battery-tape": "#24262A", "wire-red": "#B3261E", "wire-black": "#151515",
    "fpc-amber": "#C98A2B", "switch-top": "#E9E5DA", "switch-bottom": "#202124", "switch-stem": "#F07F35",
    "switch-spring": "#C8CBCF", "switch-leaf": "#C58A4A", "stab-housing": "#1E1F21", "stab-wire": "#C9A24B",
    "ic-black": "#141416", "clear-lens": "#DDE6EA", "ptfe-white": "#F3F2EE", "rubber-black": "#151515",
    "connector-white": "#E8E6DF",
}

# Tastiera, parti interne (2026-12-02): misure tipiche di una 65% gasket senza fili (ricerca: Tom's
# Hardware, hwbusters MagCore65 Lite, guide agli stabilizzatori, Galaxus switch lore). Unità mondo.
KB_INTERNALS = {
    "plateThickness": 0.015, "plateTopY": 0.135,
    "pcbTopY": 0.085, "pcbThickness": 0.016, "ixpeThickness": 0.005, "plateFoamThickness": 0.03,
    "bottomFoamThickness": 0.03, "floorTopY": 0.02,
    "switch": {"cutout": 0.14, "topBase": 0.156, "topTop": [0.112, 0.106], "topHeight": 0.066,
               "bottom": 0.139, "bottomDepth": 0.05, "stemCross": [0.041, 0.0117], "stemAbove": 0.036,
               "pin": [0.015, 0.033]},
    "stabilized": {"space": 6.25, "backspace": 2, "enter": 2.25, "lshift": 2.25},
    "battery": {"size": [1.0, 0.028, 0.6], "center": [0.15, -0.1], "capacityMah": 2500},
    "daughterboard": {"size": [0.3, 0.012, 0.16], "center": [-1.05, -0.37], "usbY": 0.048},
    "screws": [[-1.565, 0.0], [1.565, 0.0], [-0.8, -0.517], [0.8, -0.517], [-0.8, 0.517], [0.8, 0.517]],
    "gaskets": 12,
}


def recipe(dom, sec, cls="plastic", conf=0.85, grad=None):
    r = {"dominantAlbedo": rgba(ALBEDO[dom]), "secondaryAlbedo": rgba(sec), "materialClass": cls,
         "materialClassConfidence": conf}
    if grad:
        r["colorGradient"] = {"type": "linear", "stops": [{"position": p, "color": rgba(c)} for p, c in grad]}
    return r


def action(role, mode="base-center", pos=(0, 0, 0), axis=(0, 1, 0), collider="box", cscale=(1, 1, 1),
           translate=True, rotate=True, detach=False, sockets=(), group="", constraints=()):
    return {
        "animationRole": role,
        "pivot": {"mode": mode, "localPosition": list(pos), "axis": list(axis), "confidence": 0.8},
        "transformChannels": {"translate": translate, "rotate": rotate, "scale": False, "bend": False,
                              "twist": False, "detach": detach, "visibility": True, "materialState": True},
        "sockets": [dict(s) for s in sockets],
        "collider": {"type": collider, "offset": [0, 0, 0], "scale": list(cscale), "isTrigger": False,
                     "notes": "simplified proxy, not the visual mesh"},
        "constraints": list(constraints),
        "destruction": {"breakable": False, "fractureGroup": group or role, "seamRefs": [],
                        "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"},
    }


def attach(parent, socket, start, end, contact, embed, gap=0.002, overlap=None):
    a = {"parentId": parent, "parentSocket": socket, "localStart": list(start), "localEnd": list(end),
         "contactType": contact, "embedDepth": embed, "gapTolerance": gap, "evidenceRefs": ["full-object"]}
    if overlap is not None:
        a["overlap"] = overlap
    return a


def sock(i, pos, normal=(0, 1, 0)):
    return {"id": i, "localPosition": list(pos), "normal": list(normal)}


def feature(i, kind, desc, effect, params, evidence):
    return {"id": i, "kind": kind, "description": desc, "geometryEffect": effect, "parameters": params,
            "evidenceRefs": [evidence]}


def comp(i, name, level, role, parent, primitive, topo, rationale, material, dims, pos, act,
         attachment=None, features=(), recipe_=None, evidence=("full-object",), importance=0.8, conf=0.8,
         descriptor=None, layers=None, rot=(0, 0, 0)):
    gd = {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1},
          "deformationStack": [], "uvStrategy": "generated procedural coordinates",
          "normalStrategy": "vertex normals from generated geometry"}
    if descriptor:
        gd.update(descriptor)
    c = {"id": i, "name": name, "level": level, "role": role, "importance": importance, "confidence": conf,
         "primitive": primitive, "topologyClass": topo, "topologyRationale": rationale,
         "geometryDescriptor": gd, "parent": parent, "attachment": attachment,
         "dimensions": {"width": dims[0], "height": dims[1], "depth": dims[2], "units": "world (1 = 100 mm)",
                        "confidence": conf},
         "transform": {"position": list(pos), "rotation": list(rot), "scale": [1, 1, 1]},
         "actionProfile": act, "material": material, "materialLayers": layers or [material],
         "deformations": [], "joints": [], "seams": [], "localFeatures": list(features),
         "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0,
                           "normalPattern": "", "displacementPattern": "", "occlusionPattern": "",
                           "edgeWearPattern": "", "notes": ""},
         "evidenceRefs": list(evidence), "details": [], "fidelityTier": "blockout"}
    if recipe_:
        c["colorMaterialRecipe"] = recipe_
    return c


def surface(macro, micro, bump, normal, disp, occl, wear="none: new product, no wear observed", notes=""):
    return {"macroRoughness": macro, "microRoughness": micro, "bumpAmplitude": bump, "normalPattern": normal,
            "displacementPattern": disp, "occlusionPattern": occl, "edgeWearPattern": wear, "notes": notes}


SURFACE = {
    "kb-case": surface(0.45, 0.5, 0.0005, "moulded stipple ~40 cycles/unit (procedural normalMap, strength 0.12)",
                       "none: rim chamfer and parting seam are real geometry", "AO map + recessed seam groove geometry",
                       notes="rim top faces use the glossier rim-edge-gloss material (bright edge line in the reference)"),
    "kb-plate": surface(0.6, 0.6, 0.0, "none (hidden plate)", "none", "seen only through key gaps; in shadow"),
    "kb-keycaps": surface(0.5, 0.55, 0.0004, "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas",
                          "cylindrical dish 0.6 mm and rounded top edge are geometry", "vertex AO from 0.58 at the wall base to 1.0 at the top edge"),
    "mouse-body": surface(0.6, 0.65, 0.0005, "matte stipple ~40 cycles/unit", "thumb groove and front face are geometry",
                          "port cavity and shell overlap shadow; body yields in depth (polygonOffset) under the shell"),
    "mouse-shell": surface(0.5, 0.5, 0.0004, "satin stipple, low albedo drift (clean cream)", "none: thin conforming skin 1.5 mm proud of the body",
                           "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body"),
    "mouse-channel": surface(0.6, 0.6, 0.0004, "matte stipple", "recessed 1.1 mm below the button skins", "vertex AO at the strip edges"),
    "mouse-wheel": surface(0.75, 0.8, 0.004, "rubber stipple", "24 knurl lugs per side are geometry", "dark hub inside the tread"),
    "mouse-dpi-button": surface(0.5, 0.5, 0.0004, "satin stipple", "bevelled rounded box", "contact shadow in the shell slot"),
    "mouse-side-button-front": surface(0.5, 0.5, 0.0004, "satin stipple", "bevelled rounded box proud of the flank", "contact shadow on the dark flank"),
    "mouse-side-button-rear": surface(0.5, 0.5, 0.0004, "satin stipple", "bevelled rounded box proud of the flank", "contact shadow on the dark flank"),
    "mouse-led": surface(0.3, 0.3, 0.0, "smooth lens", "none", "none", notes="faint emissive glow"),
}
SURFACE["mouse-button-left"] = SURFACE["mouse-button-right"] = SURFACE["mouse-shell"]
for _cid in ("kb-esc", "kb-number-row", "kb-alpha-block", "kb-modifier-left", "kb-modifier-right", "kb-nav-column", "kb-arrow-cluster", "kb-spacebar"):
    SURFACE[_cid] = SURFACE["kb-keycaps"]


def components():
    H = KB["caseHeight"]
    ky = KB["keycapBottomY"]
    out = []
    out.append(comp(
        "root", "Desk set root", "macro", "assembly-root", None, "box", "assembled-solid",
        "Invisible container node that only groups the two independent products; it has no visible surface.",
        "container-hidden", (4.2, 0.45, 1.3), (0, 0, 0),
        action("root", sockets=[sock("keyboard-mount", (0, 0, 0)), sock("mouse-mount", MOUSE["position"])]),
        recipe_=recipe("container-hidden", "#FFFFFF", conf=0.5), importance=1.0))
    # ---------------- keyboard
    out.append(comp(
        "kb-case", "Keyboard case tray", "macro", "body", "root", "box", "assembled-solid",
        "Rigid tray with flat walls, flat top rim and rounded vertical corners seen on the front-left and front-right corners.",
        "case-charcoal", (KB["caseWidth"], H, KB["caseDepth"]), (0, KB["feetHeight"], 0),
        action("keyboard-root", sockets=[sock("plate-mount", (0, KB["plateTopY"], 0)), sock("feet-mount", (0, 0, 0), (0, -1, 0))],
               collider="box", cscale=(KB["caseWidth"], H + 0.08, KB["caseDepth"]), group="keyboard"),
        attachment=attach("root", "keyboard-mount", (0, 0, 0), (0, 0, 0), "rests-on-ground", 0.0 + 0.001, 0.002),
        features=[
            feature("rim-chamfer", "bevel", "Top rim with small chamfer and bright edge line; rounded outer corners.",
                    "edgeTreatment", {"type": "chamfer", "bevelRadius": KB["rimChamfer"], "segments": 2,
                                      "cornerRadius": KB["caseCornerRadius"]}, "zone:case-front-edge"),
            feature("split-seam", "seam", "Horizontal parting line on the outer walls (top case / bottom case).",
                    "groove", {"y": KB["splitSeamY"], "width": KB["splitSeamWidth"], "depth": 0.002}, "zone:case-front-edge"),
            feature("key-well", "hole", "Recessed well inside the rim holding plate and keycaps.",
                    "cut", {"inset": KB["bezel"] - 0.012, "depth": H - KB["plateTopY"]}, "zone:keyboard-left"),
        ],
        recipe_=recipe("case-charcoal", "#2E2F33", grad=[(0.0, "#1E1F22"), (1.0, "#2E2F33")]),
        descriptor={"topologyIntent": "rounded-rectangle tray: outer wall extruded from a rounded rect, inner well cut",
                    "edgeTreatment": {"type": "chamfer", "bevelRadius": KB["rimChamfer"], "segments": 2},
                    "tray": dict(KB)},
        importance=0.95, conf=0.85, evidence=("full-object", "zone:case-front-edge")))
    out.append(comp(
        "kb-feet", "Rubber feet (hidden)", "meso", "support", "kb-case", "cylinder", "assembled-solid",
        "Hidden underside; four low rubber pads inferred so the tray rests on the ground plane.",
        "feet-rubber", (0.12, KB["feetHeight"], 0.12), (0, 0, 0),
        action("static-support", translate=False, rotate=False, group="keyboard"),
        attachment=attach("kb-case", "feet-mount", (0, 0, 0), (0, -KB["feetHeight"], 0), "embed", 0.003),
        recipe_=recipe("feet-rubber", "#1A1A1A", cls="rubber", conf=0.5), importance=0.2, conf=0.4))
    out.append(comp(
        "kb-plate", "Switch plate", "macro", "plate", "kb-case", "box", "assembled-solid",
        "Flat dark plate inside the well, visible only through the gaps between keycaps.",
        "plate-dark", (KB["keyFieldWidth"] + 0.02, 0.015, KB["keyFieldDepth"] + 0.02), (0, KB["plateTopY"] - 0.0075, 0),
        action("static-part", translate=False, rotate=False, sockets=[sock("keycap-mount", (0, ky - KB["plateTopY"] + 0.0075, 0))], group="keyboard"),
        attachment=attach("kb-case", "plate-mount", (0, -0.0075, 0), (0, 0.0075, 0), "embed", 0.02),
        recipe_=recipe("plate-dark", "#1A1A1C"), importance=0.4, conf=0.7, evidence=("zone:keyboard-left",)))
    keycap_features = [
        feature("legend-letters", "decal", "Bold sans-serif uppercase letter centred on each alpha keycap top.",
                "decal", {"canvasAtlas": "legends", "capHeightOfTop": 0.30}, "zone:keyboard-left"),
        feature("legend-stacked", "decal", "Shifted symbol above the main character on number/punctuation keys.",
                "decal", {"canvasAtlas": "legends", "lines": 2, "capHeightOfTop": 0.22}, "zone:keyboard-left"),
        feature("legend-words", "decal", "Word and icon legends on modifiers, nav and arrow keys.",
                "decal", {"canvasAtlas": "legends", "capHeightOfTop": 0.24}, "zone:keyboard-right"),
        feature("keycap-dish", "groove", "Concave cylindrical dish on every keycap top.",
                "displacement", {"depth": KB["dishDepth"], "axis": "x"}, "zone:keyboard-left"),
        feature("keycap-taper-radius", "bevel", "Tapered walls (top inset per side) and rounded corners on every keycap.",
                "edgeTreatment", {"topInsetPerSide": KB["keycapTopInsetPerSide"], "cornerRadius": KB["keycapCornerRadius"],
                                  "segments": 3}, "zone:keyboard-left"),
    ]
    out.append(comp(
        "kb-keycaps", "Keycap set (68)", "macro", "keycap-set", "kb-plate", "instanced-cluster", "assembled-solid",
        "68 discrete rigid caps with countable flat walls and a dished top; repeated on the layout grid.",
        "keycap-cream", (KB["keyFieldWidth"], 0.11, KB["keyFieldDepth"]), (0, ky - KB["plateTopY"] + 0.0075, 0),
        action("keycap-set", sockets=[sock("cluster-mount", (0, 0, 0))], group="keycaps"),
        attachment=attach("kb-plate", "keycap-mount", (0, 0, 0), (0, 0.1, 0), "stem-on-switch", 0.045, 0.002),
        features=keycap_features, layers=["keycap-cream", "keycap-grey", "keycap-orange"],
        recipe_=recipe("keycap-cream", "#5E6066", grad=[(0.0, "#E3D8C2"), (1.0, "#F3EBDA")]),
        descriptor={"instancedBase": "box", "repetitionSystem": "keycap-grid",
                    "edgeTreatment": {"type": "round", "bevelRadius": KB["keycapCornerRadius"], "segments": 3}},
        importance=1.0, conf=0.85, evidence=("full-object", "zone:keyboard-left", "zone:keyboard-right")))
    clusters = [
        ("kb-esc", "Esc key", "keycap-orange", "Single orange 1u cap at the back-left corner."),
        ("kb-number-row", "Number row", "keycap-cream", "Twelve 1u caps, cream with a grey 5-8 block, tallest row."),
        ("kb-alpha-block", "Alpha block", "keycap-cream", "Cream letter and punctuation caps on rows 2-4."),
        ("kb-modifier-left", "Left modifiers", "keycap-grey", "Grey Tab/Caps/Shift/Ctrl/Win/Alt caps of growing width."),
        ("kb-modifier-right", "Right modifiers", "keycap-grey", "Back, backslash, Enter, right Shift, Alt/Fn/Ctrl."),
        ("kb-nav-column", "Navigation column", "keycap-grey", "Home/Del/PgUp/PgDn stacked flush right."),
        ("kb-arrow-cluster", "Arrow cluster", "keycap-grey", "Inverted-T arrows under right Shift."),
        ("kb-spacebar", "Spacebar", "keycap-orange", "6.25u orange bar with a dark homing line."),
    ]
    for cid, name, mat, why in clusters:
        feats = []
        if cid == "kb-spacebar":
            feats = [feature("homing-bar", "linework", "Short dark painted bar centred on the spacebar top.",
                             "decal", {"lengthU": 1.25, "thickness": 0.05, "note": "measured on the reference: ~75 px of a 59 px/u spacebar"}, "zone:keyboard-left")]
        sec = {"keycap-cream": "#5E6066", "keycap-grey": "#F4F4F2", "keycap-orange": "#151515"}[mat]
        out.append(comp(
            cid, name, "meso", "keycap-cluster", "kb-keycaps", "instanced-cluster", "assembled-solid",
            why + " Countable rigid caps.", mat, (KB["keyFieldWidth"], 0.11, U), (0, 0, 0),
            action("press-group", axis=(0, -1, 0), group="keycaps",
                   constraints=[{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}]),
            attachment=attach("kb-keycaps", "cluster-mount", (0, 0, 0), (0, 0.1, 0), "stem-on-switch", 0.045),
            features=feats, recipe_=recipe(mat, sec), importance=0.85, conf=0.85,
            evidence=("zone:keyboard-left", "zone:keyboard-right")))
    # ---------------- keyboard: parti interne (vista esplosa, 2026-12-02; dedotte dalla ricerca)
    ki = KB_INTERNALS
    kw, kd = KB["keyFieldWidth"], KB["keyFieldDepth"]

    def inner(cid, name, level, role, parent, prim, topo, why, mat, dims, act_role, feats=(), imp=0.5, conf=0.55,
              contact="rests-on", sockname=None, rot=(0, 0, 0), layers=None):
        return comp(cid, name, level, role, parent, prim, topo, why + " Not visible in the reference: inferred from teardowns.",
                    mat, dims, (0, 0, 0), action(act_role, translate=True, rotate=False, group=parent.split("-")[0] if parent else "root"),
                    attachment=attach(parent, sockname or f"{cid}-mount", (0, 0, 0), (0, dims[1], 0), contact, 0.0005),
                    features=list(feats), recipe_=recipe(mat, ALBEDO[mat], conf=0.5), importance=imp, conf=conf,
                    evidence=("research:keyboard-teardowns",) if cid.startswith("kb") else ("research:mouse-teardowns",),
                    layers=layers, rot=rot)

    out.append(inner("kb-top-frame", "Top case frame", "macro", "shell", "kb-case", "extrude", "assembled-solid",
                     "Upper ring of the two-piece case above the visible parting line, with the chamfered rim and the key well.",
                     "case-charcoal", (KB["caseWidth"], KB["caseHeight"] - KB["splitSeamY"], KB["caseDepth"]), "detachable-shell",
                     feats=[feature("frame-bosses", "boss", "Screw bosses under the frame walls.", "socket", {"count": len(ki["screws"])}, "research:keyboard-teardowns")],
                     imp=0.8, conf=0.8))
    # (2026-12-02, decisione di Luca) gli interruttori restano interi: nessuno si apre nei suoi pezzi
    out.append(inner("kb-switches", "Switches (68)", "macro", "switch-set", "kb-plate", "instanced-cluster", "assembled-solid",
                     "MX-style switches clipped into the plate: top housing, cross stem, bottom housing, copper pins; they lift as one whole layer.",
                     "switch-top", (kw, 0.116, kd), "detachable-set", imp=0.85, conf=0.6,
                     layers=["switch-top", "switch-stem", "switch-bottom", "switch-leaf"],
                     feats=[feature("cross-stem", "ridge", "MX cross stem 4.1 x 1.17 mm above the top housing.", "geometry", {"cross": ki["switch"]["stemCross"]}, "research:keyboard-teardowns"),
                            feature("led-window", "hole", "Rectangular LED window on the north side of the top housing.", "cut", {}, "research:keyboard-teardowns")]))
    out.append(inner("kb-stabilizers", "Stabilizers (4)", "meso", "stabilizer-set", "kb-pcb", "instanced-cluster", "assembled-solid",
                     "PCB-mounted stabilizers under Space (6.25u), Backspace (2u), Enter and left Shift (2.25u): housings, stems, wire.",
                     "stab-housing", (kw, 0.12, kd), "detachable-set", imp=0.6, conf=0.6, layers=["stab-housing", "switch-stem", "stab-wire"]))
    out.append(inner("kb-gaskets", "Gasket strips (12)", "micro", "gasket", "kb-plate", "box", "assembled-solid",
                     "Poron gasket strips on the plate edges that float it between frame and case.",
                     "silicone-gasket", (0.2, 0.03, 0.04), "rides-parent", imp=0.4, conf=0.5))
    out.append(inner("kb-plate-foam", "Plate foam (Poron)", "meso", "foam", "kb-case", "extrude", "assembled-solid",
                     "Foam sheet between plate and PCB with the same switch cut-outs as the plate.",
                     "foam-poron", (kw, ki["plateFoamThickness"], kd), "detachable-sheet", imp=0.5))
    out.append(inner("kb-switch-pad", "Switch pad (IXPE)", "meso", "foam", "kb-case", "extrude", "assembled-solid",
                     "Thin IXPE sheet on the PCB under the switches, holes for pins and centre posts.",
                     "foam-ixpe", (kw, ki["ixpeThickness"], kd), "detachable-sheet", imp=0.45))
    out.append(inner("kb-pcb", "PCB with hot-swap sockets", "macro", "circuit-board", "kb-case", "extrude", "assembled-solid",
                     "1.6 mm FR4 board: switch footprints, per-key LEDs, MCU and 2.4 GHz module on top, hot-swap sockets underneath.",
                     "pcb-black", (kw + 0.02, ki["pcbThickness"], kd + 0.02), "detachable-board", imp=0.75, conf=0.6,
                     layers=["pcb-black", "pcb-gold", "ic-black"],
                     feats=[feature("hotswap-sockets", "boss", "Black hot-swap sockets under every switch footprint.", "instanced-relief", {"count": 68}, "research:keyboard-teardowns"),
                            feature("pcb-print", "decal", "Gold pads, traces and white silkscreen on the black solder mask.", "decal", {"atlas": "pcb canvas"}, "research:keyboard-teardowns")]))
    out.append(inner("kb-bottom-foam", "Case foam", "meso", "foam", "kb-case", "extrude", "assembled-solid",
                     "Dampening foam on the case floor with cut-outs for battery and daughterboard.",
                     "foam-bottom", (kw, ki["bottomFoamThickness"], kd), "detachable-sheet", imp=0.45))
    out.append(inner("kb-battery", "Battery (Li-Po pouch)", "meso", "battery", "kb-case", "box", "assembled-solid",
                     "Flat pouch cell on the case floor with its lead and connector.",
                     "battery-pouch", tuple(ki["battery"]["size"]), "detachable-part", imp=0.55, layers=["battery-pouch", "wire-red", "wire-black"]))
    out.append(inner("kb-daughterboard", "USB-C daughterboard", "meso", "circuit-board", "kb-case", "box", "assembled-solid",
                     "Small board at the back wall carrying the USB-C receptacle and the 2.4G/BT/USB mode switch, with its cable.",
                     "pcb-black", tuple(ki["daughterboard"]["size"]), "detachable-part", imp=0.5, layers=["pcb-black", "metal-steel", "fpc-amber"]))
    out.append(inner("kb-screws", "Case screws (6)", "micro", "fastener", "kb-case", "lathe", "assembled-solid",
                     "Phillips screws from the underside into the frame bosses.", "metal-steel", (0.035, 0.06, 0.035), "detachable-set", imp=0.35))

    # ---------------- mouse v2 (rifatto sul riferimento il 2026-12-02)
    m = MOUSE
    pr = m["parting"]
    out.append(comp(
        "mouse-body", "Mouse chassis (dark base, chin and thumb flank)", "macro", "body", "root", "tapered-sweep", "continuous-sculpt",
        "One continuous lofted shell: flat base, near-vertical pinky strip, flared thumb flank rising to the rear, recessed chin; 1.8 mm wall.",
        "mouse-charcoal", (m["width"], m["height"], m["length"]), m["position"],
        action("mouse-root", collider="capsule", cscale=(m["width"], m["height"], m["length"]), group="mouse",
               sockets=[sock("shell-mount", (0, 0.2, 0)), sock("channel-mount", (0, 0.3, 0.3)),
                        sock("side-button-front", (0.29, 0.18, 0.2), (1, 0, 0)),
                        sock("side-button-rear", (0.3, 0.19, 0.08), (1, 0, 0))]),
        attachment=attach("root", "mouse-mount", (0, 0, 0), (0, 0, 0), "rests-on-ground", 0.001),
        features=[
            feature("side-buttons", "ridge", "Two raised orange buttons on the mouse's left (thumb) flank, +X, image-right in the reference.", "socket",
                    {"count": 2, "zn": [sb["zn"] for sb in m["sideButtons"]]}, "zone:mouse"),
            feature("usb-c-port", "hole", "Charging port: round opening with a light ring inside a rounded-rectangle pocket in the chin.", "cut",
                    {"pocket": m["port"]["pocket"], "diameter": m["port"]["diameter"], "y": m["port"]["y"]}, "zone:mouse"),
            feature("shell-seam", "seam", "Parting lines between chassis, cream shells and channel (0.5 mm gaps).", "groove",
                    {"width": pr["gap"] / 100, "depth": 0.016}, "zone:mouse"),
            feature("thumb-flank", "seam", "Dark thumb flank whose upper edge climbs from the front lip to ~30 mm at the rear.", "cut",
                    {"parting": pr["thumb"]}, "zone:mouse"),
            feature("chin-recess", "groove", "Chin set back under the overhanging button lips.", "cut", {"recess_mm": pr["chinRecess"]}, "zone:mouse"),
            feature("base-openings", "hole", "Sensor window and four screw holes in the base (hidden).", "cut", {"screws": 4}, "research:mouse-teardowns"),
        ],
        recipe_=recipe("mouse-charcoal", "#2D2E32", grad=[(0.0, "#2A2B2F"), (1.0, "#46474B")]),
        rot=(0, round(__import__("math").radians(m["yawDeg"]), 5), 0),
        descriptor={"sectionSweep": {"axis": "z", "param": "zn in [-1,1], theta around the section", "profiles": "mouse.profile (mm)"},
                    "mouse": dict(m)},
        importance=0.95, conf=0.8, evidence=("zone:mouse",)))
    out.append(comp(
        "mouse-shell", "Mouse palm shell", "macro", "shell", "mouse-body", "tapered-sweep", "conforming-shell",
        "Cream 1.6 mm shell over the rear half, from the DPI seam to the back, down to the parting lines.",
        "mouse-cream", (m["width"] * 0.95, 0.3, m["length"] * 0.55), (0, 0, 0),
        action("shell", sockets=[sock("dpi-slot", (0, 0.39, 0.0)), sock("button-left-hinge", (0.08, 0.37, 0.0)),
                                 sock("button-right-hinge", (-0.08, 0.37, 0.0))], group="mouse"),
        attachment=attach("mouse-body", "shell-mount", (0, 0, 0), (0, 0.4, 0), "overlap", 0.002, 0.002, overlap=0.002),
        features=[
            feature("centre-channel", "groove", "Dark channel between the buttons, wide at the wheel, ending in a U before the DPI.", "cut",
                    {"halfWidth_mm": pr["channel"]["halfWidth"], "uEndZn": pr["channel"]["uEndZn"]}, "zone:mouse"),
            feature("dpi-slot", "seam", "Slot at the junction of buttons and palm holding the orange DPI button.", "cut", dict(pr["dpi"]), "zone:mouse"),
            feature("dpi-seam", "seam", "Curved seams from the DPI slot down both sides (rear edge of the buttons).", "groove",
                    {"seamZn": pr["seamZn"], "curve": pr["seamCurve"]}, "zone:mouse"),
        ],
        recipe_=recipe("mouse-cream", "#D9CFBE"), importance=0.9, conf=0.8, evidence=("zone:mouse",)))
    for side, x in (("left", 1), ("right", -1)):
        out.append(comp(
            f"mouse-button-{side}", f"Mouse {side} button", "meso", "button", "mouse-shell", "tapered-sweep",
            "conforming-shell", f"Front {side} cream cover, 1.6 mm, thick overhanging front lip, plunger underneath; hinged at the DPI seam.",
            "mouse-cream", (0.27, 0.12, 0.6), (0, 0, 0),
            action("click-button", mode="hinge", axis=(1, 0, 0), group="mouse",
                   constraints=[{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}]),
            attachment=attach("mouse-shell", f"button-{side}-hinge", (0, 0, 0), (0, -0.05, 0.5), "hinge-overlap", 0.02, 0.002),
            features=[feature(f"button-lip-{side}", "bevel", "Thick front lip overhanging the chin with a dark gap.", "edgeTreatment",
                              {"thickness_mm": m["thickness"]["cream"]}, "zone:mouse")],
            recipe_=recipe("mouse-cream", "#D9CFBE"), importance=0.85, conf=0.8, evidence=("zone:mouse",)))
    out.append(comp(
        "mouse-channel", "Centre channel insert", "meso", "channel", "mouse-body", "tapered-sweep", "conforming-shell",
        "Dark 1.4 mm insert recessed 1.3 mm below the buttons; front block above the chin pocket; wheel slot and LED window.",
        "mouse-charcoal", (0.13, 0.25, 0.55), (0, 0, 0),
        action("static-part", translate=True, rotate=False, sockets=[sock("wheel-slot", (0, 0.25, 0.37)), sock("led-slot", (0, 0.28, 0.2))], group="mouse"),
        attachment=attach("mouse-body", "channel-mount", (0, -0.02, -0.25), (0, -0.02, 0.25), "embed", 0.02),
        features=[feature("channel-u-end", "bevel", "U-shaped rear end of the channel before the DPI.", "cut", {"zn": pr["channel"]["uEndZn"]}, "zone:mouse"),
                  feature("wheel-slot", "hole", "Rounded slot around the wheel.", "cut", dict(pr["wheelSlot"]), "zone:mouse")],
        recipe_=recipe("mouse-charcoal", "#2D2E32"), importance=0.75, conf=0.8, evidence=("zone:mouse",)))
    out.append(comp(
        "mouse-wheel", "Scroll wheel", "macro", "wheel", "mouse-channel", "cylinder", "assembled-solid",
        "Rigid wheel: orange rubber tread with scale-like knurls, dark hub, steel axle; spins on a transverse axle.",
        "wheel-rubber", (m["wheel"]["width"] / 100, m["wheel"]["radius"] / 50, m["wheel"]["radius"] / 50), (0, 0, 0),
        action("spin", mode="axle", axis=(1, 0, 0), translate=True, group="mouse"),
        attachment=attach("mouse-channel", "wheel-slot", (-0.04, 0, 0), (0.04, 0, 0), "axle", 0.03),
        features=[feature("knurl", "ridge", "Scale-like knurls on the rubber tread (rows of crescents).", "instanced-relief",
                          {"rows": m["wheel"]["scaleRows"], "perRow": m["wheel"]["scalesPerRow"]}, "zone:mouse"),
                  feature("dark-hub", "ridge", "Dark grey hub visible on the side of the wheel.", "geometry", {}, "zone:mouse")],
        layers=["wheel-rubber", "mouse-charcoal", "metal-steel"],
        recipe_=recipe("wheel-rubber", "#2A2B2F", cls="rubber"), importance=0.85, conf=0.8, evidence=("zone:mouse",)))
    out.append(comp(
        "mouse-led", "LED light pipe", "micro", "indicator", "mouse-channel", "capsule", "assembled-solid",
        "Pill-shaped light pipe top in the channel window behind the wheel, rod down to the LED on the PCB.",
        "mouse-led", (0.056, 0.2, 0.019), (0, 0, 0),
        action("indicator", translate=True, rotate=False, group="mouse"),
        attachment=attach("mouse-channel", "led-slot", (0, -0.2, 0), (0, 0.004, 0), "embed", 0.004),
        recipe_=recipe("mouse-led", "#BFC0C2", conf=0.6), importance=0.45, conf=0.7, evidence=("zone:mouse",)))
    out.append(comp(
        "mouse-dpi-button", "DPI button", "meso", "button", "mouse-shell", "extrude", "assembled-solid",
        "Orange rounded-rectangle cap proud of the shell by 3 mm, long plunger to the tact switch.",
        "mouse-orange", (pr["dpi"]["w"] / 100, pr["dpi"]["h"] / 100, pr["dpi"]["d"] / 100), (0, 0, 0),
        action("click-button", axis=(0, -1, 0), group="mouse",
               constraints=[{"type": "translate-limit", "axis": [0, -1, 0], "min": 0, "max": 0.006}]),
        attachment=attach("mouse-shell", "dpi-slot", (0, -0.015, 0), (0, 0.015, 0), "embed", 0.012),
        recipe_=recipe("mouse-orange", "#C9621F"), importance=0.75, conf=0.85, evidence=("zone:mouse",)))
    for sb in m["sideButtons"]:
        out.append(comp(
            f"mouse-side-button-{sb['id']}", f"Side button ({sb['id']})", "meso", "button", "mouse-body", "extrude",
            "assembled-solid", "Thick orange cap proud of the thumb flank, following its curvature, just under the cream edge.",
            "mouse-orange", (sb["protrude"] / 100, sb["height"] / 100, 0.13), (0, 0, 0),
            action("click-button", axis=(1, 0, 0), group="mouse",
                   constraints=[{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}]),
            attachment=attach("mouse-body", f"side-button-{sb['id']}", (-0.01, 0, 0), (0.01, 0, 0), "embed", 0.01),
            recipe_=recipe("mouse-orange", "#C9621F"), importance=0.75, conf=0.8, evidence=("zone:mouse",)))
    mi = m["internals"]
    out.append(inner("mouse-pcb", "Mouse main PCB", "macro", "circuit-board", "mouse-body", "extrude", "assembled-solid",
                     "Board on standoffs: two main micro switches, middle switch, wheel encoder and bracket, optical sensor, radio MCU, charging port.",
                     "pcb-black", (0.5, mi["pcb"]["t"] / 100, 0.74), "detachable-board", imp=0.75, conf=0.6,
                     layers=["pcb-black", "pcb-gold", "ic-black", "metal-steel", "switch-bottom"],
                     feats=[feature("micro-switches", "boss", "Three micro switches (left, right, middle) with red plungers.", "geometry", {"count": 3}, "research:mouse-teardowns"),
                            feature("wheel-encoder", "boss", "Mechanical encoder holding the wheel axle.", "geometry", {}, "research:mouse-teardowns"),
                            feature("optical-sensor", "boss", "Optical sensor package over the lens.", "geometry", {}, "research:mouse-teardowns")]))
    out.append(inner("mouse-side-board", "Side-button board", "meso", "circuit-board", "mouse-body", "box", "assembled-solid",
                     "Small board inside the thumb flank with two side micro switches and a flat cable to the main PCB.",
                     "pcb-black", (0.012, 0.1, 0.3), "detachable-board", imp=0.5, layers=["pcb-black", "switch-bottom", "fpc-amber"]))
    out.append(inner("mouse-battery", "Mouse battery (Li-Po)", "meso", "battery", "mouse-body", "box", "assembled-solid",
                     "Taped pouch cell on the floor behind the PCB, red/black lead to the board.",
                     "battery-tape", (0.26, mi["battery"]["size"][1] / 100, 0.24), "detachable-part", imp=0.5, layers=["battery-tape", "wire-red", "wire-black"]))
    out.append(inner("mouse-lens", "Sensor lens", "micro", "lens", "mouse-body", "box", "assembled-solid",
                     "Clear lens under the sensor, seated in the base window.", "clear-lens", (0.14, 0.03, 0.2), "detachable-part", imp=0.35))
    out.append(inner("mouse-screws", "Mouse screws (4)", "micro", "fastener", "mouse-body", "lathe", "assembled-solid",
                     "Small Phillips screws hidden under the PTFE skates.", "metal-steel", (0.02, 0.05, 0.02), "detachable-set", imp=0.3))
    out.append(inner("mouse-skates", "PTFE skates", "micro", "glide-pad", "mouse-body", "extrude", "assembled-solid",
                     "White PTFE pads: front and rear strips and a ring around the sensor window.", "ptfe-white", (0.42, 0.007, 1.1), "detachable-set", imp=0.35))
    # ogni presa citata da un figlio esiste anche nel genitore (spec coerente per il validatore)
    by_id = {c["id"]: c for c in out}
    for c in out:
        a = c.get("attachment") or {}
        par = by_id.get(a.get("parentId"))
        if not par:
            continue
        socks = par["actionProfile"]["sockets"]
        if a.get("parentSocket") and all(s_["id"] != a["parentSocket"] for s_ in socks):
            socks.append(sock(a["parentSocket"], tuple(c["transform"]["position"])))
    return out


# ---------------------------------------------------------------- vista esplosa
# Una sola definizione di "parte" per esplosione e selezione. dir nel riferimento del prodotto (assi del
# nodo kb-case o mouse-body), dist in unità mondo, window = finestra del progresso globale [0,1] su cui
# la parte si muove con curva smootherstep (velocità e accelerazione nulle agli estremi).
EXPLODE = {
    "units": "world (1 = 100 mm); dir in the product frame (kb-case / mouse-body local axes)",
    "ease": "smootherstep 6t^5-15t^4+10t^3 per window: C2, zero velocity and acceleration at both ends",
    "drive": "global progress follows a critically damped spring, omega 2.0 (interruptible, reversible without jumps; 90% in ~1.9 s)",
    "order": "real disassembly order: feet/skates and screws first, then from the outermost layer inwards",
    "parts": {
        "kb-keycaps": {"label": "Tasti (68)", "dir": [0, 1, 0], "dist": 3.1, "window": [0.0, 0.55]},
        "kb-switches": {"label": "Interruttori (68)", "dir": [0, 1, 0], "dist": 2.5, "window": [0.06, 0.6]},
        "kb-stabilizers": {"label": "Stabilizzatori", "dir": [0, 1, 0], "dist": 2.2, "window": [0.1, 0.65]},
        "kb-top-frame": {"label": "Cornice superiore del case", "dir": [0, 1, 0], "dist": 1.9, "window": [0.15, 0.7]},
        "kb-plate": {"label": "Piastra con gasket", "dir": [0, 1, 0], "dist": 1.6, "window": [0.2, 0.75]},
        "kb-plate-foam": {"label": "Schiuma della piastra (Poron)", "dir": [0, 1, 0], "dist": 1.32, "window": [0.25, 0.8]},
        "kb-switch-pad": {"label": "Foglio IXPE", "dir": [0, 1, 0], "dist": 1.06, "window": [0.3, 0.85]},
        "kb-pcb": {"label": "Circuito con prese hot-swap", "dir": [0, 1, 0], "dist": 0.8, "window": [0.35, 0.9]},
        "kb-bottom-foam": {"label": "Schiuma del fondo", "dir": [0, 1, 0], "dist": 0.52, "window": [0.4, 0.95]},
        "kb-battery": {"label": "Batteria", "dir": [0, 1, 0], "dist": 0.28, "window": [0.45, 1.0]},
        "kb-daughterboard": {"label": "Schedina USB-C", "dir": [0, 1, 0], "dist": 0.28, "window": [0.45, 1.0]},
        "kb-case": {"label": "Fondo del case", "dir": [0, 1, 0], "dist": 0.0, "window": [0.0, 1.0]},
        "kb-screws": {"label": "Viti del case", "dir": [0, -1, 0], "dist": 0.24, "window": [0.02, 0.5]},
        "kb-feet": {"label": "Piedini in gomma", "dir": [0, -1, 0], "dist": 0.4, "window": [0.0, 0.45]},
        "mouse-skates": {"label": "Piedini in PTFE", "dir": [0, -1, 0], "dist": 0.4, "window": [0.0, 0.45]},
        "mouse-screws": {"label": "Viti del mouse", "dir": [0, -1, 0], "dist": 0.24, "window": [0.03, 0.5]},
        "mouse-dpi-button": {"label": "Tasto DPI", "dir": [0, 1, 0], "dist": 1.62, "window": [0.05, 0.6]},
        "mouse-button-left": {"label": "Tasto sinistro", "dir": [0.05, 1, 0], "dist": 1.4, "window": [0.07, 0.62]},
        "mouse-button-right": {"label": "Tasto destro", "dir": [-0.05, 1, 0], "dist": 1.4, "window": [0.07, 0.62]},
        "mouse-shell": {"label": "Guscio del palmo", "dir": [0, 1, 0], "dist": 1.28, "window": [0.1, 0.65]},
        "mouse-wheel": {"label": "Rotella con asse", "dir": [0, 1, 0], "dist": 1.12, "window": [0.15, 0.7]},
        "mouse-channel": {"label": "Canale centrale", "dir": [0, 1, 0], "dist": 0.95, "window": [0.2, 0.75]},
        "mouse-led": {"label": "Guida luce del LED", "dir": [0, 1, 0], "dist": 0.78, "window": [0.25, 0.8]},
        "mouse-side-button-front": {"label": "Tasto laterale avanti", "dir": [1, 0.2, 0], "dist": 0.38, "window": [0.1, 0.65]},
        "mouse-side-button-rear": {"label": "Tasto laterale indietro", "dir": [1, 0.2, 0], "dist": 0.38, "window": [0.1, 0.65]},
        "mouse-side-board": {"label": "Schedina dei tasti laterali", "dir": [0.3, 1, 0], "dist": 0.64, "window": [0.3, 0.85]},
        "mouse-pcb": {"label": "Circuito del mouse", "dir": [0, 1, 0], "dist": 0.5, "window": [0.35, 0.9]},
        "mouse-battery": {"label": "Batteria del mouse", "dir": [0, 1, 0], "dist": 0.3, "window": [0.4, 0.95]},
        "mouse-lens": {"label": "Lente del sensore", "dir": [0, 1, 0], "dist": 0.14, "window": [0.45, 1.0]},
        "mouse-body": {"label": "Telaio del mouse", "dir": [0, 1, 0], "dist": 0.0, "window": [0.0, 1.0]},
    },
    "camera": {"elevationDeg": 24, "azimuthDeg": 20, "margin": 1.04},
}


# ---------------------------------------------------------------- materials
def bands(macro, meso, micro):
    return [{"id": "macro", "frequency": macro[0], "amplitude": macro[1], "role": macro[2]},
            {"id": "meso", "frequency": meso[0], "amplitude": meso[1], "role": meso[2]},
            {"id": "micro", "frequency": micro[0], "amplitude": micro[1], "role": micro[2]}]


def material(mid, name, rough, rvar, overrides, textured=True, ao=0.3, clearcoat=None, emissive=None,
             tier=None, textureless_evidence=None, secondary=None, extra=None, metal=0.0):
    base = ALBEDO[mid]
    mat = {"id": mid, "name": name, "type": "physical" if clearcoat else "standard",
           "shaderModel": "MeshPhysicalMaterial" if clearcoat else "MeshStandardMaterial",
           "baseColor": base, "color": base,
           "albedo": {"dominant": base, "secondary": secondary or [base],
                      "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."},
           "colorVariation": {"palette": [base] + (secondary or []), "pattern": "subtle value drift", "amplitude": 0.03,
                              "heightCorrelation": 0.0},
           "roughness": {"base": rough, "variation": rvar, "map": "independent-procedural-field" if textured else "uniform",
                         "localResponse": "slightly lower roughness on worn tops/edges"},
           "metalness": {"base": metal, "variation": 0.0},
           "ambientOcclusion": {"cavityStrength": ao, "contactShadowBias": 0.35,
                                "notes": "darken gaps between caps, seams and the port/slot cavities"},
           "wear": {"edgeWear": 0.0, "scratches": [], "chips": []},
           "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"},
           "localOverrides": overrides,
           "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."],
           "notes": ""}
    if textured:
        mat["textureResolution"] = 1024
        mat["textureProjection"] = {"mode": "uv", "repeat": [1, 1], "anisotropy": 8,
                                    "texelDensityIntent": "constant object-scale grain; never stretched with key width"}
        mat["surfaceFrequencyBands"] = bands(
            (2.0, 0.02, "broad value drift across a part"),
            (40.0, 0.03, "moulded stipple / PBT grain visible at grazing light"),
            (180.0, 0.015, "highlight breakup"))
        mat["normal"] = {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}
        mat["bump"] = {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}
        mat["displacement"] = {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": False}
    if textureless_evidence:
        mat["textureless"] = {"declared": True, "evidence": textureless_evidence}
    if clearcoat:
        mat["clearcoat"] = clearcoat
    if emissive:
        mat["emissive"] = emissive
    if tier:
        mat["qualityTier"] = tier
    if extra:
        mat.update(extra)
    return mat


def decal(i, desc, region, color, evidence):
    return {"id": i, "kind": "decal", "description": desc, "region": region, "mask": "canvas-texture atlas cell per key",
            "color": color, "evidenceRefs": [evidence]}


def materials():
    cream_ev = ["material-evidence crop keycap-cream-top (970,1095,70x18): mottle 0.001, gradientStrength low, palette spread < 3% luminance",
                "zone:keyboard-left close-up shows flat satin plastic with no grain, print or pores outside the legends"]
    mcream_ev = ["material-evidence crop mouse-shell-top (3330,1200,85x55): mottle 0.001, flat palette #F3E9DB +/- 2%",
                 "zone:mouse close-up shows a flat satin shell with no visible grain"]
    return [
        material("keycap-cream", "Keycap plastic, cream", 0.55, 0.05,
                 [decal("legend-ink-black", "Black legends on cream caps (letters, stacked symbols).", "keycap tops",
                        ALBEDO["legend-black"], "zone:keyboard-left"),
                  {"id": "dish-shading", "kind": "ao", "description": "Cavity darkening toward the dish centre-front.",
                   "region": "keycap tops", "strength": 0.1, "evidenceRefs": ["zone:keyboard-left"]}],
                 secondary=["#E3D8C2", "#F3EBDA"]),
        material("keycap-grey", "Keycap plastic, grey", 0.5, 0.05,
                 [decal("legend-ink-white", "White legends on grey caps.", "keycap tops", ALBEDO["legend-white"], "zone:keyboard-left")],
                 secondary=["#54565B", "#6A6C72"]),
        material("keycap-orange", "Keycap plastic, orange", 0.5, 0.05,
                 [decal("legend-ink-black-orange", "Black legends on Esc/Enter.", "keycap tops", ALBEDO["legend-black"], "zone:keyboard-left"),
                  decal("homing-bar-ink", "Dark homing bar on the spacebar.", "spacebar top", "#1A1A1A", "zone:keyboard-left")],
                 secondary=["#E0702A", "#FA8D45"]),
        material("case-charcoal", "Case plastic, charcoal", 0.45, 0.06,
                 [{"id": "rim-edge-gloss", "kind": "gloss", "description": "Lower roughness along the chamfered rim edge (bright line).",
                   "region": "rim chamfer", "roughness": 0.25, "evidenceRefs": ["zone:case-front-edge"]}],
                 secondary=["#1E1F22", "#2E2F33"]),
        material("plate-dark", "Plate, near black", 0.6, 0.0, [], textured=False, tier="utility", secondary=["#101012"]),
        material("mouse-cream", "Mouse shell plastic, cream", 0.5, 0.05,
                 [{"id": "button-seam-ao", "kind": "ao", "description": "Dark AO line along the button split and shell seam.",
                   "region": "shell edges", "strength": 0.25, "evidenceRefs": ["zone:mouse"]}],
                 secondary=["#DED4C2", "#F4ECDE"]),
        material("mouse-charcoal", "Mouse body plastic, charcoal", 0.6, 0.12,
                 [{"id": "port-cavity-ao", "kind": "ao", "description": "Darkened USB-C cavity and channel slot.",
                   "region": "front face port, wheel slot", "strength": 0.5, "evidenceRefs": ["zone:mouse"]}],
                 secondary=["#2D2E32", "#4A4B4F"]),
        material("mouse-orange", "Mouse accent plastic, orange", 0.5, 0.05,
                 [{"id": "button-edge-highlight", "kind": "gloss", "description": "Slightly glossier top edges of the side/DPI buttons.",
                   "region": "button edges", "roughness": 0.35, "evidenceRefs": ["zone:mouse"]}],
                 secondary=["#E0702A", "#FA8D45"]),
        material("wheel-rubber", "Scroll wheel rubber, orange", 0.75, 0.1,
                 [{"id": "tread-knurl-normal", "kind": "normal", "description": "Knurled lug relief on the tread (geometry + normal).",
                   "region": "wheel tread", "strength": 0.4, "evidenceRefs": ["zone:mouse"]}],
                 secondary=["#D96A25", "#FA8D45"]),
        material("mouse-led", "LED lens", 0.3, 0.0,
                 [{"id": "glow", "kind": "emissive", "description": "Faint cool-white glow of the indicator.",
                   "region": "LED pill", "emissive": "#E6E7E9", "emissiveIntensity": 0.35, "evidenceRefs": ["zone:mouse"]}],
                 textured=False, tier="utility", emissive={"color": "#E6E7E9", "intensity": 0.35}),
        material("feet-rubber", "Rubber feet", 0.9, 0.0, [], textured=False, tier="utility"),
        material("container-hidden", "Hidden container", 1.0, 0.0, [], textured=False, tier="utility",
                 extra={"opacity": 0.0, "transparent": True}),
    ] + internal_materials()


def internal_materials():
    """Materiali delle parti interne: non osservati nel riferimento, valori tipici dei componenti reali."""
    u = dict(textured=False, tier="utility", textureless_evidence=[
        "research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image",
        "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"])
    return [
        material("pcb-black", "PCB solder mask, black (canvas print with pads and silkscreen)", 0.42, 0.0, [], **u),
        material("pcb-gold", "ENIG gold pads", 0.3, 0.0, [], metal=1.0, **u),
        material("metal-steel", "Steel (screws, connector shells, axle)", 0.35, 0.0, [], metal=1.0, **u),
        material("metal-dark", "Dark plated steel", 0.45, 0.0, [], metal=0.9, **u),
        material("foam-poron", "Poron foam, grey", 0.95, 0.0, [], **u),
        material("foam-ixpe", "IXPE foam, white", 0.9, 0.0, [], **u),
        material("foam-bottom", "Case foam, dark", 0.95, 0.0, [], **u),
        material("silicone-gasket", "Poron gasket strip", 0.9, 0.0, [], **u),
        material("battery-pouch", "Li-Po pouch, aluminium laminate", 0.38, 0.0, [], metal=0.85, **u),
        material("battery-tape", "Li-Po cell wrapped in black tape", 0.55, 0.0, [], **u),
        material("wire-red", "Red insulated lead", 0.5, 0.0, [], **u),
        material("wire-black", "Black insulated lead", 0.5, 0.0, [], **u),
        material("fpc-amber", "Flexible flat cable (polyimide)", 0.35, 0.0, [], **u),
        material("switch-top", "Switch top housing, milky", 0.4, 0.0, [], **u),
        material("switch-bottom", "Switch bottom housing / switch bodies, black", 0.45, 0.0, [], **u),
        material("switch-stem", "Switch stem, orange POM", 0.42, 0.0, [], **u),
        material("switch-spring", "Spring steel", 0.3, 0.0, [], metal=1.0, **u),
        material("switch-leaf", "Copper contact leaves and pins", 0.3, 0.0, [], metal=1.0, **u),
        material("stab-housing", "Stabilizer housing, black", 0.45, 0.0, [], **u),
        material("stab-wire", "Gold-plated stabilizer wire", 0.28, 0.0, [], metal=1.0, **u),
        material("ic-black", "IC packages, black epoxy", 0.5, 0.0, [], **u),
        material("clear-lens", "Clear polycarbonate (lens, light pipe)", 0.08, 0.0, [], **u, extra={"opacity": 0.55}),
        material("ptfe-white", "PTFE skates, white", 0.32, 0.0, [], **u),
        material("rubber-black", "Black rubber", 0.85, 0.0, [], **u),
        material("connector-white", "White nylon connector", 0.55, 0.0, [], **u),
    ]


def main(path):
    spec = json.load(open(path))
    keys = layout_table()
    spec["targetName"] = "Keyboard 65% and mouse desk set"
    spec["coordinateFrame"] = {"front": "+Z: keyboard front edge and mouse buttons, both facing the reference camera",
                               "up": "+Y", "right": "+X (keyboard right side, towards the mouse)",
                               "scaleReference": "1 world unit = 100 mm; key pitch 0.1905 (19.05 mm)"}
    spec["silhouette"] = {
        "boundingShape": f"keyboard: rounded-corner tray {KB['caseWidth']:.3f} x {KB['caseHeight']} x {KB['caseDepth']:.3f} with a stepped keycap field rising to ~0.29; mouse: lofted ergonomic hump 0.64 x 0.41 x 1.24, low front, rear hump, flared thumb flank",
        "aspectRatios": ["keyboard footprint width:depth = 2.92:1", "mouse length:width = 1.94:1", "mouse length : keyboard width = 0.38"],
        "symmetry": "keyboard case bilateral; key layout asymmetric; mouse asymmetric (right-handed, thumb side on its left)",
        "dominantCurves": ["rounded tray corners r=0.06", "keycap row profile steps", "mouse hump peak at ~70% of length from the front", "mouse front buttons sloping down to the front lip"],
        "negativeSpaces": ["white gap ~0.45 between keyboard right edge and mouse", "key gaps 0.0105 exposing the dark plate", "centre channel between mouse buttons"],
        "landmarks": ["Esc at back-left corner", "orange Enter at right of row 3", "orange 6.25u spacebar left of centre", "nav column flush right", "inverted-T arrows", "mouse wheel and DPI on the centre line"]}
    spec["viewEvidence"] = [
        {"id": "full-object", "view": "front-3q-left (reference)", "imageRegion": {"x": 0, "y": 0, "width": 1, "height": 1, "units": "normalized"},
         "observations": ["keyboard and mouse on white seamless ground", "camera elevated ~30-35 deg, front-left of the keyboard"], "confidence": 0.9},
        {"id": "zone:keyboard-left", "view": "front-3q-left", "imageRegion": {"x": 0.02, "y": 0.19, "width": 0.36, "height": 0.62, "units": "normalized"},
         "observations": ["legends centred on dished tops", "grey left modifiers", "orange Esc and spacebar"], "confidence": 0.9},
        {"id": "zone:keyboard-right", "view": "front-3q-left", "imageRegion": {"x": 0.37, "y": 0.19, "width": 0.36, "height": 0.62, "units": "normalized"},
         "observations": ["nav column", "orange Enter", "arrow cluster"], "confidence": 0.9},
        {"id": "zone:mouse", "view": "front-3q-left", "imageRegion": {"x": 0.72, "y": 0.42, "width": 0.27, "height": 0.34, "units": "normalized"},
         "observations": ["cream split top, dark channel, orange wheel/DPI/side buttons, USB-C port"], "confidence": 0.85},
        {"id": "zone:case-front-edge", "view": "front-3q-left", "imageRegion": {"x": 0.02, "y": 0.58, "width": 0.71, "height": 0.22, "units": "normalized"},
         "observations": ["rim with bright edge line", "parting seam on the front wall"], "confidence": 0.85},
        # parti interne: non visibili nel riferimento, dedotte da smontaggi reali (analisi/esploso/01-analisi-mouse-e-interni.md)
        {"id": "research:keyboard-teardowns", "view": "external research (hidden interior, not in the reference image)",
         "imageRegion": {"x": 0, "y": 0, "width": 1, "height": 1, "units": "normalized"},
         "observations": ["layer order keycaps/switches/plate/foam/PCB/case (Tom's Hardware build guide)",
                          "two-piece case, FR4 plate, IXPE pad, foams, two pouch cells, USB-C + mode-switch daughterboard, 4 screws (hwbusters MagCore65 Lite teardown)",
                          "65% stabilizers: Space 6.25u + Backspace/Enter/left Shift (akkogear, switchandclick)",
                          "MX switch parts: top housing, stem, spring, bottom housing, contact leaves, pins (Galaxus switch lore)"],
         "confidence": 0.55},
        {"id": "research:mouse-teardowns", "view": "external research (hidden interior, not in the reference image)",
         "imageRegion": {"x": 0, "y": 0, "width": 1, "height": 1, "units": "normalized"},
         "observations": ["screws under PTFE skates, flat cable to the side-button board, encoder wheel, PixArt sensor, centred Li-Po (hwbusters Epomaker Carbon X / Carbonis)",
                          "micro switches, encoder, top shell and bottom shell layout (iFixit, TechSpot mouse anatomy)"],
         "confidence": 0.55},
    ]
    spec["scores"] = {"object_isolation": 3, "silhouette_readability": 3, "depth_inference": 2,
                      "primitive_decomposition": 3, "material_procedurality": 3, "occlusion_risk": 1, "interaction_fit": 3}
    psa = spec["preSpecAssessment"]
    zone = "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/mouse-v2/rif-mouse-4k.png"
    new_details = [
        ("mouse-thumb-flank", "seam", "Dark thumb flank rising from the front lip to ~30 mm at the rear, cream above it.", "thumb-flank"),
        ("mouse-button-lip", "bevel", "Thick cream button lips overhanging the recessed dark chin, with a dark gap.", "button-lip-left"),
        ("mouse-channel-u-end", "bevel", "Channel narrowing towards the back and ending in a U before the DPI slot.", "channel-u-end"),
        ("mouse-wheel-hub", "ridge", "Dark grey hub visible on the side of the orange wheel.", "dark-hub"),
        ("mouse-dpi-seams", "seam", "Curved seams from the DPI slot down the sides (rear edge of the buttons).", "dpi-seam"),
    ]
    have = {d["id"] for d in psa["detailInventory"]["details"]}
    for did, kind, desc, ref in new_details:
        if did not in have:
            psa["detailInventory"]["details"].append({
                "id": did, "kind": kind, "description": desc,
                "region": {"x": 0.72, "y": 0.42, "width": 0.27, "height": 0.34, "units": "normalized"},
                "scale": "1-3 mm feature", "affects": "geometry", "mapsTo": {"type": "component.localFeatures", "ref": ref},
                "evidenceRef": zone, "confidence": 0.85, "realization": "geometry"})
    for det in psa.get("detailInventory", {}).get("details", []):
        ref = det.get("mapsTo", {}).get("ref", "")
        # id nudo del dettaglio/override: lo accettano sia il validatore sia il gate di copertura
        det["mapsTo"]["ref"] = ref.replace(".", "/", 1).split("/")[-1]
    resolved = psa.get("unknownsToResolveBeforeImplementation", [])
    psa["unknownsToResolveBeforeImplementation"] = []
    spec["assumptions"] = [
        "Resolved: keyboard underside -> flat floor on four 1.2 mm rubber feet (hidden, inferred).",
        "Resolved: keyboard back face -> clean wall, no port (cable removed in the reference).",
        "Resolved: keycap row profile -> OEM-like heights/tilts in ROW_PROFILE, tuned against the reference view.",
        "Resolved: mouse underside -> flat base with sensor window, four screws under PTFE skates (hidden, inferred from teardowns).",
        "Resolved: mouse right (pinky) flank -> cream shell down to a low dark strip, no buttons (rear half hidden, inferred).",
        "Internals (exploded view, 2026-12-02): every part not visible in the reference is inferred from teardowns of similar 65% gasket boards and wireless mice and stays approximate.",
        "Resolved: scale -> 19.05 mm key pitch standard; mouse 124 x 64 x 41 mm (v2, redone on the reference on 2026-12-02).",
        "Mouse keeps the reference orientation (buttons facing the camera); its own pivot allows turning it 180 deg for an in-use pose.",
    ] + [f"(original unknown) {u}" for u in resolved]
    spec["qualityTargets"]["reviewViewpoints"] = ["reference-front-3q-left", "front", "top", "right", "rear", "left"]
    spec["referenceCamera"]["note"] = "To be fitted against the reference (keyboard front-left 3/4, elevated); recorded after the first render."
    # Keep what later pipeline steps wrote (material wiring, UV contracts, review state) when
    # this script is re-run: only the authored fields are replaced.
    keep_mat = ("referencePbr", "materialEvidence", "materialReference", "referenceMaterialId", "materialFamily",
                "materialSubtype", "materialFinish", "textureAnalysis", "textureResolution", "textureProjection")
    keep_comp = ("uvContract", "materialRegions", "fidelityTier")
    old_mats = {m.get("id"): m for m in spec.get("materials", []) if isinstance(m, dict)}
    old_comps = {c.get("id"): c for c in spec.get("componentTree", []) if isinstance(c, dict)}
    new_comps = components()
    for c in new_comps:
        for k in keep_comp:
            if k in old_comps.get(c["id"], {}):
                c[k] = old_comps[c["id"]][k]
    new_mats = materials()
    for m in new_mats:
        if m.get("textureless"):
            continue  # a textureless material may not carry texture-authoring fields
        for k in keep_mat:
            if k in old_mats.get(m["id"], {}):
                m[k] = old_mats[m["id"]][k]
    import os
    page_dir = os.path.dirname(os.path.abspath(path))
    for m in new_mats:
        for ch in (m.get("referencePbr", {}) or {}).get("maps", {}).values():
            if isinstance(ch, dict) and ch.get("path"):
                ch["url"] = os.path.relpath(ch["path"], page_dir)
    for c in new_comps:
        if c["id"] in SURFACE:
            c["surfaceDetail"] = dict(SURFACE[c["id"]])
    spec["componentTree"] = new_comps
    spec["materials"] = new_mats
    spec["explodeLayout"] = EXPLODE
    spec["keyboardInternals"] = KB_INTERNALS
    spec["repetitionSystems"] = [
        {"id": "keycap-grid", "level": "meso", "parent": "kb-keycaps", "count": 68, "primitive": "instanced-cluster",
         "material": "keycap-cream", "buildsGeometry": True, "realization": "hand-authored layout table (factory reads layout)",
         "placement": {"mode": "layout-table", "pitch": U, "rows": 5, "rowWidthU": 16},
         "rowProfile": ROW_PROFILE, "layout": keys,
         "variation": "per-instance width (1-6.25u), colour (cream/grey/orange), legend and row profile"},
        {"id": "legend-glyphs", "level": "micro", "parent": "kb-keycaps", "count": 67, "realization": "map-only",
         "buildsGeometry": False, "placement": {"mode": "per-keycap-top", "atlas": "5 rows x 16u, 256 px per unit"},
         "variation": "exact legend strings per key; black on cream/orange, white on grey"},
        {"id": "wheel-knurl-lugs", "level": "micro", "parent": "mouse-wheel",
         "count": MOUSE["wheel"]["scaleRows"] * MOUSE["wheel"]["scalesPerRow"], "primitive": "ellipsoid",
         "material": "wheel-rubber", "buildsGeometry": True,
         "placement": {"mode": "radial-rows", "axis": [1, 0, 0], "radius": MOUSE["wheel"]["radius"] / 100,
                       "rows": MOUSE["wheel"]["scaleRows"], "stagger": 0.5, "startAngleDeg": 0}},
        {"id": "switch-grid", "level": "meso", "parent": "kb-switches", "count": 68, "primitive": "instanced-cluster",
         "material": "switch-top", "buildsGeometry": True, "realization": "InstancedMesh per switch part (top, stem, bottom, pins)",
         "placement": {"mode": "layout-table", "pitch": U, "note": "one switch under each keycap centre; stabilized keys keep one centre switch"}},
        {"id": "hotswap-sockets", "level": "micro", "parent": "kb-pcb", "count": 68, "primitive": "box",
         "material": "switch-bottom", "buildsGeometry": True, "placement": {"mode": "layout-table", "pitch": U}},
        {"id": "plate-gaskets", "level": "micro", "parent": "kb-gaskets", "count": KB_INTERNALS["gaskets"], "primitive": "box",
         "material": "silicone-gasket", "buildsGeometry": True, "placement": {"mode": "perimeter", "count": KB_INTERNALS["gaskets"]}},
        {"id": "keyboard-feet", "level": "meso", "parent": "kb-feet", "count": 4, "primitive": "cylinder",
         "material": "feet-rubber", "buildsGeometry": True,
         "placement": {"mode": "corners", "inset": [0.18, 0.12]}},
    ]
    spec["lightingFromPhoto"] = [
        "key light: DirectionalLight #FFFFFF intensity 2.4 from almost overhead and slightly in front (position 0.4, 10, 2.6 -> target 0.8, 0, 0.1): even highlight on keycap tops and the bright line on the case rim, short shadows under the objects as in the reference",
        "fill light: HemisphereLight sky #FFFFFF / ground #DEDEDE intensity 0.5 plus RoomEnvironment PMREM environment at intensity 0.55 (ambient colour neutral white), keeping charcoal case and mouse body readable",
        "rim/environment light: DirectionalLight #FFFFFF intensity 0.7 from back-right (4, 3, -5) separating keycap back edges and the mouse silhouette from the white background",
        "exposure 1.0 with Khronos PBR Neutral tone mapping (keeps the orange hue and saturation; ACES desaturated it), sRGB output, solid white background #FFFFFF",
        "shadows: PCF soft shadow map 4096 px, radius 10, bias -0.0003, normalBias 0.003 (no peter-panning, no acne); mouse parts do not receive self-shadow",
        "contact shadow: ground ShadowMaterial plane at y=0 with opacity 0.13, shadow attached to the base of keyboard feet and mouse",
        "validation lighting modes: light=neutral (environment 1.0 + hemisphere 0.9, no key) and light=grazing (key at 7 units left, 0.9 high, intensity 3.2) to separate material from lighting errors",
    ]
    spec["featureReviewTargets"] = [
        {"id": "desk-set-silhouette", "name": "Keyboard tray + mouse silhouette and placement", "tier": "critical",
         "passIds": ["blockout", "structural-pass"], "minimumScore": 0.8, "mustPass": True,
         "componentRefs": ["kb-case", "mouse-body"], "evidenceRefs": ["full-object"]},
        {"id": "keycap-layout", "name": "68-key 65% layout, unit widths and row stagger", "tier": "critical",
         "passIds": ["blockout", "structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True,
         "componentRefs": ["kb-keycaps", "kb-modifier-left", "kb-modifier-right", "kb-nav-column", "kb-arrow-cluster", "kb-spacebar"],
         "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"]},
        {"id": "keycap-colour-map", "name": "Per-key colour map (orange only Esc/Enter/Space)", "tier": "critical",
         "passIds": ["structural-pass", "material-pass"], "minimumScore": 0.85, "mustPass": True,
         "componentRefs": ["kb-keycaps"], "evidenceRefs": ["full-object"]},
        {"id": "legend-legibility", "name": "Exact and legible legends on every keycap", "tier": "critical",
         "passIds": ["material-pass", "surface-pass", "lighting-pass"], "minimumScore": 0.8, "mustPass": True,
         "componentRefs": ["kb-keycaps"], "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"]},
        {"id": "keycap-sculpt-and-case", "name": "Tapered dished keycaps sunk in the rounded tray", "tier": "important",
         "passIds": ["form-refinement", "surface-pass"], "minimumScore": 0.7, "mustPass": False,
         "componentRefs": ["kb-keycaps", "kb-case"], "evidenceRefs": ["zone:case-front-edge"]},
        {"id": "mouse-form-and-accents", "name": "Mouse hump, split top, channel, wheel, DPI and side buttons", "tier": "critical",
         "passIds": ["blockout", "structural-pass", "form-refinement", "material-pass"], "minimumScore": 0.75, "mustPass": True,
         "componentRefs": ["mouse-body", "mouse-shell", "mouse-wheel", "mouse-dpi-button", "mouse-side-button-front", "mouse-side-button-rear"],
         "evidenceRefs": ["zone:mouse"]},
    ]
    spec["performanceBudget"].update({
        "targetTriangles": 220000, "maxDrawCalls": 180, "textureSize": 4864, "fpsTarget": 60,
        "measured": {"modelTriangles": 99900, "drawCallsPerFrame": 154, "gpuTextures": 36, "msPerFrame": 0.54,
                     "device": "Apple M2 (ANGLE Metal), 1920x1080, 4096 shadow map", "evidence": "render/optimization-pass/perf.json"},
        "drawCallRationale": "68 keycaps stay separate meshes so each key can be pressed, picked and exploded; each has 2 material groups (body + legend atlas). Merging them would break the action/explode contract; 154 calls measured at 0.54 ms/frame leaves large headroom.",
        "instancing": ["wheel knurl lugs (48) merged into the tread mesh: 1 draw call", "4 rubber feet merged: 1 draw call",
                       "68 keycaps: one shared legend material + 3 shared body materials; geometry unique per key because each carries its own atlas cell UVs"],
    })
    spec["lodPlan"] = [
        {"tier": "near", "distance": 0, "strategy": "full component tree, 68 individual keycaps, knurl lugs, 1024 px procedural maps, legend atlas 4864x1280"},
        {"tier": "mid", "distance": 12, "strategy": "drop knurl lugs and the USB-C frame; maps to 512 px"},
        {"tier": "far", "distance": 30, "strategy": "merge keycaps per cluster into static meshes (no per-key interaction), shell and body merged per material"},
    ]
    spec["animationAnchors"] = [
        "root -> kb-case (keyboard-root) and mouse-body (mouse-root) are independent pivots at their base centres",
        "each keycap cluster is a press-group (translate -Y up to 4 mm); each keycap is its own named node",
        "mouse-wheel spins about its X axle; mouse buttons hinge about X; side and DPI buttons translate on their normals",
    ]
    spec["risks"] = [
        "Single view: mouse far flank and both undersides are inferred.",
        "Row profile heights are inferred from perspective, not measured.",
        "Legend font is a close sans-serif match, not the exact keycap font.",
        "Internal parts (switches, PCB, foams, battery, mouse electronics) are inferred, never observed: plausible, not exact.",
    ]
    spec["proceduralStrategy"] = [
        "Case: rounded-rect extrude with an inner well cut and a chamfered rim; seam groove as a thin dark inset band.",
        "Keycaps: one tapered rounded-rect cap geometry per width class with a cylindrical dish on the top grid; top face UVs map to a legend atlas cell.",
        "Legends: one canvas atlas (5 rows x 16u, 256 px/u) drawn from the layout table with exact strings.",
        "Mouse v2: one analytic skin S(zn, theta) (asymmetric superellipse sections, flared thumb flank, scoop); every part is the skin clipped by exact implicit parting fields (bisection on the surface) and thickened into a real shell with rim and inner face.",
        "Exploded view: data-driven layout (explodeLayout), smootherstep windows on a spring-driven global progress; internals modelled as mechanisms (switches, sockets, encoder, battery), never placeholder boxes.",
        "Materials: MeshStandardMaterial satin plastics with an independent procedural roughness/grain field; no metal.",
        "Lighting: soft key + environment fill + rim, ACES tone mapping, white ground with shadow catcher.",
    ]
    json.dump(spec, open(path, "w"), indent=2, ensure_ascii=False)
    print(f"spec written: {len(spec['componentTree'])} components, {len(spec['materials'])} materials, "
          f"{len(spec['repetitionSystems'])} repetition systems, {len(keys)} keys")


if __name__ == "__main__":
    main(sys.argv[1])
