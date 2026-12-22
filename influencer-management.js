const crypto=require('node:crypto');
const {isAdminEmail,scopeKey}=require('./admin-access');
const {instagramProfile,profileUsername}=require('./instagram-profile');
const {videoEmbed}=require('./post-links');
const instagramKey=handle=>'managed-instagram:'+handle.toLowerCase();
const parse=value=>{try{return JSON.parse(value||'{}')}catch{return {}}};
async function instagramOwner(db,handle){
 const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(instagramKey(handle));
 return row?.value||null;
}
async function reserveInstagram(db,handle,id){
 const owner=await instagramOwner(db,handle);
 const profile=await db.prepare('SELECT id FROM creator_profiles WHERE lower(handle)=? AND id<>?').get(handle,id);
 if((owner&&owner!==id)||profile)throw Error('That Instagram ID is already in use.');
 await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(instagramKey(handle),id);
}
async function usernameTaken(db,handle,id=''){
 const row=await db.prepare('SELECT id FROM creator_profiles WHERE lower(handle)=? AND id<>?').get(handle.toLowerCase(),id);
 const owner=await instagramOwner(db,handle);
 return !!row||!!(owner&&owner!==id);
}
async function lockNames(db){if(db.dialect==='postgres')await db.exec('SELECT pg_advisory_xact_lock(74103821)')}
function installInfluencerManagement(app,db,auth,{validateCreator,validPassword,normalizeEmail,bcrypt}){
 app.get('/api/username-availability',require('express-rate-limit').rateLimit({windowMs:60000,limit:60,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{
  const raw=String(req.query.username||'').trim().replace(/^@/,'').toLowerCase();
  let valid=true;try{profileUsername(raw,'');if(!raw)valid=false}catch{valid=false}
  if(!valid)return res.json({available:false,suggestions:[],valid:false});
  const id=req.user?.id||'',available=!(await usernameTaken(db,raw,id)),suggestions=[];
  if(!available){
   const base=raw.slice(0,25);
   for(const suffix of ['_real','_hq','_01','_official','_02','_03','_04','_05','_06','_07','_08','_09','_10']){
    const candidate=(base+suffix).slice(0,30);
    try{profileUsername(candidate,'')}catch{continue}
    if(!(await usernameTaken(db,candidate,id))&&!suggestions.includes(candidate))suggestions.push(candidate);
    if(suggestions.length===4)break;
   }
  }
  res.json({valid:true,available,suggestions});
 });
 const fail=(res,error)=>res.status(400).json({error:error.message});
 const getCreator=async id=>await db.prepare("SELECT u.*,c.handle FROM users u JOIN creator_profiles c ON c.id=u.id WHERE u.id=? AND u.role='creator'").get(id);
 app.post('/api/admin/creators',auth(['admin']),async(req,res)=>{
  let data;try{data=validateCreator(req.body)}catch(error){return fail(res,error)}
  const passwordHash=await bcrypt.hash(data.password,12),id=crypto.randomUUID();
  try{await db.transaction(async()=>{
   await lockNames(db);
   if(data.email&&await db.prepare('SELECT id FROM users WHERE lower(email)=?').get(data.email))throw Error('An account already exists with this email.');
   if(await usernameTaken(db,data.handle,id))throw Error('Username already exists. Please try another username.');
   await reserveInstagram(db,require('./instagram-profile').instagramProfile(data.instagramUrl).handle,id);
   const details={authProvider:'password',emailVerified:false,managedByAdmin:true,onboardingRequired:false,onboardingCompleted:true,username:data.handle,instagramUrl:data.instagramUrl,contactEmail:data.email||'',phone:data.phone};
   await db.prepare("INSERT INTO users(id,name,email,password,role,status,details) VALUES(?,?,?,?,'creator','approved',?)").run(id,data.name,data.email,passwordHash,JSON.stringify(details));
   await db.prepare("INSERT INTO creator_profiles(id,handle,city,category,followers,views,rating,engagement,about) VALUES(?,?,'','Lifestyle',0,0,0,0,'')").run(id,data.handle);
   await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?)').run('managed-credential:'+id,'true');
  })}catch(error){if(error.code==='23505')return fail(res,Error('Email or Instagram ID already exists.'));return fail(res,error)}
  res.status(201).json({ok:true,id,username:data.handle,bioPath:'/'+encodeURIComponent(data.handle)});
 });
 app.patch('/api/admin/creators/:id',auth(['admin']),async(req,res)=>{
  const id=req.params.id,user=await getCreator(id);if(!user)return res.sendStatus(404);
  const b=req.body;let name,email,instagram,phone,passwordHash,handle;
  try{
   name=String(b.name||'').trim();if(!name||name.length>120)throw Error('Enter a valid name.');
   email=String(b.email||'').trim()?normalizeEmail(b.email):null;
   if(isAdminEmail(user.email)||(email&&isAdminEmail(email)))throw Error('Administrative account credentials cannot be edited here.');
   instagram=instagramProfile(b.instagram);handle=profileUsername(b.username||user.handle,instagram.handle).handle;
   phone=String(b.phone||'').trim();if(phone&&!/^\+?[\d\s()-]{7,25}$/.test(phone))throw Error('Enter a valid mobile number.');
   if(b.password){if(!validPassword(b.password)||b.password!==b.confirmPassword)throw Error('Enter matching passwords of at least 10 characters.');passwordHash=await bcrypt.hash(b.password,12)}
  }catch(error){return fail(res,error)}
  try{await db.transaction(async()=>{
   await lockNames(db);
   if(email&&await db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(email,id))throw Error('An account already exists with this email.');
   if(await usernameTaken(db,handle,id))throw Error('Username already exists. Please try another username.');
   await reserveInstagram(db,instagram.handle,id);
   const details=parse(user.details),oldInstagram=(()=>{try{return instagramProfile(details.instagramUrl).handle}catch{return ''}})();
   if(oldInstagram&&oldInstagram!==instagram.handle){
    const oldKey=instagramKey(oldInstagram);
    await db.prepare('DELETE FROM platform_settings WHERE key=? AND value=?').run(oldKey,id);
   }
   details.instagramUrl=instagram.instagramUrl;details.username=handle;details.handle=handle;details.phone=phone;
   details.whatsapp=String(b.whatsapp||'').trim().slice(0,25);
   details.city=String(b.city||'').trim().slice(0,120);
   details.about=String(b.about||'').trim().slice(0,2000);details.contactEmail=email||'';if(email!==(user.email||null))details.emailVerified=false;
   if(email!==(user.email||null)){
    await db.prepare("DELETE FROM oauth_identities WHERE provider='google' AND user_id=?").run(id);
    await db.prepare('DELETE FROM platform_settings WHERE key=?').run('email-proof:'+id);
    await revokeCreatorSessions(db,id);
   }
   if(passwordHash){await revokeCreatorSessions(db,id);await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('managed-credential:'+id,'true');}
   await db.prepare('UPDATE users SET name=?,email=?,password=?,details=? WHERE id=?').run(name,email,passwordHash||user.password,JSON.stringify(details),id);
   await db.prepare('UPDATE creator_profiles SET handle=?,city=?,category=?,about=? WHERE id=?').run(handle,details.city,String(b.category||'Lifestyle').trim().slice(0,80)||'Lifestyle',details.about,id);
  })}catch(error){return fail(res,error)}
  res.json({ok:true});
 });
 app.get('/api/admin/creators/:id/posts',auth(['admin']),async(req,res)=>{
  if(!await getCreator(req.params.id))return res.sendStatus(404);
  const posts=await db.prepare('SELECT id,url,type FROM portfolio_items WHERE creator_id=? ORDER BY id DESC').all(req.params.id);
  const keys=new Set((await db.prepare("SELECT key FROM platform_settings WHERE key LIKE 'post-thumbnail:%'").all()).map(r=>r.key));
  res.json(posts.map(p=>({...p,thumbnail:keys.has('post-thumbnail:'+p.id)?require('./post-thumbnails').thumbnailUrl(p.id):null})));
 });
 app.post('/api/admin/creators/:id/posts',auth(['admin']),async(req,res)=>{
  if(!await getCreator(req.params.id))return res.sendStatus(404);
  const {platform,url}=req.body;try{videoEmbed(platform,url)}catch(error){return fail(res,error)}
  const id=String(Date.now()).padStart(16,'0')+'-'+crypto.randomUUID();
  await db.prepare('INSERT INTO portfolio_items VALUES(?,?,?,?)').run(id,req.params.id,url,platform);
  res.status(201).json({ok:true,id});
 });
 app.patch('/api/admin/creators/:id/posts/:postId',auth(['admin']),async(req,res)=>{
  if(!await getCreator(req.params.id))return res.sendStatus(404);
  const {platform,url}=req.body;
  try{videoEmbed(platform,url)}catch(error){return fail(res,error)}
  const result=await db.prepare('UPDATE portfolio_items SET url=?,type=? WHERE id=? AND creator_id=?').run(url,platform,req.params.postId,req.params.id);
  if(!result.changes)return res.sendStatus(404);
  res.json({ok:true});
 });
 app.delete('/api/admin/creators/:id/posts/:postId',auth(['admin']),async(req,res)=>{
  const result=await db.prepare('DELETE FROM portfolio_items WHERE id=? AND creator_id=?').run(req.params.postId,req.params.id);
  if(!result.changes)return res.sendStatus(404);
  await db.prepare('DELETE FROM platform_settings WHERE key=?').run('post-thumbnail:'+req.params.postId);
  res.json({ok:true});
 });
}
async function revokeCreatorSessions(db,id){
 const sessions=await db.prepare('SELECT token FROM sessions WHERE user_id=?').all(id);
 for(const s of sessions){
  if(await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(scopeKey(s.token)))continue;
  await db.prepare('DELETE FROM sessions WHERE token=?').run(s.token);
 }
}
module.exports={usernameTaken,instagramOwner,reserveInstagram,lockNames,instagramKey,installInfluencerManagement};
