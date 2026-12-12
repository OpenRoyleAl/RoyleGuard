#!/usr/bin/env python3
"""Render the Royle Guard walkthrough video (slow screen walkthrough, CPU only).

Run:  python3 video/build_walkthrough.py /tmp/rgshots2
      -> video/demo.mp4   (site + repo screens, prompt held on every screen)

Screens are real captures of the live site and the repository; every prompt is
printed on the screen for the whole time that screen is shown.
"""
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
W, H = 1280, 720
BAND = 80
BG = (251, 252, 254)
INK = (22, 32, 42)
SOFT = (91, 107, 122)
BLUE = (20, 84, 216)
LINE = (227, 232, 238)

FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"


def font(size):
    return ImageFont.truetype(FONT_PATH, size)


def fit(img):
    """Screenshot -> exactly 1280x640 (aspect-preserving, letterboxed)."""
    img = img.convert("RGB")
    scale = min(W / img.width, 640 / img.height)
    nw, nh = int(img.width * scale), int(img.height * scale)
    canvas = Image.new("RGB", (W, 640), (240, 243, 247))
    canvas.paste(img.resize((nw, nh)), ((W - nw) // 2, (640 - nh) // 2))
    return canvas


def screen(scene_png, prompt, out_path):
    shot = fit(Image.open(scene_png))          # 1280x640 screenshot, letterboxed
    img = Image.new("RGB", (W, H), (16, 26, 36))  # full 1280x720 frame
    img.paste(shot, (0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 640, W, H], fill=(16, 26, 36))
    f = font(24)
    words, lines, cur = prompt.split(), [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if d.textlength(trial, font=f) > W - 60:
            lines.append(cur)
            cur = w
        else:
            cur = trial
    if cur:
        lines.append(cur)
    y = 640 + (BAND - len(lines) * 30) // 2 + 2
    for ln in lines[:2]:
        d.text((30, y), ln, font=f, fill=(235, 241, 247))
        y += 30
    img.save(out_path)


def card(title, sub, out_path, accent=BLUE):
    img = Image.new("RGB", (W, 640 + BAND), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 8], fill=accent)
    d.text((60, 200), title, font=font(46), fill=INK)
    d.text((60, 280), sub, font=font(26), fill=SOFT)
    d.line([60, 360, W - 60, 360], fill=LINE, width=2)
    d.text((60, 390), "guard.openroyleal.com", font=font(24), fill=accent)
    d.rectangle([0, 640, W, H], fill=(16, 26, 36))
    img.save(out_path)


def main():
    shots = sys.argv[1] if len(sys.argv) > 1 else "/tmp/rgshots2"
    scenes = [
        (os.path.join(shots, "_title.png"), "Royle Guard — a slow walkthrough of the product", 8),
        (os.path.join(shots, "s1-hero.png"),
         "1 — Open guard.openroyleal.com. Paste a message, or tap one of the examples.", 14),
        (os.path.join(shots, "s2-result.png"),
         "2 — Press “Check this message”. The verdict comes back in plain words, with what it found.", 16),
        (os.path.join(shots, "s3-looksfor.png"),
         "3 — What it protects against: prompt injection, sensitive details, misinformation by framing.", 14),
        (os.path.join(shots, "s4-how.png"),
         "4 — Pairs well with: rate limits, sandboxing and human approval own the rest.", 14),
        (os.path.join(shots, "s5-footer.png"),
         "5 — Results, and where it fits: NIST AI RMF, Google SAIF, Cloudflare AI Gateway.", 12),
        (os.path.join(shots, "s6-repo.png"),
         "6 — The code lives at github.com/OpenRoyleAl/royle-guard.", 14),
        (os.path.join(shots, "_end.png"),
         "Same message, same numbers, every time — Royle Guard, an OpenRoyleAl product.", 10),
    ]
    card("Royle Guard", "Paste a message. See what it is hiding — in plain words.",
         os.path.join(shots, "_title.png"))
    card("Thank you for watching", "Royle Guard — an OpenRoyleAl product. Same message, same numbers.",
         os.path.join(shots, "_end.png"), accent=(15, 123, 82))

    frames = []
    for i, (png, prompt, dur) in enumerate(scenes, 1):
        out = os.path.join(shots, f"v{i:02d}.png")
        screen(png, prompt, out)
        frames.append((out, dur))

    list_path = os.path.join(shots, "frames.txt")
    with open(list_path, "w") as fh:
        for p, dur in frames:
            fh.write(f"file '{p}'\nduration {dur}\n")
        fh.write(f"file '{frames[-1][0]}'\n")
    out = os.path.join(HERE, "demo.mp4")
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
        "-i", list_path, "-vf", "scale=1280:720,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", "22",
        "-movflags", "+faststart", out], check=True)
    total = sum(d for _, _, d in scenes)
    print(f"wrote {out} — {len(scenes)} screens, {total}s "
          f"({'OK' if total <= 180 else 'TOO LONG'})")


if __name__ == "__main__":
    main()
