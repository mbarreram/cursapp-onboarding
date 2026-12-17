// Dedicated single-purpose worker. No caller supplies an address or student.
// The DB issues a short-lived token to pg_net and atomically claims one event.
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
const mailEndpoint = Deno.env.get("GUARDIAN_MAIL_ENDPOINT") ?? "https://api.resend.com/emails";
const tokenPattern = /^[0-9a-f]{64}$/;

function esc(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

async function rpc(name: string, body: object) {
  return fetch(supabaseUrl + "/rest/v1/rpc/" + name, {
    method: "POST", headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
  });
}

function notification(event: Record<string, string>) {
  const day = new Intl.DateTimeFormat("es-CL", { dateStyle: "long", timeStyle: "short", timeZone: "America/Santiago" })
    .format(new Date(event.revoked_at));
  const greeting = event.recipient_name ? "Hola, " + event.recipient_name : "Hola";
  const context = [event.school_name, event.course_name].filter(Boolean).join(" · ");
  const subject = "MiCursoX · Desvinculación de apoderado";
  const detail = "Tu vínculo como segundo apoderado de " + event.student_name + " fue revocado por la directiva del curso.";
  const explanation = "Ya no tienes acceso a la información de este alumno mediante ese vínculo. Tu cuenta, otros alumnos asociados y roles permanecen sin cambios. Si necesitas aclarar esta situación, contacta a la directiva de tu curso.";
  return {
    from: "MiCursoX <notificaciones@micursox.cl>", to: [event.recipient_email], subject,
    text: greeting + "\n\n" + detail + "\n" + context + "\nFecha: " + day + "\n\n" + explanation + "\n\nMiCursoX · Gestión simple y segura para tu curso.",
    html: `<!doctype html><html lang="es"><body style="margin:0;background:#f6f7fb;font-family:Arial,sans-serif;color:#111827">
      <div style="max-width:620px;margin:auto;padding:28px 18px"><div style="background:#fff;border:1px solid #ede9fe;border-radius:22px;overflow:hidden">
      <div style="padding:26px;text-align:center;border-bottom:1px solid #ede9fe">
      <img src="https://micursox.cl/assets/brand/micursox-compact.svg" width="210" alt="MiCursoX" style="max-width:100%;height:auto;border:0"></div>
      <div style="padding:30px"><h1 style="font-size:26px;margin:0 0 16px">Vínculo de apoderado revocado</h1>
      <p style="line-height:1.6;color:#475569">${esc(greeting)}</p>
      <p style="line-height:1.6;color:#475569">${esc(detail)}</p>
      <div style="background:#f5f3ff;border-radius:12px;padding:14px;color:#475569"><strong>${esc(event.student_name)}</strong><br>${esc(context)}<br>Fecha: ${esc(day)}</div>
      <p style="line-height:1.6;color:#475569">${esc(explanation)}</p></div>
      <div style="background:#faf8ff;border-top:1px solid #ede9fe;padding:18px 24px;text-align:center">
      <strong style="color:#6d28d9">MiCursoX</strong><div style="font-size:12px;color:#64748b;margin-top:4px">Gestión simple y segura para tu curso.</div>
      <div style="font-size:11px;color:#64748b;margin-top:10px">Este es un correo automático. Por favor, no respondas a este mensaje.</div></div>
      </div></div></body></html>`
  };
}

Deno.serve(async (req: Request) => {
  const json = (status: number, body: object) => Response.json(body, { status });
  if (req.method !== "POST") return json(405, { ok: false });
  if (!supabaseUrl || !serviceKey || !resendKey) return json(503, { ok: false });
  try {
    if (Number(req.headers.get("content-length") ?? 0) > 512) return json(400, { ok: false });
    const data = await req.json().catch(() => null);
    const token = data?.token;
    if (typeof token !== "string" || !tokenPattern.test(token)) return json(403, { ok: false });
    const claimed = await rpc("mx_guardian_claim_revocation_mail", { p_token: token });
    if (!claimed.ok) return json(503, { ok: false });
    const event = await claimed.json();
    if (!event || !event.event_id || !event.recipient_email) return json(403, { ok: false });
    let result = "retry", providerId: string | null = null, error = "network_error";
    try {
      const sent = await fetch(mailEndpoint, {
        method: "POST",
        headers: { Authorization: "Bearer " + resendKey, "Content-Type": "application/json",
          "Idempotency-Key": "guardian-revocation/" + event.event_id },
        body: JSON.stringify(notification(event)), signal: AbortSignal.timeout(10000)
      });
      if (sent.ok) {
        const receipt = await sent.json().catch(() => null);
        if (typeof receipt?.id === "string" && receipt.id.length <= 128 && receipt.id.length > 0) {
          result = "accepted"; providerId = receipt.id; error = "";
        } else error = "missing_provider_id";
      } else {
        error = "http_" + sent.status;
        if (sent.status >= 400 && sent.status < 500 && ![408, 409, 429].includes(sent.status)) result = "failed";
      }
    } catch (_) { /* Retry using the same provider idempotency key. */ }
    const finished = await rpc("mx_guardian_finish_revocation_mail", {
      p_token: token, p_result: result, p_provider_id: providerId, p_error: error
    });
    if (!finished.ok || await finished.json() !== true) return json(503, { ok: false });
    return json(result === "accepted" ? 200 : 202, { ok: result === "accepted", status: result });
  } catch (_) { return json(503, { ok: false }); }
});
