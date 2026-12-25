"""Panel-sized export bitmaps. The originals stay in the shared library."""

import io

from PIL import Image, ImageChops, ImageDraw, ImageOps


def normalize_gray(image):
    """Map 16-bit PNG samples to the full 8-bit range before RGB conversion."""
    if image.mode not in ("I", "I;16", "I;16B", "I;16L"):
        return image
    samples = image.convert("I")
    gray = samples.point(lambda x: (x + 128) / 257).convert("L")
    transparent = gray.info.pop("transparency", None)
    if isinstance(transparent, int) and 0 <= transparent <= 65535:
        # Compute the transparency key before two distinct values can round
        # to the same 8-bit shade.
        alpha = bytearray([255]) * 65536
        alpha[transparent] = 0
        gray.putalpha(samples.point(alpha, mode="L"))
    return gray


def export_crop(source, spec):
    """Return (bytes, mime) for an EXIF-oriented source rectangle and optional mask."""
    if not isinstance(spec, dict):
        raise TypeError("Expected a crop specification.")
    box, size, polygon = spec.get("box"), spec.get("size"), spec.get("mask")
    if not (
        isinstance(box, list)
        and len(box) == 4
        and isinstance(size, list)
        and len(size) == 2
        and all(type(n) is int for n in box + size)
    ):
        raise ValueError("Invalid crop dimensions.")
    left, top, right, bottom = box
    w, h = size
    # The longest side of a rotated crop is bounded by the page diagonal.
    if not (0 < w <= min(right - left, 3400) and 0 < h <= min(bottom - top, 3400)):
        raise ValueError("Invalid output size.")
    if polygon is not None and not (
        isinstance(polygon, list)
        and 3 <= len(polygon) <= 12
        and all(
            isinstance(p, list)
            and len(p) == 2
            and all(type(x) in (int, float) and 0 <= x <= 1 for x in p)
            for p in polygon
        )
    ):
        raise ValueError("Invalid panel mask.")
    with Image.open(source, formats=["JPEG", "PNG", "WEBP"]) as original:
        jpeg = original.format == "JPEG"
        profile = (
            original.info.get("icc_profile")
            if original.mode in ("RGB", "RGBA")
            else None
        )
        if original.getexif().get(274, 1) != 1:
            ImageOps.exif_transpose(original, in_place=True)
        if not (
            0 <= left < right <= original.width and 0 <= top < bottom <= original.height
        ):
            raise ValueError("Crop outside the source image.")
        # Pillow resizes RGBA in premultiplied space. Expand palette images
        # before resampling to retain their transparency and smooth edges.
        if (
            original.mode in ("RGB", "RGBA", "L")
            and "transparency" not in original.info
        ):
            image = original.resize(
                (w, h), Image.Resampling.LANCZOS, box=tuple(box), reducing_gap=2.0
            )
        else:
            image = normalize_gray(original.crop(tuple(box)))
            if image.mode != "L":
                image = image.convert("RGBA")
            image = image.resize((w, h), Image.Resampling.LANCZOS, reducing_gap=2.0)
    if polygon is not None:
        mask = Image.new("L", (w, h), 0)
        points = [(x * w, y * h) for x, y in polygon]
        draw = ImageDraw.Draw(mask)
        draw.polygon(points, fill=255)
        # One pixel of bleed for interpolation. The SVG clip defines the exact edge.
        draw.line(points + [points[0]], fill=255, width=3)
        if jpeg:
            # Opaque JPEGs can use the exact SVG clip without an alpha
            # channel. Clear pixels beyond the mask and keep JPEG compression.
            image.paste(0, mask=ImageChops.invert(mask))
        else:
            if "A" in image.getbands():
                mask = ImageChops.multiply(mask, image.getchannel("A"))
            image.putalpha(mask)
            image.paste(0, mask=mask.point(lambda a: 255 if a == 0 else 0))
    image.info.clear()
    if profile:
        image.info["icc_profile"] = profile
    output = io.BytesIO()
    if jpeg:
        if image.mode not in ("RGB", "L"):
            image = image.convert("RGB")
        image.save(
            output, format="JPEG", quality=95, subsampling=0, icc_profile=profile
        )
        return output.getvalue(), "image/jpeg"
    image.save(output, format="PNG", compress_level=5)
    return output.getvalue(), "image/png"
