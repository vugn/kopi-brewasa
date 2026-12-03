-- Gaji: per shift (1 hari hadir di Absensi = 1 shift) × profiles.daily_wage (tarif per shift, awal Rp30.000),
-- ditambah lembur per cup yang diinput karyawan sendiri. Tarif per cup disalin ke tiap entri saat diinput,
-- jadi mengubah tarif tidak mengubah lembur yang sudah tercatat.
begin;

-- Tarif shift Rp30.000 untuk karyawan yang tarifnya belum diisi.
update public.profiles set daily_wage = 30000 where role = 'karyawan' and daily_wage = 0;

create table if not exists public.payroll_settings (
    id smallint primary key default 1 check (id = 1),
    overtime_rate_per_cup integer not null default 0 check (overtime_rate_per_cup between 0 and 100000),
    updated_at timestamptz not null default now()
);
insert into public.payroll_settings (id) values (1) on conflict (id) do nothing;

alter table public.payroll_settings enable row level security;
drop policy if exists payroll_settings_staff_read on public.payroll_settings;
drop policy if exists payroll_settings_admin_upd on public.payroll_settings;
create policy payroll_settings_staff_read on public.payroll_settings for select to authenticated using (public.is_staff());
create policy payroll_settings_admin_upd  on public.payroll_settings for update to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.payroll_settings from anon;
grant select, update on public.payroll_settings to authenticated;

create table if not exists public.overtime_entries (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references public.profiles(id) on delete cascade,
    work_day date not null,
    cups integer not null check (cups between 1 and 500),
    rate_per_cup integer not null check (rate_per_cup between 0 and 100000),
    note text check (note is null or char_length(note) <= 200),
    created_at timestamptz not null default now()
);
create index if not exists overtime_entries_user_day on public.overtime_entries (user_id, work_day desc);
create index if not exists overtime_entries_day on public.overtime_entries (work_day);

alter table public.overtime_entries enable row level security;
drop policy if exists overtime_read_own on public.overtime_entries;
drop policy if exists overtime_admin_read on public.overtime_entries;
drop policy if exists overtime_admin_ins on public.overtime_entries;
drop policy if exists overtime_admin_upd on public.overtime_entries;
drop policy if exists overtime_admin_del on public.overtime_entries;
create policy overtime_read_own   on public.overtime_entries for select to authenticated using (user_id = auth.uid() and public.is_staff());
create policy overtime_admin_read on public.overtime_entries for select to authenticated using (public.is_admin());
create policy overtime_admin_ins  on public.overtime_entries for insert to authenticated with check (public.is_admin());
create policy overtime_admin_upd  on public.overtime_entries for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy overtime_admin_del  on public.overtime_entries for delete to authenticated using (public.is_admin());
revoke all on public.overtime_entries from anon;
grant select, insert, update, delete on public.overtime_entries to authenticated;

-- Hari kerja Brewasa: WITA, mulai 07:00.
create or replace function public.brewasa_business_day()
returns date
language sql stable
set search_path = public, pg_temp
as $$
    select ((now() at time zone 'Asia/Makassar') - interval '7 hours')::date;
$$;

-- Karyawan input lembur sendiri: hari ini atau 2 hari kerja sebelumnya.
create or replace function public.overtime_add(p_cups integer, p_work_day date default null, p_note text default null)
returns public.overtime_entries
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    v_day date := coalesce(p_work_day, public.brewasa_business_day());
    v_rate integer;
    rec public.overtime_entries;
begin
    if not public.is_staff() then
        raise exception 'Hanya staf yang bisa input lembur.';
    end if;
    if v_day > public.brewasa_business_day() or v_day < public.brewasa_business_day() - 2 then
        raise exception 'Lembur hanya bisa diinput untuk hari ini atau 2 hari sebelumnya. Minta admin untuk tanggal lain.';
    end if;
    select overtime_rate_per_cup into v_rate from public.payroll_settings where id = 1;
    insert into public.overtime_entries (user_id, work_day, cups, rate_per_cup, note)
    values (auth.uid(), v_day, p_cups, coalesce(v_rate, 0), nullif(btrim(p_note), ''))
    returning * into rec;
    return rec;
end;
$$;

-- Karyawan boleh menghapus entri lemburnya sendiri yang masih dalam batas input (salah ketik).
create or replace function public.overtime_delete_own(p_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
    delete from public.overtime_entries
     where id = p_id
       and user_id = auth.uid()
       and work_day >= public.brewasa_business_day() - 2;
    if not found then
        raise exception 'Entri tidak ditemukan atau sudah lewat batas hapus. Minta admin.';
    end if;
end;
$$;

revoke all on function public.brewasa_business_day() from public, anon;
revoke all on function public.overtime_add(integer, date, text) from public, anon;
revoke all on function public.overtime_delete_own(uuid) from public, anon;
grant execute on function public.brewasa_business_day() to authenticated;
grant execute on function public.overtime_add(integer, date, text) to authenticated;
grant execute on function public.overtime_delete_own(uuid) to authenticated;

commit;
