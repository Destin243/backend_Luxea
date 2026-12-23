const express=require('express');
const protegerModerateur=require('../middleware/sellerModeratorMiddleware');
const controller=require('../controllers/legalDocumentController');
const router=express.Router();
router.get('/documents/:slug',controller.lireDocument);
router.put('/documents/:slug',protegerModerateur,controller.publierDocument);
module.exports=router;
