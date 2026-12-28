# Folio

A local media gallery addon for [**Curio**](https://github.com/saimdeniz/obsidian-curio). Keep screenshots, video clips, and artwork in your Obsidian vault and browse them alongside your Space notes — without modifying your Markdown files or compressing your images.

## What it does

- **Lossless local storage:** Files are saved directly into your vault as-is (no re-encoding or quality loss). Links between media and notes are stored in the plugin's own index, so your `.md` files stay untouched.
- **Organized gallery tabs:** Browse across **Overview**, **Favorites**, **Screenshots**, **Videos**, **Artwork**, **Albums**, and a standalone **Local** folder tab for unlinked images.
- **Side Inspector strip:** View, upload, favorite, or open screenshots directly inside Curio's Side Inspector for any record.
- **Cinema lightbox:** Fullscreen viewer with mouse-wheel zoom (`100%–400%`), drag-to-pan, keyboard navigation, hide-UI mode (`H`), and quick file details.
- **Smart organization & deduplication:** Optionally organizes uploads into `Space/Record/Category` subfolders and detects duplicate uploads by content hash.
- **Virtual field:** Exposes `folio.mediaCount` to Curio filters, sorting, and Stats widgets.

## Requirements

- **Obsidian** `1.7.0+`
- [**Curio**](https://github.com/saimdeniz/obsidian-curio) `1.1.5+` installed and enabled

## Installation

### Option 1 — BRAT (Recommended)
1. Install the **BRAT** community plugin in Obsidian.
2. Open BRAT settings → **Add Beta plugin** and paste:
   ```text
   https://github.com/saimdeniz/obsidian-folio
   ```
3. Enable **Folio** in **Settings → Community Plugins**, then configure your media folder and Linked Spaces under **Curio → Settings → Addons → Folio**.

### Option 2 — Manual
1. Download `main.js`, `styles.css`, and `manifest.json` from the latest [GitHub Release](https://github.com/saimdeniz/obsidian-folio/releases).
2. Copy them into `<YourVault>/.obsidian/plugins/obsidian-folio/`.
3. Reload Obsidian and enable **Folio**.

## Development

```bash
npm install
npm run typecheck
npm run build
```

## License

[MIT](LICENSE)
