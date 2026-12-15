const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");

const DOSSIER_MIGRATIONS = path.join(__dirname, "..", "migrations");
const MIGRATION_BASELINE = "20261215_remove_user_profile_field.sql";
const CLE_VERROU_MIGRATIONS = "luxea:database:migrations";

const calculerEmpreinte = (contenu) =>
  crypto.createHash("sha256").update(contenu).digest("hex");

const obtenirCorpsMigration = (contenu, nom) => {
  const sql = contenu.trim();
  if (!/^BEGIN\s*;/i.test(sql) || !/COMMIT\s*;\s*$/i.test(sql)) {
    throw new Error(
      `La migration ${nom} doit commencer par BEGIN; et se terminer par COMMIT;.`
    );
  }

  return sql
    .replace(/^BEGIN\s*;\s*/i, "")
    .replace(/\s*COMMIT\s*;\s*$/i, "");
};

const verifierSchemaHistorique = async (client) => {
  const [colonnesResultat, tablesResultat, indexResultat, contrainteResultat] =
    await Promise.all([
      client.query(
        `SELECT table_name, column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = current_schema()`
      ),
      client.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
      ),
      client.query(
        `SELECT indexname
         FROM pg_indexes
         WHERE schemaname = current_schema()`
      ),
      client.query(
        `SELECT EXISTS (
           SELECT 1
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = current_schema()
             AND t.relname = 'password_reset_codes'
             AND c.conname = 'password_reset_codes_attempts_nonnegative'
         ) AS presente`
      ),
    ]);

  const colonnes = new Map(
    colonnesResultat.rows.map((ligne) => [
      `${ligne.table_name}.${ligne.column_name}`,
      ligne.data_type,
    ])
  );
  const tables = new Set(tablesResultat.rows.map((ligne) => ligne.table_name));
  const index = new Set(indexResultat.rows.map((ligne) => ligne.indexname));
  const colonnesRequises = [
    "password_reset_codes.code_hash",
    "password_reset_codes.attempts",
    "products.created_at",
    "seller_profiles.categorie",
    "seller_profiles.quartier",
    "seller_profiles.is_verified",
    "users.profile_photo_url",
    "users.quartier",
    "users.last_seen_at",
    "messages.type",
    "messages.image_url",
    "messages.produit_id",
    "messages.delivered_at",
    "messages.read_at",
  ];
  const tablesRequises = [
    "password_reset_codes",
    "products",
    "seller_profiles",
    "seller_profile_media",
    "users",
    "seller_follows",
    "messages",
    "seller_reviews",
    "product_shares",
  ];
  const indexRequis = [
    "products_feed_created_id_idx",
    "seller_follows_seller_user_id_idx",
    "messages_conversation_created_id_idx",
    "messages_unread_by_conversation_idx",
    "seller_reviews_seller_created_idx",
    "product_shares_product_id_idx",
    "product_supports_product_user_idx",
  ];
  const colonnesAbsentes = colonnesRequises.filter((nom) => !colonnes.has(nom));
  const tablesAbsentes = tablesRequises.filter((nom) => !tables.has(nom));
  const indexAbsents = indexRequis.filter((nom) => !index.has(nom));

  if (
    colonnesAbsentes.length > 0 ||
    tablesAbsentes.length > 0 ||
    indexAbsents.length > 0 ||
    !contrainteResultat.rows[0]?.presente ||
    colonnes.has("users.universite") ||
    colonnes.get("products.created_at") !== "timestamp with time zone"
  ) {
    throw new Error(
      "La base ne correspond pas au schéma préexistant attendu par le baseline; les migrations historiques n’ont pas été lancées. Vérifie la base avant d’activer le lanceur."
    );
  }
};

const initialiserHistorique = async (client, fichiers) => {
  const historique = await client.query(
    "SELECT name, checksum FROM schema_migrations"
  );
  if (historique.rows.length > 0) return historique.rows;

  const indexBaseline = fichiers.indexOf(MIGRATION_BASELINE);
  if (indexBaseline < 0) {
    throw new Error(
      `Le fichier baseline ${MIGRATION_BASELINE} est absent du dossier migrations.`
    );
  }

  await verifierSchemaHistorique(client);

  console.info(
    `[migrations] Initialisation du baseline historique jusqu’à ${MIGRATION_BASELINE}.`
  );
  await client.query("BEGIN");
  try {
    for (const nom of fichiers.slice(0, indexBaseline + 1)) {
      const contenu = await fs.readFile(path.join(DOSSIER_MIGRATIONS, nom), "utf8");
      await client.query(
        `INSERT INTO schema_migrations (name, checksum, is_baseline)
         VALUES ($1, $2, TRUE)`,
        [nom, calculerEmpreinte(contenu)]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }

  return (await client.query("SELECT name, checksum FROM schema_migrations")).rows;
};

const executerMigration = async (client, nom, contenu, checksum) => {
  await client.query("BEGIN");
  try {
    await client.query(obtenirCorpsMigration(contenu, nom));
    await client.query(
      `INSERT INTO schema_migrations (name, checksum, is_baseline)
       VALUES ($1, $2, FALSE)`,
      [nom, checksum]
    );
    await client.query("COMMIT");
    console.info(`[migrations] Migration appliquée : ${nom}`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(`Échec de la migration ${nom}.`, { cause: error });
  }
};

const lancerMigrations = async (pool) => {
  const client = await pool.connect();
  let verrouAcquis = false;

  try {
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [
      CLE_VERROU_MIGRATIONS,
    ]);
    verrouAcquis = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const fichiers = (await fs.readdir(DOSSIER_MIGRATIONS))
      .filter((nom) => /^\d+.*\.sql$/i.test(nom))
      .sort();
    const historiqueLignes = await initialiserHistorique(client, fichiers);
    const historique = new Map(
      historiqueLignes.map((migration) => [migration.name, migration.checksum])
    );
    const indexBaseline = fichiers.indexOf(MIGRATION_BASELINE);

    if (!historique.has(MIGRATION_BASELINE)) {
      throw new Error("L’historique des migrations ne contient pas le baseline attendu.");
    }

    for (const nom of fichiers.slice(0, indexBaseline + 1)) {
      const contenu = await fs.readFile(path.join(DOSSIER_MIGRATIONS, nom), "utf8");
      if (historique.get(nom) !== calculerEmpreinte(contenu)) {
        throw new Error(
          `La migration historique ${nom} a changé après l’initialisation du baseline.`
        );
      }
    }

    for (const nom of fichiers.slice(indexBaseline + 1)) {
      const contenu = await fs.readFile(path.join(DOSSIER_MIGRATIONS, nom), "utf8");
      const checksum = calculerEmpreinte(contenu);
      const checksumApplique = historique.get(nom);

      if (checksumApplique !== undefined) {
        if (checksumApplique !== checksum) {
          throw new Error(
            `La migration ${nom} a changé après son application. Crée une nouvelle migration au lieu de modifier celle-ci.`
          );
        }
        continue;
      }

      await executerMigration(client, nom, contenu, checksum);
    }
  } finally {
    if (verrouAcquis) {
      await client
        .query("SELECT pg_advisory_unlock(hashtext($1))", [
          CLE_VERROU_MIGRATIONS,
        ])
        .catch((error) => {
          console.error("[migrations] Impossible de libérer le verrou SQL.", error);
        });
    }
    client.release();
  }
};

module.exports = lancerMigrations;
