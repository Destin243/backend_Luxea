const express = require("express");

const {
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
} = require("../controllers/authController");

const protegerRoute = require("../middleware/authMiddleware");
const rateLimit = require("express-rate-limit");

const router = express.Router();
const securityController = require("../controllers/securityController");
const contactChangeController = require("../controllers/contactChangeController");
const accountLifecycleController = require('../controllers/accountLifecycleController');

const limiterConnexion = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Trop de tentatives. Réessaie dans quelques minutes." },
});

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

const limiterModificationMotDePasse = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Trop de tentatives. Réessaie plus tard." },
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
router.post("/login", limiterConnexion, verifierCorpsRequete, connexion);

// Profil de l'utilisateur connecté
router.get("/moi", protegerRoute, moi);
router.patch("/moi/langue", protegerRoute, verifierCorpsRequete, modifierLanguePreferee);
router.patch("/moi", protegerRoute, verifierCorpsRequete, modifierInformationsPersonnelles);
router.post("/moi/contact-change/request", protegerRoute, limiterModificationMotDePasse, verifierCorpsRequete, contactChangeController.demanderChangementContact);
router.post("/moi/contact-change/verify", protegerRoute, limiterVerificationCode, verifierCorpsRequete, contactChangeController.confirmerChangementContact);
router.get('/moi/contact-status', protegerRoute, contactChangeController.obtenirStatutContacts);
router.get('/account/status', protegerRoute, accountLifecycleController.obtenirStatut);
router.post('/account/deactivate', protegerRoute, verifierCorpsRequete, accountLifecycleController.desactiver);
router.post('/account/reactivate', limiterConnexion, verifierCorpsRequete, accountLifecycleController.reactiver);
router.post('/account/deletion-request', protegerRoute, verifierCorpsRequete, accountLifecycleController.demanderSuppression);
router.delete('/account/deletion-request', protegerRoute, verifierCorpsRequete, accountLifecycleController.annulerSuppression);
router.patch("/mot-de-passe", protegerRoute, limiterModificationMotDePasse, verifierCorpsRequete, modifierMotDePasseUtilisateur);
router.get("/securite/sessions", protegerRoute, securityController.listerSessions);
router.get("/securite/sessions/:sessionId", protegerRoute, securityController.obtenirSession);
router.delete("/securite/sessions/autres", protegerRoute, securityController.revoquerAutresSessions);
router.delete("/securite/sessions/:sessionId", protegerRoute, securityController.revoquerSession);
router.post("/securite/deconnexion", protegerRoute, securityController.deconnecterSessionActuelle);
router.get("/securite/historique", protegerRoute, securityController.listerEvenementsSecurite);
router.post("/securite/historique/:eventId/signaler", protegerRoute, securityController.signalerEvenement);
router.get("/securite/2fa", protegerRoute, securityController.statutDeuxFacteurs);
router.post("/securite/2fa/setup", protegerRoute, verifierCorpsRequete, securityController.demarrerDeuxFacteurs);
router.post("/securite/2fa/enable", protegerRoute, verifierCorpsRequete, securityController.activerDeuxFacteurs);
router.post("/securite/2fa/disable", protegerRoute, verifierCorpsRequete, securityController.desactiverDeuxFacteurs);
router.get("/securite/alertes", protegerRoute, require("../controllers/privacyController").lireAlertesSecurite);
router.patch("/securite/alertes", protegerRoute, verifierCorpsRequete, require("../controllers/privacyController").modifierAlertesSecurite);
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
