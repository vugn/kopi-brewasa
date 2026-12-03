const MAX_BODY_BYTES = 65536;

function json(body: unknown, status: number) {
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readCommand(request: Request): Promise<unknown> {
    const reader = request.body?.getReader();
    if (!reader) throw new SyntaxError();

    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let content = '';

    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
            await reader.cancel();
            throw new RangeError();
        }
        content += decoder.decode(value, { stream: true });
    }
    return JSON.parse(content + decoder.decode());
}

function databaseError(error: { code?: string; message?: string }) {
    if (error.code === 'PT401') return json({ error: 'invalid_api_key' }, 401);
    if (error.code === 'PT403') return json({ error: 'key_scope_denied' }, 403);
    if (error.code === 'PT404' || error.code === 'P0002') {
        return json({ error: error.code === 'PT404' ? error.message : 'record_not_found_or_bill_closed' }, 404);
    }
    if (error.code === 'PT409') return json({ error: 'request_id_already_used' }, 409);
    if (error.code === '23503' || error.code === '23505') return json({ error: 'record_conflict' }, 409);
    if (error.code === '40001' || error.code === '40P01') return json({ error: 'retry_request' }, 503);
    if (error.code?.startsWith('22') || error.code?.startsWith('23')) {
        const validation = error.message && /^[a-z0-9_]+$/.test(error.message) ? error.message : 'invalid_data';
        return json({ error: validation }, 400);
    }
    return json({ error: 'database_unavailable' }, 503);
}

export async function POST(request: Request): Promise<Response> {
    const auth = request.headers.get('authorization') ?? '';
    const token = /^Bearer (brw_[a-f0-9]{64})$/i.exec(auth)?.[1];
    if (!token) return json({ error: 'invalid_api_key' }, 401);

    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json({ error: 'expected_application_json' }, 415);
    }

    let command: unknown;
    try {
        command = await readCommand(request);
    } catch (error) {
        return error instanceof RangeError
            ? json({ error: 'request_too_large' }, 413)
            : json({ error: 'invalid_json' }, 400);
    }
    if (!command || typeof command !== 'object' || Array.isArray(command)) {
        return json({ error: 'invalid_command' }, 400);
    }

    const url = process.env.VITE_SUPABASE_URL;
    const key = process.env.VITE_SUPABASE_ANON_KEY;
    if (!url || !key) return json({ error: 'database_unavailable' }, 503);

    try {
        const headers: Record<string, string> = {
            'content-type': 'application/json',
            apikey: key,
            'x-brewasa-key': token,
        };
        if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;

        const response = await fetch(new URL('/rest/v1/rpc/agent_api_v1', url), {
            method: 'POST',
            headers,
            body: JSON.stringify({ p_command: command }),
            signal: AbortSignal.timeout(12000),
        });
        const result = await response.json();
        return response.ok ? json({ data: result }, 200) : databaseError(result ?? {});
    } catch {
        return json({ error: 'database_unavailable' }, 503);
    }
}
