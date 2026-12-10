-- Run this script in Supabase Dashboard > SQL Editor.
-- Never run DDL from frontend code and never expose a private Supabase secret.

create table if not exists public.farm_records (
  id text primary key,
  user_id text not null,
  source_type text not null check (source_type in ('product', 'market')),
  product_id text,
  product_name text,
  sale_date date,
  quantity numeric(12, 2),
  unit text,
  income numeric(12, 2),
  total_price numeric(12, 2),
  created_at timestamptz not null default now()
);

-- Existing installations must add this column before using the new ownership checks.
alter table public.farm_records add column if not exists user_id text;

alter table public.farm_records enable row level security;

create index if not exists farm_records_user_id_idx on public.farm_records (user_id);

revoke all on table public.farm_records from anon;
revoke all on table public.farm_records from authenticated;

drop policy if exists "farm_records_owner_access" on public.farm_records;
create policy "farm_records_owner_access"
on public.farm_records
for all
to authenticated
using (user_id = auth.uid()::text)
with check (user_id = auth.uid()::text);

grant select, insert, update, delete on public.farm_records to authenticated;
