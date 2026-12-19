import type { GistConfig, ProgressPayload } from '../types/course';

const PROGRESS_KEY = 'go_mastery_progress_v1';
const GIST_CONFIG_KEY = 'go_mastery_gist_config_v1';

export function createEmptyPayload(): ProgressPayload {
    return {
        schemaVersion: '1.0.0',
        updatedAt: new Date().toISOString(),
        progress: {},
    };
}

export function loadLocalProgress(): ProgressPayload {
    try {
        const raw = localStorage.getItem(PROGRESS_KEY);
        if (!raw) return createEmptyPayload();
        return JSON.parse(raw) as ProgressPayload;
    } catch {
        return createEmptyPayload();
    }
}

export function saveLocalProgress(payload: ProgressPayload): void {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(payload));
}

export function loadGistConfig(): GistConfig | null {
    try {
        const raw = localStorage.getItem(GIST_CONFIG_KEY);
        if (!raw) return null;
        return JSON.parse(raw) as GistConfig;
    } catch {
        return null;
    }
}

export function saveGistConfig(config: GistConfig | null): void {
    if (!config) {
        localStorage.removeItem(GIST_CONFIG_KEY);
        return;
    }
    localStorage.setItem(GIST_CONFIG_KEY, JSON.stringify(config));
}

export function exportProgressJson(payload: ProgressPayload): void {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `go-mastery-progresso-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
}
