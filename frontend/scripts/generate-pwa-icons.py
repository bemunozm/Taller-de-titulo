"""
Genera los iconos de la app instalable a partir del logo de la marca
(public/icons/icon-512.png: casas blancas con arco celeste, fondo transparente).

Uso (desde frontend/):  python scripts/generate-pwa-icons.py
Requiere Pillow. Los PNG resultantes se versionan: no se ejecuta en el build.

Salida (public/):
  icons/pwa-192.png, icons/pwa-512.png            "any": logo sobre azul de marca
  icons/pwa-maskable-192.png, pwa-maskable-512.png  "maskable": logo dentro de la zona segura (80 %)
  icons/apple-touch-icon.png (180)                 iOS no admite transparencia
  icons/favicon-64.png                             pestaña del navegador
  icons/badge-96.png                               insignia monocroma de la notificacion (Android)
  favicon.ico                                      16/32/48
No toca icon-192.png ni icon-512.png: los usa el manifest del kiosko.
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
SOURCE = PUBLIC / "icons" / "icon-512.png"
NAVY = (10, 37, 64, 255)  # #0a2540, el azul del pase y del icono de las maquetas


def load_logo() -> Image.Image:
    logo = Image.open(SOURCE).convert("RGBA")
    box = logo.getbbox()
    if box is None:
        raise SystemExit("El logo de origen esta vacio")
    return logo.crop(box)


def tile(size: int, logo: Image.Image, width_ratio: float, rounded: float = 0.0) -> Image.Image:
    """Cuadrado azul con el logo centrado; `rounded` es el radio de esquina (0 = a sangre)."""
    base = Image.new("RGBA", (size, size), NAVY if rounded == 0 else (0, 0, 0, 0))
    if rounded > 0:
        draw = ImageDraw.Draw(base)
        draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=int(size * rounded), fill=NAVY)
    target_w = round(size * width_ratio)
    target_h = round(logo.height * target_w / logo.width)
    resized = logo.resize((target_w, target_h), Image.LANCZOS)
    base.alpha_composite(resized, ((size - target_w) // 2, (size - target_h) // 2 + round(size * 0.015)))
    return base


def badge(size: int, logo: Image.Image) -> Image.Image:
    """Silueta blanca sobre transparente: Android pinta solo el canal alfa."""
    alpha = logo.getchannel("A").point(lambda value: 255 if value > 40 else 0)
    silhouette = Image.new("RGBA", logo.size, (255, 255, 255, 0))
    silhouette.putalpha(alpha)
    target_w = round(size * 0.86)
    target_h = round(logo.height * target_w / logo.width)
    resized = silhouette.resize((target_w, target_h), Image.LANCZOS)
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    base.alpha_composite(resized, ((size - target_w) // 2, (size - target_h) // 2))
    return base


def main() -> None:
    logo = load_logo()
    icons = PUBLIC / "icons"
    # "any": el sistema no recorta, el logo puede ocupar buena parte del ancho.
    for size in (192, 512):
        tile(size, logo, 0.70, rounded=0.0).save(icons / f"pwa-{size}.png", optimize=True)
    # "maskable": el sistema aplica su mascara (circulo/squircle); todo dentro del 80 % central.
    # Mitad de la diagonal del logo = 0,357 * lado, bajo el radio seguro de 0,4.
    for size in (192, 512):
        tile(size, logo, 0.60, rounded=0.0).save(icons / f"pwa-maskable-{size}.png", optimize=True)
    # iOS pinta de negro lo transparente: sin canal alfa.
    tile(180, logo, 0.72, rounded=0.0).convert("RGB").save(icons / "apple-touch-icon.png", optimize=True)
    tile(64, logo, 0.78, rounded=0.2).save(icons / "favicon-64.png", optimize=True)
    badge(96, logo).save(icons / "badge-96.png", optimize=True)
    ico_source = tile(256, logo, 0.78, rounded=0.2)
    ico_source.save(PUBLIC / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])


if __name__ == "__main__":
    main()
