import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../../services/supabaseClient';

const resources = [
    ['finance_records', 'Arus kas', 'type, amount, payment_method, category, transaction_date', 'note'],
    ['transactions', 'Transaksi POS', 'payment_method, customer_name', 'status, order_type, notes, voucher_code, voucher_notes, discount_amount, voucher_discount_type, voucher_discount_value'],
    ['menu_items', 'Menu', 'name', 'description, price, image, tags, for_what, category, is_available, is_consignment, consignment_cost, manual_recipe'],
    ['menu_recipes', 'Resep', 'menu_item_id, ingredient_id, quantity_required', ''],
    ['ingredients', 'Bahan', 'name, unit', 'price_per_unit, min_stock, purchase_unit, conversion_ratio'],
    ['stock_logs', 'Riwayat stok', '', ''],
    ['overhead_costs', 'Biaya overhead', 'name', 'amount, type, period'],
    ['announcements', 'Pengumuman', 'message', 'is_active'],
    ['stories', 'Cerita', 'message', 'name'],
    ['admin_notes', 'Catatan admin', 'content', 'is_pinned'],
    ['location_partners', 'Mitra lokasi', 'name, percent', 'basis, min_monthly, start_date, end_date, note'],
    ['owner_shares', 'Bagi hasil pemilik', 'name, share_pct', 'sort_order'],
    ['profiles', 'Profil staf', 'id, username', 'full_name, daily_wage'],
];

type AgentKey = {
    id: string;
    label: string;
    prefix: string;
    resources: string[];
    can_write: boolean;
    expires_at: string;
    revoked_at: string | null;
};

const inputClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2';
const buttonClass = 'rounded-lg bg-brewasa-dark px-4 py-2 font-medium text-white disabled:opacity-50';
const cardClass = 'space-y-4 rounded-2xl border border-gray-200 bg-white p-4 md:p-6';

const examples = {
    'Baca menu': { resource: 'menu_items', action: 'list', limit: 20, filter: { is_available: true } },
    'Tambah transaksi': {
        resource: 'transactions', action: 'create', request_id: 'c3f3434e-30a9-45d4-8a63-63813455eeea',
        data: { customer_name: 'Pelanggan contoh', payment_method: 'CASH', status: 'COMPLETED', order_type: 'TAKE_AWAY' },
        items: [{ menu_item_id: 1, quantity: 2 }],
    },
    'Catat pengeluaran': {
        resource: 'finance_records', action: 'create', request_id: '0c810fb2-2d4a-45db-82ba-f7c8356d0b70',
        data: { type: 'EXPENSE', amount: 25000, payment_method: 'CASH', category: 'Bahan Baku', transaction_date: '2026-12-03' },
    },
    'Atur stok': {
        resource: 'ingredients', action: 'adjust_stock', id: '17a2840b-6c6b-441f-8797-bbf06f687590',
        request_id: '82590736-2a2c-435a-8971-0750c48fa491', data: { change_amount: 100, reason: 'purchase' },
    },
};

type Example = keyof typeof examples;

export default function AgentApi() {
    const [keys, setKeys] = useState<AgentKey[]>([]);
    const [label, setLabel] = useState('');
    const [scopes, setScopes] = useState<string[]>([]);
    const [canWrite, setCanWrite] = useState(false);
    const [days, setDays] = useState(30);
    const [issued, setIssued] = useState<{ id: string; secret: string } | null>(null);
    const [busy, setBusy] = useState(true);
    const [message, setMessage] = useState('');
    const [copyStatus, setCopyStatus] = useState('');
    const [example, setExample] = useState<Example>('Baca menu');
    const endpoint = `${window.location.origin}/api/agent`;
    const curl = [
        `curl -X POST '${endpoint}'`,
        "  -H 'Authorization: Bearer BREWASA_API_KEY'",
        "  -H 'Content-Type: application/json'",
        `  --data '${JSON.stringify(examples[example], null, 2)}'`,
    ].join(' \\' + '\n');

    const refresh = useCallback(async () => {
        const { data, error } = await supabase.rpc('agent_key_list');
        if (error) setMessage('Daftar API key gagal dimuat. Periksa sesi admin dan migrasi database.');
        else setKeys(data as AgentKey[]);
    }, []);

    useEffect(() => {
        void refresh().finally(() => setBusy(false));
    }, [refresh]);

    async function createKey(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setBusy(true);
        setMessage('');
        setCopyStatus('');
        try {
            const { data, error } = await supabase.rpc('agent_key_create', {
                p_label: label, p_resources: scopes, p_can_write: canWrite, p_days: days,
            });
            if (error) {
                setMessage('API key gagal dibuat. Periksa sesi, masa berlaku, dan akses data.');
                return;
            }

            setIssued({ id: data.id, secret: data.secret });
            setLabel('');
            setScopes([]);
            setCanWrite(false);
            await refresh();
        } finally {
            setBusy(false);
        }
    }

    async function revokeKey(key: AgentKey) {
        if (!window.confirm(`Cabut akses untuk “${key.label}” sekarang?`)) return;
        setBusy(true);
        setMessage('');
        try {
            const { error } = await supabase.rpc('agent_key_revoke', { p_id: key.id });
            if (error) {
                setMessage('API key gagal dicabut.');
                return;
            }
            if (issued?.id === key.id) setIssued(null);
            await refresh();
        } finally {
            setBusy(false);
        }
    }

    async function copy(value: string, success: string) {
        try {
            await navigator.clipboard.writeText(value);
            setCopyStatus(success);
        } catch {
            setCopyStatus('Gagal menyalin otomatis. Salin teks secara manual.');
        }
    }

    return (
        <div className="space-y-5">
            <h2 className="text-2xl font-bold text-brewasa-dark">API Agent</h2>
            <section className={cardClass} aria-labelledby="agent-keys">
                <h3 id="agent-keys" className="text-lg font-bold">API key</h3>
                <form className="space-y-4" onSubmit={createKey}>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <label className="grid gap-1 text-sm">Nama key
                            <input className={inputClass} maxLength={80} required value={label} onChange={(e) => setLabel(e.target.value)} />
                        </label>
                        <label className="grid gap-1 text-sm">Izin
                            <select className={inputClass} value={canWrite ? 'write' : 'read'} onChange={(e) => setCanWrite(e.target.value === 'write')}>
                                <option value="read">Baca</option>
                                <option value="write">Baca, tambah, ubah, hapus</option>
                            </select>
                        </label>
                        <label className="grid gap-1 text-sm">Masa berlaku (hari)
                            <input className={inputClass} type="number" min={1} max={90} required value={days || ''} onChange={(e) => setDays(Number(e.target.value))} />
                        </label>
                    </div>
                    <fieldset>
                        <legend className="mb-2 text-sm font-medium">Akses data</legend>
                        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                            {resources.map(([name, title]) => (
                                <label key={name} className="flex items-center gap-2 text-sm">
                                    <input type="checkbox" checked={scopes.includes(name)}
                                        onChange={(e) => setScopes(e.target.checked ? [...scopes, name] : scopes.filter((scope) => scope !== name))} />
                                    {title}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <button className={buttonClass} disabled={busy || !label.trim() || scopes.length === 0}>Buat API key</button>
                </form>
                {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
                {issued && (
                    <div className="space-y-2 rounded-lg bg-amber-50 p-3">
                        <p className="text-sm">Key ditampilkan sekali. Simpan sebagai secret di pengaturan agent.</p>
                        <code className="block break-all text-sm">{issued.secret}</code>
                        <div className="flex gap-3">
                            <button type="button" className={buttonClass} onClick={() => void copy(issued.secret, 'API key disalin.')}>Salin key</button>
                            <button type="button" className="px-2 text-sm underline" onClick={() => setIssued(null)}>Sembunyikan key</button>
                        </div>
                    </div>
                )}
                {!busy && keys.length === 0 && !message && <p className="text-sm text-gray-600">Belum ada API key.</p>}
                {keys.length > 0 && (
                    <ul className="divide-y divide-gray-200">
                        {keys.map((key) => {
                            const expired = Date.parse(key.expires_at) <= Date.now();
                            return (
                                <li key={key.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                                    <div className="min-w-0">
                                        <p className="break-words font-medium">{key.label} <code className="text-xs text-gray-600">{key.prefix}…</code></p>
                                        <p className="text-xs text-gray-600">
                                            {key.revoked_at ? 'Dicabut' : expired ? 'Kedaluwarsa' : 'Aktif'}
                                            {' · '}{key.can_write ? 'Baca dan tulis' : 'Baca'}{' · '}
                                            {new Date(key.expires_at).toLocaleString('id-ID', { timeZone: 'Asia/Makassar' })} WITA
                                        </p>
                                        <p className="break-words text-xs text-gray-600">{key.resources.join(', ')}</p>
                                    </div>
                                    {!key.revoked_at && !expired && (
                                        <button type="button" disabled={busy} className="rounded-lg border border-red-200 px-3 py-1 text-sm text-red-700 disabled:opacity-50"
                                            onClick={() => void revokeKey(key)}>Cabut</button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            <section className={cardClass} aria-labelledby="agent-docs">
                <h3 id="agent-docs" className="text-lg font-bold">Dokumentasi integrasi</h3>
                <p className="text-sm"><code>POST {endpoint}</code> dengan header <code>Authorization: Bearer &lt;API key&gt;</code> dan <code>Content-Type: application/json</code>.</p>
                <div className="flex flex-wrap items-end gap-2">
                    <label className="grid gap-1 text-sm">Contoh perintah
                        <select className={inputClass} value={example} onChange={(e) => setExample(e.target.value as Example)}>
                            {Object.keys(examples).map((name) => <option key={name}>{name}</option>)}
                        </select>
                    </label>
                    <button type="button" className={buttonClass} onClick={() => void copy(curl, 'Contoh disalin.')}>Salin contoh</button>
                </div>
                <p role="status" className="text-sm">{copyStatus}</p>
                <pre className="overflow-x-auto rounded-lg bg-brewasa-dark p-4 text-xs text-white">{curl}</pre>
                <ul className="list-disc space-y-2 pl-5 text-sm">
                    <li>Pilih <code>resource</code> dan <code>action</code>. <code>list</code> menerima <code>limit</code> (1–100, bawaan 50), <code>offset</code> (0–100000), dan <code>filter</code> untuk kecocokan nilai persis. Urutan dari data terbaru.</li>
                    <li><code>get</code>, <code>update</code>, dan <code>delete</code> memerlukan <code>id</code>. <code>create</code> dan <code>update</code> memakai objek <code>data</code>. Angka dan boolean dikirim sebagai nilai JSON.</li>
                    <li>Setiap perubahan perlu <code>request_id</code> berupa UUID baru. Saat timeout atau HTTP 503, ulangi isi dan UUID yang sama agar perubahan tidak dibuat dua kali. HTTP 409 juga bisa berarti UUID sudah dipakai dengan isi berbeda.</li>
                    <li>Respons berhasil berisi <code>{'{ "data": ... }'}</code>. HTTP 400 untuk data tidak valid, 401 untuk key tidak berlaku, 403 untuk akses di luar izin, 404 untuk data yang tidak ditemukan, dan 409 untuk konflik.</li>
                </ul>
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-gray-200">
                            <tr><th className="p-2">Resource</th><th className="p-2">Wajib saat tambah</th><th className="p-2">Field lainnya</th></tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {resources.map(([name, title, required, optional]) => (
                                <tr key={name}>
                                    <th scope="row" className="p-2 font-medium">{title}<code className="block text-xs">{name}</code></th>
                                    <td className="p-2">{required || '—'}</td>
                                    <td className="p-2">{optional || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <ul className="list-disc space-y-2 pl-5 text-sm">
                    <li>Arus kas memakai <code>INCOME</code>/<code>EXPENSE</code>, <code>CASH</code>/<code>QRIS</code>, jumlah rupiah positif, dan tanggal <code>YYYY-MM-DD</code>.</li>
                    <li>Transaksi memakai <code>CASH</code>, <code>QRIS</code>, <code>TRANSFER</code>, atau <code>OPEN_BILL</code>. Statusnya <code>PENDING</code>, <code>PROCESSING</code>, <code>COMPLETED</code>, atau <code>CANCELLED</code>. Untuk menutup open bill, kirim <code>update</code> dengan metode pembayaran dan status <code>COMPLETED</code>.</li>
                    <li><code>create</code>, <code>add_items</code> (open bill), dan <code>replace_items</code> menerima <code>items</code> di tingkat teratas. Tiap item berisi ID menu dan jumlah. Harga diambil dari menu saat permintaan diproses. <code>get</code> mengembalikan rincian item. Field diskon hanya diterima saat membuat transaksi.</li>
                    <li><code>adjust_stock</code> memerlukan ID bahan serta <code>data.change_amount</code> dalam satuan bahan, <code>reason</code> (<code>purchase</code>, <code>usage</code>, <code>waste</code>, <code>rnd</code>, <code>employee</code>, <code>other</code>, <code>adjustment</code>, <code>opname</code>) dan opsional <code>notes</code>. Riwayat stok dibuat otomatis dan hanya bisa dibaca lewat API.</li>
                    <li>Profil staf bisa ditambahkan untuk ID akun login yang sudah ada. Penghapusan lewat API hanya berlaku untuk profil karyawan. Pembuatan akun login, perubahan peran, dan pengelolaan key dilakukan di dashboard. Kolom <code>image</code> menerima URL gambar.</li>
                </ul>
            </section>
        </div>
    );
}
