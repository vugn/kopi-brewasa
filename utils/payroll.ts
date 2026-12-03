// Gaji karyawan = shift × tarif per shift (profiles.daily_wage) + lembur (cup × tarif per cup saat diinput).
// 1 shift = 1 hari kerja (07:00 WITA) dengan minimal satu sesi di Absensi.
// Sebelum Absensi dipakai, hari masuk masih dihitung dari transaksi yang dibuat orang itu, supaya bulan lama tetap ada gajinya.
import { supabase } from '../services/supabaseClient';
import { dayKey, dayStartISO } from './bizDay';

export interface OvertimeEntry {
    id: string;
    user_id: string;
    work_day: string;
    cups: number;
    rate_per_cup: number;
    note: string | null;
    created_at: string;
}

export interface WorkData {
    /** Hari kerja pertama yang memakai Absensi; null = Absensi belum dipakai. */
    attendanceStart: string | null;
    attendance: { user_id: string; clock_in: string }[];
    overtime: OvertimeEntry[];
}

const PAGE = 1000;

async function fetchPaged<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>) {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await build(from, from + PAGE - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return rows;
}

/** Ambil absen & lembur untuk hari kerja [fromKey, toKeyExclusive). Kalau tabel belum ada (migrasi belum jalan), hasilnya kosong. */
export async function fetchWorkData(fromKey: string, toKeyExclusive: string): Promise<WorkData> {
    try {
        const [first, attendance, overtime] = await Promise.all([
            supabase.from('attendance').select('clock_in').eq('status', 'approved').order('clock_in', { ascending: true }).limit(1),
            fetchPaged<{ user_id: string; clock_in: string }>((a, b) =>
                supabase
                    .from('attendance')
                    .select('user_id, clock_in')
                    .eq('status', 'approved')
                    .gte('clock_in', dayStartISO(fromKey))
                    .lt('clock_in', dayStartISO(toKeyExclusive))
                    .order('clock_in', { ascending: true })
                    .range(a, b),
            ),
            fetchPaged<OvertimeEntry>((a, b) =>
                supabase
                    .from('overtime_entries')
                    .select('id, user_id, work_day, cups, rate_per_cup, note, created_at')
                    .gte('work_day', fromKey)
                    .lt('work_day', toKeyExclusive)
                    .order('work_day', { ascending: true })
                    .range(a, b),
            ),
        ]);
        if (first.error) throw first.error;
        const start = first.data?.[0]?.clock_in;
        return { attendanceStart: start ? dayKey(start) : null, attendance, overtime };
    } catch {
        return { attendanceStart: null, attendance: [], overtime: [] };
    }
}

/** userId -> set hari kerja (shift). Transaksi hanya dipakai untuk hari sebelum Absensi mulai dipakai. */
export function buildShiftDays(
    work: WorkData,
    transactions: { created_by?: string | null; created_at: string }[],
): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const add = (uid: string, day: string) => out.set(uid, (out.get(uid) ?? new Set<string>()).add(day));
    work.attendance.forEach((a) => add(a.user_id, dayKey(a.clock_in)));
    transactions.forEach((t) => {
        if (!t.created_by) return;
        const day = dayKey(t.created_at);
        if (work.attendanceStart && day >= work.attendanceStart) return;
        add(t.created_by, day);
    });
    return out;
}

export const overtimePay = (e: Pick<OvertimeEntry, 'cups' | 'rate_per_cup'>) => e.cups * e.rate_per_cup;

export const rupiah = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`;
