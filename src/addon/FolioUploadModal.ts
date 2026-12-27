import { Notice, type App } from 'obsidian';
import type { CurioSharedUI, CurioSpaceConfig, CurioVaultRecord } from './curioApiTypes';
import {
	formatFileSize,
	getFileExtension,
	isImageExt,
	isSupportedMediaExt,
	isVideoExt,
	MEDIA_ACCEPT_ATTR,
	type FolioIndex,
} from '../core/FolioIndex';
import { t } from '../i18n';
import type { FolioCategory, FolioMediaItem } from '../types';

export interface FolioUploadModalOptions {
	app: App;
	studioRoot: HTMLElement;
	ui: CurioSharedUI;
	index: FolioIndex;
	space: CurioSpaceConfig;
	records: CurioVaultRecord[];
	defaultRecordPath?: string;
	defaultCategory?: FolioCategory;
	onUploaded: (added: FolioMediaItem[]) => void;
}

function getRecordParentName(filePath: string): string {
	const parts = filePath.split('/').filter(Boolean);
	return parts.length >= 2 ? (parts[parts.length - 2] ?? '') : '';
}

export function buildRecordCandidateMap(records: CurioVaultRecord[]): {
	labels: string[];
	labelToRecord: Map<string, CurioVaultRecord>;
	recordToLabel: Map<string, string>;
} {
	const titleCounts = new Map<string, number>();
	const basenameCounts = new Map<string, number>();
	for (const rec of records) {
		const baseTitle = (rec.title || rec.basename).trim();
		titleCounts.set(baseTitle, (titleCounts.get(baseTitle) ?? 0) + 1);
		const bn = rec.basename.trim();
		basenameCounts.set(bn, (basenameCounts.get(bn) ?? 0) + 1);
	}

	const labels: string[] = [];
	const labelToRecord = new Map<string, CurioVaultRecord>();
	const recordToLabel = new Map<string, string>();

	for (const rec of records) {
		const baseTitle = (rec.title || rec.basename).trim();
		const bn = rec.basename.trim();
		const isDup = (titleCounts.get(baseTitle) ?? 0) > 1;
		let label = baseTitle;
		if (isDup) {
			const hasUniqueBasename = bn !== baseTitle && (basenameCounts.get(bn) ?? 0) === 1;
			if (hasUniqueBasename) {
				label = bn.toLowerCase().startsWith(baseTitle.toLowerCase()) ? bn : `${baseTitle} (${bn})`;
			} else {
				const parent = getRecordParentName(rec.filePath);
				const parentCandidate = parent ? `${baseTitle} (${parent})` : `${baseTitle} (${rec.filePath})`;
				const parentClash =
					parent.length > 0 &&
					records.some(
						(other) =>
							other.filePath !== rec.filePath &&
							(other.title || other.basename).trim() === baseTitle &&
							getRecordParentName(other.filePath) === parent,
					);
				label = parentClash ? `${baseTitle} (${rec.filePath})` : parentCandidate;
			}
		}
		if (labelToRecord.has(label)) {
			label = `${baseTitle} (${rec.filePath})`;
		}
		labels.push(label);
		labelToRecord.set(label, rec);
		recordToLabel.set(rec.filePath, label);
	}

	labels.sort((a, b) => a.localeCompare(b));
	return { labels, labelToRecord, recordToLabel };
}

export function openFolioUploadModal(opts: FolioUploadModalOptions): void {
	const { studioRoot, ui, index, space, records, onUploaded } = opts;

	const selectedFiles: File[] = [];
	const previewUrls = new Map<File, string>();
	const { labels: candidateLabels, labelToRecord, recordToLabel } = buildRecordCandidateMap(records);

	let selectedRecord: CurioVaultRecord | null = opts.defaultRecordPath
		? (records.find((r) => r.filePath === opts.defaultRecordPath) ?? null)
		: null;
	let category: FolioCategory = opts.defaultCategory ?? 'screenshot';
	let userOverrodeCategory = false;
	let caption = '';
	let spoiler = false;
	let uploading = false;

	const modal = ui.createModal({
		studioRoot,
		boxClass: 'fl-upload-box',
		maxWidth: '560px',
		title: t('upload.title'),
		subtitle: t('upload.losslessBadge'),
	});

	const revokePreview = (file: File): void => {
		const url = previewUrls.get(file);
		if (url) {
			URL.revokeObjectURL(url);
			previewUrls.delete(file);
		}
	};

	const revokeAllPreviews = (): void => {
		for (const url of previewUrls.values()) {
			URL.revokeObjectURL(url);
		}
		previewUrls.clear();
	};

	modal.onDispose(revokeAllPreviews);

	const bodyEl = modal.box.createDiv({ cls: 'fl-upload-body bc-scroll' });

	// 1. Multi-file Drag & Drop Zone + hidden file input
	const fileInput = bodyEl.createEl('input', {
		cls: 'fl-file-input-hidden',
		attr: {
			type: 'file',
			multiple: '',
			accept: MEDIA_ACCEPT_ATTR,
		},
	});

	const dropzone = bodyEl.createDiv({ cls: 'fl-dropzone' });
	const dzIcon = dropzone.createDiv({ cls: 'fl-dropzone-ico' });
	ui.createIcon(dzIcon, 'upload', 20);
	dropzone.createDiv({ cls: 'fl-dropzone-title', text: t('upload.dropZoneTitle') });
	dropzone.createDiv({ cls: 'fl-dropzone-sub bc-mono', text: t('upload.dropZoneSub') });
	const browseBtn = dropzone.createEl('button', {
		cls: 'bc-btn fl-dropzone-btn',
		attr: { type: 'button' },
	});
	ui.createIcon(browseBtn, 'folder-open', 13);
	browseBtn.createSpan({ text: t('upload.browseFiles') });

	const chipsHost = bodyEl.createDiv({ cls: 'fl-file-chips' });

	// 2. Searchable Record Selector
	const recField = bodyEl.createDiv({ cls: 'fl-field' });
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
	const recClearBtn = recWrap.createEl('button', {
		cls: 'bc-btn bc-btn-ghost fl-record-clear',
		attr: { type: 'button', 'aria-label': t('toolbar.clearFilters') },
	});
	ui.createIcon(recClearBtn, 'x', 13);

	const syncRecordClear = (): void => {
		recClearBtn.toggleClass('is-hidden', recInput.value.trim().length === 0);
	};

	if (selectedRecord) {
		recInput.value = recordToLabel.get(selectedRecord.filePath) ?? (selectedRecord.title || selectedRecord.basename);
	}
	syncRecordClear();

	ui.attachSuggester({
		input: recInput,
		anchor: recWrap,
		getCandidates: () => candidateLabels,
		onSelect: (chosen) => {
			selectedRecord = labelToRecord.get(chosen) ?? null;
			recInput.value = chosen;
			syncRecordClear();
			syncSubmitButton();
		},
		maxItems: 12,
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
		syncRecordClear();
		syncSubmitButton();
	});

	recClearBtn.addEventListener('click', () => {
		selectedRecord = null;
		recInput.value = '';
		syncRecordClear();
		syncSubmitButton();
		recInput.focus();
	});

	// 3. Category Selector
	const catField = bodyEl.createDiv({ cls: 'fl-field' });
	catField.createEl('label', { cls: 'fl-field-lbl bc-mono', text: t('upload.categoryLabel') });
	const catSegHost = catField.createDiv({ cls: 'fl-cat-seg-host' });
	catField.createDiv({ cls: 'fl-field-hint', text: t('upload.categoryAutoVideo') });

	const renderCategorySegmented = (): void => {
		catSegHost.empty();
		ui.createSegmented<FolioCategory>({
			parent: catSegHost,
			fullWidth: true,
			value: category,
			options: [
				{ value: 'screenshot', label: t('category.screenshot'), icon: 'image' },
				{ value: 'video', label: t('category.video'), icon: 'film' },
				{ value: 'artwork', label: t('category.artwork'), icon: 'palette' },
			],
			onChange: (next) => {
				category = next;
				userOverrodeCategory = true;
			},
		});
	};
	renderCategorySegmented();

	// 4. Optional Caption
	const capField = bodyEl.createDiv({ cls: 'fl-field' });
	capField.createEl('label', { cls: 'fl-field-lbl bc-mono', text: t('upload.captionLabel') });
	const capInput = capField.createEl('input', {
		cls: 'bc-input fl-caption-input',
		attr: {
			type: 'text',
			placeholder: t('upload.captionPlaceholder'),
		},
	});
	capInput.addEventListener('input', () => {
		caption = capInput.value;
	});

	// 5. Spoiler Toggle
	const spoilerRow = bodyEl.createDiv({ cls: 'fl-toggle-row' });
	const spoilerText = spoilerRow.createDiv({ cls: 'fl-toggle-copy' });
	spoilerText.createDiv({ cls: 'fl-toggle-title', text: t('upload.spoilerLabel') });
	spoilerText.createDiv({ cls: 'fl-toggle-desc', text: t('upload.spoilerDesc') });
	ui.createToggle({
		parent: spoilerRow,
		checked: spoiler,
		ariaLabel: t('upload.spoilerLabel'),
		onChange: (checked) => {
			spoiler = checked;
		},
	});

	// 6. Lossless Guarantee Strip
	const losslessNote = bodyEl.createDiv({ cls: 'fl-lossless-note' });
	ui.createIcon(losslessNote, 'shield-check', 15);
	losslessNote.createSpan({ text: t('upload.losslessNote') });

	// Footer
	const footEl = modal.box.createDiv({ cls: 'bc-modal-foot fl-upload-foot' });
	const cancelBtn = footEl.createEl('button', {
		cls: 'bc-btn',
		attr: { type: 'button' },
		text: t('upload.cancelBtn'),
	});
	cancelBtn.addEventListener('click', () => modal.close());

	const submitBtn = footEl.createEl('button', {
		cls: 'bc-btn bc-btn-accent',
		attr: { type: 'button' },
	});

	const syncSubmitButton = (): void => {
		submitBtn.disabled = uploading || selectedFiles.length === 0 || !selectedRecord;
		submitBtn.setText(
			uploading
				? t('upload.uploadingBtn')
				: t('upload.uploadBtn', { count: selectedFiles.length }),
		);
	};

	const renderChips = (): void => {
		chipsHost.empty();
		chipsHost.toggleClass('is-hidden', selectedFiles.length === 0);
		if (selectedFiles.length === 0) {
			syncSubmitButton();
			return;
		}

		const head = chipsHost.createDiv({ cls: 'fl-file-chips-head' });
		head.createSpan({
			cls: 'fl-file-chips-count bc-mono',
			text: t('upload.selectedFiles', { count: selectedFiles.length }),
		});
		const clearBtn = head.createEl('button', {
			cls: 'bc-btn bc-btn-ghost fl-file-clear-btn',
			attr: { type: 'button' },
			text: t('upload.clearAll'),
		});
		clearBtn.addEventListener('click', () => {
			revokeAllPreviews();
			selectedFiles.length = 0;
			renderChips();
		});

		const listEl = chipsHost.createDiv({ cls: 'fl-file-chip-list' });
		selectedFiles.forEach((file, idx) => {
			const ext = getFileExtension(file.name);
			const chip = listEl.createDiv({ cls: 'fl-file-chip' });

			const thumb = chip.createDiv({ cls: 'fl-file-chip-thumb' });
			if (isImageExt(ext)) {
				let url = previewUrls.get(file);
				if (!url) {
					url = URL.createObjectURL(file);
					previewUrls.set(file, url);
				}
				const img = thumb.createEl('img', {
					attr: { loading: 'lazy', decoding: 'async', alt: file.name },
				});
				img.setAttribute('fetchpriority', 'low');
				img.src = url;
			} else {
				ui.createIcon(thumb, 'film', 16);
			}

			const info = chip.createDiv({ cls: 'fl-file-chip-info' });
			info.createDiv({ cls: 'fl-file-chip-name', text: file.name });
			const meta = info.createDiv({ cls: 'fl-file-chip-meta bc-mono' });
			meta.createSpan({
				cls: 'fl-format-pill',
				text: (ext || 'RAW').toUpperCase(),
			});
			meta.createSpan({ text: formatFileSize(file.size) });

			const remBtn = chip.createEl('button', {
				cls: 'bc-btn bc-btn-ghost bc-btn-icon fl-file-chip-remove',
				attr: { type: 'button', 'aria-label': t('upload.removeFile'), title: t('upload.removeFile') },
			});
			ui.createIcon(remBtn, 'x', 13);
			remBtn.addEventListener('click', () => {
				revokePreview(file);
				selectedFiles.splice(idx, 1);
				renderChips();
			});
		});

		syncSubmitButton();
	};

	const addIncomingFiles = (incoming: FileList | File[]): void => {
		const arr = Array.from(incoming);
		if (arr.length === 0) return;

		let acceptedCount = 0;
		let skippedCount = 0;
		for (const file of arr) {
			const ext = getFileExtension(file.name);
			if (!isSupportedMediaExt(ext)) {
				skippedCount += 1;
				continue;
			}
			const duplicate = selectedFiles.some(
				(f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified,
			);
			if (!duplicate) {
				selectedFiles.push(file);
			}
			acceptedCount += 1;
		}

		if (acceptedCount === 0 && skippedCount > 0) {
			new Notice(t('notice.noSupportedFiles'));
			return;
		}

		if (!userOverrodeCategory && selectedFiles.length > 0) {
			const allVideos = selectedFiles.every((f) => isVideoExt(getFileExtension(f.name)));
			if (allVideos && category !== 'video') {
				category = 'video';
				renderCategorySegmented();
			}
		}

		renderChips();
	};

	dropzone.addEventListener('click', (e) => {
		if (e.target === browseBtn || browseBtn.contains(e.target as Node)) return;
		fileInput.click();
	});
	browseBtn.addEventListener('click', () => fileInput.click());

	fileInput.addEventListener('change', () => {
		if (fileInput.files && fileInput.files.length > 0) {
			addIncomingFiles(fileInput.files);
		}
		fileInput.value = '';
	});

	dropzone.addEventListener('dragenter', (e) => {
		e.preventDefault();
		dropzone.addClass('is-dragover');
	});
	dropzone.addEventListener('dragover', (e) => {
		e.preventDefault();
		dropzone.addClass('is-dragover');
	});
	dropzone.addEventListener('dragleave', (e) => {
		if (e.relatedTarget && dropzone.contains(e.relatedTarget as Node)) return;
		dropzone.removeClass('is-dragover');
	});
	dropzone.addEventListener('drop', (e) => {
		e.preventDefault();
		dropzone.removeClass('is-dragover');
		if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
			addIncomingFiles(e.dataTransfer.files);
		}
	});

	submitBtn.addEventListener('click', () => {
		if (uploading) return;
		if (!selectedRecord) {
			new Notice(t('upload.recordRequired'));
			recInput.focus();
			return;
		}
		if (selectedFiles.length === 0) {
			new Notice(t('notice.noSupportedFiles'));
			return;
		}

		uploading = true;
		syncSubmitButton();

		const filesToSave = [...selectedFiles];
		const targetRec = selectedRecord;

		void index
			.addFilesFromBrowserWithStats({
				files: filesToSave,
				recordPath: targetRec.filePath,
				recordTitle: targetRec.title || targetRec.basename,
				spaceId: space.id,
				spaceName: space.name,
				category,
				caption: caption.trim(),
				spoiler,
			})
			.then(({ added, duplicates, unsupported }) => {
				if (added.length === 0 && duplicates > 0) {
					new Notice(t('notice.allDuplicates', { count: duplicates }));
				} else if (duplicates > 0) {
					new Notice(t('notice.uploadedWithDuplicates', { count: added.length, duplicates }));
				} else if (unsupported > 0) {
					new Notice(t('notice.uploadedWithSkipped', { count: added.length, skipped: unsupported }));
				} else {
					new Notice(t('notice.uploaded', { count: added.length }));
				}
				if (added.length > 0) {
					onUploaded(added);
				}
				modal.close();
			})
			.catch((err: unknown) => {
				const reason = err instanceof Error ? err.message : String(err);
				new Notice(t('notice.uploadFailed', { reason }));
				uploading = false;
				syncSubmitButton();
			});
	});

	renderChips();
}
