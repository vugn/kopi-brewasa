import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Clock, Coffee, LogIn, LogOut, Pencil, Plus, Trash2, X } from 'lucide-react';
import { supabase } from '../../services/supabaseClient';
import { useAuth } from '../../context/AuthContext';
import { dayKey, dayStartISO, formatDay, monthStartKey, shiftDay, todayKey } from '../../utils/bizDay';
import { type OvertimeEntry, overtimePay, rupiah } from '../../utils/payroll';

// Shift Brewasa fleksibel & bisa terpecah; yang pasti tiap karyawan 5 jam per hari.
const TARGET_MINUTES = 5 * 60;
const WITA = 'Asia/Makassar';

interface Session {
    id: string;
    user_id: string;
    clock_in: string;
    clock_out: string | null;
    note: string | null;
    /** pending = absen susulan menunggu admin; hanya approved yang dihitung jam & gaji. */
    status: 'pending' | 'approved' | 'rejected';
    reason: string | null;
}

const STATUS_LABEL: Record<Session['status'], string> = { pending: 'menunggu admin', approved: 'disetujui', rejected: 'ditolak' };

interface StaffInfo {
    id: string;
    name: string;
    role: string;
    wage: number;
}

const minutesOf = (s: Session, now: number) =>
    Math.max(0, ((s.clock_out ? new Date(s.clock_out).getTime() : now) - new Date(s.clock_in).getTime()) / 60000);

const formatDuration = (minutes: number) => {
    const m = Math.round(minutes);
    const h = Math.floor(m / 60);
    return h > 0 ? `${h}j ${m % 60}m` : `${m}m`;
};

const formatTime = (iso: string) =>
    new Date(iso).toLocaleTimeString('id-ID', { timeZone: WITA, hour: '2-digit', minute: '2-digit' });

/** ISO -> { date: 'YYYY-MM-DD', time: 'HH:MM' } dalam WITA, untuk mengisi form. */
const toWitaParts = (iso: string) => {
    const shifted = new Date(new Date(iso).getTime() + 8 * 3600000).toISOString();
    return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
};
const fromWitaParts = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`);

const nextMonthKey = (monthKey: string) => {
    const [y, m] = monthKey.split('-').map(Number);
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};

const useNow = (intervalMs = 30000) => {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(id);
    }, [intervalMs]);
    return now;
};

const ProgressBar: React.FC<{ minutes: number }> = ({ minutes }) => {
    const pct = Math.min(100, (minutes / TARGET_MINUTES) * 100);
    const done = minutes >= TARGET_MINUTES;
    return (
        <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
            <div className={`h-full rounded-full ${done ? 'bg-green-500' : 'bg-brewasa-copper'}`} style={{ width: `${pct}%` }} />
        </div>
    );
};

// ---------------------------------------------------------------------------
// Kartu absen pribadi (semua staf)
// ---------------------------------------------------------------------------
const MyAttendance: React.FC<{ userId: string; onChanged: () => void }> = ({ userId, onChanged }) => {
    const now = useNow();
    const [sessions, setSessions] = useState<Session[]>([]);
    const [overtime, setOvertime] = useState<OvertimeEntry[]>([]);
    const [shiftWage, setShiftWage] = useState(0);
    const [cupRate, setCupRate] = useState(0);
    const [cups, setCups] = useState('');
    const [otDay, setOtDay] = useState(todayKey());
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        const monthKey = monthStartKey(todayKey());
        const from = dayStartISO(monthKey);
        const [att, ot, prof, settings] = await Promise.all([
            supabase
                .from('attendance')
                .select('id, user_id, clock_in, clock_out, note, status, reason')
                .eq('user_id', userId)
                .or(`clock_in.gte.${from},clock_out.is.null`)
                .order('clock_in', { ascending: false }),
            supabase
                .from('overtime_entries')
                .select('id, user_id, work_day, cups, rate_per_cup, note, created_at')
                .eq('user_id', userId)
                .gte('work_day', monthKey)
                .order('work_day', { ascending: false }),
            supabase.from('profiles').select('daily_wage').eq('id', userId).maybeSingle(),
            supabase.from('payroll_settings').select('overtime_rate_per_cup').eq('id', 1).maybeSingle(),
        ]);
        if (att.error) setError(att.error.message);
        else setSessions((att.data as Session[]) || []);
        setOvertime((ot.data as OvertimeEntry[]) || []);
        setShiftWage(Number(prof.data?.daily_wage) || 0);
        setCupRate(Number(settings.data?.overtime_rate_per_cup) || 0);
        setLoading(false);
    }, [userId]);

    const addOvertime = async (e: React.FormEvent) => {
        e.preventDefault();
        const n = parseInt(cups, 10);
        if (!n || n < 1 || n > 500) {
            setError('Isi jumlah cup lembur 1–500.');
            return;
        }
        setBusy(true);
        setError('');
        const { error: err } = await supabase.rpc('overtime_add', { p_cups: n, p_work_day: otDay });
        if (err) setError(err.message);
        else setCups('');
        await load();
        onChanged();
        setBusy(false);
    };

    const deleteOvertime = async (entry: OvertimeEntry) => {
        if (!window.confirm(`Hapus lembur ${entry.cups} cup (${formatDay(entry.work_day, { day: 'numeric', month: 'short' })})?`)) return;
        const { error: err } = await supabase.rpc('overtime_delete_own', { p_id: entry.id });
        if (err) setError(err.message);
        await load();
        onChanged();
    };

    useEffect(() => {
        load();
    }, [load]);

    const open = sessions.find((s) => !s.clock_out);
    const today = todayKey();
    const approved = sessions.filter((s) => s.status === 'approved');
    const requests = sessions.filter((s) => s.status !== 'approved');
    const todaySessions = sessions.filter((s) => dayKey(s.clock_in) === today && s.status !== 'rejected');
    const todayMinutes = todaySessions.filter((s) => s.status === 'approved').reduce((acc, s) => acc + minutesOf(s, now), 0);
    const monthDays = new Map<string, number>();
    approved.forEach((s) => {
        const k = dayKey(s.clock_in);
        if (k >= monthStartKey(today)) monthDays.set(k, (monthDays.get(k) || 0) + minutesOf(s, now));
    });
    const monthMinutes = [...monthDays.values()].reduce((a, b) => a + b, 0);
    const monthCups = overtime.reduce((a, o) => a + o.cups, 0);
    const monthOvertimePay = overtime.reduce((a, o) => a + overtimePay(o), 0);
    const monthPay = monthDays.size * shiftWage + monthOvertimePay;
    const editableFrom = shiftDay(today, -2);
    const openTooLong = open && now - new Date(open.clock_in).getTime() > 16 * 3600000;

    const act = async (fn: 'attendance_clock_in' | 'attendance_clock_out') => {
        setBusy(true);
        setError('');
        const { error: err } = await supabase.rpc(fn);
        if (err) setError(err.message);
        await load();
        onChanged();
        setBusy(false);
    };

    // Absen susulan (terlambat/lupa menekan tombol): butuh alasan & persetujuan admin.
    const [lateOpen, setLateOpen] = useState(false);
    const [late, setLate] = useState({ date: toWitaParts(new Date().toISOString()).date, timeIn: '', timeOut: '', reason: '' });

    const submitLate = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (!late.date || !late.timeIn || !late.timeOut) {
            setError('Isi tanggal, jam masuk, dan jam pulang.');
            return;
        }
        if (late.reason.trim().length < 5) {
            setError('Tulis alasan terlambat absen (minimal 5 huruf).');
            return;
        }
        const clockIn = fromWitaParts(late.date, late.timeIn);
        let clockOut = fromWitaParts(late.date, late.timeOut);
        if (clockOut <= clockIn) clockOut = new Date(clockOut.getTime() + 24 * 3600000);
        setBusy(true);
        const { error: err } = await supabase.rpc('attendance_request', {
            p_clock_in: clockIn.toISOString(),
            p_clock_out: clockOut.toISOString(),
            p_reason: late.reason.trim(),
        });
        if (err) setError(err.message);
        else {
            setLate({ ...late, timeIn: '', timeOut: '', reason: '' });
            setLateOpen(false);
        }
        await load();
        onChanged();
        setBusy(false);
    };

    const cancelLate = async (s: Session) => {
        if (!window.confirm('Batalkan pengajuan absen susulan ini?')) return;
        const { error: err } = await supabase.rpc('attendance_request_cancel', { p_id: s.id });
        if (err) setError(err.message);
        await load();
        onChanged();
    };

    if (loading) return <div className="bg-white rounded-2xl p-6 border border-gray-100 text-sm text-gray-500">Memuat absen...</div>;

    return (
        <div className="bg-white rounded-2xl p-5 md:p-6 border border-gray-100 shadow-sm space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-gray-400">Absen Saya</p>
                    {open ? (
                        <p className="mt-1 text-lg font-bold text-green-700 flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-green-500 animate-pulse" />
                            Sedang bertugas sejak {formatTime(open.clock_in)}
                        </p>
                    ) : (
                        <p className="mt-1 text-lg font-bold text-brewasa-dark">Tidak sedang bertugas</p>
                    )}
                    <p className="text-xs text-gray-500 mt-0.5">Boleh masuk-pulang beberapa kali sehari, jamnya dijumlahkan.</p>
                </div>
                {open ? (
                    <button
                        onClick={() => act('attendance_clock_out')}
                        disabled={busy}
                        className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-50 transition-colors"
                    >
                        <LogOut className="w-5 h-5" /> {busy ? 'Memproses...' : 'Absen Pulang'}
                    </button>
                ) : (
                    <button
                        onClick={() => act('attendance_clock_in')}
                        disabled={busy}
                        className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-green-600 text-white font-bold hover:bg-green-700 disabled:opacity-50 transition-colors"
                    >
                        <LogIn className="w-5 h-5" /> {busy ? 'Memproses...' : 'Absen Masuk'}
                    </button>
                )}
            </div>

            {error && <p className="text-sm text-red-600 font-medium">{error}</p>}
            {openTooLong && (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 flex gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> Sesi ini sudah lebih dari 16 jam. Sepertinya lupa absen pulang. Minta admin mengoreksi jam pulangnya.
                </p>
            )}

            <div>
                <div className="flex justify-between text-sm mb-1.5">
                    <span className="font-semibold text-brewasa-dark">Hari ini: {formatDuration(todayMinutes)}</span>
                    <span className="text-gray-500">
                        {todayMinutes >= TARGET_MINUTES ? 'Target 5 jam tercapai' : `Kurang ${formatDuration(TARGET_MINUTES - todayMinutes)}`}
                    </span>
                </div>
                <ProgressBar minutes={todayMinutes} />
                {todaySessions.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                        {[...todaySessions].reverse().map((s) => (
                            <span
                                key={s.id}
                                className={`text-xs px-2.5 py-1 rounded-full tabular-nums ${s.status === 'pending' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'}`}
                            >
                                {formatTime(s.clock_in)} – {s.clock_out ? formatTime(s.clock_out) : 'sekarang'}
                                {s.status === 'pending' && ' · menunggu admin'}
                            </span>
                        ))}
                    </div>
                )}
            </div>

            {/* Absen susulan */}
            <div className="rounded-xl border border-dashed border-gray-300 p-4 space-y-3">
                <button type="button" onClick={() => setLateOpen((v) => !v)} className="flex items-center gap-2 text-sm font-bold text-brewasa-dark">
                    <AlertTriangle className="w-4 h-4 text-amber-600" /> Terlambat / lupa absen? Ajukan absen susulan
                </button>
                {lateOpen && (
                    <form onSubmit={submitLate} className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <label className="text-xs text-gray-600 font-medium">
                                Tanggal masuk
                                <input type="date" value={late.date} onChange={(e) => setLate({ ...late, date: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm" />
                            </label>
                            <label className="text-xs text-gray-600 font-medium">
                                Jam masuk (WITA)
                                <input type="time" value={late.timeIn} onChange={(e) => setLate({ ...late, timeIn: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm" />
                            </label>
                            <label className="text-xs text-gray-600 font-medium">
                                Jam pulang (WITA)
                                <input type="time" value={late.timeOut} onChange={(e) => setLate({ ...late, timeOut: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm" />
                            </label>
                        </div>
                        <label className="block text-xs text-gray-600 font-medium">
                            Alasan terlambat absen
                            <textarea
                                value={late.reason}
                                onChange={(e) => setLate({ ...late, reason: e.target.value })}
                                maxLength={300}
                                rows={2}
                                placeholder="cth: HP mati, lupa tekan absen masuk jam 07.00"
                                className="mt-1 w-full px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm"
                            />
                        </label>
                        <p className="text-xs text-gray-500">Maksimal 7 hari ke belakang. Jam & gaji baru dihitung setelah disetujui admin.</p>
                        <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-bold hover:bg-amber-700 disabled:opacity-50 transition-colors">
                            {busy ? 'Mengirim...' : 'Kirim Pengajuan'}
                        </button>
                    </form>
                )}
                {requests.length > 0 && (
                    <ul className="text-sm divide-y divide-gray-100">
                        {requests.map((s) => (
                            <li key={s.id} className="py-2 flex items-start justify-between gap-2">
                                <span>
                                    {formatDay(dayKey(s.clock_in), { weekday: 'short', day: 'numeric', month: 'short' })} · {formatTime(s.clock_in)} – {s.clock_out ? formatTime(s.clock_out) : '?'}
                                    <span className={`ml-2 text-xs font-bold ${s.status === 'pending' ? 'text-amber-700' : 'text-red-600'}`}>{STATUS_LABEL[s.status]}</span>
                                    {s.reason && <span className="block text-xs text-gray-500 italic">"{s.reason}"</span>}
                                </span>
                                {s.status === 'pending' && (
                                    <button onClick={() => cancelLate(s)} className="text-xs text-red-600 hover:underline shrink-0">Batalkan</button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-gray-100">
                <div>
                    <p className="text-xs text-gray-500">Shift bulan ini</p>
                    <p className="text-xl font-bold text-brewasa-dark tabular-nums">{monthDays.size}</p>
                </div>
                <div>
                    <p className="text-xs text-gray-500">Total jam</p>
                    <p className="text-xl font-bold text-brewasa-dark tabular-nums">{formatDuration(monthMinutes)}</p>
                </div>
                <div>
                    <p className="text-xs text-gray-500">Lembur</p>
                    <p className="text-xl font-bold text-brewasa-dark tabular-nums">{monthCups} cup</p>
                </div>
                <div>
                    <p className="text-xs text-gray-500">Perkiraan gaji</p>
                    <p className="text-xl font-bold text-green-700 tabular-nums">{rupiah(monthPay)}</p>
                </div>
            </div>
            <p className="text-xs text-gray-500 -mt-2">
                {monthDays.size} shift × {rupiah(shiftWage)} + lembur {rupiah(monthOvertimePay)}
            </p>

            {/* Lembur per cup */}
            <div className="pt-4 border-t border-gray-100 space-y-3">
                <div className="flex items-center gap-2">
                    <Coffee className="w-4 h-4 text-brewasa-copper" />
                    <p className="font-bold text-brewasa-dark text-sm">Input Lembur</p>
                    <span className="text-xs text-gray-500">{cupRate > 0 ? `${rupiah(cupRate)} per cup` : 'Tarif per cup belum diatur admin'}</span>
                </div>
                <form onSubmit={addOvertime} className="flex flex-wrap gap-2">
                    <select value={otDay} onChange={(e) => setOtDay(e.target.value)} className="px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm">
                        {[0, -1, -2].map((n) => {
                            const k = shiftDay(today, n);
                            return (
                                <option key={k} value={k}>
                                    {n === 0 ? 'Hari ini' : n === -1 ? 'Kemarin' : formatDay(k, { weekday: 'long', day: 'numeric', month: 'short' })}
                                </option>
                            );
                        })}
                    </select>
                    <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={500}
                        value={cups}
                        onChange={(e) => setCups(e.target.value)}
                        placeholder="Jumlah cup"
                        className="w-32 px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm"
                    />
                    <button type="submit" disabled={busy || !cups} className="px-4 py-2 rounded-lg bg-brewasa-dark text-white text-sm font-bold hover:bg-brewasa-copper disabled:opacity-50 transition-colors">
                        Simpan
                    </button>
                </form>
                {overtime.length > 0 && (
                    <ul className="text-sm divide-y divide-gray-100 border border-gray-100 rounded-lg">
                        {overtime.map((o) => (
                            <li key={o.id} className="flex items-center justify-between px-3 py-2">
                                <span>
                                    {formatDay(o.work_day, { weekday: 'short', day: 'numeric', month: 'short' })} · <b>{o.cups} cup</b>
                                    <span className="text-gray-500"> · {rupiah(overtimePay(o))}</span>
                                </span>
                                {o.work_day >= editableFrom && (
                                    <button onClick={() => deleteOvertime(o)} className="p-1.5 rounded hover:bg-red-50 text-red-500" aria-label="Hapus lembur">
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
};

// ---------------------------------------------------------------------------
// Form tambah / koreksi sesi (admin)
// ---------------------------------------------------------------------------
interface FormState {
    id?: string;
    userId: string;
    date: string;
    timeIn: string;
    timeOut: string;
    note: string;
}

const SessionForm: React.FC<{
    staff: StaffInfo[];
    initial: FormState;
    onClose: () => void;
    onSaved: () => void;
}> = ({ staff, initial, onClose, onSaved }) => {
    const [form, setForm] = useState(initial);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (!form.userId || !form.date || !form.timeIn) {
            setError('Karyawan, tanggal, dan jam masuk wajib diisi.');
            return;
        }
        const clockIn = fromWitaParts(form.date, form.timeIn);
        let clockOut: Date | null = null;
        if (form.timeOut) {
            clockOut = fromWitaParts(form.date, form.timeOut);
            // Jam pulang lebih kecil dari jam masuk = lewat tengah malam.
            if (clockOut <= clockIn) clockOut = new Date(clockOut.getTime() + 24 * 3600000);
        }
        const payload = {
            user_id: form.userId,
            clock_in: clockIn.toISOString(),
            clock_out: clockOut ? clockOut.toISOString() : null,
            note: form.note.trim() || null,
        };
        setSaving(true);
        const { error: err } = form.id
            ? await supabase.from('attendance').update(payload).eq('id', form.id)
            : await supabase.from('attendance').insert(payload);
        setSaving(false);
        if (err) {
            setError(err.message.includes('attendance_one_open') ? 'Karyawan ini masih punya sesi terbuka. Isi jam pulang.' : err.message);
            return;
        }
        onSaved();
    };

    const input = 'w-full px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-brewasa-copper/40';

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
            <form onSubmit={save} onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl p-6 w-full max-w-md space-y-4 shadow-xl">
                <div className="flex items-center justify-between">
                    <h3 className="font-bold text-brewasa-dark">{form.id ? 'Koreksi Sesi' : 'Tambah Sesi Manual'}</h3>
                    <button type="button" onClick={onClose} className="p-1 text-gray-400 hover:text-gray-700" aria-label="Tutup">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <label className="block text-sm">
                    <span className="text-gray-600 font-medium">Karyawan</span>
                    <select className={input} value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })} disabled={!!form.id}>
                        <option value="">Pilih...</option>
                        {staff.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                    </select>
                </label>
                <label className="block text-sm">
                    <span className="text-gray-600 font-medium">Tanggal masuk</span>
                    <input type="date" className={input} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                </label>
                <div className="grid grid-cols-2 gap-3">
                    <label className="block text-sm">
                        <span className="text-gray-600 font-medium">Jam masuk (WITA)</span>
                        <input type="time" className={input} value={form.timeIn} onChange={(e) => setForm({ ...form, timeIn: e.target.value })} />
                    </label>
                    <label className="block text-sm">
                        <span className="text-gray-600 font-medium">Jam pulang (WITA)</span>
                        <input type="time" className={input} value={form.timeOut} onChange={(e) => setForm({ ...form, timeOut: e.target.value })} />
                    </label>
                </div>
                <p className="text-xs text-gray-500">Kosongkan jam pulang kalau masih bertugas. Jam pulang lebih kecil dari jam masuk dianggap lewat tengah malam.</p>
                <label className="block text-sm">
                    <span className="text-gray-600 font-medium">Catatan (opsional)</span>
                    <input type="text" maxLength={200} className={input} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="cth: lupa absen pulang" />
                </label>
                {error && <p className="text-sm text-red-600 font-medium">{error}</p>}
                <button type="submit" disabled={saving} className="w-full py-2.5 rounded-xl bg-brewasa-dark text-white font-bold hover:bg-brewasa-copper disabled:opacity-50 transition-colors">
                    {saving ? 'Menyimpan...' : 'Simpan'}
                </button>
            </form>
        </div>
    );
};

// ---------------------------------------------------------------------------
// Rekap absensi semua karyawan (admin)
// ---------------------------------------------------------------------------
const AttendanceRecap: React.FC<{ refreshKey: number; onChanged: () => void }> = ({ refreshKey, onChanged }) => {
    const now = useNow();
    const [month, setMonth] = useState(todayKey().slice(0, 7));
    const [sessions, setSessions] = useState<Session[]>([]);
    const [staff, setStaff] = useState<StaffInfo[]>([]);
    const [overtime, setOvertime] = useState<OvertimeEntry[]>([]);
    const [cupRate, setCupRate] = useState(0);
    const [selected, setSelected] = useState<string | null>(null);
    const [form, setForm] = useState<FormState | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const fromKey = `${month}-01`;
    const toKey = nextMonthKey(month);

    const load = useCallback(async () => {
        setLoading(true);
        const from = dayStartISO(fromKey);
        const to = dayStartISO(toKey);
        const [attRes, profRes, otRes, setRes] = await Promise.all([
            supabase
                .from('attendance')
                .select('id, user_id, clock_in, clock_out, note, status, reason')
                .or(`and(clock_in.gte.${from},clock_in.lt.${to}),clock_out.is.null,status.eq.pending`)
                .order('clock_in', { ascending: true }),
            supabase.from('profiles').select('id, username, full_name, role, daily_wage'),
            supabase
                .from('overtime_entries')
                .select('id, user_id, work_day, cups, rate_per_cup, note, created_at')
                .gte('work_day', fromKey)
                .lt('work_day', toKey)
                .order('work_day', { ascending: true }),
            supabase.from('payroll_settings').select('overtime_rate_per_cup').eq('id', 1).maybeSingle(),
        ]);
        if (attRes.error) setError(attRes.error.message);
        else {
            setError('');
            setSessions((attRes.data as Session[]) || []);
        }
        setOvertime((otRes.data as OvertimeEntry[]) || []);
        setCupRate(Number(setRes.data?.overtime_rate_per_cup) || 0);
        setStaff(
            (profRes.data || [])
                .map((p: any) => ({ id: p.id, name: p.full_name || p.username, role: p.role, wage: Number(p.daily_wage) || 0 }))
                .sort((a: StaffInfo, b: StaffInfo) => a.name.localeCompare(b.name)),
        );
        setLoading(false);
    }, [fromKey, toKey]);

    useEffect(() => {
        load();
    }, [load, refreshKey]);

    const inPeriod = useMemo(
        () => sessions.filter((s) => {
            const k = dayKey(s.clock_in);
            return s.status === 'approved' && k >= fromKey && k < toKey;
        }),
        [sessions, fromKey, toKey],
    );

    const openNow = sessions.filter((s) => !s.clock_out);
    const pending = sessions.filter((s) => s.status === 'pending');

    const review = async (s: Session, approve: boolean) => {
        const { error: err } = await supabase.rpc('attendance_review', { p_id: s.id, p_approve: approve });
        if (err) setError(err.message);
        await load();
        onChanged();
    };
    const nameOf = (id: string) => staff.find((s) => s.id === id)?.name || 'Tanpa nama';

    const rows = useMemo(() => {
        const byUser = new Map<string, Map<string, Session[]>>();
        inPeriod.forEach((s) => {
            const days = byUser.get(s.user_id) || new Map<string, Session[]>();
            const k = dayKey(s.clock_in);
            days.set(k, [...(days.get(k) || []), s]);
            byUser.set(s.user_id, days);
        });
        overtime.forEach((o) => !byUser.has(o.user_id) && byUser.set(o.user_id, new Map()));
        return [...byUser.entries()]
            .map(([userId, days]) => {
                const ot = overtime.filter((o) => o.user_id === userId);
                const dayKeys = new Set([...days.keys(), ...ot.map((o) => o.work_day)]);
                const perDay = [...dayKeys]
                    .map((day) => {
                        const list = days.get(day) || [];
                        return { day, list, overtime: ot.filter((o) => o.work_day === day), minutes: list.reduce((a, s) => a + minutesOf(s, now), 0) };
                    })
                    .sort((a, b) => (a.day < b.day ? 1 : -1));
                const total = perDay.reduce((a, d) => a + d.minutes, 0);
                const wage = staff.find((s) => s.id === userId)?.wage || 0;
                const cups = ot.reduce((a, o) => a + o.cups, 0);
                const otPay = ot.reduce((a, o) => a + overtimePay(o), 0);
                return {
                    userId,
                    name: nameOf(userId),
                    perDay,
                    days: days.size,
                    total,
                    short: perDay.filter((d) => d.list.length > 0 && d.minutes < TARGET_MINUTES && d.day !== todayKey()).length,
                    wage,
                    cups,
                    otPay,
                    pay: days.size * wage + otPay,
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [inPeriod, overtime, staff, now]);

    const totalPay = rows.reduce((a, r) => a + r.pay, 0);

    const saveCupRate = async (value: string) => {
        const rate = Math.min(100000, Math.max(0, parseInt(value.replace(/\D/g, ''), 10) || 0));
        if (rate === cupRate) return;
        const { error: err } = await supabase.from('payroll_settings').update({ overtime_rate_per_cup: rate, updated_at: new Date().toISOString() }).eq('id', 1);
        if (err) setError(err.message);
        else setCupRate(rate);
    };

    const editOvertime = async (o: OvertimeEntry) => {
        const input = window.prompt(`Jumlah cup lembur ${nameOf(o.user_id)} (${formatDay(o.work_day, { day: 'numeric', month: 'short' })}). Isi 0 untuk menghapus.`, String(o.cups));
        if (input === null) return;
        const n = parseInt(input, 10);
        if (Number.isNaN(n) || n < 0 || n > 500) {
            setError('Jumlah cup harus 0–500.');
            return;
        }
        const { error: err } = n === 0
            ? await supabase.from('overtime_entries').delete().eq('id', o.id)
            : await supabase.from('overtime_entries').update({ cups: n }).eq('id', o.id);
        if (err) setError(err.message);
        await load();
        onChanged();
    };

    const detail = rows.find((r) => r.userId === selected) || null;

    const remove = async (s: Session) => {
        if (!window.confirm(`Hapus sesi ${nameOf(s.user_id)} ${formatTime(s.clock_in)}${s.clock_out ? ` – ${formatTime(s.clock_out)}` : ''}? Tidak bisa dibatalkan.`)) return;
        const { error: err } = await supabase.from('attendance').delete().eq('id', s.id);
        if (err) setError(err.message);
        await load();
        onChanged();
    };

    const editForm = (s: Session): FormState => {
        const a = toWitaParts(s.clock_in);
        return { id: s.id, userId: s.user_id, date: a.date, timeIn: a.time, timeOut: s.clock_out ? toWitaParts(s.clock_out).time : '', note: s.note || '' };
    };

    return (
        <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                    <h2 className="text-xl font-bold text-brewasa-dark">Rekap Absensi</h2>
                    <p className="text-xs text-gray-500">Hari kerja mulai 07:00 WITA. Target {TARGET_MINUTES / 60} jam per hari. Gaji = shift × tarif per shift + lembur.</p>
                </div>
                <label className="text-xs text-gray-500 flex items-center gap-1.5">
                    Lembur per cup Rp
                    <input
                        key={`rate:${cupRate}`}
                        type="text"
                        inputMode="numeric"
                        defaultValue={cupRate ? cupRate.toLocaleString('id-ID') : ''}
                        placeholder="0"
                        onBlur={(e) => saveCupRate(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                        className="w-20 px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm text-gray-800 text-right"
                    />
                </label>
                <div className="flex gap-2">
                    <input
                        type="month"
                        value={month}
                        onChange={(e) => e.target.value && setMonth(e.target.value)}
                        className="px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm"
                    />
                    <button
                        onClick={() => setForm({ userId: selected || '', date: toWitaParts(new Date().toISOString()).date, timeIn: '', timeOut: '', note: '' })}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brewasa-dark text-white text-sm font-bold hover:bg-brewasa-copper transition-colors"
                    >
                        <Plus className="w-4 h-4" /> Sesi Manual
                    </button>
                </div>
            </div>

            {error && <p className="text-sm text-red-600 font-medium">{error}</p>}

            {pending.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
                    <p className="text-sm font-bold text-amber-900">Absen susulan menunggu persetujuan ({pending.length})</p>
                    <ul className="space-y-2">
                        {pending.map((s) => (
                            <li key={s.id} className="bg-white rounded-lg border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="text-sm min-w-0">
                                    <p className="font-semibold text-brewasa-dark">
                                        {nameOf(s.user_id)} · {formatDay(dayKey(s.clock_in), { weekday: 'short', day: 'numeric', month: 'short' })}
                                    </p>
                                    <p className="text-gray-700 tabular-nums">
                                        {formatTime(s.clock_in)} – {s.clock_out ? formatTime(s.clock_out) : '?'}
                                        <span className="text-gray-400"> · {formatDuration(minutesOf(s, now))}</span>
                                    </p>
                                    {s.reason && <p className="text-xs text-gray-600 italic mt-0.5">Alasan: "{s.reason}"</p>}
                                </div>
                                <div className="flex gap-2 shrink-0">
                                    <button onClick={() => review(s, false)} className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 text-sm font-bold hover:bg-red-50">
                                        Tolak
                                    </button>
                                    <button onClick={() => review(s, true)} className="px-3 py-1.5 rounded-lg bg-green-600 text-white text-sm font-bold hover:bg-green-700">
                                        Setujui
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {openNow.length > 0 && (
                <div className="bg-green-50 border border-green-200 rounded-xl p-4">
                    <p className="text-sm font-bold text-green-800 mb-2">Sedang bertugas</p>
                    <div className="flex flex-wrap gap-2">
                        {openNow.map((s) => {
                            const stale = now - new Date(s.clock_in).getTime() > 16 * 3600000;
                            return (
                                <button
                                    key={s.id}
                                    onClick={() => setForm(editForm(s))}
                                    className={`text-sm px-3 py-1.5 rounded-full border ${stale ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-green-200 text-green-800'}`}
                                    title={stale ? 'Lebih dari 16 jam, kemungkinan lupa absen pulang. Klik untuk koreksi.' : 'Klik untuk koreksi'}
                                >
                                    {nameOf(s.user_id)} · sejak {formatTime(s.clock_in)}
                                    {stale && ` (${formatDay(dayKey(s.clock_in), { day: 'numeric', month: 'short' })}, lupa pulang?)`}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {loading ? (
                <p className="text-sm text-gray-500">Memuat rekap...</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-gray-500 bg-white rounded-xl border border-gray-100 p-6 text-center">Belum ada absen di bulan ini.</p>
            ) : (
                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead className="bg-gray-50 text-gray-500">
                            <tr>
                                <th className="p-3 text-left font-semibold">Karyawan</th>
                                <th className="p-3 text-right font-semibold">Shift</th>
                                <th className="p-3 text-right font-semibold">Total Jam</th>
                                <th className="p-3 text-right font-semibold">Rata-rata/Hari</th>
                                <th className="p-3 text-right font-semibold">Hari &lt; 5 Jam</th>
                                <th className="p-3 text-right font-semibold">Lembur</th>
                                <th className="p-3 text-right font-semibold">Gaji</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => (
                                <tr
                                    key={r.userId}
                                    onClick={() => setSelected(selected === r.userId ? null : r.userId)}
                                    className={`border-t border-gray-100 cursor-pointer hover:bg-gray-50 ${selected === r.userId ? 'bg-brewasa-copper/5' : ''}`}
                                >
                                    <td className="p-3 font-semibold text-brewasa-dark">{r.name}</td>
                                    <td className="p-3 text-right tabular-nums">{r.days}</td>
                                    <td className="p-3 text-right tabular-nums">{formatDuration(r.total)}</td>
                                    <td className="p-3 text-right tabular-nums">{r.days ? formatDuration(r.total / r.days) : '–'}</td>
                                    <td className={`p-3 text-right tabular-nums ${r.short > 0 ? 'text-amber-700 font-bold' : 'text-gray-400'}`}>{r.short}</td>
                                    <td className="p-3 text-right tabular-nums">{r.cups} cup</td>
                                    <td className="p-3 text-right tabular-nums font-bold text-brewasa-dark" title={`${r.days} × ${rupiah(r.wage)} + ${rupiah(r.otPay)}`}>
                                        {rupiah(r.pay)}
                                        {r.wage === 0 && <span className="block text-[11px] font-normal text-amber-700">tarif shift 0</span>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="border-t border-gray-200 bg-gray-50">
                                <td className="p-3 font-bold text-brewasa-dark" colSpan={6}>Total gaji bulan ini</td>
                                <td className="p-3 text-right font-bold text-brewasa-dark tabular-nums">{rupiah(totalPay)}</td>
                            </tr>
                        </tfoot>
                    </table>
                    <p className="px-3 py-2 text-xs text-gray-400 border-t border-gray-100">Ketuk nama untuk melihat detail per hari dan mengoreksi sesi.</p>
                </div>
            )}

            {detail && (
                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm">
                    <div className="px-4 py-3 border-b border-gray-100">
                        <p className="font-bold text-brewasa-dark">Detail {detail.name}</p>
                        <p className="text-xs text-gray-500">
                            {detail.days} shift × {rupiah(detail.wage)} + lembur {detail.cups} cup ({rupiah(detail.otPay)}) = <b>{rupiah(detail.pay)}</b>. Tarif per shift diubah di Kinerja Karyawan.
                        </p>
                    </div>
                    <div className="divide-y divide-gray-100">
                        {detail.perDay.map((d) => (
                            <div key={d.day} className="p-4 space-y-2">
                                <div className="flex justify-between items-center text-sm">
                                    <span className="font-semibold text-brewasa-dark">{formatDay(d.day, { weekday: 'long', day: 'numeric', month: 'short' })}</span>
                                    <span className={`tabular-nums font-bold ${d.minutes >= TARGET_MINUTES ? 'text-green-700' : 'text-amber-700'}`}>
                                        {d.list.length > 0 ? formatDuration(d.minutes) : 'tidak absen'}
                                    </span>
                                </div>
                                {d.list.length > 0 && <ProgressBar minutes={d.minutes} />}
                                {d.overtime.map((o) => (
                                    <div key={o.id} className="flex items-center justify-between text-sm text-brewasa-dark bg-amber-50 rounded-lg px-2 py-1">
                                        <span className="flex items-center gap-1.5">
                                            <Coffee className="w-3.5 h-3.5 text-brewasa-copper" /> Lembur {o.cups} cup × {rupiah(o.rate_per_cup)} = {rupiah(overtimePay(o))}
                                        </span>
                                        <button onClick={() => editOvertime(o)} className="p-1.5 rounded hover:bg-amber-100 text-gray-500" aria-label="Ubah lembur">
                                            <Pencil className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                                <div className="space-y-1">
                                    {d.list.map((s) => (
                                        <div key={s.id} className="flex items-center justify-between text-sm text-gray-700">
                                            <span className="tabular-nums">
                                                {formatTime(s.clock_in)} – {s.clock_out ? formatTime(s.clock_out) : <span className="text-green-700 font-semibold">sekarang</span>}
                                                <span className="text-gray-400"> · {formatDuration(minutesOf(s, now))}</span>
                                                {s.note && <span className="text-gray-500 italic"> · {s.note}</span>}
                                            </span>
                                            <span className="flex gap-1">
                                                <button onClick={() => setForm(editForm(s))} className="p-1.5 rounded hover:bg-gray-100 text-gray-500" aria-label="Koreksi sesi">
                                                    <Pencil className="w-4 h-4" />
                                                </button>
                                                <button onClick={() => remove(s)} className="p-1.5 rounded hover:bg-red-50 text-red-500" aria-label="Hapus sesi">
                                                    <Trash2 className="w-4 h-4" />
                                                </button>
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {form && (
                <SessionForm
                    staff={staff}
                    initial={form}
                    onClose={() => setForm(null)}
                    onSaved={() => {
                        setForm(null);
                        load();
                        onChanged();
                    }}
                />
            )}
        </div>
    );
};

const Attendance: React.FC = () => {
    const { profile, isAdmin } = useAuth();
    const [refreshKey, setRefreshKey] = useState(0);
    const bump = useCallback(() => setRefreshKey((k) => k + 1), []);

    if (!profile) return null;

    return (
        <div className="space-y-8">
            <div className="flex items-center gap-2">
                <Clock className="w-6 h-6 text-brewasa-dark" />
                <h1 className="text-2xl font-bold text-brewasa-dark">Absensi</h1>
            </div>
            {/* key: koreksi admin pada sesi sendiri ikut menyegarkan kartu pribadi */}
            <MyAttendance key={`me-${refreshKey}`} userId={profile.id} onChanged={isAdmin ? bump : () => {}} />
            {isAdmin && <AttendanceRecap refreshKey={refreshKey} onChanged={bump} />}
        </div>
    );
};

export default Attendance;
