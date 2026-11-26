BEGIN;

-- Les anciennes valeurs ont été enregistrées comme heure UTC sans fuseau.
-- Les convertir en instants UTC permet à chaque client de les afficher dans
-- le fuseau local de son utilisateur.
ALTER TABLE products
  ALTER COLUMN created_at TYPE TIMESTAMPTZ
  USING created_at AT TIME ZONE 'UTC';

COMMIT;
