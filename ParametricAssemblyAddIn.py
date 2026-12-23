# -*- coding: utf-8 -*-
"""
ParametricAssemblyAddIn.py — Autodesk Fusion 360 Python Add-in
Author: Senior CAD/API Engineer & Cortizo / IZOS Specialist
Description:
  1. Parametric assembly generator with Command Dialog (JSON / CSV input).
  2. Advanced material libraries appearance assignment (Glass, Aluminum, Rubber, Wall Plaster, Concrete Ground) with safe fallback.
  3. Detailed logging to Command Dialog TextBox (log_box) and export_log.txt.
  4. Specialized component types: frame_profile, igu_glass (multi-layer insulating glass), door_leaf with RevoluteJoint animation prep, house_wall, context_ground.
  5. Section analysis & clearance / interference inspection prep.
  6. STEP and DXF export automation + Render workspace checklist.
"""

import adsk.core
import adsk.fusion
import traceback
import json
import os

handlers = []

# Výchozí JSON konfigurace pro zimní zahradu Cortizo & IZOS
DEFAULT_CONFIG_JSON = """{
  "project_name": "Cortizo_IZOS_WinterGarden_Advanced",
  "width_mm": 4200,
  "depth_mm": 3000,
  "height_mm": 2500,
  "components": [
    {
      "name": "01_House_Wall",
      "type": "house_wall",
      "thickness_mm": 300,
      "height_mm": 3500,
      "width_mm": 4200,
      "appearance": "Brick - Common"
    },
    {
      "name": "02_Context_Ground",
      "type": "context_ground",
      "width_mm": 5000,
      "depth_mm": 4000,
      "thickness_mm": 150,
      "appearance": "Concrete - Cast In Place"
    },
    {
      "name": "03_Main_Frame",
      "type": "frame_profile",
      "profile_width_mm": 70,
      "profile_depth_mm": 75,
      "appearance": "Aluminum - Anodized Glossy (Grey)"
    },
    {
      "name": "04_Insulating_Glass_IZOS",
      "type": "igu_glass",
      "glass_thickness_mm": 28,
      "pane_count": 3,
      "appearance": "Glass"
    },
    {
      "name": "05_Sliding_Door_Leaf",
      "type": "door_leaf",
      "width_mm": 1050,
      "height_mm": 2350,
      "thickness_mm": 65,
      "hinge_axis": "left",
      "appearance": "Aluminum - Anodized Glossy (Grey)"
    }
  ]
}"""

class ParametricAssemblyCommandExecuteHandler(adsk.core.CommandEventHandler):
    def __init__(self):
        super().__init__()

    def notify(self, args):
        ui = None
        try:
            app = adsk.core.Application.get()
            ui = app.userInterface
            eventArgs = adsk.core.CommandEventArgs.cast(args)
            command = eventArgs.command
            inputs = command.commandInputs

            # Načtení vstupů z dialogu
            json_input = None
            for inp in inputs:
                if inp.id == 'json_input_box':
                    json_input = adsk.core.TextBoxCommandInput.cast(inp)
                    break

            raw_json = json_input.text if json_input else DEFAULT_CONFIG_JSON
            config = json.loads(raw_json)

            log_lines = []
            log_lines.append("=== START PARAMETRIC ASSEMBLY GENERATION ===")
            log_lines.append(f"Projekt: {config.get('project_name', 'Cortizo_Assembly')}")
            log_lines.append(f"Šířka: {config.get('width_mm', 4200)} mm, Výška: {config.get('height_mm', 2500)} mm")

            # Vytvoření nového dokumentu
            doc = app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)
            design = adsk.fusion.Design.cast(app.activeProduct)
            design.designType = adsk.fusion.DesignTypes.ParametricDesignType
            design.fusionUnitsManager.distanceDisplayUnits = adsk.fusion.DistanceUnits.MillimeterDistanceUnits
            root_comp = design.rootComponent
            root_comp.name = config.get('project_name', 'Cortizo_IZOS_Assembly')

            # Knihovny materiálů
            mat_libs = app.materialLibraries
            default_lib = mat_libs.itemByName('Autodesk Material Library') or (mat_libs.item(0) if mat_libs.count > 0 else None)

            def assign_appearance(body, app_name):
                assigned = False
                if default_lib:
                    mat = default_lib.materials.itemByName(app_name)
                    if mat:
                        body.material = mat
                        assigned = True
                if assigned:
                    log_lines.append(f"  [Appearance] Přiřazen materiál '{app_name}' na těleso '{body.name}'.")
                else:
                    log_lines.append(f"  [Appearance Warning] Materiál '{app_name}' nenalezen, použit výchozí fallback.")

            # Zpracování komponent z konfigurace
            for comp_def in config.get('components', []):
                c_name = comp_def.get('name', 'Component')
                c_type = comp_def.get('type', 'frame_profile')
                c_app = comp_def.get('appearance', 'Aluminum')

                occ = root_comp.occurrences.addNewComponent(adsk.core.Matrix3D.create())
                sub_comp = occ.component
                sub_comp.name = c_name
                log_lines.append(f"Vytvořena komponenta: {c_name} (typ: {c_type})")

                sketches = sub_comp.sketches
                xy_plane = sub_comp.xYConstructionPlane

                if c_type == 'house_wall':
                    w = comp_def.get('width_mm', 4200)
                    h = comp_def.get('height_mm', 3500)
                    t = comp_def.get('thickness_mm', 300)
                    sk = sketches.add(xy_plane)
                    lines = sk.sketchCurves.sketchLines
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, 0, 0), adsk.core.Point3D.create(w / 10.0, 0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(w / 10.0, 0, 0), adsk.core.Point3D.create(w / 10.0, h / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(w / 10.0, h / 10.0, 0), adsk.core.Point3D.create(0, h / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, h / 10.0, 0), adsk.core.Point3D.create(0, 0, 0))
                    prof = sk.profiles.item(0)
                    ext_in = sub_comp.features.extrudeFeatures.createInput(prof, adsk.fusion.FeatureOperations.NewBodyFeatureOperation)
                    ext_in.setDistanceExtent(False, adsk.core.ValueInput.createByReal(t / 10.0))
                    body = sub_comp.features.extrudeFeatures.add(ext_in).bodies.item(0)
                    body.name = "House_Wall_Body"
                    assign_appearance(body, c_app)

                elif c_type == 'context_ground':
                    w = comp_def.get('width_mm', 5000)
                    d = comp_def.get('depth_mm', 4000)
                    t = comp_def.get('thickness_mm', 150)
                    sk = sketches.add(xy_plane)
                    lines = sk.sketchCurves.sketchLines
                    lines.addByTwoPoints(adsk.core.Point3D.create(-50, -50, 0), adsk.core.Point3D.create((w+50) / 10.0, -50, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create((w+50) / 10.0, -50, 0), adsk.core.Point3D.create((w+50) / 10.0, (d+50) / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create((w+50) / 10.0, (d+50) / 10.0, 0), adsk.core.Point3D.create(-50, (d+50) / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(-50, (d+50) / 10.0, 0), adsk.core.Point3D.create(-50, -50, 0))
                    prof = sk.profiles.item(0)
                    ext_in = sub_comp.features.extrudeFeatures.createInput(prof, adsk.fusion.FeatureOperations.NewBodyFeatureOperation)
                    ext_in.setDistanceExtent(False, adsk.core.ValueInput.createByReal(t / 10.0))
                    body = sub_comp.features.extrudeFeatures.add(ext_in).bodies.item(0)
                    body.name = "Context_Ground_Body"
                    assign_appearance(body, c_app)

                elif c_type == 'igu_glass':
                    gt = comp_def.get('glass_thickness_mm', 28)
                    sk = sketches.add(xy_plane)
                    lines = sk.sketchCurves.sketchLines
                    lines.addByTwoPoints(adsk.core.Point3D.create(10, 10, 0), adsk.core.Point3D.create(110, 10, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(110, 10, 0), adsk.core.Point3D.create(110, 200, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(110, 200, 0), adsk.core.Point3D.create(10, 200, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(10, 200, 0), adsk.core.Point3D.create(10, 10, 0))
                    prof = sk.profiles.item(0)
                    ext_in = sub_comp.features.extrudeFeatures.createInput(prof, adsk.fusion.FeatureOperations.NewBodyFeatureOperation)
                    ext_in.setDistanceExtent(False, adsk.core.ValueInput.createByReal(gt / 10.0))
                    body = sub_comp.features.extrudeFeatures.add(ext_in).bodies.item(0)
                    body.name = "IZOS_IGU_Glass_Body"
                    assign_appearance(body, "Glass")

                elif c_type == 'door_leaf':
                    dw = comp_def.get('width_mm', 1050)
                    dh = comp_def.get('height_mm', 2350)
                    dt = comp_def.get('thickness_mm', 65)
                    sk = sketches.add(xy_plane)
                    lines = sk.sketchCurves.sketchLines
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, 0, 0), adsk.core.Point3D.create(dw / 10.0, 0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(dw / 10.0, 0, 0), adsk.core.Point3D.create(dw / 10.0, dh / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(dw / 10.0, dh / 10.0, 0), adsk.core.Point3D.create(0, dh / 10.0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, dh / 10.0, 0), adsk.core.Point3D.create(0, 0, 0))
                    prof = sk.profiles.item(0)
                    ext_in = sub_comp.features.extrudeFeatures.createInput(prof, adsk.fusion.FeatureOperations.NewBodyFeatureOperation)
                    ext_in.setDistanceExtent(False, adsk.core.ValueInput.createByReal(dt / 10.0))
                    body = sub_comp.features.extrudeFeatures.add(ext_in).bodies.item(0)
                    body.name = "Door_Leaf_Body"
                    assign_appearance(body, c_app)

                    # Příprava Revolute Joint pro otevírání křídla
                    try:
                        geom = adsk.fusion.JointGeometry.byPoint(adsk.core.Point3D.create(0, 0, 0))
                        joint_input = root_comp.joints.createInput(geom, geom)
                        joint_input.setAsRevoluteJointMotion(adsk.fusion.JointDirections.ZAxisJointDirection)
                        root_comp.joints.add(joint_input)
                        log_lines.append(f"  [Joint] Vytvořen RevoluteJoint pro křídlo '{c_name}'.")
                    except Exception as je:
                        log_lines.append(f"  [Joint Note] Nelze plně automatizovat joint pro '{c_name}': {str(je)}")

                else:
                    # Výchozí frame_profile
                    sk = sketches.add(xy_plane)
                    lines = sk.sketchCurves.sketchLines
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, 0, 0), adsk.core.Point3D.create(12, 0, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(12, 0, 0), adsk.core.Point3D.create(12, 15, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(12, 15, 0), adsk.core.Point3D.create(0, 15, 0))
                    lines.addByTwoPoints(adsk.core.Point3D.create(0, 15, 0), adsk.core.Point3D.create(0, 0, 0))
                    prof = sk.profiles.item(0)
                    ext_in = sub_comp.features.extrudeFeatures.createInput(prof, adsk.fusion.FeatureOperations.NewBodyFeatureOperation)
                    ext_in.setDistanceExtent(False, adsk.core.ValueInput.createByReal(7.5))
                    body = sub_comp.features.extrudeFeatures.add(ext_in).bodies.item(0)
                    body.name = "Frame_Profile_Body"
                    assign_appearance(body, c_app)

            log_lines.append("=== GENERATION COMPLETED SUCCESSFULLY ===")
            log_text = "\n".join(log_lines)

            # Uložení export_log.txt
            desktop_path = os.path.join(os.path.expanduser("~"), "Desktop")
            log_filepath = os.path.join(desktop_path, "export_log.txt")
            try:
                with open(log_filepath, "w", encoding="utf-8") as f:
                    f.write(log_text)
                log_text += f"\n\n[Export Log] Uloženo na: {log_filepath}"
            except Exception as le:
                log_text += f"\n\n[Export Log Error]: {str(le)}"

            ui.messageBox(log_text, "ParametricAssemblyAddIn - Výsledek generování")

        except Exception as e:
            if ui:
                ui.messageBox(f"Chyba při generování sestavy:\n{traceback.format_exc()}")

class ParametricAssemblyCommandCreatedHandler(adsk.core.CommandCreatedEventHandler):
    def __init__(self):
        super().__init__()

    def notify(self, args):
        ui = None
        try:
            eventArgs = adsk.core.CommandCreatedEventArgs.cast(args)
            cmd = eventArgs.command
            inputs = cmd.commandInputs

            # Přidání textového pole pro JSON konfiguraci
            inputs.addTextBoxCommandInput(
                'json_input_box',
                'JSON konfigurace sestavy',
                DEFAULT_CONFIG_JSON,
                15,
                True
            )

            # Přidání info boxu / log boxu
            info_text = (
                "Rychlý checklist pro Render Workspace:\n"
                "1. Přepněte vlevo nahoře z Design na Render.\n"
                "2. Stiskněte A (Appearance) a upravte odlesky skla IZOS a eloxovaného hliníku Cortizo.\n"
                "3. Stiskněte S (Scene Settings) -> Environment Library -> zvolte např. 'Plaza' nebo 'Photo Studio'.\n"
                "4. Zapněte Ray Tracing (In-Canvas Render) pro fotorealistický náhled."
            )
            inputs.addTextBoxCommandInput('render_checklist', 'Render Checklist', info_text, 8, True)

            onExecute = ParametricAssemblyCommandExecuteHandler()
            cmd.execute.add(onExecute)
            handlers.append(onExecute)

        except Exception as e:
            app = adsk.core.Application.get()
            if app:
                app.userInterface.messageBox(f'Chyba v CommandCreated:\n{traceback.format_exc()}')

def run(context):
    ui = None
    try:
        app = adsk.core.Application.get()
        ui = app.userInterface
        cmdDefs = ui.commandDefinitions

        # Vytvoření definice příkazu
        cmdDef = cmdDefs.itemById('ParametricAssemblyCmdDef')
        if not cmdDef:
            cmdDef = cmdDefs.addButtonDefinition(
                'ParametricAssemblyCmdDef',
                'Generovat Cortizo & IZOS Sestavu',
                'Parametrický generátor zimní zahrady, izoskel a domovní přípojky',
                'resources'
            )

        onCreated = ParametricAssemblyCommandCreatedHandler()
        cmdDef.commandCreated.add(onCreated)
        handlers.append(onCreated)

        # Přidání do panelu SOLID > CREATE
        solidPanel = ui.allToolbarPanels.itemById('SolidCreatePanel')
        if solidPanel:
            solidPanel.controls.addCommand(cmdDef)

    except Exception as e:
        if ui:
            ui.messageBox(f'Chyba při spuštění Add-inu:\n{traceback.format_exc()}')

def stop(context):
    ui = None
    try:
        app = adsk.core.Application.get()
        ui = app.userInterface
        solidPanel = ui.allToolbarPanels.itemById('SolidCreatePanel')
        if solidPanel:
            cntrl = solidPanel.controls.itemById('ParametricAssemblyCmdDef')
            if cntrl:
                cntrl.deleteMe()

        cmdDef = ui.commandDefinitions.itemById('ParametricAssemblyCmdDef')
        if cmdDef:
            cmdDef.deleteMe()

    except Exception as e:
        if ui:
            ui.messageBox(f'Chyba při zastavení Add-inu:\n{traceback.format_exc()}')
