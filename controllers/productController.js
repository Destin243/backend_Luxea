const pool = require('../config/database');
const crypto = require('crypto');

const {
  PutObjectCommand,
  HeadObjectCommand,
} = require('@aws-sdk/client-s3');

const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const r2 = require('../config/r2');

const BUCKET_NAME = process.env.R2_BUCKET_NAME;
const PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');
const { signalerNotificationInterne } = require('../services/notificationService');

const interactionVendeurAutorisee = async (actorId, sellerId) => {
  const result = await pool.query(
    `SELECT s.availability_status, s.interaction_visibility,
       EXISTS(SELECT 1 FROM seller_follows f WHERE f.follower_user_id=$1 AND f.seller_user_id=$2) AS follower
     FROM seller_profiles s WHERE s.user_id=$2 AND COALESCE(s.moderation_status,'legacy') IN ('legacy','approved')`,
    [actorId, sellerId]
  );
  if (!result.rowCount) return true;
  const { availability_status, interaction_visibility, follower } = result.rows[0];
  return availability_status !== 'unavailable' && interaction_visibility !== 'nobody' &&
    (interaction_visibility !== 'followers' || follower);
};

const urlPubliquePhoto = (url) => {
  if (typeof url !== 'string' || !url.trim()) return null;
  const valeur = url.trim();
  if (/^https?:\/\//i.test(valeur)) {
    try {
      const parsed = new URL(valeur);
      // Les anciennes publications peuvent contenir l'endpoint S3 privé de R2
      // au lieu du domaine de lecture publique du bucket.
      if (parsed.hostname.endsWith('.r2.cloudflarestorage.com') && PUBLIC_URL) {
        let key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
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
  return PUBLIC_URL ? `${PUBLIC_URL}/${valeur.replace(/^\/+/, '')}` : null;
};

const LONGUEUR_MAX_DESCRIPTION = 5000;
const LONGUEUR_MAX_COMMENTAIRE = 2000;
const NOMBRE_MAX_IMAGES = 10;

// =====================================================
// FONCTIONS UTILITAIRES
// =====================================================

const estIdValide = (id) => {
  if (typeof id !== 'number' && typeof id !== 'string') {
    return false;
  }

  const valeur = String(id);

  if (!/^[1-9]\d*$/.test(valeur)) {
    return false;
  }

  const nombre = Number(valeur);

  return Number.isSafeInteger(nombre) && nombre > 0;
};

const obtenirUserId = (req) => {
  const id = req.user?.id;

  return estIdValide(id) ? Number(id) : null;
};

const obtenirProductId = (req) => {
  const id = req.params.id;

  return estIdValide(id) ? Number(id) : null;
};

const gererErreurServeur = (res, operation, error) => {
  console.error(`${operation} :`, error.message);

  if (!res.headersSent) {
    return res.status(500).json({
      success: false,
      message: 'Une erreur serveur est survenue.',
    });
  }
};

const genererUrlsPresignees = async (req, res) => {
  try {
    const userId = obtenirUserId(req);

    if (userId === null) {
      return res.status(401).json({
        success: false,
        message: "Authentification invalide.",
      });
    }

    const { images } = req.body;

    if (
      !Array.isArray(images) ||
      images.length === 0 ||
      images.length > NOMBRE_MAX_IMAGES
    ) {
      return res.status(400).json({
        success: false,
        message: "Tu dois fournir entre 1 et 10 images.",
      });
    }

    if (!BUCKET_NAME) {
      return res.status(500).json({
        success: false,
        message: "Configuration R2 manquante.",
      });
    }

    const extensions = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };

    const vendeur = await pool.query(
      `SELECT id FROM seller_profiles
       WHERE user_id = $1 LIMIT 1`,
      [userId]
    );

    if (vendeur.rows.length === 0) {
      return res.status(403).json({
        success: false,
        message: "Tu dois avoir une boutique pour publier.",
      });
    }

    const urls = [];

    for (const image of images) {
      if (
        !image ||
        typeof image.contentType !== "string" ||
        !extensions[image.contentType]
      ) {
        return res.status(400).json({
          success: false,
          message: "Format d'image non autorisé.",
        });
      }

        const key =
  `users/${userId}/products/${crypto.randomUUID()}.${extensions[image.contentType]}`;

      const command = new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        ContentType: image.contentType,
      });

      const uploadUrl = await getSignedUrl(r2, command, {
        expiresIn: 300,
      });

      urls.push({
        key,
        uploadUrl,
        contentType: image.contentType,
      });
    }

    return res.status(200).json({
      success: true,
      urls,
    });

  } catch (error) {
    console.error(
      "Erreur génération URL présignée :",
      error
    );

    return res.status(500).json({
      success: false,
      message: "Impossible de générer les URL présignées.",
    });
  }
};

const finaliserPublication = async (req, res) => {
  let client;
  let transactionDemarree = false;

  try {
    client = await pool.connect();
    const userId = obtenirUserId(req);

    if (userId === null) {
      return res.status(401).json({
        success: false,
        message: "Authentification invalide.",
      });
    }

    const { description, imageKeys } = req.body;

    // Vérification de la description
    if (
      typeof description !== "string" ||
      description.trim().length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: "La description est obligatoire.",
      });
    }

    const descriptionNettoyee = description.trim();

    if (descriptionNettoyee.length > LONGUEUR_MAX_DESCRIPTION) {
      return res.status(400).json({
        success: false,
        message: `La description ne peut pas dépasser ${LONGUEUR_MAX_DESCRIPTION} caractères.`,
      });
    }

    // Vérification du nombre d'images
    if (
      !Array.isArray(imageKeys) ||
      imageKeys.length === 0 ||
      imageKeys.length > NOMBRE_MAX_IMAGES
    ) {
      return res.status(400).json({
        success: false,
        message: "Tu dois fournir entre 1 et 10 images.",
      });
    }

    if (!BUCKET_NAME || !PUBLIC_URL) {
      return res.status(500).json({
        success: false,
        message: "Configuration R2 manquante.",
      });
    }

    // Vérifier que les clés appartiennent à l'utilisateur
    const regexCle = new RegExp(
      `^users/${userId}/products/[a-f0-9-]{36}\\.(jpg|png|webp)$`,
      "i"
    );

    if (
      imageKeys.some(
        (key) => typeof key !== "string" || !regexCle.test(key)
      ) ||
      new Set(imageKeys).size !== imageKeys.length
    ) {
      return res.status(400).json({
        success: false,
        message: "Une ou plusieurs clés d'images sont invalides.",
      });
    }

    // Vérifier que l'utilisateur possède une boutique
    const vendeur = await client.query(
      `SELECT id FROM seller_profiles
       WHERE user_id = $1 LIMIT 1`,
      [userId]
    );

    if (vendeur.rows.length === 0) {
      return res.status(403).json({
        success: false,
        message: "Tu dois avoir une boutique pour publier.",
      });
    }

    // Vérifier la présence réelle des images dans R2
    const resultatsImages = await Promise.all(imageKeys.map((key) =>
      r2.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: key }))
    ));
    for (const resultat of resultatsImages) {
      if (
        !["image/jpeg", "image/png", "image/webp"].includes(
          resultat.ContentType
        )
      ) {
        return res.status(400).json({
          success: false,
          message: "Le format d'une image n'est pas autorisé.",
        });
      }
    }

    // Début de la transaction PostgreSQL
    await client.query("BEGIN");
    transactionDemarree = true;

    const produit = await client.query(
      `INSERT INTO products (user_id, description, image_url)
       VALUES ($1, $2, NULL)
       RETURNING id, user_id, description, created_at`,
      [userId, descriptionNettoyee]
    );

    const produitId = produit.rows[0].id;

    // Enregistrer les références des images
    for (let i = 0; i < imageKeys.length; i++) {
      const imageUrl = `${PUBLIC_URL}/${imageKeys[i]}`;

      await client.query(
        `INSERT INTO product_images
         (product_id, image_url, position)
         VALUES ($1, $2, $3)`,
        [produitId, imageUrl, i + 1]
      );
    }

    await client.query("COMMIT");
    transactionDemarree = false;

    pool.query('SELECT follower_user_id FROM seller_follows WHERE seller_user_id = $1', [userId])
      .then(({ rows }) => rows.forEach(({ follower_user_id }) => signalerNotificationInterne({
        recipientId: Number(follower_user_id), actorId: userId,
        type: 'new_publication', entityId: Number(produitId),
        dedupeKey: `publication:${produitId}:${follower_user_id}`,
        metadata: { product_id: Number(produitId), seller_user_id: userId },
      })))
      .catch(() => {});

    return res.status(201).json({
      success: true,
      message: "Publication créée avec succès.",
      product: produit.rows[0],
      images: imageKeys.map((key, index) => ({
        image_url: `${PUBLIC_URL}/${key}`,
        position: index + 1,
      })),
    });

  } catch (error) {
    if (transactionDemarree && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Erreur rollback publication :", rollbackError);
      }
    }

    console.error("Erreur finalisation publication :", error);

    return res.status(500).json({
      success: false,
      message: "Impossible de finaliser la publication.",
    });

  } finally {
    client?.release();
  }
};

// =====================================================
// RÉCUPÉRER LES PUBLICATIONS
// =====================================================

const obtenirProduits = async (req, res) => {
  const limitValue = req.query.limit === undefined ? 10 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 ||
    !Number.isSafeInteger(offset) || offset < 0) {
    return res.status(400).json({ success: false, message: "Paramètres limit ou offset invalides." });
  }
  const limit = Math.min(limitValue, 30);
  const userId = obtenirUserId(req);

  try {
    const [result, totalResult] = await Promise.all([
      pool.query(
      `
      SELECT
        p.id,
        p.user_id,
        p.description,
        p.created_at,

        (
          SELECT COUNT(*)::int
          FROM product_supports ps
          WHERE ps.product_id = p.id
        ) AS soutiens,

        (
          SELECT COUNT(*)::int
          FROM product_comments pc
          WHERE pc.product_id = p.id
            AND COALESCE((SELECT pp.comments_enabled FROM privacy_preferences pp WHERE pp.user_id = p.user_id), TRUE)
        ) AS commentaires,

        (
          SELECT COUNT(*)::int
          FROM product_shares ps
          WHERE ps.product_id = p.id
        ) AS partages,

        EXISTS (
          SELECT 1
          FROM product_supports ps_me
          WHERE ps_me.product_id = p.id
            AND ps_me.user_id = $3
        ) AS a_soutenu,

        CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
        CASE WHEN COALESCE(owner_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,

        s.nom_boutique,
        s.logo_url,
        COALESCE(NULLIF(m.profile_photo_url, ''), NULLIF(s.logo_url, '')) AS profile_photo_url,
        s.localisation,

        COALESCE(
          JSON_AGG(
            JSON_BUILD_OBJECT(
              'id', pi.id,
              'image_url', pi.image_url,
              'position', pi.position
            )
            ORDER BY pi.position
          ) FILTER (WHERE pi.id IS NOT NULL),
          '[]'::json
        ) AS images

      FROM products p

      INNER JOIN users u
        ON p.user_id = u.id

      INNER JOIN seller_profiles s
        ON p.user_id = s.user_id

      LEFT JOIN product_images pi
        ON p.id = pi.product_id

      LEFT JOIN seller_profile_media m
        ON m.seller_profile_id = s.id
      LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = p.user_id

      GROUP BY
        p.id,
        u.id,
        s.id,
        m.profile_photo_url,
        owner_privacy.show_name

      ORDER BY p.created_at DESC, p.id DESC
      LIMIT $1 OFFSET $2
      `,
      [limit, offset, userId]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM products p
         INNER JOIN seller_profiles s ON s.user_id = p.user_id`
      ),
    ]);

    const produits = result.rows.map((produit) => ({
      ...produit,
      images: (Array.isArray(produit.images) ? produit.images : []).map((image) => ({
        ...image,
        image_url: urlPubliquePhoto(image.image_url),
      })),
      profile_photo_url: urlPubliquePhoto(produit.profile_photo_url),
    }));
    const total = totalResult.rows[0].total;
    const nextOffset = offset + result.rows.length;
    return res.status(200).json({
      success: true,
      products: produits,
      total,
      limit,
      offset,
      next_offset: nextOffset,
      has_more: nextOffset < total,
    });

    

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur récupération produits',
      error
    );
  }
};

// SOUTENIR / RETIRER LE SOUTIEN


const soutenirProduit = async (req, res) => {
  const userId = obtenirUserId(req);
  const productId = obtenirProductId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  if (productId === null) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de publication invalide.',
    });
  }

  let client;
  let transactionCommencee = false;

  try {
    client = await pool.connect();

    await client.query('BEGIN');
    transactionCommencee = true;

    // Verrouiller la publication pour sérialiser les
    // changements de soutien portant sur cette publication.
    const produit = await client.query(
      `
      SELECT id, user_id
      FROM products
      WHERE id = $1
      FOR UPDATE
      `,
      [productId]
    );

    if (produit.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionCommencee = false;

      return res.status(404).json({
        success: false,
        message: 'Publication introuvable.',
      });
    }

    const soutien = await client.query(
      `
      SELECT id
      FROM product_supports
      WHERE product_id = $1
        AND user_id = $2
      LIMIT 1
      `,
      [productId, userId]
    );

    const relationBloquee = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM blocked_users
         WHERE (blocker_user_id = $1 AND blocked_user_id = $2)
            OR (blocker_user_id = $2 AND blocked_user_id = $1)
       ) AS blocked`,
      [userId, produit.rows[0].user_id]
    );
    if (
      relationBloquee.rows[0]?.blocked &&
      soutien.rows.length === 0 &&
      req.method !== 'DELETE'
    ) {
      await client.query('ROLLBACK');
      transactionCommencee = false;
      return res.status(403).json({
        success: false,
        message: 'Cette interaction n’est pas autorisée.',
      });
    }

    const doitSoutenir = req.method === 'PUT'
      ? true
      : req.method === 'DELETE'
        ? false
        : soutien.rows.length === 0;
    let aSoutenu = soutien.rows.length > 0;
    let nouveauSoutien = false;

    if (soutien.rows.length > 0 && !doitSoutenir) {
      await client.query(
        `
        DELETE FROM product_supports
        WHERE product_id = $1
          AND user_id = $2
        `,
        [productId, userId]
      );

      aSoutenu = false;
    } else if (soutien.rows.length === 0 && doitSoutenir) {
      if (!await interactionVendeurAutorisee(userId, Number(produit.rows[0].user_id))) {
        await client.query('ROLLBACK');
        transactionCommencee = false;
        return res.status(403).json({ success: false, message: 'Ce vendeur limite actuellement les interactions.' });
      }
      await client.query(
        `
        INSERT INTO product_supports (product_id, user_id)
        VALUES ($1, $2)
        `,
        [productId, userId]
      );

      aSoutenu = true;
      nouveauSoutien = true;
    }

    const compteur = await client.query(
      `
      SELECT COUNT(*)::int AS soutiens
      FROM product_supports
      WHERE product_id = $1
      `,
      [productId]
    );

    await client.query('COMMIT');
    transactionCommencee = false;

    if (nouveauSoutien) {
      signalerNotificationInterne({ recipientId: Number(produit.rows[0].user_id), actorId: userId,
        type: 'support', entityId: productId, metadata: { product_id: productId }, dedupeKey: `support:${productId}:${userId}:${crypto.randomUUID()}` });
    }
    return res.status(200).json({
      success: true,
      message: aSoutenu
        ? 'Publication soutenue.'
        : 'Soutien retiré.',
      soutiens: compteur.rows[0].soutiens,
      aSoutenu,
    });

  } catch (error) {
    if (client && transactionCommencee) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          'Erreur annulation du soutien :',
          rollbackError.message
        );
      }
    }

    return gererErreurServeur(
      res,
      'Erreur soutien publication',
      error
    );

  } finally {
    if (client) {
      client.release();
    }
  }
};

// Enregistrer un partage et renvoyer le compteur de la publication.
const enregistrerPartageProduit = async (req, res) => {
  const userId = obtenirUserId(req);
  const productId = obtenirProductId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  if (productId === null) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de publication invalide.',
    });
  }

  try {
    const insertion = await pool.query(
      `INSERT INTO product_shares (product_id, user_id)
       SELECT id, $2 FROM products WHERE id = $1
       RETURNING product_id`,
      [productId, userId]
    );

    if (insertion.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Publication introuvable.',
      });
    }

    const compteur = await pool.query(
      `SELECT COUNT(*)::int AS partages
       FROM product_shares WHERE product_id = $1`,
      [productId]
    );

    return res.status(200).json({
      success: true,
      partages: compteur.rows[0].partages,
    });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur enregistrement partage', error);
  }
};

// =====================================================
// AJOUTER UN COMMENTAIRE
// =====================================================

const ajouterCommentaire = async (req, res) => {
  const userId = obtenirUserId(req);
  const productId = obtenirProductId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  if (productId === null) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de publication invalide.',
    });
  }

  try {
    const commentaire = req.body?.commentaire;

    if (typeof commentaire !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Le commentaire doit être du texte.',
      });
    }

    const commentaireNettoye = commentaire.trim();
    const parentId = req.body?.parent_comment_id == null
      ? null
      : Number(req.body.parent_comment_id);
    if (parentId !== null && (!Number.isSafeInteger(parentId) || parentId < 1)) {
      return res.status(400).json({ success: false, message: 'Commentaire parent invalide.' });
    }

    if (commentaireNettoye.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Le commentaire est obligatoire.',
      });
    }

    if (commentaireNettoye.length > LONGUEUR_MAX_COMMENTAIRE) {
      return res.status(400).json({
        success: false,
        message: `Le commentaire ne peut pas dépasser ${LONGUEUR_MAX_COMMENTAIRE} caractères.`,
      });
    }

    const produit = await pool.query(
      `
      SELECT p.id, p.user_id,
             COALESCE(pp.comments_enabled, TRUE) AS comments_enabled,
             EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_user_id = $2 AND b.blocked_user_id = p.user_id)
                  OR (b.blocker_user_id = p.user_id AND b.blocked_user_id = $2)
             ) AS blocked
      FROM products p
      LEFT JOIN privacy_preferences pp ON pp.user_id = p.user_id
      WHERE p.id = $1
      LIMIT 1
      `,
      [productId, userId]
    );

    if (produit.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Publication introuvable.',
      });
    }
    if (produit.rows[0].blocked) {
      return res.status(403).json({ success: false, message: 'Cette interaction n’est pas autorisée.' });
    }
    if (!produit.rows[0].comments_enabled) {
      return res.status(403).json({ success: false, message: 'Les commentaires sont désactivés pour cette publication.' });
    }
    if (!await interactionVendeurAutorisee(userId, Number(produit.rows[0].user_id))) {
      return res.status(403).json({ success: false, message: 'Ce vendeur limite actuellement les interactions.' });
    }

    if (parentId !== null) {
      const parent = await pool.query(
        'SELECT id FROM product_comments WHERE id=$1 AND product_id=$2',
        [parentId, productId]
      );
      if (!parent.rowCount) {
        return res.status(404).json({ success: false, message: 'Commentaire parent introuvable.' });
      }
    }

    const result = await pool.query(
      `
      INSERT INTO product_comments (product_id, user_id, commentaire, parent_comment_id)
      VALUES ($1, $2, $3, $4)
      RETURNING id, product_id, user_id, commentaire, parent_comment_id, created_at
      `,
      [productId, userId, commentaireNettoye, parentId]
    );

    signalerNotificationInterne({ recipientId: Number(produit.rows[0].user_id), actorId: userId,
      type: 'comment', entityId: Number(result.rows[0].id), metadata: { product_id: productId }, dedupeKey: `comment:${result.rows[0].id}` });
    const compteur = await pool.query(
      `
      SELECT COUNT(*)::int AS commentaires
      FROM product_comments
      WHERE product_id = $1
      `,
      [productId]
    );

    return res.status(201).json({
      success: true,
      message: 'Commentaire ajouté avec succès.',
      comment: result.rows[0],
      commentaires: compteur.rows[0].commentaires,
    });

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur ajout commentaire',
      error
    );
  }
};

// =====================================================
// RÉCUPÉRER LES COMMENTAIRES
// =====================================================

const modifierCommentaire = async (req, res) => {
  const userId = obtenirUserId(req);
  const productId = obtenirProductId(req);
  const commentId = Number(req.params.commentId);
  const texte = req.body?.commentaire;
  if (productId === null || !Number.isSafeInteger(commentId) || commentId < 1) {
    return res.status(400).json({ success: false, message: 'Identifiant de commentaire invalide.' });
  }
  if (typeof texte !== 'string' || !texte.trim() || texte.trim().length > LONGUEUR_MAX_COMMENTAIRE) {
    return res.status(400).json({ success: false, message: `Le commentaire doit contenir entre 1 et ${LONGUEUR_MAX_COMMENTAIRE} caractères.` });
  }
  try {
    const result = await pool.query(
      `UPDATE product_comments SET commentaire=$1, updated_at=NOW()
       WHERE id=$2 AND product_id=$3 AND user_id=$4
       RETURNING id, product_id, user_id, commentaire, parent_comment_id, created_at, updated_at`,
      [texte.trim(), commentId, productId, userId]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Commentaire introuvable ou non modifiable.' });
    return res.json({ success: true, comment: result.rows[0] });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur modification commentaire', error);
  }
};

const supprimerCommentaire = async (req, res) => {
  const userId = obtenirUserId(req);
  const productId = obtenirProductId(req);
  const commentId = Number(req.params.commentId);
  if (productId === null || !Number.isSafeInteger(commentId) || commentId < 1) {
    return res.status(400).json({ success: false, message: 'Identifiant de commentaire invalide.' });
  }
  try {
    const result = await pool.query(
      'DELETE FROM product_comments WHERE id=$1 AND product_id=$2 AND user_id=$3 RETURNING id',
      [commentId, productId, userId]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Commentaire introuvable ou non supprimable.' });
    const count = await pool.query('SELECT COUNT(*)::int AS commentaires FROM product_comments WHERE product_id=$1', [productId]);
    return res.json({ success: true, commentaires: count.rows[0].commentaires });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur suppression commentaire', error);
  }
};

const obtenirCommentaires = async (req, res) => {
  const productId = obtenirProductId(req);

  if (productId === null) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de publication invalide.',
    });
  }

  const limit = req.query.limit === undefined ? 30 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
    return res.status(400).json({ success: false, message: 'Paramètres limit ou offset invalides.' });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        pc.id,
        pc.product_id,
        pc.user_id,
        pc.commentaire,
        pc.parent_comment_id,
        pc.created_at,
        pc.updated_at,
        CASE WHEN COALESCE(author_privacy.show_name, TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,
        CASE WHEN COALESCE(author_privacy.show_name, TRUE) THEN u.prenom ELSE NULL END AS prenom,
        CASE
          WHEN s.id IS NOT NULL THEN COALESCE(NULLIF(s.logo_url, ''), NULLIF(seller_media.profile_photo_url, ''))
          WHEN COALESCE(author_privacy.show_profile_photo, TRUE) THEN NULLIF(u.profile_photo_url, '')
          ELSE NULL
        END AS profile_photo_url

      FROM product_comments pc

      INNER JOIN users u
        ON pc.user_id = u.id
      INNER JOIN products product ON product.id = pc.product_id
      LEFT JOIN privacy_preferences author_privacy ON author_privacy.user_id = pc.user_id
      LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = product.user_id
      LEFT JOIN seller_profiles s
        ON s.user_id = pc.user_id
      LEFT JOIN seller_profile_media seller_media
        ON seller_media.seller_profile_id = s.id

      WHERE pc.product_id = $1
        AND COALESCE(owner_privacy.comments_enabled, TRUE) = TRUE
        AND NOT EXISTS (
          SELECT 1 FROM blocked_users b
          WHERE (b.blocker_user_id = product.user_id AND b.blocked_user_id = pc.user_id)
             OR (b.blocker_user_id = pc.user_id AND b.blocked_user_id = product.user_id)
        )

      ORDER BY pc.created_at ASC, pc.id ASC
      LIMIT $2 OFFSET $3
      `,
      [productId, limit, offset]
    );
    const totalResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM product_comments pc
       INNER JOIN products product ON product.id = pc.product_id
       LEFT JOIN privacy_preferences owner_privacy ON owner_privacy.user_id = product.user_id
       WHERE pc.product_id = $1
         AND COALESCE(owner_privacy.comments_enabled, TRUE) = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM blocked_users b
           WHERE (b.blocker_user_id = product.user_id AND b.blocked_user_id = pc.user_id)
              OR (b.blocker_user_id = pc.user_id AND b.blocked_user_id = product.user_id)
         )`,
      [productId]
    );
    const total = totalResult.rows[0].total;
    const nextOffset = offset + result.rows.length;

    return res.status(200).json({
      success: true,
      commentaires: result.rows.map((commentaire) => ({
        ...commentaire,
        profile_photo_url: urlPubliquePhoto(commentaire.profile_photo_url),
      })),
      total,
      limit,
      offset,
      next_offset: nextOffset,
      has_more: nextOffset < total,
    });

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur récupération commentaires',
      error
    );
  }
};

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  obtenirProduits,
  soutenirProduit,
  enregistrerPartageProduit,
  ajouterCommentaire,
  obtenirCommentaires,
  modifierCommentaire,
  supprimerCommentaire,
  genererUrlsPresignees,
  finaliserPublication,
};
