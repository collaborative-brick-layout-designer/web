# HD packs

An HD pack holds sharper pictures for the parts of one folder of a parts
library ("Train HD" for `Train`), and who made them. It has no part data: a
part's size, its connections and every layout come from the part itself, so a
pack turned on or off, updated or removed changes nothing but the drawing.

The desktop app reads the same packs. What each field of `pack.json` means,
and the tool that makes packs, are in the desktop repository
(`scripts/hd-parts/README.md`, "HD packs").

## On the server

- **Installing.** Admin › Parts library › Advanced › Install a pack from a
  zip knows an HD pack when it gets one. It goes to
  `PARTS_DIR/hd-packs/<id>/`, not among the libraries. A folder copied there
  by hand is found after "Reload parts" or a restart. There is no database
  row: the folder is the pack.
- **Checks** (`apps/server/src/hdPacks/`). A zip must hold exactly `pack.json`
  and the pictures it names, flat. At most 100 MB zipped, 128 MB unpacked,
  4,000 pictures, 8 MB and 40 million pixels a picture. Anything else, and
  nothing is installed. An uploaded zip can be 36 MB (a request of 48 MiB,
  which a proxy must allow too: README, "request body sizes"); from a web
  address it can be 100 MB. One whose parts no library here has is refused.
- **Which parts get a picture.** A library's own part, in a folder with the
  pack's `parent` name (or a library installed on its own under that name),
  whose own picture is the very one the HD picture was drawn from (SHA-256)
  and a quarter of its size. Parts people made, uploaded or changed keep
  their own.
- **Removing.** A pack goes with its parts when their library is deleted; the
  question names it. People's choice stays with their account and counts again
  if the pack comes back.

- **The list.** Admin › Parts library also offers the packs of
  `<HD_PACKS_URL>/hd-packs.json`, by default the newest release of the
  project's [hd-packs](https://github.com/collaborative-brick-layout-designer/hd-packs)
  repository. GitHub answers with redirects to another host; `safeFetch`
  follows up to 5, https only, and checks each host's address. The list may
  take 10 seconds and 4 MB. When it doesn't come, the page says so with "Try
  again", and the packs installed keep working. `HD_PACKS_URL=` (nothing)
  turns looking off.

| Route | |
|---|---|
| `GET /api/parts/hd-packs` | The packs, and which parts have a picture. Anyone |
| `GET /api/parts/hd-packs/:id` | One pack's credits. Anyone |
| `GET /parts/hd/:id/:hash/:file` | A picture. `hash` changes with the pack, so browsers keep it for a year |
| `GET /api/admin/hd-packs` | What is installed, and on offer |
| `POST /api/admin/hd-packs/:id/install` | Download one from the list |
| `DELETE /api/admin/hd-packs/:id` | Remove one |

The parts catalog and the parts manifest (the desktop's sync) don't list HD
packs.

## In the browser

Which packs a person sees is their preference `hdPacks`, a list of ids, off
to begin with (Settings › HD pictures). It follows the account to their other
tabs and computers; signed out it is kept in the browser. Pages that only
show a layout (a public link, the catalog, an earlier version) have an "HD
pictures" button instead, for visitors without an account. Neither is there
while the server has no pack.

Exports, prints and shared pictures wait for the HD pictures, up to 15
seconds. Pictures kept on the server for everyone (a module's, a catalog
card's) always use the parts' own.

`apps/web/src/parts/hdPictures.ts` picks the picture when a part is drawn: at
up to twice the part's own size one of several smaller copies, made when the
picture arrives, and the full picture only closer than that. Prints and shared
pictures go the same way.
