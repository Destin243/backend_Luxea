const express = require('express');
const protegerRoute = require('../middleware/authMiddleware');
const controller = require('../controllers/privacyController');
const { telechargerExport } = require('../controllers/privacyExportController');
const reports = require('../controllers/contentReportController');
const protegerModerateur = require('../middleware/sellerModeratorMiddleware');
const contacts = require('../controllers/contactController');

const router = express.Router();
router.use(protegerRoute);
router.get('/preferences', controller.lirePreferences);
router.patch('/preferences', controller.modifierPreferences);
router.get('/blocked-accounts', controller.listerComptesBloques);
router.post('/blocked-accounts/:userId', controller.bloquerCompte);
router.delete('/blocked-accounts/:userId', controller.debloquerCompte);
router.get('/message-settings', controller.lireReglesMessages);
router.patch('/message-settings', controller.modifierReglesMessages);
router.get('/contacts', contacts.lister);
router.get('/contacts/search', contacts.rechercher);
router.post('/contacts', contacts.ajouter);
router.delete('/contacts/:userId', contacts.supprimer);
router.post('/data-export', telechargerExport);
router.post('/reports', reports.signalerContenu);
router.get('/reports/pending', protegerModerateur, reports.listerSignalements);
router.patch('/reports/:id', protegerModerateur, reports.traiterSignalement);

module.exports = router;
