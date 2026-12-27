import { normalizePath, TFile, TFolder, type App, type TAbstractFile } from 'obsidian';
import type { CurioVaultRecord } from '../addon/curioApiTypes';
import type { FolioCategory, FolioMediaItem, FolioSettings } from '../types';

export const IMAGE_EXTENSIONS = new Set<string>([
	'png',
	'jpg',
	'jpeg',
	'webp',
	'gif',
	'avif',
	'bmp',
]);

export const VIDEO_EXTENSIONS = new Set<string>([
	'mp4',
	'webm',
	'mov',
	'mkv',
	'm4v',
]);

export const SUPPORTED_MEDIA_EXTENSIONS = new Set<string>([
	...IMAGE_EXTENSIONS,
	...VIDEO_EXTENSIONS,
]);

export const LOCAL_SUPPORTED_MEDIA_EXTENSIONS = new Set<string>([
	...SUPPORTED_MEDIA_EXTENSIONS,
	'svg',
]);

export interface LinkLocalFileOptions {
	filePath: string;
	recordPath: string;
	spaceId: string;
	category: FolioCategory;
	caption?: string;
}

export const MEDIA_ACCEPT_ATTR = [
	'.png',
	'.jpg',
	'.jpeg',
	'.webp',
	'.gif',
	'.avif',
	'.bmp',
	'.mp4',
	'.webm',
	'.mov',
	'.mkv',
	'.m4v',
].join(',');

export interface AddFilesFromBrowserOptions {
	files: File[];
	recordPath: string;
	recordTitle: string;
	spaceId: string;
	spaceName: string;
	category: FolioCategory;
	caption?: string;
	spoiler?: boolean;
}

export type FolioItemUpdatePatch = Partial<
	Pick<FolioMediaItem, 'caption' | 'favorite' | 'spoiler' | 'category' | 'recordPath' | 'spaceId'>
>;

export interface FolioImportResult {
	added: number;
	skipped: number;
}

interface MediaProbeMetadata {
	width?: number;
	height?: number;
	durationSec?: number;
}

const PROBE_TIMEOUT_MS = 2500;
const VALID_CATEGORIES = new Set<FolioCategory>(['screenshot', 'video', 'artwork']);
const CATEGORY_SUBFOLDER_NAMES = new Set<string>(['screenshots', 'videos', 'artwork']);

const KNOWN_ASPECT_RATIOS: ReadonlyArray<{ label: string; ratio: number }> = [
	{ label: '32:9', ratio: 32 / 9 },
	{ label: '21:9', ratio: 21 / 9 },
	{ label: '16:9', ratio: 16 / 9 },
	{ label: '16:10', ratio: 16 / 10 },
	{ label: '3:2', ratio: 3 / 2 },
	{ label: '4:3', ratio: 4 / 3 },
	{ label: '5:4', ratio: 5 / 4 },
	{ label: '1:1', ratio: 1 },
	{ label: '4:5', ratio: 4 / 5 },
	{ label: '3:4', ratio: 3 / 4 },
	{ label: '2:3', ratio: 2 / 3 },
	{ label: '9:16', ratio: 9 / 16 },
	{ label: '9:21', ratio: 9 / 21 },
];

export function getFileExtension(pathOrName: string): string {
	const cleaned = pathOrName.split('?')[0]?.split('#')[0] ?? pathOrName;
	const slashIdx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
	const fileName = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned;
	const dotIdx = fileName.lastIndexOf('.');
	if (dotIdx <= 0 || dotIdx === fileName.length - 1) return '';
	return fileName.slice(dotIdx + 1).toLowerCase();
}

export function isImageExt(ext: string): boolean {
	return IMAGE_EXTENSIONS.has(ext.toLowerCase().replace(/^\./, ''));
}

export function isVideoExt(ext: string): boolean {
	return VIDEO_EXTENSIONS.has(ext.toLowerCase().replace(/^\./, ''));
}

export function isSupportedMediaExt(ext: string): boolean {
	return SUPPORTED_MEDIA_EXTENSIONS.has(ext.toLowerCase().replace(/^\./, ''));
}

export function isLocalSupportedMediaExt(ext: string): boolean {
	return LOCAL_SUPPORTED_MEDIA_EXTENSIONS.has(ext.toLowerCase().replace(/^\./, ''));
}

export function getCategorySubfolderName(category: FolioCategory): string {
	if (category === 'video') return 'videos';
	if (category === 'artwork') return 'artwork';
	return 'screenshots';
}

export function inferCategory(fileName: string, preferred?: FolioCategory): FolioCategory {
	const ext = getFileExtension(fileName);
	if (isVideoExt(ext)) return 'video';
	if (preferred === 'artwork') return 'artwork';
	return 'screenshot';
}

export function sanitizePathSegment(raw: string, fallback = 'Untitled'): string {
	const cleaned = raw
		.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+|\.+$/g, '')
		.trim()
		.slice(0, 80)
		.trim();
	return cleaned.length > 0 ? cleaned : fallback;
}

export function formatFileSize(bytes?: number): string {
	if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const kb = bytes / 1024;
	if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
	const mb = kb / 1024;
	if (mb < 1024) return `${mb < 100 ? mb.toFixed(1) : Math.round(mb)} MB`;
	const gb = mb / 1024;
	return `${gb.toFixed(2)} GB`;
}

export function formatDuration(sec?: number): string {
	if (sec === undefined || !Number.isFinite(sec) || sec < 0) return '';
	const total = Math.round(sec);
	const hours = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	const remSec = total % 60;
	const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
	if (hours > 0) {
		return `${hours}:${pad(mins)}:${pad(remSec)}`;
	}
	return `${mins}:${pad(remSec)}`;
}

export function formatAspectBadge(w?: number, h?: number): string {
	if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
		return '';
	}
	const ratio = w / h;
	let bestLabel = '';
	let bestDelta = Infinity;
	for (const candidate of KNOWN_ASPECT_RATIOS) {
		const relDelta = Math.abs(ratio - candidate.ratio) / candidate.ratio;
		if (relDelta < bestDelta) {
			bestDelta = relDelta;
			bestLabel = candidate.label;
		}
	}
	if (bestDelta <= 0.045) {
		return bestLabel;
	}
	const rw = Math.round(w);
	const rh = Math.round(h);
	const g = gcd(rw, rh);
	const sw = Math.round(rw / g);
	const sh = Math.round(rh / g);
	if (sw <= 32 && sh <= 32) {
		return `${sw}:${sh}`;
	}
	return ratio >= 1 ? `${ratio.toFixed(1)}:1` : `1:${(1 / ratio).toFixed(1)}`;
}

function gcd(a: number, b: number): number {
	let x = Math.abs(a);
	let y = Math.abs(b);
	while (y !== 0) {
		const t = y;
		y = x % y;
		x = t;
	}
	return x || 1;
}

function generateFolioId(): string {
	const ts = Date.now().toString(36);
	const rand = Math.random().toString(36).slice(2, 8);
	return `folio-${ts}-${rand}`;
}

function extractRecordBasename(recordPath: string): string {
	const normalized = normalizePath(recordPath.trim());
	if (!normalized || normalized === '.' || normalized === '/') return '';
	const slashIdx = normalized.lastIndexOf('/');
	const fileName = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
	return fileName.replace(/\.md$/i, '').trim();
}

function extractParentFolderName(recordPath: string): string {
	const normalized = normalizePath(recordPath.trim());
	if (!normalized || normalized === '.' || normalized === '/') return '';
	const parts = normalized.split('/').filter(Boolean);
	if (parts.length < 2) return '';
	return parts[parts.length - 2] ?? '';
}

function shortPathHash(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

function splitFileName(fileName: string): { stem: string; ext: string } {
	const dotIdx = fileName.lastIndexOf('.');
	if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
		return { stem: sanitizePathSegment(fileName, 'media'), ext: '' };
	}
	const rawStem = fileName.slice(0, dotIdx);
	const rawExt = fileName.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
	return {
		stem: sanitizePathSegment(rawStem, 'media'),
		ext: rawExt,
	};
}

async function probeImageUrlMetadata(url: string): Promise<MediaProbeMetadata> {
	return new Promise<MediaProbeMetadata>((resolve) => {
		let settled = false;
		const img = new Image();
		const finish = (meta: MediaProbeMetadata): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			img.onload = null;
			img.onerror = null;
			resolve(meta);
		};
		const timer = window.setTimeout(() => finish({}), PROBE_TIMEOUT_MS);
		img.onload = () => {
			const width = img.naturalWidth > 0 ? img.naturalWidth : undefined;
			const height = img.naturalHeight > 0 ? img.naturalHeight : undefined;
			finish({ width, height });
		};
		img.onerror = () => finish({});
		img.src = url;
	});
}

async function probeImageMetadata(file: File): Promise<MediaProbeMetadata> {
	const blobUrl = URL.createObjectURL(file);
	try {
		return await probeImageUrlMetadata(blobUrl);
	} finally {
		URL.revokeObjectURL(blobUrl);
	}
}

async function probeVideoUrlMetadata(url: string): Promise<MediaProbeMetadata> {
	const video = window.createEl('video');
	return new Promise<MediaProbeMetadata>((resolve) => {
		let settled = false;
		const finish = (meta: MediaProbeMetadata): void => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			video.onloadedmetadata = null;
			video.onerror = null;
			video.removeAttribute('src');
			video.load();
			resolve(meta);
		};
		const timer = window.setTimeout(() => finish({}), PROBE_TIMEOUT_MS);
		video.preload = 'metadata';
		video.muted = true;
		video.playsInline = true;
		video.onloadedmetadata = () => {
			const width = video.videoWidth > 0 ? video.videoWidth : undefined;
			const height = video.videoHeight > 0 ? video.videoHeight : undefined;
			const durationSec =
				Number.isFinite(video.duration) && video.duration > 0
					? Math.round(video.duration * 10) / 10
					: undefined;
			finish({ width, height, durationSec });
		};
		video.onerror = () => finish({});
		video.src = url;
	});
}

async function probeVideoMetadata(file: File): Promise<MediaProbeMetadata> {
	const blobUrl = URL.createObjectURL(file);
	try {
		return await probeVideoUrlMetadata(blobUrl);
	} finally {
		URL.revokeObjectURL(blobUrl);
	}
}

export interface AddFilesResult {
	added: FolioMediaItem[];
	duplicates: number;
	unsupported: number;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | undefined> {
	try {
		const subtle = globalThis.crypto?.subtle;
		if (!subtle) return undefined;
		const digest = await subtle.digest('SHA-256', buffer);
		const bytes = new Uint8Array(digest);
		let hex = '';
		for (let i = 0; i < bytes.length; i++) {
			hex += bytes[i].toString(16).padStart(2, '0');
		}
		return hex;
	} catch {
		return undefined;
	}
}

export class FolioIndex {
	private items: FolioMediaItem[] = [];
	private byId = new Map<string, FolioMediaItem>();
	private byFilePath = new Map<string, FolioMediaItem[]>();
	private bySpace = new Map<string, FolioMediaItem[]>();
	private byRecord = new Map<string, FolioMediaItem[]>();
	private countsByRecord = new Map<string, number>();
	private localCacheKey: string | null = null;
	private localCacheItems: FolioMediaItem[] | null = null;

	constructor(
		private readonly app: App,
		private readonly getSettings: () => FolioSettings,
		initialItems: FolioMediaItem[] = [],
		private readonly onChange?: () => void,
	) {
		this.load(initialItems);
	}

	invalidateLocalCache(): void {
		this.localCacheKey = null;
		this.localCacheItems = null;
	}

	load(items: FolioMediaItem[]): void {
		this.items = Array.isArray(items)
			? items.map((item) => ({
					...item,
					embedded: undefined,
					localUnlinked: undefined,
					folderPath: undefined,
				}))
			: [];
		this.invalidateLocalCache();
		this.rebuildIndexes();
	}

	serialize(): FolioMediaItem[] {
		return this.items.map((item) => {
			const {
				embedded: _ignoredEmbedded,
				localUnlinked: _ignoredLocal,
				folderPath: _ignoredFolder,
				...persisted
			} = item;
			return persisted;
		});
	}

	getAll(): FolioMediaItem[] {
		return [...this.items];
	}

	getById(id: string): FolioMediaItem | undefined {
		return this.byId.get(id);
	}

	getByFilePath(filePath: string): FolioMediaItem[] {
		return this.byFilePath.get(filePath) ?? [];
	}

	getForSpace(spaceId: string): FolioMediaItem[] {
		return this.bySpace.get(spaceId) ?? [];
	}

	getForRecord(recordPath: string): FolioMediaItem[] {
		return this.byRecord.get(recordPath) ?? [];
	}

	getCountsByRecord(spaceId?: string): Map<string, number> {
		if (!spaceId) {
			return new Map(this.countsByRecord);
		}
		const counts = new Map<string, number>();
		const spaceItems = this.bySpace.get(spaceId) ?? [];
		for (const item of spaceItems) {
			counts.set(item.recordPath, (counts.get(item.recordPath) ?? 0) + 1);
		}
		return counts;
	}

	resolveResourceUrl(filePath: string): string | null {
		const abstract = this.app.vault.getAbstractFileByPath(filePath);
		if (!(abstract instanceof TFile)) return null;
		return this.app.vault.getResourcePath(abstract);
	}

	private async hasDuplicateForRecord(
		recordPath: string,
		fileSize: number,
		sha256: string | undefined,
	): Promise<{ found: boolean; backfilled: boolean }> {
		if (!sha256) return { found: false, backfilled: false };
		const existing = this.byRecord.get(recordPath);
		if (!existing || existing.length === 0) return { found: false, backfilled: false };

		let backfilled = false;
		for (const item of existing) {
			if (item.sha256) {
				if (item.sha256 === sha256) return { found: true, backfilled };
				continue;
			}
			// Fast path: only hash legacy pre-SHA items whose byte size matches.
			if (typeof item.fileSize === 'number' && item.fileSize !== fileSize) {
				continue;
			}
			const abstract = this.app.vault.getAbstractFileByPath(item.filePath);
			if (!(abstract instanceof TFile)) continue;
			if (abstract.stat.size !== fileSize) {
				item.fileSize = abstract.stat.size;
				backfilled = true;
				continue;
			}
			try {
				const buf = await this.app.vault.readBinary(abstract);
				const existingHash = await computeSha256Hex(buf);
				if (existingHash) {
					item.sha256 = existingHash;
					item.fileSize = abstract.stat.size;
					backfilled = true;
					if (existingHash === sha256) return { found: true, backfilled };
				}
			} catch {
				// Ignore unreadable vault files during duplicate check.
			}
		}
		return { found: false, backfilled };
	}

	async addFilesFromBrowserWithStats(opts: AddFilesFromBrowserOptions): Promise<AddFilesResult> {
		const created: FolioMediaItem[] = [];
		const ensuredFolders = new Set<string>();
		const batchHashes = new Set<string>();
		let duplicates = 0;
		let unsupported = 0;
		let hashBackfilled = false;

		for (const file of opts.files) {
			const ext = getFileExtension(file.name);
			if (!isSupportedMediaExt(ext)) {
				unsupported += 1;
				continue;
			}

			// Lossless guarantee: read raw original ArrayBuffer untouched.
			const rawBuffer = await file.arrayBuffer();
			const sha256 = await computeSha256Hex(rawBuffer);

			if (sha256) {
				if (batchHashes.has(sha256)) {
					duplicates += 1;
					continue;
				}
				const dupCheck = await this.hasDuplicateForRecord(opts.recordPath, file.size, sha256);
				if (dupCheck.backfilled) hashBackfilled = true;
				if (dupCheck.found) {
					duplicates += 1;
					continue;
				}
				batchHashes.add(sha256);
			}

			const fileCategory = inferCategory(file.name, opts.category);
			const destFolder = this.buildTargetFolder(
				opts.spaceId,
				opts.spaceName,
				opts.recordTitle,
				fileCategory,
				opts.recordPath,
			);

			if (!ensuredFolders.has(destFolder)) {
				await this.ensureFolder(destFolder);
				ensuredFolders.add(destFolder);
			}

			const targetPath = this.deduplicateFilePath(destFolder, file.name);
			await this.app.vault.createBinary(targetPath, rawBuffer);

			const probed = isVideoExt(ext)
				? await probeVideoMetadata(file)
				: await probeImageMetadata(file);

			const item: FolioMediaItem = {
				id: generateFolioId(),
				filePath: targetPath,
				recordPath: opts.recordPath,
				spaceId: opts.spaceId,
				category: fileCategory,
				caption: (opts.caption ?? '').trim(),
				favorite: false,
				spoiler: Boolean(opts.spoiler),
				createdAt: Date.now(),
				width: probed.width,
				height: probed.height,
				durationSec: probed.durationSec,
				fileSize: file.size,
				mimeExt: ext,
				sha256,
			};

			this.items.push(item);
			created.push(item);
		}

		if (created.length > 0 || hashBackfilled) {
			this.invalidateLocalCache();
			this.rebuildIndexes();
			this.onChange?.();
		}

		return { added: created, duplicates, unsupported };
	}

	async addFilesFromBrowser(opts: AddFilesFromBrowserOptions): Promise<FolioMediaItem[]> {
		const res = await this.addFilesFromBrowserWithStats(opts);
		return res.added;
	}

	getLocalUnlinkedItems(spaceId: string): FolioMediaItem[] {
		const settings = this.getSettings();
		const foldersKey = Array.isArray(settings.localMediaFolders)
			? settings.localMediaFolders.join('|')
			: '';
		const cacheKey = `${spaceId}\0${settings.mediaFolder}\0${String(settings.autoScanUnindexedInMediaFolder)}\0${foldersKey}`;
		if (this.localCacheKey === cacheKey && this.localCacheItems !== null) {
			return this.localCacheItems.slice();
		}

		const scanRoots = new Set<string>();

		if (settings.autoScanUnindexedInMediaFolder) {
			const mediaRoot = normalizePath((settings.mediaFolder || 'Attachments/Folio').trim() || 'Attachments/Folio');
			if (mediaRoot) scanRoots.add(mediaRoot);
		}

		if (Array.isArray(settings.localMediaFolders)) {
			for (const rawFolder of settings.localMediaFolders) {
				const trimmed = rawFolder.trim();
				if (!trimmed) continue;
				const norm = normalizePath(trimmed);
				if (norm) scanRoots.add(norm);
			}
		}

		if (scanRoots.size === 0) {
			this.localCacheKey = cacheKey;
			this.localCacheItems = [];
			return [];
		}

		const roots = Array.from(scanRoots);
		const indexedPaths = new Set<string>();
		for (const item of this.items) {
			indexedPaths.add(item.filePath);
		}

		const results: FolioMediaItem[] = [];
		const vaultFiles = this.app.vault.getFiles();

		for (const file of vaultFiles) {
			const ext = getFileExtension(file.path);
			if (!isLocalSupportedMediaExt(ext)) continue;
			if (indexedPaths.has(file.path)) continue;

			const matchesRoot = roots.some((root) => {
				if (root === '/' || root === '.') return true;
				return file.path.startsWith(`${root}/`);
			});
			if (!matchesRoot) continue;

			const rawParent = file.parent?.path ?? '';
			const folderPath =
				rawParent && rawParent !== '/' && rawParent !== '.' ? normalizePath(rawParent) : '';

			results.push({
				id: `local:${file.path}`,
				filePath: file.path,
				recordPath: '',
				spaceId,
				category: isVideoExt(ext) ? 'video' : 'screenshot',
				caption: '',
				favorite: false,
				spoiler: false,
				createdAt: file.stat.mtime || file.stat.ctime || Date.now(),
				fileSize: file.stat.size,
				mimeExt: ext,
				localUnlinked: true,
				folderPath,
			});
		}

		this.localCacheKey = cacheKey;
		this.localCacheItems = results;
		return results.slice();
	}

	async linkLocalFileToRecord(opts: LinkLocalFileOptions): Promise<FolioMediaItem | null> {
		const normalizedFilePath = normalizePath(opts.filePath.trim());
		const normalizedRecordPath = normalizePath(opts.recordPath.trim());
		if (!normalizedFilePath || !normalizedRecordPath || !opts.spaceId.trim()) {
			return null;
		}

		const abstract = this.app.vault.getAbstractFileByPath(normalizedFilePath);
		if (!(abstract instanceof TFile)) return null;

		const existing = this.items.find(
			(it) => it.filePath === normalizedFilePath && it.recordPath === normalizedRecordPath,
		);
		if (existing) return existing;

		const ext = getFileExtension(abstract.path);
		const resourceUrl = this.app.vault.getResourcePath(abstract);
		const probed = isVideoExt(ext)
			? await probeVideoUrlMetadata(resourceUrl)
			: await probeImageUrlMetadata(resourceUrl);

		const category: FolioCategory = VALID_CATEGORIES.has(opts.category)
			? opts.category
			: inferCategory(abstract.name);

		const item: FolioMediaItem = {
			id: generateFolioId(),
			filePath: abstract.path,
			recordPath: normalizedRecordPath,
			spaceId: opts.spaceId.trim(),
			category,
			caption: (opts.caption ?? '').trim(),
			favorite: false,
			spoiler: false,
			createdAt: Date.now(),
			width: probed.width,
			height: probed.height,
			durationSec: probed.durationSec,
			fileSize: abstract.stat.size,
			mimeExt: ext || undefined,
		};

		this.items.push(item);
		this.invalidateLocalCache();
		this.rebuildIndexes();
		this.onChange?.();
		return item;
	}

	updateItem(id: string, patch: FolioItemUpdatePatch): FolioMediaItem | null {
		const existing = this.byId.get(id);
		if (!existing || existing.embedded) return null;

		if (patch.caption !== undefined) existing.caption = patch.caption;
		if (patch.favorite !== undefined) existing.favorite = Boolean(patch.favorite);
		if (patch.spoiler !== undefined) existing.spoiler = Boolean(patch.spoiler);
		if (patch.category !== undefined && VALID_CATEGORIES.has(patch.category)) {
			existing.category = patch.category;
		}
		if (patch.recordPath !== undefined) existing.recordPath = patch.recordPath;
		if (patch.spaceId !== undefined) existing.spaceId = patch.spaceId;

		this.rebuildIndexes();
		this.onChange?.();
		return existing;
	}

	async deleteItem(id: string, deleteVaultFile = false): Promise<boolean> {
		const idx = this.items.findIndex((item) => item.id === id);
		if (idx < 0) return false;

		const [removed] = this.items.splice(idx, 1);
		this.invalidateLocalCache();
		this.rebuildIndexes();

		if (deleteVaultFile && removed) {
			const stillReferenced = this.items.some((it) => it.filePath === removed.filePath);
			if (!stillReferenced) {
				const abstract = this.app.vault.getAbstractFileByPath(removed.filePath);
				if (abstract instanceof TFile) {
					await this.app.vault.trash(abstract, true);
				}
			}
		}

		this.onChange?.();
		return true;
	}

	handleVaultRename(file: TAbstractFile, oldPath: string): boolean {
		this.invalidateLocalCache();
		if (!(file instanceof TFile) || file.path === oldPath) return false;
		let changed = false;
		for (const item of this.items) {
			if (item.filePath === oldPath) {
				item.filePath = file.path;
				const nextExt = getFileExtension(file.path);
				if (nextExt) item.mimeExt = nextExt;
				changed = true;
			}
			if (item.recordPath === oldPath) {
				item.recordPath = file.path;
				changed = true;
			}
		}
		if (changed) {
			this.rebuildIndexes();
			this.onChange?.();
		}
		return changed;
	}

	handleVaultDelete(file: TAbstractFile): boolean {
		this.invalidateLocalCache();
		if (!(file instanceof TFile)) return false;
		const before = this.items.length;
		this.items = this.items.filter((item) => item.filePath !== file.path);
		if (this.items.length !== before) {
			this.rebuildIndexes();
			this.onChange?.();
			return true;
		}
		return false;
	}

	getCombinedItemsForSpace(
		spaceId: string,
		records: CurioVaultRecord[],
		includeEmbedded: boolean,
	): FolioMediaItem[] {
		const indexed = this.getForSpace(spaceId);
		if (!includeEmbedded) return [...indexed];

		const existingPaths = new Set<string>();
		for (const item of this.items) {
			existingPaths.add(item.filePath);
		}

		const combined: FolioMediaItem[] = [...indexed];
		for (const rec of records) {
			const embedded = this.scanEmbeddedMediaForRecord(rec.filePath, spaceId, existingPaths);
			if (embedded.length > 0) {
				combined.push(...embedded);
			}
		}
		return combined;
	}

	getCombinedItemsForRecord(
		recordPath: string,
		spaceId: string,
		includeEmbedded: boolean,
	): FolioMediaItem[] {
		const indexed = this.getForRecord(recordPath);
		if (!includeEmbedded) return [...indexed];

		const existingPaths = new Set<string>();
		for (const item of this.items) {
			existingPaths.add(item.filePath);
		}

		const embedded = this.scanEmbeddedMediaForRecord(recordPath, spaceId, existingPaths);
		return embedded.length > 0 ? [...indexed, ...embedded] : [...indexed];
	}

	verifyMissingFiles(): FolioMediaItem[] {
		const missing: FolioMediaItem[] = [];
		for (const item of this.items) {
			const abstract = this.app.vault.getAbstractFileByPath(item.filePath);
			if (!(abstract instanceof TFile)) {
				missing.push(item);
			}
		}
		return missing;
	}

	pruneMissingFiles(): number {
		const missingIds = new Set(this.verifyMissingFiles().map((item) => item.id));
		if (missingIds.size === 0) return 0;

		this.items = this.items.filter((item) => !missingIds.has(item.id));
		this.invalidateLocalCache();
		this.rebuildIndexes();
		this.onChange?.();
		return missingIds.size;
	}

	exportIndexJson(): string {
		const payload = {
			schemaVersion: 1,
			exportedAt: Date.now(),
			items: this.serialize(),
		};
		return JSON.stringify(payload, null, 2);
	}

	importIndexJson(raw: string): FolioImportResult {
		const parsed: unknown = JSON.parse(raw);
		const candidateList = Array.isArray(parsed)
			? parsed
			: typeof parsed === 'object' &&
					parsed !== null &&
					Array.isArray((parsed as { items?: unknown }).items)
				? (parsed as { items: unknown[] }).items
				: null;

		if (!candidateList) {
			throw new Error('Invalid Folio index format');
		}

		const existingIds = new Set<string>(this.items.map((it) => it.id));
		const existingKeys = new Set<string>(
			this.items.map((it) => `${it.filePath}::${it.recordPath}`),
		);

		let added = 0;
		let skipped = 0;

		for (const entry of candidateList) {
			const normalized = this.normalizeImportedItem(entry);
			if (!normalized) {
				skipped += 1;
				continue;
			}
			const pairKey = `${normalized.filePath}::${normalized.recordPath}`;
			if (existingIds.has(normalized.id) || existingKeys.has(pairKey)) {
				skipped += 1;
				continue;
			}
			existingIds.add(normalized.id);
			existingKeys.add(pairKey);
			this.items.push(normalized);
			added += 1;
		}

		if (added > 0) {
			this.invalidateLocalCache();
			this.rebuildIndexes();
			this.onChange?.();
		}

		return { added, skipped };
	}

	getVaultFolders(): string[] {
		const folders: string[] = [];
		for (const file of this.app.vault.getAllLoadedFiles()) {
			if (file instanceof TFolder && file.path && file.path !== '/') {
				folders.push(normalizePath(file.path));
			}
		}
		folders.sort((a, b) => a.localeCompare(b));
		return folders;
	}

	private extractExistingRecordFolderSegment(
		itemFilePath: string,
		mediaRoot: string,
		expectedSpaceSeg?: string,
	): string | null {
		const normFile = normalizePath(itemFilePath);
		const prefix = `${mediaRoot}/`;
		if (!normFile.startsWith(prefix)) return null;
		const rel = normFile.slice(prefix.length);
		const parts = rel.split('/').filter(Boolean);
		if (parts.length < 3) return null;
		if (expectedSpaceSeg && parts[0].toLowerCase() !== expectedSpaceSeg.toLowerCase()) {
			return null;
		}
		const candidate = parts[1] ?? '';
		if (!candidate) return null;
		if (parts.length === 3 && CATEGORY_SUBFOLDER_NAMES.has(candidate.toLowerCase())) {
			return null;
		}
		return candidate;
	}

	resolveRecordFolderSegment(
		recordPath: string,
		fallbackTitle: string,
		spaceId: string,
		spaceName?: string,
	): string {
		const settings = this.getSettings();
		const mediaRoot = normalizePath(
			(settings.mediaFolder || 'Attachments/Folio').trim() || 'Attachments/Folio',
		);
		const expectedSpaceSeg = spaceName
			? sanitizePathSegment(spaceName, sanitizePathSegment(spaceId, 'Space'))
			: undefined;
		const normalizedRecordPath = recordPath.trim() ? normalizePath(recordPath.trim()) : '';

		// 1. Reuse existing folder segment if this exact recordPath already has uploads in this space.
		if (normalizedRecordPath) {
			for (const item of this.items) {
				if (item.spaceId !== spaceId) continue;
				if (normalizePath(item.recordPath) !== normalizedRecordPath) continue;
				const existingSeg = this.extractExistingRecordFolderSegment(
					item.filePath,
					mediaRoot,
					expectedSpaceSeg,
				);
				if (existingSeg) return existingSeg;
			}
		}

		// 2. Extract real vault basename from recordPath (never raw YAML title unless recordPath is empty).
		const rawBase = normalizedRecordPath
			? extractRecordBasename(normalizedRecordPath)
			: fallbackTitle;
		const baseSeg = sanitizePathSegment(rawBase, sanitizePathSegment(fallbackTitle, 'Record'));
		if (!normalizedRecordPath) return baseSeg;

		// 3. Detect cross-folder basename collisions across vault .md files and indexed records in this space.
		const baseLower = baseSeg.toLowerCase();
		const allOtherRecordPaths = new Set<string>();
		const allOtherBaseSegsLower = new Set<string>();
		const collidingPeers: string[] = [];

		for (const mdFile of this.app.vault.getMarkdownFiles()) {
			const otherPath = normalizePath(mdFile.path);
			if (otherPath === normalizedRecordPath) continue;
			allOtherRecordPaths.add(otherPath);
			const otherSeg = sanitizePathSegment(extractRecordBasename(otherPath), 'Record');
			const otherLower = otherSeg.toLowerCase();
			allOtherBaseSegsLower.add(otherLower);
			if (otherLower === baseLower) {
				collidingPeers.push(otherPath);
			}
		}

		const ownedByOtherRecord = new Set<string>();
		const spaceItems = this.bySpace.get(spaceId) ?? [];
		for (const item of spaceItems) {
			const otherRec = item.recordPath ? normalizePath(item.recordPath) : '';
			if (!otherRec || otherRec === normalizedRecordPath) continue;
			const existingOtherSeg = this.extractExistingRecordFolderSegment(
				item.filePath,
				mediaRoot,
				expectedSpaceSeg,
			);
			if (existingOtherSeg) {
				ownedByOtherRecord.add(existingOtherSeg.toLowerCase());
			}
			if (!allOtherRecordPaths.has(otherRec)) {
				allOtherRecordPaths.add(otherRec);
				const otherSeg = sanitizePathSegment(extractRecordBasename(otherRec), 'Record');
				const otherLower = otherSeg.toLowerCase();
				allOtherBaseSegsLower.add(otherLower);
				if (otherLower === baseLower) {
					collidingPeers.push(otherRec);
				}
			}
		}

		// 5. Unique note -> clean human-readable folder name with zero suffix.
		if (collidingPeers.length === 0 && !ownedByOtherRecord.has(baseLower)) {
			return baseSeg;
		}

		// 4. Real collision -> disambiguate with immediate parent folder name if distinct, else 4-char hex hash.
		const parentFolder = extractParentFolderName(normalizedRecordPath);
		if (parentFolder) {
			const parentSeg = sanitizePathSegment(parentFolder, '');
			if (parentSeg) {
				const withParent = sanitizePathSegment(`${baseSeg} (${parentSeg})`, baseSeg);
				const withParentLower = withParent.toLowerCase();
				const parentCollidesWithPeer = collidingPeers.some((peerPath) => {
					const peerParent = sanitizePathSegment(extractParentFolderName(peerPath), '');
					return peerParent.toLowerCase() === parentSeg.toLowerCase();
				});
				if (
					!parentCollidesWithPeer &&
					!allOtherBaseSegsLower.has(withParentLower) &&
					!ownedByOtherRecord.has(withParentLower)
				) {
					return withParent;
				}
			}
		}

		const hash = shortPathHash(normalizedRecordPath);
		return sanitizePathSegment(`${baseSeg}-${hash}`, `${baseSeg}-${hash}`);
	}

	buildTargetFolder(
		spaceId: string,
		spaceName: string,
		recordTitle: string,
		category: FolioCategory = 'screenshot',
		recordPath = '',
	): string {
		const settings = this.getSettings();
		const root = normalizePath((settings.mediaFolder || 'Attachments/Folio').trim() || 'Attachments/Folio');
		const structure = settings.folderStructure;

		let baseFolder = root;
		if (structure === 'by_space') {
			const safeSpace = sanitizePathSegment(spaceName, sanitizePathSegment(spaceId, 'Space'));
			baseFolder = normalizePath(`${root}/${safeSpace}`);
		} else if (structure === 'by_record') {
			const safeSpace = sanitizePathSegment(spaceName, sanitizePathSegment(spaceId, 'Space'));
			const safeRecord = this.resolveRecordFolderSegment(recordPath, recordTitle, spaceId, spaceName);
			baseFolder = normalizePath(`${root}/${safeSpace}/${safeRecord}`);
		}

		if (settings.categorySubfolders) {
			return normalizePath(`${baseFolder}/${getCategorySubfolderName(category)}`);
		}
		return baseFolder;
	}

	private async ensureFolder(folderPath: string): Promise<void> {
		const normalized = normalizePath(folderPath);
		if (!normalized || normalized === '.' || normalized === '/') return;

		const segments = normalized.split('/').filter(Boolean);
		let current = '';
		for (const seg of segments) {
			current = current ? `${current}/${seg}` : seg;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (!existing) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// Concurrent folder creation race: re-verify existence.
					if (!this.app.vault.getAbstractFileByPath(current)) {
						throw new Error(`Failed to create folder: ${current}`);
					}
				}
			}
		}
	}

	private deduplicateFilePath(folderPath: string, originalFileName: string): string {
		const { stem, ext } = splitFileName(originalFileName);
		const suffix = ext ? `.${ext}` : '';
		let candidate = normalizePath(`${folderPath}/${stem}${suffix}`);
		let counter = 2;
		while (this.app.vault.getAbstractFileByPath(candidate)) {
			candidate = normalizePath(`${folderPath}/${stem}-${counter}${suffix}`);
			counter += 1;
		}
		return candidate;
	}

	private scanEmbeddedMediaForRecord(
		recordPath: string,
		spaceId: string,
		existingPaths: Set<string>,
	): FolioMediaItem[] {
		const mdAbstract = this.app.vault.getAbstractFileByPath(recordPath);
		if (!(mdAbstract instanceof TFile)) return [];

		// Read-only memory lookup via Obsidian metadataCache — ZERO disk reads or note edits.
		const cache = this.app.metadataCache.getFileCache(mdAbstract);
		const embeds = cache?.embeds;
		if (!embeds || embeds.length === 0) return [];

		const results: FolioMediaItem[] = [];
		const seenInRecord = new Set<string>();

		for (const embed of embeds) {
			const linkpath = embed.link.split('#')[0]?.trim();
			if (!linkpath) continue;
			const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, recordPath);
			if (!(target instanceof TFile)) continue;

			const ext = getFileExtension(target.path);
			if (!isSupportedMediaExt(ext)) continue;
			if (existingPaths.has(target.path) || seenInRecord.has(target.path)) continue;

			seenInRecord.add(target.path);

			const displayText = embed.displayText?.trim() ?? '';
			const caption =
				displayText && displayText !== embed.link && displayText !== target.name
					? displayText
					: '';

			results.push({
				id: `emb:${recordPath}::${target.path}`,
				filePath: target.path,
				recordPath,
				spaceId,
				category: isVideoExt(ext) ? 'video' : 'screenshot',
				caption,
				favorite: false,
				spoiler: false,
				createdAt: target.stat.ctime || target.stat.mtime || Date.now(),
				fileSize: target.stat.size,
				mimeExt: ext,
				embedded: true,
			});
		}

		return results;
	}

	private normalizeImportedItem(raw: unknown): FolioMediaItem | null {
		if (typeof raw !== 'object' || raw === null) return null;
		const obj = raw as Record<string, unknown>;
		const filePath = typeof obj.filePath === 'string' ? normalizePath(obj.filePath.trim()) : '';
		const recordPath = typeof obj.recordPath === 'string' ? normalizePath(obj.recordPath.trim()) : '';
		const spaceId = typeof obj.spaceId === 'string' ? obj.spaceId.trim() : '';
		if (!filePath || !recordPath || !spaceId) return null;

		const rawCategory = typeof obj.category === 'string' ? (obj.category as FolioCategory) : undefined;
		const category: FolioCategory =
			rawCategory && VALID_CATEGORIES.has(rawCategory)
				? rawCategory
				: inferCategory(filePath);

		const id =
			typeof obj.id === 'string' && obj.id.trim().length > 0 && !obj.id.startsWith('emb:')
				? obj.id.trim()
				: generateFolioId();

		const mimeExt =
			typeof obj.mimeExt === 'string' && obj.mimeExt.trim().length > 0
				? obj.mimeExt.trim().toLowerCase()
				: getFileExtension(filePath) || undefined;

		return {
			id,
			filePath,
			recordPath,
			spaceId,
			category,
			caption: typeof obj.caption === 'string' ? obj.caption : '',
			favorite: Boolean(obj.favorite),
			spoiler: Boolean(obj.spoiler),
			createdAt:
				typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
					? obj.createdAt
					: Date.now(),
			width: typeof obj.width === 'number' && obj.width > 0 ? obj.width : undefined,
			height: typeof obj.height === 'number' && obj.height > 0 ? obj.height : undefined,
			durationSec:
				typeof obj.durationSec === 'number' && obj.durationSec >= 0
					? obj.durationSec
					: undefined,
			fileSize:
				typeof obj.fileSize === 'number' && obj.fileSize >= 0 ? obj.fileSize : undefined,
			mimeExt,
		};
	}

	private rebuildIndexes(): void {
		this.byId.clear();
		this.byFilePath.clear();
		this.bySpace.clear();
		this.byRecord.clear();
		this.countsByRecord.clear();

		for (const item of this.items) {
			this.byId.set(item.id, item);

			let fpList = this.byFilePath.get(item.filePath);
			if (!fpList) {
				fpList = [];
				this.byFilePath.set(item.filePath, fpList);
			}
			fpList.push(item);

			let spaceList = this.bySpace.get(item.spaceId);
			if (!spaceList) {
				spaceList = [];
				this.bySpace.set(item.spaceId, spaceList);
			}
			spaceList.push(item);

			let recList = this.byRecord.get(item.recordPath);
			if (!recList) {
				recList = [];
				this.byRecord.set(item.recordPath, recList);
			}
			recList.push(item);

			this.countsByRecord.set(
				item.recordPath,
				(this.countsByRecord.get(item.recordPath) ?? 0) + 1,
			);
		}
	}
}
