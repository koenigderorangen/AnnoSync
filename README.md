# AnnoSync

<p align="center">
  <img src="icons/annotation-note-sync.svg" alt="AnnoSync icon" width="128">
</p>

AnnoSync is a Zotero 8/9 plugin that turns PDF annotations into synced Zotero notes.

It is built for a lightweight annotation workflow: highlight or comment in Zotero's PDF reader, and AnnoSync creates or refreshes one managed note per annotation. The generated note can include native Zotero citation spans, internal Zotero links, mirrored annotation tags, and a user-editable template.

## Features

- Automatically creates or updates a managed note for each synced annotation
- Mirrors annotation tags onto the generated note
- Supports native Zotero citation spans in notes
- Lets users customize the note template from the Zotero preferences pane
- Supports color-based sync filters
- Adds a reader context-menu action to resync selected annotations manually
- Uses Zotero's internal links for item and PDF targets
- Deletes the counterpart automatically: removing a highlight deletes its synced note, and removing a synced note deletes the highlight (toggleable in settings)
- Quotes highlighted text with plain `"..."` quotes inside Zotero's native highlight/underline span, colored to match the highlight (50% opacity, same as Zotero's own "Apply Annotation Colors") or underline; changing a highlight's color updates the note's quote color on the next sync
- Tracks the annotation ↔ note link as a Zotero relation instead of only inside the note's HTML, so editing a managed note (adding a line, etc.) no longer breaks the sync link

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
- Turn off automatic deletion sync (on by default) if you don't want removing a highlight or note to remove its counterpart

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
git clone https://github.com/koenigderorangen/AnnoSync.git
cd AnnoSync
```

### Build

```bash
./make-xpi.sh
```

The build script reads the version from `manifest.json` and creates an `.xpi` named like `annosync-0.1.1.xpi`.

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

## Notes

- Managed notes are refreshed when the source annotation changes
- Existing user-managed note content inside a managed note will be overwritten on sync
- On first install, automatic sync is inactive until at least one sync color is selected
- Deleting a highlight deletes its managed note, and deleting a managed note deletes the highlight; moving either one to the trash triggers the same cascade immediately. Permanently erasing a managed note without trashing it first (e.g. via a direct API call) can't be traced back to its highlight, since the note's content is already gone by the time AnnoSync sees the deletion — trash it normally instead.
- The annotation ↔ note link is stored as a Zotero relation on the note (not just in its HTML), so it survives editing the note by hand. On first startup after upgrading from an older AnnoSync version, existing managed notes are resynced once automatically to backfill this relation and pick up the current rendering (quote style, highlight color). This backfill is versioned, not one-shot, so a later AnnoSync update that changes rendering again will trigger it again automatically — you don't need to manually resync every note after every update. A note whose link had already broken under an older version (edited before the relation-based link existed, with no relation and no surviving HTML marker) can't be auto-recovered — resyncing it from the reader's right-click menu will create a fresh managed note alongside it instead of re-linking the edited one.

## References

- [Zotero 8 for Developers](https://www.zotero.org/support/dev/zotero_8_for_developers)
- [Zotero JavaScript API](https://www.zotero.org/support/dev/client_coding/javascript_api)
- [make-it-red sample plugin](https://github.com/zotero/make-it-red)
