# Supabase migrations

Urutan (jalankan di SQL Editor, atau `supabase db push` kalau CLI sudah di-link):

1. `20260101000000_baseline.sql` — snapshot skema produksi. **Jangan dijalankan di produksi** (sudah ada); tandai applied:
   `supabase migration repair --status applied 20260101000000`. Dipakai untuk membangun database baru/lokal.
2. `20261125000100_harden_rls.sql` — kunci RLS: akses ditentukan baris di `profiles` (admin/karyawan), bukan `true` / email hardcode.
3. `20261125000200_integrity_and_rpc.sql` — constraint, `create_sale`, `add_items_to_bill`, `edit_transaction_items`, `increment_likes`, `top_spenders`, trigger audit.
4. `20261125000300_storage_menu_images.sql` — bucket `menu-images` hanya admin yang bisa menulis. Kalau gagal karena kepemilikan `storage.objects`, jalankan lewat dashboard Storage > Policies.

Berkas lama di `/migrations` adalah SQL ad-hoc sebelum folder ini; sudah tercermin di baseline.

## Urutan deploy yang aman
Migration 2-3 dulu (kompatibel dengan klien lama), baru deploy kode yang memanggil RPC baru
(`create_sale`, `add_items_to_bill`, `edit_transaction_items`, `top_spenders`).

## Server env (Vercel)
`GEMINI_API_KEY` (tanpa awalan `VITE_`) dipakai `api/barista.ts`. Jangan taruh kunci di variabel `VITE_*` — itu ikut ke browser.

## Absensi

Terapkan `20261203000200_attendance.sql` sebelum deploy kode yang membuka tab **Operasional → Absensi**.
Satu baris `attendance` = satu sesi kerja (masuk–pulang); staf bisa beberapa sesi per hari, jam dijumlahkan
per hari kerja (07:00 WITA) dan dibandingkan target 5 jam. Staf absen lewat RPC `attendance_clock_in` /
`attendance_clock_out` (jam dari server); tambah/koreksi/hapus sesi hanya admin.

Lalu `20261203000300_payroll_overtime.sql`: gaji = shift (hari ada absen) × `profiles.daily_wage`
(tarif per shift; karyawan yang masih 0 diisi Rp30.000) + lembur per cup. Karyawan input lembur sendiri lewat
RPC `overtime_add` (hari ini s.d. 2 hari lalu); tarif per cup di `payroll_settings` diatur admin di tab Absensi
dan disalin ke tiap entri. Hari sebelum absen pertama masih dihitung dari transaksi.

Lalu `20261203000400_attendance_late_request.sql`: absen susulan. Karyawan yang terlambat/lupa absen mengajukan
jam masuk–pulang + alasan lewat RPC `attendance_request` (maks. 7 hari ke belakang); statusnya `pending` dan baru
dihitung jam & gaji setelah admin menyetujui (`attendance_review`) di tab Absensi.

## API Agent

Terapkan migrasi `20261203000100_agent_api.sql` setelah migrasi yang lebih lama, lalu
deploy web ke Vercel. Fungsi `/api/agent` memakai `VITE_SUPABASE_URL` dan
`VITE_SUPABASE_ANON_KEY` yang sudah digunakan aplikasi. Tidak perlu service-role key.

Setelah deploy, admin dapat membuka **Konten & Pengaturan → API Agent** untuk
membuat key, memilih izin, mencabut key, dan menyalin contoh integrasi. Untuk cek
awal, buat key dengan izin baca menu dan jalankan contoh **Baca menu**.

Akun login dan peran staf dikelola lewat sesi admin. Mutasi API memerlukan
`request_id` UUID untuk menghindari perubahan ganda saat permintaan diulang.
Pemilik key yang kehilangan peran admin akan kehilangan akses key-nya.
