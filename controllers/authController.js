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
const { verifierCode, dechiffrer } = require('../services/totp');
const { alerterSecurite } = require('../services/securityAlerts');
const { creerSession, journaliserEvenementSecurite, normaliserNomAppareil, normaliserPlateforme } = require("../services/securitySessions");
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
       RETURNING id, nom, prenom, telephone, email, created_at, preferred_language`,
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
  `SELECT id, nom, prenom, telephone, email, mot_de_passe, preferred_language, account_status,
          two_factor_enabled, two_factor_secret, two_factor_recovery_hashes
   FROM users
   WHERE telephone = $1 OR email = $1
   LIMIT 1`,
  [identifiantNormalise]
);

    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, message: "Identifiant ou mot de passe incorrect" });
    }

    const user = result.rows[0];

    const motDePasseCorrect = await bcrypt.compare(
      mot_de_passe,
      user.mot_de_passe
    );

    if (!motDePasseCorrect) {
      await journaliserEvenementSecurite({
        userId: user.id,
        eventType: "login_failed",
        metadata: { reason: "invalid_credentials" },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      }).catch(() => {});
      return res.status(401).json({ success: false, message: "Identifiant ou mot de passe incorrect" });
    }

    if (user.account_status === 'deactivated') {
      return res.status(403).json({ success: false, code: 'ACCOUNT_DEACTIVATED', message: 'Ce compte est désactivé. Réactive-le avant de te connecter.' });
    }

    if (user.two_factor_enabled) {
      const code = typeof req.body.code_2fa === 'string' ? req.body.code_2fa.trim() : '';
      let valide = Boolean(user.two_factor_secret && /^\d{6}$/.test(code) && verifierCode(dechiffrer(user.two_factor_secret), code));
      if (!valide && /^[A-F0-9]{10}$/i.test(code)) {
        const hash = crypto.createHash('sha256').update(code.toUpperCase()).digest('hex');
        const recovery = await pool.query(
          `UPDATE users SET two_factor_recovery_hashes = COALESCE((
             SELECT jsonb_agg(recovery.value) FROM jsonb_array_elements_text(two_factor_recovery_hashes) AS recovery(value) WHERE recovery.value <> $2
           ), '[]'::jsonb)
           WHERE id = $1 AND two_factor_recovery_hashes ? $2 RETURNING id`, [user.id, hash]
        );
        valide = recovery.rowCount > 0;
      }
      if (!valide) {
        return res.status(401).json({ success: false, two_factor_required: true, message: code ? 'Code de double authentification invalide.' : 'Code de double authentification requis.' });
      }
    }

    if (!process.env.JWT_SECRET) {
      console.error("JWT_SECRET n'est pas configuré");

      return res.status(500).json({
        success: false,
        message: "Erreur serveur",
      });
    }

    const sessionId = crypto.randomUUID();
    const expiration = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
    const token = jwt.sign(
      { id: user.id, email: user.email, sid: sessionId, exp: expiration },
      process.env.JWT_SECRET,
      { algorithm: "HS256" }
    );
    const userAgent = req.get("user-agent") || null;
    const platform = normaliserPlateforme(req.get("x-device-platform") || "inconnue");
    const deviceName = normaliserNomAppareil(req.get("x-device-name"), "Appareil mobile");
    await creerSession({
      userId: user.id, sessionId, token,
      expiresAt: new Date(expiration * 1000), deviceName, platform,
      ipAddress: req.ip || null, userAgent,
    });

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
        preferred_language: user.preferred_language || 'fr',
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
      `SELECT id, nom, prenom, date_naissance, email, telephone, email_verified_at, phone_verified_at, profile_photo_url, quartier, preferred_language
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


const modifierLanguePreferee = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, code: "AUTH_REQUIRED", message: "Authentification requise." });
  }
  const body = req.body;
  const language = body?.language;
  if (!body || Object.keys(body).length !== 1 || !['fr', 'en', 'system'].includes(language)) {
    return res.status(400).json({ success: false, code: "UNSUPPORTED_LANGUAGE", message: "Code de langue non pris en charge." });
  }
  try {
    const result = await pool.query(
      `UPDATE users SET preferred_language = $1 WHERE id = $2 RETURNING preferred_language`,
      [language, userId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ success: false, code: "USER_NOT_FOUND", message: "Utilisateur introuvable." });
    }
    return res.status(200).json({ success: true, preferred_language: result.rows[0].preferred_language });
  } catch (error) {
    console.error("Erreur de préférence linguistique :", error.message);
    return res.status(500).json({ success: false, code: "LANGUAGE_SAVE_FAILED", message: "Impossible d'enregistrer la langue." });
  }
};

const modifierInformationsPersonnelles = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const corps = req.body || {};
  const champs = ["nom", "prenom", "date_naissance", "email", "telephone"];
  const champsFournis = champs.filter((champ) => Object.hasOwn(corps, champ));
  if (champsFournis.length === 0) {
    return res.status(400).json({ success: false, message: "Aucune information à modifier." });
  }

  try {
    const actuelResultat = await pool.query(
      `SELECT id, nom, prenom, date_naissance, email, telephone, mot_de_passe
       FROM users
       WHERE id = $1`,
      [userId]
    );
    const actuel = actuelResultat.rows[0];
    if (!actuel) {
      return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    }

    const valeurs = {
      nom: actuel.nom,
      prenom: actuel.prenom,
      date_naissance: actuel.date_naissance,
      email: actuel.email,
      telephone: actuel.telephone,
    };

    for (const champ of ["nom", "prenom"]) {
      if (!Object.hasOwn(corps, champ)) continue;
      if (typeof corps[champ] !== "string" || !corps[champ].trim() || corps[champ].trim().length > 80) {
        return res.status(400).json({ success: false, message: `${champ} doit contenir entre 1 et 80 caractères.` });
      }
      valeurs[champ] = corps[champ].trim();
    }

    if (Object.hasOwn(corps, "date_naissance")) {
      const date = corps.date_naissance;
      const dateValide = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
        && !Number.isNaN(Date.parse(`${date}T00:00:00.000Z`))
        && new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) === date
        && date <= new Date().toISOString().slice(0, 10);
      if (!dateValide) {
        return res.status(400).json({ success: false, message: "La date de naissance doit être une date valide au format AAAA-MM-JJ." });
      }
      valeurs.date_naissance = date;
    }

    if (Object.hasOwn(corps, "email")) {
      if (corps.email !== null && typeof corps.email !== "string") {
        return res.status(400).json({ success: false, message: "L'adresse e-mail doit être du texte." });
      }
      const email = typeof corps.email === "string" ? corps.email.trim().toLowerCase() : "";
      if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        return res.status(400).json({ success: false, message: "L'adresse e-mail n'est pas valide." });
      }
      valeurs.email = email || null;
    }

    if (Object.hasOwn(corps, "telephone")) {
      if (corps.telephone !== null && typeof corps.telephone !== "string") {
        return res.status(400).json({ success: false, message: "Le numéro de téléphone doit être du texte." });
      }
      const telephoneSaisi = typeof corps.telephone === "string" ? corps.telephone.trim() : "";
      const telephone = telephoneSaisi ? normaliserTelephoneE164(telephoneSaisi) : null;
      if (telephoneSaisi && !telephone) {
        return res.status(400).json({ success: false, message: "Le numéro doit être au format international, par exemple +243..." });
      }
      valeurs.telephone = telephone;
    }

    if (typeof corps.mot_de_passe_actuel !== "string" || !corps.mot_de_passe_actuel) {
      return res.status(400).json({ success: false, message: "Saisis ton mot de passe actuel pour confirmer la modification." });
    }
    const motDePasseCorrect = await bcrypt.compare(corps.mot_de_passe_actuel, actuel.mot_de_passe);
    if (!motDePasseCorrect) {
      return res.status(401).json({ success: false, message: "Le mot de passe actuel est incorrect." });
    }

    if (
      valeurs.email !== actuel.email ||
      String(valeurs.telephone || "") !== String(actuel.telephone || "")
    ) {
      return res.status(409).json({
        success: false,
        message: "Vérifie d’abord ce contact avec /api/auth/moi/contact-change/request puis /api/auth/moi/contact-change/verify.",
      });
    }

    if (!valeurs.email && !valeurs.telephone) {
      return res.status(400).json({ success: false, message: "Conserve au moins une adresse e-mail ou un numéro de téléphone sur ton compte." });
    }

    const doublon = await pool.query(
      `SELECT id
       FROM users
       WHERE id <> $1
         AND (
           ($2::text IS NOT NULL AND LOWER(email) = $2)
           OR (
             $3::text IS NOT NULL
             AND regexp_replace(COALESCE(telephone::text, ''), '[^0-9]', '', 'g') =
                 regexp_replace($3, '[^0-9]', '', 'g')
           )
         )
       LIMIT 1`,
      [userId, valeurs.email, valeurs.telephone]
    );
    if (doublon.rows.length > 0) {
      return res.status(409).json({ success: false, message: "Cette adresse e-mail ou ce numéro est déjà associé à un compte." });
    }

    const resultat = await pool.query(
      `UPDATE users
       SET nom = $1, prenom = $2, date_naissance = $3, email = $4, telephone = $5
       WHERE id = $6
       RETURNING id, nom, prenom, date_naissance, email, telephone, profile_photo_url, quartier, preferred_language`,
      [valeurs.nom, valeurs.prenom, valeurs.date_naissance, valeurs.email, valeurs.telephone, userId]
    );
    const emailModifie = valeurs.email !== actuel.email;
    const telephoneModifie = String(valeurs.telephone || '') !== String(actuel.telephone || '');
    if (emailModifie || telephoneModifie) {
      await journaliserEvenementSecurite({
        userId, sessionId: req.sessionId, eventType: "recovery_contact_changed",
        metadata: { email_changed: emailModifie, phone_changed: telephoneModifie },
        ipAddress: req.ip, userAgent: req.get("user-agent"),
      }).catch(() => {});
    }
    return res.status(200).json({ success: true, user: resultat.rows[0] });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ success: false, message: "Cette adresse e-mail ou ce numéro est déjà associé à un compte." });
    }
    console.error("Erreur modification informations personnelles :", error.message);
    return res.status(500).json({ success: false, message: "Impossible d'enregistrer les informations personnelles." });
  }
};

const modifierMotDePasseUtilisateur = async (req, res) => {
  const userId = obtenirIdUtilisateurConnecte(req);
  if (userId === null) {
    return res.status(401).json({ success: false, message: "Authentification invalide." });
  }

  const {
    mot_de_passe_actuel,
    nouveau_mot_de_passe,
    confirmation_mot_de_passe,
  } = req.body || {};
  if (
    typeof mot_de_passe_actuel !== "string" || !mot_de_passe_actuel ||
    typeof nouveau_mot_de_passe !== "string" ||
    typeof confirmation_mot_de_passe !== "string"
  ) {
    return res.status(400).json({ success: false, message: "Tous les champs du formulaire sont obligatoires." });
  }
  if (nouveau_mot_de_passe !== confirmation_mot_de_passe) {
    return res.status(400).json({ success: false, message: "La confirmation du nouveau mot de passe ne correspond pas." });
  }
  if (!validerMotDePasse(nouveau_mot_de_passe)) {
    return res.status(400).json({
      success: false,
      message: "Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace.",
    });
  }

  let client;
  let transactionCommencee = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionCommencee = true;

    const resultatUtilisateur = await client.query(
      "SELECT mot_de_passe FROM users WHERE id = $1 FOR UPDATE",
      [userId]
    );
    const utilisateur = resultatUtilisateur.rows[0];
    if (!utilisateur) {
      await client.query("ROLLBACK");
      transactionCommencee = false;
      return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    }

    const motDePasseActuelCorrect = await bcrypt.compare(
      mot_de_passe_actuel,
      utilisateur.mot_de_passe
    );
    if (!motDePasseActuelCorrect) {
      await client.query("ROLLBACK");
      transactionCommencee = false;
      await journaliserEvenementSecurite({
        userId, sessionId: req.sessionId, eventType: "password_change_failed",
        metadata: { reason: "invalid_current_password" },
        ipAddress: req.ip, userAgent: req.get("user-agent"),
      }).catch(() => {});
      return res.status(401).json({ success: false, message: "Le mot de passe actuel est incorrect." });
    }

    if (await bcrypt.compare(nouveau_mot_de_passe, utilisateur.mot_de_passe)) {
      await client.query("ROLLBACK");
      transactionCommencee = false;
      return res.status(400).json({ success: false, message: "Choisis un nouveau mot de passe différent de l’actuel." });
    }

    const motDePasseHash = await bcrypt.hash(nouveau_mot_de_passe, 10);
    await client.query(
      "UPDATE users SET mot_de_passe = $1 WHERE id = $2",
      [motDePasseHash, userId]
    );
    await client.query(
      "DELETE FROM password_reset_codes WHERE user_id = $1",
      [userId]
    );
    await client.query(
      "UPDATE user_sessions SET revoked_at = NOW(), revocation_reason = 'password_changed' " +
      "WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL",
      [userId, req.sessionId]
    );
    await journaliserEvenementSecurite({
      userId, sessionId: req.sessionId, eventType: "password_changed",
      ipAddress: req.ip, userAgent: req.get("user-agent"), db: client,
    });

    await client.query("COMMIT");
    transactionCommencee = false;
    await alerterSecurite({ userId, setting: 'password_changed', eventType: 'password_changed', entityId: null });
    return res.status(200).json({ success: true, message: "Mot de passe modifié avec succès." });
  } catch (error) {
    if (client && transactionCommencee) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {
        // La connexion est quand même libérée dans finally.
      }
    }
    console.error("Erreur modification mot de passe :", error.message);
    return res.status(500).json({ success: false, message: "Impossible de modifier le mot de passe." });
  } finally {
    if (client) client.release();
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
    await client.query(
      "UPDATE user_sessions SET revoked_at = NOW(), revocation_reason = 'password_reset' " +
      "WHERE user_id = $1 AND revoked_at IS NULL",
      [utilisateur.id]
    );
    await journaliserEvenementSecurite({
      userId: utilisateur.id, eventType: "password_reset",
      ipAddress: req.ip, userAgent: req.get("user-agent"), db: client,
    });

    await client.query("COMMIT");
    transactionCommencee = false;
    await alerterSecurite({ userId: utilisateur.id, setting: 'password_changed', eventType: 'password_reset', entityId: null });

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
  modifierLanguePreferee,
  modifierInformationsPersonnelles,
  modifierMotDePasseUtilisateur,
  modifierQuartierUtilisateur,
  genererUrlPhotoProfilUtilisateur,
  enregistrerPhotoProfilUtilisateur,
  obtenirPhotoProfilUtilisateur,
};
