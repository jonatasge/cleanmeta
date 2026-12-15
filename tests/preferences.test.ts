import { describe, expect, it } from 'vitest';
import { buildCleanFileName } from '../src/core/binary-utils';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  loadPreferences,
  savePreferences,
} from '../src/services/preferences';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('buildCleanFileName', () => {
  it('keeps the original filename by default and applies overrideExt when provided', () => {
    expect(buildCleanFileName('photo.jpg')).toBe('photo.jpg');
    expect(buildCleanFileName('photo.avif', { overrideExt: 'png' })).toBe('photo.png');
    expect(buildCleanFileName('noext')).toBe('noext');
  });

  it('appends _clean suffix when addSuffix is true', () => {
    expect(buildCleanFileName('photo.jpg', { addSuffix: true })).toBe('photo_clean.jpg');
    expect(buildCleanFileName('photo.avif', { overrideExt: 'png', addSuffix: true })).toBe(
      'photo_clean.png'
    );
    expect(buildCleanFileName('noext', { addSuffix: true })).toBe('noext_clean');
  });
});

describe('preferences (localStorage)', () => {
  it('returns defaults (addCleanSuffix: false) when storage is empty or invalid', () => {
    const storage = createMemoryStorage();
    expect(loadPreferences(storage)).toEqual(DEFAULT_PREFERENCES);

    storage.setItem(PREFERENCES_STORAGE_KEY, '{invalid json');
    expect(loadPreferences(storage)).toEqual(DEFAULT_PREFERENCES);
  });

  it('persists and restores addCleanSuffix accurately', () => {
    const storage = createMemoryStorage();
    savePreferences({ addCleanSuffix: true }, storage);
    expect(loadPreferences(storage)).toEqual({ addCleanSuffix: true });

    savePreferences({ addCleanSuffix: false }, storage);
    expect(loadPreferences(storage)).toEqual({ addCleanSuffix: false });
  });
});
