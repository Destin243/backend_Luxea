const pool=require('../config/database');
const KEYS=new Set(['push_enabled','email_enabled','sms_enabled','dnd_enabled','dnd_start','dnd_end','sound_enabled','vibration_enabled']);
const listerPreferences=async(req,res)=>{
 try{await pool.query('INSERT INTO notification_delivery_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING',[req.user.id]);const result=await pool.query('SELECT push_enabled,email_enabled,sms_enabled,dnd_enabled,dnd_start,dnd_end,sound_enabled,vibration_enabled,updated_at FROM notification_delivery_preferences WHERE user_id=$1',[req.user.id]);return res.json({success:true,preferences:result.rows[0]});}
 catch(error){console.error('Erreur lecture canaux notification :',error.message);return res.status(500).json({success:false,message:'Impossible de lire les préférences de livraison.'});}
};
const modifierPreferences=async(req,res)=>{
 const body=req.body;if(!body||typeof body!=='object'||Array.isArray(body)||!Object.keys(body).length||Object.keys(body).some(k=>!KEYS.has(k)))return res.status(400).json({success:false,message:'Préférences de livraison invalides.'});
 for(const [key,value] of Object.entries(body)){if(key.endsWith('_enabled')&&typeof value!=='boolean')return res.status(400).json({success:false,message:`${key} doit être vrai ou faux.`});if(['dnd_start','dnd_end'].includes(key)&&value!==null&&(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))return res.status(400).json({success:false,message:'Heure de silence invalide (HH:MM).'});}
 try{
  await pool.query('INSERT INTO notification_delivery_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING',[req.user.id]);
  const current=await pool.query('SELECT dnd_enabled,dnd_start,dnd_end FROM notification_delivery_preferences WHERE user_id=$1',[req.user.id]);
  const next={...current.rows[0],...body};if(next.dnd_enabled&&(!next.dnd_start||!next.dnd_end))return res.status(400).json({success:false,message:'Définis une heure de début et de fin avant d’activer le mode silencieux.'});
  const values=Object.values(body);const columns=Object.keys(body);const sets=columns.map((key,i)=>`${key}=$${i+2}`).concat('updated_at=NOW()').join(',');
  const result=await pool.query(`UPDATE notification_delivery_preferences SET ${sets} WHERE user_id=$1 RETURNING push_enabled,email_enabled,sms_enabled,dnd_enabled,dnd_start,dnd_end,sound_enabled,vibration_enabled,updated_at`,[req.user.id,...values]);return res.json({success:true,preferences:result.rows[0]});
 }catch(error){console.error('Erreur mise à jour canaux notification :',error.message);return res.status(500).json({success:false,message:'Impossible d’enregistrer les préférences de livraison.'});}
};
const enregistrerAppareil=async(req,res)=>{
 const {platform,token}=req.body||{};if(!['ios','android','web'].includes(platform)||typeof token!=='string'||token.trim().length<20||token.trim().length>4096)return res.status(400).json({success:false,message:'Plateforme ou jeton de notification invalide.'});
 try{const result=await pool.query(`INSERT INTO notification_devices(user_id,platform,token) VALUES($1,$2,$3) ON CONFLICT(token) DO UPDATE SET user_id=EXCLUDED.user_id,platform=EXCLUDED.platform,updated_at=NOW() RETURNING id,platform,updated_at`,[req.user.id,platform,token.trim()]);return res.status(201).json({success:true,device:result.rows[0]});}
 catch(error){console.error('Erreur inscription appareil notification :',error.message);return res.status(500).json({success:false,message:'Impossible d’enregistrer cet appareil.'});}
};
const retirerAppareil=async(req,res)=>{
 const {token}=req.body||{};if(typeof token!=='string'||!token.trim())return res.status(400).json({success:false,message:'Jeton requis.'});
 try{const result=await pool.query('DELETE FROM notification_devices WHERE user_id=$1 AND token=$2 RETURNING id',[req.user.id,token.trim()]);if(!result.rowCount)return res.status(404).json({success:false,message:'Appareil introuvable.'});return res.json({success:true});}
 catch(error){console.error('Erreur retrait appareil notification :',error.message);return res.status(500).json({success:false,message:'Impossible de retirer cet appareil.'});}
};
module.exports={listerPreferences,modifierPreferences,enregistrerAppareil,retirerAppareil};
