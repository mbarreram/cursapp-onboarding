# Súper Administrador — fase de validación (TOTP)
No desplegar aún. La migración conserva el acceso administrador heredado hasta un corte explícito. No elimina datos contables ni usuarios de Auth.

## Alcance
- Invitación privada, caduca en 48 horas, ligada a correo verificado y correo de rescate distinto.
- TOTP nativo de Supabase Auth, sin proveedor SMS. Configuración mediante QR o clave manual para un solo teléfono; no se guarda la clave en la aplicación ni en Git.
- La base exige AAL2 y sesión Auth viva. En la activación requiere desafío TOTP reciente, correo de rescate y liga el UUID del factor verificado a la cuenta; otra aplicación/factor no obtiene permisos aunque pertenezca a la misma cuenta.
- Cambio de contraseña: exige el autenticador y el correo de rescate. Cambios fuera de la UI invalidan el permiso mediante huella del hash de Auth.
- Delegados con capacidades separadas, nunca administrador global. Los módulos operacionales/financieros/de soporte/agentes requieren integración posterior de API específicas. Revocación inmediata en DB.

## Antes de activar
1. Probar en Supabase aislado con Auth real (incluye auth.sessions.factor_id, auth.mfa_amr_claims y AAL2 real), además de las pruebas unitarias sintéticas.
2. Confirmar que TOTP esté habilitado para enrolamiento y verificación, confirmar correo principal, redirect de recuperación y Resend. Verificar correo real y flujo móvil. TOTP está habilitado de forma predeterminada en Supabase, pero no supone verificación de la configuración productiva.
3. Inventariar todos los RPC, políticas y Edge Functions (incluidas las desplegadas cuya fuente no esté en Git): no conceder acceso vía admin_users con service role sin verificar is_admin() con JWT del usuario. Auditar rutas y caché de consola. No compartir service role con navegador.
4. Desde el operador SQL, invocar admin_security_api.queue_owner con los correos aprobados y el ref del proyecto. No se requiere el número de celular. Si el correo principal ya es el administrador anterior, convertir la misma identidad de forma atómica después de TOTP y correo rescate. La Edge Function debe desplegarse con verify_jwt=false (cada acción autentica JWT o prueba de invitación dentro del código); pg_net envía el token de un solo uso al worker. Verificar bootstrap_mail_accepted sin exponer códigos. Nunca solicitar contraseñas, claves de enrolamiento u OTP por chat.
5. Verificar acceso a consola y regresiones de finanzas, apoderados y Webpay, y que los delegados no accedan a funciones globales.
6. Antes del corte, validar procedimiento de recuperación por pérdida del autenticador. Una cuenta activa con factor ausente permanece bloqueada: no se autoriza un factor nuevo por sí solo ni por correo de rescate únicamente. La recuperación requiere autorización explícita de un operador independiente con verificación de identidad y auditoría (procedimiento abajo).
7. Solo tras aprobación del titular realizar corte mediante Finalizar transición de seguridad, desde su sesión de súper administrador con TOTP reciente. El usuario anterior queda desactivado para administración, no borrado.


## Pérdida del dispositivo (operador independiente)
- Nunca aceptar que conocer una contraseña, un correo, un código o una captura por chat sea prueba suficiente de identidad. Verificar al titular por un canal independiente preestablecido y registrar un caso sin secretos. El operador debe disponer de acceso propio al proyecto Supabase, protegido por MFA, no depender de la cuenta administrativa de MiCursoX.
- Abrir el caso mediante `admin_security_api.open_factor_recovery(user_id, referencia_de_caso)` desde el rol propietario de la base. Ni el navegador ni service_role tienen permiso para abrirlo. Se bloquea inmediatamente el permiso administrativo incluso si el dispositivo anterior sigue activo; el plazo para completar es de 30 minutos. Un caso vencido permanece bloqueado hasta que el operador lo reabra.
- Identificar el factor exacto mediante los registros de autorización y utilizar la API administrativa Auth `auth.admin.mfa.deleteFactor` para eliminar exclusivamente ese factor. No editar tablas Auth directamente. No eliminar usuarios ni tocar membresías de cursos. No compartir claves de servicio.
- El titular entra con su cuenta principal, configura un TOTP creado **después** de abrir el caso, verifica un código reciente del nuevo factor y confirma un código nuevo enviado al correo de rescate. La base exige las pruebas en la misma sesión, consume el código y rota el factor de forma atómica. Una vez completado, los otros factores no autorizan la administración.
- Si falla o vence, no restaurar el factor anterior ni abrir accesos alternativos: verificar la identidad y reabrir mediante el operador. Los casos anteriores y su resultado quedan registrados. La activación inicial exige probar y documentar que el titular dispone realmente de una vía independiente para contactar al operador.
