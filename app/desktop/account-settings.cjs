const { readFileSync } = require('node:fs');

function publishable(key) {
  if (typeof key !== 'string' || key.length > 2048) return false;
  if (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key)) return true;
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return false;
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'anon'; }
  catch { return false; }
}

function accountSettings(env, filename) {
  let url = env.GAMESPARKER_SUPABASE_URL;
  let key = env.GAMESPARKER_SUPABASE_PUBLISHABLE_KEY;
  if (url === undefined && key === undefined && filename) {
    try { ({ url, key } = JSON.parse(readFileSync(filename, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('登录服务配置无效。'); }
  }
  if (url === undefined && key === undefined) return null;
  const parsed = typeof url === 'string' && URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' ||
      parsed.search || parsed.hash || !publishable(key)) throw new Error('登录服务配置无效。');
  return { url: parsed.origin, key };
}

module.exports = { accountSettings };
