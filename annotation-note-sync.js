"use strict";

var AnnotationNoteSync = {
	templatePref: "extensions.annosync.noteTemplate",
	filterByColorPref: "extensions.annosync.filterByColor",
	allowedColorsPref: "extensions.annosync.allowedColors",
	deleteExcludedNotePref: "extensions.annosync.deleteExcludedNote",
	deleteSyncedOnRemovePref: "extensions.annosync.deleteSyncedOnRemove",
	relationBackfillVersionPref: "extensions.annosync.relationBackfillVersion",
	// Bump this whenever a rendering change (quote style, highlight color,
	// etc.) needs every already-synced note regenerated automatically, not
	// just newly-synced ones. Comparing against a stored version (rather
	// than a one-shot "done" flag) makes each bump re-run the backfill for
	// everyone, including users who already ran an earlier version of it.
	currentRelationBackfillVersion: 2,
	settingsMigrationVersionPref: "extensions.annosync.settingsMigrationVersion",
	syncSettingsConfiguredPref: "extensions.annosync.syncSettingsConfigured",
	currentSettingsMigrationVersion: 3,
	defaultTemplate:
		"{{primaryTextQuoted}} {{citation}}",
	defaultAllowedColors: [],
	// Tracks the annotation -> managed note link as a Zotero relation
	// (stored on the note, pointing at the annotation's URI) instead of
	// solely inside the note's HTML content. Zotero's note editor doesn't
	// preserve unrecognized custom HTML attributes once a note is edited,
	// which used to break the link as soon as a user typed anything into a
	// managed note. Relations live in a separate table and survive content
	// edits. Must use one of Zotero.Relations' registered namespace
	// prefixes ('dc', 'owl', 'mendeleyDB', 'zotero') -- an arbitrary prefix
	// makes Zotero.Relations.getByPredicateAndObject() throw.
	sourceAnnotationRelationPredicate: "zotero:annoSyncSourceAnnotation",
	colorAliases: {
		"#ff8c19": "#f19837",
		"#999999": "#aaaaaa",
	},
	colorLabels: {
		"#ffd400": "Yellow",
		"#ff6666": "Red",
		"#5fb236": "Green",
		"#2ea8e5": "Blue",
		"#a28ae5": "Purple",
		"#e56eee": "Magenta",
		"#f19837": "Orange",
		"#aaaaaa": "Gray",
	},
	id: null,
	version: null,
	rootURI: null,
	initialized: false,
	started: false,
	notifierID: null,
	prefObserverIDs: [],
	processingAnnotationIDs: new Set(),
	processingDeletionKeys: new Set(),
	prefResyncTimer: null,
	readerAnnotationContextMenuHandler: null,

	init({ id, version, rootURI }) {
		if (this.initialized) {
			return;
		}

		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		this.readerAnnotationContextMenuHandler = (event) => {
			this.handleReaderAnnotationContextMenu(event);
		};
		this.initialized = true;
	},

	log(message) {
		Zotero.debug("AnnoSync: " + message);
	},

	async start() {
		if (this.started) {
			return;
		}

		this.ensureSettingsMigration();
		this.normalizeStoredTemplatePref();
		this.ensureColorPrefs();

		this.notifierID = Zotero.Notifier.registerObserver(
			this.notifierCallback,
			["item"],
			this.id,
		);
		this.prefObserverIDs = [
			this.templatePref,
			this.filterByColorPref,
			this.allowedColorsPref,
			this.deleteExcludedNotePref,
		].map((prefName) => {
			return Zotero.Prefs.registerObserver(
				prefName,
				() => {
					this.schedulePreferenceResync();
				},
				true,
			);
		});
		if (
			Zotero.Reader
			&& typeof Zotero.Reader.registerEventListener === "function"
			&& this.readerAnnotationContextMenuHandler
		) {
			Zotero.Reader.registerEventListener(
				"createAnnotationContextMenu",
				this.readerAnnotationContextMenuHandler,
				this.id,
			);
		}
		this.started = true;
		this.log("Notifier registered");

		// One-time, non-blocking: backfill the relation-based annotation link
		// onto notes synced by older AnnoSync versions, which only recorded it
		// as HTML content that note editing could silently strip.
		this.ensureRelationBackfill().catch((error) => {
			this.log(
				"Relation backfill failed: "
					+ (error && error.stack ? error.stack : error),
			);
		});
	},

	shutdown() {
		if (this.notifierID) {
			Zotero.Notifier.unregisterObserver(this.notifierID);
			this.notifierID = null;
		}
		for (let observerID of this.prefObserverIDs) {
			Zotero.Prefs.unregisterObserver(observerID);
		}
		this.prefObserverIDs = [];
		if (
			Zotero.Reader
			&& typeof Zotero.Reader.unregisterEventListener === "function"
			&& this.readerAnnotationContextMenuHandler
		) {
			Zotero.Reader.unregisterEventListener(
				"createAnnotationContextMenu",
				this.readerAnnotationContextMenuHandler,
			);
		}
		if (this.prefResyncTimer) {
			clearTimeout(this.prefResyncTimer);
			this.prefResyncTimer = null;
		}
		this.processingAnnotationIDs.clear();
		this.processingDeletionKeys.clear();
		this.started = false;
	},

	schedulePreferenceResync() {
		if (this.prefResyncTimer) {
			clearTimeout(this.prefResyncTimer);
		}
		this.prefResyncTimer = setTimeout(() => {
			this.prefResyncTimer = null;
			this.resyncAllManagedAnnotations().catch((error) => {
				this.log(
					"Preference-driven resync failed: "
						+ (error && error.stack ? error.stack : error),
				);
			});
		}, 600);
	},

	async ensureRelationBackfill() {
		let currentVersion = 0;
		try {
			if (Zotero.Prefs.prefHasUserValue(this.relationBackfillVersionPref, true)) {
				currentVersion = Number(
					Zotero.Prefs.get(this.relationBackfillVersionPref, true) || 0,
				);
			}
		}
		catch (_error) {
			// Treat an unreadable pref as "not done yet" and try the backfill.
		}

		if (currentVersion >= this.currentRelationBackfillVersion) {
			return;
		}

		await this.resyncAllManagedAnnotations();

		try {
			Zotero.Prefs.set(
				this.relationBackfillVersionPref,
				this.currentRelationBackfillVersion,
				true,
			);
		}
		catch (_error) {
			// If this fails to persist, the backfill just runs again next startup.
		}
	},

	async resyncAllManagedAnnotations() {
		this.log("Resyncing managed annotations after preference change");
		for (let library of Zotero.Libraries.getAll()) {
			let items = await Zotero.Items.getAll(library.libraryID, false, false);
			for (let item of items) {
				if (this.isAnnotationItem(item)) {
					await this.syncAnnotationItem(item);
				}
			}
		}
	},

	notifierCallback: {
		notify: async (event, type, ids, extraData) => {
			if (type !== "item") {
				return;
			}

			try {
				if (event === "add" || event === "modify") {
					let items = await Zotero.Items.getAsync(ids);
					for (let item of items) {
						await AnnotationNoteSync.syncAnnotationItem(item);
					}
				}
				// Fires when an item is moved to the trash. Its data (including a
				// managed note's HTML or an annotation's key) is still loadable here,
				// which is what makes the counterpart lookup possible.
				else if (event === "trash") {
					let items = await Zotero.Items.getAsync(ids);
					for (let item of items) {
						await AnnotationNoteSync.handleTrashedItem(item);
					}
				}
				// Fires on permanent erase. The item itself is already gone; only
				// `extraData[id]` (libraryID/key) survives, so this only covers the
				// annotation -> note direction (see handleDeletedItem).
				else if (event === "delete") {
					for (let id of ids) {
						await AnnotationNoteSync.handleDeletedItem(
							id,
							extraData && extraData[id],
						);
					}
				}
			}
			catch (error) {
				AnnotationNoteSync.log(
					"Notifier error: " + (error && error.stack ? error.stack : error),
				);
			}
		},
	},

	handleReaderAnnotationContextMenu(event) {
		if (!event || typeof event.append !== "function") {
			return;
		}

		let annotationKeys = Array.isArray(event.params && event.params.ids)
			? event.params.ids.filter(Boolean)
			: [];
		if (!annotationKeys.length) {
			return;
		}

		let statusLabel = this.buildReaderAnnotationStatusLabel(
			event.reader,
			annotationKeys,
		);
		if (statusLabel) {
			event.append({
				label: statusLabel,
				disabled: true,
				persistent: true,
			});
		}

		event.append({
			label: annotationKeys.length === 1
				? "Resync Annotation Note"
				: "Resync Annotation Notes",
			onCommand: () => {
				this.resyncAnnotationsFromReader(
					event.reader,
					annotationKeys,
				).catch((error) => {
					this.log(
						"Manual annotation resync failed: "
							+ (error && error.stack ? error.stack : error),
					);
				});
			},
		});
	},

	buildReaderAnnotationStatusLabel(reader, annotationKeys) {
		let annotations = this.getReaderAnnotations(reader, annotationKeys);
		if (!annotations.length) {
			return "AnnoSync: status unavailable";
		}

		if (!this.getFilterByColorEnabled()) {
			return "AnnoSync: syncing all annotations";
		}

		let allowedColors = new Set(this.getAllowedColors());
		let matchingCount = annotations.filter((annotation) => {
			let color = this.normalizeColor(annotation && annotation.color);
			return !!color && allowedColors.has(color);
		}).length;

		if (annotations.length === 1) {
			let color = this.normalizeColor(annotations[0] && annotations[0].color);
			let colorLabel = this.getColorLabel(color);
			if (matchingCount === 1) {
				return "AnnoSync: syncing (" + colorLabel + ")";
			}
			return "AnnoSync: not syncing (" + colorLabel + " excluded)";
		}

		return (
			"AnnoSync: "
			+ matchingCount
			+ "/"
			+ annotations.length
			+ " selected annotations currently match the filter"
		);
	},

	getReaderAnnotations(reader, annotationKeys) {
		if (!reader || !reader._state || !Array.isArray(reader._state.annotations)) {
			return [];
		}

		let keySet = new Set(annotationKeys || []);
		return reader._state.annotations.filter((annotation) => keySet.has(annotation.id));
	},

	getColorLabel(color) {
		let normalized = this.normalizeColor(color);
		if (!normalized) {
			return "Unknown color";
		}
		return this.colorLabels[normalized] || normalized;
	},

	async resyncAnnotationsFromReader(reader, annotationKeys) {
		if (!reader || !reader.itemID || !Array.isArray(annotationKeys)) {
			return;
		}

		let attachmentItem = Zotero.Items.get(reader.itemID)
			|| (await Zotero.Items.getAsync(reader.itemID));
		if (!attachmentItem) {
			return;
		}

		for (let annotationKey of annotationKeys) {
			let annotationItem = await Zotero.Items.getByLibraryAndKeyAsync(
				attachmentItem.libraryID,
				annotationKey,
			);
			if (annotationItem) {
				await this.syncAnnotationItem(annotationItem, { forceSync: true });
			}
		}
	},

	// Called when an item is moved to the trash. Cascades removal in both
	// directions: trashing an annotation removes its managed note, and
	// trashing a managed note removes its source annotation.
	async handleTrashedItem(item) {
		if (!item || !this.getDeleteSyncedOnRemoveEnabled()) {
			return;
		}

		if (this.isAnnotationItem(item)) {
			await this.deleteManagedNoteForAnnotation(item);
			return;
		}

		if (typeof item.isNote === "function" && item.isNote()) {
			await this.deleteSourceAnnotationForNote(item);
		}
	},

	// Called when an item is permanently erased. The item itself can no
	// longer be loaded, so this only covers the annotation -> note
	// direction, using the libraryID/key Zotero still hands us in
	// `extraData`. A permanently erased managed note can't be traced back
	// to its source annotation this way, since its content (holding the
	// legacy source marker) is already gone; that direction is instead
	// handled while the note is still in the trash, in handleTrashedItem().
	async handleDeletedItem(id, info) {
		if (!info || !info.libraryID || !info.key || !this.getDeleteSyncedOnRemoveEnabled()) {
			return;
		}

		let cascadeKey = info.libraryID + ":" + info.key;
		if (this.processingDeletionKeys.has(cascadeKey)) {
			return;
		}

		this.processingDeletionKeys.add(cascadeKey);
		try {
			let managedNotes = await Zotero.Relations.getByPredicateAndObject(
				"item",
				this.sourceAnnotationRelationPredicate,
				this.buildItemURI(info.libraryID, info.key),
			);
			if (!managedNotes || !managedNotes.length) {
				let legacyNote = await this.findLegacyManagedNoteBySourceKey(
					info.libraryID,
					info.key,
				);
				managedNotes = legacyNote ? [legacyNote] : [];
			}

			for (let managedNote of managedNotes) {
				if (!managedNote || !managedNote.id) {
					continue;
				}
				await managedNote.eraseTx();
				this.log(
					"Deleted managed note " +
						managedNote.id +
						" because source annotation " +
						cascadeKey +
						" was deleted",
				);
			}
		}
		catch (error) {
			this.log(
				"Failed cascading annotation deletion for " +
					cascadeKey +
					": " +
					(error && error.stack ? error.stack : error),
			);
		}
		finally {
			this.processingDeletionKeys.delete(cascadeKey);
		}
	},

	async deleteSourceAnnotationForNote(noteItem) {
		let sourceKeys = this.getSourceAnnotationKeysFromRelations(noteItem);
		if (!sourceKeys.length) {
			let legacyKey = this.parseLegacySourceAnnotationKey(noteItem);
			if (legacyKey) {
				sourceKeys = [legacyKey];
			}
		}

		for (let sourceKey of sourceKeys) {
			let cascadeKey = sourceKey.libraryID + ":" + sourceKey.key;
			if (this.processingDeletionKeys.has(cascadeKey)) {
				continue;
			}

			this.processingDeletionKeys.add(cascadeKey);
			try {
				let annotationItem = await Zotero.Items.getByLibraryAndKeyAsync(
					sourceKey.libraryID,
					sourceKey.key,
				);
				if (annotationItem && annotationItem.id) {
					await annotationItem.eraseTx();
					this.log(
						"Deleted source annotation " +
							cascadeKey +
							" because its managed note was removed",
					);
				}
			}
			catch (error) {
				this.log(
					"Failed cascading note deletion for " +
						cascadeKey +
						": " +
						(error && error.stack ? error.stack : error),
				);
			}
			finally {
				this.processingDeletionKeys.delete(cascadeKey);
			}
		}
	},

	getSourceAnnotationKeysFromRelations(noteItem) {
		if (!noteItem || typeof noteItem.getRelationsByPredicate !== "function") {
			return [];
		}

		let uris = noteItem.getRelationsByPredicate(this.sourceAnnotationRelationPredicate) || [];
		return uris
			.map((uri) => {
				try {
					return Zotero.URI.getURIItemLibraryKey(uri);
				}
				catch (_error) {
					return null;
				}
			})
			.filter(Boolean);
	},

	// Legacy fallback for notes synced before the annotation link moved to
	// a Zotero relation, when it was only recorded in the note's HTML.
	parseLegacySourceAnnotationKey(noteItem) {
		if (!noteItem || typeof noteItem.getNote !== "function") {
			return null;
		}

		let noteHTML = noteItem.getNote() || "";
		let match = noteHTML.match(/Source annotation key: (\d+):([A-Za-z0-9]+)\./);
		if (!match) {
			return null;
		}

		return { libraryID: Number(match[1]), key: match[2] };
	},

	// Legacy fallback for locating a managed note by scanning note content
	// for the old HTML marker, used only when no relation-based match exists
	// (e.g. a note synced by an older AnnoSync version that hasn't been
	// resynced since, whose annotation was then deleted before that could
	// happen).
	async findLegacyManagedNoteBySourceKey(libraryID, annotationKey) {
		let marker = this.getSourceMarkerForKey(libraryID, annotationKey);
		let items = await Zotero.Items.getAll(libraryID, false, false);
		for (let item of items) {
			if (typeof item.isNote !== "function" || !item.isNote()) {
				continue;
			}
			let noteHTML = item.getNote() || "";
			if (noteHTML.includes(marker)) {
				return item;
			}
		}
		return null;
	},

	buildItemURI(libraryID, key) {
		return Zotero.URI.getLibraryURI(libraryID) + "/items/" + key;
	},

	getDeleteSyncedOnRemoveEnabled() {
		try {
			if (!Zotero.Prefs.prefHasUserValue(this.deleteSyncedOnRemovePref, true)) {
				return true;
			}
			return !!Zotero.Prefs.get(this.deleteSyncedOnRemovePref, true);
		}
		catch (_error) {
			return true;
		}
	},

	async syncAnnotationItem(item, options = {}) {
		if (!this.isAnnotationItem(item)) {
			return;
		}
		if (!item.id || this.processingAnnotationIDs.has(item.id)) {
			return;
		}
		let forceSync = !!options.forceSync;
		if (!forceSync && !this.shouldSyncAnnotation(item)) {
			if (this.getDeleteExcludedNoteEnabled()) {
				await this.deleteManagedNoteForAnnotation(item);
			}
			this.log(
				"Skipping annotation " +
					item.key +
					" because its color is excluded by settings",
			);
			return;
		}

		this.processingAnnotationIDs.add(item.id);
		try {
			let attachmentItem = await this.getAttachmentItem(item);
			if (!attachmentItem) {
				this.log("Skipping annotation without parent attachment: " + item.key);
				return;
			}

			let noteParentItem = await this.getNoteParentItem(attachmentItem);
			let noteItem = await this.findOrCreateManagedNote(item, noteParentItem);
			let noteHTML = this.buildNoteHTML(item, attachmentItem, noteParentItem);

			noteItem.libraryID = item.libraryID;
			if (noteParentItem && noteParentItem.id) {
				noteItem.parentID = noteParentItem.id;
			}

			noteItem.setNote(noteHTML);
			this.ensureManagedNoteRelation(noteItem, item);
			this.syncNoteTags(noteItem, this.getTagNames(item));
			await noteItem.saveTx();
			this.log(
				"Synced note for annotation " + item.key + " -> note " + noteItem.id,
			);
		}
		catch (error) {
			this.log(
				"Failed syncing annotation " +
					item.key +
					": " +
					(error && error.stack ? error.stack : error),
			);
		}
		finally {
			this.processingAnnotationIDs.delete(item.id);
		}
	},

	isAnnotationItem(item) {
		if (!item) {
			return false;
		}
		if (typeof item.isAnnotation === "function") {
			return item.isAnnotation();
		}
		if (item.itemType === "annotation") {
			return true;
		}
		try {
			return item.itemTypeID === Zotero.ItemTypes.getID("annotation");
		}
		catch (_error) {
			return false;
		}
	},

	async getAttachmentItem(annotationItem) {
		if (annotationItem.parentItem) {
			return annotationItem.parentItem;
		}
		if (annotationItem.parentID) {
			return Zotero.Items.get(annotationItem.parentID)
				|| (await Zotero.Items.getAsync(annotationItem.parentID));
		}
		return null;
	},

	shouldSyncAnnotation(annotationItem) {
		if (!this.getFilterByColorEnabled()) {
			return true;
		}

		let allowedColors = new Set(this.getAllowedColors());
		if (!allowedColors.size) {
			return false;
		}

		let annotationColor = this.normalizeColor(
			this.getAnnotationField(annotationItem, "annotationColor"),
		);
		return !!annotationColor && allowedColors.has(annotationColor);
	},

	async getNoteParentItem(attachmentItem) {
		if (!attachmentItem) {
			return null;
		}
		if (attachmentItem.parentItem) {
			return attachmentItem.parentItem;
		}
		if (attachmentItem.parentID) {
			return Zotero.Items.get(attachmentItem.parentID)
				|| (await Zotero.Items.getAsync(attachmentItem.parentID));
		}
		return null;
	},

	async findOrCreateManagedNote(annotationItem, noteParentItem) {
		let existingNote = await this.findManagedNote(annotationItem, noteParentItem);
		if (existingNote) {
			return existingNote;
		}

		let noteItem = new Zotero.Item("note");
		noteItem.libraryID = annotationItem.libraryID;
		if (noteParentItem && noteParentItem.id) {
			noteItem.parentID = noteParentItem.id;
		}
		return noteItem;
	},

	async findManagedNote(annotationItem, noteParentItem) {
		let annotationURI = Zotero.URI.getItemURI(annotationItem);
		let relatedNotes = await Zotero.Relations.getByPredicateAndObject(
			"item",
			this.sourceAnnotationRelationPredicate,
			annotationURI,
		);
		if (relatedNotes && relatedNotes.length) {
			return relatedNotes[0];
		}

		// Fall back to the legacy HTML-marker lookup for notes synced by an
		// older version of AnnoSync, before the annotation link was tracked
		// as a Zotero relation instead of embedded in the note's HTML
		// content. The caller re-saves the note after this, which backfills
		// the relation via ensureManagedNoteRelation().
		return this.findLegacyManagedNote(annotationItem, noteParentItem);
	},

	async findLegacyManagedNote(annotationItem, noteParentItem) {
		if (!noteParentItem || typeof noteParentItem.getNotes !== "function") {
			return null;
		}

		let marker = this.getSourceMarker(annotationItem);
		for (let noteID of noteParentItem.getNotes()) {
			let noteItem = await Zotero.Items.getAsync(noteID);
			if (!noteItem || typeof noteItem.getNote !== "function") {
				continue;
			}

			let currentNoteHTML = noteItem.getNote() || "";
			if (currentNoteHTML.includes(marker)) {
				return noteItem;
			}
		}

		return null;
	},

	// Adds (and, if stale, removes) the Zotero relation that links a managed
	// note back to its source annotation. Stored on the note, not the
	// annotation, so cascading deletes and re-syncs can find the note by
	// annotation URI without depending on the note's HTML content.
	ensureManagedNoteRelation(noteItem, annotationItem) {
		let annotationURI = Zotero.URI.getItemURI(annotationItem);
		let existingURIs = noteItem.getRelationsByPredicate(
			this.sourceAnnotationRelationPredicate,
		);
		for (let uri of existingURIs) {
			if (uri !== annotationURI) {
				noteItem.removeRelation(this.sourceAnnotationRelationPredicate, uri);
			}
		}
		noteItem.addRelation(this.sourceAnnotationRelationPredicate, annotationURI);
	},

	async deleteManagedNoteForAnnotation(annotationItem) {
		let attachmentItem = await this.getAttachmentItem(annotationItem);
		if (!attachmentItem) {
			return;
		}

		let noteParentItem = await this.getNoteParentItem(attachmentItem);
		let managedNote = await this.findManagedNote(annotationItem, noteParentItem);
		if (!managedNote || !managedNote.id) {
			return;
		}

		await managedNote.eraseTx();
		this.log(
			"Deleted managed note " +
				managedNote.id +
				" for excluded annotation " +
				annotationItem.key,
		);
	},

	buildNoteHTML(annotationItem, attachmentItem, noteParentItem) {
		let template = this.getNoteTemplate();
		let context = this.buildTemplateContext(
			annotationItem,
			attachmentItem,
			noteParentItem,
		);
		let renderedHTML = this.renderTemplate(template, context);

		return this.wrapManagedNoteHTML(
			renderedHTML,
			context.metadataCitationItems,
			annotationItem,
		);
	},

	getSourceMarker(annotationItem) {
		return this.getSourceMarkerForKey(annotationItem.libraryID, annotationItem.key);
	},

	getSourceMarkerForKey(libraryID, annotationKey) {
		return (
			"Managed by AnnoSync. Source annotation key: "
			+ libraryID
			+ ":"
			+ annotationKey
			+ "."
		);
	},

	getAnnotationField(annotationItem, fieldName) {
		if (annotationItem[fieldName] !== undefined && annotationItem[fieldName] !== null) {
			return annotationItem[fieldName];
		}

		if (typeof annotationItem.getField === "function") {
			try {
				let value = annotationItem.getField(fieldName);
				if (value !== undefined && value !== null) {
					return value;
				}
			}
			catch (_error) {
				// Ignore missing-field errors and fall back to an empty string.
			}
		}

		return "";
	},

	getNoteTemplate() {
		try {
			return this.normalizeTemplate(String(Zotero.Prefs.get(this.templatePref, true) || ""));
		}
		catch (_error) {
			return this.defaultTemplate;
		}
	},

	getFilterByColorEnabled() {
		try {
			if (!this.hasConfiguredSyncSettings()) {
				return true;
			}
			return this.normalizeFilterByColorPref(
				Zotero.Prefs.get(this.filterByColorPref, true),
			);
		}
		catch (_error) {
			return true;
		}
	},

	getAllowedColors() {
		try {
			if (!this.hasConfiguredSyncSettings()) {
				return [...this.defaultAllowedColors];
			}
			let colors = this.normalizeColorList(
				Zotero.Prefs.get(this.allowedColorsPref, true) || "",
			);
			return colors.length ? colors : [...this.defaultAllowedColors];
		}
		catch (_error) {
			return [...this.defaultAllowedColors];
		}
	},

	getDeleteExcludedNoteEnabled() {
		try {
			if (!this.hasConfiguredSyncSettings()) {
				return false;
			}
			return !!Zotero.Prefs.get(this.deleteExcludedNotePref, true);
		}
		catch (_error) {
			return false;
		}
	},

	hasConfiguredSyncSettings() {
		try {
			if (!Zotero.Prefs.prefHasUserValue(this.syncSettingsConfiguredPref, true)) {
				return false;
			}
			return !!Zotero.Prefs.get(this.syncSettingsConfiguredPref, true);
		}
		catch (_error) {
			return false;
		}
	},

	normalizeStoredTemplatePref() {
		try {
			let currentTemplate = String(
				Zotero.Prefs.get(this.templatePref, true) || this.defaultTemplate
			);
			let normalizedTemplate = this.normalizeTemplate(currentTemplate);
			if (normalizedTemplate !== currentTemplate) {
				Zotero.Prefs.set(this.templatePref, normalizedTemplate, true);
			}
		}
		catch (_error) {}
	},

	ensureColorPrefs() {
		try {
			if (!Zotero.Prefs.prefHasUserValue(this.filterByColorPref, true)) {
				Zotero.Prefs.set(this.filterByColorPref, true, true);
			}
			else if (
				!this.isBooleanPrefValue(
					Zotero.Prefs.get(this.filterByColorPref, true),
				)
			) {
				Zotero.Prefs.set(this.filterByColorPref, true, true);
			}
			if (!Zotero.Prefs.prefHasUserValue(this.deleteExcludedNotePref, true)) {
				Zotero.Prefs.set(this.deleteExcludedNotePref, false, true);
			}
			if (!Zotero.Prefs.prefHasUserValue(this.allowedColorsPref, true)) {
				Zotero.Prefs.set(
					this.allowedColorsPref,
					this.defaultAllowedColors.join(","),
					true,
				);
				return;
			}

			let normalizedColors = this.normalizeColorList(
				Zotero.Prefs.get(this.allowedColorsPref, true) || "",
			).join(",");
			if (
				normalizedColors
				!== String(Zotero.Prefs.get(this.allowedColorsPref, true) || "")
			) {
				Zotero.Prefs.set(this.allowedColorsPref, normalizedColors, true);
			}
		}
		catch (error) {
			this.log(
				"Failed ensuring color preferences: "
					+ (error && error.stack ? error.stack : error),
			);
		}
	},

	ensureSettingsMigration() {
		try {
			let currentVersion = 0;
			if (Zotero.Prefs.prefHasUserValue(this.settingsMigrationVersionPref, true)) {
				currentVersion = Number(
					Zotero.Prefs.get(this.settingsMigrationVersionPref, true) || 0,
				);
			}
			if (currentVersion >= this.currentSettingsMigrationVersion) {
				return;
			}

			Zotero.Prefs.set(this.filterByColorPref, true, true);
			Zotero.Prefs.set(
				this.allowedColorsPref,
				this.defaultAllowedColors.join(","),
				true,
			);
			Zotero.Prefs.set(this.syncSettingsConfiguredPref, false, true);
			Zotero.Prefs.set(
				this.settingsMigrationVersionPref,
				this.currentSettingsMigrationVersion,
				true,
			);
			this.log("Applied settings migration " + this.currentSettingsMigrationVersion);
		}
		catch (error) {
			this.log(
				"Failed applying settings migration: "
					+ (error && error.stack ? error.stack : error),
			);
		}
	},

	normalizeTemplate(template) {
		let normalized = String(template || "").trim();
		if (!normalized) {
			return this.defaultTemplate;
		}

		normalized = normalized.replace(
			/\(\s*\{\{citation(?:Link)?\}\}\s*\)/g,
			"{{citation}}",
		);

		return normalized;
	},

	isBooleanPrefValue(value) {
		return value === true || value === false;
	},

	normalizeFilterByColorPref(value) {
		if (value === false) {
			return false;
		}
		return true;
	},

	buildTemplateContext(annotationItem, attachmentItem, noteParentItem) {
		let sourceItem = noteParentItem || attachmentItem;
		let sourceTitle = sourceItem ? sourceItem.getField("title") || "" : "";
		let attachmentTitle = attachmentItem ? attachmentItem.getField("title") || "" : "";
		let annotationText = this.normalizeWhitespace(
			this.getAnnotationField(annotationItem, "annotationText"),
		);
		let annotationComment = this.normalizeWhitespace(
			this.getAnnotationField(annotationItem, "annotationComment"),
		);
		let annotationType = this.normalizeWhitespace(
			this.getAnnotationField(annotationItem, "annotationType"),
		);
		let annotationColor = this.normalizeWhitespace(
			this.getAnnotationField(annotationItem, "annotationColor"),
		);
		let pageLabel = this.normalizeWhitespace(
			this.getAnnotationField(annotationItem, "annotationPageLabel"),
		);
		let pageNumber = this.getAnnotationPageNumber(annotationItem, pageLabel);
		let firstCreator = this.getSourceField(sourceItem, "firstCreator");
		let year = this.getSourceYear(sourceItem);
		let citationText = this.buildCitationText(firstCreator, year, pageLabel);
		let libraryPath = this.getLibraryPath(annotationItem.libraryID);
		let sourceItemKey = sourceItem ? sourceItem.key : "";
		let attachmentKey = attachmentItem ? attachmentItem.key : "";
		let annotationKey = annotationItem.key || "";
		let primaryText = annotationText || annotationComment;
		let tags = this.getTagNames(annotationItem);
		let nativeNoteData = this.buildNativeNoteData(
			annotationItem,
			attachmentItem,
			sourceItem,
			annotationText,
			annotationComment,
			annotationType,
			annotationColor,
			pageLabel,
		);

		return {
			sourceTitle,
			attachmentTitle,
			annotationText,
			annotationComment,
			annotationType,
			annotationColor,
			pageLabel,
			pageNumber: pageNumber ? String(pageNumber) : "",
			firstCreator,
			year,
			citationText,
			primaryText,
			primaryTextQuoted: this.buildPrimaryTextQuotedHTML(
				annotationText,
				annotationComment,
				nativeNoteData.highlightQuotedHTML,
			),
			annotationTextQuoted: this.wrapInQuotes(annotationText),
			highlightTextQuoted: this.wrapInQuotes(annotationText),
			commentQuoted: this.wrapInQuotes(annotationComment),
			itemKey: sourceItemKey,
			attachmentKey,
			annotationKey,
			citation: nativeNoteData.citationHTML,
			citationLink: nativeNoteData.citationHTML,
			highlight: nativeNoteData.highlightHTML,
			highlightQuoted: nativeNoteData.highlightQuotedHTML,
			comment: nativeNoteData.commentHTML,
			annotationLink: nativeNoteData.highlightHTML,
			itemSelectURI: sourceItemKey
				? "zotero://select/" + libraryPath + "/items/" + sourceItemKey
				: "",
			attachmentSelectURI: attachmentKey
				? "zotero://select/" + libraryPath + "/items/" + attachmentKey
				: "",
			pdfOpenURI: this.buildPDFOpenURI(
				libraryPath,
				attachmentKey,
				pageNumber,
				annotationKey,
			),
			pdfLink: this.buildNoteLinkHTML(
				"pdf",
				this.buildPDFOpenURI(
					libraryPath,
					attachmentKey,
					pageNumber,
					annotationKey,
				),
			),
			tagsCommaSeparated: tags.join(", "),
			metadataCitationItems: nativeNoteData.citationItems,
		};
	},

	buildNativeNoteData(
		annotationItem,
		attachmentItem,
		sourceItem,
		annotationText,
		annotationComment,
		annotationType,
		annotationColor,
		pageLabel,
	) {
		let citationItems = [];
		let citationHTML = "";
		let highlightHTML = "";
		let highlightQuotedHTML = "";
		let commentHTML = "";
		let position = this.getAnnotationPosition(annotationItem);
		let storedAnnotation = {
			attachmentURI: Zotero.URI.getItemURI(attachmentItem),
			annotationKey: annotationItem.key,
			color: annotationColor || "",
			pageLabel: pageLabel || "",
			position,
		};

		if (sourceItem && !sourceItem.isAttachment()) {
			let uris = [Zotero.URI.getItemURI(sourceItem)];
			let citationItem = { uris };
			if (pageLabel) {
				citationItem.locator = pageLabel;
			}

			let itemData = Zotero.Utilities.Item.itemToCSLJSON(sourceItem);
			citationItems.push({ uris, itemData });
			storedAnnotation.citationItem = citationItem;

			let citation = {
				citationItems: [citationItem],
				properties: {},
			};
			let citationWithData = JSON.parse(JSON.stringify(citation));
			citationWithData.citationItems[0].itemData = itemData;
			let formatted = Zotero.EditorInstanceUtilities.formatCitation(citationWithData);
			citationHTML =
				'<span class="citation" data-citation="'
				+ this.escapeAttribute(encodeURIComponent(JSON.stringify(citation)))
				+ '">'
				+ formatted
				+ "</span>";
		}

		if (annotationText) {
			let textHTML = this.transformTextToHTML(annotationText.trim());
			let annotationData = this.escapeAttribute(
				encodeURIComponent(JSON.stringify(storedAnnotation)),
			);
			let annotationClass = this.escapeAttribute(annotationType || "highlight");
			highlightHTML =
				'<span class="'
				+ annotationClass
				+ '" data-annotation="'
				+ annotationData
				+ '">'
				+ this.buildColoredAnnotationHTML(annotationType, annotationColor, textHTML)
				+ "</span>";
			highlightQuotedHTML =
				'<span class="'
				+ annotationClass
				+ '" data-annotation="'
				+ annotationData
				+ '">'
				+ this.buildColoredAnnotationHTML(
					annotationType,
					annotationColor,
					'"' + textHTML + '"',
				)
				+ "</span>";
		}

		if (annotationComment) {
			commentHTML = this.transformTextToHTML(annotationComment.trim());
		}

		return {
			citationHTML,
			highlightHTML,
			highlightQuotedHTML,
			commentHTML,
			citationItems,
		};
	},

	// Zotero's note editor doesn't color a highlight/underline span from the
	// annotation color embedded in its `data-annotation` JSON alone -- that
	// data only feeds the editor's manual "Apply Annotation Colors" action,
	// which works by adding a nested backgroundColor/underline *mark*
	// (its own separate element) around the text. This reproduces that
	// nested element directly, matching Zotero's own color format for each
	// mark: a semi-transparent background for highlights (50% alpha, same
	// as the editor's color picker), and a solid text-decoration-color for
	// underlines.
	buildColoredAnnotationHTML(annotationType, color, innerHTML) {
		let normalizedColor = String(color || "").trim();
		if (!/^#[0-9a-fA-F]{6}$/.test(normalizedColor)) {
			return innerHTML;
		}

		if (annotationType === "underline") {
			return (
				'<u style="text-decoration-color: '
				+ this.escapeAttribute(normalizedColor)
				+ '">'
				+ innerHTML
				+ "</u>"
			);
		}

		return (
			'<span style="background-color: '
			+ this.escapeAttribute(normalizedColor + "80")
			+ '">'
			+ innerHTML
			+ "</span>"
		);
	},

	renderTemplate(template, context) {
		let rawHTMLMap = new Map();
		let tokenIndex = 0;
		let expanded = (template || "").replace(
			/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
			(match, key) => {
				let value = context[key];
				if (value === undefined || value === null) {
					return "";
				}
				if (this.isRawHTMLPlaceholder(key)) {
					let token = "ANNOTATION_NOTE_SYNC_HTML_TOKEN_" + tokenIndex++;
					rawHTMLMap.set(token, String(value));
					return token;
				}
				return String(value);
			},
		).trim();

		if (!expanded) {
			expanded = this.defaultTemplate.replace(
				/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
				(match, key) => {
					let value = context[key];
					if (value === undefined || value === null) {
						return "";
					}
					if (this.isRawHTMLPlaceholder(key)) {
						let token = "ANNOTATION_NOTE_SYNC_HTML_TOKEN_" + tokenIndex++;
						rawHTMLMap.set(token, String(value));
						return token;
					}
					return String(value);
				},
			).trim();
		}

		let paragraphs = expanded
			.split(/\n\s*\n+/)
			.map((paragraph) => paragraph.trim())
			.filter(Boolean);

		if (!paragraphs.length) {
			return "<p></p>";
		}

		return paragraphs
			.map((paragraph) => {
				let lines = paragraph
					.split(/\n/)
					.map((line) => this.renderInlineMarkdown(line, rawHTMLMap))
					.join("<br />");
				return "<p>" + lines + "</p>";
			})
			.join("");
	},

	isRawHTMLPlaceholder(key) {
		return [
			"citation",
			"citationLink",
			"highlight",
			"highlightQuoted",
			"comment",
			"annotationLink",
			"pdfLink",
			"primaryTextQuoted",
		].includes(key);
	},

	renderInlineMarkdown(text, rawHTMLMap) {
		let result = "";
		let lastIndex = 0;
		let pattern = /\[([^\]]*?)\]\(([^)]+)\)/g;
		let match;

		while ((match = pattern.exec(text)) !== null) {
			result += this.escapeHTML(text.slice(lastIndex, match.index));
			result +=
				'<a href="' +
				this.escapeAttribute(match[2]) +
				'">' +
				this.escapeHTML(match[1]) +
				"</a>";
			lastIndex = match.index + match[0].length;
		}

		result += this.escapeHTML(text.slice(lastIndex));

		if (rawHTMLMap && rawHTMLMap.size) {
			for (let [token, html] of rawHTMLMap) {
				result = result.replaceAll(token, html);
			}
		}

		return result;
	},

	wrapManagedNoteHTML(renderedHTML, citationItems, annotationItem) {
		let attributes = [
			'data-schema-version="9"',
			'data-annotation-note-sync-source="'
				+ this.escapeAttribute(this.getSourceMarker(annotationItem))
				+ '"',
		];

		if (citationItems && citationItems.length) {
			attributes.push(
				'data-citation-items="'
					+ this.escapeAttribute(
						encodeURIComponent(JSON.stringify(citationItems)),
					)
					+ '"',
			);
		}

		return "<div " + attributes.join(" ") + ">" + renderedHTML + "</div>";
	},

	getLibraryPath(libraryID) {
		let library = Zotero.Libraries.get(libraryID);
		if (!library || library.libraryType === "user") {
			return "library";
		}
		if (library.libraryType === "group") {
			let groupID = library.groupID || libraryID;
			return "groups/" + groupID;
		}
		return "library";
	},

	buildPDFOpenURI(libraryPath, attachmentKey, pageNumber, annotationKey) {
		if (!attachmentKey) {
			return "";
		}

		let uri = "zotero://open-pdf/" + libraryPath + "/items/" + attachmentKey;
		let params = [];
		if (pageNumber) {
			params.push("page=" + encodeURIComponent(String(pageNumber)));
		}
		if (annotationKey) {
			params.push("annotation=" + encodeURIComponent(annotationKey));
		}
		return params.length ? uri + "?" + params.join("&") : uri;
	},

	buildNoteLinkHTML(label, href) {
		if (!href) {
			return this.escapeHTML(label || "");
		}

		return (
			'<a href="' +
			this.escapeAttribute(href) +
			'" style="color: inherit; text-decoration: none;">' +
			this.escapeHTML(label || href) +
			"</a>"
		);
	},

	getAnnotationPosition(annotationItem) {
		let raw = this.getAnnotationField(annotationItem, "annotationPosition");
		if (!raw) {
			return null;
		}
		if (typeof raw === "object") {
			return raw;
		}
		try {
			return JSON.parse(raw);
		}
		catch (_error) {
			return null;
		}
	},

	transformTextToHTML(text) {
		if (
			Zotero.EditorInstanceUtilities
			&& typeof Zotero.EditorInstanceUtilities._transformTextToHTML === "function"
		) {
			return Zotero.EditorInstanceUtilities._transformTextToHTML(text);
		}
		return this.formatMultilineText(text);
	},

	getAnnotationPageNumber(annotationItem, pageLabel) {
		let position = this.getAnnotationField(annotationItem, "annotationPosition");
		if (position) {
			try {
				let parsed = typeof position === "string" ? JSON.parse(position) : position;
				if (parsed && parsed.pageIndex !== undefined && parsed.pageIndex !== null) {
					return Number(parsed.pageIndex) + 1;
				}
				if (parsed && parsed.page !== undefined && parsed.page !== null) {
					return Number(parsed.page);
				}
			}
			catch (_error) {
				// Ignore malformed position data and fall back below.
			}
		}

		if (/^\d+$/.test(String(pageLabel || ""))) {
			return Number(pageLabel);
		}
		return null;
	},

	getSourceField(item, fieldName) {
		if (!item || typeof item.getField !== "function") {
			return "";
		}
		try {
			return this.normalizeWhitespace(item.getField(fieldName));
		}
		catch (_error) {
			return "";
		}
	},

	getSourceYear(item) {
		let year = this.getSourceField(item, "year");
		if (year) {
			return year;
		}

		let date = this.getSourceField(item, "date");
		let match = date.match(/\b(\d{4})\b/);
		return match ? match[1] : "n.d.";
	},

	buildCitationText(firstCreator, year, pageLabel) {
		let parts = [];
		parts.push(firstCreator || "Unknown author");
		parts.push(year || "n.d.");
		if (pageLabel) {
			parts.push("p. " + pageLabel);
		}
		return parts.join(", ");
	},

	wrapInQuotes(text) {
		let normalized = this.normalizeWhitespace(text);
		return normalized ? '"' + normalized + '"' : "";
	},

	// primaryTextQuoted mirrors {{primaryText}}: prefer the highlighted
	// passage, wrapped in the same native, color-linked span used by
	// {{highlightQuoted}}, and fall back to the plain (uncolored) comment
	// text for comment-only annotations that have nothing highlighted.
	buildPrimaryTextQuotedHTML(annotationText, annotationComment, highlightQuotedHTML) {
		if (annotationText) {
			return highlightQuotedHTML || "";
		}

		let normalizedComment = this.normalizeWhitespace(annotationComment);
		return normalizedComment
			? '"' + this.escapeHTML(normalizedComment) + '"'
			: "";
	},

	getTagNames(item) {
		if (!item || typeof item.getTags !== "function") {
			return [];
		}

		let rawTags = item.getTags() || [];
		let names = rawTags
			.map((tag) => (typeof tag === "string" ? tag : tag && tag.tag))
			.filter(Boolean);

		return [...new Set(names)].sort((a, b) => a.localeCompare(b));
	},

	syncNoteTags(noteItem, targetTags) {
		let currentTags = new Set(this.getTagNames(noteItem));
		let desiredTags = new Set(targetTags);

		for (let tag of currentTags) {
			if (!desiredTags.has(tag)) {
				noteItem.removeTag(tag);
			}
		}

		for (let tag of desiredTags) {
			if (!currentTags.has(tag)) {
				noteItem.addTag(tag);
			}
		}
	},

	formatMultilineText(text) {
		return this.escapeHTML(String(text)).replace(/\n/g, "<br />");
	},

	normalizeWhitespace(text) {
		return String(text || "").replace(/\s+/g, " ").trim();
	},

	normalizeColorList(rawColors) {
		let colors = Array.isArray(rawColors)
			? rawColors
			: String(rawColors || "").split(",");

		return [...new Set(
			colors
				.map((color) => this.normalizeColor(color))
				.filter(Boolean),
		)];
	},

	normalizeColor(color) {
		let normalized = String(color || "").trim().toLowerCase();
		if (!normalized) {
			return "";
		}
		if (!normalized.startsWith("#")) {
			normalized = "#" + normalized;
		}
		if (!/^#[0-9a-f]{6}$/.test(normalized)) {
			return "";
		}
		return this.colorAliases[normalized] || normalized;
	},

	truncateText(text, maxLength) {
		if (text.length <= maxLength) {
			return text;
		}
		return text.slice(0, maxLength - 1).trimEnd() + "\u2026";
	},

	escapeHTML(text) {
		return String(text)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	},

	escapeAttribute(text) {
		return this.escapeHTML(String(text));
	},
};
