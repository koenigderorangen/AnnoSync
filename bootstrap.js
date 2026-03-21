"use strict";

var AnnotationNoteSync;

function log(message) {
	Zotero.debug("AnnoSync: " + message);
}

function install() {
	log("Installed");
}

async function startup({ id, version, rootURI }) {
	log("Starting " + version);
	Zotero.PreferencePanes.register({
		pluginID: id,
		label: "AnnoSync",
		image: rootURI + "icons/annotation-note-sync.svg",
		src: rootURI + "preferences.xhtml",
		scripts: [rootURI + "preferences.js"],
	});
	Services.scriptloader.loadSubScript(rootURI + "annotation-note-sync.js");
	AnnotationNoteSync.init({ id, version, rootURI });
	await AnnotationNoteSync.start();
}

function shutdown() {
	log("Shutting down");
	if (AnnotationNoteSync) {
		AnnotationNoteSync.shutdown();
		AnnotationNoteSync = undefined;
	}
}

function uninstall() {
	log("Uninstalled");
}
