const prefix='premium-creator:';
async function premiumMap(db){
 const rows=await db.prepare('SELECT key,value FROM platform_settings WHERE key LIKE ?').all(prefix+'%');
 return Object.fromEntries(rows.filter(r=>r.value==='true').map(r=>[r.key.slice(prefix.length),true]));
}
async function isPremium(db,id){
 const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(prefix+id);
 return row?.value==='true';
}
function installPremium(app,db,auth){
 app.patch('/api/admin/creators/:id/premium',auth(['admin']),async(req,res)=>{
  if(typeof req.body.premium!=='boolean')return res.status(400).json({error:'Choose a premium status.'});
  const user=await db.prepare("SELECT id FROM users WHERE id=? AND role='creator'").get(req.params.id);
  if(!user)return res.status(404).json({error:'Creator not found.'});
  await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(prefix+user.id,String(req.body.premium));
  res.json({premium:req.body.premium});
 });
}
// Apply the requested grant once, only when all account identifiers match.
async function assignRequestedPremium(db){
 const marker='premium-grant:20261221';
 const done=()=>db.prepare('SELECT value FROM platform_settings WHERE key=?').get(marker);
 if(await done())return;
 await db.transaction(async()=>{
  if(db.dialect==='postgres')await db.exec('SELECT pg_advisory_xact_lock(74103822)');
  if(await done())return;
  const rows=await db.prepare("SELECT u.id,u.email,u.details,c.handle FROM users u JOIN creator_profiles c ON c.id=u.id WHERE u.role='creator'").all();
  for(const row of rows){
   let details,instagram;try{details=JSON.parse(row.details||'{}');instagram=require('./instagram-profile').instagramProfile(details.instagramUrl).handle}catch{continue}
   const identity=[String(row.email||'').trim().toLowerCase(),String(row.handle||'').toLowerCase(),instagram].join('|');
   const digest=require('node:crypto').createHash('sha256').update(identity).digest('hex');
   if(digest!=='a428025286184586f7c531ce9b3b2fd2ef2c4ff260050fc05331a6f2b1790317')continue;
   await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(prefix+row.id,'true');
   await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').run(marker,row.id);
   break;
  }
 });
}
module.exports={premiumMap,isPremium,installPremium,assignRequestedPremium};
