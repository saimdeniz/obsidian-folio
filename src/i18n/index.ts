import type { FolioLocaleCode } from '../types';
import { en, type I18nKey, type LocaleDictionary } from './locales/en';
import { tr } from './locales/tr';

const REGISTRY: Record<FolioLocaleCode, LocaleDictionary> = { en, tr };
let currentLocale: FolioLocaleCode = 'en';

export function setLocale(code: FolioLocaleCode): void {
	currentLocale = REGISTRY[code] ? code : 'en';
}

export function getLocale(): FolioLocaleCode {
	return currentLocale;
}

export function t(key: I18nKey, params?: Record<string, string | number>): string {
	const dict = REGISTRY[currentLocale] ?? en;
	let out = dict[key] ?? en[key] ?? key;
	if (params) {
		for (const [k, v] of Object.entries(params)) {
			out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
		}
	}
	return out;
}

export type { I18nKey, LocaleDictionary };
