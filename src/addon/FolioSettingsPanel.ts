import { Notice, normalizePath } from 'obsidian';
import type { CurioSharedUI, CurioSpaceConfig } from './curioApiTypes';
import type { FolioHost } from './FolioGalleryView';
import { t } from '../i18n';
import type {
	FolioFolderStructure,
	FolioSubTab,
	FolioViewDensity,
} from '../types';

type FolioSettingsSubTab = 'general' | 'display';

let activeSubTab: FolioSettingsSubTab = 'general';

const SHORT_CLIP_OPTIONS = [30, 60, 120, 300] as const;

/**
 * Folio Settings Panel rendered inside Curio's `Settings -> Addons -> Folio`.
 * Uses 100% Curio shared `api.ui.settings` primitives and `mountLinkedSpaces`.
 */
export function renderFolioSettingsPanel(params: {
	container: HTMLElement;
	host: FolioHost;
	ui: CurioSharedUI;
	spaces: CurioSpaceConfig[];
	linkedSpaceIds: string[];
	mountLinkedSpaces?: (parent: HTMLElement) => void;
}): void {
	const { container, host, ui, linkedSpaceIds, mountLinkedSpaces } = params;
	const { settings } = host;

	let linkedSpacesClaimed = false;
	let verifyResult: { total: number; missingIds: string[] } | null = null;

	const buildPathPreview = (): string => {
		const root = normalizePath((settings.mediaFolder || 'Attachments/Folio').trim() || 'Attachments/Folio');
		let base = root;
		if (settings.folderStructure === 'by_space') {
			base = `${root}/<Space>`;
		} else if (settings.folderStructure === 'by_record') {
			base = `${root}/<Space>/<Record>`;
		}
		if (settings.categorySubfolders) {
			return `${base}/screenshots/file.png`;
		}
		return `${base}/file.png`;
	};

	const redraw = (): void => {
		container.empty();
		const root = container.createDiv('fl-settings-root');
		const totalIndexed = host.index.getAll().length;

		ui.settings.createSubTabs<FolioSettingsSubTab>({
			parent: root,
			activeId: activeSubTab,
			tabs: [
				{
					id: 'general',
					label: t('settings.tabGeneral'),
					count: linkedSpaceIds.length > 0 ? String(linkedSpaceIds.length) : undefined,
				},
				{
					id: 'display',
					label: t('settings.tabDisplay'),
					count: totalIndexed > 0 ? String(totalIndexed) : undefined,
				},
			],
			cls: 'fl-settings-utabs',
			onChange: (nextId) => {
				if (activeSubTab === nextId) return;
				activeSubTab = nextId;
				redraw();
			},
		});

		const paneHost = root.createDiv('bc-space-tab-body');

		if (activeSubTab === 'display') {
			// Claim Curio's Linked Spaces slot invisibly when landing directly on tab 2
			// so Curio suppresses its fallback banner above the underline sub-tabs.
			if (!linkedSpacesClaimed && mountLinkedSpaces) {
				linkedSpacesClaimed = true;
				const claimHost = root.createDiv('bc-hidden');
				mountLinkedSpaces(claimHost);
				claimHost.remove();
			}

			renderDisplayAndIndexTab(paneHost);
			return;
		}

		// ── Sub-Tab 1: General & Storage ──────────────────────────────────────
		linkedSpacesClaimed = true;
		mountLinkedSpaces?.(paneHost);

		// Section 1: Storage & Lossless Pipeline
		ui.settings.createSectionHead(
			paneHost,
			t('settings.secStorage'),
			t('settings.secStorageDesc'),
		);
		const storageGroup = ui.settings.createGroup(paneHost);

		// 1a. Media Folder Path
		const folderRow = ui.settings.createRow({
			parent: storageGroup,
			icon: 'folder',
			activeIcon: Boolean(settings.mediaFolder.trim()),
			title: t('settings.mediaFolder'),
			desc: t('settings.mediaFolderDesc'),
		});
		const folderInput = folderRow.ctrl.createEl('input', {
			type: 'text',
			cls: 'bc-input bc-mono fl-folder-input',
			placeholder: t('settings.mediaFolderPlaceholder'),
			value: settings.mediaFolder,
		});

		const commitFolder = async (rawValue: string): Promise<void> => {
			const trimmed = rawValue.trim();
			const next = trimmed ? normalizePath(trimmed) : 'Attachments/Folio';
			folderInput.value = next;
			if (settings.mediaFolder === next) return;
			settings.mediaFolder = next;
			host.index.invalidateLocalCache();
			await host.saveAll();
			host.notifyCurio();
			redraw();
		};

		folderInput.addEventListener('change', () => {
			void commitFolder(folderInput.value);
		});
		folderInput.addEventListener('blur', () => {
			void commitFolder(folderInput.value);
		});
		ui.attachSuggester({
			input: folderInput,
			getCandidates: () => host.index.getVaultFolders(),
			onSelect: (val) => {
				folderInput.value = val;
				void commitFolder(val);
			},
			cacheCandidates: true,
		});

		// 1b. Folder Structure
		const structRow = ui.settings.createRow({
			parent: storageGroup,
			icon: 'folder-open',
			activeIcon: true,
			title: t('settings.folderStructure'),
			desc: t('settings.folderStructureDesc'),
		});
		ui.createSegmented<FolioFolderStructure>({
			parent: structRow.ctrl,
			value: settings.folderStructure,
			options: [
				{ value: 'flat', label: t('settings.folderFlat') },
				{ value: 'by_space', label: t('settings.folderBySpace') },
				{ value: 'by_record', label: t('settings.folderByRecord') },
			],
			onChange: async (next) => {
				settings.folderStructure = next;
				await host.saveAll();
				redraw();
			},
		});

		// 1c. Category Subfolders (screenshots / videos / artwork)
		const catSubRow = ui.settings.createRow({
			parent: storageGroup,
			icon: 'layers',
			activeIcon: settings.categorySubfolders,
			title: t('settings.categorySubfolders'),
			desc: t('settings.categorySubfoldersDesc', { preview: buildPathPreview() }),
		});
		ui.createToggle({
			parent: catSubRow.ctrl,
			checked: settings.categorySubfolders,
			ariaLabel: t('settings.categorySubfolders'),
			onChange: async (checked) => {
				settings.categorySubfolders = checked;
				await host.saveAll();
				redraw();
			},
		});

		// 1d. Include Embedded Note Media (read-only)
		const embedRow = ui.settings.createRow({
			parent: storageGroup,
			icon: 'image',
			activeIcon: settings.includeEmbeddedNoteMedia,
			title: t('settings.includeEmbedded'),
			desc: t('settings.includeEmbeddedDesc'),
		});
		ui.createToggle({
			parent: embedRow.ctrl,
			checked: settings.includeEmbeddedNoteMedia,
			ariaLabel: t('settings.includeEmbedded'),
			onChange: async (checked) => {
				settings.includeEmbeddedNoteMedia = checked;
				await host.saveAll();
				host.notifyCurio();
			},
		});

		// 1e. Short Clip Threshold
		const clipRow = ui.settings.createRow({
			parent: storageGroup,
			icon: 'film',
			activeIcon: true,
			title: t('settings.shortClipThreshold'),
			desc: t('settings.shortClipThresholdDesc'),
		});
		ui.createDropdown<string>({
			parent: clipRow.ctrl,
			mono: true,
			align: 'right',
			value: String(settings.shortClipThresholdSec),
			options: SHORT_CLIP_OPTIONS.map((sec) => ({
				value: String(sec),
				label: t('settings.shortClipSeconds', { sec }),
			})),
			onChange: async (val) => {
				const parsed = Number(val);
				if (Number.isFinite(parsed) && parsed > 0) {
					settings.shortClipThresholdSec = parsed;
					await host.saveAll();
					host.notifyCurio();
				}
			},
		});

		// Section 2: Local Media Folders
		ui.settings.createSectionHead(
			paneHost,
			t('settings.secLocalFolders'),
			t('settings.secLocalFoldersDesc'),
		);
		const localGroup = ui.settings.createGroup(paneHost);

		const autoScanRow = ui.settings.createRow({
			parent: localGroup,
			icon: 'folder',
			activeIcon: settings.autoScanUnindexedInMediaFolder,
			title: t('settings.autoScanMediaFolder'),
			desc: t('settings.autoScanMediaFolderDesc'),
		});
		ui.createToggle({
			parent: autoScanRow.ctrl,
			checked: settings.autoScanUnindexedInMediaFolder,
			ariaLabel: t('settings.autoScanMediaFolder'),
			onChange: async (checked) => {
				settings.autoScanUnindexedInMediaFolder = checked;
				host.index.invalidateLocalCache();
				await host.saveAll();
				host.notifyCurio();
			},
		});

		const localListRow = ui.settings.createRow({
			parent: localGroup,
			icon: 'folder-open',
			activeIcon: settings.localMediaFolders.length > 0,
			title: t('settings.localFolders'),
			desc: t('settings.localFoldersDesc'),
			withSubpanel: true,
		});

		const addWrap = localListRow.ctrl.createDiv('fl-local-add-ctrl');
		const localFolderInput = addWrap.createEl('input', {
			type: 'text',
			cls: 'bc-input bc-mono fl-folder-input',
			placeholder: t('settings.localFoldersPlaceholder'),
		});
		const addLocalBtn = addWrap.createEl('button', {
			type: 'button',
			cls: 'bc-btn',
		});
		ui.createIcon(addLocalBtn, 'plus', 13);
		addLocalBtn.createSpan({ text: t('settings.localFoldersAdd') });

		const addLocalFolder = async (rawVal: string): Promise<void> => {
			const trimmed = rawVal.trim();
			if (!trimmed) return;
			const norm = normalizePath(trimmed);
			if (!norm) return;
			if (settings.localMediaFolders.includes(norm)) {
				new Notice(t('notice.folderAlreadyAdded'));
				return;
			}
			settings.localMediaFolders = [...settings.localMediaFolders, norm];
			host.index.invalidateLocalCache();
			await host.saveAll();
			host.notifyCurio();
			redraw();
		};

		ui.attachSuggester({
			input: localFolderInput,
			anchor: addWrap,
			getCandidates: () => host.index.getVaultFolders(),
			onSelect: (val) => {
				localFolderInput.value = val;
				void addLocalFolder(val);
			},
			cacheCandidates: true,
		});

		addLocalBtn.addEventListener('click', () => {
			void addLocalFolder(localFolderInput.value);
		});
		localFolderInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				void addLocalFolder(localFolderInput.value);
			}
		});

		if (localListRow.subpanel) {
			if (settings.localMediaFolders.length === 0) {
				localListRow.subpanel.createDiv({
					cls: 'fl-local-chips-empty',
					text: t('settings.localFoldersEmpty'),
				});
			} else {
				const chipsWrap = localListRow.subpanel.createDiv('fl-local-folder-chips');
				for (const folder of settings.localMediaFolders) {
					const chip = chipsWrap.createDiv('fl-local-folder-chip bc-mono');
					ui.createIcon(chip, 'folder', 12);
					chip.createSpan({ cls: 'fl-local-folder-chip-txt', text: folder });
					const rmBtn = chip.createEl('button', {
						type: 'button',
						cls: 'fl-local-folder-chip-rm',
						attr: {
							'aria-label': t('settings.localFoldersRemove'),
							title: t('settings.localFoldersRemove'),
						},
					});
					ui.createIcon(rmBtn, 'x', 11);
					rmBtn.addEventListener('click', async () => {
						settings.localMediaFolders = settings.localMediaFolders.filter((f) => f !== folder);
						host.index.invalidateLocalCache();
						await host.saveAll();
						host.notifyCurio();
						redraw();
					});
				}
			}
		}

		// Section 3: Curio Integration
		ui.settings.createSectionHead(
			paneHost,
			t('settings.secIndex'),
			t('settings.secIndexDesc'),
		);
		const curioGroup = ui.settings.createGroup(paneHost);

		const inspRow = ui.settings.createRow({
			parent: curioGroup,
			icon: 'columns',
			activeIcon: settings.showInspectorStrip,
			title: t('settings.showInspectorStrip'),
			desc: t('settings.showInspectorStripDesc'),
		});
		ui.createToggle({
			parent: inspRow.ctrl,
			checked: settings.showInspectorStrip,
			ariaLabel: t('settings.showInspectorStrip'),
			onChange: async (checked) => {
				settings.showInspectorStrip = checked;
				await host.saveAll();
				host.notifyCurio();
			},
		});
	};

	const renderDisplayAndIndexTab = (paneHost: HTMLElement): void => {
		// Section 1: Gallery Defaults
		ui.settings.createSectionHead(
			paneHost,
			t('settings.secDisplay'),
			t('settings.secDisplayDesc'),
		);
		const dispGroup = ui.settings.createGroup(paneHost);

		// 1a. Default Tab
		const tabRow = ui.settings.createRow({
			parent: dispGroup,
			icon: 'layout-grid',
			activeIcon: true,
			title: t('settings.defaultTab'),
			desc: t('settings.defaultTabDesc'),
		});
		ui.createDropdown<FolioSubTab>({
			parent: tabRow.ctrl,
			align: 'right',
			value: settings.defaultTab,
			options: [
				{ value: 'overview', label: t('tabs.overview') },
				{ value: 'favorites', label: t('tabs.favorites') },
				{ value: 'screenshots', label: t('tabs.screenshots') },
				{ value: 'videos', label: t('tabs.videos') },
				{ value: 'artwork', label: t('tabs.artwork') },
				{ value: 'albums', label: t('tabs.albums') },
				{ value: 'local', label: t('tabs.local') },
			],
			onChange: async (nextTab) => {
				settings.defaultTab = nextTab;
				await host.saveAll();
			},
		});

		// 1b. Default Density
		const densityRow = ui.settings.createRow({
			parent: dispGroup,
			icon: 'columns',
			activeIcon: true,
			title: t('settings.viewDensity'),
			desc: t('settings.viewDensityDesc'),
		});
		ui.createSegmented<FolioViewDensity>({
			parent: densityRow.ctrl,
			value: settings.viewDensity,
			options: [
				{ value: 'comfortable', label: t('toolbar.densityComfortable') },
				{ value: 'compact', label: t('toolbar.densityCompact') },
				{ value: 'cinema', label: t('toolbar.densityCinema') },
			],
			onChange: async (density) => {
				settings.viewDensity = density;
				await host.saveAll();
				host.notifyCurio();
			},
		});

		// 1c. Blur Spoilers by Default
		const spoilerRow = ui.settings.createRow({
			parent: dispGroup,
			icon: 'eye-off',
			activeIcon: settings.blurSpoilers,
			title: t('settings.blurSpoilers'),
			desc: t('settings.blurSpoilersDesc'),
		});
		ui.createToggle({
			parent: spoilerRow.ctrl,
			checked: settings.blurSpoilers,
			ariaLabel: t('settings.blurSpoilers'),
			onChange: async (checked) => {
				settings.blurSpoilers = checked;
				await host.saveAll();
				host.notifyCurio();
			},
		});

		// 1d. Show Lossless Format & Aspect Pills
		const badgeRow = ui.settings.createRow({
			parent: dispGroup,
			icon: 'tag',
			activeIcon: settings.showFormatBadge,
			title: t('settings.showFormatBadge'),
			desc: t('settings.showFormatBadgeDesc'),
		});
		ui.createToggle({
			parent: badgeRow.ctrl,
			checked: settings.showFormatBadge,
			ariaLabel: t('settings.showFormatBadge'),
			onChange: async (checked) => {
				settings.showFormatBadge = checked;
				await host.saveAll();
				host.notifyCurio();
			},
		});

		// Section 2: Index Maintenance
		ui.settings.createSectionHead(
			paneHost,
			t('settings.secMaintenance'),
			t('settings.secMaintenanceDesc'),
		);
		const maintGroup = ui.settings.createGroup(paneHost);

		// 2a. Verify Vault Files (+ conditional Prune Missing)
		const verifyRow = ui.settings.createRow({
			parent: maintGroup,
			icon: 'shield-check',
			activeIcon: Boolean(verifyResult && verifyResult.missingIds.length === 0),
			title: t('settings.verifyMissing'),
			desc: t('settings.verifyMissingDesc'),
		});

		if (verifyResult) {
			const missingCount = verifyResult.missingIds.length;
			const pillText =
				missingCount === 0
					? `${verifyResult.total} OK`
					: `${missingCount} / ${verifyResult.total}`;
			verifyRow.titleEl.createSpan({
				text: pillText,
				cls:
					missingCount > 0
						? 'bc-set-pill bc-mono bc-addon-inline-pill fl-verify-pill is-warn'
						: 'bc-set-pill bc-mono bc-addon-inline-pill fl-verify-pill is-ok',
			});
		}

		const verifyActions = verifyRow.ctrl.createDiv('fl-maint-actions');
		const verifyBtn = verifyActions.createEl('button', {
			type: 'button',
			cls: 'bc-btn',
			text: t('settings.verifyBtn'),
		});
		verifyBtn.addEventListener('click', () => {
			const total = host.index.getAll().length;
			const missing = host.index.verifyMissingFiles();
			verifyResult = {
				total,
				missingIds: missing.map((item) => item.id),
			};
			if (missing.length === 0) {
				new Notice(t('notice.verifyAllValid', { total }));
			} else {
				new Notice(t('notice.verifyMissingFound', { missing: missing.length, total }));
			}
			redraw();
		});

		if (verifyResult && verifyResult.missingIds.length > 0) {
			const pruneBtn = verifyActions.createEl('button', {
				type: 'button',
				cls: 'bc-btn bc-btn-danger',
				text: t('settings.pruneBtn'),
			});
			pruneBtn.addEventListener('click', async () => {
				const pruned = host.index.pruneMissingFiles();
				if (pruned > 0) {
					await host.saveAll();
					host.notifyCurio();
					new Notice(t('notice.prunedCount', { count: pruned }));
				} else {
					new Notice(t('notice.nothingToPrune'));
				}
				verifyResult = {
					total: host.index.getAll().length,
					missingIds: [],
				};
				redraw();
			});
		}

		// 2b. Export / Import Index (.json)
		const backupRow = ui.settings.createRow({
			parent: maintGroup,
			icon: 'database',
			activeIcon: host.index.getAll().length > 0,
			title: `${t('settings.exportIndex')} / ${t('settings.importIndex')}`,
			desc: t('settings.importIndexDesc'),
		});
		const backupActions = backupRow.ctrl.createDiv('fl-maint-actions');

		const exportBtn = backupActions.createEl('button', {
			type: 'button',
			cls: 'bc-btn',
		});
		ui.createIcon(exportBtn, 'download', 13);
		exportBtn.createSpan({ text: t('settings.exportBtn') });
		exportBtn.addEventListener('click', () => {
			const json = host.index.exportIndexJson();
			const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
			const url = URL.createObjectURL(blob);
			const link = backupActions.createEl('a', {
				cls: 'bc-hidden',
				attr: {
					href: url,
					download: 'folio-index.json',
				},
			});
			link.click();
			link.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			new Notice(t('notice.exportCopied', { count: host.index.getAll().length }));
		});

		const fileInput = backupActions.createEl('input', {
			type: 'file',
			cls: 'bc-hidden',
			attr: {
				accept: '.json,application/json',
			},
		});
		fileInput.addEventListener('change', async () => {
			const file = fileInput.files?.[0];
			fileInput.value = '';
			if (!file) return;
			try {
				const raw = await file.text();
				const res = host.index.importIndexJson(raw);
				if (res.added > 0) {
					await host.saveAll();
					host.notifyCurio();
				}
				new Notice(t('notice.importResult', { added: res.added, skipped: res.skipped }));
				redraw();
			} catch {
				new Notice(t('notice.importInvalid'));
			}
		});

		const importBtn = backupActions.createEl('button', {
			type: 'button',
			cls: 'bc-btn',
		});
		ui.createIcon(importBtn, 'upload', 13);
		importBtn.createSpan({ text: t('settings.importBtn') });
		importBtn.addEventListener('click', () => {
			fileInput.click();
		});
	};

	redraw();
}
