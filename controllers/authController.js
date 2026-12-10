const pool = require("../config/database");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const {
  PutObjectCommand,
  HeadObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const r2 = require("../config/r2");
const {
  envoyerSmsCodeReinitialisation,
  normaliserTelephoneE164,
  twilioEstConfigure,
} = require("../services/smsService");

const CODE_REINITIALISATION_MAX_ESSAIS = 5;
const TAILLE_MAX_PHOTO_PROFIL = 10 * 1024 * 1024;
const FORMATS_PHOTO_PROFIL = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const hacherCodeReinitialisation = (code) => crypto
  .createHmac("sha256", process.env.JWT_SECRET)
  .update(code)
  .digest("hex");

const codeReinitialisationCorrespond = (code, hashEnregistre) => {
  if (typeof hashEnregistre !== "string" || !/^[a-f0-9]{64}$/i.test(hashEnregistre)) {
    return false;
  }

  const hashFourni = Buffer.from(hacherCodeReinitialisation(code), "hex");
  const hashAttendu = Buffer.from(hashEnregistre, "hex");

  return crypto.timingSafeEqual(hashFourni, hashAttendu);
};

const obtenirUtilisateurReinitialisation = async (db, identifiant) => {
  const identifiantNettoye = identifiant.trim();
  const telephone = normaliserTelephoneE164(identifiantNettoye);
  const email = identifiantNettoye.includes("@")
    ? identifiantNettoye.toLowerCase()
    : null;

  if (!telephone && !email) {
    return null;
  }

  const result = await db.query(
    `SELECT id, email, telephone
     FROM users
     WHERE ($1::text IS NOT NULL AND LOWER(email) = $1)
        OR (
          $2::text IS NOT NULL
          AND regexp_replace(COALESCE(telephone::text, ''), '[^0-9]', '', 'g') =
              regexp_replace($2, '[^0-9]', '', 'g')
        )
     LIMIT 1`,
    [email, telephone]
  );

  return result.rows[0] || null;
};

const incrementerEssaisCode = async (db, codeId) => {
  const resultat = await db.query(
    `UPDATE password_reset_codes
     SET attempts = attempts + 1
     WHERE id = $1 AND attempts < $2
     RETURNING attempts`,
    [codeId, CODE_REINITIALISATION_MAX_ESSAIS]
  );

  if (
    resultat.rows.length > 0 &&
    resultat.rows[0].attempts >= CODE_REINITIALISATION_MAX_ESSAIS
  ) {
    await db.query(
      "DELETE FROM password_reset_codes WHERE id = $1",
      [codeId]
    );
  }
};

// =====================================================
// VALIDATION DU MOT DE PASSE
// =====================================================

const validerMotDePasse = (motDePasse) => {
  if (typeof motDePasse !== "string") {
    return false;
  }

  if (motDePasse.length < 8 || motDePasse.length > 128) {
    return false;
  }

  // Refuser les espaces
  if (/\s/.test(motDePasse)) {
    return false;
  }

  // Au moins une lettre
  const contientLettre = /\p{L}/u.test(motDePasse);

  // Au moins un chiffre
  const contientChiffre = /[0-9]/.test(motDePasse);

  return contientLettre && contientChiffre;
};

// =====================================================
// INSCRIPTION
// =====================================================

const inscription = async (req, res) => {
  try {
    const {
      nom,
      prenom,
      date_naissance,
      telephone,
      email,
      mot_de_passe,
    } = req.body;

    const telephoneNormalise =
      typeof telephone === "string" && telephone.trim()
        ? normaliserTelephoneE164(telephone)
        : null;

    // Vérifier les champs obligatoires
    if (
      !nom ||
      !prenom ||
      !date_naissance ||
      !mot_de_passe
    ) {
      return res.status(400).json({
        success: false,
        message: "Veuillez remplir tous les champs obligatoires",
      });
    }

    if (telephone && !telephoneNormalise) {
      return res.status(400).json({
        success: false,
        message: "Le numéro doit être au format international, par exemple +243...",
      });
    }

    // Vérifier le format du mot de passe
    if (!validerMotDePasse(mot_de_passe)) {
      return res.status(400).json({
        success: false,
        message:
          "Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace.",
      });
    }

    // Vérifier si l'utilisateur existe déjà
    const utilisateurExiste = await pool.query(
      `SELECT id
       FROM users
       WHERE (
            $1::text IS NOT NULL
            AND regexp_replace(COALESCE(telephone::text, ''), '[^0-9]', '', 'g') =
                regexp_replace($1, '[^0-9]', '', 'g')
          )
          OR ($2::text IS NOT NULL AND email = $2)
       LIMIT 1`,
      [telephoneNormalise, email || null]
    );

    if (utilisateurExiste.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: "Cet utilisateur existe déjà",
      });
    }

    // Chiffrer le mot de passe avec bcrypt
    const motDePasseHash = await bcrypt.hash(mot_de_passe, 10);

    // Créer le compte
    const result = await pool.query(
      `INSERT INTO users
        (nom, prenom, date_naissance, telephone, email, mot_de_passe)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, nom, prenom, telephone, email, created_at`,
      [
        nom,
        prenom,
        date_naissance,
        telephoneNormalise,
        email || null,
        motDePasseHash,
      ]
    );

    return res.status(201).json({
      success: true,
      message: "Inscription réussie",
      user: result.rows[0],
    });
  } catch (error) {
    // Une contrainte UNIQUE peut également détecter un doublon.
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "Cet utilisateur existe déjà",
      });
    }

    console.error("Erreur inscription :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  }
};

// =====================================================
// CONNEXION
// =====================================================

const connexion = async (req, res) => {
  try {
    const { identifiant, mot_de_passe } = req.body;

    if (
      typeof identifiant !== "string" ||
      !identifiant.trim() ||
      typeof mot_de_passe !== "string" ||
      !mot_de_passe
    ) {
      return res.status(400).json({
        success: false,
        message: "Identifiant et mot de passe obligatoires",
      });
    }

    const identifiantNormalise = identifiant.trim();

       const result = await pool.query(
  `SELECT id, nom, prenom, telephone, email, mot_de_passe
   FROM users
   WHERE telephone = $1 OR email = $1
   LIMIT 1`,
  [identifiantNormalise]
);

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Identifiant ou mot de passe incorrect",
      });
    }

    const user = result.rows[0];

    const motDePasseCorrect = await bcrypt.compare(
      mot_de_passe,
      user.mot_de_passe
    );

    if (!motDePasseCorrect) {
      return res.status(401).json({
        success: false,
        message: "Identifiant ou mot de passe incorrect",
      });
    }

    if (!process.env.JWT_SECRET) {
      console.error("JWT_SECRET n'est pas configuré");

      return res.status(500).json({
        success: false,
        message: "Erreur serveur",
      });
    }

    // Créer le token de connexion
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
      },
      process.env.JWT_SECRET,
      {
        algorithm: "HS256",
        expiresIn: "7d",
      }
    );

    return res.status(200).json({
      success: true,
      message: "Connexion réussie",
      token,
      user: {
        id: user.id,
        nom: user.nom,
        prenom: user.prenom,
        telephone: user.telephone,
        email: user.email,
      },
    });
  } catch (error) {
    console.error("Erreur connexion :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  }
};

// =====================================================
// RÉCUPÉRER LE PROFIL DE L'UTILISATEUR CONNECTÉ
// =====================================================

const moi = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `SELECT id, nom, prenom, email, telephone, profile_photo_url, quartier
       FROM users
       WHERE id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Utilisateur introuvable",
      });
    }

    return res.status(200).json({
      success: true,
      user: result.rows[0],
    });
  } catch (error) {
    console.error("Erreur récupération utilisateur :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  }
};

const modifierQuartierUtilisateur = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }
  const quartier = req.body?.quartier;
  if (!req.body || !Object.hasOwn(req.body, "quartier")) {
    return res.status(400).json({ success: false, message: "Le champ quartier est obligatoire." });
  }
  if (quartier !== null && quartier !== undefined && (typeof quartier !== "string" || quartier.trim().length > 160)) {
    return res.status(400).json({ success: false, message: "Le quartier ne doit pas dépasser 160 caractères." });
  }
  try {
    const result = await pool.query(
      "UPDATE users SET quartier = $1 WHERE id = $2 RETURNING quartier",
      [typeof quartier === "string" && quartier.trim() ? quartier.trim() : null, userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    }
    return res.status(200).json({ success: true, quartier: result.rows[0].quartier });
  } catch (error) {
    console.error("Erreur modification quartier utilisateur :", error.message);
    return res.status(500).json({ success: false, message: "Impossible d'enregistrer le quartier." });
  }
};

// =====================================================
// PHOTO DE PROFIL DE L'UTILISATEUR CONNECTÉ
// =====================================================

const obtenirIdUtilisateurConnecte = (req) => {
  const id = req.user?.id;
  if ((typeof id !== "number" && typeof id !== "string") || !/^[1-9]\d*$/.test(String(id))) {
    return null;
  }
  const valeur = Number(id);
  return Number.isSafeInteger(valeur) ? valeur : null;
};

const genererUrlPhotoProfilUtilisateur = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const { contentType } = req.body || {};
  const extension = typeof contentType === "string" && Object.hasOwn(FORMATS_PHOTO_PROFIL, contentType)
    ? FORMATS_PHOTO_PROFIL[contentType]
    : null;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!extension) {
    return res.status(400).json({ success: false, message: "Format accepté : JPEG, PNG ou WebP." });
  }
  if (!bucket || !process.env.R2_PUBLIC_URL) {
    return res.status(500).json({ success: false, message: "Configuration Cloudflare R2 manquante." });
  }

  try {
    const key = `users/${userId}/profile/photo/${crypto.randomUUID()}.${extension}`;
    const uploadUrl = await getSignedUrl(
      r2,
      new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      { expiresIn: 300 }
    );
    return res.status(200).json({ success: true, key, uploadUrl, contentType });
  } catch (error) {
    console.error("Erreur génération URL photo de profil :", error.message);
    return res.status(500).json({ success: false, message: "Impossible de préparer l'envoi de la photo." });
  }
};

const enregistrerPhotoProfilUtilisateur = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const { key } = req.body || {};
  if (typeof key !== "string" || !key.startsWith(`users/${userId}/profile/photo/`)) {
    return res.status(400).json({ success: false, message: "Clé de photo invalide." });
  }
  const bucket = process.env.R2_BUCKET_NAME;
  const publicUrl = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
  if (!bucket || !publicUrl) {
    return res.status(500).json({ success: false, message: "Configuration Cloudflare R2 manquante." });
  }

  try {
    const objet = await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (
      !Object.hasOwn(FORMATS_PHOTO_PROFIL, objet.ContentType) ||
      !Number.isFinite(objet.ContentLength) ||
      objet.ContentLength > TAILLE_MAX_PHOTO_PROFIL
    ) {
      return res.status(400).json({ success: false, message: "Photo invalide ou trop volumineuse (10 Mo maximum)." });
    }
    const photoUrl = `${publicUrl}/${key}`;
    const result = await pool.query(
      `UPDATE users SET profile_photo_url = $1 WHERE id = $2 RETURNING profile_photo_url`,
      [photoUrl, userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    }
    return res.status(200).json({ success: true, profile_photo_url: result.rows[0].profile_photo_url });
  } catch (error) {
    console.error("Erreur enregistrement photo de profil :", error.message);
    return res.status(500).json({ success: false, message: "Impossible d'enregistrer la photo du profil." });
  }
};

const obtenirPhotoProfilUtilisateur = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  try {
    const result = await pool.query(
      "SELECT profile_photo_url FROM users WHERE id = $1",
      [userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    }
    return res.status(200).json({ success: true, profile_photo_url: result.rows[0].profile_photo_url });
  } catch (error) {
    console.error("Erreur récupération photo de profil :", error.message);
    return res.status(500).json({ success: false, message: "Impossible de récupérer la photo du profil." });
  }
};

// =====================================================
// MOT DE PASSE OUBLIÉ
// =====================================================

const motDePasseOublie = async (req, res) => {
  try {
    // Laisser le reste de l'API fonctionner si SMS n'est pas configuré.
    // Cette réponse est la même pour tous les identifiants et aucun SMS
    // payant n'est envoyé tant que Twilio n'est pas explicitement activé.
    if (!twilioEstConfigure()) {
      return res.status(503).json({
        success: false,
        message: "La récupération par SMS n'est pas activée pour le moment.",
      });
    }

    const { identifiant } = req.body;

    if (
      typeof identifiant !== "string" ||
      !identifiant.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Veuillez entrer votre numéro ou votre Gmail",
      });
    }

    const utilisateur = await obtenirUtilisateurReinitialisation(
      pool,
      identifiant
    );

    // Même réponse qu'un compte inexistant afin de ne pas révéler
    // si un numéro ou une adresse est inscrit sur la plateforme.
    if (utilisateur) {
      const telephone = normaliserTelephoneE164(utilisateur.telephone);

      if (telephone) {
        const code = String(crypto.randomInt(100000, 1000000));
        const codeHash = hacherCodeReinitialisation(code);
        const expiration = new Date(Date.now() + 10 * 60 * 1000);

        await pool.query(
          `DELETE FROM password_reset_codes WHERE user_id = $1`,
          [utilisateur.id]
        );

        await pool.query(
          `INSERT INTO password_reset_codes
            (user_id, code_hash, expires_at, attempts)
           VALUES ($1, $2, $3, 0)`,
          [utilisateur.id, codeHash, expiration]
        );

        try {
          await envoyerSmsCodeReinitialisation({ telephone, code });
        } catch {
          await pool.query(
            `DELETE FROM password_reset_codes WHERE user_id = $1`,
            [utilisateur.id]
          );
          console.error('Échec de livraison du SMS de récupération.');
        }
      }
    }

    return res.status(202).json({
      success: true,
      message: "Si un numéro est associé à ce compte, un SMS sera envoyé.",
    });
  } catch (error) {
    console.error("Erreur mot de passe oublié :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  }
};

// =====================================================
// VÉRIFIER LE CODE DE RÉINITIALISATION
// =====================================================

const verifierCodeReinitialisation = async (req, res) => {
  try {
    const { identifiant, code } = req.body;

    if (
      typeof identifiant !== "string" ||
      !identifiant.trim() ||
      typeof code !== "string" ||
      !/^\d{6}$/.test(code)
    ) {
      return res.status(400).json({
        success: false,
        message: "Identifiant et code à 6 chiffres obligatoires",
      });
    }

    const utilisateur = await obtenirUtilisateurReinitialisation(
      pool,
      identifiant
    );

    if (!utilisateur) {
      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    const resultat = await pool.query(
      `SELECT id, code_hash, expires_at, attempts
       FROM password_reset_codes
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [utilisateur.id]
    );

    if (resultat.rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    const resetCode = resultat.rows[0];

    if (new Date() > new Date(resetCode.expires_at)) {
      await pool.query(
        `DELETE FROM password_reset_codes WHERE id = $1`,
        [resetCode.id]
      );

      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    if (resetCode.attempts >= CODE_REINITIALISATION_MAX_ESSAIS) {
      await pool.query(
        "DELETE FROM password_reset_codes WHERE id = $1",
        [resetCode.id]
      );

      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    if (!codeReinitialisationCorrespond(code, resetCode.code_hash)) {
      await incrementerEssaisCode(pool, resetCode.id);

      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Code vérifié avec succès",
    });
  } catch (error) {
    console.error("Erreur vérification code :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  }
};

// =====================================================
// RÉINITIALISER LE MOT DE PASSE
// =====================================================

const reinitialiserMotDePasse = async (req, res) => {
  let client;
  let transactionCommencee = false;

  try {
    const {
      identifiant,
      code,
      nouveau_mot_de_passe,
    } = req.body;

    if (
      typeof identifiant !== "string" ||
      !identifiant.trim() ||
      typeof code !== "string" ||
      !/^\d{6}$/.test(code) ||
      typeof nouveau_mot_de_passe !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Tous les champs sont obligatoires",
      });
    }

    // Appliquer les mêmes règles que lors de l'inscription
    if (!validerMotDePasse(nouveau_mot_de_passe)) {
      return res.status(400).json({
        success: false,
        message:
          "Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace.",
      });
    }

    client = await pool.connect();
    await client.query("BEGIN");
    transactionCommencee = true;

    const utilisateur = await obtenirUtilisateurReinitialisation(
      client,
      identifiant
    );

    if (!utilisateur) {
      await client.query("ROLLBACK");
      transactionCommencee = false;
      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    const resultat = await client.query(
      `SELECT id, code_hash, expires_at, attempts
       FROM password_reset_codes
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [utilisateur.id]
    );

    if (resultat.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionCommencee = false;

      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    const resetCode = resultat.rows[0];

    if (new Date() > new Date(resetCode.expires_at)) {
      await client.query(
        `DELETE FROM password_reset_codes WHERE id = $1`,
        [resetCode.id]
      );

      await client.query("COMMIT");
      transactionCommencee = false;

      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    if (resetCode.attempts >= CODE_REINITIALISATION_MAX_ESSAIS) {
      await client.query(
        "DELETE FROM password_reset_codes WHERE id = $1",
        [resetCode.id]
      );
      await client.query("COMMIT");
      transactionCommencee = false;
      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    if (!codeReinitialisationCorrespond(code, resetCode.code_hash)) {
      await incrementerEssaisCode(client, resetCode.id);
      await client.query("COMMIT");
      transactionCommencee = false;
      return res.status(400).json({
        success: false,
        message: "Code invalide ou expiré.",
      });
    }

    const motDePasseHash = await bcrypt.hash(
      nouveau_mot_de_passe,
      10
    );

    await client.query(
      `UPDATE users
       SET mot_de_passe = $1
       WHERE id = $2`,
      [motDePasseHash, utilisateur.id]
    );

    // Un code utilisé ne doit plus pouvoir être réutilisé
    await client.query(
      `DELETE FROM password_reset_codes
       WHERE user_id = $1`,
      [utilisateur.id]
    );

    await client.query("COMMIT");
    transactionCommencee = false;

    return res.status(200).json({
      success: true,
      message: "Mot de passe réinitialisé avec succès",
    });
  } catch (error) {
    if (client && transactionCommencee) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Échec de l'annulation de la transaction de récupération.");
      }
    }

    console.error("Erreur réinitialisation mot de passe :", error);

    return res.status(500).json({
      success: false,
      message: "Erreur serveur",
    });
  } finally {
    if (client) client.release();
  }
};

// =====================================================
// EXPORT DES FONCTIONS
// =====================================================

module.exports = {
  inscription,
  connexion,
  motDePasseOublie,
  verifierCodeReinitialisation,
  reinitialiserMotDePasse,
  moi,
  modifierQuartierUtilisateur,
  genererUrlPhotoProfilUtilisateur,
  enregistrerPhotoProfilUtilisateur,
  obtenirPhotoProfilUtilisateur,
};
