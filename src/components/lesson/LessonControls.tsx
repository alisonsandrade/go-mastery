import { CheckCircle2, Clock, Circle } from 'lucide-react';
import type { LessonProgress, LessonStatus } from '../../types/course';

interface LessonControlsProps {
    lessonId: string;
    progress?: LessonProgress;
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

export function LessonControls({
    lessonId,
    progress,
    onChange,
}: LessonControlsProps) {
    const status = progress?.status ?? 'not_started';

    return (
        <section className="mt-10 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="text-sm font-semibold text-white">Acompanhamento da Aula</h3>

            <div className="mt-3 flex flex-wrap gap-2">
                {STATUS_OPTIONS.map(({ value, label, icon: Icon }) => {
                    const active = status === value;
                    return (
                        <button
                            key={value}
                            onClick={() => onChange(lessonId, { status: value })}
                            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${active
                                    ? value === 'completed'
                                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                                        : value === 'in_progress'
                                            ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                                            : 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                                    : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-white'
                                }`}
                        >
                            <Icon className="h-3.5 w-3.5" />
                            {label}
                        </button>
                    );
                })}
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                    <label className="mb-1 block text-xs text-slate-400">
                        Minhas anotações
                    </label>
                    <textarea
                        rows={3}
                        value={progress?.notes ?? ''}
                        onChange={(e) => onChange(lessonId, { notes: e.target.value })}
                        placeholder="Resumo rápido, dúvidas ou comandos importantes..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 outline-none focus:border-sky-500"
                    />
                </div>
                <div>
                    <label className="mb-1 block text-xs text-slate-400">
                        Link do exercício / repositório
                    </label>
                    <input
                        type="url"
                        value={progress?.exerciseUrl ?? ''}
                        onChange={(e) => onChange(lessonId, { exerciseUrl: e.target.value })}
                        placeholder="https://github.com/..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200 outline-none focus:border-sky-500"
                    />
                </div>
            </div>
        </section>
    );
}
