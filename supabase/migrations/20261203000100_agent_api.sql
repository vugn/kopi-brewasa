begin;

create schema brewasa_agent;
revoke all on schema brewasa_agent from public, anon, authenticated;

create table brewasa_agent.keys (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null references public.profiles(id) on delete cascade,
    label text not null,
    token_hash bytea unique not null,
    prefix text not null,
    resources text[] not null,
    can_write boolean not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    revoked_at timestamptz
);

create table brewasa_agent.mutations (
    key_id uuid not null references brewasa_agent.keys(id) on delete cascade,
    request_id uuid not null,
    request_hash bytea not null,
    result jsonb,
    created_at timestamptz not null default now(),
    primary key (key_id, request_id)
);

-- Record the ingredients actually deducted so changing a recipe cannot change a later reversal.
create table brewasa_agent.stock_snapshots (
    item_id uuid primary key references public.transaction_items(id) on delete cascade,
    deductions jsonb not null
);

create or replace function public.process_transaction_stock(transaction_uuid uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
    item record;
    deduction record;
    snapshot jsonb;
begin
    if coalesce(auth.role(), '') <> 'service_role' and not public.is_staff() then
        raise exception 'Tidak punya akses.' using errcode = '42501';
    end if;

    perform 1 from public.transactions where id = transaction_uuid for update;
    for item in
        select * from public.transaction_items
        where transaction_id = transaction_uuid and not stock_deducted order by id for update
    loop
        select coalesce(jsonb_object_agg(ingredient_id, amount), '{}') into snapshot
        from (
            select ingredient_id, sum(quantity_required * item.quantity) as amount
            from public.menu_recipes
            where menu_item_id = item.menu_item_id and ingredient_id is not null
            group by ingredient_id
        ) amounts;

        insert into brewasa_agent.stock_snapshots (item_id, deductions) values (item.id, snapshot);
        for deduction in select key::uuid as ingredient_id, value::numeric as amount
                         from jsonb_each_text(snapshot) order by key
        loop
            update public.ingredients set current_stock = coalesce(current_stock, 0) - deduction.amount
            where id = deduction.ingredient_id;
            if found then
                insert into public.stock_logs (ingredient_id, change_amount, reason, notes)
                values (deduction.ingredient_id, -deduction.amount, 'sale', 'Sold via POS: ' || item.item_name);
            end if;
        end loop;
        update public.transaction_items set stock_deducted = true where id = item.id;
    end loop;
end;
$$;

create or replace function public._restore_stock(p_transaction uuid, p_note text)
returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
    item record;
    deduction record;
    snapshot jsonb;
begin
    for item in
        select * from public.transaction_items where transaction_id = p_transaction and stock_deducted order by id
    loop
        select deductions into snapshot from brewasa_agent.stock_snapshots where item_id = item.id;
        for deduction in
            select key::uuid as ingredient_id, value::numeric as amount from jsonb_each_text(snapshot)
            union all
            select ingredient_id, quantity_required * item.quantity from public.menu_recipes
            where menu_item_id = item.menu_item_id and ingredient_id is not null and snapshot is null
            order by ingredient_id
        loop
            update public.ingredients set current_stock = coalesce(current_stock, 0) + deduction.amount
            where id = deduction.ingredient_id;
            if found then
                insert into public.stock_logs (ingredient_id, change_amount, reason, notes)
                values (deduction.ingredient_id, deduction.amount, 'void', p_note || ': ' || item.item_name);
            end if;
        end loop;
    end loop;
end;
$$;

create or replace function public.delete_transaction_with_restore(transaction_uuid uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    if not public.is_admin() then
        raise exception 'Hanya admin yang dapat menghapus transaksi.' using errcode = '42501';
    end if;
    perform 1 from public.transactions where id = transaction_uuid for update;
    if found then
        perform public._restore_stock(transaction_uuid, 'Transaction deleted');
        delete from public.transactions where id = transaction_uuid;
    end if;
end;
$$;

create function brewasa_agent.resources()
returns table (name text, id_type text, writable text[], required text[], actions text[])
language sql immutable
set search_path = pg_catalog, pg_temp
as $$
    values
    ('finance_records','uuid','{type,amount,payment_method,category,note,transaction_date}'::text[],
        '{type,amount,payment_method,category,transaction_date}'::text[],'{list,get,create,update,delete}'::text[]),
    ('transactions','uuid','{payment_method,status,order_type,customer_name,notes,voucher_code,voucher_notes}',
        '{}','{list,get,create,update,delete,add_items,replace_items}'),
    ('menu_items','bigint','{name,description,price,image,tags,for_what,category,is_available,is_consignment,consignment_cost,manual_recipe}',
        '{name}','{list,get,create,update,delete}'),
    ('menu_recipes','uuid','{menu_item_id,ingredient_id,quantity_required}',
        '{menu_item_id,ingredient_id,quantity_required}','{list,get,create,update,delete}'),
    ('ingredients','uuid','{name,unit,price_per_unit,min_stock,purchase_unit,conversion_ratio}',
        '{name,unit}','{list,get,create,update,delete,adjust_stock}'),
    ('stock_logs','uuid','{}','{}','{list,get}'),
    ('overhead_costs','uuid','{name,amount,type,period}','{name}','{list,get,create,update,delete}'),
    ('announcements','bigint','{message,is_active}','{message}','{list,get,create,update,delete}'),
    ('stories','bigint','{name,message}','{message}','{list,get,create,update,delete}'),
    ('admin_notes','uuid','{content,is_pinned}','{content}','{list,get,create,update,delete}'),
    ('location_partners','uuid','{name,basis,percent,min_monthly,start_date,end_date,note}',
        '{name,percent}','{list,get,create,update,delete}'),
    ('owner_shares','uuid','{name,share_pct,sort_order}','{name,share_pct}','{list,get,create,update,delete}'),
    ('profiles','uuid','{full_name,daily_wage}','{id,username}','{list,get,create,update,delete}');
$$;

create function public.agent_key_create(p_label text, p_resources text[], p_can_write boolean, p_days integer)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
    secret text := 'brw_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    issued brewasa_agent.keys;
begin
    perform 1 from public.profiles where id = auth.uid() and role = 'admin' for share;
    if not found then
        raise sqlstate 'PT403' using message = 'admin_required';
    end if;
    if coalesce(char_length(btrim(p_label)), 0) not between 1 and 80
       or coalesce(cardinality(p_resources), 0) not between 1 and 13
       or p_can_write is null or p_days is null or p_days not between 1 and 90
       or exists (select 1 from unnest(p_resources) r(name)
                  where not exists (select 1 from brewasa_agent.resources() s where s.name = r.name)) then
        raise sqlstate '22023' using message = 'invalid_key_settings';
    end if;
    insert into brewasa_agent.keys (owner_id, label, token_hash, prefix, resources, can_write, expires_at)
    values (auth.uid(), btrim(p_label), sha256(convert_to(secret, 'UTF8')), left(secret, 12),
            p_resources, p_can_write, now() + make_interval(days => p_days))
    returning * into issued;

    return to_jsonb(issued) - 'token_hash' - 'owner_id' || jsonb_build_object('secret', secret);
end;
$$;

create function public.agent_key_list()
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    if not public.is_admin() then
        raise sqlstate 'PT403' using message = 'admin_required';
    end if;
    return (select coalesce(jsonb_agg(to_jsonb(k) - 'token_hash' - 'owner_id' order by k.created_at desc), '[]')
            from brewasa_agent.keys k);
end;
$$;

create function public.agent_key_revoke(p_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    if not public.is_admin() then
        raise sqlstate 'PT403' using message = 'admin_required';
    end if;
    update brewasa_agent.keys set revoked_at = now() where id = p_id and revoked_at is null;
end;
$$;

create function brewasa_agent.revoke_demoted_keys()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
    update brewasa_agent.keys set revoked_at = now() where owner_id = old.id and revoked_at is null;
    return new;
end;
$$;

create trigger brewasa_agent_revoke_demoted_keys
after update of role on public.profiles for each row
when (old.role = 'admin' and new.role <> 'admin')
execute function brewasa_agent.revoke_demoted_keys();

create function brewasa_agent.sale_items(items jsonb, include_unavailable boolean)
returns jsonb
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
    item jsonb;
    menu public.menu_items;
    result jsonb := '[]';
begin
    if jsonb_typeof(items) is distinct from 'array' then
        raise sqlstate '22023' using message = 'items_must_be_an_array';
    end if;
    if jsonb_array_length(items) not between 1 and 100 then
        raise sqlstate '22023' using message = 'items_must_contain_1_to_100_entries';
    end if;
    for item in select value from jsonb_array_elements(items) loop
        if jsonb_typeof(item) is distinct from 'object'
           or not (item ?& array['menu_item_id', 'quantity'])
           or item - 'menu_item_id' - 'quantity' <> '{}' then
            raise sqlstate '22023' using message = 'items_require_menu_item_id_and_quantity';
        end if;
        select * into menu from public.menu_items
        where id = (item ->> 'menu_item_id')::bigint and (include_unavailable or is_available);
        if not found then
            raise sqlstate 'PT404' using message = 'menu_item_not_found_or_unavailable';
        end if;
        result := result || jsonb_build_array(item || jsonb_build_object(
            'item_name', menu.name,
            'price', regexp_replace(replace(lower(menu.price), 'k', '000'), '[^0-9]', '', 'g')::numeric,
            'is_consignment', menu.is_consignment, 'consignment_cost', menu.consignment_cost
        ));
    end loop;
    return result;
end;
$$;

create function brewasa_agent.apply(p_command jsonb, actor uuid)
returns jsonb
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
    resource text := p_command ->> 'resource';
    operation text := p_command ->> 'action';
    row_id text := p_command ->> 'id';
    fields jsonb := coalesce(p_command -> 'data', '{}');
    filters jsonb := coalesce(p_command -> 'filter', '{}');
    spec record;
    result jsonb;
    cols text;
    vals text;
    assignments text;
    sale_id uuid;
    page_size integer;
    page_offset integer;
    stock_change numeric;
    stock_reason text;
begin
    select * into spec from brewasa_agent.resources() where name = resource;
    if not found or not coalesce(operation = any(spec.actions), false) then
        raise sqlstate '22023' using message = 'unsupported_resource_or_action';
    end if;
    if jsonb_typeof(fields) <> 'object' or jsonb_typeof(filters) <> 'object'
       or (operation in ('list', 'create') and row_id is not null)
       or (operation not in ('list', 'create') and row_id is null)
       or (operation <> 'list' and p_command ?| array['filter', 'limit', 'offset'])
       or (operation in ('list', 'get', 'delete', 'add_items', 'replace_items') and fields <> '{}')
       or (p_command ? 'items' and (resource <> 'transactions' or operation not in ('create','add_items','replace_items'))) then
        raise sqlstate '22023' using message = 'invalid_command';
    end if;

    if operation = 'list' then
        page_size := coalesce((p_command ->> 'limit')::integer, 50);
        page_offset := coalesce((p_command ->> 'offset')::integer, 0);
        if page_size not between 1 and 100 or page_offset not between 0 and 100000
           or exists (select 1 from jsonb_object_keys(filters) as f(key)
                      where not (f.key = any(spec.writable || array['id', 'created_at'] ||
                          case resource when 'stock_logs' then array['ingredient_id', 'reason']
                              when 'profiles' then array['role','username'] else array[]::text[] end))) then
            raise sqlstate '22023' using message = 'invalid_list_filter_or_pagination';
        end if;
        execute format('select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc nulls last, t.id desc), ''[]'')
                        from (select * from public.%I s where to_jsonb(s) @> $1
                              order by s.created_at desc nulls last, s.id desc limit $2 offset $3) t', resource)
            into result using filters, page_size, page_offset;
        return result;
    end if;

    if operation = 'get' then
        execute format('select to_jsonb(t) from public.%I t where id = $1::%s', resource, spec.id_type)
            into result using row_id;
        if result is null then
            raise sqlstate 'PT404' using message = 'record_not_found';
        end if;
        if resource = 'transactions' then
            result := result || jsonb_build_object('items',
                (select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]')
                 from public.transaction_items i where i.transaction_id = row_id::uuid));
        end if;
        return result;
    end if;

    if operation = 'adjust_stock' then
        stock_change := (fields ->> 'change_amount')::numeric;
        stock_reason := fields ->> 'reason';
        if fields - 'change_amount' - 'reason' - 'notes' <> '{}'
           or stock_change is null or stock_change = 0 or abs(stock_change) > 1000000000
           or stock_reason is null or stock_reason not in ('purchase','usage','waste','rnd','employee','other','adjustment','opname')
           or (stock_reason = 'purchase' and stock_change < 0)
           or (stock_reason in ('usage','waste','rnd','employee','other') and stock_change > 0) then
            raise sqlstate '22023' using message = 'invalid_stock_adjustment';
        end if;
        update public.ingredients i set current_stock = coalesce(i.current_stock, 0) + stock_change
        where id = row_id::uuid returning to_jsonb(i) into result;
        if result is null then
            raise sqlstate 'PT404' using message = 'record_not_found';
        end if;
        insert into public.stock_logs (ingredient_id, change_amount, reason, notes)
        values (row_id::uuid, stock_change, stock_reason, fields ->> 'notes');
        return result;
    end if;

    if resource = 'transactions' then
        -- Existing POS RPCs check Supabase identity and use it for cashier attribution.
        perform set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', actor::text, true);
        perform set_config('request.jwt.claim.role', 'authenticated', true);

        if operation = 'create' then
            if fields - spec.writable - 'discount_amount' - 'voucher_discount_type' - 'voucher_discount_value' <> '{}'
               or coalesce(btrim(fields ->> 'customer_name'), '') = ''
               or (fields ->> 'payment_method' = 'OPEN_BILL'
                   and coalesce(fields ->> 'status', 'PENDING') <> 'PENDING') then
                raise sqlstate '22023' using message = 'invalid_sale_fields';
            end if;
            sale_id := public.create_sale(fields, brewasa_agent.sale_items(p_command -> 'items', false));
            perform public.process_transaction_stock(sale_id);
        elsif operation in ('add_items', 'replace_items', 'delete') then
            select id into sale_id from public.transactions where id = row_id::uuid for update;
            if not found then
                raise sqlstate 'PT404' using message = 'record_not_found';
            end if;
            if operation = 'delete' then
                perform public.delete_transaction_with_restore(sale_id);
                return jsonb_build_object('id', sale_id, 'deleted', true);
            elsif operation = 'add_items' then
                perform public.add_items_to_bill(sale_id, brewasa_agent.sale_items(p_command -> 'items', false));
            else
                perform public.edit_transaction_items(sale_id, brewasa_agent.sale_items(p_command -> 'items', true));
            end if;
            perform public.process_transaction_stock(sale_id);
        end if;

        if sale_id is not null then
            return brewasa_agent.apply(jsonb_build_object('resource', resource, 'action', 'get', 'id', sale_id), actor);
        end if;

        perform 1 from public.transactions where id = row_id::uuid for update;
        if not found then
            raise sqlstate 'PT404' using message = 'record_not_found';
        end if;
        if (fields ? 'status' and fields ->> 'status' is null)
           or exists (select 1 from public.transactions t where t.id = row_id::uuid
                      and coalesce(fields ->> 'payment_method', t.payment_method) = 'OPEN_BILL'
                      and coalesce(fields ->> 'status', t.status) not in ('PENDING', 'CANCELLED')) then
            raise sqlstate '22023' using message = 'invalid_open_bill_status';
        end if;
    end if;

    if resource = 'profiles' and operation = 'create' then
        if not (fields ?& spec.required) or fields - spec.required - spec.writable <> '{}'
           or coalesce(char_length(btrim(fields ->> 'username')), 0) not between 1 and 80 then
            raise sqlstate '22023' using message = 'invalid_profile_fields';
        end if;
        insert into public.profiles as p (id, username, role, full_name, daily_wage)
        values ((fields ->> 'id')::uuid, btrim(fields ->> 'username'), 'karyawan',
            fields ->> 'full_name', coalesce((fields ->> 'daily_wage')::integer, 0))
        returning to_jsonb(p) into result;
        return result;
    end if;

    if resource = 'profiles' and operation = 'delete' then
        delete from public.profiles p where p.id = row_id::uuid and p.role = 'karyawan'
        returning jsonb_build_object('id', p.id, 'deleted', true) into result;
    elsif operation = 'delete' then
        execute format('delete from public.%I where id = $1::%s returning jsonb_build_object(''id'', id, ''deleted'', true)',
                       resource, spec.id_type) into result using row_id;
    else
        if fields = '{}' or exists (select 1 from jsonb_object_keys(fields) as f(key) where not (f.key = any(spec.writable)))
           or (operation = 'create' and not (fields ?& spec.required)) then
            raise sqlstate '22023' using message = 'invalid_or_missing_fields';
        end if;
        if resource in ('transactions', 'finance_records', 'admin_notes') and operation = 'update' then
            fields := fields || jsonb_build_object('updated_at', now());
        end if;

        select string_agg(format('%I', key), ', ' order by key),
               string_agg(format('v.%I', key), ', ' order by key),
               string_agg(format('%1$I = v.%1$I', key), ', ' order by key)
        into cols, vals, assignments
        from jsonb_object_keys(fields) as f(key);

        if operation = 'create' then
            execute format('insert into public.%1$I as t (%2$s)
                           select %3$s from jsonb_populate_record(null::public.%1$I, $1) v
                           returning to_jsonb(t)', resource, cols, vals) into result using fields;
        else
            execute format('update public.%1$I t set %2$s
                           from jsonb_populate_record(null::public.%1$I, $1) v
                           where t.id = $2::%3$s returning to_jsonb(t)', resource, assignments, spec.id_type)
                into result using fields, row_id;
        end if;
    end if;

    if result is null then
        raise sqlstate 'PT404' using message = 'record_not_found';
    end if;
    return result;
end;
$$;

create function public.agent_api_v1(p_command jsonb)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
    secret text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-brewasa-key';
    key_row brewasa_agent.keys;
    existing brewasa_agent.mutations;
    mutation_id uuid;
    command_hash bytea;
    mutation_result jsonb;
    is_read boolean := coalesce(p_command ->> 'action' in ('get', 'list'), false);
begin
    if secret is null or secret !~ '^brw_[a-f0-9]{64}$' then
        raise sqlstate 'PT401' using message = 'invalid_api_key';
    end if;
    -- Lock the profile before the key, in the same order as role changes.
    select k.* into key_row from brewasa_agent.keys k
    join public.profiles p on p.id = k.owner_id
    where k.token_hash = sha256(convert_to(secret, 'UTF8')) and p.role = 'admin'
    for share of p;
    if found then
        select * into key_row from brewasa_agent.keys
        where id = key_row.id and revoked_at is null and expires_at > clock_timestamp() for share;
    end if;
    if not found then
        raise sqlstate 'PT401' using message = 'invalid_api_key';
    end if;

    if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text) > 65536
       or p_command - array['resource', 'action', 'id', 'data', 'items', 'limit', 'offset', 'filter', 'request_id'] <> '{}' then
        raise sqlstate '22023' using message = 'invalid_command';
    end if;
    if not coalesce(p_command ->> 'resource' = any(key_row.resources), false) or (not is_read and not key_row.can_write) then
        raise sqlstate 'PT403' using message = 'key_scope_denied';
    end if;

    if is_read then
        return brewasa_agent.apply(p_command, key_row.owner_id);
    end if;

    mutation_id := (p_command ->> 'request_id')::uuid;
    if mutation_id is null then
        raise sqlstate '22023' using message = 'request_id_required';
    end if;
    command_hash := sha256(convert_to((p_command - 'request_id')::text, 'UTF8'));

    insert into brewasa_agent.mutations (key_id, request_id, request_hash)
    values (key_row.id, mutation_id, command_hash) on conflict do nothing;
    if not found then
        select m.* into existing from brewasa_agent.mutations m
        where m.key_id = key_row.id and m.request_id = mutation_id;
        if existing.request_hash <> command_hash then
            raise sqlstate 'PT409' using message = 'request_id_already_used';
        end if;
        return existing.result;
    end if;

    mutation_result := brewasa_agent.apply(p_command, key_row.owner_id);
    update brewasa_agent.mutations m set result = mutation_result
    where m.key_id = key_row.id and m.request_id = mutation_id;
    return mutation_result;
end;
$$;

revoke all on all functions in schema brewasa_agent from public, anon, authenticated;
revoke all on all tables in schema brewasa_agent from public, anon, authenticated;
alter table brewasa_agent.keys enable row level security;
alter table brewasa_agent.mutations enable row level security;
alter table brewasa_agent.stock_snapshots enable row level security;
revoke all on function public.agent_key_create(text, text[], boolean, integer),
    public.agent_key_list(), public.agent_key_revoke(uuid), public.agent_api_v1(jsonb)
    from public, anon, authenticated;
grant execute on function public.agent_key_create(text, text[], boolean, integer),
    public.agent_key_list(), public.agent_key_revoke(uuid) to authenticated;
grant execute on function public.agent_api_v1(jsonb) to anon;

commit;
