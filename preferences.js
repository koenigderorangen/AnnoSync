"use strict";

var AnnotationNoteSyncPreferences = {
	templatePref: "extensions.annosync.noteTemplate",
	filterByColorPref: "extensions.annosync.filterByColor",
	allowedColorsPref: "extensions.annosync.allowedColors",
	deleteSyncedOnRemovePref: "extensions.annosync.deleteSyncedOnRemove",
	settingsMigrationVersionPref: "extensions.annosync.settingsMigrationVersion",
	syncSettingsConfiguredPref: "extensions.annosync.syncSettingsConfigured",
	currentSettingsMigrationVersion: 3,
	defaultTemplate: "{{primaryTextQuoted}} {{citation}}",
	defaultAllowedColors: [],
	availableColors: [
		{ id: "annotation-note-sync-color-yellow", value: "#ffd400", label: "Yellow" },
		{ id: "annotation-note-sync-color-red", value: "#ff6666", label: "Red" },
		{ id: "annotation-note-sync-color-green", value: "#5fb236", label: "Green" },
		{ id: "annotation-note-sync-color-blue", value: "#2ea8e5", label: "Blue" },
		{ id: "annotation-note-sync-color-purple", value: "#a28ae5", label: "Purple" },
		{ id: "annotation-note-sync-color-magenta", value: "#e56eee", label: "Magenta" },
		{ id: "annotation-note-sync-color-orange", value: "#f19837", label: "Orange" },
		{ id: "annotation-note-sync-color-gray", value: "#aaaaaa", label: "Gray" },
	],
	colorAliases: {
		"#ff8c19": "#f19837",
		"#999999": "#aaaaaa",
	},
	saveTimer: null,
	pendingSettingSource: null,

	init() {
		let textarea = document.getElementById("annotation-note-sync-template");
		let status = document.getElementById("annotation-note-sync-status");
		let filterCheckbox = document.getElementById(
			"annotation-note-sync-filter-by-color",
		);
		let colorContainer = document.getElementById(
			"annotation-note-sync-color-options",
		);
		let colorHelp = document.getElementById(
			"annotation-note-sync-color-help",
		);
		let deleteSyncedCheckbox = document.getElementById(
			"annotation-note-sync-delete-synced-on-remove",
		);
		if (
			!textarea
			|| !status
			|| !filterCheckbox
			|| !colorContainer
			|| !colorHelp
			|| !deleteSyncedCheckbox
		) {
			return;
		}

		let templateValue = this.defaultTemplate;
		try {
			templateValue = this.getStoredTemplate();
		}
		catch (_error) {
			// Keep the default template if the pref does not exist yet.
		}

		textarea.value = this.normalizeTemplate(templateValue);
		this.setCheckboxState(filterCheckbox, this.getStoredFilterByColor());
		this.setSelectedColors(this.getStoredAllowedColors());
		this.setCheckboxState(deleteSyncedCheckbox, this.getStoredDeleteSyncedOnRemove());
		this.applyFilterUIState(filterCheckbox.checked);
		this.updateSelectedColorSummary(filterCheckbox.checked);
		status.textContent =
			"Saved automatically. Filter: "
			+ (filterCheckbox.checked ? "selected colors" : "all annotations")
			+ ".";
	},

	handleLiveSettingChange(source = "general") {
		this.pendingSettingSource = source;
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
		}

		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			let pendingSource = this.pendingSettingSource || "general";
			this.pendingSettingSource = null;
			this.saveSettingsFromDOM(pendingSource);
		}, 0);
	},

	saveSettingsFromDOM(source = "general") {
		let textarea = document.getElementById("annotation-note-sync-template");
		let filterCheckbox = document.getElementById(
			"annotation-note-sync-filter-by-color",
		);
		let status = document.getElementById("annotation-note-sync-status");
		let deleteSyncedCheckbox = document.getElementById(
			"annotation-note-sync-delete-synced-on-remove",
		);
		if (!textarea || !filterCheckbox || !status || !deleteSyncedCheckbox) {
			return;
		}

		let normalizedTemplate = this.normalizeTemplate(textarea.value);
		if (textarea.value !== normalizedTemplate) {
			textarea.value = normalizedTemplate;
		}

		let hasConfiguredSyncSettings = this.hasConfiguredSyncSettings();
		if (!hasConfiguredSyncSettings && source !== "filter") {
			this.setCheckboxState(filterCheckbox, true);
		}

		if (source === "color" && !filterCheckbox.checked) {
			this.setSelectedColors(this.getStoredAllowedColors());
			this.applyFilterUIState(false);
			this.updateSelectedColorSummary(false);
			status.textContent =
				"Enable the sync filter first before selecting colors.";
			return;
		}

		Zotero.Prefs.set(this.templatePref, normalizedTemplate, true);
		Zotero.Prefs.set(this.filterByColorPref, !!filterCheckbox.checked, true);
		Zotero.Prefs.set(
			this.allowedColorsPref,
			this.getSelectedColors().join(","),
			true,
		);
		Zotero.Prefs.set(
			this.deleteSyncedOnRemovePref,
			!!deleteSyncedCheckbox.checked,
			true,
		);
		Zotero.Prefs.set(
			this.settingsMigrationVersionPref,
			this.currentSettingsMigrationVersion,
			true,
		);
		if (source === "filter" || source === "color") {
			Zotero.Prefs.set(this.syncSettingsConfiguredPref, true, true);
		}
		this.applyFilterUIState(!!filterCheckbox.checked);
		this.updateSelectedColorSummary(!!filterCheckbox.checked);
		status.textContent = this.buildStatusMessage(
			!!filterCheckbox.checked,
			this.getSelectedColors(),
		);
	},

	buildStatusMessage(filterByColor, selectedColors) {
		if (!filterByColor) {
			return "Saved automatically. Filter: off, syncing all annotations.";
		}

		let selectedLabels = this.availableColors
			.filter((color) => selectedColors.includes(color.value))
			.map((color) => color.label);
		return "Saved automatically. Filter: selected colors"
			+ (selectedLabels.length ? " (" + selectedLabels.join(", ") + ")." : " (none).");
	},

	getStoredTemplate() {
		return String(Zotero.Prefs.get(this.templatePref, true) || this.defaultTemplate);
	},

	getStoredFilterByColor() {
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

	getStoredAllowedColors() {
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

	getStoredDeleteSyncedOnRemove() {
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

	normalizeTemplate(template) {
		let normalized = String(template || "").trim();
		if (!normalized) {
			return this.defaultTemplate;
		}

		return normalized.replace(
			/\(\s*\{\{citation(?:Link)?\}\}\s*\)/g,
			"{{citation}}",
		);
	},

	getColorCheckboxes() {
		return this.availableColors
			.map((color) => document.getElementById(color.id))
			.filter(Boolean);
	},

	getSelectedColors() {
		return this.getColorCheckboxes()
			.filter((checkbox) => checkbox.checked)
			.map((checkbox) => this.normalizeColor(checkbox.getAttribute("data-color")))
			.filter(Boolean);
	},

	setSelectedColors(colors) {
		let selectedColors = new Set(this.normalizeColorList(colors));
		for (let checkbox of this.getColorCheckboxes()) {
			let color = this.normalizeColor(checkbox.getAttribute("data-color"));
			let checked = selectedColors.has(color);
			this.setCheckboxState(checkbox, checked);
		}
	},

	setCheckboxState(checkbox, checked) {
		if (!checkbox) {
			return;
		}
		checkbox.checked = !!checked;
		if (checked) {
			checkbox.setAttribute("checked", "checked");
		}
		else {
			checkbox.removeAttribute("checked");
		}
	},

	applyFilterUIState(enabled) {
		let colorContainer = document.getElementById("annotation-note-sync-color-options");
		if (!colorContainer) {
			return;
		}

		for (let checkbox of this.getColorCheckboxes()) {
			checkbox.disabled = !enabled;
			if (enabled) {
				checkbox.removeAttribute("disabled");
			}
			else {
				checkbox.setAttribute("disabled", "disabled");
			}
		}

		colorContainer.style.opacity = enabled ? "1" : "0.55";
		colorContainer.style.pointerEvents = enabled ? "auto" : "none";
	},

	updateSelectedColorSummary(filterByColor) {
		let colorHelp = document.getElementById("annotation-note-sync-color-help");
		if (!colorHelp) {
			return;
		}

		let selectedLabels = this.availableColors
			.filter((color) => this.getSelectedColors().includes(color.value))
			.map((color) => color.label);

		if (!selectedLabels.length) {
			colorHelp.textContent = filterByColor
				? "No colors selected. With the filter enabled, no annotations will sync."
				: "No colors selected yet.";
			return;
		}

		let prefix = filterByColor
			? "Currently syncing colors: "
			: "Selected colors for when the filter is enabled: ";
		colorHelp.textContent = prefix + selectedLabels.join(", ") + ".";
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

	normalizeFilterByColorPref(value) {
		if (value === false) {
			return false;
		}
		return true;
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
};

window.AnnotationNoteSyncPreferences = AnnotationNoteSyncPreferences;

if (document.readyState === "loading") {
	window.addEventListener("DOMContentLoaded", () => {
		AnnotationNoteSyncPreferences.init();
	}, { once: true });
}
else {
	AnnotationNoteSyncPreferences.init();
}
