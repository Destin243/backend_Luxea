const crypto = require("crypto");
const pool = require("../config/database");
const r2 = require("../config/r2");
const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DESCRIPTION = 500;
const MAX_UPLOAD_AGE_HOURS = 24;
const MAX_URL_TTL_SECONDS = 300;
const BUCKET = process.env.R2_BUCKET_NAME;
const PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
const TERMS_VERSION = process.env.SELLER_TERMS_VERSION?.trim() || null;
const TERMS_TEXT = process.env.SELLER_TERMS_TEXT?.trim() || null;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const publicUrl = (key) => `${PUBLIC_URL}/${key}`;
const validText = (value, max) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;
const sendError = (res, status, message) =>
  res.status(status).json({ success: false, message });

const imageDimensions = (bytes, contentType) => {
  const data = Buffer.from(bytes);
  if (contentType === "image/png") {
    if (data.length < 24 || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), format: contentType };
  }
  if (contentType === "image/jpeg") {
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 4 < data.length) {
      if (data[offset] !== 0xff) { offset++; continue; }
      const marker = data[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > data.length) return null;
      const length = data.readUInt16BE(offset);
      if (length < 2 || offset + length > data.length) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (length < 7) return null;
        return { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3), format: contentType };
      }
      offset += length;
    }
    return null;
  }
  if (contentType === "image/webp") {
    if (data.length < 30 || data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WEBP") return null;
    const chunk = data.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3), format: contentType };
    }
    if (chunk === "VP8 ") {
      for (let i = 20; i + 9 < data.length; i++) {
        if (data[i] === 0x9d && data[i + 1] === 0x01 && data[i + 2] === 0x2a) {
          return { width: data.readUInt16LE(i + 3) & 0x3fff, height: data.readUInt16LE(i + 5) & 0x3fff, format: contentType };
        }
      }
      return null;
    }
    if (chunk === "VP8L" && data[20] === 0x2f) {
      const b1 = data[21], b2 = data[22], b3 = data[23], b4 = data[24];
      return {
        width: 1 + (((b2 & 0x3f) << 8) | b1),
        height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
        format: contentType,
      };
    }
  }
  return null;
};

const verifyImageObject = async (key, expectedType) => {
  const head = await r2.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
  if (!IMAGE_TYPES.has(head.ContentType) || !head.ContentLength || head.ContentLength > MAX_IMAGE_BYTES) {
    throw Object.assign(new Error("Image invalide ou supérieure à 10 Mo."), { status: 400 });
  }
  const object = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const bytes = Buffer.from(await object.Body.transformToByteArray());
  if (bytes.length !== head.ContentLength) {
    throw Object.assign(new Error("Le fichier reçu est incomplet."), { status: 400 });
  }
  const size = imageDimensions(bytes, head.ContentType);
  if (!size || size.width < 512 || size.height < 512) {
    throw Object.assign(new Error("L’image doit être valide et mesurer au moins 512 × 512 pixels."), { status: 400 });
  }
  const ratio = size.width / size.height;
  if (expectedType === "logo" && Math.abs(ratio - 1) > 0.03) {
    throw Object.assign(new Error("Le logo doit être recadré au format carré 1:1."), { status: 400 });
  }
  if (expectedType === "cover" && (size.width < 1280 || size.height < 720 || Math.abs(ratio - 16 / 9) > 0.03)) {
    throw Object.assign(new Error("La couverture doit mesurer au moins 1280 × 720 pixels au format 16:9."), { status: 400 });
  }
  return { contentType: head.ContentType, size };
};

const nettoyerUploadsExpires = async (userId = null) => {
  if (!BUCKET) return;
  const result = await pool.query(
    `SELECT id, object_key FROM seller_onboarding_uploads
     WHERE expires_at <= NOW() AND ($1::integer IS NULL OR user_id = $1)
     ORDER BY expires_at ASC LIMIT 100`,
    [userId],
  );
  const suppressions = await Promise.allSettled(result.rows.map(({ object_key }) =>
    r2.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: object_key }))));
  const idsSupprimes = result.rows
    .filter((_, index) => suppressions[index].status === "fulfilled")
    .map(({ id }) => id);
  if (idsSupprimes.length) {
    await pool.query("DELETE FROM seller_onboarding_uploads WHERE id = ANY($1::bigint[])", [idsSupprimes]);
  }
};

const obtenirConditionsVendeur = async (_req, res) => {
  const available = Boolean(TERMS_VERSION && TERMS_TEXT);
  res.status(200).json({
    success: true,
    available,
    version: available ? TERMS_VERSION : null,
    text: available ? TERMS_TEXT : null,
  });
};

const genererUrlsPresigneesCreation = async (req, res) => {
  const userId = Number(req.user?.id);
  if (!Number.isSafeInteger(userId) || userId < 1) return sendError(res, 401, "Authentification invalide.");
  const images = req.body?.images;
  if (!Array.isArray(images) || images.length !== 2 ||
      new Set(images.map((image) => image?.type)).size !== 2 ||
      images.some((image) => !["logo", "cover"].includes(image?.type) || image?.contentType !== "image/jpeg")) {
    return sendError(res, 400, "Fournis un logo carré et une couverture JPEG au format 16:9.");
  }
  if (!BUCKET || !PUBLIC_URL) return sendError(res, 503, "Le stockage des images n’est pas configuré.");
  try {
    await nettoyerUploadsExpires(userId);
    const urls = await Promise.all(images.map(async ({ type }) => {
      const key = `users/${userId}/seller-onboarding/${type}/${crypto.randomUUID()}.jpg`;
      const uploadUrl = await getSignedUrl(
        r2,
        new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: "image/jpeg" }),
        { expiresIn: MAX_URL_TTL_SECONDS },
      );
      await pool.query(
        `INSERT INTO seller_onboarding_uploads (user_id, image_type, object_key, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '${MAX_UPLOAD_AGE_HOURS} hours')`,
        [userId, type, key],
      );
      return { type, key, uploadUrl, contentType: "image/jpeg" };
    }));
    res.status(200).json({ success: true, urls });
  } catch (error) {
    console.error("Erreur génération URL onboarding vendeur :", error.message);
    sendError(res, 500, "Impossible de préparer le transfert des images.");
  }
};

const creerBoutiqueComplete = async (req, res) => {
  const userId = Number(req.user?.id);
  if (!Number.isSafeInteger(userId) || userId < 1) return sendError(res, 401, "Authentification invalide.");
  const {
    nom_boutique, categorie, ville, commune, quartier, description,
    telephone_public, seller_terms_version, identity_certified, logo_key, cover_key,
  } = req.body || {};
  if (!validText(nom_boutique, 100)) return sendError(res, 400, "Le nom de la boutique est obligatoire (100 caractères maximum).");
  if (!validText(categorie, 80)) return sendError(res, 400, "La catégorie est obligatoire.");
  if (!validText(ville, 120)) return sendError(res, 400, "La ville est obligatoire.");
  if (!validText(commune, 120)) return sendError(res, 400, "La commune est obligatoire.");
  if (!validText(quartier, 120)) return sendError(res, 400, "Le quartier est obligatoire.");
  if (description != null && (typeof description !== "string" || description.trim().length > MAX_DESCRIPTION)) return sendError(res, 400, "La description ne doit pas dépasser 500 caractères.");
  if (telephone_public !== undefined && typeof telephone_public !== "boolean") return sendError(res, 400, "Le choix de visibilité du téléphone est invalide.");
  if (identity_certified !== true) return sendError(res, 400, "La déclaration d’authenticité doit être acceptée.");
  if (!TERMS_VERSION || !TERMS_TEXT) return sendError(res, 503, "Les conditions vendeurs ne sont pas encore publiées.");
  if (seller_terms_version !== TERMS_VERSION) return sendError(res, 400, "Les conditions vendeurs doivent être acceptées dans leur version actuelle.");
  if (typeof logo_key !== "string" || typeof cover_key !== "string" || logo_key === cover_key) return sendError(res, 400, "Le logo et la couverture sont obligatoires.");
  if (!BUCKET || !PUBLIC_URL) return sendError(res, 503, "Le stockage des images n’est pas configuré.");

  try {
    const uploads = await pool.query(
      `SELECT image_type, object_key FROM seller_onboarding_uploads
       WHERE user_id = $1 AND object_key = ANY($2::text[]) AND expires_at > NOW()`,
      [userId, [logo_key, cover_key]],
    );
    const typesParCle = new Map(uploads.rows.map((upload) => [upload.object_key, upload.image_type]));
    if (typesParCle.get(logo_key) !== "logo" || typesParCle.get(cover_key) !== "cover") {
      return sendError(res, 400, "Les images transférées sont expirées ou ne correspondent pas à cette boutique.");
    }
    await Promise.all([
      verifyImageObject(logo_key, "logo"),
      verifyImageObject(cover_key, "cover"),
    ]);
  } catch (error) {
    if (error.status === 400) return sendError(res, 400, error.message);
    console.error("Erreur validation images onboarding :", error.message);
    return sendError(res, 502, "Impossible de vérifier les images dans le stockage. Réessaie.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const exists = await client.query("SELECT id FROM seller_profiles WHERE user_id = $1 LIMIT 1 FOR UPDATE", [userId]);
    if (exists.rows.length) {
      await client.query("ROLLBACK");
      return sendError(res, 409, "Vous avez déjà une boutique.");
    }
    const member = await client.query("SELECT telephone FROM users WHERE id = $1", [userId]);
    const telephone = member.rows[0]?.telephone || null;
    const localisation = `${ville.trim()}, ${commune.trim()}, ${quartier.trim()}`;
    const created = await client.query(
      `INSERT INTO seller_profiles (
         user_id, nom_boutique, categorie, ville, commune, quartier,
         localisation, description, telephone, telephone_public,
         telephone_public_consent_at, logo_url,
         seller_terms_version, seller_terms_accepted_at,
         business_identity_certified_at, moderation_status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $10 THEN NOW() ELSE NULL END,$11,$12,NOW(),NOW(),'pending')
       RETURNING id, user_id, nom_boutique, categorie, ville, commune, quartier,
         localisation, description, telephone, telephone_public,
         telephone_public_consent_at, logo_url,
         seller_terms_version, seller_terms_accepted_at,
         business_identity_certified_at, moderation_status, is_verified, created_at`,
      [
        userId, nom_boutique.trim(), categorie.trim(), ville.trim(), commune.trim(),
        quartier.trim(), localisation,
        typeof description === "string" && description.trim() ? description.trim() : null,
        telephone, telephone_public === true, publicUrl(logo_key), TERMS_VERSION,
      ],
    );
    await client.query(
      `INSERT INTO seller_profile_media (seller_profile_id, profile_photo_url, cover_photo_url)
       VALUES ($1, $2, $3)`,
      [created.rows[0].id, publicUrl(logo_key), publicUrl(cover_key)],
    );
    await client.query("DELETE FROM seller_onboarding_uploads WHERE user_id = $1 AND object_key = ANY($2::text[])", [userId, [logo_key, cover_key]]);
    await client.query("COMMIT");
    res.status(201).json({
      success: true,
      message: "Boutique créée avec succès.",
      boutique: {
        ...created.rows[0],
        profile_photo_url: publicUrl(logo_key),
        cover_photo_url: publicUrl(cover_key),
      },
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return sendError(res, 409, "Vous avez déjà une boutique.");
    console.error("Erreur création boutique onboarding :", error.message);
    sendError(res, 500, "La boutique n’a pas pu être créée. Réessaie sans perdre tes informations.");
  } finally {
    client.release();
  }
};

module.exports = {
  creerBoutiqueComplete,
  genererUrlsPresigneesCreation,
  obtenirConditionsVendeur,
  nettoyerUploadsExpires,
};
