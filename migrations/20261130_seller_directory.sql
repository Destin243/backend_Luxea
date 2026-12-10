BEGIN;

-- Données facultatives pour le répertoire; aucune boutique existante n’est supprimée.
ALTER TABLE seller_profiles
  ADD COLUMN IF NOT EXISTS quartier VARCHAR(160),
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;

-- Le quartier du membre sert au filtre « Près de moi » sans GPS.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS quartier VARCHAR(160);

COMMIT;
