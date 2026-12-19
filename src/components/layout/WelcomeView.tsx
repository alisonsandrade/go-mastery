import {
    ArrowRight,
    BookOpen,
    Cloud,
    Code2,
    NotebookPen,
    Rocket,
    ShieldCheck,
} from 'lucide-react';
import type { ModuleMeta } from '../../types/course';

interface WelcomeViewProps {
    modules: ModuleMeta[];
    completed: number;
    total: number;
    percent: number;
    onStart: () => void;
    onOpenSync: () => void;
    onSelectModuleFirstLesson: (module: ModuleMeta) => void;
}

export function WelcomeView({
    modules,
    completed,
    total,
    percent,
    onStart,
    onOpenSync,
    onSelectModuleFirstLesson,
}: WelcomeViewProps) {
    const hasProgress = completed > 0;

    return (
        <div className="mx-auto max-w-4xl space-y-10 pb-12">
            {/* Hero */}
            <section className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-950 to-sky-950/30 p-6 sm:p-10">
                <div className="inline-flex items-center gap-2 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-300">
                    <Code2 className="h-3.5 w-3.5" />
                    Go Mastery · Trilha aberta e prática
                </div>

                <h2 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                    Aprenda Go do zero até APIs prontas para produção.
                </h2>

                <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300 sm:text-base">
                    O <strong>Go Mastery</strong> é uma plataforma de estudos guiada e
                    documentação prática em português. Em vez de tutoriais rasos, cada
                    aula aprofunda arquitetura, concorrência, banco de dados e testes com
                    o objetivo final de construir uma{' '}
                    <strong>API de Finanças Pessoais</strong> completa em Go.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button
                        onClick={onStart}
                        className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-400"
                    >
                        {hasProgress ? 'Continuar estudos' : 'Começar pela Aula 1'}
                        <ArrowRight className="h-4 w-4" />
                    </button>

                    <button
                        onClick={onOpenSync}
                        className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-sky-500/60 hover:text-white"
                    >
                        <Cloud className="h-4 w-4 text-sky-400" />
                        Configurar Sync (Gist)
                    </button>
                </div>

                {hasProgress && (
                    <div className="mt-6 max-w-sm">
                        <div className="mb-1.5 flex items-center justify-between text-xs text-slate-400">
                            <span>Seu progresso atual</span>
                            <span className="font-medium text-sky-300">
                                {completed}/{total} aulas ({percent}%)
                            </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                                className="h-full bg-sky-500 transition-all duration-300"
                                style={{ width: `${percent}%` }}
                            />
                        </div>
                    </div>
                )}
            </section>

            {/* Como usar */}
            <section>
                <h3 className="text-lg font-semibold text-white">Como usar esta plataforma</h3>
                <div className="mt-4 grid gap-4 sm:grid-cols-3">
                    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                        <BookOpen className="h-5 w-5 text-sky-400" />
                        <h4 className="mt-3 text-sm font-semibold text-white">
                            1. Siga a trilha
                        </h4>
                        <p className="mt-1 text-xs leading-5 text-slate-400">
                            Use o menu lateral para navegar pelos 5 módulos. As aulas são
                            progressivas, mas você pode consultar qualquer tópico quando
                            precisar.
                        </p>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                        <NotebookPen className="h-5 w-5 text-sky-400" />
                        <h4 className="mt-3 text-sm font-semibold text-white">
                            2. Anote enquanto lê
                        </h4>
                        <p className="mt-1 text-xs leading-5 text-slate-400">
                            Abra o botão <strong>Anotações</strong> no topo para registrar
                            resumos, dúvidas e o link do seu repositório sem perder o ponto de
                            leitura.
                        </p>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                        <ShieldCheck className="h-5 w-5 text-sky-400" />
                        <h4 className="mt-3 text-sm font-semibold text-white">
                            3. Salve e sincronize
                        </h4>
                        <p className="mt-1 text-xs leading-5 text-slate-400">
                            Seu progresso fica salvo automaticamente no navegador. Para levar
                            entre dispositivos, conecte um GitHub Gist privado em{' '}
                            <strong>Sync</strong>.
                        </p>
                    </div>
                </div>
            </section>

            {/* Visão geral dos módulos */}
            <section>
                <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-white">
                        Estrutura da trilha ({modules.length} módulos · {total} aulas)
                    </h3>
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                        <Rocket className="h-3.5 w-3.5 text-sky-400" />
                        Clique em um módulo para abrir
                    </span>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {modules.map((mod, index) => (
                        <button
                            key={mod.id}
                            onClick={() => onSelectModuleFirstLesson(mod)}
                            className="group flex flex-col items-start rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-left transition hover:border-sky-500/50 hover:bg-slate-900"
                        >
                            <span className="text-[11px] font-medium uppercase tracking-wider text-sky-400">
                                Módulo {index + 1} · {mod.lessons.length} aulas
                            </span>
                            <span className="mt-1 text-sm font-semibold text-white group-hover:text-sky-300">
                                {mod.title}
                            </span>
                        </button>
                    ))}
                </div>
            </section>
        </div>
    );
}
