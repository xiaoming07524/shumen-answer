from PIL import Image, ImageDraw, ImageFont
import os

out = r"C:\Users\12101\Desktop\chitp-answer-assistant\icons"
os.makedirs(out, exist_ok=True)

def make(size):
    scale = 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # vertical gradient rounded square
    r = int(S * 0.23)
    for y in range(S):
        t = y / max(1, S - 1)
        c = (
            int(29 + (59 - 29) * t),
            int(78 + (130 - 78) * t),
            int(216 + (246 - 216) * t),
            255,
        )
        d.line([(0, y), (S, y)], fill=c)
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
    img.putalpha(mask)
    d = ImageDraw.Draw(img)

    # subtle inner highlight
    d.rounded_rectangle([int(S*0.035), int(S*0.035), S-int(S*0.035), S-int(S*0.035)],
                        radius=int(r*0.9), outline=(255,255,255,40), width=max(1, int(S*0.012)))

    font = None
    for fp in [r"C:\Windows\Fonts\arialbd.ttf", r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\msyhbd.ttc"]:
        if os.path.exists(fp):
            try:
                font = ImageFont.truetype(fp, int(S*0.56))
                break
            except Exception:
                pass
    letter = "A"
    if font:
        bb = d.textbbox((0,0), letter, font=font)
        tw, th = bb[2]-bb[0], bb[3]-bb[1]
        d.text(((S-tw)/2 - bb[0], (S-th)/2 - bb[1] - S*0.03), letter, font=font, fill=(255,255,255,255))
    else:
        d.text((S*0.28, S*0.18), letter, fill=(255,255,255,255))

    # green check badge bottom-right
    br = int(S*0.26)
    bx, by = int(S*0.70), int(S*0.70)
    d.ellipse([bx-br//2, by-br//2, bx+br//2, by+br//2], fill=(34,197,94,255), outline=(255,255,255,255), width=max(1,int(S*0.018)))
    w = max(2, int(S*0.035))
    d.line([(bx-br*0.26, by), (bx-br*0.05, by+br*0.20), (bx+br*0.30, by-br*0.24)], fill=(255,255,255,255), width=w, joint="curve")

    return img.resize((size, size), Image.LANCZOS)

for s in (16, 32, 48, 128):
    make(s).save(os.path.join(out, f"icon{s}.png"))
    print("saved", s)
