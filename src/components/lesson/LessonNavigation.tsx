import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { LessonMeta } from '../../types/course';

interface LessonNavigationProps {
    previousLesson: LessonMeta | null;
    nextLesson: LessonMeta | null;
    onSelectLesson: (lesson: LessonMeta) => void;
}

export function LessonNavigation({
    previousLesson,
    nextLesson,
    onSelectLesson,
}: LessonNavigationProps) {
    return (
        <nav
            aria-label="Navegação entre aulas"
            className="mt-5 grid gap-3 sm:grid-cols-2"
        >
            {previousLesson ? (
                <button
                    type="button"
                    onClick={() => onSelectLesson(previousLesson)}
                    className="group flex min-h-20 items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-left transition hover:border-sky-500/60 hover:bg-slate-900"
                >
                    <ArrowLeft className="h-5 w-5 shrink-0 text-slate-500 transition group-hover:text-sky-400" />
                    <span>
                        <span className="block text-xs font-medium text-slate-500">
                            Aula anterior
                        </span>
                        <span className="mt-1 block text-sm font-semibold text-slate-200">
                            {previousLesson.title}
                        </span>
                    </span>
                </button>
            ) : (
                <div className="hidden sm:block" />
            )}

            {nextLesson ? (
                <button
                    type="button"
                    onClick={() => onSelectLesson(nextLesson)}
                    className="group flex min-h-20 items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-left transition hover:border-sky-500/60 hover:bg-slate-900 sm:col-start-2"
                >
                    <span>
                        <span className="block text-xs font-medium text-slate-500">
                            Próxima aula
                        </span>
                        <span className="mt-1 block text-sm font-semibold text-slate-200">
                            {nextLesson.title}
                        </span>
                    </span>
                    <ArrowRight className="h-5 w-5 shrink-0 text-slate-500 transition group-hover:text-sky-400" />
                </button>
            ) : (
                <div className="hidden sm:block" />
            )}
        </nav>
    );
}
