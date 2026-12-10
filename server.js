import express from "express";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const publicOrigin = process.env.PUBLIC_ORIGIN?.trim().replace(/\/$/, "");
const sessionSecret = process.env.SESSION_SECRET?.trim();
const sessionCookie = "farmer_session";
const sessionTtlSeconds = 60 * 60;
const revokedSessions = new Set();
const rateLimitStores = new Map();
const rateLimitCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateLimitStores) {
    if (bucket.resetAt <= now) rateLimitStores.delete(key);
  }
}, 5 * 60 * 1000);
rateLimitCleanup.unref();

const supabaseUrl = process.env.SUPABASE_URL?.trim();
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY?.trim();
const demoUsername = process.env.DEMO_USERNAME?.trim();
const demoPassword = process.env.DEMO_PASSWORD?.trim();
const adminUsername = process.env.ADMIN_USERNAME?.trim();
const adminPassword = process.env.ADMIN_PASSWORD?.trim();

const supabaseAdmin = supabaseUrl && supabaseSecretKey
  ? createClient(supabaseUrl, supabaseSecretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    })
  : null;

const supabaseClient = supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    })
  : null;

const normalizeString = value => String(value ?? "").trim();
const isValidDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isPositiveNumber = value => Number.isFinite(Number(value)) && Number(value) > 0;
const ALLOWED_SOURCE_TYPES = new Set(["product", "market"]);
const ALLOWED_UNITS = new Set(["kg", "ton", "kasa", "adet"]);
const sanitizeId = value => {
  const normalized = normalizeString(value);
  return /^[A-Za-z0-9._:-]{1,100}$/.test(normalized) ? normalized : "";
};
const sanitizeProductId = value => {
  const normalized = normalizeString(value);
  return /^[A-Za-z0-9_-]{1,64}$/.test(normalized) ? normalized : "";
};
const sanitizeString = (value, maxLength = 255) => {
  const normalized = normalizeString(value);
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : "";
};

const getClientIp = request => request.ip || request.socket.remoteAddress || "unknown";
const createRateLimiter = ({ name, windowMs, max, key }) => (req, res, next) => {
  const now = Date.now();
  const bucketKey = `${name}:${key(req)}`;
  const current = rateLimitStores.get(bucketKey);
  const bucket = current && current.resetAt > now
    ? current
    : { count: 0, resetAt: now + windowMs };
  bucket.count += 1;
  rateLimitStores.set(bucketKey, bucket);

  if (bucket.count > max) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader("Retry-After", String(retryAfter));
    return res.status(429).json({ error: "Çok fazla istek. Lütfen daha sonra tekrar deneyin." });
  }
  return next();
};
const loginIpLimit = createRateLimiter({ name: "login-ip", windowMs: 10 * 60 * 1000, max: 10, key: getClientIp });
const loginUserLimit = createRateLimiter({ name: "login-user", windowMs: 10 * 60 * 1000, max: 5, key: request => `${getClientIp(request)}:${normalizeString(request.body?.username).toLowerCase() || "unknown"}` });
const apiIpLimit = createRateLimiter({ name: "api-ip", windowMs: 60 * 1000, max: 120, key: getClientIp });
const userApiLimit = createRateLimiter({ name: "api-user", windowMs: 60 * 1000, max: 90, key: request => request.user?.supabaseUserId || request.user?.username || getClientIp(request) });
const adminApiLimit = createRateLimiter({ name: "admin-api", windowMs: 60 * 1000, max: 30, key: request => request.user?.supabaseUserId || request.user?.username || getClientIp(request) });
const parsePagination = request => {
  const rawLimit = request.query?.limit;
  const rawOffset = request.query?.offset;
  const limit = rawLimit === undefined ? 50 : Number(rawLimit);
  const offset = rawOffset === undefined ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000) return null;
  return { limit, offset };
};

const parseCookies = request => Object.fromEntries((request.headers.cookie || "").split(";").filter(Boolean).map(cookie => {
  const separator = cookie.indexOf("=");
  return [cookie.slice(0, separator).trim(), decodeURIComponent(cookie.slice(separator + 1).trim())];
}));
const signSession = payload => {
  if (!sessionSecret) return "";
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", sessionSecret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
};
const readSession = request => {
  if (!sessionSecret) return null;
  const token = parseCookies(request)[sessionCookie];
  if (!token) return null;
  if (revokedSessions.has(token)) return null;
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = crypto.createHmac("sha256", sessionSecret).update(encoded).digest("base64url");
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return payload.expiresAt > Date.now() ? payload : null;
  } catch {
    return null;
  }
};
const setSession = (res, user) => {
  const token = signSession({ ...user, expiresAt: Date.now() + sessionTtlSeconds * 1000 });
  res.setHeader("Set-Cookie", `${sessionCookie}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${sessionTtlSeconds}${isProduction ? "; Secure" : ""}`);
};
const clearSession = res => res.setHeader("Set-Cookie", `${sessionCookie}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
const requireAuth = (req, res, next) => {
  const user = readSession(req);
  if (!user) return res.status(401).json({ error: "Oturum gerekli." });
  req.user = user;
  return next();
};
const requireAdmin = (req, res, next) => {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Bu işlem için yetkiniz yok." });
  return next();
};
const authenticate = async (username, password) => {
  if (adminUsername && adminPassword && username === adminUsername && password === adminPassword) {
    return { username, role: "admin" };
  }
  if (demoUsername && demoPassword && username === demoUsername && password === demoPassword) {
    return { username, role: "user" };
  }
  if (supabaseClient && username.includes("@")) {
    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email: username, password });
      if (!error && data?.session && data.user) {
        return { username: data.user.email || username, supabaseUserId: data.user.id, role: data.user.app_metadata?.role === "admin" ? "admin" : "user" };
      }
    } catch {
      return null;
    }
  }
  return null;
};

app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "true");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (isProduction && req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  next();
});
app.use((req, res, next) => {
  if (!isProduction || req.secure) return next();
  if (publicOrigin?.startsWith("https://")) return res.redirect(308, `${publicOrigin}${req.originalUrl}`);
  return res.status(426).json({ error: "HTTPS bağlantısı gerekli." });
});
app.use(express.json({ limit: "256kb" }));
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use("/api", apiIpLimit);
app.use("/api", (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (!publicOrigin || req.get("Origin") !== publicOrigin) {
    return res.status(403).json({ error: "İstek kaynağı doğrulanamadı." });
  }
  return next();
});

app.post("/api/auth/login", loginIpLimit, loginUserLimit, async (req, res) => {
  if (!sessionSecret) return res.status(503).json({ error: "Sunucu oturum yapılandırması eksik." });
  const username = normalizeString(req.body?.username);
  const password = String(req.body?.password ?? "");

  if (!username || !password) {
    return res.status(400).json({ error: "Kullanıcı adı ve şifre gerekli." });
  }

  const user = await authenticate(username, password);
  if (!user) return res.status(401).json({ error: "Kullanıcı adı veya şifre hatalı." });
  setSession(res, user);
  return res.json({ ok: true, user: { username: user.username, role: user.role } });
});

app.get("/api/auth/me", requireAuth, userApiLimit, (req, res) => res.json({ ok: true, user: req.user }));
app.post("/api/auth/logout", (req, res) => {
  const token = parseCookies(req)[sessionCookie];
  if (token) revokedSessions.add(token);
  clearSession(res);
  return res.json({ ok: true });
});

app.get("/api/admin/health", requireAuth, adminApiLimit, requireAdmin, (req, res) => res.json({ ok: true }));

const getSourceType = request => {
  const value = normalizeString(request.query?.source_type || request.body?.source_type || "product");
  return ALLOWED_SOURCE_TYPES.has(value) ? value : "product";
};

app.get("/api/farm-records", requireAuth, userApiLimit, async (req, res) => {
  const pagination = parsePagination(req);
  if (!pagination) return res.status(400).json({ error: "Sayfalama parametreleri geçersiz." });
  if (!supabaseAdmin) {
    return res.json({ data: [] });
  }

  const sourceType = getSourceType(req);
  const ownerId = req.user.role === "admin" ? null : req.user.supabaseUserId || req.user.username;

  try {
    let query = supabaseAdmin.from("farm_records")
      .select("id, source_type, product_id, product_name, sale_date, quantity, unit, income, total_price, created_at")
      .eq("source_type", sourceType)
      .order("sale_date", { ascending: false })
      .order("created_at", { ascending: false })
      .range(pagination.offset, pagination.offset + pagination.limit - 1);
    if (ownerId) query = query.eq("user_id", ownerId);
    const { data, error } = await query;

    if (error) {
      return res.status(500).json({ error: "Kayıtlar alınamadı." });
    }

    return res.json({ data: data || [] });
  } catch {
    return res.status(500).json({ error: "Kayıtlar alınamadı." });
  }
});

app.get("/api/admin/farm-records", requireAuth, adminApiLimit, requireAdmin, async (req, res) => {
  const pagination = parsePagination(req);
  if (!pagination) return res.status(400).json({ error: "Sayfalama parametreleri geçersiz." });
  if (!supabaseAdmin) return res.status(503).json({ error: "Sunucu veritabanı yapılandırılmamış." });
  try {
    const { data, error } = await supabaseAdmin.from("farm_records")
      .select("id, user_id, source_type, product_id, product_name, sale_date, quantity, unit, income, total_price, created_at")
      .order("created_at", { ascending: false })
      .range(pagination.offset, pagination.offset + pagination.limit - 1);
    if (error) return res.status(500).json({ error: "Kayıtlar alınamadı." });
    return res.json({ data: data || [] });
  } catch {
    return res.status(500).json({ error: "Kayıtlar alınamadı." });
  }
});

app.post("/api/farm-records", requireAuth, userApiLimit, async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "Sunucu veritabanı yapılandırılmamış." });
  }

  const row = req.body || {};
  const sourceType = ALLOWED_SOURCE_TYPES.has(normalizeString(row.source_type || "product")) ? normalizeString(row.source_type || "product") : "product";
  const id = sanitizeId(row.id);
  const saleDate = normalizeString(row.sale_date ?? row.date ?? "");

  if (!id) {
    return res.status(400).json({ error: "Kayıt kimliği gerekli." });
  }

  if (!isValidDate(saleDate)) {
    return res.status(400).json({ error: "Geçerli bir tarih gerekli." });
  }

  const productId = sanitizeProductId(row.product_id ?? row.productId ?? "");
  const productName = sanitizeString(row.product_name ?? row.productName ?? row.name ?? "", 120);
  const unit = normalizeString(row.unit ?? "");
  const quantity = Number(row.quantity ?? 0);
  const income = Number(row.income ?? 0);
  const totalPrice = Number(row.total_price ?? 0);
  const createdAt = normalizeString(row.created_at || new Date().toISOString());

  if (sourceType === "product") {
    if (!productId || !ALLOWED_UNITS.has(unit) || !isPositiveNumber(quantity) || !isPositiveNumber(income)) {
      return res.status(400).json({ error: "Ürün satış alanları eksik veya geçersiz." });
    }
  }

  if (sourceType === "market") {
    if (!isPositiveNumber(totalPrice)) {
      return res.status(400).json({ error: "Pazar toplam tutarı geçersiz." });
    }
  }

  const ownerId = req.user.supabaseUserId || req.user.username;
  let existingRecord = null;
  try {
    const { data, error } = await supabaseAdmin.from("farm_records")
      .select("user_id")
      .eq("id", id)
      .maybeSingle();
    if (error) return res.status(500).json({ error: "Kayıt doğrulanamadı." });
    existingRecord = data;
    if (existingRecord && req.user.role !== "admin" && existingRecord.user_id !== ownerId) {
      return res.status(404).json({ error: "Kayıt bulunamadı." });
    }
  } catch {
    return res.status(500).json({ error: "Kayıt doğrulanamadı." });
  }

  const normalized = {
    id,
    user_id: existingRecord?.user_id || ownerId,
    source_type: sourceType,
    product_id: sourceType === "product" ? productId : null,
    product_name: sourceType === "product" ? productName : null,
    sale_date: saleDate,
    quantity: sourceType === "product" ? quantity : null,
    unit: sourceType === "product" ? unit : null,
    income: sourceType === "product" ? income : null,
    total_price: sourceType === "market" ? totalPrice : null,
    created_at: createdAt
  };

  try {
    let query = existingRecord
      ? supabaseAdmin.from("farm_records").update(normalized).eq("id", id)
      : supabaseAdmin.from("farm_records").insert(normalized);
    if (existingRecord && req.user.role !== "admin") query = query.eq("user_id", ownerId);
    const { data, error } = await query.select().single();

    if (error) {
      return res.status(existingRecord ? 500 : 409).json({ error: "Kayıt kaydedilemedi." });
    }

    return res.json({ data: data || normalized });
  } catch {
    return res.status(500).json({ error: "Kayıt kaydedilemedi." });
  }
});

app.delete("/api/farm-records/:id", requireAuth, userApiLimit, async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: "Sunucu veritabanı yapılandırılmamış." });
  }

  const id = sanitizeId(req.params.id);
  const sourceType = getSourceType(req);

  if (!id) {
    return res.status(400).json({ error: "Silinecek kayıt kimliği gerekli." });
  }

  try {
    let query = supabaseAdmin.from("farm_records")
      .delete()
      .eq("id", id)
      .eq("source_type", sourceType);
    if (req.user.role !== "admin") query = query.eq("user_id", req.user.supabaseUserId || req.user.username);
    const { error } = await query;

    if (error) {
      return res.status(500).json({ error: "Kayıt silinemedi." });
    }

    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "Kayıt silinemedi." });
  }
});

app.use("/api", (req, res) => res.status(404).json({ error: "API endpoint bulunamadı." }));
app.use("/backups", (req, res) => res.status(404).json({ error: "Kaynak bulunamadı." }));

app.use((error, req, res, next) => {
  if (error.type === "entity.too.large") return res.status(413).json({ error: "İstek gövdesi çok büyük." });
  return next(error);
});

const distPath = path.join(__dirname, "dist");
app.use(express.static(distPath));

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return next();
  }
  res.sendFile(path.join(distPath, "index.html"));
});

export default app;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(port, () => {
    console.log(`Sunucu http://localhost:${port} adresinde çalışıyor.`);
  });
}
