export interface UserPreferences {
  addCleanSuffix: boolean;
}

export const PREFERENCES_STORAGE_KEY = 'cleanmeta:preferences:v1';

export const DEFAULT_PREFERENCES: UserPreferences = {
  addCleanSuffix: false,
};

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadPreferences(storage: Storage | null = getDefaultStorage()): UserPreferences {
  if (!storage) {
    return { ...DEFAULT_PREFERENCES };
  }

  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_PREFERENCES };
    }
    const parsed = JSON.parse(raw) as Partial<UserPreferences> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_PREFERENCES };
    }
    return {
      addCleanSuffix:
        typeof parsed.addCleanSuffix === 'boolean'
          ? parsed.addCleanSuffix
          : DEFAULT_PREFERENCES.addCleanSuffix,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(
  preferences: UserPreferences,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        addCleanSuffix: Boolean(preferences.addCleanSuffix),
      })
    );
  } catch {
    // Ignore quota or private-mode storage errors
  }
}
