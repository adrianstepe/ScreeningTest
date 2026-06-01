import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  console.log("No Postgres DATABASE_URL set. Local JSON storage does not need migrations.");
  process.exit(0);
}

const pool = new Pool({ connectionString: databaseUrl });

async function main() {
  const migrationsDir = path.join(process.cwd(), "migrations");
  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();

  try {
    const dataDir = process.env.STEPE_DATA_DIR || path.join(process.cwd(), "data");
    await mkdir(dataDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const [candidates, uploadedFiles] = await Promise.all([
      pool.query("select * from candidates order by created_at desc").catch(() => ({ rows: [] })),
      pool.query("select * from uploaded_files order by created_at desc").catch(() => ({ rows: [] }))
    ]);
    const backupPath = path.join(dataDir, `migration-backup-${stamp}.json`);
    await writeFile(backupPath, JSON.stringify({ candidates: candidates.rows, files: uploadedFiles.rows }, null, 2));
    console.log(`Backup written to ${backupPath}.`);

    for (const file of files) {
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      await pool.query(sql);
      console.log(`Applied ${file}.`);
    }
    console.log("Database migration completed.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
