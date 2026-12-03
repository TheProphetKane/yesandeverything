"""Draw the build drawings for the house pages.

    python scripts/draw-house-builds.py    writes house-plan/dnd-room/dnd-room.svg, house-plan/bins/tote-shelf.svg
                                           and house-plan/bins/box-shelf.svg

The D&D room drawing is a plan view of the studio and the office in the chosen basement layout, turned so the
far foundation wall is at the top: the two closets back to back on the shared wall, the 32-inch connecting door
at the foundation end, the studio's own door off the hall, the boxed post, the beam, the panel and the table.
Sizes follow docs/HOUSE-PLAN-BASEMENT-LAYOUTS.md and are about until the slab is taped.

The tote shelf is Lowe's tote shelf (lowes.com/n/how-to/tote-shelves) resized for the Sterilite 27-gallon tote,
30-1/2 by 20-5/8 by 15-1/4 inches outside: the ladders 22 inches apart instead of 21, the tiers 16-1/2 inches
apart instead of 15, so the posts grow to 67-1/4 inches and the beams to 95-1/2. The 4 by 4 unit holds 16
totes; the 3 by 4, 72 inches wide, holds 12. The box shelf is a plain 2x4 and OSB shelf for cardboard boxes.
scripts/build-house-plan.py places the drawings through its FIGURES table.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

INK, QUIET, EDGE = "#1d2733", "#5a6b7d", "#44556a"
SOUND, CLOSET, GLASS, TINT, WOOD, TOTE = "#d2386c", "#7a5cd6", "#2a9fbf", "#eef3f8", "#c9a36b", "#3d4a5a"


def text(x, y, words, size=11.5, fill=QUIET, anchor="start", weight="400", rotate=None):
    turn = f' transform="rotate({rotate} {x:.1f} {y:.1f})"' if rotate is not None else ""
    words = words.replace("&", "&amp;")
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" text-anchor="{anchor}" '
            f'font-weight="{weight}"{turn}>{words}</text>')


def dnd_room():
    s, ox, oy = 19, 80, 90
    X = lambda f: ox + f * s
    Y = lambda f: oy + f * s

    def box(x1, y1, x2, y2, fill, op=1.0):
        return (f'<rect x="{X(x1):.1f}" y="{Y(y1):.1f}" width="{(x2 - x1) * s:.1f}" height="{(y2 - y1) * s:.1f}" '
                f'fill="{fill}" fill-opacity="{op}"/>')

    def seg(x1, y1, x2, y2, stroke, w, dash=None):
        d = f' stroke-dasharray="{dash}"' if dash else ""
        return (f'<line x1="{X(x1):.1f}" y1="{Y(y1):.1f}" x2="{X(x2):.1f}" y2="{Y(y2):.1f}" stroke="{stroke}" '
                f'stroke-width="{w}"{d}/>')

    out = [
        text(24, 30, "Closets back to back on the shared wall, the door at the foundation end", 15, INK, weight="700"),
        text(24, 50, "Plan view, turned: the far wall at the top, the street at the right, the hall at the bottom. "
                     "Sizes are about until the slab is taped."),
        box(0, 11.85, 31.5, 14.4, TINT),
        text(X(7.6), Y(13.3), "Hall and putting lane, about 3 ft wide", anchor="middle"),
        box(-0.75, -0.75, 32.25, 0, EDGE, 0.55), box(-0.75, 0, 0, 11.85, EDGE, 0.55),
        box(31.5, 0, 32.25, 11.85, EDGE, 0.55),
        text(X(14.2), 67, "Far foundation wall", anchor="middle"),
        text(56, Y(5.7), "Rear wall", anchor="middle", rotate=-90),
        text(706, Y(5.7), "Street wall", anchor="middle", rotate=90),
        box(3.45, -0.75, 6.05, 0, GLASS, 0.7), text(X(4.75), 67, "small high window", 11, anchor="middle"),
        box(23.25, -0.75, 25.85, 0, GLASS, 0.7), text(X(24.55), 67, "small high window", 11, anchor="middle"),
        seg(0, 11.62, 15.2, 11.62, EDGE, 1.25),
        text(X(6.4), Y(6.2), "Office", 15, INK, "middle", "700"),
        text(X(6.4), Y(7.3), "finished in a later phase", anchor="middle"),
        box(12.9, 3.2, 15.2, 11.4, CLOSET, 0.16), seg(12.9, 3.2, 15.2, 3.2, EDGE, 2),
        seg(12.9, 3.2, 12.9, 11.4, CLOSET, 2, "6 4"),
        text(X(14.05) + 4, Y(7.3), "office closet", fill=INK, anchor="middle", rotate=-90),
        box(15.65, 3.2, 17.95, 10.1, CLOSET, 0.16), seg(15.65, 3.2, 17.95, 3.2, EDGE, 2),
        seg(15.65, 10.1, 17.2, 10.1, EDGE, 2), seg(17.95, 3.2, 17.95, 10.1, CLOSET, 2, "6 4"),
        text(X(16.8) + 4, Y(6.65), "minis closet", fill=INK, anchor="middle", rotate=-90),
        box(17.7, 0, 18.2, 11.4, EDGE, 0.4),
        text(X(18.2) + 11, Y(6.65), "beam overhead, boxed", 11, anchor="middle", rotate=-90),
        box(15.2, 0, 15.65, 0.2, SOUND), box(15.2, 3.05, 15.65, 11.85, SOUND),
        box(15.65, 11.4, 19.2, 11.85, SOUND), box(22.2, 11.4, 31.5, 11.85, SOUND),
        f'<path d="M{X(15.2):.1f} {Y(0.2):.1f}H{X(12.35):.1f}" fill="none" stroke="{EDGE}" stroke-width="2"/>',
        f'<path d="M{X(15.2):.1f} {Y(3.05):.1f}A{2.85 * s:.1f} {2.85 * s:.1f} 0 0 1 {X(12.35):.1f} {Y(0.2):.1f}" '
        f'fill="none" stroke="{EDGE}" stroke-width="1.25" stroke-dasharray="3 3"/>',
        text(X(12.0), Y(1.1), "32 in connecting door", fill=INK, anchor="end", weight="700"),
        text(X(12.0), Y(1.9), "hollow core, in a short passage", anchor="end"),
        f'<path d="M{X(19.2):.1f} {Y(11.4):.1f}V{Y(8.4):.1f}" fill="none" stroke="{EDGE}" stroke-width="2"/>',
        f'<path d="M{X(22.2):.1f} {Y(11.4):.1f}A{3 * s:.1f} {3 * s:.1f} 0 0 0 {X(19.2):.1f} {Y(8.4):.1f}" '
        f'fill="none" stroke="{EDGE}" stroke-width="1.25" stroke-dasharray="3 3"/>',
        text(X(20.7), Y(13.9), "studio door, 36 in hollow core", fill=INK, anchor="middle"),
        box(17.2, 10.1, 18.2, 11.1, EDGE, 0.7), seg(17.7, 11.1, 17.7, 12.1, EDGE, 1),
        text(X(17.7), Y(12.7), "post, boxed", anchor="middle"),
        box(18.85, 0, 19.95, 0.35, EDGE, 0.8),
        f'<rect x="{X(18.2):.1f}" y="{Y(0):.1f}" width="{2.5 * s:.1f}" height="{3 * s:.1f}" fill="none" '
        f'stroke="{EDGE}" stroke-width="1" stroke-dasharray="4 3"/>',
        text(X(20.9), Y(0.9), "electrical panel,", fill=INK), text(X(20.9), Y(1.7), "30 by 36 in kept clear"),
        f'<rect x="{X(21.3):.1f}" y="{Y(3.6):.1f}" width="{6.6 * s:.1f}" height="{5.2 * s:.1f}" rx="16" fill="none" '
        f'stroke="{EDGE}" stroke-width="1.25"/>',
        text(X(24.6), Y(6.0), "game table", 13, INK, "middle", "700"),
        text(X(24.6), Y(6.9), "80 by 62 in", anchor="middle"),
        text(X(26.6), Y(10.0), "D&D studio", 15, INK, "middle", "700"),
        text(X(26.6), Y(10.9), "about 11.4 by 15.9 ft", anchor="middle"),
        f'<rect x="80" y="390" width="28" height="9" fill="{SOUND}"/>',
        text(118, 399, "Hall and center walls: 2x4 studs, sound batts, 5/8 in drywall both faces", fill=INK),
        f'<rect x="80" y="412" width="28" height="9" fill="{EDGE}" fill-opacity="0.55"/>',
        text(118, 421, "Foundation wall: the sellers' 2x4 wall, foam board between its studs, R-15 mineral wool", fill=INK),
        f'<rect x="80" y="434" width="28" height="9" fill="{CLOSET}" fill-opacity="0.16"/>',
        f'<line x1="80" y1="438.5" x2="108" y2="438.5" stroke="{CLOSET}" stroke-width="2" stroke-dasharray="6 4"/>',
        text(118, 443, "Closet, 24 in deep; the dashed front is the sliding doors", fill=INK),
        f'<rect x="80" y="456" width="28" height="9" fill="{EDGE}" fill-opacity="0.4"/>',
        text(118, 465, "South steel beam overhead, about where the layout puts it", fill=INK),
    ]
    return svg(760, 484, "The D&D studio and the office, closets back to back, the door at the foundation end", out)


def tote_shelf():
    k = 4.6  # pixels to the inch
    post, gap, rail_t, rail_h, beam_h = 1.5, 22.0, 1.5, 1.5, 3.5  # rails are 2x2 furring
    height, depth = 67.25, 31.75
    width = 5 * post + 4 * gap
    marks = (15.0, 31.5, 48.0, 64.5)
    fx, base = 70, 470  # the front view's left edge and the floor line
    tall = height + 2 * beam_h
    Y = lambda inch: base - inch * k
    out = [
        text(24, 30, "Two tote shelf units: the 4 by 4 shown, 16 totes; the 3 by 4 holds 12", 15, INK, weight="700"),
        text(24, 50, "Lowe's tote shelf, resized for the Sterilite tote. Build one bay first and hang a tote in it "
                     "before cutting the rest."),
        text(fx + width * k / 2, 78, "Front", 13, INK, "middle", "700"),
    ]
    for side in (0, height + beam_h):  # the bottom and top beams, seen end on along the front
        out.append(f'<rect x="{fx:.1f}" y="{Y(side + beam_h):.1f}" width="{width * k:.1f}" height="{beam_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
    for i in range(5):
        x = fx + i * (post + gap) * k
        out.append(f'<rect x="{x:.1f}" y="{Y(beam_h + height):.1f}" width="{post * k:.1f}" height="{height * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
        for m in marks:
            top = beam_h + m
            for dx in ((post,) if i == 0 else (-rail_t,) if i == 4 else (-rail_t, post)):
                out.append(f'<rect x="{x + dx * k:.1f}" y="{Y(top):.1f}" width="{rail_t * k:.1f}" '
                           f'height="{rail_h * k:.1f}" fill="{EDGE}"/>')
        if i < 4:
            for m in marks:  # a tote hung by its lip on the two rails of this bay
                top = beam_h + m
                lx = x + (post + (gap - 20.625) / 2) * k
                body = 13.5
                out.append(f'<rect x="{lx:.1f}" y="{Y(top + 1.75):.1f}" width="{20.625 * k:.1f}" height="{1.75 * k:.1f}" '
                           f'fill="{TOTE}" fill-opacity="0.85"/>')
                out.append(f'<path d="M{lx + 0.9 * k:.1f} {Y(top):.1f}L{lx + 2.2 * k:.1f} {Y(top - body):.1f}'
                           f'H{lx + (20.625 - 2.2) * k:.1f}L{lx + (20.625 - 0.9) * k:.1f} {Y(top):.1f}Z" '
                           f'fill="{TOTE}" fill-opacity="0.18" stroke="{TOTE}" stroke-width="1"/>')
    # dimensions on the front view
    dim_y = base + 22
    out.append(f'<line x1="{fx:.1f}" y1="{dim_y}" x2="{fx + width * k:.1f}" y2="{dim_y}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(fx + width * k / 2, dim_y + 15, "4 by 4: 95-1/2 in wide, five ladders 22 in apart", fill=INK, anchor="middle"))
    short = 3 * (post + gap) + post  # the 3 by 4 stops at the fourth ladder
    out.append(f'<line x1="{fx + short * k:.1f}" y1="{Y(tall) - 6:.1f}" x2="{fx + short * k:.1f}" y2="{base + 6:.1f}" '
               f'stroke="{QUIET}" stroke-width="1" stroke-dasharray="4 3"/>')
    out.append(f'<line x1="{fx:.1f}" y1="{dim_y + 30}" x2="{fx + short * k:.1f}" y2="{dim_y + 30}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(f'<line x1="{fx + short * k:.1f}" y1="{dim_y + 25}" x2="{fx + short * k:.1f}" y2="{dim_y + 35}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(fx + short * k / 2, dim_y + 45, "3 by 4: 72 in wide, four ladders", fill=INK, anchor="middle"))
    hx = fx - 14
    out.append(f'<line x1="{hx}" y1="{Y(0):.1f}" x2="{hx}" y2="{Y(tall):.1f}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(hx - 6, Y(tall / 2), "74-1/4 in tall, beams included", 11, INK, "middle", rotate=-90))

    # the side view: one ladder, its two posts and four rails, the rail marks called out
    sx = fx + width * k + 70
    out.append(text(sx + depth * k / 2, 78, "Side, one ladder", 13, INK, "middle", "700"))
    for side in (0, height + beam_h):
        out.append(f'<rect x="{sx:.1f}" y="{Y(side + beam_h):.1f}" width="{3.5 * k:.1f}" height="{beam_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
        out.append(f'<rect x="{sx + (depth - 3.5) * k:.1f}" y="{Y(side + beam_h):.1f}" width="{3.5 * k:.1f}" '
                   f'height="{beam_h * k:.1f}" fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
    for px in (0, depth - 3.5):
        out.append(f'<rect x="{sx + px * k:.1f}" y="{Y(beam_h + height):.1f}" width="{3.5 * k:.1f}" '
                   f'height="{height * k:.1f}" fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
    for m in marks:
        top = beam_h + m
        out.append(f'<rect x="{sx:.1f}" y="{Y(top):.1f}" width="{depth * k:.1f}" height="{rail_h * k:.1f}" '
                   f'fill="{EDGE}" fill-opacity="0.85"/>')
        out.append(text(sx + depth * k + 8, Y(top) + 4, f"rail top at {fraction(m)} in", 11, INK))
    out.append(f'<line x1="{sx:.1f}" y1="{dim_y}" x2="{sx + depth * k:.1f}" y2="{dim_y}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(sx + depth * k / 2, dim_y + 15, "31-3/4 in deep", fill=INK, anchor="middle"))
    out.append(text(sx, dim_y + 38, "From the post bottom, 16-1/2 in apart.", 11))
    return svg(sx + depth * k + 150, base + 82, "The tote shelf units for 28 Sterilite 27-gallon totes, front and side", out)

def box_shelf():
    """The shelf for cardboard boxes on the bin room's garage wall: 90 inches long, boards 24 deep, six legs
    outside four 2x4 frames, 23/32 OSB boards on the frames, the frame tops at 4, 27, 50 and 73 inches."""
    k = 4.6
    length, deep, leg_h, leg_w, leg_t, rail_h, board = 90.0, 24.0, 73.0, 3.5, 1.5, 3.5, 0.75
    tops = (4.0, 27.0, 50.0, 73.0)
    legs = (0.0, (length - leg_w) / 2, length - leg_w)
    fx, base = 70, 440
    Y = lambda inch: base - inch * k
    out = [
        text(24, 30, "The box shelf: four shelves of cardboard boxes on the garage wall", 15, INK, weight="700"),
        text(24, 50, "2x4 frames and legs, 23/32 in OSB boards. Measure the tallest box before setting the frames."),
        text(fx + length * k / 2, 78, "Front", 13, INK, "middle", "700"),
    ]
    for t in tops:  # each frame's front rail, the board on top of it
        out.append(f'<rect x="{fx:.1f}" y="{Y(t):.1f}" width="{length * k:.1f}" height="{rail_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
        out.append(f'<rect x="{fx:.1f}" y="{Y(t + board):.1f}" width="{length * k:.1f}" height="{board * k:.1f}" '
                   f'fill="#e3c48e" stroke="{EDGE}" stroke-width="0.8"/>')
    for t in tops[:3]:  # medium moving boxes, 18 wide and 16 tall, four to a shelf
        for i in range(4):
            bx = 3.6 + i * 21.6
            out.append(f'<rect x="{fx + bx * k:.1f}" y="{Y(t + board + 16):.1f}" width="{18 * k:.1f}" '
                       f'height="{16 * k:.1f}" fill="#f1e2c6" stroke="#a0784a" stroke-width="1"/>')
    for lx in legs:
        out.append(f'<rect x="{fx + lx * k:.1f}" y="{Y(leg_h):.1f}" width="{leg_w * k:.1f}" height="{leg_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
    dim_y = base + 22
    out.append(f'<line x1="{fx:.1f}" y1="{dim_y}" x2="{fx + length * k:.1f}" y2="{dim_y}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(fx + length * k / 2, dim_y + 15, "90 in long, legs at both ends and the middle", fill=INK, anchor="middle"))
    hx = fx - 14
    out.append(f'<line x1="{hx}" y1="{Y(0):.1f}" x2="{hx}" y2="{Y(leg_h + board):.1f}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(hx - 6, Y((leg_h + board) / 2), "73-3/4 in tall with the top board", 11, INK, "middle", rotate=-90))

    # the side view: the front and back legs, each frame seen from its end, the frame tops called out
    sx = fx + length * k + 70
    full = deep + 2 * leg_t
    out.append(text(sx + full * k / 2, 78, "Side", 13, INK, "middle", "700"))
    for t in tops:
        out.append(f'<rect x="{sx + leg_t * k:.1f}" y="{Y(t):.1f}" width="{deep * k:.1f}" height="{rail_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
        out.append(f'<rect x="{sx + leg_t * k:.1f}" y="{Y(t + board):.1f}" width="{deep * k:.1f}" height="{board * k:.1f}" '
                   f'fill="#e3c48e" stroke="{EDGE}" stroke-width="0.8"/>')
        out.append(text(sx + full * k + 8, Y(t) + 4, f"frame top at {t:.0f} in", 11, INK))
    for px in (0, deep + leg_t):
        out.append(f'<rect x="{sx + px * k:.1f}" y="{Y(leg_h):.1f}" width="{leg_t * k:.1f}" height="{leg_h * k:.1f}" '
                   f'fill="{WOOD}" stroke="{EDGE}" stroke-width="1"/>')
    out.append(f'<line x1="{sx:.1f}" y1="{dim_y}" x2="{sx + full * k:.1f}" y2="{dim_y}" stroke="{QUIET}" stroke-width="1"/>')
    out.append(text(sx + full * k / 2, dim_y + 15, "27 in deep, boards 24", fill=INK, anchor="middle"))
    out.append(text(sx, dim_y + 38, "18-3/4 in clear between shelves.", 11))
    return svg(sx + full * k + 150, base + 66, "The cardboard box shelf, front and side", out)



def fraction(v):
    whole, part = int(v), v - int(v)
    return f"{whole}-1/2" if abs(part - 0.5) < 1e-6 else f"{whole}-1/4" if abs(part - 0.25) < 1e-6 else f"{whole}"


def svg(w, h, label, parts):
    label = label.replace("&", "&amp;")
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.0f} {h:.0f}" width="{w:.0f}" height="{h:.0f}" '
            f'role="img" aria-label="{label}" font-family="Segoe UI, system-ui, sans-serif">\n'
            f'<rect width="100%" height="100%" fill="#ffffff"/>\n' + "\n".join(parts) + "\n</svg>\n")


def main():
    for rel, body in (("house-plan/dnd-room/dnd-room.svg", dnd_room()), ("house-plan/bins/tote-shelf.svg", tote_shelf()),
                      ("house-plan/bins/box-shelf.svg", box_shelf())):
        out = ROOT / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(body, encoding="utf-8", newline="\n")
        print(f"wrote {rel} ({len(body):,} bytes)")


if __name__ == "__main__":
    main()
