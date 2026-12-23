const pool=require('../config/database');
const {signalerNotificationInterne}=require('../services/notificationService');

const lister=async(req,res)=>{
  const side=req.query.side==='sent'?'sender_user_id':'recipient_user_id';
  try{
    const result=await pool.query(`SELECT r.id,r.sender_user_id,r.recipient_user_id,r.initial_message,r.status,r.conversation_id,r.created_at,r.updated_at,
      CASE WHEN r.sender_user_id=$1 THEN CASE WHEN COALESCE(p.show_name,TRUE) THEN u.nom ELSE 'Utilisateur' END ELSE CASE WHEN COALESCE(p.show_name,TRUE) THEN u.nom ELSE 'Utilisateur' END END AS other_name,
      CASE WHEN COALESCE(p.show_profile_photo,TRUE) THEN u.profile_photo_url ELSE NULL END AS other_photo_url
      FROM message_requests r JOIN users u ON u.id=CASE WHEN r.sender_user_id=$1 THEN r.recipient_user_id ELSE r.sender_user_id END
      LEFT JOIN privacy_preferences p ON p.user_id=u.id WHERE r.${side}=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`,[req.user.id]);
    return res.json({success:true,requests:result.rows});
  }catch(error){console.error('Erreur lecture demandes message :',error.message);return res.status(500).json({success:false,message:'Impossible de charger les demandes.'});}
};

const creer=async(req,res)=>{
  const recipientId=Number(req.body?.recipient_user_id); const content=req.body?.initial_message;
  if(!Number.isSafeInteger(recipientId)||recipientId<1||recipientId===Number(req.user.id)||typeof content!=='string'||!content.trim()||content.trim().length>5000)return res.status(400).json({success:false,message:'Destinataire ou message invalide.'});
  try{
    const users=await pool.query(`SELECT u.id,COALESCE(p.who_can_message,'everyone') AS rule FROM users u LEFT JOIN privacy_preferences p ON p.user_id=u.id WHERE u.id=$1 AND u.account_status='active'`,[recipientId]);
    if(!users.rowCount)return res.status(404).json({success:false,message:'Compte introuvable.'});
    const blocked=await pool.query(`SELECT EXISTS(SELECT 1 FROM blocked_users WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1)) AS blocked`,[req.user.id,recipientId]);
    if(blocked.rows[0]?.blocked)return res.status(403).json({success:false,message:'Cette demande n’est pas autorisée.'});
    if(users.rows[0].rule==='nobody')return res.status(403).json({success:false,message:'Ce compte ne reçoit pas de demandes de conversation.'});
    if(users.rows[0].rule==='followers'){
      const follow=await pool.query('SELECT 1 FROM seller_follows WHERE follower_user_id=$1 AND seller_user_id=$2',[req.user.id,recipientId]);
      if(!follow.rowCount)return res.status(403).json({success:false,message:'Ce compte accepte les demandes de ses abonnés uniquement.'});
    }
    const already=await pool.query(`SELECT id FROM conversations WHERE (user1_id=$1 AND user2_id=$2) OR (user1_id=$2 AND user2_id=$1) LIMIT 1`,[req.user.id,recipientId]);
    if(already.rowCount)return res.status(409).json({success:false,message:'Une conversation existe déjà.',conversation_id:already.rows[0].id});
    const result=await pool.query(`INSERT INTO message_requests(sender_user_id,recipient_user_id,initial_message) VALUES($1,$2,$3) RETURNING id,status,created_at`,[req.user.id,recipientId,content.trim()]);
    signalerNotificationInterne({recipientId,actorId:Number(req.user.id),type:'message_request',entityId:Number(result.rows[0].id),dedupeKey:`message-request:${result.rows[0].id}`});
    return res.status(201).json({success:true,request:result.rows[0]});
  }catch(error){if(error.code==='23505')return res.status(409).json({success:false,message:'Une demande est déjà en attente.'});console.error('Erreur création demande message :',error.message);return res.status(500).json({success:false,message:'Impossible d’envoyer la demande.'});}
};

const traiter=async(req,res)=>{
  const id=Number(req.params.id);const action=req.params.action;
  if(!Number.isSafeInteger(id)||id<1||!['accept','reject'].includes(action))return res.status(400).json({success:false,message:'Demande ou action invalide.'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const request=await client.query(`SELECT * FROM message_requests WHERE id=$1 AND recipient_user_id=$2 AND status='pending' FOR UPDATE`,[id,req.user.id]);
    if(!request.rowCount){await client.query('ROLLBACK');return res.status(404).json({success:false,message:'Demande introuvable ou déjà traitée.'});}
    const item=request.rows[0];let conversationId=null;
    if(action==='accept'){
      const blocked=await client.query(`SELECT EXISTS(SELECT 1 FROM blocked_users WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1)) AS blocked`,[item.sender_user_id,item.recipient_user_id]);
      if(blocked.rows[0]?.blocked){await client.query('ROLLBACK');return res.status(403).json({success:false,message:'Cette demande n’est plus autorisée.'});}
      const existing=await client.query(`SELECT id FROM conversations WHERE (user1_id=$1 AND user2_id=$2) OR (user1_id=$2 AND user2_id=$1) LIMIT 1`,[item.sender_user_id,item.recipient_user_id]);
      const conversation=existing.rows[0]|| (await client.query('INSERT INTO conversations(user1_id,user2_id) VALUES($1,$2) RETURNING id',[item.sender_user_id,item.recipient_user_id])).rows[0];
      conversationId=conversation.id;
      await client.query(`INSERT INTO messages(conversation_id,sender_id,contenu) VALUES($1,$2,$3)`,[conversationId,item.sender_user_id,item.initial_message]);
    }
    await client.query('UPDATE message_requests SET status=$2,conversation_id=$3,updated_at=NOW() WHERE id=$1',[id,action==='accept'?'accepted':'rejected',conversationId]);
    await client.query('COMMIT');
    if(action==='accept')return res.json({success:true,status:'accepted',conversation_id:conversationId});
    return res.json({success:true,status:'rejected'});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});console.error('Erreur décision demande message :',error.message);return res.status(500).json({success:false,message:'Impossible de traiter la demande.'});}
  finally{client.release();}
};

const annuler=async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:'Identifiant invalide.'});
  try{const result=await pool.query(`UPDATE message_requests SET status='cancelled',updated_at=NOW() WHERE id=$1 AND sender_user_id=$2 AND status='pending' RETURNING id`,[id,req.user.id]);if(!result.rowCount)return res.status(404).json({success:false,message:'Demande introuvable ou déjà traitée.'});return res.json({success:true});}
  catch(error){console.error('Erreur annulation demande message :',error.message);return res.status(500).json({success:false,message:'Impossible d’annuler la demande.'});}
};

module.exports={lister,creer,traiter,annuler};
