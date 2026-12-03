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

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, symbol => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[symbol] ?? symbol);
}

function invitationHtml(link: string, student: string, context: string, role: string) {
  return `<!doctype html>
<html lang="es"><body style="margin:0;background:#f6f7fb;font-family:Arial,sans-serif;color:#111827">
<div style="max-width:620px;margin:auto;padding:28px 18px">
<div style="background:#fff;border:1px solid #ede9fe;border-radius:22px;overflow:hidden">
<div style="padding:26px;text-align:center;border-bottom:1px solid #ede9fe">
<img src="https://micursox.cl/assets/brand/micursox-compact.svg" width="210" alt="MiCursoX" style="max-width:100%;height:auto;border:0">
</div>
<div style="padding:30px">
<h1 style="font-size:26px;margin:0 0 16px">Invitación de apoderado</h1>
<p style="line-height:1.6;color:#475569">Te invitaron como <strong>${escapeHtml(role)}</strong> de <strong>${escapeHtml(student)}</strong>.</p>
<p style="line-height:1.6;color:#475569">${escapeHtml(context)}</p>
<p style="line-height:1.6;color:#475569">Podrás consultar cobros, cuotas, pagos, informes y avisos del curso desde tu cuenta MiCursoX.</p>
<div style="text-align:center;margin:28px 0"><a clicktracking="off" href="${escapeHtml(link)}" style="display:inline-block;background:#6d28d9;color:#fff;text-decoration:none;font-size:15px;font-weight:700;padding:14px 22px;border-radius:12px">Aceptar invitación</a></div>
<p style="line-height:1.6;color:#475569">Ingresa con el correo que recibió este mensaje. La invitación vence en 48 horas y se puede usar una sola vez.</p>
</div>
<div style="background:#faf8ff;border-top:1px solid #ede9fe;padding:18px 24px;text-align:center">
<strong style="color:#6d28d9">MiCursoX</strong>
<div style="font-size:12px;color:#64748b;margin-top:4px">Gestión simple y segura para tu curso.</div>
<div style="font-size:11px;color:#64748b;margin-top:10px">Este es un correo automático. Por favor, no respondas a este mensaje.</div>
</div></div>
<div style="font-size:11px;color:#64748b;text-align:center;padding:14px">© ${new Date().getUTCFullYear()} MiCursoX · Todos los derechos reservados.</div>
</div></body></html>`;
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

    const assigned = await rpc("mx_guardian_manage_details?member_id=eq." + member, authorization, {});
    if (!assigned.ok) return json(503, { message: "No se pudo verificar el alumno." });
    const [student] = await assigned.json();
    if (!student) return json(403, { code: "42501", message: "Sin permiso para administrar este alumno." });
    const studentName = student.student_name || "Alumno";
    const context = [...new Set([student.school_name, student.course_name].filter(Boolean))].join(" · ");
    const role = kind === "primary" ? "apoderado principal" : "segundo apoderado";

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
        html: invitationHtml(link.href, studentName, context, role),
        text: `Te invitaron como ${role} de ${studentName}. ${context}\nConsulta cobros, cuotas, pagos, informes y avisos de tu curso. Acepta con este correo en las próximas 48 horas:\n\n${link.href}\n\nMiCursoX · Gestión simple y segura para tu curso.`,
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
