import type { GistConfig, ProgressPayload } from '../types/course';

const GIST_API_URL = 'https://api.github.com/gists';

export async function createProgressGist(
    config: Pick<GistConfig, 'token' | 'filename'>,
    payload: ProgressPayload
): Promise<string> {
    const response = await fetch(GIST_API_URL, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${config.token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            description: 'Progresso de estudos - Go Mastery',
            public: false,
            files: {
                [config.filename]: {
                    content: JSON.stringify(payload, null, 2),
                },
            },
        }),
    });

    if (!response.ok) {
        throw new Error(`Erro ao criar Gist: ${response.status}`);
    }

    const data = await response.json();
    return data.id;
}

export async function pushProgressToGist(
    config: GistConfig,
    payload: ProgressPayload
): Promise<void> {
    const response = await fetch(`${GIST_API_URL}/${config.gistId}`, {
        method: 'PATCH',
        headers: {
            Authorization: `Bearer ${config.token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            files: {
                [config.filename]: {
                    content: JSON.stringify(payload, null, 2),
                },
            },
        }),
    });

    if (!response.ok) {
        throw new Error(`Erro ao atualizar Gist: ${response.status}`);
    }
}

export async function pullProgressFromGist(
    config: GistConfig
): Promise<ProgressPayload> {
    const response = await fetch(`${GIST_API_URL}/${config.gistId}`, {
        headers: {
            Authorization: `Bearer ${config.token}`,
            Accept: 'application/vnd.github+json',
        },
    });

    if (!response.ok) {
        throw new Error(`Erro ao ler Gist: ${response.status}`);
    }

    const data = await response.json();
    const file = data.files?.[config.filename];

    if (!file?.content) {
        throw new Error(`Arquivo "${config.filename}" não encontrado no Gist.`);
    }

    return JSON.parse(file.content) as ProgressPayload;
}
