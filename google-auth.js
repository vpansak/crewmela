const crypto = require('node:crypto');
const {
  OAuth2Client
} = require('google-auth-library');
const authoritative=identity=>identity?.email_verified===true&&(/@gmail\.com$/i.test(identity.email||'')||!!identity.hd);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
async function installGoogleAuth(app, db, {
  createSession,
  OAuthClient = OAuth2Client,
  adminEmailAllowed = require('./admin-access').isAdminEmail
}) {
  await db.exec(`CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, verifier TEXT NOT NULL,
    nonce TEXT NOT NULL, role TEXT NOT NULL, link_user_id TEXT, expires INTEGER NOT NULL
  ); CREATE TABLE IF NOT EXISTS oauth_identities (
    provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
    PRIMARY KEY(provider, subject), UNIQUE(provider, user_id)
  );`);
  const config = () => {
    const {
      GOOGLE_CLIENT_ID: clientId,
      GOOGLE_CLIENT_SECRET: clientSecret,
      GOOGLE_REDIRECT_URI: redirectUri
    } = process.env;
    if (!clientId || !clientSecret || !redirectUri) return null;
    try {
      const url = new URL(redirectUri);
      if (url.pathname !== '/api/auth/google/callback' || url.search || url.hash || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return null;
    } catch {
      return null;
    }
    return {
      clientId,
      clientSecret,
      redirectUri
    };
  };
  app.get('/api/auth/providers', (req, res) => res.json({
    google: !!config(),
    instagram: process.env.INSTAGRAM_UNIFIED_VISIBLE === 'true' && !!require('./instagram-auth').instagramConfig()
  }));
  const startGoogle=async (req,res,expectedEmail=null)=>{
    const settings = config();
    if (!settings) return expectedEmail?res.status(503).json({error:'Google sign-in is unavailable.'}):res.redirect(req.query.role==='admin'?'/admin#admin-error=not-configured':'/#auth-error=not-configured');
    const role = expectedEmail?'creator':req.query.role;
    if (!['creator', 'brand', 'admin'].includes(role)) return res.status(400).json({
      error: 'Choose creator or brand.'
    });
    if(role==='brand' && ['login','signup'].includes(req.query.intent))return res.status(400).json({error:'Businesses can send requirements without an account.'});
    if (role!=='admin' && req.user && ['blocked', 'rejected'].includes(req.user.status)) return res.sendStatus(403);
    const intent=expectedEmail?'login':role==='admin'?'':(['login','signup'].includes(req.query.intent)?req.query.intent:'');
    const state = crypto.randomBytes(32).toString('base64url');
    const browser = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    await db.prepare('DELETE FROM platform_settings WHERE key IN (SELECT \'google-hint:\' || state_hash FROM oauth_states WHERE expires < ?)').run(Date.now());
    await db.prepare('DELETE FROM oauth_states WHERE expires < ?').run(Date.now());
    await db.prepare('INSERT INTO oauth_states VALUES(?,?,?,?,?,?,?)').run(hash(state), hash(browser), verifier, nonce, intent?intent+':'+role:role, role==='admin'||intent?null:req.user?.id || null, Date.now() + 600000);
    if(expectedEmail)await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?)').run('google-hint:'+hash(state),hash(expectedEmail));
    res.cookie(role==='admin'?'google_admin_oauth':'google_oauth', browser, {
      httpOnly: true,
      secure: settings.redirectUri.startsWith('https:'),
      sameSite: 'lax',
      path: '/api/auth/google',
      maxAge: 600000
    });
    const client = new OAuthClient(settings.clientId, settings.clientSecret, settings.redirectUri);
    const url=client.generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state,
      nonce,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
      ...(expectedEmail?{login_hint:expectedEmail}:{})
    });
    return expectedEmail?res.json({url}):res.redirect(url);
  };
  app.get('/api/auth/google',(req,res)=>startGoogle(req,res));
  app.post('/api/auth/google/email-start',async(req,res)=>{
    const email=typeof req.body.email==='string'?req.body.email.trim().toLowerCase():'';
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'Enter a valid email.'});
    const {limit}=require('./email-security');
    if(!await limit(db,'google-hint-ip:'+req.ip,30)||!await limit(db,'google-hint-email:'+email,10))return res.status(429).json({error:'Too many attempts. Try again later.'});
    return startGoogle(req,res,email);
  });
  app.get('/api/auth/google/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const settings = config();
    let adminFlow=false;
    const fail = code => res.redirect((adminFlow?'/admin#admin-error=':'/#auth-error=') + code);
    if (!settings) return fail('not-configured');
    const state = typeof req.query.state === 'string' && (await db.prepare('SELECT * FROM oauth_states WHERE state_hash=?').get(hash(req.query.state)));
    adminFlow=state?.role==='admin';
    const cookieName=adminFlow?'google_admin_oauth':'google_oauth',browser=req.cookies[cookieName];
    res.clearCookie(cookieName,{path:'/api/auth/google'});
    if (!state || !browser || state.browser_hash !== hash(browser) || state.expires < Date.now()) return fail('invalid-state');
    await db.prepare('DELETE FROM oauth_states WHERE state_hash=?').run(state.state_hash);
    const hint=await db.prepare('SELECT value FROM platform_settings WHERE key=?').get('google-hint:'+state.state_hash);
    if(hint)await db.prepare('DELETE FROM platform_settings WHERE key=?').run('google-hint:'+state.state_hash);
    if (req.query.error) return fail('cancelled');
    if (typeof req.query.code !== 'string') return fail('invalid-response');
    try {
      const client = new OAuthClient(settings.clientId, settings.clientSecret, settings.redirectUri);
      const {
        tokens
      } = await client.getToken({
        code: req.query.code,
        codeVerifier: state.verifier
      });
      if (!tokens.id_token) return fail('invalid-response');
      const ticket = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: settings.clientId
      });
      const identity = ticket.getPayload();
      if (!identity?.sub || !identity.email || identity.email_verified !== true || identity.nonce !== state.nonce) return fail('invalid-response');
      const email = identity.email.toLowerCase();
      if(hint&&(hash(email)!==hint.value||!authoritative(identity)))return fail('email-mismatch');
      const linked = await db.prepare("SELECT u.* FROM oauth_identities i JOIN users u ON u.id=i.user_id WHERE i.provider='google' AND i.subject=?").get(identity.sub);
      const parts=state.role.split(':'),intent=parts.length===2?parts[0]:'',accountRole=parts.at(-1);
      if(adminFlow) {
        adminFlow=true;
        if(!adminEmailAllowed(email)||!authoritative(identity))return fail('not-registered');
        let administrator=await db.prepare('SELECT * FROM users WHERE lower(email)=?').get(email);
        if(administrator && ['blocked','rejected'].includes(administrator.status))return fail('inactive-account');
        if(linked && (!administrator||linked.id!==administrator.id))return fail('not-registered');
        if(!administrator){
          const uid=crypto.randomUUID();
          await db.transaction(async()=>{
            await db.prepare("INSERT INTO users(id,name,email,password,role,status,details) VALUES(?,?,?,NULL,'admin','approved',?)").run(uid,'Admin',email,JSON.stringify({authProvider:'google',emailVerified:true,onboardingRequired:false,createdAt:new Date().toISOString()}));
            if(!linked)await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,uid);
          });
          administrator=await db.prepare('SELECT * FROM users WHERE id=?').get(uid);
        }
        const security=require('./email-security');
        if(!await security.hasProof(db,administrator.id,email)||!linked){
          await db.transaction(async()=>{
            const d=JSON.parse(administrator.details||'{}');
            if(!await security.hasProof(db,administrator.id,email))await security.clearUnverifiedCredentials(db,administrator);
            if(!await db.prepare("SELECT user_id FROM oauth_identities WHERE provider='google' AND subject=?").get(identity.sub))
              await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,administrator.id);
            await security.markVerified(db,administrator.id,email);
            await db.prepare('UPDATE users SET details=? WHERE id=?').run(JSON.stringify({...d,emailVerified:true}),administrator.id);
          });
        }
        await createSession(req,res,administrator.id,{adminIdentity:{email,subject:identity.sub}});
        return res.redirect('/admin');
      }
      const existing=linked||await db.prepare('SELECT * FROM users WHERE lower(email)=?').get(email);
      if(hint&&!existing)return fail('not-registered');
      if(existing?.role==='admin'||(!existing&&adminEmailAllowed(email)))return fail('admin-account');
      if(existing&&['blocked','rejected'].includes(existing.status))return fail('inactive-account');
      if(intent==='signup'&&existing)return fail(existing.role==='creator'?'registered-creator':'registered-business');
      if(existing&&existing.role!==accountRole)return fail('account-exists');
      let user=linked;
      if(state.link_user_id){
        const local=await db.prepare('SELECT * FROM users WHERE id=?').get(state.link_user_id);
        if(!local||local.role!==accountRole||['blocked','rejected'].includes(local.status)||String(local.email||'').toLowerCase()!==email||linked&&linked.id!==local.id)return fail('link-conflict');
        if(!linked)await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,local.id);
        user=local;
      }else if(!linked&&existing){
        if(intent!=='login'||!authoritative(identity))return fail('account-exists');
        await db.transaction(async()=>{
          const details=JSON.parse(existing.details||'{}');
          if(!await require('./email-security').hasProof(db,existing.id,email))await require('./email-security').clearUnverifiedCredentials(db,existing);
          await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,existing.id);
          await require('./email-security').markVerified(db,existing.id,email);
          await db.prepare('UPDATE users SET details=? WHERE id=?').run(JSON.stringify({...details,emailVerified:true}),existing.id);
        });
        user=existing;
      }else if(!user){
        const uid=crypto.randomUUID(),name=String(identity.name||email.split('@')[0]).slice(0,120);
        await db.transaction(async()=>{
          await db.prepare("INSERT INTO users(id,name,email,password,role,status,details) VALUES(?,?,?,NULL,?,'approved',?)").run(uid,name,email,accountRole,JSON.stringify({authProvider:'google',emailVerified:authoritative(identity),onboardingRequired:true}));
          if(accountRole==='creator')await db.prepare("INSERT INTO creator_profiles(id,handle,city,category,followers,views,rating,engagement,about) VALUES(?,?,'','Lifestyle',0,0,0,0,'')").run(uid,'creator_'+uid.replaceAll('-','').slice(0,12));
          else await db.prepare("INSERT INTO business_profiles VALUES(?,'','','')").run(uid);
          await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,uid);
          if(authoritative(identity))await require('./email-security').markVerified(db,uid,email);
        });
        user=await db.prepare('SELECT * FROM users WHERE id=?').get(uid);
      }
      const bound=user&&await db.prepare('SELECT value FROM platform_settings WHERE key=?').get('google-bound:'+user.id);
      if(linked&&!state.link_user_id&&bound?.value!==identity.sub&&!await require('./email-security').hasProof(db,user.id,user.email)){
        if(!authoritative(identity)||String(user.email||'').toLowerCase()!==email)return fail('account-exists');
        await db.transaction(async()=>{
          const security=require('./email-security');
          await security.clearUnverifiedCredentials(db,user);
          await db.prepare("INSERT INTO oauth_identities VALUES('google',?,?)").run(identity.sub,user.id);
          await security.markVerified(db,user.id,email);
          const d=JSON.parse(user.details||'{}');await db.prepare('UPDATE users SET details=? WHERE id=?').run(JSON.stringify({...d,emailVerified:true}),user.id);
        });
      }
      await db.prepare('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('google-bound:'+user.id,identity.sub);
      if (['blocked', 'rejected'].includes(user.status)) return fail('inactive-account');
      user = await require('./account-access').approvePendingAccount(db, user);
      await createSession(req, res, user.id);
      res.redirect(JSON.parse(user.details || '{}').onboardingRequired ? '/#onboarding' : '/#dashboard');
    } catch (error) {
      console.error('Google OAuth failed:', error.name); // Do not log codes or tokens.
      fail('failed');
    }
  });
}
module.exports = {
  installGoogleAuth
};
