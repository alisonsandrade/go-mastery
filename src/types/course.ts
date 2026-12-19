export type LessonStatus = 'not_started' | 'in_progress' | 'completed';

export interface LessonMeta {
    id: string;           // ex: "01-fundamentos/01-ambiente-e-tooling"
    title: string;
    description: string;
    mdPath: string;       // caminho relativo dentro de /content/
    estimatedMinutes: number;
}

export interface ModuleMeta {
    id: string;
    order: number;
    title: string;
    summary: string;
    lessons: LessonMeta[];
}

export interface LessonProgress {
    status: LessonStatus;
    completedAt: string | null;
    notes: string;
    exerciseUrl: string;
}

export interface ProgressPayload {
    schemaVersion: string;
    updatedAt: string;
    progress: Record<string, LessonProgress>;
}

export interface GistConfig {
    token: string;
    gistId: string;
    filename: string;
}
