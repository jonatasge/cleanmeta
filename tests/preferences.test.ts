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
  it('mantém o nome original por padrão e aplica overrideExt quando fornecido', () => {
    expect(buildCleanFileName('foto.jpg')).toBe('foto.jpg');
    expect(buildCleanFileName('foto.avif', { overrideExt: 'png' })).toBe('foto.png');
    expect(buildCleanFileName('semext')).toBe('semext');
  });

  it('adiciona sufixo _clean quando addSuffix é true', () => {
    expect(buildCleanFileName('foto.jpg', { addSuffix: true })).toBe('foto_clean.jpg');
    expect(buildCleanFileName('foto.avif', { overrideExt: 'png', addSuffix: true })).toBe(
      'foto_clean.png'
    );
    expect(buildCleanFileName('semext', { addSuffix: true })).toBe('semext_clean');
  });
});

describe('preferences (localStorage)', () => {
  it('retorna padrão (addCleanSuffix: false) quando storage está vazio ou inválido', () => {
    const storage = createMemoryStorage();
    expect(loadPreferences(storage)).toEqual(DEFAULT_PREFERENCES);

    storage.setItem(PREFERENCES_STORAGE_KEY, '{invalid json');
    expect(loadPreferences(storage)).toEqual(DEFAULT_PREFERENCES);
  });

  it('salva e restaura addCleanSuffix corretamente', () => {
    const storage = createMemoryStorage();
    savePreferences({ addCleanSuffix: true }, storage);
    expect(loadPreferences(storage)).toEqual({ addCleanSuffix: true });

    savePreferences({ addCleanSuffix: false }, storage);
    expect(loadPreferences(storage)).toEqual({ addCleanSuffix: false });
  });
});
