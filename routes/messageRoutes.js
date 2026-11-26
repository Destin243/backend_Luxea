const express = require('express');

const router = express.Router();

const {
  obtenirOuCreerConversation,
  envoyerMessage,
  obtenirMessages,
  obtenirConversations,
} = require('../controllers/messageController');

const protegerRoute = require('../middleware/authMiddleware');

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