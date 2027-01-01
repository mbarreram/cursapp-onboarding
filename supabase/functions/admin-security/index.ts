// Privileged email dispatcher. Never returns invitation tokens or recovery codes.
const url = Deno.env.get("SUPABASE_URL") ?? "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const resend = Deno.env.get("RESEND_API_KEY") ?? "";
const origins = ["https://micursox.cl", "https://www.micursox.cl"];
const page = "https://micursox.cl/admin-console/acceso.html";
const hex = /^[0-9a-f]{64}$/;

async function rpc(name: string, body: object, bearer: string, key: string) {
  const r = await fetch(url + "/rest/v1/rpc/" + name, {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { apikey: key, Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error("request_denied");
  return await r.json();
}

async function send(to: string, kind: "invite" | "recovery", token: string) {
  if (!hex.test(token) || typeof to !== "string" || !to.includes("@")) throw new Error("invalid_mail");
  const invitation = kind === "invite";
  const subject = invitation ? "MiCursoX · Invitación administrativa privada" : "MiCursoX · Verificación de correo de rescate";
  const content = invitation
    ? "Utiliza la invitación durante las próximas 48 horas para configurar tu cuenta administrativa. Se te solicitarán confirmación del correo, contraseña y OTP del teléfono autorizado."
    : "Este código vence en 10 minutos y sirve únicamente para verificar el correo de rescate. No lo compartas con nadie.";
  const link = page + "#invite=" + token;
  const html = `<!doctype html><html lang="es"><body style="background:#f6f7fb;padding:24px;font-family:Arial,sans-serif;color:#111827"><main style="max-width:560px;margin:auto;background:white;padding:28px;border-radius:20px"><img src="https://micursox.cl/assets/brand/micursox-compact.svg" alt="MiCursoX" width="180"><h1 style="font-size:24px">${subject}</h1><p style="line-height:1.6">${content}</p>${invitation ? `<p><a href="${link}" style="display:inline-block;background:#6d28d9;color:white;padding:14px 22px;border-radius:10px;text-decoration:none">Configurar acceso</a></p>` : `<p style="word-break:break-all;padding:14px;background:#f5f3ff;font-family:monospace">${token}</p>`}<p>Si no solicitaste esta acción, ignora el mensaje y contacta a MiCursoX.</p></main></body></html>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { Authorization: "Bearer " + resend, "Content-Type": "application/json" },
    body: JSON.stringify({from:"MiCursoX <notificaciones@micursox.cl>",to:[to],subject,
      text: content + "\n\n" + (invitation ? link : token),html})
  });
  if (!r.ok || !(await r.json().catch(() => null))?.id) throw new Error("mail_unconfirmed");
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const cors: Record<string,string> = {"Cache-Control":"no-store","Vary":"Origin",
    "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods":"POST, OPTIONS"};
  if (origin && origins.includes(origin)) cors["Access-Control-Allow-Origin"] = origin;
  const json = (status: number, body: object) => Response.json(body,{status,headers:cors});
  if (origin && !origins.includes(origin)) return json(403,{ok:false});
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
  if (req.method !== "POST") return json(405,{ok:false});
  if (!url || !anon || !service || !resend) return json(503,{ok:false});
  try {
    const raw = await req.text();
    if (raw.length > 4096) return json(400,{ok:false});
    const data = JSON.parse(raw);
    if (data.action === "bootstrap_delivery") {
      // pg_net sends the single-use token; it receives no secret back. The
      // recipient is loaded from the DB, never supplied by the caller.
      if (origin || typeof data.token !== "string" || !hex.test(data.token)) return json(403,{ok:false});
      const i = await rpc("mx_admin_claim_owner_mail",{p_token:data.token},service,service);
      let accepted = false;
      try { await send(i.email,"invite",data.token); accepted = true; }
      finally { await rpc("mx_admin_finish_owner_mail",{p_token:data.token,p_accepted:accepted},service,service); }
      return json(accepted?200:503,{ok:accepted});
    }
    const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer /i,"");
    if (!bearer) return json(401,{ok:false});
    const user = await fetch(url + "/auth/v1/user",{headers:{apikey:anon,Authorization:"Bearer "+bearer},signal:AbortSignal.timeout(10000)});
    if (!user.ok) return json(401,{ok:false});
    const identity = await user.json();
    if (typeof identity.id !== "string") return json(401,{ok:false});
    if (data.action === "delegate") {
      const i = await rpc("mx_admin_issue_delegate",{p_email:data.email,p_recovery:data.recovery_email,p_phone:data.phone,p_role:data.role,p_agent:data.agent_id??null},bearer,anon);
      await send(i.email,"invite",i.token);
      return json(200,{ok:true});
    }
    if (data.action === "recovery") {
      if (data.invite_token != null && (typeof data.invite_token !== "string" || !hex.test(data.invite_token))) return json(400,{ok:false});
      const c = await rpc("mx_admin_issue_recovery",{p_user:identity.id,p_invite_token:data.invite_token??null},service,service);
      await send(c.email,"recovery",c.code);
      return json(200,{ok:true});
    }
    return json(400,{ok:false});
  } catch (_) {
    // Do not log values, recipient addresses, codes or provider error bodies.
    return json(400,{ok:false,message:"No se pudo completar el envío. Revisa los permisos y vuelve a intentarlo."});
  }
});
