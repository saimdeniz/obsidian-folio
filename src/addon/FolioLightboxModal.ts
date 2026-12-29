import { Notice, TFile, type App } from 'obsidian';
import type { CurioSharedUI, CurioSpaceConfig, CurioVaultRecord } from './curioApiTypes';
import {
	formatAspectBadge,
	formatDuration,
	formatFileSize,
	getFileExtension,
	inferCategory,
	isVideoExt,
	type FolioIndex,
} from '../core/FolioIndex';
import { t } from '../i18n';
import type { FolioCategory, FolioMediaItem, FolioSettings } from '../types';
import { buildRecordCandidateMap } from './FolioUploadModal';

export interface FolioLightboxOptions {
	app: App;
	studioRoot: HTMLElement;
	ui: CurioSharedUI;
	index: FolioIndex;
	settings: FolioSettings;
	space?: CurioSpaceConfig;
	records?: CurioVaultRecord[];
	items: FolioMediaItem[];
	startIndex: number;
	recordTitleMap: Map<string, string>;
	onMutated: () => void;
	onOpenInspector?: (filePath: string) => void;
}

type ConfirmDeleteMode = 'none' | 'remove' | 'trash';

const HUD_AUTO_HIDE_MS = 2200;

function isVideoMedia(item: FolioMediaItem): boolean {
	const ext = item.mimeExt || getFileExtension(item.filePath);
	return isVideoExt(ext);
}

function getFileName(filePath: string): string {
	const slashIdx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
	return slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
}

function isEditableTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	return target.isContentEditable;
}

export function openFolioLightboxModal(opts: FolioLightboxOptions): void {
	if (!opts.items || opts.items.length === 0) return;

	const {
		app,
		studioRoot,
		ui,
		index,
		settings,
		space,
		records = [],
		recordTitleMap,
		onMutated,
		onOpenInspector,
	} = opts;
	const list: FolioMediaItem[] = opts.items.map((it) => ({ ...it }));
	const { labels: candidateLabels, labelToRecord } = buildRecordCandidateMap(records);

	let currentIdx = Math.max(0, Math.min(opts.startIndex, list.length - 1));
	let zoomLevel = 1;
	let panX = 0;
	let panY = 0;
	let isDraggingPan = false;
	let infoOpen = false;
	let isFullscreen = false;
	let hudManualHidden = false;
	let nativeFullscreenActive = false;
	let hudHideTimer: number | null = null;
	let confirmMode: ConfirmDeleteMode = 'none';
	let activeVideoEl: HTMLVideoElement | null = null;
	let activeImgEl: HTMLImageElement | null = null;
	let activeMediaWrapEl: HTMLElement | null = null;
	let activeSublineEl: HTMLElement | null = null;
	let activeZoomSliderEl: HTMLInputElement | null = null;
	let activeZoomPctBtn: HTMLButtonElement | null = null;
	const revealedSpoilers = new Set<string>();

	// Omit maxWidth (controlled by CSS so .is-fullscreen overrides without !important)
	// and omit ariaLabel (prevents Obsidian's global [aria-label] hover tooltip over the dock).
	const modal = ui.createModal({
		studioRoot,
		boxClass: 'fl-lb-box',
		showHead: false,
	});
	modal.overlay.addClass('fl-lb-overlay');

	const titleHeadingId = `fl-lb-title-${Date.now().toString(36)}`;
	modal.box.setAttribute('aria-labelledby', titleHeadingId);

	const canvasEl = modal.box.createDiv({ cls: 'fl-lb-canvas' });
	const ambientEl = canvasEl.createDiv({ cls: 'fl-lb-ambient' });
	const stageEl = canvasEl.createDiv({ cls: 'fl-lb-stage' });
	const topbarEl = canvasEl.createDiv({ cls: 'fl-lb-topbar fl-lb-hud' });

	const prevNavBtn = canvasEl.createEl('button', {
		cls: 'fl-lb-nav is-prev fl-lb-hud',
		attr: { type: 'button', 'aria-label': `${t('lightbox.prev')} (←)` },
	});
	ui.createIcon(prevNavBtn, 'chevron-left', 18);
	prevNavBtn.addEventListener('click', () => navigate(-1));

	const nextNavBtn = canvasEl.createEl('button', {
		cls: 'fl-lb-nav is-next fl-lb-hud',
		attr: { type: 'button', 'aria-label': `${t('lightbox.next')} (→)` },
	});
	ui.createIcon(nextNavBtn, 'chevron-right', 18);
	nextNavBtn.addEventListener('click', () => navigate(1));

	const dockWrapEl = canvasEl.createDiv({ cls: 'fl-lb-dock-wrap fl-lb-hud' });
	const dockEl = dockWrapEl.createDiv({ cls: 'fl-lb-dock bc-scroll' });
	const drawerEl = canvasEl.createDiv({ cls: 'fl-lb-drawer bc-scroll' });

	const releaseActiveVideo = (): void => {
		if (!activeVideoEl) return;
		try {
			activeVideoEl.pause();
			activeVideoEl.removeAttribute('src');
			activeVideoEl.load();
		} catch {
			// Ignore teardown errors on detached media nodes.
		}
		activeVideoEl = null;
	};

	const clearHudTimer = (): void => {
		if (hudHideTimer !== null) {
			window.clearTimeout(hudHideTimer);
			hudHideTimer = null;
		}
	};

	const revealHudAndScheduleHide = (): void => {
		clearHudTimer();
		if (hudManualHidden) {
			modal.overlay.addClass('is-hud-hidden');
			return;
		}
		modal.overlay.removeClass('is-hud-hidden');
		if (!isFullscreen || infoOpen || !modal.isOpen()) return;
		hudHideTimer = window.setTimeout(() => {
			hudHideTimer = null;
			if (isFullscreen && !infoOpen && modal.isOpen()) {
				modal.overlay.addClass('is-hud-hidden');
			}
		}, HUD_AUTO_HIDE_MS);
	};

	const toggleHudHidden = (): void => {
		hudManualHidden = !hudManualHidden;
		if (hudManualHidden) {
			clearHudTimer();
			if (infoOpen) {
				infoOpen = false;
				modal.overlay.removeClass('is-drawer-open');
				drawerEl.removeClass('is-open');
			}
			modal.overlay.addClass('is-hud-hidden');
		} else {
			revealHudAndScheduleHide();
		}
		renderTopbar();
	};

	const getCurrentItem = (): FolioMediaItem | undefined => list[currentIdx];

	const getRecordTitle = (item: FolioMediaItem): string => {
		if (!item.recordPath) return '';
		const mapped = recordTitleMap.get(item.recordPath);
		if (mapped && mapped.trim().length > 0) return mapped;
		const base = getFileName(item.recordPath);
		return base.endsWith('.md') ? base.slice(0, -3) : base;
	};

	const buildSubline = (item: FolioMediaItem): string => {
		const parts: string[] = [
			t('lightbox.counter', { index: currentIdx + 1, total: list.length }),
		];
		if (item.width && item.height) {
			parts.push(`${item.width} × ${item.height}`);
			const aspect = formatAspectBadge(item.width, item.height);
			if (aspect) parts.push(aspect);
		}
		if (item.durationSec !== undefined && item.durationSec > 0) {
			parts.push(formatDuration(item.durationSec));
		}
		if (item.localUnlinked) {
			parts.push(t('tabs.local'));
		}
		const sizeStr = formatFileSize(item.fileSize);
		if (sizeStr) parts.push(sizeStr);
		return parts.join(' · ');
	};

	const openRecordNote = (recordPath: string): void => {
		if (!recordPath) return;
		if (onOpenInspector) {
			modal.close();
			onOpenInspector(recordPath);
			return;
		}
		const target = app.vault.getAbstractFileByPath(recordPath);
		if (target instanceof TFile) {
			modal.close();
			void app.workspace.getLeaf(false).openFile(target);
		}
	};

	const syncNavVisibility = (): void => {
		const hidden = list.length <= 1;
		prevNavBtn.toggleClass('is-hidden', hidden);
		nextNavBtn.toggleClass('is-hidden', hidden);
	};

	const navigate = (delta: number): void => {
		if (list.length <= 1) return;
		currentIdx = (currentIdx + delta + list.length) % list.length;
		zoomLevel = 1;
		panX = 0;
		panY = 0;
		isDraggingPan = false;
		confirmMode = 'none';
		renderAll();
		if (isFullscreen) revealHudAndScheduleHide();
	};

	const jumpTo = (targetIdx: number): void => {
		if (targetIdx < 0 || targetIdx >= list.length || targetIdx === currentIdx) return;
		currentIdx = targetIdx;
		zoomLevel = 1;
		panX = 0;
		panY = 0;
		isDraggingPan = false;
		confirmMode = 'none';
		renderAll();
		if (isFullscreen) revealHudAndScheduleHide();
	};

	const toggleFavorite = (): void => {
		const item = getCurrentItem();
		if (!item || item.embedded || item.localUnlinked) return;
		const updated = index.updateItem(item.id, { favorite: !item.favorite });
		if (updated) {
			list[currentIdx] = updated;
			onMutated();
			renderTopbar();
			if (infoOpen) renderDrawer();
		}
	};

	const toggleSpoiler = (): void => {
		const item = getCurrentItem();
		if (!item || item.embedded || item.localUnlinked) return;
		const nextSpoiler = !item.spoiler;
		const updated = index.updateItem(item.id, { spoiler: nextSpoiler });
		if (updated) {
			list[currentIdx] = updated;
			if (!nextSpoiler) {
				revealedSpoilers.delete(item.id);
			} else {
				revealedSpoilers.add(item.id);
			}
			onMutated();
			renderTopbar();
			renderStage();
		}
	};

	const clampPan = (): void => {
		if (zoomLevel <= 1.01) {
			panX = 0;
			panY = 0;
			return;
		}
		const rect = stageEl.getBoundingClientRect();
		const maxX = Math.max(80, ((zoomLevel - 1) * rect.width) / 2);
		const maxY = Math.max(80, ((zoomLevel - 1) * rect.height) / 2);
		panX = Math.max(-maxX, Math.min(maxX, panX));
		panY = Math.max(-maxY, Math.min(maxY, panY));
	};

	const syncZoomUi = (): void => {
		const zoomed = zoomLevel > 1.01;
		if (activeMediaWrapEl) {
			activeMediaWrapEl.toggleClass('is-zoomed', zoomed);
			activeMediaWrapEl.toggleClass('is-panning', isDraggingPan);
		}
		if (activeImgEl) {
			activeImgEl.toggleClass('is-zoomed', zoomed);
			activeImgEl.toggleClass('is-panning', isDraggingPan);
			activeImgEl.setCssProps({
				'--fl-zoom': zoomLevel.toFixed(3),
				'--fl-pan-x': `${Math.round(panX)}px`,
				'--fl-pan-y': `${Math.round(panY)}px`,
			});
		}
		const pct = Math.round(zoomLevel * 100);
		if (activeZoomSliderEl) {
			activeZoomSliderEl.value = String(pct);
		}
		if (activeZoomPctBtn) {
			activeZoomPctBtn.setText(`${pct}%`);
			activeZoomPctBtn.setAttr('data-active', String(zoomed));
		}
	};

	const setZoomLevel = (next: number): void => {
		const item = getCurrentItem();
		if (!item || isVideoMedia(item)) return;
		const clamped = Math.max(1, Math.min(4, next));
		zoomLevel = clamped < 1.04 ? 1 : Math.round(clamped * 100) / 100;
		clampPan();
		syncZoomUi();
	};

	const toggleZoom = (): void => {
		setZoomLevel(zoomLevel > 1.05 ? 1 : 2);
	};

	const toggleDrawer = (): void => {
		infoOpen = !infoOpen;
		if (infoOpen) hudManualHidden = false;
		modal.overlay.toggleClass('is-drawer-open', infoOpen);
		drawerEl.toggleClass('is-open', infoOpen);
		if (infoOpen) {
			clearHudTimer();
			modal.overlay.removeClass('is-hud-hidden');
			renderDrawer();
		} else if (isFullscreen) {
			revealHudAndScheduleHide();
		}
		renderTopbar();
	};

	const setFullscreen = (next: boolean): void => {
		if (isFullscreen === next) return;
		isFullscreen = next;
		if (!isFullscreen) hudManualHidden = false;
		modal.overlay.toggleClass('is-fullscreen', isFullscreen);

		if (isFullscreen) {
			revealHudAndScheduleHide();
			if (
				typeof modal.overlay.requestFullscreen === 'function' &&
				document.fullscreenElement !== modal.overlay
			) {
				void modal.overlay.requestFullscreen().catch(() => {
					// Gracefully stay in 100vw×100vh CSS fullscreen if Electron blocks Fullscreen API.
				});
			}
		} else {
			clearHudTimer();
			modal.overlay.removeClass('is-hud-hidden');
			nativeFullscreenActive = false;
			if (document.fullscreenElement === modal.overlay) {
				void document.exitFullscreen?.().catch(() => {});
			}
		}
		renderTopbar();
	};

	const toggleFullscreen = (): void => {
		setFullscreen(!isFullscreen);
	};

	const onFullscreenChange = (): void => {
		const isNative = document.fullscreenElement === modal.overlay;
		if (isNative) {
			nativeFullscreenActive = true;
			if (!isFullscreen) {
				isFullscreen = true;
				modal.overlay.addClass('is-fullscreen');
				revealHudAndScheduleHide();
				renderTopbar();
			}
		} else if (nativeFullscreenActive) {
			nativeFullscreenActive = false;
			if (isFullscreen) {
				setFullscreen(false);
			}
		}
	};

	const handleDelete = async (deleteVaultFile: boolean): Promise<void> => {
		const item = getCurrentItem();
		if (!item || item.embedded || item.localUnlinked) return;
		const removed = await index.deleteItem(item.id, deleteVaultFile);
		if (!removed) return;

		new Notice(deleteVaultFile ? t('notice.itemDeletedWithFile') : t('notice.itemDeleted'));
		list.splice(currentIdx, 1);
		confirmMode = 'none';
		zoomLevel = 1;
		panX = 0;
		panY = 0;
		isDraggingPan = false;
		onMutated();

		if (list.length === 0) {
			modal.close();
			return;
		}
		if (currentIdx >= list.length) {
			currentIdx = list.length - 1;
		}
		renderAll();
	};

	const renderTopbar = (): void => {
		topbarEl.empty();
		activeSublineEl = null;
		const item = getCurrentItem();
		if (!item) return;

		const isVid = isVideoMedia(item);
		const isReadOnly = Boolean(item.embedded || item.localUnlinked);
		const ext = (item.mimeExt || getFileExtension(item.filePath) || 'RAW').toUpperCase();

		// Left: Curio 3px accent vertical bar + title + lossless tag + mono telemetry subline
		const cluster = topbarEl.createDiv({ cls: 'fl-lb-title-cluster' });
		cluster.createDiv({ cls: 'fl-lb-accent-bar', attr: { 'aria-hidden': 'true' } });

		const stack = cluster.createDiv({ cls: 'fl-lb-title-stack' });
		const titleRow = stack.createDiv({ cls: 'fl-lb-title-row' });

		if (item.localUnlinked) {
			titleRow.createSpan({
				cls: 'fl-lb-title',
				attr: { id: titleHeadingId },
				text: item.folderPath || t('local.vaultRoot'),
			});
		} else {
			const titleBtn = titleRow.createEl('button', {
				cls: 'fl-lb-title fl-lb-title-btn',
				attr: {
					type: 'button',
					id: titleHeadingId,
					'aria-label': t('lightbox.openInspector'),
				},
				text: getRecordTitle(item),
			});
			titleBtn.addEventListener('click', () => openRecordNote(item.recordPath));
		}

		titleRow.createSpan({
			cls: 'fl-lb-lossless-tag bc-mono',
			text: `${ext} · ${t('upload.losslessBadge').toUpperCase()}`,
		});

		activeSublineEl = stack.createDiv({
			cls: 'fl-lb-sub bc-mono',
			text: buildSubline(item),
		});

		// Right: Curio 32×32px icon-only glass buttons
		const actions = topbarEl.createDiv({ cls: 'fl-lb-top-actions' });

		if (!isReadOnly) {
			const favBtn = actions.createEl('button', {
				cls: 'fl-lb-icon-btn is-fav',
				attr: {
					type: 'button',
					'data-active': String(item.favorite),
					'aria-label': `${item.favorite ? t('lightbox.unfavorite') : t('lightbox.favorite')} (F)`,
				},
			});
			ui.createIcon(favBtn, 'heart', 15);
			favBtn.addEventListener('click', toggleFavorite);

			const spoilerBtn = actions.createEl('button', {
				cls: 'fl-lb-icon-btn',
				attr: {
					type: 'button',
					'data-active': String(item.spoiler),
					'aria-label': item.spoiler ? t('lightbox.spoilerUnmark') : t('lightbox.spoilerMark'),
				},
			});
			ui.createIcon(spoilerBtn, item.spoiler ? 'eye-off' : 'eye', 15);
			spoilerBtn.addEventListener('click', toggleSpoiler);
		}

		activeZoomSliderEl = null;
		activeZoomPctBtn = null;

		if (!isVid) {
			const zoomCtrl = actions.createDiv({ cls: 'fl-lb-zoom-ctrl' });

			const outBtn = zoomCtrl.createEl('button', {
				cls: 'fl-lb-zoom-step',
				attr: { type: 'button', 'aria-label': `${t('lightbox.zoomOut')} (-)` },
			});
			ui.createIcon(outBtn, 'zoom-out', 13);
			outBtn.addEventListener('click', () => setZoomLevel(zoomLevel - 0.5));

			const slider = zoomCtrl.createEl('input', {
				cls: 'fl-lb-zoom-slider',
				attr: {
					type: 'range',
					min: '100',
					max: '400',
					step: '10',
					value: String(Math.round(zoomLevel * 100)),
					'aria-label': t('lightbox.zoomIn'),
				},
			});
			slider.addEventListener('input', () => {
				setZoomLevel(Number(slider.value) / 100);
			});
			activeZoomSliderEl = slider;

			const pctBtn = zoomCtrl.createEl('button', {
				cls: 'fl-lb-zoom-pct bc-mono',
				attr: {
					type: 'button',
					'data-active': String(zoomLevel > 1.01),
					'aria-label': `${t('lightbox.zoomIn')} (Z / 0)`,
				},
				text: `${Math.round(zoomLevel * 100)}%`,
			});
			pctBtn.addEventListener('click', toggleZoom);
			activeZoomPctBtn = pctBtn;

			const inBtn = zoomCtrl.createEl('button', {
				cls: 'fl-lb-zoom-step',
				attr: { type: 'button', 'aria-label': `${t('lightbox.zoomIn')} (+)` },
			});
			ui.createIcon(inBtn, 'zoom-in', 13);
			inBtn.addEventListener('click', () => setZoomLevel(zoomLevel + 0.5));
		}

		if (isFullscreen) {
			const hudBtn = actions.createEl('button', {
				cls: 'fl-lb-icon-btn',
				attr: {
					type: 'button',
					'data-active': String(hudManualHidden),
					'aria-label': `${t('lightbox.hideUi')} (H)`,
				},
			});
			ui.createIcon(hudBtn, 'monitor', 15);
			hudBtn.addEventListener('click', toggleHudHidden);
		}

		const fsBtn = actions.createEl('button', {
			cls: 'fl-lb-icon-btn',
			attr: {
				type: 'button',
				'data-active': String(isFullscreen),
				'aria-label': `${isFullscreen ? t('lightbox.exitFullscreen') : t('lightbox.fullscreen')} (Shift+F)`,
			},
		});
		ui.createIcon(fsBtn, isFullscreen ? 'minimize-2' : 'maximize-2', 15);
		fsBtn.addEventListener('click', toggleFullscreen);

		actions.createSpan({ cls: 'fl-lb-sep', attr: { 'aria-hidden': 'true' } });

		const infoBtn = actions.createEl('button', {
			cls: 'fl-lb-icon-btn',
			attr: {
				type: 'button',
				'data-active': String(infoOpen),
				'aria-label': `${t('lightbox.infoToggle')} (I)`,
			},
		});
		ui.createIcon(infoBtn, 'info', 15);
		infoBtn.addEventListener('click', toggleDrawer);

		const closeBtn = actions.createEl('button', {
			cls: 'fl-lb-icon-btn is-close',
			attr: {
				type: 'button',
				'aria-label': `${t('lightbox.close')} (Esc)`,
			},
		});
		ui.createIcon(closeBtn, 'x', 15);
		closeBtn.addEventListener('click', () => modal.close());
	};

	const renderStage = (): void => {
		releaseActiveVideo();
		activeImgEl = null;
		activeMediaWrapEl = null;
		ambientEl.empty();
		stageEl.empty();
		stageEl.toggleClass('has-dock', list.length > 1);
		syncNavVisibility();

		const item = getCurrentItem();
		if (!item) return;

		const isVid = isVideoMedia(item);
		const masked =
			!item.localUnlinked &&
			settings.blurSpoilers &&
			item.spoiler &&
			!revealedSpoilers.has(item.id);
		const url = index.resolveResourceUrl(item.filePath);

		// Ambient backdrop glow for non-video, non-spoiler images
		if (url && !isVid && !masked) {
			const ambImg = ambientEl.createEl('img', {
				cls: 'fl-lb-ambient-img',
				attr: {
					alt: '',
					'aria-hidden': 'true',
					loading: 'lazy',
					decoding: 'async',
				},
			});
			ambImg.setAttribute('fetchpriority', 'low');
			ambImg.src = url;
		}

		const mediaWrap = stageEl.createDiv({
			cls: [
				'fl-lb-media',
				isVid ? 'is-video' : 'is-image',
				zoomLevel > 1.01 && !isVid ? 'is-zoomed' : '',
				masked ? 'is-spoiler-masked' : '',
			]
				.filter(Boolean)
				.join(' '),
		});
		activeMediaWrapEl = mediaWrap;

		if (!url) {
			const missing = mediaWrap.createDiv({ cls: 'fl-lb-missing' });
			ui.createIcon(missing, 'info', 28);
			missing.createDiv({ cls: 'fl-lb-missing-path bc-mono', text: item.filePath });
			return;
		}

		if (isVid) {
			const videoEl = mediaWrap.createEl('video', {
				cls: 'fl-lb-video',
				attr: {
					controls: '',
					autoplay: '',
					loop: '',
					playsinline: '',
				},
			});
			videoEl.controls = true;
			videoEl.autoplay = !masked;
			videoEl.loop = true;
			videoEl.playsInline = true;
			videoEl.addEventListener('loadedmetadata', () => {
				let changed = false;
				if (!item.width && videoEl.videoWidth > 0) {
					item.width = videoEl.videoWidth;
					changed = true;
				}
				if (!item.height && videoEl.videoHeight > 0) {
					item.height = videoEl.videoHeight;
					changed = true;
				}
				if (
					item.durationSec === undefined &&
					Number.isFinite(videoEl.duration) &&
					videoEl.duration > 0
				) {
					item.durationSec = Math.round(videoEl.duration * 10) / 10;
					changed = true;
				}
				if (changed) {
					if (getCurrentItem()?.id === item.id) {
						activeSublineEl?.setText(buildSubline(item));
					}
					if (infoOpen) renderDrawer();
				}
			});
			videoEl.src = url;
			activeVideoEl = videoEl;
		} else {
			const imgEl = mediaWrap.createEl('img', {
				cls: zoomLevel > 1.01 ? 'fl-lb-img is-zoomed' : 'fl-lb-img',
				attr: {
					loading: 'eager',
					decoding: 'async',
					draggable: 'false',
					alt: item.caption || getFileName(item.filePath),
				},
			});
			activeImgEl = imgEl;
			imgEl.addEventListener('load', () => {
				let changed = false;
				if (!item.width && imgEl.naturalWidth > 0) {
					item.width = imgEl.naturalWidth;
					changed = true;
				}
				if (!item.height && imgEl.naturalHeight > 0) {
					item.height = imgEl.naturalHeight;
					changed = true;
				}
				if (changed) {
					if (getCurrentItem()?.id === item.id) {
						activeSublineEl?.setText(buildSubline(item));
					}
					if (infoOpen) renderDrawer();
				}
			});
			imgEl.src = url;
			imgEl.addEventListener('dblclick', (e) => {
				if (masked) return;
				e.preventDefault();
				toggleZoom();
			});

			let dragStartX = 0;
			let dragStartY = 0;
			let startPanX = 0;
			let startPanY = 0;
			let activePtrId: number | null = null;

			imgEl.addEventListener('pointerdown', (e) => {
				if (masked || e.button !== 0 || zoomLevel <= 1.01) return;
				e.preventDefault();
				activePtrId = e.pointerId;
				isDraggingPan = true;
				dragStartX = e.clientX;
				dragStartY = e.clientY;
				startPanX = panX;
				startPanY = panY;
				try {
					imgEl.setPointerCapture(e.pointerId);
				} catch {
					// Ignore capture failures on synthetic events.
				}
				syncZoomUi();
			});
			imgEl.addEventListener('pointermove', (e) => {
				if (!isDraggingPan || activePtrId !== e.pointerId) return;
				panX = startPanX + (e.clientX - dragStartX);
				panY = startPanY + (e.clientY - dragStartY);
				clampPan();
				syncZoomUi();
			});
			const endPan = (e: PointerEvent): void => {
				if (!isDraggingPan || activePtrId !== e.pointerId) return;
				isDraggingPan = false;
				activePtrId = null;
				try {
					imgEl.releasePointerCapture(e.pointerId);
				} catch {
					// Ignore release errors.
				}
				syncZoomUi();
			};
			imgEl.addEventListener('pointerup', endPan);
			imgEl.addEventListener('pointercancel', endPan);
			syncZoomUi();
		}

		if (masked) {
			const veil = mediaWrap.createDiv({ cls: 'fl-spoiler-veil' });
			const pill = veil.createDiv({ cls: 'fl-spoiler-pill' });
			ui.createIcon(pill, 'eye-off', 14);
			pill.createSpan({ text: t('lightbox.spoilerHidden') });
			veil.addEventListener('click', (e) => {
				e.stopPropagation();
				revealedSpoilers.add(item.id);
				renderStage();
			});
		}
	};

	const renderDrawer = (): void => {
		drawerEl.empty();
		drawerEl.toggleClass('is-open', infoOpen);
		const item = getCurrentItem();
		if (!item) return;

		if (item.localUnlinked) {
			// Group 1: Local folder info
			const folderGroup = drawerEl.createDiv({ cls: 'fl-dr-group' });
			folderGroup.createDiv({ cls: 'fl-dr-sec-lbl bc-mono', text: t('lightbox.metaFolder') });
			const folderBox = folderGroup.createDiv({ cls: 'fl-dr-folder-box bc-mono' });
			ui.createIcon(folderBox, 'folder-open', 14);
			folderBox.createSpan({ text: item.folderPath || t('local.vaultRoot') });

			// Group 2: Inline Link to Space Record
			if (space && records.length > 0) {
				const linkGroup = drawerEl.createDiv({ cls: 'fl-dr-group fl-dr-link-group' });
				linkGroup.createDiv({ cls: 'fl-dr-sec-lbl bc-mono', text: t('lightbox.linkSectionTitle') });

				let selectedRecord: CurioVaultRecord | null = null;
				let linkCategory: FolioCategory = inferCategory(item.filePath);
				let linking = false;

				const pickerWrap = linkGroup.createDiv({ cls: 'fl-record-picker' });
				const recInput = pickerWrap.createEl('input', {
					cls: 'bc-input fl-record-input',
					attr: {
						type: 'text',
						placeholder: t('upload.recordPlaceholder'),
						autocomplete: 'off',
					},
				});

				const linkBtn = linkGroup.createEl('button', {
					cls: 'bc-btn bc-btn-accent fl-dr-btn fl-lb-link-submit',
					attr: { type: 'button' },
				});
				ui.createIcon(linkBtn, 'link', 13);
				const linkBtnLbl = linkBtn.createSpan({ text: t('lightbox.linkBtn') });

				const syncLinkBtn = (): void => {
					linkBtn.disabled = linking || !selectedRecord;
					linkBtnLbl.setText(linking ? t('local.linkingBtn') : t('lightbox.linkBtn'));
				};

				ui.attachSuggester({
					input: recInput,
					anchor: pickerWrap,
					getCandidates: () => candidateLabels,
					onSelect: (chosen) => {
						selectedRecord = labelToRecord.get(chosen) ?? null;
						recInput.value = chosen;
						syncLinkBtn();
					},
					maxItems: 10,
					cacheCandidates: true,
				});

				recInput.addEventListener('input', () => {
					const trimmed = recInput.value.trim();
					const exact = labelToRecord.get(trimmed);
					if (exact) {
						selectedRecord = exact;
					} else {
						const lower = trimmed.toLowerCase();
						if (lower.length > 0) {
							const matches = records.filter(
								(r) =>
									r.title.toLowerCase() === lower ||
									r.basename.toLowerCase() === lower,
							);
							selectedRecord = matches.length === 1 ? (matches[0] ?? null) : null;
						} else {
							selectedRecord = null;
						}
					}
					syncLinkBtn();
				});

				ui.createSegmented<FolioCategory>({
					parent: linkGroup,
					fullWidth: true,
					value: linkCategory,
					options: [
						{ value: 'screenshot', label: t('category.screenshot') },
						{ value: 'video', label: t('category.video') },
						{ value: 'artwork', label: t('category.artwork') },
					],
					onChange: (nextCat) => {
						linkCategory = nextCat;
					},
				});

				// Keep submit button at the bottom of the group
				linkGroup.appendChild(linkBtn);
				syncLinkBtn();

				linkBtn.addEventListener('click', () => {
					if (linking || !selectedRecord) return;
					linking = true;
					syncLinkBtn();
					const targetRec = selectedRecord;
					void index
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
								syncLinkBtn();
								return;
							}
							const recTitle = (targetRec.title || targetRec.basename).trim();
							recordTitleMap.set(targetRec.filePath, recTitle);
							list[currentIdx] = linked;
							onMutated();
							new Notice(t('notice.localLinked', { record: recTitle }));
							renderTopbar();
							renderDrawer();
						})
						.catch(() => {
							new Notice(t('notice.localLinkFailed'));
							linking = false;
							syncLinkBtn();
						});
				});
			}
		} else {
			// Group 1: Linked Record
			const recGroup = drawerEl.createDiv({ cls: 'fl-dr-group' });
			recGroup.createDiv({ cls: 'fl-dr-sec-lbl bc-mono', text: t('lightbox.metaRecord') });
			const recBtn = recGroup.createEl('button', {
				cls: 'fl-dr-rec-row',
				attr: { type: 'button' },
			});
			recBtn.createSpan({ cls: 'fl-dr-rec-title', text: getRecordTitle(item) });
			const recOpen = recBtn.createSpan({ cls: 'fl-dr-rec-open bc-mono' });
			recOpen.createSpan({ text: t('lightbox.openAction') });
			ui.createIcon(recOpen, 'chevron-right', 12);
			recBtn.addEventListener('click', () => openRecordNote(item.recordPath));

			// Group 2: Category + Caption
			const metaGroup = drawerEl.createDiv({ cls: 'fl-dr-group' });
			metaGroup.createDiv({ cls: 'fl-dr-sec-lbl bc-mono', text: t('lightbox.metaCategory') });
			if (item.embedded) {
				const roBadge = metaGroup.createDiv({ cls: 'fl-lb-readonly-note' });
				ui.createIcon(roBadge, 'lock', 13);
				roBadge.createSpan({ text: t('lightbox.embeddedReadOnly') });
			} else {
				ui.createSegmented<FolioCategory>({
					parent: metaGroup,
					fullWidth: true,
					value: item.category,
					options: [
						{ value: 'screenshot', label: t('category.screenshot') },
						{ value: 'video', label: t('category.video') },
						{ value: 'artwork', label: t('category.artwork') },
					],
					onChange: (nextCat) => {
						const updated = index.updateItem(item.id, { category: nextCat });
						if (updated) {
							list[currentIdx] = updated;
							onMutated();
							renderTopbar();
							renderDrawer();
						}
					},
				});
			}

			metaGroup.createDiv({
				cls: 'fl-dr-sec-lbl fl-dr-sec-spaced bc-mono',
				text: t('lightbox.captionLabel'),
			});
			if (item.embedded) {
				metaGroup.createDiv({
					cls: 'fl-lb-caption-ro',
					text: item.caption || '—',
				});
			} else {
				const textarea = metaGroup.createEl('textarea', {
					cls: 'bc-input fl-dr-input',
					attr: {
						placeholder: t('lightbox.captionPlaceholder'),
						rows: '3',
					},
				});
				textarea.value = item.caption || '';

				const commitCaption = (): void => {
					const next = textarea.value.trim();
					if (next === (item.caption || '').trim()) return;
					const updated = index.updateItem(item.id, { caption: next });
					if (updated) {
						list[currentIdx] = updated;
						onMutated();
						new Notice(t('notice.itemUpdated'));
					}
				};

				textarea.addEventListener('blur', commitCaption);
				textarea.addEventListener('keydown', (e) => {
					if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
						e.preventDefault();
						commitCaption();
						textarea.blur();
					}
				});
			}
		}

		// Group 3: Lossless Telemetry
		const teleGroup = drawerEl.createDiv({ cls: 'fl-dr-group' });
		teleGroup.createDiv({ cls: 'fl-dr-sec-lbl bc-mono', text: t('lightbox.telemetry') });

		const addKv = (label: string, value: string): void => {
			const row = teleGroup.createDiv({ cls: 'fl-dr-kv' });
			row.createSpan({ cls: 'fl-dr-kv-k', text: label });
			row.createSpan({ cls: 'fl-dr-kv-v bc-mono', text: value });
		};

		const ext = (item.mimeExt || getFileExtension(item.filePath) || '—').toUpperCase();
		addKv(t('lightbox.metaFormat'), ext);
		const aspect = formatAspectBadge(item.width, item.height);
		const resValue =
			item.width && item.height
				? aspect
					? `${item.width} × ${item.height} · ${aspect}`
					: `${item.width} × ${item.height}`
				: '—';
		addKv(t('lightbox.metaDimensions'), resValue);
		if (item.durationSec !== undefined) {
			addKv(t('lightbox.metaDuration'), formatDuration(item.durationSec));
		}
		addKv(t('lightbox.metaSize'), formatFileSize(item.fileSize) || '—');
		addKv(
			t('lightbox.metaSource'),
			item.localUnlinked
				? t('lightbox.sourceLocal')
				: item.embedded
					? t('lightbox.sourceEmbedded')
					: t('lightbox.sourceIndexed'),
		);
		addKv(t('lightbox.metaAdded'), new Date(item.createdAt).toLocaleDateString());

		teleGroup.createDiv({ cls: 'fl-dr-path bc-mono', text: item.filePath });

		// Footer Actions
		const footer = drawerEl.createDiv({ cls: 'fl-dr-footer' });
		const hasInspector = Boolean(onOpenInspector && !item.localUnlinked && item.recordPath);
		const btnRow = footer.createDiv({
			cls: hasInspector ? 'fl-dr-btn-row' : 'fl-dr-btn-row is-single',
		});

		const copyBtn = btnRow.createEl('button', {
			cls: 'fl-dr-btn',
			attr: { type: 'button' },
		});
		ui.createIcon(copyBtn, 'copy', 13);
		copyBtn.createSpan({ text: t('lightbox.copyPath') });
		copyBtn.addEventListener('click', () => {
			void navigator.clipboard.writeText(item.filePath).then(() => {
				new Notice(t('notice.pathCopied'));
			});
		});

		if (hasInspector) {
			const inspBtn = btnRow.createEl('button', {
				cls: 'fl-dr-btn',
				attr: { type: 'button' },
			});
			ui.createIcon(inspBtn, 'book-open', 13);
			inspBtn.createSpan({ text: t('lightbox.openInspector') });
			inspBtn.addEventListener('click', () => openRecordNote(item.recordPath));
		}

		if (!item.embedded && !item.localUnlinked) {
			const dangerZone = footer.createDiv({ cls: 'fl-dr-danger-zone' });

			if (confirmMode === 'none') {
				const dangerRow = dangerZone.createDiv({ cls: 'fl-dr-btn-row' });
				const removeBtn = dangerRow.createEl('button', {
					cls: 'fl-dr-btn is-danger',
					attr: { type: 'button', 'aria-label': t('lightbox.deleteConfirmTitle') },
				});
				ui.createIcon(removeBtn, 'x', 13);
				removeBtn.createSpan({ text: t('lightbox.removeFromFolio') });
				removeBtn.addEventListener('click', () => {
					confirmMode = 'remove';
					renderDrawer();
				});

				const trashBtn = dangerRow.createEl('button', {
					cls: 'fl-dr-btn is-danger',
					attr: { type: 'button', 'aria-label': t('lightbox.deleteAlsoVaultFile') },
				});
				ui.createIcon(trashBtn, 'trash-2', 13);
				trashBtn.createSpan({ text: t('lightbox.deleteAlsoVaultFile') });
				trashBtn.addEventListener('click', () => {
					confirmMode = 'trash';
					renderDrawer();
				});
			} else {
				const isTrash = confirmMode === 'trash';
				const confirmBox = dangerZone.createDiv({ cls: 'fl-lb-confirm-box' });
				confirmBox.createDiv({
					cls: 'fl-lb-confirm-title',
					text: isTrash ? t('lightbox.deleteAlsoVaultFile') : t('lightbox.deleteConfirmTitle'),
				});
				const confirmBtns = confirmBox.createDiv({ cls: 'fl-lb-confirm-btns' });

				const cancelBtn = confirmBtns.createEl('button', {
					cls: 'bc-btn',
					attr: { type: 'button' },
					text: t('lightbox.cancelBtn'),
				});
				cancelBtn.addEventListener('click', () => {
					confirmMode = 'none';
					renderDrawer();
				});

				const confirmBtn = confirmBtns.createEl('button', {
					cls: 'bc-btn fl-lb-confirm-danger',
					attr: { type: 'button' },
					text: t('lightbox.deleteConfirmBtn'),
				});
				confirmBtn.addEventListener('click', () => {
					void handleDelete(isTrash);
				});
			}
		}
	};

	const renderDock = (): void => {
		dockEl.empty();
		dockWrapEl.toggleClass('is-hidden', list.length <= 1);
		if (list.length <= 1) return;

		list.forEach((item, idx) => {
			const thumbBtn = dockEl.createEl('button', {
				cls: 'fl-lb-thumb',
				attr: {
					type: 'button',
					'data-active': String(idx === currentIdx),
					'aria-label': item.caption || getFileName(item.filePath),
				},
			});

			const url = index.resolveResourceUrl(item.filePath);
			const isVid = isVideoMedia(item);
			const masked =
				!item.localUnlinked &&
				settings.blurSpoilers &&
				item.spoiler &&
				!revealedSpoilers.has(item.id);
			if (masked) {
				thumbBtn.addClass('is-spoiler-masked');
			}

			if (url) {
				if (isVid) {
					const vid = thumbBtn.createEl('video', {
						attr: { preload: 'metadata', muted: '', playsinline: '' },
					});
					vid.muted = true;
					vid.playsInline = true;
					vid.src = url;
					const playDot = thumbBtn.createSpan({ cls: 'fl-lb-thumb-vid' });
					ui.createIcon(playDot, 'play', 10);
				} else {
					const img = thumbBtn.createEl('img', {
						attr: {
							loading: 'lazy',
							decoding: 'async',
							alt: item.caption || getFileName(item.filePath),
						},
					});
					img.setAttribute('fetchpriority', 'low');
					img.src = url;
				}
			} else {
				ui.createIcon(thumbBtn, isVid ? 'film' : 'image', 14);
			}

			thumbBtn.addEventListener('click', () => jumpTo(idx));
		});
	};

	const renderAll = (): void => {
		renderTopbar();
		renderStage();
		renderDrawer();
		renderDock();
	};

	const onOverlayMouseMove = (): void => {
		if (isFullscreen && !hudManualHidden) {
			revealHudAndScheduleHide();
		}
	};

	stageEl.addEventListener('click', (e) => {
		if (hudManualHidden && e.target !== prevNavBtn && e.target !== nextNavBtn) {
			toggleHudHidden();
		}
	});

	const onKeyDown = (e: KeyboardEvent): void => {
		if (!modal.isOpen()) return;
		if (isFullscreen && !hudManualHidden) {
			revealHudAndScheduleHide();
		}

		// Restore hidden HUD on Escape or exit fullscreen before closing the modal
		if (e.key === 'Escape' && hudManualHidden) {
			e.preventDefault();
			e.stopImmediatePropagation();
			toggleHudHidden();
			return;
		}
		if (e.key === 'Escape' && isFullscreen) {
			const doc = modal.overlay.ownerDocument;
			if (!doc.querySelector('.bc-popover')) {
				e.preventDefault();
				e.stopImmediatePropagation();
				setFullscreen(false);
				return;
			}
		}

		if (isEditableTarget(e.target)) return;

		if (e.key === 'ArrowLeft') {
			e.preventDefault();
			navigate(-1);
		} else if (e.key === 'ArrowRight') {
			e.preventDefault();
			navigate(1);
		} else if ((e.key === 'f' || e.key === 'F') && e.shiftKey) {
			e.preventDefault();
			toggleFullscreen();
		} else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			toggleFavorite();
		} else if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			toggleZoom();
		} else if (e.key === '+' || e.key === '=') {
			e.preventDefault();
			setZoomLevel(zoomLevel + 0.35);
		} else if (e.key === '-' || e.key === '_') {
			e.preventDefault();
			setZoomLevel(zoomLevel - 0.35);
		} else if (e.key === '0') {
			e.preventDefault();
			setZoomLevel(1);
		} else if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) {
			if (isFullscreen) {
				e.preventDefault();
				toggleHudHidden();
			}
		} else if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			toggleDrawer();
		} else if (e.key === ' ') {
			if (activeVideoEl) {
				e.preventDefault();
				if (activeVideoEl.paused) {
					void activeVideoEl.play().catch(() => {});
				} else {
					activeVideoEl.pause();
				}
			}
		}
	};

	const onStageWheel = (e: WheelEvent): void => {
		const item = getCurrentItem();
		if (!item || isVideoMedia(item)) return;
		const masked =
			!item.localUnlinked &&
			settings.blurSpoilers &&
			item.spoiler &&
			!revealedSpoilers.has(item.id);
		if (masked) return;
		e.preventDefault();
		const step = e.deltaY < 0 ? 0.22 : -0.22;
		setZoomLevel(zoomLevel + step);
	};

	stageEl.addEventListener('wheel', onStageWheel, { passive: false });
	modal.overlay.addEventListener('mousemove', onOverlayMouseMove);
	window.addEventListener('keydown', onKeyDown, true);
	document.addEventListener('fullscreenchange', onFullscreenChange);

	modal.onDispose(() => {
		clearHudTimer();
		stageEl.removeEventListener('wheel', onStageWheel);
		modal.overlay.removeEventListener('mousemove', onOverlayMouseMove);
		window.removeEventListener('keydown', onKeyDown, true);
		document.removeEventListener('fullscreenchange', onFullscreenChange);
		modal.overlay.removeClass('is-fullscreen');
		modal.overlay.removeClass('is-hud-hidden');
		modal.overlay.removeClass('is-drawer-open');
		if (document.fullscreenElement === modal.overlay) {
			void document.exitFullscreen?.().catch(() => {});
		}
		releaseActiveVideo();
	});

	renderAll();
}
