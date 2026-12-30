// Isolated, owner-only QWeather connection check. No device-location, account, or contract access.
const enc = new TextEncoder();
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}
});
function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
async function equal(a,b) {
  const x=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(a)));
  const y=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(b)));
  let d=0; for(let i=0;i<x.length;i++)d|=x[i]^y[i]; return d===0;
}
async function token(env) {
  const pem=env.QW_PRIVATE_KEY.trim().replace(/\\n/g,"\n");
  const b64=pem.replace("-----BEGIN PRIVATE KEY-----","").replace("-----END PRIVATE KEY-----","").replace(/\s/g,"");
  const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),{name:"Ed25519"},false,["sign"]);
  const now=Math.floor(Date.now()/1000);
  const h=b64url(enc.encode(JSON.stringify({alg:"EdDSA",kid:env.QW_KEY_ID})));
  const p=b64url(enc.encode(JSON.stringify({iss:env.QW_DEVELOPER_ID,sub:env.QW_PROJECT_ID,iat:now-30,exp:now+270})));
  const data=h+"."+p;
  return data+"."+b64url(await crypto.subtle.sign("Ed25519",key,enc.encode(data)));
}
export async function onRequest({request,env}) {
  if(request.method!=="POST")return json({error:"仅支持 POST"},405);
  const url=new URL(request.url);
  if(request.headers.get("Origin")!==url.origin)return json({error:"禁止跨站请求"},403);
  const names=["QW_API_HOST","QW_DEVELOPER_ID","QW_PROJECT_ID","QW_KEY_ID","QW_PRIVATE_KEY","QW_TEST_ACCESS"];
  if(names.some(k=>!env[k])||env.QW_TEST_ACCESS.length<16)return json({error:"尚未配置预览凭据"},503);
  const supplied=request.headers.get("X-Weather-Preview")||"";
  if(supplied.length>256||!await equal(supplied,env.QW_TEST_ACCESS))return json({error:"预览口令不正确"},403);
  // Use only the provider's dedicated hostname and one fixed public sample. Reject URL overrides.
  const host=env.QW_API_HOST.trim().toLowerCase().replace(/^https:\/\//,"").replace(/\/$/,"");
  if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+qweatherapi\.com$/.test(host))return json({error:"API Host 格式不正确"},503);
  let jwt;try{jwt=await token(env)}catch{return json({error:"JWT 签名配置无效"},503)}
  try{
    const res=await fetch("https://"+host+"/weather/v1/current/39.92/116.41?lang=zh",{headers:{Authorization:"Bearer "+jwt},redirect:"error",signal:AbortSignal.timeout(6500)});
    if(!res.ok)return json({error:"和风天气返回 HTTP "+res.status},502);
    const d=await res.json();
    if(!Number.isFinite(d.temperature?.value)||d.temperature.unit!=="°C"||typeof d.condition?.text!=="string")return json({error:"天气返回格式不正确"},502);
    return json({source:"和风天气 QWeather",location:"北京（公开固定示例坐标）",temperature:d.temperature.value,condition:d.condition.text,code:d.condition.code,wind:d.wind?.speed,validTime:d.validTime,attributions:Array.isArray(d.metadata?.attributions)?d.metadata.attributions:[]});
  }catch{return json({error:"天气服务暂不可用"},502)}
}
