const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
const appOrigin = Deno.env.get("GUARDIAN_APP_ORIGIN") ?? "https://micursox.cl";
const mailEndpoint = Deno.env.get("GUARDIAN_MAIL_ENDPOINT") ?? "https://api.resend.com/emails";
const origins = new Set([appOrigin, "https://www.micursox.cl", "https://cursapp-onboarding.pages.dev"]);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function headers(auth: string) {
  return { apikey: serviceKey, Authorization: auth, "Content-Type": "application/json" };
}

function rpc(name: string, authorization: string, args: object) {
  return fetch(supabaseUrl + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: headers(authorization),
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10000),
  });
}

Deno.serve({ port: Number(Deno.env.get("GUARDIAN_PORT") ?? 8000) }, async (req) => {
  const origin = req.headers.get("Origin");
  const cors = {
    "Access-Control-Allow-Origin": origin && origins.has(origin) ? origin : appOrigin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  const json = (status: number, body: object) => Response.json(body, { status, headers: cors });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { message: "Método no permitido." });
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return json(401, { message: "Inicia sesión para enviar una invitación." });
  }
  if (!supabaseUrl || !serviceKey || !resendKey) {
    return json(503, { message: "El servicio de invitaciones no está disponible." });
  }

  try {
    const identity = await fetch(supabaseUrl + "/auth/v1/user", {
      headers: headers(authorization),
      signal: AbortSignal.timeout(10000),
    });
    if (!identity.ok) return json(401, { message: "Inicia sesión para enviar una invitación." });
    const user = await identity.json();
    const body = await req.json().catch(() => null);
    const member = typeof body?.member_id === "string" ? body.member_id : "";
    const kind = body?.kind ?? "secondary";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if ((kind !== "primary" && kind !== "secondary") || !uuid.test(member) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(400, { code: "22023", message: "Selecciona un alumno e ingresa un correo válido." });
    }

    const issued = await rpc("mx_guardian_invite", "Bearer " + serviceKey, {
      p_member: member, p_email: email, p_actor: user.id, p_kind: kind,
    });
    const invitation = await issued.json();
    if (!issued.ok) {
      if (["42501", "22023", "23505"].includes(invitation.code)) {
        return json(invitation.code === "42501" ? 403 : 409, {
          code: invitation.code, message: invitation.message,
        });
      }
      return json(503, { message: "No se pudo generar la invitación." });
    }

    const link = new URL("/alumnos.html", appOrigin);
    link.hash = new URLSearchParams({ invitacion: invitation.token }).toString();
    const sent = await fetch(mailEndpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + resendKey,
        "Content-Type": "application/json",
        "Idempotency-Key": "guardian-invite/" + invitation.invitation_id,
      },
      body: JSON.stringify({
        from: "MiCursoX <notificaciones@micursox.cl>",
        to: [email],
        subject: "Tu invitación de apoderado en MiCursoX",
        text: `Te invitaron a asociar tu cuenta como ${kind === "primary" ? "apoderado principal" : "segundo apoderado"} en MiCursoX. Abre el enlace e inicia sesión con este correo. Si aún no tienes cuenta, puedes crearla desde el enlace. La invitación vence en 48 horas.\n\n${link.href}`,
      }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);

    if (!sent?.ok) {
      // Leave the slot available for a retry after a definitive provider rejection.
      // On a timeout or server error the mail could still be delivered.
      if (sent && sent.status >= 400 && sent.status < 500) {
        await rpc("mx_guardian_cancel", authorization, {
          p_member: member, p_invitation: invitation.invitation_id,
        }).catch(() => null);
      }
      return json(502, { code: "22023", message: sent && sent.status < 500
        ? "No se pudo enviar la invitación. Actualiza el listado y vuelve a intentarlo."
        : "El envío quedó pendiente. Actualiza el listado antes de intentar nuevamente." });
    }
    return json(200, { sent: true });
  } catch (_) {
    return json(503, { message: "No se pudo completar el envío. Actualiza el listado y vuelve a intentarlo." });
  }
});
