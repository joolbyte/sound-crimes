"""Render the original 16-pixel Sound Crimes mark using the Python standard library."""
from pathlib import Path
import struct
import zlib

PIXELS = (
    "................",
    ".......##.......",
    "......#YY#......",
    "......#YY#......",
    ".....#YYYY#.....",
    ".....#Y#YY#.....",
    "....#YY#MYC#....",
    "....#Y#MMYC#....",
    "...#MM#YMMYC#...",
    "...#YCYYY#CC#...",
    "..#YYY#YY#YYC#..",
    "..#YYYYYYYYYC#..",
    ".#YYYYYYYYYYYC#.",
    ".##############.",
    "................",
    "................",
)
COLORS = {
    ".": (0, 0, 0, 0), "#": (19, 0, 40, 255), "Y": (255, 244, 0, 255),
    "M": (255, 0, 132, 255), "C": (0, 221, 255, 255),
}


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


folder = Path(__file__).resolve().parents[1] / "public" / "icons"
folder.mkdir(exist_ok=True)
for size in (16, 32, 48, 128):
    scale = size // 16
    rows = b"".join((b"\x00" + b"".join(bytes(COLORS[pixel]) * scale for pixel in row)) * scale
                    for row in PIXELS)
    header = struct.pack(">2I5B", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
    (folder / f"{size}.png").write_bytes(png)
