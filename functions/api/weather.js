const enc = new TextEncoder();
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}
});
function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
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

const DAILY_LIMIT=300;
const REQUIRED=["QW_API_HOST","QW_DEVELOPER_ID","QW_PROJECT_ID","QW_KEY_ID","QW_PRIVATE_KEY"];
function mapCondition(code) {
 const n=Number(code);
 if(n>=400&&n<500)return 71;
 if(n>=300&&n<400)return 61;
 if(n>=500&&n<600)return 45;
 if(n===100||n===150)return 0;
 if([101,102,103,151,152,153].includes(n))return 2;
 if(n===104)return 3;
 return null;
}
// Counter stores only UTC date and aggregate request count; never coordinates, IPs or account identifiers.
async function reserve(db) {
 const date=new Date().toISOString().slice(0,10);
 await db.prepare("CREATE TABLE IF NOT EXISTS weather_quota (day TEXT PRIMARY KEY, n INTEGER NOT NULL)").run();
 const row=await db.prepare("INSERT INTO weather_quota(day,n) VALUES (?1,1) ON CONFLICT(day) DO UPDATE SET n=n+1 WHERE n<?2 RETURNING n").bind(date,DAILY_LIMIT).first();
 return Boolean(row);
}
export async function onRequest({request,env}) {
 if(request.method!=="POST")return json({error:"method"},405);
 const origin=new URL(request.url).origin;
 if(request.headers.get("Origin")!==origin)return json({error:"origin"},403);
 if(REQUIRED.some(k=>!env[k])||!env.WEATHER_LIMITS)return json({error:"weather unavailable"},503);
 const host=env.QW_API_HOST.trim().toLowerCase().replace(/^https:\/\//,"").replace(/\/$/,"");
 if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+qweatherapi\.com$/.test(host))return json({error:"weather unavailable"},503);
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return json({error:"format"},400);
 let body;try{
  const length=Number(request.headers.get("Content-Length")||0);
  if(length>256)return json({error:"format"},400);
  const reader=request.body?.getReader(); if(!reader)return json({error:"format"},400);
  let raw='',size=0;const decoder=new TextDecoder();
  for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>256){await reader.cancel();return json({error:"format"},400)}raw+=decoder.decode(part.value,{stream:true});}
  raw+=decoder.decode();body=JSON.parse(raw);
 }catch{return json({error:"format"},400)}
 if(!body||typeof body.latitude!=="number"||typeof body.longitude!=="number"||!Number.isFinite(body.latitude)||!Number.isFinite(body.longitude)||Math.abs(body.latitude)>90||Math.abs(body.longitude)>180)return json({error:"coordinates"},400);
 const lat=(Math.round(body.latitude*10)/10).toFixed(1),lon=(Math.round(body.longitude*10)/10).toFixed(1);
 const lang=body.lang==="en"?"en":"zh";
 let jwt;try{
  jwt=await token(env);
  if(!await reserve(env.WEATHER_LIMITS))return json({error:"weather daily limit"},429);
 }catch{return json({error:"weather unavailable"},503)}
 try{
  const res=await fetch("https://"+host+"/weather/v1/current/"+lat+"/"+lon+"?lang="+lang,{headers:{Authorization:"Bearer "+jwt},redirect:"error",signal:AbortSignal.timeout(6500)});
  if(!res.ok)return json({error:"weather unavailable",providerStatus:res.status},502);
  const d=await res.json(),temp=d.temperature?.value,wind=d.wind?.speed?.value;
  if(!Number.isFinite(temp)||d.temperature.unit!=="°C")return json({error:"weather unavailable",reason:"provider_response_format"},502);
  return json({source:"QWeather",current:{weather_code:mapCondition(d.condition?.code),wind_speed_10m:Number.isFinite(wind)&&d.wind.speed.unit==="m/s"?wind*3.6:0,temperature_2m:temp},condition:typeof d.condition?.text==="string"?d.condition.text:"",validTime:d.validTime,attributions:Array.isArray(d.metadata?.attributions)?d.metadata.attributions.filter(v=>typeof v==="string"):[]});
 }catch{return json({error:"weather unavailable",reason:"provider_connection"},502)}
}
