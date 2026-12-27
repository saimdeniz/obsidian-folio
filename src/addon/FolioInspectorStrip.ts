import type { CurioInspectorSectionContext } from './curioApiTypes';
import type { FolioHost } from './FolioGalleryView';
import { openFolioLightboxModal } from './FolioLightboxModal';
import { openFolioUploadModal } from './FolioUploadModal';
import { formatDuration, getFileExtension, isVideoExt } from '../core/FolioIndex';
import { t } from '../i18n';
import type { FolioMediaItem } from '../types';

function isVideoItem(item: FolioMediaItem): boolean {
	if (item.category === 'video') return true;
	const ext = item.mimeExt || getFileExtension(item.filePath);
	return isVideoExt(ext);
}

function getFileLabel(item: FolioMediaItem): string {
	if (item.caption.trim()) return item.caption.trim();
	const parts = item.filePath.split('/');
	return parts[parts.length - 1] || item.filePath;
}

function openUploadForRecord(
	ctx: CurioInspectorSectionContext,
	host: FolioHost,
	onAfterUpload?: () => void,
): void {
	openFolioUploadModal({
		app: host.app,
		studioRoot: ctx.studioRoot,
		ui: ctx.ui,
		index: host.index,
		space: ctx.space,
		records: [ctx.record],
		defaultRecordPath: ctx.record.filePath,
		onUploaded: () => {
			void host.saveAll();
			host.notifyCurio();
			ctx.onRecordMutated();
			onAfterUpload?.();
		},
	});
}

/**
 * Compact header action button mounted inside Curio's Side Inspector section bar.
 */
export function renderFolioInspectorHeaderActions(
	container: HTMLElement,
	ctx: CurioInspectorSectionContext,
	host: FolioHost,
): void {
	const btn = container.createEl('button', {
		type: 'button',
		cls: 'bc-btn bc-mono fl-insp-head-btn',
		attr: {
			title: t('inspector.addMedia'),
			'aria-label': t('inspector.addMedia'),
		},
	});
	ctx.ui.createIcon(btn, 'plus', 13);
	btn.createSpan({ text: t('inspector.addMedia') });
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		openUploadForRecord(ctx, host);
	});
}

/**
 * Compact horizontal 16:10 filmstrip inside Curio's Side Inspector (`slot: 'body'`).
 */
export function renderFolioInspectorStrip(
	ctx: CurioInspectorSectionContext,
	host: FolioHost,
): () => void {
	let disposed = false;

	const render = (): void => {
		if (disposed || !ctx.container.isConnected) return;
		ctx.container.empty();

		const items = host.index
			.getCombinedItemsForRecord(
				ctx.record.filePath,
				ctx.space.id,
				host.settings.includeEmbeddedNoteMedia,
			)
			.sort((a, b) => b.createdAt - a.createdAt);

		if (items.length === 0) {
			const emptyEl = ctx.container.createDiv('fl-insp-empty');
			const msg = emptyEl.createDiv('fl-insp-empty-copy');
			ctx.ui.createIcon(msg, 'image', 13, 'fl-insp-empty-ico');
			msg.createSpan({ text: t('inspector.emptyTitle'), cls: 'fl-insp-empty-txt' });

			const addBtn = emptyEl.createEl('button', {
				type: 'button',
				cls: 'bc-btn bc-mono fl-insp-empty-btn',
				attr: { 'aria-label': t('inspector.addMedia') },
			});
			ctx.ui.createIcon(addBtn, 'plus', 12);
			addBtn.createSpan({ text: t('inspector.addMedia') });
			addBtn.addEventListener('click', () => {
				openUploadForRecord(ctx, host, render);
			});
			return;
		}

		const recordTitleMap = new Map<string, string>([
			[ctx.record.filePath, ctx.record.title || ctx.record.basename],
		]);

		const strip = ctx.container.createDiv('fl-insp-strip bc-scroll');

		items.forEach((item, idx) => {
			const video = isVideoItem(item);
			const blurred = Boolean(item.spoiler && host.settings.blurSpoilers);
			const label = getFileLabel(item);
			const url = host.index.resolveResourceUrl(item.filePath);

			const thumb = strip.createEl('button', {
				type: 'button',
				cls: blurred ? 'fl-insp-thumb is-spoiler' : 'fl-insp-thumb',
				attr: {
					title: label,
					'aria-label': label,
				},
			});

			if (url) {
				if (video) {
					const vidEl = thumb.createEl('video', {
						cls: 'fl-insp-media',
						attr: {
							src: url,
							preload: 'metadata',
						},
					});
					vidEl.muted = true;
					vidEl.playsInline = true;
				} else {
					const img = thumb.createEl('img', {
						cls: 'fl-insp-media',
						attr: {
							alt: label,
							loading: 'lazy',
							decoding: 'async',
						},
					});
					img.setAttribute('fetchpriority', 'low');
					img.src = url;
				}
			} else {
				const ph = thumb.createDiv('fl-insp-missing');
				ctx.ui.createIcon(ph, video ? 'film' : 'image', 16);
			}

			if (video) {
				const playBadge = thumb.createSpan('fl-insp-play');
				ctx.ui.createIcon(playBadge, 'play', 11);
				if (item.durationSec !== undefined && item.durationSec > 0) {
					thumb.createSpan({
						text: formatDuration(item.durationSec),
						cls: 'fl-insp-dur bc-mono',
					});
				}
			}

			if (item.favorite) {
				const favEl = thumb.createSpan('fl-insp-fav');
				ctx.ui.createIcon(favEl, 'heart', 10);
			}

			if (blurred) {
				const veil = thumb.createDiv('fl-insp-spoiler-veil');
				ctx.ui.createIcon(veil, 'eye-off', 14);
			}

			thumb.addEventListener('click', () => {
				openFolioLightboxModal({
					app: host.app,
					studioRoot: ctx.studioRoot,
					ui: ctx.ui,
					index: host.index,
					settings: host.settings,
					space: ctx.space,
					records: [ctx.record],
					items,
					startIndex: idx,
					recordTitleMap,
					onMutated: () => {
						void host.saveAll();
						host.notifyCurio();
						ctx.onRecordMutated();
						render();
					},
				});
			});
		});

		const addTile = strip.createEl('button', {
			type: 'button',
			cls: 'fl-insp-add-tile',
			attr: {
				title: t('inspector.addMedia'),
				'aria-label': t('inspector.addMedia'),
			},
		});
		ctx.ui.createIcon(addTile, 'plus', 16);
		addTile.addEventListener('click', () => {
			openUploadForRecord(ctx, host, render);
		});
	};

	render();

	return () => {
		disposed = true;
	};
}
