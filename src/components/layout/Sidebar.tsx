import { CheckCircle2, Circle, Clock, X } from 'lucide-react';
import type { LessonMeta, LessonProgress, ModuleMeta } from '../../types/course';

interface SidebarProps {
    modules: ModuleMeta[];
    activeLessonId: string;
    progressMap: Record<string, LessonProgress>;
    isOpen: boolean;
    onClose: () => void;
    onSelectLesson: (lesson: LessonMeta) => void;
}

export function Sidebar({
    modules,
    activeLessonId,
    progressMap,
    isOpen,
    onClose,
    onSelectLesson,
}: SidebarProps) {
    return (
        <>
            {isOpen && (
                <div
                    className="fixed inset-0 z-30 bg-black/60 lg:hidden"
                    onClick={onClose}
                />
            )}

            <aside
                className={`fixed inset-y-0 left-0 z-40 flex w-80 flex-col border-r border-slate-800 bg-slate-950 transition-transform lg:static lg:translate-x-0 ${isOpen ? 'translate-x-0' : '-translate-x-full'
                    }`}
            >
                <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4 lg:hidden">
                    <span className="font-semibold text-white">Módulos</span>
                    <button
                        onClick={onClose}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <nav className="flex-1 space-y-6 overflow-y-auto p-4">
                    {modules.map((mod) => {
                        const done = mod.lessons.filter(
                            (l) => progressMap[l.id]?.status === 'completed'
                        ).length;

                        return (
                            <div key={mod.id}>
                                <div className="mb-2 flex items-center justify-between px-2">
                                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                                        Módulo {mod.order} · {mod.title}
                                    </h2>
                                    <span className="text-[11px] font-medium text-sky-400">
                                        {done}/{mod.lessons.length}
                                    </span>
                                </div>

                                <ul className="space-y-1">
                                    {mod.lessons.map((lesson) => {
                                        const status =
                                            progressMap[lesson.id]?.status ?? 'not_started';
                                        const isActive = lesson.id === activeLessonId;

                                        return (
                                            <li key={lesson.id}>
                                                <button
                                                    onClick={() => {
                                                        onSelectLesson(lesson);
                                                        onClose();
                                                    }}
                                                    className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition ${isActive
                                                            ? 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30'
                                                            : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                                                        }`}
                                                >
                                                    {status === 'completed' ? (
                                                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                                                    ) : status === 'in_progress' ? (
                                                        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                                                    ) : (
                                                        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" />
                                                    )}
                                                    <span className="line-clamp-2">{lesson.title}</span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        );
                    })}
                </nav>
            </aside>
        </>
    );
}
