import { Cloud, Menu, NotebookPen } from 'lucide-react';

interface HeaderProps {
    completed: number;
    total: number;
    percent: number;
    showNotesButton: boolean;
    onGoHome: () => void;
    onOpenSync: () => void;
    onOpenNotes: () => void;
    onToggleSidebar: () => void;
}

export function Header({
    completed,
    total,
    percent,
    showNotesButton,
    onGoHome,
    onOpenSync,
    onOpenNotes,
    onToggleSidebar,
}: HeaderProps) {
    return (
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-800 bg-slate-950/90 px-4 backdrop-blur lg:px-6">
            <div className="flex items-center gap-3">
                <button
                    onClick={onToggleSidebar}
                    className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 lg:hidden"
                    aria-label="Abrir menu"
                >
                    <Menu className="h-5 w-5" />
                </button>
                <button onClick={onGoHome} className="text-left">
                    <h1 className="text-sm font-bold tracking-tight text-white sm:text-base">
                        Go <span className="text-sky-400">Mastery</span>
                    </h1>
                    <p className="hidden text-xs text-slate-400 sm:block">
                        Trilha prática de Go · Do zero à produção
                    </p>
                </button>
            </div>

            <div className="flex items-center gap-2 sm:gap-3">
                <div className="hidden items-center gap-3 md:flex">
                    <p className="text-xs font-medium text-slate-300">
                        {completed}/{total} ({percent}%)
                    </p>
                    <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-800">
                        <div
                            className="h-full bg-sky-500 transition-all duration-300"
                            style={{ width: `${percent}%` }}
                        />
                    </div>
                </div>

                {showNotesButton && (
                    <button
                        onClick={onOpenNotes}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/60 hover:text-white"
                    >
                        <NotebookPen className="h-4 w-4 text-sky-400" />
                        <span className="hidden sm:inline">Anotações</span>
                    </button>
                )}

                <button
                    onClick={onOpenSync}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/60 hover:text-white"
                >
                    <Cloud className="h-4 w-4 text-sky-400" />
                    <span className="hidden sm:inline">Sync</span>
                </button>
            </div>
        </header>
    );
}
