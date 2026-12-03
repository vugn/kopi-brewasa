import React, { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, Coffee, LogIn, LogOut, Wallet } from 'lucide-react';
import { supabase } from '../../services/supabaseClient';
import { useAuth } from '../../context/AuthContext';
import { rupiah } from '../../utils/payroll';

const Step: React.FC<{ n: number; title: string; children: React.ReactNode }> = ({ n, title, children }) => (
    <li className="flex gap-3">
        <span className="shrink-0 w-7 h-7 rounded-full bg-brewasa-dark text-white text-sm font-bold flex items-center justify-center">{n}</span>
        <div className="min-w-0">
            <p className="font-semibold text-brewasa-dark">{title}</p>
            <div className="text-sm text-gray-600 mt-0.5 space-y-1">{children}</div>
        </div>
    </li>
);

const Card: React.FC<{ icon: React.ComponentType<{ className?: string }>; title: string; tone?: string; children: React.ReactNode }> = ({
    icon: Icon,
    title,
    tone = 'text-brewasa-copper',
    children,
}) => (
    <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 md:p-6 space-y-4">
        <h2 className="flex items-center gap-2 text-lg font-bold text-brewasa-dark">
            <Icon className={`w-5 h-5 ${tone}`} /> {title}
        </h2>
        {children}
    </section>
);

const AttendanceGuide: React.FC<{ onOpenAttendance: () => void }> = ({ onOpenAttendance }) => {
    const { profile } = useAuth();
    const [shiftWage, setShiftWage] = useState<number | null>(null);
    const [cupRate, setCupRate] = useState<number | null>(null);

    useEffect(() => {
        if (!profile) return;
        Promise.all([
            supabase.from('profiles').select('daily_wage').eq('id', profile.id).maybeSingle(),
            supabase.from('payroll_settings').select('overtime_rate_per_cup').eq('id', 1).maybeSingle(),
        ]).then(([p, s]) => {
            setShiftWage(p.data ? Number(p.data.daily_wage) || 0 : null);
            setCupRate(s.data ? Number(s.data.overtime_rate_per_cup) || 0 : null);
        });
    }, [profile]);

    const wageText = shiftWage ? rupiah(shiftWage) : 'tarif shift';
    const cupText = cupRate ? `${rupiah(cupRate)} per cup` : 'tarif per cup yang diatur admin';

    return (
        <div className="space-y-6 max-w-3xl">
            <div>
                <div className="flex items-center gap-2">
                    <BookOpen className="w-6 h-6 text-brewasa-dark" />
                    <h1 className="text-2xl font-bold text-brewasa-dark">Panduan Absen</h1>
                </div>
                <p className="text-sm text-gray-500 mt-1">Cara absen, input lembur, dan cara gaji dihitung. Semua dilakukan di tab Absensi.</p>
            </div>

            <Card icon={LogIn} title="Absen masuk & pulang" tone="text-green-600">
                <ol className="space-y-4">
                    <Step n={1} title="Datang, buka tab Absensi, tekan Absen Masuk">
                        <p>Jam dicatat otomatis dari server, bukan dari jam HP.</p>
                    </Step>
                    <Step n={2} title="Selesai tugas, tekan Absen Pulang">
                        <p>Tekan setiap kali kamu meninggalkan kedai, termasuk saat gantian dengan teman di tengah hari.</p>
                    </Step>
                    <Step n={3} title="Balik lagi? Absen Masuk lagi">
                        <p>
                            Jadwal Brewasa bisa terpecah. Contoh: masuk 07.00–10.40, lalu balik 14.40–16.00. Itu dua sesi, jamnya dijumlahkan jadi
                            5 jam.
                        </p>
                    </Step>
                </ol>
                <p className="text-sm bg-gray-50 rounded-lg p-3 text-gray-700">
                    Target <b>5 jam per hari</b>. Progress hari ini kelihatan di kartu Absen Saya. Hari kerja dihitung mulai jam 07.00 WITA.
                </p>
                <button
                    onClick={onOpenAttendance}
                    className="px-4 py-2 rounded-lg bg-brewasa-dark text-white text-sm font-bold hover:bg-brewasa-copper transition-colors"
                >
                    Buka tab Absensi
                </button>
            </Card>

            <Card icon={Coffee} title="Input lembur">
                <ol className="space-y-4">
                    <Step n={1} title="Hitung cup yang kamu buat saat lembur">
                        <p>Lembur dibayar per cup: {cupText}.</p>
                    </Step>
                    <Step n={2} title="Isi di bagian Input Lembur, lalu Simpan">
                        <p>Pilih harinya (hari ini, kemarin, atau 2 hari lalu) dan isi jumlah cup.</p>
                    </Step>
                    <Step n={3} title="Salah ketik? Hapus lalu isi ulang">
                        <p>Entri masih bisa kamu hapus sendiri sampai 2 hari. Lewat dari itu, minta admin.</p>
                    </Step>
                </ol>
            </Card>

            <Card icon={AlertTriangle} title="Terlambat atau lupa absen" tone="text-amber-600">
                <ol className="space-y-4">
                    <Step n={1} title="Tekan “Terlambat / lupa absen? Ajukan absen susulan”">
                        <p>Ada di kartu Absen Saya, di bawah progress hari ini.</p>
                    </Step>
                    <Step n={2} title="Isi tanggal, jam masuk, jam pulang, dan alasan">
                        <p>Alasan wajib diisi, misalnya “HP mati, lupa tekan absen masuk jam 07.00”. Maksimal 7 hari ke belakang.</p>
                    </Step>
                    <Step n={3} title="Tunggu persetujuan admin">
                        <p>
                            Statusnya <span className="font-semibold text-amber-700">menunggu admin</span>. Jam & gaji untuk sesi itu baru dihitung
                            setelah disetujui. Selama masih menunggu, pengajuan bisa kamu batalkan.
                        </p>
                    </Step>
                </ol>
                <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 text-amber-900">
                    <b>Lupa absen pulang?</b> Sesi yang terbuka lebih dari 16 jam tidak bisa kamu tutup sendiri. Kabari admin supaya jam pulangnya
                    dikoreksi. Selama sesi itu masih terbuka, kamu belum bisa absen masuk lagi.
                </p>
            </Card>

            <Card icon={Wallet} title="Cara gaji dihitung">
                <div className="rounded-xl bg-brewasa-dark text-white p-4 text-center">
                    <p className="text-sm text-white/70">Gaji</p>
                    <p className="text-lg font-bold">
                        jumlah shift × {wageText} + lembur
                    </p>
                </div>
                <ul className="space-y-2 text-sm text-gray-700">
                    <li className="flex gap-2">
                        <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                        <span><b>1 shift = 1 hari kamu absen</b>, berapa pun jumlah sesinya hari itu.</span>
                    </li>
                    <li className="flex gap-2">
                        <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                        <span>Hari tanpa absen tidak dihitung, walaupun kamu sempat melayani transaksi. Pakai absen susulan kalau lupa.</span>
                    </li>
                    <li className="flex gap-2">
                        <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                        <span>Perkiraan gaji bulan ini kelihatan di kartu Absen Saya.</span>
                    </li>
                </ul>
            </Card>

            <p className="flex items-center gap-2 text-xs text-gray-500">
                <LogOut className="w-4 h-4" /> Selalu tekan Absen Pulang sebelum logout atau meninggalkan kedai.
            </p>
        </div>
    );
};

export default AttendanceGuide;
