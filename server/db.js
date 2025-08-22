// server/db.js
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();
console.log("Raw DATABASE_URL:", process.env.DATABASE_URL);

const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // ❌ remove or disable ssl here
  ssl: false,
});

// Simple test function
async function testConnection() {
  try {
    const res = await pool.query("SELECT NOW()");
    console.log("✅ DB connected:", res.rows[0].now);
  } catch (err) {
    console.error("❌ DB connection failed:", err.message);
  }
}

testConnection();

export default pool;
