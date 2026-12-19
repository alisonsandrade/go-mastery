import { useCallback, useMemo, useState } from 'react';
import type {
    GistConfig,
    LessonProgress,
    LessonStatus,
    ProgressPayload,
} from '../types/course';
import { ROADMAP } from '../data/roadmap';
import {
    loadGistConfig,
    loadLocalProgress,
    saveGistConfig,
    saveLocalProgress,
} from '../services/storage';
import {
    createProgressGist,
    pullProgressFromGist,
    pushProgressToGist,
} from '../services/gist';

export function useProgress() {
    const [payload, setPayload] = useState<ProgressPayload>(() =>
        loadLocalProgress()
    );
    const [gistConfig, setGistConfigState] = useState<GistConfig | null>(() =>
        loadGistConfig()
    );
    const [syncing, setSyncing] = useState(false);

    const updateLesson = useCallback(
        (
            lessonId: string,
            patch: Partial<Omit<LessonProgress, 'completedAt'>> & {
                status?: LessonStatus;
            }
        ) => {
            setPayload((prev) => {
                const current: LessonProgress = prev.progress[lessonId] ?? {
                    status: 'not_started',
                    completedAt: null,
                    notes: '',
                    exerciseUrl: '',
                };

                const nextStatus = patch.status ?? current.status;
                const completedAt =
                    nextStatus === 'completed'
                        ? current.completedAt ?? new Date().toISOString()
                        : null;

                const next: ProgressPayload = {
                    ...prev,
                    updatedAt: new Date().toISOString(),
                    progress: {
                        ...prev.progress,
                        [lessonId]: {
                            ...current,
                            ...patch,
                            status: nextStatus,
                            completedAt,
                        },
                    },
                };

                saveLocalProgress(next);
                return next;
            });
        },
        []
    );

    const replacePayload = useCallback((next: ProgressPayload) => {
        const normalized: ProgressPayload = {
            schemaVersion: next.schemaVersion || '1.0.0',
            updatedAt: next.updatedAt || new Date().toISOString(),
            progress: next.progress ?? {},
        };
        saveLocalProgress(normalized);
        setPayload(normalized);
    }, []);

    const setGistConfig = useCallback((config: GistConfig | null) => {
        saveGistConfig(config);
        setGistConfigState(config);
    }, []);

    const pushToGist = useCallback(
        async (overrideConfig?: GistConfig) => {
            const cfg = overrideConfig ?? gistConfig;
            if (!cfg?.token) throw new Error('Token do GitHub não configurado.');

            setSyncing(true);
            try {
                if (!cfg.gistId) {
                    const newId = await createProgressGist(
                        { token: cfg.token, filename: cfg.filename },
                        payload
                    );
                    const updatedCfg = { ...cfg, gistId: newId };
                    setGistConfig(updatedCfg);
                    return newId;
                }
                await pushProgressToGist(cfg, payload);
                return cfg.gistId;
            } finally {
                setSyncing(false);
            }
        },
        [gistConfig, payload, setGistConfig]
    );

    const pullFromGist = useCallback(
        async (overrideConfig?: GistConfig) => {
            const cfg = overrideConfig ?? gistConfig;
            if (!cfg?.token || !cfg?.gistId) {
                throw new Error('Token e Gist ID são obrigatórios para baixar.');
            }

            setSyncing(true);
            try {
                const remote = await pullProgressFromGist(cfg);
                replacePayload(remote);
            } finally {
                setSyncing(false);
            }
        },
        [gistConfig, replacePayload]
    );

    const stats = useMemo(() => {
        const allLessons = ROADMAP.flatMap((m) => m.lessons);
        const total = allLessons.length;
        const completed = allLessons.filter(
            (l) => payload.progress[l.id]?.status === 'completed'
        ).length;
        const percent = total > 0 ? Math.round((completed / total) * 100) : 0;

        return { total, completed, percent };
    }, [payload]);

    return {
        payload,
        stats,
        gistConfig,
        syncing,
        updateLesson,
        replacePayload,
        setGistConfig,
        pushToGist,
        pullFromGist,
    };
}
