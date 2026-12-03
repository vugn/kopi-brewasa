-- Absen susulan: karyawan yang lupa/terlambat menekan tombol absen bisa mengajukan sesi (jam masuk & pulang)
-- dengan alasan. Sesi itu berstatus 'pending' dan baru dihitung (jam & gaji) setelah disetujui admin.
-- Absen biasa lewat tombol langsung 'approved'.
begin;

alter table public.attendance add column if not exists status text not null default 'approved';
alter table public.attendance add column if not exists reason text;
alter table public.attendance add column if not exists reviewed_by uuid references public.profiles(id) on delete set null;
alter table public.attendance add column if not exists reviewed_at timestamptz;

alter table public.attendance drop constraint if exists attendance_status_check;
alter table public.attendance add constraint attendance_status_check check (status in ('pending', 'approved', 'rejected'));
alter table public.attendance drop constraint if exists attendance_reason_len;
alter table public.attendance add constraint attendance_reason_len check (reason is null or char_length(reason) <= 300);
-- Pengajuan wajib lengkap: alasan + jam pulang.
alter table public.attendance drop constraint if exists attendance_pending_complete;
alter table public.attendance add constraint attendance_pending_complete
    check (status <> 'pending' or (clock_out is not null and char_length(btrim(coalesce(reason, ''))) >= 5));

create index if not exists attendance_pending on public.attendance (created_at) where status = 'pending';

create or replace function public.attendance_request(p_clock_in timestamptz, p_clock_out timestamptz, p_reason text)
returns public.attendance
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    rec public.attendance;
begin
    if not public.is_staff() then
        raise exception 'Hanya staf yang bisa mengajukan absen.';
    end if;
    if char_length(btrim(coalesce(p_reason, ''))) < 5 then
        raise exception 'Tulis alasan terlambat absen (minimal 5 huruf).';
    end if;
    if p_clock_out is null or p_clock_out <= p_clock_in then
        raise exception 'Jam pulang harus setelah jam masuk.';
    end if;
    if p_clock_out > now() then
        raise exception 'Jam pulang tidak boleh di masa depan. Kalau masih bertugas, pakai tombol Absen Masuk.';
    end if;
    if p_clock_in < now() - interval '7 days' then
        raise exception 'Absen susulan maksimal 7 hari ke belakang. Minta admin untuk tanggal lebih lama.';
    end if;
    if exists (
        select 1 from public.attendance
         where user_id = auth.uid()
           and status <> 'rejected'
           and tstzrange(clock_in, coalesce(clock_out, now())) && tstzrange(p_clock_in, p_clock_out)
    ) then
        raise exception 'Jam itu bertabrakan dengan absen lain milikmu.';
    end if;
    insert into public.attendance (user_id, clock_in, clock_out, status, reason)
    values (auth.uid(), p_clock_in, p_clock_out, 'pending', btrim(p_reason))
    returning * into rec;
    return rec;
end;
$$;

-- Karyawan boleh membatalkan pengajuannya sendiri selama masih pending.
create or replace function public.attendance_request_cancel(p_id uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
    delete from public.attendance where id = p_id and user_id = auth.uid() and status = 'pending';
    if not found then
        raise exception 'Pengajuan tidak ditemukan atau sudah diproses admin.';
    end if;
end;
$$;

create or replace function public.attendance_review(p_id uuid, p_approve boolean)
returns public.attendance
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
    rec public.attendance;
begin
    if not public.is_admin() then
        raise exception 'Hanya admin yang bisa menyetujui absen.';
    end if;
    update public.attendance
       set status = case when p_approve then 'approved' else 'rejected' end,
           reviewed_by = auth.uid(),
           reviewed_at = now()
     where id = p_id and status = 'pending'
    returning * into rec;
    if not found then
        raise exception 'Pengajuan tidak ditemukan atau sudah diproses.';
    end if;
    return rec;
end;
$$;

revoke all on function public.attendance_request(timestamptz, timestamptz, text) from public, anon;
revoke all on function public.attendance_request_cancel(uuid) from public, anon;
revoke all on function public.attendance_review(uuid, boolean) from public, anon;
grant execute on function public.attendance_request(timestamptz, timestamptz, text) to authenticated;
grant execute on function public.attendance_request_cancel(uuid) to authenticated;
grant execute on function public.attendance_review(uuid, boolean) to authenticated;

commit;
