import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github-dark.css';

interface MarkdownViewerProps {
    mdPath: string;
}

export function MarkdownViewer({ mdPath }: MarkdownViewerProps) {
    const [content, setContent] = useState<string>('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);

        const url = `${import.meta.env.BASE_URL}content/${mdPath}`;

        fetch(url)
            .then(async (res) => {
                const contentType = res.headers.get('content-type') || '';
                const text = await res.text();

                if (!res.ok || contentType.includes('text/html') || text.trimStart().toLowerCase().startsWith('<!doctype html')) {
                    throw new Error('Conteúdo desta aula ainda não foi adicionado.');
                }

                return text;
            })
            .then((text) => {
                if (!cancelled) setContent(text);
            })
            .catch((err: Error) => {
                if (!cancelled) setError(err.message);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });


        return () => {
            cancelled = true;
        };
    }, [mdPath]);

    if (loading) {
        return (
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-6 text-sm text-slate-400">
                Carregando aula...
            </div>
        );
    }

    if (error) {
        return (
            <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-6">
                <p className="font-medium text-slate-200">{error}</p>
                <p className="mt-1 text-sm text-slate-400">
                    Crie o arquivo em{' '}
                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                        public/content/{mdPath}
                    </code>{' '}
                    para visualizar aqui.
                </p>
            </div>
        );
    }

    return (
        <article className="space-y-4 leading-7 text-slate-300 [&_code]:rounded [&_code]:bg-slate-800/80 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[0.88em] [&_code]:text-sky-200 [&_h1]:mt-2 [&_h1]:text-3xl [&_h1]:font-bold [&_h1]:text-white [&_h2]:mt-8 [&_h2]:border-b [&_h2]:border-slate-800 [&_h2]:pb-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_h3]:mt-6 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-sky-300 [&_li]:ml-5 [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-slate-800 [&_pre]:bg-slate-950 [&_pre]:p-4 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-inherit [&_strong]:text-white [&_ul]:list-disc [&_ul]:space-y-1.5">
            <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
                {content}
            </ReactMarkdown>
        </article>
    );
}
