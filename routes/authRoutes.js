const express = require("express");

const {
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
} = require("../controllers/authController");

const protegerRoute = require("../middleware/authMiddleware");
const rateLimit = require("express-rate-limit");

const router = express.Router();

const limiterDemandeSms = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 4,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Trop de demandes. Réessaie plus tard.",
  },
});

const limiterVerificationCode = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Trop de tentatives. Réessaie plus tard.",
  },
});

// Vérifie que le corps de la requête est un objet JSON valide.
const verifierCorpsRequete = (req, res, next) => {
  if (
    !req.is("application/json") ||
    !req.body ||
    typeof req.body !== "object" ||
    Array.isArray(req.body)
  ) {
    return res.status(400).json({
      success: false,
      message: "Le corps de la requête doit être un objet JSON valide.",
    });
  }

  next();
};

// Inscription
router.post("/register", verifierCorpsRequete, inscription);

// Connexion
router.post("/login", verifierCorpsRequete, connexion);

// Profil de l'utilisateur connecté
router.get("/moi", protegerRoute, moi);
router.put("/moi/quartier", protegerRoute, verifierCorpsRequete, modifierQuartierUtilisateur);

// Transfert et gestion de la photo de profil du compte.
router.post(
  "/moi/photo/presigned-url",
  protegerRoute,
  verifierCorpsRequete,
  genererUrlPhotoProfilUtilisateur
);
router.put(
  "/moi/photo",
  protegerRoute,
  verifierCorpsRequete,
  enregistrerPhotoProfilUtilisateur
);
router.get("/moi/photo", protegerRoute, obtenirPhotoProfilUtilisateur);

// Demande de réinitialisation du mot de passe
router.post(
  "/forgot-password",
  limiterDemandeSms,
  verifierCorpsRequete,
  motDePasseOublie
);

// Vérification du code de réinitialisation
router.post(
  "/verify-reset-code",
  limiterVerificationCode,
  verifierCorpsRequete,
  verifierCodeReinitialisation
);

// Réinitialisation du mot de passe
router.post(
  "/reset-password",
  limiterVerificationCode,
  verifierCorpsRequete,
  reinitialiserMotDePasse
);

module.exports = router;
