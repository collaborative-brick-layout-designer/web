# Uploading a zip of parts

Any signed-in person can add many custom parts at once: Custom parts, Upload
part, "Choose a zip of parts instead" (also in the editor's Parts panel).

- Each `<name>.xml` with a `<name>.gif` or `<name>.png` becomes one of your
  custom parts (the part number is the file name, dots included). A `.gif` is
  8 px a stud; a `.png` uses the XML's `<PixelsPerStud>`, and a hi-res `.png`
  wins over a `.gif` when the XML declares more than 8.
- A `<name>.set.xml` (a `<group>` of SubParts) becomes a set, filed in "My
  sets". This is what the desktop's "Upload to server..." sends.
- `_partlist.txt` and every other file are ignored.
- Uploading a re-exported zip **updates** the parts and sets you already own
  under the same numbers; nothing is copied. Club parts and other people's
  parts are never matched.
- The result lists what was added, updated and skipped, and why.

## How it is checked

The browser unpacks the zip (`apps/web/src/parts/partsZip.ts`) and sends each
part to the same `POST /api/custom-parts` / `PUT /api/custom-parts/:id` as the
single-part dialog, so the server's XML, sprite, size (4 MB a part), quota and
per-person request-rate checks apply to every part. The zip itself is never
sent. The reader refuses, before inflating: more than 2000 entries, a zip over
64 MB, an entry over 4 MB, more than 128 MB unpacked in total, an entry packed
over 200:1 (above 64 KB), path traversal, absolute or drive paths, links,
encrypted entries, ZIP64 and overlapping entries. Entries inflate one at a
time through `DecompressionStream`, counted as they arrive and stopped at the
size the directory declared.
