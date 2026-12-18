"""
Render labelled synthetic beach volleyball frames for the ball detector.

Blender knows where the ball is, so every box is exact and no GPU labeller is
needed. Each frame draws a new camera (phone on a tripod), sun, sky haze,
players and ball. The ball is often against bright sky and often blurred,
because those are the cases the generic "sports ball" class misses.

Output is the same as DART's: a folder of JPEGs and one COCO annotations.json
with the category "volleyball". Give both to ../make_dataset.py.

Usage (Blender 5.3+, either form):
    blender -b -P render_frames.py -- --n 300 --out synth_out/
    python render_frames.py --n 300 --out synth_out/      # with `pip install bpy`

Mix these frames with real frames and test on real frames only.
"""

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

COURT_L, COURT_W, NET_X, NET_H = 16.0, 8.0, 8.0, 2.43   # metres; x along the length, net across the middle
BALL_R = 0.105                                          # 66 cm circumference
SKY_K = 0.02                                            # sky brightness scale (tested by eye)
YELLOW, BLUE = (0.95, 0.72, 0.05, 1), (0.02, 0.12, 0.55, 1)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=20, help="frames to render")
    ap.add_argument("--out", default="synth_out", help="output folder")
    ap.add_argument("--width", type=int, default=640)
    ap.add_argument("--height", type=int, default=360)
    ap.add_argument("--samples", type=int, default=24, help="Cycles samples per pixel")
    ap.add_argument("--negatives", type=float, default=0.1, help="share of frames with no ball")
    ap.add_argument("--seed", type=int, default=0)
    return ap.parse_args(argv)


# ---------------------------------------------------------------- materials
def mat(name, color, rough=0.6):
    m = bpy.data.materials.new(name)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = color
    b.inputs["Roughness"].default_value = rough
    return m


def sand_material():
    m = bpy.data.materials.new("sand")
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 3.0
    noise.inputs["Detail"].default_value = 8.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.name = "tint"
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.4
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    bsdf.inputs["Roughness"].default_value = 0.95
    return m


def ball_material():
    """Curved yellow and blue panels, like a common beach ball, from object coordinates."""
    m = bpy.data.materials.new("ball")
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.65
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs[0])

    def op(kind, a, b=None, v=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = kind
        nt.links.new(a, n.inputs[0])
        if b is not None:
            nt.links.new(b, n.inputs[1])
        if v is not None:
            n.inputs[1].default_value = v
        return n.outputs[0]

    ang = op("ARCTAN2", sep.outputs["Y"], sep.outputs["X"])
    wave = op("ADD", op("MULTIPLY", ang, v=3.0), op("MULTIPLY", sep.outputs["Z"], v=25.0))
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    nt.links.new(op("GREATER_THAN", op("SINE", wave), v=0.0), mix.inputs["Factor"])
    mix.inputs["A"].default_value = BLUE
    mix.inputs["B"].default_value = YELLOW
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    return m


# ---------------------------------------------------------------- scene
def box(name, size, loc, material):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.name, o.scale = name, size
    o.data.materials.append(material)
    return o


def build_static():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    bpy.ops.mesh.primitive_plane_add(size=1, location=(NET_X, COURT_W / 2, 0))
    sand = bpy.context.object
    sand.scale = (120, 80, 1)
    sand.data.materials.append(sand_material())

    tape = mat("tape", (0.05, 0.25, 0.75, 1), 0.5)                       # blue court bands
    for name, size, loc in [("line_n", (COURT_L, .05, .01), (NET_X, 0, .005)),
                            ("line_f", (COURT_L, .05, .01), (NET_X, COURT_W, .005)),
                            ("line_a", (.05, COURT_W, .01), (0, COURT_W / 2, .005)),
                            ("line_b", (.05, COURT_W, .01), (COURT_L, COURT_W / 2, .005))]:
        box(name, size, loc, tape)

    post = mat("post", (0.6, 0.6, 0.6, 1), 0.3)
    for y in (-1.0, COURT_W + 1.0):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.05, depth=2.6, location=(NET_X, y, 1.3))
        bpy.context.object.data.materials.append(post)

    bpy.ops.mesh.primitive_grid_add(x_subdivisions=95, y_subdivisions=8, size=1, location=(NET_X, COURT_W / 2, NET_H - 0.5))
    net = bpy.context.object
    net.rotation_euler = (math.pi / 2, 0, math.pi / 2)
    net.scale = (COURT_W + 1.5, 1.0, 1)
    bpy.ops.object.transform_apply(scale=True)                              # else the scale stretches the wire width too
    wire = net.modifiers.new("mesh", "WIREFRAME")
    wire.thickness = 0.006
    net.data.materials.append(mat("net", (0.03, 0.03, 0.03, 1)))
    box("net_band", (.02, COURT_W + 1.5, .07), (NET_X, COURT_W / 2, NET_H - .035), mat("band", (0.9, 0.9, 0.9, 1)))

    bpy.ops.mesh.primitive_plane_add(size=1, location=(NET_X, COURT_W + 70, 0.02))   # sea behind the far side
    sea = bpy.context.object
    sea.scale = (400, 100, 1)
    sea.data.materials.append(mat("sea", (0.05, 0.25, 0.35, 1), 0.08))

    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=BALL_R)
    ball = bpy.context.object
    ball.name = "ball"
    bpy.ops.object.shade_smooth()
    ball.data.materials.append(ball_material())

    bpy.ops.object.light_add(type="SUN")
    sun = bpy.context.object
    sun.data.angle = math.radians(0.6)

    cam_data = bpy.data.cameras.new("cam")
    cam = bpy.data.objects.new("cam", cam_data)
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam_data.sensor_width = 36

    world = bpy.data.worlds.new("sky")
    sc.world = world
    nt = world.node_tree
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_disc = False                                                    # the sun lamp gives the shadows
    haze = nt.nodes.new("ShaderNodeMix")
    haze.data_type = "RGBA"
    haze.name = "haze"
    nt.links.new(sky.outputs["Color"], haze.inputs["A"])
    bg = nt.nodes["Background"]
    nt.links.new(haze.outputs["Result"], bg.inputs["Color"])

    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = True
    sc.render.use_motion_blur = True
    sc.render.motion_blur_shutter = 0.5                                     # half a frame: 1/60 s at 30 fps
    sc.render.fps = 30
    sc.render.image_settings.file_format = "JPEG"
    return dict(sc=sc, ball=ball, sun=sun, cam=cam, sky=sky, haze=haze, sand=sand)


def add_player(rng, x, y, arms_up):
    """A crude player: they only have to look like heads, hats, arms and shirts near the ball."""
    skin = mat("skin", rng.choice([(0.8, 0.6, 0.45, 1), (0.55, 0.36, 0.22, 1), (0.3, 0.18, 0.1, 1)]), 0.5)
    shirt = mat("shirt", rng.choice([(0.9, 0.9, 0.9, 1), (0.9, 0.8, 0.1, 1), (0.1, 0.2, 0.7, 1),
                                     (0.8, 0.1, 0.1, 1), (0.05, 0.05, 0.05, 1)]), 0.7)
    h = rng.uniform(1.65, 1.95)
    z0 = rng.choice([0.0, 0.0, 0.0, rng.uniform(0.2, 0.7)])                 # sometimes in the air
    parts = []
    for side in (-1, 1):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.07, depth=h * 0.48, location=(x, y + side * 0.1, z0 + h * 0.24))
        parts.append((bpy.context.object, skin))
    bpy.ops.mesh.primitive_cylinder_add(radius=0.17, depth=h * 0.33, location=(x, y, z0 + h * 0.64))
    parts.append((bpy.context.object, shirt))
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.11, location=(x, y, z0 + h * 0.9))
    parts.append((bpy.context.object, skin))
    if rng.random() < 0.35:                                                 # white or yellow cap: a ball look-alike
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.12, location=(x, y, z0 + h * 0.93))
        bpy.context.object.scale.z = 0.55
        parts.append((bpy.context.object, mat("cap", rng.choice([(0.92, 0.92, 0.92, 1), (0.95, 0.8, 0.1, 1)]))))
    for side in (-1, 1):
        up = arms_up and rng.random() < 0.8
        bpy.ops.mesh.primitive_cylinder_add(radius=0.045, depth=0.62)
        arm = bpy.context.object
        sh = Vector((x, y + side * 0.2, z0 + h * 0.78))
        a = rng.uniform(-0.4, 0.4) + (0 if up else math.pi)
        arm.rotation_euler = (side * a * 0.3, a, 0)
        arm.location = sh + arm.rotation_euler.to_matrix() @ Vector((0, 0, 0.31))
        parts.append((arm, skin))
    for o, m in parts:
        o.data.materials.append(m)
        o["player"] = 1


# ---------------------------------------------------------------- per frame
def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def sphere_points(c, n=200):
    g = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = 1 - 2 * (i + 0.5) / n
        r = math.sqrt(1 - z * z)
        yield Vector(c) + BALL_R * Vector((r * math.cos(g * i), r * math.sin(g * i), z))


def ball_box(sc, cam, centres, W, H):
    """Pixel box of the ball over the open shutter: the union of its outline at both ends."""
    us, vs = [], []
    for c in centres:
        for p in sphere_points(c):
            q = world_to_camera_view(sc, cam, p)
            if q.z <= 0:
                return None
            us.append(q.x * W)
            vs.append((1 - q.y) * H)
    x0, x1 = max(0, min(us)), min(W, max(us))
    y0, y1 = max(0, min(vs)), min(H, max(vs))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    return [round(x0, 1), round(y0, 1), round(x1 - x0, 1), round(y1 - y0, 1)]


def visible(sc, cam, ball, pos):
    """True if the ball centre is not hidden behind a player, the net or a post."""
    d = Vector(pos) - cam.location
    hit, _, _, _, obj, _ = sc.ray_cast(bpy.context.evaluated_depsgraph_get(), cam.location, d.normalized(), distance=d.length + 1)
    return hit and obj.name == ball.name


def randomise(S, rng, W, H, want_ball):
    sc, cam, ball, sun, sky, haze = (S[k] for k in ("sc", "cam", "ball", "sun", "sky", "haze"))
    for o in [o for o in sc.objects if "player" in o]:
        bpy.data.objects.remove(o)

    # camera: a phone on a tripod behind a baseline or beside a sideline
    if rng.random() < 0.6:
        back = rng.uniform(2, 8)
        cam.location = (-back if rng.random() < 0.5 else COURT_L + back, rng.uniform(1, 7), rng.uniform(1.1, 2.6))
    else:
        cam.location = (rng.uniform(2, 14), -rng.uniform(4, 12), rng.uniform(1.1, 2.6))
    look_at(cam, (rng.uniform(5, 11), rng.uniform(2, 6), rng.uniform(0.8, 2.2)))
    cam.data.lens = rng.choice([26, 26, 26, 24, 28, 14])                    # main camera, sometimes 0.5x

    # sun and sky
    elev, rot = math.radians(rng.uniform(15, 75)), rng.uniform(0, 2 * math.pi)
    sky.sun_elevation, sky.sun_rotation = elev, rot
    sun.rotation_euler = (math.pi / 2 - elev, 0, rot + math.pi / 2)
    sun.data.energy = rng.uniform(2.5, 5.0)
    r = rng.random()                                                        # clear 40 %, light haze 35 %, overcast 25 %
    haze.inputs["Factor"].default_value = 0.0 if r < 0.4 else rng.uniform(0.2, 0.5) if r < 0.75 else rng.uniform(0.6, 0.95)
    k = SKY_K * rng.uniform(0.7, 1.4)
    grey = rng.uniform(0.5, 1.0) / k                                        # haze brightness does not follow the sky strength
    haze.inputs["B"].default_value = (grey, grey, grey * 1.02, 1)
    sc.world.node_tree.nodes["Background"].inputs["Strength"].default_value = k
    sc.view_settings.exposure = rng.uniform(-0.6, 0.6)

    tint = S["sand"].data.materials[0].node_tree.nodes["tint"].color_ramp
    r = rng.uniform(0.6, 0.8)
    base = (r, r * rng.uniform(0.8, 0.88), r * rng.uniform(0.55, 0.66))      # always a sand colour, never green
    tint.elements[0].color = (*[c * 0.75 for c in base], 1)
    tint.elements[1].color = (*base, 1)

    # players: 2 to 4, arms up when the ball is near
    for i in range(rng.randint(2, 4)):
        side = i % 2
        add_player(rng, rng.uniform(1, 7) + side * 8, rng.uniform(1, 7), rng.random() < 0.5)

    # ball: in view, centre not hidden; high against the sky about 4 times in 10
    bpy.context.view_layer.update()
    ball.hide_render = not want_ball
    if not want_ball:
        return None
    for _ in range(200):
        pos = Vector((rng.uniform(-1, 17), rng.uniform(-1, 9),
                      rng.uniform(3, 9) if rng.random() < 0.4 else rng.uniform(0.15, 3)))
        q = world_to_camera_view(sc, cam, pos)
        if q.z > 0 and 0.02 < q.x < 0.98 and 0.02 < q.y < 0.98:
            break
    else:
        return None
    speed = rng.choice([0, rng.uniform(2, 10), rng.uniform(10, 25)])        # still, set or pass, spike
    vel = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1))).normalized() * speed
    step = vel / sc.render.fps
    ball.animation_data_clear()
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"   # straight line over the shutter
    for f, p in ((0, pos - step), (1, pos), (2, pos + step)):
        ball.location = p
        ball.keyframe_insert("location", frame=f)
    ball.rotation_euler = (rng.uniform(0, 6.3), rng.uniform(0, 6.3), rng.uniform(0, 6.3))
    sc.frame_set(1)
    if not visible(sc, cam, ball, pos):
        return None
    half = vel * sc.render.motion_blur_shutter / (2 * sc.render.fps)
    return ball_box(sc, cam, [pos - half, pos + half], W, H)


def main():
    a = parse_args()
    rng = random.Random(a.seed)
    out = Path(a.out)
    (out / "images").mkdir(parents=True, exist_ok=True)
    S = build_static()
    sc = S["sc"]
    sc.render.resolution_x, sc.render.resolution_y = a.width, a.height
    sc.cycles.samples = a.samples

    coco = {"images": [], "annotations": [], "categories": [{"id": 0, "name": "volleyball"}]}
    i = 0
    while i < a.n:
        want = rng.random() >= a.negatives
        box_ = randomise(S, rng, a.width, a.height, want)
        if want and box_ is None:
            continue                                                        # ball hidden or off frame: draw again
        name = f"synth_{a.seed:03d}_{i:05d}.jpg"
        sc.render.image_settings.quality = rng.randint(70, 92)              # phone-like compression
        sc.render.filepath = str((out / "images" / name).resolve())
        bpy.ops.render.render(write_still=True)
        coco["images"].append({"id": i, "file_name": name, "width": a.width, "height": a.height})
        if box_:
            coco["annotations"].append({"id": len(coco["annotations"]), "image_id": i, "category_id": 0,
                                        "bbox": box_, "area": round(box_[2] * box_[3], 1), "iscrowd": 0})
        i += 1
        print(f"frame {i}/{a.n}  ball {box_}", flush=True)
    (out / "annotations.json").write_text(json.dumps(coco))
    print(f"wrote {out / 'annotations.json'}: {len(coco['images'])} images, {len(coco['annotations'])} boxes")


if __name__ == "__main__":
    main()
