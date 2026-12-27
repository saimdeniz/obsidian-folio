export type FolioLocaleCode = 'en' | 'tr';

export type FolioCategory = 'screenshot' | 'video' | 'artwork';

export type FolioSubTab =
	| 'overview'
	| 'favorites'
	| 'screenshots'
	| 'videos'
	| 'artwork'
	| 'albums'
	| 'local';

export type FolioFolderStructure = 'flat' | 'by_space' | 'by_record';

export type FolioSortMode = 'newest' | 'oldest' | 'largest' | 'name' | 'record';

export type FolioViewDensity = 'comfortable' | 'compact' | 'cinema';

export interface FolioMediaItem {
	id: string;
	filePath: string;
	recordPath: string;
	spaceId: string;
	category: FolioCategory;
	caption: string;
	favorite: boolean;
	spoiler: boolean;
	createdAt: number;
	width?: number;
	height?: number;
	durationSec?: number;
	fileSize?: number;
	mimeExt?: string;
	/** SHA-256 content hash of the raw lossless binary for exact duplicate detection. */
	sha256?: string;
	/** Read-only flag indicating an in-memory item discovered from a note's embedded media. */
	embedded?: boolean;
	/** Read-only flag indicating an unlinked local vault media file discovered in scanned folders. */
	localUnlinked?: boolean;
	/** Vault-relative folder path for unlinked local media files. */
	folderPath?: string;
}

export interface FolioSettings {
	locale: FolioLocaleCode;
	mediaFolder: string;
	folderStructure: FolioFolderStructure;
	categorySubfolders: boolean;
	localMediaFolders: string[];
	autoScanUnindexedInMediaFolder: boolean;
	includeEmbeddedNoteMedia: boolean;
	shortClipThresholdSec: number;
	defaultTab: FolioSubTab;
	blurSpoilers: boolean;
	showInspectorStrip: boolean;
	showFormatBadge: boolean;
	viewDensity: FolioViewDensity;
}

export interface FolioPersistedData {
	schemaVersion: 1;
	settings: FolioSettings;
	items: FolioMediaItem[];
}

export const DEFAULT_FOLIO_SETTINGS: FolioSettings = {
	locale: 'en',
	mediaFolder: 'Attachments/Folio',
	folderStructure: 'by_record',
	categorySubfolders: true,
	localMediaFolders: [],
	autoScanUnindexedInMediaFolder: true,
	includeEmbeddedNoteMedia: false,
	shortClipThresholdSec: 60,
	defaultTab: 'overview',
	blurSpoilers: true,
	showInspectorStrip: true,
	showFormatBadge: true,
	viewDensity: 'comfortable',
};

export function createDefaultPersistedData(): FolioPersistedData {
	return {
		schemaVersion: 1,
		settings: {
			...DEFAULT_FOLIO_SETTINGS,
			localMediaFolders: [],
		},
		items: [],
	};
}

export function mergeFolioSettings(partial?: Partial<FolioSettings> | null): FolioSettings {
	const rawFolders = partial?.localMediaFolders;
	const localMediaFolders = Array.isArray(rawFolders)
		? rawFolders.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
		: [];
	return {
		...DEFAULT_FOLIO_SETTINGS,
		...(partial ?? {}),
		localMediaFolders,
	};
}
