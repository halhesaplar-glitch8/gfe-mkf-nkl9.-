export const getDatabaseConnection = () => {
  const connectionString = process.env.SUPABASE_DB_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("SUPABASE_DB_URL or DATABASE_URL is not configured.");

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("SUPABASE_DB_URL or DATABASE_URL is not a valid PostgreSQL connection string.");
  }

  if (!/^postgres(ql)?:$/.test(url.protocol) || !url.hostname || !url.username || !url.pathname.slice(1)) {
    throw new Error("The database connection string must be a PostgreSQL URL with host, user, and database.");
  }

  const environment = { ...process.env };
  if (url.password) environment.PGPASSWORD = decodeURIComponent(url.password);
  environment.PGSSLMODE = url.searchParams.get("sslmode") || environment.PGSSLMODE || "require";

  return {
    environment,
    arguments: [
      "--host", url.hostname,
      "--port", url.port || "5432",
      "--username", decodeURIComponent(url.username),
      "--dbname", decodeURIComponent(url.pathname.slice(1))
    ]
  };
};