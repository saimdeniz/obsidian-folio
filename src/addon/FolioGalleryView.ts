import { Notice, type App } from 'obsidian';
import type {
	CurioCompactUtilMenuItem,
	CurioSpaceViewContext,
	CurioVaultRecord,
	CurioVirtualPosterGridHandle,
	CurioVirtualPosterGridOptions,
} from './curioApiTypes';
import {
	formatAspectBadge,
	formatDuration,
	formatFileSize,
	getFileExtension,
	inferCategory,
	isVideoExt,
	type FolioIndex,
} from '../core/FolioIndex';
import { t, type I18nKey } from '../i18n';
import type {
	FolioCategory,
	FolioMediaItem,
	FolioSettings,
	FolioSortMode,
	FolioSubTab,
	FolioViewDensity,
} from '../types';
import { openFolioLightboxModal } from './FolioLightboxModal';
import { buildRecordCandidateMap, openFolioUploadModal } from './FolioUploadModal';

export interface FolioHost {
	app: App;
	settings: FolioSettings;
	index: FolioIndex;
	saveAll: () => Promise<void>;
	notifyCurio: () => void;
}

export interface FolioGalleryViewOptions {
	host: FolioHost;
	ctx: CurioSpaceViewContext;
}

type GalleryFilterMode =
	| 'all'
	| 'favorites'
	| 'hide_spoilers'
	| 'reveal_spoilers'
	| 'folio_only'
	| 'embedded_only';

type VideoLengthFilter = 'all' | 'short' | 'long';

interface SubTabDef {
	id: FolioSubTab;
	labelKey: I18nKey;
	icon: string;
	color: string;
}

const SUB_TABS: readonly SubTabDef[] = [
	{ id: 'overview', labelKey: 'tabs.overview', icon: 'layout-grid', color: '#d98a36' },
	{ id: 'favorites', labelKey: 'tabs.favorites', icon: 'heart', color: '#c94a5a' },
	{ id: 'screenshots', labelKey: 'tabs.screenshots', icon: 'image', color: '#4e79a7' },
	{ id: 'videos', labelKey: 'tabs.videos', icon: 'film', color: '#c45b3e' },
	{ id: 'artwork', labelKey: 'tabs.artwork', icon: 'palette', color: '#7e57c2' },
	{ id: 'albums', labelKey: 'tabs.albums', icon: 'layers', color: '#3d8b6b' },
	{ id: 'local', labelKey: 'tabs.local', icon: 'folder', color: '#2ea8a0' },
];

const VALID_SUB_TABS = new Set<string>(SUB_TABS.map((tab) => tab.id));
const MAX_RAIL_ITEMS = 10;
const ARTWORK_MASONRY_LIMIT = 80;
const ALL_RECORDS_VALUE = '__all__';

function getDensityColumns(hostWidth: number, d: FolioViewDensity): number {
	if (hostWidth <= 600) {
		return d === 'cinema' ? 1 : 2;
	}
	if (hostWidth <= 960) {
		return d === 'cinema' ? 2 : 3;
	}
	return d === 'compact' ? 5 : d === 'cinema' ? 2 : 4;
}

function getDensityGap(d: FolioViewDensity): number {
	return d === 'compact' ? 8 : d === 'cinema' ? 14 : 10;
}

function isVideoFile(item: FolioMediaItem): boolean {
	const ext = item.mimeExt || getFileExtension(item.filePath);
	return isVideoExt(ext);
}

function getFileName(filePath: string): string {
	const slashIdx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
	return slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
}

function computeAspectRatio(item: FolioMediaItem): number {
	if (item.width && item.height && item.width > 0 && item.height > 0) {
		const raw = item.width / item.height;
		return Math.max(0.55, Math.min(3.2, raw));
	}
	return 1.777;
}

interface AlbumGroup {
	recordPath: string;
	recordTitle: string;
	record?: CurioVaultRecord;
	items: FolioMediaItem[];
	screenshotCount: number;
	videoCount: number;
	artworkCount: number;
	latestAt: number;
}

interface LocalFolderGroup {
	folderPath: string;
	displayName: string;
	items: FolioMediaItem[];
	imageCount: number;
	videoCount: number;
	totalSize: number;
	latestAt: number;
}

export function renderFolioGalleryView(opts: FolioGalleryViewOptions): () => void {
	const { host, ctx } = opts;
	const { container, studioRoot, space, records, ui } = ctx;

	container.empty();
	const root = container.createDiv({ cls: 'bc-addon-page fl-page' });

	const recordMap = new Map<string, CurioVaultRecord>();
	const { recordToLabel } = buildRecordCandidateMap(records);
	const recordTitleMap = new Map<string, string>();
	for (const rec of records) {
		recordMap.set(rec.filePath, rec);
		recordTitleMap.set(rec.filePath, recordToLabel.get(rec.filePath) ?? (rec.title || rec.basename).trim());
	}

	const getRecordTitle = (recordPath: string): string => {
		const found = recordTitleMap.get(recordPath);
		if (found) return found;
		const base = getFileName(recordPath);
		return base.endsWith('.md') ? base.slice(0, -3) : base;
	};

	const initialTabParam = ctx.params?.tab;
	let activeTab: FolioSubTab =
		initialTabParam && VALID_SUB_TABS.has(initialTabParam)
			? (initialTabParam as FolioSubTab)
			: VALID_SUB_TABS.has(host.settings.defaultTab)
				? host.settings.defaultTab
				: 'overview';

	let selectedRecordPath: string | null =
		ctx.params?.record && ctx.params.record.trim().length > 0 ? ctx.params.record.trim() : null;
	let selectedLocalFolder: string | null =
		ctx.params?.localFolder && ctx.params.localFolder.trim().length > 0 ? ctx.params.localFolder.trim() : null;

	const pushNavState = (): void => {
		const nextParams: Record<string, string> = { tab: activeTab };
		if (selectedRecordPath) nextParams.record = selectedRecordPath;
		if (selectedLocalFolder) nextParams.localFolder = selectedLocalFolder;
		ctx.onPushNavState?.(nextParams);
	};
	let searchQuery = '';
	let filterMode: GalleryFilterMode = 'all';
	let sortMode: FolioSortMode = 'newest';
	let density: FolioViewDensity = host.settings.viewDensity || 'comfortable';
	let videoLengthFilter: VideoLengthFilter = 'all';

	const revealedSpoilers = new Set<string>();
	const activeHoverVideos = new Set<HTMLVideoElement>();
	const activeVirtualGrids: CurioVirtualPosterGridHandle[] = [];
	const cleanups: Array<() => void> = [];
	const pillButtons = new Map<FolioSubTab, HTMLButtonElement>();

	const disconnectVirtualGrids = (): void => {
		for (const handle of activeVirtualGrids) {
			try {
				handle.disconnect();
			} catch {
				// Ignore virtual grid teardown errors.
			}
		}
		activeVirtualGrids.length = 0;
	};

	const mountVirtualGrid = <T>(
		optsGrid: Omit<CurioVirtualPosterGridOptions<T>, 'parent' | 'getColumns' | 'gapPx'>,
	): CurioVirtualPosterGridHandle => {
		const activeDensity = density;
		const handle = ui.renderVirtualPosterGrid<T>({
			...optsGrid,
			parent: bodyHost,
			getColumns: (w) => getDensityColumns(w, activeDensity),
			gapPx: getDensityGap(activeDensity),
			overscanBefore: optsGrid.overscanBefore ?? 480,
			overscanAfter: optsGrid.overscanAfter ?? 720,
		});
		handle.stage.setAttr('data-density', activeDensity);
		activeVirtualGrids.push(handle);
		return handle;
	};

	const stopAllHoverVideos = (): void => {
		for (const vid of activeHoverVideos) {
			try {
				vid.pause();
				vid.currentTime = 0;
			} catch {
				// Ignore media errors during cleanup.
			}
		}
		activeHoverVideos.clear();
	};

	const canHoverPlay = (): boolean => {
		if (studioRoot.getAttribute('data-ui-mode') === 'mobile') return false;
		if (typeof window.matchMedia === 'function') {
			return window.matchMedia('(hover: hover)').matches;
		}
		return true;
	};

	const isSpoilerMasked = (item: FolioMediaItem): boolean => {
		if (filterMode === 'reveal_spoilers') return false;
		if (!host.settings.blurSpoilers) return false;
		return item.spoiler && !revealedSpoilers.has(item.id);
	};

	const getTabDef = (tabId: FolioSubTab): SubTabDef =>
		SUB_TABS.find((def) => def.id === tabId) ?? SUB_TABS[0];

	const getDefaultUploadCategory = (): FolioCategory => {
		if (activeTab === 'videos') return 'video';
		if (activeTab === 'artwork') return 'artwork';
		return 'screenshot';
	};

	const openUpload = (recordOverride?: string | null, categoryOverride?: FolioCategory): void => {
		openFolioUploadModal({
			app: host.app,
			studioRoot,
			ui,
			index: host.index,
			space,
			records,
			defaultRecordPath: recordOverride ?? selectedRecordPath ?? undefined,
			defaultCategory: categoryOverride ?? getDefaultUploadCategory(),
			onUploaded: () => {
				void host.saveAll();
				host.notifyCurio();
				renderBody();
			},
		});
	};

	const openLightbox = (items: FolioMediaItem[], startIndex: number): void => {
		stopAllHoverVideos();
		openFolioLightboxModal({
			app: host.app,
			studioRoot,
			ui,
			index: host.index,
			settings: host.settings,
			space,
			records,
			items,
			startIndex,
			recordTitleMap,
			onMutated: () => {
				void host.saveAll();
				host.notifyCurio();
				renderBody();
			},
			onOpenInspector: (filePath) => ctx.onOpenInspector(filePath),
		});
	};

	const openLinkLocalModal = (item: FolioMediaItem): void => {
		const { labels: candidateLabels, labelToRecord } = buildRecordCandidateMap(records);
		let selectedRec: CurioVaultRecord | null = null;
		let linkCategory: FolioCategory = inferCategory(item.filePath);
		let linking = false;

		const modal = ui.createModal({
			studioRoot,
			boxClass: 'fl-link-modal-box',
			maxWidth: '460px',
			title: t('local.linkModalTitle'),
			subtitle: getFileName(item.filePath),
		});

		const body = modal.box.createDiv({ cls: 'fl-upload-body bc-scroll' });
		body.createDiv({ cls: 'fl-field-hint', text: t('local.linkModalDesc') });

		const recField = body.createDiv({ cls: 'fl-field' });
		recField.createEl('label', { cls: 'fl-field-lbl bc-mono', text: t('upload.recordLabel') });
		const recWrap = recField.createDiv({ cls: 'fl-record-picker' });
		const recInput = recWrap.createEl('input', {
			cls: 'bc-input fl-record-input',
			attr: {
				type: 'text',
				placeholder: t('upload.recordPlaceholder'),
				autocomplete: 'off',
			},
		});

		const catField = body.createDiv({ cls: 'fl-field' });
		catField.createEl('label', { cls: 'fl-field-lbl bc-mono', text: t('upload.categoryLabel') });
		ui.createSegmented<FolioCategory>({
			parent: catField,
			fullWidth: true,
			value: linkCategory,
			options: [
				{ value: 'screenshot', label: t('category.screenshot'), icon: 'image' },
				{ value: 'video', label: t('category.video'), icon: 'film' },
				{ value: 'artwork', label: t('category.artwork'), icon: 'palette' },
			],
			onChange: (next) => {
				linkCategory = next;
			},
		});

		const foot = modal.box.createDiv({ cls: 'bc-modal-foot fl-upload-foot' });
		const cancelBtn = foot.createEl('button', {
			cls: 'bc-btn',
			attr: { type: 'button' },
			text: t('upload.cancelBtn'),
		});
		cancelBtn.addEventListener('click', () => modal.close());

		const submitBtn = foot.createEl('button', {
			cls: 'bc-btn bc-btn-accent',
			attr: { type: 'button' },
		});
		ui.createIcon(submitBtn, 'link', 13);
		const submitLbl = submitBtn.createSpan({ text: t('local.linkBtn') });

		const syncSubmit = (): void => {
			submitBtn.disabled = linking || !selectedRec;
			submitLbl.setText(linking ? t('local.linkingBtn') : t('local.linkBtn'));
		};

		ui.attachSuggester({
			input: recInput,
			anchor: recWrap,
			getCandidates: () => candidateLabels,
			onSelect: (chosen) => {
				selectedRec = labelToRecord.get(chosen) ?? null;
				recInput.value = chosen;
				syncSubmit();
			},
			maxItems: 12,
			cacheCandidates: true,
		});

		recInput.addEventListener('input', () => {
			const trimmed = recInput.value.trim();
			const exact = labelToRecord.get(trimmed);
			if (exact) {
				selectedRec = exact;
			} else {
				const lower = trimmed.toLowerCase();
				if (lower.length > 0) {
					const matches = records.filter(
						(r) =>
							r.title.toLowerCase() === lower ||
							r.basename.toLowerCase() === lower,
					);
					selectedRec = matches.length === 1 ? (matches[0] ?? null) : null;
				} else {
					selectedRec = null;
				}
			}
			syncSubmit();
		});

		submitBtn.addEventListener('click', () => {
			if (linking || !selectedRec) return;
			linking = true;
			syncSubmit();
			const targetRec = selectedRec;
			void host.index
				.linkLocalFileToRecord({
					filePath: item.filePath,
					recordPath: targetRec.filePath,
					spaceId: space.id,
					category: linkCategory,
				})
				.then((linked) => {
					if (!linked) {
						new Notice(t('notice.localLinkFailed'));
						linking = false;
						syncSubmit();
						return;
					}
					const title = (targetRec.title || targetRec.basename).trim();
					new Notice(t('notice.localLinked', { record: title }));
					void host.saveAll();
					host.notifyCurio();
					modal.close();
					renderBody();
				})
				.catch(() => {
					new Notice(t('notice.localLinkFailed'));
					linking = false;
					syncSubmit();
				});
		});

		syncSubmit();
		recInput.focus();
	};

	const toggleFavorite = (item: FolioMediaItem, clickedBtn?: HTMLButtonElement): void => {
		if (item.embedded) return;
		const nextFav = !item.favorite;
		const updated = host.index.updateItem(item.id, { favorite: nextFav });
		if (!updated) return;
		item.favorite = nextFav;
		void host.saveAll();

		// When viewing a favorites-filtered list, re-render the body so unfavorited cards leave cleanly.
		if (activeTab === 'favorites' || filterMode === 'favorites') {
			renderBody();
			return;
		}

		// Zero-flicker in-place DOM update across Screenshots, Videos, Artwork, Overview & Albums
		const nextLabel = nextFav ? t('lightbox.unfavorite') : t('lightbox.favorite');
		const allBtns = root.querySelectorAll<HTMLButtonElement>('button.fl-fav-btn');
		for (let i = 0; i < allBtns.length; i++) {
			const btn = allBtns[i];
			if (btn.dataset.itemId !== item.id) continue;
			btn.dataset.fav = String(nextFav);
			btn.setAttribute('aria-label', nextLabel);
		}
		if (clickedBtn && clickedBtn.isConnected) {
			clickedBtn.classList.remove('bc-cs-pop-anim');
			void clickedBtn.offsetWidth;
			clickedBtn.classList.add('bc-cs-pop-anim');
		}
	};

	const buildFilterMenuOptions = (): readonly CurioCompactUtilMenuItem<GalleryFilterMode>[] => {
		const options: CurioCompactUtilMenuItem<GalleryFilterMode>[] = [
			{ value: 'all', label: t('category.all'), icon: 'layers' },
			{ value: 'favorites', label: t('tabs.favorites'), icon: 'heart' },
			{ value: 'hide_spoilers', label: t('toolbar.blurSpoilers'), icon: 'eye-off' },
			{ value: 'reveal_spoilers', label: t('toolbar.showSpoilers'), icon: 'eye' },
		];
		if (host.settings.includeEmbeddedNoteMedia) {
			options.push(
				{ value: 'folio_only', label: t('lightbox.sourceIndexed'), icon: 'folder' },
				{ value: 'embedded_only', label: t('lightbox.sourceEmbedded'), icon: 'file-text' },
			);
		}
		return options;
	};

	const sortMenuOptions: readonly CurioCompactUtilMenuItem<FolioSortMode>[] = [
		{ value: 'newest', label: t('toolbar.sortNewest'), icon: 'clock' },
		{ value: 'oldest', label: t('toolbar.sortOldest'), icon: 'history' },
		{ value: 'largest', label: t('toolbar.sortLargest'), icon: 'hard-drive' },
		{ value: 'name', label: t('toolbar.sortName'), icon: 'file-text' },
		{ value: 'record', label: t('toolbar.sortRecord'), icon: 'book-open' },
	];

	const densityMenuOptions: readonly CurioCompactUtilMenuItem<FolioViewDensity>[] = [
		{ value: 'comfortable', label: t('toolbar.densityComfortable'), icon: 'layout-grid' },
		{ value: 'compact', label: t('toolbar.densityCompact'), icon: 'columns' },
		{ value: 'cinema', label: t('toolbar.densityCinema'), icon: 'maximize-2' },
	];

	// ── Band 1: Curio Page Hero Band ──
	let searchInputEl: HTMLInputElement | null = null;
	let recordFilterHost: HTMLElement | null = null;
	let filterMenuBtn: ReturnType<typeof ui.utilBar.createMenuButton<GalleryFilterMode>> | null = null;
	let sortMenuBtn: ReturnType<typeof ui.utilBar.createMenuButton<FolioSortMode>> | null = null;
	let densityMenuBtn: ReturnType<typeof ui.utilBar.createMenuButton<FolioViewDensity>> | null = null;

	const heroBandEl = ui.renderPageHeroBand({
		parent: root,
		title: t('app.name'),
		subtitle: `${space.name} · ${t('app.subtitle')}`,
		accentColor: getTabDef(activeTab).color,
		renderRight: (rightEl) => {
			const row = ui.utilBar.createRow(rightEl);

			recordFilterHost = row.createDiv({ cls: 'fl-record-filter-host is-hidden' });

			searchInputEl = ui.utilBar.createSearch({
				parent: row,
				placeholder: t('toolbar.searchPlaceholder'),
				value: searchQuery,
				ariaLabel: t('toolbar.searchPlaceholder'),
				debounceMs: 120,
				onInput: (val) => {
					searchQuery = val;
					renderBody();
				},
				registerCleanup: (fn) => cleanups.push(fn),
			});

			filterMenuBtn = ui.utilBar.createMenuButton<GalleryFilterMode>({
				parent: row,
				key: 'folio-filter',
				icon: 'sliders-horizontal',
				label: t('toolbar.filterCategory'),
				menuTitle: t('toolbar.filterCategory'),
				options: buildFilterMenuOptions,
				getValue: () => filterMode,
				defaultValue: 'all',
				onSelect: (val) => {
					filterMode = val;
					filterMenuBtn?.sync();
					renderBody();
				},
			});

			sortMenuBtn = ui.utilBar.createMenuButton<FolioSortMode>({
				parent: row,
				key: 'folio-sort',
				icon: 'arrow-up-down',
				label: t('toolbar.sortLabel'),
				menuTitle: t('toolbar.sortLabel'),
				options: sortMenuOptions,
				getValue: () => sortMode,
				defaultValue: 'newest',
				onSelect: (val) => {
					sortMode = val;
					sortMenuBtn?.sync();
					renderBody();
				},
			});

			densityMenuBtn = ui.utilBar.createMenuButton<FolioViewDensity>({
				parent: row,
				key: 'folio-density',
				icon: 'layout-grid',
				label: t('toolbar.densityLabel'),
				menuTitle: t('toolbar.densityLabel'),
				options: densityMenuOptions,
				getValue: () => density,
				defaultValue: 'comfortable',
				onSelect: (val) => {
					density = val;
					host.settings.viewDensity = val;
					void host.saveAll();
					densityMenuBtn?.sync();
					renderBody();
				},
			});

			ui.utilBar.createButton({
				parent: row,
				icon: 'plus',
				accent: true,
				label: t('toolbar.upload'),
				tooltip: t('toolbar.upload'),
				onClick: () => openUpload(),
			});
		},
	});

	const heroTitleEl = heroBandEl.querySelector<HTMLElement>('.bc-page-band-title');
	const heroSubEl = heroBandEl.querySelector<HTMLElement>('.bc-page-band-sub');

	const syncHeroHeader = (allItems: FolioMediaItem[], localCount?: number): void => {
		const tabDef = getTabDef(activeTab);
		heroBandEl.setCssProps({ '--bc-band-accent': tabDef.color });
		if (heroTitleEl) {
			heroTitleEl.setText(activeTab === 'overview' ? t('app.name') : t(tabDef.labelKey));
		}
		if (!heroSubEl) return;

		if (activeTab === 'overview') {
			heroSubEl.setText(`${space.name} · ${t('app.subtitle')}`);
			return;
		}
		if (activeTab === 'local') {
			const count = localCount ?? host.index.getLocalUnlinkedItems(space.id).length;
			heroSubEl.setText(
				selectedLocalFolder
					? `${selectedLocalFolder} · ${t('hero.localSub')}`
					: `${t('hero.localSub')} · ${t('local.filesCount', { count })}`,
			);
			return;
		}
		if (activeTab === 'albums') {
			const recCount = new Set(allItems.map((it) => it.recordPath)).size;
			heroSubEl.setText(t('hero.albumsSub', { count: recCount }));
			return;
		}
		if (activeTab === 'screenshots') {
			const pool = allItems.filter((it) => it.category === 'screenshot');
			const recCount = new Set(pool.map((it) => it.recordPath)).size;
			heroSubEl.setText(t('hero.screenshotsSub', { count: pool.length, records: recCount }));
			return;
		}
		if (activeTab === 'videos') {
			const pool = allItems.filter((it) => it.category === 'video');
			const totalSec = pool.reduce((sum, it) => sum + (it.durationSec ?? 0), 0);
			const durText = totalSec > 0 ? ` · ${formatDuration(totalSec)}` : '';
			heroSubEl.setText(`${t('hero.videosSub', { count: pool.length })}${durText}`);
			return;
		}
		if (activeTab === 'artwork') {
			const pool = allItems.filter((it) => it.category === 'artwork');
			heroSubEl.setText(t('hero.artworkSub', { count: pool.length }));
			return;
		}
		if (activeTab === 'favorites') {
			const pool = allItems.filter((it) => it.favorite);
			heroSubEl.setText(t('hero.favoritesSub', { count: pool.length, space: space.name }));
		}
	};

	const syncRecordDropdown = (pool: FolioMediaItem[] | null): void => {
		if (!recordFilterHost) return;
		recordFilterHost.empty();
		if (!pool || pool.length === 0) {
			recordFilterHost.addClass('is-hidden');
			return;
		}

		const counts = new Map<string, number>();
		for (const item of pool) {
			counts.set(item.recordPath, (counts.get(item.recordPath) ?? 0) + 1);
		}
		if (counts.size <= 1 && !selectedRecordPath) {
			recordFilterHost.addClass('is-hidden');
			return;
		}

		const ranked = Array.from(counts.entries()).sort(
			(a, b) => b[1] - a[1] || getRecordTitle(a[0]).localeCompare(getRecordTitle(b[0])),
		);
		if (selectedRecordPath && !counts.has(selectedRecordPath)) {
			ranked.unshift([selectedRecordPath, 0]);
		}

		const options: Array<{ value: string; label: string; meta?: string; icon?: string }> = [
			{
				value: ALL_RECORDS_VALUE,
				label: t('toolbar.allRecords'),
				meta: String(pool.length),
				icon: 'layers',
			},
			...ranked.map(([recPath, count]) => ({
				value: recPath,
				label: getRecordTitle(recPath),
				meta: String(count),
				icon: 'book-open',
			})),
		];

		recordFilterHost.removeClass('is-hidden');
		ui.createDropdown<string>({
			parent: recordFilterHost,
			options,
			value: selectedRecordPath ?? ALL_RECORDS_VALUE,
			placeholder: t('toolbar.allRecords'),
			searchable: true,
			align: 'right',
			minWidth: '164px',
			onChange: (val) => {
				const next = val === ALL_RECORDS_VALUE ? null : val;
				if (next === selectedRecordPath) return;
				selectedRecordPath = next;
				pushNavState();
				renderBody();
			},
		});
	};

	// ── Band 2: Color-Coded Sub-Pill Bar ──
	const pillBarEl = root.createEl('nav', {
		cls: 'bc-sub-pill-bar fl-pill-bar',
		attr: { 'aria-label': t('app.name') },
	});

	const switchTab = (nextTab: FolioSubTab): void => {
		const prevTab = activeTab;
		const prevLocal = selectedLocalFolder;
		if (nextTab === 'local' && activeTab === 'local' && selectedLocalFolder !== null) {
			selectedLocalFolder = null;
		}
		activeTab = nextTab;
		for (const [id, btn] of pillButtons) {
			btn.setAttr('data-active', String(id === activeTab));
		}
		heroBandEl.setCssProps({ '--bc-band-accent': getTabDef(activeTab).color });
		if (prevTab !== activeTab || prevLocal !== selectedLocalFolder) {
			pushNavState();
		}
		renderBody();
	};

	for (const tab of SUB_TABS) {
		const btn = pillBarEl.createEl('button', {
			cls: 'bc-sub-pill',
			attr: {
				type: 'button',
				'data-active': String(tab.id === activeTab),
			},
		});
		btn.setCssProps({ '--bc-pill-c': tab.color });
		ui.createIcon(btn, tab.icon, 14);
		btn.createSpan({ text: t(tab.labelKey) });
		btn.addEventListener('click', () => switchTab(tab.id));
		pillButtons.set(tab.id, btn);
	}

	const bodyHost = root.createDiv({ cls: 'bc-col-body fl-body' });

	// ── Filtering & Sorting Pipeline ──
	const getSpaceItems = (): FolioMediaItem[] =>
		host.index.getCombinedItemsForSpace(
			space.id,
			records,
			host.settings.includeEmbeddedNoteMedia,
		);

	const resetAllFilters = (): void => {
		searchQuery = '';
		if (searchInputEl) searchInputEl.value = '';
		filterMode = 'all';
		selectedRecordPath = null;
		videoLengthFilter = 'all';
		filterMenuBtn?.sync();
		renderBody();
	};

	const filterAndSortItems = (
		items: FolioMediaItem[],
		options?: { ignoreRecordFilter?: boolean },
	): FolioMediaItem[] => {
		const q = searchQuery.trim().toLowerCase();
		const filtered = items.filter((item) => {
			if (!options?.ignoreRecordFilter && selectedRecordPath && item.recordPath !== selectedRecordPath) {
				return false;
			}
			if (filterMode === 'favorites' && !item.favorite) return false;
			if (filterMode === 'hide_spoilers' && item.spoiler) return false;
			if (filterMode === 'folio_only' && item.embedded) return false;
			if (filterMode === 'embedded_only' && !item.embedded) return false;

			if (q.length > 0) {
				const cap = (item.caption || '').toLowerCase();
				const recTitle = getRecordTitle(item.recordPath).toLowerCase();
				const fileName = getFileName(item.filePath).toLowerCase();
				if (!cap.includes(q) && !recTitle.includes(q) && !fileName.includes(q)) {
					return false;
				}
			}
			return true;
		});

		filtered.sort((a, b) => {
			if (sortMode === 'oldest') return a.createdAt - b.createdAt;
			if (sortMode === 'largest') return (b.fileSize ?? 0) - (a.fileSize ?? 0);
			if (sortMode === 'name') {
				return getFileName(a.filePath).localeCompare(getFileName(b.filePath));
			}
			if (sortMode === 'record') {
				const cmp = getRecordTitle(a.recordPath).localeCompare(getRecordTitle(b.recordPath));
				return cmp !== 0 ? cmp : b.createdAt - a.createdAt;
			}
			return b.createdAt - a.createdAt;
		});

		return filtered;
	};

	const buildAlbums = (items: FolioMediaItem[]): AlbumGroup[] => {
		const map = new Map<string, AlbumGroup>();
		for (const item of items) {
			let grp = map.get(item.recordPath);
			if (!grp) {
				grp = {
					recordPath: item.recordPath,
					recordTitle: getRecordTitle(item.recordPath),
					record: recordMap.get(item.recordPath),
					items: [],
					screenshotCount: 0,
					videoCount: 0,
					artworkCount: 0,
					latestAt: 0,
				};
				map.set(item.recordPath, grp);
			}
			grp.items.push(item);
			if (item.category === 'video') grp.videoCount += 1;
			else if (item.category === 'artwork') grp.artworkCount += 1;
			else grp.screenshotCount += 1;
			if (item.createdAt > grp.latestAt) grp.latestAt = item.createdAt;
		}

		const albums = Array.from(map.values());
		albums.sort((a, b) => {
			if (sortMode === 'name' || sortMode === 'record') {
				return a.recordTitle.localeCompare(b.recordTitle);
			}
			if (sortMode === 'oldest') return a.latestAt - b.latestAt;
			if (sortMode === 'largest') return b.items.length - a.items.length;
			return b.latestAt - a.latestAt;
		});
		return albums;
	};

	// ── Shared UI Renderers ──
	const renderActiveRecordBanner = (parent: HTMLElement, visibleCount: number): void => {
		if (!selectedRecordPath) return;
		const recPath = selectedRecordPath;

		const bar = parent.createDiv({ cls: 'fl-active-record-bar' });
		const left = bar.createDiv({ cls: 'fl-active-record-l' });
		ui.createIcon(left, 'layers', 15);
		const copy = left.createDiv({ cls: 'fl-active-record-copy' });
		copy.createDiv({ cls: 'fl-active-record-title', text: getRecordTitle(recPath) });
		copy.createDiv({
			cls: 'fl-active-record-meta bc-mono',
			text: `${t('toolbar.selectedRecord')} · ${t('toolbar.showingCount', { count: visibleCount })}`,
		});

		const right = bar.createDiv({ cls: 'fl-active-record-r' });

		const clearBtn = right.createEl('button', {
			cls: 'bc-btn bc-btn-ghost',
			attr: { type: 'button' },
		});
		ui.createIcon(clearBtn, 'x', 13);
		clearBtn.createSpan({ text: t('toolbar.clearFilters') });
		clearBtn.addEventListener('click', () => {
			selectedRecordPath = null;
			pushNavState();
			renderBody();
		});

		const addBtn = right.createEl('button', {
			cls: 'bc-btn',
			attr: { type: 'button' },
		});
		ui.createIcon(addBtn, 'plus', 13);
		addBtn.createSpan({ text: t('toolbar.upload') });
		addBtn.addEventListener('click', () => openUpload(recPath));

		const openBtn = right.createEl('button', {
			cls: 'bc-btn',
			attr: { type: 'button' },
		});
		ui.createIcon(openBtn, 'book-open', 13);
		openBtn.createSpan({ text: t('albums.openRecord') });
		openBtn.addEventListener('click', () => ctx.onOpenInspector(recPath));
	};

	const attachCardChrome = (
		mediaHost: HTMLElement,
		item: FolioMediaItem,
		masked: boolean,
	): void => {
		const isVid = isVideoFile(item);
		if (host.settings.showFormatBadge) {
			const badges = mediaHost.createDiv({ cls: 'fl-shot-badges' });
			const ext = (item.mimeExt || getFileExtension(item.filePath) || 'RAW').toUpperCase();
			badges.createSpan({
				cls: `fl-format-pill bc-mono ${isVid ? 'is-vid' : 'is-lossless'}`,
				text: ext,
			});

			const aspect = formatAspectBadge(item.width, item.height);
			if (!isVid && aspect && aspect !== '16:9') {
				badges.createSpan({
					cls: 'fl-format-pill bc-mono is-uw',
					text: aspect,
				});
			}
			if (item.embedded) {
				badges.createSpan({
					cls: 'fl-format-pill bc-mono',
					text: t('inspector.embeddedTag'),
				});
			}
		}

		if (!item.embedded) {
			const favBtn = mediaHost.createEl('button', {
				cls: 'fl-fav-btn',
				attr: {
					type: 'button',
					'data-item-id': item.id,
					'data-fav': String(item.favorite),
					'aria-label': item.favorite ? t('lightbox.unfavorite') : t('lightbox.favorite'),
				},
			});
			ui.createIcon(favBtn, 'heart', 13);
			favBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				toggleFavorite(item, favBtn);
			});
		}

		if (masked) {
			const veil = mediaHost.createDiv({ cls: 'fl-spoiler-veil' });
			const pill = veil.createDiv({ cls: 'fl-spoiler-pill bc-mono' });
			ui.createIcon(pill, 'eye-off', 13);
			pill.createSpan({ text: t('lightbox.revealSpoiler') });
			veil.addEventListener('click', (e) => {
				e.stopPropagation();
				revealedSpoilers.add(item.id);
				renderBody();
			});
		}
	};

	const renderShotCard = (
		parent: HTMLElement,
		item: FolioMediaItem,
		pool: FolioMediaItem[],
		idx: number,
		extraCls?: string,
	): HTMLElement => {
		const isVid = isVideoFile(item);
		const masked = isSpoilerMasked(item);
		const ratio = computeAspectRatio(item);

		const card = parent.createDiv({
			cls: [
				'fl-shot-card',
				isVid ? 'is-video' : '',
				masked ? 'is-spoiler-masked' : '',
				extraCls ?? '',
			]
				.filter(Boolean)
				.join(' '),
		});
		card.setCssProps({ '--fl-ratio': ratio.toFixed(3) });

		const media = card.createDiv({ cls: 'fl-shot-media' });
		const url = host.index.resolveResourceUrl(item.filePath);

		if (url) {
			if (isVid) {
				const vid = media.createEl('video', {
					cls: 'fl-shot-video',
					attr: { preload: 'metadata', muted: '', playsinline: '' },
				});
				vid.muted = true;
				vid.playsInline = true;
				vid.src = url;

				const playBadge = media.createDiv({ cls: 'fl-play-badge' });
				ui.createIcon(playBadge, 'play', 18);

				if (item.durationSec !== undefined) {
					media.createSpan({
						cls: 'fl-dur-pill bc-mono',
						text: formatDuration(item.durationSec),
					});
				}

				if (canHoverPlay() && !masked) {
					card.addEventListener('mouseenter', () => {
						activeHoverVideos.add(vid);
						void vid.play().catch(() => {});
					});
					card.addEventListener('mouseleave', () => {
						vid.pause();
						vid.currentTime = 0;
						activeHoverVideos.delete(vid);
					});
				}
			} else {
				const img = media.createEl('img', {
					cls: 'fl-shot-img',
					attr: {
						loading: 'lazy',
						decoding: 'async',
						alt: item.caption || getRecordTitle(item.recordPath),
					},
				});
				img.setAttribute('fetchpriority', 'low');
				img.src = url;
			}
		} else {
			const fallback = media.createDiv({ cls: 'fl-shot-missing' });
			ui.createIcon(fallback, isVid ? 'film' : 'image', 22);
		}

		attachCardChrome(media, item, masked);

		const footer = card.createDiv({ cls: 'fl-shot-footer' });
		footer.createDiv({
			cls: 'fl-shot-footer-title',
			text: item.caption || getRecordTitle(item.recordPath),
		});
		const subParts: string[] = [getRecordTitle(item.recordPath)];
		if (item.width && item.height) subParts.push(`${item.width}×${item.height}`);
		if (item.fileSize) subParts.push(formatFileSize(item.fileSize));
		footer.createDiv({
			cls: 'fl-shot-footer-sub bc-mono',
			text: subParts.join(' · '),
		});

		card.addEventListener('click', () => openLightbox(pool, idx));
		return card;
	};

	const renderVideoCard = (
		parent: HTMLElement,
		item: FolioMediaItem,
		pool: FolioMediaItem[],
		idx: number,
	): HTMLElement => {
		const masked = isSpoilerMasked(item);
		const threshold = host.settings.shortClipThresholdSec || 60;
		const isShort = (item.durationSec ?? 0) < threshold;

		const card = parent.createDiv({
			cls: ['fl-video-card', masked ? 'is-spoiler-masked' : ''].filter(Boolean).join(' '),
		});

		const thumb = card.createDiv({ cls: 'fl-video-thumb' });
		const url = host.index.resolveResourceUrl(item.filePath);

		if (url) {
			if (isVideoFile(item)) {
				const vid = thumb.createEl('video', {
					cls: 'fl-video-preview',
					attr: { preload: 'metadata', muted: '', playsinline: '' },
				});
				vid.muted = true;
				vid.playsInline = true;
				vid.src = url;

				if (canHoverPlay() && !masked) {
					card.addEventListener('mouseenter', () => {
						activeHoverVideos.add(vid);
						void vid.play().catch(() => {});
					});
					card.addEventListener('mouseleave', () => {
						vid.pause();
						vid.currentTime = 0;
						activeHoverVideos.delete(vid);
					});
				}
			} else {
				const img = thumb.createEl('img', {
					cls: 'fl-shot-img',
					attr: {
						loading: 'lazy',
						decoding: 'async',
						alt: item.caption || getRecordTitle(item.recordPath),
					},
				});
				img.setAttribute('fetchpriority', 'low');
				img.src = url;
			}
		} else {
			const fallback = thumb.createDiv({ cls: 'fl-shot-missing' });
			ui.createIcon(fallback, 'film', 24);
		}

		const playBadge = thumb.createDiv({ cls: 'fl-play-badge' });
		ui.createIcon(playBadge, 'play', 18);

		if (item.durationSec !== undefined) {
			thumb.createSpan({
				cls: 'fl-dur-pill bc-mono',
				text: formatDuration(item.durationSec),
			});
		}

		attachCardChrome(thumb, item, masked);

		const body = card.createDiv({ cls: 'fl-video-body' });
		const head = body.createDiv({ cls: 'fl-video-head' });
		head.createDiv({
			cls: 'fl-video-title',
			text: item.caption || getFileName(item.filePath),
		});
		head.createSpan({
			cls: `fl-vid-len-tag bc-mono ${isShort ? 'is-short' : 'is-long'}`,
			text: isShort ? t('videos.shortClips') : t('videos.longPlays'),
		});

		const metaRow = body.createDiv({ cls: 'fl-video-meta bc-mono' });
		metaRow.createSpan({ cls: 'fl-record-tag', text: getRecordTitle(item.recordPath) });
		const rightMeta: string[] = [];
		if (item.width && item.height) rightMeta.push(`${item.width}×${item.height}`);
		if (item.fileSize) rightMeta.push(formatFileSize(item.fileSize));
		if (rightMeta.length > 0) {
			metaRow.createSpan({ text: rightMeta.join(' · ') });
		}

		card.addEventListener('click', () => openLightbox(pool, idx));
		return card;
	};

	const resolveRecordCoverUrl = (rec?: CurioVaultRecord): string | null => {
		if (!rec) return null;
		const coverField = space.roles?.coverImage;
		if (coverField && rec.fields[coverField] !== undefined) {
			const resolved = ui.media.resolveImageSrc(rec.fields[coverField]);
			if (resolved) return resolved;
		}
		for (const key of ['cover', 'image', 'poster', 'thumbnail']) {
			if (rec.fields[key] !== undefined) {
				const resolved = ui.media.resolveImageSrc(rec.fields[key]);
				if (resolved) return resolved;
			}
		}
		return null;
	};

	const renderAlbumCard = (parent: HTMLElement, album: AlbumGroup, extraCls?: string): HTMLElement => {
		const card = parent.createEl('button', {
			cls: ['bc-tag-card', 'fl-album-card', extraCls ?? ''].filter(Boolean).join(' '),
			attr: { type: 'button' },
		});

		const images = album.items.filter((it) => !isVideoFile(it));
		const videos = album.items.filter((it) => isVideoFile(it));
		const previewItems = [...images, ...videos].slice(0, 3);
		const fallbackCover = previewItems.length === 0 ? resolveRecordCoverUrl(album.record) : null;

		const slotCount = previewItems.length > 0 ? previewItems.length : fallbackCover ? 1 : 0;
		const countCls = slotCount === 1 ? 'count-1' : slotCount === 2 ? 'count-2' : '';
		const collage = card.createDiv({
			cls: ['bc-tag-collage', countCls].filter(Boolean).join(' '),
		});

		if (previewItems.length > 0) {
			for (const item of previewItems) {
				const masked = isSpoilerMasked(item);
				const slot = collage.createDiv({
					cls: ['bc-tag-collage-slot', masked ? 'is-spoiler-masked' : ''].filter(Boolean).join(' '),
				});
				const url = host.index.resolveResourceUrl(item.filePath);
				if (url) {
					if (isVideoFile(item)) {
						const vid = slot.createEl('video', {
							cls: 'fl-collage-video',
							attr: { preload: 'metadata', muted: '', playsinline: '' },
						});
						vid.muted = true;
						vid.playsInline = true;
						vid.src = url;
						const dot = slot.createSpan({ cls: 'fl-collage-vid-dot' });
						ui.createIcon(dot, 'play', 10);
					} else {
						const img = slot.createEl('img', {
							attr: {
								loading: 'lazy',
								decoding: 'async',
								alt: album.recordTitle,
							},
						});
						img.setAttribute('fetchpriority', 'low');
						img.src = url;
					}
				} else {
					const coverFallback = resolveRecordCoverUrl(album.record);
					if (coverFallback) {
						const img = slot.createEl('img', {
							attr: { loading: 'lazy', decoding: 'async', alt: album.recordTitle },
						});
						img.setAttribute('fetchpriority', 'low');
						img.src = coverFallback;
					} else {
						ui.createIcon(slot, isVideoFile(item) ? 'film' : 'image', 18);
					}
				}
			}
		} else if (fallbackCover) {
			const slot = collage.createDiv({ cls: 'bc-tag-collage-slot' });
			const img = slot.createEl('img', {
				attr: { loading: 'lazy', decoding: 'async', alt: album.recordTitle },
			});
			img.setAttribute('fetchpriority', 'low');
			img.src = fallbackCover;
		} else {
			const emptySlot = collage.createDiv({ cls: 'bc-tag-collage-empty' });
			ui.createIcon(emptySlot, 'layers', 22);
		}

		const cardBody = card.createDiv({ cls: 'bc-tag-card-body' });
		const top = cardBody.createDiv({ cls: 'bc-tag-card-top' });
		top.createSpan({ cls: 'bc-tag-name', text: album.recordTitle });
		top.createSpan({
			cls: 'bc-tag-count bc-mono',
			text:
				album.items.length === 1
					? t('albums.singleItem')
					: t('albums.itemsCount', { count: album.items.length }),
		});

		const breakdown: string[] = [];
		if (album.screenshotCount > 0) {
			breakdown.push(`${album.screenshotCount} ${t('kpi.screenshots').toLowerCase()}`);
		}
		if (album.videoCount > 0) {
			breakdown.push(`${album.videoCount} ${t('kpi.videos').toLowerCase()}`);
		}
		if (album.artworkCount > 0) {
			breakdown.push(`${album.artworkCount} ${t('kpi.artwork').toLowerCase()}`);
		}
		const meta = cardBody.createDiv({ cls: 'bc-tag-card-meta bc-mono' });
		meta.createSpan({ text: breakdown.join(' · ') });

		card.addEventListener('click', () => {
			selectedRecordPath = album.recordPath;
			pushNavState();
			renderBody();
		});
		return card;
	};

	const renderKpiTile = (
		grid: HTMLElement,
		optsTile: {
			label: string;
			icon: string;
			color: string;
			big: string;
			unit: string;
			active?: boolean;
			onClick: () => void;
		},
	): HTMLButtonElement => {
		const tile = grid.createEl('button', {
			cls: 'bc-wt-tile',
			attr: {
				type: 'button',
				...(optsTile.active !== undefined ? { 'data-active': String(optsTile.active) } : {}),
			},
		});
		tile.setCssProps({ '--bc-tile-c': optsTile.color });

		const top = tile.createDiv({ cls: 'bc-wt-tile-top' });
		ui.createIcon(top, optsTile.icon, 15);
		top.createSpan({ text: optsTile.label });

		const nums = tile.createDiv({ cls: 'bc-wt-tile-nums' });
		const grp = nums.createDiv({ cls: 'bc-wt-tile-grp' });
		grp.createSpan({ cls: 'bc-wt-tile-big bc-mono', text: optsTile.big });
		grp.createSpan({ cls: 'bc-wt-tile-unit bc-mono', text: optsTile.unit });

		tile.addEventListener('click', optsTile.onClick);
		return tile;
	};

	const renderSectionRailHeader = (
		parent: HTMLElement,
		label: string,
		metaText: string,
		color: string,
		onClick: () => void,
	): void => {
		const head = parent.createDiv({ cls: 'bc-wt-sec-head' });
		const btn = head.createEl('button', {
			cls: 'bc-wt-sec-btn',
			attr: { type: 'button' },
		});
		const bar = btn.createSpan({ cls: 'bc-wt-sec-bar' });
		bar.setCssProps({ '--bc-sec-c': color });
		btn.createSpan({ text: label });
		ui.createIcon(btn, 'chevron-right', 15);
		btn.addEventListener('click', onClick);

		head.createSpan({ cls: 'bc-wt-sec-meta bc-mono', text: metaText });
	};

	// ── Tab Renderers ──
	const renderOverviewTab = (allItems: FolioMediaItem[]): void => {
		if (allItems.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'image',
				title: t('empty.spaceTitle'),
				description: t('empty.spaceDesc'),
				actionLabel: t('empty.spaceAction'),
				onAction: () => openUpload(),
			});
			return;
		}

		const scopedItems = filterAndSortItems(allItems);
		renderActiveRecordBanner(bodyHost, scopedItems.length);

		const shots = scopedItems.filter((it) => it.category === 'screenshot');
		const vids = scopedItems.filter((it) => it.category === 'video');
		const arts = scopedItems.filter((it) => it.category === 'artwork');
		const favs = scopedItems.filter((it) => it.favorite);
		const albums = buildAlbums(scopedItems);

		const totalVideoSec = vids.reduce((acc, v) => acc + (v.durationSec ?? 0), 0);

		const kpiGrid = bodyHost.createDiv({ cls: 'bc-wt-tile-grid fl-kpi-grid' });
		renderKpiTile(kpiGrid, {
			label: t('kpi.screenshots'),
			icon: 'image',
			color: '#4e79a7',
			big: String(shots.length),
			unit: t('tabs.screenshots'),
			onClick: () => switchTab('screenshots'),
		});
		renderKpiTile(kpiGrid, {
			label: t('kpi.videos'),
			icon: 'film',
			color: '#c45b3e',
			big: String(vids.length),
			unit: totalVideoSec > 0 ? formatDuration(totalVideoSec) : t('tabs.videos'),
			onClick: () => switchTab('videos'),
		});
		renderKpiTile(kpiGrid, {
			label: t('kpi.artwork'),
			icon: 'palette',
			color: '#7e57c2',
			big: String(arts.length),
			unit: t('tabs.artwork'),
			onClick: () => switchTab('artwork'),
		});
		renderKpiTile(kpiGrid, {
			label: t('kpi.albums'),
			icon: 'layers',
			color: '#3d8b6b',
			big: String(albums.length),
			unit: t('kpi.linkedRecords'),
			onClick: () => switchTab('albums'),
		});
		renderKpiTile(kpiGrid, {
			label: t('kpi.favorites'),
			icon: 'heart',
			color: '#c94a5a',
			big: String(favs.length),
			unit: t('tabs.favorites'),
			onClick: () => switchTab('favorites'),
		});

		if (scopedItems.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		if (shots.length > 0) {
			const sec = bodyHost.createDiv({ cls: 'fl-rail-sec' });
			renderSectionRailHeader(
				sec,
				t('tabs.screenshots'),
				t('toolbar.showingCount', { count: shots.length }),
				'#4e79a7',
				() => switchTab('screenshots'),
			);
			const rail = sec.createDiv({ cls: 'fl-rail-scroll bc-scroll' });
			const preview = shots.slice(0, MAX_RAIL_ITEMS);
			preview.forEach((item, i) => renderShotCard(rail, item, shots, i, 'fl-rail-card'));
		}

		if (vids.length > 0) {
			const sec = bodyHost.createDiv({ cls: 'fl-rail-sec' });
			renderSectionRailHeader(
				sec,
				t('tabs.videos'),
				t('toolbar.showingCount', { count: vids.length }),
				'#c45b3e',
				() => switchTab('videos'),
			);
			const rail = sec.createDiv({ cls: 'fl-rail-scroll bc-scroll' });
			const preview = vids.slice(0, MAX_RAIL_ITEMS);
			preview.forEach((item, i) => renderShotCard(rail, item, vids, i, 'fl-rail-card'));
		}

		if (arts.length > 0) {
			const sec = bodyHost.createDiv({ cls: 'fl-rail-sec' });
			renderSectionRailHeader(
				sec,
				t('tabs.artwork'),
				t('toolbar.showingCount', { count: arts.length }),
				'#7e57c2',
				() => switchTab('artwork'),
			);
			const rail = sec.createDiv({ cls: 'fl-rail-scroll bc-scroll' });
			const preview = arts.slice(0, MAX_RAIL_ITEMS);
			preview.forEach((item, i) => renderShotCard(rail, item, arts, i, 'fl-rail-card'));
		}

		if (albums.length > 0 && !selectedRecordPath) {
			const sec = bodyHost.createDiv({ cls: 'fl-rail-sec' });
			renderSectionRailHeader(
				sec,
				t('tabs.albums'),
				t('toolbar.showingCount', { count: albums.length }),
				'#3d8b6b',
				() => switchTab('albums'),
			);
			const rail = sec.createDiv({ cls: 'fl-rail-scroll bc-scroll' });
			albums.slice(0, MAX_RAIL_ITEMS).forEach((alb) => renderAlbumCard(rail, alb, 'fl-rail-album'));
		}
	};

	const renderScreenshotsTab = (allItems: FolioMediaItem[]): void => {
		const pool = allItems.filter((it) => it.category === 'screenshot');
		const visible = filterAndSortItems(pool);

		renderActiveRecordBanner(bodyHost, visible.length);
		syncRecordDropdown(pool);

		if (pool.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'image',
				title: t('empty.screenshotsTitle'),
				description: t('empty.screenshotsDesc'),
				actionLabel: t('toolbar.upload'),
				onAction: () => openUpload(selectedRecordPath, 'screenshot'),
			});
			return;
		}
		if (visible.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		mountVirtualGrid<FolioMediaItem>({
			items: visible,
			aspectRatio: 9 / 16,
			extraRowHeight: 2,
			heightGroup: 'folio-shot-row',
			stageClass: 'fl-virt-stage',
			rowClass: 'fl-virt-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (item) => item.id,
			renderItem: (item, i, rowEl) => renderShotCard(rowEl, item, visible, i),
		});
	};

	const renderVideosTab = (allItems: FolioMediaItem[]): void => {
		const pool = allItems.filter((it) => it.category === 'video');
		const threshold = host.settings.shortClipThresholdSec || 60;

		const baseFiltered = filterAndSortItems(pool);
		const shortList = baseFiltered.filter((it) => (it.durationSec ?? 0) < threshold);
		const longList = baseFiltered.filter((it) => (it.durationSec ?? 0) >= threshold);

		const visible =
			videoLengthFilter === 'short'
				? shortList
				: videoLengthFilter === 'long'
					? longList
					: baseFiltered;

		renderActiveRecordBanner(bodyHost, visible.length);

		if (pool.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'film',
				title: t('empty.videosTitle'),
				description: t('empty.videosDesc'),
				actionLabel: t('toolbar.upload'),
				onAction: () => openUpload(selectedRecordPath, 'video'),
			});
			return;
		}

		const summaryGrid = bodyHost.createDiv({ cls: 'bc-wt-tile-grid is-cols-2 fl-vid-summary' });
		renderKpiTile(summaryGrid, {
			label: t('videos.shortClips'),
			icon: 'clock',
			color: '#c45b3e',
			big: String(shortList.length),
			unit: t('videos.shortClipsHint', { sec: threshold }),
			active: videoLengthFilter === 'short',
			onClick: () => {
				videoLengthFilter = videoLengthFilter === 'short' ? 'all' : 'short';
				renderBody();
			},
		});
		renderKpiTile(summaryGrid, {
			label: t('videos.longPlays'),
			icon: 'film',
			color: '#7e57c2',
			big: String(longList.length),
			unit: t('videos.longPlaysHint', { sec: threshold }),
			active: videoLengthFilter === 'long',
			onClick: () => {
				videoLengthFilter = videoLengthFilter === 'long' ? 'all' : 'long';
				renderBody();
			},
		});

		syncRecordDropdown(pool);

		if (visible.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		mountVirtualGrid<FolioMediaItem>({
			items: visible,
			aspectRatio: 9 / 16,
			extraRowHeight: 62,
			heightGroup: 'folio-video-row',
			stageClass: 'fl-virt-stage',
			rowClass: 'fl-virt-row fl-virt-video-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (item) => item.id,
			renderItem: (item, i, rowEl) => renderVideoCard(rowEl, item, visible, i),
		});
	};

	const renderArtworkTab = (allItems: FolioMediaItem[]): void => {
		const pool = allItems.filter((it) => it.category === 'artwork');
		const visible = filterAndSortItems(pool);

		renderActiveRecordBanner(bodyHost, visible.length);
		syncRecordDropdown(pool);

		if (pool.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'palette',
				title: t('empty.artworkTitle'),
				description: t('empty.artworkDesc'),
				actionLabel: t('toolbar.upload'),
				onAction: () => openUpload(selectedRecordPath, 'artwork'),
			});
			return;
		}
		if (visible.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		if (visible.length <= ARTWORK_MASONRY_LIMIT) {
			const wall = bodyHost.createDiv({
				cls: 'fl-artwork-wall',
				attr: { 'data-density': density },
			});
			for (let i = 0; i < visible.length; i++) {
				const item = visible[i];
				if (item) {
					renderShotCard(wall, item, visible, i, 'fl-art-card');
				}
			}
			return;
		}

		mountVirtualGrid<FolioMediaItem>({
			items: visible,
			aspectRatio: 0.85,
			extraRowHeight: 2,
			heightGroup: 'folio-art-row',
			stageClass: 'fl-virt-stage',
			rowClass: 'fl-virt-row fl-virt-art-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (item) => item.id,
			renderItem: (item, i, rowEl) => renderShotCard(rowEl, item, visible, i, 'fl-art-card'),
		});
	};

	const renderAlbumsTab = (allItems: FolioMediaItem[]): void => {
		if (selectedRecordPath) {
			const visible = filterAndSortItems(allItems);
			renderActiveRecordBanner(bodyHost, visible.length);

			if (visible.length === 0) {
				ui.renderEmptyState({
					parent: bodyHost,
					icon: 'search',
					title: t('empty.filteredTitle'),
					description: t('empty.filteredDesc'),
					actionLabel: t('empty.filteredAction'),
					onAction: resetAllFilters,
				});
				return;
			}

			mountVirtualGrid<FolioMediaItem>({
				items: visible,
				aspectRatio: 9 / 16,
				extraRowHeight: 2,
				heightGroup: 'folio-shot-row',
				stageClass: 'fl-virt-stage',
				rowClass: 'fl-virt-row',
				overscanBefore: 480,
				overscanAfter: 720,
				getItemKey: (item) => item.id,
				renderItem: (item, i, rowEl) => renderShotCard(rowEl, item, visible, i),
			});
			return;
		}

		const filtered = filterAndSortItems(allItems, { ignoreRecordFilter: true });
		const albums = buildAlbums(filtered);

		if (allItems.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'layers',
				title: t('empty.albumsTitle'),
				description: t('empty.albumsDesc'),
				actionLabel: t('toolbar.upload'),
				onAction: () => openUpload(),
			});
			return;
		}
		if (albums.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		const activeDensity = density;
		mountVirtualGrid<AlbumGroup>({
			items: albums,
			estimateRowHeight: (_w, _cols) =>
				activeDensity === 'compact' ? 148 : activeDensity === 'cinema' ? 242 : 182,
			heightGroup: 'folio-album-row',
			stageClass: 'fl-virt-stage fl-virt-album-stage',
			rowClass: 'fl-virt-row fl-virt-album-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (alb) => alb.recordPath,
			renderItem: (alb, _i, rowEl) => renderAlbumCard(rowEl, alb),
		});
	};

	const renderLocalFolderCard = (parent: HTMLElement, folder: LocalFolderGroup): HTMLElement => {
		const card = parent.createEl('button', {
			cls: 'bc-tag-card fl-album-card fl-local-folder-card',
			attr: { type: 'button' },
		});

		const images = folder.items.filter((it) => !isVideoFile(it));
		const videos = folder.items.filter((it) => isVideoFile(it));
		const previewItems = [...images, ...videos].slice(0, 3);

		const slotCount = previewItems.length;
		const countCls = slotCount === 1 ? 'count-1' : slotCount === 2 ? 'count-2' : '';
		const collage = card.createDiv({
			cls: ['bc-tag-collage', countCls].filter(Boolean).join(' '),
		});

		if (previewItems.length > 0) {
			for (const item of previewItems) {
				const slot = collage.createDiv({ cls: 'bc-tag-collage-slot' });
				const url = host.index.resolveResourceUrl(item.filePath);
				if (url) {
					if (isVideoFile(item)) {
						const vid = slot.createEl('video', {
							cls: 'fl-collage-video',
							attr: { preload: 'metadata', muted: '', playsinline: '' },
						});
						vid.muted = true;
						vid.playsInline = true;
						vid.src = url;
						const dot = slot.createSpan({ cls: 'fl-collage-vid-dot' });
						ui.createIcon(dot, 'play', 10);
					} else {
						const img = slot.createEl('img', {
							attr: {
								loading: 'lazy',
								decoding: 'async',
								alt: getFileName(item.filePath),
							},
						});
						img.setAttribute('fetchpriority', 'low');
						img.src = url;
					}
				} else {
					ui.createIcon(slot, isVideoFile(item) ? 'film' : 'image', 18);
				}
			}
		} else {
			const emptySlot = collage.createDiv({ cls: 'bc-tag-collage-empty' });
			ui.createIcon(emptySlot, 'folder', 22);
		}

		const cardBody = card.createDiv({ cls: 'bc-tag-card-body' });
		const top = cardBody.createDiv({ cls: 'bc-tag-card-top' });
		top.createSpan({ cls: 'bc-tag-name', text: folder.displayName });
		top.createSpan({
			cls: 'bc-tag-count bc-mono',
			text:
				folder.items.length === 1
					? t('local.singleFile')
					: t('local.filesCount', { count: folder.items.length }),
		});

		const breakdown: string[] = [];
		if (folder.imageCount > 0) {
			breakdown.push(`${folder.imageCount} ${t('local.imagesLabel')}`);
		}
		if (folder.videoCount > 0) {
			breakdown.push(`${folder.videoCount} ${t('local.videosLabel')}`);
		}
		if (folder.totalSize > 0) {
			breakdown.push(formatFileSize(folder.totalSize));
		}
		const meta = cardBody.createDiv({ cls: 'bc-tag-card-meta bc-mono' });
		meta.createSpan({ text: breakdown.join(' · ') });

		card.addEventListener('click', () => {
			selectedLocalFolder = folder.folderPath;
			pushNavState();
			renderBody();
		});
		return card;
	};

	const renderLocalFileCard = (
		parent: HTMLElement,
		item: FolioMediaItem,
		pool: FolioMediaItem[],
		idx: number,
	): HTMLElement => {
		const isVid = isVideoFile(item);
		const fileName = getFileName(item.filePath);

		const card = parent.createDiv({
			cls: ['fl-shot-card', 'fl-local-card', isVid ? 'is-video' : ''].filter(Boolean).join(' '),
		});

		const media = card.createDiv({ cls: 'fl-shot-media' });
		const url = host.index.resolveResourceUrl(item.filePath);

		if (url) {
			if (isVid) {
				const vid = media.createEl('video', {
					cls: 'fl-shot-video',
					attr: { preload: 'metadata', muted: '', playsinline: '' },
				});
				vid.muted = true;
				vid.playsInline = true;
				vid.src = url;

				const playBadge = media.createDiv({ cls: 'fl-play-badge' });
				ui.createIcon(playBadge, 'play', 18);

				if (canHoverPlay()) {
					card.addEventListener('mouseenter', () => {
						activeHoverVideos.add(vid);
						void vid.play().catch(() => {});
					});
					card.addEventListener('mouseleave', () => {
						vid.pause();
						vid.currentTime = 0;
						activeHoverVideos.delete(vid);
					});
				}
			} else {
				const img = media.createEl('img', {
					cls: 'fl-shot-img',
					attr: {
						loading: 'lazy',
						decoding: 'async',
						alt: fileName,
					},
				});
				img.setAttribute('fetchpriority', 'low');
				img.src = url;
			}
		} else {
			const fallback = media.createDiv({ cls: 'fl-shot-missing' });
			ui.createIcon(fallback, isVid ? 'film' : 'image', 22);
		}

		if (host.settings.showFormatBadge) {
			const badges = media.createDiv({ cls: 'fl-shot-badges' });
			const ext = (item.mimeExt || getFileExtension(item.filePath) || 'RAW').toUpperCase();
			badges.createSpan({
				cls: `fl-format-pill bc-mono ${isVid ? 'is-vid' : 'is-lossless'}`,
				text: ext,
			});
		}

		const quickActions = media.createDiv({ cls: 'fl-local-quick-actions' });

		const copyBtn = quickActions.createEl('button', {
			cls: 'fl-local-qbtn',
			attr: {
				type: 'button',
				'aria-label': t('local.copyPath'),
			},
		});
		ui.createIcon(copyBtn, 'copy', 13);
		copyBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			void navigator.clipboard.writeText(item.filePath).then(() => {
				new Notice(t('notice.pathCopied'));
			});
		});

		const linkBtn = quickActions.createEl('button', {
			cls: 'fl-local-qbtn is-link',
			attr: {
				type: 'button',
				'aria-label': t('local.linkToRecord'),
			},
		});
		ui.createIcon(linkBtn, 'link', 13);
		linkBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			openLinkLocalModal(item);
		});

		const footer = card.createDiv({ cls: 'fl-shot-footer' });
		footer.createDiv({
			cls: 'fl-shot-footer-title',
			text: fileName,
		});
		const subParts: string[] = [];
		if (item.folderPath) subParts.push(item.folderPath);
		if (item.fileSize) subParts.push(formatFileSize(item.fileSize));
		footer.createDiv({
			cls: 'fl-shot-footer-sub bc-mono',
			text: subParts.join(' · '),
		});

		card.addEventListener('click', () => openLightbox(pool, idx));
		return card;
	};

	const renderLocalTab = (): void => {
		const localItems = host.index.getLocalUnlinkedItems(space.id);

		if (localItems.length === 0) {
			selectedLocalFolder = null;
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'folder',
				title: t('empty.localTitle'),
				description: t('empty.localDesc'),
				actionLabel: t('empty.localAction'),
				onAction: () => ctx.onOpenAddonSettings('folio'),
			});
			return;
		}

		// If the user linked the last file in the currently open folder, return to folder cards.
		if (
			selectedLocalFolder !== null &&
			!localItems.some((it) => (it.folderPath ?? '') === selectedLocalFolder)
		) {
			selectedLocalFolder = null;
		}

		const q = searchQuery.trim().toLowerCase();
		const sortLocalItems = (items: FolioMediaItem[]): FolioMediaItem[] => {
			const copy = [...items];
			copy.sort((a, b) => {
				if (sortMode === 'oldest') return a.createdAt - b.createdAt;
				if (sortMode === 'largest') return (b.fileSize ?? 0) - (a.fileSize ?? 0);
				if (sortMode === 'name' || sortMode === 'record') {
					return getFileName(a.filePath).localeCompare(getFileName(b.filePath));
				}
				return b.createdAt - a.createdAt;
			});
			return copy;
		};

		if (selectedLocalFolder !== null) {
			const activeFolder = selectedLocalFolder;
			const folderItems = localItems.filter((it) => (it.folderPath ?? '') === activeFolder);
			const matched = sortLocalItems(
				q.length > 0
					? folderItems.filter((it) => getFileName(it.filePath).toLowerCase().includes(q))
					: folderItems,
			);

			const bar = bodyHost.createDiv({ cls: 'fl-active-record-bar fl-local-bar' });
			const left = bar.createDiv({ cls: 'fl-active-record-l' });

			const backBtn = left.createEl('button', {
				cls: 'bc-btn bc-btn-ghost fl-local-back-btn',
				attr: { type: 'button' },
			});
			ui.createIcon(backBtn, 'arrow-left', 13);
			backBtn.createSpan({ text: t('local.allFolders') });
			backBtn.addEventListener('click', () => {
				selectedLocalFolder = null;
				pushNavState();
				renderBody();
			});

			ui.createIcon(left, 'folder-open', 15);
			const copy = left.createDiv({ cls: 'fl-active-record-copy' });
			copy.createDiv({
				cls: 'fl-active-record-title bc-mono',
				text: activeFolder || t('local.vaultRoot'),
			});
			copy.createDiv({
				cls: 'fl-active-record-meta bc-mono',
				text:
					matched.length === 1
						? t('local.singleFile')
						: t('local.filesCount', { count: matched.length }),
			});

			if (matched.length === 0) {
				ui.renderEmptyState({
					parent: bodyHost,
					icon: 'search',
					title: t('empty.filteredTitle'),
					description: t('empty.filteredDesc'),
					actionLabel: t('empty.filteredAction'),
					onAction: resetAllFilters,
				});
				return;
			}

			mountVirtualGrid<FolioMediaItem>({
				items: matched,
				aspectRatio: 9 / 16,
				extraRowHeight: 2,
				heightGroup: 'folio-shot-row',
				stageClass: 'fl-virt-stage',
				rowClass: 'fl-virt-row',
				overscanBefore: 480,
				overscanAfter: 720,
				getItemKey: (item) => item.id,
				renderItem: (item, i, rowEl) => renderLocalFileCard(rowEl, item, matched, i),
			});
			return;
		}

		// Default: Clean Albums-style 3-shot collage folder cards (zero top chip strip)
		const matchedItems =
			q.length > 0
				? localItems.filter(
						(it) =>
							getFileName(it.filePath).toLowerCase().includes(q) ||
							(it.folderPath ?? '').toLowerCase().includes(q),
					)
				: localItems;

		const folderMap = new Map<string, LocalFolderGroup>();
		for (const item of matchedItems) {
			const fp = item.folderPath ?? '';
			let grp = folderMap.get(fp);
			if (!grp) {
				grp = {
					folderPath: fp,
					displayName: fp || t('local.vaultRoot'),
					items: [],
					imageCount: 0,
					videoCount: 0,
					totalSize: 0,
					latestAt: 0,
				};
				folderMap.set(fp, grp);
			}
			grp.items.push(item);
			if (isVideoFile(item)) grp.videoCount += 1;
			else grp.imageCount += 1;
			grp.totalSize += item.fileSize ?? 0;
			if (item.createdAt > grp.latestAt) grp.latestAt = item.createdAt;
		}

		const folders = Array.from(folderMap.values());
		folders.sort((a, b) => {
			if (sortMode === 'name' || sortMode === 'record') {
				return a.displayName.localeCompare(b.displayName);
			}
			if (sortMode === 'oldest') return a.latestAt - b.latestAt;
			if (sortMode === 'largest') return b.totalSize - a.totalSize || b.items.length - a.items.length;
			return b.latestAt - a.latestAt;
		});

		if (folders.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		const activeDensity = density;
		mountVirtualGrid<LocalFolderGroup>({
			items: folders,
			estimateRowHeight: (_w, _cols) =>
				activeDensity === 'compact' ? 148 : activeDensity === 'cinema' ? 242 : 182,
			heightGroup: 'folio-folder-row',
			stageClass: 'fl-virt-stage fl-virt-album-stage',
			rowClass: 'fl-virt-row fl-virt-album-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (folder) => folder.folderPath || '__root__',
			renderItem: (folder, _i, rowEl) => renderLocalFolderCard(rowEl, folder),
		});
	};

	const renderFavoritesTab = (allItems: FolioMediaItem[]): void => {
		const pool = allItems.filter((it) => it.favorite);
		const visible = filterAndSortItems(pool);

		renderActiveRecordBanner(bodyHost, visible.length);
		syncRecordDropdown(pool);

		if (pool.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'heart',
				title: t('empty.favoritesTitle'),
				description: t('empty.favoritesDesc'),
			});
			return;
		}
		if (visible.length === 0) {
			ui.renderEmptyState({
				parent: bodyHost,
				icon: 'search',
				title: t('empty.filteredTitle'),
				description: t('empty.filteredDesc'),
				actionLabel: t('empty.filteredAction'),
				onAction: resetAllFilters,
			});
			return;
		}

		mountVirtualGrid<FolioMediaItem>({
			items: visible,
			aspectRatio: 9 / 16,
			extraRowHeight: 2,
			heightGroup: 'folio-shot-row',
			stageClass: 'fl-virt-stage',
			rowClass: 'fl-virt-row',
			overscanBefore: 480,
			overscanAfter: 720,
			getItemKey: (item) => item.id,
			renderItem: (item, i, rowEl) => renderShotCard(rowEl, item, visible, i),
		});
	};

	const renderBody = (): void => {
		disconnectVirtualGrids();
		stopAllHoverVideos();
		bodyHost.empty();
		bodyHost.setAttr('data-density', density);

		if (activeTab === 'local') {
			syncRecordDropdown(null);
			const localCount = host.index.getLocalUnlinkedItems(space.id).length;
			syncHeroHeader([], localCount);
			renderLocalTab();
			return;
		}

		const allItems = getSpaceItems();
		syncHeroHeader(allItems);

		if (activeTab === 'overview' || activeTab === 'albums') {
			syncRecordDropdown(null);
		}

		if (activeTab === 'overview') {
			renderOverviewTab(allItems);
		} else if (activeTab === 'favorites') {
			renderFavoritesTab(allItems);
		} else if (activeTab === 'screenshots') {
			renderScreenshotsTab(allItems);
		} else if (activeTab === 'videos') {
			renderVideosTab(allItems);
		} else if (activeTab === 'artwork') {
			renderArtworkTab(allItems);
		} else {
			renderAlbumsTab(allItems);
		}
	};

	renderBody();

	return () => {
		disconnectVirtualGrids();
		stopAllHoverVideos();
		for (const fn of cleanups) {
			try {
				fn();
			} catch {
				// Ignore cleanup errors.
			}
		}
		cleanups.length = 0;
	};
}
