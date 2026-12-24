const express = require('express');

const router = express.Router();

const {
  obtenirOuCreerConversation,
  envoyerMessage,
  obtenirMessages,
  obtenirConversations,
  obtenirUrlPhotoMessage,
  enregistrerPhotoMessage,
  marquerMessagesRecus,
  marquerMessagesLus,
  masquerMessage,
  ajouterReaction,
  retirerReaction,
} = require('../controllers/messageController');

const protegerRoute = require('../middleware/authMiddleware');
const messageRequestController = require('../controllers/messageRequestController');

// Vérifie que conversationId est un entier positif.
const validerConversationId = (req, res, next) => {
  const { conversationId } = req.params;

  if (!/^[1-9]\d*$/.test(conversationId)) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de conversation invalide.',
    });
  }

  next();
};

// Liste les conversations de l'utilisateur connecté.
router.get('/requests', protegerRoute, messageRequestController.lister);
router.post('/requests', protegerRoute, messageRequestController.creer);
router.post('/requests/:id/:action', protegerRoute, messageRequestController.traiter);
router.delete('/requests/:id', protegerRoute, messageRequestController.annuler);

router.get(
  '/',
  protegerRoute,
  obtenirConversations
);

// Ouvre ou crée une conversation avec un utilisateur.
router.post(
  '/conversation',
  protegerRoute,
  obtenirOuCreerConversation
);

router.delete(
  '/conversation/:conversationId/messages/:messageId',
  protegerRoute,
  validerConversationId,
  masquerMessage
);

router.post(
  '/conversation/:conversationId/messages/:messageId/reactions',
  protegerRoute,
  validerConversationId,
  ajouterReaction
);

router.delete(
  '/conversation/:conversationId/messages/:messageId/reactions',
  protegerRoute,
  validerConversationId,
  retirerReaction
);

// Prépare un transfert direct et signé vers R2 pour une photo de message.
router.post(
  '/conversation/:conversationId/photos/presigned-url',
  protegerRoute,
  validerConversationId,
  obtenirUrlPhotoMessage
);

// Finalise l'enregistrement d'une photo déjà transférée vers R2.
router.post(
  '/conversation/:conversationId/photos',
  protegerRoute,
  validerConversationId,
  enregistrerPhotoMessage
);

router.post(
  '/conversation/:conversationId/delivered',
  protegerRoute,
  validerConversationId,
  marquerMessagesRecus
);
router.post(
  '/conversation/:conversationId/read',
  protegerRoute,
  validerConversationId,
  marquerMessagesLus
);

// Envoie un message dans une conversation.
router.post(
  '/conversation/:conversationId',
  protegerRoute,
  validerConversationId,
  envoyerMessage
);

// Récupère les messages d'une conversation.
router.get(
  '/conversation/:conversationId',
  protegerRoute,
  validerConversationId,
  obtenirMessages
);

module.exports = router;
