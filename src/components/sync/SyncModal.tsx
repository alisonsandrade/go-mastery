import { useRef, useState } from 'react';
import { Download, Upload, X, CloudUpload, CloudDownload } from 'lucide-react';
import type { GistConfig, ProgressPayload } from '../../types/course';
import { exportProgressJson } from '../../services/storage';

interface SyncModalProps {
    isOpen: boolean;
    payload: ProgressPayload;
    gistConfig: GistConfig | null;
    syncing: boolean;
    onClose: () => void;
    onImport: (payload: ProgressPayload) => void;
    onSaveGistConfig: (cfg: GistConfig | null) => void;
    onPushGist: (cfg?: GistConfig) => Promise<string>;
    onPullGist: (cfg?: GistConfig) => Promise<void>;
}

export function SyncModal({
    isOpen,
    payload,
    gistConfig,
    syncing,
    onClose,
    onImport,
    onSaveGistConfig,
    onPushGist,
    onPullGist,
}: SyncModalProps) {
    const fileRef = useRef<HTMLInputElement>(null);
    const [token, setToken] = useState(gistConfig?.token ?? '');
    const [gistId, setGistId] = useState(gistConfig?.gistId ?? '');
    const [filename, setFilename] = useState(
        gistConfig?.filename ?? 'go-mastery-progress.json'
    );
    const [message, setMessage] = useState<string | null>(null);

    if (!isOpen) return null;

    const currentCfg: GistConfig = {
        token: token.trim(),
        gistId: gistId.trim(),
        filename: filename.trim() || 'go-mastery-progress.json',
    };

    function updateConfig(
        field: keyof GistConfig,
        value: string
    ): void {
        if (field === 'token') setToken(value);
        if (field === 'gistId') setGistId(value);
        if (field === 'filename') setFilename(value);

        const nextConfig = {
            ...currentCfg,
            [field]: value.trim(),
        };
        if (field === 'filename' && !nextConfig.filename) {
            nextConfig.filename = 'go-mastery-progress.json';
        }

        try {
            onSaveGistConfig(nextConfig);
        } catch {
            setMessage('Não foi possível salvar as configurações neste navegador.');
        }
    }

    async function handlePush() {
        try {
            setMessage(null);
            onSaveGistConfig(currentCfg);
            const id = await onPushGist(currentCfg);
            setGistId(id);
            setMessage(`Progresso salvo no Gist (${id}).`);
        } catch (err) {
            setMessage(err instanceof Error ? err.message : 'Erro ao enviar.');
        }
    }

    async function handlePull() {
        try {
            setMessage(null);
            onSaveGistConfig(currentCfg);
            await onPullGist(currentCfg);
            setMessage('Progresso baixado do Gist com sucesso.');
        } catch (err) {
            setMessage(err instanceof Error ? err.message : 'Erro ao baixar.');
        }
    }

    function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result)) as ProgressPayload;
                onImport(parsed);
                setMessage('Backup JSON importado com sucesso.');
            } catch {
                setMessage('Arquivo JSON inválido.');
            }
        };
        reader.readAsText(file);
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-950 p-6 shadow-2xl">
                <div className="flex items-center justify-between">
                    <h2 className="text-lg font-semibold text-white">
                        Sincronização e Backup
                    </h2>
                    <button
                        onClick={onClose}
                        className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="mt-5 flex gap-2">
                    <button
                        onClick={() => exportProgressJson(payload)}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/60"
                    >
                        <Download className="h-4 w-4 text-sky-400" />
                        Exportar JSON
                    </button>
                    <button
                        onClick={() => fileRef.current?.click()}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/60"
                    >
                        <Upload className="h-4 w-4 text-sky-400" />
                        Importar JSON
                    </button>
                    <input
                        ref={fileRef}
                        type="file"
                        accept="application/json"
                        onChange={handleFileChange}
                        className="hidden"
                    />
                </div>

                <div className="mt-6 border-t border-slate-800 pt-5">
                    <h3 className="text-sm font-medium text-white">
                        GitHub Gist (Sync entre dispositivos)
                    </h3>
                    <p className="mt-1 text-xs text-slate-400">
                        Use um Personal Access Token com escopo <code>gist</code>. Fica salvo
                        apenas no seu navegador.
                    </p>

                    <div className="mt-3 space-y-3">
                        <input
                            type="password"
                            value={token}
                            onChange={(e) => updateConfig('token', e.target.value)}
                            placeholder="ghp_... (GitHub Token)"
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 outline-none focus:border-sky-500"
                        />
                        <div className="grid gap-3 sm:grid-cols-2">
                            <input
                                type="text"
                                value={gistId}
                                onChange={(e) => updateConfig('gistId', e.target.value)}
                                placeholder="Gist ID (vazio = criar novo)"
                                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 outline-none focus:border-sky-500"
                            />
                            <input
                                type="text"
                                value={filename}
                                onChange={(e) => updateConfig('filename', e.target.value)}
                                placeholder="go-mastery-progress.json"
                                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 outline-none focus:border-sky-500"
                            />
                        </div>

                        <div className="flex gap-2 pt-1">
                            <button
                                disabled={syncing || !token.trim()}
                                onClick={handlePush}
                                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                            >
                                <CloudUpload className="h-4 w-4" />
                                {syncing ? 'Sincronizando...' : 'Enviar para Gist'}
                            </button>
                            <button
                                disabled={syncing || !token.trim() || !gistId.trim()}
                                onClick={handlePull}
                                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/60 disabled:opacity-50"
                            >
                                <CloudDownload className="h-4 w-4" />
                                Baixar do Gist
                            </button>
                        </div>
                    </div>

                    {message && (
                        <p className="mt-3 rounded-lg bg-slate-900 px-3 py-2 text-xs text-sky-300">
                            {message}
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}
