import { X, CheckCircle2, Clock, Circle, Link as LinkIcon } from 'lucide-react';
import type { LessonProgress, LessonStatus } from '../../types/course';

interface NotesDrawerProps {
    isOpen: boolean;
    lessonId: string;
    lessonTitle: string;
    progress?: LessonProgress;
    onClose: () => void;
    onChange: (
        lessonId: string,
        patch: Partial<Omit<LessonProgress, 'completedAt'>>
    ) => void;
}

const STATUS_OPTIONS: { value: LessonStatus; label: string; icon: typeof Circle }[] = [
    { value: 'not_started', label: 'Não iniciada', icon: Circle },
    { value: 'in_progress', label: 'Estudando', icon: Clock },
    { value: 'completed', label: 'Concluída', icon: CheckCircle2 },
];

export function NotesDrawer({
    isOpen,
    lessonId,
    lessonTitle,
    progress,
    onClose,
    onChange,
}: NotesDrawerProps) {
    if (!isOpen) return null;

    const status = progress?.status ?? 'not_started';

    return (
        <aside className="fixed inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col border-l border-slate-800 bg-slate-950/95 shadow-2xl backdrop-blur">
            <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4">
                <div className="min-w-0">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-sky-400">
                        Caderno de Estudos
                    </p>
                    <h3 className="truncate text-sm font-semibold text-white">
                        {lessonTitle}
                    </h3>
                </div>
                <button
                    onClick={onClose}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                    aria-label="Fechar anotações"
                >
                    <X className="h-5 w-5" />
                </button>
            </div>

            <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-4">
                <div>
                    <span className="mb-2 block text-xs font-medium text-slate-400">
                        Status da aula
                    </span>
                    <div className="flex flex-wrap gap-2">
                        {STATUS_OPTIONS.map(({ value, label, icon: Icon }) => {
                            const active = status === value;
                            return (
                                <button
                                    key={value}
                                    onClick={() => onChange(lessonId, { status: value })}
                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${active
                                            ? value === 'completed'
                                                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                                                : value === 'in_progress'
                                                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                                                    : 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                                            : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
                                        }`}
                                >
                                    <Icon className="h-3.5 w-3.5" />
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="flex flex-1 flex-col">
                    <label className="mb-1.5 text-xs font-medium text-slate-400">
                        Anotações (salvas automaticamente)
                    </label>
                    <textarea
                        value={progress?.notes ?? ''}
                        onChange={(e) => onChange(lessonId, { notes: e.target.value })}
                        placeholder="Resuma conceitos, dúvidas, comandos e insights enquanto lê a aula..."
                        className="min-h-[260px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-900 p-3 text-sm leading-6 text-slate-200 outline-none focus:border-sky-500"
                    />
                </div>

                <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-400">
                        <LinkIcon className="h-3.5 w-3.5" />
                        Link do exercício / repositório
                    </label>
                    <input
                        type="url"
                        value={progress?.exerciseUrl ?? ''}
                        onChange={(e) => onChange(lessonId, { exerciseUrl: e.target.value })}
                        placeholder="https://github.com/..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 outline-none focus:border-sky-500"
                    />
                </div>
            </div>
        </aside>
    );
}
