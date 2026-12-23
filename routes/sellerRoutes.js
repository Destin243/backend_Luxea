const express = require("express");

const {
  obtenirMaBoutique,
  modifierProfilBoutique,
  modifierConfidentialiteProfessionnelle,
  modifierProfilAnnuaireVendeur,
  obtenirAnnuaireVendeurs,
  obtenirCampagnesDecouverteActives,
  obtenirBoutiquePublique,
  obtenirAvisVendeur,
  genererUrlsPhotosProfil,
  enregistrerPhotosProfil,
  obtenirPhotosVendeur,
  obtenirEtatSuiviVendeur,
  modifierSuiviVendeur,
  obtenirVendeursSuivis,
  marquerActiviteSuivieCommeVue,
  obtenirProduitsVendeur,
} = require("../controllers/sellerController");

const protegerRoute = require("../middleware/authMiddleware");
const protegerRouteOptionnelle = require("../middleware/authMiddlewareOptionnelle");
const protegerModerateur = require("../middleware/sellerModeratorMiddleware");
const {
  obtenirBoutiquesEnAttente,
  traiterModerationBoutique,
  renvoyerBoutiqueEnModeration,
} = require("../controllers/sellerModerationController");
const {
  creerBoutiqueComplete,
  genererUrlsPresigneesCreation,
  obtenirConditionsVendeur,
} = require("../services/sellerOnboarding");

const router = express.Router();

// Vérifie que le corps de la requête est un objet JSON.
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

// Conditions vendeurs publiées par configuration; aucune condition légale n’est inventée ici.
router.get("/terms", obtenirConditionsVendeur);

// CRÉER UNE BOUTIQUE
// Authentification obligatoire


router.post(
  "/",
  protegerRoute,
  verifierCorpsRequete,
  creerBoutiqueComplete
);

router.post(
  "/onboarding/images/presigned-urls",
  protegerRoute,
  verifierCorpsRequete,
  genererUrlsPresigneesCreation
);

// Modération accessible uniquement aux identifiants configurés dans SELLER_MODERATOR_USER_IDS.
router.get("/moderation/pending", protegerRoute, protegerModerateur, obtenirBoutiquesEnAttente);
router.patch(
  "/moderation/:sellerId",
  protegerRoute,
  protegerModerateur,
  verifierCorpsRequete,
  traiterModerationBoutique,
);

// =====================================================
// RÉCUPÉRER LA BOUTIQUE DE L'UTILISATEUR CONNECTÉ
// Authentification obligatoire
// =====================================================

router.get(
  "/me",
  protegerRoute,
  obtenirMaBoutique
);

router.patch("/me/profile", protegerRoute, verifierCorpsRequete, modifierProfilBoutique);
router.patch("/me/privacy-settings", protegerRoute, verifierCorpsRequete, modifierConfidentialiteProfessionnelle);
router.post("/me/moderation/resubmit", protegerRoute, renvoyerBoutiqueEnModeration);
router.patch("/me/directory-profile", protegerRoute, verifierCorpsRequete, modifierProfilAnnuaireVendeur);
router.get("/directory", protegerRoute, obtenirAnnuaireVendeurs);
router.get(
  "/discovery/campaigns",
  protegerRoute,
  obtenirCampagnesDecouverteActives
);

// Générer des URL temporaires pour envoyer les photos directement à R2.
router.post(
  "/me/profile-images/presigned-urls",
  protegerRoute,
  verifierCorpsRequete,
  genererUrlsPhotosProfil
);

// Vérifier les objets R2 puis enregistrer leurs URL dans PostgreSQL.
router.put(
  "/me/profile-images",
  protegerRoute,
  verifierCorpsRequete,
  enregistrerPhotosProfil
);

router.get("/following", protegerRoute, obtenirVendeursSuivis);
router.post(
  "/following/:userId/seen",
  protegerRoute,
  marquerActiviteSuivieCommeVue
);
router.get("/:userId/follow", protegerRoute, obtenirEtatSuiviVendeur);
router.put("/:userId/follow", protegerRoute, modifierSuiviVendeur);
router.delete("/:userId/follow", protegerRoute, modifierSuiviVendeur);

// Récupérer la vitrine publique et ses avis.
router.get("/:userId/reviews", obtenirAvisVendeur);
router.get("/:userId", obtenirBoutiquePublique);
router.get("/:userId/photos", obtenirPhotosVendeur);
router.get("/:userId/products", protegerRouteOptionnelle, obtenirProduitsVendeur);

module.exports = router;
