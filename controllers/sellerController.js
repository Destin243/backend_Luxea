const pool = require("../config/database");
const crypto = require("crypto");
const {
  PutObjectCommand,
  HeadObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const r2 = require("../config/r2");

// ========================================
// CONSTANTES
// ========================================

const LONGUEUR_MAX_NOM = 100;
const LONGUEUR_MAX_CATEGORIE = 80;
const LONGUEUR_MAX_DESCRIPTION = 2000;
const LONGUEUR_MAX_TELEPHONE = 30;
const LONGUEUR_MAX_LOCALISATION = 300;
const LONGUEUR_MAX_LOGO_URL = 2048;
const TAILLE_MAX_IMAGE = 10 * 1024 * 1024;
const BUCKET_NAME = process.env.R2_BUCKET_NAME;
const PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
const { signalerNotificationInterne } = require("../services/notificationService");

const urlPubliquePhotoProfil = (url) => {
  if (typeof url !== "string" || !url.trim()) return null;
  const valeur = url.trim();
  if (/^https?:\/\//i.test(valeur)) {
    try {
      const parsed = new URL(valeur);
      if (parsed.hostname.endsWith(".r2.cloudflarestorage.com") && PUBLIC_URL) {
        let key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
        if (BUCKET_NAME && key.startsWith(`${BUCKET_NAME}/`)) {
          key = key.slice(BUCKET_NAME.length + 1);
        }
        return key ? `${PUBLIC_URL}/${key}` : null;
      }
    } catch (_) {
      return valeur;
    }
    return valeur;
  }
  return PUBLIC_URL ? `${PUBLIC_URL}/${valeur.replace(/^\/+/, "")}` : null;
};
const FORMATS_IMAGE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

// ========================================
// FONCTIONS UTILITAIRES
// ========================================

const obtenirUserId = (req) => {
  const id = req.user?.id;

  if (
    (typeof id !== "number" && typeof id !== "string") ||
    !/^[1-9]\d*$/.test(String(id))
  ) {
    return null;
  }

  const valeur = Number(id);

  return Number.isSafeInteger(valeur) ? valeur : null;
};

const estTexteValide = (valeur, longueurMax) => {
  return (
    typeof valeur === "string" &&
    valeur.trim().length > 0 &&
    valeur.trim().length <= longueurMax
  );
};

const repondreErreurServeur = (res, operation, error) => {
  // Ne pas exposer les détails internes au client.
  console.error(`${operation} :`, error.message);

  if (!res.headersSent) {
    return res.status(500).json({
      success: false,
      message: "Une erreur serveur est survenue."
    });
  }
};

// ========================================
// CRÉER UNE BOUTIQUE
// ========================================

const creerBoutique = async (req, res) => {
  const userId = obtenirUserId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: "Authentification invalide."
    });
  }

  try {
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body)
    ) {
      return res.status(400).json({
        success: false,
        message: "Les données envoyées sont invalides."
      });
    }

    const {
      nom_boutique,
      categorie,
      quartier,
      localisation,
      description,
      telephone,
      logo_url
    } = req.body;

    // Vérifier le nom.
    if (!estTexteValide(nom_boutique, LONGUEUR_MAX_NOM)) {
      return res.status(400).json({
        success: false,
        message: `Le nom de la boutique est obligatoire et ne doit pas dépasser ${LONGUEUR_MAX_NOM} caractères.`
      });
    }

    if (
      categorie !== undefined && categorie !== null && categorie !== "" &&
      !estTexteValide(categorie, LONGUEUR_MAX_CATEGORIE)
    ) {
      return res.status(400).json({
        success: false,
        message: "La catégorie ne doit pas dépasser 80 caractères."
      });
    }

    if (
      quartier !== undefined && quartier !== null && quartier !== "" &&
      !estTexteValide(quartier, 160)
    ) {
      return res.status(400).json({
        success: false,
        message: "Le quartier ne doit pas dépasser 160 caractères."
      });
    }

    if (!estTexteValide(localisation, LONGUEUR_MAX_LOCALISATION)) {
      return res.status(400).json({
        success: false,
        message: "La localisation est obligatoire et ne doit pas dépasser 300 caractères."
      });
    }

    // Vérifier la description.
    if (
      description !== undefined &&
      description !== null &&
      (
        typeof description !== "string" ||
        description.trim().length > LONGUEUR_MAX_DESCRIPTION
      )
    ) {
      return res.status(400).json({
        success: false,
        message: `La description ne doit pas dépasser ${LONGUEUR_MAX_DESCRIPTION} caractères.`
      });
    }

    // Vérifier le téléphone.
    if (
      telephone !== undefined &&
      telephone !== null &&
      (
        typeof telephone !== "string" ||
        telephone.trim().length > LONGUEUR_MAX_TELEPHONE
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Le numéro de téléphone est invalide."
      });
    }

    // Vérifier l'URL du logo.
    // Pour l'instant, seules les URL HTTPS sont acceptées.
    if (
      logo_url !== undefined &&
      logo_url !== null &&
      logo_url !== ""
    ) {
      if (
        typeof logo_url !== "string" ||
        logo_url.length > LONGUEUR_MAX_LOGO_URL
      ) {
        return res.status(400).json({
          success: false,
          message: "L'adresse du logo est invalide."
        });
      }

      let urlLogo;

      try {
        urlLogo = new URL(logo_url);
      } catch {
        return res.status(400).json({
          success: false,
          message: "L'adresse du logo n'est pas une URL valide."
        });
      }

      if (urlLogo.protocol !== "https:") {
        return res.status(400).json({
          success: false,
          message: "Le logo doit utiliser une adresse HTTPS."
        });
      }
    }

    // Vérifier si une boutique existe déjà.
    const boutiqueExiste = await pool.query(
      `
      SELECT id
      FROM seller_profiles
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId]
    );

    if (boutiqueExiste.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Vous avez déjà une boutique."
      });
    }

    // Créer la boutique.
    const result = await pool.query(
      `
      INSERT INTO seller_profiles (
        user_id,
        nom_boutique,
        categorie,
        quartier,
        localisation,
        description,
        telephone,
        logo_url
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING
        id,
        user_id,
        nom_boutique,
        categorie,
        quartier,
        is_verified,
        localisation,
        description,
        telephone,
        logo_url,
        created_at
      `,
      [
        userId,
        nom_boutique.trim(),
        typeof categorie === "string" && categorie.trim() ? categorie.trim() : null,
        typeof quartier === "string" && quartier.trim() ? quartier.trim() : null,
        localisation.trim(),
        typeof description === "string" && description.trim()
          ? description.trim()
          : null,
        typeof telephone === "string" && telephone.trim()
          ? telephone.trim()
          : null,
        typeof logo_url === "string" && logo_url.trim()
          ? logo_url.trim()
          : null
      ]
    );

    return res.status(201).json({
      success: true,
      message: "Boutique créée avec succès.",
      boutique: result.rows[0]
    });

  } catch (error) {
    // PostgreSQL : violation d'une contrainte UNIQUE.
    // Ce cas peut survenir si deux requêtes créent
    // une boutique simultanément.
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "Vous avez déjà une boutique."
      });
    }

    return repondreErreurServeur(
      res,
      "Erreur création boutique",
      error
    );
  }
};

// ========================================
// OBTENIR MA BOUTIQUE
// ========================================

const obtenirMaBoutique = async (req, res) => {
  const userId = obtenirUserId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: "Authentification invalide."
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        s.id,
        s.user_id,
        s.nom_boutique,
        s.categorie,
        s.ville,
        s.commune,
        s.quartier,
        s.is_verified,
        s.moderation_status,
        s.moderation_review_note,
        s.moderation_reviewed_at,
        s.seller_terms_version,
        s.description,
        s.telephone,
        s.telephone_public,
        s.commercial_requests_enabled,
        s.availability_status,
        s.interaction_visibility,
        s.logo_url,
        s.localisation,
        s.created_at,
        COALESCE(
                NULLIF(s.logo_url, ''),
                NULLIF(m.profile_photo_url, ''),
                NULLIF(u.profile_photo_url, '')
              ) AS profile_photo_url,
        m.cover_photo_url,
        (SELECT COUNT(*)::int FROM seller_follows sf WHERE sf.seller_user_id = s.user_id) AS followers_count,
        (SELECT COUNT(*)::int FROM seller_follows sf WHERE sf.follower_user_id = s.user_id) AS following_count,
        (SELECT COUNT(*)::int FROM products p WHERE p.user_id = s.user_id) AS products_count
      FROM seller_profiles s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
      WHERE s.user_id = $1
      LIMIT 1
      `,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(200).json({
        success: true,
        estVendeur: false,
        boutique: null
      });
    }

    const boutique = {
      ...result.rows[0],
      profile_photo_url: urlPubliquePhotoProfil(result.rows[0].profile_photo_url),
      cover_photo_url: urlPubliquePhotoProfil(result.rows[0].cover_photo_url),
    };
    return res.status(200).json({
      success: true,
      estVendeur: true,
      boutique
    });

  } catch (error) {
    return repondreErreurServeur(
      res,
      "Erreur récupération boutique",
      error
    );
  }
};


const modifierProfilBoutique = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }
  const body = req.body;
  const champs = ["nom_boutique", "categorie", "localisation", "telephone", "description", "telephone_public", "ville", "commune"];
  const modifies = Object.fromEntries(champs.map((champ) => [champ, Object.hasOwn(body, champ)]));
  if (!Object.values(modifies).some(Boolean)) {
    return res.status(400).json({ success: false, message: "Aucune information à modifier." });
  }

  const nom = body.nom_boutique;
  const categorie = body.categorie == null || body.categorie === "" ? null : body.categorie;
  const localisation = body.localisation;
  const telephone = body.telephone == null || body.telephone === "" ? null : body.telephone;
  const description = body.description == null || body.description === "" ? null : body.description;
  const telephonePublic = body.telephone_public;
  const ville = body.ville;
  const commune = body.commune;
  if (modifies.telephone_public && typeof telephonePublic !== "boolean") {
    return res.status(400).json({ success: false, message: "Le choix de visibilité du téléphone est invalide." });
  }
  for (const champ of ['ville', 'commune']) {
    const value = champ === 'ville' ? ville : commune;
    if (modifies[champ] && (typeof value !== 'string' || !value.trim() || value.trim().length > 120)) {
      return res.status(400).json({ success: false, message: `${champ} doit contenir entre 1 et 120 caractères.` });
    }
  }

  if (modifies.nom_boutique && !estTexteValide(nom, LONGUEUR_MAX_NOM)) {
    return res.status(400).json({ success: false, message: "Le nom de la boutique est obligatoire et ne doit pas dépasser 100 caractères." });
  }
  if (modifies.categorie && categorie !== null && !estTexteValide(categorie, LONGUEUR_MAX_CATEGORIE)) {
    return res.status(400).json({ success: false, message: "La catégorie ne doit pas dépasser 80 caractères." });
  }
  if (modifies.localisation && !estTexteValide(localisation, LONGUEUR_MAX_LOCALISATION)) {
    return res.status(400).json({ success: false, message: "La localisation est obligatoire et ne doit pas dépasser 300 caractères." });
  }
  if (modifies.telephone && telephone !== null &&
      (typeof telephone !== "string" || telephone.trim().length > LONGUEUR_MAX_TELEPHONE)) {
    return res.status(400).json({ success: false, message: "Le numéro de téléphone ne doit pas dépasser 30 caractères." });
  }
  if (modifies.description && description !== null &&
      (typeof description !== "string" || description.trim().length > LONGUEUR_MAX_DESCRIPTION)) {
    return res.status(400).json({ success: false, message: "La description ne doit pas dépasser 2000 caractères." });
  }

  try {
    const result = await pool.query(
      `UPDATE seller_profiles
       SET nom_boutique = CASE WHEN $2::boolean THEN $3::varchar ELSE nom_boutique END,
           categorie = CASE WHEN $4::boolean THEN $5::varchar ELSE categorie END,
           localisation = CASE WHEN $6::boolean THEN $7::varchar ELSE localisation END,
           telephone = CASE WHEN $8::boolean THEN $9::varchar ELSE telephone END,
           description = CASE WHEN $10::boolean THEN $11::text ELSE description END,
           telephone_public = CASE WHEN $12::boolean THEN $13::boolean ELSE telephone_public END,
           telephone_public_consent_at = CASE
             WHEN $12::boolean AND $13::boolean THEN NOW()
             WHEN $12::boolean AND NOT $13::boolean THEN NULL
             ELSE telephone_public_consent_at
           END,
           ville = CASE WHEN $14::boolean THEN $15::varchar ELSE ville END,
           commune = CASE WHEN $16::boolean THEN $17::varchar ELSE commune END
       WHERE user_id = $1
       RETURNING id, user_id, nom_boutique, categorie, ville, commune, quartier,
                 is_verified, moderation_status, telephone_public,
                 localisation, description, telephone, logo_url, created_at`,
      [
        userId,
        modifies.nom_boutique,
        typeof nom === "string" ? nom.trim() : null,
        modifies.categorie,
        typeof categorie === "string" ? categorie.trim() : null,
        modifies.localisation,
        typeof localisation === "string" ? localisation.trim() : null,
        modifies.telephone,
        typeof telephone === "string" ? telephone.trim() : null,
        modifies.description,
        typeof description === "string" ? description.trim() : null,
        modifies.telephone_public,
        telephonePublic === true,
        modifies.ville,
        typeof ville === 'string' ? ville.trim() : null,
        modifies.commune,
        typeof commune === 'string' ? commune.trim() : null,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Boutique introuvable." });
    }
    return res.status(200).json({ success: true, boutique: result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur modification boutique", error);
  }
};

const modifierConfidentialiteProfessionnelle = async (req, res) => {
  const userId = obtenirUserId(req);
  if (!userId) return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  const body = req.body || {};
  const keys = Object.keys(body);
  const allowed = ['commercial_requests_enabled', 'availability_status', 'interaction_visibility'];
  if (!keys.length || keys.some((key) => !allowed.includes(key))) {
    return res.status(400).json({ success: false, message: 'Réglages professionnels invalides.' });
  }
  if (Object.hasOwn(body, 'commercial_requests_enabled') && typeof body.commercial_requests_enabled !== 'boolean') {
    return res.status(400).json({ success: false, message: 'La valeur des demandes commerciales doit être booléenne.' });
  }
  if (Object.hasOwn(body, 'availability_status') && !['available', 'unavailable'].includes(body.availability_status)) {
    return res.status(400).json({ success: false, message: 'État de disponibilité invalide.' });
  }
  if (Object.hasOwn(body, 'interaction_visibility') && !['everyone', 'followers', 'nobody'].includes(body.interaction_visibility)) {
    return res.status(400).json({ success: false, message: 'Visibilité des interactions invalide.' });
  }
  const sets = keys.map((key, index) => `${key} = $${index + 2}`).join(', ');
  try {
    const result = await pool.query(
      `UPDATE seller_profiles SET ${sets} WHERE user_id = $1
       RETURNING commercial_requests_enabled, availability_status, interaction_visibility`,
      [userId, ...keys.map((key) => body[key])]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Boutique introuvable.' });
    return res.status(200).json({ success: true, settings: result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, 'Erreur réglages confidentialité professionnelle', error);
  }
};

const modifierProfilAnnuaireVendeur = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ success: false, message: "Données de requête invalides." });
  }
  const modifierCategorie = Object.hasOwn(body, "categorie");
  const modifierQuartier = Object.hasOwn(body, "quartier");
  if (!modifierCategorie && !modifierQuartier) {
    return res.status(400).json({ success: false, message: "Indique la catégorie ou le quartier à modifier." });
  }
  const categorie = body.categorie == null || body.categorie === ""
    ? null
    : body.categorie;
  const quartier = body.quartier == null || body.quartier === ""
    ? null
    : body.quartier;
  if (modifierCategorie && categorie !== null && !estTexteValide(categorie, LONGUEUR_MAX_CATEGORIE)) {
    return res.status(400).json({ success: false, message: "La catégorie ne doit pas dépasser 80 caractères." });
  }
  if (modifierQuartier && quartier !== null && !estTexteValide(quartier, 160)) {
    return res.status(400).json({ success: false, message: "Le quartier ne doit pas dépasser 160 caractères." });
  }
  try {
    const result = await pool.query(
      `UPDATE seller_profiles
       SET categorie = CASE WHEN $2::boolean THEN $3::varchar ELSE categorie END,
           quartier = CASE WHEN $4::boolean THEN $5::varchar ELSE quartier END
       WHERE user_id = $1
       RETURNING id, user_id, nom_boutique, categorie, quartier, is_verified, localisation`,
      [
        userId,
        modifierCategorie,
        typeof categorie === "string" ? categorie.trim() : null,
        modifierQuartier,
        typeof quartier === "string" ? quartier.trim() : null,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Boutique introuvable." });
    }
    return res.status(200).json({ success: true, boutique: result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur modification profil annuaire", error);
  }
};

const SELECT_VENDEURS_ANNUAIRE = `
  SELECT
    s.id,
    s.user_id,
    s.nom_boutique,
    s.categorie,
    s.ville,
    s.commune,
    s.quartier,
    s.localisation,
    s.is_verified,
    s.moderation_status,
    s.commercial_requests_enabled,
    s.availability_status,
    s.interaction_visibility,
    s.created_at,
    CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
    CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,
    COALESCE(NULLIF(s.logo_url, ''), NULLIF(m.profile_photo_url, '')) AS profile_photo_url,
    m.cover_photo_url,
    (SELECT COUNT(*)::int FROM seller_follows sf WHERE sf.seller_user_id = s.user_id) AS followers_count,
    (SELECT COUNT(*)::int FROM products p WHERE p.user_id = s.user_id) AS products_count,
    (SELECT COUNT(DISTINCT ps.user_id)::int
       FROM products p
       JOIN product_supports ps ON ps.product_id = p.id
      WHERE p.user_id = s.user_id) AS soutiens_count,
    (SELECT MAX(p.created_at)
       FROM products p
      WHERE p.user_id = s.user_id) AS latest_product_at,
    (SELECT COUNT(*)::int
       FROM products p
      WHERE p.user_id = s.user_id
        AND p.created_at > COALESCE(
          (SELECT v.last_seen_at
             FROM seller_following_views v
            WHERE v.follower_user_id = $1
              AND v.seller_user_id = s.user_id),
          (SELECT f.created_at
             FROM seller_follows f
            WHERE f.follower_user_id = $1
              AND f.seller_user_id = s.user_id),
          'infinity'::timestamptz
        )) AS new_products_count,
    COALESCE(preview.miniatures, '[]'::json) AS miniatures,
    COALESCE(s.is_verified, FALSE) AS verified,
    (s.created_at >= NOW() - INTERVAL '30 days') AS nouveau,
    EXISTS(
      SELECT 1 FROM seller_follows sf
      WHERE sf.follower_user_id = $1 AND sf.seller_user_id = s.user_id
    ) AS following
  FROM seller_profiles s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
  LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = s.user_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(
      JSON_AGG(JSON_BUILD_OBJECT('id', p.id, 'image_url', p.image_url) ORDER BY p.created_at DESC, p.id DESC),
      '[]'::json
    ) AS miniatures
    FROM (
      SELECT p.id, p.created_at,
        COALESCE((SELECT pi.image_url FROM product_images pi
         WHERE pi.product_id = p.id
         ORDER BY pi.position ASC, pi.id ASC LIMIT 1), p.image_url) AS image_url
      FROM products p
      WHERE p.user_id = s.user_id
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT 3
    ) p
  ) preview ON TRUE
`;

const obtenirAnnuaireVendeurs = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
  const categorie = typeof req.query.categorie === "string" ? req.query.categorie.trim() : null;
  const localisation = typeof req.query.localisation === "string"
    ? req.query.localisation.trim().slice(0, 160)
    : typeof req.query.quartier === "string"
      ? req.query.quartier.trim().slice(0, 160)
      : null;
  const verifies = req.query.verifie === "true";
  const tri = typeof req.query.tri === "string" ? req.query.tri : "recent";
  if (!["recent", "nouveau", "tendance"].includes(tri)) {
    return res.status(400).json({
      success: false,
      message: "Le tri demandé est invalide.",
    });
  }
  const limit = Number.isInteger(Number(req.query.limit))
    ? Math.max(1, Math.min(30, Number(req.query.limit)))
    : 12;
  const offset = Number.isInteger(Number(req.query.offset))
    ? Math.max(0, Number(req.query.offset))
    : 0;
  const termesCategorie = {
    Mode: "(mode|vêtement|vetement|fashion|habillement)",
    Tech: "(tech|technolog|informatique|électronique|electronique|numérique|numerique)",
    "Beauté": "(beauté|beaute|cosmétique|cosmetique|beauty|soin|maquillage)",
    Maison: "(maison|meuble|décoration|decoration|ameublement|mobilier)",
    "Alimentation": "(alimentation|alimentaire|restaurant|food|cuisine|épicerie|epicerie)",
    Sport: "(sport|fitness|football|gym|entraînement|entrainement)",
    Accessoires: "(accessoire|bijou|bijoux|montre|sac|lunette|lunettes)",
  };
  const motif = categorie === "Autres"
    ? "^(?!.*(mode|vêtement|vetement|fashion|habillement|tech|technolog|informatique|électronique|electronique|numérique|numerique|beauté|beaute|cosmétique|cosmetique|beauty|soin|maquillage|maison|meuble|décoration|decoration|ameublement|mobilier|alimentation|alimentaire|restaurant|food|cuisine|épicerie|epicerie|sport|fitness|football|gym|entraînement|entrainement|accessoire|bijou|bijoux|montre|sac|lunette|lunettes)).*$"
    : termesCategorie[categorie] || null;
  if (categorie && categorie !== "Autres" && !motif) {
    return res.status(400).json({
      success: false,
      message: "La catégorie demandée n’est pas prise en charge.",
    });
  }
  try {
    const result = await pool.query(
      `${SELECT_VENDEURS_ANNUAIRE}
       WHERE s.user_id <> $1
         AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
         AND ($2::text = '' OR
           CONCAT_WS(' ', CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.nom ELSE NULL END, CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END, s.nom_boutique, s.categorie, s.ville, s.commune, s.quartier, s.localisation) ILIKE '%' || $2 || '%' OR
           EXISTS (SELECT 1 FROM products p WHERE p.user_id = s.user_id AND p.description ILIKE '%' || $2 || '%'))
         AND ($3::text IS NULL OR COALESCE(s.categorie, '') ~* $3)
         AND (NOT $4::boolean OR s.is_verified = TRUE)
         AND ($5::text IS NULL OR
           COALESCE(s.ville, '') ILIKE '%' || $5 || '%' OR
           COALESCE(s.commune, '') ILIKE '%' || $5 || '%' OR
           COALESCE(s.quartier, '') ILIKE '%' || $5 || '%' OR
           COALESCE(s.localisation, '') ILIKE '%' || $5 || '%')
       ORDER BY
         CASE WHEN $8::text = 'tendance' THEN (
           SELECT COUNT(*) FROM products p
           WHERE p.user_id = s.user_id
             AND p.created_at >= NOW() - INTERVAL '30 days'
         ) END DESC NULLS LAST,
         CASE WHEN $8::text = 'tendance' THEN (
           SELECT COUNT(*) FROM seller_follows sf
           WHERE sf.seller_user_id = s.user_id
         ) END DESC NULLS LAST,
         CASE WHEN $8::text = 'nouveau' THEN s.created_at END DESC NULLS LAST,
         CASE WHEN $8::text = 'recent' THEN (s.created_at >= NOW() - INTERVAL '30 days') END DESC NULLS LAST,
         s.created_at DESC, s.id DESC
       LIMIT $6 OFFSET $7`,
      [userId, q, motif, verifies, localisation || null, limit + 1, offset, tri]
    );
    const hasMore = result.rows.length > limit;
    const vendeurs = (hasMore ? result.rows.slice(0, limit) : result.rows).map((vendeur) => ({
      ...vendeur,
      profile_photo_url: urlPubliquePhotoProfil(vendeur.profile_photo_url),
      cover_photo_url: urlPubliquePhotoProfil(vendeur.cover_photo_url),
    }));
    return res.status(200).json({
      success: true,
      vendeurs,
      has_more: hasMore,
      limit,
      offset,
      tri,
    });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération annuaire vendeurs", error);
  }
};

const obtenirCampagnesDecouverteActives = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: "Authentification invalide.",
    });
  }

  const limite = Number.isInteger(Number(req.query.limit))
    ? Math.max(1, Math.min(10, Number(req.query.limit)))
    : 5;

  try {
    const result = await pool.query(
      `SELECT
         c.id,
         c.title,
         c.subtitle,
         c.image_url,
         c.starts_at,
         c.ends_at,
         c.placement_position,
         s.user_id,
         s.nom_boutique,
         s.categorie,
         s.quartier,
         s.localisation,
         COALESCE(NULLIF(m.profile_photo_url, ''), NULLIF(s.logo_url, '')) AS profile_photo_url,
         m.cover_photo_url,
         EXISTS (
           SELECT 1 FROM seller_follows sf
           WHERE sf.follower_user_id = $1 AND sf.seller_user_id = s.user_id
         ) AS following
       FROM seller_discovery_campaigns c
       JOIN seller_profiles s ON s.user_id = c.seller_user_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       WHERE c.is_active = TRUE
         AND c.starts_at <= NOW()
         AND c.ends_at > NOW()
         AND s.user_id <> $1
         AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
       ORDER BY c.placement_position ASC, c.starts_at DESC, c.id DESC
       LIMIT $2`,
      [userId, limite]
    );
    const campagnes = result.rows.map((campagne) => ({
      ...campagne,
      image_url: urlPubliquePhotoProfil(campagne.image_url),
      profile_photo_url: urlPubliquePhotoProfil(campagne.profile_photo_url),
      cover_photo_url: urlPubliquePhotoProfil(campagne.cover_photo_url),
    }));
    return res.status(200).json({ success: true, campagnes });
  } catch (error) {
    return repondreErreurServeur(
      res,
      "Erreur récupération des campagnes de découverte",
      error
    );
  }
};

// ========================================
// OBTENIR UNE BOUTIQUE PUBLIQUE
// ========================================

const obtenirBoutiquePublique = async (req, res) => {
  const userId = req.params.userId;
  if (!/^[1-9]\d*$/.test(userId) || !Number.isSafeInteger(Number(userId))) {
    return res.status(400).json({ success: false, message: "Identifiant vendeur invalide." });
  }

  try {
    const result = await pool.query(
      `SELECT s.id, s.user_id, s.nom_boutique, s.categorie,
              s.ville, s.commune, s.quartier,
              s.is_verified, s.moderation_status, s.description,
              s.commercial_requests_enabled, s.availability_status, s.interaction_visibility,
              CASE WHEN s.telephone_public AND COALESCE(owner_privacy.show_phone, FALSE) THEN s.telephone ELSE NULL END AS telephone,
              s.telephone_public, s.logo_url, s.localisation, s.created_at,
              CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
              CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,
              COALESCE(NULLIF(s.logo_url, ''), NULLIF(m.profile_photo_url, '')) AS profile_photo_url,
              m.cover_photo_url,
              (SELECT COUNT(*)::int FROM seller_follows sf WHERE sf.seller_user_id = s.user_id) AS followers_count,
              (SELECT COUNT(*)::int FROM seller_follows sf WHERE sf.follower_user_id = s.user_id) AS following_count,
              (SELECT COUNT(*)::int FROM products p WHERE p.user_id = s.user_id) AS products_count
       FROM seller_profiles s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = s.user_id
       WHERE s.user_id = $1
         AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
       LIMIT 1`,
      [Number(userId)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Boutique introuvable." });
    }

    const boutique = {
      ...result.rows[0],
      profile_photo_url: urlPubliquePhotoProfil(result.rows[0].profile_photo_url),
      cover_photo_url: urlPubliquePhotoProfil(result.rows[0].cover_photo_url),
    };
    return res.status(200).json({ success: true, boutique });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération boutique publique", error);
  }
};


// ========================================
// OBTENIR LES AVIS D'UNE BOUTIQUE
// ========================================

const obtenirAvisVendeur = async (req, res) => {
  const userId = req.params.userId;
  if (!/^[1-9]\d*$/.test(userId) || !Number.isSafeInteger(Number(userId))) {
    return res.status(400).json({ success: false, message: "Identifiant vendeur invalide." });
  }
  const limite = Number.isInteger(Number(req.query.limit))
    ? Math.max(1, Math.min(50, Number(req.query.limit)))
    : 20;
  const offset = Number.isInteger(Number(req.query.offset))
    ? Math.max(0, Number(req.query.offset))
    : 0;

  try {
    const [statistiques, avis] = await Promise.all([
      pool.query(
        `SELECT ROUND(AVG(r.note)::numeric, 1) AS note_moyenne,
                COUNT(r.id)::int AS nombre_avis
         FROM seller_profiles s
         LEFT JOIN seller_reviews r ON r.seller_user_id = s.user_id
           AND NOT EXISTS (
             SELECT 1 FROM blocked_users b
             WHERE (b.blocker_user_id = s.user_id AND b.blocked_user_id = r.reviewer_user_id)
                OR (b.blocker_user_id = r.reviewer_user_id AND b.blocked_user_id = s.user_id)
           )
         WHERE s.user_id = $1
           AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
         GROUP BY s.user_id`,
        [Number(userId)]
      ),
      pool.query(
        `SELECT r.id, r.note, r.commentaire, r.created_at,
                CASE WHEN COALESCE(reviewer_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
                CASE WHEN COALESCE(reviewer_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,
                CASE
                  WHEN reviewer_seller.id IS NOT NULL THEN COALESCE(NULLIF(reviewer_media.profile_photo_url, ''), NULLIF(reviewer_seller.logo_url, ''))
                  WHEN COALESCE(reviewer_privacy.show_profile_photo, TRUE) THEN NULLIF(u.profile_photo_url, '')
                  ELSE NULL
                END AS profile_photo_url
         FROM seller_reviews r
         JOIN seller_profiles target_seller ON target_seller.user_id = r.seller_user_id
         JOIN users u ON u.id = r.reviewer_user_id
         LEFT JOIN seller_profiles reviewer_seller ON reviewer_seller.user_id = u.id
         LEFT JOIN seller_profile_media reviewer_media
           ON reviewer_media.seller_profile_id = reviewer_seller.id
         LEFT JOIN privacy_preferences reviewer_privacy ON reviewer_privacy.user_id = u.id
         WHERE r.seller_user_id = $1
           AND NOT EXISTS (
             SELECT 1 FROM blocked_users b
             WHERE (b.blocker_user_id = target_seller.user_id AND b.blocked_user_id = r.reviewer_user_id)
                OR (b.blocker_user_id = r.reviewer_user_id AND b.blocked_user_id = target_seller.user_id)
           )
           AND COALESCE(target_seller.moderation_status, 'legacy') IN ('legacy', 'approved')
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $2 OFFSET $3`,
        [Number(userId), limite, offset]
      ),
    ]);
    if (statistiques.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Boutique introuvable." });
    }
    return res.status(200).json({
      success: true,
      note_moyenne: statistiques.rows[0].note_moyenne,
      nombre_avis: statistiques.rows[0].nombre_avis,
      avis: avis.rows.map((review) => ({
        ...review,
        profile_photo_url: urlPubliquePhotoProfil(review.profile_photo_url),
      })),
      limit: limite,
      offset,
    });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération avis vendeur", error);
  }
};

// ========================================
// GÉNÉRER LES URL D'ENVOI DES PHOTOS
// ========================================

const genererUrlsPhotosProfil = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const { images } = req.body || {};
  if (
    !Array.isArray(images) || images.length < 1 || images.length > 2 ||
    new Set(images.map((image) => image?.type)).size !== images.length ||
    images.some((image) => !image || !["profile", "cover"].includes(image.type) || !FORMATS_IMAGE[image.contentType])
  ) {
    return res.status(400).json({
      success: false,
      message: "Fournis une photo de profil et/ou de couverture au format JPEG, PNG ou WebP."
    });
  }

  if (!BUCKET_NAME || !PUBLIC_URL) {
    return res.status(500).json({ success: false, message: "Configuration Cloudflare R2 manquante." });
  }

  try {
    const vendeur = await pool.query(
      "SELECT id FROM seller_profiles WHERE user_id = $1 LIMIT 1",
      [userId]
    );
    if (vendeur.rows.length === 0) {
      return res.status(403).json({ success: false, message: "Un profil vendeur est requis." });
    }

    const urls = await Promise.all(images.map(async ({ type, contentType }) => {
      const key = `users/${userId}/seller-profile/${type}/${crypto.randomUUID()}.${FORMATS_IMAGE[contentType]}`;
      const uploadUrl = await getSignedUrl(
        r2,
        new PutObjectCommand({ Bucket: BUCKET_NAME, Key: key, ContentType: contentType }),
        { expiresIn: 300 }
      );
      return { type, key, uploadUrl, contentType };
    }));

    return res.status(200).json({ success: true, urls });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur génération URL photos vendeur", error);
  }
};

// ========================================
// ENREGISTRER LES URL DES PHOTOS
// ========================================

const enregistrerPhotosProfil = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const { images } = req.body || {};
  if (
    !Array.isArray(images) || images.length < 1 || images.length > 2 ||
    new Set(images.map((image) => image?.type)).size !== images.length
  ) {
    return res.status(400).json({ success: false, message: "Liste de photos invalide." });
  }

  const client = await pool.connect();
  try {
    const vendeur = await client.query(
      "SELECT id FROM seller_profiles WHERE user_id = $1 LIMIT 1",
      [userId]
    );
    if (vendeur.rows.length === 0) {
      return res.status(403).json({ success: false, message: "Un profil vendeur est requis." });
    }

    if (!BUCKET_NAME || !PUBLIC_URL) {
      return res.status(500).json({ success: false, message: "Configuration Cloudflare R2 manquante." });
    }

    const media = { profile_photo_url: null, cover_photo_url: null };
    for (const image of images) {
      if (
        !image || !["profile", "cover"].includes(image.type) ||
        typeof image.key !== "string" ||
        !image.key.startsWith(`users/${userId}/seller-profile/${image.type}/`)
      ) {
        return res.status(400).json({ success: false, message: "Clé de photo invalide." });
      }

      const objet = await r2.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: image.key }));
      if (!FORMATS_IMAGE[objet.ContentType] || objet.ContentLength > TAILLE_MAX_IMAGE) {
        return res.status(400).json({ success: false, message: "Photo invalide ou trop volumineuse (10 Mo maximum)." });
      }
      media[image.type === "profile" ? "profile_photo_url" : "cover_photo_url"] = `${PUBLIC_URL}/${image.key}`;
    }

    const result = await client.query(
      `INSERT INTO seller_profile_media (seller_profile_id, profile_photo_url, cover_photo_url)
       VALUES ($1, $2, $3)
       ON CONFLICT (seller_profile_id) DO UPDATE SET
         profile_photo_url = COALESCE(EXCLUDED.profile_photo_url, seller_profile_media.profile_photo_url),
         cover_photo_url = COALESCE(EXCLUDED.cover_photo_url, seller_profile_media.cover_photo_url),
         updated_at = NOW()
       RETURNING profile_photo_url, cover_photo_url, updated_at`,
      [vendeur.rows[0].id, media.profile_photo_url, media.cover_photo_url]
    );

    return res.status(200).json({ success: true, photos: result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur enregistrement photos vendeur", error);
  } finally {
    client.release();
  }
};

const obtenirVendeursSuivis = async (req, res) => {
  const userId = obtenirUserId(req);
  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: "Authentification invalide.",
    });
  }

  try {
    const result = await pool.query(
      `SELECT seller_user_id
       FROM seller_follows sf
       JOIN seller_profiles s ON s.user_id = sf.seller_user_id
       WHERE sf.follower_user_id = $1
         AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
       ORDER BY sf.created_at DESC`,
      [userId]
    );
    const vendeurIds = result.rows.map((row) => row.seller_user_id);
    const vendeurs = vendeurIds.length === 0
      ? []
      : (await pool.query(
          `${SELECT_VENDEURS_ANNUAIRE}
           WHERE s.user_id = ANY($2::int[])
             AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')
           ORDER BY ARRAY_POSITION($2::int[], s.user_id)`,
          [userId, vendeurIds]
        )).rows.map((vendeur) => ({
          ...vendeur,
          profile_photo_url: urlPubliquePhotoProfil(vendeur.profile_photo_url),
          cover_photo_url: urlPubliquePhotoProfil(vendeur.cover_photo_url),
          has_new_posts: Number(vendeur.new_products_count) > 0,
        }));
    return res.status(200).json({
      success: true,
      vendeur_ids: vendeurIds,
      vendeurs,
    });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération vendeurs suivis", error);
  }
};

const marquerActiviteSuivieCommeVue = async (req, res) => {
  const followerId = obtenirUserId(req);
  const sellerId = validerUserIdVendeur(req);
  if (followerId === null || sellerId === null) {
    return res.status(400).json({
      success: false,
      message: "Identifiant invalide.",
    });
  }

  try {
    const result = await pool.query(
      `INSERT INTO seller_following_views (follower_user_id, seller_user_id, last_seen_at)
       SELECT $1, $2, NOW()
       WHERE EXISTS (
         SELECT 1 FROM seller_follows
         WHERE follower_user_id = $1 AND seller_user_id = $2
       )
       ON CONFLICT (follower_user_id, seller_user_id)
       DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at
       RETURNING last_seen_at`,
      [followerId, sellerId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Cette boutique ne fait pas partie de vos suivis.",
      });
    }
    return res.status(200).json({
      success: true,
      last_seen_at: result.rows[0].last_seen_at,
    });
  } catch (error) {
    return repondreErreurServeur(
      res,
      "Erreur enregistrement de l’activité consultée",
      error
    );
  }
};

const validerUserIdVendeur = (req) => {
  const id = req.params.userId;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    return null;
  }
  return Number(id);
};

const obtenirEtatSuiviVendeur = async (req, res) => {
  const followerId = obtenirUserId(req);
  const sellerId = validerUserIdVendeur(req);
  if (followerId === null || sellerId === null) {
    return res.status(400).json({ success: false, message: "Identifiant invalide." });
  }

  try {
    const seller = await pool.query(
      `SELECT 1 FROM seller_profiles
       WHERE user_id = $1
         AND (COALESCE(moderation_status, 'legacy') IN ('legacy', 'approved') OR $2::boolean = FALSE)
       LIMIT 1`,
      [sellerId, req.method === "PUT"]
    );
    if (seller.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Vendeur introuvable." });
    }

    const result = await pool.query(
      `SELECT
         EXISTS(
           SELECT 1 FROM seller_follows
           WHERE follower_user_id = $1 AND seller_user_id = $2
         ) AS following,
         (SELECT COUNT(*)::int FROM seller_follows WHERE seller_user_id = $2) AS followers_count`,
      [followerId, sellerId]
    );
    return res.status(200).json({ success: true, ...result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur état suivi vendeur", error);
  }
};

const modifierSuiviVendeur = async (req, res) => {
  const followerId = obtenirUserId(req);
  const sellerId = validerUserIdVendeur(req);
  if (followerId === null || sellerId === null) {
    return res.status(400).json({ success: false, message: "Identifiant invalide." });
  }
  if (req.method === "PUT" && followerId === sellerId) {
    return res.status(400).json({
      success: false,
      message: "Vous ne pouvez pas vous suivre vous-même.",
    });
  }

  try {
    const seller = await pool.query(
      `SELECT moderation_status, interaction_visibility FROM seller_profiles WHERE user_id = $1 LIMIT 1`,
      [sellerId]
    );
    if (seller.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Vendeur introuvable." });
    }

    if (req.method === "PUT") {
      const relationBloquee = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM blocked_users
           WHERE (blocker_user_id = $1 AND blocked_user_id = $2)
              OR (blocker_user_id = $2 AND blocked_user_id = $1)
         ) AS blocked`,
        [followerId, sellerId]
      );
      if (relationBloquee.rows[0]?.blocked) {
        return res.status(403).json({ success: false, message: "Cette interaction n’est pas autorisée." });
      }
      const suivi = await pool.query(
        `INSERT INTO seller_follows (follower_user_id, seller_user_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING follower_user_id`,
        [followerId, sellerId]
      );
      if (suivi.rowCount) {
        signalerNotificationInterne({ recipientId: sellerId, actorId: followerId,
          type: 'seller_new_follower', entityId: followerId,
          metadata: { seller_user_id: sellerId },
          dedupeKey: `follower:${sellerId}:${followerId}:${crypto.randomUUID()}` });
      }
    } else {
      await pool.query(
        "DELETE FROM seller_follows WHERE follower_user_id = $1 AND seller_user_id = $2",
        [followerId, sellerId]
      );
    }

    const result = await pool.query(
      `SELECT
         EXISTS(
           SELECT 1 FROM seller_follows
           WHERE follower_user_id = $1 AND seller_user_id = $2
         ) AS following,
         (SELECT COUNT(*)::int FROM seller_follows WHERE seller_user_id = $2) AS followers_count`,
      [followerId, sellerId]
    );
    return res.status(200).json({ success: true, ...result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur modification suivi vendeur", error);
  }
};

// ========================================
// OBTENIR TOUTES LES PHOTOS D'UN VENDEUR
// ========================================

const obtenirPhotosVendeur = async (req, res) => {
  const userId = req.params.userId;
  if (!/^[1-9]\d*$/.test(userId) || !Number.isSafeInteger(Number(userId))) {
    return res.status(400).json({
      success: false,
      message: "Identifiant vendeur invalide.",
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         COUNT(DISTINCT p.id)::int AS total_publications,
         COUNT(pi.id)::int AS total_photos,
         COALESCE(
           JSON_AGG(
             JSON_BUILD_OBJECT(
               'photo_id', pi.id,
               'product_id', p.id,
               'image_url', pi.image_url,
               'position', pi.position,
               'description', p.description,
               'created_at', p.created_at
             ) ORDER BY p.created_at DESC, p.id DESC, pi.position ASC, pi.id ASC
           ) FILTER (WHERE pi.id IS NOT NULL),
           '[]'::json
         ) AS photos
       FROM products p
       INNER JOIN seller_profiles s ON s.user_id = p.user_id
       LEFT JOIN product_images pi ON pi.product_id = p.id
       WHERE p.user_id = $1
         AND COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved')`,
      [Number(userId)]
    );

    const donnees = result.rows[0];
    return res.status(200).json({
      success: true,
      user_id: Number(userId),
      total_publications: donnees.total_publications,
      total_photos: donnees.total_photos,
      photos: donnees.photos,
    });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération photos vendeur", error);
  }
};

// ========================================
// OBTENIR LES PRODUITS D'UN VENDEUR
// ========================================

const obtenirProduitsVendeur = async (req, res) => {
  const userId = req.params.userId;
  if (!/^[1-9]\d*$/.test(userId) || !Number.isSafeInteger(Number(userId))) {
    return res.status(400).json({
      success: false,
      message: "Identifiant vendeur invalide.",
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         p.id,
         p.user_id,
         p.description,
         p.created_at,
         (SELECT COUNT(*)::int FROM product_supports ps WHERE ps.product_id = p.id) AS soutiens,
         (SELECT COUNT(*)::int FROM product_comments pc WHERE pc.product_id = p.id AND COALESCE((SELECT pp.comments_enabled FROM privacy_preferences pp WHERE pp.user_id = p.user_id), TRUE)) AS commentaires,
         (SELECT COUNT(*)::int FROM product_shares ps WHERE ps.product_id = p.id) AS partages,
         EXISTS (
           SELECT 1 FROM product_supports ps_me
           WHERE ps_me.product_id = p.id AND ps_me.user_id = $2
         ) AS a_soutenu,
         CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
         CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,
         COALESCE(NULLIF(m.profile_photo_url, ''), NULLIF(s.logo_url, '')) AS profile_photo_url,
         s.nom_boutique,
         s.logo_url,
         s.localisation,
         COALESCE(
           JSON_AGG(
             JSON_BUILD_OBJECT(
               'id', pi.id,
               'image_url', pi.image_url,
               'position', pi.position
             ) ORDER BY pi.position, pi.id
           ) FILTER (WHERE pi.id IS NOT NULL),
           CASE WHEN p.image_url IS NULL THEN '[]'::json
                ELSE JSON_BUILD_ARRAY(JSON_BUILD_OBJECT('image_url', p.image_url, 'position', 0))
           END
         ) AS images,
         COALESCE(
           (SELECT pi.image_url FROM product_images pi
            WHERE pi.product_id = p.id
            ORDER BY pi.position, pi.id LIMIT 1),
           p.image_url
         ) AS cover_image_url
       FROM products p
       INNER JOIN users u ON p.user_id = u.id
       INNER JOIN seller_profiles s ON p.user_id = s.user_id
       LEFT JOIN product_images pi ON p.id = pi.product_id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = p.user_id
       WHERE p.user_id = $1
         AND (COALESCE(s.moderation_status, 'legacy') IN ('legacy', 'approved') OR p.user_id = $2)
       GROUP BY p.id, u.id, s.id, m.profile_photo_url, owner_privacy.show_name
       ORDER BY p.created_at DESC, p.id DESC`,
      [Number(userId), obtenirUserId(req)]
    );

    return res.status(200).json({
      success: true,
      user_id: Number(userId),
      total: result.rows.length,
      products: result.rows.map((produit) => ({
        ...produit,
        images: (Array.isArray(produit.images) ? produit.images : []).map((image) => ({
          ...image,
          image_url: urlPubliquePhotoProfil(image.image_url),
        })),
        cover_image_url: urlPubliquePhotoProfil(produit.cover_image_url),
        profile_photo_url: urlPubliquePhotoProfil(produit.profile_photo_url),
      })),
    });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération produits vendeur", error);
  }
};

// ========================================
// EXPORTS
// ========================================

module.exports = {
  creerBoutique,
  obtenirMaBoutique,
  modifierProfilBoutique,
  obtenirBoutiquePublique,
  obtenirAvisVendeur,
  obtenirAnnuaireVendeurs,
  obtenirCampagnesDecouverteActives,
  modifierProfilAnnuaireVendeur,
  genererUrlsPhotosProfil,
  enregistrerPhotosProfil,
  obtenirPhotosVendeur,
  obtenirEtatSuiviVendeur,
  modifierSuiviVendeur,
  obtenirVendeursSuivis,
  marquerActiviteSuivieCommeVue,
  obtenirProduitsVendeur,
  modifierConfidentialiteProfessionnelle,
};
