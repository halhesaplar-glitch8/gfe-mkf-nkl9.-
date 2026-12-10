const API_BASE = "/api";
const productLocalKey = "farmer_sales";
const marketLocalKey = "farmer_market_records";

const readLocal = () => {
  try { return JSON.parse(localStorage.getItem(productLocalKey) || "[]"); } catch { return []; }
};
const writeLocal = records => localStorage.setItem(productLocalKey, JSON.stringify(records));
const readMarketLocal = () => {
  try { return JSON.parse(localStorage.getItem(marketLocalKey) || "[]"); } catch { return []; }
};
const writeMarketLocal = records => localStorage.setItem(marketLocalKey, JSON.stringify(records));
const isAuthenticated = () => localStorage.getItem("farmer_auth") === "true";
const validDate = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const positiveNumber = value => Number.isFinite(Number(value)) && Number(value) > 0;

const normalizeProductSale = row => ({
  id: row.id,
  productId: row.product_id,
  productName: row.product_name,
  date: row.sale_date,
  quantity: Number(row.quantity || 0),
  unit: row.unit,
  income: Number(row.income || 0),
  created_at: row.created_at
});

const normalizeMarketRecord = row => ({
  id: row.id,
  sale_date: row.sale_date,
  total_price: Number(row.total_price || 0),
  created_at: row.created_at
});

const requestJson = async (url, options = {}) => {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });

  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }

  if (!response.ok) {
    const message = payload && payload.error ? payload.error : "İstek başarısız oldu.";
    throw new Error(message);
  }

  return payload;
};

const productSaleToRow = sale => ({
  id: sale.id,
  source_type: "product",
  product_id: sale.productId,
  product_name: sale.productName || sale.name || "",
  sale_date: sale.date,
  quantity: Number(sale.quantity),
  unit: sale.unit,
  income: Number(sale.income),
  total_price: null,
  created_at: sale.created_at || new Date().toISOString()
});

const marketRecordToRow = record => ({
  id: record.id,
  source_type: "market",
  product_id: null,
  product_name: null,
  sale_date: record.sale_date,
  quantity: null,
  unit: null,
  income: null,
  total_price: Number(record.total_price),
  created_at: record.created_at || new Date().toISOString()
});

const toPayload = data => ({ data: Array.isArray(data) ? data : data ? [data] : [], error: null });

export const supabaseRecords = {
  isConfigured: () => true,
  listProductSales: async () => {
    if (!isAuthenticated()) return { data: readLocal(), error: null };
    try {
      const payload = await requestJson(`${API_BASE}/farm-records?source_type=product`);
      return { data: (payload?.data || []).map(normalizeProductSale), error: null };
    } catch {
      return { data: readLocal(), error: null };
    }
  },
  saveProductSale: async sale => {
    if (!isAuthenticated()) {
      const items = readLocal();
      const saved = { ...sale, id: sale.id || `sale-${Date.now()}` };
      writeLocal([saved, ...items.filter(item => item.id !== saved.id)]);
      return { data: saved, error: null };
    }
    try {
      const payload = await requestJson(`${API_BASE}/farm-records`, {
        method: "POST",
        body: JSON.stringify(productSaleToRow(sale))
      });
      return { data: payload?.data ? normalizeProductSale(payload.data) : sale, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
  deleteProductSale: async id => {
    if (!isAuthenticated()) {
      writeLocal(readLocal().filter(sale => sale.id !== id));
      return { error: null };
    }
    try {
      await requestJson(`${API_BASE}/farm-records/${encodeURIComponent(id)}?source_type=product`, { method: "DELETE" });
      return { error: null };
    } catch (error) {
      return { error };
    }
  },
  listMarketRecords: async () => {
    if (!isAuthenticated()) return { data: readMarketLocal(), error: null };
    try {
      const payload = await requestJson(`${API_BASE}/farm-records?source_type=market`);
      return { data: (payload?.data || []).map(normalizeMarketRecord), error: null };
    } catch {
      return { data: readMarketLocal(), error: null };
    }
  },
  saveMarketRecord: async record => {
    if (!validDate(record.sale_date) || !positiveNumber(record.total_price)) {
      return { data: null, error: new Error("Geçersiz kayıt.") };
    }
    const localSave = () => {
      const items = readMarketLocal();
      const saved = { ...record, id: record.id || `market-${Date.now()}`, created_at: record.created_at || new Date().toISOString() };
      writeMarketLocal([saved, ...items.filter(item => item.id !== saved.id)]);
      return { data: saved, error: null };
    };
    if (!isAuthenticated()) return localSave();
    try {
      const payload = await requestJson(`${API_BASE}/farm-records`, {
        method: "POST",
        body: JSON.stringify(marketRecordToRow(record))
      });
      return { data: payload?.data ? normalizeMarketRecord(payload.data) : record, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
  deleteMarketRecord: async id => {
    if (!isAuthenticated()) {
      writeMarketLocal(readMarketLocal().filter(record => record.id !== id));
      return { error: null };
    }
    try {
      await requestJson(`${API_BASE}/farm-records/${encodeURIComponent(id)}?source_type=market`, { method: "DELETE" });
      return { error: null };
    } catch (error) {
      return { error };
    }
  }
};

export const marketplaceStorage = {
  isConfigured: () => true,
  list: async () => {
    const result = await supabaseRecords.listMarketRecords();
    const data = Array.isArray(result.data) ? result.data : [];
    return { data, error: null, local: false };
  },
  save: async record => {
    const result = await supabaseRecords.saveMarketRecord(record);
    return { data: result.data || record, error: result.error || null, local: false };
  },
  remove: async id => {
    await supabaseRecords.deleteMarketRecord(id);
    return { error: null, local: false };
  }
};

export const supabaseAuth = {
  isConfigured: () => true,
  getSession: async () => {
    try {
      const result = await requestJson(`${API_BASE}/auth/me`);
      return { data: { session: result?.user ? { user: result.user } : null }, error: null };
    } catch {
      return { data: { session: null }, error: null };
    }
  },
  signIn: async (email, password) => {
    const result = await requestJson(`${API_BASE}/auth/login`, {
      method: "POST",
      body: JSON.stringify({ username: email, password })
    });
    return result;
  },
  signOut: async () => {
    try {
      await requestJson(`${API_BASE}/auth/logout`, { method: "POST" });
    } catch {
      return { error: new Error("Oturum kapatılamadı.") };
    }
    return { error: null };
  }
};
