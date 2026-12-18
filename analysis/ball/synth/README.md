# Synthetic ball frames (Blender)

`render_frames.py` renders beach volleyball frames with an exact box on the
ball. It replaces steps 1 and 2 of the [ball pipeline](../README.md) for part
of the dataset: no footage, no SAM 3, no NVIDIA GPU, no wrong boxes to remove.

Each frame draws a new phone camera on a tripod (behind a baseline or beside a
sideline, 26 mm or 0.5x), sun, sky (clear, light haze or overcast), sand
colour, 2 to 4 players and a yellow and blue ball. About 4 balls in 10 are
high against the sky. The ball moves at 0 to 25 m/s, so many are motion
blurred. Some players wear white or yellow caps, which look like the ball.

![What the generator makes](sample_sheet.jpg)

## Run

Needs Blender 5.3 or later. Either use Blender, or install Blender as a Python
package (Python 3.13):

```bash
# with Blender
blender -b -P render_frames.py -- --n 300 --out synth_out/

# or with the bpy package
python3.13 -m venv .venv && source .venv/bin/activate
pip install bpy pillow
python render_frames.py --n 300 --out synth_out/
```

Options: `--width 640 --height 360`, `--samples 24`, `--negatives 0.1`
(share of frames with no ball), `--seed 0`. A different seed gives different
frames, so you can render in parallel and merge.

Speed: about 3 seconds a frame at 640 × 360 on a 4-core CPU, so 300 frames
take about 15 minutes.

## Check, then build the dataset

```bash
python ../check_labels.py --images synth_out/images --coco synth_out/annotations.json --n 50 --out sheet.jpg
python ../make_dataset.py --images synth_out/images --coco synth_out/annotations.json --out dataset/ --keep-empty
```

`check_labels.py` works for DART labels too.

## Use it with real frames, not alone

A model trained only on these frames will learn the look of the render. Do
this:

1. Train on synthetic frames plus all the real labelled frames you have.
2. Test on real frames only, from clips that are not in the training set.
3. Compare against a model trained on the real frames only. Keep the
   synthetic frames only if the score on real frames goes up, above all for
   a ball against bright sky and for a blurred ball.

## Known weak spots

- The players are simple shapes. They are distractors, not people.
- No crowd, trees, buildings or other balls in the background.
- The sand is flat, with no footprints.
- One ball design (yellow and blue). Add other designs if your clubs use them.
- Frames are rendered one at a time. There is no clip with a ball flight.
