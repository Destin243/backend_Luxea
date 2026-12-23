const pool=require('../config/database');
const SLUGS=new Set(['terms','privacy','commercial']);
const lireDocument=async(req,res)=>{
 const slug=req.params.slug;const language=req.query.language==='en'?'en':'fr';if(!SLUGS.has(slug))return res.status(404).json({success:false,message:'Document introuvable.'});
 try{const result=await pool.query(`SELECT slug,language,version,title,content,published_at,updated_at FROM legal_documents WHERE slug=$1 AND language=$2 AND published_at IS NOT NULL ORDER BY published_at DESC LIMIT 1`,[slug,language]);if(!result.rowCount)return res.json({success:true,available:false,document:null});return res.json({success:true,available:true,document:result.rows[0]});}
 catch(error){console.error('Erreur lecture document légal :',error.message);return res.status(500).json({success:false,message:'Impossible de charger le document.'});}
};
const publierDocument=async(req,res)=>{
 const slug=req.params.slug;const {language,version,title,content,publish}=req.body||{};
 if(!SLUGS.has(slug)||!['fr','en'].includes(language)||typeof version!=='string'||!version.trim()||version.length>80||typeof title!=='string'||!title.trim()||title.length>200||typeof content!=='string'||!content.trim()||content.length>200000||typeof publish!=='boolean')return res.status(400).json({success:false,message:'Document ou version invalide.'});
 try{const result=await pool.query(`INSERT INTO legal_documents(slug,language,version,title,content,published_at,updated_at,updated_by) VALUES($1,$2,$3,$4,$5,CASE WHEN $6 THEN NOW() ELSE NULL END,NOW(),$7) ON CONFLICT(slug,language,version) DO UPDATE SET title=EXCLUDED.title,content=EXCLUDED.content,published_at=CASE WHEN $6 THEN COALESCE(legal_documents.published_at,NOW()) ELSE NULL END,updated_at=NOW(),updated_by=EXCLUDED.updated_by RETURNING slug,language,version,title,content,published_at,updated_at`,[slug,language,version.trim(),title.trim(),content.trim(),publish,req.user.id]);return res.json({success:true,document:result.rows[0]});}
 catch(error){console.error('Erreur publication document légal :',error.message);return res.status(500).json({success:false,message:'Impossible d’enregistrer le document.'});}
};
module.exports={lireDocument,publierDocument};
