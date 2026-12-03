-- Absensi karyawan. Jadwal Brewasa fleksibel & terpecah (satu orang bisa masuk-pulang beberapa kali sehari),
-- jadi satu baris = satu sesi kerja. Jam per hari = jumlah durasi sesi pada hari kerja itu (07:00 WITA).
-- Karyawan hanya bisa absen lewat RPC (jam dari server); koreksi/entri manual hanya admin.
begin;

create table if not exists public.attendance (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references public.profiles(id) on delete cascade,
    clock_in timestamptz not null default now(),
    clock_out timestamptz,
    note text,
    created_at timestamptz not null default now(),
    constraint attendance_order check (clock_out is null or clock_out > clock_in),
    constraint attendance_max_len check (clock_out is null or clock_out - clock_in <= interval '16 hours'),
    constraint attendance_note_len check (note is null or char_length(note) <= 200)
);

-- Maksimal satu sesi terbuka per orang.
create unique index if not exists attendance_one_open on public.attendance (user_id) where clock_out is null;
create index if not exists attendance_user_clock_in on public.attendance (user_id, clock_in desc);
create index if not exists attendance_clock_in on public.attendance (clock_in);

alter table public.attendance enable row level security;

drop policy if exists attendance_read_own on public.attendance;
drop policy if exists attendance_admin_read on public.attendance;
drop policy if exists attendance_admin_ins on public.attendance;
drop policy if exists attendance_admin_upd on public.attendance;
drop policy if exists attendance_admin_del on public.attendance;

create policy attendance_read_own  on public.attendance for select to authenticated using (user_id = auth.uid() and public.is_staff());
create policy attendance_admin_read on public.attendance for select to authenticated using (public.is_admin());
create policy attendance_admin_ins  on public.attendance for insert to authenticated with check (public.is_admin());
create policy attendance_admin_upd  on public.attendance for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy attendance_admin_del  on public.attendance for delete to authenticated using (public.is_admin());

revoke all on public.attendance from anon;
grant select, insert, update, delete on public.attendance to authenticated;

create or replace function public.attendance_clock_in()
returns public.attendance
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    rec public.attendance;
begin
    if not public.is_staff() then
        raise exception 'Hanya staf yang bisa absen.';
    end if;
    if exists (select 1 from public.attendance where user_id = auth.uid() and clock_out is null) then
        raise exception 'Masih ada sesi yang belum diakhiri. Absen pulang dulu.';
    end if;
    insert into public.attendance (user_id) values (auth.uid()) returning * into rec;
    return rec;
end;
$$;

create or replace function public.attendance_clock_out()
returns public.attendance
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    rec public.attendance;
begin
    if not public.is_staff() then
        raise exception 'Hanya staf yang bisa absen.';
    end if;
    select * into rec from public.attendance where user_id = auth.uid() and clock_out is null for update;
    if not found then
        raise exception 'Belum absen masuk.';
    end if;
    if now() - rec.clock_in > interval '16 hours' then
        raise exception 'Sesi sudah lebih dari 16 jam (lupa absen pulang?). Minta admin mengoreksi jam pulangnya.';
    end if;
    update public.attendance set clock_out = now() where id = rec.id returning * into rec;
    return rec;
end;
$$;

revoke all on function public.attendance_clock_in() from public, anon;
revoke all on function public.attendance_clock_out() from public, anon;
grant execute on function public.attendance_clock_in() to authenticated;
grant execute on function public.attendance_clock_out() to authenticated;

commit;
