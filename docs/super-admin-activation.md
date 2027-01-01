# Súper Administrador — fase de validación
No desplegar aún. La migración conserva el acceso administrador heredado hasta un corte explícito. No elimina datos contables ni usuarios de Auth.

## Alcance
- Invitación privada, caduca en 48 horas, ligada a correo verificado, teléfono autorizado y correo de rescate distinto.
- OTP nativo de Supabase Auth. La base exige AAL2, sesión existente, factor de teléfono específico y desafío reciente para acciones sensibles.
- Cambio de contraseña: vuelve a verificar correo de rescate y teléfono. Cambios por fuera de la UI invalidan el permiso mediante huella del hash de Auth.
- Delegados con capacidades separadas, nunca administrador global. Los módulos operacionales/financieros/de soporte/agentes requieren integración posterior de API específicas. Revocación inmediata en DB.

## Antes de activar
1. Probar en Supabase aislado con versión de Auth equivalente, incluidas auth.sessions.factor_id, auth.mfa_amr_claims y MFA real. La prueba SQL solo simula Auth.
2. Configurar proveedor SMS de Supabase, habilitar MFA Phone, confirmar correo principal, permitir redirect de recuperación y verificar Resend. Validar SDK fijado, correo real y navegador móvil.
3. Inventariar todos los RPC, políticas y Edge Functions (incluidas las desplegadas cuya fuente no esté en Git): no deben conceder acceso mediante admin_users con service role sin verificar is_admin() con JWT del usuario. Auditar rutas y caché de consola. No compartir service role con navegador.
4. Definir con el titular correo principal dedicado, correo rescate distinto y número E.164. Si el correo principal ya es el administrador anterior, convertir la misma fila de usuario de forma atómica después de MFA y correo rescate. Desde el operador SQL, invocar admin_security_api.queue_owner con los datos aprobados y el ref del proyecto. La función Edge debe desplegarse con verify_jwt=false (cada acción autentica JWT o prueba de invitación dentro del código); pg_net envía el token de un solo uso al worker. Verificar bootstrap_mail_accepted sin exponer códigos. Nunca solicitar contraseñas u OTP por chat.
5. Verificar acceso a consola y regresiones de finanzas, apoderados y Webpay, y que los delegados no accedan a funciones globales.
6. Solo tras aprobación del titular realizar corte mediante Finalizar transición de seguridad, desde la sesión del súper administrador con OTP reciente. Usuario anterior queda desactivado para administración, no borrado. Validar procedimiento de rescate por pérdida del teléfono antes del cambio.
