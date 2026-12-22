const multer=require('multer');
const crypto=require('node:crypto');
const key=id=>'post-thumbnail:'+id;
const thumbnailUrl=id=>'/api/post-thumbnail/'+encodeURIComponent(id);
function installPostThumbnails(app,db,auth){
 const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:3*1024*1024,files:1,fields:0}}).single('photo');
 app.post('/api/admin/creators/:id/posts/:postId/thumbnail',auth(['admin']),(req,res,next)=>upload(req,res,error=>{
  if(error||!req.file)return res.status(400).json({error:'Choose one JPG, PNG or WebP image up to 3 MB.'});
  (async()=>{
   const post=await db.prepare('SELECT id FROM portfolio_items WHERE id=? AND creator_id=?').get(req.params.postId,req.params.id);
   if(!post)return res.sendStatus(404);
   const b=req.file.buffer;
   const jpeg=b[0]===255&&b[1]===216&&b[2]===255;
   const png=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
   const webp=b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
   if(!jpeg&&!png&&!webp)return res.status(400).json({error:'Use a JPG, PNG or WebP image.'});
   let image;try{image=await require('sharp')(b,{limitInputPixels:20000000}).rotate().resize(640,640,{fit:'cover'}).jpeg({quality:80}).toBuffer()}catch{return res.status(400).json({error:'This image could not be read.'})}
   if(image.length>256*1024)return res.status(400).json({error:'Choose a simpler image.'});
   const value=JSON.stringify({version:crypto.randomUUID(),data:image.toString('base64')});
   await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key(post.id),value);
   res.json({ok:true});
  })().catch(next);
 }));
 app.get('/api/post-thumbnail/:id',async(req,res)=>{
  const post=await db.prepare("SELECT p.id,u.details FROM portfolio_items p JOIN users u ON u.id=p.creator_id WHERE p.id=? AND u.status='approved'").get(req.params.id);
  if(!post||JSON.parse(post.details||'{}').onboardingRequired)return res.sendStatus(404);
  const row=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get(key(post.id));
  if(!row)return res.sendStatus(404);
  const image=JSON.parse(row.value);
  res.type('image/jpeg').set('Cache-Control','no-cache').set('ETag','"'+image.version+'"').send(Buffer.from(image.data,'base64'));
 });
}
module.exports={installPostThumbnails,thumbnailUrl};
