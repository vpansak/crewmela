const crypto=require('node:crypto');
const {inquiryNumber}=require('./admin-access');
const key=id=>'inquiry-review:'+id;
async function contactNumber(db){return inquiryNumber(db)}
function installInquiryReview(app,db,auth){
 const read=async id=>{const r=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(key(id));try{return JSON.parse(r?.value||'null')}catch{return null}};
 const save=async(id,v)=>db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key(id),JSON.stringify(v));
 const notify=async(id,message)=>db.prepare('INSERT INTO notifications(id,user_id,message) VALUES(?,?,?)').run(crypto.randomUUID(),id,message);
 app.post('/api/admin/inquiries/:id/send-to-creator',auth(['admin']),async(req,res)=>{
  const row=await db.prepare('SELECT id,creator_id,status FROM collaboration_requests WHERE id=?').get(req.params.id);
  if(!row||!row.creator_id)return res.status(404).json({error:'Creator inquiry not found.'});
  const result=await db.transaction(async()=>{
   const changed=await db.prepare("UPDATE collaboration_requests SET status='CREATOR REVIEW' WHERE id=? AND status='NEW REQUEST'").run(row.id);
   if(!changed.changes)return false;
   await save(row.id,{state:'pending',approvedBy:req.user.id,approvedAt:new Date().toISOString()});
   await notify(row.creator_id,'Inquiry '+row.id+' is ready for your review.');
   return true;
  });
  if(!result)return res.status(409).json({error:'This inquiry has already been reviewed.'});
  res.json({ok:true});
 });
 app.get('/api/creator-inquiries',auth(['creator']),async(req,res)=>{
  const rows=await db.prepare('SELECT r.*,u.name AS brand_name,u.email AS brand_email,u.details AS brand_details FROM collaboration_requests r LEFT JOIN users u ON u.id=r.brand_id WHERE r.creator_id=? ORDER BY r.created DESC').all(req.user.id);
  const result=[];
  for(const row of rows){
   const review=await read(row.id);if(!review||review.state==='pending'&&row.status!=='CREATOR REVIEW')continue;
   let d={},brand={};try{d=JSON.parse(row.details||'{}')}catch{}try{brand=JSON.parse(row.brand_details||'{}')}catch{}
   const publicForm=row.id.startsWith('INQ-');
   result.push({id:row.id,state:review.state,companyName:publicForm?d.companyName||'Company':row.brand_name||'Company',
    requirements:publicForm?d.requirements:row.details,title:row.title,budget:row.budget,date:row.date,
    email:publicForm?d.email:brand.contactEmail||row.brand_email,phone:publicForm?d.phone:brand.phone,
    whatsapp:publicForm?d.whatsapp:brand.whatsapp,website:publicForm?d.website:brand.website,
    additionalDetails:publicForm?d.additionalDetails:'',companySocials:publicForm?d.companySocials||[]:[],
    contactNumber:await contactNumber(db)});
  }
  res.set('Cache-Control','no-store').json(result);
 });
 app.post('/api/creator-inquiries/:id/decision',auth(['creator']),async(req,res)=>{
  if(!['accepted','declined'].includes(req.body.state))return res.status(400).json({error:'Choose a valid response.'});
  const row=await db.prepare('SELECT id,creator_id,status FROM collaboration_requests WHERE id=?').get(req.params.id);
  if(!row||row.creator_id!==req.user.id)return res.sendStatus(404);
  const review=await read(row.id);if(!review||review.state!=='pending')return res.status(409).json({error:'This inquiry has already been answered.'});
  const changed=await db.transaction(async()=>{
   const status=req.body.state==='accepted'?'CREATOR ACCEPTED':'CREATOR DECLINED';
   const update=await db.prepare("UPDATE collaboration_requests SET status=? WHERE id=? AND status='CREATOR REVIEW'").run(status,row.id);
   if(!update.changes)return false;
   await save(row.id,{...review,state:req.body.state,respondedAt:new Date().toISOString()});
   await notify(review.approvedBy,'Inquiry '+row.id+' was '+req.body.state+' by the creator.');
   return true;
  });
  if(!changed)return res.status(409).json({error:'This inquiry has already been answered.'});
  res.json({ok:true,state:req.body.state});
 });
}
module.exports={installInquiryReview};
