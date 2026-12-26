const express = require("express");
const router = express.Router();

const {
  obtenirProduits,
  soutenirProduit,
  enregistrerPartageProduit,
  ajouterCommentaire,
  obtenirCommentaires,
  modifierCommentaire,
  supprimerCommentaire,
  genererUrlsPresignees,
  finaliserPublication,
} = require("../controllers/productController");

const protegerRoute = require("../middleware/authMiddleware");
const protegerRouteOptionnelle = require("../middleware/authMiddlewareOptionnelle");

// Validation des identifiants
const validerProduitId = (req, res, next) => {
  const { id } = req.params;

  if (!/^[1-9]\d*$/.test(id)) {
    return res.status(400).json({
      success: false,
      message: "Identifiant de publication invalide.",
    });
  }

  next();
};

// Récupérer les publications
router.get("/", protegerRouteOptionnelle, obtenirProduits);

// Générer les URL présignées
router.post(
  "/presigned-urls",
  protegerRoute,
  genererUrlsPresignees
);

// Finaliser une publication après l'envoi vers R2
router.post(
  "/finaliser",
  protegerRoute,
  finaliserPublication
);

// Soutenir ou retirer le soutien d'une publication.
// POST reste disponible pour compatibilité avec les anciennes versions mobiles.
router.put(
  "/:id/soutien",
  protegerRoute,
  validerProduitId,
  soutenirProduit
);
router.delete(
  "/:id/soutien",
  protegerRoute,
  validerProduitId,
  soutenirProduit
);
router.post(
  "/:id/soutien",
  protegerRoute,
  validerProduitId,
  soutenirProduit
);

// Enregistrer un partage de publication
router.post(
  "/:id/partage",
  protegerRoute,
  validerProduitId,
  enregistrerPartageProduit
);

// Récupérer les commentaires
router.get(
  "/:id/commentaires",
  validerProduitId,
  obtenirCommentaires
);

// Ajouter un commentaire
router.post(
  "/:id/commentaires",
  protegerRoute,
  validerProduitId,
  ajouterCommentaire
);
router.patch(
  "/:id/commentaires/:commentId",
  protegerRoute,
  validerProduitId,
  modifierCommentaire
);
router.delete(
  "/:id/commentaires/:commentId",
  protegerRoute,
  validerProduitId,
  supprimerCommentaire
);

module.exports = router;
