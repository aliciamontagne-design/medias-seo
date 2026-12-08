# Génère des images de test dans tests/tmp (nécessite Pillow : pip install pillow)
import math, os
from PIL import Image, ImageDraw
os.makedirs('tests/tmp', exist_ok=True)
w, h = 3000, 2000
noise = Image.effect_noise((w // 4, h // 4), 60).convert('L').resize((w, h), Image.BILINEAR)
im = Image.new('RGB', (w, h)); px = im.load(); sp = noise.load()
for y in range(h):
    for x in range(w):
        n = (sp[x, y] - 128) // 3
        px[x, y] = ((int(120 + 100 * math.sin(x / 400)) + n) & 255, (int(110 + 90 * math.cos(y / 300)) + n) & 255, (x * 255 // w + n) & 255)
im.save('tests/tmp/photo-grande.jpg', quality=95)
p = Image.new('RGBA', (1200, 800), (0, 0, 0, 0)); d = ImageDraw.Draw(p)
d.ellipse((200, 100, 1000, 700), fill=(30, 120, 200, 255)); d.rectangle((500, 300, 700, 500), fill=(255, 200, 0, 128))
p.save('tests/tmp/logo-transparent.png')
im.resize((800, 600)).save('tests/tmp/petite.webp', quality=90)
