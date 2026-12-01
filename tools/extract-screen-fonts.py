#!/usr/bin/env python3
"""Pulls the channel screen's bitmap fonts out of the bucket firmware for the web surface.

    python3 tools/extract-screen-fonts.py FIRMWARE_DIR tools/screen-fonts.json

driver_st7789_font.h holds the 12, 16 and 24 px fonts (6, 8 and 12 columns per character) and
ui/ui_font_big.h the pop-ups' 40 px font (20 columns). Each character is size/2 columns, each column
top to bottom, most significant bit first, ' ' to '~'. Written as base64 per size.
"""
import base64, json, re, sys

def table(text, name):
    m = re.search(name + r"\s*\[[^\]]*\]\s*\[[^\]]*\]\s*=\s*\{(.*?)\};", text, re.S)
    body = re.sub(r"//[^\n]*|/\*.*?\*/", "", m.group(1), flags=re.S)
    return bytes(int(v, 16) for v in re.findall(r"0x[0-9A-Fa-f]{2}", body))

fw = sys.argv[1]
st = open(fw + "/Core/Inc/hardware_drivers/driver_st7789_font.h", encoding="utf-8", errors="replace").read()
big = open(fw + "/Core/Inc/ui/ui_font_big.h", encoding="utf-8", errors="replace").read()
size_big = int(re.search(r"#define UI_FONT_BIG_SIZE\s+(\d+)", big).group(1))
big_name = re.search(r"#define UI_FONT_BIG\s+(\w+)", big).group(1)          # an alias for the table
fonts = {"12": table(st, "gsc_st7789_ascii_1206"), "16": table(st, "gsc_st7789_ascii_1608"),
         "24": table(st, "gsc_st7789_ascii_2412"), str(size_big): table(big, big_name)}
out = {}
for size, data in fonts.items():
    cols = int(size) // 2; bpc = (int(size) + 7) // 8
    assert len(data) == 95 * cols * bpc, (size, len(data), 95 * cols * bpc)
    out[size] = base64.b64encode(data).decode()
    print(f"{size} px: {cols} columns x {bpc} bytes, {len(data)} bytes")
json.dump(out, open(sys.argv[2], "w"))
