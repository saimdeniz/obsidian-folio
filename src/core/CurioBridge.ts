import type FolioPlugin from '../main';
import type { CurioPublicAPI, CurioThemeSnapshot } from '../addon/curioApiTypes';
import { renderFolioGalleryView } from '../addon/FolioGalleryView';
import {
	renderFolioInspectorHeaderActions,
	renderFolioInspectorStrip,
} from '../addon/FolioInspectorStrip';
import { renderFolioSettingsPanel } from '../addon/FolioSettingsPanel';
import { setLocale, t } from '../i18n';

/**
 * Pure Curio Addon Bridge for Folio.
 * Handles both plugin load orders (Curio first or Folio first via `curio:api-ready`),
 * syncs locale with Curio's theme state, and disposes all registrations cleanly on unload.
 */
export class CurioBridge {
	private api: CurioPublicAPI | null = null;
	private disposers: (() => void)[] = [];
	private extDisposers: (() => void)[] = [];
	private currentLocale = '';
	private apiReadyListener: ((ev: Event) => void) | null = null;

	constructor(private readonly plugin: FolioPlugin) {}

	isConnected(): boolean {
		return Boolean(this.api);
	}

	openSettingsInCurio(): boolean {
		if (!this.api) return false;
		this.api.openAddonSettings('folio');
		return true;
	}

	openGallery(): boolean {
		if (!this.api) return false;
		this.api.openAddonView('folio:gallery');
		return true;
	}

	start(): void {
		// Keep listener active so toggling Curio OFF -> ON reconnects Folio automatically.
		if (!this.apiReadyListener) {
			this.apiReadyListener = (ev: Event) => {
				const detail = (ev as CustomEvent<CurioPublicAPI>).detail;
				if (detail && typeof detail.registerAddon === 'function') {
					this.connect(detail);
				}
			};
			window.addEventListener('curio:api-ready', this.apiReadyListener);
		}
		const existing = this.findCurioApi();
		if (existing) {
			this.connect(existing);
		}
	}

	dispose(): void {
		if (this.apiReadyListener) {
			window.removeEventListener('curio:api-ready', this.apiReadyListener);
			this.apiReadyListener = null;
		}
		this.disconnectCurrent();
	}

	notifyDataChanged(): void {
		this.api?.notifyDataChanged();
	}

	private clearExtensions(): void {
		for (const fn of this.extDisposers) {
			try {
				fn();
			} catch {
				// Ignore cleanup errors during reload.
			}
		}
		this.extDisposers = [];
	}

	private disconnectCurrent(): void {
		this.clearExtensions();
		for (const fn of this.disposers) {
			try {
				fn();
			} catch {
				// Ignore cleanup errors during reload.
			}
		}
		this.disposers = [];
		this.currentLocale = '';
		this.api = null;
	}

	private findCurioApi(): CurioPublicAPI | null {
		const plugins = (
			this.plugin.app as unknown as {
				plugins?: { plugins?: Record<string, { api?: CurioPublicAPI }> };
			}
		).plugins?.plugins;
		if (!plugins) return null;

		const direct = plugins['curio']?.api;
		if (direct && typeof direct.registerAddon === 'function') return direct;

		for (const inst of Object.values(plugins)) {
			if (inst?.api && typeof inst.api.registerAddon === 'function') {
				return inst.api;
			}
		}
		return null;
	}

	private connect(api: CurioPublicAPI): void {
		if (this.api === api) return;
		this.disconnectCurrent();
		this.api = api;

		const initialTheme = api.getTheme();
		if (initialTheme.locale) {
			setLocale(initialTheme.locale);
			this.plugin.settings.locale = initialTheme.locale;
			this.currentLocale = initialTheme.locale;
		}

		this.registerExtensions(api);

		this.disposers.push(
			api.onThemeChange((snap: CurioThemeSnapshot) => {
				if (snap.locale && snap.locale !== this.currentLocale) {
					this.currentLocale = snap.locale;
					this.plugin.settings.locale = snap.locale;
					setLocale(snap.locale);
					this.registerExtensions(api);
				}
			}),
		);
	}

	private registerExtensions(api: CurioPublicAPI): void {
		this.clearExtensions();

		// 1. Addon Manifest + Native Curio Settings Panel
		this.extDisposers.push(
			api.registerAddon({
				id: 'folio',
				name: t('app.name'),
				version: this.plugin.manifest.version || '1.0.0',
				description: t('app.description'),
				icon: 'image',
				defaultPinToArchiveBar: true,
				getStatusText: () => {
					const count = this.plugin.index.getAll().length;
					return count > 0 ? t('app.statusSummary', { count }) : '';
				},
				defaultMatchesSpace: () => true,
				renderSettings: (ctx) => {
					renderFolioSettingsPanel({
						container: ctx.container,
						host: this.plugin,
						ui: ctx.ui,
						spaces: ctx.spaces,
						linkedSpaceIds: ctx.linkedSpaceIds,
						mountLinkedSpaces: ctx.mountLinkedSpaces,
					});
				},
			}),
		);

		// 2. Space View — Folio Media Gallery
		this.extDisposers.push(
			api.registerSpaceView({
				id: 'folio:gallery',
				addonId: 'folio',
				addonName: t('app.name'),
				label: t('app.viewLabel'),
				icon: 'image',
				subtitle: t('app.description'),
				matchesSpace: () => true,
				getBadge: (space, records) => {
					const count = this.plugin.index.getCombinedItemsForSpace(
						space.id,
						records,
						this.plugin.settings.includeEmbeddedNoteMedia,
					).length;
					return count > 0 ? String(count) : null;
				},
				render: (ctx) => renderFolioGalleryView({ host: this.plugin, ctx }),
			}),
		);

		// 3. Side Inspector Filmstrip (slot: 'body')
		this.extDisposers.push(
			api.registerInspectorSection({
				id: 'folio:inspector-strip',
				addonId: 'folio',
				addonName: t('app.name'),
				subtitle: t('app.subtitle'),
				slot: 'body',
				matchesRecord: () => this.plugin.settings.showInspectorStrip,
				renderHeaderActions: (container, ctx) =>
					renderFolioInspectorHeaderActions(container, ctx, this.plugin),
				render: (ctx) => renderFolioInspectorStrip(ctx, this.plugin),
			}),
		);

		// 4. Virtual Read-Only Record Fields (never written to note YAML)
		this.extDisposers.push(
			api.registerRecordFields({
				id: 'folio:fields',
				addonId: 'folio',
				addonName: t('app.name'),
				fields: [
					{
						key: 'folio.mediaCount',
						type: 'number',
						label: t('kpi.totalMedia'),
					},
				],
				resolve: (record, space) => {
					const count = this.plugin.index.getCombinedItemsForRecord(
						record.filePath,
						space.id,
						this.plugin.settings.includeEmbeddedNoteMedia,
					).length;
					return { 'folio.mediaCount': count };
				},
			}),
		);
	}
}
