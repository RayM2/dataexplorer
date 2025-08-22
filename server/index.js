import dotenv from "dotenv";
dotenv.config({ path: "C:/Users/sarwa/Projects/dataexplorer/.env" });
import express from "express";
import pg from "pg";
const { Pool } = pg;


const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: false   // pooler does not accept SSL
});



const app = express();
const PORT = process.env.PORT || 3001;

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.get("/test-db", async (req, res) => {
  try {
    const result = await pool.query("SELECT NOW() as current_time");
    res.json({ connected: true, time: result.rows[0].current_time });
  } catch (err) {
    console.error("❌ DB query failed:", err.message);
    res.status(500).json({ connected: false, error: err.message });
  }
});

app.listen(PORT, async () => {
  console.log(`🚀 API listening on http://localhost:${PORT}`);
  try {
    const r = await pool.query("SELECT 1 as ok");
    console.log("✅ DB connected:", r.rows[0].ok);
  } catch (err) {
    console.error("❌ DB connection failed:", err.message);
  }
});

// List all tables in the public schema
app.get("/tables", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name;
    `);
    res.json(result.rows.map(r => r.table_name));
  } catch (err) {
    console.error("❌ Failed to list tables:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/schema/:table", async (req, res) => {
  const table = req.params.table;

  try {
    const result = await pool.query(
      `
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND LOWER(table_name) = LOWER($1)
      ORDER BY ordinal_position;
      `,
      [table]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: `Table "${table}" not found` });
    }

    res.json(result.rows);
  } catch (err) {
    console.error("❌ Failed to fetch schema:", err.message);
    res.status(500).json({ error: err.message });
  }
});

let cachedSchema = null;
let lastIntrospectTime = null;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

app.get("/introspect", async (req, res) => {
  try {
    // If cache is fresh, return it
    if (cachedSchema && Date.now() - lastIntrospectTime < CACHE_TTL_MS) {
      return res.json({ schema: cachedSchema, cached: true });
    }

    // 1. Columns + PKs
    const cols = await pool.query(`
      SELECT 
        c.table_name,
        c.column_name,
        c.data_type,
        c.is_nullable,
        EXISTS (
          SELECT 1
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND tc.table_name = c.table_name
            AND kcu.column_name = c.column_name
        ) AS is_primary
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON c.table_name = t.table_name
       AND c.table_schema = t.table_schema
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name, c.ordinal_position;
    `);

    // 2. Foreign keys
    const fks = await pool.query(`
      SELECT
          tc.table_name AS from_table,
          kcu.column_name AS from_column,
          ccu.table_name AS to_table,
          ccu.column_name AS to_column
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
       AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
       AND ccu.table_schema = tc.table_schema
      WHERE constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public';
    `);

    // 3. Row counts
    const rowCounts = await pool.query(`
      SELECT relname AS table_name, reltuples::BIGINT AS estimate
      FROM pg_class
      JOIN pg_namespace ON pg_class.relnamespace = pg_namespace.oid
      WHERE nspname = 'public' AND relkind = 'r';
    `);

    const rowCountMap = {};
    rowCounts.rows.forEach(r => {
      rowCountMap[r.table_name] = Number(r.estimate);
    });

    // Build JSON structure
    const schema = {};
    cols.rows.forEach(row => {
      if (!schema[row.table_name]) {
        schema[row.table_name] = { columns: [], foreignKeys: [], rowEstimate: rowCountMap[row.table_name] || 0 };
      }
      schema[row.table_name].columns.push({
        name: row.column_name,
        type: row.data_type,
        nullable: row.is_nullable === "YES",
        pk: row.is_primary
      });
    });

    fks.rows.forEach(fk => {
      if (!schema[fk.from_table]) {
        schema[fk.from_table] = { columns: [], foreignKeys: [], rowEstimate: rowCountMap[fk.from_table] || 0 };
      }
      schema[fk.from_table].foreignKeys.push({
        from: fk.from_column,
        to_table: fk.to_table,
        to_column: fk.to_column
      });
    });

    // Cache result
    cachedSchema = schema;
    lastIntrospectTime = Date.now();

    res.json({ schema, cached: false });
  } catch (err) {
    console.error("❌ Failed to introspect schema:", err.message);
    res.status(500).json({ error: err.message });
  }
});
