const pool=require('../config/database');
const lister=async(req,res)=>{
 try{const result=await pool.query(`SELECT u.id,CASE WHEN COALESCE(p.show_name,TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,CASE WHEN COALESCE(p.show_name,TRUE) THEN u.prenom ELSE NULL END AS prenom,CASE WHEN COALESCE(p.show_profile_photo,TRUE) THEN u.profile_photo_url ELSE NULL END AS profile_photo_url,c.nickname,c.created_at FROM user_contacts c JOIN users u ON u.id=c.contact_user_id LEFT JOIN privacy_preferences p ON p.user_id=u.id WHERE c.owner_user_id=$1 ORDER BY COALESCE(c.nickname,u.prenom||' '||u.nom),u.id`,[req.user.id]);return res.json({success:true,contacts:result.rows});}
 catch(error){console.error('Erreur contacts :',error.message);return res.status(500).json({success:false,message:'Impossible de charger les contacts.'});}
};
const ajouter=async(req,res)=>{
 const id=Number(req.body?.user_id);const nickname=req.body?.nickname;
 if(!Number.isSafeInteger(id)||id<1||id===Number(req.user.id)||(nickname!=null&&(typeof nickname!=='string'||nickname.trim().length>80)))return res.status(400).json({success:false,message:'Contact invalide.'});
 try{const user=await pool.query('SELECT id FROM users WHERE id=$1 AND account_status=\'active\'',[id]);if(!user.rowCount)return res.status(404).json({success:false,message:'Compte introuvable.'});const result=await pool.query(`INSERT INTO user_contacts(owner_user_id,contact_user_id,nickname) VALUES($1,$2,$3) ON CONFLICT(owner_user_id,contact_user_id) DO UPDATE SET nickname=EXCLUDED.nickname RETURNING owner_user_id,contact_user_id,nickname,created_at`,[req.user.id,id,nickname?.trim()||null]);return res.status(201).json({success:true,contact:result.rows[0]});}
 catch(error){console.error('Erreur ajout contact :',error.message);return res.status(500).json({success:false,message:'Impossible d’ajouter ce contact.'});}
};
const supprimer=async(req,res)=>{
 const id=Number(req.params.userId);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:'Identifiant invalide.'});
 try{const result=await pool.query('DELETE FROM user_contacts WHERE owner_user_id=$1 AND contact_user_id=$2 RETURNING contact_user_id',[req.user.id,id]);if(!result.rowCount)return res.status(404).json({success:false,message:'Contact introuvable.'});return res.json({success:true});}
 catch(error){console.error('Erreur retrait contact :',error.message);return res.status(500).json({success:false,message:'Impossible de retirer ce contact.'});}
};
const rechercher=async(req,res)=>{
 const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):'';if(q.length<2)return res.status(400).json({success:false,message:'Saisis au moins deux caractères.'});
 try{const result=await pool.query(`SELECT u.id,CASE WHEN COALESCE(p.show_name,TRUE) THEN u.nom ELSE 'Utilisateur' END AS nom,CASE WHEN COALESCE(p.show_name,TRUE) THEN u.prenom ELSE NULL END AS prenom,CASE WHEN COALESCE(p.show_profile_photo,TRUE) THEN u.profile_photo_url ELSE NULL END AS profile_photo_url,EXISTS(SELECT 1 FROM user_contacts c WHERE c.owner_user_id=$1 AND c.contact_user_id=u.id) AS is_contact FROM users u LEFT JOIN privacy_preferences p ON p.user_id=u.id WHERE u.id<>$1 AND u.account_status='active' AND ((COALESCE(p.show_name,TRUE)=TRUE AND concat_ws(' ',u.prenom,u.nom) ILIKE '%'||$2||'%') OR u.id::text=$2) AND NOT EXISTS(SELECT 1 FROM blocked_users b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=$1)) ORDER BY u.id LIMIT 20`,[req.user.id,q]);return res.json({success:true,users:result.rows});}
 catch(error){console.error('Erreur recherche contacts :',error.message);return res.status(500).json({success:false,message:'Impossible de rechercher ces comptes.'});}
};
module.exports={lister,ajouter,supprimer,rechercher};
