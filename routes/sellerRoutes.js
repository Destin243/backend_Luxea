const express = require("express");

const {
  creerBoutique,
  obtenirMaBoutique,
  obtenirBoutiquePublique,
  genererUrlsPhotosProfil,
  enregistrerPhotosProfil,
  obtenirProduitsVendeur,
} = require("../controllers/sellerController");

const protegerRoute = require("../middleware/authMiddleware");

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

// CRÉER UNE BOUTIQUE
// Authentification obligatoire


router.post(
  "/",
  protegerRoute,
  verifierCorpsRequete,
  creerBoutique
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

// Récupérer la vitrine publique avec les URL de ses photos.
router.get("/:userId", obtenirBoutiquePublique);
router.get("/:userId/products", obtenirProduitsVendeur);

module.exports = router;
