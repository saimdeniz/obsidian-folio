import './styles.css';
import {
	debounce,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	type App,
} from 'obsidian';
import type { FolioHost } from './addon/FolioGalleryView';
import { CurioBridge } from './core/CurioBridge';
import { FolioIndex } from './core/FolioIndex';
import { setLocale, t } from './i18n';
import {
	DEFAULT_FOLIO_SETTINGS,
	mergeFolioSettings,
	type FolioPersistedData,
	type FolioSettings,
} from './types';

/**
 * Minimal Obsidian Settings Tab redirecting into Curio's `Settings -> Addons -> Folio`.
 */
class FolioSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: FolioPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		if (this.plugin.curioBridge?.isConnected()) {
			new Setting(containerEl)
				.setName(t('app.name'))
				.setDesc(t('app.description'))
				.addButton((btn) =>
					btn
						.setButtonText(t('inspector.openGallery'))
						.setCta()
						.onClick(() => {
							this.plugin.curioBridge.openSettingsInCurio();
						}),
				);
		} else {
			new Setting(containerEl)
				.setName(t('curioRequired.title'))
				.setDesc(`${t('curioRequired.description')} ${t('curioRequired.hint')}`);
		}
	}
}

/**
 * Folio — Lossless local screenshots, video clips, and artwork galleries for Curio.
 */
export default class FolioPlugin extends Plugin implements FolioHost {
	settings: FolioSettings = { ...DEFAULT_FOLIO_SETTINGS };
	index!: FolioIndex;
	curioBridge!: CurioBridge;

	private saveDirty = false;
	private readonly debouncedSave = debounce(
		() => {
			void this.saveAll();
		},
		450,
		true,
	);

	async onload(): Promise<void> {
		const raw = (await this.loadData()) as Partial<FolioPersistedData> | null;
		this.settings = mergeFolioSettings(raw?.settings);
		setLocale(this.settings.locale || 'en');

		const initialItems = Array.isArray(raw?.items) ? raw.items : [];
		this.index = new FolioIndex(
			this.app,
			() => this.settings,
			initialItems,
			() => {
				this.scheduleSave();
			},
		);

		this.addCommand({
			id: 'open-folio',
			name: 'Open Folio Gallery',
			callback: () => {
				if (!this.curioBridge.openGallery()) {
					new Notice(t('curioRequired.description'));
				}
			},
		});

		this.addSettingTab(new FolioSettingTab(this.app, this));

		this.curioBridge = new CurioBridge(this);
		this.curioBridge.start();

		this.registerEvent(
			this.app.vault.on('create', () => {
				this.index.invalidateLocalCache();
			}),
		);

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.index.invalidateLocalCache();
				if (this.index.handleVaultRename(file, oldPath)) {
					this.notifyCurio();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				this.index.invalidateLocalCache();
				if (this.index.handleVaultDelete(file)) {
					this.notifyCurio();
				}
			}),
		);

		this.app.workspace.onLayoutReady(() => {
			if (!this.curioBridge.isConnected()) {
				this.curioBridge.start();
			}
		});
	}

	onunload(): void {
		this.curioBridge?.dispose();
		if (this.saveDirty) {
			void this.saveAll();
		}
	}

	scheduleSave(): void {
		this.saveDirty = true;
		this.debouncedSave();
	}

	async saveAll(): Promise<void> {
		this.saveDirty = false;
		const payload: FolioPersistedData = {
			schemaVersion: 1,
			settings: this.settings,
			items: this.index.serialize(),
		};
		await this.saveData(payload);
	}

	notifyCurio(): void {
		this.curioBridge?.notifyDataChanged();
	}
}
