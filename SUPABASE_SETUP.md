# Supabase tek veri tabanı kurulumu

Bu proje artık Firebase kullanmaz. Tüm ürün satışları ve pazar yeri kayıtları tek bir Supabase tablosunda tutulur: `public.farm_records`.

Supabase Dashboard > SQL Editor bölümünde proje kökündeki [supabase-schema.sql](supabase-schema.sql) içeriğini çalıştırın:

```sql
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

alter table public.farm_records enable row level security;

revoke all on table public.farm_records from anon;
revoke all on table public.farm_records from authenticated;

create policy "farm_records_owner_access"
on public.farm_records
for all
to authenticated
using (user_id = auth.uid()::text)
with check (user_id = auth.uid()::text);

grant select, insert, update, delete on public.farm_records to authenticated;
```

Supabase bilgileri yalnızca backend `.env` dosyasında tutulmalıdır:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SECRET_KEY=server-only-key
SESSION_SECRET=long-random-server-secret
```

Backend, tarayıcı ile Supabase arasındaki tek veri erişim katmanıdır. `SUPABASE_SECRET_KEY` yalnızca server-side environment içinde tutulmalı, tarayıcıya gönderilmemeli veya `VITE_*` değişkeni olarak tanımlanmamalıdır. `SESSION_SECRET` yoksa sunucu oturum açmayı kabul etmez.

Login başarılı olduğunda backend imzalı `HttpOnly` session cookie üretir. `localStorage` yalnızca UI durumunu ve çevrimdışı yerel önbelleği etkiler; API yetkisi değildir. Supabase kullanıcılarının rolü frontend payload’ından değil, sunucunun doğruladığı `app_metadata.role` alanından okunur. Normal kullanıcılar yalnızca kendi `user_id` kayıtlarını okuyabilir ve silebilir; admin işlemleri `/api/admin/*` endpoint’lerinde ayrıca kontrol edilir.

## PostgreSQL backup ve restore

Bu proje Supabase üzerinde PostgreSQL kullanır. Backup işlemi Supabase REST API’sinden değil, PostgreSQL’in native `pg_dump` ve `pg_restore` araçlarından yapılır. PostgreSQL client araçlarının kurulu ve `pg_dump`/`pg_restore` komutlarının `PATH` içinde olması gerekir.

`.env` içinde yalnızca backend tarafında kullanılan private PostgreSQL bağlantı bilgisini tanımlayın:

```env
SUPABASE_DB_URL=postgresql://user:password@host:5432/database?sslmode=require
BACKUP_DIR=./backups/database
BACKUP_RETENTION=7
BACKUP_ENCRYPTION_KEY=64-character-hex-key-from-secret-manager
```

Backup oluşturma:

```bash
npm run db:backup
```

Script, tarih-saat içeren şifreli `.dump.enc` dosyası oluşturur. PostgreSQL dump’ı geçici olarak alınır, AES-256-GCM ile şifrelenir ve plaintext geçici dosya silinir. Sonuç önce `.dump.enc.part` olarak yazılır ve başarılı olunca atomik olarak `.dump.enc` adına taşınır. Yalnızca en yeni `BACKUP_RETENTION` kadar backup tutulur. Başarısız backup dosyaları retention işleminden önce silinir ve komut non-zero exit code ile sonlanır. `BACKUP_ENCRYPTION_KEY` gerçek production secret manager içinde tutulmalıdır; repository’ye yazılmamalıdır.

Restore işlemi yıkıcıdır ve açık onay ister:

```bash
CONFIRM_RESTORE=YES npm run db:restore -- backups/database/supabase-YYYYMMDDTHHMMSSZ.dump.enc
```

PowerShell:

```powershell
$env:CONFIRM_RESTORE = "YES"; npm run db:restore -- backups/database/supabase-YYYYMMDDTHHMMSSZ.dump.enc
```

Backup klasörü `.gitignore` içindedir, `.dump` dosyaları Git’e alınmaz ve Express yalnızca `dist/` klasörünü web’den servis eder. Production’da `BACKUP_DIR` için web kökünün dışında, erişim izinleri kısıtlı ve mümkünse ayrı bir storage volume kullanın. Backup komutunu cron, Task Scheduler veya güvenilir CI zamanlayıcısıyla çalıştırın; ayrıca başka bir ortamda şifreli/off-site kopya tutun.

İsterseniz bir sonraki adımda Supabase üzerinde kullanıcı oluşturma, RLS ve örnek veri yükleme adımlarını da tek tek tamamlayabilirim.
