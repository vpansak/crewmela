const crypto=require('node:crypto');
const bcrypt=require('bcryptjs');
const {isAdminEmail}=require('./admin-access');
const digest=v=>crypto.createHash('sha256').update(String(v)).digest('hex');
const normalize=v=>typeof v==='string'?v.trim().toLowerCase():'';
const validEmail=v=>v.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const active=u=>u&&['creator','brand'].includes(u.role)&&!['blocked','rejected'].includes(u.status);
const validPassword=v=>typeof v==='string'&&v.length>=12&&Buffer.byteLength(v,'utf8')<=72;
async function lock(db,key){
 if(db.dialect==='postgres')await db.exec('SELECT pg_advisory_xact_lock(18421,'+Buffer.from(digest(key).slice(0,8),'hex').readInt32BE()+')');
}
async function limit(db,key,max,windowMs=900000){
 const now=Date.now(),bucket=Math.floor(now/windowMs),k='auth-rate:'+digest(key)+':'+bucket;
 return db.transaction(async()=>{
  await lock(db,k);
  const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(k),count=Number(row?.value||0);
  if(count>=max)return false;
  await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,String(count+1));
  await db.prepare('DELETE FROM platform_settings WHERE key=?').run('auth-rate:'+digest(key)+':'+(bucket-96));
  return true;
 });
}
async function revoke(db,id){
 const rows=await db.prepare('SELECT token FROM sessions WHERE user_id=?').all(id);
 for(const r of rows)await db.prepare('DELETE FROM platform_settings WHERE key=?').run('admin-session:'+r.token);
 await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
}
async function hasProof(db,id,email){
 const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get('email-proof:'+id);
 return row?.value===normalize(email);
}
async function markVerified(db,id,email){
 await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('email-proof:'+id,normalize(email));
}
async function clearUnverifiedCredentials(db,user){
 const marker=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get('managed-credential:'+user.id);
 await revoke(db,user.id);
 if(!marker)await db.prepare('UPDATE users SET password=NULL WHERE id=?').run(user.id);
 await db.prepare('DELETE FROM oauth_identities WHERE user_id=?').run(user.id);
 await db.prepare('DELETE FROM platform_settings WHERE key=?').run('google-bound:'+user.id);
}
function mailConfig(){
 const key=process.env.RESEND_API_KEY,from=process.env.AUTH_EMAIL_FROM;
 let base;try{base=new URL(process.env.APP_BASE_URL||'https://crewmela.vercel.app')}catch{return null}
 if(!key||!from||base.protocol!=='https:'||base.username||base.password||base.search||base.hash||base.pathname!=='/')return null;
 return {key,from,base:base.origin};
}
async function deliver(db,config,user,email,purpose){
 const token=crypto.randomBytes(32).toString('base64url'),k='email-auth:'+digest(token);
 await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?)').run(k,JSON.stringify({id:user.id,email,purpose,expires:Date.now()+900000}));
 const url=config.base+'/#email-token='+purpose+'.'+token;
 try{
  const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify({from:config.from,to:[email],subject:purpose==='reset'?'Reset your CreoMela password':'Verify your CreoMela email',text:'Open this single-use link within 15 minutes:\n'+url+'\nIf you did not request it, ignore this email.'}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Email delivery failed');
 }catch(e){await db.prepare('DELETE FROM platform_settings WHERE key=?').run(k);throw e}
}
function installEmailSecurity(app,db,auth,createSession){
 const dummy=bcrypt.hash(crypto.randomBytes(32).toString('hex'),12);
 app.get('/api/email-auth/config',(req,res)=>res.json({enabled:!!mailConfig()}));
 app.post('/api/email-auth/request',async(req,res)=>{
  const config=mailConfig();if(!config)return res.status(503).json({error:'Email delivery is not configured yet. Use your password or Google.'});
  const email=normalize(req.body.email),purpose=req.body.purpose==='reset'?'reset':'login';
  if(!validEmail(email))return res.status(400).json({error:'Enter a valid email address.'});
  if(!await limit(db,'mail-ip:'+req.ip,30)||!await limit(db,'mail-email:'+email,4))return res.status(429).json({error:'Too many requests. Try again in 15 minutes.'});
  const user=await db.prepare('SELECT * FROM users WHERE lower(email)=?').get(email);
  if(active(user)){
   try{await deliver(db,config,user,email,purpose)}catch{console.error('CreoMela authentication email delivery failed');return res.status(503).json({error:'Email delivery is temporarily unavailable. Try again later.'})}
  }
  res.json({ok:true,message:'If this email belongs to an account, a sign-in link has been sent.'});
 });
 app.post('/api/email-auth/change',auth(),async(req,res)=>{
  const config=mailConfig();if(!config)return res.status(503).json({error:'Email delivery is not configured yet.'});
  const email=normalize(req.body.email);if(!validEmail(email)||isAdminEmail(email)||!active(req.user))return res.status(400).json({error:'Enter a valid account email.'});
  const credential=await db.prepare('SELECT password FROM users WHERE id=?').get(req.user.id);
  if(credential?.password&&(typeof req.body.password!=='string'||Buffer.byteLength(req.body.password,'utf8')>72||!await bcrypt.compare(req.body.password,credential.password)))return res.status(403).json({error:'Enter your current password to change your email.'});
  const cookie=req.cookies.session,session=cookie&&await db.prepare('SELECT expires FROM sessions WHERE token=? AND user_id=?').get(digest(cookie),req.user.id);
  if(!session||session.expires-Date.now()<604800000-600000)return res.status(403).json({error:'Sign out and sign in again before changing your email.'});
  if(!await limit(db,'change:'+req.user.id,4)||!await limit(db,'mail-email:'+email,4))return res.status(429).json({error:'Too many requests. Try again later.'});
  const other=await db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(email,req.user.id);
  if(other)return res.status(409).json({error:'This email is already linked to another account.'});
  try{await deliver(db,config,req.user,email,'change')}catch{return res.status(503).json({error:'Email delivery is temporarily unavailable.'})}
  res.json({ok:true});
 });
 app.post('/api/email-auth/consume',async(req,res)=>{
  const token=String(req.body.token||''),purpose=String(req.body.purpose||'');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!['login','reset','change'].includes(purpose))return res.status(400).json({error:'Invalid or expired link.'});
  if(purpose==='reset'&&(!validPassword(req.body.password)||req.body.password!==req.body.confirmPassword))return res.status(400).json({error:'Enter matching passwords of at least 12 characters, up to 72 UTF-8 bytes.'});
  if(!await limit(db,'consume:'+req.ip,60))return res.status(429).json({error:'Too many requests.'});
  const k='email-auth:'+digest(token),password=purpose==='reset'?await bcrypt.hash(req.body.password,12):null;
  let uid;
  try{await db.transaction(async()=>{
   await lock(db,k);
   const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(k);let proof;try{proof=JSON.parse(row?.value||'null')}catch{}
   if(!proof||proof.purpose!==purpose||proof.expires<Date.now())throw Error('Invalid or expired link.');
   const user=await db.prepare('SELECT * FROM users WHERE id=?').get(proof.id);
   if(!active(user)||(purpose==='change'&&isAdminEmail(proof.email)))throw Error('Invalid or expired link.');
   if(purpose==='change'){
    if(req.user?.id!==user.id)throw Error('Sign in to the account that requested this change.');
    const other=await db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(proof.email,user.id);
    if(other)throw Error('This email is already in use.');
   }else if(normalize(user.email)!==proof.email)throw Error('Invalid or expired link.');
   const details=JSON.parse(user.details||'{}');
   // First proof of an unverified address invalidates credentials planted before verification.
   if(purpose==='login'&&!await hasProof(db,user.id,user.email)){
    await clearUnverifiedCredentials(db,user);
   }
   if(purpose==='reset'||purpose==='change'){
    if(purpose==='reset'&&!await hasProof(db,user.id,user.email))await clearUnverifiedCredentials(db,user);
    else await revoke(db,user.id);
    if(purpose==='reset')await db.prepare('UPDATE users SET password=? WHERE id=?').run(password,user.id);
    if(purpose==='change'&&normalize(user.email)!==proof.email){
     await db.prepare("DELETE FROM oauth_identities WHERE user_id=?").run(user.id);
     // Preserve the current password for an authenticated, recently signed-in owner.
    }
   }
   details.emailVerified=true;details.contactEmail=proof.email;
   await db.prepare('UPDATE users SET email=?,details=? WHERE id=?').run(proof.email,JSON.stringify(details),user.id);
   await markVerified(db,user.id,proof.email);
   await db.prepare('DELETE FROM platform_settings WHERE key=?').run(k);
   uid=user.id;
  })}catch(error){return res.status(400).json({error:error.message?.includes('link')||error.message?.includes('Sign in')||error.message?.includes('email')?error.message:'Unable to verify this link.'})}
  await createSession(req,res,uid);res.json({ok:true});
 });
 return {limit,dummy};
}
module.exports={installEmailSecurity,limit,validPassword,clearUnverifiedCredentials,hasProof,markVerified};
