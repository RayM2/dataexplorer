import 'dotenv/config';
import { Client } from 'pg';
import fs from 'fs';

const client = new Client({ connectionString: process.env.DATABASE_URL });

async function main() {
  await client.connect();

  const tables = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE'
    ORDER BY table_name;
  `);

  const columns = await client.query(`
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema='public'
    ORDER BY table_name, ordinal_position;
  `);

  const fks = await client.query(`
    SELECT
      tc.table_name  AS src_table,
      kcu.column_name AS src_column,
      ccu.table_name  AS dst_table,
      ccu.column_name AS dst_column
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name = tc.constraint_name
    WHERE tc.table_schema='public' AND tc.constraint_type='FOREIGN KEY'
    ORDER BY src_table, dst_table;
  `);

  const timeHints = ['date','time','created','timestamp'];
  const byTable = {};
  for (const { table_name } of tables.rows) {
    byTable[table_name] = { name: table_name, columns: [], time_column: null };
  }
  for (const { table_name, column_name, data_type } of columns.rows) {
    byTable[table_name].columns.push({ name: column_name, type: data_type });
    if (!byTable[table_name].time_column) {
      const lc = column_name.toLowerCase();
      if (timeHints.some(h => lc.includes(h))) byTable[table_name].time_column = column_name;
    }
  }

  const metrics = [
    { name: 'revenue',       sql_expr: `SUM("invoice_items"."UnitPrice" * "invoice_items"."Quantity")`, grain: 'invoice_item' },
    { name: 'invoice_total', sql_expr: `SUM("invoices"."Total")`, grain: 'invoice' },
    { name: 'tracks_sold',   sql_expr: `SUM("invoice_items"."Quantity")`, grain: 'invoice_item' },
    { name: 'orders',        sql_expr: `COUNT(DISTINCT "invoices"."InvoiceId")`, grain: 'invoice' }
  ];

  const catalog = {
    tables: Object.values(byTable),
    relationships: fks.rows.map(r => ({
      from_table: r.src_table, from_column: r.src_column,
      to_table: r.dst_table,   to_column: r.dst_column
    })),
    metrics,
    synonyms: {
      revenue: ['sales','gmv','total sales'],
      customers: ['clients','buyers'],
      tracks: ['songs'],
      country: ['market','nation']
    }
  };

  fs.writeFileSync('./catalog.json', JSON.stringify(catalog, null, 2));
  console.log('✅ catalog.json written');
  await client.end();
}

main().catch(err => { console.error(err); process.exit(1); });
