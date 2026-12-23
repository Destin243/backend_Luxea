const pool = require('../config/database');

const CATEGORIES = ['account','privacy','seller','messages','payments','bug','other'];
const getUserTicket = async (ticketId, userId) => pool.query('SELECT id,subject,category,message,status,staff_reply,created_at,updated_at FROM support_tickets WHERE id=$1 AND user_id=$2', [ticketId,userId]);

const creerTicket = async (req,res) => {
  const { subject, category, message } = req.body || {};
  if (typeof subject !== 'string' || !subject.trim() || subject.trim().length > 160 || !CATEGORIES.includes(category) || typeof message !== 'string' || !message.trim() || message.trim().length > 10000) return res.status(400).json({success:false,message:'Sujet, catégorie ou message invalide.'});
  try {
    const result=await pool.query('INSERT INTO support_tickets(user_id,subject,category,message) VALUES($1,$2,$3,$4) RETURNING id,subject,category,message,status,created_at',[req.user.id,subject.trim(),category,message.trim()]);
    return res.status(201).json({success:true,ticket:result.rows[0]});
  } catch(error) { console.error('Erreur création ticket assistance :',error.message); return res.status(500).json({success:false,message:'Impossible d’envoyer la demande.'}); }
};

const listerMesTickets=async(req,res)=>{
  try { const result=await pool.query('SELECT id,subject,category,status,created_at,updated_at FROM support_tickets WHERE user_id=$1 ORDER BY updated_at DESC,id DESC LIMIT 100',[req.user.id]); return res.json({success:true,tickets:result.rows}); }
  catch(error){console.error('Erreur liste tickets :',error.message);return res.status(500).json({success:false,message:'Impossible de charger les demandes.'});}
};
const obtenirMonTicket=async(req,res)=>{
  const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:'Identifiant invalide.'});
  try { const result=await getUserTicket(id,req.user.id); if(!result.rowCount)return res.status(404).json({success:false,message:'Demande introuvable.'}); return res.json({success:true,ticket:result.rows[0]}); }
  catch(error){console.error('Erreur lecture ticket :',error.message);return res.status(500).json({success:false,message:'Impossible de charger cette demande.'});}
};
const listerTicketsEnAttente=async(_req,res)=>{
  try { const result=await pool.query("SELECT id,user_id,subject,category,message,status,created_at FROM support_tickets WHERE status IN ('open','in_progress') ORDER BY created_at ASC LIMIT 100"); return res.json({success:true,tickets:result.rows}); }
  catch(error){console.error('Erreur file assistance :',error.message);return res.status(500).json({success:false,message:'Impossible de charger la file assistance.'});}
};
const traiterTicket=async(req,res)=>{
  const id=Number(req.params.id); const {status,reply}=req.body||{};
  if(!Number.isSafeInteger(id)||id<1||!['in_progress','answered','closed'].includes(status)||(reply!=null&&(typeof reply!=='string'||reply.trim().length>10000)))return res.status(400).json({success:false,message:'Réponse ou statut invalide.'});
  try { const result=await pool.query("UPDATE support_tickets SET status=$2,staff_reply=COALESCE($3,staff_reply),handled_by=$4,handled_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING id,user_id,status,staff_reply,updated_at",[id,status,reply?.trim()||null,req.user.id]); if(!result.rowCount)return res.status(404).json({success:false,message:'Demande introuvable.'}); return res.json({success:true,ticket:result.rows[0]}); }
  catch(error){console.error('Erreur traitement ticket :',error.message);return res.status(500).json({success:false,message:'Impossible de traiter cette demande.'});}
};
module.exports={creerTicket,listerMesTickets,obtenirMonTicket,listerTicketsEnAttente,traiterTicket};
