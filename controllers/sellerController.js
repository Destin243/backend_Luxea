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

    if (!estTexteValide(categorie, LONGUEUR_MAX_CATEGORIE)) {
      return res.status(400).json({
        success: false,
        message: "La catégorie de la boutique est obligatoire et ne doit pas dépasser 80 caractères."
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
        localisation,
        description,
        telephone,
        logo_url
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING
        id,
        user_id,
        nom_boutique,
        categorie,
        localisation,
        description,
        telephone,
        logo_url,
        created_at
      `,
      [
        userId,
        nom_boutique.trim(),
        categorie.trim(),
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
        s.description,
        s.telephone,
        s.logo_url,
        s.localisation,
        s.created_at,
        m.profile_photo_url,
        m.cover_photo_url
      FROM seller_profiles s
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

    return res.status(200).json({
      success: true,
      estVendeur: true,
      boutique: result.rows[0]
    });

  } catch (error) {
    return repondreErreurServeur(
      res,
      "Erreur récupération boutique",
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
      `SELECT s.id, s.user_id, s.nom_boutique, s.categorie, s.description, s.telephone,
              s.logo_url, s.localisation, s.created_at,
              m.profile_photo_url, m.cover_photo_url,
              u.nom, u.prenom, u.universite
       FROM seller_profiles s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       WHERE s.user_id = $1 LIMIT 1`,
      [Number(userId)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Boutique introuvable." });
    }

    return res.status(200).json({ success: true, boutique: result.rows[0] });
  } catch (error) {
    return repondreErreurServeur(res, "Erreur récupération boutique publique", error);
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
         u.nom,
         u.prenom,
         s.nom_boutique,
         s.logo_url,
         s.localisation,
         COALESCE(
           JSON_AGG(
             JSON_BUILD_OBJECT(
               'id', pi.id,
               'image_url', pi.image_url,
               'position', pi.position
             ) ORDER BY pi.position
           ) FILTER (WHERE pi.id IS NOT NULL),
           '[]'::json
         ) AS images
       FROM products p
       INNER JOIN users u ON p.user_id = u.id
       INNER JOIN seller_profiles s ON p.user_id = s.user_id
       LEFT JOIN product_images pi ON p.id = pi.product_id
       WHERE p.user_id = $1
       GROUP BY p.id, u.id, s.id
       ORDER BY p.created_at DESC, p.id DESC`,
      [Number(userId)]
    );

    return res.status(200).json({
      success: true,
      user_id: Number(userId),
      total: result.rows.length,
      products: result.rows,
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
  obtenirBoutiquePublique,
  genererUrlsPhotosProfil,
  enregistrerPhotosProfil,
  obtenirProduitsVendeur,
};
