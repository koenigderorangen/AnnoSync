# AnnoSync

AnnoSync is a Zotero 8 plugin that turns PDF annotations into synced Zotero notes.

It is built for a lightweight annotation workflow: highlight or comment in Zotero's PDF reader, and AnnoSync creates or refreshes one managed note per annotation. The generated note can include native Zotero citation spans, internal Zotero links, mirrored annotation tags, and a user-editable template.

## Features

- Automatically creates or updates a managed note for each synced annotation
- Mirrors annotation tags onto the generated note
- Supports native Zotero citation spans in notes
- Lets users customize the note template from the Zotero preferences pane
- Supports color-based sync filters
- Adds a reader context-menu action to resync selected annotations manually
- Uses Zotero's internal links for item and PDF targets

## Install

### From GitHub Releases

1. Open the latest release on [GitHub Releases](../../releases/latest)
2. Download the newest `.xpi` asset, for example `annosync-0.1.xpi`
3. In Zotero 8, open `Tools -> Plugins`
4. Click the gear icon
5. Choose `Install Add-on From File...`
6. Select the downloaded `.xpi`

### From a local build

1. Clone this repository
2. Run `./make-xpi.sh`
3. In Zotero 8, open `Tools -> Plugins`
4. Click the gear icon
5. Choose `Install Add-on From File...`
6. Select the generated `.xpi`

## Usage

After installation, open `Settings -> AnnoSync`.

There you can:

- Turn color filtering on or off
- Choose which annotation colors should sync
- Edit the synced note template

On first install, AnnoSync starts in a safe manual mode:

- the sync filter is enabled
- no colors are selected yet
- automatic syncing stays inactive until you choose at least one color in settings
- manual syncing is still available from the annotation right-click menu

The default compact template is:

```text
{{primaryTextQuoted}} {{citation}}
```

`{{citation}}` already includes Zotero's native parentheses, so it should not be wrapped in extra `(...)`.

## Development

### Clone

```bash
git clone <your-repo-url> annosync
cd annosync
```

### Build

```bash
./make-xpi.sh
```

The build script reads the version from `manifest.json` and creates an `.xpi` named like `annosync-0.1.xpi`.

### Main files

- `manifest.json`: Zotero add-on metadata
- `bootstrap.js`: plugin startup and preference pane registration
- `annotation-note-sync.js`: sync engine, note rendering, tag mirroring, and reader menu integration
- `preferences.xhtml`: settings UI
- `preferences.js`: settings logic
- `prefs.js`: default preference values
- `make-xpi.sh`: local packaging script

### Local workflow

1. Make changes in the plugin files
2. Run `node --check preferences.js`
3. Run `node --check annotation-note-sync.js`
4. Run `./make-xpi.sh`
5. Reinstall the generated `.xpi` in Zotero

## Releases

This repository includes GitHub Actions for CI and release packaging.

- Every push and pull request runs a build check
- Pushing a tag like `v0.1` creates a GitHub Release and uploads the built `.xpi`

Release flow:

```bash
git add .
git commit -m "Release v0.1"
git tag v0.1
git push origin main --tags
```

The release workflow expects the Git tag to match the version in `manifest.json`.

## Notes

- Managed notes are refreshed when the source annotation changes
- Existing user-managed note content inside a managed note will be overwritten on sync
- On first install, automatic sync is inactive until at least one sync color is selected

## References

- [Zotero 8 for Developers](https://www.zotero.org/support/dev/zotero_8_for_developers)
- [Zotero JavaScript API](https://www.zotero.org/support/dev/client_coding/javascript_api)
- [make-it-red sample plugin](https://github.com/zotero/make-it-red)
